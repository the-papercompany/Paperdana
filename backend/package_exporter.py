import logging
"""
Paperdana Package Exporter Engine
Handles packaging of papers, collections, and bibliographies into structured ZIP packages
with safe stems, academic markdown research notes, connected document attachments,
root Excel indexes, and streaming temporary file delivery.
"""

import json
import os
import re
import sqlite3
import tempfile
import time
import zipfile
from contextlib import closing, nullcontext
from pathlib import Path
from typing import Dict, Any, List, Optional, Tuple, Generator

from backend.config import ATTACHMENTS_DIR, resolve_library_path
from backend.database import get_connection, get_all_settings, get_collection_attachments
from backend.filename_engine import (
    render_filename_template, sanitize_filename, get_paper_stem_safe
)
from backend.citation_engine import render_citation_template, DEFAULT_CITATION_PRESETS, format_paper_markers
from backend.journal_normalizer import normalize_volume_issue, clean_month_value
from backend.excel_exporter import export_rows_xlsx

logger = logging.getLogger("paperdana.package_exporter")



def render_paper_notes_markdown(paper: Dict[str, Any], active_citation_template: Optional[str] = None) -> str:
    """
    이모지를 배제한 단정하고 학술적인 [서지 및 메모].md 문서를 생성합니다.
    항목:
      # {논문 제목}
      ## 서지사항
      ## 연결 웹 링크
      ## 간단 메모
    """
    title = str(paper.get("title") or paper.get("filename") or "논문 제목").replace(".pdf", "").strip()
    raw_authors = str(paper.get("authors") or "").strip()
    year = str(paper.get("year") or "").strip()
    month = str(paper.get("month") or "").strip()
    journal = str(paper.get("journal") or paper.get("publication") or "").strip()
    pages = str(paper.get("pages") or "").strip()
    publisher = str(paper.get("publisher") or "").strip()
    doi = str(paper.get("doi") or "").strip()

    # 권호 정규화
    norm = normalize_volume_issue(paper.get("volume"), paper.get("issue"), threshold=7)
    vol_korean = norm.get("korean") or ""

    # 표준 인용문 렌더링
    if not active_citation_template:
        active_citation_template = "{저자}, 「{제목}」, 『{학술지}』 {권호_단축}, {발행처}, {연도}"
    citation_str = render_citation_template(paper, active_citation_template)

    # 연결 웹 링크 수집
    extra_meta = {}
    if paper.get("extra_meta"):
        try:
            extra_meta = json.loads(paper["extra_meta"]) if isinstance(paper["extra_meta"], str) else (paper["extra_meta"] or {})
        except Exception:
            extra_meta = {}

    web_links = extra_meta.get("web_links") or []
    extracted_urls = []
    if isinstance(web_links, list) and web_links:
        for item in web_links:
            if isinstance(item, dict) and item.get("url"):
                extracted_urls.append(str(item["url"]).strip())
            elif isinstance(item, str) and item.strip():
                extracted_urls.append(item.strip())
    elif paper.get("link_url"):
        extracted_urls.append(str(paper["link_url"]).strip())

    # DOI URL
    doi_url = ""
    if doi:
        clean_doi = doi.strip()
        doi_url = clean_doi if clean_doi.startswith("http") else f"https://doi.org/{clean_doi}"

    # 마크다운 조합
    lines = [
        f"# {title}",
        "",
        "## 서지사항",
        f"- 저자: {raw_authors or '(저자 미상)'}",
        f"- 발행연도: {year + '년' if year and year != 'Unknown' else '(연도 미상)'}"
    ]

    if month:
        lines.append(f"- 발행월: {month}월")
    if journal:
        lines.append(f"- 학술지: {journal}")
    if vol_korean:
        lines.append(f"- 권호: {vol_korean}")
    if pages:
        lines.append(f"- 수록페이지: {pages}쪽" if not pages.endswith("쪽") else f"- 수록페이지: {pages}")
    if publisher:
        lines.append(f"- 발행처: {publisher}")
    if doi_url:
        lines.append(f"- DOI: {doi_url}")
    if citation_str:
        lines.append(f"- 표준 인용: {citation_str}")

    lines.append("")
    lines.append("## 연결 웹 링크")
    if extracted_urls:
        for u in extracted_urls:
            lines.append(f"- {u}")
    else:
        lines.append("(등록된 내용 없음)")

    lines.append("")
    lines.append("## 간단 메모")
    notes = str(paper.get("notes") or "").strip()
    if notes:
        lines.append(notes)
    else:
        lines.append("(등록된 내용 없음)")

    lines.append("")
    return "\n".join(lines)


def package_paper_into_zip(
    zf: zipfile.ZipFile,
    paper: Dict[str, Any],
    base_folder: str = "",
    as_subfolder: bool = True,
    filename_template: Optional[str] = None,
    active_citation_template: Optional[str] = None,
    used_stems: Optional[set] = None,
    conn: Optional[sqlite3.Connection] = None,
    manifest_papers: Optional[List[Dict[str, Any]]] = None,
    collection_orig_ids: Optional[List[int]] = None,
) -> str:
    """
    단일 논문 자산(원문 PDF, [서지 및 메모].md, [연결 문서]/)을 ZIP 파일 내에 패키징합니다.
    - 파일명(PDF, MD): 스마트 절삭 75자 스템 적용
    - 폴더명(논문 격리 폴더, 연결 문서 폴더): 스마트 절삭 30자 스템 적용
    as_subfolder가 True이면 {base_folder}{folder_stem}/ 하위 폴더를 생성하여 격리합니다.
    """
    file_stem = get_paper_stem_safe(paper, template=filename_template, max_len=75)
    folder_stem = get_paper_stem_safe(paper, template=filename_template, max_len=30)

    # 중복 충돌 방지 순번 부여
    if as_subfolder:
        base_folder_stem = folder_stem
        base_file_stem = file_stem
        if used_stems is not None:
            counter = 1
            while folder_stem.lower() in used_stems:
                folder_stem = f"{base_folder_stem} ({counter})"
                file_stem = f"{base_file_stem} ({counter})"
                counter += 1
            used_stems.add(folder_stem.lower())

        prefix = f"{base_folder}{folder_stem}/" if base_folder else f"{folder_stem}/"
        att_folder_name = f"{folder_stem} - [연결 문서]"
    else:
        base_file_stem = file_stem
        if used_stems is not None:
            counter = 1
            while file_stem.lower() in used_stems:
                file_stem = f"{base_file_stem} ({counter})"
                counter += 1
            used_stems.add(file_stem.lower())

        prefix = f"{base_folder}" if base_folder else ""
        att_folder_name = f"{file_stem} - [연결 문서]"

    # 1. 원문 PDF
    pdf_arcname: Optional[str] = None
    if paper.get("filepath"):
        try:
            pdf_path = resolve_library_path(paper["filepath"])
            if pdf_path and not pdf_path.is_symlink() and pdf_path.exists() and pdf_path.is_file():
                pdf_arcname = f"{prefix}{file_stem}.pdf"
                zf.write(str(pdf_path), arcname=pdf_arcname)
        except Exception as e:
            logger.error(f"[PackageExporter] Error packaging PDF for paper {paper.get('id')}: {e}")

    # 2. [서지 및 메모].md
    md_content = render_paper_notes_markdown(paper, active_citation_template=active_citation_template)
    zf.writestr(f"{prefix}{file_stem} - [서지 및 메모].md", md_content.encode("utf-8"))

    # 3. [연결 문서] (연결 문서가 실제 존재하는 경우에만 폴더 생성)
    att_manifest_list: List[Dict[str, Any]] = []
    paper_col_ids: Optional[List[int]] = collection_orig_ids
    try:
        conn_cm = closing(get_connection()) if conn is None else nullcontext(conn)
        with conn_cm as active_conn:
            cur = active_conn.cursor()
            cur.execute("SELECT * FROM paper_attachments WHERE paper_id = ? ORDER BY id ASC", (paper["id"],))
            attachments = [dict(r) for r in cur.fetchall()]
            if manifest_papers is not None and paper_col_ids is None and paper.get("id") is not None:
                cur.execute("SELECT collection_id FROM paper_collections WHERE paper_id = ?", (paper["id"],))
                paper_col_ids = [int(r[0]) for r in cur.fetchall()]

        if attachments:
            att_folder = f"{prefix}{att_folder_name}/"
            used_att_names = set()

            for att in attachments:
                safe_stored = Path(str(att.get("filename") or "")).name
                if not safe_stored or safe_stored in (".", ".."):
                    continue
                att_path = ATTACHMENTS_DIR / safe_stored
                if (
                    not att_path.is_symlink()
                    and att_path.exists()
                    and att_path.is_file()
                    and att_path.resolve().is_relative_to(ATTACHMENTS_DIR.resolve())
                ):
                    orig_name = att.get("original_name") or safe_stored
                    safe_name = re.sub(r'[\\/*?:"<>|\x00-\x1f]', '', orig_name).strip(' .') or "첨부파일"

                    # 중복 이름 방지
                    name_part, ext_part = (safe_name.rsplit(".", 1) + [""])[:2]
                    ext_part = f".{ext_part}" if ext_part else ""
                    att_arc_name = safe_name
                    counter = 1
                    while att_arc_name.lower() in used_att_names:
                        att_arc_name = f"{name_part}_{counter}{ext_part}"
                        counter += 1
                    used_att_names.add(att_arc_name.lower())

                    full_att_arc = f"{att_folder}{att_arc_name}"
                    zf.write(str(att_path), arcname=full_att_arc)
                    att_manifest_list.append({
                        "zip_path": full_att_arc,
                        "original_name": orig_name,
                        "file_ext": att.get("file_ext") or Path(orig_name).suffix.lstrip(".").lower(),
                        "file_size": att.get("file_size") or att_path.stat().st_size,
                    })
    except Exception as e:
        logger.error(f"[PackageExporter] Error packaging attachments for paper {paper.get('id')}: {e}")

    if manifest_papers is not None:
        from backend.services.package_manifest import build_paper_manifest_entry
        manifest_papers.append(
            build_paper_manifest_entry(
                paper=paper,
                zip_pdf_path=pdf_arcname,
                attachments=att_manifest_list,
                collection_orig_ids=paper_col_ids,
            )
        )

    return folder_stem if as_subfolder else file_stem


def package_collection_header_assets(
    zf: zipfile.ZipFile,
    collection: Dict[str, Any],
    base_folder: str = "",
    download_time: Optional[str] = None,
    used_memo_names: Optional[set] = None,
    used_att_folders: Optional[set] = None,
    manifest_collections: Optional[List[Dict[str, Any]]] = None,
):
    """
    컬렉션 자체의 연구 메모([컬렉션 메모] 컬렉션명 - {다운로드시간}.md)와
    컬렉션 자체의 연결 문서([컬렉션 연결 문서] 컬렉션명/)를 ZIP 내에 패키징합니다.
    """
    col_name = str(collection.get("name") or "컬렉션").strip()
    safe_col_name = re.sub(r'[\\/*?:"<>|\x00-\x1f]', '', col_name).strip(' .') or "컬렉션"
    col_id = collection.get("id")

    time_suffix = f" - {download_time}" if download_time else ""

    # 1. 컬렉션 메모
    col_notes = str(collection.get("notes") or "").strip()
    if col_notes:
        note_content = [
            f"# {col_name} - 컬렉션 연구 메모",
            "",
            col_notes,
            ""
        ]
        memo_filename = f"[컬렉션 메모] {safe_col_name}{time_suffix}.md"
        if used_memo_names is not None:
            counter = 1
            while memo_filename.lower() in used_memo_names:
                memo_filename = f"[컬렉션 메모] {safe_col_name} ({counter}){time_suffix}.md"
                counter += 1
            used_memo_names.add(memo_filename.lower())

        note_arcname = f"{base_folder}{memo_filename}"
        zf.writestr(note_arcname, "\n".join(note_content).encode("utf-8"))

    # 2. 컬렉션 연결 문서
    col_att_manifest: List[Dict[str, Any]] = []
    if col_id:
        try:
            col_attachments = get_collection_attachments(col_id)
            if col_attachments:
                att_folder_name = f"[컬렉션 연결 문서] {safe_col_name}"
                if used_att_folders is not None:
                    counter = 1
                    while att_folder_name.lower() in used_att_folders:
                        att_folder_name = f"[컬렉션 연결 문서] {safe_col_name} ({counter})"
                        counter += 1
                    used_att_folders.add(att_folder_name.lower())

                att_folder = f"{base_folder}{att_folder_name}/"
                used_att_names = set()

                for att in col_attachments:
                    safe_stored = Path(str(att.get("filename") or "")).name
                    if not safe_stored or safe_stored in (".", ".."):
                        continue
                    att_path = ATTACHMENTS_DIR / safe_stored
                    if (
                        not att_path.is_symlink()
                        and att_path.exists()
                        and att_path.is_file()
                        and att_path.resolve().is_relative_to(ATTACHMENTS_DIR.resolve())
                    ):
                        orig_name = att.get("original_name") or safe_stored
                        safe_name = re.sub(r'[\\/*?:"<>|\x00-\x1f]', '', orig_name).strip(' .') or "연결문서"

                        name_part, ext_part = (safe_name.rsplit(".", 1) + [""])[:2]
                        ext_part = f".{ext_part}" if ext_part else ""
                        att_arc_name = safe_name
                        counter = 1
                        while att_arc_name.lower() in used_att_names:
                            att_arc_name = f"{name_part}_{counter}{ext_part}"
                            counter += 1
                        used_att_names.add(att_arc_name.lower())

                        full_col_att_arc = f"{att_folder}{att_arc_name}"
                        zf.write(str(att_path), arcname=full_col_att_arc)
                        col_att_manifest.append({
                            "zip_path": full_col_att_arc,
                            "original_name": orig_name,
                            "file_ext": att.get("file_ext") or Path(orig_name).suffix.lstrip(".").lower(),
                            "file_size": att.get("file_size") or att_path.stat().st_size,
                        })
        except Exception as e:
            logger.error(f"[PackageExporter] Error packaging collection attachments for collection {col_id}: {e}")

    if manifest_collections is not None:
        from backend.services.package_manifest import build_collection_manifest_entry
        manifest_collections.append(
            build_collection_manifest_entry(collection, attachments=col_att_manifest)
        )


EXPORT_TMP_PREFIX = "paperdana_export_"


def cleanup_stale_export_tempfiles(max_age_sec: float = 3600.0) -> int:
    """PRF-03 (261107): 스트리밍 중단·비정상 종료로 임시 폴더에 남은 paperdana_export_*.zip 고아 파일을 정리한다."""
    removed = 0
    try:
        tmp_dir = Path(tempfile.gettempdir())
        now = time.time()
        for candidate in tmp_dir.glob(f"{EXPORT_TMP_PREFIX}*.zip"):
            try:
                if not candidate.is_file():
                    continue
                if max_age_sec <= 0 or (now - candidate.stat().st_mtime) >= max_age_sec:
                    candidate.unlink(missing_ok=True)
                    removed += 1
            except Exception:
                pass
    except Exception as e:
        logger.debug("[PackageExporter] Stale tempfile cleanup skipped: %s", e)
    return removed


def stream_file_in_chunks(file_path: Path, chunk_size: int = 1024 * 1024, delete_after: bool = True) -> Generator[bytes, None, None]:
    """
    대용량 ZIP 파일을 1MB 단위의 청크로 읽어 스트리밍 전송하며,
    전송 완료 후 임시 파일을 안전하게 삭제합니다.
    """
    try:
        with open(file_path, "rb") as f:
            while chunk := f.read(chunk_size):
                yield chunk
    finally:
        if delete_after and file_path.exists():
            try:
                file_path.unlink()
            except Exception as e:
                logger.error(f"[PackageExporter] Warning: Failed to unlink temp file {file_path}: {e}")


def map_paper_to_row(paper: Dict[str, Any], library_id: Optional[str] = None) -> Tuple[List[str], List[Any]]:
    """논문 데이터를 서지 색인 엑셀용 행 헤더와 값 리스트로 매핑합니다 (SSOT: biblio_schema)."""
    from backend.services.biblio_schema import build_paper_export_row
    return build_paper_export_row(paper, library_id=library_id)


def generate_root_index_excel(papers: List[Dict[str, Any]], sheet_name: str = "전체_서지_목록") -> bytes:
    """선택된 모든 논문들의 상세 서지 메타데이터가 담긴 OpenXML (.xlsx) 바이트를 생성합니다."""
    headers = []
    rows = []
    for p in papers:
        h, v = map_paper_to_row(p)
        if not headers:
            headers = h
        rows.append(v)

    if not headers:
        dummy_h, _ = map_paper_to_row({})
        headers = dummy_h

    return export_rows_xlsx(headers, rows, sheet_name=sheet_name[:31])
