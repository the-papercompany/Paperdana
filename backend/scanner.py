import logging
import os
import hashlib
import threading
from contextlib import closing
from pathlib import Path
from typing import Dict, Any, Optional, List, Tuple
from .database import (
    upsert_paper,
    update_paper_file_info,
    update_paper_file_replacement,
    mark_paper_missing,
    unmark_paper_missing,
    update_paper_hash,
    create_backup,
    get_connection,
    THUMBNAILS_DIR
)
from backend.config import to_relative_posix, LIBRARY_WRITE_LOCK
from .metadata_extractor import parse_pdf, parse_filename_biblio

logger = logging.getLogger("paperdana.scanner")

_SCAN_LOCK = threading.RLock()

def create_fallback_paper_meta(file_path: Path, computed_hash: str = "") -> Dict[str, Any]:
    """
    Creates a resilient baseline metadata dictionary when PyMuPDF/fitz parsing fails
    (e.g. strict PDF/A constraints, broken trailers, or permission-restricted documents).
    Guarantees that no valid paper file on disk is skipped or lost from the library.
    """
    fn = file_path.name
    fn_meta = parse_filename_biblio(fn)
    fallback_title = fn_meta.get("title") or file_path.stem.strip() or fn
    return {
        "filename": fn,
        "filepath": to_relative_posix(file_path),
        "file_size": file_path.stat().st_size if file_path.exists() else 0,
        "page_count": 1,
        "title": fallback_title,
        "subtitle": fn_meta.get("subtitle", ""),
        "authors": fn_meta.get("authors", ""),
        "year": fn_meta.get("year", ""),
        "month": "",
        "journal": fn_meta.get("journal", ""),
        "volume": fn_meta.get("volume", ""),
        "issue": fn_meta.get("issue", ""),
        "pages": "",
        "publisher": fn_meta.get("publisher", ""),
        "doc_type": "journal",
        "keywords": "",
        "abstract": "",
        "doi": "",
        "file_hash": computed_hash
    }

def calculate_file_hash(filepath: Path) -> str:
    """Calculates SHA-256 hash of a file reading in chunks."""
    hasher = hashlib.sha256()
    try:
        with open(filepath, 'rb') as f:
            while chunk := f.read(65536):
                hasher.update(chunk)
        return hasher.hexdigest()
    except Exception as e:
        logger.error(f"Error hashing {filepath}: {e}")
        return ""

def scan_papers_directory(
    papers_dir: Path,
    force_rescan: bool = False,
    precomputed_hashes: Optional[Dict[str, str]] = None,
    skip_auto_backup: bool = False
) -> Dict[str, Any]:
    # DAT-05 (261107 감사 수용): 파일 쓰기 경로(이름 변경·파일 교체·업로드·메타 주입)와 동일한
    # LIBRARY_WRITE_LOCK 을 함께 잡아(락 순서: _SCAN_LOCK -> LIBRARY_WRITE_LOCK 고정)
    # 스캔 도중 파일 이동으로 인한 유령 레코드 생성 및 정상 논문 누락 오판을 원천 차단한다.
    with _SCAN_LOCK:
        with LIBRARY_WRITE_LOCK:
            result = _scan_papers_directory_unlocked(papers_dir, force_rescan, precomputed_hashes, skip_auto_backup)
    # 261108 PDF 인덱싱 계획: 락을 놓은 뒤 본문 색인 작업자에 변경 신호만 보낸다 (색인은 기다리지 않는다).
    # 작업자는 서재 DB 와 색인 상태를 비교해 새로 생기거나 바뀐 논문을 스스로 찾는다.
    from backend.services.fulltext_indexer import notify_fulltext_changed
    notify_fulltext_changed()
    return result


def _scan_papers_directory_unlocked(
    papers_dir: Path,
    force_rescan: bool = False,
    precomputed_hashes: Optional[Dict[str, str]] = None,
    skip_auto_backup: bool = False
) -> Dict[str, Any]:
    from backend.database import is_library_read_only
    if is_library_read_only():
        return {"added": 0, "updated": 0, "renamed": 0, "recovered": 0, "missing": 0, "total": 0, "active_total": 0, "trash_total": 0, "read_only": True}
    papers_dir.mkdir(parents=True, exist_ok=True)
    THUMBNAILS_DIR.mkdir(parents=True, exist_ok=True)
    known_hashes = precomputed_hashes or {}
    
    # Disk files mapping: filename -> Path (case-insensitive for Linux/Docker compatibility)
    disk_files = {p.name: p for p in papers_dir.iterdir() if p.is_file() and p.suffix.lower() == ".pdf"}
    
    # Fetch current DB records
    with closing(get_connection()) as conn:
        cursor = conn.cursor()
        try:
            cursor.execute("SELECT id, filename, filepath, file_size, COALESCE(file_mtime_ns, 0) as file_mtime_ns, file_hash, is_missing, is_deleted FROM papers")
        except Exception:
            cursor.execute("SELECT id, filename, filepath, file_size, file_hash, is_missing, is_deleted FROM papers")
        all_db_rows = [dict(r) for r in cursor.fetchall()]

    active_db_rows = [r for r in all_db_rows if r.get("is_deleted", 0) != 1]
    deleted_db_rows = [r for r in all_db_rows if r.get("is_deleted", 0) == 1]

    db_by_filename = {r["filename"]: r for r in active_db_rows}
    deleted_by_filename = {r["filename"]: r for r in deleted_db_rows}
    
    # Records whose files are not found on disk currently (active only)
    missing_from_disk_records = {r["filename"]: r for r in active_db_rows if r["filename"] not in disk_files}
    
    # Ensure existing records on disk have hashes populated
    for r in active_db_rows:
        fn = r["filename"]
        if fn in disk_files and (not r["file_hash"] or r["file_hash"] == ""):
            computed_hash = known_hashes.get(fn) or calculate_file_hash(disk_files[fn])
            if computed_hash:
                update_paper_hash(r["id"], computed_hash)
                r["file_hash"] = computed_hash
                if fn in db_by_filename:
                    db_by_filename[fn]["file_hash"] = computed_hash

    # Build hash index of missing/unmatched records for rename matching
    missing_by_hash = {}
    # Missing records on disk can match renamed files by hash
    for fn, r in missing_from_disk_records.items():
        h = r.get("file_hash")
        if h:
            missing_by_hash[h] = r

    added_count = 0
    updated_count = 0
    renamed_count = 0
    recovered_count = 0
    pending_mtime_updates: List[Tuple[int, int]] = []
    
    # 1. Inspect all files on disk
    for filename, file_path in disk_files.items():
        # DAT-05: 반영 직전 디스크 파일 존재 여부 재확인 (유령 레코드 삽입 방지)
        if not file_path.exists():
            continue
        if filename in db_by_filename:
            # File exists in active DB with same name
            rec = db_by_filename[filename]
            st = file_path.stat() if file_path.exists() else None
            disk_size = st.st_size if st else 0
            disk_mtime_ns = int(st.st_mtime_ns) if st else 0
            old_hash = rec.get("file_hash") or ""
            old_mtime_ns = int(rec.get("file_mtime_ns") or 0)
            same_size = (rec.get("file_size") == disk_size)
            same_mtime = (old_mtime_ns > 0) and (old_mtime_ns == disk_mtime_ns)
            if not force_rescan and old_hash and same_size and same_mtime:
                computed_hash = old_hash
                file_changed = False
            else:
                computed_hash = known_hashes.get(filename) or calculate_file_hash(file_path)
                file_changed = bool(old_hash and computed_hash and old_hash != computed_hash)
                if not file_changed and disk_mtime_ns > 0 and old_mtime_ns != disk_mtime_ns:
                    pending_mtime_updates.append((disk_mtime_ns, rec["id"]))

            if rec.get("is_missing", 0) == 1:
                # File was previously missing, now restored!
                unmark_paper_missing(rec["id"])
                recovered_count += 1
            
            if file_changed:
                try:
                    meta = parse_pdf(file_path, THUMBNAILS_DIR, thumb_cache_key=computed_hash)
                except Exception as e:
                    logger.error(f"Warning: Re-parsing modified file failed for {filename} ({e}). Using fallback metadata...")
                    meta = create_fallback_paper_meta(file_path, computed_hash)
                fp: Dict[str, Any] = {}
                try:
                    from backend.services.dedup_service import extract_pdf_fingerprints_and_annots
                    fp = extract_pdf_fingerprints_and_annots(file_path)
                except Exception as fp_err:
                    logger.debug("[Scanner] Fingerprint extraction failed for %s: %s", filename, fp_err)
                file_size = disk_size
                page_count = meta.get("page_count", 1)
                thumb_path = meta.get("thumbnail_path")
                update_paper_file_replacement(
                    paper_id=rec["id"],
                    filename=filename,
                    filepath=to_relative_posix(file_path),
                    file_size=file_size,
                    page_count=page_count,
                    file_hash=computed_hash or rec.get("file_hash", ""),
                    thumbnail_path=thumb_path,
                    file_mtime_ns=disk_mtime_ns,
                    text_fp_0=fp.get("text_fp_0", ""),
                    text_fp_1=fp.get("text_fp_1", ""),
                    has_pdf_annotations=fp.get("has_pdf_annotations", 0),
                )
                try:
                    from backend.services.fulltext_indexer import notify_fulltext_changed
                    notify_fulltext_changed([rec["id"]])
                except Exception as idx_err:
                    logger.debug("[Scanner] Fulltext notify skipped: %s", idx_err)
                updated_count += 1
            elif force_rescan:
                try:
                    meta = parse_pdf(file_path, THUMBNAILS_DIR, thumb_cache_key=computed_hash)
                except Exception as e:
                    logger.error(f"Warning: Force rescan parsing failed for {filename} ({e}). Using fallback metadata...")
                    meta = create_fallback_paper_meta(file_path, computed_hash)
                meta["file_hash"] = computed_hash or rec.get("file_hash")
                meta["file_mtime_ns"] = disk_mtime_ns
                upsert_paper(meta, overwrite_metadata=True)
                updated_count += 1
        elif filename in deleted_by_filename:
            # File is currently soft-deleted (in trash).
            # If the file on disk has the same hash (or old hash was empty),
            # it means the soft-deleted file is simply still sitting in library.
            # DO NOT automatically resurrect it! It must remain in trash until user explicitly restores it.
            del_rec = deleted_by_filename[filename]
            st_del = file_path.stat() if file_path.exists() else None
            disk_size = st_del.st_size if st_del else 0
            disk_mtime_ns = int(st_del.st_mtime_ns) if st_del else 0
            old_hash = del_rec.get("file_hash") or ""
            old_del_mtime_ns = int(del_rec.get("file_mtime_ns") or 0)
            same_del_mtime = (old_del_mtime_ns > 0) and (old_del_mtime_ns == disk_mtime_ns)
            if not force_rescan and old_hash and del_rec.get("file_size") == disk_size and same_del_mtime:
                computed_hash = old_hash
            else:
                computed_hash = known_hashes.get(filename) or calculate_file_hash(file_path)
                if old_hash and computed_hash == old_hash and disk_mtime_ns > 0 and old_del_mtime_ns != disk_mtime_ns:
                    pending_mtime_updates.append((disk_mtime_ns, del_rec["id"]))
            
            if old_hash and computed_hash == old_hash:
                # Keep it in trash safely (do not un-delete)
                pass
            else:
                # Same filename but different file content (different hash or legacy empty hash).
                # Disambiguate deleted record's filename and detach its filepath to prevent
                # UNIQUE constraint violation and prevent permanent delete from unlinking the new paper's PDF.
                try:
                    with closing(get_connection()) as conn:
                        cursor = conn.cursor()
                        safe_deleted_fn = f"__deleted_{del_rec['id']}_{filename}"
                        cursor.execute(
                            "UPDATE papers SET filename = ?, filepath = '', is_missing = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                            (safe_deleted_fn, del_rec["id"])
                        )
                        conn.commit()
                except Exception as e:
                    logger.error(f"Warning: Disambiguating deleted record filename failed: {e}")

                # Check if this file is actually a renamed active paper (matches missing_by_hash)
                if computed_hash and computed_hash in missing_by_hash:
                    matched_rec = missing_by_hash[computed_hash]
                    paper_id = matched_rec["id"]
                    file_size = file_path.stat().st_size
                    update_paper_file_info(
                        paper_id=paper_id,
                        filename=filename,
                        filepath=to_relative_posix(file_path),
                        file_size=file_size,
                        file_hash=computed_hash
                    )
                    missing_from_disk_records.pop(matched_rec["filename"], None)
                    missing_by_hash.pop(computed_hash, None)
                    renamed_count += 1
                else:
                    # Insert the new file as brand new
                    if not file_path.exists():
                        continue
                    try:
                        meta = parse_pdf(file_path, THUMBNAILS_DIR, thumb_cache_key=computed_hash)
                    except Exception as e:
                        logger.error(f"Warning: Advanced PDF parsing failed for {filename} ({e}). Recovering with fallback metadata...")
                        meta = create_fallback_paper_meta(file_path, computed_hash)
                    if not file_path.exists():
                        continue
                    meta["file_hash"] = computed_hash
                    upsert_paper(meta)
                    added_count += 1
        else:
            # File is NOT in active or deleted DB with this filename
            computed_hash = known_hashes.get(filename) or calculate_file_hash(file_path)
            if not file_path.exists():
                continue
            
            # Check 1: matches a missing active record by hash (Rename detection!)
            if computed_hash and computed_hash in missing_by_hash:
                matched_rec = missing_by_hash[computed_hash]
                paper_id = matched_rec["id"]
                file_size = file_path.stat().st_size
                
                # Perform rename: preserve all notes, markers, collections, metadata!
                update_paper_file_info(
                    paper_id=paper_id,
                    filename=filename,
                    filepath=to_relative_posix(file_path),
                    file_size=file_size,
                    file_hash=computed_hash
                )
                
                # Remove from missing tracking so it's not marked missing
                missing_from_disk_records.pop(matched_rec["filename"], None)
                missing_by_hash.pop(computed_hash, None)
                renamed_count += 1
            else:
                # Truly a brand new paper file (or duplicate clone to be managed via Duplicate Tool)
                try:
                    meta = parse_pdf(file_path, THUMBNAILS_DIR, thumb_cache_key=computed_hash)
                except Exception as e:
                    logger.error(f"Warning: Advanced PDF parsing failed for {filename} ({e}). Recovering with fallback metadata...")
                    meta = create_fallback_paper_meta(file_path, computed_hash)
                if not file_path.exists():
                    continue
                meta["file_hash"] = computed_hash
                upsert_paper(meta)
                added_count += 1

    # Batch update pending mtime values in single transaction (DB-05)
    if pending_mtime_updates:
        try:
            with closing(get_connection()) as conn:
                conn.executemany("UPDATE papers SET file_mtime_ns = ? WHERE id = ?", pending_mtime_updates)
                conn.commit()
        except Exception as e:
            logger.error(f"Warning: Batch updating file_mtime_ns failed: {e}")

    # 2. Mark remaining missing records (DO NOT hard delete!)
    missing_count = 0
    for fn, rec in missing_from_disk_records.items():
        if rec.get("is_missing", 0) != 1:
            mark_paper_missing(rec["id"])
            missing_count += 1
        else:
            missing_count += 1

    total_count = len(disk_files)
    trash_on_disk = sum(1 for fn in disk_files if fn in deleted_by_filename)
    active_count = total_count - trash_on_disk
    trash_count = len(deleted_db_rows)
    
    # 3. Create safety backup only if actual changes occurred (avoid filling db_backups with empty runs)
    if not skip_auto_backup and (added_count + updated_count + renamed_count + recovered_count) > 0:
        try:
            create_backup(tag="auto")
        except Exception as e:
            logger.error(f"Notice: Auto backup creation skipped or error: {e}")

    return {
        "status": "success",
        "added": added_count,
        "updated": updated_count,
        "renamed": renamed_count,
        "recovered": recovered_count,
        "missing": missing_count,
        "total": total_count,
        "active_total": active_count,
        "trash_total": trash_count
    }

def check_papers_directory_changed(papers_dir: Path) -> bool:
    """
    초경량 사전 검사: 전체 파일을 파싱하거나 해시를 계산하지 않고,
    papers 폴더 내 PDF 파일 목록/크기/수정시각(st_mtime_ns)과 DB의 정상 레코드를 1~2ms 내에 비교합니다.
    새 파일 추가, 파일 삭제, 이름 변경, 파일 크기 변경 또는 동일 바이트 수정 시각 변경이 감지되면 True를 반환합니다.
    """
    if not papers_dir.exists():
        return False

    try:
        with closing(get_connection()) as conn:
            cursor = conn.cursor()
            try:
                cursor.execute("SELECT filename, file_size, COALESCE(file_mtime_ns, 0), COALESCE(is_deleted, 0) FROM papers WHERE is_missing = 0")
                rows = cursor.fetchall()
                active_map = {row[0]: (row[1], int(row[2] or 0)) for row in rows if not row[3]}
                deleted_map = {row[0]: (row[1], int(row[2] or 0)) for row in rows if row[3]}
            except Exception:
                cursor.execute("SELECT filename, file_size, COALESCE(is_deleted, 0) FROM papers WHERE is_missing = 0")
                rows = cursor.fetchall()
                active_map = {row[0]: (row[1], 0) for row in rows if not row[2]}
                deleted_map = {row[0]: (row[1], 0) for row in rows if row[2]}
    except Exception:
        return False

    seen_active_count = 0
    try:
        with os.scandir(papers_dir) as it:
            for entry in it:
                if entry.is_file() and entry.name.lower().endswith(".pdf"):
                    if entry.name in active_map:
                        seen_active_count += 1
                        db_size, db_mtime_ns = active_map[entry.name]
                    elif entry.name in deleted_map:
                        db_size, db_mtime_ns = deleted_map[entry.name]
                    else:
                        return True
                    st = entry.stat()
                    if st.st_size != db_size:
                        return True
                    if db_mtime_ns > 0 and int(st.st_mtime_ns) != db_mtime_ns:
                        return True
    except Exception:
        return False

    # 정상(비삭제) 레코드 중 디스크에서 사라진 파일이 있는 경우
    if seen_active_count != len(active_map):
        return True

    return False

