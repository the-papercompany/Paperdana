import logging
"""
Paperdana Cross-Library Merge Engine (vault_merger.py)
Implements Phase 2: Full Vault Merge (A 서재 ← B 서재 전체 흡수/병합)

Key Architectural Guarantees:
1. Pre-merge automated safe backup snapshot (paperdana_pre_merge_*.db)
2. Atomic single SQLite transaction with automatic rollback and physical file cleanup on failure
3. Duplicate paper detection (SHA-256 file_hash / DOI) with metadata union and note concatenation
4. Full collection hierarchy replication as top-level peer collections in Target with duplicate numbering '(1)'
5. Complete memo link translation using notes_link_rewriter (preserving relative links and code blocks)
6. FTS5 full-text search index rebuild upon completion
7. 100% preservation of Source Library (Safe copy mode, zero deletions)
"""

import os
import re
import json
import uuid
import shutil
import sqlite3
import tempfile
from pathlib import Path
from contextlib import closing
from typing import Dict, Any, List, Optional, Set, Tuple

from backend.config import (
    APP_DIR, DATA_DIR, PAPERS_DIR, ATTACHMENTS_DIR, THUMBNAILS_DIR,
    LIBRARY_ROOT, load_config, resolve_library_path, to_relative_posix,
    DEFAULT_LIBRARIES_DIR, scan_libraries_in_dir, resolve_and_sync_library_id,
    get_library_name_from_path, get_library_path_by_id
)
from backend.db.connection import db_session, is_library_read_only, to_sqlite_uri
from backend.db.system_repo import create_backup
from backend.journal_normalizer import compute_journal_issue
from backend.notes_link_rewriter import rewrite_memo_links
from backend.routers.common import DANGEROUS_ATTACHMENT_EXTS

logger = logging.getLogger("paperdana.vault_merger")


def _clean_tag_name(name: str) -> str:
    """Sanitizes library name for backup filename."""
    return re.sub(r'[^a-zA-Z0-9_\-\uac00-\ud7a3]', '_', name)[:30]


def _merge_comma_tags(tags_a: Optional[str], tags_b: Optional[str]) -> str:
    """Merges two comma-separated tag strings without duplicates."""
    list_a = [t.strip() for t in (tags_a or "").split(",") if t.strip()]
    list_b = [t.strip() for t in (tags_b or "").split(",") if t.strip()]
    merged = list(dict.fromkeys(list_a + list_b))
    return ", ".join(merged)


def _resolve_unique_filename(filename: str, existing_names: Set[str], target_dir: Path) -> str:
    """Finds an unused filename with ' (1)', ' (2)' numbering if conflict occurs.

    Always strips directory separators and traversal components so callers cannot
    write outside `target_dir`.
    """
    raw_clean = str(filename or "").replace("\x00", "").replace("\\", "/")
    safe_name = Path(raw_clean).name.strip()
    if not safe_name or safe_name in (".", ".."):
        safe_name = f"file_{uuid.uuid4().hex[:8]}"
    if safe_name not in existing_names and not (target_dir / safe_name).exists():
        return safe_name
    stem = Path(safe_name).stem or "file"
    ext = Path(safe_name).suffix
    idx = 1
    while True:
        candidate = f"{stem} ({idx}){ext}"
        if candidate not in existing_names and not (target_dir / candidate).exists():
            return candidate
        idx += 1


def _resolve_unique_collection_name(name: str, existing_names: Set[str]) -> str:
    """Finds an unused collection name with ' (1)', ' (2)' numbering if conflict occurs."""
    if name not in existing_names:
        return name
    idx = 1
    while True:
        candidate = f"{name} ({idx})"
        if candidate not in existing_names:
            return candidate
        idx += 1


_ALLOWED_PDF_EXTS = frozenset({".pdf"})
_ALLOWED_THUMB_EXTS = frozenset({".webp", ".png", ".jpg", ".jpeg"})


def _merge_extra_meta_json(target_raw: Any, source_raw: Any) -> str:
    def _parse(v: Any) -> Dict[str, Any]:
        if isinstance(v, dict):
            return dict(v)
        if isinstance(v, str) and v.strip():
            try:
                parsed = json.loads(v)
                if isinstance(parsed, dict):
                    return parsed
            except Exception as parse_err:
                logger.debug("[VaultMerger] extra_meta JSON parse skipped: %s", parse_err)
        return {}

    t_dict = _parse(target_raw)
    s_dict = _parse(source_raw)
    merged = dict(s_dict)
    merged.update({k: v for k, v in t_dict.items() if v not in (None, "", [], {})})
    if isinstance(t_dict.get("web_links"), list) or isinstance(s_dict.get("web_links"), list):
        seen_urls: Set[str] = set()
        links = []
        for item in (t_dict.get("web_links") or []) + (s_dict.get("web_links") or []):
            u = item.get("url") if isinstance(item, dict) else str(item)
            if u and u not in seen_urls:
                seen_urls.add(u)
                links.append(item)
        if links:
            merged["web_links"] = links
    return json.dumps(merged, ensure_ascii=False) if merged else "{}"


def _resolve_safe_source_file(
    source_vault_root: Path,
    *rel_candidates: str,
    allowed_subdirs: Optional[Tuple[str, ...]] = None,
    allowed_exts: Optional[Set[str]] = None,
    forbidden_exts: Optional[Set[str]] = None,
) -> Optional[Path]:
    """Resolves a relative file candidate inside source_vault_root, rejecting traversal, symlinks,
    disallowed subdirectories, and disallowed extensions."""
    root_resolved = source_vault_root.resolve()
    allowed_roots: List[Path] = []
    if allowed_subdirs:
        for sd in allowed_subdirs:
            try:
                sd_resolved = (root_resolved / sd).resolve()
                if sd_resolved.is_relative_to(root_resolved):
                    allowed_roots.append(sd_resolved)
            except Exception:
                continue

    for rel in rel_candidates:
        if not rel:
            continue
        try:
            cand = source_vault_root / rel
            if cand.is_symlink():
                continue
            resolved = cand.resolve()
            if not (resolved.is_relative_to(root_resolved) and resolved.is_file()):
                continue
            if allowed_roots and not any(resolved.is_relative_to(ar) for ar in allowed_roots):
                continue
            ext = resolved.suffix.lower()
            if allowed_exts is not None and ext not in allowed_exts:
                continue
            if forbidden_exts is not None and ext in forbidden_exts:
                continue
            return resolved
        except Exception:
            continue
    return None


def resolve_source_library_root(source_input: str) -> Path:
    """
    Resolves source_input (which may be a path string or library ID) to a valid library root directory.
    Raises ValueError if library cannot be found or is invalid.
    """
    s = (source_input or "").strip()
    if not s:
        raise ValueError("가져올 원본 서재 정보가 비어 있습니다.")

    # 0. Registered library_id lookup (known_libraries + recent + default hub, AUD-P1-04)
    if s.startswith("lib_"):
        resolved_by_id = get_library_path_by_id(s)
        if resolved_by_id and resolved_by_id.exists() and (resolved_by_id / "data" / "paperdana.db").exists():
            return resolved_by_id.resolve()

    # 1. Direct path check
    candidate_path = Path(s)
    if candidate_path.exists() and (candidate_path / "data" / "paperdana.db").exists():
        return candidate_path.resolve()

    # 1-b. Fallback library_id lookup for non-prefixed IDs
    resolved_by_id = get_library_path_by_id(s)
    if resolved_by_id and resolved_by_id.exists() and (resolved_by_id / "data" / "paperdana.db").exists():
        return resolved_by_id.resolve()

    # 2. Check recent libraries in config
    cfg = load_config()
    recents = cfg.get("recent_libraries", [])
    for r_str in recents:
        rp = Path(r_str)
        if rp.exists() and (rp / "data" / "paperdana.db").exists():
            # Check ID match
            lid = resolve_and_sync_library_id(rp)
            if lid == s or str(rp.resolve()) == s or rp.name == s:
                return rp.resolve()

    # 3. Check default hub directory (<Documents>/Paperdana)
    try:
        if DEFAULT_LIBRARIES_DIR.exists():
            for d in scan_libraries_in_dir(DEFAULT_LIBRARIES_DIR):
                if d.get("id") == s or d.get("name") == s or d.get("path") == s:
                    return Path(d["path"]).resolve()
    except Exception:
        pass

    raise ValueError(f"지정한 원본 서재('{source_input}')를 찾을 수 없거나 올바른 서재 형식이 아닙니다.")


def _toposort_collections(rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """부모가 항상 자식보다 먼저 생성되도록 컬렉션 목록을 다단계 위상(BFS) 정렬한다 (DAT-P1-04)."""
    if len(rows) <= 1:
        return rows
    by_id = {r["id"]: r for r in rows}
    children_map: Dict[Optional[int], List[Dict[str, Any]]] = {}
    roots: List[Dict[str, Any]] = []
    for r in rows:
        pid = r.get("parent_id")
        if pid is None or pid not in by_id or pid == r["id"]:
            roots.append(r)
        else:
            children_map.setdefault(pid, []).append(r)

    ordered: List[Dict[str, Any]] = []
    visited: Set[int] = set()
    queue = list(roots)
    while queue:
        node = queue.pop(0)
        nid = node["id"]
        if nid in visited:
            continue
        visited.add(nid)
        ordered.append(node)
        queue.extend(children_map.get(nid, []))
    for r in rows:
        if r["id"] not in visited:
            ordered.append(r)
    return ordered


def merge_vault(
    source_library_input: str,
    target_vault_root: Optional[Path] = None,
    same_vault_conflict: bool = False
) -> Dict[str, Any]:
    """
    Merges all papers, collections, notes, attachments from Source Vault into Target Vault.
    Guarantees atomic rollback and automated pre-merge backup snapshot under LIBRARY_WRITE_LOCK.
    """
    # 1. Target vault resolution (DB-02: never silently ignore a mismatched target_vault_root)
    active_vault_root = LIBRARY_ROOT.resolve()
    if target_vault_root is None:
        target_vault_root = active_vault_root
    else:
        target_vault_root = target_vault_root.resolve()
        if target_vault_root != active_vault_root:
            raise ValueError("병합 대상 서재 경로가 현재 활성 서재와 일치하지 않습니다.")

    if is_library_read_only():
        raise RuntimeError("현재 대상 서재가 읽기 전용 모드로 잠겨 있어 병합을 진행할 수 없습니다.")

    # 2. Source vault resolution
    source_vault_root = resolve_source_library_root(source_library_input)

    if source_vault_root.resolve() == target_vault_root.resolve():
        raise ValueError("동일한 서재를 자기 자신에게 병합할 수 없습니다.")

    source_db_path = source_vault_root / "data" / "paperdana.db"
    if not source_db_path.exists():
        raise ValueError(f"원본 서재 데이터베이스가 존재하지 않습니다: {source_db_path}")

    source_name = get_library_name_from_path(source_vault_root)

    from backend.library_runtime import acquire_ordered_library_locks
    with acquire_ordered_library_locks(source_vault_root, target_vault_root):
        if is_library_read_only():
            raise RuntimeError("현재 대상 서재가 읽기 전용 모드로 잠겨 있어 병합을 진행할 수 없습니다.")

        # 3. Automated Pre-Merge Backup Snapshot
        clean_src_name = _clean_tag_name(source_name)
        backup_result = create_backup(tag=f"pre_merge_{clean_src_name}")
        backup_filename = backup_result.get("filename", "")

        # 4. Read Source Vault Database
        source_papers: List[Dict[str, Any]] = []
        source_collections: List[Dict[str, Any]] = []
        source_paper_cols: List[Tuple[int, int]] = []
        source_paper_atts: List[Dict[str, Any]] = []
        source_coll_atts: List[Dict[str, Any]] = []

        def _source_table_exists(cur: sqlite3.Cursor, tbl_name: str) -> bool:
            cur.execute("SELECT name FROM sqlite_master WHERE type='table' AND name=?", (tbl_name,))
            return cur.fetchone() is not None

        src_uri = to_sqlite_uri(source_db_path, mode="ro")
        src_tmp_dir: Optional[tempfile.TemporaryDirectory] = None
        try:
            src_conn_obj = sqlite3.connect(src_uri, uri=True)
        except sqlite3.OperationalError:
            # Never open the original source DB in RW mode (would trigger WAL recovery writes on source).
            # Copy source DB + sidecars into an isolated temp directory and inspect read-only there.
            src_tmp_dir = tempfile.TemporaryDirectory(prefix="paperdana_src_ro_")
            tmp_root = Path(src_tmp_dir.name)
            tmp_db = tmp_root / source_db_path.name
            shutil.copy2(source_db_path, tmp_db)
            for suffix in ("-wal", "-shm"):
                sidecar = Path(f"{source_db_path}{suffix}")
                if sidecar.exists() and sidecar.is_file():
                    shutil.copy2(sidecar, tmp_root / f"{source_db_path.name}{suffix}")
            src_conn_obj = sqlite3.connect(str(tmp_db))
            src_conn_obj.execute("PRAGMA query_only = ON;")
        try:
            with closing(src_conn_obj) as src_conn:
                src_conn.row_factory = sqlite3.Row
                src_cur = src_conn.cursor()

                # Papers: dynamically query existing columns to ensure 100% backward compatibility with pre-v0.8.0 / schema v1 vaults
                src_cur.execute("PRAGMA table_info(papers)")
                src_paper_cols_set = {row[1] for row in src_cur.fetchall()}
                where_clause = "WHERE is_deleted = 0" if "is_deleted" in src_paper_cols_set else ""
                src_cur.execute(f"SELECT * FROM papers {where_clause} ORDER BY id ASC")
                source_papers = [dict(r) for r in src_cur.fetchall()]

                # Collections (BFS topological order so 3+ nested depths are created parents-first)
                if _source_table_exists(src_cur, "collections"):
                    src_cur.execute("PRAGMA table_info(collections)")
                    src_coll_cols = {row[1] for row in src_cur.fetchall()}
                    order_clause = "ORDER BY sort_order ASC, id ASC" if "sort_order" in src_coll_cols else "ORDER BY id ASC"
                    src_cur.execute(f"SELECT * FROM collections {order_clause}")
                    source_collections = _toposort_collections([dict(r) for r in src_cur.fetchall()])
                else:
                    source_collections = []

                # Paper-Collections mapping
                if _source_table_exists(src_cur, "paper_collections"):
                    src_cur.execute("SELECT paper_id, collection_id FROM paper_collections")
                    source_paper_cols = [(r["paper_id"], r["collection_id"]) for r in src_cur.fetchall()]
                else:
                    source_paper_cols = []

                # Paper Attachments
                if _source_table_exists(src_cur, "paper_attachments"):
                    src_cur.execute("SELECT paper_id, filename, original_name, file_size, file_ext FROM paper_attachments")
                    source_paper_atts = [dict(r) for r in src_cur.fetchall()]
                else:
                    source_paper_atts = []

                # Collection Attachments
                if _source_table_exists(src_cur, "collection_attachments"):
                    src_cur.execute("SELECT collection_id, filename, original_name, file_size, file_ext FROM collection_attachments")
                    source_coll_atts = [dict(r) for r in src_cur.fetchall()]
                else:
                    source_coll_atts = []
        finally:
            if src_tmp_dir is not None:
                try:
                    src_tmp_dir.cleanup()
                except Exception as tmp_err:
                    logger.debug("[VaultMerger] Temp source DB cleanup skipped: %s", tmp_err)

        # Mapping structures
        id_map: Dict[int, int] = {}
        col_map: Dict[int, int] = {}
        newly_created_col_ids: Set[int] = set()
        pending_merged_col_notes: Dict[int, List[Tuple[str, str]]] = {}
        new_imported_target_ids: Set[int] = set()
        pending_duplicate_source_notes: Dict[int, List[Tuple[str, str]]] = {}
        copied_files_on_disk: List[Path] = []
        merged_duplicates_count = 0
        new_imported_papers_count = 0
        imported_attachments_count = 0

        try:
            # 5. Atomic SQLite transaction on Target DB (BEGIN IMMEDIATE for write serialization)
            with db_session() as conn:
                if not conn.in_transaction:
                    conn.execute("BEGIN IMMEDIATE")
                cursor = conn.cursor()

                # Index existing Target data in memory for rapid match
                cursor.execute("""
                    SELECT id, uid, filename, filepath, file_hash, doi, title, subtitle, authors, year, month,
                           journal, volume, issue, journal_issue, pages, publisher, doc_type, keywords, abstract, url, issn, isbn,
                           language, extra_meta, tags, notes, thumbnail_path, page_offset,
                           is_starred, is_favorite, is_checked, is_circle, is_cross, is_hidden,
                           link_url, google_doc_url, last_read_page, last_read_at
                    FROM papers
                    WHERE is_deleted = 0
                """)
                target_papers = [dict(r) for r in cursor.fetchall()]

                existing_by_uid: Dict[str, Dict[str, Any]] = {}
                existing_by_hash: Dict[str, Dict[str, Any]] = {}
                existing_by_doi: Dict[str, Dict[str, Any]] = {}
                existing_filenames: Set[str] = set()

                for tp in target_papers:
                    u = (tp.get("uid") or "").strip()
                    if u:
                        existing_by_uid[u] = tp
                    h = (tp.get("file_hash") or "").strip()
                    if h:
                        existing_by_hash[h] = tp
                    d = (tp.get("doi") or "").strip().lower()
                    if d:
                        existing_by_doi[d] = tp
                    fn = (tp.get("filename") or "").strip()
                    if fn:
                        existing_filenames.add(fn)

                # DB-02: Include soft-deleted (is_deleted = 1) filenames so UNIQUE(papers.filename) never collides.
                cursor.execute("SELECT filename FROM papers WHERE filename IS NOT NULL AND filename != ''")
                for row_fn in cursor.fetchall():
                    fn_all = (row_fn[0] or "").strip()
                    if fn_all:
                        existing_filenames.add(fn_all)

                # Track existing attachments to prevent duplicates on repeated merges
                cursor.execute("SELECT paper_id, original_name, file_size FROM paper_attachments")
                existing_paper_att_keys: Set[Tuple[int, str, int]] = {
                    (int(r[0]), str(r[1] or "").strip(), int(r[2] or 0)) for r in cursor.fetchall()
                }
                cursor.execute("SELECT collection_id, original_name, file_size FROM collection_attachments")
                existing_coll_att_keys: Set[Tuple[int, str, int]] = {
                    (int(r[0]), str(r[1] or "").strip(), int(r[2] or 0)) for r in cursor.fetchall()
                }

                # Check whether target collections table has web_links column
                cursor.execute("PRAGMA table_info(collections)")
                target_coll_cols = {r[1] for r in cursor.fetchall()}
                has_target_web_links = "web_links" in target_coll_cols

                # Target collections lookup
                cursor.execute("SELECT id, name, parent_id FROM collections")
                target_col_rows = cursor.fetchall()
                existing_top_collection_names = {r[1] for r in target_col_rows if r[2] is None}
                existing_col_by_parent_and_name: Dict[Tuple[Optional[int], str], int] = {
                    (r[2], r[1]): r[0] for r in target_col_rows
                }

                # ------------------------------------------------------------------
                # Step A: Collections Replication (Peer top-level with numbering, or map in same_vault_conflict)
                # ------------------------------------------------------------------
                for sc in source_collections:
                    old_c_id = sc["id"]
                    parent_id = sc.get("parent_id")
                    c_name = (sc.get("name") or "이름 없는 컬렉션").strip()
                    c_web_links = sc.get("web_links") if isinstance(sc.get("web_links"), str) and sc.get("web_links").strip() else "[]"

                    if parent_id is None:
                        if same_vault_conflict and (None, c_name) in existing_col_by_parent_and_name:
                            existing_cid = existing_col_by_parent_and_name[(None, c_name)]
                            col_map[old_c_id] = existing_cid
                            src_col_note = (sc.get("notes") or "").strip()
                            if src_col_note:
                                pending_merged_col_notes.setdefault(existing_cid, []).append((src_col_note, source_name))
                        else:
                            # Top-level collection in source -> becomes peer top-level in target
                            target_c_name = _resolve_unique_collection_name(c_name, existing_top_collection_names)
                            existing_top_collection_names.add(target_c_name)
                            if has_target_web_links:
                                cursor.execute("""
                                    INSERT INTO collections (name, description, notes, web_links, icon, color, parent_id, sort_order, created_at, updated_at)
                                    VALUES (?, ?, ?, ?, ?, ?, NULL, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                                """, (target_c_name, sc.get("description") or "", sc.get("notes") or "", c_web_links,
                                      sc.get("icon") or "📁", sc.get("color") or "", sc.get("sort_order") or 0))
                            else:
                                cursor.execute("""
                                    INSERT INTO collections (name, description, notes, icon, color, parent_id, sort_order, created_at, updated_at)
                                    VALUES (?, ?, ?, ?, ?, NULL, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                                """, (target_c_name, sc.get("description") or "", sc.get("notes") or "",
                                      sc.get("icon") or "📁", sc.get("color") or "", sc.get("sort_order") or 0))
                            new_cid = cursor.lastrowid
                            col_map[old_c_id] = new_cid
                            newly_created_col_ids.add(new_cid)
                            existing_col_by_parent_and_name[(None, target_c_name)] = new_cid
                    else:
                        # Child collection
                        new_parent_id = col_map.get(parent_id)
                        if same_vault_conflict and (new_parent_id, c_name) in existing_col_by_parent_and_name:
                            existing_cid = existing_col_by_parent_and_name[(new_parent_id, c_name)]
                            col_map[old_c_id] = existing_cid
                            src_col_note = (sc.get("notes") or "").strip()
                            if src_col_note:
                                pending_merged_col_notes.setdefault(existing_cid, []).append((src_col_note, source_name))
                        else:
                            if has_target_web_links:
                                cursor.execute("""
                                    INSERT INTO collections (name, description, notes, web_links, icon, color, parent_id, sort_order, created_at, updated_at)
                                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                                """, (c_name, sc.get("description") or "", sc.get("notes") or "", c_web_links,
                                      sc.get("icon") or "📁", sc.get("color") or "", new_parent_id, sc.get("sort_order") or 0))
                            else:
                                cursor.execute("""
                                    INSERT INTO collections (name, description, notes, icon, color, parent_id, sort_order, created_at, updated_at)
                                    VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                                """, (c_name, sc.get("description") or "", sc.get("notes") or "",
                                      sc.get("icon") or "📁", sc.get("color") or "", new_parent_id, sc.get("sort_order") or 0))
                            new_cid = cursor.lastrowid
                            col_map[old_c_id] = new_cid
                            newly_created_col_ids.add(new_cid)
                            existing_col_by_parent_and_name[(new_parent_id, c_name)] = new_cid

                # Collection attachments (check active 'attachments/' first, then legacy '.paperdana/attachments/')
                for ca in source_coll_atts:
                    old_c_id = ca.get("collection_id")
                    new_c_id = col_map.get(old_c_id)
                    if not new_c_id:
                        continue

                    att_fn = Path(ca.get("filename") or "").name
                    if not att_fn:
                        continue
                    src_file = _resolve_safe_source_file(
                        source_vault_root,
                        f"attachments/{att_fn}",
                        f".paperdana/attachments/{att_fn}",
                        allowed_subdirs=("attachments", ".paperdana/attachments"),
                        forbidden_exts=DANGEROUS_ATTACHMENT_EXTS,
                    )
                    if src_file:
                        orig_att_name = str(ca.get("original_name") or att_fn).strip()
                        att_sz = int(ca.get("file_size") or src_file.stat().st_size)
                        att_dedup_key = (int(new_c_id), orig_att_name, att_sz)
                        if att_dedup_key in existing_coll_att_keys:
                            continue
                        target_att_fn = _resolve_unique_filename(att_fn, set(), ATTACHMENTS_DIR)
                        target_att_file = ATTACHMENTS_DIR / target_att_fn
                        shutil.copy2(src_file, target_att_file)
                        copied_files_on_disk.append(target_att_file)

                        cursor.execute("""
                            INSERT INTO collection_attachments (collection_id, filename, original_name, file_size, file_ext, created_at, updated_at)
                            VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                        """, (new_c_id, target_att_fn, orig_att_name,
                              ca.get("file_size") or target_att_file.stat().st_size, ca.get("file_ext") or ""))
                        existing_coll_att_keys.add(att_dedup_key)
                        imported_attachments_count += 1

                # ------------------------------------------------------------------
                # Step B: Papers Replication & Duplicate Merging
                # ------------------------------------------------------------------
                for sp in source_papers:
                    old_p_id = sp["id"]
                    sp_uid = (sp.get("uid") or "").strip()
                    sp_hash = (sp.get("file_hash") or "").strip()
                    sp_doi = (sp.get("doi") or "").strip().lower()

                    match = None
                    if sp_uid and sp_uid in existing_by_uid:
                        match = existing_by_uid[sp_uid]
                    elif sp_hash and sp_hash in existing_by_hash:
                        match = existing_by_hash[sp_hash]
                    elif sp_doi and sp_doi in existing_by_doi:
                        match = existing_by_doi[sp_doi]

                    if match:
                        # ==========================================================
                        # Duplicate Paper: Merge into existing Target record
                        # ==========================================================
                        target_p_id = match["id"]
                        id_map[old_p_id] = target_p_id
                        merged_duplicates_count += 1

                        # Fill empty fields in Target with Source values (full biblio + markers union)
                        title = match.get("title") or sp.get("title") or ""
                        subtitle = match.get("subtitle") or sp.get("subtitle") or ""
                        authors = match.get("authors") or sp.get("authors") or ""
                        year = match.get("year") or sp.get("year")
                        month = match.get("month") or sp.get("month") or ""
                        journal = match.get("journal") or sp.get("journal") or ""
                        volume = match.get("volume") or sp.get("volume") or ""
                        issue = match.get("issue") or sp.get("issue") or ""
                        pages = match.get("pages") or sp.get("pages") or ""
                        publisher = match.get("publisher") or sp.get("publisher") or ""
                        doc_type = match.get("doc_type") or sp.get("doc_type") or ""
                        keywords = match.get("keywords") or sp.get("keywords") or ""
                        abstract = match.get("abstract") or sp.get("abstract") or ""
                        doi = match.get("doi") or sp.get("doi") or ""
                        url = match.get("url") or sp.get("url") or ""
                        issn = match.get("issn") or sp.get("issn") or ""
                        isbn = match.get("isbn") or sp.get("isbn") or ""
                        language = match.get("language") or sp.get("language") or ""
                        journal_issue = compute_journal_issue(journal, volume, issue) if journal else (match.get("journal_issue") or sp.get("journal_issue") or "")
                        extra_meta = _merge_extra_meta_json(match.get("extra_meta"), sp.get("extra_meta"))
                        link_url = match.get("link_url") or sp.get("link_url") or ""
                        google_doc_url = match.get("google_doc_url") or sp.get("google_doc_url") or ""
                        is_hidden = 1 if (match.get("is_hidden") or sp.get("is_hidden")) else 0
                        target_read_at = str(match.get("last_read_at") or "").strip()
                        src_read_at = str(sp.get("last_read_at") or "").strip()
                        if src_read_at and (not target_read_at or src_read_at > target_read_at):
                            last_read_at = src_read_at
                            last_read_page = sp.get("last_read_page") if sp.get("last_read_page") is not None else (match.get("last_read_page") or 1)
                        else:
                            last_read_at = target_read_at
                            last_read_page = match.get("last_read_page") if match.get("last_read_page") is not None else (sp.get("last_read_page") or 1)
                        tags = _merge_comma_tags(match.get("tags"), sp.get("tags"))
                        is_starred = 1 if (match.get("is_starred") or sp.get("is_starred")) else 0
                        is_favorite = 1 if (match.get("is_favorite") or sp.get("is_favorite")) else 0
                        is_checked = 1 if (match.get("is_checked") or sp.get("is_checked")) else 0
                        is_circle = 1 if (match.get("is_circle") or sp.get("is_circle")) else 0
                        is_cross = 1 if (match.get("is_cross") or sp.get("is_cross")) else 0
                        raw_target_offset = match.get("page_offset")
                        raw_src_offset = sp.get("page_offset")
                        if raw_target_offset is not None:
                            page_offset = int(raw_target_offset)
                        elif raw_src_offset is not None:
                            page_offset = int(raw_src_offset)
                        else:
                            page_offset = None

                        # DAT-P0-02: 중복 논문 메모 병합은 Step D(id_map 완성 이후)로 지연하여
                        # 대상(Target)의 기존 [[ID]] 링크를 훼손하지 않고 원본(Source) 사본 메모만 id_map으로 치환한다.
                        source_notes = (sp.get("notes") or "").strip()
                        if source_notes:
                            pending_duplicate_source_notes.setdefault(target_p_id, []).append((source_notes, source_name))

                        cursor.execute("""
                            UPDATE papers SET
                                title = ?, subtitle = ?, authors = ?, year = ?, month = ?,
                                journal = ?, volume = ?, issue = ?, journal_issue = ?, pages = ?, publisher = ?,
                                doc_type = ?, keywords = ?, abstract = ?, doi = ?, url = ?,
                                issn = ?, isbn = ?, language = ?, extra_meta = ?, tags = ?, page_offset = ?,
                                link_url = ?, google_doc_url = ?, last_read_page = ?, last_read_at = ?,
                                is_starred = ?, is_favorite = ?, is_checked = ?, is_circle = ?, is_cross = ?, is_hidden = ?,
                                rev = rev + 1,
                                updated_at = CURRENT_TIMESTAMP
                            WHERE id = ?
                        """, (title, subtitle, authors, year, month, journal, volume, issue, journal_issue, pages, publisher,
                              doc_type, keywords, abstract, doi, url, issn, isbn, language, extra_meta, tags, page_offset,
                              link_url, google_doc_url, last_read_page, last_read_at,
                              is_starred, is_favorite, is_checked, is_circle, is_cross, is_hidden, target_p_id))

                        match["title"] = title
                        match["subtitle"] = subtitle
                        match["authors"] = authors
                        match["year"] = year
                        match["month"] = month
                        match["journal"] = journal
                        match["volume"] = volume
                        match["issue"] = issue
                        match["journal_issue"] = journal_issue
                        match["pages"] = pages
                        match["publisher"] = publisher
                        match["doc_type"] = doc_type
                        match["keywords"] = keywords
                        match["abstract"] = abstract
                        match["doi"] = doi
                        match["url"] = url
                        match["issn"] = issn
                        match["isbn"] = isbn
                        match["language"] = language
                        match["extra_meta"] = extra_meta
                        match["link_url"] = link_url
                        match["google_doc_url"] = google_doc_url
                        match["last_read_page"] = last_read_page
                        match["last_read_at"] = last_read_at
                        match["is_hidden"] = is_hidden
                        match["tags"] = tags
                        match["page_offset"] = page_offset
                        match["is_starred"] = is_starred
                        match["is_favorite"] = is_favorite
                        match["is_checked"] = is_checked
                        match["is_circle"] = is_circle
                        match["is_cross"] = is_cross

                        # If target existing paper has no thumbnail, copy from source if available
                        if not (match.get("thumbnail_path") or "").strip() and sp.get("thumbnail_path"):
                            thumb_name = Path(sp.get("thumbnail_path")).name
                            src_thumb_file = _resolve_safe_source_file(
                                source_vault_root,
                                f"data/thumbnails/{thumb_name}",
                                str(sp.get("thumbnail_path")),
                                f".paperdana/thumbnails/{thumb_name}",
                                f"thumbnails/{thumb_name}",
                                allowed_subdirs=("data/thumbnails", "thumbnails", ".paperdana/thumbnails"),
                                allowed_exts=_ALLOWED_THUMB_EXTS,
                            )
                            if src_thumb_file:
                                new_thumb_fn = _resolve_unique_filename(src_thumb_file.name, set(), THUMBNAILS_DIR)
                                target_thumb_file = THUMBNAILS_DIR / new_thumb_fn
                                shutil.copy2(src_thumb_file, target_thumb_file)
                                copied_files_on_disk.append(target_thumb_file)
                                cursor.execute(
                                    "UPDATE papers SET thumbnail_path = ?, rev = rev + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                                    (new_thumb_fn, target_p_id),
                                )

                        # Copy attachments of this duplicate source paper to target (deduplicated)
                        matching_atts = [pa for pa in source_paper_atts if pa.get("paper_id") == old_p_id]
                        for pa in matching_atts:
                            att_fn = Path(pa.get("filename") or "").name
                            if not att_fn:
                                continue
                            src_file = _resolve_safe_source_file(
                                source_vault_root,
                                f"attachments/{att_fn}",
                                f".paperdana/attachments/{att_fn}",
                                allowed_subdirs=("attachments", ".paperdana/attachments"),
                                forbidden_exts=DANGEROUS_ATTACHMENT_EXTS,
                            )
                            if src_file:
                                orig_att_name = str(pa.get("original_name") or att_fn).strip()
                                att_sz = int(pa.get("file_size") or src_file.stat().st_size)
                                att_dedup_key = (int(target_p_id), orig_att_name, att_sz)
                                if att_dedup_key in existing_paper_att_keys:
                                    continue
                                target_att_fn = _resolve_unique_filename(att_fn, set(), ATTACHMENTS_DIR)
                                target_att_file = ATTACHMENTS_DIR / target_att_fn
                                shutil.copy2(src_file, target_att_file)
                                copied_files_on_disk.append(target_att_file)

                                cursor.execute("""
                                    INSERT INTO paper_attachments (paper_id, filename, original_name, file_size, file_ext, created_at, updated_at)
                                    VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                                """, (target_p_id, target_att_fn, orig_att_name,
                                      pa.get("file_size") or target_att_file.stat().st_size, pa.get("file_ext") or ""))
                                existing_paper_att_keys.add(att_dedup_key)
                                imported_attachments_count += 1

                    else:
                        # ==========================================================
                        # New Paper: Copy PDF and Insert New Record
                        # ==========================================================
                        orig_fn = Path(sp.get("filename") or f"paper_{old_p_id}.pdf").name
                        sp_fpath = sp.get("filepath") or ""

                        # Locate source physical PDF safely within source_vault_root/papers/
                        source_pdf = _resolve_safe_source_file(
                            source_vault_root,
                            str(sp_fpath),
                            f"papers/{orig_fn}",
                            allowed_subdirs=("papers",),
                            allowed_exts=_ALLOWED_PDF_EXTS,
                        )

                        # In same_vault_conflict mode, the PDF already lives in the active target library's papers/ directory
                        existing_in_target_pdf = None
                        if not source_pdf and same_vault_conflict:
                            cand_target = PAPERS_DIR / orig_fn
                            if cand_target.exists() and cand_target.is_file():
                                existing_in_target_pdf = cand_target
                            elif sp_fpath:
                                try:
                                    resolved_t = resolve_library_path(sp_fpath)
                                    if resolved_t and resolved_t.exists() and resolved_t.is_file():
                                        existing_in_target_pdf = resolved_t
                                except Exception:
                                    pass

                        if existing_in_target_pdf is not None and orig_fn not in existing_filenames:
                            target_fn = orig_fn
                            existing_filenames.add(target_fn)
                            target_pdf_path = existing_in_target_pdf
                            is_missing = 0
                            file_size = target_pdf_path.stat().st_size
                            mtime_ns = target_pdf_path.stat().st_mtime_ns
                        else:
                            target_fn = _resolve_unique_filename(orig_fn, existing_filenames, PAPERS_DIR)
                            existing_filenames.add(target_fn)
                            target_pdf_path = PAPERS_DIR / target_fn
                            is_missing = 0
                            file_size = sp.get("file_size") or 0
                            mtime_ns = sp.get("file_mtime_ns") or 0

                            if source_pdf and source_pdf.exists() and source_pdf.is_file():
                                shutil.copy2(source_pdf, target_pdf_path)
                                copied_files_on_disk.append(target_pdf_path)
                                file_size = target_pdf_path.stat().st_size
                                mtime_ns = target_pdf_path.stat().st_mtime_ns
                            elif existing_in_target_pdf is not None:
                                shutil.copy2(existing_in_target_pdf, target_pdf_path)
                                copied_files_on_disk.append(target_pdf_path)
                                file_size = target_pdf_path.stat().st_size
                                mtime_ns = target_pdf_path.stat().st_mtime_ns
                            else:
                                is_missing = 1

                        target_rel_path = f"papers/{target_fn}"

                        # Copy thumbnail if exists (checking data/thumbnails, root, and legacy paths)
                        target_thumb_path = ""
                        sp_thumb = sp.get("thumbnail_path")
                        if sp_thumb:
                            thumb_name = Path(sp_thumb).name
                            src_thumb_file = _resolve_safe_source_file(
                                source_vault_root,
                                f"data/thumbnails/{thumb_name}",
                                str(sp_thumb),
                                f".paperdana/thumbnails/{thumb_name}",
                                f"thumbnails/{thumb_name}",
                                allowed_subdirs=("data/thumbnails", "thumbnails", ".paperdana/thumbnails"),
                                allowed_exts=_ALLOWED_THUMB_EXTS,
                            )
                            if src_thumb_file:
                                new_thumb_fn = _resolve_unique_filename(src_thumb_file.name, set(), THUMBNAILS_DIR)
                                target_thumb_file = THUMBNAILS_DIR / new_thumb_fn
                                shutil.copy2(src_thumb_file, target_thumb_file)
                                copied_files_on_disk.append(target_thumb_file)
                                target_thumb_path = new_thumb_fn
                            elif same_vault_conflict and (THUMBNAILS_DIR / thumb_name).is_file():
                                target_thumb_path = thumb_name

                        # Fallback thumbnail generation if source had no thumbnail file or missing
                        if not target_thumb_path and target_pdf_path.exists() and target_pdf_path.is_file():
                            try:
                                import pymupdf as fitz
                                from backend.metadata_extractor import render_page_to_webp
                                with fitz.open(str(target_pdf_path)) as doc:
                                    if len(doc) > 0:
                                        THUMBNAILS_DIR.mkdir(parents=True, exist_ok=True)
                                        thumb_stem = (sp.get("file_hash") or uuid.uuid4().hex[:16]).strip()
                                        thumb_fn = _resolve_unique_filename(f"{thumb_stem}.webp", set(), THUMBNAILS_DIR)
                                        target_thumb_file = THUMBNAILS_DIR / thumb_fn
                                        if render_page_to_webp(doc[0], target_thumb_file):
                                            copied_files_on_disk.append(target_thumb_file)
                                            target_thumb_path = thumb_fn
                            except Exception as e:
                                logger.error(f"[VaultMerger] Fallback thumbnail generation failed for {target_fn}: {e}")

                        # Preserve immutable UID from source or issue new UUID
                        paper_uid = (sp.get("uid") or "").strip() or str(uuid.uuid4())

                        paper_dict = {
                            "uid": paper_uid,
                            "filename": target_fn,
                            "filepath": target_rel_path,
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
                            "text_fp_1": sp.get("text_fp_1") or ""
                        }

                        cursor.execute("""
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

                        new_p_id = cursor.lastrowid
                        id_map[old_p_id] = new_p_id
                        new_imported_target_ids.add(new_p_id)
                        new_imported_papers_count += 1

                        # Register full merged metadata in lookup maps for subsequent duplicates in same merge (DAT-P1-04)
                        cached_rec = dict(paper_dict)
                        cached_rec["id"] = new_p_id
                        existing_by_uid[paper_uid] = cached_rec
                        if sp_hash:
                            existing_by_hash[sp_hash] = cached_rec
                        if sp_doi:
                            existing_by_doi[sp_doi] = cached_rec

                        # Copy attachments of this new paper
                        matching_atts = [pa for pa in source_paper_atts if pa.get("paper_id") == old_p_id]
                        for pa in matching_atts:
                            att_fn = Path(pa.get("filename") or "").name
                            if not att_fn:
                                continue
                            src_file = _resolve_safe_source_file(
                                source_vault_root,
                                f"attachments/{att_fn}",
                                f".paperdana/attachments/{att_fn}",
                                allowed_subdirs=("attachments", ".paperdana/attachments"),
                                forbidden_exts=DANGEROUS_ATTACHMENT_EXTS,
                            )
                            if src_file:
                                orig_att_name = str(pa.get("original_name") or att_fn).strip()
                                att_sz = int(pa.get("file_size") or src_file.stat().st_size)
                                att_dedup_key = (int(new_p_id), orig_att_name, att_sz)
                                if att_dedup_key in existing_paper_att_keys:
                                    continue
                                target_att_fn = _resolve_unique_filename(att_fn, set(), ATTACHMENTS_DIR)
                                target_att_file = ATTACHMENTS_DIR / target_att_fn
                                shutil.copy2(src_file, target_att_file)
                                copied_files_on_disk.append(target_att_file)

                                cursor.execute("""
                                    INSERT INTO paper_attachments (paper_id, filename, original_name, file_size, file_ext, created_at, updated_at)
                                    VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                                """, (new_p_id, target_att_fn, orig_att_name,
                                      pa.get("file_size") or target_att_file.stat().st_size, pa.get("file_ext") or ""))
                                existing_paper_att_keys.add(att_dedup_key)
                                imported_attachments_count += 1

                # ------------------------------------------------------------------
                # Step C: Replicate Paper-Collections associations
                # ------------------------------------------------------------------
                for old_p_id, old_c_id in source_paper_cols:
                    new_p_id = id_map.get(old_p_id)
                    new_c_id = col_map.get(old_c_id)
                    if new_p_id and new_c_id:
                        cursor.execute("""
                            INSERT OR IGNORE INTO paper_collections (paper_id, collection_id, added_at)
                            VALUES (?, ?, CURRENT_TIMESTAMP)
                        """, (new_p_id, new_c_id))

                # ------------------------------------------------------------------
                # Step D: Notes Link Rewriting (Using complete id_map)
                # ------------------------------------------------------------------
                rewritten_notes_count = 0
                if new_imported_target_ids and id_map:
                    target_ids = list(new_imported_target_ids)
                    for i in range(0, len(target_ids), 500):
                        chunk = target_ids[i:i + 500]
                        placeholders = ",".join("?" for _ in chunk)
                        cursor.execute(f"SELECT id, notes FROM papers WHERE id IN ({placeholders})", tuple(chunk))
                        for row in cursor.fetchall():
                            pid = row[0]
                            curr_notes = row[1] or ""
                            if curr_notes:
                                new_notes = rewrite_memo_links(curr_notes, id_map)
                                if new_notes != curr_notes:
                                    cursor.execute(
                                        "UPDATE papers SET notes = ?, rev = rev + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                                        (new_notes, pid),
                                    )
                                    rewritten_notes_count += 1

                # 중복 논문은 대상(Target)의 기존 메모를 보존하고 병합된 원본(Source) 사본 메모만 id_map 치환 후 결합
                for target_p_id, src_note_entries in pending_duplicate_source_notes.items():
                    cursor.execute("SELECT notes FROM papers WHERE id = ?", (target_p_id,))
                    row = cursor.fetchone()
                    curr_target_notes = (row[0] or "").strip() if row else ""
                    updated_target_notes = curr_target_notes
                    for raw_src_note, src_label in src_note_entries:
                        rewritten_src_note = rewrite_memo_links(raw_src_note, id_map) if id_map else raw_src_note
                        if rewritten_src_note != raw_src_note:
                            rewritten_notes_count += 1
                        if not updated_target_notes:
                            updated_target_notes = rewritten_src_note
                        elif rewritten_src_note == updated_target_notes or rewritten_src_note in updated_target_notes:
                            continue
                        else:
                            updated_target_notes = (
                                f"{updated_target_notes}\n\n---\n\n[{src_label} 병합 사본 메모]:\n{rewritten_src_note}"
                            )
                    if updated_target_notes != curr_target_notes:
                        cursor.execute(
                            "UPDATE papers SET notes = ?, rev = rev + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                            (updated_target_notes, target_p_id),
                        )

                # DB-02: Only rewrite newly created collections in-place; preserve existing target
                # collection notes untouched and append rewritten source notes for conflict-merged collections.
                if newly_created_col_ids and id_map:
                    target_col_ids = list(newly_created_col_ids)
                    for i in range(0, len(target_col_ids), 500):
                        chunk = target_col_ids[i:i + 500]
                        placeholders = ",".join("?" for _ in chunk)
                        cursor.execute(f"SELECT id, notes FROM collections WHERE id IN ({placeholders})", tuple(chunk))
                        for row in cursor.fetchall():
                            cid = row[0]
                            curr_notes = row[1] or ""
                            if curr_notes:
                                new_notes = rewrite_memo_links(curr_notes, id_map)
                                if new_notes != curr_notes:
                                    cursor.execute(
                                        "UPDATE collections SET notes = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                                        (new_notes, cid),
                                    )
                                    rewritten_notes_count += 1

                for target_cid, src_col_note_entries in pending_merged_col_notes.items():
                    cursor.execute("SELECT notes FROM collections WHERE id = ?", (target_cid,))
                    row = cursor.fetchone()
                    curr_target_cnotes = (row[0] or "").strip() if row else ""
                    updated_cnotes = curr_target_cnotes
                    for raw_src_cnote, src_label in src_col_note_entries:
                        rewritten_src_cnote = rewrite_memo_links(raw_src_cnote, id_map) if id_map else raw_src_cnote
                        if rewritten_src_cnote != raw_src_cnote:
                            rewritten_notes_count += 1
                        if not updated_cnotes:
                            updated_cnotes = rewritten_src_cnote
                        elif rewritten_src_cnote == updated_cnotes or rewritten_src_cnote in updated_cnotes:
                            continue
                        else:
                            updated_cnotes = (
                                f"{updated_cnotes}\n\n---\n\n[{src_label} 병합 사본 메모]:\n{rewritten_src_cnote}"
                            )
                    if updated_cnotes != curr_target_cnotes:
                        cursor.execute(
                            "UPDATE collections SET notes = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                            (updated_cnotes, target_cid),
                        )

                # ------------------------------------------------------------------
                # Step E: Rebuild FTS5 Search Index
                # ------------------------------------------------------------------
                try:
                    cursor.execute("INSERT INTO papers_fts(papers_fts) VALUES('rebuild');")
                except Exception as fts_err:
                    logger.warning(f"[VaultMerger] Warning rebuilding FTS5 index: {fts_err}")

            # Checkpoint target WAL cleanly after commit (if WAL mode is active)
            try:
                with db_session() as chk_conn:
                    jm_row = chk_conn.execute("PRAGMA journal_mode").fetchone()
                    if jm_row and str(jm_row[0]).lower() == "wal":
                        chk_conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            except Exception as wal_err:
                logger.debug("[VaultMerger] Post-merge WAL checkpoint skipped: %s", wal_err)

        except Exception as e:
            # Rollback: Clean up any physical files copied to disk during failed transaction
            for copied_file in copied_files_on_disk:
                try:
                    if copied_file.exists():
                        copied_file.unlink(missing_ok=True)
                except Exception as clean_err:
                    logger.debug("[VaultMerger] Rollback file cleanup skipped (%s): %s", copied_file, clean_err)
            raise RuntimeError(f"서재 병합 중 오류가 발생해 변경사항을 되돌렸습니다: {e}")

        if new_imported_target_ids:
            try:
                from backend.services.fulltext_indexer import notify_fulltext_changed
                notify_fulltext_changed(list(new_imported_target_ids))
            except Exception as ft_err:
                logger.debug("[VaultMerger] Fulltext notify skipped: %s", ft_err)

    return {
        "status": "success",
        "source_library_name": source_name,
        "source_library_path": str(source_vault_root),
        "total_source_papers": len(source_papers),
        "merged_duplicate_papers": merged_duplicates_count,
        "new_imported_papers": new_imported_papers_count,
        "imported_collections": len(col_map),
        "imported_attachments": imported_attachments_count,
        "rewritten_notes_count": rewritten_notes_count,
        "backup_created": backup_filename
    }

