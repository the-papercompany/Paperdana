"""
Paperdana Bibliographic Schema Single Source of Truth (SSOT).
Unifies spreadsheet export column definitions, import header aliases,
dry-run comparison fields, and value normalization so export/import
never drifts across modules.
"""

from typing import Any, Dict, List, Optional, Tuple

from backend.config import get_active_library_id
from backend.db.paper_repo import clean_year_value
from backend.journal_normalizer import clean_month_value
from backend.language_normalizer import normalize_language

# Fields compared during dry-run bibliographic diff and allowed for commit
COMPARE_FIELDS: List[str] = [
    "title", "subtitle", "authors", "year", "month",
    "journal", "volume", "issue", "pages", "publisher",
    "doc_type", "doi", "url", "isbn", "issn", "language",
    "abstract", "keywords", "notes", "tags",
]

# UI display labels (kept in sync with frontend FIELD_LABELS)
COMPARE_FIELD_LABELS_KO: Dict[str, str] = {
    "title": "제목",
    "subtitle": "부제",
    "authors": "저자",
    "year": "발행연도",
    "month": "발행월",
    "journal": "학술지/간행물",
    "volume": "권(Vol)",
    "issue": "호(No)",
    "pages": "페이지",
    "publisher": "발행처",
    "doc_type": "자료형태",
    "doi": "DOI",
    "url": "URL",
    "isbn": "ISBN",
    "issn": "ISSN",
    "language": "언어",
    "abstract": "초록",
    "keywords": "주제어(키워드)",
    "notes": "간단 메모",
    "tags": "태그",
}

# Unified spreadsheet header alias map (normalized: lowercase, whitespace/underscores -> '_')
SHEET_HEADER_MAP: Dict[str, str] = {
    # Paperdana identity & library scope fields (SSOT)
    "paperdana_id": "id",
    "id": "id",
    "paperdana_uid": "uid",
    "uid": "uid",
    "paperdana_library_id": "source_library_id",
    "library_id": "source_library_id",
    "출처_서재_id": "source_library_id",
    "서재_id": "source_library_id",

    # Paperdana specific fields
    "paperdana_markers": "markers",
    "markers": "markers",
    "paperdana_rating": "rating",
    "rating": "rating",
    "paperdana_reading_status": "reading_status",
    "reading_status": "reading_status",
    "paperdana_notes": "notes",
    "notes": "notes",
    "메모": "notes",
    "간단_메모": "notes",
    "간단메모": "notes",
    "개인_메모": "notes",
    "연구메모": "notes",
    "paperdana_tags": "tags",
    "tags": "tags",
    "태그": "tags",
    "paperdana_collections": "collections",
    "collections": "collections",
    "컬렉션": "collections",
    "소속_컬렉션": "collections",
    "paperdana_filepath": "filepath",
    "상대경로": "filepath",
    "paperdana_file_hash": "file_hash",
    "file_hash": "file_hash",
    "sha-256_해시": "file_hash",
    "sha256": "file_hash",

    # Global standard bibliographic fields
    "title": "title",
    "제목": "title",
    "subtitle": "subtitle",
    "부제": "subtitle",
    "authors": "authors",
    "저자": "authors",
    "publication_year": "year",
    "year": "year",
    "발행연도": "year",
    "연도": "year",
    "publication_month": "month",
    "month": "month",
    "발행월": "month",
    "월": "month",
    "journal": "journal",
    "학술지": "journal",
    "학술지명": "journal",
    "학술지/학회명": "journal",
    "학술지/간행물": "journal",
    "간행물명": "journal",
    "volume": "volume",
    "권": "volume",
    "권(volume)": "volume",
    "권(vol)": "volume",
    "issue": "issue",
    "호": "issue",
    "호(issue)": "issue",
    "호(no)": "issue",
    "pages": "pages",
    "페이지": "pages",
    "쪽": "pages",
    "publisher": "publisher",
    "발행처": "publisher",
    "출판사": "publisher",
    "출판사/학회": "publisher",
    "doi": "doi",
    "url": "url",
    "링크": "url",
    "doc_type": "doc_type",
    "자료유형": "doc_type",
    "자료형태": "doc_type",
    "자료_형태": "doc_type",
    "abstract": "abstract",
    "초록": "abstract",
    "keywords": "keywords",
    "주제어": "keywords",
    "주제어(키워드)": "keywords",
    "키워드": "keywords",
    "isbn": "isbn",
    "issn": "issn",
    "language": "language",
    "언어": "language",
}

# Distinguishing Korean headers emitted by Paperdana biblio export (used for DB restore mis-upload detection)
BIBLIO_EXPORT_SIGNATURE_HEADERS = {
    "제목", "저자", "발행연도", "학술지/학회명", "Paperdana UID", "출처 서재 ID"
}


def normalize_field_for_compare(field: str, value: Any) -> str:
    """Normalizes a bibliographic value before dry-run diff comparison to eliminate false diffs."""
    raw = str(value if value is not None else "").strip()
    if not raw:
        return ""
    if field == "year":
        return str(clean_year_value(raw) or "").strip()
    if field == "month":
        return str(clean_month_value(raw) or "").strip()
    if field == "language":
        return str(normalize_language(raw) or "").strip()
    if field == "doi":
        cleaned = raw
        for prefix in ("https://doi.org/", "http://doi.org/", "http://dx.doi.org/", "https://dx.doi.org/"):
            if cleaned.lower().startswith(prefix):
                cleaned = cleaned[len(prefix):]
                break
        return cleaned.strip()
    return raw


def build_paper_export_row(
    paper: Dict[str, Any],
    library_id: Optional[str] = None
) -> Tuple[List[str], List[Any]]:
    """
    Maps a Paperdana paper dict to canonical spreadsheet headers and row values.
    Includes immutable Paperdana UID and Source Library ID to guarantee safe cross-library round-trip.
    """
    col_names: List[str] = []
    if paper.get("collections"):
        for c in paper["collections"]:
            if isinstance(c, dict) and c.get("name"):
                col_names.append(c["name"])
            elif isinstance(c, str):
                col_names.append(c)
    col_names_str = "; ".join(col_names)
    att_name = paper.get("attachment_name", "")

    resolved_lib_id = library_id if library_id is not None else (get_active_library_id() or "")

    field_mappings = [
        ("ID", paper.get("id")),
        ("Paperdana UID", paper.get("uid") or ""),
        ("출처 서재 ID", resolved_lib_id),
        ("제목", paper.get("title")),
        ("부제", paper.get("subtitle")),
        ("저자", paper.get("authors")),
        ("발행연도", paper.get("year")),
        ("발행월", paper.get("month")),
        ("학술지/학회명", paper.get("journal")),
        ("권(Volume)", paper.get("volume")),
        ("호(Issue)", paper.get("issue")),
        ("권호 정규 표기(대쉬)", paper.get("vol_short")),
        ("권호 정규 표기(괄호)", paper.get("vol_paren")),
        ("페이지", paper.get("pages")),
        ("발행처", paper.get("publisher")),
        ("권호(통합 인덱스)", paper.get("journal_issue")),
        ("자료형태", paper.get("doc_type")),
        ("주제어(키워드)", paper.get("keywords")),
        ("초록", paper.get("abstract")),
        ("DOI", paper.get("doi")),
        ("URL", paper.get("url")),
        ("ISSN", paper.get("issn")),
        ("ISBN", paper.get("isbn")),
        ("언어", paper.get("language")),
        ("태그", paper.get("tags")),
        ("파일명", paper.get("filename")),
        ("상대경로", paper.get("filepath")),
        ("파일크기(Bytes)", paper.get("file_size")),
        ("페이지수", paper.get("page_count")),
        ("SHA-256 해시", paper.get("file_hash")),
        ("파일 누락 여부", "누락" if paper.get("is_missing") else "정상"),
        ("중요(별표)", "O" if paper.get("is_starred") else "X"),
        ("즐겨찾기(하트)", "O" if paper.get("is_favorite") else "X"),
        ("완료(원)", "O" if paper.get("is_circle") else "X"),
        ("보류(엑스)", "O" if paper.get("is_cross") else "X"),
        ("재검토(체크)", "O" if paper.get("is_checked") else "X"),
        ("숨김 여부", "숨김" if paper.get("is_hidden") else "표시"),
        ("소속 컬렉션", col_names_str),
        ("연결 문서", att_name),
        ("간단 메모", paper.get("notes")),
        ("확장 메타데이터", paper.get("extra_meta")),
        ("DB 최초 등록일시", paper.get("created_at")),
        ("DB 최종 수정일시", paper.get("updated_at")),
    ]
    headers = [item[0] for item in field_mappings]
    values = [item[1] for item in field_mappings]
    return headers, values
