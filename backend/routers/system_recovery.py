"""
Paperdana Database Recovery and Cloud Sync Conflict Management Router (system_recovery.py)
Implements Phase 2:
- P1-5: SQLite integrity check and Recovery Mode endpoints
- P0-2: Cloud Drive conflict copy detection and resolution endpoints
"""
from pathlib import Path
from typing import Optional, Dict, Any, List
from pydantic import BaseModel
from fastapi import APIRouter, HTTPException, Request
from starlette.concurrency import run_in_threadpool

from backend.config import DATA_DIR
from backend.db.connection import (
    BACKUPS_DIR, DB_PATH, check_db_integrity,
    get_system_recovery_state, set_system_recovery_state,
    is_system_in_recovery_mode
)
from backend.vault_lock import acquire_or_check_library_lock
from backend.db.system_repo import list_backups, restore_backup
from backend.database import init_db
from backend.conflict_detector import (
    detect_vault_conflicts, resolve_db_conflict, clean_redundant_pdf_conflicts
)
from backend.routers.common import verify_system_admin, is_local_same_pc

router = APIRouter(tags=["Recovery & Cloud Conflicts"])


@router.get("/api/system/recovery/status")
def get_recovery_status_route(request: Request):
    """Returns database recovery mode status, error details, and list of available backups."""
    if getattr(getattr(request, "state", None), "no_shared_library", False):
        return {
            "recovery_mode": False,
            "error": "",
            "detail": "",
            "db_path": "",
            "detected_at": 0.0,
            "backups": [],
        }
    is_local = is_local_same_pc(request)
    state = get_system_recovery_state()
    err_msg = state.get("error", "")
    backups = list_backups()
    if not is_local:
        backups = [
            {
                **{k: v for k, v in b.items() if k not in ("path", "host")},
                "path": "",
                "host": "",
            }
            for b in backups
        ]
    return {
        "recovery_mode": is_system_in_recovery_mode(),
        "error": err_msg,
        "detail": err_msg,
        "db_path": state.get("db_path", "") if is_local else "",
        "detected_at": state.get("detected_at", 0.0),
        "backups": backups
    }


@router.post("/api/system/recovery/retry")
def retry_recovery_route(request: Request):
    """
    Re-runs PRAGMA quick_check to verify if cloud sync has finished downloading
    and automatically clears recovery mode upon success.
    """
    verify_system_admin(request)
    is_healthy, err = check_db_integrity(DB_PATH)
    if not is_healthy:
        set_system_recovery_state(True, err, str(DB_PATH))
        raise HTTPException(status_code=400, detail=f"데이터베이스 무결성 검사 실패: {err}")

    try:
        # DAT-P0-01: 복구 상태 해제 및 잠금 승격(read_only 해제) 이후 스키마 마이그레이션(init_db)을 수행해야 구버전 백업도 무사히 마이그레이션됨
        set_system_recovery_state(False, "", "")
        lock_state = acquire_or_check_library_lock(force=False)
        if not lock_state.get("read_only"):
            init_db()
        return {
            "status": "recovered",
            "recovered": True,
            "ok": True,
            "read_only": lock_state.get("read_only", False),
            "message": "데이터베이스 무결성 검사를 통과해 정상 모드로 복구했습니다."
        }
    except Exception as e:
        set_system_recovery_state(True, str(e), str(DB_PATH))
        raise HTTPException(status_code=500, detail=f"데이터베이스 스키마 초기화 실패: {e}")


class RecoveryRestoreRequest(BaseModel):
    backup_filename: Optional[str] = None
    filename: Optional[str] = None


@router.post("/api/system/recovery/restore")
def restore_recovery_route(req: RecoveryRestoreRequest, request: Request):
    """
    Restores the database from a selected backup snapshot, verifies integrity,
    and clears recovery mode upon success.
    """
    verify_system_admin(request)
    raw_name = (req.backup_filename or req.filename or "").strip()
    if not raw_name:
        raise HTTPException(status_code=400, detail="복구할 백업 파일명이 지정되지 않았습니다.")
    safe_name = Path(raw_name).name
    backup_file = BACKUPS_DIR / safe_name
    if backup_file.is_symlink() or not backup_file.exists() or not backup_file.resolve().is_relative_to(BACKUPS_DIR.resolve()):
        raise HTTPException(status_code=404, detail="지정된 백업 파일을 찾을 수 없습니다.")

    try:
        res = restore_backup(backup_file)
        is_healthy, err = check_db_integrity(DB_PATH)
        if not is_healthy:
            set_system_recovery_state(True, f"복원 후 무결성 검사 실패: {err}", str(DB_PATH))
            raise HTTPException(status_code=500, detail=f"백업 복원 후 무결성 검증 실패: {err}")

        # DAT-P0-01: 복구 상태 해제 및 잠금 승격(read_only 해제) 이후 스키마 마이그레이션(init_db)을 수행해야 구버전 백업도 무사히 마이그레이션됨
        set_system_recovery_state(False, "", "")
        lock_state = acquire_or_check_library_lock(force=False)
        if not lock_state.get("read_only"):
            init_db()
        return {
            "status": "restored",
            "ok": True,
            "read_only": lock_state.get("read_only", False),
            "message": f"백업 '{safe_name}'에서 복구했습니다.",
            "details": res
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"백업 복구 실패: {e}")


@router.get("/api/system/conflicts")
def get_system_conflicts_route(request: Request):
    """Detects and returns all cloud sync conflict files (DB, lock, PDF). (SEC-07)"""
    verify_system_admin(request)
    return detect_vault_conflicts()


class ConflictResolveRequest(BaseModel):
    filename: Optional[str] = None
    conflict_db_name: Optional[str] = None
    action: str = "merge"  # "merge" | "archive" | "delete"


@router.post("/api/system/conflicts/resolve")
def resolve_conflict_route(req: ConflictResolveRequest, request: Request):
    """
    Resolves a cloud conflict DB file:
    - 'merge': Absorbs missing papers, notes, tags into active DB via vault_merger
    - 'archive': Moves file to data/conflict_archive/
    - 'delete': Deletes the conflict file
    """
    verify_system_admin(request)
    raw_name = (req.filename or req.conflict_db_name or "").strip()
    if not raw_name:
        raise HTTPException(status_code=400, detail="충돌 파일명이 지정되지 않았습니다.")
    target_path = DATA_DIR / Path(raw_name).name
    if not target_path.exists():
        raise HTTPException(status_code=404, detail=f"충돌 파일을 찾을 수 없습니다: {raw_name}")
    try:
        res = resolve_db_conflict(str(target_path), action=req.action)
        if isinstance(res, dict):
            res.setdefault("ok", True)
            if "details" in res and "merge_result" not in res:
                res["merge_result"] = res["details"]
        return res
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"충돌 해결 실패: {e}")


@router.post("/api/system/conflicts/clean-clones")
def clean_conflict_clones_route(request: Request):
    """Deletes redundant identical PDF conflict clones that match original SHA-256."""
    verify_system_admin(request)
    return clean_redundant_pdf_conflicts()

