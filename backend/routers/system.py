import logging
logger = logging.getLogger("paperdana.routers.system")
import ast
import os
import sys
import time
import socket
import hmac
import shutil
import sqlite3
import subprocess
import re
import json
import base64
import tempfile
import threading
import ipaddress
import ctypes
import datetime
from urllib.parse import quote, urlsplit
from pathlib import Path
from typing import Optional, Dict, Any, List, Tuple
from contextlib import closing
from pydantic import BaseModel
from fastapi import APIRouter, Body, HTTPException, Query, Request, UploadFile, File
from fastapi.responses import JSONResponse, FileResponse, Response, RedirectResponse
from starlette.concurrency import run_in_threadpool
from starlette.background import BackgroundTask

from backend.version import __version__, __build__, __title__, __description__, __status__
from backend.config import (
    APP_DIR, DATA_DIR, PAPERS_DIR, ATTACHMENTS_DIR,
    DB_BACKUPS_DIR, THUMBNAILS_DIR, LIBRARY_ROOT, DB_PATH,
    is_library_setup_completed, get_runtime_dir
)
from backend.database import (
    get_all_settings, save_settings,
    create_backup, list_backups, restore_backup, delete_backup_file, delete_all_backups,
    get_library_summary, SERVER_INSTANCE_ID, SERVER_HOSTNAME,
    is_library_read_only, BACKUPS_DIR, get_db_cache_epoch
)
from backend.excel_sync import export_database_to_excel, build_db_from_excel
from backend.routers.common import (
    is_local_same_pc, is_remote_client, get_configured_access_token,
    verify_local_or_valid_token, verify_system_admin, has_valid_system_admin_auth,
    get_request_auth_role, is_docker_environment,
    stream_upload_with_limit,
    is_remote_no_auth_enabled, is_server_config_io_locked,
    LAN_REQUIRES_PASSWORD_DETAIL, REMOTE_LOCKED_DETAIL, extract_bearer_token,
    _PROXY_FORWARDING_HEADERS, _is_trusted_local_host,
)

# M-04: DB/엑셀 복원 업로드 크기 상한 및 매직바이트 정의
MAX_DB_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024      # 2GB (.db)
MAX_XLSX_UPLOAD_BYTES = 200 * 1024 * 1024         # 200MB (.xlsx)
SQLITE_MAGIC = b"SQLite format 3\x00"
XLSX_MAGIC = b"PK\x03\x04"

BASE_DIR = APP_DIR

router = APIRouter(tags=["System & Settings"])

# 원격 접속 세션 쿠키 유효기간 (24시간)
SESSION_COOKIE_MAX_AGE = 60 * 60 * 24

def _build_releases_url(repo: str) -> str:
    clean = str(repo or "").strip()
    if re.match(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", clean):
        return f"https://github.com/{clean}/releases"
    return "https://github.com/the-papercompany/Paperdana/releases"


def _parse_version_py_source(src: str) -> Tuple[Optional[str], str, List[str]]:
    """backend/version.py 텍스트에서 __version__, __build__, __release_notes__ 를 AST로 안전 추출한다."""
    ver: Optional[str] = None
    bld: str = ""
    notes: List[str] = []
    if not src:
        return ver, bld, notes
    try:
        tree = ast.parse(src)
        for node in tree.body:
            if not isinstance(node, ast.Assign) or len(node.targets) != 1:
                continue
            target = node.targets[0]
            if not isinstance(target, ast.Name):
                continue
            try:
                val = ast.literal_eval(node.value)
            except (ValueError, SyntaxError):
                continue
            if target.id == "__version__" and isinstance(val, str):
                ver = val.strip() or None
            elif target.id == "__build__" and isinstance(val, str):
                bld = val.strip()
            elif target.id == "__release_notes__" and isinstance(val, (tuple, list)):
                for item in val:
                    if isinstance(item, str):
                        line = item.strip()
                        if line:
                            notes.append(line[:200])
                    if len(notes) >= 10:
                        break
    except SyntaxError as exc:
        logger.debug("[UpdateCheck] version.py AST parse fallback: %s", exc)
    if not ver:
        ver_m = re.search(r'__version__\s*=\s*["\']([^"\']+)["\']', src)
        if ver_m:
            ver = ver_m.group(1)
    if not bld:
        bld_m = re.search(r'__build__\s*=\s*["\']([^"\']+)["\']', src)
        if bld_m:
            bld = bld_m.group(1)
    return ver, bld, notes


@router.get("/api/version")
def get_version():
    from backend.config import (
        get_display_version,
        get_distribution_channel,
        get_store_pdp_url,
        is_dev_workspace,
        should_hide_debug_ui,
    )
    from backend.server_config import get_update_repo, default_close_behavior

    channel = get_distribution_channel()
    is_store = channel == "msstore"
    dev_ws = is_dev_workspace()
    hide_debug_ui = should_hide_debug_ui()
    is_debug = (not hide_debug_ui) and (
        dev_ws
        or os.environ.get("PAPERDANA_DEV_SANDBOX") == "1"
        or os.environ.get("PAPERDANA_ADDON_DEV") == "1"
        or os.environ.get("PAPERDANA_DEBUG_MODE") == "1"
    )
    docker_env = _is_running_in_docker()
    headless_env = docker_env or (
        sys.platform.startswith("linux")
        and not os.environ.get("DISPLAY")
        and not os.environ.get("WAYLAND_DISPLAY")
    )
    return {
        "version": get_display_version(__version__),
        "build": __build__,
        "app": "Paperdana",
        "releases_url": _build_releases_url(get_update_repo()),
        "distribution_channel": channel,
        "is_store": is_store,
        "is_dev_workspace": dev_ws,
        "is_debug": is_debug,
        "hide_debug_ui": hide_debug_ui,
        "is_docker": docker_env,
        "is_headless": headless_env,
        "default_close_behavior": default_close_behavior(),
        "store_url": get_store_pdp_url() if is_store else "",
    }


@router.get("/api/system/active-tasks")
def get_active_background_tasks(request: Request):
    """데스크톱 앱 창 닫기 시 확인에 사용하는 현재 실행 중인 백그라운드 작업 요약."""
    tasks: List[Dict[str, Any]] = []
    if getattr(getattr(request, "state", None), "no_shared_library", False):
        return {"has_active_tasks": False, "tasks": []}
    is_local_or_admin = is_local_same_pc(request) or get_request_auth_role(request) in ("local", "admin")
    accessible_set: Optional[set] = None
    if not is_local_or_admin:
        try:
            from backend.library_runtime import get_accessible_library_ids
            accessible_ids, _ = get_accessible_library_ids(request)
            accessible_set = set(accessible_ids)
        except Exception:
            accessible_set = set()
    try:
        from backend.addons.sdk import list_all_running_jobs
        for job in list_all_running_jobs():
            if accessible_set is not None:
                job_lib_id = str(((job.get("meta") or {}) if isinstance(job.get("meta"), dict) else {}).get("library_id") or "").strip()
                if not job_lib_id or job_lib_id not in accessible_set:
                    continue
            addon_id = str(job.get("addon_id") or "")
            label = "OCR 텍스트 인식" if addon_id == "ocr" else (str(job.get("message") or addon_id or "백그라운드 작업"))
            tasks.append({
                "id": str(job.get("id") or ""),
                "kind": addon_id or "addon_job",
                "label": label,
                "message": str(job.get("message") or ""),
            })
    except Exception as exc:
        logger.debug("[ActiveTasks] Failed reading addon jobs: %s", exc)
    return {
        "has_active_tasks": len(tasks) > 0,
        "tasks": tasks,
    }

def is_port_in_use(port: int) -> bool:
    """Check if a TCP port is in use on localhost."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.settimeout(0.4)
            return s.connect_ex(('127.0.0.1', port)) == 0
    except Exception:
        return False

def _mask_token(raw_token: Optional[str]) -> str:
    tok = (raw_token or "").strip()
    if not tok:
        return ""
    return "****"

def _mask_github_token(raw_token: Optional[str]) -> str:
    return _mask_token(raw_token)

_NON_ADMIN_HIDDEN_SETTINGS_KEYS = (
    "default_libraries_dir",
    "allowed_hosts",
    "update_repo",
    "use_custom_update_repo",
    "custom_addon_repos",
    "telemetry_id",
    "telemetry_last_ping_date",
    "server_port",
    "active_port",
    "allow_lan_direct",
    "allow_remote_no_auth",
    "dedicated_server_mode",
    "wal_active",
    "wal_reason",
    "access_keys_count",
    "github_token",
    "github_token_masked",
    "has_github_token",
    "has_token",
    "token_masked",
    "access_token",
    "access_token_masked",
    "has_access_token",
    "nl_api_key",
    "nl_api_key_masked",
    "has_nl_api_key",
    "shared_library_ids",
    "shared_libraries_migrated",
)


def _apply_settings_response_mask(settings: Dict[str, Any], current_port: int, *, is_admin: bool = True) -> Dict[str, Any]:
    out = dict(settings)
    raw_gh = str(out.get("github_token") or "").strip()
    masked_gh = _mask_token(raw_gh)
    out["github_token"] = masked_gh
    out["has_github_token"] = bool(raw_gh)
    out["github_token_masked"] = masked_gh
    out["has_token"] = bool(raw_gh)
    out["token_masked"] = masked_gh

    raw_acc = str(out.get("access_token") or "").strip()
    masked_acc = _mask_token(raw_acc)
    out["access_token"] = masked_acc
    out["has_access_token"] = bool(raw_acc)
    out["access_token_masked"] = masked_acc

    raw_nl = str(out.get("nl_api_key") or "").strip()
    masked_nl = _mask_token(raw_nl)
    out["nl_api_key"] = masked_nl
    out["has_nl_api_key"] = bool(raw_nl)
    out["nl_api_key_masked"] = masked_nl

    out["allow_remote_no_auth"] = bool(out.get("allow_remote_no_auth", False))
    out["allow_lan_direct"] = bool(out.get("allow_lan_direct", False))

    # P0-1 / P0-4: 서고 모드 · 역할 권한 · 전용 서버 WAL 메타 정리 (비밀 해시·pepper 제거)
    from backend.server_config import (
        is_remote_archive_mode_enabled,
        is_dedicated_server_mode_enabled,
        get_role_permissions,
        get_virtual_env_access_keys,
    )
    raw_keys = out.pop("access_keys", None)
    out.pop("key_pepper", None)
    out.pop("admin_token_gen", None)
    cfg_key_cnt = len(raw_keys) if isinstance(raw_keys, list) else 0
    env_key_cnt = len(get_virtual_env_access_keys())
    out["remote_archive_mode"] = is_remote_archive_mode_enabled()
    out["dedicated_server_mode"] = is_dedicated_server_mode_enabled()
    out["role_permissions"] = get_role_permissions()
    out["access_keys_count"] = cfg_key_cnt + env_key_cnt
    try:
        from backend.config import DB_PATH
        from backend.db.connection import should_use_wal_mode
        wal_ok, wal_reason = should_use_wal_mode(DB_PATH)
        out["wal_active"] = bool(wal_ok)
        out["wal_reason"] = str(wal_reason)
    except Exception:
        out["wal_active"] = False
        out["wal_reason"] = "default"

    # SEC-P1-04 / SEC-02: 호스트 기기 내부 식별자·해제 이력·애드온 비밀 설정은 일반 설정 API 응답에서 무조건 제외
    out.pop("machine_id", None)
    out.pop("revoked_devices", None)
    out.pop("addon_settings", None)
    out.pop("addons", None)
    out.pop("_io_error_locked", None)

    out["active_port"] = current_port
    if not is_admin:
        for admin_key in _NON_ADMIN_HIDDEN_SETTINGS_KEYS:
            out.pop(admin_key, None)
    return out

_verify_local_or_valid_token = verify_system_admin  # D-8: system.py 의 가드는 모두 시스템 관리 등급

def _resolve_current_port(request: Optional[Request], fallback_port: int = 8282) -> int:
    current_port = getattr(request.app.state, "active_port", None) if request else None
    if current_port is None:
        try:
            port_file = get_runtime_dir() / "paperdana.port"
            if port_file.exists():
                current_port = int(port_file.read_text(encoding="utf-8").strip())
        except Exception as e:
            logger.debug("[Settings] port file read skipped: %s", e)
    return current_port if current_port is not None else fallback_port


@router.get("/api/settings")
def get_settings_route(request: Request):
    try:
        if getattr(getattr(request, "state", None), "no_shared_library", False):
            from backend.db.system_repo import DEFAULT_SETTINGS, ADDON_SERVER_KEYS
            from backend.server_config import load_server_config, SERVER_CONFIG_KEYS
            server_cfg = load_server_config()
            host_only = json.loads(json.dumps(DEFAULT_SETTINGS))
            for sk in SERVER_CONFIG_KEYS - ADDON_SERVER_KEYS:
                if sk in server_cfg:
                    host_only[sk] = server_cfg[sk]
            current_port = _resolve_current_port(request, host_only.get("server_port", 8282))
            masked = _apply_settings_response_mask(host_only, current_port, is_admin=False)
            masked["wal_active"] = False
            masked["wal_reason"] = "no_shared_library"
            return masked
        settings = get_all_settings()
        current_port = _resolve_current_port(request, settings.get("server_port", 8282))
        caller_role = get_request_auth_role(request)
        is_admin_caller = caller_role in ("local", "admin")
        return _apply_settings_response_mask(settings, current_port, is_admin=is_admin_caller)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/api/host-display-prefs")
def get_host_display_prefs_route(request: Request):
    if not is_local_same_pc(request):
        raise HTTPException(status_code=403, detail="본체 PC 로컬 접속에서만 사용할 수 있습니다.")
    from backend.host_display_prefs import load_host_display_prefs
    return load_host_display_prefs()


@router.put("/api/host-display-prefs")
async def put_host_display_prefs_route(request: Request):
    if not is_local_same_pc(request):
        raise HTTPException(status_code=403, detail="본체 PC 로컬 접속에서만 사용할 수 있습니다.")
    try:
        body = await request.json()
        if not isinstance(body, dict):
            raise HTTPException(status_code=400, detail="Invalid display prefs payload")
        raw_prefs = body.get("prefs") if isinstance(body.get("prefs"), dict) else (
            body.get("patch") if isinstance(body.get("patch"), dict) else body
        )
        replace = bool(body.get("replace", False))
        from backend.host_display_prefs import save_host_display_prefs
        return save_host_display_prefs(raw_prefs, replace=replace)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@router.get("/api/settings/check-port")
def check_port_route(request: Request, port: int = Query(..., ge=1024, le=65535)):
    # Level 3: Prevent unauthenticated remote port scanning oracle (SEC-06)
    verify_system_admin(request)
    current_port = getattr(request.app.state, "active_port", None) if request else None
    if current_port is None:
        try:
            port_file = get_runtime_dir() / "paperdana.port"
            if port_file.exists():
                current_port = int(port_file.read_text(encoding="utf-8").strip())
        except Exception as e:
            logger.debug("[CheckPort] port file read skipped: %s", e)
    if current_port is None:
        current_port = 8282

    if port == current_port:
        return {
            "port": port,
            "in_use": False,
            "available": True,
            "is_current": True,
            "message": "현재 Paperdana가 사용 중인 포트입니다. (사용 가능)"
        }

    in_use = is_port_in_use(port)
    return {
        "port": port,
        "in_use": in_use,
        "available": not in_use,
        "is_current": False,
        "message": f"포트 {port}번은 이미 다른 프로그램에서 사용 중입니다." if in_use else f"포트 {port}번은 사용 가능합니다."
    }

@router.post("/api/settings")
async def save_settings_route(request: Request):
    verify_system_admin(request)
    try:
        payload = await request.json()
        if not isinstance(payload, dict):
            raise HTTPException(status_code=400, detail="Invalid settings format, expected JSON object")

        if "server_port" in payload:
            try:
                target_port = int(payload["server_port"])
            except (ValueError, TypeError):
                raise HTTPException(status_code=400, detail="포트 번호는 유효한 숫자여야 합니다.")

            if not (1024 <= target_port <= 65535):
                raise HTTPException(status_code=400, detail="포트 번호는 1024에서 65535 사이여야 합니다.")

            current_port = getattr(request.app.state, "active_port", None)
            if current_port is None:
                try:
                    port_file = get_runtime_dir() / "paperdana.port"
                    if port_file.exists():
                        current_port = int(port_file.read_text(encoding="utf-8").strip())
                except Exception:
                    pass
            if current_port is None:
                current_port = 8282

            if target_port != current_port and await run_in_threadpool(is_port_in_use, target_port):  # PRF-01
                raise HTTPException(
                    status_code=400,
                    detail=f"포트 {target_port}번은 이미 다른 프로그램(또는 서비스)에서 사용 중입니다. 다른 포트 번호를 지정해주세요."
                )
            payload["server_port"] = target_port

        if "attachment_limit_warning_mb" in payload or "attachment_limit_block_mb" in payload:
            try:
                warn = int(payload.get("attachment_limit_warning_mb", 50))
                block = int(payload.get("attachment_limit_block_mb", 100))
            except (ValueError, TypeError):
                raise HTTPException(status_code=400, detail="용량 제한 수치는 정수여야 합니다.")
            if not (10 <= warn <= 500) or not (10 <= block <= 500):
                raise HTTPException(status_code=400, detail="용량 제한 설정은 10MB에서 500MB 사이여야 합니다.")
            if warn >= block:
                raise HTTPException(status_code=400, detail="경고 기준 용량은 불가 기준 용량 미만이어야 합니다.")
            payload["attachment_limit_warning_mb"] = warn
            payload["attachment_limit_block_mb"] = block

        from backend.db.system_repo import _is_masked_resubmission
        raw_new_tok = payload.get("access_token") if "access_token" in payload else None
        is_genuine_token_update = (
            isinstance(raw_new_tok, str)
            and bool(raw_new_tok.strip())
            and not _is_masked_resubmission("access_token", raw_new_tok)
        )

        updated = await run_in_threadpool(save_settings, payload)  # PRF-01: SQLite busy_timeout 대기를 이벤트 루프 밖에서
        current_port = _resolve_current_port(request, updated.get("server_port", 8282))
        masked_resp = _apply_settings_response_mask(updated, current_port)
        resp = JSONResponse(content=masked_resp)

        # SEC-04 (261107): access_token이 새로 변경/설정된 경우, 원시 비밀번호 대신 서버 발급 세션 ID를 pd_session에 설정
        if "access_token" in payload:
            if is_genuine_token_update:
                from backend.services.device_registry import create_session
                device_id = request.headers.get("x-paperdana-device-id", "")
                session_id = create_session(device_id, ttl=SESSION_COOKIE_MAX_AGE)
                resp.set_cookie(
                    key="pd_session",
                    value=session_id,
                    httponly=True,
                    samesite="lax",
                    secure=_is_request_https(request),
                    max_age=SESSION_COOKIE_MAX_AGE,
                    path="/"
                )
            elif raw_new_tok == "":
                resp.delete_cookie(key="pd_session", path="/")

        return resp
    except HTTPException:
        raise
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/api/settings/bundle/export")
async def export_settings_bundle_route(request: Request):
    """선택한 설정 탭을 묶음 JSON으로 내보냅니다 (Level 3-b)."""
    verify_system_admin(request)
    try:
        payload = await request.json()
        if not isinstance(payload, dict):
            raise HTTPException(status_code=400, detail="올바른 요청 형식이 아닙니다.")
        include_display = bool(payload.get("include_display", True))
        include_library = bool(payload.get("include_library", True))
        include_data = bool(payload.get("include_data", False))
        include_application = bool(payload.get("include_application", False))
        client_values = payload.get("client_values")
        if client_values is not None and not isinstance(client_values, dict):
            raise HTTPException(status_code=400, detail="브라우저 설정 형식이 올바르지 않습니다.")
        if not any((include_display, include_library, include_data, include_application)):
            raise HTTPException(status_code=400, detail="내보낼 항목을 하나 이상 선택해주세요.")

        from backend.services.settings_bundle_service import build_settings_bundle
        bundle = await run_in_threadpool(
            build_settings_bundle,
            include_display=include_display,
            include_library=include_library,
            include_data=include_data,
            include_application=include_application,
            client_values=client_values,
        )
        return JSONResponse(content=bundle)
    except HTTPException:
        raise
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/api/settings/bundle/preview")
async def preview_settings_bundle_route(request: Request):
    """가져올 설정 묶음의 탭별 변경 요약과 경고를 계산합니다 (상태 변경 없음, Level 3-b)."""
    verify_system_admin(request)
    try:
        payload = await request.json()
        if not isinstance(payload, dict):
            raise HTTPException(status_code=400, detail="올바른 요청 형식이 아닙니다.")
        bundle = payload.get("bundle")
        current_client = payload.get("current_client_values")

        from backend.services.settings_bundle_service import preview_settings_bundle
        summary = await run_in_threadpool(
            preview_settings_bundle,
            bundle,
            current_client_values=current_client,
        )
        return JSONResponse(content=summary)
    except HTTPException:
        raise
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/api/settings/bundle/import")
async def import_settings_bundle_route(request: Request):
    """검증된 설정 묶음을 선택한 탭별로 적용합니다 (Level 3-b)."""
    verify_system_admin(request)
    try:
        payload = await request.json()
        if not isinstance(payload, dict):
            raise HTTPException(status_code=400, detail="올바른 요청 형식이 아닙니다.")
        bundle = payload.get("bundle")
        apply_display = bool(payload.get("apply_display", True))
        apply_library = bool(payload.get("apply_library", True))
        apply_data = bool(payload.get("apply_data", False))
        apply_application = bool(payload.get("apply_application", False))
        if not any((apply_display, apply_library, apply_data, apply_application)):
            raise HTTPException(status_code=400, detail="가져올 항목을 하나 이상 선택해주세요.")

        from backend.services.settings_bundle_service import apply_settings_bundle
        result = await run_in_threadpool(
            apply_settings_bundle,
            bundle,
            apply_display=apply_display,
            apply_library=apply_library,
            apply_data=apply_data,
            apply_application=apply_application,
        )
        updated_settings = result["settings"]
        current_port = _resolve_current_port(request, updated_settings.get("server_port", 8282))
        masked = _apply_settings_response_mask(updated_settings, current_port)
        return JSONResponse(content={
            "status": "success",
            "applied_sections": result["applied_sections"],
            "settings": masked,
            "client_values": result["client_values"],
            "requires_restart": result["requires_restart"],
            "citation_merge": result["citation_merge"],
            "filename_merge": result["filename_merge"],
        })
    except HTTPException:
        raise
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/api/auth/verify")
def verify_auth_token_route(request: Request, payload: Optional[Dict[str, Any]] = None):
    token = None
    if payload and isinstance(payload, dict):
        token = payload.get("token")
    verify_system_admin(request, token=token, debounce_failure=False)
    return {"valid": True, "success": True, "message": "인증에 성공했습니다."}

_SYNC_STATUS_CACHE_LOCK = threading.Lock()
_SYNC_STATUS_CACHES: Dict[str, Tuple[tuple, int, int]] = {}
_SYNC_STATUS_CACHE_MAX_LIBRARIES = 16


def _peek_sync_status_cache(stat_key: tuple) -> Optional[tuple]:
    if stat_key[2] <= 0:
        return None
    db_key = str(stat_key[0])
    with _SYNC_STATUS_CACHE_LOCK:
        entry = _SYNC_STATUS_CACHES.get(db_key)
        if entry is not None and entry[0] == stat_key:
            return (entry[1], entry[2])
    return None


def _store_sync_status_cache(stat_key: tuple, count: int, change_seq: int) -> None:
    if stat_key[2] <= 0:
        return
    db_key = str(stat_key[0])
    with _SYNC_STATUS_CACHE_LOCK:
        if len(_SYNC_STATUS_CACHES) >= _SYNC_STATUS_CACHE_MAX_LIBRARIES and db_key not in _SYNC_STATUS_CACHES:
            _SYNC_STATUS_CACHES.pop(next(iter(_SYNC_STATUS_CACHES)), None)
        _SYNC_STATUS_CACHES[db_key] = (stat_key, count, change_seq)


@router.get("/api/system/sync-status")
async def get_sync_status_route():
    """Returns lightweight sync epoch (monotonic library_change_seq), client modifier ID, and paper count for multi-device background refresh."""
    from starlette.concurrency import run_in_threadpool
    from backend.config import DB_PATH
    from backend.db.connection import get_connection, get_db_cache_epoch, is_library_read_only
    from backend.db.system_repo import get_or_create_library_id
    from backend.main import get_last_modifying_client_id

    epoch = 0.0
    change_seq = 0
    count = 0
    try:
        stat_key = get_db_cache_epoch(DB_PATH)
        cached = _peek_sync_status_cache(stat_key)
        if cached is not None:
            count, change_seq = cached
            epoch = float(change_seq)
        else:
            def _read_sync():
                c_val = 0
                s_val = 0
                with closing(get_connection()) as conn:
                    cursor = conn.cursor()
                    cursor.execute("SELECT COUNT(*) FROM papers WHERE is_deleted = 0")
                    row = cursor.fetchone()
                    if row:
                        c_val = row[0] or 0
                    cursor.execute("SELECT value FROM settings WHERE key = 'library_change_seq'")
                    seq_row = cursor.fetchone()
                    if seq_row and seq_row[0] is not None:
                        try:
                            s_val = int(seq_row[0])
                        except (ValueError, TypeError):
                            s_val = 0
                return c_val, s_val

            count, change_seq = await run_in_threadpool(_read_sync)
            epoch = float(change_seq)
            _store_sync_status_cache(stat_key, count, change_seq)
    except Exception as e:
        logger.debug("[SyncStatus] DB inspection skipped: %s", e)

    return {
        "library_id": get_or_create_library_id(),
        "library_epoch": epoch,
        "library_change_seq": change_seq,
        "last_client_id": get_last_modifying_client_id(),
        "total_papers": count,
        "read_only": is_library_read_only()
    }

# ==============================================================================
# System Version, GitHub Update Check & Remote Updater API Endpoints

# ==============================================================================
@router.get("/api/system/version")
def get_system_version_route(request: Request = None):
    from backend import version as _ver_mod
    from backend.server_config import get_update_repo
    settings = get_all_settings()
    is_admin_caller = (
        True
        if request is None
        else (is_local_same_pc(request) or get_request_auth_role(request) in ("local", "admin"))
    )
    token = settings.get("github_token", "").strip()
    masked_token = _mask_github_token(token)
    repo = get_update_repo()
    local_notes = list(getattr(_ver_mod, "__release_notes__", ()) or ())
    resp = {
        "version": _ver_mod.__version__,
        "build": _ver_mod.__build__,
        "status": __status__,
        "title": __title__,
        "description": __description__,
        "release_notes": local_notes,
        "releases_url": _build_releases_url(repo) if is_admin_caller else _build_releases_url("the-papercompany/Paperdana"),
    }
    if is_admin_caller:
        resp["has_token"] = bool(token)
        resp["token_masked"] = masked_token
        resp["repo"] = repo
    return resp

_cached_wan_ip = None
_cached_wan_ip_time = 0.0
_cached_wan_ip_fail_time = 0.0

def _resolve_active_server_port(request: Request, settings: Dict[str, Any]) -> int:
    """트레이 자동 폴백 포트(app.state.active_port)가 있으면 우선 사용하고, 없으면 설정 포트를 반환한다 (SEC-P1-01)."""
    app_obj = getattr(request, "app", None)
    state_obj = getattr(app_obj, "state", None) if app_obj is not None else None
    active_port = getattr(state_obj, "active_port", None) if state_obj is not None else None
    try:
        if active_port and 1 <= int(active_port) <= 65535:
            return int(active_port)
    except (TypeError, ValueError):
        pass
    try:
        return int(settings.get("server_port", 8282) or 8282)
    except (TypeError, ValueError):
        return 8282


@router.get("/api/system/network-info")
def get_system_network_info(request: Request):
    """
    서버의 로컬 네트워크 IP(사설 LAN) 및 공인 IP(외부 WAN), 클라이언트 접속 IP 및 접속 관계를 반환합니다.
    """
    import urllib.request

    global _cached_wan_ip, _cached_wan_ip_time, _cached_wan_ip_fail_time

    server_ips = set()
    try:
        hostname = socket.gethostname()
        for ip in socket.gethostbyname_ex(hostname)[2]:
            if not ip.startswith("127."):
                server_ips.add(ip)
    except Exception as e:
        logger.debug("[NetworkInfo] hostname lookup skipped: %s", e)

    primary_lan_ip = "127.0.0.1"
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        primary_lan_ip = s.getsockname()[0]
        server_ips.add(primary_lan_ip)
        s.close()
    except Exception as e:
        logger.debug("[NetworkInfo] primary LAN probe skipped: %s", e)

    if not server_ips:
        server_ips.add("127.0.0.1")

    hide_public_ip = os.environ.get("PAPERDANA_HIDE_PUBLIC_IP", "").strip() == "1"

    state_obj = getattr(request, "state", None)
    raw_peer = getattr(state_obj, "raw_peer_ip", None) if state_obj else None
    peer_ip = (raw_peer if raw_peer is not None else (request.client.host if request.client and request.client.host else "127.0.0.1")).strip()
    is_loopback_peer = peer_ip in ("127.0.0.1", "::1", "localhost")
    is_private_peer = False
    try:
        peer_obj = ipaddress.ip_address(peer_ip)
        is_loopback_peer = is_loopback_peer or peer_obj.is_loopback
        is_private_peer = peer_obj.is_private
    except ValueError as e:
        logger.debug("[NetworkInfo] peer IP parse skipped: %s", e)

    has_proxy_headers = any(request.headers.get(h) for h in _PROXY_FORWARDING_HEADERS)
    is_trusted_host = _is_trusted_local_host(request.headers.get("host"))

    # 소켓 연결 주체가 신뢰된 프록시(루프백·Docker 브리지·PAPERDANA_TRUSTED_PROXIES)일 때만 포워딩 헤더 신뢰 (SEC-09)
    from backend.routers.common import is_trusted_proxy_peer
    forwarded_ip = None
    if is_trusted_proxy_peer(peer_ip):
        cf_ip = request.headers.get("cf-connecting-ip")
        xff = request.headers.get("x-forwarded-for")
        x_real = request.headers.get("x-real-ip")
        if cf_ip and cf_ip.strip():
            forwarded_ip = cf_ip.strip()
        elif xff and xff.split(",")[0].strip():
            forwarded_ip = xff.split(",")[0].strip()
        elif x_real and x_real.strip():
            forwarded_ip = x_real.strip()

    client_ip = forwarded_ip or peer_ip

    # 포워딩 헤더가 없고 신뢰할 수 있는 로컬/LAN Host로 직접 접속한 경우만 same_pc / private_network 인정
    is_same_pc = (
        not has_proxy_headers
        and is_trusted_host
        and (is_loopback_peer or client_ip in server_ips)
    )

    is_private_network = False
    if not has_proxy_headers and is_trusted_host:
        try:
            cip_obj = ipaddress.ip_address(client_ip)
            is_private_network = cip_obj.is_private or cip_obj.is_loopback
        except Exception as e:
            logger.debug("[NetworkInfo] IP classification skipped: %s", e)

    is_trusted_network = is_same_pc or is_private_network

    # Fetch/Cache Public WAN IP (skip external lookup when hidden or masked for external remote callers)
    now = time.time()
    wan_ip = None
    if not hide_public_ip and is_trusted_network:
        if _cached_wan_ip and (now - _cached_wan_ip_time < 600):
            wan_ip = _cached_wan_ip
        elif now - _cached_wan_ip_fail_time >= 60:
            wan_ip_probes = (
                ("https://api.ipify.org?format=json", True),
                ("https://api64.ipify.org?format=json", True),
                ("https://checkip.amazonaws.com", False),
            )
            for probe_url, is_json in wan_ip_probes:
                try:
                    req = urllib.request.Request(probe_url, headers={"User-Agent": "Paperdana"})
                    with urllib.request.urlopen(req, timeout=2.5) as resp:
                        raw_body = resp.read(4096).decode("utf-8", errors="replace").strip()
                        candidate = (json.loads(raw_body).get("ip") if is_json else raw_body) or ""
                        candidate = str(candidate).strip()
                        if candidate:
                            ipaddress.ip_address(candidate)
                            wan_ip = candidate
                            _cached_wan_ip = wan_ip
                            _cached_wan_ip_time = now
                            break
                except Exception as e:
                    logger.debug("[NetworkInfo] Public WAN IP probe failed (%s): %s", probe_url, e)
            if not wan_ip:
                _cached_wan_ip_fail_time = now

    if is_same_pc:
        connection_type = "same_pc"
        connection_label = "로컬 접속 (서버와 같은 PC)"
        badge_class = "badge-same-pc"
    elif is_private_network:
        connection_type = "same_network"
        connection_label = "내부 접속 (서버와 같은 네트워크)"
        badge_class = "badge-same-network"
    else:
        connection_type = "external"
        connection_label = "외부 접속 (서버와 다른 네트워크)"
        badge_class = "badge-external"

    settings = get_all_settings()
    current_port = _resolve_active_server_port(request, settings)

    chosen_lan = primary_lan_ip if primary_lan_ip != "127.0.0.1" else (list(server_ips)[0] if server_ips else "127.0.0.1")

    client_lan = client_ip
    client_wan = wan_ip if (is_same_pc or is_private_network) else client_ip
    if is_same_pc:
        client_lan = chosen_lan
        client_wan = wan_ip or "오류: 확인 불가"
    elif is_private_network:
        client_lan = client_ip
        client_wan = wan_ip or "내부망 접속"
    else:
        client_lan = "확인 불가"
        if forwarded_ip is None and (is_loopback_peer or is_private_peer):
            client_wan = "확인 불가"
        else:
            client_wan = client_ip

    is_fw_allowed = False
    try:
        from backend.utils.firewall import is_firewall_rule_active
        is_fw_allowed = is_firewall_rule_active(int(current_port))
    except Exception as e:
        logger.debug("[NetworkInfo] firewall check skipped: %s", e)

    is_local_req = is_local_same_pc(request)
    is_trusted_network = is_same_pc or is_private_network
    return {
        "server_lan_ip": chosen_lan if is_trusted_network else "비공개",
        "server_wan_ip": "비공개" if hide_public_ip else ((wan_ip or "오류: 확인 불가") if is_trusted_network else "비공개"),
        "server_ip": chosen_lan if is_trusted_network else "비공개",
        "server_all_ips": sorted(list(server_ips)) if is_local_req else [],
        "client_lan_ip": client_lan,
        "client_wan_ip": "비공개" if (hide_public_ip and (is_same_pc or is_private_network)) else client_wan,
        "client_ip": client_ip if is_trusted_network else client_wan,
        "server_port": current_port,
        "connection_type": connection_type,
        "connection_label": connection_label,
        "badge_class": badge_class,
        "is_firewall_allowed": is_fw_allowed,
        "server_lan_url": f"http://{chosen_lan}:{current_port}" if is_trusted_network else "비공개"
    }

@router.get("/api/system/connected-devices")
def get_connected_devices_route(request: Request):
    """현재 Paperdana 서버에 접속 중인 기기 목록(본체 PC, 동일 LAN 기기, 외부 접속 기기)을 반환합니다.

    보안/프라이버시 격리: 무암호 원격(allow_remote_no_auth, 체험판 tryout 등) 비인증 방문자 또는
    PAPERDANA_HIDE_PUBLIC_IP=1 원격 환경에서는 타인의 기기 목록과 공인 IP가 노출되지 않도록
    요청자 본인 기기만 반환합니다.
    """
    device_id = request.headers.get("x-paperdana-device-id", "")
    from backend.services.device_registry import get_active_devices, touch_device
    if device_id:
        touch_device(request, device_id)

    hide_public_ip = os.environ.get("PAPERDANA_HIDE_PUBLIC_IP", "").strip() == "1"
    is_local = is_local_same_pc(request)
    can_view_all_devices = is_local or (not hide_public_ip and has_valid_system_admin_auth(request))

    return get_active_devices(
        current_device_id=device_id,
        only_current_device=not can_view_all_devices,
        mask_ip=(hide_public_ip and not is_local),
    )

@router.post("/api/system/heartbeat")
def post_heartbeat_route(request: Request):
    """클라이언트 기기의 활성 상태를 갱신합니다 (Zero-I/O in-memory ping)."""
    device_id = request.headers.get("x-paperdana-device-id", "")
    if device_id:
        from backend.services.device_registry import touch_device
        touch_device(request, device_id)
    return {"status": "ok"}

@router.post("/api/system/connected-devices/disconnect-all")
def disconnect_all_other_devices_route(request: Request):
    """현재 기기 및 서버 본체 PC를 제외한 다른 모든 기기의 연결 세션을 즉시 해제합니다."""
    # SEC-02 (261107): 기기 해제는 시스템 관리 작업 — 아무 원격 기기나 다른 기기를 끊지 못하게 한다.
    verify_system_admin(request)
    device_id = request.headers.get("x-paperdana-device-id", "")
    from backend.services.device_registry import revoke_all_other_devices
    count = revoke_all_other_devices(current_device_id=device_id)
    return {"success": True, "disconnected_count": count}

@router.post("/api/system/connected-devices/{target_device_id}/disconnect")
def disconnect_single_device_route(target_device_id: str, request: Request):
    """지정한 기기의 연결 세션을 즉시 해제합니다. 본체 PC 및 현재 기기는 해제할 수 없습니다."""
    verify_system_admin(request)  # SEC-02 (261107)
    current_device_id = request.headers.get("x-paperdana-device-id", "")
    if target_device_id == current_device_id:
        raise HTTPException(status_code=400, detail="현재 사용 중인 기기는 연결을 해제할 수 없습니다.")
    from backend.services.device_registry import revoke_device
    ok = revoke_device(target_device_id)
    if not ok:
        raise HTTPException(status_code=400, detail="서버 PC이거나 해제할 수 없는 기기입니다.")
    return {"success": True, "device_id": target_device_id}

@router.post("/api/system/firewall/toggle")
def toggle_firewall_route(request: Request):
    if not is_local_same_pc(request):
        raise HTTPException(status_code=403, detail="방화벽 규칙 변경(UAC 승인)은 서버 PC 접속 시에만 수행할 수 있습니다.")
    settings = get_all_settings()
    current_port = _resolve_active_server_port(request, settings)
    from backend.utils.firewall import is_firewall_rule_active, set_firewall_rule_sync
    is_active = is_firewall_rule_active(current_port)
    target_enable = not is_active
    # SEC-05 / D-2 (261107): LAN 직접 접속은 접속 비밀번호가 설정된 경우에만 켤 수 있다.
    if target_enable and not get_configured_access_token():
        raise HTTPException(status_code=400, detail=LAN_REQUIRES_PASSWORD_DETAIL)
    success = set_firewall_rule_sync(current_port, target_enable)
    new_state = is_firewall_rule_active(current_port)
    if success:
        try:
            save_settings({"allow_lan_direct": bool(new_state)})
        except Exception as e:
            logger.debug("[Firewall] save allow_lan_direct skipped: %s", e)
    return {
        "success": success,
        "is_firewall_allowed": new_state,
        "port": current_port,
        "message": (
            f"방화벽 인바운드 허용 완료! (포트 {current_port})"
            if new_state
            else f"방화벽 규칙이 해제되었습니다. (포트 {current_port} 차단)"
        ) if success else "관리자 권한(UAC) 승인이 취소되었습니다."
    }

_R2_LATEST_JSON_URL = "https://downloads.paperdana.com/latest.json"
_R2_VERSION_RE = re.compile(r"^\d+\.\d+\.\d+$")


def _is_windows_setup_install(base_dir: Path) -> bool:
    """Windows 공식 설치기(Setup .exe) 레이아웃인지 판별한다 (AUD-P1-02)."""
    if sys.platform != "win32":
        return False
    try:
        if base_dir.name.lower() != "app":
            return False
        parent = base_dir.parent
        return (
            (parent / "Uninstall-Paperdana.exe").is_file()
            or (parent / "runtime" / "python").is_dir()
            or (base_dir / "Paperdana.exe").is_file()
        )
    except Exception:
        return False


def _is_macos_app_bundle(base_dir: Path) -> bool:
    """macOS .app 번들(Paperdana.app/Contents/Resources/app) 레이아웃인지 판별한다."""
    if sys.platform != "darwin":
        return False
    if os.environ.get("PAPERDANA_MACOS_APP") == "1":
        return True
    try:
        resolved = base_dir.resolve()
        parts_lower = [p.lower() for p in resolved.parts]
        return any(p.endswith(".app") for p in parts_lower) and "contents" in parts_lower
    except Exception:
        return False


def _parse_semver_tuple(v_str: str) -> Tuple[int, ...]:
    """'X.Y.Z' 형식의 시맨틱 버전을 비교 가능한 정수 튜플로 변환한다."""
    try:
        return tuple(int(x) for x in str(v_str or "").strip().lstrip("vV").split("."))
    except Exception:
        return (0, 0, 0)


def _normalize_release_notes_list(raw_notes: Any) -> List[str]:
    notes: List[str] = []
    if isinstance(raw_notes, list):
        for item in raw_notes:
            s = str(item or "").strip()
            if s:
                notes.append(s[:200])
            if len(notes) >= 10:
                break
    return notes


def _fetch_r2_latest_release_payload(req_lib) -> Optional[Dict[str, Any]]:
    """Cloudflare R2 공식 배포 메타(`downloads.paperdana.com/latest.json`)를 조회·정규화한다."""
    r2_url = f"{_R2_LATEST_JSON_URL}?_t={int(time.time())}"
    r2_headers = {
        "User-Agent": "Paperdana-Updater/1.0",
        "Accept": "application/json",
        "Cache-Control": "no-cache, no-store, must-revalidate",
        "Pragma": "no-cache",
    }
    resp = req_lib.get(r2_url, headers=r2_headers, timeout=8.0)
    if resp.status_code != 200:
        return None
    data = resp.json()
    if not isinstance(data, dict):
        return None

    ver_raw = str(data.get("version") or "").strip().lstrip("vV")
    ver = ver_raw if _R2_VERSION_RE.match(ver_raw) else ""
    bld = str(data.get("build") or "").strip()
    notes = _normalize_release_notes_list(data.get("release_notes"))

    store_ver_raw = str(data.get("msstore_version") or "").strip().lstrip("vV")
    store_ver = store_ver_raw if _R2_VERSION_RE.match(store_ver_raw) else ""
    store_updated_at = str(data.get("msstore_updated_at") or "").strip()
    explicit_store_notes = _normalize_release_notes_list(data.get("msstore_release_notes"))
    if explicit_store_notes:
        store_notes = explicit_store_notes
    elif store_ver and ver and store_ver == ver:
        # Store 게시 버전이 .exe 최신 버전과 일치할 때만 release_notes를 공유한다.
        store_notes = list(notes)
    else:
        store_notes = []

    return {
        "version": ver,
        "build": bld,
        "release_notes": notes,
        "msstore_version": store_ver,
        "msstore_updated_at": store_updated_at,
        "msstore_release_notes": store_notes,
    }


def _fetch_r2_latest_release_meta(req_lib) -> tuple[Optional[str], str, List[str]]:
    """Cloudflare R2 공식 배포 메타(`downloads.paperdana.com/latest.json`)에서 최신 .exe 버전 정보를 조회한다."""
    payload = _fetch_r2_latest_release_payload(req_lib)
    if not payload or not payload["version"]:
        return None, "", []
    return payload["version"], payload["build"], payload["release_notes"]


def check_update_status(active_token: str = "") -> dict:
    """원격 저장소(raw.githubusercontent.com → GitHub API → 공식 R2 폴백)에서 최신 버전을 확인한다.
    웹 라우트(/api/system/check-update)와 시스템 트레이(tray_app.py)가 단일 진실원으로 공유한다.
    MSIX(msstore) 배포판은 Store 심사 시차 보호를 위해 R2 latest.json의 msstore_version만 별도 비교한다.
    """
    from backend.config import is_store_distribution, get_store_pdp_url
    from backend.version import __version__, __build__
    from backend.server_config import DEFAULT_GITHUB_REPO, get_update_repo

    update_repo = get_update_repo()
    is_default_repo = update_repo.strip().lower() == DEFAULT_GITHUB_REPO.lower()
    releases_url = _build_releases_url(update_repo)

    if is_store_distribution():
        store_url = get_store_pdp_url()
        store_remote_ver = ""
        store_notes: List[str] = []
        update_source = ""
        try:
            import requests as req_lib
            payload = _fetch_r2_latest_release_payload(req_lib)
            if payload:
                update_source = "r2_msstore"
                store_remote_ver = payload.get("msstore_version") or ""
                store_notes = list(payload.get("msstore_release_notes") or [])
        except Exception as store_exc:
            logger.debug("[UpdateCheck] MSIX R2 msstore_version lookup skipped: %s", store_exc)

        has_store_update = bool(
            store_remote_ver
            and _parse_semver_tuple(store_remote_ver) > _parse_semver_tuple(__version__)
        )
        return {
            "success": True,
            "has_update": has_store_update,
            "managed_by_store": True,
            "can_auto_update": False,
            "distribution_channel": "msstore",
            "update_source": update_source,
            "current_version": __version__,
            "current_build": __build__,
            "remote_version": store_remote_ver or __version__,
            "remote_build": "" if store_remote_ver else __build__,
            "release_notes": store_notes if has_store_update else [],
            "releases_url": releases_url,
            "store_url": store_url,
            "latest_commit_message": "",
            "latest_commit_date": "",
            "token_saved": False,
            "message": (
                f"Microsoft Store에 새 버전(v{store_remote_ver})이 출시되었습니다!"
                if has_store_update
                else "이 앱은 Microsoft Store를 통해 자동으로 업데이트됩니다."
            ),
        }

    stored_token = ""
    try:
        stored_token = str(get_all_settings().get("github_token", "") or "").strip()
    except Exception:
        from backend.server_config import get_server_setting
        stored_token = str(get_server_setting("github_token", "") or "").strip()
    active_token = (active_token or "").strip() or stored_token

    remote_ver = None
    remote_bld = ""
    remote_release_notes: List[str] = []
    commit_msg = ""
    commit_date = ""

    # Strategy 1: Use local Git only when BASE_DIR itself is a Git checkout
    git_success = False
    update_source = ""
    git_exe = find_git_executable() or "git"
    if (BASE_DIR / ".git").exists():
        try:
            subprocess.run([git_exe, "fetch", "origin", "main", "--prune"], cwd=str(BASE_DIR), capture_output=True, timeout=12)
            show_res = subprocess.run([git_exe, "show", "origin/main:backend/version.py"], cwd=str(BASE_DIR), capture_output=True, text=True, encoding="utf-8", timeout=5)
            if show_res.returncode == 0 and show_res.stdout:
                remote_ver, remote_bld, remote_release_notes = _parse_version_py_source(show_res.stdout)
                git_success = True
                if remote_ver:
                    update_source = "git"
        except Exception:
            git_success = False

    # Strategy 2: Rate-limit-free raw.githubusercontent.com -> GitHub REST API -> official R2 latest.json fallback
    api_error_detail = None
    token_auto_saved = False
    api_headers: dict = {}
    if not git_success or not remote_ver:
        import requests as req_lib
        try:
            clean_token = active_token if (active_token and re.match(r'^[A-Za-z0-9_.-]+$', active_token)) else ""
            raw_headers = {
                "User-Agent": "Paperdana-Updater/1.0",
                "Cache-Control": "no-cache, no-store, must-revalidate",
                "Pragma": "no-cache",
            }
            if clean_token:
                raw_headers["Authorization"] = f"Bearer {clean_token}"

            # 2-a. Primary: raw.githubusercontent.com (no 60 req/hr shared NAT IP rate limit)
            raw_url = f"https://raw.githubusercontent.com/{update_repo}/main/backend/version.py?_t={int(time.time())}"
            try:
                raw_resp = req_lib.get(raw_url, headers=raw_headers, timeout=8.0)
                if clean_token and raw_resp.status_code in (401, 403, 404):
                    raw_headers_noauth = {k: v for k, v in raw_headers.items() if k != "Authorization"}
                    raw_resp = req_lib.get(raw_url, headers=raw_headers_noauth, timeout=8.0)
                    if raw_resp.status_code == 200:
                        clean_token = ""
                if raw_resp.status_code == 200:
                    raw_code = raw_resp.text or ""
                    remote_ver, remote_bld, remote_release_notes = _parse_version_py_source(raw_code)
                    if remote_ver:
                        update_source = "github"
            except Exception as raw_exc:
                logger.debug("[UpdateCheck] raw.githubusercontent.com lookup failed: %s", raw_exc)

            api_headers = {"User-Agent": "Paperdana-Updater/1.0", "Accept": "application/vnd.github.v3+json"}
            if clean_token:
                api_headers["Authorization"] = f"Bearer {clean_token}"

            # 2-b. Fallback: GitHub REST API (for private repos or if raw URL failed)
            if not remote_ver:
                api_url = f"https://api.github.com/repos/{update_repo}/contents/backend/version.py"
                resp = req_lib.get(api_url, headers=api_headers, timeout=8.0)
                if clean_token and resp.status_code == 401:
                    api_headers.pop("Authorization", None)
                    clean_token = ""
                    resp = req_lib.get(api_url, headers=api_headers, timeout=8.0)
                if resp.status_code == 200:
                    data = resp.json()
                    if data.get("content"):
                        raw_code = base64.b64decode(data["content"]).decode("utf-8", errors="ignore")
                        remote_ver, remote_bld, remote_release_notes = _parse_version_py_source(raw_code)
                        if remote_ver:
                            update_source = "github"
                elif resp.status_code == 401:
                    api_error_detail = "GitHub 토큰 인증 실패 (유효하지 않거나 만료된 Personal Access Token입니다)."
                elif resp.status_code == 403:
                    api_error_detail = "GitHub API 호출 한도 초과이거나 접근 권한이 부족합니다."
                elif resp.status_code == 404:
                    api_error_detail = "저장소를 찾을 수 없습니다. 비공개(Private) 저장소인 경우 유효한 GitHub 토큰이 필요합니다."
                else:
                    api_error_detail = f"GitHub API 응답 오류 (HTTP {resp.status_code})"
        except Exception as e:
            if not remote_ver:
                api_error_detail = f"원격 버전 정보를 확인하지 못했습니다: {e}"

        # 2-c. Official R2 fallback (downloads.paperdana.com/latest.json) when GitHub is unavailable
        if not remote_ver and is_default_repo:
            try:
                r2_ver, r2_bld, r2_notes = _fetch_r2_latest_release_meta(req_lib)
                if r2_ver:
                    remote_ver = r2_ver
                    remote_bld = r2_bld
                    remote_release_notes = r2_notes
                    api_error_detail = None
                    update_source = "r2"
            except Exception as r2_exc:
                logger.debug("[UpdateCheck] R2 latest.json fallback failed: %s", r2_exc)

    if not remote_ver:
        return {
            "success": False,
            "error": api_error_detail or "원격 버전 정보를 파싱할 수 없습니다.",
            "current_version": __version__,
            "current_build": __build__,
            "releases_url": releases_url,
        }

    # Version comparison
    cur_tuple = _parse_semver_tuple(__version__)
    rem_tuple = _parse_semver_tuple(remote_ver)

    has_update = False
    if rem_tuple > cur_tuple:
        has_update = True
    elif rem_tuple == cur_tuple:
        if remote_bld and __build__ and str(remote_bld) > str(__build__):
            has_update = True

    effective_source = update_source or "github"
    can_auto_update = True
    if _is_macos_app_bundle(BASE_DIR):
        can_auto_update = False
    elif effective_source == "r2":
        can_auto_update = _is_windows_setup_install(BASE_DIR)

    return {
        "success": True,
        "has_update": has_update,
        "update_source": effective_source,
        "can_auto_update": can_auto_update,
        "download_url": "https://paperdana.com",
        "current_version": __version__,
        "current_build": __build__,
        "remote_version": remote_ver,
        "remote_build": remote_bld,
        "release_notes": remote_release_notes,
        "releases_url": releases_url,
        "latest_commit_message": commit_msg,
        "latest_commit_date": commit_date,
        "token_saved": token_auto_saved,
        "message": f"새 버전(v{remote_ver})이 있습니다!" if has_update else "현재 최신 버전을 사용 중입니다."
    }


@router.get("/api/system/check-update")
def check_update_route(request: Request):
    verify_system_admin(request)
    hdr_token = (request.headers.get("x-github-token") or "").strip()
    clean_query_token = hdr_token if (hdr_token and "*" not in hdr_token) else ""
    return check_update_status(active_token=clean_query_token)


class VerifyUpdateRepoBody(BaseModel):
    repo: str = ""
    github_token: str = ""


@router.post("/api/system/verify-update-repo")
def verify_update_repo_route(body: VerifyUpdateRepoBody, request: Request):
    """커스텀 업데이트 저장소와 GitHub 토큰으로 실제 접근 가능 여부를 검증한다 (Level 3-b)."""
    verify_system_admin(request)
    from backend.server_config import sanitize_github_repo

    raw_repo = str(body.repo or "").strip()
    if raw_repo.lower().startswith(("https://github.com/", "http://github.com/")):
        parts = [p for p in urlsplit(raw_repo).path.strip("/").split("/") if p]
        if len(parts) >= 2:
            raw_repo = f"{parts[0]}/{parts[1].removesuffix('.git')}"
    repo = sanitize_github_repo(raw_repo)
    if not raw_repo:
        return {"success": True, "accessible": False, "repo": "", "message": "저장소 주소를 입력"}
    if not repo:
        return {"success": True, "accessible": False, "repo": "", "message": "owner/repo 형식으로 입력"}

    settings = get_all_settings()
    stored_token = str(settings.get("github_token") or "").strip()
    raw_tok = str(body.github_token or "").strip()
    provided_token = "" if (not raw_tok or "*" in raw_tok) else raw_tok
    active_token = provided_token or stored_token
    clean_token = active_token if (active_token and re.match(r"^[A-Za-z0-9_.-]+$", active_token)) else ""

    headers = {
        "User-Agent": "Paperdana-Updater/1.0",
        "Accept": "application/vnd.github.v3+json",
    }
    if clean_token:
        headers["Authorization"] = f"Bearer {clean_token}"

    try:
        import requests as req_lib
        api_url = f"https://api.github.com/repos/{repo}/contents/backend/version.py"
        resp = req_lib.get(api_url, headers=headers, timeout=8.0)
        if resp.status_code == 200:
            data = resp.json()
            remote_ver = ""
            if isinstance(data, dict) and data.get("content"):
                raw_code = base64.b64decode(data["content"]).decode("utf-8", errors="ignore")
                ver, _, _ = _parse_version_py_source(raw_code)
                remote_ver = ver or ""
            msg = f"접근 가능 (v{remote_ver})" if remote_ver else "접근 가능"
            return {"success": True, "accessible": True, "repo": repo, "version": remote_ver, "message": msg}
        if resp.status_code == 401:
            return {"success": True, "accessible": False, "repo": repo, "message": "토큰 인증 실패"}
        if resp.status_code == 403:
            return {"success": True, "accessible": False, "repo": repo, "message": "접근 권한 부족 또는 요청 한도 초과"}
        if resp.status_code == 404:
            msg = "저장소를 찾을 수 없거나 토큰 · 권한 필요" if clean_token else "저장소를 찾을 수 없거나 토큰 필요"
            return {"success": True, "accessible": False, "repo": repo, "message": msg}
        return {"success": True, "accessible": False, "repo": repo, "message": f"연결 실패 (HTTP {resp.status_code})"}
    except Exception as exc:
        logger.debug("[UpdateRepoVerify] lookup failed for %s: %s", repo, exc)
        return {"success": True, "accessible": False, "repo": repo, "message": "네트워크 연결 실패"}

def find_git_executable() -> Optional[str]:
    g = shutil.which("git")
    if g:
        return g
    candidates = [
        r"C:\Program Files\Git\cmd\git.exe",
        r"C:\Program Files (x86)\Git\cmd\git.exe",
        os.path.expandvars(r"%LOCALAPPDATA%\Programs\Git\cmd\git.exe"),
        os.path.expandvars(r"%ProgramFiles%\Git\cmd\git.exe"),
    ]
    for c in candidates:
        if os.path.isfile(c):
            return c
    return None

def _backup_and_unlock_vault_before_exit() -> None:
    """프로세스 종료 직전 마운트된 모든 서재의 DB 자동 백업·WAL 체크포인트·서재 잠금을 안전하게 정리한다."""
    try:
        from backend.library_runtime import runtime_manager
        if runtime_manager.list_mounted():
            runtime_manager.shutdown_all()
            return
    except Exception as e:
        logger.debug("[Shutdown] runtime_manager.shutdown_all skipped: %s", e)
    try:
        from backend.database import maybe_create_auto_backup
        from backend.db.connection import checkpoint_and_close_wal
        from backend.config import DB_PATH
        from backend.vault_lock import get_library_lock_path, read_library_lock
        if not is_library_read_only():
            maybe_create_auto_backup(min_interval_sec=0, force_if_modified=True)
            checkpoint_and_close_wal(DB_PATH)
            lock_path = get_library_lock_path()
            existing = read_library_lock()
            if existing and existing.get("instance_id") == SERVER_INSTANCE_ID:
                lock_path.unlink(missing_ok=True)
    except Exception as e:
        logger.debug("[Shutdown] vault lock cleanup skipped: %s", e)


def _cleanup_tray_and_runtime_before_exit() -> Path:
    """트레이 아이콘·단일 인스턴스 뮤텍스 및 PID/PORT 파일을 정리한다."""
    try:
        from backend.tray_app import release_single_instance_mutex, stop_active_tray_icon
        stop_active_tray_icon()
        release_single_instance_mutex()
    except Exception as e:
        logger.debug("[Shutdown] tray mutex/icon cleanup skipped: %s", e)

    rt_dir = get_runtime_dir()
    try:
        (rt_dir / "paperdana.port").unlink(missing_ok=True)
        (rt_dir / "paperdana.pid").unlink(missing_ok=True)
    except Exception as e:
        logger.debug("[Shutdown] port/pid cleanup skipped: %s", e)
    return rt_dir


def _prepare_clean_shutdown_before_exit() -> Path:
    """프로세스 종료 직전 DB 자동 백업, 서재 잠금 해제, 트레이 아이콘 정리, 단일 인스턴스 뮤텍스 및 PID/PORT 파일을 정리한다."""
    _backup_and_unlock_vault_before_exit()
    return _cleanup_tray_and_runtime_before_exit()


def spawn_fresh_tray_app():
    """Starts a fresh backend/tray_app.py process with --restart flag and exits current process."""
    if os.environ.get("PAPERDANA_TESTING") == "1":
        # In automated test environments, suppress physical process termination and tray respawn (AUD-01)
        return

    tray_script = BASE_DIR / "backend" / "tray_app.py"
    python_exe = sys.executable

    if sys.platform != "win32":
        # Linux / Docker 컨테이너 환경에서는 트레이 런처 대신 프로세스 종료 후 컨테이너 재기동 정책에 위임
        _prepare_clean_shutdown_before_exit()
        time.sleep(0.3)
        os._exit(0)
        return

    # 1) DB 자동 백업 및 서재 잠금을 먼저 정리한다.
    _backup_and_unlock_vault_before_exit()
    rt_dir = get_runtime_dir()

    # 2) 재시작 도우미는 stop_active_tray_icon() 호출로 MainThread가 종료되기 전에 먼저 띄운다.
    #    (도우미는 old_pid 종료를 기다린 뒤 새 트레이 앱을 기동하므로 뮤텍스/포트가 풀린 뒤에 실행된다.)
    #    도우미를 못 띄울 때만 뮤텍스 해제 후 아래 옛 방식으로 폴백한다.
    launched = False
    try:
        from backend.restart_helper import launch_restart_helper
        launched = launch_restart_helper(python_exe, BASE_DIR, os.getpid(), runtime_dir=rt_dir)
    except Exception as e:
        logger.error(f"[TrayAppSpawn] restart helper launch error: {e}")

    # 3) 트레이 아이콘·단일 인스턴스 뮤텍스·런타임 파일 정리
    _cleanup_tray_and_runtime_before_exit()
    time.sleep(0.3)

    if sys.platform == "win32" and not launched:
        try:
            import ctypes
            # SW_HIDE = 0: Windows 데스크톱 셸을 통해 호출 프로세스와 완전히 독립된 백그라운드 프로세스로 기동
            res = ctypes.windll.shell32.ShellExecuteW(
                None,
                "open",
                str(python_exe),
                f'"{tray_script}" --restart',
                str(BASE_DIR),
                0  # SW_HIDE
            )
            if res > 32:
                launched = True
        except Exception as e:
            logger.error(f"[TrayAppSpawn] ShellExecuteW error: {e}")

    if not launched:
        creation_flags = 0
        if sys.platform == "win32":
            creation_flags = subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP
        try:
            subprocess.Popen(
                [python_exe, str(tray_script), "--restart"],
                cwd=str(BASE_DIR),
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=creation_flags,
                close_fds=True
            )
        except Exception as e:
            logger.error(f"[TrayAppSpawn] Error launching fresh instance: {e}")

    # Clean exit of current process
    time.sleep(0.5)
    os._exit(0)

def _is_default_host_library_read_only() -> bool:
    """호스트 전역 재시작/업데이트 차단 여부를 기본 서재 기준으로 판별한다 (SEC-12)."""
    try:
        from backend.config import live_snapshot
        from backend.library_runtime import runtime_manager
        default_rt = runtime_manager.get_by_root(live_snapshot().root)
        if default_rt is not None:
            return bool(default_rt.read_only)
    except Exception:
        pass
    return is_library_read_only()


@router.post("/api/system/restart")
def restart_system_route(request: Request):
    verify_system_admin(request)
    if _is_default_host_library_read_only():
        raise HTTPException(status_code=423, detail="다른 기기에서 서재를 점유 중이므로 읽기 전용 상태에서는 서버를 재시작할 수 없습니다.")

    if os.environ.get("PAPERDANA_TESTING") == "1":
        return {
            "status": "started",
            "message": "Paperdana 서버를 재시작합니다. (테스트 환경: 프로세스 재기동 스킵)",
            "estimated_seconds": 15
        }

    def do_restart():
        time.sleep(1.0)  # Allow HTTP response to be flushed to client
        spawn_fresh_tray_app()

    # MainThread가 stop_active_tray_icon() 이후 main()을 빠져나가도 재시작 스레드가 중도 종료되지 않도록 non-daemon으로 기동한다.
    threading.Thread(target=do_restart, daemon=False, name="PaperdanaSystemRestart").start()

    return {
        "status": "started",
        "message": "Paperdana 서버를 재시작합니다. 잠시 후 자동으로 다시 연결됩니다.",
        "estimated_seconds": 15
    }

def _perform_safe_git_update(
    repo_dir: Path,
    git_exe: str,
    active_token: str = "",
    provided_token: str = "",
    remote_url: str = "https://github.com/the-papercompany/Paperdana.git",
    run_pip: bool = True,
) -> Dict[str, Any]:
    """OPS-01 (261107 감사 수용): 작업 트리 유실 및 브랜치 오염 없는 안전한 Git 원격 업데이트.

    1) 현재 브랜치가 'main' 이 아니면 강제 리셋을 거부합니다.
    2) `git status --porcelain` 에 미커밋 변경이나 미추적 파일이 있으면
       `git stash push -u -m "paperdana-autoupdate-<ts>"` 로 먼저 백업합니다.
    3) 리셋 전후 `requirements.txt` 해시를 비교해 변경되었으면 `pip install -r requirements.txt` 를 실행합니다.
    """
    import hashlib

    result: Dict[str, Any] = {
        "updated": False,
        "stashed": False,
        "stash_name": "",
        "pip_installed": False,
        "reason": "",
    }
    if not (repo_dir / ".git").exists() or not git_exe:
        result["reason"] = "no_git"
        return result

    try:
        br_res = subprocess.run(
            [git_exe, "rev-parse", "--abbrev-ref", "HEAD"],
            cwd=str(repo_dir),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=10,
        )
        branch = (br_res.stdout or "").strip()
        if br_res.returncode != 0 or branch != "main":
            logger.warning(f"[RemoteUpdate] Refusing git reset on non-main branch: {branch!r}")
            result["reason"] = f"not_on_main:{branch}"
            return result

        st_res = subprocess.run(
            [git_exe, "status", "--porcelain", "--", ".", ":(exclude)docs/audit", ":(exclude)docs/plan"],
            cwd=str(repo_dir),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=10,
        )
        ts = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
        if st_res.returncode == 0 and (st_res.stdout or "").strip():
            stash_msg = f"paperdana-autoupdate-{ts}"
            stash_res = subprocess.run(
                [git_exe, "stash", "push", "-u", "-m", stash_msg, "--", ".", ":(exclude)docs/audit", ":(exclude)docs/plan"],
                cwd=str(repo_dir),
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=20,
            )
            if stash_res.returncode == 0:
                result["stashed"] = True
                result["stash_name"] = stash_msg
                logger.info(f"[RemoteUpdate] Stashed dirty tracked working tree as {stash_msg}")
            else:
                logger.error(f"[RemoteUpdate] Failed to stash dirty working tree; aborting reset: {stash_res.stderr}")
                result["reason"] = "stash_failed"
                return result

        def _backup_colliding_untracked(target_ref: str) -> None:
            try:
                u_res = subprocess.run(
                    [git_exe, "ls-files", "--others", "--exclude-standard"],
                    cwd=str(repo_dir),
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    timeout=10,
                )
                if u_res.returncode != 0 or not (u_res.stdout or "").strip():
                    return
                untracked = {line.strip() for line in u_res.stdout.splitlines() if line.strip()}
                t_res = subprocess.run(
                    [git_exe, "ls-tree", "-r", "--name-only", target_ref],
                    cwd=str(repo_dir),
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    timeout=10,
                )
                if t_res.returncode != 0:
                    return
                incoming = {line.strip() for line in (t_res.stdout or "").splitlines() if line.strip()}
                for rel_p in sorted(untracked & incoming):
                    src_p = repo_dir / rel_p
                    if src_p.exists() and src_p.is_file():
                        bak_p = src_p.with_name(f"{src_p.name}.preupdate-{ts}.bak")
                        shutil.move(str(src_p), str(bak_p))
                        logger.info(f"[RemoteUpdate] Backed up colliding untracked file: {rel_p} -> {bak_p.name}")
            except Exception as be:
                logger.debug(f"[RemoteUpdate] Colliding untracked check skipped: {be}")

        req_file = repo_dir / "requirements.txt"
        old_req_hash = hashlib.sha256(req_file.read_bytes()).hexdigest() if req_file.exists() else ""

        git_updated = False
        git_env = dict(os.environ)
        if active_token and re.match(r"^[A-Za-z0-9_.-]+$", active_token):
            git_env["GITHUB_TOKEN"] = active_token
            b64_auth = base64.b64encode(f"x-access-token:{active_token}".encode("ascii")).decode("ascii")
            extra_header = f"http.extraHeader=Authorization: Basic {b64_auth}"
            git_env["GIT_CONFIG_PARAMETERS"] = f"'{extra_header}'"
            f_res = subprocess.run(
                [git_exe, "fetch", remote_url, "main", "--prune"],
                cwd=str(repo_dir),
                env=git_env,
                capture_output=True,
                timeout=25,
            )
            if f_res.returncode == 0:
                _backup_colliding_untracked("FETCH_HEAD")
                reset_res = subprocess.run(
                    [git_exe, "reset", "--hard", "FETCH_HEAD"],
                    cwd=str(repo_dir),
                    env=git_env,
                    capture_output=True,
                    timeout=15,
                )
                if reset_res.returncode == 0:
                    git_updated = True
                    if provided_token:
                        try:
                            save_settings({"github_token": provided_token})
                        except Exception:
                            pass

        if not git_updated:
            f_res = subprocess.run(
                [git_exe, "fetch", "origin", "main", "--prune"],
                cwd=str(repo_dir),
                capture_output=True,
                timeout=25,
            )
            if f_res.returncode == 0:
                _backup_colliding_untracked("origin/main")
                reset_res = subprocess.run(
                    [git_exe, "reset", "--hard", "origin/main"],
                    cwd=str(repo_dir),
                    capture_output=True,
                    timeout=15,
                )
                if reset_res.returncode == 0:
                    git_updated = True

        result["updated"] = git_updated
        if git_updated:
            new_req_hash = hashlib.sha256(req_file.read_bytes()).hexdigest() if req_file.exists() else ""
            if new_req_hash and new_req_hash != old_req_hash and run_pip:
                # 실행 중인 서버 안에서 pip 를 돌리면 사용 중인 .pyd 가 잠겨 설치가 깨질 수 있다.
                # 설치는 서버가 꺼진 뒤 재시작 도우미(backend/restart_helper.py)가 requirements 해시를 보고 한다.
                result["pip_pending"] = True
    except Exception as e:
        logger.error(f"[RemoteUpdate] Git update error: {e}")
        result["reason"] = str(e)

    return result


def _is_running_in_docker() -> bool:
    """컨테이너(Docker) 환경에서 실행 중인지 판별한다 (REL-06 단일 헬퍼 위임)."""
    return is_docker_environment()


@router.post("/api/system/update")
def trigger_remote_update_route(
    request: Request,
    payload: Optional[Dict[str, Any]] = Body(None),
):
    verify_system_admin(request)
    from backend.config import is_store_distribution
    if is_store_distribution():
        raise HTTPException(
            status_code=400,
            detail="Microsoft Store 버전은 앱 내부 자동 업데이트를 지원하지 않습니다. Microsoft Store에서 업데이트를 확인해 주세요.",
        )
    if _is_running_in_docker():
        raise HTTPException(
            status_code=400,
            detail="Docker 환경에서는 앱 내부 자동 업데이트를 지원하지 않습니다. 호스트에서 'docker compose pull && docker compose up -d'로 이미지를 업데이트해 주세요.",
        )
    if _is_macos_app_bundle(BASE_DIR):
        raise HTTPException(
            status_code=400,
            detail="macOS 앱(.app) 환경에서는 앱 내부 자동 업데이트를 지원하지 않습니다. 공식 다운로드 페이지에서 최신 .dmg를 내려받아 적용해 주세요.",
        )
    if _is_default_host_library_read_only():
        raise HTTPException(status_code=423, detail="다른 기기에서 서재를 점유 중이므로 읽기 전용 상태에서는 업데이트를 실행할 수 없습니다.")

    settings = get_all_settings()
    hdr_git_token = (request.headers.get("x-github-token") or "").strip()
    body_git_token = str(payload.get("github_token") or "").strip() if isinstance(payload, dict) else ""
    raw_git_token = hdr_git_token or body_git_token or ""
    provided_token = raw_git_token.strip() if (raw_git_token and raw_git_token != "****" and not raw_git_token.startswith("****")) else ""
    active_token = provided_token or settings.get("github_token", "").strip()

    if os.environ.get("PAPERDANA_TESTING") == "1":
        return {
            "status": "started",
            "message": "원격 업데이트 및 서버 재기동을 시작했습니다. (테스트 환경: 실제 실행 스킵)",
            "estimated_seconds": 20
        }

    is_remote_req = is_remote_client(request)

    def do_update_and_restart():
        time.sleep(1.0)  # Allow HTTP response to be flushed to client
        
        # 1. Try safe Git update if repo has .git (OPS-01: main branch check + dirty stash + requirements check)
        from backend.server_config import get_update_repo
        update_repo = get_update_repo()
        git_exe = find_git_executable()
        git_res = _perform_safe_git_update(
            repo_dir=BASE_DIR,
            git_exe=git_exe or "",
            active_token=active_token,
            provided_token=provided_token,
            remote_url=f"https://github.com/{update_repo}.git",
        )
        git_updated = bool(git_res.get("updated"))

        # 2. If Git is unavailable (or Windows Setup install fell back to R2), launch detached PowerShell updater
        can_run_ps1_updater = (
            sys.platform == "win32"
            and (git_res.get("reason") == "no_git" or _is_windows_setup_install(BASE_DIR))
        )
        if not git_updated and can_run_ps1_updater:
            update_script = BASE_DIR / "scripts" / "update_paperdana.ps1"
            if update_script.exists():
                try:
                    import tempfile
                    _backup_and_unlock_vault_before_exit()
                    cmd = [
                        "powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass",
                        "-File", str(update_script), "-Force", "-WaitPid", str(os.getpid()),
                    ]
                    if is_remote_req:
                        cmd.append("-NoBrowser")
                    env = dict(os.environ)
                    env["PAPERDANA_GITHUB_REPO"] = update_repo
                    if active_token and re.match(r'^[A-Za-z0-9_.-]+$', active_token):
                        env["GITHUB_TOKEN"] = active_token
                    creation_flags = (
                        subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP
                        if sys.platform == "win32" else 0
                    )
                    subprocess.Popen(
                        cmd,
                        cwd=tempfile.gettempdir(),
                        env=env,
                        stdin=subprocess.DEVNULL,
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                        creationflags=creation_flags,
                        close_fds=True,
                    )
                    _cleanup_tray_and_runtime_before_exit()
                    time.sleep(0.4)
                    os._exit(0)
                    return
                except Exception as e:
                    logger.error(f"[RemoteUpdate] Detached script update error: {e}")

        # 3. Always spawn fresh instance and terminate current
        spawn_fresh_tray_app()

    # MainThread가 stop_active_tray_icon() 이후 main()을 빠져나가도 업데이트/재시작 스레드가 중도 종료되지 않도록 non-daemon으로 기동한다.
    threading.Thread(target=do_update_and_restart, daemon=False, name="PaperdanaSystemUpdate").start()

    return {
        "status": "started",
        "message": "원격 업데이트 및 서버 재기동을 시작했습니다. 약 15~20초 후 자동으로 복구됩니다.",
        "estimated_seconds": 20
    }

def _extract_host_without_port(raw_host: str) -> str:
    """Host 헤더 또는 netloc에서 포트를 제거한 순수 호스트명(소문자)을 추출한다 (SEC-P2-01)."""
    h = (raw_host or "").strip()
    if not h:
        return ""
    try:
        parsed = urlsplit(f"//{h}")
        return (parsed.hostname or "").lower()
    except ValueError:
        return ""


@router.get("/api/system/ping")
def ping_system_route(request: Request, response: Response):
    origin = (request.headers.get("origin") or "").strip()
    if origin:
        try:
            parsed_origin = urlsplit(origin)
            origin_host = (parsed_origin.hostname or "").lower()
            req_host = _extract_host_without_port(request.headers.get("host", ""))
            if (
                parsed_origin.scheme in ("http", "https")
                and parsed_origin.netloc
                and origin_host
                and req_host
                and origin_host == req_host
            ):
                response.headers["Access-Control-Allow-Origin"] = f"{parsed_origin.scheme}://{parsed_origin.netloc}"
                response.headers["Vary"] = "Origin"
        except ValueError as e:
            logger.debug("[Ping] invalid Origin header skipped: %s", e)
    return {
        "app": "Paperdana",
        "status": "ok",
        "version": __version__,
        "build": __build__
    }

@router.get("/api/backups")
def get_backups_route(request: Request):
    # Level 2/3: Protect backup inventory and hostname leakage against unauthenticated remote calls (SEC-06)
    verify_system_admin(request)
    try:
        return {"backups": list_backups()}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@router.post("/api/backups")
def create_backup_route(request: Request):
    verify_system_admin(request)
    try:
        res = create_backup(tag="manual")
        return {"status": "success", "backup": res}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"백업 생성 실패: {e}")

@router.get("/api/backups/download")
def download_current_db(request: Request):
    verify_system_admin(request)
    if not DB_PATH.exists():
        raise HTTPException(status_code=404, detail="데이터베이스 파일을 찾을 수 없습니다.")

    temp_file = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
    temp_path = Path(temp_file.name)
    temp_file.close()

    try:
        with closing(sqlite3.connect(str(DB_PATH))) as src_conn, \
             closing(sqlite3.connect(str(temp_path))) as dst_conn:
            with dst_conn:
                src_conn.backup(dst_conn)
            dst_conn.execute("PRAGMA journal_mode = DELETE;")
            dst_conn.commit()

        return FileResponse(
            str(temp_path),
            filename="paperdana.db",
            media_type="application/octet-stream",
            background=BackgroundTask(lambda: temp_path.unlink(missing_ok=True))
        )
    except Exception as e:
        if temp_path.exists():
            temp_path.unlink(missing_ok=True)
        raise HTTPException(status_code=500, detail=f"DB 다운로드 준비 실패: {e}")

@router.get("/api/backups/export/excel")
def export_current_db_excel(request: Request):
    verify_system_admin(request)
    if not DB_PATH.exists():
        raise HTTPException(status_code=404, detail="데이터베이스 파일을 찾을 수 없습니다.")
    
    try:
        excel_bytes = export_database_to_excel(DB_PATH)
        timestamp = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
        filename = f"paperdana_backup_{timestamp}.xlsx"
        encoded_name = quote(filename)
        return Response(
            content=excel_bytes,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f"attachment; filename*=UTF-8''{encoded_name}"}
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"DB 엑셀 내보내기 실패: {e}")

@router.get("/api/backups/{filename}/download")
def download_backup_file(filename: str, request: Request):
    verify_system_admin(request)
    safe_name = Path(filename).name
    if not safe_name or safe_name in (".", "..") or not (safe_name.endswith(".db") or safe_name.endswith(".xlsx")):
        raise HTTPException(status_code=400, detail="유효하지 않은 백업 파일명입니다.")
    backup_file = BACKUPS_DIR / safe_name
    if backup_file.is_symlink() or not backup_file.exists() or not backup_file.resolve().is_relative_to(BACKUPS_DIR.resolve()) or backup_file.suffix not in (".db", ".xlsx"):
        raise HTTPException(status_code=404, detail="백업 파일을 찾을 수 없습니다.")
    
    if backup_file.suffix == ".db":
        # PRF-03 (261107): GET 다운로드 중 백업 원본 파일에 쓰기(PRAGMA journal_mode = DELETE)를 수행하지 않는다.
        # 백업 파일은 생성 시점(create_backup)에 이미 독립적인 단일 파일 스냅샷으로 완성된다.
        media_type = "application/octet-stream"
    else:
        media_type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

    return FileResponse(
        str(backup_file),
        filename=safe_name,
        media_type=media_type
    )

@router.post("/api/backups/{filename}/restore")
def restore_from_backup_route(filename: str, request: Request):
    verify_system_admin(request)
    safe_name = Path(filename).name
    if not safe_name or safe_name in (".", "..") or not (safe_name.endswith(".db") or safe_name.endswith(".xlsx")):
        raise HTTPException(status_code=400, detail="유효하지 않은 백업 파일명입니다.")
    backup_file = BACKUPS_DIR / safe_name
    if backup_file.is_symlink() or not backup_file.exists() or not backup_file.resolve().is_relative_to(BACKUPS_DIR.resolve()):
        raise HTTPException(status_code=404, detail="복원할 백업 파일을 찾을 수 없습니다.")
    try:
        res = restore_backup(backup_file)
        return res
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"복원 실패: {e}")

def _inspect_uploaded_backup_file(tmp_path: Path, is_xlsx: bool) -> Dict[str, Any]:
    """Inspects an uploaded .db or .xlsx backup without modifying the active database."""
    from backend.config import PAPERS_DIR, get_active_library_name
    from backend.excel_sync import parse_excel_to_tables, classify_xlsx_tables

    current_lib_name = get_active_library_name() or ""
    existing_pdf_names = {
        p.name.lower() for p in PAPERS_DIR.glob("*") if p.is_file()
    } if PAPERS_DIR.exists() else set()

    backup_lib_name = ""
    papers_count = 0
    collections_count = 0
    matching_pdfs = 0
    kind = "paperdana_db_xlsx" if is_xlsx else "paperdana_db"

    if is_xlsx:
        with open(tmp_path, "rb") as fh:
            if fh.read(4) != XLSX_MAGIC:
                return {
                    "valid": False,
                    "kind": "invalid",
                    "message": "유효한 .xlsx 파일 형식이 아닙니다.",
                }
        tables = parse_excel_to_tables(tmp_path)
        kind = classify_xlsx_tables(tables)
        if kind == "paperdana_biblio_xlsx":
            return {
                "valid": False,
                "kind": "paperdana_biblio_xlsx",
                "message": "이 파일은 '서지정보 내보내기(.xlsx)' 파일입니다. DB 복원이 아니라 '서지정보 관리 > 서지 가져오기'를 이용해 주세요.",
            }
        if kind != "paperdana_db_xlsx":
            return {
                "valid": False,
                "kind": "unknown",
                "message": "올바른 Paperdana DB 백업(.xlsx) 형식이 아닙니다 ('papers' 시트 필요).",
            }
        sheet_by_lower = {k.lower().strip(): k for k in tables.keys()}
        p_rows = tables.get(sheet_by_lower["papers"], [])
        c_rows = tables.get(sheet_by_lower.get("collections", ""), []) if "collections" in sheet_by_lower else []
        s_rows = tables.get(sheet_by_lower.get("settings", ""), []) if "settings" in sheet_by_lower else []

        papers_count = len(p_rows)
        collections_count = len(c_rows)
        for r in p_rows:
            fn = ""
            for k, v in r.items():
                if str(k).lower().strip() == "filename":
                    fn = Path(str(v or "")).name.lower()
                    break
            if fn and fn in existing_pdf_names:
                matching_pdfs += 1
        for sr in s_rows:
            k_val = ""
            v_val = ""
            for k, v in sr.items():
                kl = str(k).lower().strip()
                if kl == "key":
                    k_val = str(v or "").strip()
                elif kl == "value":
                    v_val = str(v or "").strip()
            if k_val == "library_name" and v_val:
                try:
                    parsed = json.loads(v_val)
                    backup_lib_name = str(parsed) if isinstance(parsed, str) else v_val
                except Exception:
                    backup_lib_name = v_val
                break
    else:
        with open(tmp_path, "rb") as fh:
            if fh.read(16) != SQLITE_MAGIC:
                return {
                    "valid": False,
                    "kind": "invalid",
                    "message": "유효한 SQLite 데이터베이스(.db) 파일이 아닙니다.",
                }
        with closing(sqlite3.connect(str(tmp_path), timeout=15.0)) as conn:
            cur = conn.cursor()
            cur.execute("PRAGMA integrity_check")
            row_i = cur.fetchone()
            if not row_i or str(row_i[0]).strip().lower() != "ok":
                return {
                    "valid": False,
                    "kind": "invalid",
                    "message": f"데이터베이스 무결성 검사 실패: {row_i[0] if row_i else 'unknown'}",
                }
            cur.execute("SELECT count(*) FROM sqlite_master WHERE type='table' AND name='papers'")
            if not cur.fetchone()[0]:
                return {
                    "valid": False,
                    "kind": "invalid",
                    "message": "Paperdana 데이터베이스 파일이 아닙니다 ('papers' 테이블 없음).",
                }
            cur.execute("SELECT filename FROM papers WHERE is_deleted = 0 OR is_deleted IS NULL")
            p_fns = [Path(str(r[0] or "")).name.lower() for r in cur.fetchall()]
            papers_count = len(p_fns)
            matching_pdfs = sum(1 for fn in p_fns if fn and fn in existing_pdf_names)

            cur.execute("SELECT count(*) FROM sqlite_master WHERE type='table' AND name='collections'")
            if cur.fetchone()[0]:
                cur.execute("SELECT count(*) FROM collections")
                collections_count = int(cur.fetchone()[0] or 0)

            cur.execute("SELECT count(*) FROM sqlite_master WHERE type='table' AND name='settings'")
            if cur.fetchone()[0]:
                row_ln = cur.execute("SELECT value FROM settings WHERE key = 'library_name'").fetchone()
                if row_ln and row_ln[0]:
                    raw_ln = str(row_ln[0]).strip()
                    try:
                        parsed = json.loads(raw_ln)
                        backup_lib_name = str(parsed) if isinstance(parsed, str) else raw_ln
                    except Exception:
                        backup_lib_name = raw_ln

    name_mismatch = bool(
        backup_lib_name and current_lib_name and backup_lib_name.strip().lower() != current_lib_name.strip().lower()
    )
    pdf_mismatch = bool(papers_count > 0 and matching_pdfs == 0)
    library_mismatch = name_mismatch or pdf_mismatch

    warnings: List[str] = []
    if name_mismatch:
        warnings.append(
            f"이 백업은 다른 서재('{backup_lib_name}')의 데이터로 보입니다 (현재 서재: '{current_lib_name}')."
        )
    if pdf_mismatch:
        warnings.append(
            f"백업의 논문 {papers_count}편 중 현재 서재 폴더(papers/)와 일치하는 PDF 파일이 0편입니다. "
            "이대로 복원하면 논문 전체가 '파일 유실' 상태로 표시됩니다."
        )

    return {
        "valid": True,
        "kind": kind,
        "backup_library_name": backup_lib_name,
        "current_library_name": current_lib_name,
        "backup_papers_count": papers_count,
        "backup_collections_count": collections_count,
        "matching_pdfs_count": matching_pdfs,
        "library_mismatch": library_mismatch,
        "warnings": warnings,
    }


@router.post("/api/backups/inspect-upload")
async def inspect_uploaded_backup_route(
    request: Request,
    file: UploadFile = File(...),
):
    """
    Pre-validates an uploaded .db or .xlsx backup before restore:
    detects mis-uploaded biblio spreadsheets and cross-library mismatches. (Level 3-b)
    """
    verify_system_admin(request)
    filename_lower = (file.filename or "").lower()
    if not (filename_lower.endswith(".db") or filename_lower.endswith(".xlsx")):
        raise HTTPException(status_code=400, detail=".db 또는 .xlsx 확장자의 파일만 검사할 수 있습니다.")

    is_xlsx = filename_lower.endswith(".xlsx")
    suffix = ".xlsx" if is_xlsx else ".db"
    tmp_f = tempfile.NamedTemporaryFile(prefix="paperdana_bk_inspect_", suffix=suffix, delete=False)
    tmp_path = Path(tmp_f.name)
    tmp_f.close()

    try:
        max_b = MAX_XLSX_UPLOAD_BYTES if is_xlsx else MAX_DB_UPLOAD_BYTES
        await stream_upload_with_limit(file, tmp_path, max_bytes=max_b)
        result = await run_in_threadpool(_inspect_uploaded_backup_file, tmp_path, is_xlsx)
        return result
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"백업 파일 검사 실패: {e}")
    finally:
        tmp_path.unlink(missing_ok=True)


@router.post("/api/backups/upload-restore")
async def upload_and_restore_db(
    request: Request,
    file: UploadFile = File(...),
):
    verify_system_admin(request)
    filename_lower = (file.filename or "").lower()
    if not (filename_lower.endswith(".db") or filename_lower.endswith(".xlsx")):
        raise HTTPException(status_code=400, detail=".db 또는 .xlsx 확장자의 파일만 업로드할 수 있습니다.")
    
    BACKUPS_DIR.mkdir(parents=True, exist_ok=True)
    timestamp = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")

    if filename_lower.endswith(".xlsx"):
        raw_xlsx_path = BACKUPS_DIR / f"paperdana_uploaded_{timestamp}.xlsx"
        temp_converted_db = BACKUPS_DIR / f"temp_converted_{timestamp}.db"
        try:
            # M-04: 스트리밍 업로드 및 200MB 상한 강제
            await stream_upload_with_limit(file, raw_xlsx_path, max_bytes=MAX_XLSX_UPLOAD_BYTES)
            
            # M-04: XLSX 매직바이트 검증 (PK\x03\x04)
            with open(raw_xlsx_path, "rb") as fh:
                if fh.read(4) != XLSX_MAGIC:
                    raw_xlsx_path.unlink(missing_ok=True)
                    raise HTTPException(status_code=400, detail="유효한 .xlsx 파일 형식이 아닙니다.")
            
            # Convert uploaded Excel to clean SQLite database
            convert_stats = await run_in_threadpool(build_db_from_excel, raw_xlsx_path, temp_converted_db)  # PRF-01
            
            # Restore active database from converted SQLite DB (automatically creates pre_restore safety backup)
            res = await run_in_threadpool(restore_backup, temp_converted_db)  # PRF-01
            
            # Save converted DB as uploaded snapshot for history
            target_db_name = f"paperdana_uploaded_{timestamp}.db"
            shutil.move(str(temp_converted_db), str(BACKUPS_DIR / target_db_name))
            
            res["saved_as"] = target_db_name
            res["saved_xlsx"] = raw_xlsx_path.name
            res["record_counts"] = convert_stats.get("record_counts", {})
            return res
        except HTTPException:
            if temp_converted_db.exists():
                temp_converted_db.unlink(missing_ok=True)
            if raw_xlsx_path.exists():
                raw_xlsx_path.unlink(missing_ok=True)
            raise
        except Exception as e:
            if temp_converted_db.exists():
                temp_converted_db.unlink(missing_ok=True)
            if raw_xlsx_path.exists():
                raw_xlsx_path.unlink(missing_ok=True)
            raise HTTPException(status_code=400, detail=f"엑셀 복원 실패: {e}")
    else:
        # SQLite .db upload restore flow
        temp_upload = BACKUPS_DIR / f"temp_upload_{timestamp}.db"
        try:
            # M-04: 스트리밍 업로드 및 2GB 상한 강제
            await stream_upload_with_limit(file, temp_upload, max_bytes=MAX_DB_UPLOAD_BYTES)
            
            # M-04: SQLite 매직바이트 검증 (SQLite format 3\x00)
            with open(temp_upload, "rb") as fh:
                if fh.read(16) != SQLITE_MAGIC:
                    temp_upload.unlink(missing_ok=True)
                    raise HTTPException(status_code=400, detail="유효한 SQLite 데이터베이스 파일이 아닙니다.")
            
            # Restore from uploaded file (automatically creates pre_restore safety backup)
            res = await run_in_threadpool(restore_backup, temp_upload)  # PRF-01: 최대 2GB 무결성 검사
            
            # Save uploaded file into backups with uploaded tag
            target_name = f"paperdana_uploaded_{timestamp}.db"
            shutil.move(str(temp_upload), str(BACKUPS_DIR / target_name))
            res["saved_as"] = target_name
            return res
        except HTTPException:
            if temp_upload.exists():
                temp_upload.unlink(missing_ok=True)
            raise
        except Exception as e:
            if temp_upload.exists():
                temp_upload.unlink(missing_ok=True)
            raise HTTPException(status_code=400, detail=f"업로드 복원 실패: {e}")

@router.delete("/api/backups")
def delete_all_backups_route(request: Request):
    verify_system_admin(request)
    deleted_count = delete_all_backups()
    return {
        "status": "success",
        "deleted_count": deleted_count,
        "message": f"총 {deleted_count}개의 백업 파일이 모두 삭제되었습니다."
    }

@router.delete("/api/backups/{filename}")
def delete_backup_route(filename: str, request: Request):
    verify_system_admin(request)
    safe_name = Path(filename).name
    if not safe_name or safe_name in (".", ".."):
        raise HTTPException(status_code=400, detail="유효하지 않은 백업 파일명입니다.")
    success = delete_backup_file(safe_name)
    if not success:
        raise HTTPException(status_code=404, detail="삭제할 백업 파일을 찾을 수 없습니다.")
    return {"status": "success", "filename": safe_name}

_STORAGE_BREAKDOWN_TTL_SEC = 60.0
_STORAGE_BREAKDOWN_LOCK = threading.Lock()
_storage_breakdown_caches: Dict[str, Dict[str, Any]] = {}
_MAX_STORAGE_BREAKDOWN_CACHES = 16


def _clear_storage_breakdown_cache() -> None:
    with _STORAGE_BREAKDOWN_LOCK:
        _storage_breakdown_caches.clear()


@router.get("/api/storage/breakdown")
def api_get_storage_breakdown(request: Request):
    """Computes exact disk space used by papers, attachments, backups, DB, and drive capacity.

    SEC-08 (2026-12-07 오너 확정): 관리자 전용(Level 3-b) + 60초 TTL 캐시 및 single-flight 직렬화 적용.
    """
    verify_system_admin(request)
    import shutil

    is_local_caller = is_local_same_pc(request)
    root_key = str(Path(LIBRARY_ROOT).resolve())
    cache_key = (root_key, get_db_cache_epoch(Path(DB_PATH)))

    with _STORAGE_BREAKDOWN_LOCK:
        now = time.monotonic()
        slot = _storage_breakdown_caches.get(root_key)
        cached_data = slot.get("data") if slot else None
        if (
            cached_data is not None
            and slot.get("key") == cache_key
            and (now - float(slot.get("at") or 0.0)) < _STORAGE_BREAKDOWN_TTL_SEC
        ):
            res_copy = dict(cached_data)
            res_copy["disk_mount"] = res_copy["_raw_disk_mount"] if is_local_caller else ""
            res_copy["library_root"] = res_copy["_raw_library_root"] if is_local_caller else ""
            res_copy.pop("_raw_disk_mount", None)
            res_copy.pop("_raw_library_root", None)
            return res_copy

        def calc_dir_size(p: Path) -> int:
            target = Path(p)
            if not target.exists() or not target.is_dir():
                return 0
            total = 0
            try:
                for root, _, files in os.walk(target):
                    for f in files:
                        try:
                            total += os.path.getsize(os.path.join(root, f))
                        except OSError as e:
                            logger.debug("[StorageBreakdown] file stat skipped: %s", e)
            except Exception as e:
                logger.debug("[StorageBreakdown] dir walk skipped: %s", e)
            return total

        papers_size = calc_dir_size(PAPERS_DIR)
        attachments_size = calc_dir_size(ATTACHMENTS_DIR)
        backups_size = calc_dir_size(DB_BACKUPS_DIR)
        thumbnails_size = calc_dir_size(THUMBNAILS_DIR)
        addons_size = calc_dir_size(Path(LIBRARY_ROOT) / "addons") + calc_dir_size(Path(LIBRARY_ROOT) / "backups" / "ocr_orig")

        db_size = 0
        db_file = Path(DB_PATH)
        if db_file.exists():
            try:
                db_size = os.path.getsize(db_file)
            except OSError as e:
                logger.debug("[StorageBreakdown] db stat skipped: %s", e)

        total_library = papers_size + attachments_size + backups_size + thumbnails_size + addons_size + db_size

        # 본문 색인은 서재 폴더 밖(이 PC의 host_config)에 있는 캐시라 서재 합계에 넣지 않는다 (261108 PDF 인덱싱 계획 §7.5)
        fulltext_index_size = 0
        try:
            from backend.config import get_or_create_library_id, is_library_setup_completed
            from backend.database import get_index_file_size
            if is_library_setup_completed():
                fulltext_index_size = get_index_file_size(get_or_create_library_id())
        except Exception:
            fulltext_index_size = 0

        disk_total = 0
        disk_used = 0
        disk_free = 0
        disk_mount = ""
        try:
            lib_root = Path(LIBRARY_ROOT)
            usage = shutil.disk_usage(lib_root)
            disk_total = usage.total
            disk_used = usage.used
            disk_free = usage.free
            disk_mount = lib_root.anchor or str(lib_root)[:3]
        except Exception as e:
            logger.debug("[StorageBreakdown] disk_usage skipped: %s", e)

        computed = {
            "status": "success",
            "papers_bytes": papers_size,
            "attachments_bytes": attachments_size,
            "backups_bytes": backups_size,
            "thumbnails_bytes": thumbnails_size,
            "addons_bytes": addons_size,
            "db_bytes": db_size,
            "total_library_bytes": total_library,
            "fulltext_index_bytes": fulltext_index_size,
            "disk_total_bytes": disk_total,
            "disk_used_bytes": disk_used,
            "disk_free_bytes": disk_free,
            "_raw_disk_mount": disk_mount,
            "_raw_library_root": str(LIBRARY_ROOT),
        }
        if len(_storage_breakdown_caches) >= _MAX_STORAGE_BREAKDOWN_CACHES and root_key not in _storage_breakdown_caches:
            _storage_breakdown_caches.pop(next(iter(_storage_breakdown_caches)), None)
        _storage_breakdown_caches[root_key] = {
            "key": cache_key,
            "at": time.monotonic(),
            "data": computed,
        }

        out = dict(computed)
        out["disk_mount"] = disk_mount if is_local_caller else ""
        out["library_root"] = str(LIBRARY_ROOT) if is_local_caller else ""
        out.pop("_raw_disk_mount", None)
        out.pop("_raw_library_root", None)
        return out


@router.get("/api/system/view-mode")
async def set_view_mode(mode: str, redirect: Optional[str] = "/"):
    """
    모바일/데스크톱 뷰 모드 수동 전환 엔드포인트
    mode: 'desktop' | 'mobile' | 'auto'
    """
    mode_clean = (mode or "").strip().lower()

    if redirect:
        # SEC-06 (261107): '/\evil.example' 은 기존 검사('/' 시작·'//' 아님)를 통과하지만 브라우저가 '\' 를
        # '/' 로 정규화해 외부 사이트로 이동한다(오픈 리다이렉트). 같은 사이트 내부 경로만 허용한다.
        from urllib.parse import urlsplit
        parts = urlsplit(redirect)
        is_safe_internal = (
            redirect.startswith("/")
            and not redirect.startswith("//")
            and "\\" not in redirect
            and not parts.scheme
            and not parts.netloc
            and not any(ord(ch) < 0x20 for ch in redirect)
        )
        if not is_safe_internal:
            redirect = "/"
        target_resp = RedirectResponse(url=redirect, status_code=303)
    else:
        target_resp = JSONResponse({"status": "success", "mode": mode_clean})

    if mode_clean == "desktop":
        target_resp.set_cookie(key="paperdana_force_desktop", value="true", max_age=86400 * 30, path="/")
        target_resp.delete_cookie(key="paperdana_force_mobile", path="/")
    elif mode_clean == "mobile":
        target_resp.set_cookie(key="paperdana_force_mobile", value="true", max_age=86400 * 30, path="/")
        target_resp.delete_cookie(key="paperdana_force_desktop", path="/")
    else:  # auto
        target_resp.delete_cookie(key="paperdana_force_desktop", path="/")
        target_resp.delete_cookie(key="paperdana_force_mobile", path="/")

    return target_resp


# ==============================================================================
# Opt-in Remote Authentication Endpoints (SEC-01)
# ==============================================================================

class AuthLoginRequest(BaseModel):
    token: str
    remember_me: bool = False


class AccessKeyCreateRequest(BaseModel):
    label: str
    role: str = "viewer"
    custom_key: Optional[str] = None


class AccessKeyUpdateRequest(BaseModel):
    label: Optional[str] = None
    role: Optional[str] = None


def _is_viewer_readonly_caps(role: str, caps: Dict[str, bool]) -> bool:
    if role != "viewer":
        return False
    write_caps = ("edit_biblio", "edit_notes", "upload_pdf", "soft_delete", "run_write_addons", "permanent_delete")
    return not any(bool(caps.get(c, False)) for c in write_caps)


def _is_request_https(request: Request) -> bool:
    """SEC-04 (261107): X-Forwarded-Proto 는 소켓 peer 가 루프백일 때만 신뢰한다."""
    if request.url.scheme == "https":
        return True
    peer_ip = getattr(getattr(request, "state", None), "raw_peer_ip", "") or (
        request.client.host if (request.client and request.client.host) else ""
    )
    if peer_ip in ("127.0.0.1", "::1", "localhost", "testclient"):
        return request.headers.get("x-forwarded-proto", "").lower() == "https"
    return False


@router.get("/api/auth/keys")
def list_access_keys_route(request: Request):
    """등록된 편집자·열람자 접속 키 메타 목록과 환경변수 가상 키를 반환합니다 (Level 3-b)."""
    verify_system_admin(request)
    from backend.server_config import load_server_config, get_virtual_env_access_keys
    from backend.services.permissions import strip_access_key_secrets, MAX_ACCESS_KEYS

    cfg = load_server_config()
    items = [
        strip_access_key_secrets(entry, source="config")
        for entry in (cfg.get("access_keys") or [])
        if isinstance(entry, dict)
    ]
    for vkey in get_virtual_env_access_keys():
        items.append(strip_access_key_secrets(vkey, source="env"))
    return {
        "keys": items,
        "max_keys": MAX_ACCESS_KEYS,
        "has_admin_password": bool(get_configured_access_token()),
    }


@router.post("/api/auth/keys")
def create_access_key_route(req: AccessKeyCreateRequest, request: Request):
    """새 편집자 또는 열람자 접속 키를 발급합니다. 평문 키는 이 응답에서 1회만 반환됩니다 (Level 3-b)."""
    verify_system_admin(request)
    from datetime import datetime, timezone
    import secrets as _secrets
    from backend.server_config import (
        load_server_config,
        save_server_config,
        get_or_create_key_pepper,
        match_access_key,
    )
    from backend.services.permissions import (
        ASSIGNABLE_KEY_ROLES,
        MAX_ACCESS_KEYS,
        MAX_ACCESS_KEY_LABEL_LENGTH,
        MIN_ACCESS_KEY_LENGTH,
        compute_key_fingerprint,
        generate_access_key,
        hash_access_key,
        strip_access_key_secrets,
    )

    cfg_token = get_configured_access_token()
    if not cfg_token:
        raise HTTPException(
            status_code=400,
            detail="접속 키를 발급하려면 먼저 관리자 키를 설정해 주세요.",
        )

    role = str(req.role or "").strip().lower()
    if role not in ASSIGNABLE_KEY_ROLES:
        raise HTTPException(status_code=400, detail="역할은 편집자(editor) 또는 열람자(viewer)만 지정할 수 있습니다.")

    label = str(req.label or "").strip()[:MAX_ACCESS_KEY_LABEL_LENGTH]
    if not label:
        raise HTTPException(status_code=400, detail="접속 키 라벨을 입력해 주세요.")

    cfg = load_server_config()
    existing_keys = list(cfg.get("access_keys") or [])
    if len(existing_keys) >= MAX_ACCESS_KEYS:
        raise HTTPException(status_code=400, detail=f"접속 키는 최대 {MAX_ACCESS_KEYS}개까지 발급할 수 있습니다.")

    raw_custom = (req.custom_key or "").strip() if req.custom_key is not None else ""
    if raw_custom:
        if len(raw_custom) < MIN_ACCESS_KEY_LENGTH:
            raise HTTPException(status_code=400, detail=f"접속 키는 최소 {MIN_ACCESS_KEY_LENGTH}자 이상이어야 합니다.")
        plain_key = raw_custom
    else:
        plain_key = generate_access_key()

    # 마스터 비밀번호 및 기존 접속 키(환경변수 포함) 중복 금지
    if hmac.compare_digest(plain_key.encode("utf-8"), cfg_token.encode("utf-8")) or match_access_key(plain_key) is not None:
        raise HTTPException(status_code=400, detail="이미 사용 중인 비밀번호 또는 접속 키입니다.")

    pepper = get_or_create_key_pepper()
    fingerprint = compute_key_fingerprint(plain_key, pepper)
    if any(isinstance(k, dict) and k.get("fingerprint") == fingerprint for k in existing_keys):
        raise HTTPException(status_code=400, detail="이미 사용 중인 비밀번호 또는 접속 키입니다.")

    salt_hex, secret_hash = hash_access_key(plain_key)
    key_id = f"ak_{_secrets.token_hex(4)}"
    existing_ids = {str(k.get("id") or "") for k in existing_keys if isinstance(k, dict)}
    while key_id in existing_ids:
        key_id = f"ak_{_secrets.token_hex(4)}"

    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    new_entry = {
        "id": key_id,
        "label": label,
        "role": role,
        "secret_salt": salt_hex,
        "secret_hash": secret_hash,
        "fingerprint": fingerprint,
        "created_at": now_iso,
        "last_used_at": "",
    }
    existing_keys.append(new_entry)
    save_server_config({"access_keys": existing_keys})

    return {
        "status": "success",
        "key": strip_access_key_secrets(new_entry, source="config"),
        "plain_key": plain_key,
    }


@router.patch("/api/auth/keys/{key_id}")
def update_access_key_route(key_id: str, req: AccessKeyUpdateRequest, request: Request):
    """등록된 접속 키의 라벨 또는 역할을 수정합니다. 역할 변경 시 해당 키 세션은 즉시 폐기됩니다 (Level 3-b)."""
    verify_system_admin(request)
    from backend.server_config import load_server_config, save_server_config
    from backend.services.device_registry import revoke_sessions_by_key_id
    from backend.services.permissions import (
        ASSIGNABLE_KEY_ROLES,
        MAX_ACCESS_KEY_LABEL_LENGTH,
        strip_access_key_secrets,
    )

    kid = (key_id or "").strip()
    if kid.startswith("__env_"):
        raise HTTPException(status_code=400, detail="환경변수로 지정된 접속 키는 여기서 수정할 수 없습니다.")

    cfg = load_server_config()
    existing_keys = list(cfg.get("access_keys") or [])
    target_idx = next((i for i, k in enumerate(existing_keys) if isinstance(k, dict) and k.get("id") == kid), -1)
    if target_idx < 0:
        raise HTTPException(status_code=404, detail="접속 키를 찾을 수 없습니다.")

    updated = dict(existing_keys[target_idx])
    role_changed = False

    if req.label is not None:
        new_label = str(req.label).strip()[:MAX_ACCESS_KEY_LABEL_LENGTH]
        if not new_label:
            raise HTTPException(status_code=400, detail="접속 키 라벨을 입력해 주세요.")
        updated["label"] = new_label

    if req.role is not None:
        new_role = str(req.role).strip().lower()
        if new_role not in ASSIGNABLE_KEY_ROLES:
            raise HTTPException(status_code=400, detail="역할은 편집자(editor) 또는 열람자(viewer)만 지정할 수 있습니다.")
        if new_role != updated.get("role"):
            updated["role"] = new_role
            role_changed = True

    existing_keys[target_idx] = updated
    save_server_config({"access_keys": existing_keys})

    revoked_count = revoke_sessions_by_key_id(kid) if role_changed else 0
    return {
        "status": "success",
        "key": strip_access_key_secrets(updated, source="config"),
        "sessions_revoked": revoked_count,
    }


@router.delete("/api/auth/keys/{key_id}")
def delete_access_key_route(key_id: str, request: Request):
    """특정 접속 키를 폐기하고 그 키로 접속 중인 세션만 즉시 차단합니다 (Level 3-b)."""
    verify_system_admin(request)
    from backend.server_config import load_server_config, save_server_config
    from backend.services.device_registry import revoke_sessions_by_key_id

    kid = (key_id or "").strip()
    if kid.startswith("__env_"):
        raise HTTPException(status_code=400, detail="환경변수로 지정된 접속 키는 여기서 폐기할 수 없습니다.")

    cfg = load_server_config()
    existing_keys = list(cfg.get("access_keys") or [])
    next_keys = [k for k in existing_keys if not (isinstance(k, dict) and k.get("id") == kid)]
    if len(next_keys) == len(existing_keys):
        raise HTTPException(status_code=404, detail="접속 키를 찾을 수 없습니다.")

    save_server_config({"access_keys": next_keys})
    revoked_count = revoke_sessions_by_key_id(kid)
    return {
        "status": "success",
        "deleted_id": kid,
        "sessions_revoked": revoked_count,
    }


@router.get("/api/auth/status")
def get_auth_status_route(request: Request):
    """현재 클라이언트의 원격 인증 필요 여부, 역할(local/admin/editor/viewer), Capability 상태를 반환합니다."""
    from backend.server_config import (
        is_remote_archive_mode_enabled,
        has_any_access_keys,
        get_role_permissions,
        match_access_key,
    )
    from backend.services.permissions import get_effective_capabilities

    is_local = is_local_same_pc(request)
    archive_mode = is_remote_archive_mode_enabled()
    has_keys = has_any_access_keys()
    role_overrides = get_role_permissions()

    if is_server_config_io_locked():
        if is_local:
            caps = get_effective_capabilities("local", role_overrides)
            return {
                "auth_required": False,
                "authenticated": True,
                "is_local": True,
                "is_admin": True,
                "admin_auth_configured": False,
                "config_io_error": True,
                "error_code": "CONFIG_IO_ERROR",
                "role": "local",
                "key_label": "",
                "viewer_readonly": False,
                "remote_archive_mode": archive_mode,
                "has_access_keys": has_keys,
                "capabilities": caps,
            }
        caps = get_effective_capabilities("viewer", role_overrides)
        return {
            "auth_required": False,
            "authenticated": False,
            "is_local": False,
            "is_admin": False,
            "admin_auth_configured": False,
            "remote_locked": True,
            "error_code": "CONFIG_IO_ERROR",
            "detail": "서버 보안 설정 파일(server_config.json) 읽기/파싱 오류로 원격 접근을 차단했습니다.",
            "role": "viewer",
            "key_label": "",
            "viewer_readonly": True,
            "remote_archive_mode": archive_mode,
            "has_access_keys": has_keys,
            "capabilities": caps,
        }

    cfg_token = get_configured_access_token()
    if is_local:
        caps = get_effective_capabilities("local", role_overrides)
        return {
            "auth_required": False,
            "authenticated": True,
            "is_local": True,
            "is_admin": True,
            "admin_auth_configured": bool(cfg_token),
            "role": "local",
            "key_label": "",
            "viewer_readonly": False,
            "remote_archive_mode": archive_mode,
            "has_access_keys": has_keys,
            "capabilities": caps,
        }

    device_id = (request.headers.get("x-paperdana-device-id") or "").strip()
    cookie_token = (request.cookies.get("pd_session") or "").strip()
    auth_header = request.headers.get("authorization", "")
    bearer = extract_bearer_token(auth_header)

    if is_remote_no_auth_enabled():
        # D-8 + P0-1: 무암호 모드에서도 편집자/관리자 승격 세션이 있으면 해당 역할을 우선 반영한다.
        from backend.services.device_registry import get_session_info
        role = "viewer" if archive_mode else "personal_no_auth"
        key_label = ""
        if has_valid_system_admin_auth(request):
            role = "admin"
            key_label = "관리자"
        elif cookie_token and cookie_token != "****":
            sess = get_session_info(cookie_token, device_id, require_device_binding=True)
            if sess is not None:
                role = str(sess.get("role") or role)
                key_label = str(sess.get("key_label") or "")
        caps = get_effective_capabilities(role, role_overrides)
        return {
            "auth_required": False,
            "authenticated": True,
            "is_local": False,
            "is_admin": role == "admin",
            "admin_auth_configured": bool(cfg_token),
            "remote_no_auth": True,
            "admin_requires_password": True,
            "role": role,
            "key_label": key_label,
            "viewer_readonly": _is_viewer_readonly_caps(role, caps),
            "remote_archive_mode": archive_mode,
            "has_access_keys": has_keys,
            "capabilities": caps,
        }

    if not cfg_token:
        # SEC-05 / D-2: 비밀번호가 없으면 원격 접속은 잠금 상태
        caps = get_effective_capabilities("viewer", role_overrides)
        return {
            "auth_required": False,
            "authenticated": False,
            "is_local": False,
            "is_admin": False,
            "admin_auth_configured": False,
            "remote_locked": True,
            "detail": REMOTE_LOCKED_DETAIL,
            "role": "viewer",
            "key_label": "",
            "viewer_readonly": True,
            "remote_archive_mode": archive_mode,
            "has_access_keys": has_keys,
            "capabilities": caps,
        }

    from backend.routers.common import (
        _get_client_ip, _check_login_rate_limit,
        _record_login_failure,
    )
    from backend.services.device_registry import is_device_revoked, get_session_info
    client_ip = _get_client_ip(request)
    _check_login_rate_limit(client_ip)

    if device_id and is_device_revoked(device_id):
        caps = get_effective_capabilities("viewer", role_overrides)
        return {
            "auth_required": True,
            "authenticated": False,
            "is_local": False,
            "is_admin": False,
            "admin_auth_configured": bool(cfg_token),
            "role": "viewer",
            "key_label": "",
            "viewer_readonly": True,
            "remote_archive_mode": archive_mode,
            "has_access_keys": has_keys,
            "capabilities": caps,
        }

    direct_candidates = [t for t in (bearer,) if t and t != "****"]
    is_authenticated = False
    resolved_role = "viewer"
    resolved_label = ""

    # 1) 직접 전달된 관리자 Bearer/세션 우선 확인 (main.py _resolve_elevated_identity 와 일치, SEC-11)
    for t in direct_candidates:
        sess = get_session_info(t, device_id, require_device_binding=True)
        if sess is not None and sess.get("role") == "admin":
            is_authenticated = True
            resolved_role = "admin"
            resolved_label = str(sess.get("key_label") or "관리자")
            break
        if hmac.compare_digest(t.encode("utf-8"), cfg_token.encode("utf-8")):
            is_authenticated = True
            resolved_role = "admin"
            resolved_label = "관리자"
            break

    # 2) pd_session 쿠키 확인 (SEC-03: /api/auth/status fetch 요청은 기기 바인딩 필수)
    if not is_authenticated and cookie_token and cookie_token != "****":
        sess = get_session_info(cookie_token, device_id, require_device_binding=True)
        if sess is not None:
            is_authenticated = True
            resolved_role = str(sess.get("role") or "admin")
            resolved_label = str(sess.get("key_label") or "")

    # 3) 직접 전달된 비관리자 세션 또는 모델 3 접속 키 확인
    if not is_authenticated and direct_candidates:
        for t in direct_candidates:
            sess = get_session_info(t, device_id, require_device_binding=True)
            if sess is not None:
                is_authenticated = True
                resolved_role = str(sess.get("role") or "admin")
                resolved_label = str(sess.get("key_label") or "")
                break
            mk = match_access_key(t)
            if mk is not None:
                is_authenticated = True
                resolved_role = str(mk.get("role") or "viewer")
                resolved_label = str(mk.get("label") or "")
                break

    if direct_candidates and not is_authenticated:
        _record_login_failure(client_ip)

    caps = get_effective_capabilities(resolved_role, role_overrides)
    return {
        "auth_required": True,
        "authenticated": is_authenticated,
        "is_local": False,
        "is_admin": is_authenticated and resolved_role == "admin",
        "admin_auth_configured": bool(cfg_token),
        "role": resolved_role if is_authenticated else "viewer",
        "key_label": resolved_label if is_authenticated else "",
        "viewer_readonly": _is_viewer_readonly_caps(resolved_role, caps) if is_authenticated else True,
        "remote_archive_mode": archive_mode,
        "has_access_keys": has_keys,
        "capabilities": caps,
    }

# Re-export shared rate-limiting helpers from common.py for backward compatibility (SEC-02)
from backend.routers.common import (

    _login_rate_lock, _login_failures,
    _check_login_rate_limit, _record_login_failure,
    _record_login_success, _get_client_ip
)

@router.post("/api/auth/login")
def auth_login_route(req: AuthLoginRequest, request: Request):
    """관리자 비밀번호 또는 편집자·열람자 접속 키를 검증하고 역할이 바인딩된 세션 쿠키(pd_session)를 발급합니다."""
    from backend.server_config import (
        match_access_key,
        get_role_permissions,
        get_admin_token_gen,
        is_remote_archive_mode_enabled,
    )
    from backend.services.permissions import get_effective_capabilities
    from backend.services.device_registry import SESSION_REMEMBER_TTL_SECONDS

    client_ip = _get_client_ip(request)
    is_local = is_local_same_pc(request)
    if not is_local:
        if is_server_config_io_locked():
            raise HTTPException(
                status_code=503,
                detail="서버 보안 설정 파일(server_config.json) 읽기 오류로 원격 로그인이 일시 차단되었습니다."
            )
        _check_login_rate_limit(client_ip)

    device_id = (request.headers.get("x-paperdana-device-id") or "").strip()
    cfg_token = get_configured_access_token()
    role_overrides = get_role_permissions()
    if not cfg_token:
        if not is_local:
            if is_remote_no_auth_enabled():
                # SEC-02 ③ (261107) / SEC-P2-03: 무암호 모드에서 연결 해제된 기기가 재연결할 때 감사 로그 기록
                if device_id:
                    from backend.services.device_registry import is_device_revoked, unrevoke_device
                    if is_device_revoked(device_id):
                        logger.warning("[Auth] 무암호 모드(allow_remote_no_auth)에서 차단된 기기(%s) 재연결 허용 (IP: %s)", device_id, client_ip)
                    unrevoke_device(device_id)
                eff_role = "viewer" if is_remote_archive_mode_enabled() else "personal_no_auth"
                return {
                    "status": "success",
                    "message": "원격 무암호 모드로 연결이 복구되었습니다.",
                    "role": eff_role,
                    "key_label": "",
                    "is_admin": False,
                    "capabilities": get_effective_capabilities(eff_role, role_overrides),
                }
            # SEC-05 / D-2 (261107): 비밀번호가 없으면 원격 로그인 자체가 성립하지 않는다(잠금 상태).
            raise HTTPException(status_code=403, detail=REMOTE_LOCKED_DETAIL)
        if device_id:
            from backend.services.device_registry import unrevoke_device
            unrevoke_device(device_id)
        return {
            "status": "success",
            "message": "원격 접근 인증이 활성화되어 있지 않습니다.",
            "role": "local",
            "key_label": "",
            "is_admin": True,
            "capabilities": get_effective_capabilities("local", role_overrides),
        }

    input_token = (req.token or "").strip()
    matched_role = ""
    matched_key_id = ""
    matched_key_label = ""

    if input_token and hmac.compare_digest(input_token.encode("utf-8"), cfg_token.encode("utf-8")):
        matched_role = "admin"
        matched_key_id = "__admin__"
        matched_key_label = "관리자"
    elif input_token:
        mk = match_access_key(input_token, touch_last_used=True)
        if mk is not None:
            matched_role = str(mk.get("role") or "viewer")
            matched_key_id = str(mk.get("id") or "")
            matched_key_label = str(mk.get("label") or "")

    if not matched_role:
        if not is_local:
            _record_login_failure(client_ip, debounce=False)
        raise HTTPException(status_code=401, detail="접속 키가 일치하지 않습니다.")

    if not is_local:
        _record_login_success(client_ip)

    from backend.services.device_registry import create_session, unrevoke_device, touch_device
    if device_id:
        unrevoke_device(device_id)

    ttl_seconds = int(SESSION_REMEMBER_TTL_SECONDS) if req.remember_me else SESSION_COOKIE_MAX_AGE
    session_id = create_session(
        device_id,
        ttl=ttl_seconds,
        role=matched_role,
        key_id=matched_key_id,
        key_label=matched_key_label,
        token_gen=get_admin_token_gen() if matched_role == "admin" else 1,
    )
    if device_id:
        try:
            touch_device(request, device_id, role=matched_role, key_label=matched_key_label)
        except Exception as exc:
            logger.debug("[Auth] touch_device on login skipped: %s", exc)

    caps = get_effective_capabilities(matched_role, role_overrides)
    resp = JSONResponse(content={
        "status": "success",
        "message": "인증되었습니다.",
        "token": session_id,
        "role": matched_role,
        "key_label": matched_key_label,
        "is_admin": matched_role == "admin",
        "viewer_readonly": _is_viewer_readonly_caps(matched_role, caps),
        "capabilities": caps,
        "remember_me": bool(req.remember_me),
    })
    resp.set_cookie(
        key="pd_session",
        value=session_id,
        httponly=True,
        samesite="lax",
        secure=_is_request_https(request),
        max_age=ttl_seconds,
        path="/"
    )
    return resp

@router.post("/api/auth/logout")
def auth_logout_route(request: Request):
    """브라우저 세션 쿠키(pd_session)와 전달된 세션 토큰을 함께 폐기하여 원격 세션을 로그아웃합니다 (SEC-04)."""
    from backend.services.device_registry import revoke_session
    cookie_token = request.cookies.get("pd_session", "")
    bearer_token = extract_bearer_token(request.headers.get("authorization", ""))
    header_token = (request.headers.get("x-paperdana-token") or "").strip()
    for tok in {t for t in (cookie_token, bearer_token, header_token) if t}:
        revoke_session(tok)
    resp = JSONResponse(content={"status": "success", "message": "로그아웃되었습니다."})
    resp.delete_cookie(key="pd_session", path="/")
    return resp


class FeedbackSubmitRequest(BaseModel):
    category: str = "bug"
    message: str
    contact_email: str = ""
    include_log: bool = False
    is_webview: bool = False
    client_log_excerpt: str = ""


def _build_feedback_diagnostics(request: Request, is_local: Optional[bool] = None) -> Dict[str, Any]:
    import platform
    from backend.config import get_distribution_channel
    from backend.telemetry import detect_os_name, is_docker_runtime, read_masked_error_log_excerpt

    local_flag = is_local_same_pc(request) if is_local is None else bool(is_local)
    can_include_log = bool(local_flag or has_valid_system_admin_auth(request))
    log_excerpt = read_masked_error_log_excerpt(get_runtime_dir(), include_runtime=True) if can_include_log else ""
    return {
        "version": __version__,
        "build": __build__,
        "channel": get_distribution_channel(),
        "os": detect_os_name(),
        "os_detail": f"{platform.system()} {platform.release()}".strip(),
        "docker": is_docker_runtime(),
        "can_include_log": can_include_log,
        "log_excerpt": log_excerpt,
    }


@router.get("/api/system/feedback-diagnostics")
def get_feedback_diagnostics_route(request: Request):
    """앱 내 버그 제보·문의 화면에 표시할 환경 진단 요약(로컬·관리자만 마스킹 로그 포함)을 반환한다."""
    is_local = is_local_same_pc(request)
    return _build_feedback_diagnostics(request, is_local=is_local)


@router.post("/api/system/feedback")
async def submit_feedback_route(body: FeedbackSubmitRequest, request: Request):
    """사용자가 명시적으로 작성한 버그 제보·기능 제안·문의를 수집 서버로 전송한다 (Level 2)."""
    from backend.telemetry import mask_diagnostic_log, submit_feedback_report

    category = str(body.category or "").strip().lower()
    if category not in ("bug", "feature", "question"):
        raise HTTPException(status_code=400, detail="유효하지 않은 문의 유형입니다.")

    message = str(body.message or "").strip()
    if len(message) < 2:
        raise HTTPException(status_code=400, detail="내용을 2자 이상 입력해 주세요.")
    if len(message) > 4000:
        raise HTTPException(status_code=400, detail="내용은 4000자 이하로 입력해 주세요.")

    contact_email = str(body.contact_email or "").strip()
    if len(contact_email) > 160 or (contact_email and not re.match(r"^[^\s@]+@[^\s@]+\.[^\s@]+$", contact_email)):
        raise HTTPException(status_code=400, detail="회신 이메일 형식이 올바르지 않습니다.")

    diag = _build_feedback_diagnostics(request)
    log_parts = []
    if body.include_log:
        if diag["can_include_log"] and diag["log_excerpt"]:
            log_parts.append(diag["log_excerpt"])
        client_log = mask_diagnostic_log(str(body.client_log_excerpt or ""), max_lines=25, max_chars=1500)
        if client_log:
            log_parts.append("[client]\n" + client_log)
    log_excerpt = mask_diagnostic_log("\n".join(log_parts), max_lines=50, max_chars=3000) if log_parts else ""

    payload = {
        "category": category,
        "message": message,
        "contact_email": contact_email,
        "version": diag["version"],
        "build": diag["build"],
        "channel": diag["channel"],
        "os": diag["os"],
        "is_webview": bool(body.is_webview),
        "log_excerpt": log_excerpt,
    }

    try:
        status, resp_data = await run_in_threadpool(submit_feedback_report, payload)
    except Exception as exc:
        logger.warning("[Feedback] Submit failed: %s", exc)
        raise HTTPException(
            status_code=502,
            detail="제보 서버에 연결하지 못했습니다. 진단 정보를 복사해 이메일로 보내주세요.",
        )

    if status == 429:
        raise HTTPException(status_code=429, detail="잠시 후 다시 시도해 주세요. (요청 횟수 제한)")
    if status == 409:
        raise HTTPException(status_code=409, detail="방금 같은 내용의 문의가 접수되었습니다. 잠시 후 다시 시도해 주세요.")
    if not (200 <= status < 300):
        raise HTTPException(
            status_code=502,
            detail="제보 전송에 실패했습니다. 진단 정보를 복사해 이메일로 보내주세요.",
        )

    return {
        "success": True,
        "id": resp_data.get("id"),
        "message": "문의 내용이 전송되었습니다.",
    }


class LocalClipboardWritePayload(BaseModel):
    text: str = ""


@router.post("/api/system/clipboard/read")
async def read_local_clipboard(request: Request):
    """본체 PC(동일 호스트) 전용 우클릭 붙여넣기 클립보드 읽기 폴백.

    - 원격 접속(LAN/터널 등)은 403으로 차단합니다.
    - 커스텀 헤더(X-Paperdana-Clipboard-Action: read) 및 전역 Same-Origin 미들웨어로
      교차 출처 요청을 원천 차단합니다.
    """
    if not is_local_same_pc(request):
        raise HTTPException(status_code=403, detail="로컬 본체 PC에서만 사용할 수 있습니다.")
    action_hdr = (request.headers.get("x-paperdana-clipboard-action") or "").strip().lower()
    if action_hdr != "read":
        raise HTTPException(status_code=400, detail="유효하지 않은 클립보드 요청입니다.")
    from backend.utils.fast_clipboard import read_from_clipboard
    text = await run_in_threadpool(read_from_clipboard)
    if text is None:
        return {"ok": False, "text": ""}
    return {"ok": True, "text": text}


@router.post("/api/system/clipboard/write")
async def write_local_clipboard(request: Request, body: LocalClipboardWritePayload):
    """본체 PC(동일 호스트) 전용 우클릭 복사/잘라내기 클립보드 쓰기 폴백."""
    if not is_local_same_pc(request):
        raise HTTPException(status_code=403, detail="로컬 본체 PC에서만 사용할 수 있습니다.")
    action_hdr = (request.headers.get("x-paperdana-clipboard-action") or "").strip().lower()
    if action_hdr != "write":
        raise HTTPException(status_code=400, detail="유효하지 않은 클립보드 요청입니다.")
    text = str(body.text or "")
    if len(text) > 2_000_000:
        raise HTTPException(status_code=413, detail="클립보드 복사 한도를 초과했습니다.")
    from backend.utils.fast_clipboard import copy_to_clipboard
    ok = await run_in_threadpool(copy_to_clipboard, text)
    return {"ok": bool(ok)}

