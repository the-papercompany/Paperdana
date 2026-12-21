import logging
import os
import sys
import re
import asyncio
import shutil
import subprocess
from pathlib import Path
from typing import Optional, Dict, Any, List
from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from backend.config import (
    APP_DIR, DATA_DIR, PAPERS_DIR, ATTACHMENTS_DIR,
    DB_BACKUPS_DIR, THUMBNAILS_DIR, LIBRARY_ROOT,
    DEFAULT_LIBRARIES_DIR, load_config, save_config,
    is_library_setup_completed, get_or_create_library_id,
    resolve_and_sync_library_id, get_library_name_from_path,
    get_library_path_by_id,
    scan_libraries_in_dir, ensure_library_structure,
    inspect_folder_type, switch_active_library,
    pick_folder_native_sync, remove_recent_library,
    get_papers_dir
)
from backend.scanner import scan_papers_directory
from backend.vault_lock import (
    acquire_or_check_library_lock, read_library_lock,
    get_library_lock_path
)
from backend.database import (
    get_library_summary, init_db, SERVER_INSTANCE_ID, SERVER_HOSTNAME,
    is_library_read_only, set_library_read_only, save_settings,
    create_backup, maybe_create_auto_backup
)
from backend.schemas import (
    LibrarySwitchRequest, LibrarySetupRequest,
    RecentLibraryDeleteRequest, LibraryScanPathRequest,
    FolderBrowseRequest, LibraryMergeRequest,
    LibraryTransferPreviewRequest, LibraryTransferRequest,
    LibrarySharingRequest,
)
from backend.routers.common import (
    is_local_same_pc, is_remote_client, verify_system_admin, open_path_in_os
)

logger = logging.getLogger("paperdana.routers.libraries")

router = APIRouter(tags=["Libraries & Vaults"])

@router.get("/api/libraries")
def get_libraries_status(request: Request = None):
    """
    Returns current active library summary along with recent library history,
    discovered libraries in default hub, accessible multi-library list, and setup status flag.
    SEC-08 (261107): Masks server filesystem paths on remote requests; remote clients switch by library_id.
    Multi-library (261209): Filters unshared libraries for remote non-admins and exposes is_shared state.
    """
    try:
        from backend.config import (
            get_default_library_id,
            get_library_papers_count,
        )
        from backend.library_runtime import get_accessible_library_ids, runtime_manager
        from backend.server_config import get_effective_shared_library_ids

        is_local = True if request is None else is_local_same_pc(request)
        role = getattr(getattr(request, "state", None), "auth_role", None) if request is not None else "local"
        is_local_or_admin = is_local or role in ("local", "admin")
        no_shared = bool(getattr(getattr(request, "state", None), "no_shared_library", False)) if request is not None else False

        cfg = load_config()
        setup_done = is_library_setup_completed()
        accessible_ids, registered_map = get_accessible_library_ids(request) if setup_done else ([], {})
        accessible_set = set(accessible_ids)
        default_id = get_default_library_id() if setup_done else ""
        shared_ids = set(
            get_effective_shared_library_ids(set(registered_map.keys()), default_library_id=default_id)
        ) if setup_done else set()

        summary = None
        if setup_done and not no_shared:
            summary = dict(get_library_summary())
            curr_id_str = str(summary.get("id") or "")
            summary["is_shared"] = curr_id_str in shared_ids
            summary["is_default"] = bool(default_id and curr_id_str == default_id)

        recents = cfg.get("recent_libraries", [])
        current_resolved = str(LIBRARY_ROOT.resolve()) if (setup_done and not no_shared) else ""

        # 1. Build enriched recents list
        recent_items = []
        for r_path_str in recents:
            r_path = Path(r_path_str)
            db_exists = (r_path / "data" / "paperdana.db").exists()
            r_id = resolve_and_sync_library_id(r_path, auto_heal_clones=False) if db_exists else ""
            if not is_local_or_admin:
                if not r_id or r_id not in accessible_set:
                    continue
            is_curr = (str(r_path.resolve()) == current_resolved) if (setup_done and not no_shared) else False
            if is_curr and summary and summary.get("name"):
                r_name = summary["name"]
            else:
                r_name = get_library_name_from_path(r_path)

            recent_items.append({
                "id": r_id,
                "name": r_name,
                "path": str(r_path) if is_local else "",
                "is_current": is_curr,
                "is_default": bool(default_id and r_id == default_id),
                "is_shared": bool(r_id and r_id in shared_ids),
                "exists": r_path.exists() and db_exists
            })

        # 2. Discover all valid libraries in default hub
        discovered_in_hub = []
        for d in scan_libraries_in_dir(DEFAULT_LIBRARIES_DIR):
            d_id = str(d.get("id") or "")
            if not is_local_or_admin and (not d_id or d_id not in accessible_set):
                continue
            d["is_current"] = (str(Path(d["path"]).resolve()) == current_resolved) if (setup_done and not no_shared) else False
            d["is_default"] = bool(default_id and d_id == default_id)
            d["is_shared"] = bool(d_id and d_id in shared_ids)
            if d["is_current"] and summary:
                if summary.get("name"):
                    d["name"] = summary["name"]
                if "total_papers" in summary:
                    d["papers_count"] = summary["total_papers"]
            if not is_local:
                d["path"] = ""
            discovered_in_hub.append(d)

        # 3. Build unified accessible_libraries list (ordered, deduped by id)
        accessible_libraries = []
        for lid in accessible_ids:
            lpath = registered_map.get(lid)
            if lpath is None:
                continue
            is_curr = bool(summary and summary.get("id") == lid)
            rt = runtime_manager.get_by_root(lpath)
            if is_curr and summary:
                lname = summary.get("name") or get_library_name_from_path(lpath)
                pcount = int(summary.get("total_papers") or 0)
                ro_flag = bool(summary.get("read_only"))
            else:
                lname = get_library_name_from_path(lpath)
                pcount = get_library_papers_count(lpath)
                ro_flag = bool(rt.read_only) if rt is not None else False
            accessible_libraries.append({
                "id": lid,
                "name": lname,
                "path": str(lpath) if is_local else "",
                "papers_count": pcount,
                "is_current": is_curr,
                "is_default": bool(default_id and lid == default_id),
                "is_shared": lid in shared_ids,
                "read_only": ro_flag,
            })

        if summary and not is_local:
            summary["path"] = ""

        safe_default_id = default_id if (is_local_or_admin or default_id in accessible_set) else ""
        return {
            "needs_setup": not setup_done,
            "is_local": is_local,
            "current": summary,
            "default_library_id": safe_default_id,
            "no_shared_library": bool(setup_done and not is_local_or_admin and len(accessible_libraries) == 0),
            "multi_library_enabled": len(accessible_libraries) >= 2,
            "accessible_libraries": accessible_libraries,
            "shared_library_ids": sorted(shared_ids) if is_local_or_admin else [],
            "default_base_dir": str(DEFAULT_LIBRARIES_DIR) if is_local else "",
            "recent_libraries": recent_items,
            "discovered_libraries": discovered_in_hub
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"서재 정보 조회 실패: {e}")

def is_dangerous_system_path(target_path: Path) -> bool:
    """Windows/Linux 주요 OS 시스템 디렉토리, 앱 소스 코드 폴더 또는 루트 드라이브 자체인지 검사합니다."""
    try:
        resolved = target_path.resolve()
        # 1. 드라이브 루트 자체 (예: C:\, D:\) 또는 시스템 루트(/)는 서재가 될 수 없음
        if resolved.parent == resolved or str(resolved).endswith(":\\") or str(resolved).endswith(":/"):
            return True

        # 2. Paperdana 애플리케이션 설치 루트(및 runtime/ 하위 전체)와 기기 설정 폴더(host_config) 보호
        app_resolved = APP_DIR.resolve()
        if resolved == app_resolved or resolved.is_relative_to(app_resolved):
            return True
        install_root_candidate = app_resolved.parent
        if (
            app_resolved.name.lower() == "app"
            and (
                (install_root_candidate / "Uninstall-Paperdana.exe").exists()
                or (install_root_candidate / "runtime" / "python").is_dir()
            )
            and (resolved == install_root_candidate or resolved.is_relative_to(install_root_candidate))
        ):
            return True
        try:
            from backend.server_config import get_server_config_path
            host_cfg_dir = get_server_config_path().parent.resolve()
            if resolved == host_cfg_dir or (
                host_cfg_dir.name.lower() == "host_config" and resolved.is_relative_to(host_cfg_dir)
            ):
                return True
            if (
                host_cfg_dir.name.lower() == "host_config"
                and app_resolved.parent == host_cfg_dir.parent
                and (resolved == app_resolved.parent or resolved.is_relative_to(app_resolved.parent))
            ):
                return True
        except Exception as exc:
            logger.debug("[Libraries] Failed resolving host_config path guard: %s", exc)

        # 3. 민감 시스템/보안 숨김 폴더명 포함 차단
        lower_parts = {p.lower() for p in resolved.parts}
        if lower_parts & {"$recycle.bin", "system volume information", ".ssh", ".gnupg"}:
            return True

        dangerous_paths = []
        # Windows 시스템 디렉토리
        for env_key in ("WINDIR", "SystemRoot", "ProgramFiles", "ProgramFiles(x86)", "ProgramData"):
            val = os.environ.get(env_key)
            if val:
                dangerous_paths.append(Path(val).resolve())
        # Linux/Unix 시스템 디렉토리
        for p in ("/bin", "/sbin", "/etc", "/usr", "/var", "/lib", "/sys", "/proc", "/dev"):
            try:
                dangerous_paths.append(Path(p).resolve())
            except Exception:
                pass

        for d in dangerous_paths:
            try:
                if resolved == d or resolved.is_relative_to(d):
                    return True
            except Exception:
                pass
    except Exception:
        return True
    return False

def _is_allowed_remote_library_path(
    target_path: Path,
    allow_new_dir: bool = True,
    require_registered: bool = False,
) -> bool:
    """
    원격 접속 시 허용된 서재 경로인지 검증합니다.
    - 위험한 OS 시스템 폴더 및 앱 소스 폴더는 무조건 차단
    - 기본 서재 보관소 내부, 최근 서재, 중앙 원장 등록 서재는 허용
    - 사용자가 지정한 외부 경로에 유효한 'data/paperdana.db'가 존재하는 정상 서재(또는 하위 서재를 가진 허브)인 경우 원격 연결/등록을 허용
    - 신규 생성(allow_new_dir=True)을 위한 일반 안전 디렉토리 허용
    """
    try:
        resolved = target_path.resolve()
        if is_dangerous_system_path(resolved):
            return False

        # 1. 기본 서재 보관소 내부
        hub_resolved = DEFAULT_LIBRARIES_DIR.resolve()
        if resolved == hub_resolved or resolved.is_relative_to(hub_resolved):
            return True

        # 2. 최근 사용한 서재 목록
        cfg = load_config()
        for r_str in cfg.get("recent_libraries", []):
            try:
                r_res = Path(r_str).resolve()
                if resolved == r_res or resolved.is_relative_to(r_res):
                    return True
            except Exception:
                pass

        # 3. 중앙 원장에 등록된 서재 목록
        for k_id, k_info in cfg.get("known_libraries", {}).items():
            try:
                k_path = Path(k_info.get("path", "")).resolve()
                if resolved == k_path or resolved.is_relative_to(k_path):
                    return True
            except Exception:
                pass

        if require_registered:
            return False

        # 4. 사용자가 지정한 경로에 유효한 서재(data/paperdana.db 존재) 또는 하위 서재 허브인 경우 원격 연결 허용
        db_file = resolved / "data" / "paperdana.db"
        if db_file.exists() and db_file.is_file():
            return True
        if resolved.exists() and resolved.is_dir() and scan_libraries_in_dir(resolved):
            return True

        # 5. 원격 신규 폴더 생성(allow_new_dir)은 기존 하위 서재 허브 직속 하위 폴더인 경우에만 제한적 허용 (SEC-05)
        if allow_new_dir and resolved.parent.exists() and resolved.parent.is_dir():
            if scan_libraries_in_dir(resolved.parent):
                return True
    except Exception:
        return False
    return False

@router.post("/api/libraries/scan-path")
def scan_library_path_route(req: LibraryScanPathRequest, request: Request):
    """
    Inspects any arbitrary filesystem directory to determine whether it is:
    - 'library' (Type A: single library root with data/paperdana.db)
    - 'hub' (Type B: libraries hub containing child libraries)
    - 'plain' (Type C: plain directory for potential new library initialization)
    """
    # SEC-P1-04: 초기 설정 완료 이후에는 관리자 인증을 필수로 요구하며, 원격 응답에서 서버 경로를 마스킹한다.
    if is_library_setup_completed():
        verify_system_admin(request)

    raw_path = (req.path or "").strip()
    if not raw_path:
        raise HTTPException(status_code=400, detail="경로가 입력되지 않았습니다.")
    # AUD-P1-04: 원격 접속 시 경로 마스킹(SEC-08)으로 인해 클라이언트가 lib_... 식별자를 전달할 수 있다.
    if raw_path.startswith("lib_"):
        resolved_by_id = get_library_path_by_id(raw_path)
        if not resolved_by_id:
            return {
                "status": "not_found",
                "type": "not_found",
                "path": "",
                "id": raw_path,
                "name": "",
                "papers_count": 0,
            }
        target = resolved_by_id
    else:
        target = Path(raw_path)
    is_local = is_local_same_pc(request)
    if not is_local and not _is_allowed_remote_library_path(target, allow_new_dir=True):
        raise HTTPException(status_code=403, detail="원격 접속에서는 시스템 보호 경로를 조회할 수 없습니다.")
    if is_dangerous_system_path(target):
        raise HTTPException(
            status_code=400,
            detail="프로그램 설치 폴더 또는 시스템 보호 경로는 서재로 지정할 수 없습니다. '내 문서\\Paperdana' 등 별도의 폴더를 선택해 주세요.",
        )
    res = inspect_folder_type(target)
    if not is_local and isinstance(res, dict):
        if res.get("type") == "library" and res.get("path"):
            try:
                res["id"] = resolve_and_sync_library_id(Path(res["path"]), auto_heal_clones=False)
            except Exception as exc:
                logger.debug("[Libraries] Failed resolving scanned library id: %s", exc)
        if isinstance(res.get("child_libraries"), list):
            masked_children = []
            for child in res["child_libraries"]:
                c_copy = dict(child) if isinstance(child, dict) else {}
                c_path = c_copy.get("path")
                if c_path and not c_copy.get("id"):
                    try:
                        c_copy["id"] = resolve_and_sync_library_id(Path(c_path), auto_heal_clones=False)
                    except Exception as exc:
                        logger.debug("[Libraries] Failed resolving child library id: %s", exc)
                c_copy["path"] = ""
                masked_children.append(c_copy)
            res["child_libraries"] = masked_children
        res["path"] = ""
    return res

@router.post("/api/libraries/browse-folder")
def browse_folder_route(req: FolderBrowseRequest, request: Request):
    """
    Opens native Windows folder browse dialog on desktop servers via Tkinter.
    Runs asynchronously in thread executor to avoid blocking event loop.
    """
    if not is_local_same_pc(request):
        return {
            "supported": False,
            "selected_path": None,
            "detail": "네이티브 폴더 선택 창은 서버 PC 접속 시에만 사용할 수 있습니다."
        }
    try:
        selected = pick_folder_native_sync(req.initial_dir or "")
        return {
            "supported": True,
            "selected_path": selected
        }
    except Exception as e:
        return {
            "supported": False,
            "selected_path": None,
            "detail": str(e)
        }

def _reject_temp_library_path_if_real_host(target_path: Path) -> None:
    """실제 호스트 상태 파일을 사용할 때 시스템 임시 폴더 하위 서재 지정을 사전 차단한다 (MED-02)."""
    import tempfile
    from backend.config import get_state_path, HOST_CONFIG_DIR
    if get_state_path() != (HOST_CONFIG_DIR / "state.json").resolve():
        return
    temp_dir = Path(tempfile.gettempdir()).resolve()
    resolved = target_path.resolve()
    if resolved == temp_dir or resolved.is_relative_to(temp_dir):
        raise HTTPException(
            status_code=400,
            detail="시스템 임시 폴더(TEMP/tmp) 안에는 서재를 생성하거나 열 수 없습니다. 영구 보관 가능한 폴더를 선택해 주세요.",
        )


@router.post("/api/libraries/setup")
def setup_initial_library(req: LibrarySetupRequest, request: Request):
    """
    Creates or connects a library and switches context to it.
    """
    # M-08: 최초 설정만 무인증 허용, 이미 설정 완료된 서재가 있는 경우 관리 권한 검증
    if is_library_setup_completed():
        verify_system_admin(request)

    raw_lib = (req.library_name or "").strip()
    clean_lib = re.sub(r'[\\/*?:"<>|\x00-\x1f]', '', raw_lib).replace("..", "").strip(" .") or "내 페이퍼다나 서재"
    
    # Determine target path
    if req.custom_path and req.custom_path.strip():
        target_path = Path(req.custom_path.strip()).resolve()
        if not is_local_same_pc(request) and not _is_allowed_remote_library_path(target_path):
            raise HTTPException(status_code=403, detail="원격 접속에서는 임의의 사용자 지정 디스크 경로에 서재를 생성할 수 없습니다.")
        if is_dangerous_system_path(target_path):
            raise HTTPException(
                status_code=400,
                detail="프로그램 설치 폴더 또는 시스템 보호 경로에는 서재를 생성할 수 없습니다. '내 문서\\Paperdana' 등 별도의 폴더를 선택해 주세요.",
            )
    else:
        target_path = (DEFAULT_LIBRARIES_DIR / clean_lib).resolve()
        if not target_path.is_relative_to(DEFAULT_LIBRARIES_DIR.resolve()):
            raise HTTPException(status_code=400, detail="유효하지 않은 서재 이름입니다.")
        if is_dangerous_system_path(target_path):
            raise HTTPException(
                status_code=400,
                detail="프로그램 설치 폴더 또는 시스템 보호 경로에는 서재를 생성할 수 없습니다.",
            )

    # Guard against target_path being the hub container itself
    if target_path == DEFAULT_LIBRARIES_DIR.resolve():
        raise HTTPException(
            status_code=400,
            detail="기본 서재 보관소 폴더 자체는 개별 서재로 직접 지정할 수 없습니다. 하위의 개별 서재 폴더를 지정해 주세요."
        )
    _reject_temp_library_path_if_real_host(target_path)

    if target_path.exists():
        insp = inspect_folder_type(target_path)
        if insp.get("type") == "hub":
            raise HTTPException(
                status_code=400,
                detail="선택하신 폴더는 여러 서재를 포함하는 '서재 통합 보관소'입니다. 보관소 폴더 자체가 아닌 하위의 개별 서재 폴더를 선택해 주세요."
            )

    try:
        # 전환 직전 기존 서재에 미백업 변경 사항이 있다면 백업 생성 및 기존 서재 락 정리
        try:
            if is_library_setup_completed() and not is_library_read_only():
                maybe_create_auto_backup(min_interval_sec=0, force_if_modified=True)
                lock_path = get_library_lock_path()
                existing = read_library_lock()
                if existing and existing.get("instance_id") == SERVER_INSTANCE_ID:
                    lock_path.unlink(missing_ok=True)
        except Exception:
            pass

        target_path.mkdir(parents=True, exist_ok=True)
        switch_active_library(target_path)
        ensure_library_structure(target_path)
        acquire_or_check_library_lock(force=True)
        init_db()
        
        # Save library name in newly initialized library DB
        setup_settings: Dict[str, Any] = {"library_name": clean_lib}
        if req.telemetry_enabled is not None:
            setup_settings["telemetry_enabled"] = bool(req.telemetry_enabled)
        save_settings(setup_settings)
        try:
            from backend.telemetry import notify_telemetry_changed
            notify_telemetry_changed()
        except Exception as exc:
            logger.debug("[Libraries] Telemetry wakeup skipped after setup: %s", exc)
        scan_res = scan_papers_directory(get_papers_dir())
        
        summary = dict(get_library_summary())
        summary["scan_result"] = scan_res
        if not is_local_same_pc(request):
            summary["path"] = ""
        return {
            "status": "success",
            "message": f"서재 '{summary['name']}'이(가) 준비되었습니다.",
            "library": summary
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"서재 생성 및 초기화 실패: {e}")

@router.post("/api/libraries/switch")
def switch_library_route(req: LibrarySwitchRequest, request: Request):
    """
    Hot-swaps the active library context to the requested root directory (or library_id).
    Initializes DB structure and triggers paper scan if needed.
    """
    # M-08: 서재 전환은 전역 활성 서재를 변경하는 Level 3 작업이므로 권한 검증 필수
    verify_system_admin(request)

    raw_path = (req.path or "").strip()
    raw_id = (req.library_id or "").strip()
    if not raw_id and raw_path.startswith("lib_"):
        raw_id = raw_path
        raw_path = ""

    if raw_id and not raw_path:
        resolved_by_id = get_library_path_by_id(raw_id)
        if not resolved_by_id:
            raise HTTPException(status_code=404, detail="지정된 서재 식별자(library_id)를 찾을 수 없습니다.")
        target_path = resolved_by_id
    elif raw_path:
        target_path = Path(raw_path).resolve()
    else:
        raise HTTPException(status_code=400, detail="전환할 서재 경로 또는 식별자가 필요합니다.")

    if not is_local_same_pc(request) and not _is_allowed_remote_library_path(target_path, allow_new_dir=bool(req.create_if_missing)):
        raise HTTPException(status_code=403, detail="원격 접속에서는 기본 서재 보관소 또는 유효한 서재 경로로만 전환할 수 있습니다.")
    if is_dangerous_system_path(target_path):
        raise HTTPException(
            status_code=400,
            detail="프로그램 설치 폴더 또는 시스템 보호 경로는 서재로 열 수 없습니다. '내 문서\\Paperdana' 등 별도의 폴더를 선택해 주세요.",
        )

    # Guard against switching to hub folder itself
    if target_path == DEFAULT_LIBRARIES_DIR.resolve():
        raise HTTPException(
            status_code=400,
            detail="기본 서재 보관소 폴더 자체는 개별 서재로 직접 열 수 없습니다. 하위의 개별 서재 폴더를 선택해 주세요."
        )
    _reject_temp_library_path_if_real_host(target_path)

    if target_path.exists():
        insp = inspect_folder_type(target_path)
        if insp.get("type") == "hub":
            raise HTTPException(
                status_code=400,
                detail="선택하신 폴더는 여러 서재를 포함하는 '서재 통합 보관소'입니다. 보관소 폴더 자체가 아닌 하위의 개별 서재 폴더를 선택해 주세요."
            )
    else:
        if req.create_if_missing:
            try:
                target_path.mkdir(parents=True, exist_ok=True)
            except Exception as e:
                raise HTTPException(status_code=400, detail=f"서재 디렉토리 생성 실패: {e}")
        else:
            raise HTTPException(status_code=404, detail="지정된 서재 폴더가 존재하지 않습니다.")

    try:
        from backend.config import live_snapshot
        from backend.library_runtime import runtime_manager

        prev_root = live_snapshot().root
        caller_cid = (
            request.headers.get("x-paperdana-client-id")
            or request.headers.get("x-paperdana-device-id")
            or ""
        ).strip()

        # 1. Switch host default library context and ensure directory structure
        if req.telemetry_enabled is not None:
            from backend.server_config import save_server_config
            save_server_config({"telemetry_enabled": bool(req.telemetry_enabled)})
        switch_active_library(target_path, exclude_client_id=caller_cid)
        ensure_library_structure()

        # 2. 이전 기본 서재는 최근 60초 내 타 클라이언트/탭 접근과 활성 잡이 없을 때만 즉시 언마운트 · 락 해제
        #    (Google Drive/OneDrive 교대 사용 시 즉시 락 해제 유지 + 타 원격 접속자 무중단 보호)
        try:
            if prev_root.resolve() != target_path.resolve():
                runtime_manager.unmount_if_no_active_peers(prev_root, exclude_client_id=caller_cid)
        except Exception as exc:
            logger.debug("[Libraries] Previous default library unmount check skipped: %s", exc)

        lock_state = acquire_or_check_library_lock(force=False)
        try:
            from backend.library_runtime import current_runtime
            current_runtime().mount_initialized = True
        except Exception as exc:
            logger.debug("[Libraries] mount_initialized flag skipped: %s", exc)
        
        # 2. Initialize database schema for this library (only if writable)
        if not lock_state.get("read_only"):
            init_db()
            scan_res = scan_papers_directory(get_papers_dir())
        else:
            scan_res = {"status": "skipped", "reason": "read_only"}
        try:
            from backend.telemetry import notify_telemetry_changed
            notify_telemetry_changed()
        except Exception as exc:
            logger.debug("[Libraries] Telemetry wakeup skipped after setup: %s", exc)
        
        # 4. Return new library summary
        summary = dict(get_library_summary())
        summary["scan_result"] = scan_res
        summary["read_only"] = is_library_read_only()
        if not is_local_same_pc(request):
            summary["path"] = ""
        return {
            "status": "success",
            "message": f"서재를 '{summary['name']}'(으)로 전환했습니다.",
            "library": summary
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@router.post("/api/libraries/force-takeover")
def force_takeover_library_route(request: Request):
    """다른 PC에서 점유 중인 서재의 쓰기 권한을 현재 PC로 강제 인수합니다 (인수 직전 안전 스냅샷 자동 생성)."""
    verify_system_admin(request)
    try:
        # 제어권 인수 직전의 DB 상태를 안전하게 스냅샷으로 먼저 보존 (최근 10개 자동 관리되는 'auto' 태그 활용)
        create_backup(tag="auto")
    except Exception as e:
        logger.error(f"Warning: Pre-takeover auto backup failed: {e}")

    result = acquire_or_check_library_lock(force=True)
    if result.get("read_only"):
        err_msg = result.get("error") or "서재 잠금 파일 쓰기 실패로 제어권 인수에 실패했습니다."
        raise HTTPException(status_code=500, detail=err_msg)
    # 제어권을 정상 확보했으므로 스킵되었던 DB 초기화 및 최신 스캔 수행
    try:
        init_db()
        scan_papers_directory(PAPERS_DIR)
    except Exception as e:
        logger.error(f"Warning: Post-takeover DB init / scan failed: {e}")

    return {
        "status": "success",
        "message": f"서재 제어권을 현재 PC({SERVER_HOSTNAME})로 가져왔습니다. 기존 PC는 자동으로 읽기 전용으로 전환됩니다.",
        "lock": result
    }

@router.delete("/api/libraries/recent")
def delete_recent_library_route(req: RecentLibraryDeleteRequest, request: Request):
    """
    Removes a library path from recent history without deleting any files.
    """
    verify_system_admin(request)
    try:
        raw_target = (req.path or "").strip()
        if raw_target.startswith("lib_"):
            resolved = get_library_path_by_id(raw_target)
            if resolved:
                raw_target = str(resolved)
        updated = remove_recent_library(raw_target)
        return {
            "status": "success",
            "recent_libraries": updated if is_local_same_pc(request) else []
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"최근 서재 기록 삭제 실패: {e}")


@router.post("/api/libraries/open-folder")
def open_active_library_folder_route(request: Request):
    """서버 PC 로컬 접속일 때만 현재 활성 서재 폴더를 OS 탐색기로 엽니다."""
    if not is_local_same_pc(request):
        raise HTTPException(status_code=403, detail="서재 폴더 열기는 서버 PC 로컬 접속에서만 사용할 수 있습니다.")
    from backend.routers.common import is_docker_environment
    if is_docker_environment():
        raise HTTPException(status_code=400, detail="컨테이너(Docker) 환경에서는 탐색기를 열 수 없습니다.")

    import backend.config as _cfg
    target_dir = Path(_cfg.LIBRARY_ROOT).resolve()
    if not target_dir.is_dir():
        raise HTTPException(status_code=404, detail="현재 서재 폴더를 찾을 수 없습니다.")

    try:
        if sys.platform not in ("win32", "darwin") and not (
            os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")
        ):
            raise HTTPException(status_code=400, detail="GUI 디스플레이가 없는 환경에서는 탐색기를 열 수 없습니다.")
        open_path_in_os(target_dir)
        return {"status": "success", "path": str(target_dir)}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"서재 폴더 열기 실패: {e}")



@router.post("/api/libraries/merge")
def merge_library_route(req: LibraryMergeRequest, request: Request):
    """
    Merges another library (Source Vault) entirely into the currently active library (Target Vault).
    Requires administrative permissions (Level 3).
    """
    verify_system_admin(request)

    if not is_library_setup_completed():
        raise HTTPException(status_code=400, detail="대상 서재가 열려있지 않거나 초기화되지 않았습니다.")

    source_ref = _validate_transfer_target_for_request(req.source_library, request)
    if not source_ref.startswith("lib_"):
        cand = Path(source_ref)
        if cand.is_absolute() and is_dangerous_system_path(cand):
            raise HTTPException(status_code=400, detail="시스템 보호 경로는 병합 원본으로 지정할 수 없습니다.")

    try:
        from backend.vault_merger import merge_vault
        result = merge_vault(source_ref)
        # 병합으로 들어온 논문을 색인하도록 신호 (261108 PDF 인덱싱 계획)
        from backend.services.fulltext_indexer import notify_fulltext_changed
        notify_fulltext_changed()
        return result
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))
    except RuntimeError as re:
        raise HTTPException(status_code=500, detail=str(re))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"서재 병합 중 오류 발생: {e}")


def _validate_transfer_target_for_request(target_library: str, request: Request) -> str:
    """Enforces remote path isolation: remote clients may only target registered lib_* or registered library roots."""
    clean = (target_library or "").strip()
    if not clean:
        raise HTTPException(status_code=400, detail="대상 서재를 선택해 주세요.")
    if not is_local_same_pc(request) and not clean.startswith("lib_"):
        cand = Path(clean)
        if not _is_allowed_remote_library_path(cand, allow_new_dir=False, require_registered=True):
            raise HTTPException(status_code=403, detail="원격 접속에서는 등록된 서재만 지정할 수 있습니다.")
    return clean


@router.get("/api/libraries/{library_id}/collections")
def get_target_library_collections_route(library_id: str, request: Request):
    """
    Returns collection tree and lock status of another registered library (read-only)
    for the cross-library transfer modal. (Level 3-b)
    """
    verify_system_admin(request)
    target_ref = _validate_transfer_target_for_request(library_id, request)
    try:
        from backend.services.vault_transfer_service import list_target_library_collections
        return list_target_library_collections(target_ref)
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"대상 서재 컬렉션 조회 실패: {e}")


@router.post("/api/libraries/transfer/preview")
def preview_transfer_to_library_route(req: LibraryTransferPreviewRequest, request: Request):
    """
    Dry-run preview of transferring selected papers or a collection to another library. (Level 3-b)
    """
    verify_system_admin(request)
    if not is_library_setup_completed():
        raise HTTPException(status_code=400, detail="원본 서재가 열려 있지 않습니다.")
    target_ref = _validate_transfer_target_for_request(req.target_library, request)
    try:
        from backend.services.vault_transfer_service import preview_transfer_to_library
        return preview_transfer_to_library(
            target_library_input=target_ref,
            paper_ids=req.paper_ids,
            collection_id=req.collection_id,
            include_sub=req.include_sub,
        )
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"서재 전송 미리보기 실패: {e}")


@router.post("/api/libraries/transfer")
async def transfer_to_library_route(req: LibraryTransferRequest, request: Request):
    """
    Atomically copies or moves (D1: source moved to Trash after target commit) selected papers
    or a collection from the active library to another library on the same server. (Level 3-b)
    """
    verify_system_admin(request)
    if not is_library_setup_completed():
        raise HTTPException(status_code=400, detail="원본 서재가 열려 있지 않습니다.")
    target_ref = _validate_transfer_target_for_request(req.target_library, request)
    try:
        from backend.services.vault_transfer_service import transfer_to_library, VaultLockedError
        return await run_in_threadpool(
            transfer_to_library,
            target_ref,
            req.paper_ids,
            req.collection_id,
            req.include_sub,
            req.mode,
            req.duplicate_policy,
            req.collection_mode,
            req.target_collection_id,
        )
    except VaultLockedError as le:
        raise HTTPException(status_code=409, detail=str(le))
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))
    except RuntimeError as re_err:
        raise HTTPException(status_code=409, detail=str(re_err))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"서재 전송 중 오류 발생: {e}")


@router.patch("/api/libraries/{library_id}/sharing")
def update_library_sharing_route(library_id: str, req: LibrarySharingRequest, request: Request):
    """이 서버(호스트)에서 특정 서재의 원격 공유 ON/OFF 상태를 변경한다. (Level 3-b)"""
    verify_system_admin(request)
    from backend.config import get_all_registered_libraries, get_default_library_id
    from backend.server_config import set_library_shared

    lid = str(library_id or "").strip()
    registered = get_all_registered_libraries()
    if not lid or lid not in registered:
        raise HTTPException(status_code=404, detail="등록된 서재를 찾을 수 없습니다.")

    updated_ids = set_library_shared(
        lid,
        bool(req.shared),
        registered_ids=set(registered.keys()),
        default_library_id=get_default_library_id(),
    )
    return {
        "status": "success",
        "library_id": lid,
        "shared": bool(req.shared),
        "shared_library_ids": updated_ids,
    }

