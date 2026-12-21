"""
Paperdana DOI Resolution Service (DOM-02, DOM-03)
Unified service for resolving academic DOI metadata via Crossref API and
publisher landing pages (with DNS pinning, BeautifulSoup parsing, and Korean biblio prioritization).
"""

import re
import json
import logging
from typing import Dict, Any, Optional
from urllib.parse import quote
import urllib.request

from backend.version import __version__
from backend.journal_normalizer import clean_month_value, normalize_volume_issue
from backend.language_normalizer import normalize_language

logger = logging.getLogger("paperdana.services.doi")

_DOI_PREFIX_REGEX = re.compile(r'^https?://(?:dx\.)?doi\.org/', re.IGNORECASE)
_DOI_FORMAT_REGEX = re.compile(r'^10\.\d{4,9}/[-._;()/:A-Za-z0-9]+$')
_KOREAN_CHAR_REGEX = re.compile(r'[\uac00-\ud7a3]')


def clean_doi(raw_doi: str) -> str:
    """Strips DOI URL prefixes, angle brackets, and whitespace."""
    if not raw_doi:
        return ""
    cleaned = str(raw_doi).strip().strip("'\"<>")
    return _DOI_PREFIX_REGEX.sub('', cleaned).strip()


def is_valid_doi(raw_doi: str) -> bool:
    """Checks whether the given string conforms to standard DOI syntax (10.xxxx/...)."""
    return bool(_DOI_FORMAT_REGEX.match(clean_doi(raw_doi)))


def is_korean_text(text: Optional[str]) -> bool:
    """Checks if text contains Hangul syllables."""
    return bool(_KOREAN_CHAR_REGEX.search(text or ""))


_MAX_CROSSREF_BYTES = 2 * 1024 * 1024


def _read_bounded_response(resp, max_bytes: int = _MAX_CROSSREF_BYTES) -> bytes:
    """외부 Crossref API 응답 크기를 max_bytes로 제한한다 (AUD-P2-05)."""
    data = resp.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise ValueError(f"Crossref API response exceeded limit ({max_bytes} bytes)")
    return data


def query_crossref_api(doi: str, timeout: float = 6.0) -> Optional[Dict[str, Any]]:
    """
    Queries the official Crossref REST API for structured bibliographic metadata.
    Prioritizes Korean titles, original-titles, and container-titles where present.
    """
    cleaned = clean_doi(doi)
    if not is_valid_doi(cleaned):
        return None

    safe_doi = quote(cleaned, safe="/")
    url = f"https://api.crossref.org/works/{safe_doi}"
    headers = {
        "User-Agent": f"Paperdana/{__version__} (https://github.com/the-papercompany/Paperdana)"
    }

    try:
        req = urllib.request.Request(url, headers=headers)
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            if resp.status != 200:
                return None
            data = json.loads(_read_bounded_response(resp).decode("utf-8"))
            msg = data.get("message", {})

            # Titles: pick Korean if available, otherwise first title
            all_titles = msg.get("title", []) + msg.get("original-title", [])
            best_title = all_titles[0] if all_titles else ""
            for t in all_titles:
                if is_korean_text(t):
                    best_title = t
                    break

            subtitles = msg.get("subtitle", [])
            subtitle = subtitles[0] if subtitles else ""

            # Authors
            authors_list = []
            for a in msg.get("author", []):
                given = a.get("given", "").strip()
                family = a.get("family", "").strip()
                if given and family:
                    if is_korean_text(family) or is_korean_text(given):
                        authors_list.append(f"{family}{given}")
                    else:
                        authors_list.append(f"{given} {family}")
                elif family:
                    authors_list.append(family)
                elif given:
                    authors_list.append(given)
            authors_str = ", ".join(authors_list)

            # Journal (container-title)
            containers = msg.get("container-title", [])
            journal = containers[0] if containers else ""
            for c in containers:
                if is_korean_text(c):
                    journal = c
                    break

            volume = str(msg.get("volume", "") or "").strip()
            issue = str(msg.get("issue", "") or "").strip()
            pages = str(msg.get("page", "") or "").strip()
            publisher = str(msg.get("publisher", "") or "").strip()

            issued = msg.get("issued", {}) or msg.get("published-print", {}) or msg.get("published-online", {})
            raw_parts = issued.get("date-parts") if isinstance(issued, dict) else None
            date_parts = raw_parts[0] if (isinstance(raw_parts, list) and raw_parts and isinstance(raw_parts[0], list)) else []
            year = str(date_parts[0]) if len(date_parts) > 0 and date_parts[0] else ""
            month = clean_month_value(date_parts[1]) if len(date_parts) > 1 and date_parts[1] else ""

            raw_abstract = msg.get("abstract", "") or ""
            abstract = re.sub(r'<[^>]+>', '', raw_abstract).strip()

            csl_type = msg.get("type", "")
            type_mapping = {
                "journal-article": "journal",
                "proceedings-article": "conference",
                "dissertation": "thesis",
                "report": "report",
                "book": "book",
                "book-chapter": "book",
            }
            doc_type = type_mapping.get(csl_type, "")

            # [언어 감사] Crossref 는 language 필드를 제공하는데 그동안 버려졌다.
            # 값이 없으면 빈 문자열 -> 저장 시 정규화되어 공란으로 유지된다.
            language = normalize_language(msg.get("language"))

            return {
                "title": best_title,
                "subtitle": subtitle,
                "authors": authors_str,
                "journal": journal,
                "volume": volume,
                "issue": issue,
                "pages": pages,
                "publisher": publisher,
                "year": year,
                "month": month,
                "abstract": abstract,
                "doi": cleaned,
                "doc_type": doc_type,
                "language": language,
            }
    except Exception as e:
        logger.debug("Crossref lookup failed for DOI %s: %s", cleaned, e)
        return None


def resolve_doi_metadata(
    doi: str,
    timeout: float = 6.0,
    include_landing_scrape: bool = True
) -> Optional[Dict[str, Any]]:
    """
    Main unified DOI metadata resolution function (DOM-02, DOM-03).
    1. Queries Crossref REST API for base metadata.
    2. If landing scrape is enabled and useful (e.g. for domestic journals or missing fields),
       fetches publisher landing page via PaperScraper (with thread-local DNS pinning and BS4 parsing).
    3. Merges metadata favoring authentic Korean bibliographic records.
    """
    cleaned = clean_doi(doi)
    if not is_valid_doi(cleaned):
        return None

    # Step 1: Query Crossref API
    result = query_crossref_api(cleaned, timeout=timeout) or {
        "title": "", "subtitle": "", "authors": "", "journal": "",
        "volume": "", "issue": "", "pages": "", "publisher": "",
        "year": "", "month": "", "abstract": "", "doi": cleaned, "doc_type": "",
        "language": ""
    }

    # Step 2: Publisher landing page scrape via PaperScraper (BS4, DNS pinned)
    if include_landing_scrape:
        try:
            from backend.paper_scraper import scrape_paper_metadata, is_doi_url
            doi_url = f"https://doi.org/{cleaned}"
            landing_data = scrape_paper_metadata(doi_url, timeout=int(timeout))
            if landing_data.get("success"):
                # Prefer landing Korean title or fallback if Crossref had no title
                l_title = landing_data.get("title", "").strip()
                if l_title and (is_korean_text(l_title) or not result["title"]):
                    result["title"] = l_title

                l_sub = landing_data.get("subtitle", "").strip()
                if l_sub and not result["subtitle"]:
                    result["subtitle"] = l_sub

                l_authors = landing_data.get("authors", "").strip()
                if l_authors and (is_korean_text(l_authors) or not result["authors"]):
                    result["authors"] = l_authors

                l_journal = landing_data.get("journal", "").strip()
                if l_journal and (is_korean_text(l_journal) or not result["journal"]):
                    result["journal"] = l_journal

                l_pub = landing_data.get("publisher", "").strip()
                if l_pub and (is_korean_text(l_pub) or not result["publisher"]):
                    result["publisher"] = l_pub

                # Fallback non-empty volume / issue from landing if Crossref was missing
                if not result["volume"] and landing_data.get("volume"):
                    result["volume"] = str(landing_data["volume"]).strip()
                if not result["issue"] and landing_data.get("issue"):
                    result["issue"] = str(landing_data["issue"]).strip()
                # If landing page provided both volume and issue with Korean semantics, prefer landing
                if landing_data.get("volume") or landing_data.get("issue"):
                    if not result["issue"] or (result["volume"] == result["issue"] and landing_data.get("issue")):
                        result["volume"] = str(landing_data.get("volume") or "").strip()
                        result["issue"] = str(landing_data.get("issue") or "").strip()

                if not result["pages"] and landing_data.get("pages"):
                    result["pages"] = str(landing_data["pages"]).strip()
                if not result["year"] and landing_data.get("year"):
                    result["year"] = str(landing_data["year"]).strip()
                if not result["month"] and landing_data.get("month"):
                    result["month"] = clean_month_value(landing_data["month"])
                if not result["abstract"] and landing_data.get("abstract"):
                    result["abstract"] = landing_data["abstract"].strip()
                if not result.get("url") and landing_data.get("url") and not is_doi_url(landing_data["url"]):
                    result["url"] = landing_data["url"]
                if not result.get("language") and landing_data.get("language"):
                    result["language"] = normalize_language(landing_data["language"])
        except Exception as e:
            logger.debug("Landing page scrape note for DOI %s: %s", cleaned, e)

    if not result.get("title") and not result.get("journal") and not result.get("authors"):
        return None

    # Step 3: Final Normalization (COM-03)
    # Normalize volume and issue with single-source-of-truth journal_normalizer
    norm = normalize_volume_issue(result.get("volume"), result.get("issue"), threshold=7)
    result["volume"] = norm["vol"]
    result["issue"] = norm["issue"]

    # Detect authentic language: if title, authors, or journal contains Korean, language MUST be 'ko'
    has_korean = (
        is_korean_text(result.get("title"))
        or is_korean_text(result.get("authors"))
        or is_korean_text(result.get("journal"))
    )
    if has_korean:
        result["language"] = "ko"
    elif not result.get("language"):
        result["language"] = ""

    return result

