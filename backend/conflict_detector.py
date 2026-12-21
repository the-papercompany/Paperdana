import logging
"""
Paperdana Cloud Sync Conflict Detector and Resolver (conflict_detector.py)
Detects and handles Google Drive, Dropbox, OneDrive, and iCloud conflict files:
- DB conflicts: data/paperdana (1).db, data/paperdana - 복사본.db
- Lock conflicts: .paperdana (1).lock
- PDF conflicts: papers/논문 (1).pdf
"""
import os
import re
import time
import shutil
import tempfile
import hashlib
from pathlib import Path
from typing import Dict, Any, List, Optional

from backend.config import LIBRARY_ROOT, PAPERS_DIR, DATA_DIR, LIBRARY_WRITE_LOCK, to_relative_posix

logger = logging.getLogger("paperdana.conflict_detector")


CONFLICT_FILE_REGEX = re.compile(
    r"^(?P<base>.+?)(?:(?:\s\((?P<num>\d+)\)|\((?P<num_nospace>[1-9]\d?)\))|\s*-\s*(?P<copy>복사본|Copy|사본))(?P<ext>\.[a-zA-Z0-9]+)$",
    re.IGNORECASE
)


def calculate_hash(filepath: Path) -> str:
    """Calculates SHA-256 hash of a file."""
    hasher = hashlib.sha256()
    try:
        with open(filepath, "rb") as f:
            while chunk := f.read(65536):
                hasher.update(chunk)
        return hasher.hexdigest()
    except Exception:
        return ""


def detect_vault_conflicts(vault_root: Optional[Path] = None) -> Dict[str, Any]:
    """
    Scans the given vault root (defaults to active LIBRARY_ROOT) for cloud sync conflict files.
    """
    r = (vault_root or LIBRARY_ROOT).resolve()
    data_dir = r / "data"
    papers_dir = r / "papers"

    db_conflicts: List[Dict[str, Any]] = []
    lock_conflicts: List[Dict[str, Any]] = []
    pdf_conflicts: List[Dict[str, Any]] = []

    # 1. Detect DB conflict files in data/
    if data_dir.exists():
        for p in data_dir.iterdir():
            if not p.is_file():
                continue
            name = p.name
            if name.lower() == "paperdana.db":
                continue
            # Match conflict pattern: paperdana (1).db, paperdana - 복사본.db, etc.
            if name.lower().startswith("paperdana") and name.lower().endswith(".db"):
                if CONFLICT_FILE_REGEX.match(name) or "conflicted" in name.lower() or "복사본" in name:
                    st = p.stat()
                    db_conflicts.append({
                        "filename": name,
                        "path": str(p),
                        "size_bytes": st.st_size,
                        "mtime": st.st_mtime,
                        "created_at": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(st.st_mtime))
                    })

    # 2. Detect Lock conflict files in vault root
    for p in r.iterdir():
        if not p.is_file():
            continue
        name = p.name
        if name == ".paperdana.lock":
            continue
        if name.startswith(".paperdana") and name.endswith(".lock"):
            st = p.stat()
            lock_conflicts.append({
                "filename": name,
                "path": str(p),
                "size_bytes": st.st_size,
                "mtime": st.st_mtime
            })

    # 3. Detect PDF conflict files in papers/ (ignoring files already in trash)
    if papers_dir.exists():
        deleted_filenames = set()
        db_file = data_dir / "paperdana.db"
        if db_file.exists():
            import sqlite3
            from contextlib import closing
            from backend.db.connection import to_sqlite_uri
            try:
                try:
                    ro_conn = sqlite3.connect(to_sqlite_uri(db_file, mode="ro"), uri=True, timeout=5.0)
                except sqlite3.OperationalError:
                    ro_conn = sqlite3.connect(str(db_file), timeout=5.0)
                    ro_conn.execute("PRAGMA query_only = ON;")
                with closing(ro_conn) as conn:
                    cur = conn.cursor()
                    cur.execute("SELECT filename FROM papers WHERE is_deleted = 1")
                    deleted_filenames = {row[0] for row in cur.fetchall() if row[0]}
            except Exception:
                pass

        pdf_files = [p for p in papers_dir.iterdir() if p.is_file() and p.suffix.lower() == ".pdf" and p.name not in deleted_filenames]
        conflict_candidates = []
        normal_files = []
        for p in pdf_files:
            m = CONFLICT_FILE_REGEX.match(p.name)
            if m:
                conflict_candidates.append((p, m))
            else:
                normal_files.append(p)

        hash_to_normal_file = {}
        for p in normal_files:
            h = calculate_hash(p)
            if h:
                hash_to_normal_file[h] = p

        for p, m in conflict_candidates:
            base_name = m.group("base") + m.group("ext")
            base_path = papers_dir / base_name
            st = p.stat()
            is_identical = False
            base_exists = base_path.exists()
            h_conflict = calculate_hash(p)

            if base_exists:
                # Compare file size first
                base_st = base_path.stat()
                if base_st.st_size == st.st_size:
                    h_base = calculate_hash(base_path)
                    is_identical = bool(h_conflict and h_conflict == h_base)

            # Fallback cross-match: if base_name doesn't match by filename, check if identical content exists in vault
            if not is_identical and h_conflict and h_conflict in hash_to_normal_file:
                matched_normal = hash_to_normal_file[h_conflict]
                base_name = matched_normal.name
                base_exists = True
                is_identical = True

            pdf_conflicts.append({
                "filename": p.name,
                "path": str(p),
                "base_filename": base_name,
                "base_exists": base_exists,
                "is_identical": is_identical,
                "size_bytes": st.st_size,
                "mtime": st.st_mtime
            })

    has_conflicts = bool(db_conflicts or lock_conflicts or pdf_conflicts)
    return {
        "has_conflicts": has_conflicts,
        "db_conflicts": db_conflicts,
        "lock_conflicts": lock_conflicts,
        "pdf_conflicts": pdf_conflicts,
        "summary": {
            "db_count": len(db_conflicts),
            "lock_count": len(lock_conflicts),
            "pdf_count": len(pdf_conflicts),
            "identical_pdf_count": len([x for x in pdf_conflicts if x["is_identical"]])
        }
    }


def resolve_db_conflict(conflict_path_str: str, action: str = "merge") -> Dict[str, Any]:
    """
    Resolves a DB conflict file:
    - action='merge': Absorbs missing papers, notes, tags into active DB via vault_merger, then renames file to .merged
    - action='archive': Moves file to data/conflict_archive/
    - action='delete': Safely deletes the conflict DB file
    """
    from backend.config import DB_BACKUPS_DIR, DB_PATH

    raw_path = Path(conflict_path_str)
    if raw_path.is_symlink():
        raise ValueError("심볼릭 링크 파일은 충돌 복구 대상으로 처리할 수 없습니다.")
    conflict_path = raw_path.resolve()
    if not conflict_path.exists() or not conflict_path.is_file() or conflict_path.is_symlink():
        raise FileNotFoundError(f"충돌 DB 파일을 찾을 수 없습니다: {conflict_path.name}")

    # SEC-P1-06: 활성 DB, 백업 폴더, 또는 detect_vault_conflicts()에 식별되지 않은 파일 조작 차단
    active_db_resolved = DB_PATH.resolve()
    backups_resolved = DB_BACKUPS_DIR.resolve()
    if conflict_path == active_db_resolved or conflict_path.is_relative_to(backups_resolved):
        raise ValueError("활성 데이터베이스 또는 백업 파일은 충돌 파일로 처리할 수 없습니다.")

    allowed_conflicts = {
        Path(item["path"]).resolve()
        for item in (detect_vault_conflicts().get("db_conflicts") or [])
        if isinstance(item, dict) and item.get("path")
    }
    if conflict_path not in allowed_conflicts:
        raise ValueError(f"식별된 클라우드 충돌 DB 파일이 아닙니다: {conflict_path.name}")

    with LIBRARY_WRITE_LOCK:
        if action == "merge":
            from backend.vault_merger import merge_vault
            # Create temporary pseudo-vault structure to feed into existing merge engine
            with tempfile.TemporaryDirectory() as tmp_dir:
                tmp_root = Path(tmp_dir)
                tmp_data = tmp_root / "data"
                tmp_data.mkdir(parents=True, exist_ok=True)
                # Copy conflict db as paperdana.db in temp vault
                temp_db = tmp_data / "paperdana.db"
                shutil.copy2(conflict_path, temp_db)

                # Execute merge engine in same_vault_conflict mode
                result = merge_vault(str(tmp_root), same_vault_conflict=True)

            # Mark conflict file as merged so it won't be flagged again
            merged_path = conflict_path.with_name(f"{conflict_path.name}.merged")
            renamed = False
            last_err: Optional[Exception] = None
            for delay in (0.0, 0.1, 0.25):
                if delay:
                    time.sleep(delay)
                try:
                    conflict_path.replace(merged_path)
                    renamed = True
                    break
                except Exception as e:
                    last_err = e
                    try:
                        shutil.move(str(conflict_path), str(merged_path))
                        renamed = True
                        break
                    except Exception as e2:
                        last_err = e2
            if not renamed:
                logger.error("[ConflictDetector] Failed renaming merged conflict file %s: %s", conflict_path.name, last_err)
                raise RuntimeError(f"충돌 병합 후 파일 이름 변경 실패(.merged): {last_err}")

            return {
                "status": "success",
                "ok": True,
                "action": "merge",
                "merge_result": result,
                "message": f"충돌 DB '{conflict_path.name}'의 데이터를 현재 서재에 병합했습니다."
            }

        elif action == "archive":
            archive_dir = DATA_DIR / "conflict_archive"
            archive_dir.mkdir(parents=True, exist_ok=True)
            dest = archive_dir / conflict_path.name
            shutil.move(str(conflict_path), str(dest))
            return {
                "status": "success",
                "action": "archive",
                "archived_path": str(dest),
                "message": f"충돌 DB '{conflict_path.name}'을(를) 'data/conflict_archive/'로 옮겼습니다."
            }

        elif action == "delete":
            conflict_path.unlink(missing_ok=True)
            return {
                "status": "success",
                "action": "delete",
                "message": f"충돌 DB '{conflict_path.name}'이(가) 삭제되었습니다."
            }
        else:
            raise ValueError(f"지원하지 않는 조치 유형입니다: {action}")


def clean_redundant_pdf_conflicts(vault_root: Optional[Path] = None) -> Dict[str, Any]:
    """
    Safely removes identical PDF conflict clones (files with exact same SHA-256 hash as the original).
    Commits DB update inside LIBRARY_WRITE_LOCK before unlinking disk files (DAT-P1-04).
    """
    from backend.db.connection import db_session, is_library_read_only

    if is_library_read_only():
        raise PermissionError("읽기 전용 상태에서는 중복 PDF 충돌 파일을 정리할 수 없습니다.")

    conflicts = detect_vault_conflicts(vault_root)
    cleaned = []
    for item in conflicts.get("pdf_conflicts", []):
        if item.get("is_identical"):
            p = Path(item["path"])
            try:
                with LIBRARY_WRITE_LOCK:
                    if is_library_read_only():
                        break
                    with db_session() as conn:
                        conn.execute(
                            "UPDATE papers SET is_deleted = 1, updated_at = CURRENT_TIMESTAMP WHERE filename = ?",
                            (item["filename"],),
                        )
                    p.unlink(missing_ok=True)
                    cleaned.append(item["filename"])
            except Exception as e:
                logger.warning(f"[ConflictDetector] Notice: Could not clean identical PDF clone {p.name}: {e}")

    # Also clean lock conflicts if any
    cleaned_locks = []
    for item in conflicts.get("lock_conflicts", []):
        p = Path(item["path"])
        try:
            p.unlink(missing_ok=True)
            cleaned_locks.append(item["filename"])
        except Exception:
            pass

    return {
        "status": "success",
        "ok": True,
        "cleaned_count": len(cleaned),
        "cleaned_pdf_clones": cleaned,
        "cleaned_locks": cleaned_locks,
        "count": len(cleaned) + len(cleaned_locks)
    }
