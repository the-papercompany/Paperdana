"""
Paperdana Package Manifest v2 (SSOT) & ZIP Security Validator.
Provides lossless serialization/deserialization of Paperdana packages (.zip)
while preserving human-readable folder layouts alongside `paperdana_manifest.json`.
"""

import json
import logging
import os
import posixpath
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple, Union

from backend.version import __version__

logger = logging.getLogger("paperdana.package_manifest")

MANIFEST_FILENAME = "paperdana_manifest.json"
MANIFEST_FORMAT = "paperdana_package"
MANIFEST_VERSION = 2

# Security caps against Zip Bomb / Zip Slip
MAX_PACKAGE_ENTRIES = 10000
MAX_PACKAGE_UNCOMPRESSED_BYTES = 2 * 1024 * 1024 * 1024  # 2 GB
MAX_MANIFEST_BYTES = 50 * 1024 * 1024  # 50 MB
MAX_LEGACY_XLSX_BYTES = 150 * 1024 * 1024  # 150 MB
_ZIP_STREAM_CHUNK_BYTES = 65536

PAPER_MANIFEST_METADATA_KEYS: Tuple[str, ...] = (
    "filename", "file_size", "page_count", "file_hash", "is_missing",
    "title", "subtitle", "authors", "year", "month",
    "journal", "volume", "issue", "pages", "publisher", "journal_issue",
    "doc_type", "keywords", "abstract", "doi", "url", "issn", "isbn", "language",
    "extra_meta", "tags", "notes",
    "is_starred", "is_favorite", "is_checked", "is_circle", "is_cross", "is_hidden",
    "link_url", "google_doc_url", "last_read_page", "last_read_at", "page_offset",
    "pdf_meta_status", "has_pdf_annotations", "text_fp_0", "text_fp_1",
)


def is_safe_zip_member_path(name: str) -> bool:
    """Rejects absolute paths, drive prefixes, traversal ('..'), and null bytes."""
    if not name or "\x00" in name:
        return False
    norm = name.replace("\\", "/")
    if norm.startswith("/") or norm.startswith("~"):
        return False
    # Reject Windows drive letters like C:/...
    if len(norm) >= 2 and norm[1] == ":" and norm[0].isalpha():
        return False
    parts = [p for p in norm.split("/") if p not in ("", ".")]
    if any(p == ".." for p in parts):
        return False
    return True


def is_zip_symlink(info: zipfile.ZipInfo) -> bool:
    """Checks Unix external_attr mode bits for symlink (S_IFLNK = 0o120000)."""
    unix_mode = (info.external_attr >> 16) & 0o170000
    return unix_mode == 0o120000


def read_zip_entry_bounded(
    zf: zipfile.ZipFile,
    member: Union[str, zipfile.ZipInfo],
    max_entry_bytes: int,
    total_budget: Optional[List[int]] = None,
    chunk_size: int = _ZIP_STREAM_CHUNK_BYTES,
) -> bytes:
    """Reads a ZIP entry while enforcing actual decompressed byte caps (Zip Bomb defense)."""
    info = member if isinstance(member, zipfile.ZipInfo) else zf.getinfo(member)
    if not is_safe_zip_member_path(info.filename):
        raise ValueError(f"허용되지 않는 ZIP 경로가 포함되어 있습니다: {info.filename}")
    if is_zip_symlink(info):
        raise ValueError(f"보안 정책 위반: ZIP 내부에 심볼릭 링크가 포함되어 있습니다 ({info.filename}).")

    buf = bytearray()
    with zf.open(info, "r") as src:
        while True:
            chunk = src.read(chunk_size)
            if not chunk:
                break
            buf.extend(chunk)
            if max_entry_bytes > 0 and len(buf) > max_entry_bytes:
                raise ValueError(f"ZIP 항목({info.filename}) 압축 해제 용량이 허용 한도를 초과했습니다.")
            if total_budget is not None:
                total_budget[0] -= len(chunk)
                if total_budget[0] < 0:
                    raise ValueError("ZIP 전체 압축 해제 용량이 허용 한도를 초과했습니다.")
    return bytes(buf)


def extract_zip_entry_to_file_bounded(
    zf: zipfile.ZipFile,
    member: Union[str, zipfile.ZipInfo],
    dest_path: Path,
    max_entry_bytes: int,
    total_budget: Optional[List[int]] = None,
    chunk_size: int = _ZIP_STREAM_CHUNK_BYTES,
) -> int:
    """Streams a ZIP entry to disk while enforcing actual decompressed byte caps."""
    info = member if isinstance(member, zipfile.ZipInfo) else zf.getinfo(member)
    if not is_safe_zip_member_path(info.filename):
        raise ValueError(f"허용되지 않는 ZIP 경로가 포함되어 있습니다: {info.filename}")
    if is_zip_symlink(info):
        raise ValueError(f"보안 정책 위반: ZIP 내부에 심볼릭 링크가 포함되어 있습니다 ({info.filename}).")

    dest_path.parent.mkdir(parents=True, exist_ok=True)
    written = 0
    try:
        with zf.open(info, "r") as src, open(dest_path, "wb") as dst:
            while True:
                chunk = src.read(chunk_size)
                if not chunk:
                    break
                written += len(chunk)
                if max_entry_bytes > 0 and written > max_entry_bytes:
                    raise ValueError(f"ZIP 항목({info.filename}) 압축 해제 용량이 허용 한도를 초과했습니다.")
                if total_budget is not None:
                    total_budget[0] -= len(chunk)
                    if total_budget[0] < 0:
                        raise ValueError("ZIP 전체 압축 해제 용량이 허용 한도를 초과했습니다.")
                dst.write(chunk)
    except Exception:
        dest_path.unlink(missing_ok=True)
        raise
    return written


def validate_zip_security(zf: zipfile.ZipFile) -> Dict[str, Any]:
    """
    Validates a ZipFile against Zip Slip, symlink injection, entry explosion, and Zip Bomb.
    Raises ValueError on violation.
    """
    infos = zf.infolist()
    if len(infos) > MAX_PACKAGE_ENTRIES:
        raise ValueError(f"패키지 내 파일 수({len(infos)}개)가 허용 한도({MAX_PACKAGE_ENTRIES}개)를 초과했습니다.")

    total_uncompressed = 0
    for info in infos:
        if not is_safe_zip_member_path(info.filename):
            raise ValueError(f"허용되지 않는 ZIP 경로가 포함되어 있습니다: {info.filename}")
        if is_zip_symlink(info):
            raise ValueError(f"보안 정책 위반: ZIP 내부에 심볼릭 링크가 포함되어 있습니다 ({info.filename}).")
        total_uncompressed += max(0, int(info.file_size or 0))
        if total_uncompressed > MAX_PACKAGE_UNCOMPRESSED_BYTES:
            raise ValueError("패키지 압축 해제 용량이 허용 한도(2GB)를 초과했습니다.")

    return {
        "entry_count": len(infos),
        "total_uncompressed_bytes": total_uncompressed,
    }


def build_paper_manifest_entry(
    paper: Dict[str, Any],
    zip_pdf_path: Optional[str] = None,
    attachments: Optional[List[Dict[str, Any]]] = None,
    collection_orig_ids: Optional[List[int]] = None,
) -> Dict[str, Any]:
    """Builds a lossless manifest entry for a single paper."""
    meta: Dict[str, Any] = {}
    for k in PAPER_MANIFEST_METADATA_KEYS:
        if k in paper:
            meta[k] = paper.get(k)

    col_ids: List[int] = []
    if collection_orig_ids is not None:
        col_ids = [int(c) for c in collection_orig_ids if c is not None]
    elif isinstance(paper.get("collections"), list):
        for c in paper["collections"]:
            if isinstance(c, dict) and c.get("id") is not None:
                try:
                    col_ids.append(int(c["id"]))
                except (ValueError, TypeError) as exc:
                    logger.debug("[PackageManifest] Skipping non-int collection id: %s", exc)

    return {
        "orig_id": int(paper["id"]) if paper.get("id") is not None else None,
        "uid": str(paper.get("uid") or "").strip(),
        "file_hash": str(paper.get("file_hash") or "").strip(),
        "zip_pdf_path": zip_pdf_path or "",
        "metadata": meta,
        "collection_orig_ids": col_ids,
        "attachments": list(attachments or []),
    }


def build_collection_manifest_entry(
    collection: Dict[str, Any],
    attachments: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """Builds a lossless manifest entry for a collection."""
    return {
        "orig_id": int(collection["id"]) if collection.get("id") is not None else None,
        "parent_orig_id": int(collection["parent_id"]) if collection.get("parent_id") is not None else None,
        "name": str(collection.get("name") or "이름 없는 컬렉션").strip(),
        "description": str(collection.get("description") or ""),
        "notes": str(collection.get("notes") or ""),
        "icon": str(collection.get("icon") or "folder-open"),
        "color": str(collection.get("color") or ""),
        "sort_order": int(collection.get("sort_order") or 0),
        "attachments": list(attachments or []),
    }


def build_package_manifest(
    scope: str,
    papers: List[Dict[str, Any]],
    collections: Optional[List[Dict[str, Any]]] = None,
    source_library_id: str = "",
    source_library_name: str = "",
) -> Dict[str, Any]:
    """Builds the top-level paperdana_manifest.json payload (v2)."""
    return {
        "format": MANIFEST_FORMAT,
        "manifest_version": MANIFEST_VERSION,
        "exported_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "app_version": __version__,
        "source_library": {
            "library_id": str(source_library_id or "").strip(),
            "name": str(source_library_name or "").strip(),
        },
        "scope": scope,
        "collections": list(collections or []),
        "papers": list(papers or []),
    }


def serialize_manifest(manifest: Dict[str, Any]) -> bytes:
    return json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8")


def _extract_legacy_zip_as_manifest(zf: zipfile.ZipFile) -> Dict[str, Any]:
    """
    Fallback parser for legacy Paperdana packages (v1 without manifest.json) or plain PDF ZIP archives.
    Scans PDF files and optionally enriches metadata from any root .xlsx spreadsheet if present.
    """
    from backend.services.biblio_service import parse_sheet_bytes

    namelist = zf.namelist()
    xlsx_records_by_stem: Dict[str, Dict[str, Any]] = {}
    xlsx_records_by_fn: Dict[str, Dict[str, Any]] = {}

    # Check root-level .xlsx index if present
    for name in namelist:
        if "/" not in name and name.lower().endswith(".xlsx"):
            try:
                xlsx_bytes = read_zip_entry_bounded(zf, name, MAX_LEGACY_XLSX_BYTES)
                recs = parse_sheet_bytes(xlsx_bytes, Path(name).name)
                for r in recs:
                    fn = Path(str(r.get("filepath") or "")).name.lower()
                    if fn:
                        xlsx_records_by_fn[fn] = r
                    title_s = str(r.get("title") or "").strip().lower()
                    if title_s:
                        xlsx_records_by_stem[title_s] = r
            except ValueError:
                raise
            except Exception as exc:
                logger.debug("[PackageManifest] Optional root xlsx parse skipped: %s", exc)
            break

    papers_entries: List[Dict[str, Any]] = []
    idx = 0
    for info in zf.infolist():
        if info.is_dir():
            continue
        name = info.filename
        if not name.lower().endswith(".pdf"):
            continue
        # Ignore macOS metadata artifacts
        base_name = posixpath.basename(name)
        if base_name.startswith("._") or "__MACOSX/" in name:
            continue

        idx += 1
        stem = Path(base_name).stem
        matched_rec = xlsx_records_by_fn.get(base_name.lower()) or {}
        if not matched_rec:
            for k_title, r in xlsx_records_by_stem.items():
                if k_title and (k_title in stem.lower() or stem.lower() in k_title):
                    matched_rec = r
                    break

        meta = {
            "filename": base_name,
            "file_size": int(info.file_size or 0),
            "title": matched_rec.get("title") or stem,
            "subtitle": matched_rec.get("subtitle") or "",
            "authors": matched_rec.get("authors") or "",
            "year": matched_rec.get("year") or "",
            "month": matched_rec.get("month") or "",
            "journal": matched_rec.get("journal") or "",
            "volume": matched_rec.get("volume") or "",
            "issue": matched_rec.get("issue") or "",
            "pages": matched_rec.get("pages") or "",
            "publisher": matched_rec.get("publisher") or "",
            "doc_type": matched_rec.get("doc_type") or "",
            "keywords": matched_rec.get("keywords") or "",
            "abstract": matched_rec.get("abstract") or "",
            "doi": matched_rec.get("doi") or "",
            "url": matched_rec.get("url") or "",
            "issn": matched_rec.get("issn") or "",
            "isbn": matched_rec.get("isbn") or "",
            "language": matched_rec.get("language") or "",
            "tags": matched_rec.get("tags") or "",
            "notes": matched_rec.get("notes") or "",
        }
        papers_entries.append({
            "orig_id": int(matched_rec["id"]) if str(matched_rec.get("id") or "").isdigit() else idx,
            "uid": str(matched_rec.get("uid") or "").strip(),
            "file_hash": str(matched_rec.get("file_hash") or "").strip(),
            "zip_pdf_path": name,
            "metadata": meta,
            "collection_orig_ids": [],
            "attachments": [],
        })

    return {
        "format": MANIFEST_FORMAT,
        "manifest_version": 1,
        "has_manifest": False,
        "exported_at": "",
        "app_version": "",
        "source_library": {"library_id": "", "name": ""},
        "scope": "legacy_zip",
        "collections": [],
        "papers": papers_entries,
    }


def extract_package_manifest(zf: zipfile.ZipFile) -> Dict[str, Any]:
    """
    Validates ZIP security and extracts `paperdana_manifest.json` (v2) if present,
    falling back to legacy Paperdana ZIP / plain PDF ZIP inspection otherwise.
    """
    validate_zip_security(zf)
    names = set(zf.namelist())

    if MANIFEST_FILENAME in names:
        info = zf.getinfo(MANIFEST_FILENAME)
        if info.file_size > MAX_MANIFEST_BYTES:
            raise ValueError("패키지 매니페스트 크기가 허용 한도를 초과했습니다.")
        raw = read_zip_entry_bounded(zf, info, MAX_MANIFEST_BYTES)
        try:
            data = json.loads(raw.decode("utf-8-sig"))
        except Exception as exc:
            raise ValueError(f"손상된 패키지 매니페스트(paperdana_manifest.json): {exc}") from exc

        if not isinstance(data, dict) or data.get("format") != MANIFEST_FORMAT:
            raise ValueError("유효한 Paperdana 패키지 매니페스트 형식이 아닙니다.")
        if not isinstance(data.get("papers"), list):
            raise ValueError("패키지 매니페스트에 논문 목록(papers)이 누락되었습니다.")

        # Ensure all referenced zip paths are safe
        for p in data.get("papers", []):
            zp = str(p.get("zip_pdf_path") or "").strip()
            if zp and not is_safe_zip_member_path(zp):
                raise ValueError(f"허용되지 않는 논문 파일 경로입니다: {zp}")
            for att in p.get("attachments") or []:
                azp = str(att.get("zip_path") or "").strip()
                if azp and not is_safe_zip_member_path(azp):
                    raise ValueError(f"허용되지 않는 첨부 파일 경로입니다: {azp}")
        for c in data.get("collections") or []:
            for att in c.get("attachments") or []:
                azp = str(att.get("zip_path") or "").strip()
                if azp and not is_safe_zip_member_path(azp):
                    raise ValueError(f"허용되지 않는 컬렉션 첨부 경로입니다: {azp}")

        data["has_manifest"] = True
        return data

    return _extract_legacy_zip_as_manifest(zf)
