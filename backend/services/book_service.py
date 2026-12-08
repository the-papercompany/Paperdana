"""
Paperdana Book & Monograph Service
Handles ISBN cleaning, validation, Google Books & National Library metadata fetching,
and monograph citation transformations adhering to docs/plan/261011-monograph_and_book_support_plan.md.
"""

import html
import json
import logging
import re
import urllib.parse
import urllib.request
import urllib.error
from typing import Dict, Any, Optional, Tuple

from backend.version import __version__
from backend.language_normalizer import normalize_language

logger = logging.getLogger("paperdana.book_service")


def clean_isbn(isbn_raw: str) -> str:
    """
    Cleans raw ISBN input by removing hyphens, spaces, and punctuation.
    Preserves trailing 'X' or 'x'.
    """
    if not isbn_raw:
        return ""
    clean = re.sub(r'[^0-9Xx]', '', str(isbn_raw).strip())
    return clean.upper()


def is_valid_isbn(isbn_raw: str) -> bool:
    """
    Validates if string is a valid ISBN-10 or ISBN-13.
    """
    isbn = clean_isbn(isbn_raw)
    if len(isbn) == 10:
        # Validate ISBN-10 checksum
        total = 0
        for i in range(9):
            if not isbn[i].isdigit():
                return False
            total += int(isbn[i]) * (10 - i)
        check = 10 if isbn[9] == 'X' else (int(isbn[9]) if isbn[9].isdigit() else -1)
        if check < 0:
            return False
        total += check
        return (total % 11 == 0)

    elif len(isbn) == 13:
        # Validate ISBN-13 checksum
        if not isbn.isdigit():
            return False
        total = 0
        for i in range(12):
            factor = 1 if (i % 2 == 0) else 3
            total += int(isbn[i]) * factor
        check = (10 - (total % 10)) % 10
        return (check == int(isbn[12]))

    return False


def format_isbn_display(isbn_raw: str) -> str:
    """
    Formats 13-digit ISBN into standard hyphenated representation (e.g. 978-89-xxx-xxxx-x).
    """
    isbn = clean_isbn(isbn_raw)
    if len(isbn) == 13:
        # Standard Korean / Global 13-digit grouping
        if isbn.startswith("97889") or isbn.startswith("97911"):
            return f"{isbn[:3]}-{isbn[3:5]}-{isbn[5:9]}-{isbn[9:12]}-{isbn[12]}"
        return f"{isbn[:3]}-{isbn[3:7]}-{isbn[7:11]}-{isbn[11:12]}-{isbn[12]}"
    elif len(isbn) == 10:
        return f"{isbn[:2]}-{isbn[2:6]}-{isbn[6:9]}-{isbn[9]}"
    return isbn_raw.strip()


def _is_korean_isbn(isbn: str) -> bool:
    """Returns True if cleaned ISBN-13/10 belongs to Korea (97889, 97911, or 10-digit 89)."""
    if not isbn:
        return False
    if len(isbn) == 13:
        return isbn.startswith("97889") or isbn.startswith("97911")
    if len(isbn) == 10:
        return isbn.startswith("89")
    return False


def _split_authors_and_translators(raw_text: str) -> Tuple[str, str]:
    """Splits mixed author/translator string (e.g. '홍길동 (지은이), 아무개 (옮긴이)') into (authors, translator)."""
    if not raw_text:
        return "", ""
    authors = []
    translators = []
    parts = [p.strip() for p in re.split(r'[,;·]', raw_text) if p.strip()]
    for part in parts:
        clean_name = re.sub(r'\s*\([^)]*\)\s*', '', part).strip()
        if not clean_name:
            continue
        if re.search(r'(옮긴이|역자|번역|역\)|Translator)', part, re.IGNORECASE):
            translators.append(clean_name)
        else:
            authors.append(clean_name)
    return "; ".join(authors), "; ".join(translators)


_MAX_BOOK_API_BYTES = 2 * 1024 * 1024


def _read_bounded_response(response, max_bytes: int = _MAX_BOOK_API_BYTES) -> bytes:
    """외부 도서 메타데이터 API 응답 크기를 max_bytes로 제한한다 (AUD-P2-05)."""
    data = response.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise ValueError(f"Book metadata response exceeded limit ({max_bytes} bytes)")
    return data


def _fetch_from_google_books(isbn: str, timeout: int = 6) -> Optional[Dict[str, Any]]:
    """Queries Google Books API for book metadata using cleaned ISBN."""
    api_url = f"https://www.googleapis.com/books/v1/volumes?q=isbn:{isbn}"
    req = urllib.request.Request(
        api_url,
        headers={"User-Agent": f"Paperdana/{__version__} (Academic Research Assistant)"}
    )

    try:
        with urllib.request.urlopen(req, timeout=timeout) as response:
            if response.status != 200:
                logger.warning(f"Google Books API returned status {response.status}")
                return None
            data = json.loads(_read_bounded_response(response).decode("utf-8"))

        total_items = data.get("totalItems", 0)
        items = data.get("items", [])
        if total_items == 0 or not items:
            logger.info(f"No Google Books record found for ISBN {isbn}")
            return None

        vol_info = items[0].get("volumeInfo", {})
        title = vol_info.get("title", "").strip()
        subtitle = vol_info.get("subtitle", "").strip()
        authors = "; ".join(vol_info.get("authors", []))
        publisher = vol_info.get("publisher", "").strip()

        published_date = vol_info.get("publishedDate", "").strip()
        year_match = re.search(r'\b(19\d{2}|20\d{2})\b', published_date)
        year = year_match.group(1) if year_match else ""

        month = ""
        m_match = re.search(r'^\d{4}-(\d{2})', published_date)
        if m_match:
            month = str(int(m_match.group(1)))

        page_count = str(vol_info.get("pageCount") or "")
        abstract = vol_info.get("description", "").strip()
        categories = ", ".join(vol_info.get("categories", []))
        language = normalize_language(vol_info.get("language"))

        image_links = vol_info.get("imageLinks", {})
        cover_url = image_links.get("thumbnail") or image_links.get("smallThumbnail") or ""
        if cover_url.startswith("http://"):
            cover_url = "https://" + cover_url[7:]

        extra_meta = {
            "source": "google_books",
            "info_link": vol_info.get("infoLink", ""),
            "preview_link": vol_info.get("previewLink", ""),
            "canonical_volume_link": vol_info.get("canonicalVolumeLink", "")
        }

        return {
            "title": title,
            "subtitle": subtitle,
            "authors": authors,
            "year": year,
            "month": month,
            "publisher": publisher,
            "pages": page_count,
            "abstract": abstract,
            "keywords": categories,
            "isbn": format_isbn_display(isbn),
            "doc_type": "book",
            "language": language,
            "cover_url": cover_url,
            "extra_meta": json.dumps(extra_meta, ensure_ascii=False)
        }

    except (urllib.error.URLError, Exception) as e:
        logger.warning(f"Error querying Google Books API for ISBN {isbn}: {e}")
        return None


def _fetch_from_open_library(isbn: str, timeout: int = 6) -> Optional[Dict[str, Any]]:
    """Queries Open Library Books API for supplemental metadata (publish_city, pages, etc.)."""
    api_url = f"https://openlibrary.org/api/books?bibkeys=ISBN:{isbn}&format=json&jscmd=data"
    req = urllib.request.Request(
        api_url,
        headers={"User-Agent": f"Paperdana/{__version__} (Academic Research Assistant)"}
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as response:
            if response.status != 200:
                return None
            raw = json.loads(_read_bounded_response(response).decode("utf-8"))
        book = raw.get(f"ISBN:{isbn}")
        if not isinstance(book, dict) or not book.get("title"):
            return None

        authors = "; ".join(a.get("name", "").strip() for a in book.get("authors", []) if a.get("name"))
        publishers = [p.get("name", "").strip() for p in book.get("publishers", []) if p.get("name")]
        places = [p.get("name", "").strip() for p in book.get("publish_places", []) if p.get("name")]
        pub_date = str(book.get("publish_date") or "").strip()
        year_match = re.search(r'\b(19\d{2}|20\d{2})\b', pub_date)
        year = year_match.group(1) if year_match else ""
        pages = str(book.get("number_of_pages") or "")
        cover = book.get("cover", {}) if isinstance(book.get("cover"), dict) else {}
        cover_url = cover.get("medium") or cover.get("small") or ""

        publish_city = places[0] if places else ""
        extra_meta = {"source": "open_library"}
        if publish_city:
            extra_meta["publish_city"] = publish_city

        return {
            "title": str(book.get("title") or "").strip(),
            "subtitle": str(book.get("subtitle") or "").strip(),
            "authors": authors,
            "year": year,
            "month": "",
            "publisher": publishers[0] if publishers else "",
            "publish_city": publish_city,
            "pages": pages,
            "abstract": "",
            "keywords": "",
            "isbn": format_isbn_display(isbn),
            "doc_type": "book",
            "language": "",
            "cover_url": cover_url,
            "extra_meta": json.dumps(extra_meta, ensure_ascii=False),
        }
    except Exception as e:
        logger.debug(f"Open Library lookup skipped for ISBN {isbn}: {e}")
        return None


def _fetch_from_aladin_web(isbn: str, timeout: int = 6) -> Optional[Dict[str, Any]]:
    """Queries Aladin public product page by ISBN for Korean book metadata (authors, translator, pages, series)."""
    url = f"https://www.aladin.co.kr/shop/wproduct.aspx?ISBN={isbn}"
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            "Accept-Language": "ko-KR,ko;q=0.9",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as response:
            if response.status != 200:
                return None
            page_html = _read_bounded_response(response).decode("utf-8", errors="replace")

        def _meta(prop: str) -> str:
            m = re.search(rf'<meta\s+(?:property|name)=["\']{re.escape(prop)}["\']\s+content=["\']([^"\']*)["\']', page_html, re.IGNORECASE)
            if not m:
                m = re.search(rf'<meta\s+content=["\']([^"\']*)["\']\s+(?:property|name)=["\']{re.escape(prop)}["\']', page_html, re.IGNORECASE)
            return html.unescape(m.group(1)).strip() if m else ""

        title = _meta("og:title")
        if not title or "알라딘" == title:
            return None
        title = re.sub(r'\s*-\s*알라딘\s*$', '', title).strip()

        abstract = _meta("og:description")
        cover_url = _meta("og:image")
        raw_author = _meta("og:author")
        authors, translator = _split_authors_and_translators(raw_author)

        publisher = ""
        pub_m = re.search(r'class=["\']Ere_sub2_title["\'][^>]*>.*?<a[^>]*>([^<]+)</a>', page_html, re.DOTALL)
        if pub_m:
            publisher = html.unescape(pub_m.group(1)).strip()

        year, month = "", ""
        date_m = re.search(r'(19\d{2}|20\d{2})년\s*(\d{1,2})월', page_html)
        if date_m:
            year = date_m.group(1)
            month = str(int(date_m.group(2)))

        pages = ""
        page_m = re.search(r'(\d{2,4})\s*쪽', page_html)
        if page_m:
            pages = page_m.group(1)

        extra_meta = {"source": "aladin_web"}
        if translator:
            extra_meta["translator"] = translator

        return {
            "title": title,
            "subtitle": "",
            "authors": authors,
            "translator": translator,
            "year": year,
            "month": month,
            "publisher": publisher,
            "pages": pages,
            "abstract": abstract,
            "keywords": "",
            "isbn": format_isbn_display(isbn),
            "doc_type": "book",
            "language": "ko" if _is_korean_isbn(isbn) else "",
            "cover_url": cover_url,
            "extra_meta": json.dumps(extra_meta, ensure_ascii=False),
        }
    except Exception as e:
        logger.debug(f"Aladin web lookup skipped for ISBN {isbn}: {e}")
        return None


def _merge_book_metadata(primary: Optional[Dict[str, Any]], secondary: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """Merges secondary metadata into primary without overwriting populated primary fields."""
    if not primary:
        return secondary
    if not secondary:
        return primary

    merged = dict(primary)
    for key in ("title", "subtitle", "authors", "translator", "year", "month", "journal",
                "publisher", "publish_city", "pages", "abstract", "keywords", "language", "cover_url"):
        if not str(merged.get(key) or "").strip() and str(secondary.get(key) or "").strip():
            merged[key] = secondary[key]

    try:
        em1 = json.loads(merged.get("extra_meta") or "{}")
    except Exception:
        em1 = {}
    try:
        em2 = json.loads(secondary.get("extra_meta") or "{}")
    except Exception:
        em2 = {}
    for k, v in em2.items():
        if k not in em1 and v:
            em1[k] = v
    if merged.get("translator") and not em1.get("translator"):
        em1["translator"] = merged["translator"]
    if merged.get("publish_city") and not em1.get("publish_city"):
        em1["publish_city"] = merged["publish_city"]
    merged["extra_meta"] = json.dumps(em1, ensure_ascii=False)
    return merged


def _fetch_from_national_library(isbn: str, api_key: str, timeout: int = 6) -> Optional[Dict[str, Any]]:
    """Queries National Library of Korea Seoji Open API (seoji.nl.go.kr) by ISBN when api_key is configured."""
    if not api_key:
        return None
    api_url = (
        "https://www.nl.go.kr/seoji/SearchApi.do"
        f"?cert_key={urllib.parse.quote(api_key)}&result_style=json&page_no=1&page_size=5&isbn={isbn}"
    )
    req = urllib.request.Request(
        api_url,
        headers={"User-Agent": f"Paperdana/{__version__} (Academic Research Assistant)"}
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as response:
            if response.status != 200:
                return None
            data = json.loads(_read_bounded_response(response).decode("utf-8"))
        docs = data.get("docs") or []
        if not docs:
            return None
        doc = docs[0]
        title = str(doc.get("TITLE") or "").strip()
        if not title:
            return None

        raw_author = str(doc.get("AUTHOR") or "").strip()
        authors, translator = _split_authors_and_translators(raw_author)
        publisher = str(doc.get("PUBLISHER") or "").strip()
        pub_date = str(doc.get("PUBLISH_PREDATE") or "").strip()
        year = pub_date[:4] if len(pub_date) >= 4 and pub_date[:4].isdigit() else ""
        month = str(int(pub_date[4:6])) if len(pub_date) >= 6 and pub_date[4:6].isdigit() else ""
        pages = re.sub(r'[^0-9]', '', str(doc.get("PAGE") or ""))
        series_title = str(doc.get("SERIES_TITLE") or "").strip()

        extra_meta = {"source": "nl_seoji"}
        if translator:
            extra_meta["translator"] = translator

        return {
            "title": title,
            "subtitle": "",
            "authors": authors,
            "translator": translator,
            "year": year,
            "month": month,
            "journal": series_title,
            "publisher": publisher,
            "pages": pages,
            "abstract": "",
            "keywords": str(doc.get("SUBJECT") or "").strip(),
            "isbn": format_isbn_display(isbn),
            "doc_type": "book",
            "language": "ko" if _is_korean_isbn(isbn) else "",
            "cover_url": "",
            "extra_meta": json.dumps(extra_meta, ensure_ascii=False),
        }
    except Exception as e:
        logger.debug(f"National Library API lookup skipped for ISBN {isbn}: {e}")
        return None


def fetch_book_metadata(isbn_input: str, timeout: int = 6) -> Optional[Dict[str, Any]]:
    """
    Queries domestic (National Library if key configured, Aladin) and international (Google Books, Open Library)
    sources by ISBN and returns normalized, merged Paperdana book metadata.
    """
    isbn = clean_isbn(isbn_input)
    if not isbn:
        return None

    if _is_korean_isbn(isbn):
        from backend.server_config import load_server_config
        nl_key = str((load_server_config() or {}).get("nl_api_key") or "").strip()
        nl_data = _fetch_from_national_library(isbn, nl_key, timeout=timeout) if nl_key else None
        aladin = _fetch_from_aladin_web(isbn, timeout=timeout)
        google = _fetch_from_google_books(isbn, timeout=timeout)
        merged = _merge_book_metadata(nl_data, aladin)
        return _merge_book_metadata(merged, google)

    google = _fetch_from_google_books(isbn, timeout=timeout)
    open_lib = _fetch_from_open_library(isbn, timeout=timeout)
    merged = _merge_book_metadata(google, open_lib)
    if not merged:
        return _fetch_from_aladin_web(isbn, timeout=timeout)
    return merged
