"""
Paperdana Package Importer Engine (Phase 2).
Handles 2-phase (Dry-Run Stage + Atomic Commit) import of Paperdana Package (.zip v2)
as well as legacy/plain PDF ZIP archives into the active library.

Guarantees:
- Zip Slip / Zip Bomb / symlink validation via package_manifest
- Pre-import automatic DB snapshot (`paperdana_pre_import_*.db`) under LIBRARY_WRITE_LOCK
- Single atomic SQLite transaction with physical disk rollback on failure
- 4-tier duplicate detection (uid -> file_hash -> doi -> normalized title + first author)
- Duplicate policies: 'skip' | 'merge' | 'copy'
- Collection modes: 'keep_source' | 'target_collection' | 'uncategorized'
- Complete memo [[ID#page|text]] deep-link rewriting via notes_link_rewriter
- FTS5 + fulltext indexer refresh after commit
"""

import hashlib
import json
import logging
import re
import shutil
import tempfile
import threading
import time
import uuid
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

from backend.config import (
    ATTACHMENTS_DIR,
    LIBRARY_ROOT,
    LIBRARY_WRITE_LOCK,
    PAPERS_DIR,
    THUMBNAILS_DIR,
    get_active_library_id,
    get_or_create_library_id,
)
from backend.db.connection import db_session, is_library_read_only
from backend.db.system_repo import create_backup
from backend.journal_normalizer import clean_month_value, compute_journal_issue
from backend.language_normalizer import normalize_language
from backend.db.paper_repo import clean_year_value
from backend.notes_link_rewriter import rewrite_memo_links
from backend.routers.common import (
    DANGEROUS_ATTACHMENT_EXTS,
    MAX_PDF_UPLOAD_BYTES,
    get_attachment_block_limit_bytes,
)
from backend.services.package_manifest import (
    MAX_PACKAGE_UNCOMPRESSED_BYTES,
    extract_package_manifest,
    extract_zip_entry_to_file_bounded,
    is_safe_zip_member_path,
)
from backend.vault_merger import (
    _merge_comma_tags,
    _resolve_unique_collection_name,
    _resolve_unique_filename,
    _toposort_collections,
)

logger = logging.getLogger("paperdana.package_importer")

STAGE_TTL_SEC = 1800.0  # 30 minutes
MAX_STAGED_PACKAGES = 4
MAX_TOTAL_STAGED_BYTES = 2 * 1024 * 1024 * 1024  # 2 GB
_SHA256_HEX_RE = re.compile(r"^[0-9a-f]{64}$")
_STAGE_LOCK = threading.Lock()
_STAGED_PACKAGES: Dict[str, Dict[str, Any]] = {}


class StagingCapacityError(RuntimeError):
    """Raised when staged package slot or total disk budget is exhausted."""


def check_staging_capacity(new_file_bytes: int = 0) -> None:
    """Enforces slot and total byte caps for temporary staged package ZIPs."""
    cleanup_expired_staged_packages()
    with _STAGE_LOCK:
        active_count = len(_STAGED_PACKAGES)
        active_bytes = sum(int(entry.get("zip_size") or 0) for entry in _STAGED_PACKAGES.values())
    if active_count >= MAX_STAGED_PACKAGES:
        raise StagingCapacityError(
            f"대기 중인 패키지 분석 작업이 최대치({MAX_STAGED_PACKAGES}건)에 도달했습니다. 기존 작업을 완료하거나 취소한 뒤 다시 시도해 주세요."
        )
    if new_file_bytes > 0 and (active_bytes + new_file_bytes) > MAX_TOTAL_STAGED_BYTES:
        raise StagingCapacityError(
            "임시 패키지 대기 저장 공간이 허용 한도를 초과했습니다. 기존 작업을 완료하거나 취소한 뒤 다시 시도해 주세요."
        )


def _norm_key(val: Any) -> str:
    return re.sub(r'[\s\W_]+', '', str(val or "").strip().lower())


def _clean_doi(val: Any) -> str:
    s = str(val or "").strip()
    for pfx in ("https://doi.org/", "http://doi.org/", "http://dx.doi.org/", "https://dx.doi.org/"):
        if s.lower().startswith(pfx):
            s = s[len(pfx):]
            break
    return s.strip().lower()


def cleanup_expired_staged_packages() -> int:
    """Removes expired temporary staged ZIP files."""
    now = time.time()
    removed = 0
    with _STAGE_LOCK:
        expired_tokens = [
            tok for tok, entry in _STAGED_PACKAGES.items()
            if (now - entry.get("created_at", 0.0)) > STAGE_TTL_SEC
        ]
        for tok in expired_tokens:
            entry = _STAGED_PACKAGES.pop(tok, None)
            if entry:
                p = Path(entry["zip_path"])
                p.unlink(missing_ok=True)
                removed += 1
    return removed


def discard_staged_package(token: str) -> bool:
    """Explicitly discards a staged ZIP file when the user cancels the modal."""
    cur_lib_id = str(get_or_create_library_id() or get_active_library_id() or "").strip()
    cur_lib_root = str(LIBRARY_ROOT.resolve())
    with _STAGE_LOCK:
        entry = _STAGED_PACKAGES.get(token)
        if not entry:
            return False
        staged_lib_id = str(entry.get("library_id") or "").strip()
        staged_lib_root = str(entry.get("library_root") or "").strip()
        if (staged_lib_id and cur_lib_id and staged_lib_id != cur_lib_id) or (
            staged_lib_root and staged_lib_root != cur_lib_root
        ):
            return False
        _STAGED_PACKAGES.pop(token, None)
    Path(entry["zip_path"]).unlink(missing_ok=True)
    return True


def _compute_file_sha256(file_path: Path) -> str:
    h = hashlib.sha256()
    with open(file_path, "rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def _load_target_lookup(cursor) -> Tuple[Dict[str, Dict], Dict[str, Dict], Dict[str, Dict], Dict[str, Dict], Set[str]]:
    cursor.execute("""
        SELECT id, uid, filename, filepath, file_hash, doi, title, subtitle, authors, year, month,
               journal, volume, issue, pages, publisher, doc_type, keywords, abstract, url, issn, isbn,
               language, extra_meta, tags, notes, thumbnail_path, page_offset,
               is_starred, is_favorite, is_checked, is_circle, is_cross, is_hidden
        FROM papers
        WHERE is_deleted = 0
    """)
    rows = [dict(r) for r in cursor.fetchall()]

    by_uid: Dict[str, Dict[str, Any]] = {}
    by_hash: Dict[str, Dict[str, Any]] = {}
    by_doi: Dict[str, Dict[str, Any]] = {}
    by_title_author: Dict[str, Dict[str, Any]] = {}
    filenames: Set[str] = set()

    for r in rows:
        u = str(r.get("uid") or "").strip()
        if u:
            by_uid[u] = r
        fh = str(r.get("file_hash") or "").strip().lower()
        if fh:
            by_hash[fh] = r
        d = _clean_doi(r.get("doi"))
        if d and d.startswith("10."):
            by_doi[d] = r
        nt = _norm_key(r.get("title"))
        fa = _norm_key(str(r.get("authors") or "").split(";")[0].split(",")[0])
        if nt:
            by_title_author[f"{nt}::{fa}"] = r
        fn = str(r.get("filename") or "").strip()
        if fn:
            filenames.add(fn)

    # Include soft-deleted (trash) filenames as well so UNIQUE(papers.filename) never collides.
    cursor.execute("SELECT filename FROM papers WHERE filename IS NOT NULL AND filename != ''")
    for row_fn in cursor.fetchall():
        fn_all = str(row_fn[0] or "").strip()
        if fn_all:
            filenames.add(fn_all)

    return by_uid, by_hash, by_doi, by_title_author, filenames


def _match_manifest_paper(
    entry: Dict[str, Any],
    by_uid: Dict[str, Dict[str, Any]],
    by_hash: Dict[str, Dict[str, Any]],
    by_doi: Dict[str, Dict[str, Any]],
    by_title_author: Dict[str, Dict[str, Any]],
) -> Tuple[Optional[Dict[str, Any]], str]:
    meta = entry.get("metadata") or {}

    u = str(entry.get("uid") or "").strip()
    if u and u in by_uid:
        return by_uid[u], "Paperdana UID 일치"

    fh = str(entry.get("file_hash") or meta.get("file_hash") or "").strip().lower()
    if fh and fh in by_hash:
        return by_hash[fh], "파일 해시(SHA-256) 일치"

    d = _clean_doi(meta.get("doi"))
    if d and d in by_doi:
        return by_doi[d], f"DOI 일치 ({d})"

    nt = _norm_key(meta.get("title"))
    fa = _norm_key(str(meta.get("authors") or "").split(";")[0].split(",")[0])
    if nt and f"{nt}::{fa}" in by_title_author:
        return by_title_author[f"{nt}::{fa}"], "제목 및 제1저자 일치"

    return None, ""


def stage_and_dry_run_package(zip_path: Path, original_filename: str) -> Dict[str, Any]:
    """
    Validates a staged ZIP package, matches its papers against the active library,
    registers a staging token, and returns a detailed dry-run preview.
    """
    cleanup_expired_staged_packages()

    if not zipfile.is_zipfile(zip_path):
        raise ValueError("유효한 ZIP 패키지 파일이 아닙니다.")

    with zipfile.ZipFile(zip_path, "r") as zf:
        manifest = extract_package_manifest(zf)
        namelist = set(zf.namelist())

        papers_list = manifest.get("papers") or []
        collections_list = manifest.get("collections") or []

        if not papers_list and not collections_list:
            raise ValueError("패키지 안에 가져올 논문이나 컬렉션이 없습니다.")

        # Compute estimated size and verify PDF presence
        total_pdf_bytes = 0
        for p in papers_list:
            zp = str(p.get("zip_pdf_path") or "").strip()
            if zp and zp in namelist:
                total_pdf_bytes += int(zf.getinfo(zp).file_size or 0)
            for att in p.get("attachments") or []:
                azp = str(att.get("zip_path") or "").strip()
                if azp and azp in namelist:
                    total_pdf_bytes += int(zf.getinfo(azp).file_size or 0)

    with db_session() as conn:
        cur = conn.cursor()
        by_uid, by_hash, by_doi, by_title_author, _ = _load_target_lookup(cur)

    items_preview: List[Dict[str, Any]] = []
    new_count = 0
    duplicate_count = 0
    total_attachments = 0

    for idx, p_entry in enumerate(papers_list):
        meta = p_entry.get("metadata") or {}
        zp = str(p_entry.get("zip_pdf_path") or "").strip()
        has_pdf = bool(zp and zp in namelist)
        atts = p_entry.get("attachments") or []
        total_attachments += len(atts)

        match, reason = _match_manifest_paper(p_entry, by_uid, by_hash, by_doi, by_title_author)
        if match:
            duplicate_count += 1
            status = "duplicate"
        else:
            new_count += 1
            status = "new"

        items_preview.append({
            "index": idx,
            "orig_id": p_entry.get("orig_id"),
            "uid": p_entry.get("uid") or "",
            "title": str(meta.get("title") or meta.get("filename") or "(제목 없음)"),
            "authors": str(meta.get("authors") or ""),
            "year": str(meta.get("year") or ""),
            "journal": str(meta.get("journal") or ""),
            "has_pdf": has_pdf,
            "has_notes": bool(str(meta.get("notes") or "").strip()),
            "attachments_count": len(atts),
            "status": status,
            "matched_paper_id": match["id"] if match else None,
            "matched_title": (match.get("title") or match.get("filename")) if match else "",
            "match_reason": reason,
        })

    token = uuid.uuid4().hex
    zip_size = int(zip_path.stat().st_size) if zip_path.exists() else 0
    with _STAGE_LOCK:
        active_count = len(_STAGED_PACKAGES)
        active_bytes = sum(int(entry.get("zip_size") or 0) for entry in _STAGED_PACKAGES.values())
        if active_count >= MAX_STAGED_PACKAGES:
            raise StagingCapacityError(
                f"대기 중인 패키지 분석 작업이 최대치({MAX_STAGED_PACKAGES}건)에 도달했습니다. 기존 작업을 완료하거나 취소한 뒤 다시 시도해 주세요."
            )
        if (active_bytes + zip_size) > MAX_TOTAL_STAGED_BYTES:
            raise StagingCapacityError(
                "임시 패키지 대기 저장 공간이 허용 한도를 초과했습니다. 기존 작업을 완료하거나 취소한 뒤 다시 시도해 주세요."
            )
        _STAGED_PACKAGES[token] = {
            "zip_path": str(zip_path),
            "zip_size": zip_size,
            "original_filename": original_filename,
            "manifest": manifest,
            "created_at": time.time(),
            "library_id": str(get_or_create_library_id() or get_active_library_id() or "").strip(),
            "library_root": str(LIBRARY_ROOT.resolve()),
        }

    return {
        "token": token,
        "filename": original_filename,
        "manifest_version": manifest.get("manifest_version", 1),
        "has_manifest": bool(manifest.get("has_manifest")),
        "source_library": manifest.get("source_library") or {"library_id": "", "name": ""},
        "scope": manifest.get("scope") or "package",
        "collections": [
            {
                "orig_id": c.get("orig_id"),
                "parent_orig_id": c.get("parent_orig_id"),
                "name": c.get("name") or "이름 없는 컬렉션",
                "attachments_count": len(c.get("attachments") or []),
            }
            for c in collections_list
        ],
        "summary": {
            "total_papers": len(items_preview),
            "new_count": new_count,
            "duplicate_count": duplicate_count,
            "collections_count": len(collections_list),
            "attachments_count": total_attachments,
            "estimated_bytes": total_pdf_bytes,
        },
        "items": items_preview,
    }


def _extract_zip_entry_to_file(
    zf: zipfile.ZipFile,
    member_path: str,
    dest_path: Path,
    *,
    max_entry_bytes: int = MAX_PACKAGE_UNCOMPRESSED_BYTES,
    total_budget: Optional[List[int]] = None,
) -> int:
    """Streams a single zip member to dest_path while enforcing real decompressed byte limits."""
    return extract_zip_entry_to_file_bounded(
        zf,
        member_path,
        dest_path,
        max_entry_bytes=max_entry_bytes,
        total_budget=total_budget,
    )


def _validate_pdf_magic_file(pdf_path: Path) -> None:
    """Validates that the extracted PDF starts with a '%PDF-' signature within the first 64 bytes."""
    with open(pdf_path, "rb") as f:
        head = f.read(1024)
    pdf_pos = head.find(b"%PDF-")
    if pdf_pos < 0 or pdf_pos > 64:
        raise ValueError("유효한 PDF 파일 형식이 아닙니다 (%PDF 헤더 누락 또는 비정상 선두 오프셋).")


def _validate_and_extract_attachment(
    zf: zipfile.ZipFile,
    azp: str,
    att: Dict[str, Any],
    copied_files_on_disk: List[Path],
    att_limit_bytes: int,
    total_budget: List[int],
) -> Tuple[str, str, int, str]:
    """Validates attachment extension, size, and containment before extracting into ATTACHMENTS_DIR."""
    orig_name = Path(str(att.get("original_name") or Path(azp).name).replace("\\", "/")).name.strip() or "attachment"
    ext_from_orig = Path(orig_name).suffix.lower()
    ext_from_zip = Path(azp.replace("\\", "/")).suffix.lower()
    meta_ext_raw = str(att.get("file_ext") or "").strip().lstrip(".").lower()
    ext_from_meta = f".{meta_ext_raw}" if meta_ext_raw else ""

    for ext_candidate in (ext_from_orig, ext_from_zip, ext_from_meta):
        if ext_candidate and ext_candidate in DANGEROUS_ATTACHMENT_EXTS:
            raise ValueError(f"보안 정책상 허용되지 않는 첨부파일 형식입니다 ({orig_name}).")

    safe_ext = ext_from_orig.lstrip(".") or meta_ext_raw or ext_from_zip.lstrip(".")
    stored_fn = _resolve_unique_filename(f"{uuid.uuid4().hex[:8]}_{orig_name}", set(), ATTACHMENTS_DIR)
    dest_att = ATTACHMENTS_DIR / stored_fn
    if not dest_att.resolve().is_relative_to(ATTACHMENTS_DIR.resolve()):
        raise ValueError(f"허용되지 않는 첨부파일 저장 경로입니다 ({orig_name}).")

    att_size = _extract_zip_entry_to_file(
        zf,
        azp,
        dest_att,
        max_entry_bytes=att_limit_bytes,
        total_budget=total_budget,
    )
    copied_files_on_disk.append(dest_att)
    return stored_fn, orig_name, att_size, safe_ext


def _merge_extra_meta(target_raw: Any, source_raw: Any) -> str:
    def _parse(v: Any) -> Dict[str, Any]:
        if isinstance(v, dict):
            return dict(v)
        if isinstance(v, str) and v.strip():
            try:
                parsed = json.loads(v)
                if isinstance(parsed, dict):
                    return parsed
            except Exception as exc:
                logger.debug("[PackageImporter] Invalid extra_meta JSON ignored: %s", exc)
        return {}

    t_dict = _parse(target_raw)
    s_dict = _parse(source_raw)
    merged = dict(s_dict)
    merged.update({k: v for k, v in t_dict.items() if v not in (None, "", [], {})})
    # Merge web_links list deduplicated by url
    if isinstance(t_dict.get("web_links"), list) or isinstance(s_dict.get("web_links"), list):
        seen_urls = set()
        links = []
        for item in (t_dict.get("web_links") or []) + (s_dict.get("web_links") or []):
            u = item.get("url") if isinstance(item, dict) else str(item)
            if u and u not in seen_urls:
                seen_urls.add(u)
                links.append(item)
        if links:
            merged["web_links"] = links
    return json.dumps(merged, ensure_ascii=False) if merged else "{}"


def commit_staged_package(
    token: str,
    selected_indices: Optional[List[int]] = None,
    duplicate_policy: str = "skip",
    collection_mode: str = "keep_source",
    target_collection_id: Optional[int] = None,
) -> Dict[str, Any]:
    """
    Commits a staged Paperdana Package (.zip) into the active library atomically.
    - duplicate_policy: 'skip' | 'merge' | 'copy'
    - collection_mode: 'keep_source' | 'target_collection' | 'uncategorized'
    """
    if duplicate_policy not in ("skip", "merge", "copy"):
        raise ValueError(f"지원하지 않는 중복 처리 정책입니다: {duplicate_policy}")
    if collection_mode not in ("keep_source", "target_collection", "uncategorized"):
        raise ValueError(f"지원하지 않는 컬렉션 배치 모드입니다: {collection_mode}")

    with _STAGE_LOCK:
        staged = _STAGED_PACKAGES.get(token)
    if not staged:
        raise ValueError("패키지 스테이징 세션이 만료되었거나 존재하지 않습니다. 파일을 다시 업로드해 주세요.")

    zip_path = Path(staged["zip_path"])
    if not zip_path.exists():
        discard_staged_package(token)
        raise ValueError("임시 패키지 파일을 찾을 수 없습니다. 파일을 다시 업로드해 주세요.")

    if is_library_read_only():
        raise RuntimeError("현재 서재가 읽기 전용 모드로 잠겨 있어 패키지를 가져올 수 없습니다.")

    staged_lib_id = str(staged.get("library_id") or "").strip()
    staged_lib_root = str(staged.get("library_root") or "").strip()
    current_lib_id = str(get_or_create_library_id() or get_active_library_id() or "").strip()
    current_lib_root = str(LIBRARY_ROOT.resolve())
    if (staged_lib_root and staged_lib_root != current_lib_root) or (
        staged_lib_id and current_lib_id and staged_lib_id != current_lib_id
    ):
        raise RuntimeError("패키지 분석 이후 활성 서재가 변경되었습니다. 현재 서재에서 패키지를 다시 업로드해 주세요.")

    manifest = staged["manifest"]
    all_papers = manifest.get("papers") or []
    all_collections = manifest.get("collections") or []
    source_lib_name = (manifest.get("source_library") or {}).get("name") or staged.get("original_filename") or "패키지"

    selected_set: Optional[Set[int]] = None
    if selected_indices is not None:
        selected_set = {int(i) for i in selected_indices}

    chosen_papers = [
        (idx, p) for idx, p in enumerate(all_papers)
        if selected_set is None or idx in selected_set
    ]
    if not chosen_papers and not (collection_mode == "keep_source" and all_collections):
        raise ValueError("가져올 항목이 선택되지 않았습니다.")

    copied_files_on_disk: List[Path] = []
    id_map: Dict[int, int] = {}
    col_map: Dict[int, int] = {}
    new_imported_target_ids: Set[int] = set()
    pending_duplicate_source_notes: Dict[int, List[Tuple[str, str]]] = {}

    new_papers_count = 0
    merged_duplicates_count = 0
    skipped_duplicates_count = 0
    imported_collections_count = 0
    imported_attachments_count = 0
    rewritten_notes_count = 0
    backup_filename = ""

    with LIBRARY_WRITE_LOCK:
        if is_library_read_only():
            raise RuntimeError("현재 서재가 읽기 전용 모드로 잠겨 있어 패키지를 가져올 수 없습니다.")

        active_lib_now = str(get_or_create_library_id() or get_active_library_id() or "").strip()
        active_root_now = str(LIBRARY_ROOT.resolve())
        if (staged_lib_root and staged_lib_root != active_root_now) or (
            staged_lib_id and active_lib_now and staged_lib_id != active_lib_now
        ):
            raise RuntimeError("패키지 분석 이후 활성 서재가 변경되었습니다. 현재 서재에서 패키지를 다시 업로드해 주세요.")

        backup_res = create_backup(tag="pre_import")
        backup_filename = backup_res.get("filename", "")
        att_limit_bytes = get_attachment_block_limit_bytes()
        total_extract_budget = [MAX_PACKAGE_UNCOMPRESSED_BYTES]

        try:
            with zipfile.ZipFile(zip_path, "r") as zf:
                namelist = set(zf.namelist())

                with db_session() as conn:
                    cursor = conn.cursor()

                    # Validate target_collection_id if requested
                    resolved_target_col_id: Optional[int] = None
                    if collection_mode == "target_collection" and target_collection_id is not None:
                        row_tc = cursor.execute(
                            "SELECT id FROM collections WHERE id = ?", (int(target_collection_id),)
                        ).fetchone()
                        if not row_tc:
                            raise ValueError("선택한 대상 컬렉션을 찾을 수 없습니다.")
                        resolved_target_col_id = int(row_tc[0])

                    by_uid, by_hash, by_doi, by_title_author, existing_filenames = _load_target_lookup(cursor)

                    # Step A: Replicate collections when collection_mode == 'keep_source'
                    if collection_mode == "keep_source" and all_collections:
                        cursor.execute("SELECT id, name, parent_id FROM collections")
                        target_col_rows = cursor.fetchall()
                        existing_top_names = {r[1] for r in target_col_rows if r[2] is None}

                        # Toposort using orig_id / parent_orig_id
                        normalized_cols = []
                        for c in all_collections:
                            if c.get("orig_id") is None:
                                continue
                            normalized_cols.append({
                                "id": int(c["orig_id"]),
                                "parent_id": int(c["parent_orig_id"]) if c.get("parent_orig_id") is not None else None,
                                "name": str(c.get("name") or "이름 없는 컬렉션").strip(),
                                "description": str(c.get("description") or ""),
                                "notes": str(c.get("notes") or ""),
                                "icon": str(c.get("icon") or "folder-open"),
                                "color": str(c.get("color") or ""),
                                "sort_order": int(c.get("sort_order") or 0),
                                "attachments": c.get("attachments") or [],
                            })
                        ordered_cols = _toposort_collections(normalized_cols)

                        for sc in ordered_cols:
                            old_cid = sc["id"]
                            parent_old = sc.get("parent_id")
                            if parent_old is None or parent_old not in col_map:
                                final_name = _resolve_unique_collection_name(sc["name"], existing_top_names)
                                existing_top_names.add(final_name)
                                new_parent = None
                            else:
                                final_name = sc["name"]
                                new_parent = col_map[parent_old]

                            cursor.execute("""
                                INSERT INTO collections (name, description, notes, icon, color, parent_id, sort_order, created_at, updated_at)
                                VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                            """, (
                                final_name, sc["description"], sc["notes"],
                                sc["icon"], sc["color"], new_parent, sc["sort_order"]
                            ))
                            new_cid = cursor.lastrowid
                            col_map[old_cid] = new_cid
                            imported_collections_count += 1

                            # Collection attachments
                            for att in sc.get("attachments") or []:
                                azp = str(att.get("zip_path") or "").strip()
                                if not azp or azp not in namelist or not is_safe_zip_member_path(azp):
                                    continue
                                stored_fn, orig_name, att_size, safe_ext = _validate_and_extract_attachment(
                                    zf, azp, att, copied_files_on_disk, att_limit_bytes, total_extract_budget
                                )
                                cursor.execute("""
                                    INSERT INTO collection_attachments (collection_id, filename, original_name, file_size, file_ext, created_at, updated_at)
                                    VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                                """, (new_cid, stored_fn, orig_name, att_size, safe_ext))
                                imported_attachments_count += 1

                    # Step B: Import selected papers
                    for _, p_entry in chosen_papers:
                        meta = p_entry.get("metadata") or {}
                        orig_id = p_entry.get("orig_id")
                        match, _ = _match_manifest_paper(p_entry, by_uid, by_hash, by_doi, by_title_author)

                        if match and duplicate_policy == "skip":
                            if orig_id is not None:
                                id_map[int(orig_id)] = match["id"]
                            skipped_duplicates_count += 1
                            # Still attach to target collection if explicitly chosen
                            if collection_mode == "target_collection" and resolved_target_col_id:
                                cursor.execute(
                                    "INSERT OR IGNORE INTO paper_collections (paper_id, collection_id, added_at) VALUES (?, ?, CURRENT_TIMESTAMP)",
                                    (match["id"], resolved_target_col_id),
                                )
                            elif collection_mode == "keep_source":
                                for ocid in p_entry.get("collection_orig_ids") or []:
                                    ncid = col_map.get(int(ocid))
                                    if ncid:
                                        cursor.execute(
                                            "INSERT OR IGNORE INTO paper_collections (paper_id, collection_id, added_at) VALUES (?, ?, CURRENT_TIMESTAMP)",
                                            (match["id"], ncid),
                                        )
                            continue

                        if match and duplicate_policy == "merge":
                            target_pid = match["id"]
                            if orig_id is not None:
                                id_map[int(orig_id)] = target_pid
                            merged_duplicates_count += 1

                            merged_title = match.get("title") or meta.get("title") or ""
                            merged_subtitle = match.get("subtitle") or meta.get("subtitle") or ""
                            merged_authors = match.get("authors") or meta.get("authors") or ""
                            merged_year = match.get("year") or clean_year_value(meta.get("year"))
                            merged_month = match.get("month") or clean_month_value(meta.get("month"))
                            merged_journal = match.get("journal") or meta.get("journal") or ""
                            merged_vol = match.get("volume") or meta.get("volume") or ""
                            merged_issue = match.get("issue") or meta.get("issue") or ""
                            merged_ji = compute_journal_issue(merged_journal, merged_vol, merged_issue) if merged_journal else ""
                            merged_pages = match.get("pages") or meta.get("pages") or ""
                            merged_pub = match.get("publisher") or meta.get("publisher") or ""
                            merged_doc_type = match.get("doc_type") or meta.get("doc_type") or ""
                            merged_keywords = match.get("keywords") or meta.get("keywords") or ""
                            merged_abstract = match.get("abstract") or meta.get("abstract") or ""
                            merged_doi = match.get("doi") or meta.get("doi") or ""
                            merged_url = match.get("url") or meta.get("url") or ""
                            merged_issn = match.get("issn") or meta.get("issn") or ""
                            merged_isbn = match.get("isbn") or meta.get("isbn") or ""
                            merged_lang = match.get("language") or normalize_language(meta.get("language"))
                            merged_extra = _merge_extra_meta(match.get("extra_meta"), meta.get("extra_meta"))
                            merged_tags = _merge_comma_tags(match.get("tags"), meta.get("tags"))
                            merged_offset = match.get("page_offset") if match.get("page_offset") is not None else meta.get("page_offset")

                            is_starred = 1 if (match.get("is_starred") or meta.get("is_starred")) else 0
                            is_favorite = 1 if (match.get("is_favorite") or meta.get("is_favorite")) else 0
                            is_checked = 1 if (match.get("is_checked") or meta.get("is_checked")) else 0
                            is_circle = 1 if (match.get("is_circle") or meta.get("is_circle")) else 0
                            is_cross = 1 if (match.get("is_cross") or meta.get("is_cross")) else 0

                            cursor.execute("""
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
                                merged_title, merged_subtitle, merged_authors, merged_year, merged_month,
                                merged_journal, merged_vol, merged_issue, merged_ji,
                                merged_pages, merged_pub, merged_doc_type, merged_keywords, merged_abstract,
                                merged_doi, merged_url, merged_issn, merged_isbn, merged_lang,
                                merged_extra, merged_tags, merged_offset,
                                is_starred, is_favorite, is_checked, is_circle, is_cross,
                                target_pid,
                            ))

                            src_notes = str(meta.get("notes") or "").strip()
                            if src_notes:
                                pending_duplicate_source_notes.setdefault(target_pid, []).append((src_notes, source_lib_name))

                            # Copy paper attachments from ZIP
                            for att in p_entry.get("attachments") or []:
                                azp = str(att.get("zip_path") or "").strip()
                                if not azp or azp not in namelist or not is_safe_zip_member_path(azp):
                                    continue
                                stored_fn, orig_name, att_size, safe_ext = _validate_and_extract_attachment(
                                    zf, azp, att, copied_files_on_disk, att_limit_bytes, total_extract_budget
                                )
                                cursor.execute("""
                                    INSERT INTO paper_attachments (paper_id, filename, original_name, file_size, file_ext, created_at, updated_at)
                                    VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                                """, (target_pid, stored_fn, orig_name, att_size, safe_ext))
                                imported_attachments_count += 1

                            # Collection association
                            if collection_mode == "target_collection" and resolved_target_col_id:
                                cursor.execute(
                                    "INSERT OR IGNORE INTO paper_collections (paper_id, collection_id, added_at) VALUES (?, ?, CURRENT_TIMESTAMP)",
                                    (target_pid, resolved_target_col_id),
                                )
                            elif collection_mode == "keep_source":
                                for ocid in p_entry.get("collection_orig_ids") or []:
                                    ncid = col_map.get(int(ocid))
                                    if ncid:
                                        cursor.execute(
                                            "INSERT OR IGNORE INTO paper_collections (paper_id, collection_id, added_at) VALUES (?, ?, CURRENT_TIMESTAMP)",
                                            (target_pid, ncid),
                                        )
                            continue

                        # New Paper (or duplicate_policy == 'copy')
                        zp = str(p_entry.get("zip_pdf_path") or "").strip()
                        has_pdf = bool(zp and zp in namelist and is_safe_zip_member_path(zp))

                        raw_fn = Path(str(meta.get("filename") or (Path(zp).name if zp else f"imported_{uuid.uuid4().hex[:8]}.pdf"))).name
                        if not raw_fn.lower().endswith(".pdf"):
                            raw_fn = f"{raw_fn}.pdf"
                        target_fn = _resolve_unique_filename(raw_fn, existing_filenames, PAPERS_DIR)
                        existing_filenames.add(target_fn)
                        target_pdf_path = PAPERS_DIR / target_fn

                        is_missing = 1
                        file_size = int(meta.get("file_size") or 0)
                        mtime_ns = 0
                        page_count = int(meta.get("page_count") or 1)
                        file_hash = str(p_entry.get("file_hash") or meta.get("file_hash") or "").strip()
                        target_thumb_path = ""

                        if has_pdf:
                            file_size = _extract_zip_entry_to_file(
                                zf,
                                zp,
                                target_pdf_path,
                                max_entry_bytes=MAX_PDF_UPLOAD_BYTES,
                                total_budget=total_extract_budget,
                            )
                            copied_files_on_disk.append(target_pdf_path)
                            _validate_pdf_magic_file(target_pdf_path)
                            is_missing = 0
                            mtime_ns = target_pdf_path.stat().st_mtime_ns
                            # Always derive file_hash from the actual extracted PDF bytes (never trust manifest)
                            file_hash = _compute_file_sha256(target_pdf_path)

                            # Generate thumbnail & detect page_count
                            try:
                                import pymupdf as fitz
                                from backend.metadata_extractor import render_page_to_webp
                                with fitz.open(str(target_pdf_path), filetype="pdf") as doc:
                                    if len(doc) > 0:
                                        page_count = len(doc)
                                        THUMBNAILS_DIR.mkdir(parents=True, exist_ok=True)
                                        thumb_stem = file_hash if _SHA256_HEX_RE.fullmatch(file_hash) else uuid.uuid4().hex[:16]
                                        thumb_fn = _resolve_unique_filename(f"{thumb_stem}.webp", set(), THUMBNAILS_DIR)
                                        thumb_file = (THUMBNAILS_DIR / thumb_fn).resolve()
                                        if not thumb_file.is_relative_to(THUMBNAILS_DIR.resolve()):
                                            raise ValueError("허용되지 않는 썸네일 저장 경로입니다.")
                                        if render_page_to_webp(doc[0], thumb_file):
                                            copied_files_on_disk.append(thumb_file)
                                            target_thumb_path = thumb_fn
                            except Exception as thumb_err:
                                logger.debug("[PackageImporter] Thumbnail generation skipped for %s: %s", target_fn, thumb_err)
                        elif file_hash and not _SHA256_HEX_RE.fullmatch(file_hash.lower()):
                            # Reject non-SHA256 / path-like manifest file_hash values
                            file_hash = ""

                        incoming_uid = str(p_entry.get("uid") or "").strip()
                        if duplicate_policy == "copy" and match:
                            paper_uid = str(uuid.uuid4())
                        elif incoming_uid and incoming_uid not in by_uid:
                            paper_uid = incoming_uid
                        else:
                            paper_uid = str(uuid.uuid4())

                        j_val = str(meta.get("journal") or "")
                        v_val = str(meta.get("volume") or "")
                        i_val = str(meta.get("issue") or "")
                        ji_val = compute_journal_issue(j_val, v_val, i_val) if j_val else str(meta.get("journal_issue") or "")
                        extra_meta_str = meta.get("extra_meta")
                        if isinstance(extra_meta_str, dict):
                            extra_meta_str = json.dumps(extra_meta_str, ensure_ascii=False)
                        elif not isinstance(extra_meta_str, str) or not extra_meta_str.strip():
                            extra_meta_str = "{}"

                        paper_dict = {
                            "uid": paper_uid,
                            "filename": target_fn,
                            "filepath": f"papers/{target_fn}",
                            "file_size": file_size,
                            "file_mtime_ns": mtime_ns,
                            "page_count": page_count,
                            "file_hash": file_hash,
                            "is_missing": is_missing,
                            "is_deleted": 0,
                            "title": str(meta.get("title") or Path(target_fn).stem),
                            "subtitle": str(meta.get("subtitle") or ""),
                            "authors": str(meta.get("authors") or ""),
                            "year": clean_year_value(meta.get("year")),
                            "month": clean_month_value(meta.get("month")),
                            "journal": j_val,
                            "volume": v_val,
                            "issue": i_val,
                            "pages": str(meta.get("pages") or ""),
                            "publisher": str(meta.get("publisher") or ""),
                            "journal_issue": ji_val,
                            "doc_type": str(meta.get("doc_type") or ""),
                            "keywords": str(meta.get("keywords") or ""),
                            "abstract": str(meta.get("abstract") or ""),
                            "doi": str(meta.get("doi") or ""),
                            "url": str(meta.get("url") or ""),
                            "issn": str(meta.get("issn") or ""),
                            "isbn": str(meta.get("isbn") or ""),
                            "language": normalize_language(meta.get("language")),
                            "extra_meta": extra_meta_str,
                            "tags": str(meta.get("tags") or ""),
                            "thumbnail_path": target_thumb_path,
                            "notes": str(meta.get("notes") or ""),
                            "is_starred": 1 if meta.get("is_starred") else 0,
                            "is_favorite": 1 if meta.get("is_favorite") else 0,
                            "is_checked": 1 if meta.get("is_checked") else 0,
                            "is_circle": 1 if meta.get("is_circle") else 0,
                            "is_cross": 1 if meta.get("is_cross") else 0,
                            "is_hidden": 1 if meta.get("is_hidden") else 0,
                            "link_url": str(meta.get("link_url") or ""),
                            "google_doc_url": str(meta.get("google_doc_url") or ""),
                            "last_read_page": int(meta.get("last_read_page") or 1),
                            "last_read_at": str(meta.get("last_read_at") or ""),
                            "page_offset": int(meta["page_offset"]) if meta.get("page_offset") is not None else None,
                            "pdf_meta_status": str(meta.get("pdf_meta_status") or "none"),
                            "has_pdf_annotations": 1 if meta.get("has_pdf_annotations") else 0,
                            "text_fp_0": str(meta.get("text_fp_0") or ""),
                            "text_fp_1": str(meta.get("text_fp_1") or ""),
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

                        new_pid = cursor.lastrowid
                        if orig_id is not None:
                            id_map[int(orig_id)] = new_pid
                        new_imported_target_ids.add(new_pid)
                        new_papers_count += 1

                        cached_rec = dict(paper_dict)
                        cached_rec["id"] = new_pid
                        by_uid[paper_uid] = cached_rec
                        if file_hash:
                            by_hash[file_hash.lower()] = cached_rec
                        d_norm = _clean_doi(paper_dict["doi"])
                        if d_norm:
                            by_doi[d_norm] = cached_rec

                        # Extract paper attachments
                        for att in p_entry.get("attachments") or []:
                            azp = str(att.get("zip_path") or "").strip()
                            if not azp or azp not in namelist or not is_safe_zip_member_path(azp):
                                continue
                            stored_fn, orig_name, att_size, safe_ext = _validate_and_extract_attachment(
                                zf, azp, att, copied_files_on_disk, att_limit_bytes, total_extract_budget
                            )
                            cursor.execute("""
                                INSERT INTO paper_attachments (paper_id, filename, original_name, file_size, file_ext, created_at, updated_at)
                                VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                            """, (new_pid, stored_fn, orig_name, att_size, safe_ext))
                            imported_attachments_count += 1

                        # Collection placement
                        if collection_mode == "target_collection" and resolved_target_col_id:
                            cursor.execute(
                                "INSERT OR IGNORE INTO paper_collections (paper_id, collection_id, added_at) VALUES (?, ?, CURRENT_TIMESTAMP)",
                                (new_pid, resolved_target_col_id),
                            )
                        elif collection_mode == "keep_source":
                            for ocid in p_entry.get("collection_orig_ids") or []:
                                ncid = col_map.get(int(ocid))
                                if ncid:
                                    cursor.execute(
                                        "INSERT OR IGNORE INTO paper_collections (paper_id, collection_id, added_at) VALUES (?, ?, CURRENT_TIMESTAMP)",
                                        (new_pid, ncid),
                                    )

                    # Step C: Rewrite [[ID#page|text]] deep links in newly imported notes & collection notes
                    if new_imported_target_ids and id_map:
                        target_ids = list(new_imported_target_ids)
                        for i in range(0, len(target_ids), 500):
                            chunk = target_ids[i:i + 500]
                            ph = ",".join("?" for _ in chunk)
                            cursor.execute(f"SELECT id, notes FROM papers WHERE id IN ({ph})", tuple(chunk))
                            for row in cursor.fetchall():
                                pid_r, curr_n = row[0], row[1] or ""
                                if curr_n:
                                    rewritten = rewrite_memo_links(curr_n, id_map)
                                    if rewritten != curr_n:
                                        cursor.execute(
                                            "UPDATE papers SET notes = ?, rev = rev + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                                            (rewritten, pid_r),
                                        )
                                        rewritten_notes_count += 1

                    # Append merged duplicate notes after id_map is complete
                    for target_pid, src_entries in pending_duplicate_source_notes.items():
                        row_n = cursor.execute("SELECT notes FROM papers WHERE id = ?", (target_pid,)).fetchone()
                        curr_t = (row_n[0] or "").strip() if row_n else ""
                        updated_t = curr_t
                        for raw_src_note, src_label in src_entries:
                            rewritten_src = rewrite_memo_links(raw_src_note, id_map) if id_map else raw_src_note
                            if rewritten_src != raw_src_note:
                                rewritten_notes_count += 1
                            if not updated_t:
                                updated_t = rewritten_src
                            elif rewritten_src == updated_t or rewritten_src in updated_t:
                                continue
                            else:
                                updated_t = f"{updated_t}\n\n---\n[가져온 메모 - {src_label}]\n{rewritten_src}"
                        if updated_t != curr_t:
                            cursor.execute(
                                "UPDATE papers SET notes = ?, rev = rev + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                                (updated_t, target_pid),
                            )

                    # Rewrite collection notes links as well
                    if col_map and id_map:
                        for new_cid in col_map.values():
                            row_cn = cursor.execute("SELECT notes FROM collections WHERE id = ?", (new_cid,)).fetchone()
                            curr_cn = (row_cn[0] or "") if row_cn else ""
                            if curr_cn:
                                rewritten_cn = rewrite_memo_links(curr_cn, id_map)
                                if rewritten_cn != curr_cn:
                                    cursor.execute("UPDATE collections SET notes = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", (rewritten_cn, new_cid))
                                    rewritten_notes_count += 1

                    # Rebuild FTS5 index
                    try:
                        cursor.execute("INSERT INTO papers_fts(papers_fts) VALUES('rebuild');")
                    except Exception as fts_err:
                        logger.debug("[PackageImporter] FTS5 rebuild skipped: %s", fts_err)

        except Exception:
            for fpath in reversed(copied_files_on_disk):
                try:
                    if fpath.exists():
                        fpath.unlink()
                except Exception as rm_err:
                    logger.debug("[PackageImporter] Rollback file cleanup failed (%s): %s", fpath, rm_err)
            raise

    # Success: clean up staged temp file and notify fulltext indexer
    discard_staged_package(token)
    try:
        from backend.services.fulltext_indexer import notify_fulltext_changed
        notify_fulltext_changed()
    except Exception as idx_err:
        logger.debug("[PackageImporter] Fulltext notify skipped: %s", idx_err)

    return {
        "status": "success",
        "new_imported_papers": new_papers_count,
        "merged_duplicate_papers": merged_duplicates_count,
        "skipped_duplicate_papers": skipped_duplicates_count,
        "imported_collections": imported_collections_count,
        "imported_attachments": imported_attachments_count,
        "rewritten_notes_count": rewritten_notes_count,
        "backup_created": backup_filename,
    }
