import os
import io
import re
import csv
import zipfile
import tempfile
from pathlib import Path
from datetime import datetime
from urllib.parse import quote
from typing import Optional, Dict, Any, List, Tuple
from contextlib import closing
from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse
from starlette.background import BackgroundTask
from backend.citation_engine import DEFAULT_CITATION_PRESETS
from backend.filename_engine import DEFAULT_FILENAME_PRESETS

from backend.config import (
    LIBRARY_ROOT, PAPERS_DIR, resolve_library_path,
    get_active_library_id, get_active_library_name
)
from backend.database import (
    get_connection, get_paper_by_id, list_papers,
    get_collection_by_id, get_collection_with_descendants,
    get_all_settings, get_collections_with_counts
)
from backend.services.package_manifest import (
    MANIFEST_FILENAME,
    build_package_manifest,
    serialize_manifest,
)
from backend.package_exporter import map_paper_to_row
from backend.excel_exporter import export_rows_xlsx
from backend.package_exporter import (
    generate_root_index_excel, package_paper_into_zip,
    package_collection_header_assets, stream_file_in_chunks,
    get_paper_stem_safe
)
from backend.schemas import BulkExportRequest
from backend.services.biblio_service import export_papers_to_ris, export_papers_to_bibtex

router = APIRouter(tags=["Exports"])

def _map_paper_to_row(paper: Dict[str, Any]) -> Tuple[List[str], List[Any]]:
    return map_paper_to_row(paper)

def _sanitize_csv_cell(val: Any) -> str:
    """CSV 수식 인젝션(Formula Injection) 방어: 선행 공백/개행/탭 이후 =, +, -, @ 로 시작하는 셀 앞에 작은따옴표(')를 부착합니다."""
    if val is None:
        return ""
    s = str(val)
    stripped = s.lstrip("\r\n\t ")
    if (s and s[0] in ("\t", "\r", "\n")) or (stripped and stripped[0] in ("=", "+", "-", "@")):
        return "'" + s
    return s

@router.get("/api/export/biblio")
def export_biblio_dataset(
    scope: str = Query("all", description="all, collection, uncategorized"),
    collection_id: Optional[int] = Query(None),
    format: str = Query("xlsx", description="xlsx, csv, ris, bib"),
    include_sub: bool = Query(True),
    include_hidden: bool = Query(True),
    include_notes: bool = Query(False, description="간단 메모 포함 여부 (기본값: False)")
):
    """
    서재 또는 특정 컬렉션의 모든 논문 메타데이터를 XLSX 또는 CSV로 일괄 내보냅니다.
    """
    target_name = "전체서재"
    if scope == "collection" and collection_id:
        col = get_collection_by_id(collection_id)
        if col:
            target_name = re.sub(r'[\\/*?:"<>|]', "_", col.get("name", "컬렉션")).strip()[:30]
        papers = list_papers(collection_id=collection_id, include_subcollections=include_sub, include_hidden=include_hidden)
    elif scope == "uncategorized":
        target_name = "미분류"
        papers = list_papers(uncategorized=True, include_hidden=include_hidden)
    else:
        papers = list_papers(include_hidden=include_hidden)

    now_str = datetime.now().strftime("%Y%m%d_%H%M%S")
    headers = []
    rows = []
    for p in papers:
        p_row = dict(p)
        if not include_notes:
            p_row["notes"] = ""
        h, v = _map_paper_to_row(p_row)
        if not headers:
            headers = h
        rows.append(v)

    if not headers:
        dummy_h, _ = _map_paper_to_row({})
        headers = dummy_h

    fmt_lower = format.lower()
    if fmt_lower == "ris":
        out_filename = f"Paperdana_{target_name}_서지정보_{now_str}.ris"
        ris_text = export_papers_to_ris(papers, include_notes=include_notes)
        file_bytes = ris_text.encode("utf-8")
        media_type = "application/x-research-info-systems; charset=utf-8"
    elif fmt_lower in ("bib", "bibtex"):
        out_filename = f"Paperdana_{target_name}_서지정보_{now_str}.bib"
        bib_text = export_papers_to_bibtex(papers, include_notes=include_notes)
        file_bytes = bib_text.encode("utf-8")
        media_type = "application/x-bibtex; charset=utf-8"
    elif fmt_lower == "csv":
        out_filename = f"Paperdana_{target_name}_서지정보_{now_str}.csv"
        buf = io.StringIO()
        buf.write("\ufeff")  # UTF-8 BOM for Microsoft Excel Korean compatibility
        writer = csv.writer(buf)
        writer.writerow(headers)
        for r in rows:
            writer.writerow([_sanitize_csv_cell(cell) for cell in r])
        file_bytes = buf.getvalue().encode("utf-8")
        media_type = "text/csv; charset=utf-8"
    else:
        out_filename = f"Paperdana_{target_name}_서지정보_{now_str}.xlsx"
        file_bytes = export_rows_xlsx(headers, rows, sheet_name=target_name[:31])
        media_type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

    encoded_name = quote(out_filename)
    return Response(
        content=file_bytes,
        media_type=media_type,
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{encoded_name}"}
    )


@router.get("/api/export/ris")
def export_ris_dataset(
    scope: str = Query("all", description="all, collection, uncategorized"),
    collection_id: Optional[int] = Query(None),
    include_sub: bool = Query(True),
    include_hidden: bool = Query(True),
    include_notes: bool = Query(False)
):
    """서재 또는 특정 컬렉션의 모든 논문 메타데이터를 .ris 포맷으로 일괄 내보냅니다."""
    return export_biblio_dataset(
        scope=scope, collection_id=collection_id, format="ris",
        include_sub=include_sub, include_hidden=include_hidden, include_notes=include_notes
    )


@router.get("/api/export/bibtex")
def export_bibtex_dataset(
    scope: str = Query("all", description="all, collection, uncategorized"),
    collection_id: Optional[int] = Query(None),
    include_sub: bool = Query(True),
    include_hidden: bool = Query(True),
    include_notes: bool = Query(False)
):
    """서재 또는 특정 컬렉션의 모든 논문 메타데이터를 .bib 포맷으로 일괄 내보냅니다."""
    return export_biblio_dataset(
        scope=scope, collection_id=collection_id, format="bib",
        include_sub=include_sub, include_hidden=include_hidden, include_notes=include_notes
    )


@router.get("/api/export/pdf-zip")
def export_pdf_zip_archive(
    scope: str = Query("all", description="all, collection, uncategorized"),
    collection_id: Optional[int] = Query(None),
    include_sub: bool = Query(True)
):
    """
    서재 전체 또는 특정 컬렉션의 실제 PDF 파일들을 ZIP 단일 압축 파일로 일괄 다운로드합니다.
    (SEC-03 / D-3: 대량 반출은 Level 2 일반 등급으로 통일 — 원격 잠금·세션 인증은 미들웨어가 강제)
    """
    target_name = "전체서재"
    if scope == "collection" and collection_id:
        col = get_collection_by_id(collection_id)
        if col:
            target_name = re.sub(r'[\\/*?:"<>|]', "_", col.get("name", "컬렉션")).strip()[:30]
        papers = list_papers(collection_id=collection_id, include_subcollections=include_sub, include_hidden=True)
    elif scope == "uncategorized":
        target_name = "미분류"
        papers = list_papers(uncategorized=True, include_hidden=True)
    else:
        papers = list_papers(include_hidden=True)

    with tempfile.NamedTemporaryFile(prefix="paperdana_export_", suffix=".zip", delete=False) as tmp:
        tmp_path = Path(tmp.name)

    valid_file_count = 0
    used_arcnames = set()

    try:
        with zipfile.ZipFile(tmp_path, "w", zipfile.ZIP_DEFLATED) as zf:
            for p in papers:
                if not p.get("filepath"):
                    continue
                pdf_path = resolve_library_path(p["filepath"])
                if pdf_path and pdf_path.exists() and pdf_path.is_file():
                    raw_name = p.get("filename") or pdf_path.name
                    clean_name = Path(raw_name).name
                    if not clean_name or clean_name in (".", ".."):
                        clean_name = f"paper_{p.get('id', valid_file_count)}.pdf"
                    arcname = clean_name
                    if arcname in used_arcnames:
                        arcname = f"{p.get('id', valid_file_count)}_{clean_name}"
                    used_arcnames.add(arcname)

                    zf.write(str(pdf_path), arcname=arcname)
                    valid_file_count += 1
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise

    if valid_file_count == 0:
        tmp_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail="선택한 범위에 다운로드할 수 있는 유효한 PDF 파일이 없습니다.")

    now_str = datetime.now().strftime("%Y%m%d_%H%M%S")
    out_filename = f"Paperdana_{target_name}_PDF_{now_str}.zip"
    encoded_name = quote(out_filename)

    return StreamingResponse(
        stream_file_in_chunks(tmp_path),
        media_type="application/zip",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{encoded_name}"},
        background=BackgroundTask(tmp_path.unlink, missing_ok=True)
    )

# ==============================================================================
# Research Document Attachment & Export Helpers
# ==============================================================================
from backend.routers.common import (
    _is_attachment_file_referenced_elsewhere,
    _build_inline_attachment_headers,
    _get_active_export_templates
)

@router.post("/api/export/papers")
def api_bulk_export_papers(req: BulkExportRequest):
    # SEC-03 / D-3: 대량 반출은 Level 2 일반 등급으로 통일 (원격 잠금·세션 인증은 미들웨어가 강제)
    if not req.paper_ids:
        raise HTTPException(status_code=400, detail="선택된 논문이 없습니다.")

    papers = []
    for pid in req.paper_ids:
        p = get_paper_by_id(pid)
        if p:
            papers.append(p)

    if not papers:
        raise HTTPException(status_code=400, detail="유효한 논문이 없습니다.")

    fn_tpl, cite_tpl = _get_active_export_templates()
    now_str = datetime.now().strftime("%Y%m%d_%H%M%S")
    download_mode = req.type.lower() if req.type else "package"

    with tempfile.NamedTemporaryFile(prefix="paperdana_export_", suffix=".zip", delete=False) as tmp:
        tmp_path = Path(tmp.name)

    try:
        with zipfile.ZipFile(tmp_path, "w", zipfile.ZIP_DEFLATED) as zf:
            if download_mode == "pdf":
                used_arcnames = set()
                for p in papers:
                    if not p.get("filepath"):
                        continue
                    pdf_path = resolve_library_path(p["filepath"])
                    if pdf_path and pdf_path.exists() and pdf_path.is_file():
                        stem_safe = get_paper_stem_safe(p, template=fn_tpl, max_len=75)
                        arcname = f"{stem_safe}.pdf"
                        counter = 1
                        while arcname.lower() in used_arcnames:
                            arcname = f"{stem_safe} ({counter}).pdf"
                            counter += 1
                        used_arcnames.add(arcname.lower())
                        zf.write(str(pdf_path), arcname=arcname)
                out_filename = f"Paperdana_선택_{len(papers)}편_PDF_{now_str}.zip"
            else:
                # 루트에 서지 색인 엑셀 동봉
                excel_bytes = generate_root_index_excel(papers, sheet_name="선택_논문_서지목록")
                excel_filename = f"[선택 논문 목록 및 서지정보] {len(papers)}편 - {now_str}.xlsx"
                zf.writestr(excel_filename, excel_bytes)

                used_stems = set()
                manifest_papers: List[Dict[str, Any]] = []
                manifest_collections: List[Dict[str, Any]] = []
                referenced_col_ids: set = set()
                with closing(get_connection()) as pkg_conn:
                    for p in papers:
                        package_paper_into_zip(
                            zf=zf,
                            paper=p,
                            base_folder="",
                            as_subfolder=True,  # 다수 논문 패키지는 논문별 폴더 격리
                            filename_template=fn_tpl,
                            active_citation_template=cite_tpl,
                            used_stems=used_stems,
                            conn=pkg_conn,
                            manifest_papers=manifest_papers,
                        )
                    for mp in manifest_papers:
                        referenced_col_ids.update(mp.get("collection_orig_ids") or [])
                    if referenced_col_ids:
                        all_cols = get_collections_with_counts(include_hidden=True)
                        col_by_id = {c["id"]: c for c in all_cols}
                        needed_ids = set(referenced_col_ids)
                        # Include ancestor chain for hierarchy fidelity
                        stack = list(referenced_col_ids)
                        while stack:
                            cid = stack.pop()
                            c_obj = col_by_id.get(cid)
                            if c_obj and c_obj.get("parent_id") and c_obj["parent_id"] not in needed_ids:
                                needed_ids.add(c_obj["parent_id"])
                                stack.append(c_obj["parent_id"])
                        from backend.services.package_manifest import build_collection_manifest_entry
                        for c_obj in all_cols:
                            if c_obj["id"] in needed_ids:
                                manifest_collections.append(build_collection_manifest_entry(c_obj))

                manifest = build_package_manifest(
                    scope="papers",
                    papers=manifest_papers,
                    collections=manifest_collections,
                    source_library_id=get_active_library_id() or "",
                    source_library_name=get_active_library_name() or "",
                )
                zf.writestr(MANIFEST_FILENAME, serialize_manifest(manifest))
                out_filename = f"Paperdana_선택_{len(papers)}편_패키지_{now_str}.zip"
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise

    encoded_name = quote(out_filename)
    return StreamingResponse(
        stream_file_in_chunks(tmp_path),
        media_type="application/zip",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{encoded_name}"},
        background=BackgroundTask(tmp_path.unlink, missing_ok=True)
    )


@router.get("/api/export/collections/{collection_id}")
def api_export_collection(
    collection_id: int,
    type: str = Query("package", description="pdf, package"),
    include_sub: bool = Query(True),
    include_hidden: Optional[bool] = Query(None, description="숨김 논문 포함 여부 (미지정 시 서재 설정 따름)"),
):
    col = get_collection_by_id(collection_id)
    if not col:
        raise HTTPException(status_code=404, detail="컬렉션을 찾을 수 없습니다.")

    col_name = str(col.get("name") or "컬렉션").strip()
    safe_col_name = re.sub(r'[\\/*?:"<>|\x00-\x1f]', '', col_name).strip(' .') or "컬렉션"
    if include_hidden is None:
        settings = get_all_settings()
        hidden_mode = str(settings.get("hidden_papers_mode") or "").lower()
        resolved_hidden = (hidden_mode in ("show", "only")) or bool(settings.get("show_hidden_papers"))
    else:
        resolved_hidden = bool(include_hidden)
    papers = list_papers(collection_id=collection_id, include_subcollections=include_sub, include_hidden=resolved_hidden)

    fn_tpl, cite_tpl = _get_active_export_templates()
    now_str = datetime.now().strftime("%Y%m%d_%H%M%S")
    download_mode = type.lower() if type else "package"

    with tempfile.NamedTemporaryFile(prefix="paperdana_export_", suffix=".zip", delete=False) as tmp:
        tmp_path = Path(tmp.name)

    try:
        with zipfile.ZipFile(tmp_path, "w", zipfile.ZIP_DEFLATED) as zf:
            if download_mode == "pdf":
                used_arcnames = set()
                for p in papers:
                    if not p.get("filepath"):
                        continue
                    pdf_path = resolve_library_path(p["filepath"])
                    if pdf_path and pdf_path.exists() and pdf_path.is_file():
                        stem_safe = get_paper_stem_safe(p, template=fn_tpl, max_len=75)
                        arcname = f"{stem_safe}.pdf"
                        counter = 1
                        while arcname.lower() in used_arcnames:
                            arcname = f"{stem_safe} ({counter}).pdf"
                            counter += 1
                        used_arcnames.add(arcname.lower())
                        zf.write(str(pdf_path), arcname=arcname)
                out_filename = f"Paperdana_{safe_col_name}_PDF_{now_str}.zip"
            else:
                # 루트에 컬렉션 서지 색인 엑셀 동봉
                excel_bytes = generate_root_index_excel(papers, sheet_name=safe_col_name[:31])
                excel_filename = f"[컬렉션 목록 및 서지정보] {safe_col_name} - {now_str}.xlsx"
                zf.writestr(excel_filename, excel_bytes)

                # 1. 컬렉션 (및 하위 컬렉션 포함 시 모든 하위 컬렉션) 자체 연구 메모 및 연결 문서 패키징
                collections_to_package = get_collection_with_descendants(collection_id) if include_sub else [col]
                used_memo_names = set()
                used_att_folders = set()
                manifest_collections: List[Dict[str, Any]] = []
                for target_col in collections_to_package:
                    package_collection_header_assets(
                        zf=zf,
                        collection=target_col,
                        base_folder="",
                        download_time=now_str,
                        used_memo_names=used_memo_names,
                        used_att_folders=used_att_folders,
                        manifest_collections=manifest_collections,
                    )

                # 2. 각 소속 논문 패키징 ({STEM}/ 폴더 격리)
                used_stems = set()
                manifest_papers: List[Dict[str, Any]] = []
                with closing(get_connection()) as pkg_conn:
                    for p in papers:
                        package_paper_into_zip(
                            zf=zf,
                            paper=p,
                            base_folder="",
                            as_subfolder=True,
                            filename_template=fn_tpl,
                            active_citation_template=cite_tpl,
                            used_stems=used_stems,
                            conn=pkg_conn,
                            manifest_papers=manifest_papers,
                        )

                manifest = build_package_manifest(
                    scope="collection",
                    papers=manifest_papers,
                    collections=manifest_collections,
                    source_library_id=get_active_library_id() or "",
                    source_library_name=get_active_library_name() or "",
                )
                zf.writestr(MANIFEST_FILENAME, serialize_manifest(manifest))
                out_filename = f"Paperdana_{safe_col_name}_패키지_{now_str}.zip"
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise

    encoded_name = quote(out_filename)
    return StreamingResponse(
        stream_file_in_chunks(tmp_path),
        media_type="application/zip",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{encoded_name}"},
        background=BackgroundTask(tmp_path.unlink, missing_ok=True)
    )


@router.get("/api/export/package")
def api_export_scope_package(
    scope: str = Query("all", description="all, collection, uncategorized"),
    collection_id: Optional[int] = Query(None),
    include_sub: bool = Query(True),
    include_hidden: bool = Query(True),
):
    """
    서재 전체·미분류·특정 컬렉션을 무손실 Paperdana 패키지(.zip v2, paperdana_manifest.json 포함)로 내보냅니다.
    (Level 2 일반 등급 — 다른 PC/서재로 왕복 반입 가능)
    """
    if scope == "collection" and collection_id:
        return api_export_collection(
            collection_id=collection_id,
            type="package",
            include_sub=include_sub,
            include_hidden=include_hidden,
        )

    target_name = "미분류" if scope == "uncategorized" else "전체서재"
    if scope == "uncategorized":
        papers = list_papers(uncategorized=True, include_hidden=include_hidden)
        collections_to_package: List[Dict[str, Any]] = []
    else:
        papers = list_papers(include_hidden=include_hidden)
        collections_to_package = get_collections_with_counts(include_hidden=True)

    if not papers and not collections_to_package:
        raise HTTPException(status_code=400, detail="내보낼 논문 또는 컬렉션이 없습니다.")

    fn_tpl, cite_tpl = _get_active_export_templates()
    now_str = datetime.now().strftime("%Y%m%d_%H%M%S")

    with tempfile.NamedTemporaryFile(prefix="paperdana_export_", suffix=".zip", delete=False) as tmp:
        tmp_path = Path(tmp.name)

    try:
        with zipfile.ZipFile(tmp_path, "w", zipfile.ZIP_DEFLATED) as zf:
            excel_bytes = generate_root_index_excel(papers, sheet_name=target_name[:31])
            excel_filename = f"[{target_name} 목록 및 서지정보] {len(papers)}편 - {now_str}.xlsx"
            zf.writestr(excel_filename, excel_bytes)

            used_memo_names: set = set()
            used_att_folders: set = set()
            manifest_collections: List[Dict[str, Any]] = []
            for target_col in collections_to_package:
                package_collection_header_assets(
                    zf=zf,
                    collection=target_col,
                    base_folder="",
                    download_time=now_str,
                    used_memo_names=used_memo_names,
                    used_att_folders=used_att_folders,
                    manifest_collections=manifest_collections,
                )

            used_stems: set = set()
            manifest_papers: List[Dict[str, Any]] = []
            with closing(get_connection()) as pkg_conn:
                for p in papers:
                    package_paper_into_zip(
                        zf=zf,
                        paper=p,
                        base_folder="",
                        as_subfolder=True,
                        filename_template=fn_tpl,
                        active_citation_template=cite_tpl,
                        used_stems=used_stems,
                        conn=pkg_conn,
                        manifest_papers=manifest_papers,
                    )

            manifest = build_package_manifest(
                scope=scope,
                papers=manifest_papers,
                collections=manifest_collections,
                source_library_id=get_active_library_id() or "",
                source_library_name=get_active_library_name() or "",
            )
            zf.writestr(MANIFEST_FILENAME, serialize_manifest(manifest))
            out_filename = f"Paperdana_{target_name}_패키지_{now_str}.zip"
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise

    encoded_name = quote(out_filename)
    return StreamingResponse(
        stream_file_in_chunks(tmp_path),
        media_type="application/zip",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{encoded_name}"},
        background=BackgroundTask(tmp_path.unlink, missing_ok=True)
    )


@router.get("/api/export/formats/{format_type}")
def export_custom_formats(format_type: str):
    """
    사용자가 등록한 커스텀 표준 형식(citation 또는 filename)을 JSON 파일로 다운로드합니다.
    (브라우저 및 Android WebView DownloadManager 완벽 호환)
    """
    settings = get_all_settings()
    date_str = datetime.now().strftime("%Y%m%d")

    if format_type == "citation":
        formats = settings.get("custom_citation_formats", [])
        if not formats:
            raise HTTPException(status_code=404, detail="내보낼 커스텀 인용 형식이 없습니다.")
        export_data = {
            "paperdana_export_type": "citation_formats",
            "version": "1.0",
            "exported_at": datetime.now().isoformat(),
            "formats": formats
        }
        filename = f"paperdana_citation_formats_{date_str}.json"
    elif format_type == "filename":
        formats = settings.get("custom_filename_formats", [])
        if not formats:
            raise HTTPException(status_code=404, detail="내보낼 커스텀 파일 이름 형식이 없습니다.")
        export_data = {
            "paperdana_export_type": "filename_formats",
            "version": "1.0",
            "exported_at": datetime.now().isoformat(),
            "formats": formats
        }
        filename = f"paperdana_filename_formats_{date_str}.json"
    else:
        raise HTTPException(status_code=400, detail="지원되지 않는 형식 타입입니다 (citation 또는 filename).")

    import json
    content = json.dumps(export_data, indent=2, ensure_ascii=False)
    encoded_filename = quote(filename)

    return Response(
        content=content,
        media_type="application/json; charset=utf-8",
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{encoded_filename}",
            "Content-Type": "application/json; charset=utf-8"
        }
    )


