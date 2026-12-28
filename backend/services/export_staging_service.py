"""Paperdana 공유 경로 해석 및 비침습 PDF 메타 태깅 서비스.

- `파일 복사` · `폴더에서 보기` · `공유...`는 임시 캐시 사본 없이 `papers/` 실제 경로를 무복사(0바이트)로 반환한다.
- 태블릿 폴더 반출 및 QR 다운로드 시 생성되는 사본에는 XMP / Info 딕셔너리에 Paperdana-UID · 반출 시점 해시 · 서재 ID를 기록한다.
"""

from __future__ import annotations

import logging
import os
import re
import secrets
import shutil
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
import uuid

import pymupdf as fitz

from backend.config import (
    LIBRARY_ROOT,
    resolve_library_path,
)
from backend.db.connection import db_session
from backend.db.paper_repo import get_paper_by_id, list_papers
from backend.db.collection_repo import get_collection_by_id

logger = logging.getLogger("paperdana.export_staging")

PD_XMP_NS = "https://paperdana.com/ns/1.0/"
RDF_NS = "http://www.w3.org/1999/02/22-rdf-syntax-ns#"
XMP_META_NS = "adobe:ns:meta/"

STAGING_TTL_SEC = 2 * 3600
EMAIL_ATTACHMENT_WARN_BYTES = 25 * 1024 * 1024  # 25 MiB

_PDF_STR_SAFE_RE = re.compile(r"[^A-Za-z0-9._:-]+")
_XMP_TAG_PATTERNS = {
    "paper_uid": re.compile(r"<pd:paperUid>([^<]{1,128})</pd:paperUid>"),
    "export_hash": re.compile(r"<pd:exportHash>([^<]{1,128})</pd:exportHash>"),
    "library_id": re.compile(r"<pd:libraryId>([^<]{1,128})</pd:libraryId>"),
    "exported_at": re.compile(r"<pd:exportedAt>([^<]{1,64})</pd:exportedAt>"),
}
_XMP_ATTR_PATTERNS = {
    "paper_uid": re.compile(r'\bpd:paperUid="([^"]{1,128})"'),
    "export_hash": re.compile(r'\bpd:exportHash="([^"]{1,128})"'),
    "library_id": re.compile(r'\bpd:libraryId="([^"]{1,128})"'),
    "exported_at": re.compile(r'\bpd:exportedAt="([^"]{1,64})"'),
}


def _clean_meta_token(val: str) -> str:
    return _PDF_STR_SAFE_RE.sub("", str(val or "").strip())[:128]


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def ensure_paper_uid(paper: Dict[str, Any]) -> str:
    """논문에 영속 UID가 없으면 UUIDv4를 발급·저장하고 반환한다."""
    uid = str(paper.get("uid") or "").strip()
    if uid:
        return uid
    paper_id = paper.get("id")
    uid = str(uuid.uuid4())
    if paper_id:
        try:
            with db_session() as conn:
                conn.cursor().execute(
                    "UPDATE papers SET uid = ? WHERE id = ? AND (uid IS NULL OR uid = '')",
                    (uid, int(paper_id)),
                )
        except Exception as exc:
            logger.debug("[ExportStaging] UID backfill skipped for paper %s: %s", paper_id, exc)
    return uid


def _build_xmp_with_paperdana(
    existing_xml: str,
    paper_uid: str,
    export_hash: str,
    library_id: str,
    exported_at: str,
) -> str:
    """기존 XMP 메타데이터를 유지한 채 Paperdana 네임스페이스 Description을 병합한다."""
    pd_block = (
        f'  <rdf:Description rdf:about="" xmlns:pd="{PD_XMP_NS}">\n'
        f"   <pd:paperUid>{paper_uid}</pd:paperUid>\n"
        f"   <pd:exportHash>{export_hash}</pd:exportHash>\n"
        f"   <pd:libraryId>{library_id}</pd:libraryId>\n"
        f"   <pd:exportedAt>{exported_at}</pd:exportedAt>\n"
        f"  </rdf:Description>"
    )
    xml_text = str(existing_xml or "").strip()
    if xml_text and "</rdf:RDF>" in xml_text:
        # 기존 Paperdana Description 블록이 있으면 제거 후 최신값으로 교체
        cleaned = re.sub(
            r'<rdf:Description\b[^>]*xmlns:pd="https://paperdana\.com/ns/1\.0/"[^>]*>[\s\S]*?</rdf:Description>\s*',
            "",
            xml_text,
        )
        return cleaned.replace("</rdf:RDF>", f"{pd_block}\n </rdf:RDF>", 1)

    return (
        '<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>\n'
        f'<x:xmpmeta xmlns:x="{XMP_META_NS}">\n'
        f' <rdf:RDF xmlns:rdf="{RDF_NS}">\n'
        f"{pd_block}\n"
        " </rdf:RDF>\n"
        "</x:xmpmeta>\n"
        '<?xpacket end="w"?>'
    )


def tag_pdf_copy(
    src_pdf: Path,
    dst_pdf: Path,
    *,
    paper_uid: str,
    export_hash: str = "",
    library_id: str = "",
) -> Path:
    """원본 PDF는 수정하지 않고 반출 사본에 Paperdana-UID XMP/Info 메타를 기록한다.

    암호화되거나 손상된 PDF 등으로 PyMuPDF 저장이 불가한 경우 원본 파일을 그대로 복사한다.
    """
    dst_pdf.parent.mkdir(parents=True, exist_ok=True)
    clean_uid = _clean_meta_token(paper_uid)
    clean_hash = _clean_meta_token(export_hash).lower()
    clean_lib = _clean_meta_token(library_id)
    exported_at = _utc_now_iso()

    if not clean_uid:
        shutil.copy2(str(src_pdf), str(dst_pdf))
        return dst_pdf

    doc = None
    tmp_out = dst_pdf.with_suffix(dst_pdf.suffix + f".{secrets.token_hex(4)}.tmp")
    try:
        doc = fitz.open(str(src_pdf))
        if doc.is_encrypted or getattr(doc, "needs_pass", False):
            doc.close()
            doc = None
            shutil.copy2(str(src_pdf), str(dst_pdf))
            return dst_pdf

        existing_xmp = ""
        try:
            existing_xmp = doc.get_xml_metadata() or ""
        except Exception as exc:
            logger.debug("[ExportStaging] Read XMP skipped: %s", exc)
            existing_xmp = ""

        merged_xmp = _build_xmp_with_paperdana(
            existing_xmp,
            paper_uid=clean_uid,
            export_hash=clean_hash,
            library_id=clean_lib,
            exported_at=exported_at,
        )
        doc.set_xml_metadata(merged_xmp)

        # Info 딕셔너리 커스텀 키 보조 기록 (XMP만 지우는 일부 뷰어 대비)
        try:
            info_type, info_val = doc.xref_get_key(-1, "Info")
            if info_type == "xref":
                info_xref = int(info_val.split()[0])
                doc.xref_set_key(info_xref, "PaperdanaUID", f"({clean_uid})")
                if clean_hash:
                    doc.xref_set_key(info_xref, "PaperdanaExportHash", f"({clean_hash})")
                if clean_lib:
                    doc.xref_set_key(info_xref, "PaperdanaLibID", f"({clean_lib})")
        except Exception as info_err:
            logger.debug("[ExportStaging] PDF Info custom key skipped: %s", info_err)

        doc.save(str(tmp_out), deflate=True)
        doc.close()
        doc = None
        os.replace(str(tmp_out), str(dst_pdf))
        return dst_pdf
    except Exception as exc:
        logger.debug("[ExportStaging] PDF metadata tag fallback to raw copy (%s): %s", src_pdf.name, exc)
        if doc is not None:
            try:
                doc.close()
            except Exception as close_err:
                logger.debug("[ExportStaging] Close PDF skipped: %s", close_err)
        try:
            tmp_out.unlink(missing_ok=True)
        except Exception as unlink_err:
            logger.debug("[ExportStaging] Cleanup tmp skipped: %s", unlink_err)
        shutil.copy2(str(src_pdf), str(dst_pdf))
        return dst_pdf


def extract_paperdana_pdf_meta(pdf_path: Path) -> Dict[str, str]:
    """PDF 파일의 XMP 또는 Info 딕셔너리에서 Paperdana 반출 메타데이터를 추출한다."""
    result = {
        "paper_uid": "",
        "export_hash": "",
        "library_id": "",
        "exported_at": "",
    }
    if not pdf_path.exists() or not pdf_path.is_file():
        return result

    doc = None
    try:
        doc = fitz.open(str(pdf_path))
        xmp = ""
        try:
            xmp = doc.get_xml_metadata() or ""
        except Exception as exc:
            logger.debug("[ExportStaging] XMP read skipped: %s", exc)
            xmp = ""

        if xmp:
            # XML 파서 우선 시도
            try:
                root = ET.fromstring(xmp)
                for elem in root.iter():
                    tag = elem.tag
                    if tag == f"{{{PD_XMP_NS}}}paperUid" and elem.text:
                        result["paper_uid"] = _clean_meta_token(elem.text)
                    elif tag == f"{{{PD_XMP_NS}}}exportHash" and elem.text:
                        result["export_hash"] = _clean_meta_token(elem.text).lower()
                    elif tag == f"{{{PD_XMP_NS}}}libraryId" and elem.text:
                        result["library_id"] = _clean_meta_token(elem.text)
                    elif tag == f"{{{PD_XMP_NS}}}exportedAt" and elem.text:
                        result["exported_at"] = _clean_meta_token(elem.text)
                    # 속성 형태 폴백
                    for attr_name, key in (
                        (f"{{{PD_XMP_NS}}}paperUid", "paper_uid"),
                        (f"{{{PD_XMP_NS}}}exportHash", "export_hash"),
                        (f"{{{PD_XMP_NS}}}libraryId", "library_id"),
                        (f"{{{PD_XMP_NS}}}exportedAt", "exported_at"),
                    ):
                        val = elem.attrib.get(attr_name)
                        if val and not result[key]:
                            tok = _clean_meta_token(val)
                            result[key] = tok.lower() if key == "export_hash" else tok
            except Exception:
                # 비표준 XMP 패킷 폴백 정규식 추출
                for key, pat in _XMP_TAG_PATTERNS.items():
                    if not result[key]:
                        m = pat.search(xmp)
                        if m:
                            tok = _clean_meta_token(m.group(1))
                            result[key] = tok.lower() if key == "export_hash" else tok
                for key, pat in _XMP_ATTR_PATTERNS.items():
                    if not result[key]:
                        m = pat.search(xmp)
                        if m:
                            tok = _clean_meta_token(m.group(1))
                            result[key] = tok.lower() if key == "export_hash" else tok

        # Info 딕셔너리 커스텀 키 폴백
        if not result["paper_uid"] or not result["export_hash"]:
            try:
                info_type, info_val = doc.xref_get_key(-1, "Info")
                if info_type == "xref":
                    info_xref = int(info_val.split()[0])
                    for pdf_key, out_key in (
                        ("PaperdanaUID", "paper_uid"),
                        ("PaperdanaExportHash", "export_hash"),
                        ("PaperdanaLibID", "library_id"),
                    ):
                        if result[out_key]:
                            continue
                        kt, kv = doc.xref_get_key(info_xref, pdf_key)
                        if kt in ("string", "name") and kv:
                            tok = _clean_meta_token(kv.strip("()<>"))
                            result[out_key] = tok.lower() if out_key == "export_hash" else tok
            except Exception as info_err:
                logger.debug("[ExportStaging] Info dict read skipped: %s", info_err)
    except Exception as exc:
        logger.debug("[ExportStaging] Failed reading PDF metadata from %s: %s", pdf_path.name, exc)
    finally:
        if doc is not None:
            try:
                doc.close()
            except Exception as close_err:
                logger.debug("[ExportStaging] Close PDF skipped: %s", close_err)

    return result


def cleanup_stale_share_staging(max_age_sec: int = STAGING_TTL_SEC) -> int:
    """이전 버전에서 생성됐을 수 있는 서재 내부 레거시 `.cache/share_staging` 디렉터리를 정리한다."""
    root = LIBRARY_ROOT / ".cache" / "share_staging"
    if not root.exists():
        return 0
    removed = 0
    for child in list(root.iterdir()):
        try:
            if child.is_dir():
                shutil.rmtree(child, ignore_errors=True)
            else:
                child.unlink(missing_ok=True)
            removed += 1
        except Exception as exc:
            logger.debug("[ExportStaging] Legacy staging cleanup skipped: %s", exc)
    try:
        root.rmdir()
    except Exception as exc:
        logger.debug("[ExportStaging] Legacy staging root rmdir skipped: %s", exc)
    return removed


def resolve_target_papers(
    paper_ids: Optional[List[int]] = None,
    collection_id: Optional[int] = None,
    include_sub: bool = True,
) -> Tuple[List[Dict[str, Any]], str]:
    """paper_ids 또는 collection_id로부터 반출 대상 논문 목록과 묶음 이름을 반환한다."""
    papers: List[Dict[str, Any]] = []
    bundle_label = "선택 논문"
    if collection_id is not None:
        col = get_collection_by_id(int(collection_id))
        if not col:
            raise ValueError("컬렉션을 찾을 수 없습니다.")
        raw_name = str(col.get("name") or "컬렉션").strip()
        bundle_label = re.sub(r'[\\/*?:"<>|\x00-\x1f]', "_", raw_name).strip(" .") or "컬렉션"
        papers = list_papers(
            collection_id=int(collection_id),
            include_subcollections=bool(include_sub),
            include_hidden=False,
        )
    elif paper_ids:
        seen = set()
        for raw_pid in paper_ids:
            try:
                pid = int(raw_pid)
            except (TypeError, ValueError):
                continue
            if pid in seen:
                continue
            seen.add(pid)
            p = get_paper_by_id(pid)
            if p and not p.get("is_deleted"):
                papers.append(p)
        if len(papers) == 1:
            bundle_label = str(papers[0].get("title") or papers[0].get("filename") or "논문").strip()[:40]
        else:
            bundle_label = f"선택_{len(papers)}편"
    return papers, bundle_label


def prepare_share_staging(
    *,
    paper_ids: Optional[List[int]] = None,
    collection_id: Optional[int] = None,
    include_sub: bool = True,
    as_zip: Optional[bool] = None,
    action: str = "copy",
) -> Dict[str, Any]:
    """외부 공유·복사·폴더 열기용으로 서재 원본 PDF 경로를 무복사(0바이트)로 반환한다.

    임시 캐시 사본을 생성하지 않아 디스크 용량 낭비 및 클라우드 동기화 트래픽을 원천 차단한다.
    (필기본 재반입은 2차 본문 텍스트 지문 및 3차 스캔본 dHash 매칭이 자동 처리한다.)
    """
    _ = as_zip, action
    papers, bundle_label = resolve_target_papers(
        paper_ids=paper_ids,
        collection_id=collection_id,
        include_sub=include_sub,
    )
    if not papers:
        raise ValueError("공유할 논문이 없습니다.")

    resolved_files: List[Dict[str, Any]] = []
    deliver_paths: List[str] = []
    seen_paths: set = set()
    missing_count = 0
    total_bytes = 0

    for p in papers:
        rel_fp = p.get("filepath") or ""
        if not rel_fp:
            missing_count += 1
            continue
        try:
            src_pdf = resolve_library_path(rel_fp)
        except ValueError:
            missing_count += 1
            continue
        if not src_pdf.exists() or not src_pdf.is_file():
            missing_count += 1
            continue

        abs_str = str(src_pdf.resolve())
        norm_key = abs_str.lower()
        if norm_key in seen_paths:
            continue
        seen_paths.add(norm_key)

        fsize = int(src_pdf.stat().st_size)
        total_bytes += fsize
        deliver_paths.append(abs_str)
        resolved_files.append({
            "paper_id": int(p["id"]),
            "title": str(p.get("title") or src_pdf.name),
            "filename": str(p.get("filename") or src_pdf.name),
            "path": abs_str,
            "size": fsize,
        })

    if not resolved_files:
        raise ValueError("공유할 수 있는 PDF 파일이 없습니다.")

    return {
        "zero_copy": True,
        "bundle_label": bundle_label,
        "files": resolved_files,
        "paths": deliver_paths,
        "count": len(resolved_files),
        "missing_count": missing_count,
        "total_bytes": total_bytes,
        "auto_zipped": False,
        "exceeds_email_limit": total_bytes > EMAIL_ATTACHMENT_WARN_BYTES,
    }
