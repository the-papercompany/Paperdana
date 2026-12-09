import logging
logger = logging.getLogger("paperdana.routers.collections")
import os
import sys
import shutil
from datetime import datetime
from pathlib import Path
from typing import Optional, Dict, Any, List
from fastapi import APIRouter, HTTPException, Query, Request, UploadFile, File
from fastapi.responses import JSONResponse, FileResponse, Response
from urllib.parse import quote

from backend.config import (
    APP_DIR, DATA_DIR, PAPERS_DIR, ATTACHMENTS_DIR,
    DB_BACKUPS_DIR, THUMBNAILS_DIR, LIBRARY_ROOT,
    is_library_setup_completed, LIBRARY_WRITE_LOCK
)
from backend.database import (
    get_collections_with_counts, get_uncategorized_paper_count,
    get_hidden_paper_count, get_total_paper_count, list_papers, move_collection,
    create_collection, update_collection, delete_collection,
    get_collection_by_id, update_collection_notes,
    save_collection_attachment, get_collection_attachments,
    get_collection_attachment_by_id, delete_collection_attachment_by_id,
    get_collection_web_links, save_collection_web_links, normalize_external_url,
    get_paper_by_id, add_paper_to_collection, remove_paper_from_collection,
    bulk_remove_papers_all_collections, bulk_add_papers_to_collection,
    bulk_update_paper_collections, get_paper_collections, set_paper_collections,
    bulk_update_papers_metadata
)
from backend.schemas import (
    CollectionCreateRequest, CollectionUpdateRequest,
    CollectionNotesRequest, ConvertNotesAttachmentRequest,
    WebLinkItemRequest,
    BulkPaperIdsRequest, BulkPaperCollectionsUpdateRequest,
    PaperCollectionsUpdateRequest, BulkEditMetadataRequest
)
from backend.filename_engine import sanitize_attachment_filename
from backend.notes_exporter import convert_and_export_notes, sanitize_filename_part
from backend.routers.common import (

    verify_local_or_valid_token,
    is_local_same_pc, is_remote_client, DANGEROUS_ATTACHMENT_EXTS,
    _build_inline_attachment_headers, _is_attachment_file_referenced_elsewhere,
    get_attachment_block_limit_bytes, stream_upload_with_limit,
    resolve_safe_attachment_path, open_path_in_os
)

import threading
from starlette.concurrency import run_in_threadpool
router = APIRouter(tags=["Collections"])

_COLLECTIONS_CACHE_LOCK = threading.Lock()
_COLLECTIONS_CACHES: Dict[str, tuple] = {}
_COLLECTIONS_CACHE_MAX_LIBRARIES = 16


def _peek_collections_cache(db_epoch: tuple, qkey: tuple) -> Optional[Dict[str, Any]]:
    if db_epoch[2] <= 0:
        return None
    db_key = str(db_epoch[0])
    with _COLLECTIONS_CACHE_LOCK:
        entry = _COLLECTIONS_CACHES.get(db_key)
        if entry is None or entry[0] != db_epoch:
            if len(_COLLECTIONS_CACHES) >= _COLLECTIONS_CACHE_MAX_LIBRARIES and db_key not in _COLLECTIONS_CACHES:
                _COLLECTIONS_CACHES.pop(next(iter(_COLLECTIONS_CACHES)), None)
            _COLLECTIONS_CACHES[db_key] = (db_epoch, {})
            return None
        cached = entry[1].get(qkey)
        return dict(cached) if cached is not None else None


def _store_collections_cache(db_epoch: tuple, qkey: tuple, result: Dict[str, Any]) -> None:
    if db_epoch[2] <= 0:
        return
    db_key = str(db_epoch[0])
    with _COLLECTIONS_CACHE_LOCK:
        entry = _COLLECTIONS_CACHES.get(db_key)
        if entry is None or entry[0] != db_epoch:
            if len(_COLLECTIONS_CACHES) >= _COLLECTIONS_CACHE_MAX_LIBRARIES and db_key not in _COLLECTIONS_CACHES:
                _COLLECTIONS_CACHES.pop(next(iter(_COLLECTIONS_CACHES)), None)
            _COLLECTIONS_CACHES[db_key] = (db_epoch, {qkey: dict(result)})
            return
        entry[1][qkey] = dict(result)


@router.get("/api/collections")
async def api_get_collections(
    include_hidden: bool = Query(False, description="Include hidden papers in collection counts"),
    only_hidden: bool = Query(False, description="Only hidden papers in collection counts")
):
    from backend.config import DB_PATH
    from backend.db.connection import get_db_cache_epoch
    db_epoch = get_db_cache_epoch(DB_PATH)
    qkey = (bool(include_hidden), bool(only_hidden))
    cached = _peek_collections_cache(db_epoch, qkey)
    if cached is not None:
        return cached

    def _compute_collections():
        collections = get_collections_with_counts(include_hidden=include_hidden, only_hidden=only_hidden)
        uncategorized = get_uncategorized_paper_count(include_hidden=include_hidden, only_hidden=only_hidden)
        hidden_count = get_hidden_paper_count()
        total_count = hidden_count if only_hidden else get_total_paper_count(include_hidden=include_hidden)
        return {
            "collections": collections,
            "uncategorized_count": uncategorized,
            "hidden_count": hidden_count,
            "total_count": total_count
        }

    result = await run_in_threadpool(_compute_collections)
    _store_collections_cache(db_epoch, qkey, result)
    return result

@router.post("/api/collections/{collection_id}/move")
def api_move_collection(collection_id: int, direction: str = Query("up")):
    success = move_collection(collection_id, direction)
    if not success:
        raise HTTPException(status_code=400, detail="이동할 수 없습니다.")
    return {"status": "success", "id": collection_id, "direction": direction}

@router.post("/api/collections")
def api_create_collection(req: CollectionCreateRequest):
    if not req.name or not req.name.strip():
        raise HTTPException(status_code=400, detail="컬렉션 이름을 입력해주세요.")
    try:
        new_id = create_collection(
            name=req.name,
            parent_id=req.parent_id,
            icon=req.icon or "📁",
            color=req.color or "",
            description=req.description or ""
        )
        return {"status": "success", "id": new_id, "name": req.name.strip()}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))

@router.patch("/api/collections/{collection_id}")
@router.put("/api/collections/{collection_id}")
def api_update_collection(collection_id: int, req: CollectionUpdateRequest):
    try:
        update_collection(
            collection_id=collection_id,
            name=req.name,
            parent_id=req.parent_id,
            icon=req.icon,
            color=req.color,
            description=req.description,
            sort_order=req.sort_order
        )
        return {"status": "success", "id": collection_id}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))

@router.delete("/api/collections/{collection_id}")
def api_delete_collection(collection_id: int, request: Request):
    # Level 3: Protect collection deletion against unauthenticated remote calls (SEC-04)
    verify_local_or_valid_token(request)
    delete_collection(collection_id)
    return {"status": "success", "id": collection_id}

# ---------------------------------------------------------------------------
# Collection Notes & Attachments APIs
# ---------------------------------------------------------------------------

@router.get("/api/collections/{collection_id}/notes")
def api_get_collection_notes(collection_id: int):
    col = get_collection_by_id(collection_id)
    if not col:
        raise HTTPException(status_code=404, detail="컬렉션을 찾을 수 없습니다.")
    return {"collection_id": collection_id, "notes": col.get("notes") or ""}

@router.put("/api/collections/{collection_id}/notes")
def api_update_collection_notes(collection_id: int, req: CollectionNotesRequest):
    col = get_collection_by_id(collection_id)
    if not col:
        raise HTTPException(status_code=404, detail="컬렉션을 찾을 수 없습니다.")
    update_collection_notes(collection_id, req.notes)
    return {"status": "success", "collection_id": collection_id, "notes": req.notes}

@router.post("/api/collections/{collection_id}/notes/convert-attachment")
def api_convert_collection_notes_to_attachment(collection_id: int, req: ConvertNotesAttachmentRequest):
    col = get_collection_by_id(collection_id)
    if not col:
        raise HTTPException(status_code=404, detail="컬렉션을 찾을 수 없습니다.")

    notes_text = (col.get("notes") or "").strip()
    if not notes_text:
        raise HTTPException(status_code=400, detail="변환할 컬렉션 메모 내용이 없습니다.")

    format_type = req.format.lower().strip()
    if format_type not in ("txt", "md", "docx", "hwpx", "hwp"):
        raise HTTPException(status_code=400, detail=f"지원하지 않는 포맷입니다: {req.format}")

    fake_paper = {
        "title": col.get("name") or "컬렉션",
        "description": col.get("description") or "",
        "is_collection": True
    }
    try:
        export_filename, file_bytes = convert_and_export_notes(fake_paper, notes_text, format_type)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"문서 변환 중 오류가 발생했습니다: {str(e)}")

    ATTACHMENTS_DIR.mkdir(parents=True, exist_ok=True)
    timestamp = int(datetime.now().timestamp() * 1000)
    path_obj = Path(export_filename)
    stem = path_obj.stem
    ext = path_obj.suffix.lower()

    stored_filename = f"c{collection_id}_{timestamp}_{sanitize_filename_part(stem)}{ext}"
    target_path = ATTACHMENTS_DIR / stored_filename

    with open(target_path, "wb") as f:
        f.write(file_bytes)

    file_size = len(file_bytes)
    att = save_collection_attachment(
        collection_id=collection_id,
        filename=stored_filename,
        original_name=export_filename,
        file_size=file_size,
        file_ext=ext.lstrip(".")
    )

    cleared = False
    if req.clear_notes:
        update_collection_notes(collection_id, "")
        cleared = True

    all_atts = get_collection_attachments(collection_id)
    return {
        "status": "success",
        "message": f"메모를 {format_type.upper()} 연결 문서로 변환 저장 완료",
        "filename": export_filename,
        "format": format_type,
        "attachment": att,
        "attachments": all_atts,
        "clear_notes": cleared
    }

@router.get("/api/collections/{collection_id}/attachments")
def api_get_collection_attachments(collection_id: int):
    col = get_collection_by_id(collection_id)
    if not col:
        raise HTTPException(status_code=404, detail="컬렉션을 찾을 수 없습니다.")
    attachments = get_collection_attachments(collection_id)
    return {"collection_id": collection_id, "attachments": attachments}

@router.post("/api/collections/{collection_id}/attachments")
async def api_upload_collection_attachment(
    collection_id: int,
    request: Request,
    file: UploadFile = File(...)
):
    # Level 3: Protect collection attachment upload against unauthenticated remote calls (SEC-04)
    verify_local_or_valid_token(request)
    col = get_collection_by_id(collection_id)
    if not col:
        raise HTTPException(status_code=404, detail="컬렉션을 찾을 수 없습니다.")

    ATTACHMENTS_DIR.mkdir(parents=True, exist_ok=True)
    original_filename = file.filename or "attachment"
    clean_name = sanitize_attachment_filename(original_filename)
    path_obj = Path(clean_name)
    stem = path_obj.stem
    ext = path_obj.suffix.lower() or ".bin"
    if ext in DANGEROUS_ATTACHMENT_EXTS:
        raise HTTPException(status_code=400, detail=f"보안상 실행 파일 형식({ext})은 연결 문서로 업로드할 수 없습니다.")

    # Unique stored filename with 'c' prefix: c{collection_id}_{timestamp}_{stem}{ext}
    timestamp = int(datetime.now().timestamp() * 1000)
    stored_filename = f"c{collection_id}_{timestamp}_{stem}{ext}"
    target_path = ATTACHMENTS_DIR / stored_filename

    file_size, _ = await stream_upload_with_limit(
        upload_file=file,
        target_path=target_path,
        max_bytes=get_attachment_block_limit_bytes(),
        require_pdf_magic=False
    )

    att = save_collection_attachment(
        collection_id=collection_id,
        filename=stored_filename,
        original_name=original_filename,
        file_size=file_size,
        file_ext=ext.lstrip(".")
    )
    all_atts = get_collection_attachments(collection_id)
    return {"status": "success", "attachment": att, "attachments": all_atts}

@router.get("/api/collections/{collection_id}/attachments/{att_id}/view")
def api_view_collection_attachment(collection_id: int, att_id: int):
    att = get_collection_attachment_by_id(att_id)
    if not att or att.get("collection_id") != collection_id:
        raise HTTPException(status_code=404, detail="첨부 문서를 찾을 수 없습니다.")
    target_path = resolve_safe_attachment_path(ATTACHMENTS_DIR, att.get("filename"))

    media_map = {
        ".pdf": "application/pdf",
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".gif": "image/gif",
        ".webp": "image/webp",
        ".svg": "image/svg+xml",
        ".html": "text/html; charset=utf-8",
        ".htm": "text/html; charset=utf-8",
        ".txt": "text/plain; charset=utf-8",
        ".md": "text/markdown; charset=utf-8",
    }
    raw_ext = (att.get("file_ext") or Path(att.get("filename", "")).suffix or "").lower().lstrip(".")
    norm_ext = f".{raw_ext}" if raw_ext else ""
    media_type = media_map.get(norm_ext, "application/octet-stream")
    encoded_name = quote(att["original_name"])
    return FileResponse(
        str(target_path),
        media_type=media_type,
        headers=_build_inline_attachment_headers(encoded_name, norm_ext)
    )

@router.get("/api/collections/{collection_id}/attachments/{att_id}/download")
def api_download_collection_attachment(collection_id: int, att_id: int):
    att = get_collection_attachment_by_id(att_id)
    if not att or att.get("collection_id") != collection_id:
        raise HTTPException(status_code=404, detail="첨부 문서를 찾을 수 없습니다.")
    target_path = resolve_safe_attachment_path(ATTACHMENTS_DIR, att.get("filename"))

    encoded_name = quote(att["original_name"])
    return FileResponse(
        str(target_path),
        filename=att["original_name"],
        media_type="application/octet-stream",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{encoded_name}"}
    )

@router.post("/api/collections/{collection_id}/attachments/{att_id}/open-system")
def api_open_collection_attachment_system(collection_id: int, att_id: int, request: Request):
    if not is_local_same_pc(request):
        raise HTTPException(status_code=403, detail="서버 로컬 프로그램으로 열기는 서버 PC 접속 시에만 사용할 수 있습니다.")
    att = get_collection_attachment_by_id(att_id)
    if not att or att.get("collection_id") != collection_id:
        raise HTTPException(status_code=404, detail="첨부 문서를 찾을 수 없습니다.")
    target_path = resolve_safe_attachment_path(ATTACHMENTS_DIR, att.get("filename"))
    if target_path.suffix.lower() in DANGEROUS_ATTACHMENT_EXTS:
        raise HTTPException(status_code=400, detail="보안상 실행 파일 형식은 직접 실행할 수 없습니다.")

    try:
        open_path_in_os(target_path)
        return {"status": "success", "message": "시스템 기본 프로그램으로 열었습니다."}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"파일 열기 실패: {str(e)}")

@router.delete("/api/collections/{collection_id}/attachments/{att_id}")
def api_delete_collection_attachment(collection_id: int, att_id: int, request: Request):
    # Level 3: Protect collection attachment deletion against unauthenticated remote calls (SEC-04)
    verify_local_or_valid_token(request)
    existing = get_collection_attachment_by_id(att_id)
    if not existing or existing.get("collection_id") != collection_id:
        raise HTTPException(status_code=404, detail="삭제할 첨부 문서를 찾을 수 없습니다.")
    att = delete_collection_attachment_by_id(att_id)
    if not att:
        raise HTTPException(status_code=404, detail="삭제할 첨부 문서를 찾을 수 없습니다.")
    stored_name = Path(str(att.get("filename") or "")).name
    if stored_name and not _is_attachment_file_referenced_elsewhere(stored_name):
        target_path = ATTACHMENTS_DIR / stored_name
        if target_path.exists():
            try:
                target_path.unlink()
            except Exception as e:
                logger.error(f"Warning: Failed to delete disk collection attachment file {target_path}: {e}")
    all_atts = get_collection_attachments(collection_id)
    return {"status": "success", "attachments": all_atts}


# ---------------------------------------------------------------------------
# Collection Web Links APIs (Parity with /api/papers/{paper_id}/web-links)
# ---------------------------------------------------------------------------

@router.get("/api/collections/{collection_id}/web-links")
def api_get_collection_web_links(collection_id: int):
    col = get_collection_by_id(collection_id)
    if not col:
        raise HTTPException(status_code=404, detail="컬렉션을 찾을 수 없습니다.")
    return {"links": get_collection_web_links(collection_id)}


@router.post("/api/collections/{collection_id}/web-links")
def api_add_collection_web_link(collection_id: int, req: WebLinkItemRequest):
    raw_url = (req.url or "").strip()
    if not raw_url:
        raise HTTPException(status_code=400, detail="URL cannot be empty")
    try:
        url = normalize_external_url(raw_url, reject_invalid=True)
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))
    if not url:
        raise HTTPException(status_code=400, detail="URL cannot be empty")

    with LIBRARY_WRITE_LOCK:
        col = get_collection_by_id(collection_id)
        if not col:
            raise HTTPException(status_code=404, detail="컬렉션을 찾을 수 없습니다.")
        links = get_collection_web_links(collection_id)
        next_id = max([int(l.get("id", 0) or 0) for l in links], default=0) + 1
        links.append({
            "id": next_id,
            "url": url,
            "title": (req.title or "").strip() or "외부 웹 링크",
        })
        save_collection_web_links(collection_id, links)
    return {"status": "success", "links": links}


@router.put("/api/collections/{collection_id}/web-links/{link_id}")
def api_edit_collection_web_link(collection_id: int, link_id: int, req: WebLinkItemRequest):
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
        col = get_collection_by_id(collection_id)
        if not col:
            raise HTTPException(status_code=404, detail="컬렉션을 찾을 수 없습니다.")
        links = get_collection_web_links(collection_id)
        found = False
        for item in links:
            if item.get("id") == link_id:
                if normalized_new_url is not None:
                    item["url"] = normalized_new_url
                if req.title is not None:
                    item["title"] = req.title.strip()
                found = True
                break
        if not found:
            raise HTTPException(status_code=404, detail="Web link not found")
        save_collection_web_links(collection_id, links)
    return {"status": "success", "links": links}


@router.delete("/api/collections/{collection_id}/web-links/{link_id}")
def api_delete_collection_web_link(collection_id: int, link_id: int):
    with LIBRARY_WRITE_LOCK:
        col = get_collection_by_id(collection_id)
        if not col:
            raise HTTPException(status_code=404, detail="컬렉션을 찾을 수 없습니다.")
        links = [l for l in get_collection_web_links(collection_id) if l.get("id") != link_id]
        save_collection_web_links(collection_id, links)
    return {"status": "success", "links": links}

@router.post("/api/papers/bulk/collections")
def api_bulk_update_paper_collections(req: BulkPaperCollectionsUpdateRequest):
    res = bulk_update_paper_collections(
        paper_ids=req.paper_ids,
        add_collection_ids=req.add_collection_ids or [],
        remove_collection_ids=req.remove_collection_ids or []
    )
    return {"status": "success", "result": res}

@router.get("/api/papers/{paper_id}/collections")
def api_get_paper_collections(paper_id: int):
    paper = get_paper_by_id(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="Paper not found")
    return {"collections": paper.get("collections", [])}

@router.post("/api/papers/{paper_id}/collections")
@router.put("/api/papers/{paper_id}/collections")
def api_set_paper_collections(paper_id: int, req: PaperCollectionsUpdateRequest):
    paper = get_paper_by_id(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="Paper not found")
    set_paper_collections(paper_id, req.collection_ids)
    updated = get_paper_by_id(paper_id)
    return {"status": "success", "collections": updated.get("collections", [])}

@router.post("/api/papers/bulk/metadata")
def api_bulk_update_metadata(req: BulkEditMetadataRequest, request: Request):
    if not req.paper_ids:
        raise HTTPException(status_code=400, detail="paper_ids is required")
    if not req.fields and not req.sync_pdf_metadata:
        raise HTTPException(status_code=400, detail="fields or sync_pdf_metadata is required")
    if req.sync_pdf_metadata:
        # SEC-03: 원본 PDF 바이트 직접 수정(sync_pdf_metadata)은 Level 3-a 인가 적용
        verify_local_or_valid_token(request)
        from backend.routers.common import require_capability
        require_capability(request, "upload_pdf")
        
    count = 0
    if req.fields:
        count = bulk_update_papers_metadata(req.paper_ids, req.fields)
    else:
        count = len(req.paper_ids)

    synced_count = 0
    skipped_count = 0
    skipped_details = []

    if req.sync_pdf_metadata:
        from pathlib import Path
        from backend.database import get_paper_by_id
        from backend.pdf_metadata_engine import inject_metadata_to_pdf
        from backend.db.paper_repo import update_paper_pdf_meta_sync, update_paper_pdf_meta_status

        for pid in req.paper_ids:
            paper = get_paper_by_id(pid)
            if not paper or not paper.get("filepath"):
                skipped_count += 1
                skipped_details.append({"paper_id": pid, "reason": "not_found"})
                continue

            from backend.config import resolve_library_path
            raw_fp = paper.get("filepath") or ""
            pdf_path = None
            try:
                resolved = resolve_library_path(raw_fp)
                if resolved and resolved.is_file():
                    pdf_path = resolved
            except Exception:
                pass
            if not pdf_path or not pdf_path.is_file():
                skipped_count += 1
                skipped_details.append({"paper_id": pid, "reason": "missing_file"})
                continue

            from backend.config import LIBRARY_WRITE_LOCK
            with LIBRARY_WRITE_LOCK:
                success, status, new_hash, new_mtime = inject_metadata_to_pdf(pdf_path, paper)
                if success and new_hash and new_mtime:
                    update_paper_pdf_meta_sync(pid, pdf_path.stat().st_size, new_hash, new_mtime, "synced")
                    synced_count += 1
                else:
                    update_paper_pdf_meta_status(pid, status)
                    skipped_count += 1
                    skipped_details.append({"paper_id": pid, "reason": status, "title": paper.get("title")})

    return {
        "status": "success",
        "count": count,
        "pdf_meta_synced_count": synced_count,
        "pdf_meta_skipped_count": skipped_count,
        "pdf_meta_skipped_details": skipped_details
    }


@router.post("/api/collections/uncategorized/papers/bulk")
def api_bulk_remove_papers_all_collections(req: BulkPaperIdsRequest):
    count = bulk_remove_papers_all_collections(req.paper_ids)
    return {"status": "success", "count": count}

@router.post("/api/collections/{collection_id}/papers/bulk")
def api_bulk_add_papers_to_collection(collection_id: int, req: BulkPaperIdsRequest):
    count = bulk_add_papers_to_collection(req.paper_ids, collection_id)
    return {"status": "success", "count": count, "collection_id": collection_id}

@router.post("/api/collections/{collection_id}/papers/{paper_id}")
def api_add_paper_to_collection(collection_id: int, paper_id: int):
    paper = get_paper_by_id(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="Paper not found")
    add_paper_to_collection(paper_id, collection_id)
    return {"status": "success", "paper_id": paper_id, "collection_id": collection_id}

@router.delete("/api/collections/{collection_id}/papers/{paper_id}")
def api_remove_paper_from_collection(collection_id: int, paper_id: int):
    remove_paper_from_collection(paper_id, collection_id)
    return {"status": "success", "paper_id": paper_id, "collection_id": collection_id}

