"""
Paperdana Cross-Library Direct Transfer Engine (Phase 3).
Transfers selected papers or collections from the currently active Source Library (A)
to another registered Target Library (B) on the same server.

Safety & Integrity Guarantees:
1. Target Vault `.paperdana.lock` verification — refuses writes (409) if another PC actively holds Target B
2. Automatic pre-transfer safety snapshot (`data/db_backups/paperdana_pre_transfer_*.db`) inside Target B
3. Single atomic SQLite transaction on Target B with full physical disk rollback on any failure
4. 3-tier duplicate detection (uid -> file_hash -> doi) with 'skip' | 'merge' | 'copy' policies
5. Collection placement modes: 'uncategorized' | 'target_collection' | 'keep_source'
6. Complete [[ID#page|text]] memo deep-link rewriting via notes_link_rewriter
7. Safe Move (D1): Source papers in Library A are moved to Trash (is_deleted=1) ONLY AFTER Target B commits cleanly
"""

import json
import logging
import os
import re
import shutil
import sqlite3
import time
import uuid
from contextlib import closing, contextmanager
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Set, Tuple

from backend.config import (
    LIBRARY_ROOT,
    ensure_library_structure,
    get_active_library_name,
    get_library_name_from_path,
)
from backend.database import SERVER_HOSTNAME, SERVER_INSTANCE_ID
from backend.db.connection import db_session, is_library_read_only, to_sqlite_uri
from backend.db.schema import _setup_fts, ensure_schema_migrated_on_connection
from backend.journal_normalizer import compute_journal_issue
from backend.notes_link_rewriter import rewrite_memo_links
from backend.services.package_importer import _merge_extra_meta
from backend.vault_lock import LOCK_STALE_THRESHOLD, get_server_machine_id
from backend.vault_merger import (
    _clean_tag_name,
    _merge_comma_tags,
    _resolve_safe_source_file,
    _resolve_unique_collection_name,
    _resolve_unique_filename,
    _toposort_collections,
    resolve_source_library_root,
)

logger = logging.getLogger("paperdana.vault_transfer")


class VaultLockedError(RuntimeError):
    """Raised when the target library is actively locked by another PC/instance."""


_SQLITE_IN_CHUNK_SIZE = 500


def _iter_chunks(items: Iterable[Any], size: int = _SQLITE_IN_CHUNK_SIZE) -> Iterable[List[Any]]:
    seq = list(items)
    for idx in range(0, len(seq), size):
        yield seq[idx:idx + size]


@contextmanager
def _acquire_target_vault_lock(target_vault_root: Path):
    """Acquires a short-lived `.paperdana.lock` on Target Vault B for the duration of transfer
    to prevent split-brain concurrent opens on cloud/SMB vaults (DB-01)."""
    lock_info = check_target_vault_lock(target_vault_root)
    if lock_info["locked"]:
        raise VaultLockedError(lock_info["reason"] or f"대상 서재가 다른 PC({lock_info['hostname']})에서 점유 중입니다.")

    lock_path = target_vault_root / ".paperdana.lock"
    transfer_inst_id = f"{SERVER_INSTANCE_ID}:transfer:{uuid.uuid4().hex[:8]}"
    payload = {
        "instance_id": transfer_inst_id,
        "hostname": SERVER_HOSTNAME,
        "machine_id": get_server_machine_id(),
        "pid": os.getpid(),
        "purpose": "vault_transfer",
        "updated_at": time.time(),
        "updated_iso": time.strftime("%Y-%m-%d %H:%M:%S"),
    }
    tmp_lock = lock_path.with_name(f".paperdana.lock.{os.getpid()}.{uuid.uuid4().hex[:6]}.tmp")
    acquired = False
    try:
        lock_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_lock.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp_lock, lock_path)
        acquired = True
        yield lock_path
    finally:
        if tmp_lock.exists():
            try:
                tmp_lock.unlink(missing_ok=True)
            except Exception as unlink_err:
                logger.debug("[VaultTransfer] Temp lock unlink skipped: %s", unlink_err)
        if acquired and lock_path.exists():
            try:
                raw = lock_path.read_text(encoding="utf-8").strip()
                data = json.loads(raw) if raw else {}
                if isinstance(data, dict) and data.get("instance_id") == transfer_inst_id:
                    lock_path.unlink(missing_ok=True)
            except Exception as exc:
                logger.debug("[VaultTransfer] Target lock release skipped: %s", exc)


def check_target_vault_lock(target_vault_root: Path) -> Dict[str, Any]:
    """
    Inspects `target_vault_root/.paperdana.lock` to verify whether another PC/instance
    actively holds write ownership of the target library.
    """
    lock_path = target_vault_root / ".paperdana.lock"
    if not lock_path.exists():
        return {"locked": False, "hostname": "", "reason": ""}

    try:
        raw = lock_path.read_text(encoding="utf-8").strip()
        if not raw:
            return {
                "locked": True,
                "hostname": "동기화 중 또는 알 수 없는 PC",
                "reason": "대상 서재의 잠금 파일이 비어 있거나 동기화 중입니다.",
            }
        data = json.loads(raw)
        if not isinstance(data, dict):
            return {
                "locked": True,
                "hostname": "알 수 없는 PC",
                "reason": "대상 서재의 잠금 파일 형식이 올바르지 않습니다.",
            }
    except Exception:
        return {
            "locked": True,
            "hostname": "동기화 중 또는 알 수 없는 PC",
            "reason": "대상 서재의 잠금 파일을 읽을 수 없습니다.",
        }

    holder_instance = str(data.get("instance_id") or "")
    if holder_instance == SERVER_INSTANCE_ID:
        return {"locked": False, "hostname": "", "reason": ""}

    updated_at = float(data.get("updated_at") or 0.0)
    age = time.time() - updated_at
    if age <= LOCK_STALE_THRESHOLD:
        host = str(data.get("hostname") or "다른 PC")
        return {
            "locked": True,
            "hostname": host,
            "reason": f"대상 서재가 다른 PC({host})에서 열려 있어 전송할 수 없습니다.",
        }

    return {"locked": False, "hostname": "", "reason": ""}


def _create_target_pre_transfer_backup(target_vault_root: Path, source_name: str) -> str:
    """Creates a transaction-safe pre_transfer SQLite snapshot inside Target Vault B's db_backups/."""
    target_db = target_vault_root / "data" / "paperdana.db"
    backups_dir = target_vault_root / "data" / "db_backups"
    backups_dir.mkdir(parents=True, exist_ok=True)

    clean_src = _clean_tag_name(source_name) or "source"
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    base_stem = f"paperdana_pre_transfer_{clean_src}_{ts}"
    fname = f"{base_stem}.db"
    bpath = backups_dir / fname
    idx = 1
    while bpath.exists():
        fname = f"{base_stem}_{idx}.db"
        bpath = backups_dir / fname
        idx += 1

    with closing(sqlite3.connect(str(target_db), timeout=30.0)) as src_conn, \
         closing(sqlite3.connect(str(bpath), timeout=30.0)) as dst_conn:
        with dst_conn:
            src_conn.backup(dst_conn)
        dst_conn.execute("PRAGMA journal_mode = DELETE;")
        dst_conn.commit()
    return fname


def _open_readonly_sqlite(db_path: Path) -> sqlite3.Connection:
    uri = to_sqlite_uri(db_path, mode="ro")
    try:
        conn = sqlite3.connect(uri, uri=True, timeout=15.0)
    except sqlite3.OperationalError:
        conn = sqlite3.connect(str(db_path), timeout=15.0)
        conn.execute("PRAGMA query_only = ON;")
    conn.row_factory = sqlite3.Row
    return conn


def list_target_library_collections(target_library_input: str) -> Dict[str, Any]:
    """Returns collections and lock status of a target library (read-only)."""
    target_root = resolve_source_library_root(target_library_input)
    if target_root.resolve() == LIBRARY_ROOT.resolve():
        raise ValueError("현재 열려 있는 동일한 서재는 대상 서재로 선택할 수 없습니다.")

    target_db = target_root / "data" / "paperdana.db"
    lock_info = check_target_vault_lock(target_root)
    target_name = get_library_name_from_path(target_root)

    collections: List[Dict[str, Any]] = []
    with closing(_open_readonly_sqlite(target_db)) as conn:
        cur = conn.cursor()
        cur.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='collections'")
        if cur.fetchone():
            cur.execute("SELECT id, name, parent_id, icon, sort_order FROM collections ORDER BY sort_order ASC, id ASC")
            collections = [dict(r) for r in cur.fetchall()]

    return {
        "target_library_name": target_name,
        "locked": lock_info["locked"],
        "lock_hostname": lock_info["hostname"],
        "lock_reason": lock_info["reason"],
        "collections": collections,
    }


def _collect_source_transfer_batch(
    paper_ids: Optional[List[int]] = None,
    collection_id: Optional[int] = None,
    include_sub: bool = True,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]], List[Tuple[int, int]], List[Dict[str, Any]], List[Dict[str, Any]]]:
    """
    Loads the source papers, collections, mappings, and attachment records to transfer from active Library A.
    """
    with db_session() as conn:
        cur = conn.cursor()
        source_collections: List[Dict[str, Any]] = []
        selected_paper_ids: List[int] = []

        if collection_id is not None:
            from backend.db.collection_repo import get_collection_by_id, get_collection_with_descendants
            root_col = get_collection_by_id(int(collection_id))
            if not root_col:
                raise ValueError("전송할 원본 컬렉션을 찾을 수 없습니다.")
            source_collections = (
                get_collection_with_descendants(int(collection_id))
                if include_sub else [root_col]
            )
            col_ids = [int(c["id"]) for c in source_collections]
            seen_pids: Set[int] = set()
            selected_paper_ids = []
            for chunk in _iter_chunks(col_ids):
                ph = ",".join("?" for _ in chunk)
                cur.execute(
                    f"SELECT DISTINCT paper_id FROM paper_collections WHERE collection_id IN ({ph})",
                    tuple(chunk),
                )
                for r in cur.fetchall():
                    pid_val = int(r[0])
                    if pid_val not in seen_pids:
                        seen_pids.add(pid_val)
                        selected_paper_ids.append(pid_val)
        elif paper_ids:
            selected_paper_ids = list(dict.fromkeys(int(pid) for pid in paper_ids))
        else:
            raise ValueError("전송할 논문 또는 컬렉션이 지정되지 않았습니다.")

        source_papers: List[Dict[str, Any]] = []
        if selected_paper_ids:
            for chunk in _iter_chunks(selected_paper_ids):
                ph = ",".join("?" for _ in chunk)
                cur.execute(
                    f"SELECT * FROM papers WHERE id IN ({ph}) AND is_deleted = 0 ORDER BY id ASC",
                    tuple(chunk),
                )
                source_papers.extend(dict(r) for r in cur.fetchall())
            source_papers.sort(key=lambda r: int(r["id"]))

        if not source_papers and not source_collections:
            raise ValueError("전송할 수 있는 유효한 논문이 없습니다.")

        actual_paper_ids = [int(p["id"]) for p in source_papers]

        # If transferring selected papers (not collection-rooted), still gather referenced collections + ancestors
        # so collection_mode='keep_source' can faithfully reproduce their collections in Target B.
        source_paper_cols: List[Tuple[int, int]] = []
        if actual_paper_ids:
            for chunk in _iter_chunks(actual_paper_ids):
                ph = ",".join("?" for _ in chunk)
                cur.execute(
                    f"SELECT paper_id, collection_id FROM paper_collections WHERE paper_id IN ({ph})",
                    tuple(chunk),
                )
                source_paper_cols.extend((int(r[0]), int(r[1])) for r in cur.fetchall())

        if collection_id is None and source_paper_cols:
            ref_cids = {cid for _, cid in source_paper_cols}
            cur.execute("SELECT * FROM collections ORDER BY sort_order ASC, id ASC")
            all_cols = [dict(r) for r in cur.fetchall()]
            col_by_id = {int(c["id"]): c for c in all_cols}
            needed_cids = set(ref_cids)
            stack = list(ref_cids)
            while stack:
                cid = stack.pop()
                cobj = col_by_id.get(cid)
                if cobj and cobj.get("parent_id") is not None and int(cobj["parent_id"]) not in needed_cids:
                    needed_cids.add(int(cobj["parent_id"]))
                    stack.append(int(cobj["parent_id"]))
            source_collections = _toposort_collections([c for c in all_cols if int(c["id"]) in needed_cids])
        elif source_collections:
            source_collections = _toposort_collections(source_collections)

        # Keep only paper_collections links within source_collections
        valid_cids = {int(c["id"]) for c in source_collections}
        source_paper_cols = [(pid, cid) for pid, cid in source_paper_cols if cid in valid_cids]

        source_paper_atts: List[Dict[str, Any]] = []
        if actual_paper_ids:
            for chunk in _iter_chunks(actual_paper_ids):
                ph = ",".join("?" for _ in chunk)
                cur.execute(
                    f"SELECT paper_id, filename, original_name, file_size, file_ext FROM paper_attachments WHERE paper_id IN ({ph})",
                    tuple(chunk),
                )
                source_paper_atts.extend(dict(r) for r in cur.fetchall())

        source_coll_atts: List[Dict[str, Any]] = []
        if valid_cids:
            for chunk in _iter_chunks(valid_cids):
                ph = ",".join("?" for _ in chunk)
                cur.execute(
                    f"SELECT collection_id, filename, original_name, file_size, file_ext FROM collection_attachments WHERE collection_id IN ({ph})",
                    tuple(chunk),
                )
                source_coll_atts.extend(dict(r) for r in cur.fetchall())

    return source_papers, source_collections, source_paper_cols, source_paper_atts, source_coll_atts


def preview_transfer_to_library(
    target_library_input: str,
    paper_ids: Optional[List[int]] = None,
    collection_id: Optional[int] = None,
    include_sub: bool = True,
) -> Dict[str, Any]:
    """Dry-run preview of transferring papers/collections from active Library A to Target Library B."""
    source_root = LIBRARY_ROOT.resolve()
    target_root = resolve_source_library_root(target_library_input)
    if target_root.resolve() == source_root:
        raise ValueError("동일한 서재로는 전송할 수 없습니다.")

    target_db = target_root / "data" / "paperdana.db"
    target_name = get_library_name_from_path(target_root)
    lock_info = check_target_vault_lock(target_root)

    source_papers, source_collections, _, source_paper_atts, source_coll_atts = _collect_source_transfer_batch(
        paper_ids=paper_ids, collection_id=collection_id, include_sub=include_sub
    )

    with closing(_open_readonly_sqlite(target_db)) as tconn:
        tcur = tconn.cursor()
        tcur.execute("SELECT id, uid, file_hash, doi, title, filename FROM papers WHERE is_deleted = 0")
        t_rows = [dict(r) for r in tcur.fetchall()]

    by_uid = {str(r.get("uid") or "").strip(): r for r in t_rows if str(r.get("uid") or "").strip()}
    by_hash = {str(r.get("file_hash") or "").strip().lower(): r for r in t_rows if str(r.get("file_hash") or "").strip()}
    by_doi = {str(r.get("doi") or "").strip().lower(): r for r in t_rows if str(r.get("doi") or "").strip()}

    items_preview: List[Dict[str, Any]] = []
    new_count = 0
    duplicate_count = 0
    estimated_bytes = 0

    for sp in source_papers:
        sp_uid = str(sp.get("uid") or "").strip()
        sp_hash = str(sp.get("file_hash") or "").strip().lower()
        sp_doi = str(sp.get("doi") or "").strip().lower()

        match = None
        reason = ""
        if sp_uid and sp_uid in by_uid:
            match = by_uid[sp_uid]
            reason = "Paperdana UID 일치"
        elif sp_hash and sp_hash in by_hash:
            match = by_hash[sp_hash]
            reason = "파일 해시(SHA-256) 일치"
        elif sp_doi and sp_doi in by_doi:
            match = by_doi[sp_doi]
            reason = f"DOI 일치 ({sp_doi})"

        if match:
            duplicate_count += 1
        else:
            new_count += 1
            estimated_bytes += int(sp.get("file_size") or 0)

        items_preview.append({
            "id": sp["id"],
            "title": sp.get("title") or sp.get("filename") or "(제목 없음)",
            "authors": sp.get("authors") or "",
            "year": sp.get("year") or "",
            "status": "duplicate" if match else "new",
            "match_reason": reason,
        })

    for att in source_paper_atts + source_coll_atts:
        estimated_bytes += int(att.get("file_size") or 0)

    return {
        "target_library_name": target_name,
        "target_locked": lock_info["locked"],
        "lock_hostname": lock_info["hostname"],
        "lock_reason": lock_info["reason"],
        "total_papers": len(source_papers),
        "new_count": new_count,
        "duplicate_count": duplicate_count,
        "collections_count": len(source_collections),
        "attachments_count": len(source_paper_atts) + len(source_coll_atts),
        "estimated_bytes": estimated_bytes,
        "items": items_preview,
    }


def transfer_to_library(
    target_library_input: str,
    paper_ids: Optional[List[int]] = None,
    collection_id: Optional[int] = None,
    include_sub: bool = True,
    mode: str = "copy",
    duplicate_policy: str = "skip",
    collection_mode: str = "uncategorized",
    target_collection_id: Optional[int] = None,
) -> Dict[str, Any]:
    """
    Atomically copies or moves selected papers/collections from active Source Library A
    to Target Library B on the same server.
    """
    if mode not in ("copy", "move"):
        raise ValueError(f"지원하지 않는 전송 방식입니다: {mode}")
    if duplicate_policy not in ("skip", "merge", "copy"):
        raise ValueError(f"지원하지 않는 중복 처리 정책입니다: {duplicate_policy}")
    if collection_mode not in ("uncategorized", "target_collection", "keep_source"):
        raise ValueError(f"지원하지 않는 컬렉션 배치 모드입니다: {collection_mode}")

    if mode == "move" and is_library_read_only():
        raise RuntimeError("현재 원본 서재가 읽기 전용 모드이므로 '이동'할 수 없습니다. '복사'를 이용해 주세요.")

    source_root = LIBRARY_ROOT.resolve()
    target_root = resolve_source_library_root(target_library_input)
    if target_root.resolve() == source_root:
        raise ValueError("동일한 서재로는 전송할 수 없습니다.")

    target_db = target_root / "data" / "paperdana.db"
    if not target_db.exists():
        raise ValueError("대상 서재 데이터베이스가 존재하지 않습니다.")

    source_name = get_active_library_name() or get_library_name_from_path(source_root)
    target_name = get_library_name_from_path(target_root)

    from backend.library_runtime import acquire_ordered_library_locks
    with acquire_ordered_library_locks(source_root, target_root):
        # 1. Acquire short-lived `.paperdana.lock` on Target Vault B (prevents TOCTOU split-brain)
        with _acquire_target_vault_lock(target_root):
            # 2. Collect batch from Source Library A
            source_papers, source_collections, source_paper_cols, source_paper_atts, source_coll_atts = (
                _collect_source_transfer_batch(
                    paper_ids=paper_ids, collection_id=collection_id, include_sub=include_sub
                )
            )

            # 3. Ensure target structure & create pre-transfer backup inside Target B
            ensure_library_structure(target_root)
            target_papers_dir = target_root / "papers"
            target_attachments_dir = target_root / "attachments"
            target_thumbnails_dir = target_root / "data" / "thumbnails"
            target_papers_dir.mkdir(parents=True, exist_ok=True)
            target_attachments_dir.mkdir(parents=True, exist_ok=True)
            target_thumbnails_dir.mkdir(parents=True, exist_ok=True)

            target_backup_filename = _create_target_pre_transfer_backup(target_root, source_name)

            copied_files_on_disk: List[Path] = []
            id_map: Dict[int, int] = {}
            col_map: Dict[int, int] = {}
            newly_created_col_ids: Set[int] = set()
            new_imported_target_ids: Set[int] = set()
            pending_duplicate_source_notes: Dict[int, List[Tuple[str, str]]] = {}

            new_papers_count = 0
            merged_duplicates_count = 0
            skipped_duplicates_count = 0
            imported_collections_count = 0
            imported_attachments_count = 0
            rewritten_notes_count = 0

            try:
                with closing(sqlite3.connect(str(target_db), timeout=30.0)) as tconn:
                    tconn.row_factory = sqlite3.Row
                    tconn.execute("PRAGMA foreign_keys = ON;")
                    # DB-01: Ensure inactive Target DB is migrated to latest schema before writing
                    ensure_schema_migrated_on_connection(tconn)
                    tcur = tconn.cursor()

                    # Validate target_collection_id if requested
                    resolved_target_col_id: Optional[int] = None
                    if collection_mode == "target_collection" and target_collection_id is not None:
                        row_tc = tcur.execute(
                            "SELECT id FROM collections WHERE id = ?", (int(target_collection_id),)
                        ).fetchone()
                        if not row_tc:
                            raise ValueError("대상 서재에서 선택한 컬렉션을 찾을 수 없습니다.")
                        resolved_target_col_id = int(row_tc[0])

                    # Load target lookup maps
                    tcur.execute("""
                        SELECT id, uid, filename, filepath, file_hash, doi, title, subtitle, authors, year, month,
                               journal, volume, issue, pages, publisher, doc_type, keywords, abstract, url, issn, isbn,
                               language, extra_meta, tags, notes, thumbnail_path, page_offset,
                               is_starred, is_favorite, is_checked, is_circle, is_cross, is_hidden
                        FROM papers WHERE is_deleted = 0
                    """)
                    target_papers = [dict(r) for r in tcur.fetchall()]
                    by_uid = {str(tp.get("uid") or "").strip(): tp for tp in target_papers if str(tp.get("uid") or "").strip()}
                    by_hash = {str(tp.get("file_hash") or "").strip().lower(): tp for tp in target_papers if str(tp.get("file_hash") or "").strip()}
                    by_doi = {str(tp.get("doi") or "").strip().lower(): tp for tp in target_papers if str(tp.get("doi") or "").strip()}
                    existing_filenames = {str(tp.get("filename") or "").strip() for tp in target_papers if str(tp.get("filename") or "").strip()}
                    # Include soft-deleted filenames so UNIQUE(papers.filename) never collides
                    for row_fn in tcur.execute("SELECT filename FROM papers WHERE filename IS NOT NULL AND filename != ''").fetchall():
                        fn_all = str(row_fn[0] or "").strip()
                        if fn_all:
                            existing_filenames.add(fn_all)

                    # Step A: Replicate collections when collection_mode == 'keep_source'
                    if collection_mode == "keep_source" and source_collections:
                        tcur.execute("SELECT id, name, parent_id FROM collections")
                        target_col_rows = tcur.fetchall()
                        existing_top_names = {r[1] for r in target_col_rows if r[2] is None}
                        existing_col_by_parent_name = {(r[2], r[1]): r[0] for r in target_col_rows}

                        for sc in source_collections:
                            old_cid = int(sc["id"])
                            parent_old = sc.get("parent_id")
                            cname = (sc.get("name") or "이름 없는 컬렉션").strip()

                            if parent_old is None or int(parent_old) not in col_map:
                                # If transferring selected papers into keep_source, reuse matching top-level collection
                                # only if transferring papers (not full collection duplication), or create uniquely
                                if collection_id is None and (None, cname) in existing_col_by_parent_name:
                                    col_map[old_cid] = existing_col_by_parent_name[(None, cname)]
                                    continue
                                final_name = _resolve_unique_collection_name(cname, existing_top_names)
                                existing_top_names.add(final_name)
                                new_parent = None
                            else:
                                new_parent = col_map[int(parent_old)]
                                if collection_id is None and (new_parent, cname) in existing_col_by_parent_name:
                                    col_map[old_cid] = existing_col_by_parent_name[(new_parent, cname)]
                                    continue
                                final_name = cname

                            tcur.execute("""
                                INSERT INTO collections (name, description, notes, icon, color, parent_id, sort_order, created_at, updated_at)
                                VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                            """, (
                                final_name, sc.get("description") or "", sc.get("notes") or "",
                                sc.get("icon") or "folder-open", sc.get("color") or "", new_parent, sc.get("sort_order") or 0
                            ))
                            new_cid = tcur.lastrowid
                            col_map[old_cid] = new_cid
                            newly_created_col_ids.add(new_cid)
                            existing_col_by_parent_name[(new_parent, final_name)] = new_cid
                            imported_collections_count += 1

                            # Copy collection attachments
                            for ca in [a for a in source_coll_atts if int(a.get("collection_id") or -1) == old_cid]:
                                att_fn = Path(ca.get("filename") or "").name
                                if not att_fn:
                                    continue
                                src_file = _resolve_safe_source_file(source_root, f"attachments/{att_fn}", f".paperdana/attachments/{att_fn}")
                                if src_file:
                                    dst_fn = _resolve_unique_filename(att_fn, set(), target_attachments_dir)
                                    dst_file = target_attachments_dir / dst_fn
                                    shutil.copy2(src_file, dst_file)
                                    copied_files_on_disk.append(dst_file)
                                    tcur.execute("""
                                        INSERT INTO collection_attachments (collection_id, filename, original_name, file_size, file_ext, created_at, updated_at)
                                        VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                                    """, (new_cid, dst_fn, ca.get("original_name") or att_fn, ca.get("file_size") or dst_file.stat().st_size, ca.get("file_ext") or ""))
                                    imported_attachments_count += 1

                    # Step B: Transfer papers
                    for sp in source_papers:
                        old_pid = int(sp["id"])
                        sp_uid = str(sp.get("uid") or "").strip()
                        sp_hash = str(sp.get("file_hash") or "").strip().lower()
                        sp_doi = str(sp.get("doi") or "").strip().lower()

                        match = None
                        if sp_uid and sp_uid in by_uid:
                            match = by_uid[sp_uid]
                        elif sp_hash and sp_hash in by_hash:
                            match = by_hash[sp_hash]
                        elif sp_doi and sp_doi in by_doi:
                            match = by_doi[sp_doi]

                        if match and duplicate_policy == "skip":
                            target_pid = match["id"]
                            id_map[old_pid] = target_pid
                            skipped_duplicates_count += 1
                            if collection_mode == "target_collection" and resolved_target_col_id:
                                tcur.execute(
                                    "INSERT OR IGNORE INTO paper_collections (paper_id, collection_id, added_at) VALUES (?, ?, CURRENT_TIMESTAMP)",
                                    (target_pid, resolved_target_col_id),
                                )
                            elif collection_mode == "keep_source":
                                for pid_c, cid_c in source_paper_cols:
                                    if pid_c == old_pid and cid_c in col_map:
                                        tcur.execute(
                                            "INSERT OR IGNORE INTO paper_collections (paper_id, collection_id, added_at) VALUES (?, ?, CURRENT_TIMESTAMP)",
                                            (target_pid, col_map[cid_c]),
                                        )
                            continue

                        if match and duplicate_policy == "merge":
                            target_pid = match["id"]
                            id_map[old_pid] = target_pid
                            merged_duplicates_count += 1

                            j_m = match.get("journal") or sp.get("journal") or ""
                            v_m = match.get("volume") or sp.get("volume") or ""
                            i_m = match.get("issue") or sp.get("issue") or ""
                            ji_m = compute_journal_issue(j_m, v_m, i_m) if j_m else ""
                            merged_extra = _merge_extra_meta(match.get("extra_meta"), sp.get("extra_meta"))
                            merged_tags = _merge_comma_tags(match.get("tags"), sp.get("tags"))
                            page_offset = match.get("page_offset") if match.get("page_offset") is not None else sp.get("page_offset")

                            tcur.execute("""
                                UPDATE papers SET
                                    title = ?, subtitle = ?, authors = ?, year = ?, month = ?,
                                    journal = ?, volume = ?, issue = ?, journal_issue = ?,
                                    pages = ?, publisher = ?, doc_type = ?, keywords = ?, abstract = ?,
                                    doi = ?, url = ?, issn = ?, isbn = ?, language = ?,
                                    extra_meta = ?, tags = ?, page_offset = ?,
                                    is_starred = ?, is_favorite = ?, is_checked = ?, is_circle = ?, is_cross = ?,
                                    rev = rev + 1,
                                    updated_at = CURRENT_TIMESTAMP
                                WHERE id = ?
                            """, (
                                match.get("title") or sp.get("title") or "",
                                match.get("subtitle") or sp.get("subtitle") or "",
                                match.get("authors") or sp.get("authors") or "",
                                match.get("year") or sp.get("year"),
                                match.get("month") or sp.get("month") or "",
                                j_m, v_m, i_m, ji_m,
                                match.get("pages") or sp.get("pages") or "",
                                match.get("publisher") or sp.get("publisher") or "",
                                match.get("doc_type") or sp.get("doc_type") or "",
                                match.get("keywords") or sp.get("keywords") or "",
                                match.get("abstract") or sp.get("abstract") or "",
                                match.get("doi") or sp.get("doi") or "",
                                match.get("url") or sp.get("url") or "",
                                match.get("issn") or sp.get("issn") or "",
                                match.get("isbn") or sp.get("isbn") or "",
                                match.get("language") or sp.get("language") or "",
                                merged_extra, merged_tags, page_offset,
                                1 if (match.get("is_starred") or sp.get("is_starred")) else 0,
                                1 if (match.get("is_favorite") or sp.get("is_favorite")) else 0,
                                1 if (match.get("is_checked") or sp.get("is_checked")) else 0,
                                1 if (match.get("is_circle") or sp.get("is_circle")) else 0,
                                1 if (match.get("is_cross") or sp.get("is_cross")) else 0,
                                target_pid,
                            ))

                            src_notes = (sp.get("notes") or "").strip()
                            if src_notes:
                                pending_duplicate_source_notes.setdefault(target_pid, []).append((src_notes, source_name))

                            for pa in [a for a in source_paper_atts if int(a.get("paper_id") or -1) == old_pid]:
                                att_fn = Path(pa.get("filename") or "").name
                                if not att_fn:
                                    continue
                                src_file = _resolve_safe_source_file(source_root, f"attachments/{att_fn}", f".paperdana/attachments/{att_fn}")
                                if src_file:
                                    dst_fn = _resolve_unique_filename(att_fn, set(), target_attachments_dir)
                                    dst_file = target_attachments_dir / dst_fn
                                    shutil.copy2(src_file, dst_file)
                                    copied_files_on_disk.append(dst_file)
                                    tcur.execute("""
                                        INSERT INTO paper_attachments (paper_id, filename, original_name, file_size, file_ext, created_at, updated_at)
                                        VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                                    """, (target_pid, dst_fn, pa.get("original_name") or att_fn, pa.get("file_size") or dst_file.stat().st_size, pa.get("file_ext") or ""))
                                    imported_attachments_count += 1

                            if collection_mode == "target_collection" and resolved_target_col_id:
                                tcur.execute(
                                    "INSERT OR IGNORE INTO paper_collections (paper_id, collection_id, added_at) VALUES (?, ?, CURRENT_TIMESTAMP)",
                                    (target_pid, resolved_target_col_id),
                                )
                            elif collection_mode == "keep_source":
                                for pid_c, cid_c in source_paper_cols:
                                    if pid_c == old_pid and cid_c in col_map:
                                        tcur.execute(
                                            "INSERT OR IGNORE INTO paper_collections (paper_id, collection_id, added_at) VALUES (?, ?, CURRENT_TIMESTAMP)",
                                            (target_pid, col_map[cid_c]),
                                        )
                            continue

                        # New Paper (or duplicate_policy == 'copy')
                        orig_fn = Path(sp.get("filename") or f"paper_{old_pid}.pdf").name
                        src_pdf = _resolve_safe_source_file(source_root, str(sp.get("filepath") or ""), f"papers/{orig_fn}")

                        target_fn = _resolve_unique_filename(orig_fn, existing_filenames, target_papers_dir)
                        existing_filenames.add(target_fn)
                        target_pdf_path = target_papers_dir / target_fn

                        if src_pdf and src_pdf.is_file():
                            shutil.copy2(src_pdf, target_pdf_path)
                            copied_files_on_disk.append(target_pdf_path)
                            is_missing = 0
                            file_size = target_pdf_path.stat().st_size
                            mtime_ns = target_pdf_path.stat().st_mtime_ns
                        else:
                            is_missing = 1
                            file_size = int(sp.get("file_size") or 0)
                            mtime_ns = int(sp.get("file_mtime_ns") or 0)

                        # Copy thumbnail
                        target_thumb_path = ""
                        sp_thumb = sp.get("thumbnail_path")
                        if sp_thumb:
                            tname = Path(str(sp_thumb)).name
                            src_thumb = _resolve_safe_source_file(
                                source_root, f"data/thumbnails/{tname}", str(sp_thumb), f".paperdana/thumbnails/{tname}"
                            )
                            if src_thumb:
                                new_t_fn = _resolve_unique_filename(src_thumb.name, set(), target_thumbnails_dir)
                                dst_t = target_thumbnails_dir / new_t_fn
                                shutil.copy2(src_thumb, dst_t)
                                copied_files_on_disk.append(dst_t)
                                target_thumb_path = new_t_fn

                        if duplicate_policy == "copy" and match:
                            paper_uid = str(uuid.uuid4())
                        elif sp_uid and sp_uid not in by_uid:
                            paper_uid = sp_uid
                        else:
                            paper_uid = str(uuid.uuid4())

                        paper_dict = {
                            "uid": paper_uid,
                            "filename": target_fn,
                            "filepath": f"papers/{target_fn}",
                            "file_size": file_size,
                            "file_mtime_ns": mtime_ns,
                            "page_count": sp.get("page_count") or 1,
                            "file_hash": sp.get("file_hash") or "",
                            "is_missing": is_missing,
                            "is_deleted": 0,
                            "title": sp.get("title") or "",
                            "subtitle": sp.get("subtitle") or "",
                            "authors": sp.get("authors") or "",
                            "year": sp.get("year"),
                            "month": sp.get("month") or "",
                            "journal": sp.get("journal") or "",
                            "volume": sp.get("volume") or "",
                            "issue": sp.get("issue") or "",
                            "pages": sp.get("pages") or "",
                            "publisher": sp.get("publisher") or "",
                            "journal_issue": sp.get("journal_issue") or "",
                            "doc_type": sp.get("doc_type") or "",
                            "keywords": sp.get("keywords") or "",
                            "abstract": sp.get("abstract") or "",
                            "doi": sp.get("doi") or "",
                            "url": sp.get("url") or "",
                            "issn": sp.get("issn") or "",
                            "isbn": sp.get("isbn") or "",
                            "language": sp.get("language") or "",
                            "extra_meta": sp.get("extra_meta") or "{}",
                            "tags": sp.get("tags") or "",
                            "thumbnail_path": target_thumb_path,
                            "notes": sp.get("notes") or "",
                            "is_starred": sp.get("is_starred") or 0,
                            "is_favorite": sp.get("is_favorite") or 0,
                            "is_checked": sp.get("is_checked") or 0,
                            "is_circle": sp.get("is_circle") or 0,
                            "is_cross": sp.get("is_cross") or 0,
                            "is_hidden": sp.get("is_hidden") or 0,
                            "link_url": sp.get("link_url") or "",
                            "google_doc_url": sp.get("google_doc_url") or "",
                            "last_read_page": sp.get("last_read_page") if sp.get("last_read_page") is not None else 1,
                            "last_read_at": sp.get("last_read_at") or "",
                            "page_offset": int(sp["page_offset"]) if sp.get("page_offset") is not None else None,
                            "pdf_meta_status": sp.get("pdf_meta_status") or "none",
                            "has_pdf_annotations": sp.get("has_pdf_annotations") or 0,
                            "text_fp_0": sp.get("text_fp_0") or "",
                            "text_fp_1": sp.get("text_fp_1") or "",
                        }

                        tcur.execute("""
                            INSERT INTO papers (
                                uid, filename, filepath, file_size, file_mtime_ns, page_count, file_hash, is_missing, is_deleted,
                                title, subtitle, authors, year, month, journal, volume, issue, pages, publisher, journal_issue,
                                doc_type, keywords, abstract, doi, url, issn, isbn, language, extra_meta, tags, thumbnail_path,
                                notes, is_starred, is_favorite, is_checked, is_circle, is_cross, is_hidden,
                                link_url, google_doc_url, last_read_page, last_read_at, page_offset, pdf_meta_status,
                                has_pdf_annotations, text_fp_0, text_fp_1, created_at, updated_at
                            ) VALUES (
                                :uid, :filename, :filepath, :file_size, :file_mtime_ns, :page_count, :file_hash, :is_missing, :is_deleted,
                                :title, :subtitle, :authors, :year, :month, :journal, :volume, :issue, :pages, :publisher, :journal_issue,
                                :doc_type, :keywords, :abstract, :doi, :url, :issn, :isbn, :language, :extra_meta, :tags, :thumbnail_path,
                                :notes, :is_starred, :is_favorite, :is_checked, :is_circle, :is_cross, :is_hidden,
                                :link_url, :google_doc_url, :last_read_page, :last_read_at, :page_offset, :pdf_meta_status,
                                :has_pdf_annotations, :text_fp_0, :text_fp_1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
                            )
                        """, paper_dict)

                        new_pid = tcur.lastrowid
                        id_map[old_pid] = new_pid
                        new_imported_target_ids.add(new_pid)
                        new_papers_count += 1

                        cached = dict(paper_dict)
                        cached["id"] = new_pid
                        by_uid[paper_uid] = cached
                        if sp_hash:
                            by_hash[sp_hash] = cached
                        if sp_doi:
                            by_doi[sp_doi] = cached

                        # Copy paper attachments
                        for pa in [a for a in source_paper_atts if int(a.get("paper_id") or -1) == old_pid]:
                            att_fn = Path(pa.get("filename") or "").name
                            if not att_fn:
                                continue
                            src_file = _resolve_safe_source_file(source_root, f"attachments/{att_fn}", f".paperdana/attachments/{att_fn}")
                            if src_file:
                                dst_fn = _resolve_unique_filename(att_fn, set(), target_attachments_dir)
                                dst_file = target_attachments_dir / dst_fn
                                shutil.copy2(src_file, dst_file)
                                copied_files_on_disk.append(dst_file)
                                tcur.execute("""
                                    INSERT INTO paper_attachments (paper_id, filename, original_name, file_size, file_ext, created_at, updated_at)
                                    VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                                """, (new_pid, dst_fn, pa.get("original_name") or att_fn, pa.get("file_size") or dst_file.stat().st_size, pa.get("file_ext") or ""))
                                imported_attachments_count += 1

                        # Collection placement
                        if collection_mode == "target_collection" and resolved_target_col_id:
                            tcur.execute(
                                "INSERT OR IGNORE INTO paper_collections (paper_id, collection_id, added_at) VALUES (?, ?, CURRENT_TIMESTAMP)",
                                (new_pid, resolved_target_col_id),
                            )
                        elif collection_mode == "keep_source":
                            for pid_c, cid_c in source_paper_cols:
                                if pid_c == old_pid and cid_c in col_map:
                                    tcur.execute(
                                        "INSERT OR IGNORE INTO paper_collections (paper_id, collection_id, added_at) VALUES (?, ?, CURRENT_TIMESTAMP)",
                                        (new_pid, col_map[cid_c]),
                                    )

                    # Step C: Rewrite [[ID#page|text]] links inside transferred notes
                    if new_imported_target_ids and id_map:
                        t_ids = list(new_imported_target_ids)
                        for chunk in _iter_chunks(t_ids):
                            ph = ",".join("?" for _ in chunk)
                            tcur.execute(f"SELECT id, notes FROM papers WHERE id IN ({ph})", tuple(chunk))
                            for row in tcur.fetchall():
                                pid_r, curr_n = row[0], row[1] or ""
                                if curr_n:
                                    rw = rewrite_memo_links(curr_n, id_map)
                                    if rw != curr_n:
                                        tcur.execute(
                                            "UPDATE papers SET notes = ?, rev = rev + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                                            (rw, pid_r),
                                        )
                                        rewritten_notes_count += 1

                    for target_pid, src_note_entries in pending_duplicate_source_notes.items():
                        row_n = tcur.execute("SELECT notes FROM papers WHERE id = ?", (target_pid,)).fetchone()
                        curr_t = (row_n[0] or "").strip() if row_n else ""
                        updated_t = curr_t
                        for raw_src_note, src_label in src_note_entries:
                            rw_src = rewrite_memo_links(raw_src_note, id_map) if id_map else raw_src_note
                            if rw_src != raw_src_note:
                                rewritten_notes_count += 1
                            if not updated_t:
                                updated_t = rw_src
                            elif rw_src == updated_t or rw_src in updated_t:
                                continue
                            else:
                                updated_t = f"{updated_t}\n\n---\n[전송된 메모 - {src_label}]\n{rw_src}"
                        if updated_t != curr_t:
                            tcur.execute(
                                "UPDATE papers SET notes = ?, rev = rev + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                                (updated_t, target_pid),
                            )

                    # Only rewrite newly created collections so existing target collection [[ID]] links remain intact
                    if newly_created_col_ids and id_map:
                        for new_cid in newly_created_col_ids:
                            row_cn = tcur.execute("SELECT notes FROM collections WHERE id = ?", (new_cid,)).fetchone()
                            curr_cn = (row_cn[0] or "") if row_cn else ""
                            if curr_cn:
                                rw_cn = rewrite_memo_links(curr_cn, id_map)
                                if rw_cn != curr_cn:
                                    tcur.execute("UPDATE collections SET notes = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", (rw_cn, new_cid))
                                    rewritten_notes_count += 1

                    # Bump library_change_seq and rebuild FTS5 on Target B
                    try:
                        _setup_fts(tcur, rebuild=True)
                    except Exception as fts_err:
                        logger.debug("[VaultTransfer] Target FTS5 rebuild skipped: %s", fts_err)
                    try:
                        tcur.execute(
                            "INSERT INTO settings (key, value, updated_at) VALUES ('library_change_seq', '1', CURRENT_TIMESTAMP) "
                            "ON CONFLICT(key) DO UPDATE SET value = CAST(COALESCE(CAST(value AS INTEGER), 0) + 1 AS TEXT), updated_at = CURRENT_TIMESTAMP"
                        )
                    except Exception as seq_err:
                        logger.debug("[VaultTransfer] Target change_seq bump skipped: %s", seq_err)

                    tconn.commit()
                    # DB-01: Checkpoint WAL on inactive Target B before closing so -wal/-shm do not linger on cloud drives
                    try:
                        jm_row = tconn.execute("PRAGMA journal_mode").fetchone()
                        if jm_row and str(jm_row[0]).lower() == "wal":
                            tconn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
                    except Exception as wal_err:
                        logger.debug("[VaultTransfer] Target WAL checkpoint skipped: %s", wal_err)
            except Exception:
                for fp in reversed(copied_files_on_disk):
                    try:
                        if fp.exists():
                            fp.unlink()
                    except Exception as rm_err:
                        logger.debug("[VaultTransfer] Rollback file cleanup failed (%s): %s", fp, rm_err)
                raise

        # Step D (D1 Safe Move): ONLY AFTER Target B committed cleanly, move source papers in Library A to Trash
        moved_to_trash_count = 0
        if mode == "move" and source_papers:
            moved_ids = [int(p["id"]) for p in source_papers]
            with db_session() as src_conn:
                scur = src_conn.cursor()
                for chunk in _iter_chunks(moved_ids):
                    ph = ",".join("?" for _ in chunk)
                    scur.execute(
                        f"UPDATE papers SET is_deleted = 1, updated_at = CURRENT_TIMESTAMP WHERE id IN ({ph}) AND is_deleted = 0",
                        tuple(chunk),
                    )
                    moved_to_trash_count += scur.rowcount

            try:
                from backend.services.fulltext_indexer import notify_fulltext_changed
                notify_fulltext_changed()
            except Exception as idx_err:
                logger.debug("[VaultTransfer] Fulltext notify skipped: %s", idx_err)

    return {
        "status": "success",
        "mode": mode,
        "target_library_name": target_name,
        "new_imported_papers": new_papers_count,
        "merged_duplicate_papers": merged_duplicates_count,
        "skipped_duplicate_papers": skipped_duplicates_count,
        "moved_to_trash_count": moved_to_trash_count,
        "imported_collections": imported_collections_count,
        "imported_attachments": imported_attachments_count,
        "rewritten_notes_count": rewritten_notes_count,
        "target_backup_created": target_backup_filename,
    }
