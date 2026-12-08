"""
Paperdana Bibliographic & Package Import Router
Provides endpoints for Dry-Run Diff verification and atomic committing of
RIS, BibTeX, Spreadsheet (CSV/Excel), and Paperdana Package (.zip v2) files.
"""

import tempfile
from pathlib import Path
from typing import List, Dict, Any, Optional
from fastapi import APIRouter, Request, UploadFile, File, Body, HTTPException
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool

from backend.routers.common import require_capability, verify_local_or_valid_token
from backend.services.biblio_service import (
    parse_ris_content, parse_bibtex_content, parse_sheet_bytes,
    dry_run_import_records, commit_import_items
)
from backend.services.package_importer import (
    StagingCapacityError,
    check_staging_capacity,
    stage_and_dry_run_package,
    commit_staged_package,
    discard_staged_package,
)

router = APIRouter(prefix="/api/import", tags=["Imports"])

MAX_IMPORT_PAYLOAD_BYTES = 20 * 1024 * 1024  # 20 MB upper bound for biblio import files (SEC-06)
MAX_PACKAGE_UPLOAD_BYTES = 1024 * 1024 * 1024  # 1 GB upper bound for Paperdana package (.zip) upload


async def _read_upload_bounded(upload_file: UploadFile, max_bytes: int = MAX_IMPORT_PAYLOAD_BYTES) -> bytes:
    buf = bytearray()
    while True:
        chunk = await upload_file.read(65536)
        if not chunk:
            break
        buf.extend(chunk)
        if len(buf) > max_bytes:
            raise HTTPException(
                status_code=413,
                detail=f"가져오기 파일 크기가 허용 한도({max_bytes // (1024 * 1024)}MB)를 초과했습니다."
            )
    return bytes(buf)


class CommitImportRequest(BaseModel):
    items: List[Dict[str, Any]]


# ==============================================================================
# RIS Import Endpoints
# ==============================================================================

async def _extract_text_from_request(request: Request) -> str:
    cl_header = request.headers.get("content-length")
    if cl_header:
        try:
            if int(cl_header) > MAX_IMPORT_PAYLOAD_BYTES:
                raise HTTPException(status_code=413, detail="가져오기 요청 크기가 허용 한도(20MB)를 초과했습니다.")
        except ValueError:
            pass

    content_type = request.headers.get("content-type", "")
    if "multipart/form-data" in content_type:
        form = await request.form()
        uploaded_file = form.get("file")
        if uploaded_file and hasattr(uploaded_file, "read"):
            b = await _read_upload_bounded(uploaded_file, MAX_IMPORT_PAYLOAD_BYTES)
            return b.decode("utf-8-sig", errors="replace")
        if "content" in form:
            text_val = str(form["content"])
            if len(text_val.encode("utf-8", errors="ignore")) > MAX_IMPORT_PAYLOAD_BYTES:
                raise HTTPException(status_code=413, detail="가져오기 텍스트 크기가 허용 한도(20MB)를 초과했습니다.")
            return text_val
    elif "application/json" in content_type:
        body_bytes = await request.body()
        if len(body_bytes) > MAX_IMPORT_PAYLOAD_BYTES:
            raise HTTPException(status_code=413, detail="가져오기 요청 크기가 허용 한도(20MB)를 초과했습니다.")
        try:
            import json
            body = json.loads(body_bytes.decode("utf-8-sig", errors="replace"))
            if isinstance(body, dict):
                return str(body.get("content", ""))
            return str(body)
        except Exception:
            return body_bytes.decode("utf-8-sig", errors="replace")
    body_bytes = await request.body()
    if len(body_bytes) > MAX_IMPORT_PAYLOAD_BYTES:
        raise HTTPException(status_code=413, detail="가져오기 요청 크기가 허용 한도(20MB)를 초과했습니다.")
    return body_bytes.decode("utf-8-sig", errors="replace")


@router.post("/ris/dry-run")
async def api_dry_run_ris(request: Request):
    # Level 2/3: Protect RIS dry-run parsing CPU and database diff leakage against unauthenticated remote calls (SEC-08)
    verify_local_or_valid_token(request)
    """
    Parses RIS text or uploaded .ris file and returns a field-level Dry-Run Diff
    against existing papers without modifying the database.
    """
    text_content = await _extract_text_from_request(request)
    if not text_content.strip():
        raise HTTPException(status_code=400, detail="RIS 내용이 비어 있습니다.")

    records = parse_ris_content(text_content)
    if not records:
        raise HTTPException(status_code=400, detail="유효한 RIS 레코드를 파싱할 수 없습니다.")

    diff_result = dry_run_import_records(records)
    return diff_result


@router.post("/ris/commit")
def api_commit_ris(request: Request, req: CommitImportRequest):
    """
    Applies validated RIS import items into the database in an atomic transaction.
    """
    verify_local_or_valid_token(request)
    if not req.items:
        raise HTTPException(status_code=400, detail="반영할 항목(items)이 비어 있습니다.")

    res = commit_import_items(req.items)
    return res


# ==============================================================================
# BibTeX Import Endpoints
# ==============================================================================

@router.post("/bibtex/dry-run")
async def api_dry_run_bibtex(request: Request):
    # Level 2/3: Protect BibTeX dry-run parsing CPU and database diff leakage against unauthenticated remote calls (SEC-08)
    verify_local_or_valid_token(request)
    """
    Parses BibTeX text or uploaded .bib file and returns a field-level Dry-Run Diff
    against existing papers without modifying the database.
    """
    text_content = await _extract_text_from_request(request)
    if not text_content.strip():
        raise HTTPException(status_code=400, detail="BibTeX 내용이 비어 있습니다.")

    records = parse_bibtex_content(text_content)
    if not records:
        raise HTTPException(status_code=400, detail="유효한 BibTeX 레코드를 파싱할 수 없습니다.")

    diff_result = dry_run_import_records(records)
    return diff_result


@router.post("/bibtex/commit")
def api_commit_bibtex(request: Request, req: CommitImportRequest):
    """
    Applies validated BibTeX import items into the database in an atomic transaction.
    """
    verify_local_or_valid_token(request)
    if not req.items:
        raise HTTPException(status_code=400, detail="반영할 항목(items)이 비어 있습니다.")

    res = commit_import_items(req.items)
    return res


# ==============================================================================
# Spreadsheet (CSV / Excel) Import Endpoints
# ==============================================================================

@router.post("/sheet/dry-run")
async def api_dry_run_sheet(
    request: Request,
    file: UploadFile = File(...)
):
    # Level 2/3: Protect Sheet dry-run parsing CPU and database diff leakage against unauthenticated remote calls (SEC-08)
    verify_local_or_valid_token(request)
    """
    Parses an uploaded CSV or XLSX spreadsheet and returns a field-level Dry-Run Diff
    with Paperdana_ID/UID mapping and new record detection.
    """
    if not file.filename:
        raise HTTPException(status_code=400, detail="파일명이 존재하지 않습니다.")

    fname_lower = file.filename.lower()
    if not (fname_lower.endswith(".csv") or fname_lower.endswith(".xlsx")):
        raise HTTPException(status_code=400, detail="지원하지 않는 파일 형식입니다. .csv 또는 .xlsx 파일만 업로드할 수 있습니다.")

    file_bytes = await _read_upload_bounded(file, MAX_IMPORT_PAYLOAD_BYTES)
    if not file_bytes:
        raise HTTPException(status_code=400, detail="업로드된 파일 내용이 비어 있습니다.")

    records = parse_sheet_bytes(file_bytes, file.filename)
    if not records:
        raise HTTPException(status_code=400, detail="유효한 서지 데이터 행을 찾을 수 없습니다. 컬럼 헤더를 확인해 주세요.")

    diff_result = dry_run_import_records(records)
    return diff_result


@router.post("/sheet/commit")
def api_commit_sheet(request: Request, req: CommitImportRequest):
    """
    Applies validated spreadsheet import items into the database in an atomic transaction.
    """
    verify_local_or_valid_token(request)
    if not req.items:
        raise HTTPException(status_code=400, detail="반영할 항목(items)이 비어 있습니다.")

    res = commit_import_items(req.items)
    return res


# ==============================================================================
# Paperdana Package (.zip v2) Import Endpoints
# ==============================================================================

class CommitPackageRequest(BaseModel):
    token: str
    selected_indices: Optional[List[int]] = None
    duplicate_policy: str = "skip"        # "skip" | "merge" | "copy"
    collection_mode: str = "keep_source"  # "keep_source" | "target_collection" | "uncategorized"
    target_collection_id: Optional[int] = None


@router.post("/package/dry-run")
async def api_dry_run_package(
    request: Request,
    file: UploadFile = File(...),
):
    """
    Uploads a Paperdana Package (.zip) into temporary staging, validates security & manifest,
    and returns a duplicate-aware preview without modifying the active library. (Level 3-a)
    """
    verify_local_or_valid_token(request)
    require_capability(request, "upload_pdf")
    require_capability(request, "edit_biblio")
    if not file.filename or not file.filename.lower().endswith(".zip"):
        raise HTTPException(status_code=400, detail=".zip 확장자의 Paperdana 패키지 파일만 업로드할 수 있습니다.")

    try:
        check_staging_capacity()
    except StagingCapacityError as cap_err:
        raise HTTPException(status_code=429, detail=str(cap_err))

    tmp_file = tempfile.NamedTemporaryFile(prefix="paperdana_pkg_stage_", suffix=".zip", delete=False)
    tmp_path = Path(tmp_file.name)
    tmp_file.close()

    total_written = 0
    try:
        with open(tmp_path, "wb") as out_f:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                total_written += len(chunk)
                if total_written > MAX_PACKAGE_UPLOAD_BYTES:
                    raise HTTPException(
                        status_code=413,
                        detail="패키지 파일 크기가 허용 한도(1GB)를 초과했습니다.",
                    )
                out_f.write(chunk)
        if total_written == 0:
            raise HTTPException(status_code=400, detail="업로드된 패키지 파일이 비어 있습니다.")

        preview = await run_in_threadpool(stage_and_dry_run_package, tmp_path, file.filename)
        return preview
    except HTTPException:
        tmp_path.unlink(missing_ok=True)
        raise
    except StagingCapacityError as cap_err:
        tmp_path.unlink(missing_ok=True)
        raise HTTPException(status_code=429, detail=str(cap_err))
    except ValueError as ve:
        tmp_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail=str(ve))
    except Exception as exc:
        tmp_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail=f"패키지 분석 실패: {exc}")


@router.post("/package/commit")
async def api_commit_package(request: Request, req: CommitPackageRequest):
    """
    Atomically imports selected papers/collections/attachments from a staged package (.zip). (Level 3-a)
    """
    verify_local_or_valid_token(request)
    require_capability(request, "upload_pdf")
    require_capability(request, "edit_biblio")
    try:
        return await run_in_threadpool(
            commit_staged_package,
            req.token,
            req.selected_indices,
            req.duplicate_policy,
            req.collection_mode,
            req.target_collection_id,
        )
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))
    except RuntimeError as re_err:
        raise HTTPException(status_code=409, detail=str(re_err))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"패키지 가져오기 실패: {exc}")


@router.delete("/package/stage/{token}")
def api_discard_package_stage(token: str, request: Request):
    """Cleans up a temporary staged package when the user cancels the preview modal. (Level 3-a)"""
    verify_local_or_valid_token(request)
    removed = discard_staged_package(token)
    return {"status": "ok", "discarded": removed}
