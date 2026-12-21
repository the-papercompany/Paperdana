"""
Paperdana 애드온 관리 API (v0.10.26).

- GET  /api/addons                       목록 (Level 2)
- POST /api/addons/{addon_id}/install    설치 (Level 3b — 이 PC 설정을 바꾸는 관리 작업)
- POST /api/addons/{addon_id}/enable     켜기 (3b)
- POST /api/addons/{addon_id}/disable    끄기 (3b)
- POST /api/addons/{addon_id}/uninstall  삭제 (3b): 설치 상태·설정을 지운다. 서재 데이터는 기본으로 남긴다({"delete_library_data": true} 면 지금 서재의 것도).
- GET  /api/addons/{addon_id}/settings   설정 칸과 값 (2, 비밀 칸은 저장 여부와 가린 값만)      — v0.10.33
- POST /api/addons/{addon_id}/settings   설정 저장 (3b, 명세에 있는 칸만)                      — v0.10.33
- GET  /static/addons/{addon_id}/{name}  애드온의 화면 파일·그림(.js .css .svg .png …, 설치된 것만) (1)
설계: docs/plan/261109-addon_foundation_and_ocr_rework_plan.md §1
"""

import logging
import os
import re
import sys
import tempfile
from pathlib import Path
from typing import Optional

logger = logging.getLogger("paperdana.routers.addons")

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool

from backend.addons import registry, store
from backend.routers.common import (
    is_docker_environment,
    is_local_same_pc,
    open_path_in_os,
    stream_upload_with_limit,
    verify_system_admin,
)

router = APIRouter(tags=["Add-ons"])


def _known(addon_id: str) -> None:
    if addon_id not in registry.load_manifests():
        raise HTTPException(status_code=404, detail="없는 애드온입니다.")


@router.get("/api/addons")
def list_addons_route():
    from backend.addons import store
    store.refresh_catalog_async()   # 릴리즈 목록이 오래됐으면 뒤에서 다시 읽는다(이번 응답은 저장해 둔 것)
    return {
        "addons": registry.list_addons(),
        "catalog": registry.catalog_info(),
        "categories": registry.category_definitions(),
    }


@router.post("/api/addons/refresh-catalog")
def refresh_catalog_route(request: Request):
    """[새 버전 확인]: GitHub Releases 에서 지금 다시 읽는다 (3b — 이 PC 의 GitHub 토큰으로 밖에 묻는다)."""
    verify_system_admin(request)
    from backend.addons import store
    store.refresh_catalog(force=True)
    registry.load_manifests(force=True)
    return {
        "addons": registry.list_addons(),
        "catalog": registry.catalog_info(),
        "categories": registry.category_definitions(),
    }


@router.post("/api/addons/install-from-zip")
async def install_addon_from_zip_route(
    request: Request,
    file: UploadFile = File(...),
    register_repo: bool = Form(True),
    task_id: Optional[str] = Form(None),
):
    """외부에서 내려받은 애드온 ZIP 파일을 직접 업로드하여 설치한다 (Level 3b)."""
    verify_system_admin(request)
    if not file.filename or not file.filename.lower().endswith(".zip"):
        raise HTTPException(status_code=400, detail="ZIP 파일만 업로드할 수 있습니다.")
    tmp_path: Optional[Path] = None
    try:
        registry.set_install_progress(task_id, "extracting")
        with tempfile.NamedTemporaryFile(prefix="pd_addon_", suffix=".zip", delete=False) as tf:
            tmp_path = Path(tf.name)
        await stream_upload_with_limit(file, tmp_path, store.MAX_ZIP_BYTES, require_pdf_magic=False)

        def _install_zip_sync(zip_file_path: Path, reg_repo: bool, tid: Optional[str]):
            content = zip_file_path.read_bytes()
            return registry.install_from_zip_bytes(content, register_repo=reg_repo, task_id=tid)

        addon = await run_in_threadpool(_install_zip_sync, tmp_path, register_repo, task_id)
        return {"addon": addon}
    except HTTPException:
        raise
    except ValueError as e:
        logger.warning("[Addons] ZIP 설치 거부: %s", e)
        raise HTTPException(status_code=409, detail=str(e))
    except Exception as e:
        logger.warning("[Addons] ZIP 설치 오류: %s", e, exc_info=True)
        raise HTTPException(status_code=500, detail=f"설치 중 오류가 발생했습니다: {e}")
    finally:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)


class InstallFromGithubRequest(BaseModel):
    url: str
    task_id: Optional[str] = None


class InstallTaskRequest(BaseModel):
    task_id: Optional[str] = None
    reset_settings: bool = False


class AddCustomRepoRequest(BaseModel):
    repo: str
    name: Optional[str] = ""


@router.get("/api/addons/repos")
def list_addon_repos_route():
    """사용자가 등록한 추가 애드온 저장소 목록을 조회한다 (Level 2)."""
    return {"repos": registry.list_custom_repos()}


@router.post("/api/addons/repos")
def add_addon_repo_route(request: Request, body: AddCustomRepoRequest):
    """사용자 지정 애드온 저장소를 등록하고 카탈로그를 갱신한다 (Level 3b)."""
    verify_system_admin(request)
    repo_input = (body.repo or "").strip()
    if not repo_input:
        raise HTTPException(status_code=400, detail="저장소 주소 또는 owner/repo를 입력해 주세요.")
    try:
        repos = registry.add_custom_repo(repo_input, name=body.name or "", auto_registered=False)
        return {"repos": repos}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"저장소 등록 중 오류가 발생했습니다: {e}")


@router.delete("/api/addons/repos/{owner}/{repo}")
def delete_addon_repo_route(owner: str, repo: str, request: Request):
    """등록된 애드온 저장소를 제거한다 (Level 3b)."""
    verify_system_admin(request)
    target = f"{owner}/{repo}".strip()
    try:
        repos = registry.remove_custom_repo(target)
        return {"repos": repos}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"저장소 삭제 중 오류가 발생했습니다: {e}")


@router.get("/api/addons/install-progress/{task_id}")
def get_addon_install_progress_route(task_id: str):
    """진행 중인 애드온 설치·업데이트 작업의 단계와 바이트 진행률을 조회한다 (Level 2)."""
    return registry.get_install_progress(task_id)


@router.post("/api/addons/install-from-github")
def install_addon_from_github_route(request: Request, body: InstallFromGithubRequest):
    """GitHub 저장소(owner/repo 또는 URL)에서 추가 기능을 내려받아 설치한다 (Level 3b)."""
    verify_system_admin(request)
    url = (body.url or "").strip()
    if not url:
        raise HTTPException(status_code=400, detail="GitHub 저장소 주소 또는 owner/repo를 입력해 주세요.")
    try:
        addon = registry.install_from_github(url, task_id=body.task_id)
        return {"addon": addon}
    except ValueError as e:
        logger.warning("[Addons] GitHub 설치 거부: %s", e)
        raise HTTPException(status_code=409, detail=str(e))
    except Exception as e:
        logger.warning("[Addons] GitHub 설치 오류: %s", e, exc_info=True)
        raise HTTPException(status_code=500, detail=f"설치 중 오류가 발생했습니다: {e}")



@router.post("/api/addons/{addon_id}/install")
def install_addon_route(addon_id: str, request: Request, body: Optional[InstallTaskRequest] = None):
    verify_system_admin(request)
    _known(addon_id)
    try:
        return {
            "addon": registry.install(
                addon_id,
                task_id=body.task_id if body else None,
                reset_settings=bool(body and body.reset_settings),
            )
        }
    except ValueError as e:
        raise HTTPException(status_code=409, detail=str(e))


@router.post("/api/addons/{addon_id}/enable")
def enable_addon_route(addon_id: str, request: Request):
    verify_system_admin(request)
    _known(addon_id)
    try:
        return {"addon": registry.set_enabled(addon_id, True)}
    except ValueError as e:
        raise HTTPException(status_code=409, detail=str(e))


@router.post("/api/addons/{addon_id}/disable")
def disable_addon_route(addon_id: str, request: Request):
    verify_system_admin(request)
    _known(addon_id)
    try:
        return {"addon": registry.set_enabled(addon_id, False)}
    except ValueError as e:
        raise HTTPException(status_code=409, detail=str(e))


class UninstallRequest(BaseModel):
    delete_library_data: bool = False   # v0.10.35: 지금 서재의 <서재>/addons/<id>/ 도 지우기 (기본 남김)
    remove_custom_repo: bool = False    # 연결된 비공식 사용자 등록 저장소도 함께 해제 (다른 설치 애드온이 없을 때)


@router.post("/api/addons/{addon_id}/update")
def update_addon_route(addon_id: str, request: Request, body: Optional[InstallTaskRequest] = None):
    """가장 새 버전으로 바꾼다(지금 버전은 '이전 버전'으로 보관). 3b."""
    verify_system_admin(request)
    _known(addon_id)
    try:
        return {"addon": registry.update(addon_id, task_id=body.task_id if body else None)}
    except ValueError as e:
        raise HTTPException(status_code=409, detail=str(e))


@router.post("/api/addons/{addon_id}/rollback")
def rollback_addon_route(addon_id: str, request: Request):
    """바로 전 버전으로 되돌린다. 3b."""
    verify_system_admin(request)
    _known(addon_id)
    try:
        return {"addon": registry.rollback(addon_id)}
    except ValueError as e:
        raise HTTPException(status_code=409, detail=str(e))


@router.get("/api/addons/{addon_id}/data-summary")
def addon_data_summary_route(addon_id: str, request: Request):
    """애드온이 현재 서재 전용 폴더(<서재>/addons/<id>/)에 남긴 데이터 요약을 반환한다 (3b)."""
    verify_system_admin(request)
    _known(addon_id)
    summary = registry.library_data_summary(addon_id)
    return {
        "exists": bool(summary["exists"]),
        "file_count": int(summary["file_count"]),
        "total_bytes": int(summary["total_bytes"]),
        "is_local": bool(is_local_same_pc(request)),
    }


@router.post("/api/addons/{addon_id}/data/open-folder")
def open_addon_data_folder_route(addon_id: str, request: Request):
    """서버 PC 로컬 접속일 때만 애드온 서재 데이터 폴더(<서재>/addons/<id>/)를 OS 탐색기로 연다."""
    if not is_local_same_pc(request):
        raise HTTPException(status_code=403, detail="데이터 폴더 열기는 서버 PC 로컬 접속에서만 사용할 수 있습니다.")
    _known(addon_id)
    if is_docker_environment():
        raise HTTPException(status_code=400, detail="컨테이너(Docker) 환경에서는 탐색기를 열 수 없습니다.")
    summary = registry.library_data_summary(addon_id)
    target_dir: Optional[Path] = summary.get("dir")
    if not target_dir or not target_dir.is_dir():
        raise HTTPException(status_code=404, detail="애드온 서재 데이터 폴더를 찾을 수 없습니다.")
    try:
        if sys.platform not in ("win32", "darwin") and not (
            os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")
        ):
            raise HTTPException(status_code=400, detail="GUI 디스플레이가 없는 환경에서는 탐색기를 열 수 없습니다.")
        open_path_in_os(target_dir)
        return {"status": "success"}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"폴더 열기 실패: {e}")


@router.get("/api/addons/{addon_id}/data/backup")
def download_addon_data_backup_route(addon_id: str, request: Request):
    """애드온 서재 데이터 폴더(<서재>/addons/<id>/)를 ZIP으로 묶어 내려준다 (3b)."""
    verify_system_admin(request)
    _known(addon_id)
    try:
        tmp_zip = registry.create_library_data_backup_zip(addon_id)
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"데이터 압축 실패: {e}")

    def _cleanup(p: Path) -> None:
        p.unlink(missing_ok=True)

    return FileResponse(
        path=str(tmp_zip),
        media_type="application/zip",
        filename=f"{addon_id}-library-data.zip",
        background=BackgroundTask(_cleanup, tmp_zip),
    )


@router.post("/api/addons/{addon_id}/uninstall")
def uninstall_addon_route(addon_id: str, request: Request, body: Optional[UninstallRequest] = None):
    verify_system_admin(request)
    _known(addon_id)
    return {
        "addon": registry.uninstall(
            addon_id,
            delete_library_data=bool(body and body.delete_library_data),
            remove_custom_repo=bool(body and body.remove_custom_repo),
        )
    }


_MEDIA = {"js": "text/javascript; charset=utf-8", "css": "text/css; charset=utf-8", "svg": "image/svg+xml",
          "png": "image/png", "webp": "image/webp", "jpg": "image/jpeg", "jpeg": "image/jpeg",
          "wasm": "application/wasm"}


class AddonSettingsUpdate(BaseModel):
    values: dict = {}


@router.get("/api/addons/{addon_id}/settings")
def get_addon_settings_route(addon_id: str):
    _known(addon_id)
    return registry.settings_view(addon_id)


@router.post("/api/addons/{addon_id}/settings")
def save_addon_settings_route(addon_id: str, body: AddonSettingsUpdate, request: Request):
    verify_system_admin(request)
    _known(addon_id)
    if not registry.get_state(addon_id)["installed"]:
        raise HTTPException(status_code=409, detail="먼저 애드온을 설치해 주세요.")
    return registry.save_settings(addon_id, body.values or {})


_ADDON_HASH_RE = re.compile(r"^[0-9a-f]{8}$")


@router.get("/static/addons/{addon_id}/{file_path:path}")
def addon_static_route(addon_id: str, file_path: str, request: Request):
    """추가 기능 폴더의 static/ 안 화면 파일(하위 폴더 포함).
    내용 해시(&h=<8hex>)가 함께 요청된 경우에만 immutable 장기 캐시를 허용하고,
    해시가 없는 직접 요청은 구버전 고착 방지를 위해 no-cache, must-revalidate 를 유지한다."""
    path = registry.static_file(addon_id, file_path)
    if not path:
        raise HTTPException(status_code=404, detail="Not Found")
    ext = file_path.rsplit(".", 1)[-1].lower()
    h_param = request.query_params.get("h", "") if request else ""
    actual_hash = registry._addon_static_hash(addon_id, file_path) if _ADDON_HASH_RE.match(h_param) else ""
    cache_ctrl = (
        "public, max-age=31536000, immutable"
        if (actual_hash and h_param == actual_hash)
        else "no-cache, must-revalidate"
    )
    resp_headers = {
        "Cache-Control": cache_ctrl,
        "X-Content-Type-Options": "nosniff",
    }
    if ext == "svg":
        resp_headers["Content-Security-Policy"] = "sandbox; default-src 'none'; style-src 'unsafe-inline'"
    return FileResponse(
        str(path),
        media_type=_MEDIA[ext],
        headers=resp_headers,
    )
