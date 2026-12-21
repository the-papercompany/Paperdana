import logging
logger = logging.getLogger("paperdana.routers.papers")
import os
import sys
import io
import re
import csv
import json
import time
import shutil
import zipfile
import tempfile
import urllib.request
import hashlib
import uuid
import html as html_lib
from pathlib import Path
from datetime import datetime
from urllib.parse import quote, unquote
from typing import Optional, Dict, Any, List, Tuple
from contextlib import closing

from fastapi import APIRouter, HTTPException, Query, Request, UploadFile, File, Form
from fastapi.responses import JSONResponse, FileResponse, Response, StreamingResponse
from starlette.concurrency import run_in_threadpool
from starlette.background import BackgroundTask
from pydantic import BaseModel

from backend.version import __version__
from backend.config import (
    APP_DIR, DATA_DIR, PAPERS_DIR, ATTACHMENTS_DIR,
    DB_BACKUPS_DIR, THUMBNAILS_DIR, LIBRARY_ROOT, STATIC_DIR,
    resolve_library_path,
    is_library_setup_completed,
    LIBRARY_WRITE_LOCK
)
from backend.database import (
    get_connection, list_papers, get_paper_by_id, get_paper_thumbnail_path, peek_paper_thumbnail_path,
    get_paper_pdf_view_meta, peek_paper_pdf_view_meta,
    get_paper_by_filename, update_paper_metadata, update_reading_progress,
    normalize_external_url,
    delete_paper_record, soft_delete_paper, permanent_delete_paper,
    restore_deleted_paper, restore_all_trash_papers, empty_trash, get_deleted_papers,
    update_paper_file_replacement, update_paper_pdf_file_meta,
    save_attachment, get_attachment_by_paper_id, delete_attachment_by_paper_id,
    get_attachments_by_paper_id, get_attachment_by_id, delete_attachment_by_id,
    get_hidden_paper_count, set_paper_hidden, toggle_paper_hidden,
    atomic_toggle_paper_marker,
    bulk_soft_delete_papers, bulk_clean_missing_papers, bulk_update_markers,
    get_duplicate_hash_groups, get_papers_aggregate_stats, get_paper_by_hash, get_all_settings,
    get_collection_by_id, add_paper_to_collection, get_collections_with_counts,
    get_uncategorized_paper_count, is_library_read_only,
    _is_pdf_referenced_by_other_paper
)
from backend.journal_normalizer import normalize_volume_issue, format_journal_cite, clean_month_value
from backend.services.book_service import fetch_book_metadata, clean_isbn, format_isbn_display
from backend.excel_exporter import export_single_row_xlsx
from backend.package_exporter import map_paper_to_row, stream_file_in_chunks
from backend.citation_engine import render_citation_template, DEFAULT_CITATION_PRESETS, SAMPLE_PAPERS, SAMPLE_PAPER_DATA
from backend.filename_engine import render_filename_template, DEFAULT_FILENAME_PRESETS, sanitize_filename
from backend.scanner import (
    scan_papers_directory, calculate_file_hash, check_papers_directory_changed
)
from backend.metadata_extractor import (
    compute_fast_file_hash, parse_pdf, render_page_to_webp
)
from backend.package_exporter import package_paper_into_zip, get_paper_stem_safe
from backend.filename_engine import sanitize_attachment_filename
from backend.config import to_relative_posix, utc_db_timestamp
from backend.notes_exporter import convert_and_export_notes, sanitize_filename_part
from backend.services.fulltext_indexer import notify_fulltext_changed
from backend.services.fulltext_service import execute_paper_search
from backend.schemas import (
    RenameRequest, MetadataUpdateRequest, WebLinkUpdateRequest,
    WebLinkItemRequest, TagsUpdateRequest, GoogleDocUpdateRequest,
    MetadataLookupRequest, MarkerToggleRequest, PaperHiddenToggleRequest,
    NotesUpdateRequest, ConvertNotesAttachmentRequest, BulkPaperIdsRequest,
    BulkEditMetadataRequest, BulkRenameItem, BulkRenameRequest,
    BulkMarkersRequest, ResolveDuplicatesRequest, ReadingProgressRequest
)
from backend.routers.common import (
    verify_local_or_valid_token,
    is_local_same_pc, is_remote_client, DANGEROUS_ATTACHMENT_EXTS,
    _build_inline_attachment_headers, _is_attachment_file_referenced_elsewhere,
    _get_active_export_templates, MAX_PDF_UPLOAD_BYTES,
    get_attachment_block_limit_bytes, stream_upload_with_limit,
    resolve_paper_pdf_path_or_404, resolve_safe_attachment_path, open_path_in_os
)

router = APIRouter(tags=["Papers & Citations"])

def _map_paper_to_row(paper: Dict[str, Any]) -> Tuple[List[str], List[Any]]:
    return map_paper_to_row(paper)

from backend.services.doi_service import resolve_doi_metadata as fetch_crossref_metadata



import threading
import zlib
_PAPERS_LIST_CACHE_LOCK = threading.Lock()
_PAPERS_LIST_CACHES: Dict[str, Tuple[Tuple[Any, ...], Dict[Tuple[Any, ...], Tuple[str, bytes, bytes]]]] = {}
_PAPERS_LIST_CACHE_MAX = 32
_PAPERS_LIST_MAX_LIBRARIES = 16


def _gzip_bytes_fast(raw: bytes) -> bytes:
    comp = zlib.compressobj(1, zlib.DEFLATED, 16 + zlib.MAX_WBITS)
    return comp.compress(raw) + comp.flush()


def _build_cached_papers_response(request: Optional[Request], etag: str, payload_bytes: bytes, gz_bytes: bytes) -> Response:
    inm = (request.headers.get("if-none-match") or "").strip() if request else ""
    if inm and (inm == etag or inm.strip('"') == etag.strip('"')):
        return Response(
            status_code=304,
            headers={"ETag": etag, "Cache-Control": "no-cache", "Vary": "Accept-Encoding, X-Paperdana-Library-Id"},
        )
    ae = (request.headers.get("accept-encoding") or "").lower() if request else ""
    if "gzip" in ae and len(payload_bytes) >= 1024 and gz_bytes:
        return Response(
            content=gz_bytes,
            media_type="application/json",
            headers={
                "ETag": etag,
                "Cache-Control": "no-cache",
                "Content-Encoding": "gzip",
                "Vary": "Accept-Encoding, X-Paperdana-Library-Id",
            },
        )
    return Response(
        content=payload_bytes,
        media_type="application/json",
        headers={"ETag": etag, "Cache-Control": "no-cache", "Vary": "Accept-Encoding, X-Paperdana-Library-Id"},
    )


def _fulltext_index_stat_key(clean_search: Optional[str], clean_scope: str) -> Tuple[Any, ...]:
    from backend.services.fulltext_indexer import is_fulltext_enabled
    ft_enabled = is_fulltext_enabled()
    if not clean_search or not ft_enabled:
        return (ft_enabled, 0, 0)
    try:
        from backend.config import get_or_create_library_id
        from backend.db.fulltext_repo import get_fulltext_index_path
        lib_id = get_or_create_library_id()
        if lib_id:
            ft_path = get_fulltext_index_path(lib_id)
            st = os.stat(str(ft_path))
            return (ft_enabled, int(st.st_mtime_ns), int(st.st_size))
    except OSError as exc:
        logger.debug("[PapersCache] fulltext index stat skipped: %s", exc)
    except Exception as exc:
        logger.debug("[PapersCache] fulltext index check skipped: %s", exc)
    return (ft_enabled, 0, 0)


def _peek_papers_list_cache(db_epoch: Tuple[Any, ...], query_key: Tuple[Any, ...]) -> Optional[Tuple[str, bytes, bytes]]:
    if db_epoch[2] <= 0:
        return None
    db_key = str(db_epoch[0])
    with _PAPERS_LIST_CACHE_LOCK:
        entry = _PAPERS_LIST_CACHES.get(db_key)
        if entry is None or entry[0] != db_epoch:
            if len(_PAPERS_LIST_CACHES) >= _PAPERS_LIST_MAX_LIBRARIES and db_key not in _PAPERS_LIST_CACHES:
                _PAPERS_LIST_CACHES.pop(next(iter(_PAPERS_LIST_CACHES)), None)
            _PAPERS_LIST_CACHES[db_key] = (db_epoch, {})
            return None
        return entry[1].get(query_key)


def _store_papers_list_cache(db_epoch: Tuple[Any, ...], query_key: Tuple[Any, ...], val: Tuple[str, bytes, bytes]) -> None:
    if db_epoch[2] <= 0:
        return
    db_key = str(db_epoch[0])
    with _PAPERS_LIST_CACHE_LOCK:
        entry = _PAPERS_LIST_CACHES.get(db_key)
        if entry is None or entry[0] != db_epoch:
            if len(_PAPERS_LIST_CACHES) >= _PAPERS_LIST_MAX_LIBRARIES and db_key not in _PAPERS_LIST_CACHES:
                _PAPERS_LIST_CACHES.pop(next(iter(_PAPERS_LIST_CACHES)), None)
            _PAPERS_LIST_CACHES[db_key] = (db_epoch, {query_key: val})
            return
        bucket = entry[1]
        if len(bucket) >= _PAPERS_LIST_CACHE_MAX:
            bucket.clear()
        bucket[query_key] = val


@router.get("/api/papers")
async def get_papers(
    request: Request,
    search: Optional[str] = Query(None, description="Search term for title, author, year, tag, notes"),
    sort: str = Query("newest", description="Sort by: newest, oldest, title, year_desc, year_asc"),
    marker: Optional[str] = Query(None, description="Single marker filter"),
    markers: Optional[str] = Query(None, description="Comma-separated markers (e.g. star,memo)"),
    marker_mode: str = Query("and", description="Marker combine mode: and or or"),
    collection_id: Optional[int] = Query(None, description="Filter by collection ID"),
    uncategorized: bool = Query(False, description="Filter papers without any collection"),
    include_subcollections: bool = Query(True, description="Include papers from descendant subcollections"),
    include_missing: bool = Query(True, description="Include papers marked as missing"),
    only_hidden: bool = Query(False, description="Filter only hidden papers"),
    include_hidden: bool = Query(False, description="Include hidden papers"),
    only_deleted: bool = Query(False, description="Filter only deleted papers in trash"),
    only_recent_read: bool = Query(False, description="Filter only papers with reading history"),
    recent_read_days: Optional[int] = Query(None, description="Max age in days for only_recent_read (0=all)"),
    summary: bool = Query(False, description="Lightweight projection omitting giant abstract/extra_meta"),
    limit: Optional[int] = Query(None, description="Max papers to return"),
    offset: Optional[int] = Query(None, description="Offset for pagination"),
    search_scope: str = Query("meta", description="Search scope: meta (서지만) | all (본문도: 서지+본문+주석)")
):
    clean_search = search if isinstance(search, str) else None
    clean_sort = sort if isinstance(sort, str) else "newest"
    clean_marker = marker if isinstance(marker, str) else None
    clean_markers = markers if isinstance(markers, str) else None
    clean_mode = marker_mode if isinstance(marker_mode, str) else "and"
    clean_scope = search_scope if isinstance(search_scope, str) else "meta"

    from backend.config import DB_PATH
    from backend.db.connection import get_db_cache_epoch
    db_epoch = get_db_cache_epoch(DB_PATH)
    effective_recent_days: Optional[int] = None
    if only_recent_read:
        if recent_read_days is not None:
            effective_recent_days = recent_read_days if recent_read_days in (0, 1, 7, 30) else max(0, int(recent_read_days))
        else:
            def _load_recent_days_setting() -> int:
                try:
                    from backend.database import get_all_settings
                    cfg_days = int(get_all_settings().get("recent_read_days", 7))
                    return cfg_days if cfg_days in (0, 1, 7, 30) else 7
                except Exception:
                    return 7
            effective_recent_days = await run_in_threadpool(_load_recent_days_setting)
    ft_key = _fulltext_index_stat_key(clean_search, clean_scope)
    query_key = (
        ft_key,
        clean_search, clean_sort, clean_marker, clean_markers, clean_mode,
        collection_id, uncategorized, include_subcollections, include_missing,
        only_hidden, include_hidden, only_deleted, only_recent_read, effective_recent_days, summary, limit, offset, clean_scope,
    )

    cached = _peek_papers_list_cache(db_epoch, query_key)
    if cached is not None:
        etag, payload_bytes, gz_bytes = cached
        return _build_cached_papers_response(request, etag, payload_bytes, gz_bytes)

    def _compute_papers_payload():
        result = execute_paper_search(
            clean_search,
            search_scope=clean_scope,
            sort_by=clean_sort,
            marker=clean_marker,
            markers=clean_markers,
            marker_mode=clean_mode,
            collection_id=collection_id,
            uncategorized=uncategorized,
            include_subcollections=include_subcollections,
            include_missing=include_missing,
            only_hidden=only_hidden,
            include_hidden=include_hidden,
            only_deleted=only_deleted,
            only_recent_read=only_recent_read,
            recent_read_days=effective_recent_days,
            summary=summary,
            limit=limit,
            offset=offset
        )
        papers = result["papers"]
        payload_dict = {
            "count": len(papers),
            "papers": papers,
            "search": {
                "scope": result["scope"],
                "fulltext_ready": result["fulltext_ready"],
                "has_scope_prefix": result["has_scope_prefix"],
                "fulltext_papers": sum(1 for p in papers if p.get("search_hits")),
                "memo_terms": result.get("memo_terms", []),
            }
        }
        p_bytes = json.dumps(payload_dict, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        etag_hasher = hashlib.sha256()
        etag_hasher.update(str(db_epoch[0]).encode("utf-8"))
        etag_hasher.update(b"\x00")
        etag_hasher.update(p_bytes)
        et = f'W/"{etag_hasher.hexdigest()[:16]}"'
        gz = _gzip_bytes_fast(p_bytes) if len(p_bytes) >= 1024 else b""
        return et, p_bytes, gz

    etag, payload_bytes, gz_bytes = await run_in_threadpool(_compute_papers_payload)
    _store_papers_list_cache(db_epoch, query_key, (etag, payload_bytes, gz_bytes))
    return _build_cached_papers_response(request, etag, payload_bytes, gz_bytes)

@router.post("/api/papers/bulk/trash")
def bulk_trash_papers_endpoint(req: BulkPaperIdsRequest):
    """Moves multiple papers to trash (soft delete)."""
    count = bulk_soft_delete_papers(req.paper_ids)
    return {
        "status": "success",
        "message": f"{count}편의 논문이 휴지통으로 이동되었습니다.",
        "count": count
    }

@router.post("/api/papers/bulk/clean-missing")
def bulk_clean_missing_endpoint(req: BulkPaperIdsRequest):
    """Soft deletes papers that are marked as missing."""
    count = bulk_clean_missing_papers(req.paper_ids)
    return {
        "status": "success",
        "message": f"누락된 논문 {count}편이 서가에서 정리(휴지통 이동)되었습니다.",
        "count": count
    }

@router.patch("/api/papers/bulk/markers")
def bulk_markers_endpoint(req: BulkMarkersRequest):
    """Updates markers in bulk for selected papers."""
    target_val = 1 if req.value is None else req.value
    count = bulk_update_markers(req.paper_ids, req.marker, target_val)
    return {
        "status": "success",
        "message": f"{count}편의 논문 마커가 일괄 변경되었습니다.",
        "count": count
    }

@router.patch("/api/papers/{paper_id}/markers")
def toggle_paper_marker(paper_id: int, req: MarkerToggleRequest):
    marker_map = {
        "star": "is_starred",
        "favorite": "is_favorite",
        "heart": "is_favorite",
        "check": "is_checked",
        "circle": "is_circle",
        "cross": "is_cross",
        "x": "is_cross"
    }
    col = marker_map.get(req.marker.lower().strip())
    if not col:
        raise HTTPException(status_code=400, detail="Invalid marker name")

    new_val = atomic_toggle_paper_marker(paper_id, col, explicit_value=req.value)
    if new_val is None:
        raise HTTPException(status_code=404, detail="Paper not found")

    updated = get_paper_by_id(paper_id)
    return {
        "id": paper_id,
        "marker": req.marker,
        "col": col,
        "value": new_val,
        "is_starred": updated.get("is_starred", 0),
        "is_favorite": updated.get("is_favorite", 0),
        "is_checked": updated.get("is_checked", 0),
        "is_circle": updated.get("is_circle", 0),
        "is_cross": updated.get("is_cross", 0)
    }

@router.patch("/api/papers/{paper_id}/notes")
def update_paper_notes(paper_id: int, req: NotesUpdateRequest):
    """메모 저장 + 낙관적 동시성 제어(OCC).

    DAT-02 (261107 감사): 클라이언트는 메모를 불러온 시점의 정수 리비전(base_rev)을 보낸다.
    - 서버의 rev 가 같으면 저장하고 rev 를 1 올린다(원자적 UPDATE ... WHERE rev = ?).
    - 다르면 409 를 돌려주되, 서버 메모가 요청 메모와 '같은 내용'이면 충돌이 아니므로 성공으로 처리한다.
    - rev 는 메모가 바뀔 때만 오른다. 마커·태그·서지 수정은 rev 를 바꾸지 않으므로 거짓 충돌이 없다.
    - v0.9.72 에서 구버전 문자열 시각 비교(base_updated_at) 분기를 완전히 제거하고 base_rev 단일 규약으로 고정했다.
    """
    paper = get_paper_by_id(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="Paper not found")

    def _conflict(curr: Dict[str, Any]) -> HTTPException:
        return HTTPException(
            status_code=409,
            detail={
                "error_code": "CONCURRENT_MODIFICATION",
                "message": "다른 기기에서 메모가 이미 수정되었습니다.",
                "server_notes": curr.get("notes") or "",
                "server_updated_at": str(curr.get("updated_at") or ""),
                "server_rev": int(curr.get("rev") or 0),
                "client_notes": req.notes
            }
        )

    from backend.db.connection import db_session
    with db_session() as conn:
        cursor = conn.cursor()
        if not req.force and req.base_rev is not None:
            cursor.execute(
                "UPDATE papers SET notes = ?, rev = rev + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND rev = ?",
                (req.notes, paper_id, req.base_rev)
            )
            if cursor.rowcount == 0:
                cursor.execute("SELECT notes, updated_at, rev FROM papers WHERE id = ?", (paper_id,))
                row = cursor.fetchone()
                current = dict(row) if row else {}
                if (current.get("notes") or "") != req.notes:
                    raise _conflict(current)
                # 서버 메모가 이미 같은 내용이면 충돌이 아니다(다른 창에서 같은 내용을 먼저 저장한 경우 등).
        else:
            cursor.execute(
                "UPDATE papers SET notes = ?, rev = rev + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (req.notes, paper_id)
            )

    fresh = get_paper_by_id(paper_id)
    return {
        "id": paper_id,
        "notes": req.notes,
        "has_notes": bool(req.notes and req.notes.strip()),
        "updated_at": fresh.get("updated_at") if fresh else None,
        "rev": int(fresh.get("rev") or 0) if fresh else 0
    }


class PageOffsetRequest(BaseModel):
    page_offset: Optional[int] = None

@router.patch("/api/papers/{paper_id}/page-offset")
def update_page_offset_route(paper_id: int, req: PageOffsetRequest):
    paper = get_paper_by_id(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="논문을 찾을 수 없습니다.")
    update_paper_metadata(paper_id, {"page_offset": req.page_offset})
    return {"id": paper_id, "page_offset": req.page_offset}

@router.patch("/api/papers/{paper_id}/reading-progress")
def update_reading_progress_route(paper_id: int, req: ReadingProgressRequest):
    paper = get_paper_by_id(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="논문을 찾을 수 없습니다.")

    page = max(1, req.page)
    now_str = utc_db_timestamp()  # DAT-03: DB 시각 UTC 통일
    update_reading_progress(paper_id, page, now_str)
    return {"id": paper_id, "last_read_page": page, "last_read_at": now_str}

@router.post("/api/papers/{paper_id}/notes/convert-attachment")
def convert_notes_to_attachment(paper_id: int, req: ConvertNotesAttachmentRequest):
    paper = get_paper_by_id(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="논문을 찾을 수 없습니다.")

    notes_text = (paper.get("notes") or "").strip()
    if not notes_text:
        raise HTTPException(status_code=400, detail="변환할 간단 메모 내용이 없습니다.")

    format_type = req.format.lower().strip()
    if format_type not in ("txt", "md", "docx", "hwpx", "hwp"):
        raise HTTPException(status_code=400, detail=f"지원하지 않는 포맷입니다: {req.format}")

    annotations = None
    if req.include_annotations and paper.get("has_pdf_annotations"):
        # 주석 모음은 색인에 의존하지 않는다: 색인이 낡았거나 꺼져 있으면 PDF 에서 직접 읽는다
        from backend.services.fulltext_service import list_paper_annotations
        try:
            annotations = list_paper_annotations(paper).get("annotations") or None
        except Exception as e:
            logger.warning(f"annotation collection for notes export failed (paper #{paper_id}): {e}")
    try:
        export_filename, file_bytes = convert_and_export_notes(paper, notes_text, format_type, annotations=annotations)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"문서 변환 중 오류가 발생했습니다: {str(e)}")

    ATTACHMENTS_DIR.mkdir(parents=True, exist_ok=True)
    timestamp = int(datetime.now().timestamp() * 1000)
    path_obj = Path(export_filename)
    stem = path_obj.stem
    ext = path_obj.suffix.lower()

    stored_filename = f"p{paper_id}_{timestamp}_{sanitize_filename_part(stem)}{ext}"
    target_path = ATTACHMENTS_DIR / stored_filename

    with open(target_path, "wb") as f:
        f.write(file_bytes)

    file_size = len(file_bytes)
    att = save_attachment(
        paper_id=paper_id,
        filename=stored_filename,
        original_name=export_filename,
        file_size=file_size,
        file_ext=ext.lstrip(".")
    )

    cleared = False
    if req.clear_notes:
        update_paper_metadata(paper_id, {"notes": ""})
        cleared = True

    all_atts = get_attachments_by_paper_id(paper_id)
    return {
        "status": "success",
        "message": f"메모를 {format_type.upper()} 연결 문서로 변환 저장 완료",
        "filename": export_filename,
        "format": format_type,
        "attachment": att,
        "attachments": all_atts,
        "clear_notes": cleared
    }

@router.get("/api/papers/{paper_id}/web-links")
def get_paper_web_links(paper_id: int):
    paper = get_paper_by_id(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="Paper not found")
    extra_meta = {}
    if paper.get("extra_meta"):
        try:
            extra_meta = json.loads(paper["extra_meta"]) if isinstance(paper["extra_meta"], str) else (paper["extra_meta"] or {})
        except Exception:
            extra_meta = {}
    links = extra_meta.get("web_links") or []
    if not links:
        single = (paper.get("link_url") or paper.get("google_doc_url") or "").strip()
        if single:
            links = [{"id": 1, "url": single, "title": "외부 웹 링크"}]
    return {"links": links}

@router.post("/api/papers/{paper_id}/web-links")
def add_paper_web_link(paper_id: int, req: WebLinkItemRequest):
    raw_url = (req.url or "").strip()
    if not raw_url:
        raise HTTPException(status_code=400, detail="URL cannot be empty")
    try:
        url = normalize_external_url(raw_url, reject_invalid=True)
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))
    if not url:
        raise HTTPException(status_code=400, detail="URL cannot be empty")

    # DAT-07: extra_meta["web_links"] 읽기-수정-쓰기 전 구간을 LIBRARY_WRITE_LOCK 아래 직렬화
    with LIBRARY_WRITE_LOCK:
        paper = get_paper_by_id(paper_id)
        if not paper:
            raise HTTPException(status_code=404, detail="Paper not found")

        extra_meta = {}
        if paper.get("extra_meta"):
            try:
                extra_meta = json.loads(paper["extra_meta"]) if isinstance(paper["extra_meta"], str) else (paper["extra_meta"] or {})
            except Exception:
                extra_meta = {}
        links = extra_meta.get("web_links") or []
        if not links and (paper.get("link_url") or paper.get("google_doc_url")):
            single = normalize_external_url(paper.get("link_url") or paper.get("google_doc_url") or "")
            if single:
                links.append({"id": 1, "url": single, "title": "외부 웹 링크"})

        next_id = max([l.get("id", 0) for l in links], default=0) + 1
        new_item = {
            "id": next_id,
            "url": url,
            "title": (req.title or "").strip() or "외부 웹 링크"
        }
        links.append(new_item)
        extra_meta["web_links"] = links

        update_paper_metadata(paper_id, {
            "extra_meta": json.dumps(extra_meta, ensure_ascii=False),
            "link_url": links[0]["url"] if links else "",
            "google_doc_url": links[0]["url"] if links else ""
        })
        updated = get_paper_by_id(paper_id)
    return {"status": "success", "links": links, "paper": updated}

@router.put("/api/papers/{paper_id}/web-links/{link_id}")
def edit_paper_web_link(paper_id: int, link_id: int, req: WebLinkItemRequest):
    normalized_new_url: Optional[str] = None
    if req.url is not None:
        raw_u = req.url.strip()
        if raw_u:
            try:
                normalized_new_url = normalize_external_url(raw_u, reject_invalid=True)
            except ValueError as ve:
                raise HTTPException(status_code=400, detail=str(ve))
        else:
            normalized_new_url = ""

    with LIBRARY_WRITE_LOCK:
        paper = get_paper_by_id(paper_id)
        if not paper:
            raise HTTPException(status_code=404, detail="Paper not found")
        extra_meta = {}
        if paper.get("extra_meta"):
            try:
                extra_meta = json.loads(paper["extra_meta"]) if isinstance(paper["extra_meta"], str) else (paper["extra_meta"] or {})
            except Exception:
                extra_meta = {}
        links = extra_meta.get("web_links") or []
        found = False
        for l in links:
            if l.get("id") == link_id:
                if normalized_new_url is not None:
                    l["url"] = normalized_new_url
                if req.title is not None:
                    l["title"] = req.title.strip()
                found = True
                break
        if not found:
            raise HTTPException(status_code=404, detail="Web link not found")

        extra_meta["web_links"] = links
        update_paper_metadata(paper_id, {
            "extra_meta": json.dumps(extra_meta, ensure_ascii=False),
            "link_url": links[0]["url"] if links else "",
            "google_doc_url": links[0]["url"] if links else ""
        })
        updated = get_paper_by_id(paper_id)
    return {"status": "success", "links": links, "paper": updated}

@router.delete("/api/papers/{paper_id}/web-links/{link_id}")
def delete_paper_web_link(paper_id: int, link_id: int):
    with LIBRARY_WRITE_LOCK:
        paper = get_paper_by_id(paper_id)
        if not paper:
            raise HTTPException(status_code=404, detail="Paper not found")
        extra_meta = {}
        if paper.get("extra_meta"):
            try:
                extra_meta = json.loads(paper["extra_meta"]) if isinstance(paper["extra_meta"], str) else (paper["extra_meta"] or {})
            except Exception:
                extra_meta = {}
        links = [l for l in (extra_meta.get("web_links") or []) if l.get("id") != link_id]
        extra_meta["web_links"] = links

        first_url = links[0]["url"] if links else ""
        update_paper_metadata(paper_id, {
            "extra_meta": json.dumps(extra_meta, ensure_ascii=False),
            "link_url": first_url,
            "google_doc_url": first_url
        })
        updated = get_paper_by_id(paper_id)
    return {"status": "success", "links": links, "paper": updated}

@router.put("/api/papers/{paper_id}/link-url")
def update_paper_link_url(paper_id: int, req: WebLinkUpdateRequest):
    raw_url = (req.link_url or "").strip()
    try:
        url = normalize_external_url(raw_url, reject_invalid=True) if raw_url else ""
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))
    title = (req.title or "").strip() or "외부 웹 링크"

    with LIBRARY_WRITE_LOCK:
        paper = get_paper_by_id(paper_id)
        if not paper:
            raise HTTPException(status_code=404, detail="Paper not found")

        extra_meta = {}
        if paper.get("extra_meta"):
            try:
                extra_meta = json.loads(paper["extra_meta"]) if isinstance(paper["extra_meta"], str) else (paper["extra_meta"] or {})
            except Exception:
                extra_meta = {}
        if url:
            extra_meta["web_links"] = [{"id": 1, "url": url, "title": title}]
        else:
            extra_meta["web_links"] = []

        update_paper_metadata(paper_id, {
            "link_url": url,
            "google_doc_url": url,
            "extra_meta": json.dumps(extra_meta, ensure_ascii=False)
        })
        updated = get_paper_by_id(paper_id)
    return {
        "status": "success",
        "id": paper_id,
        "link_url": url,
        "has_attachment": updated.get("has_attachment", False),
        "attachment_name": updated.get("attachment_name", ""),
        "paper": updated
    }

@router.put("/api/papers/{paper_id}/google-docs")
def update_paper_google_docs(paper_id: int, req: GoogleDocUpdateRequest):
    raw_url = (req.google_doc_url or "").strip()
    try:
        url = normalize_external_url(raw_url, reject_invalid=True) if raw_url else ""
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))
    with LIBRARY_WRITE_LOCK:
        paper = get_paper_by_id(paper_id)
        if not paper:
            raise HTTPException(status_code=404, detail="Paper not found")
        update_paper_metadata(paper_id, {"link_url": url, "google_doc_url": url})
        updated = get_paper_by_id(paper_id)
    return {
        "status": "success",
        "id": paper_id,
        "link_url": url,
        "google_doc_url": url,
        "has_attachment": updated.get("has_attachment", False),
        "attachment_name": updated.get("attachment_name", ""),
        "paper": updated
    }

@router.put("/api/papers/{paper_id}/tags")
def update_paper_tags(paper_id: int, req: TagsUpdateRequest):
    paper = get_paper_by_id(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="Paper not found")
        
    tags_str = (req.tags or "").strip()
    update_paper_metadata(paper_id, {"tags": tags_str})
    updated = get_paper_by_id(paper_id)
    return {
        "status": "success",
        "id": paper_id,
        "tags": tags_str,
        "paper": updated
    }

@router.patch("/api/papers/{paper_id}/hidden")
def update_paper_hidden_status(paper_id: int, req: Optional[PaperHiddenToggleRequest] = None):
    paper = get_paper_by_id(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="Paper not found")
        
    try:
        if req and req.is_hidden is not None:
            set_paper_hidden(paper_id, req.is_hidden)
            new_val = bool(req.is_hidden)
        else:
            new_val = toggle_paper_hidden(paper_id)
            
        return {
            "status": "success",
            "paper_id": paper_id,
            "is_hidden": new_val
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@router.get("/api/papers/hidden-count")
def api_get_hidden_papers_count():
    return {
        "hidden_count": get_hidden_paper_count()
    }

@router.get("/api/papers/trash")
def get_trash_papers_endpoint():
    """Returns all soft-deleted papers currently in trash."""
    papers = get_deleted_papers()
    return {
        "count": len(papers),
        "papers": papers
    }

@router.delete("/api/papers/trash/empty")
def empty_trash_endpoint(request: Request):
    # Level 3: Protect permanent deletion of trash against unauthenticated remote calls (SEC-01)
    verify_local_or_valid_token(request)
    """Permanently deletes all papers in trash from DB and disk."""
    count = empty_trash()
    notify_fulltext_changed()  # 색인 고아 행 정리 신호 (261108 PDF 인덱싱 계획)
    return {
        "status": "success",
        "message": f"{count}개의 논문이 DB에서 영구 삭제되었습니다.",
        "count": count
    }

@router.post("/api/papers/trash/restore-all")
def restore_all_trash_endpoint():
    """Restores all soft-deleted papers from trash back to library."""
    count = restore_all_trash_papers()
    return {
        "status": "success",
        "message": f"{count}개의 논문이 서가로 복구되었습니다.",
        "count": count
    }

@router.get("/api/papers/{paper_id}")
def get_paper(paper_id: int):
    paper = get_paper_by_id(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="Paper not found")
    return paper

def _unlink_thumbnail_if_unreferenced(thumb_name: str, exclude_paper_id: int) -> bool:
    """DAT-06 (261107): 다른 논문(id != exclude_paper_id)이 참조하지 않는 썸네일 파일만 안전하게 삭제한다."""
    from backend.database import unlink_thumbnail_if_unreferenced
    return unlink_thumbnail_if_unreferenced(thumb_name, exclude_paper_id=exclude_paper_id)


@router.get("/api/papers/{paper_id}/thumbnail")
async def get_thumbnail(paper_id: int):
    cached = peek_paper_thumbnail_path(paper_id)
    if cached is not None:
        exists, thumb_name = cached
    else:
        exists, thumb_name = await run_in_threadpool(get_paper_thumbnail_path, paper_id)
    if not exists:
        raise HTTPException(status_code=404, detail="Paper not found")
    if thumb_name:
        safe_name = Path(str(thumb_name)).name
        thumb_dir_resolved = THUMBNAILS_DIR.resolve()
        thumb_file = (THUMBNAILS_DIR / safe_name).resolve()
        if safe_name and thumb_file.is_relative_to(thumb_dir_resolved):
            # 확장자 전환 과도기 보조 매칭 (.png -> .webp 또는 .webp -> .png)
            if not thumb_file.exists():
                candidate = thumb_file.with_suffix(".webp") if thumb_file.suffix.lower() != ".webp" else thumb_file.with_suffix(".png")
                if candidate.resolve().is_relative_to(thumb_dir_resolved) and candidate.exists():
                    thumb_file = candidate

            if thumb_file.exists() and thumb_file.is_file():
                ext = thumb_file.suffix.lower()
                media_type = "image/webp" if ext == ".webp" else ("image/jpeg" if ext in (".jpg", ".jpeg") else "image/png")
                return FileResponse(
                    str(thumb_file),
                    media_type=media_type,
                    headers={"Cache-Control": "private, max-age=2592000, immutable"}
                )
            
    # Default fallback SVG placeholder if thumbnail doesn't exist
    fallback_path = STATIC_DIR / "img" / "default_cover.svg"
    if fallback_path.exists():
        return FileResponse(
            str(fallback_path),
            media_type="image/svg+xml",
            headers={"Cache-Control": "public, max-age=86400"}
        )
    raise HTTPException(status_code=404, detail="Thumbnail not found")

def _pdf_version_headers(paper: dict) -> dict:
    """
    PDF 바이너리의 현재 버전을 클라이언트가 알 수 있게 노출한다.

    뷰어는 이 값을 'base hash' 로 보관했다가 주석 저장 시 함께 돌려보내야
    한다(PUT /api/papers/{id}/pdf). 그러지 않으면 서버는 낙관적 잠금을
    걸 재료가 없어 무조건 덮어쓰기로 폴백한다.
    ETag 도 같은 값으로 맞춰 두어 브라우저/프록시 캐시가 저장 직후
    자동으로 무효화되게 한다.
    """
    file_hash = (paper.get("file_hash") or "").strip().lower()
    if not file_hash:
        return {}
    return {
        "X-Paperdana-File-Hash": file_hash,
        "ETag": f'"{file_hash}"',
        "Cache-Control": "no-cache",
    }


@router.get("/api/papers/{paper_id}/view")
async def view_paper(paper_id: int):
    hit, paper = peek_paper_pdf_view_meta(paper_id)
    if not hit:
        paper = await run_in_threadpool(get_paper_pdf_view_meta, paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="Paper not found")

    pdf_path = resolve_paper_pdf_path_or_404(paper.get("filepath"), detail="PDF file not found on disk")

    encoded_name = quote(paper['filename'])
    headers = {"Content-Disposition": f"inline; filename*=UTF-8''{encoded_name}"}
    headers.update(_pdf_version_headers(paper))
    return FileResponse(
        str(pdf_path),
        media_type="application/pdf",
        headers=headers
    )

@router.get("/api/papers/{paper_id}/download")
async def download_paper(paper_id: int):
    hit, paper = peek_paper_pdf_view_meta(paper_id)
    if not hit:
        paper = await run_in_threadpool(get_paper_pdf_view_meta, paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="Paper not found")

    pdf_path = resolve_paper_pdf_path_or_404(paper.get("filepath"), detail="PDF file not found on disk")

    encoded_name = quote(paper['filename'])
    headers = {"Content-Disposition": f"attachment; filename*=UTF-8''{encoded_name}"}
    headers.update(_pdf_version_headers(paper))
    return FileResponse(
        str(pdf_path),
        media_type="application/pdf",
        headers=headers
    )

@router.put("/api/papers/{paper_id}/pdf")
async def update_paper_pdf_file(
    paper_id: int,
    request: Request,
    file: UploadFile = File(...),
    base_hash: Optional[str] = Form(None),
    force: bool = Form(False)
):
    # Level 3: Protect PDF file modification/overwrite against unauthenticated remote calls (SEC-01)
    verify_local_or_valid_token(request)
    """
    Overwrites the disk PDF file with an annotated version from the viewer.
    - Uses an atomic temporary file write and os.replace with retry for Windows file locks.
    - Protected by LIBRARY_WRITE_LOCK to ensure atomic mutex execution against concurrent scans/writes.
    - Immediately updates SQLite papers table with new file_size and file_hash.

    낙관적 잠금 (optimistic locking) — PDF 주석 저장은 델타가 아니라 '파일 전체 덮어쓰기'다.
    같은 논문을 두 창(모달 + 새 창, 다른 PC 등)에서 열어 각각 저장하면 나중 것이
    먼저 것을 통째로 지운다. 그래서 저장 요청은 자기가 파일을 연 시점의 해시를
    함께 보내야 한다.
      - base_hash: 이 창이 PDF 를 열었을 때의 file_hash. 헤더
        `X-Paperdana-Base-Hash` 또는 폼 필드로 받는다(헤더 우선).
        생략하면 기존 동작(무조건 덮어쓰기)으로 폴백한다 — 구버전 클라이언트 호환.
      - force: 사용자가 '덮어쓰기'를 명시적으로 고른 경우. base_hash 검사를 건너뛴다.
    불일치 시 409 + error_code=PDF_STALE_BASE 로 거절하며, 이때 현재 해시와
    크기를 함께 돌려주어 클라이언트가 최신본을 안내할 수 있게 한다.
    """
    import uuid

    paper = await run_in_threadpool(get_paper_by_id, paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="논문을 찾을 수 없습니다.")

    # 헤더를 우선하고, 없으면 폼 필드를 쓴다. 해시는 소문자 hex 로 정규화한다.
    base_hash = (request.headers.get("x-paperdana-base-hash") or base_hash or "").strip().lower()

    def _stale_response(current_hash: str, current_size) -> JSONResponse:
        return JSONResponse(
            status_code=409,
            content={
                "detail": "다른 창 또는 다른 기기에서 이 논문이 먼저 저장되었습니다. 최신본을 다시 열어 확인한 뒤 저장해 주세요.",
                "error_code": "PDF_STALE_BASE",
                "base_hash": base_hash,
                "current_file_hash": current_hash,
                "current_file_size": current_size,
            }
        )

    # 사전 검사 — 본문(수십 MB)을 다 받기 전에 빠르게 거절한다.
    if base_hash and not force:
        pre_hash = (paper.get("file_hash") or "").strip().lower()
        if pre_hash and pre_hash != base_hash:
            return _stale_response(pre_hash, paper.get("file_size"))

    target_path = resolve_paper_pdf_path_or_404(paper.get("filepath"), detail="디스크에서 원본 PDF 파일을 찾을 수 없습니다.")

    # 1. Stream to temporary file in the same directory with size limit and %PDF- magic byte verification
    tmp_path = target_path.with_name(f"{target_path.stem}_{uuid.uuid4().hex[:8]}.tmp")
    new_size, new_hash = await stream_upload_with_limit(
        upload_file=file,
        target_path=tmp_path,
        max_bytes=MAX_PDF_UPLOAD_BYTES,
        require_pdf_magic=True
    )

    def _commit_pdf_update():
        # PRF-01: 락 대기·파일 교체·주석 판정(전 페이지 순회)을 이벤트 루프 밖에서 실행
        # 2. Atomic file replacement with retry for Windows file lock (WinError 32) under LIBRARY_WRITE_LOCK
        with LIBRARY_WRITE_LOCK:
            # 낙관적 잠금 재확인 — 사전 검사와 여기 사이에 다른 창이 저장했을 수 있다.
            # 잠금 안에서 DB 를 다시 읽어야 그 틈이 닫힌다.
            if base_hash and not force:
                fresh = get_paper_by_id(paper_id) or {}
                fresh_hash = (fresh.get("file_hash") or "").strip().lower()
                if fresh_hash and fresh_hash != base_hash:
                    tmp_path.unlink(missing_ok=True)
                    return _stale_response(fresh_hash, fresh.get("file_size"))

            max_retries = 3
            retry_delay = 0.2
            swap_success = False
            last_err = None

            for attempt in range(max_retries):
                try:
                    os.replace(tmp_path, target_path)
                    swap_success = True
                    break
                except PermissionError as pe:
                    last_err = pe
                    time.sleep(retry_delay)
                except Exception as e:
                    last_err = e
                    break

            if not swap_success:
                if tmp_path.exists():
                    tmp_path.unlink(missing_ok=True)
                if isinstance(last_err, PermissionError):
                    raise HTTPException(
                        status_code=409,
                        detail="다른 프로그램(Acrobat, 외부 뷰어 등)에서 논문 파일이 사용 중이어서 저장할 수 없습니다. 파일을 닫고 다시 시도해 주세요."
                    )
                raise HTTPException(
                    status_code=500,
                    detail=f"파일 덮어쓰기 중 오류가 발생했습니다: {str(last_err)}"
                )

            # 3. Immediate SQLite metadata synchronization under lock
            annot_flag = None
            annot_count = None
            annots = None
            try:
                # 리더에서 주석을 저장하는 이 경로가 has_pdf_annotations 를 갱신하는
                # 유일한 지점이다. 여기서 다시 스캔하지 않으면 형광펜을 그어 저장해도
                # 값이 0 으로 남아 상세 뷰의 '파일 내 주석' 표시가 영원히 갱신되지 않는다.
                # 261108 PDF 인덱싱 계획 §5.7: 전 쪽 주석을 읽어 개수로 판정하고, 같은 결과로 주석 거울도 바꾼다.
                from backend.services.fulltext_service import extract_annotations_from_pdf
                annots = extract_annotations_from_pdf(target_path)
                if annots is None:
                    from backend.services.dedup_service import detect_pdf_annotations
                    annot_flag = detect_pdf_annotations(target_path)
                else:
                    annot_count = len(annots)
                    annot_flag = 1 if annots else 0
                update_paper_pdf_file_meta(paper_id, new_size, new_hash, has_pdf_annotations=annot_flag)
            except Exception as e:
                logger.error(f"Warning: Failed to sync DB metadata after PDF update for paper #{paper_id}: {e}")

        # 주석 거울 즉시 갱신 (색인 DB 는 별도 락) → 본문은 작업자가 이어서 다시 색인
        if annots is not None:
            from backend.services.fulltext_service import refresh_annotation_mirror
            refresh_annotation_mirror(paper_id, annots)
        notify_fulltext_changed([paper_id])
        return {
            "status": "success",
            "message": "PDF 주석을 저장했습니다.",
            "file_size": new_size,
            "file_hash": new_hash,
            "has_pdf_annotations": annot_flag if annot_flag is not None else (1 if paper.get("has_pdf_annotations") else 0),
            "pdf_annotation_count": annot_count,
        }
    return await run_in_threadpool(_commit_pdf_update)


@router.delete("/api/papers/{paper_id}")
def delete_paper_endpoint(
    paper_id: int,
    request: Request,
    permanent: bool = Query(False, description="Whether to permanently hard-delete paper from DB"),
    delete_file: bool = Query(False, description="Whether to remove disk PDF file")
):
    # Level 3: Protect paper deletion against unauthenticated remote calls (SEC-01)
    verify_local_or_valid_token(request)
    if permanent or delete_file:
        from backend.routers.common import require_capability
        require_capability(request, "permanent_delete")
    paper = get_paper_by_id(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="논문을 찾을 수 없습니다.")
    
    if permanent:
        permanent_delete_paper(paper_id)
        notify_fulltext_changed()  # 색인 고아 행 정리 신호
        return {"status": "success", "message": "논문 및 관련 데이터가 영구 삭제되었습니다."}
    else:
        # Soft delete (Policy A): DB 커밋 완료 후에만 디스크 PDF 삭제 (DAT-P1-04)
        with LIBRARY_WRITE_LOCK:
            pdf_to_delete: Optional[Path] = None
            if delete_file:
                try:
                    fpath = paper.get("filepath") or ""
                    fname = paper.get("filename") or ""
                    if not _is_pdf_referenced_by_other_paper(paper_id, fpath, fname):
                        if fpath:
                            cand = resolve_library_path(fpath)
                            if cand and cand.exists() and cand.is_file():
                                pdf_to_delete = cand
                        elif fname and not fname.startswith("__deleted_"):
                            cand = PAPERS_DIR / fname
                            if cand.exists() and cand.is_file():
                                pdf_to_delete = cand
                except Exception as e:
                    logger.error(f"Warning: Failed to resolve disk PDF during soft delete of paper {paper_id}: {e}")

            soft_delete_paper(paper_id)

            if pdf_to_delete is not None:
                try:
                    pdf_to_delete.unlink(missing_ok=True)
                except Exception as e:
                    logger.error(f"Warning: Failed to delete disk PDF during soft delete of paper {paper_id}: {e}")

        return {"status": "success", "message": "논문이 휴지통으로 이동되었습니다."}

@router.post("/api/papers/{paper_id}/restore")
def restore_paper_endpoint(paper_id: int):
    paper = get_paper_by_id(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="논문을 찾을 수 없습니다.")
    
    success, is_missing = restore_deleted_paper(paper_id)
    if not success:
        raise HTTPException(status_code=500, detail="논문 복구에 실패했습니다.")
    
    # Automatically run scanner to synchronize disk and database states
    try:
        scan_papers_directory(PAPERS_DIR)
    except Exception as e:
        logger.error(f"Warning: Scan synchronization during restore failed: {e}")

    updated_paper = get_paper_by_id(paper_id)
    final_missing = bool(updated_paper.get("is_missing", 1)) if updated_paper else is_missing

    msg = (
        "논문이 서가로 복구되었습니다. (실제 PDF 파일이 없어 '누락 논문'으로 보존됩니다)"
        if final_missing
        else "논문을 서가로 복구했습니다."
    )
    return {
        "status": "success",
        "message": msg,
        "is_missing": final_missing
    }

@router.post("/api/papers/{paper_id}/replace-file")
async def replace_paper_file_endpoint(paper_id: int, request: Request, file: UploadFile = File(...)):
    # Level 3: Protect paper PDF replacement against unauthenticated remote calls (SEC-01)
    verify_local_or_valid_token(request)
    if not file.filename or not file.filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="PDF 파일만 업로드할 수 있습니다.")
    
    paper = await run_in_threadpool(get_paper_by_id, paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="논문을 찾을 수 없습니다.")

    PAPERS_DIR.mkdir(parents=True, exist_ok=True)
    old_filepath = paper.get("filepath") or ""
    old_filename = paper.get("filename") or ""
    old_thumb = paper.get("thumbnail_path") or ""

    # 1. Stream to temporary file first with %PDF- magic byte verification and size limit
    tmp_replace_path = PAPERS_DIR / f"__replace_tmp_{uuid.uuid4().hex[:8]}.tmp"
    file_size, computed_hash = await stream_upload_with_limit(
        upload_file=file,
        target_path=tmp_replace_path,
        max_bytes=MAX_PDF_UPLOAD_BYTES,
        require_pdf_magic=True
    )

    clean_name = sanitize_filename(file.filename)
    if not clean_name:
        clean_name = "문헌.pdf"
    if not clean_name.lower().endswith(".pdf"):
        clean_name += ".pdf"
    def _commit_file_replacement():
        # PRF-01: 락 대기·파일 이동·PDF 파싱(썸네일 렌더)을 이벤트 루프 밖에서 실행
        nonlocal clean_name
        with LIBRARY_WRITE_LOCK:
            target_path = PAPERS_DIR / clean_name
        
            # Handle duplicate filename if another file on disk has this name
            counter = 1
            stem = Path(clean_name).stem
            while target_path.exists():
                clean_name = f"{stem}_{counter}.pdf"
                target_path = PAPERS_DIR / clean_name
                counter += 1

            try:
                os.replace(str(tmp_replace_path), str(target_path))
            except Exception:
                shutil.move(str(tmp_replace_path), str(target_path))
            
            # Parse new PDF metadata & generate new thumbnail
            try:
                meta = parse_pdf(target_path, THUMBNAILS_DIR, thumb_cache_key=computed_hash)
            except Exception as e:
                logger.error(f"Warning: Re-parsing replaced file failed for {clean_name} ({e}). Using fallback metadata...")
                from backend.scanner import create_fallback_paper_meta
                meta = create_fallback_paper_meta(target_path, computed_hash)
            new_rel_posix = to_relative_posix(target_path)
            new_thumb = meta.get("thumbnail_path")
            fp_replace: Dict[str, Any] = {}
            try:
                from backend.services.dedup_service import extract_pdf_fingerprints_and_annots
                fp_replace = extract_pdf_fingerprints_and_annots(target_path)
            except Exception as fp_err:
                logger.debug("[ReplaceFile] Fingerprint extraction skipped: %s", fp_err)
            replaced_mtime_ns = int(target_path.stat().st_mtime_ns)

            # Update paper file info in DB (preserves notes, markers, collections, attachments)
            update_paper_file_replacement(
                paper_id=paper_id,
                filename=clean_name,
                filepath=new_rel_posix,
                file_size=file_size,
                page_count=meta.get("page_count", 1),
                file_hash=computed_hash,
                thumbnail_path=new_thumb,
                file_mtime_ns=replaced_mtime_ns,
                text_fp_0=fp_replace.get("text_fp_0", ""),
                text_fp_1=fp_replace.get("text_fp_1", ""),
                has_pdf_annotations=fp_replace.get("has_pdf_annotations", 0),
            )

            # Clean up old unreferenced PDF file and old thumbnail
            try:
                from backend.database import _is_pdf_referenced_by_other_paper
                if old_filepath and old_filepath != new_rel_posix:
                    if not _is_pdf_referenced_by_other_paper(paper_id, old_filepath, old_filename):
                        try:
                            old_pdf_path = resolve_library_path(old_filepath)
                            if old_pdf_path != target_path and old_pdf_path.exists() and old_pdf_path.is_file():
                                old_pdf_path.unlink(missing_ok=True)
                        except ValueError:
                            pass
                if old_thumb and old_thumb != new_thumb:
                    _unlink_thumbnail_if_unreferenced(old_thumb, exclude_paper_id=paper_id)
            except Exception as e:
                logger.error(f"Warning: Failed to clean up old PDF/thumbnail after replacement for paper {paper_id}: {e}")
    
        updated_paper = get_paper_by_id(paper_id)
        notify_fulltext_changed([paper_id])  # 파일이 바뀌었으므로 이 논문을 먼저 다시 색인
        return {
            "status": "success",
            "paper": updated_paper,
            "message": "새 PDF 파일로 교체하고 복원했습니다."
        }
    return await run_in_threadpool(_commit_file_replacement)


@router.get("/api/papers/{paper_id}/export/excel")
def export_paper_excel(paper_id: int):
    paper = get_paper_by_id(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="논문을 찾을 수 없습니다.")

    headers, values = _map_paper_to_row(paper)
    xlsx_bytes = export_single_row_xlsx(headers, values, sheet_name="Paper_DB_Row")
    
    raw_title = paper.get("title") or paper.get("filename") or f"paper_{paper_id}"
    safe_title = re.sub(r'[\\/*?:"<>|]', "_", raw_title).strip()[:40]
    out_filename = f"{safe_title}_db_row.xlsx"
    encoded_name = quote(out_filename)

    return Response(
        content=xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{encoded_name}"}
    )




@router.post("/api/papers/{paper_id}/attachment")
@router.post("/api/papers/{paper_id}/attachments")
async def upload_attachment(paper_id: int, request: Request, file: UploadFile = File(...), replace: bool = Query(False)):
    # SEC-03: 컬렉션 첨부 업로드와 동일하게 Level 3-a 인가 적용
    verify_local_or_valid_token(request)
    paper = await run_in_threadpool(get_paper_by_id, paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="논문을 찾을 수 없습니다.")

    ATTACHMENTS_DIR.mkdir(parents=True, exist_ok=True)

    original_filename = file.filename or "attachment"
    clean_name = sanitize_attachment_filename(original_filename)
    path_obj = Path(clean_name)
    stem = path_obj.stem
    ext = path_obj.suffix.lower()

    if not ext:
        ext = ".bin"
    if ext in DANGEROUS_ATTACHMENT_EXTS:
        raise HTTPException(status_code=400, detail=f"보안상 실행 파일 형식({ext})은 연결 문서로 업로드할 수 없습니다.")

    # Unique stored filename with timestamp to prevent clashes
    timestamp = int(datetime.now().timestamp() * 1000)
    stored_filename = f"p{paper_id}_{timestamp}_{stem}{ext}"
    target_path = ATTACHMENTS_DIR / stored_filename

    # Stream new attachment with size limit check BEFORE deleting any existing attachment
    file_size, _ = await stream_upload_with_limit(
        upload_file=file,
        target_path=target_path,
        max_bytes=get_attachment_block_limit_bytes(),
        require_pdf_magic=False
    )

    try:
        # If replace is requested, remove previous attachment now that new file is safely stored
        if replace:
            old_att = get_attachment_by_paper_id(paper_id)
            if old_att and old_att.get("filename"):
                old_stored = Path(str(old_att["filename"])).name
                delete_attachment_by_id(old_att["id"])
                if old_stored and not _is_attachment_file_referenced_elsewhere(old_stored):
                    old_file = ATTACHMENTS_DIR / old_stored
                    if old_file.exists():
                        try:
                            old_file.unlink()
                        except Exception as e:
                            logger.error(f"Warning: Failed to delete old attachment {old_file}: {e}")

        att = save_attachment(
            paper_id=paper_id,
            filename=stored_filename,
            original_name=original_filename,
            file_size=file_size,
            file_ext=ext.lstrip(".")
        )
        all_atts = get_attachments_by_paper_id(paper_id)
        return {
            "status": "success",
            "message": "연구 문서를 연결했습니다.",
            "attachment": att,
            "attachments": all_atts
        }
    except Exception as e:
        if target_path.exists():
            try:
                target_path.unlink()
            except Exception:
                pass
        raise HTTPException(status_code=500, detail=f"첨부파일 저장 실패: {e}")

@router.get("/api/papers/{paper_id}/attachments")
def get_attachments_route(paper_id: int):
    paper = get_paper_by_id(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="논문을 찾을 수 없습니다.")
    atts = get_attachments_by_paper_id(paper_id)
    return {"attachments": atts}

@router.get("/api/papers/{paper_id}/attachment")
def get_attachment_route(paper_id: int):
    paper = get_paper_by_id(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="논문을 찾을 수 없습니다.")
    att = get_attachment_by_paper_id(paper_id)
    return {"attachment": att}

@router.post("/api/papers/{paper_id}/attachments/{att_id}/unlink")
def unlink_attachment_by_id_route(paper_id: int, att_id: int):
    """Unlinks specific attachment from paper without deleting disk file."""
    existing = get_attachment_by_id(att_id)
    if not existing or existing.get("paper_id") != paper_id:
        raise HTTPException(status_code=404, detail="해당 연구 문서를 찾을 수 없습니다.")
    unlinked = delete_attachment_by_id(att_id)
    return {
        "status": "success",
        "message": "연구 문서 연결이 해제되었습니다. (파일은 디스크에 보존됨)",
        "unlinked": unlinked
    }

@router.delete("/api/papers/{paper_id}/attachments/{att_id}")
def delete_attachment_by_id_route(paper_id: int, att_id: int, request: Request, delete_file: bool = Query(True)):
    """Deletes attachment record and permanently deletes disk file if delete_file is True."""
    # SEC-03: 디스크 첨부 파일 영구 삭제(비가역 작업)는 컬렉션 첨부 삭제와 동일하게 Level 3-a 인가 적용
    verify_local_or_valid_token(request)
    existing = get_attachment_by_id(att_id)
    if not existing or existing.get("paper_id") != paper_id:
        raise HTTPException(status_code=404, detail="해당 연구 문서를 찾을 수 없습니다.")
    deleted = delete_attachment_by_id(att_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="해당 연구 문서를 찾을 수 없습니다.")

    stored_name = Path(str(deleted.get("filename") or "")).name
    if delete_file and stored_name and not _is_attachment_file_referenced_elsewhere(stored_name):
        target_path = ATTACHMENTS_DIR / stored_name
        if target_path.exists():
            try:
                target_path.unlink()
            except Exception as e:
                logger.error(f"Warning: Failed to delete disk attachment file {target_path}: {e}")

    return {
        "status": "success",
        "message": "연구 문서가 완전히 삭제되었습니다." if delete_file else "연구 문서 연결이 해제되었습니다.",
        "deleted": deleted
    }

@router.post("/api/papers/{paper_id}/attachment/unlink")
def unlink_attachment_route(paper_id: int):
    """Unlinks first attachment from paper without deleting disk file."""
    unlinked = delete_attachment_by_paper_id(paper_id)
    if not unlinked:
        raise HTTPException(status_code=404, detail="연결된 연구 문서가 없습니다.")
    return {
        "status": "success",
        "message": "연구 문서 연결이 해제되었습니다. (파일은 디스크에 보존됨)",
        "unlinked": unlinked
    }

@router.delete("/api/papers/{paper_id}/attachment")
def delete_attachment_route(paper_id: int, request: Request, delete_file: bool = Query(True)):
    """Deletes first attachment record and permanently deletes disk file if delete_file is True."""
    # SEC-03: 디스크 첨부 파일 영구 삭제(비가역 작업)는 컬렉션 첨부 삭제와 동일하게 Level 3-a 인가 적용
    verify_local_or_valid_token(request)
    deleted = delete_attachment_by_paper_id(paper_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="연결된 연구 문서가 없습니다.")

    stored_name = Path(str(deleted.get("filename") or "")).name
    if delete_file and stored_name and not _is_attachment_file_referenced_elsewhere(stored_name):
        target_path = ATTACHMENTS_DIR / stored_name
        if target_path.exists():
            try:
                target_path.unlink()
            except Exception as e:
                logger.error(f"Warning: Failed to delete disk attachment file {target_path}: {e}")

    return {
        "status": "success",
        "message": "연구 문서가 완전히 삭제되었습니다." if delete_file else "연구 문서 연결이 해제되었습니다.",
        "deleted": deleted
    }

@router.get("/api/papers/{paper_id}/attachments/{att_id}/view")
def view_attachment_by_id_route(paper_id: int, att_id: int):
    """Opens specific attachment directly in client browser tab."""
    att = get_attachment_by_id(att_id)
    if not att or att.get("paper_id") != paper_id:
        raise HTTPException(status_code=404, detail="연결된 연구 문서를 찾을 수 없습니다.")

    target_path = resolve_safe_attachment_path(ATTACHMENTS_DIR, att.get("filename"))

    media_map = {
        ".pdf": "application/pdf",
        ".txt": "text/plain; charset=utf-8",
        ".md": "text/plain; charset=utf-8",
        ".markdown": "text/plain; charset=utf-8",
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".gif": "image/gif",
        ".svg": "image/svg+xml",
        ".html": "text/html; charset=utf-8",
        ".htm": "text/html; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".csv": "text/csv; charset=utf-8"
    }
    ext = target_path.suffix.lower()
    media_type = media_map.get(ext, "application/octet-stream")

    encoded_name = quote(att["original_name"])
    return FileResponse(
        str(target_path),
        media_type=media_type,
        headers=_build_inline_attachment_headers(encoded_name, ext)
    )

@router.get("/api/papers/{paper_id}/attachments/{att_id}/download")
def download_attachment_by_id_route(paper_id: int, att_id: int):
    att = get_attachment_by_id(att_id)
    if not att or att.get("paper_id") != paper_id:
        raise HTTPException(status_code=404, detail="연결된 연구 문서를 찾을 수 없습니다.")

    target_path = resolve_safe_attachment_path(ATTACHMENTS_DIR, att.get("filename"))

    encoded_name = quote(att["original_name"])
    return FileResponse(
        str(target_path),
        media_type="application/octet-stream",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{encoded_name}"}
    )

@router.get("/api/papers/{paper_id}/attachment/view")
def view_attachment_route(paper_id: int):
    """Opens first attachment directly in client browser tab with inline disposition."""
    att = get_attachment_by_paper_id(paper_id)
    if not att:
        raise HTTPException(status_code=404, detail="연결된 연구 문서가 없습니다.")

    target_path = resolve_safe_attachment_path(ATTACHMENTS_DIR, att.get("filename"))

    media_map = {
        ".pdf": "application/pdf",
        ".txt": "text/plain; charset=utf-8",
        ".md": "text/plain; charset=utf-8",
        ".markdown": "text/plain; charset=utf-8",
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".gif": "image/gif",
        ".svg": "image/svg+xml",
        ".html": "text/html; charset=utf-8",
        ".htm": "text/html; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".csv": "text/csv; charset=utf-8"
    }
    ext = target_path.suffix.lower()
    media_type = media_map.get(ext, "application/octet-stream")

    encoded_name = quote(att["original_name"])
    return FileResponse(
        str(target_path),
        media_type=media_type,
        headers=_build_inline_attachment_headers(encoded_name, ext)
    )

@router.get("/api/papers/{paper_id}/attachment/download")
def download_attachment_route(paper_id: int):
    att = get_attachment_by_paper_id(paper_id)
    if not att:
        raise HTTPException(status_code=404, detail="연결된 연구 문서가 없습니다.")

    target_path = resolve_safe_attachment_path(ATTACHMENTS_DIR, att.get("filename"))

    encoded_name = quote(att["original_name"])
    return FileResponse(
        str(target_path),
        media_type="application/octet-stream",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{encoded_name}"}
    )

@router.post("/api/papers/{paper_id}/attachment/open")
def open_attachment_route(paper_id: int, request: Request):
    """Fallback endpoint for local server execution."""
    if not is_local_same_pc(request):
        raise HTTPException(status_code=403, detail="서버 로컬 프로그램으로 열기는 서버 PC 접속 시에만 사용할 수 있습니다.")
    paper = get_paper_by_id(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="논문을 찾을 수 없습니다.")

    att = get_attachment_by_paper_id(paper_id)
    if not att:
        raise HTTPException(status_code=404, detail="연결된 연구 문서가 없습니다.")

    target_path = resolve_safe_attachment_path(ATTACHMENTS_DIR, att.get("filename"))
    if target_path.suffix.lower() in DANGEROUS_ATTACHMENT_EXTS:
        raise HTTPException(status_code=400, detail="보안상 실행 파일 형식은 직접 실행할 수 없습니다.")

    try:
        open_path_in_os(target_path)
        return {
            "status": "success",
            "message": f"'{att['original_name']}' 문서를 실행했습니다."
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"문서 실행 실패: {e}")

@router.get("/api/papers/{paper_id}/suggest-name")
def get_name_suggestions(paper_id: int):
    paper = get_paper_by_id(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="Paper not found")

    settings = get_all_settings()
    active_fn_id = settings.get("active_filename_format", "preset_default")
    custom_fn_fmts = settings.get("custom_filename_formats", [])
    if not isinstance(custom_fn_fmts, list):
        custom_fn_fmts = []

    all_fn_formats = DEFAULT_FILENAME_PRESETS + custom_fn_fmts

    # 활성 형식(active_fn_id)을 최우선으로 배치
    ordered_formats = []
    active_fmt = None
    for fmt in all_fn_formats:
        if isinstance(fmt, dict) and fmt.get("id") == active_fn_id:
            active_fmt = fmt
        elif isinstance(fmt, dict):
            ordered_formats.append(fmt)
    if active_fmt:
        ordered_formats.insert(0, active_fmt)

    suggestions = []
    for fmt in ordered_formats:
        fn = render_filename_template(paper, fmt.get("template", "{저자} ({연도}) - {제목}"))
        suggestions.append({
            "id": fmt.get("id"),
            "name": fmt.get("name"),
            "filename": fn,
            "template": fmt.get("template")
        })

    return {
        "current_filename": paper["filename"],
        "active_format_id": active_fn_id,
        "suggestions": suggestions
    }


@router.post("/api/papers/{paper_id}/rescan")
def rescan_paper_endpoint(paper_id: int, thumbnail_only: bool = False):
    paper = get_paper_by_id(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="Paper not found")
        
    pdf_path = resolve_paper_pdf_path_or_404(paper.get("filepath"), detail="PDF file not found on disk")
        
    import pymupdf as fitz
    
    # 1. 썸네일 재추출 강제 실행 (PDF 첫 페이지, 600px WebP, 형광펜 주석 포함: annots=True)
    THUMBNAILS_DIR.mkdir(parents=True, exist_ok=True)
    now_ts = int(datetime.now().timestamp())
    # H-03: 캐시 키는 DB의 file_hash(64자)를 우선 사용한다. 없을 때만 fast hash 폴백.
    file_hash_key = (paper.get("file_hash") or "").strip() or compute_fast_file_hash(pdf_path)
    thumb_filename = f"{file_hash_key}_{now_ts}.webp"
    thumb_path = THUMBNAILS_DIR / thumb_filename
    
    try:
        with fitz.open(str(pdf_path)) as doc:
            page_idx = 0  # Always use page 0 (first page) for thumbnail per user specification
            if len(doc) > 0:
                render_page_to_webp(doc[page_idx], thumb_path, target_width=600, quality=80)
    except Exception as e:
        logger.error(f"Warning: Failed to re-extract thumbnail for paper {paper_id}: {e}")
        
    # DAT-03 (261107): DB 시각은 SQLite CURRENT_TIMESTAMP 와 같은 UTC 'YYYY-MM-DD HH:MM:SS' 로 통일한다.
    # (로컬 ISO 시각을 쓰면 동기화 epoch 이 시차만큼 미래로 튀어 다른 기기의 변경 감지가 멈춘다)
    update_data = {
        "updated_at": utc_db_timestamp()
    }

    # 외부 프로그램(Acrobat 등)에서 주석을 달고 저장한 경우, Paperdana 는 그 사실을
    # 알 수 없다. 재스캔은 사용자가 명시적으로 상태를 되맞추는 경로이므로 여기서
    # 주석 유무도 다시 판정해 준다(리더 저장 경로와 동일한 기준).
    # 단, thumbnail_only 는 썸네일만 새로 굽는 경량 경로이므로 전 페이지 순회를
    # 끼워 넣지 않는다.
    if not thumbnail_only:
        from backend.services.dedup_service import detect_pdf_annotations
        update_data["has_pdf_annotations"] = detect_pdf_annotations(pdf_path)
    if thumb_path.exists():
        update_data["thumbnail_path"] = thumb_filename
        # H-03 & DAT-06: 동일 키를 공유하는 잔여 썸네일을 정리하되, 다른 논문이 참조 중인 썸네일은 보존한다
        for stale in THUMBNAILS_DIR.glob(f"{file_hash_key}_*.webp"):
            if stale.name != thumb_filename:
                _unlink_thumbnail_if_unreferenced(stale.name, exclude_paper_id=paper_id)
        for stale in THUMBNAILS_DIR.glob(f"{file_hash_key}.webp"):
            if stale.name != thumb_filename:
                _unlink_thumbnail_if_unreferenced(stale.name, exclude_paper_id=paper_id)
        # 기존 등록 썸네일 경로가 다른 이름일 때 정리
        old_thumb = paper.get("thumbnail_path")
        if old_thumb and old_thumb != thumb_filename:
            _unlink_thumbnail_if_unreferenced(old_thumb, exclude_paper_id=paper_id)

    # 2. PDF 서지정보 파싱 (thumbnail_only 가 아닐 때만 실행)
    if not thumbnail_only:
        extracted = parse_pdf(pdf_path, THUMBNAILS_DIR, thumb_cache_key=file_hash_key, skip_thumbnail=True)
        fill_fields = [
            "title", "subtitle", "authors", "year", "month", "journal",
            "volume", "issue", "pages", "publisher", "doc_type",
            "keywords", "abstract", "doi", "language"
        ]
        for f in fill_fields:
            cur_val = paper.get(f)
            ext_val = extracted.get(f)
            # 기존에 사용자가 직접 입력/수정한 값은 보존하고, 빈 란만 추출 데이터로 채움
            if (not cur_val or cur_val in ("저자 미상", "Unknown", "제목 미상")) and ext_val:
                update_data[f] = ext_val
            
    if update_data:
        update_paper_metadata(paper_id, update_data)
        
    updated = get_paper_by_id(paper_id)
    if not thumbnail_only:
        notify_fulltext_changed([paper_id])
    msg = "썸네일을 재생성했습니다." if thumbnail_only else "서지정보와 썸네일을 재생성했습니다."
    return {
        "status": "success",
        "message": msg,
        "paper": updated
    }


@router.get("/api/papers/{paper_id}/bundle")
def download_paper_bundle(paper_id: int):
    paper = get_paper_by_id(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="Paper not found")

    fn_tpl, cite_tpl = _get_active_export_templates()
    stem_safe = get_paper_stem_safe(paper, template=fn_tpl, max_len=75)

    with tempfile.NamedTemporaryFile(prefix="paperdana_export_", suffix=".zip", delete=False) as tmp:
        tmp_path = Path(tmp.name)

    try:
        from backend.config import get_active_library_id, get_active_library_name
        from backend.services.package_manifest import (
            MANIFEST_FILENAME,
            build_package_manifest,
            serialize_manifest,
        )
        manifest_papers: List[Dict[str, Any]] = []
        with zipfile.ZipFile(tmp_path, "w", zipfile.ZIP_DEFLATED) as zf:
            package_paper_into_zip(
                zf=zf,
                paper=paper,
                base_folder="",
                as_subfolder=False,  # 단일 논문 다운로드는 ZIP 내에 직접 파일/연결문서 배치
                filename_template=fn_tpl,
                active_citation_template=cite_tpl,
                manifest_papers=manifest_papers,
            )
            manifest = build_package_manifest(
                scope="single_paper",
                papers=manifest_papers,
                collections=[],
                source_library_id=get_active_library_id() or "",
                source_library_name=get_active_library_name() or "",
            )
            zf.writestr(MANIFEST_FILENAME, serialize_manifest(manifest))
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise

    encoded_name = quote(f"{stem_safe}.zip")
    return StreamingResponse(
        stream_file_in_chunks(tmp_path),
        media_type="application/zip",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{encoded_name}"},
        background=BackgroundTask(tmp_path.unlink, missing_ok=True)
    )



def _disambiguate_soft_deleted_filename(target_filename: str, exclude_paper_id: int):
    """리네임 대상 파일명이 휴지통(is_deleted=1)에 있는 기존 레코드와 충돌할 경우 휴지통 레코드의 filename을 격리합니다."""
    with closing(get_connection()) as conn:
        with conn:
            cur = conn.cursor()
            cur.execute(
                "SELECT id, filename FROM papers WHERE filename = ? AND is_deleted = 1 AND id != ?",
                (target_filename, exclude_paper_id)
            )
            for row in cur.fetchall():
                del_id = row["id"]
                disambig = f"__deleted_{del_id}_{int(datetime.now().timestamp())}_{target_filename}"
                cur.execute(
                    "UPDATE papers SET filename = ?, filepath = '', is_missing = 1 WHERE id = ?",
                    (disambig, del_id)
                )


@router.post("/api/papers/bulk/rename")
def api_bulk_rename_papers(req: BulkRenameRequest):
    if not req.items:
        raise HTTPException(status_code=400, detail="변경할 항목이 지정되지 않았습니다.")
        
    results = []
    used_filenames = set()
    
    with LIBRARY_WRITE_LOCK:
        for item in req.items:
            paper = get_paper_by_id(item.paper_id)
            if not paper:
                continue
                
            old_filename = paper["filename"]
            try:
                old_filepath = resolve_library_path(paper.get("filepath") or "")
            except ValueError:
                old_filepath = None
            if not old_filepath or not old_filepath.exists() or not old_filepath.is_file():
                results.append({
                    "paper_id": item.paper_id,
                    "status": "error",
                    "message": "디스크에 원본 파일이 존재하지 않습니다.",
                    "old_filename": old_filename,
                    "new_filename": old_filename
                })
                continue
                
            clean_name = sanitize_filename(item.new_filename)
            if not clean_name:
                clean_name = old_filename
            if not clean_name.lower().endswith(".pdf"):
                clean_name += ".pdf"
                
            base_stem = clean_name[:-4]
            candidate_name = clean_name
            counter = 1
            
            # 중복 충돌 방지: 다른 파일이 이미 쓰고 있거나 이번 일괄 변경 목록 내에서 앞서 점유된 경우 순번 부여
            target_path = PAPERS_DIR / candidate_name
            is_case_only = (candidate_name.lower() == old_filename.lower())
            
            while ((not is_case_only and target_path.exists()) or candidate_name in used_filenames):
                candidate_name = f"{base_stem} ({counter}).pdf"
                target_path = PAPERS_DIR / candidate_name
                is_case_only = (candidate_name.lower() == old_filename.lower())
                counter += 1
                
            used_filenames.add(candidate_name)
            
            if candidate_name == old_filename:
                results.append({
                    "paper_id": item.paper_id,
                    "status": "unchanged",
                    "old_filename": old_filename,
                    "new_filename": old_filename
                })
                continue
                
            moved_on_disk = False
            try:
                _disambiguate_soft_deleted_filename(candidate_name, item.paper_id)
                if is_case_only and sys.platform in ("win32", "darwin"):
                    temp_intermediate = old_filepath.with_name(f"__bulk_tmp_{uuid.uuid4().hex[:6]}.pdf")
                    shutil.move(str(old_filepath), str(temp_intermediate))
                    shutil.move(str(temp_intermediate), str(target_path))
                else:
                    shutil.move(str(old_filepath), str(target_path))
                moved_on_disk = True
                    
                update_paper_metadata(item.paper_id, {
                    "filename": candidate_name,
                    "filepath": to_relative_posix(target_path)
                })
                results.append({
                    "paper_id": item.paper_id,
                    "status": "success",
                    "old_filename": old_filename,
                    "new_filename": candidate_name
                })
            except Exception as e:
                if moved_on_disk and target_path.exists() and not old_filepath.exists():
                    try:
                        shutil.move(str(target_path), str(old_filepath))
                    except Exception:
                        pass
                results.append({
                    "paper_id": item.paper_id,
                    "status": "error",
                    "message": str(e),
                    "old_filename": old_filename,
                    "new_filename": candidate_name
                })
            
    return {
        "status": "success",
        "results": results
    }

@router.post("/api/papers/{paper_id}/rename")
def rename_paper(paper_id: int, req: RenameRequest):
    paper = get_paper_by_id(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="Paper not found")
        
    old_filename = paper["filename"]
    old_filepath = resolve_paper_pdf_path_or_404(paper.get("filepath"), detail="디스크에 원본 파일이 존재하지 않습니다.")
    
    clean_name = sanitize_filename(req.new_filename)
    if not clean_name:
        raise HTTPException(status_code=400, detail="Invalid filename")
        
    with LIBRARY_WRITE_LOCK:
        new_filepath = PAPERS_DIR / clean_name
        
        is_same_file_case_change = (clean_name.lower() == old_filename.lower())
        if not is_same_file_case_change and new_filepath.exists():
            raise HTTPException(status_code=400, detail="이미 동일한 이름의 파일이 존재합니다.")
            
        moved_on_disk = False
        try:
            _disambiguate_soft_deleted_filename(clean_name, paper_id)

            # Windows NTFS / macOS APFS 대소문자 전용 리네임 지원 (임시 파일 경유 2단계 원자적 이동)
            if is_same_file_case_change and clean_name != old_filename and sys.platform in ("win32", "darwin"):
                temp_intermediate = old_filepath.with_name(f"__rename_tmp_{uuid.uuid4().hex[:6]}.pdf")
                shutil.move(str(old_filepath), str(temp_intermediate))
                shutil.move(str(temp_intermediate), str(new_filepath))
            else:
                shutil.move(str(old_filepath), str(new_filepath))
            moved_on_disk = True
                
            # Update database record with POSIX relative path
            update_paper_metadata(paper_id, {
                "filename": clean_name,
                "filepath": to_relative_posix(new_filepath)
            })
            
            updated_paper = get_paper_by_id(paper_id)
            return {
                "status": "success",
                "message": f"Successfully renamed to {clean_name}",
                "paper": updated_paper
            }
        except HTTPException:
            raise
        except Exception as e:
            if moved_on_disk and new_filepath.exists() and not old_filepath.exists():
                try:
                    shutil.move(str(new_filepath), str(old_filepath))
                except Exception:
                    pass
            raise HTTPException(status_code=500, detail=f"Failed to rename file: {str(e)}")

@router.post("/api/papers/{paper_id}/edit")
def edit_metadata(paper_id: int, req: MetadataUpdateRequest, request: Request):
    paper = get_paper_by_id(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="Paper not found")
        
    dumped = req.model_dump()
    sync_pdf = dumped.pop("sync_pdf_metadata", False)
    req_base_rev = dumped.pop("base_rev", None)
    req_base_updated_at = dumped.pop("base_updated_at", None)
    req_force = bool(dumped.pop("force", False))
    req_translator = dumped.pop("translator", None)
    req_publish_city = dumped.pop("publish_city", None)
    req_extra_meta = dumped.pop("extra_meta", None)
    if sync_pdf:
        # SEC-03: 원본 PDF 바이트 직접 수정(sync_pdf_metadata)은 PUT /api/papers/{id}/pdf 와 동일하게 Level 3-a 인가 적용
        verify_local_or_valid_token(request)
        from backend.routers.common import require_capability
        require_capability(request, "upload_pdf")

    # FE-05: 서지 편집 낙관적 동시성 제어(OCC) — 호출 측이 base_rev 또는 base_updated_at 을 제공한 경우에만 검증
    if not req_force:
        curr_rev = int(paper.get("rev") or 0)
        curr_updated_at = str(paper.get("updated_at") or "")
        rev_conflict = (req_base_rev is not None) and (curr_rev != int(req_base_rev))
        ts_conflict = bool(req_base_updated_at) and bool(curr_updated_at) and (curr_updated_at != str(req_base_updated_at))
        if rev_conflict or ts_conflict:
            raise HTTPException(
                status_code=409,
                detail={
                    "error_code": "CONCURRENT_MODIFICATION",
                    "message": "다른 기기에서 서지정보가 이미 수정되었습니다.",
                    "server_rev": curr_rev,
                    "server_updated_at": curr_updated_at,
                    "server_paper": paper,
                },
            )

    updates = {k: v for k, v in dumped.items() if v is not None}

    # 강등 판정을 위해 변경 전 값을 먼저 붙잡는다(아래 update_paper_metadata 는
    # 넘긴 키를 무조건 덮어쓰므로, 갱신 후에는 비교 대상이 사라진다).
    _before = get_paper_by_id(paper_id)

    # extra_meta 병합: web_links 등 기존 키를 보존하면서 단행본 확장 필드만 안전하게 갱신
    if req_translator is not None or req_publish_city is not None or isinstance(req_extra_meta, dict):
        merged_extra: Dict[str, Any] = {}
        raw_before_extra = _before.get("extra_meta") if _before else None
        if raw_before_extra:
            try:
                parsed_extra = json.loads(raw_before_extra) if isinstance(raw_before_extra, str) else raw_before_extra
                if isinstance(parsed_extra, dict):
                    merged_extra.update(parsed_extra)
            except Exception:
                pass
        if isinstance(req_extra_meta, dict):
            for ek, ev in req_extra_meta.items():
                if ev is None or (isinstance(ev, str) and not ev.strip()):
                    merged_extra.pop(ek, None)
                else:
                    merged_extra[ek] = ev.strip() if isinstance(ev, str) else ev
        for ek, ev in (("translator", req_translator), ("publish_city", req_publish_city)):
            if ev is not None:
                cleaned_ev = str(ev).strip()
                if cleaned_ev:
                    merged_extra[ek] = cleaned_ev
                else:
                    merged_extra.pop(ek, None)
        updates["extra_meta"] = json.dumps(merged_extra, ensure_ascii=False, sort_keys=True)

    if updates:
        update_paper_metadata(paper_id, updates)

    def _norm(v) -> str:
        # 폼은 항상 문자열을 보내고 DB 는 int/None 을 섞어 갖는다.
        # "2020" 과 2020, None 과 "" 를 같은 값으로 보기 위한 비교용 정규화.
        return "" if v is None else str(v).strip()

    def _norm_extra_json(v) -> str:
        if not v:
            return "{}"
        try:
            obj = json.loads(v) if isinstance(v, str) else v
            if isinstance(obj, dict):
                return json.dumps(obj, ensure_ascii=False, sort_keys=True)
        except Exception:
            pass
        return _norm(v)

    # 저장 시 정규화되는 필드는 비교도 정규화 후에 해야 오탐이 없다.
    # (DB 에 2020, 폼에 "2020." 이 오면 정규화 후 둘 다 "2020" 이다.)
    _norm_map = {"extra_meta": _norm_extra_json}
    try:
        from backend.db.paper_repo import clean_year_value as _cy
        _norm_map["year"] = lambda v: _norm(_cy(v)) if _norm(v) else ""
    except Exception:
        pass
    try:
        from backend.journal_normalizer import clean_month_value as _cm
        _norm_map["month"] = lambda v: _norm(_cm(v)) if _norm(v) else ""
    except Exception:
        pass

    def _same(key, old_v, new_v) -> bool:
        fn = _norm_map.get(key)
        if fn:
            return fn(old_v) == fn(new_v)
        return _norm(old_v) == _norm(new_v)

    # 서지정보를 저장하면서 PDF 주입을 하지 않았다면, PDF 안의 서지정보는
    # DB와 어긋난 상태가 된다. 'synced' 는 "마지막 주입 시점에 일치했다"는
    # 이력일 뿐 상시 동기화가 아니므로, 이때는 'external'(PDF 미반영)로
    # 강등해 표시가 실제 상태와 어긋나지 않게 한다.
    #
    # 단, 값이 실제로 바뀐 경우에만 강등한다. 서지 수정 폼은 항상 모든 필드를
    # 전송하므로, 변경 여부를 보지 않으면 아무것도 고치지 않고 '저장'만 눌러도
    # PDF 는 그대로인데 표시만 '미반영'으로 뒤집힌다.
    _actually_changed = bool(_before) and any(
        not _same(k, _before.get(k), v) for k, v in updates.items()
    )
    if _actually_changed and not sync_pdf:
        if (_before.get("pdf_meta_status") or "none") == "synced":
            from backend.db.paper_repo import update_paper_pdf_meta_status
            update_paper_pdf_meta_status(paper_id, "external")

    updated_paper = get_paper_by_id(paper_id)
    pdf_meta_synced = False
    pdf_meta_status = updated_paper.get("pdf_meta_status") or "none"
    skip_reason = None

    if sync_pdf and updated_paper:
        from backend.config import resolve_library_path
        from backend.pdf_metadata_engine import inject_metadata_to_pdf
        from backend.db.paper_repo import update_paper_pdf_meta_sync, update_paper_pdf_meta_status
        
        raw_fp = updated_paper.get("filepath") or ""
        pdf_path = None
        try:
            resolved = resolve_library_path(raw_fp)
            if resolved and resolved.is_file():
                pdf_path = resolved
        except Exception:
            pass
        if pdf_path and pdf_path.is_file():
            with LIBRARY_WRITE_LOCK:
                success, status, new_hash, new_mtime = inject_metadata_to_pdf(pdf_path, updated_paper)
                if success and new_hash and new_mtime:
                    update_paper_pdf_meta_sync(paper_id, pdf_path.stat().st_size, new_hash, new_mtime, "synced")
                    pdf_meta_synced = True
                    pdf_meta_status = "synced"
                else:
                    update_paper_pdf_meta_status(paper_id, status)
                    pdf_meta_status = status
                    skip_reason = status
            updated_paper = get_paper_by_id(paper_id)

    return {
        "status": "success",
        "paper": updated_paper,
        "pdf_meta_synced": pdf_meta_synced,
        "pdf_meta_status": pdf_meta_status,
        "skip_reason": skip_reason
    }


@router.get("/api/doi/lookup")
def api_lookup_doi(doi: str = Query(..., description="DOI identifier")):
    data = fetch_crossref_metadata(doi)
    if not data:
        raise HTTPException(status_code=404, detail="해당 DOI에 대한 서지정보를 찾을 수 없습니다.")
    return data

@router.post("/api/metadata/lookup")
def api_lookup_metadata(req: MetadataLookupRequest):
    """
    논문 상세 웹페이지 URL(KCI, RISS, DBpia, KISS, e-Article 등) 또는 DOI(10.xxxx/...)를 
    입력받아 서지정보를 자동 추출/조회하여 단일 표준 포맷으로 반환합니다.
    다중 URL이 입력된 경우 첫 번째 유효 URL로 스크랩하고, 입력된 모든 유효 URL 목록(all_urls)을 함께 반환합니다.
    """
    query = (req.query or "").strip()
    if not query:
        raise HTTPException(status_code=400, detail="조회할 웹 URL, DOI 또는 ISBN 식별자를 입력하세요.")

    # 0. ISBN 도서 식별자 조회 처리 (Plan 2: Monograph & Book Support)
    clean_q = clean_isbn(query)
    if len(clean_q) in (10, 13) and (clean_q.isdigit() or clean_q.endswith('X')):
        book_data = fetch_book_metadata(clean_q)
        if book_data:
            return {
                "success": True,
                "type": "isbn",
                "source_site": "Google Books",
                "primary_url": "",
                "all_urls": [],
                "data": book_data
            }

    from backend.paper_scraper import scrape_or_lookup_metadata
    res = scrape_or_lookup_metadata(query)

    # 1. 순수 DOI 조회 처리 (scrape_or_lookup_metadata가 이미 doi.org 랜딩 스크래핑을 시도했으므로 중복 요청 생략, DOM-13)
    if res.get("type") == "doi":
        doi = res["doi"]
        crossref_data = fetch_crossref_metadata(doi, 6.0, False)
        if not crossref_data:
            raise HTTPException(status_code=404, detail="해당 DOI에 대한 Crossref 공식 서지정보를 찾을 수 없습니다.")
        return {
            "success": True,
            "type": "doi",
            "source_site": "Crossref (DOI)",
            "primary_url": "",
            "all_urls": [],
            "data": crossref_data
        }

    # 2. 유효하지 않은 입력
    if res.get("type") == "invalid":
        raise HTTPException(status_code=400, detail=res.get("error") or "올바른 웹 URL 또는 DOI 형식이 아닙니다.")

    # 3. 스크래핑 실패
    if not res.get("success"):
        raise HTTPException(status_code=400, detail=res.get("error") or "논문 서지정보를 추출할 수 없습니다.")

    return res

from backend.services.paper_service import build_paper_citations


@router.get("/api/scrapers/book")
def api_scrape_book_by_isbn(isbn: str = Query(..., description="10-digit or 13-digit ISBN")):
    """
    10자리 또는 13자리 ISBN을 입력받아 Google Books 등에서 단행본 도서 서지정보를 자동 조회합니다.
    """
    clean = clean_isbn(isbn)
    if not clean or len(clean) not in (10, 13):
        raise HTTPException(status_code=400, detail="유효한 10자리 또는 13자리 ISBN을 입력하세요.")

    data = fetch_book_metadata(clean)
    if not data:
        raise HTTPException(status_code=404, detail="해당 ISBN에 대한 도서 서지정보를 찾을 수 없습니다.")

    return {
        "success": True,
        "type": "isbn",
        "source_site": "Google Books",
        "isbn": format_isbn_display(clean),
        "data": data
    }


@router.get("/api/papers/{paper_id}/citations")
def get_citations(paper_id: int, format: Optional[str] = None):
    paper = get_paper_by_id(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="Paper not found")
    return build_paper_citations(paper, format)

@router.get("/api/citations/presets")
def get_citation_presets():
    return {
        "presets": DEFAULT_CITATION_PRESETS,
        "sample": SAMPLE_PAPER_DATA,
        "samples": SAMPLE_PAPERS
    }

class CitationRenderRequest(BaseModel):
    template: str
    paper_id: Optional[int] = None

@router.post("/api/citations/render")
def render_citation_route(req: CitationRenderRequest, request: Request):
    target_paper = SAMPLE_PAPER_DATA
    if req.paper_id:
        # SEC-02: Protect against bibliographic metadata enumeration oracle
        verify_local_or_valid_token(request)
        p = get_paper_by_id(req.paper_id)
        if p:
            target_paper = p
    rendered = render_citation_template(target_paper, req.template)
    return {"rendered": rendered}

def _move_upload_into_papers(temp_upload_path: Path, clean_name: str, display_name: str) -> str:
    """업로드 임시 파일을 papers/ 로 옮기고 최종 파일명을 돌려준다 (LIBRARY_WRITE_LOCK 보호, 스레드풀 전용)."""
    with LIBRARY_WRITE_LOCK:
        target_path = PAPERS_DIR / clean_name

        # Handle duplicate filename if any
        counter = 1
        stem = Path(clean_name).stem
        while target_path.exists():
            clean_name = f"{stem}_{counter}.pdf"
            target_path = PAPERS_DIR / clean_name
            counter += 1

        # Windows / Google Drive / Defender 순간 파일 잠금(WinError 32) 대비 재시도 이동
        move_ok = False
        last_move_err = None
        for _attempt in range(5):
            try:
                os.replace(str(temp_upload_path), str(target_path))
                move_ok = True
                break
            except PermissionError as pe:
                last_move_err = pe
                time.sleep(0.2)
            except OSError:
                try:
                    shutil.move(str(temp_upload_path), str(target_path))
                    move_ok = True
                    break
                except PermissionError as pe2:
                    last_move_err = pe2
                    time.sleep(0.2)
                except Exception as e2:
                    last_move_err = e2
                    break
        if not move_ok:
            raise RuntimeError(f"파일 저장 이동 실패 ({display_name}): {last_move_err}")
        return clean_name


@router.post("/api/upload")
async def upload_pdf(
    request: Request,
    files: List[UploadFile] = File(...),
    collection_id: Optional[int] = Form(None),
    skip_auto_backup: bool = Form(False)
):
    # Level 3: Protect large upload pipeline against unauthenticated remote calls (SEC-01)
    verify_local_or_valid_token(request)
    if not files:
        raise HTTPException(status_code=400, detail="업로드할 PDF 파일이 없습니다.")

    PAPERS_DIR.mkdir(parents=True, exist_ok=True)
    saved_files = []
    precomputed_hashes: Dict[str, str] = {}
    skipped_duplicates = []
    failed_files = []

    for file in files:
        if not file.filename or not file.filename.lower().endswith(".pdf"):
            continue
            
        # 64KB 청크 단위 스트리밍 임시 파일 저장, 용량 제한 및 %PDF- 매직바이트/SHA-256 동시 연산 (OOM 원천 차단)
        temp_upload_path = PAPERS_DIR / f"__upload_tmp_{uuid.uuid4().hex[:8]}.tmp"
        try:
            _, computed_hash = await stream_upload_with_limit(
                upload_file=file,
                target_path=temp_upload_path,
                max_bytes=MAX_PDF_UPLOAD_BYTES,
                require_pdf_magic=True
            )

            # Check duplicate by SHA-256 hash (both existing DB and within current upload batch)
            existing = get_paper_by_hash(computed_hash)
            if (existing and existing.get("is_deleted") == 0) or (computed_hash in precomputed_hashes.values()):
                skipped_duplicates.append({
                    "filename": file.filename,
                    "existing_id": existing["id"] if existing else None,
                    "existing_title": (existing.get("title") or existing.get("filename")) if existing else file.filename
                })
                try:
                    temp_upload_path.unlink(missing_ok=True)
                except Exception:
                    pass
                continue

            clean_name = sanitize_filename(file.filename)
            if not clean_name:
                clean_name = "문헌.pdf"
            if not clean_name.lower().endswith(".pdf"):
                clean_name += ".pdf"

            # DAT-P1-05: 휴지통(delete_file=true 등) 레코드와 동일 해시/파일명 재업로드 시 휴지통 레코드 분리
            from backend.db.paper_repo import disambiguate_trashed_collision
            await run_in_threadpool(disambiguate_trashed_collision, computed_hash, clean_name)

            # PRF-01: 락 대기와 재시도 sleep 을 이벤트 루프 밖(스레드풀)에서 수행한다.
            clean_name = await run_in_threadpool(_move_upload_into_papers, temp_upload_path, clean_name, file.filename)
            saved_files.append(clean_name)
            precomputed_hashes[clean_name] = computed_hash
        except HTTPException as he:
            try:
                temp_upload_path.unlink(missing_ok=True)
            except Exception:
                pass
            if len(files) == 1:
                raise
            failed_files.append({"filename": file.filename, "error": str(he.detail), "status_code": he.status_code})
        except Exception as e:
            logger.error(f"[Upload] Error saving {file.filename}: {e}")
            failed_files.append({"filename": file.filename, "error": str(e), "status_code": 500})
            try:
                temp_upload_path.unlink(missing_ok=True)
            except Exception:
                pass
        finally:
            try:
                await file.close()
            except Exception:
                pass
            
    # Check target collection if provided
    target_col = get_collection_by_id(collection_id) if collection_id else None
    col_name = target_col.get("name") if target_col else None

    # Handle collection assignment for existing duplicates
    connected_duplicates = []
    if collection_id and target_col and skipped_duplicates:
        for dup in skipped_duplicates:
            dup_id = dup.get("existing_id")
            if dup_id:
                add_paper_to_collection(dup_id, collection_id)
                connected_duplicates.append(dup)

    if not saved_files:
        if not skip_auto_backup:
            try:
                from backend.database import maybe_create_auto_backup
                await run_in_threadpool(maybe_create_auto_backup, min_interval_sec=0, force_if_modified=True)  # PRF-01
            except Exception:
                pass
        if skipped_duplicates:
            if col_name and connected_duplicates:
                msg = f"기존 서재의 논문 {len(connected_duplicates)}편을 '{col_name}' 컬렉션에 추가했습니다. (파일 저장 중복 스킵)"
            else:
                msg = f"업로드한 {len(skipped_duplicates)}편의 파일이 이미 서재에 등록된 동일 파일(SHA-256 일치)이어서 중복 등록을 건너뛰었습니다."
            return {
                "status": "success",
                "count": 0,
                "files": [],
                "collection_id": collection_id,
                "collection_name": col_name,
                "skipped_count": len(skipped_duplicates),
                "skipped_files": skipped_duplicates,
                "connected_count": len(connected_duplicates),
                "failed_count": len(failed_files),
                "failed_files": failed_files,
                "message": msg
            }
        if failed_files:
            err_code = int(failed_files[0].get("status_code") or 500)
            err_detail = failed_files[0].get("error") or "파일 저장 중 오류가 발생했습니다."
            if err_code in (400, 413):
                raise HTTPException(status_code=err_code, detail=err_detail)
            raise HTTPException(status_code=500, detail=f"파일 저장 중 오류가 발생했습니다: {err_detail}")
        raise HTTPException(status_code=400, detail="유효한 PDF 파일이 없습니다.")
        
    # Automatically trigger scan to ensure SHA-256 hash indexing, thumbnails, and DB sync
    scan_result = await run_in_threadpool(
        scan_papers_directory,
        PAPERS_DIR,
        False,
        precomputed_hashes,
        skip_auto_backup
    )

    # Assign newly saved files to collection
    newly_assigned_count = 0
    if collection_id and target_col:
        for fn in saved_files:
            p = get_paper_by_filename(fn)
            if p:
                add_paper_to_collection(p["id"], collection_id)
                newly_assigned_count += 1
    
    if col_name:
        if connected_duplicates:
            msg = f"{len(saved_files)}편 등록 및 기존 논문 {len(connected_duplicates)}편이 '{col_name}' 컬렉션에 추가되었습니다."
        else:
            msg = f"{len(saved_files)}편의 논문을 '{col_name}' 컬렉션에 등록했습니다."
    else:
        msg = f"{len(saved_files)}편의 논문을 서가에 등록했습니다."
        if skipped_duplicates:
            msg += f" (동일 파일 {len(skipped_duplicates)}편 중복 스킵)"

    return {
        "status": "success",
        "count": len(saved_files),
        "files": saved_files,
        "collection_id": collection_id,
        "collection_name": col_name,
        "skipped_count": len(skipped_duplicates),
        "skipped_files": skipped_duplicates,
        "connected_count": len(connected_duplicates),
        "failed_count": len(failed_files),
        "failed_files": failed_files,
        "scan": scan_result,
        "message": msg
    }

@router.post("/api/scan")
def trigger_scan(force: bool = Query(False)):
    result = scan_papers_directory(PAPERS_DIR, force)
    return result

@router.post("/api/scan/smart-sync")
def trigger_smart_sync():
    """
    Lightweight directory inspection.
    Checks in 1~2ms whether papers directory has any changes.
    Only runs scan_papers_directory if files were added, deleted, renamed, or modified.
    """
    if not is_library_setup_completed() or is_library_read_only():
        return {"status": "skipped", "changed": False, "read_only": is_library_read_only()}

    has_changed = check_papers_directory_changed(PAPERS_DIR)
    if has_changed:
        scan_result = scan_papers_directory(PAPERS_DIR, False)
        return {
            "status": "success",
            "changed": True,
            "scan": scan_result
        }
    return {
        "status": "success",
        "changed": False
    }

_STATS_CACHE_LOCK = threading.Lock()
_STATS_CACHES: Dict[str, Tuple[Tuple[Any, ...], Dict[Tuple[bool, bool], Dict[str, Any]]]] = {}
_STATS_CACHE_MAX_LIBRARIES = 16


def _peek_stats_cache(db_epoch: Tuple[Any, ...], qkey: Tuple[bool, bool]) -> Optional[Dict[str, Any]]:
    if db_epoch[2] <= 0:
        return None
    db_key = str(db_epoch[0])
    with _STATS_CACHE_LOCK:
        entry = _STATS_CACHES.get(db_key)
        if entry is None or entry[0] != db_epoch:
            if len(_STATS_CACHES) >= _STATS_CACHE_MAX_LIBRARIES and db_key not in _STATS_CACHES:
                _STATS_CACHES.pop(next(iter(_STATS_CACHES)), None)
            _STATS_CACHES[db_key] = (db_epoch, {})
            return None
        cached = entry[1].get(qkey)
        return dict(cached) if cached is not None else None


def _store_stats_cache(db_epoch: Tuple[Any, ...], qkey: Tuple[bool, bool], result: Dict[str, Any]) -> None:
    if db_epoch[2] <= 0:
        return
    db_key = str(db_epoch[0])
    with _STATS_CACHE_LOCK:
        entry = _STATS_CACHES.get(db_key)
        if entry is None or entry[0] != db_epoch:
            if len(_STATS_CACHES) >= _STATS_CACHE_MAX_LIBRARIES and db_key not in _STATS_CACHES:
                _STATS_CACHES.pop(next(iter(_STATS_CACHES)), None)
            _STATS_CACHES[db_key] = (db_epoch, {qkey: dict(result)})
            return
        entry[1][qkey] = dict(result)


@router.get("/api/stats")
async def get_stats(
    include_hidden: bool = Query(False, description="Include hidden papers in stats"),
    only_hidden: bool = Query(False, description="Only hidden papers in stats")
):
    from backend.config import DB_PATH
    from backend.db.connection import get_db_cache_epoch
    db_epoch = get_db_cache_epoch(DB_PATH)
    qkey = (bool(include_hidden), bool(only_hidden))
    cached = _peek_stats_cache(db_epoch, qkey)
    if cached is not None:
        return cached

    def _compute_stats():
        agg = get_papers_aggregate_stats(include_hidden=include_hidden, only_hidden=only_hidden)
        total_size = agg["total_size_bytes"]
        return {
            "total_papers": agg["total_papers"],
            "total_size_bytes": total_size,
            "total_size_mb": round(total_size / (1024 * 1024), 2),
            "year_count": agg["year_count"],
            "uncategorized_papers": get_uncategorized_paper_count(include_hidden=include_hidden, only_hidden=only_hidden),
            "hidden_papers": get_hidden_paper_count(),
            "total_collections": len(get_collections_with_counts(include_hidden=include_hidden, only_hidden=only_hidden))
        }

    result = await run_in_threadpool(_compute_stats)
    _store_stats_cache(db_epoch, qkey, result)
    return result


@router.get("/api/tools/duplicate-hashes")
def api_get_duplicate_hashes():
    """Inspects library for papers sharing identical SHA-256 hash. (SEC-P2-01: GET is strictly read-only)."""
    groups = get_duplicate_hash_groups()
    total_dups = sum(len(g["papers"]) - 1 for g in groups)
    return {
        "status": "success",
        "groups_count": len(groups),
        "duplicate_copies_count": total_dups,
        "groups": groups
    }


@router.post("/api/tools/duplicate-hashes/rescan")
def api_rescan_duplicate_hashes():
    """Re-scans the papers directory and returns identical SHA-256 hash duplicate groups."""
    try:
        scan_papers_directory(PAPERS_DIR, force_rescan=False)
    except Exception as e:
        logger.error(f"Pre-scan error before duplicate hash check: {e}")
    groups = get_duplicate_hash_groups()
    total_dups = sum(len(g["papers"]) - 1 for g in groups)
    return {
        "status": "success",
        "groups_count": len(groups),
        "duplicate_copies_count": total_dups,
        "groups": groups
    }

@router.post("/api/tools/duplicate-hashes/resolve")
def api_resolve_duplicate_hashes(req: ResolveDuplicatesRequest):
    """Safely moves redundant duplicate copies to trash while preserving chosen primary."""
    count = bulk_soft_delete_papers(req.trash_ids)
    return {
        "status": "success",
        "keep_id": req.keep_id,
        "trashed_count": count,
        "message": f"선택한 {count}편의 중복 사본을 휴지통으로 옮겼습니다."
    }


# ==============================================================================
# Content-Aware Deduplication & Cleaner Endpoints (Plan 261017)
# ==============================================================================

from backend.services.dedup_service import (

    get_duplicate_papers, resolve_duplicate_papers, reindex_library_fingerprints
)

class DuplicatePaperResolutionItem(BaseModel):
    keep_id: int
    trash_ids: List[int]
    merge_collections: bool = True
    merge_markers: bool = True
    merge_notes: bool = True
    replace_with_clean_pdf: bool = False

class DuplicatePapersResolveRequest(BaseModel):
    resolutions: List[DuplicatePaperResolutionItem]


@router.get("/api/tools/duplicate-papers")
def api_get_duplicate_papers(
    type: str = Query("all", description="all, exact_hash, text_fingerprint, biblio"),
):
    """
    Tier 1(바이너리 바이트 일치), Tier 2(p0/p1 본문 텍스트 지문 일치/주석 차이),
    Tier 3(서지정보 일치) 중복 논문 그룹을 종합 감지하여 반환합니다.
    (SEC-P2-01: GET은 순수 조회만 수행하며, 지문 재색인은 POST /api/tools/duplicate-papers/reindex 를 사용합니다.)
    """
    return get_duplicate_papers(match_type=type, rescan=False)


@router.post("/api/tools/duplicate-papers/resolve")
def api_resolve_duplicate_papers(req: DuplicatePapersResolveRequest):
    """
    선택한 중복 사본 논문들을 휴지통으로 안전 이동하고, 사본의 컬렉션, 마커, 메모를
    유지할 원본에 합집합으로 무손실 병합합니다. (순정본 교체 옵션 지원)
    """
    res_list = [it.model_dump() if hasattr(it, "model_dump") else it.dict() for it in req.resolutions]
    return resolve_duplicate_papers(res_list)


@router.post("/api/tools/duplicate-papers/reindex")
def api_reindex_duplicate_fingerprints(limit: Optional[int] = Query(None)):
    """
    라이브러리 내 지문(text_fp)이 누락된 PDF 파일들의 텍스트 지문 및 어노테이션 상태를 백그라운드에서 인덱싱합니다.
    """
    count = reindex_library_fingerprints(limit=limit)
    return {
        "success": True,
        "indexed_count": count,
        "message": f"{count}편의 논문 지문 인덱싱이 완료되었습니다."
    }


