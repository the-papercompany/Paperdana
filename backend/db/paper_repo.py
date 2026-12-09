import logging
import os
import re
import json
import shutil
import hashlib
import sqlite3
import uuid
from pathlib import Path
from datetime import datetime, timedelta, timezone
from typing import List, Dict, Any, Optional, Sequence, Tuple
from contextlib import closing, nullcontext

from backend.config import (
    LIBRARY_ROOT, PAPERS_DIR, ATTACHMENTS_DIR, THUMBNAILS_DIR,
    is_library_setup_completed, resolve_library_path, to_relative_posix,
    LIBRARY_WRITE_LOCK
)
from backend.db.connection import (
    get_connection, db_session, is_library_read_only
)
from backend.journal_normalizer import (
    clean_month_value, compute_journal_issue, normalize_volume_issue,
    format_journal_cite, is_num_in_journal_sqlite
)
from backend.language_normalizer import normalize_language
from backend.fulltext_normalizer import has_cjk, normalize_meta_text
from backend.search_query import (
    DIAG_NUM_IN_JOURNAL_NEG as _DIAG_NUM_IN_JOURNAL_NEG,
    DIAG_NUM_IN_JOURNAL_POS as _DIAG_NUM_IN_JOURNAL_POS,
    DOC_TYPE_QUERY_ALIASES as _DOC_TYPE_QUERY_ALIASES,
    EXACT_QUOTED_FIELD_INDICES as _EXACT_QUOTED_FIELD_INDICES,
    FIELD_SEARCH_PREFIXES,
    FIELD_SEARCH_SPECS as _FIELD_SEARCH_SPECS,
    INDEX_STATUS_PREFIXES,
    INDEX_STATUS_VALUES,
    MEMO_SEARCH_PREFIXES,
    SCOPE_SEARCH_PREFIXES,
    SPECIAL_SEARCH_TOKENS,
    SearchTerm,
    TYPE_SEARCH_PREFIXES as _TYPE_SEARCH_PREFIXES,
    match_prefix as _match_prefix,
    parse_search_clauses,
    term_to_raw_token,
)

logger = logging.getLogger("paperdana.paper_repo")

def clean_year_value(val: Any) -> Optional[str]:
    """HTML 태그·속성 주입 문자(<, >, &, ", ')만 제거하고 비표준 학술 연도('2024a', 'In Press', '미상' 등)는 보존합니다."""
    if val is None:
        return None
    cleaned = re.sub(r'[<>&"\'\x00-\x1f]', '', str(val)).strip()
    return cleaned[:32]

def _safe_get_file_mtime_ns(filepath_val: Optional[str] = None, filename_val: Optional[str] = None) -> int:
    """디스크 PDF 파일의 st_mtime_ns를 안전하게 조회합니다."""
    try:
        if filepath_val:
            p = resolve_library_path(filepath_val)
            if p.exists() and p.is_file():
                return int(p.stat().st_mtime_ns)
        if filename_val:
            p = PAPERS_DIR / Path(str(filename_val)).name
            if p.exists() and p.is_file():
                return int(p.stat().st_mtime_ns)
    except Exception:
        pass
    return 0

def upsert_paper(paper_data: Dict[str, Any], overwrite_metadata: bool = False, conn: Optional[sqlite3.Connection] = None) -> int:
    # Ensure all bibliographic fields exist with defaults
    defaults = {
        "file_size": 0, "file_mtime_ns": 0, "page_count": 0,
        "title": "", "subtitle": "", "authors": "", "year": None, "month": "",
        "journal": "", "volume": "", "issue": "", "pages": "", "publisher": "",
        "journal_issue": "", "doc_type": "", "keywords": "", "abstract": "",
        "doi": "", "url": "", "issn": "", "isbn": "", "language": "",
        "extra_meta": "{}", "tags": "", "notes": "", "thumbnail_path": "",
        "file_hash": "", "uid": "", "is_missing": 0, "is_deleted": 0, "pdf_meta_status": "none",
        "text_fp_0": "", "text_fp_1": "", "has_pdf_annotations": 0
    }
    for k, v in defaults.items():
        if k not in paper_data or paper_data[k] is None:
            paper_data[k] = v

    paper_data["overwrite_meta"] = 1 if overwrite_metadata else 0

    if not paper_data.get("file_mtime_ns"):
        paper_data["file_mtime_ns"] = _safe_get_file_mtime_ns(
            paper_data.get("filepath"), paper_data.get("filename")
        )

    if "year" in paper_data and paper_data["year"] is not None:
        paper_data["year"] = clean_year_value(paper_data["year"])

    if "month" in paper_data and paper_data["month"]:
        paper_data["month"] = clean_month_value(paper_data["month"])

    # 언어는 저장 시점에 ISO 639-1 코드로 접는다(SSOT). 스크래퍼의 "한국어",
    # Google Books 의 "ko" 처럼 표기가 섞여 들어와도 DB 에는 하나의 형식만 남는다.
    if "language" in paper_data:
        paper_data["language"] = normalize_language(paper_data.get("language"))

    if not paper_data.get("journal_issue"):
        paper_data["journal_issue"] = compute_journal_issue(paper_data.get("journal"), paper_data.get("volume"), paper_data.get("issue"))

    if not paper_data.get("uid") or not str(paper_data.get("uid")).strip():
        paper_data["uid"] = str(uuid.uuid4())
    else:
        paper_data["uid"] = str(paper_data["uid"]).strip()

    ctx = nullcontext(conn) if conn is not None else db_session()
    with ctx as active_conn:
        cursor = active_conn.cursor()
        cursor.execute("""
            INSERT INTO papers (
                uid, filename, filepath, file_size, file_mtime_ns, page_count, file_hash, is_missing, is_deleted,
                title, subtitle, authors, year, month,
                journal, volume, issue, pages, publisher, journal_issue,
                doc_type, keywords, abstract, doi, url, issn, isbn, language, extra_meta, tags, notes, thumbnail_path, pdf_meta_status, text_fp_0, text_fp_1, has_pdf_annotations, updated_at
            ) VALUES (
                :uid, :filename, :filepath, :file_size, :file_mtime_ns, :page_count, :file_hash, :is_missing, :is_deleted,
                :title, :subtitle, :authors, :year, :month,
                :journal, :volume, :issue, :pages, :publisher, :journal_issue,
                :doc_type, :keywords, :abstract, :doi, :url, :issn, :isbn, :language, :extra_meta, :tags, :notes, :thumbnail_path, :pdf_meta_status, :text_fp_0, :text_fp_1, :has_pdf_annotations, CURRENT_TIMESTAMP
            )
            ON CONFLICT(filename) DO UPDATE SET
                uid = CASE WHEN papers.uid IS NOT NULL AND papers.uid != '' THEN papers.uid ELSE excluded.uid END,
                filepath = excluded.filepath,
                file_size = excluded.file_size,
                file_mtime_ns = CASE WHEN excluded.file_mtime_ns > 0 THEN excluded.file_mtime_ns ELSE papers.file_mtime_ns END,
                page_count = excluded.page_count,
                file_hash = CASE WHEN excluded.file_hash IS NOT NULL AND excluded.file_hash != '' THEN excluded.file_hash ELSE papers.file_hash END,
                is_missing = 0,
                is_deleted = CASE WHEN papers.is_deleted = 1 THEN 1 ELSE excluded.is_deleted END,
                title = CASE
                    WHEN :overwrite_meta = 1 THEN COALESCE(NULLIF(excluded.title, ''), papers.title)
                    WHEN papers.title IS NOT NULL AND papers.title != '' THEN papers.title
                    ELSE excluded.title
                END,
                subtitle = CASE
                    WHEN :overwrite_meta = 1 THEN COALESCE(NULLIF(excluded.subtitle, ''), papers.subtitle)
                    WHEN papers.subtitle IS NOT NULL AND papers.subtitle != '' THEN papers.subtitle
                    ELSE excluded.subtitle
                END,
                authors = CASE
                    WHEN :overwrite_meta = 1 THEN COALESCE(NULLIF(excluded.authors, ''), papers.authors)
                    WHEN papers.authors IS NOT NULL AND papers.authors != '' THEN papers.authors
                    ELSE excluded.authors
                END,
                year = CASE
                    WHEN :overwrite_meta = 1 THEN COALESCE(NULLIF(excluded.year, ''), papers.year)
                    WHEN papers.year IS NOT NULL AND papers.year != '' THEN papers.year
                    ELSE excluded.year
                END,
                month = CASE
                    WHEN :overwrite_meta = 1 THEN COALESCE(NULLIF(excluded.month, ''), papers.month)
                    WHEN papers.month IS NOT NULL AND papers.month != '' THEN papers.month
                    ELSE excluded.month
                END,
                journal = CASE
                    WHEN :overwrite_meta = 1 THEN COALESCE(NULLIF(excluded.journal, ''), papers.journal)
                    WHEN papers.journal IS NOT NULL AND papers.journal != '' THEN papers.journal
                    ELSE excluded.journal
                END,
                volume = CASE
                    WHEN :overwrite_meta = 1 THEN COALESCE(NULLIF(excluded.volume, ''), papers.volume)
                    WHEN papers.volume IS NOT NULL AND papers.volume != '' THEN papers.volume
                    ELSE excluded.volume
                END,
                issue = CASE
                    WHEN :overwrite_meta = 1 THEN COALESCE(NULLIF(excluded.issue, ''), papers.issue)
                    WHEN papers.issue IS NOT NULL AND papers.issue != '' THEN papers.issue
                    ELSE excluded.issue
                END,
                pages = CASE
                    WHEN :overwrite_meta = 1 THEN COALESCE(NULLIF(excluded.pages, ''), papers.pages)
                    WHEN papers.pages IS NOT NULL AND papers.pages != '' THEN papers.pages
                    ELSE excluded.pages
                END,
                publisher = CASE
                    WHEN :overwrite_meta = 1 THEN COALESCE(NULLIF(excluded.publisher, ''), papers.publisher)
                    WHEN papers.publisher IS NOT NULL AND papers.publisher != '' THEN papers.publisher
                    ELSE excluded.publisher
                END,
                journal_issue = CASE
                    WHEN :overwrite_meta = 1 THEN COALESCE(NULLIF(excluded.journal_issue, ''), papers.journal_issue)
                    WHEN papers.journal_issue IS NOT NULL AND papers.journal_issue != '' THEN papers.journal_issue
                    ELSE excluded.journal_issue
                END,
                doc_type = CASE
                    WHEN :overwrite_meta = 1 THEN COALESCE(NULLIF(excluded.doc_type, ''), papers.doc_type)
                    WHEN papers.doc_type IS NOT NULL AND papers.doc_type != '' THEN papers.doc_type
                    ELSE excluded.doc_type
                END,
                keywords = CASE
                    WHEN :overwrite_meta = 1 THEN COALESCE(NULLIF(excluded.keywords, ''), papers.keywords)
                    WHEN papers.keywords IS NOT NULL AND papers.keywords != '' THEN papers.keywords
                    ELSE excluded.keywords
                END,
                abstract = CASE
                    WHEN :overwrite_meta = 1 THEN COALESCE(NULLIF(excluded.abstract, ''), papers.abstract)
                    WHEN papers.abstract IS NOT NULL AND papers.abstract != '' THEN papers.abstract
                    ELSE excluded.abstract
                END,
                doi = CASE
                    WHEN :overwrite_meta = 1 THEN COALESCE(NULLIF(excluded.doi, ''), papers.doi)
                    WHEN papers.doi IS NOT NULL AND papers.doi != '' THEN papers.doi
                    ELSE excluded.doi
                END,
                url = CASE
                    WHEN :overwrite_meta = 1 THEN COALESCE(NULLIF(excluded.url, ''), papers.url)
                    WHEN papers.url IS NOT NULL AND papers.url != '' THEN papers.url
                    ELSE excluded.url
                END,
                issn = CASE
                    WHEN :overwrite_meta = 1 THEN COALESCE(NULLIF(excluded.issn, ''), papers.issn)
                    WHEN papers.issn IS NOT NULL AND papers.issn != '' THEN papers.issn
                    ELSE excluded.issn
                END,
                isbn = CASE
                    WHEN :overwrite_meta = 1 THEN COALESCE(NULLIF(excluded.isbn, ''), papers.isbn)
                    WHEN papers.isbn IS NOT NULL AND papers.isbn != '' THEN papers.isbn
                    ELSE excluded.isbn
                END,
                language = CASE
                    WHEN :overwrite_meta = 1 THEN COALESCE(NULLIF(excluded.language, ''), papers.language)
                    WHEN papers.language IS NOT NULL AND papers.language != '' THEN papers.language
                    ELSE excluded.language
                END,
                pdf_meta_status = CASE
                    WHEN excluded.pdf_meta_status IS NOT NULL AND excluded.pdf_meta_status != 'none' THEN excluded.pdf_meta_status
                    ELSE papers.pdf_meta_status
                END,
                extra_meta = CASE
                    WHEN :overwrite_meta = 1 THEN CASE WHEN excluded.extra_meta IS NOT NULL AND excluded.extra_meta != '' AND excluded.extra_meta != '{}' THEN excluded.extra_meta ELSE papers.extra_meta END
                    WHEN papers.extra_meta IS NOT NULL AND papers.extra_meta != '' AND papers.extra_meta != '{}' THEN papers.extra_meta
                    ELSE excluded.extra_meta
                END,
                tags = CASE
                    WHEN papers.tags IS NOT NULL AND papers.tags != '' THEN papers.tags
                    ELSE excluded.tags
                END,
                notes = CASE
                    WHEN :overwrite_meta = 1 THEN COALESCE(NULLIF(excluded.notes, ''), papers.notes)
                    WHEN papers.notes IS NOT NULL AND papers.notes != '' THEN papers.notes
                    ELSE excluded.notes
                END,
                thumbnail_path = CASE
                    WHEN excluded.thumbnail_path IS NOT NULL AND excluded.thumbnail_path != '' THEN excluded.thumbnail_path
                    ELSE papers.thumbnail_path
                END,
                text_fp_0 = CASE WHEN excluded.text_fp_0 IS NOT NULL AND excluded.text_fp_0 != '' THEN excluded.text_fp_0 ELSE papers.text_fp_0 END,
                text_fp_1 = CASE WHEN excluded.text_fp_1 IS NOT NULL AND excluded.text_fp_1 != '' THEN excluded.text_fp_1 ELSE papers.text_fp_1 END,
                has_pdf_annotations = CASE WHEN excluded.has_pdf_annotations != 0 THEN excluded.has_pdf_annotations ELSE papers.has_pdf_annotations END,
                updated_at = CURRENT_TIMESTAMP
        """, paper_data)
        cursor.execute("SELECT id FROM papers WHERE filename = ?", (paper_data["filename"],))
        row = cursor.fetchone()
        return row[0] if row else cursor.lastrowid

_SCHEME_PREFIX_RE = re.compile(r"^[a-zA-Z][a-zA-Z0-9+.-]*:")
_HOST_PORT_PREFIX_RE = re.compile(r"^[a-zA-Z0-9.-]+:\d+(?:[/\?#]|$)")


def normalize_external_url(raw_url: Any, reject_invalid: bool = False) -> str:
    """SEC-09 (261107): 외부 링크 URL 스킴을 서버에서 일관되게 정규화·검증한다.

    - 공백·제어문자 제거 후 빈 문자열이면 `""` 반환
    - `http://` 또는 `https://` 스킴만 허용 (스킴 생략 시 `https://` 자동 보충)
    - `javascript:`, `data:`, `vbscript:`, `file:` 등 비허용 스킴은 차단 (`reject_invalid=True` 이면 ValueError)
    """
    if raw_url is None:
        return ""
    cleaned = re.sub(r"[\x00-\x20]+", "", str(raw_url).strip())
    if not cleaned:
        return ""

    if _SCHEME_PREFIX_RE.match(cleaned) and not _HOST_PORT_PREFIX_RE.match(cleaned):
        scheme = cleaned.split(":", 1)[0].lower()
        if scheme in ("http", "https"):
            if not cleaned.lower().startswith(("http://", "https://")):
                if reject_invalid:
                    raise ValueError("유효하지 않은 HTTP(S) URL 형식입니다.")
                return ""
            return cleaned
        if reject_invalid:
            raise ValueError(f"허용되지 않는 URL 스킴입니다 ({scheme}:). http:// 또는 https:// 주소만 사용할 수 있습니다.")
        return ""

    if cleaned.startswith("//"):
        return "https:" + cleaned
    return "https://" + cleaned


def _extract_web_links_from_paper_dict(paper: Dict[str, Any]) -> List[Dict[str, Any]]:
    """extra_meta JSON에서 web_links 배열을 추출하고, 없으면 단일 link_url을 폴백으로 구성합니다."""
    web_links: List[Dict[str, Any]] = []
    raw_extra = paper.get("extra_meta")
    if raw_extra:
        try:
            extra_obj = json.loads(raw_extra) if isinstance(raw_extra, str) else raw_extra
            if isinstance(extra_obj, dict) and isinstance(extra_obj.get("web_links"), list):
                for l in extra_obj["web_links"]:
                    if isinstance(l, dict):
                        safe_u = normalize_external_url(l.get("url", ""), reject_invalid=False)
                        if safe_u:
                            item = dict(l)
                            item["url"] = safe_u
                            web_links.append(item)
        except Exception:
            pass

    if not web_links:
        single_url = normalize_external_url(paper.get("link_url") or paper.get("google_doc_url") or "", reject_invalid=False)
        if single_url:
            web_links = [{"id": 1, "url": single_url, "title": "외부 웹 링크"}]
    return web_links

_THUMB_PATH_CACHE_LOCK = None
try:
    import threading as _threading
    _THUMB_PATH_CACHE_LOCK = _threading.Lock()
except Exception:
    pass
# Per-library (db_path -> (epoch, {paper_id: (exists, thumb_path)})) cache for concurrent multi-library
_THUMB_PATH_CACHES: Dict[str, Tuple[Tuple[Any, ...], Dict[int, Tuple[bool, Optional[str]]]]] = {}
_MAX_CACHED_LIBRARIES = 16


def _current_db_stat_epoch() -> Tuple[Any, ...]:
    from backend.config import DB_PATH
    from backend.db.connection import get_db_cache_epoch
    return get_db_cache_epoch(DB_PATH)


def peek_paper_thumbnail_path(paper_id: int) -> Optional[Tuple[bool, Optional[str]]]:
    """Non-blocking RAM cache lookup for get_thumbnail async fast-path. Returns None on miss."""
    epoch = _current_db_stat_epoch()
    db_key = str(epoch[0])
    pid = int(paper_id)
    if _THUMB_PATH_CACHE_LOCK is not None:
        with _THUMB_PATH_CACHE_LOCK:
            entry = _THUMB_PATH_CACHES.get(db_key)
            if entry is not None and entry[0] == epoch:
                if pid in entry[1]:
                    return entry[1][pid]
            elif entry is not None:
                _THUMB_PATH_CACHES[db_key] = (epoch, {})
    return None


def get_paper_thumbnail_path(paper_id: int) -> Tuple[bool, Optional[str]]:
    """썸네일 서빙 전용 초경량 조회: (paper_exists, thumbnail_path).

    get_paper_by_id() 의 SELECT * + 컬렉션 JOIN + 첨부파일 조회 + JSON 파싱을 생략하고
    DB 파일 (mtime_ns, size) 기반 캐시 + PK 단일 컬럼 조회만 수행한다.
    """
    epoch = _current_db_stat_epoch()
    db_key = str(epoch[0])
    pid = int(paper_id)

    if _THUMB_PATH_CACHE_LOCK is not None:
        with _THUMB_PATH_CACHE_LOCK:
            entry = _THUMB_PATH_CACHES.get(db_key)
            if entry is not None and entry[0] == epoch:
                if pid in entry[1]:
                    return entry[1][pid]
            else:
                if len(_THUMB_PATH_CACHES) >= _MAX_CACHED_LIBRARIES and db_key not in _THUMB_PATH_CACHES:
                    _THUMB_PATH_CACHES.pop(next(iter(_THUMB_PATH_CACHES)), None)
                _THUMB_PATH_CACHES[db_key] = (epoch, {})

    with closing(get_connection()) as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT thumbnail_path FROM papers WHERE id = ?", (pid,))
        row = cursor.fetchone()
        result: Tuple[bool, Optional[str]] = (True, row[0]) if row is not None else (False, None)

    if _THUMB_PATH_CACHE_LOCK is not None and epoch[2] > 0:
        with _THUMB_PATH_CACHE_LOCK:
            entry = _THUMB_PATH_CACHES.get(db_key)
            if entry is not None and entry[0] == epoch:
                if len(entry[1]) > 4096:
                    entry[1].clear()
                entry[1][pid] = result
    return result


_PDF_VIEW_META_CACHE_LOCK = _threading.Lock() if _THUMB_PATH_CACHE_LOCK is not None else None
_PDF_VIEW_META_CACHES: Dict[str, Tuple[Tuple[Any, ...], Dict[int, Optional[Dict[str, Optional[str]]]]]] = {}


def peek_paper_pdf_view_meta(paper_id: int) -> Tuple[bool, Optional[Dict[str, Optional[str]]]]:
    """PDF 스트리밍/Range 요청 전용 논블로킹 RAM 캐시 조회.

    Returns:
        (cache_hit, meta_or_None). cache_hit=False 이면 DB 조회(get_paper_pdf_view_meta)가 필요하다.
    """
    epoch = _current_db_stat_epoch()
    db_key = str(epoch[0])
    pid = int(paper_id)
    if _PDF_VIEW_META_CACHE_LOCK is not None:
        with _PDF_VIEW_META_CACHE_LOCK:
            entry = _PDF_VIEW_META_CACHES.get(db_key)
            if entry is not None and entry[0] == epoch:
                if pid in entry[1]:
                    return True, entry[1][pid]
            elif entry is not None:
                _PDF_VIEW_META_CACHES[db_key] = (epoch, {})
    return False, None


def get_paper_pdf_view_meta(paper_id: int) -> Optional[Dict[str, Optional[str]]]:
    """PDF 뷰어(/view, /download) 전용 초경량 조회: filepath, filename, file_hash 만 반환.

    PDF.js 가 단일 논문 열람 시 10~30회 발행하는 HTTP 206 Range 요청마다
    get_paper_by_id() 의 SELECT * + 컬렉션/첨부 JOIN + JSON 파싱을 반복하지 않도록
    DB epoch 기반 캐시 + PK 3컬럼 조회만 수행한다.
    """
    epoch = _current_db_stat_epoch()
    db_key = str(epoch[0])
    pid = int(paper_id)

    if _PDF_VIEW_META_CACHE_LOCK is not None:
        with _PDF_VIEW_META_CACHE_LOCK:
            entry = _PDF_VIEW_META_CACHES.get(db_key)
            if entry is not None and entry[0] == epoch:
                if pid in entry[1]:
                    return entry[1][pid]
            else:
                if len(_PDF_VIEW_META_CACHES) >= _MAX_CACHED_LIBRARIES and db_key not in _PDF_VIEW_META_CACHES:
                    _PDF_VIEW_META_CACHES.pop(next(iter(_PDF_VIEW_META_CACHES)), None)
                _PDF_VIEW_META_CACHES[db_key] = (epoch, {})

    with closing(get_connection()) as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT filepath, filename, file_hash FROM papers WHERE id = ?", (pid,))
        row = cursor.fetchone()
        result: Optional[Dict[str, Optional[str]]] = (
            {"filepath": row[0], "filename": row[1], "file_hash": row[2]}
            if row is not None
            else None
        )

    if _PDF_VIEW_META_CACHE_LOCK is not None and epoch[2] > 0:
        with _PDF_VIEW_META_CACHE_LOCK:
            entry = _PDF_VIEW_META_CACHES.get(db_key)
            if entry is not None and entry[0] == epoch:
                if len(entry[1]) > 4096:
                    entry[1].clear()
                entry[1][pid] = result
    return result


def get_paper_by_id(paper_id: int) -> Optional[Dict[str, Any]]:
    with closing(get_connection()) as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM papers WHERE id = ?", (paper_id,))
        row = cursor.fetchone()
        if not row:
            return None
        paper = dict(row)

        # Collections
        try:
            cursor.execute("""
                SELECT c.id, c.name, c.icon, c.color, c.parent_id
                FROM collections c
                JOIN paper_collections pc ON c.id = pc.collection_id
                WHERE pc.paper_id = ?
                ORDER BY c.sort_order ASC, c.name ASC
            """, (paper_id,))
            paper["collections"] = [dict(c) for c in cursor.fetchall()]
        except Exception as e:
            logger.error(f"Warning: Failed to fetch collections for paper {paper_id}: {e}")
            paper["collections"] = []

        # Web links parsed from extra_meta
        web_links = _extract_web_links_from_paper_dict(paper)
        paper["web_links"] = web_links

        # Linked Research Document Attachments (1:N)
        try:
            cursor.execute("SELECT * FROM paper_attachments WHERE paper_id = ? ORDER BY id ASC", (paper_id,))
            att_rows = [dict(r) for r in cursor.fetchall()]
            paper["attachments"] = att_rows
            if att_rows:
                paper["attachment"] = att_rows[0]
                paper["has_attachment"] = True
                if len(att_rows) == 1:
                    paper["attachment_name"] = att_rows[0]["original_name"]
                else:
                    paper["attachment_name"] = f"{att_rows[0]['original_name']} 외 {len(att_rows) - 1}건"
            else:
                has_web_link = bool(web_links or paper.get("link_url") or paper.get("google_doc_url"))
                paper["attachment"] = None
                paper["has_attachment"] = has_web_link
                paper["attachment_name"] = (web_links[0].get("title") or "연결 웹 링크 등록됨") if has_web_link else ""
        except Exception as e:
            logger.error(f"Warning: Failed to fetch attachments for paper {paper_id}: {e}")
            has_web_link = bool(web_links or paper.get("link_url") or paper.get("google_doc_url"))
            paper["attachments"] = []
            paper["attachment"] = None
            paper["has_attachment"] = has_web_link
            paper["attachment_name"] = "연결 웹 링크 등록됨" if has_web_link else ""
        _enrich_journal_fields(paper)

        return paper


def _enrich_journal_fields(paper: Dict[str, Any]) -> None:
    """Normalizes volume/issue fields and sets card/list venue label (publisher for books, journal_cite otherwise)."""
    norm = normalize_volume_issue(paper.get("volume"), paper.get("issue"), threshold=7)
    paper["vol_norm"] = norm
    paper["vol_short"] = norm["short"]
    paper["vol_paren"] = norm["paren"]
    raw_dtype = str(paper.get("doc_type") or "").strip().lower()
    if raw_dtype in ("book", "monograph"):
        paper["journal_cite"] = str(paper.get("publisher") or "").strip()
    else:
        paper["journal_cite"] = format_journal_cite(
            paper.get("journal"), paper.get("volume"), paper.get("issue"),
            style="short", threshold=7,
        )

def get_paper_by_filename(filename: str) -> Optional[Dict[str, Any]]:
    with closing(get_connection()) as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM papers WHERE filename = ?", (filename,))
        row = cursor.fetchone()
        return dict(row) if row else None

# ── 서지 부분 일치 (B4, v0.10.21) ────────────────────────────────────────────
# papers_fts(unicode61)는 띄어쓰기 단위 앞부분 일치라 한·중·일 복합어 안쪽('인문서지'의 '서지')을 못 찾는다.
# 한·중·일 글자가 든 검색어는 정규화한 서지 원문(14개 열을 이어 붙인 것)에서 부분 일치로 찾는다.
# 열 사이는 META_FIELD_SEP(U+E00F, char 57359)으로 잇는다 — 공백이 아니라서 공백 제거 정규화가 열 경계를 붙이지 않는다
# (char(30)은 파이썬 \s 에 들어가 지워지고, U+E000·E001 은 스니펫 강조 표지라 정규화에서 지워진다).
_META_NORM_COLUMNS = (
    "title", "subtitle", "authors", "journal", "publisher", "keywords", "filename",
    "abstract", "year", "tags", "notes", "journal_issue", "volume", "issue",
)
_META_NORM_EXPR = "pd_meta_norm(" + " || char(57359) || ".join(f"COALESCE({c}, '')" for c in _META_NORM_COLUMNS) + ")"


def _register_meta_norm(conn: sqlite3.Connection) -> None:
    """검색 연결에만 정규화 함수를 단다 (읽기 전용 질의에서만 쓰므로 트리거·다른 연결에는 영향 없음)."""
    conn.create_function("pd_meta_norm", 1, normalize_meta_text, deterministic=True)


def _cjk_meta_clause(term: str) -> Tuple[str, str]:
    needle = normalize_meta_text(term).replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"({_META_NORM_EXPR} LIKE ? ESCAPE '\\')", f"%{needle}%"


def _like_escape(s_val: str) -> str:
    return (s_val or "").replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _build_fts_token_piece(raw: str, exact: bool = False) -> Optional[str]:
    clean = (raw or "").replace('"', " ").strip()
    if not clean or clean in ("*", "-", "+", "~", "^", ":", "(", ")"):
        return None
    words = [w for w in clean.split() if w]
    if not words:
        return None
    if exact or len(words) > 1:
        return '"' + " ".join(words) + '"'
    return f'"{words[0]}"*'


def build_fts_match_query(tokens: Sequence[Any]) -> Optional[str]:
    """
    Builds a safe, sanitized FTS5 MATCH expression from free-text search tokens (APP-11).
    Accepts plain strings, (text, exact) tuples, or SearchTerm objects.
    """
    safe_terms = []
    for item in tokens:
        if isinstance(item, SearchTerm):
            piece = _build_fts_token_piece(item.value, exact=item.quoted)
        elif isinstance(item, tuple) and len(item) == 2:
            piece = _build_fts_token_piece(str(item[0]), exact=bool(item[1]))
        else:
            piece = _build_fts_token_piece(str(item), exact=False)
        if piece:
            safe_terms.append(piece)
    return " ".join(safe_terms) if safe_terms else None


def _all_meta_like_clause(raw_val: str) -> Tuple[str, List[str]]:
    esc_val = _like_escape(raw_val)
    sql = """(
        COALESCE(title, '') LIKE ? ESCAPE '\\' OR
        COALESCE(subtitle, '') LIKE ? ESCAPE '\\' OR
        COALESCE(authors, '') LIKE ? ESCAPE '\\' OR
        COALESCE(journal, '') LIKE ? ESCAPE '\\' OR
        COALESCE(publisher, '') LIKE ? ESCAPE '\\' OR
        COALESCE(keywords, '') LIKE ? ESCAPE '\\' OR
        COALESCE(filename, '') LIKE ? ESCAPE '\\' OR
        COALESCE(abstract, '') LIKE ? ESCAPE '\\' OR
        COALESCE(year, '') LIKE ? ESCAPE '\\' OR
        COALESCE(tags, '') LIKE ? ESCAPE '\\' OR
        COALESCE(notes, '') LIKE ? ESCAPE '\\' OR
        COALESCE(journal_issue, '') LIKE ? ESCAPE '\\' OR
        COALESCE(volume, '') LIKE ? ESCAPE '\\' OR
        COALESCE(issue, '') LIKE ? ESCAPE '\\'
    )"""
    return sql, [f"%{esc_val}%"] * 14


_HAS_FIELD_SQL_MAP: Dict[str, str] = {
    "title": "(length(trim(COALESCE(title, ''))) > 0)",
    "authors": "(length(trim(COALESCE(authors, ''))) > 0)",
    "year": "(length(trim(COALESCE(year, ''))) > 0)",
    "journal": "(length(trim(COALESCE(journal, ''))) > 0)",
    "volume": "(length(trim(COALESCE(volume, ''))) > 0 OR length(trim(COALESCE(issue, ''))) > 0 OR length(trim(COALESCE(journal_issue, ''))) > 0)",
    "publisher": "(length(trim(COALESCE(publisher, ''))) > 0)",
    "keywords": "(length(trim(COALESCE(keywords, ''))) > 0)",
    "tags": "(length(trim(COALESCE(tags, ''))) > 0)",
    "notes": "(length(trim(COALESCE(notes, ''))) > 0)",
    "abstract": "(length(trim(COALESCE(abstract, ''))) > 0)",
    "doi": "(length(trim(COALESCE(doi, ''))) > 0)",
    "pdf": "(COALESCE(is_missing, 0) = 0 AND length(trim(COALESCE(filepath, ''))) > 0)",
    "attachment": (
        "(id IN (SELECT DISTINCT paper_id FROM paper_attachments)"
        " OR length(trim(COALESCE(link_url, ''))) > 0"
        " OR length(trim(COALESCE(google_doc_url, ''))) > 0"
        " OR (CASE WHEN json_valid(extra_meta) THEN COALESCE(json_array_length(json_extract(extra_meta, '$.web_links')), 0) > 0 ELSE 0 END))"
    ),
    "link": (
        "(length(trim(COALESCE(url, ''))) > 0"
        " OR length(trim(COALESCE(link_url, ''))) > 0"
        " OR length(trim(COALESCE(google_doc_url, ''))) > 0"
        " OR (CASE WHEN json_valid(extra_meta) THEN COALESCE(json_array_length(json_extract(extra_meta, '$.web_links')), 0) > 0 ELSE 0 END))"
    ),
}


def _build_meta_clause_sql(
    conn: sqlite3.Connection,
    cursor: sqlite3.Cursor,
    terms: List[SearchTerm],
    fulltext_union_ids: Optional[List[int]] = None,
) -> Tuple[Optional[str], List[Any]]:
    """단일 AND 절(SearchTerm 목록)을 SQL 조건식과 파라미터 목록으로 컴파일한다."""
    sql_parts: List[str] = []
    sql_params: List[Any] = []
    pos_non_cjk: List[SearchTerm] = []
    pos_cjk: List[SearchTerm] = []
    neg_non_cjk: List[SearchTerm] = []
    neg_cjk: List[SearchTerm] = []
    norm_registered = False
    diag_registered = False

    def _ensure_norm() -> None:
        nonlocal norm_registered
        if not norm_registered:
            _register_meta_norm(conn)
            norm_registered = True

    def _ensure_diag() -> None:
        nonlocal diag_registered
        if not diag_registered:
            conn.create_function("pd_has_num_in_journal", 1, is_num_in_journal_sqlite, deterministic=True)
            diag_registered = True

    for term in terms:
        if term.kind == "field":
            _prefixes, base_sql, repeat_count, cols = _FIELD_SEARCH_SPECS[term.field_index]
            exact_match = term.quoted and (term.field_index in _EXACT_QUOTED_FIELD_INDICES)
            if exact_match:
                if has_cjk(term.value):
                    _ensure_norm()
                    needle = normalize_meta_text(term.value)
                    col_expr = " OR ".join(
                        f"(length(trim(COALESCE({c}, ''))) > 0 AND pd_meta_norm(COALESCE({c}, '')) = ?)"
                        for c in cols
                    )
                    part_sql = f"({col_expr})"
                    part_params = [needle] * len(cols)
                else:
                    val = term.value.strip()
                    col_expr = " OR ".join(
                        f"LOWER(trim(COALESCE({c}, ''))) = LOWER(?)"
                        for c in cols
                    )
                    part_sql = f"({col_expr})"
                    part_params = [val] * len(cols)
            elif has_cjk(term.value):
                _ensure_norm()
                needle = _like_escape(normalize_meta_text(term.value))
                col_expr = " OR ".join(f"pd_meta_norm(COALESCE({c}, '')) LIKE ? ESCAPE '\\'" for c in cols)
                part_sql = f"({col_expr})"
                part_params = [f"%{needle}%"] * len(cols)
            else:
                val = _like_escape(term.value)
                part_sql = base_sql
                part_params = [f"%{val}%"] * repeat_count
            sql_parts.append(f"NOT ({part_sql})" if term.negated else part_sql)
            sql_params.extend(part_params)

        elif term.kind == "has":
            pred = _HAS_FIELD_SQL_MAP.get(term.value) if not term.invalid else None
            if not pred:
                sql_parts.append("0 = 1")
            else:
                sql_parts.append(f"NOT ({pred})" if term.negated else pred)

        elif term.kind == "type":
            norm_type_key = re.sub(r"\s+", "", term.value)
            mapped_types = _DOC_TYPE_QUERY_ALIASES.get(norm_type_key)
            if mapped_types:
                placeholders = ", ".join("?" for _ in mapped_types)
                cond = f"LOWER(COALESCE(doc_type, '')) IN ({placeholders})"
                cond_params: List[Any] = list(mapped_types)
            else:
                cond = "LOWER(COALESCE(doc_type, '')) = ?"
                cond_params = [term.value]
            sql_parts.append(f"NOT ({cond})" if term.negated else cond)
            sql_params.extend(cond_params)

        elif term.kind == "diag" and term.value == "num_in_journal":
            _ensure_diag()
            if term.negated:
                sql_parts.append("(journal IS NOT NULL AND journal != '' AND pd_has_num_in_journal(journal) = 0)")
            else:
                sql_parts.append("pd_has_num_in_journal(journal) = 1")

        elif term.kind == "free" or (term.kind == "scope" and term.scope == "meta"):
            is_cjk = has_cjk(term.value)
            if term.negated:
                (neg_cjk if is_cjk else neg_non_cjk).append(term)
            else:
                (pos_cjk if is_cjk else pos_non_cjk).append(term)

    if pos_cjk or neg_cjk:
        _ensure_norm()

    pos_free_parts: List[str] = []
    pos_free_params: List[Any] = []
    if pos_non_cjk:
        fts_query = build_fts_match_query(pos_non_cjk)
        use_fts = False
        if fts_query:
            try:
                cursor.execute("SELECT 1 FROM papers_fts WHERE papers_fts MATCH ? LIMIT 1", (fts_query,))
                use_fts = True
            except Exception:
                use_fts = False
        if use_fts and fts_query:
            pos_free_parts.append("id IN (SELECT rowid FROM papers_fts WHERE papers_fts MATCH ?)")
            pos_free_params.append(fts_query)
        else:
            for item in pos_non_cjk:
                lsql, lparams = _all_meta_like_clause(item.value)
                pos_free_parts.append(lsql)
                pos_free_params.extend(lparams)

    for item in pos_cjk:
        c_sql, c_param = _cjk_meta_clause(item.value)
        pos_free_parts.append(c_sql)
        pos_free_params.append(c_param)

    if pos_free_parts:
        free_sql = " AND ".join(pos_free_parts)
        if fulltext_union_ids is not None:
            sql_parts.append(f"(({free_sql}) OR id IN (SELECT value FROM json_each(?)))")
            sql_params.extend(pos_free_params)
            sql_params.append(json.dumps([int(x) for x in fulltext_union_ids]))
        else:
            sql_parts.append(f"({free_sql})")
            sql_params.extend(pos_free_params)
    elif fulltext_union_ids is not None:
        sql_parts.append("id IN (SELECT value FROM json_each(?))")
        sql_params.append(json.dumps([int(x) for x in fulltext_union_ids]))

    for item in neg_non_cjk:
        q_neg = build_fts_match_query([item])
        use_neg_fts = False
        if q_neg:
            try:
                cursor.execute("SELECT 1 FROM papers_fts WHERE papers_fts MATCH ? LIMIT 1", (q_neg,))
                use_neg_fts = True
            except Exception:
                use_neg_fts = False
        if use_neg_fts and q_neg:
            sql_parts.append("id NOT IN (SELECT rowid FROM papers_fts WHERE papers_fts MATCH ?)")
            sql_params.append(q_neg)
        else:
            lsql, lparams = _all_meta_like_clause(item.value)
            sql_parts.append(f"NOT ({lsql})")
            sql_params.extend(lparams)

    for item in neg_cjk:
        c_sql, c_param = _cjk_meta_clause(item.value)
        sql_parts.append(f"NOT COALESCE({c_sql}, 0)")
        sql_params.append(c_param)

    if not sql_parts:
        return None, []
    return " AND ".join(sql_parts), sql_params


def list_papers(
    search: Optional[str] = None,
    sort_by: str = "newest",
    marker: Optional[str] = None,
    markers: Optional[Any] = None,
    marker_mode: str = "and",
    collection_id: Optional[int] = None,
    uncategorized: bool = False,
    include_subcollections: bool = True,
    include_missing: bool = True,
    only_hidden: bool = False,
    include_hidden: bool = False,
    only_deleted: bool = False,
    only_recent_read: bool = False,
    recent_read_days: Optional[int] = None,
    summary: bool = False,
    limit: Optional[int] = None,
    offset: Optional[int] = None,
    fulltext_union_ids: Optional[List[int]] = None,
    required_ids: Optional[List[int]] = None,
    excluded_ids: Optional[List[int]] = None,
    clauses: Optional[List[List[SearchTerm]]] = None,
) -> List[Dict[str, Any]]:
    """서재 목록 조회.

    본문 검색 연동 (261108 PDF 인덱싱 계획 §6.2) 및 B6(나) 고급 검색 문법(- 제외 · OR · "정확 일치"):
    - fulltext_union_ids: 단일 절 검색 시 자유어 조건에 OR 로 붙는 논문 id.
    - required_ids: 반드시 이 집합에 들어야 하는 논문 id.
    - excluded_ids: 반드시 제외해야 하는 논문 id.
    - clauses: 이미 parse_search_clauses() 를 거친 OR 절 목록 (주어지면 search 파싱 생략).
    """
    if not is_library_setup_completed():
        return []

    with closing(get_connection()) as conn:
        cursor = conn.cursor()

        where_clauses = []
        params = []

        parsed_clauses = clauses if clauses is not None else (parse_search_clauses(search) if (search and isinstance(search, str) and search.strip()) else [])
        if parsed_clauses:
            clause_sqls: List[str] = []
            clause_params: List[Any] = []
            union_ids_for_clause = fulltext_union_ids if len(parsed_clauses) == 1 else None
            for clause in parsed_clauses:
                csql, cparams = _build_meta_clause_sql(conn, cursor, clause, fulltext_union_ids=union_ids_for_clause)
                if csql:
                    clause_sqls.append(csql)
                    clause_params.extend(cparams)
            if clause_sqls:
                if len(clause_sqls) == 1:
                    where_clauses.append(f"({clause_sqls[0]})")
                else:
                    where_clauses.append("(" + " OR ".join(f"({s})" for s in clause_sqls) + ")")
                params.extend(clause_params)

        if required_ids is not None:
            where_clauses.append("id IN (SELECT value FROM json_each(?))")
            params.append(json.dumps([int(x) for x in required_ids]))
        if excluded_ids:
            where_clauses.append("id NOT IN (SELECT value FROM json_each(?))")
            params.append(json.dumps([int(x) for x in excluded_ids]))
            
        # Gather all markers
        marker_list = []
        if markers:
            if isinstance(markers, str):
                marker_list.extend([x.strip() for x in markers.split(",") if x.strip()])
            elif isinstance(markers, (list, tuple, set)):
                marker_list.extend([str(x).strip() for x in markers if str(x).strip()])
        if marker and isinstance(marker, str) and marker.strip():
            marker_list.append(marker.strip())

        marker_conditions = []
        has_missing_marker = False
        for m in marker_list:
            m = m.lower().strip()
            if m in ("star", "is_starred", "starred"):
                marker_conditions.append("is_starred = 1")
            elif m in ("heart", "favorite", "is_favorite"):
                marker_conditions.append("is_favorite = 1")
            elif m in ("check", "checked", "is_checked"):
                marker_conditions.append("is_checked = 1")
            elif m in ("circle", "is_circle"):
                marker_conditions.append("is_circle = 1")
            elif m in ("cross", "is_cross", "x"):
                marker_conditions.append("is_cross = 1")
            elif m in ("missing", "is_missing", "lost"):
                marker_conditions.append("is_missing = 1")
                has_missing_marker = True
            elif m in ("memo", "notes", "has_notes"):
                marker_conditions.append("(notes IS NOT NULL AND length(trim(notes)) > 0)")
            elif m in ("attachment", "has_attachment", "file", "doc", "document"):
                marker_conditions.append("(id IN (SELECT DISTINCT paper_id FROM paper_attachments) OR (link_url IS NOT NULL AND length(trim(link_url)) > 0) OR (google_doc_url IS NOT NULL AND length(trim(google_doc_url)) > 0))")

        if marker_conditions:
            mode = marker_mode.lower().strip() if isinstance(marker_mode, str) else "and"
            if mode == "or":
                where_clauses.append("(" + " OR ".join(marker_conditions) + ")")
            else:
                where_clauses.append("(" + " AND ".join(marker_conditions) + ")")

        # Filter out missing papers unless explicitly requested or filtered
        has_missing_pdf_term = any(
            t.kind == "has" and t.value == "pdf" and t.negated
            for c in parsed_clauses for t in c
        )
        if not include_missing and not has_missing_marker and not has_missing_pdf_term:
            where_clauses.append("(is_missing = 0 OR is_missing IS NULL)")

        # Hidden Filter: 기본적으로 숨긴 논문(is_hidden = 1)은 제외하며, only_hidden 요청 시 숨긴 논문만 표출
        if only_hidden:
            where_clauses.append("is_hidden = 1")
        elif not include_hidden:
            where_clauses.append("(is_hidden = 0 OR is_hidden IS NULL)")

        # Deleted Filter: 기본적으로 삭제된 논문(is_deleted = 1)은 제외하며, only_deleted 요청 시 삭제된 논문만 표출
        if only_deleted:
            where_clauses.append("is_deleted = 1")
        else:
            where_clauses.append("(is_deleted = 0 OR is_deleted IS NULL)")

        # Recent Read Filter: 읽기 기록(last_read_at)이 존재하는 논문만 표출 (+ 선택적 N일 기준)
        if only_recent_read:
            where_clauses.append("COALESCE(last_read_at, '') != ''")
            if recent_read_days is not None and recent_read_days > 0:
                cutoff_str = (datetime.now(timezone.utc) - timedelta(days=int(recent_read_days))).strftime("%Y-%m-%d %H:%M:%S")
                where_clauses.append("last_read_at >= ?")
                params.append(cutoff_str)

        # Collection Filter
        if uncategorized or collection_id == -1:
            where_clauses.append("id NOT IN (SELECT DISTINCT paper_id FROM paper_collections)")
        elif collection_id and collection_id > 0:
            if include_subcollections:
                where_clauses.append("""
                    id IN (
                        SELECT paper_id FROM paper_collections WHERE collection_id IN (
                            WITH RECURSIVE subcoll(id) AS (
                                SELECT id FROM collections WHERE id = ?
                                UNION
                                SELECT c.id FROM collections c JOIN subcoll s ON c.parent_id = s.id
                            )
                            SELECT id FROM subcoll
                        )
                    )
                """)
                params.append(collection_id)
            else:
                where_clauses.append("id IN (SELECT paper_id FROM paper_collections WHERE collection_id = ?)")
                params.append(collection_id)

        where_sql = (" WHERE " + " AND ".join(where_clauses)) if where_clauses else ""
        if summary:
            select_cols = """
                id, uid, filename, filepath, file_size, file_mtime_ns, page_count, file_hash,
                is_missing, is_deleted, title, subtitle, authors, year, month,
                journal, volume, issue, pages, publisher, journal_issue, doc_type,
                keywords, doi, url, issn, isbn, language, tags, thumbnail_path,
                is_starred, is_favorite, is_checked, is_circle, is_cross, is_hidden,
                created_at, updated_at, rev, google_doc_url, link_url,
                last_read_page, last_read_at, has_pdf_annotations,
                (abstract IS NOT NULL AND length(trim(abstract)) > 0) AS has_abstract,
                (notes IS NOT NULL AND length(trim(notes)) > 0) AS has_notes,
                notes,
                substr(trim(COALESCE(notes, '')), 1, 100) AS notes_snippet
            """
            query = f"SELECT {select_cols} FROM papers" + where_sql
        else:
            query = "SELECT * FROM papers" + where_sql
            
        if sort_by == "year_asc":
            query += " ORDER BY year ASC, title COLLATE NATSORT ASC"
        elif sort_by == "year_desc":
            query += " ORDER BY year DESC, title COLLATE NATSORT ASC"
        elif sort_by == "title":
            query += " ORDER BY title COLLATE NATSORT ASC"
        elif sort_by == "title_desc":
            query += " ORDER BY title COLLATE NATSORT DESC"
        elif sort_by == "author":
            query += " ORDER BY authors COLLATE NATSORT ASC, year DESC"
        elif sort_by == "author_desc":
            query += " ORDER BY authors COLLATE NATSORT DESC, year DESC"
        elif sort_by == "journal":
            query += " ORDER BY journal COLLATE NATSORT ASC, year DESC"
        elif sort_by == "journal_desc":
            query += " ORDER BY journal COLLATE NATSORT DESC, year DESC"
        elif sort_by == "oldest":
            query += " ORDER BY id ASC"
        elif sort_by == "newest":
            query += " ORDER BY id DESC"
        elif sort_by == "last_read":
            query += " ORDER BY CASE WHEN COALESCE(last_read_at, '') = '' THEN 1 ELSE 0 END ASC, last_read_at DESC, id DESC"
        else: # 기본값: 발행연도 최신순
            query += " ORDER BY year DESC, title COLLATE NATSORT ASC, id DESC"

        if limit is not None and limit > 0:
            query += f" LIMIT {int(limit)}"
            if offset is not None and offset > 0:
                query += f" OFFSET {int(offset)}"
            
        cursor.execute(query, params)
        rows = cursor.fetchall()
        papers = [dict(r) for r in rows]
        paper_ids = [p["id"] for p in papers]

        if paper_ids:
            # Avoid SQLite SQLITE_MAX_VARIABLE_NUMBER (999) when paper_ids is large (B-08.2)
            if len(paper_ids) <= 500:
                placeholders = ",".join("?" * len(paper_ids))
                id_filter_sql = f"IN ({placeholders})"
                id_filter_params = paper_ids
            else:
                id_filter_sql = f"IN (SELECT id FROM papers{where_sql})"
                id_filter_params = params

            cursor.execute(f"""
                SELECT pc.paper_id, c.id, c.name, c.icon, c.color
                FROM paper_collections pc
                JOIN collections c ON pc.collection_id = c.id
                WHERE pc.paper_id {id_filter_sql}
                ORDER BY c.sort_order ASC, c.name ASC
            """, id_filter_params)
            coll_map = {}
            for cr in cursor.fetchall():
                coll_map.setdefault(cr["paper_id"], []).append({
                    "id": cr["id"],
                    "name": cr["name"],
                    "icon": cr["icon"],
                    "color": cr["color"]
                })
            # Fetch linked attachments in bulk (1:N)
            cursor.execute(f"""
                SELECT id, paper_id, filename, original_name, file_size, file_ext, created_at, updated_at
                FROM paper_attachments
                WHERE paper_id {id_filter_sql}
                ORDER BY id ASC
            """, id_filter_params)
            att_rows = [dict(ar) for ar in cursor.fetchall()]
            att_list_map = {}
            for ar in att_rows:
                att_list_map.setdefault(ar["paper_id"], []).append(ar)

            for p in papers:
                p["collections"] = coll_map.get(p["id"], [])
                atts = att_list_map.get(p["id"], [])
                p["attachments"] = atts
                att = atts[0] if atts else None
                p["attachment"] = att
                web_links = _extract_web_links_from_paper_dict(p)
                p["web_links"] = web_links
                has_web_link = bool(web_links or p.get("link_url") or p.get("google_doc_url"))
                p["has_attachment"] = bool(atts) or has_web_link
                if atts:
                    if len(atts) == 1:
                        p["attachment_name"] = atts[0]["original_name"]
                    else:
                        p["attachment_name"] = f"{atts[0]['original_name']} 외 {len(atts) - 1}건"
                else:
                    p["attachment_name"] = (web_links[0].get("title") or "연결 웹 링크 등록됨") if has_web_link else ""
        else:
            for p in papers:
                web_links = _extract_web_links_from_paper_dict(p)
                p["web_links"] = web_links
                has_web_link = bool(web_links or p.get("link_url") or p.get("google_doc_url"))
                p["collections"] = []
                p["attachments"] = []
                p["attachment"] = None
                p["has_attachment"] = has_web_link
                p["attachment_name"] = (web_links[0].get("title") or "연결 웹 링크 등록됨") if has_web_link else ""
        for p in papers:
            if "has_notes" in p:
                p["has_notes"] = bool(p["has_notes"])
            if "has_abstract" in p:
                p["has_abstract"] = bool(p["has_abstract"])
            _enrich_journal_fields(p)

    return papers

# ==============================================================================

ALLOWED_PAPER_COLUMNS = {
    "filename", "filepath", "file_size", "file_mtime_ns", "page_count", "file_hash",
    "is_missing", "is_deleted", "title", "subtitle", "authors",
    "year", "month", "journal", "volume", "issue", "pages", "publisher",
    "journal_issue", "doc_type", "keywords", "abstract", "doi", "url",
    "issn", "isbn", "language", "tags", "thumbnail_path",
    "is_starred", "is_favorite", "is_checked", "is_circle", "is_cross",
    "is_hidden", "notes", "extra_meta", "google_doc_url", "link_url",
    "last_read_page", "last_read_at",
    "text_fp_0", "text_fp_1", "has_pdf_annotations",
    "page_offset",
    "rev",
    "updated_at"
}

def update_paper_metadata(paper_id: int, updates: Dict[str, Any], conn: Optional[sqlite3.Connection] = None):
    if not updates:
        return
    clean_updates = {k: v for k, v in updates.items() if k in ALLOWED_PAPER_COLUMNS}
    if not clean_updates:
        return

    ctx = nullcontext(conn) if conn is not None else db_session()
    with ctx as active_conn:
        cursor = active_conn.cursor()
        if any(k in clean_updates for k in ("journal", "volume", "issue")):
            cursor.execute("SELECT journal, volume, issue FROM papers WHERE id = ?", (paper_id,))
            curr = cursor.fetchone()
            if curr:
                new_j = clean_updates.get("journal", curr["journal"])
                new_v = clean_updates.get("volume", curr["volume"])
                new_i = clean_updates.get("issue", curr["issue"])
                clean_updates["journal_issue"] = compute_journal_issue(new_j, new_v, new_i)

        if "year" in clean_updates and clean_updates["year"] is not None:
            clean_updates["year"] = clean_year_value(clean_updates["year"])

        if "month" in clean_updates and clean_updates["month"] is not None:
            clean_updates["month"] = clean_month_value(clean_updates["month"])

        if "language" in clean_updates:
            clean_updates["language"] = normalize_language(clean_updates.get("language"))

        for url_col in ("url", "link_url", "google_doc_url"):
            if url_col in clean_updates and clean_updates[url_col] is not None:
                clean_updates[url_col] = normalize_external_url(clean_updates[url_col], reject_invalid=False)

        fields = []
        params = {}
        for k, v in clean_updates.items():
            fields.append(f"{k} = :{k}")
            params[k] = v
        params["id"] = paper_id

        if "updated_at" not in clean_updates:
            fields.append("updated_at = CURRENT_TIMESTAMP")

        # DAT-02 (261107): 메모가 실제로 바뀔 때만 OCC 리비전을 올린다. SET 우변의 notes 는 갱신 전 값이므로
        # 서지 수정 폼이 바뀌지 않은 메모를 함께 보내도 rev 가 오르지 않아 다른 창에 거짓 충돌이 생기지 않는다.
        if "notes" in clean_updates and "rev" not in clean_updates:
            fields.append("rev = rev + (CASE WHEN COALESCE(notes, '') <> COALESCE(:notes, '') THEN 1 ELSE 0 END)")

        query = f"UPDATE papers SET {', '.join(fields)} WHERE id = :id"
        cursor.execute(query, params)

def update_reading_progress(paper_id: int, page: int, read_at: str) -> None:
    """Updates reading progress without touching papers.updated_at, preventing false positive sync notifications."""
    with db_session() as conn:
        cursor = conn.cursor()
        cursor.execute(
            "UPDATE papers SET last_read_page = ?, last_read_at = ? WHERE id = ?",
            (page, read_at, paper_id)
        )

def bulk_update_papers_metadata(paper_ids: List[int], updates: Dict[str, Any]) -> int:
    """Updates bibliographic metadata in bulk for multiple papers with a strict whitelist."""
    if not paper_ids or not updates:
        return 0
        
    allowed_fields = {
        "authors", "year", "month", "journal", "volume", "issue",
        "publisher", "pages", "doc_type", "tags", "keywords", "link_url", "issn", "isbn",
        "language"
    }
    extra_meta_fields = ("translator", "publish_city")
    clean_updates = {k: v for k, v in updates.items() if k in allowed_fields}
    extra_meta_updates = {k: v for k, v in updates.items() if k in extra_meta_fields}
    if not clean_updates and not extra_meta_updates:
        return 0

    if "year" in clean_updates and clean_updates["year"] is not None:
        clean_updates["year"] = clean_year_value(clean_updates["year"])

    if "month" in clean_updates and clean_updates["month"] is not None:
        clean_updates["month"] = clean_month_value(clean_updates["month"])

    if "language" in clean_updates:
        clean_updates["language"] = normalize_language(clean_updates.get("language"))

    if "link_url" in clean_updates and clean_updates["link_url"] is not None:
        clean_updates["link_url"] = normalize_external_url(clean_updates["link_url"], reject_invalid=False)
        
    has_journal_fields = any(k in clean_updates for k in ("journal", "volume", "issue"))
    has_extra_meta_fields = bool(extra_meta_updates)

    with db_session() as conn:
        cursor = conn.cursor()
        count = 0
        for pid in paper_ids:
            paper_updates = dict(clean_updates)
            if has_journal_fields or has_extra_meta_fields:
                cursor.execute("SELECT journal, volume, issue, extra_meta FROM papers WHERE id = ?", (pid,))
                curr = cursor.fetchone()
                if curr:
                    if has_journal_fields:
                        new_j = paper_updates.get("journal", curr["journal"])
                        new_v = paper_updates.get("volume", curr["volume"])
                        new_i = paper_updates.get("issue", curr["issue"])
                        paper_updates["journal_issue"] = compute_journal_issue(new_j, new_v, new_i)
                    if has_extra_meta_fields:
                        try:
                            em = json.loads(curr["extra_meta"] or "{}")
                            if not isinstance(em, dict):
                                em = {}
                        except Exception:
                            em = {}
                        for ek, ev in extra_meta_updates.items():
                            clean_ev = str(ev or "").strip()
                            if clean_ev:
                                em[ek] = clean_ev
                            else:
                                em.pop(ek, None)
                        paper_updates["extra_meta"] = json.dumps(em, ensure_ascii=False)
            set_clauses = [f"{k} = ?" for k in paper_updates.keys()]
            set_clauses.append("updated_at = CURRENT_TIMESTAMP")
            sql = f"UPDATE papers SET {', '.join(set_clauses)} WHERE id = ?"
            params = list(paper_updates.values()) + [pid]
            cursor.execute(sql, params)
            count += cursor.rowcount
        
    return count

def soft_delete_paper(paper_id: int) -> bool:
    """Marks paper as deleted (is_deleted = 1) while preserving PDF disk file, notes, markers, attachments and collections (Policy A)."""
    with db_session() as conn:
        cursor = conn.cursor()
        cursor.execute("UPDATE papers SET is_deleted = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?", (paper_id,))
        return cursor.rowcount > 0

def _is_pdf_referenced_by_other_paper(paper_id: int, filepath_val: str, filename_val: str) -> bool:
    """Checks whether any other record in papers (active or trash) points to the same PDF file."""
    with closing(get_connection()) as conn:
        cursor = conn.cursor()
        conds = []
        params: List[Any] = [paper_id]
        if filepath_val:
            conds.append("filepath = ?")
            params.append(filepath_val)
            conds.append("filename = ?")
            params.append(Path(filepath_val).name)
        if filename_val and not filename_val.startswith("__deleted_"):
            conds.append("filename = ?")
            params.append(filename_val)
            conds.append("filepath = ?")
            params.append(f"papers/{filename_val}")
        if not conds:
            return False
        where_clause = " OR ".join(conds)
        cursor.execute(f"SELECT COUNT(*) FROM papers WHERE id != ? AND ({where_clause})", tuple(params))
        return cursor.fetchone()[0] > 0


def restore_deleted_paper(paper_id: int) -> Tuple[bool, bool]:
    """
    Restores paper from trash (is_deleted = 0).
    Immediately inspects disk to accurately set is_missing flag:
    - If physical PDF exists on disk AND is not owned by another record: is_missing = 0
    - Otherwise: is_missing = 1 (and detaches conflicting filepath)
    Returns (success, is_missing).
    """
    paper = get_paper_by_id(paper_id)
    if not paper:
        return False, False

    fpath = paper.get("filepath") or ""
    fname = paper.get("filename") or ""
    is_disambiguated = fname.startswith("__deleted_")
    shared_with_other = _is_pdf_referenced_by_other_paper(paper_id, fpath, fname)

    file_exists = False
    if not is_disambiguated and not shared_with_other:
        try:
            if fpath:
                pdf_path = resolve_library_path(fpath)
                if pdf_path.exists() and pdf_path.is_file():
                    file_exists = True
            elif fname:
                pdf_path = PAPERS_DIR / fname
                if pdf_path.exists() and pdf_path.is_file():
                    file_exists = True
        except Exception:
            file_exists = False

    is_missing = 0 if file_exists else 1

    with db_session() as conn:
        cursor = conn.cursor()
        if is_disambiguated or shared_with_other:
            cursor.execute(
                "UPDATE papers SET is_deleted = 0, is_missing = 1, filepath = '', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (paper_id,)
            )
        else:
            cursor.execute(
                "UPDATE papers SET is_deleted = 0, is_missing = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (is_missing, paper_id)
            )
        success = cursor.rowcount > 0
    return success, bool(is_missing)

def restore_all_trash_papers() -> int:
    """Restores all papers currently in trash (is_deleted = 1) back to library."""
    with closing(get_connection()) as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT id FROM papers WHERE is_deleted = 1")
        trash_ids = [row[0] for row in cursor.fetchall()]

    restored_count = 0
    for pid in trash_ids:
        success, _ = restore_deleted_paper(pid)
        if success:
            restored_count += 1
    return restored_count

def _collect_unlinked_files_safe_to_delete(cursor: sqlite3.Cursor, candidate_rows: List[Dict[str, Any]], deleted_paper_ids: List[int]) -> Tuple[List[Path], List[Path], List[Path]]:
    """DB 삭제 커밋 전/직전 커서에서 타 논문·컬렉션 첨부 참조 여부를 교차 확인해 삭제 안전 경로만 반환한다."""
    if not candidate_rows or not deleted_paper_ids:
        return ([], [], [])
    placeholders = ",".join("?" for _ in deleted_paper_ids)
    id_tuple = tuple(deleted_paper_ids)

    cursor.execute(
        f"SELECT filepath, filename, thumbnail_path FROM papers WHERE id NOT IN ({placeholders})",
        id_tuple,
    )
    other_rows = cursor.fetchall()
    active_filepaths = {r["filepath"] for r in other_rows if r["filepath"]}
    active_filenames = {r["filename"] for r in other_rows if r["filename"]}
    active_filenames.update(Path(fp).name for fp in active_filepaths)
    active_thumbnails = {r["thumbnail_path"] for r in other_rows if r["thumbnail_path"]}

    cursor.execute(f"SELECT id, paper_id, filename FROM paper_attachments WHERE paper_id IN ({placeholders})", id_tuple)
    target_atts = [dict(r) for r in cursor.fetchall()]

    cursor.execute(f"SELECT filename FROM paper_attachments WHERE paper_id NOT IN ({placeholders})", id_tuple)
    still_used_att_names = {r["filename"] for r in cursor.fetchall() if r["filename"]}
    cursor.execute("SELECT filename FROM collection_attachments")
    still_used_att_names.update(r["filename"] for r in cursor.fetchall() if r["filename"])

    pdfs_to_unlink: List[Path] = []
    thumbs_to_unlink: List[Path] = []
    atts_to_unlink: List[Path] = []

    for p in candidate_rows:
        fpath = p.get("filepath") or ""
        fname = p.get("filename") or ""
        thumb_rel = p.get("thumbnail_path") or ""

        if fpath and fpath not in active_filepaths and Path(fpath).name not in active_filenames:
            try:
                pdfs_to_unlink.append(resolve_library_path(fpath))
            except Exception as ex:
                logger.debug("[PaperRepo] Skip resolving pdf path %s: %s", fpath, ex)
        elif fname and fname not in active_filenames and not fname.startswith("__deleted_"):
            pdfs_to_unlink.append(PAPERS_DIR / fname)

        if thumb_rel and thumb_rel not in active_thumbnails:
            safe_thumb = Path(thumb_rel).name
            thumbs_to_unlink.append(THUMBNAILS_DIR / safe_thumb)
            try:
                resolved_thumb = resolve_library_path(thumb_rel)
                if resolved_thumb not in thumbs_to_unlink:
                    thumbs_to_unlink.append(resolved_thumb)
            except Exception as ex:
                logger.debug("[PaperRepo] Skip fallback thumb path %s: %s", thumb_rel, ex)

    for att in target_atts:
        att_fn = att.get("filename") or ""
        if att_fn and att_fn not in still_used_att_names:
            atts_to_unlink.append(ATTACHMENTS_DIR / Path(att_fn).name)

    return (pdfs_to_unlink, thumbs_to_unlink, atts_to_unlink)


def _collect_addon_original_backups(deleted_paper_ids: List[int]) -> List[Path]:
    """영구 삭제/휴지통 비우기 시 애드온 원본 보관 PDF(<vault>/addons/*/originals/{pid}_* 및 backups/ocr_orig/)를 수집한다 (DAT-P1-05)."""
    if not deleted_paper_ids:
        return []
    prefixes = tuple(f"{int(pid)}_" for pid in deleted_paper_ids)
    lib_root = Path(LIBRARY_ROOT)
    targets: List[Path] = []
    candidate_dirs: List[Path] = []
    addons_dir = lib_root / "addons"
    if addons_dir.is_dir():
        try:
            for sub in addons_dir.iterdir():
                if sub.is_dir() and not sub.is_symlink():
                    orig_dir = sub / "originals"
                    if orig_dir.is_dir() and not orig_dir.is_symlink():
                        candidate_dirs.append(orig_dir)
        except OSError as e:
            logger.debug("[PaperRepo] Addon originals dir scan skipped: %s", e)
    legacy_ocr_dir = lib_root / "backups" / "ocr_orig"
    if legacy_ocr_dir.is_dir() and not legacy_ocr_dir.is_symlink():
        candidate_dirs.append(legacy_ocr_dir)

    for folder in candidate_dirs:
        try:
            for entry in folder.iterdir():
                if not entry.is_symlink() and entry.is_file() and entry.name.startswith(prefixes):
                    targets.append(entry)
        except OSError:
            continue
    return targets


def unlink_thumbnail_if_unreferenced(thumb_name: str, exclude_paper_id: int) -> bool:
    """다른 논문(id != exclude_paper_id)이 참조하지 않는 썸네일 파일만 안전하게 삭제한다 (DAT-06 / DAT-P1-05)."""
    safe_name = Path(str(thumb_name or "")).name
    if not safe_name:
        return False
    try:
        with closing(get_connection()) as conn:
            cur = conn.cursor()
            cur.execute(
                "SELECT COUNT(*) FROM papers WHERE (thumbnail_path = ? OR thumbnail_path LIKE ?) AND id != ?",
                (safe_name, f"%/{safe_name}", exclude_paper_id),
            )
            if cur.fetchone()[0] > 0:
                return False
        target = THUMBNAILS_DIR / safe_name
        if target.exists() and target.is_file() and not target.is_symlink():
            target.unlink(missing_ok=True)
            return True
    except Exception as e:
        logger.debug("Thumbnail cleanup skipped for %s: %s", safe_name, e)
    return False


def _unlink_paths_best_effort(paths: List[Path], label: str) -> None:
    seen: set = set()
    for path in paths:
        if path in seen:
            continue
        seen.add(path)
        try:
            if path.exists() and path.is_file():
                path.unlink()
        except Exception as e:
            logger.error(f"Warning: Failed to delete disk {label} ({path}): {e}")


def permanent_delete_paper(paper_id: int) -> bool:
    """Permanently deletes paper DB records first and then unlinks unreferenced disk files under LIBRARY_WRITE_LOCK."""
    with LIBRARY_WRITE_LOCK:
        with db_session() as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT id, filepath, filename, thumbnail_path FROM papers WHERE id = ?", (paper_id,))
            row = cursor.fetchone()
            if not row:
                return False
            pdfs_to_unlink, thumbs_to_unlink, atts_to_unlink = _collect_unlinked_files_safe_to_delete(
                cursor, [dict(row)], [paper_id]
            )
            cursor.execute("DELETE FROM paper_attachments WHERE paper_id = ?", (paper_id,))
            cursor.execute("DELETE FROM paper_collections WHERE paper_id = ?", (paper_id,))
            cursor.execute("DELETE FROM papers WHERE id = ?", (paper_id,))

        # DAT-P1-03 & DAT-P1-05: DB 커밋 완료 이후에만 물리 파일 및 애드온 원본 백업 삭제 수행
        addon_backups_to_unlink = _collect_addon_original_backups([paper_id])
        _unlink_paths_best_effort(pdfs_to_unlink, "PDF")
        _unlink_paths_best_effort(thumbs_to_unlink, "thumbnail")
        _unlink_paths_best_effort(atts_to_unlink, "attachment")
        _unlink_paths_best_effort(addon_backups_to_unlink, "addon original backup")
        return True


def empty_trash() -> int:
    """
    Permanently deletes all papers currently in trash (is_deleted = 1).
    Commits DB deletions first under LIBRARY_WRITE_LOCK, then unlinks unreferenced disk files.
    """
    with LIBRARY_WRITE_LOCK:
        with db_session() as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT id, filepath, filename, thumbnail_path FROM papers WHERE is_deleted = 1")
            trash_rows = [dict(r) for r in cursor.fetchall()]
            if not trash_rows:
                return 0

            trash_ids = [r["id"] for r in trash_rows]
            placeholders = ",".join("?" for _ in trash_ids)
            pdfs_to_unlink, thumbs_to_unlink, atts_to_unlink = _collect_unlinked_files_safe_to_delete(
                cursor, trash_rows, trash_ids
            )
            cursor.execute(f"DELETE FROM paper_attachments WHERE paper_id IN ({placeholders})", tuple(trash_ids))
            cursor.execute(f"DELETE FROM paper_collections WHERE paper_id IN ({placeholders})", tuple(trash_ids))
            cursor.execute(f"DELETE FROM papers WHERE id IN ({placeholders})", tuple(trash_ids))

        addon_backups_to_unlink = _collect_addon_original_backups(trash_ids)
        _unlink_paths_best_effort(pdfs_to_unlink, "PDF during empty_trash")
        _unlink_paths_best_effort(thumbs_to_unlink, "thumbnail during empty_trash")
        _unlink_paths_best_effort(atts_to_unlink, "attachment during empty_trash")
        _unlink_paths_best_effort(addon_backups_to_unlink, "addon original backup during empty_trash")
        return len(trash_ids)

def get_deleted_papers() -> List[Dict[str, Any]]:
    """Fetches all papers in trash (is_deleted = 1) with notes, markers, attachments and collection info."""
    with closing(get_connection()) as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM papers WHERE is_deleted = 1 ORDER BY updated_at DESC, id DESC")
        rows = [dict(r) for r in cursor.fetchall()]
        
        att_counts = {}
        coll_map: Dict[int, List[Dict[str, Any]]] = {}
        if rows:
            paper_ids = [p["id"] for p in rows]
            if len(paper_ids) <= 500:
                placeholders = ",".join("?" * len(paper_ids))
                id_filter_sql = f"IN ({placeholders})"
                id_filter_params: List[Any] = paper_ids
            else:
                id_filter_sql = "IN (SELECT id FROM papers WHERE is_deleted = 1)"
                id_filter_params = []

            cursor.execute(f"""
                SELECT paper_id, COUNT(*) as att_count
                FROM paper_attachments
                WHERE paper_id {id_filter_sql}
                GROUP BY paper_id
            """, id_filter_params)
            att_counts = {r["paper_id"]: r["att_count"] for r in cursor.fetchall()}

            cursor.execute(f"""
                SELECT pc.paper_id, c.*, pc.added_at
                FROM collections c
                JOIN paper_collections pc ON c.id = pc.collection_id
                WHERE pc.paper_id {id_filter_sql}
                ORDER BY c.sort_order ASC, c.name ASC
            """, id_filter_params)
            for cr in cursor.fetchall():
                c_dict = dict(cr)
                pid = c_dict.pop("paper_id")
                coll_map.setdefault(pid, []).append(c_dict)
    
    # Enrich with collection names and attachment status
    for p in rows:
        p["collections"] = coll_map.get(p["id"], [])
        has_web_link = bool(p.get("link_url") or p.get("google_doc_url"))
        att_cnt = att_counts.get(p["id"], 0)
        p["has_attachment"] = bool(att_cnt > 0) or has_web_link
        p["has_notes"] = bool(p.get("notes") and str(p.get("notes")).strip())
    return rows

def delete_paper_record(paper_id: int):
    """Backward compatibility alias for permanent deletion."""
    return permanent_delete_paper(paper_id)

def update_paper_file_replacement(
    paper_id: int,
    filename: str,
    filepath: str,
    file_size: int,
    page_count: int,
    file_hash: str,
    thumbnail_path: Optional[str] = None,
    file_mtime_ns: Optional[int] = None,
    text_fp_0: Optional[str] = None,
    text_fp_1: Optional[str] = None,
    has_pdf_annotations: Optional[int] = None,
) -> bool:
    resolved_mtime = file_mtime_ns if file_mtime_ns is not None else _safe_get_file_mtime_ns(filepath, filename)
    fp0 = text_fp_0 if text_fp_0 is not None else ""
    fp1 = text_fp_1 if text_fp_1 is not None else ""
    annots_flag = int(has_pdf_annotations) if has_pdf_annotations is not None else 0
    with db_session() as conn:
        cursor = conn.cursor()
        cursor.execute("""
            UPDATE papers
            SET filename = ?,
                filepath = ?,
                file_size = ?,
                file_mtime_ns = CASE WHEN ? > 0 THEN ? ELSE file_mtime_ns END,
                page_count = ?,
                file_hash = ?,
                thumbnail_path = CASE WHEN ? IS NOT NULL AND ? != '' THEN ? ELSE thumbnail_path END,
                text_fp_0 = ?,
                text_fp_1 = ?,
                has_pdf_annotations = ?,
                is_missing = 0,
                is_deleted = 0,
                rev = rev + 1,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
        """, (
            filename,
            filepath,
            file_size,
            resolved_mtime,
            resolved_mtime,
            page_count,
            file_hash,
            thumbnail_path,
            thumbnail_path,
            thumbnail_path,
            fp0,
            fp1,
            annots_flag,
            paper_id,
        ))
    return True

VALID_MARKER_COLUMNS = {
    "is_starred", "is_favorite", "is_checked",
    "is_circle", "is_cross", "is_hidden"
}

def atomic_toggle_paper_marker(paper_id: int, marker_col: str, explicit_value: Optional[int] = None) -> Optional[int]:
    """
    Atomically toggles (or explicitly sets) a paper's marker column in a single SQL operation (DB-07).
    Guarantees thread-safe and process-safe marker switching without read-modify-write race conditions.
    """
    if marker_col not in VALID_MARKER_COLUMNS:
        raise ValueError(f"Invalid marker column: {marker_col}")

    with db_session() as conn:
        cursor = conn.cursor()
        if explicit_value is not None:
            val = 1 if explicit_value else 0
            cursor.execute(
                f"UPDATE papers SET {marker_col} = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (val, paper_id)
            )
        else:
            cursor.execute(
                f"UPDATE papers SET {marker_col} = 1 - COALESCE({marker_col}, 0), updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (paper_id,)
            )
        if cursor.rowcount == 0:
            return None
        cursor.execute(f"SELECT {marker_col} FROM papers WHERE id = ?", (paper_id,))
        row = cursor.fetchone()
        return row[0] if row else None

def set_paper_hidden(paper_id: int, is_hidden: bool) -> bool:
    with db_session() as conn:
        cursor = conn.cursor()
        val = 1 if is_hidden else 0
        cursor.execute("UPDATE papers SET is_hidden = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", (val, paper_id))
        return cursor.rowcount > 0

def toggle_paper_hidden(paper_id: int) -> bool:
    new_val = atomic_toggle_paper_marker(paper_id, "is_hidden")
    if new_val is None:
        raise ValueError("논문을 찾을 수 없습니다.")
    return bool(new_val)

# ==============================================================================
# Research Document Attachment (1:1 Linked Document) Functions
# ==============================================================================
def save_attachment(
    paper_id: int,
    filename: str,
    original_name: str,
    file_size: int,
    file_ext: str
) -> Dict[str, Any]:
    with db_session() as conn:
        cursor = conn.cursor()
        cursor.execute("""
            INSERT INTO paper_attachments (paper_id, filename, original_name, file_size, file_ext, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        """, (paper_id, filename, original_name, file_size, file_ext))
        att_id = cursor.lastrowid
        cursor.execute("SELECT * FROM paper_attachments WHERE id = ?", (att_id,))
        row = cursor.fetchone()
        return dict(row) if row else {}

def get_attachments_by_paper_id(paper_id: int) -> List[Dict[str, Any]]:
    with closing(get_connection()) as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM paper_attachments WHERE paper_id = ? ORDER BY id ASC", (paper_id,))
        return [dict(r) for r in cursor.fetchall()]

def get_attachment_by_id(att_id: int) -> Optional[Dict[str, Any]]:
    with closing(get_connection()) as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM paper_attachments WHERE id = ?", (att_id,))
        row = cursor.fetchone()
        return dict(row) if row else None

def delete_attachment_by_id(att_id: int) -> Optional[Dict[str, Any]]:
    with db_session() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM paper_attachments WHERE id = ?", (att_id,))
        row = cursor.fetchone()
        if row:
            att = dict(row)
            cursor.execute("DELETE FROM paper_attachments WHERE id = ?", (att_id,))
            return att
        return None

def get_attachment_by_paper_id(paper_id: int) -> Optional[Dict[str, Any]]:
    with closing(get_connection()) as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM paper_attachments WHERE paper_id = ? ORDER BY id ASC LIMIT 1", (paper_id,))
        row = cursor.fetchone()
        return dict(row) if row else None

def delete_attachment_by_paper_id(paper_id: int) -> Optional[Dict[str, Any]]:
    with db_session() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM paper_attachments WHERE paper_id = ? ORDER BY id ASC LIMIT 1", (paper_id,))
        row = cursor.fetchone()
        if row:
            att = dict(row)
            cursor.execute("DELETE FROM paper_attachments WHERE id = ?", (att["id"],))
            return att
        return None

# ---------------------------------------------------------------------------
# Collection Attachments Management

def get_existing_filenames() -> List[str]:
    with closing(get_connection()) as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT filename FROM papers WHERE (is_deleted = 0 OR is_deleted IS NULL)")
        rows = cursor.fetchall()
        return [r[0] for r in rows]

def update_paper_file_info(
    paper_id: int,
    filename: str,
    filepath: str,
    file_size: int,
    file_hash: str,
    page_count: Optional[int] = None,
    thumbnail_path: Optional[str] = None,
    file_mtime_ns: Optional[int] = None,
    text_fp_0: Optional[str] = None,
    text_fp_1: Optional[str] = None,
    has_pdf_annotations: Optional[int] = None,
):
    """
    Called when a paper file is renamed on disk and matched via hash, or restored from trash.
    Preserves all notes, markers, collections, and bibliographic metadata.
    """
    resolved_mtime = file_mtime_ns if file_mtime_ns is not None else _safe_get_file_mtime_ns(filepath, filename)
    fields = [
        "filename = :filename",
        "filepath = :filepath",
        "file_size = :file_size",
        "file_hash = :file_hash",
        "is_missing = 0",
        "is_deleted = 0",
        "updated_at = CURRENT_TIMESTAMP"
    ]
    params = {
        "id": paper_id,
        "filename": filename,
        "filepath": filepath,
        "file_size": file_size,
        "file_hash": file_hash
    }
    if resolved_mtime > 0:
        fields.append("file_mtime_ns = :file_mtime_ns")
        params["file_mtime_ns"] = resolved_mtime
    if page_count is not None and page_count > 0:
        fields.append("page_count = :page_count")
        params["page_count"] = page_count
    if thumbnail_path:
        fields.append("thumbnail_path = :thumbnail_path")
        params["thumbnail_path"] = thumbnail_path
    if text_fp_0 is not None:
        fields.append("text_fp_0 = :text_fp_0")
        params["text_fp_0"] = text_fp_0
    if text_fp_1 is not None:
        fields.append("text_fp_1 = :text_fp_1")
        params["text_fp_1"] = text_fp_1
    if has_pdf_annotations is not None:
        fields.append("has_pdf_annotations = :has_pdf_annotations")
        params["has_pdf_annotations"] = int(has_pdf_annotations)

    with db_session() as conn:
        cursor = conn.cursor()
        cursor.execute(f"UPDATE papers SET {', '.join(fields)} WHERE id = :id", params)

def mark_paper_missing(paper_id: int):
    """Marks paper as missing when its file is not found on disk, preventing hard deletion."""
    with db_session() as conn:
        cursor = conn.cursor()
        cursor.execute("UPDATE papers SET is_missing = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?", (paper_id,))

def unmark_paper_missing(paper_id: int):
    """Restores paper from missing state when its file reappears or is re-linked."""
    with db_session() as conn:
        cursor = conn.cursor()
        cursor.execute("UPDATE papers SET is_missing = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?", (paper_id,))

def get_paper_by_hash(file_hash: str) -> Optional[Dict[str, Any]]:
    if not file_hash:
        return None
    with closing(get_connection()) as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM papers WHERE file_hash = ? ORDER BY id ASC LIMIT 1", (file_hash,))
        row = cursor.fetchone()
        return dict(row) if row else None

def get_all_papers_raw() -> List[Dict[str, Any]]:
    with closing(get_connection()) as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT id, filename, filepath, file_size, file_hash, is_missing FROM papers")
        return [dict(r) for r in cursor.fetchall()]

def update_paper_hash(paper_id: int, file_hash: str):
    with db_session() as conn:
        cursor = conn.cursor()
        cursor.execute("UPDATE papers SET file_hash = ? WHERE id = ?", (file_hash, paper_id))

def update_paper_pdf_file_meta(
    paper_id: int,
    file_size: int,
    file_hash: str,
    file_mtime_ns: Optional[int] = None,
    has_pdf_annotations: Optional[int] = None,
):
    if file_mtime_ns is None:
        paper = get_paper_by_id(paper_id)
        if paper:
            file_mtime_ns = _safe_get_file_mtime_ns(paper.get("filepath"), paper.get("filename"))
        else:
            file_mtime_ns = 0
    with db_session() as conn:
        cursor = conn.cursor()
        if has_pdf_annotations is None:
            cursor.execute("""
                UPDATE papers
                SET file_size = ?,
                    file_hash = ?,
                    file_mtime_ns = CASE WHEN ? > 0 THEN ? ELSE file_mtime_ns END,
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
            """, (file_size, file_hash, file_mtime_ns, file_mtime_ns, paper_id))
        else:
            # 주석을 지운 경우 0 으로 되돌려야 하므로 이 경로에서는 무조건 덮어쓴다.
            cursor.execute("""
                UPDATE papers
                SET file_size = ?,
                    file_hash = ?,
                    file_mtime_ns = CASE WHEN ? > 0 THEN ? ELSE file_mtime_ns END,
                    has_pdf_annotations = ?,
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
            """, (file_size, file_hash, file_mtime_ns, file_mtime_ns, int(has_pdf_annotations), paper_id))

def update_paper_pdf_meta_sync(paper_id: int, file_size: int, file_hash: str, file_mtime_ns: int, pdf_meta_status: str = "synced"):
    """Atomically updates file metadata (size, hash, mtime) and pdf_meta_status on successful injection."""
    with db_session() as conn:
        cursor = conn.cursor()
        cursor.execute("""
            UPDATE papers 
            SET file_size = ?,
                file_hash = ?,
                file_mtime_ns = CASE WHEN ? > 0 THEN ? ELSE file_mtime_ns END,
                pdf_meta_status = ?,
                updated_at = CURRENT_TIMESTAMP 
            WHERE id = ?
        """, (file_size, file_hash, file_mtime_ns, file_mtime_ns, pdf_meta_status, paper_id))


def update_paper_pdf_meta_status(paper_id: int, pdf_meta_status: str):
    """Updates only pdf_meta_status (e.g. marked as 'protected' or 'external')."""
    with db_session() as conn:
        cursor = conn.cursor()
        cursor.execute("UPDATE papers SET pdf_meta_status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", (pdf_meta_status, paper_id))


# ---------------------------------------------------------------------------

def disambiguate_trashed_collision(file_hash: str, filename: str) -> int:
    """동일 파일 재업로드 시 휴지통(is_deleted=1) 레코드와의 filename/해시 충돌을 분리한다 (DAT-P1-05)."""
    if not file_hash and not filename:
        return 0
    with db_session() as conn:
        cursor = conn.cursor()
        cursor.execute(
            """SELECT id, filename FROM papers
               WHERE is_deleted = 1 AND (
                   (? != '' AND file_hash = ?) OR (? != '' AND filename = ?)
               )""",
            (file_hash or "", file_hash or "", filename or "", filename or ""),
        )
        rows = cursor.fetchall()
        ts = int(datetime.now().timestamp())
        changed = 0
        for row in rows:
            del_id = row[0]
            old_fn = row[1] or filename or "paper.pdf"
            new_fn = old_fn if old_fn.startswith("__deleted_") else f"__deleted_{del_id}_{ts}_{old_fn}"
            cursor.execute(
                "UPDATE papers SET filename = ?, filepath = '', is_missing = 1, file_hash = '' WHERE id = ?",
                (new_fn, del_id),
            )
            changed += 1
        return changed


def bulk_soft_delete_papers(paper_ids: List[int], delete_files: bool = False) -> int:
    """Marks multiple papers as deleted (is_deleted = 1); commits DB before unlinking disk files when delete_files=True."""
    if not paper_ids:
        return 0
    count = 0
    pdfs_to_unlink: List[Path] = []
    with LIBRARY_WRITE_LOCK:
        with db_session() as conn:
            cursor = conn.cursor()
            for i in range(0, len(paper_ids), 500):
                chunk = paper_ids[i:i + 500]
                placeholders = ",".join("?" for _ in chunk)

                if delete_files:
                    cursor.execute(
                        f"SELECT id, filepath, filename, thumbnail_path FROM papers WHERE id IN ({placeholders})",
                        tuple(chunk),
                    )
                    rows = [dict(r) for r in cursor.fetchall()]
                    chunk_pdfs, _, _ = _collect_unlinked_files_safe_to_delete(cursor, rows, chunk)
                    pdfs_to_unlink.extend(chunk_pdfs)

                cursor.execute(
                    f"UPDATE papers SET is_deleted = 1, updated_at = CURRENT_TIMESTAMP WHERE id IN ({placeholders})",
                    tuple(chunk),
                )
                count += cursor.rowcount

        if pdfs_to_unlink:
            _unlink_paths_best_effort(pdfs_to_unlink, "PDF during bulk_soft_delete_papers")
    return count

def bulk_clean_missing_papers(paper_ids: List[int]) -> int:
    """Soft deletes papers that are marked is_missing = 1."""
    if not paper_ids:
        return 0
    count = 0
    with db_session() as conn:
        cursor = conn.cursor()
        for i in range(0, len(paper_ids), 500):
            chunk = paper_ids[i:i + 500]
            placeholders = ",".join("?" for _ in chunk)
            cursor.execute(f"UPDATE papers SET is_deleted = 1, is_missing = 0, updated_at = CURRENT_TIMESTAMP WHERE is_missing = 1 AND id IN ({placeholders})", tuple(chunk))
            count += cursor.rowcount
    return count

def bulk_update_markers(paper_ids: List[int], marker: str, value: int = 1) -> int:
    """Updates markers in bulk for the given paper IDs."""
    if not paper_ids:
        return 0
    valid_cols = {
        "star": "is_starred",
        "heart": "is_favorite",
        "favorite": "is_favorite",
        "check": "is_checked",
        "circle": "is_circle",
        "cross": "is_cross"
    }
    if marker != "clear" and marker not in valid_cols:
        return 0

    count = 0
    with db_session() as conn:
        cursor = conn.cursor()
        for i in range(0, len(paper_ids), 500):
            chunk = paper_ids[i:i + 500]
            placeholders = ",".join("?" for _ in chunk)
            if marker == "clear":
                cursor.execute(f"""
                    UPDATE papers 
                    SET is_starred = 0, is_favorite = 0, is_checked = 0, is_circle = 0, is_cross = 0, updated_at = CURRENT_TIMESTAMP
                    WHERE id IN ({placeholders})
                """, tuple(chunk))
            else:
                col = valid_cols[marker]
                cursor.execute(f"""
                    UPDATE papers 
                    SET {col} = ?, updated_at = CURRENT_TIMESTAMP
                    WHERE id IN ({placeholders})
                """, (value, *chunk))
            count += cursor.rowcount
    return count


def get_duplicate_hash_groups() -> List[Dict[str, Any]]:
    """Finds non-deleted papers that share the same SHA-256 hash."""
    with closing(get_connection()) as conn:
        cursor = conn.cursor()
        cursor.execute("""
            SELECT file_hash, COUNT(*) as cnt
            FROM papers
            WHERE file_hash IS NOT NULL AND file_hash != '' AND is_deleted = 0
            GROUP BY file_hash
            HAVING cnt > 1
            ORDER BY cnt DESC
        """)
        hash_rows = cursor.fetchall()
        if not hash_rows:
            return []

        results = []
        for h_row in hash_rows:
            h = h_row["file_hash"]
            cursor.execute("""
                SELECT id, title, filename, filepath, file_size, year, journal, is_missing, notes, created_at, updated_at
                FROM papers
                WHERE file_hash = ? AND is_deleted = 0
                ORDER BY id ASC
            """, (h,))
            raw_papers = cursor.fetchall()
            papers = []
            for p in raw_papers:
                p_dict = dict(p)
                pid = p_dict["id"]
                cursor.execute("""
                    SELECT c.name FROM collections c
                    JOIN paper_collections pc ON pc.collection_id = c.id
                    WHERE pc.paper_id = ?
                """, (pid,))
                p_dict["collections"] = [r["name"] for r in cursor.fetchall()]

                p_dict["has_notes"] = bool(p_dict.get("notes") and str(p_dict["notes"]).strip())

                cursor.execute("SELECT COUNT(*) as acnt FROM paper_attachments WHERE paper_id = ?", (pid,))
                p_dict["attachment_count"] = cursor.fetchone()["acnt"]
                papers.append(p_dict)

            results.append({
                "hash": h,
                "count": len(papers),
                "papers": papers
            })
        return results



def get_paper_by_uid(uid: str) -> Optional[Dict[str, Any]]:
    """Retrieves a single paper record by its immutable UUID (read-only connection)."""
    if not uid or not str(uid).strip():
        return None
    with closing(get_connection()) as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM papers WHERE uid = ? AND is_deleted = 0 LIMIT 1", (str(uid).strip(),))
        row = cursor.fetchone()
        return dict(row) if row else None


def get_papers_aggregate_stats(include_hidden: bool = False, only_hidden: bool = False) -> Dict[str, int]:
    """Returns O(1) SQL aggregate statistics (total_papers, total_size_bytes, year_count) without materializing paper rows."""
    where_clauses = ["is_deleted = 0"]
    if only_hidden:
        where_clauses.append("is_hidden = 1")
    elif not include_hidden:
        where_clauses.append("is_hidden = 0")
    where_sql = " AND ".join(where_clauses)
    with closing(get_connection()) as conn:
        cursor = conn.cursor()
        cursor.execute(f"""
            SELECT
                COUNT(*) AS total_papers,
                COALESCE(SUM(file_size), 0) AS total_size_bytes,
                COUNT(DISTINCT CASE
                    WHEN year IS NOT NULL AND TRIM(CAST(year AS TEXT)) != '' AND CAST(year AS TEXT) != 'Unknown'
                    THEN year
                END) AS year_count
            FROM papers
            WHERE {where_sql}
        """)
        row = cursor.fetchone()
        if not row:
            return {"total_papers": 0, "total_size_bytes": 0, "year_count": 0}
        return {
            "total_papers": int(row["total_papers"] or 0),
            "total_size_bytes": int(row["total_size_bytes"] or 0),
            "year_count": int(row["year_count"] or 0),
        }


# ==============================================================================
# 본문 색인 연동 (261108 PDF 인덱싱 계획 D8, §5.8)
# ==============================================================================

def get_papers_for_fulltext_reconcile() -> List[Dict[str, Any]]:
    """색인 정합성 점검용 경량 조회 (휴지통 제외: id, uid, 경로, 해시, 크기, 수정 시각, 부재, 파생 값)."""
    with closing(get_connection()) as conn:
        rows = conn.execute(
            """SELECT id, uid, filename, filepath, file_hash, file_size,
                      COALESCE(file_mtime_ns, 0) AS file_mtime_ns,
                      COALESCE(is_missing, 0) AS is_missing, COALESCE(is_deleted, 0) AS is_deleted,
                      COALESCE(has_pdf_annotations, 0) AS has_pdf_annotations,
                      COALESCE(text_fp_0, '') AS text_fp_0, COALESCE(text_fp_1, '') AS text_fp_1
               FROM papers
               WHERE COALESCE(is_deleted, 0) = 0"""
        ).fetchall()
        return [dict(r) for r in rows]


def count_papers_for_fulltext() -> int:
    """본문 색인 대상(휴지통 제외) 논문 수를 경량 COUNT(*)로 반환한다."""
    with closing(get_connection()) as conn:
        row = conn.execute("SELECT COUNT(*) FROM papers WHERE COALESCE(is_deleted, 0) = 0").fetchone()
        return int(row[0] or 0) if row else 0


def set_paper_derived_flags(
    updates: List[Tuple[int, int, str, str]],
    expected_library_id: Optional[str] = None,
) -> int:
    """색인 작업자가 계산한 파생 값을 서재 DB 에 반영한다. 바뀐 행 수를 돌려준다.

    updates: [(paper_id, has_pdf_annotations, text_fp_0, text_fp_1)]

    규율 (D8):
    - updated_at·rev 를 건드리지 않는다 (다기기 '변경됨' 거짓 신호·메모 OCC 거짓 충돌 방지).
    - 값이 실제로 다른 행만 바꾼다. 지문은 비어 있을 때만 채운다.
    - 한 트랜잭션으로 처리해 library_change_seq 증가를 배치당 최대 1회로 묶는다.
    - 읽기 전용 서재이거나 서재 ID가 전환된 상태에서는 아무것도 쓰지 않는다 (DAT-P1-06).
    """
    if not updates or is_library_read_only():
        return 0
    if expected_library_id:
        from backend.config import get_or_create_library_id
        if get_or_create_library_id() != expected_library_id:
            return 0
    changed = 0
    with db_session() as conn:
        if is_library_read_only():
            return 0
        for paper_id, has_annots, fp0, fp1 in updates:
            cur = conn.execute(
                "UPDATE papers SET has_pdf_annotations = ? WHERE id = ? AND COALESCE(has_pdf_annotations, 0) != ?",
                (int(has_annots), int(paper_id), int(has_annots)),
            )
            changed += cur.rowcount
            if fp0 or fp1:
                cur = conn.execute(
                    """UPDATE papers SET text_fp_0 = ?, text_fp_1 = ?
                       WHERE id = ? AND COALESCE(text_fp_0, '') = '' AND COALESCE(text_fp_1, '') = ''""",
                    (fp0 or "", fp1 or "", int(paper_id)),
                )
                changed += cur.rowcount
    return changed


# ==============================================================================
# 검색어 해석 (261108 PDF 인덱싱 계획 §6.1) — list_papers() 와 같은 토큰 규칙을 공유한다
# ==============================================================================

_SEARCH_TOKEN_RE = re.compile(r'(?:[^\s"]+|"[^"]*")+')

# list_papers() 필드 접두어 단일 진실원: (접두어 튜플, SQL WHERE 절, 바인딩 배수)
def split_search_scopes(search: Optional[str]) -> Dict[str, Any]:
    """검색 문자열에서 범위·색인 상태 접두어를 떼어 낸다 (기존 호환 + B6-나 OR/- 지원).

    반환: {"rest": 서지 검색으로 보낼 문자열, "meta_terms": [...], "body_terms": [...],
           "annot_terms": [...], "has_scope": bool, "index_status": [...], "invalid_index_status": bool}
    """
    out: Dict[str, Any] = {
        "rest": "", "meta_terms": [], "body_terms": [], "annot_terms": [], "has_scope": False,
        "index_status": [], "invalid_index_status": False,
    }
    clauses = parse_search_clauses(search)
    if not clauses:
        return out
    rest_clause_strs: List[str] = []
    for clause in clauses:
        rest_tokens: List[str] = []
        for term in clause:
            if term.kind == "index":
                if not term.negated:
                    if term.invalid:
                        out["invalid_index_status"] = True
                    else:
                        for st in INDEX_STATUS_VALUES.get(term.value, ()):
                            if st not in out["index_status"]:
                                out["index_status"].append(st)
                continue
            if term.kind == "scope":
                out["has_scope"] = True
                if not term.negated:
                    out[f"{term.scope}_terms"].append(term.value)
                    if term.scope == "meta":
                        rest_tokens.append(term_to_raw_token(term))
                continue
            rest_tokens.append(term_to_raw_token(term))
        if rest_tokens:
            rest_clause_strs.append(" ".join(rest_tokens))
    out["rest"] = " OR ".join(rest_clause_strs)
    return out


def free_search_terms(search: Optional[str]) -> List[str]:
    """list_papers() 가 자유어로 다루는 긍정 낱말 목록 (필드·색인·진단 접두어·부정어·OR 제외)."""
    terms: List[str] = []
    for clause in parse_search_clauses(search):
        for term in clause:
            if term.kind == "free" and not term.negated and term.value:
                terms.append(term.value)
    return terms


def memo_search_terms(search: Optional[str]) -> List[str]:
    """검색 문자열에서 메모(notes) 일치 판정용 긍정 검색어(메모 전용 접두어 또는 자유어)를 추출한다."""
    terms: List[str] = []
    for clause in parse_search_clauses(search):
        for term in clause:
            if term.negated:
                continue
            if term.kind == "field" and term.prefix.lower() in MEMO_SEARCH_PREFIXES:
                terms.append(term.value)
            elif term.kind == "scope" and term.scope == "meta":
                terms.append(term.value)
            elif term.kind == "free":
                terms.append(term.value)
    return terms


def get_meta_match_ids(terms: Sequence[Any]) -> List[int]:
    """자유어가 서지에 일치하는 논문 id. 관련도 정렬의 '서지 일치' 판정용.
    B4: 한·중·일 낱말은 서지 부분 일치, 나머지는 papers_fts 앞부분/정확 일치 (list_papers 와 같은 기준)."""
    normalized: List[SearchTerm] = []
    for t in (terms or []):
        if isinstance(t, SearchTerm):
            if t.value and t.value.strip():
                normalized.append(t)
        elif t and str(t).strip():
            normalized.append(SearchTerm(kind="free", value=str(t).strip(), quoted=False))
    if not normalized:
        return []
    cjk_terms = [t for t in normalized if has_cjk(t.value)]
    q = build_fts_match_query([t for t in normalized if not has_cjk(t.value)])
    clauses: List[str] = []
    params: List[Any] = []
    if q:
        clauses.append("id IN (SELECT rowid FROM papers_fts WHERE papers_fts MATCH ?)")
        params.append(q)
    for t in cjk_terms:
        clause, param = _cjk_meta_clause(t.value)
        clauses.append(clause)
        params.append(param)
    if not clauses:
        return []
    with closing(get_connection()) as conn:
        try:
            if cjk_terms:
                _register_meta_norm(conn)
            return [int(r[0]) for r in conn.execute(f"SELECT id FROM papers WHERE {' AND '.join(clauses)}", params)]
        except sqlite3.Error:
            return []
