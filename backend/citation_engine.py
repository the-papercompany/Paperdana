"""
Paperdana Citation Template Engine
Provides customizable academic citation templates, preset formats,
token replacement, and sample preview rendering.
"""

import json
import re
from typing import Dict, Any, List
from .journal_normalizer import normalize_volume_issue, clean_month_value


# Standard Academic Presets
DEFAULT_CITATION_PRESETS: List[Dict[str, str]] = [
    {
        "id": "preset_default",
        "name": "기본",
        "description": "한국학술지인용색인(KCI) 논문 표준 인용 형식",
        "template": "{저자}, 「{제목}」, 『{학술지}』 {권호_단축}, {발행처}, {연도}"
    }
]

# Standard Sample Data for Live Preview
SAMPLE_PAPERS: List[Dict[str, Any]] = [
    {
        "id": "sample_1",
        "sample_num": 1,
        "title": "조선 후기 서지학의 전개와 판본 연구",
        "subtitle": "목판본과 활자본의 비교를 중심으로",
        "authors": "최다나",
        "year": "2024",
        "month": "3",
        "journal": "인문서지연구",
        "volume": "",
        "issue": "5",
        "pages": "3-29",
        "publisher": "한국서지학회",
        "doi": "",
        "url": "",
        "is_starred": 0,
        "is_favorite": 1,
        "is_circle": 0,
        "is_cross": 0,
        "is_checked": 0
    },
    {
        "id": "sample_2",
        "sample_num": 2,
        "title": "한국 근대 문학 잡지의 형성과 독자층",
        "subtitle": "1920년대 문예지를 중심으로",
        "authors": "최다나, 김페퍼",
        "year": "2026",
        "month": "10",
        "journal": "한국인문학보",
        "volume": "4",
        "issue": "2",
        "pages": "101-128",
        "publisher": "한국인문학회",
        "doi": "10.1234/example.2026.4.2.101",
        "url": "https://example.org/papers/101",
        "is_starred": 1,
        "is_favorite": 0,
        "is_circle": 0,
        "is_cross": 0,
        "is_checked": 1
    }
]

SAMPLE_PAPER_DATA: Dict[str, Any] = SAMPLE_PAPERS[0]


def format_paper_markers(paper: Dict[str, Any]) -> str:
    """
    Returns custom marker symbols without parentheses (e.g. '★✓', '♥')
    based on the paper's active markers:
      - is_starred  -> ★
      - is_favorite -> ♥
      - is_circle   -> ●
      - is_cross    -> ×
      - is_checked  -> ✓
    """
    symbols = []
    if paper.get("is_starred"):
        symbols.append("★")
    if paper.get("is_favorite"):
        symbols.append("♥")
    if paper.get("is_circle"):
        symbols.append("●")
    if paper.get("is_cross"):
        symbols.append("×")
    if paper.get("is_checked"):
        symbols.append("✓")
    return "".join(symbols)


def render_citation_template(paper: Dict[str, Any], template: str) -> str:
    """
    Renders a custom citation string from a paper record and template string.
    Replaces both Korean and English token variants:
      {제목}, {부제}, {저자}, {연도}, {월}, {학술지}, {권}, {호},
      {권호_단축}, {권호_괄호}, {권호_국문}, {전체페이지}(예전 {페이지}·{쪽}), {발행처}, {DOI}, {URL}, {마커}
    """
    if not template:
        return ""
        
    title = str(paper.get("title") or "").strip()
    subtitle = str(paper.get("subtitle") or "").strip()
    raw_authors = str(paper.get("authors") or "").strip()
    parts = re.split(r'[;；]', raw_authors) if (';' in raw_authors or '；' in raw_authors) else re.split(r'[,，]', raw_authors)
    author_list = [a.strip() for a in parts if a.strip() and a.strip().lower() != "unknown"]
    authors = ", ".join(author_list) if author_list else ""
    first_author = author_list[0] if author_list else ""
    if authors == "Unknown":
        authors = ""
    if first_author == "Unknown":
        first_author = ""
    year = str(paper.get("year") or "").strip()
    month = clean_month_value(paper.get("month"))
    journal = str(paper.get("journal") or "").strip()
    pages = re.sub(r'\s*쪽$', '', str(paper.get("pages") or "").strip())
    publisher = str(paper.get("publisher") or "").strip()
    doi = str(paper.get("doi") or "").strip()
    url = str(paper.get("url") or "").strip()
    
    # Normalized volume/issue
    norm = normalize_volume_issue(paper.get("volume"), paper.get("issue"), threshold=7)
    vol = norm["vol"]
    issue = norm["issue"]
    vol_short = norm["short"]
    vol_paren = norm["paren"]
    vol_korean = norm["korean"]
    
    extra = {}
    if paper.get("extra_meta"):
        try:
            extra = json.loads(paper["extra_meta"]) if isinstance(paper["extra_meta"], str) else (paper["extra_meta"] or {})
        except Exception:
            extra = {}
    city = str(extra.get("publish_city") or "").strip()
    translator = str(extra.get("translator") or "").strip()
    isbn = str(paper.get("isbn") or "").strip()

    # Markers
    markers = format_paper_markers(paper)
    
    raw_dtype = (paper.get("doc_type") or "").strip().lower()
    is_book = raw_dtype in ("book", "monograph")
    book_title = journal if raw_dtype == "book_chapter" else title
    # 단행본(book/monograph)의 journal 컬럼은 총서명 보관용이므로 {학술지} 슬롯에 노출하지 않는다.
    cite_journal = "" if is_book else journal
    series_title = journal if is_book else ""
    # Map tokens (한국어 표준 토큰 SSOT 단일화)
    token_map = {
        # Title
        "{제목}": title,
        # Subtitle
        "{부제}": subtitle,
        # Authors
        "{저자}": authors,
        "{글쓴이}": authors,
        "{대표저자}": first_author,
        "{제1저자}": first_author,
        # Year
        "{연도}": year,
        "{발행연도}": year,
        # Month
        "{월}": month,
        "{발행월}": month,
        # Journal
        "{학술지}": cite_journal,
        "{학술지명}": cite_journal,
        "{총서명}": series_title,
        # Volume
        "{권}": vol,
        # Issue
        "{호}": issue,
        # Normalized Volume-Issue Combos
        "{권호_단축}": vol_short,
        "{권호_괄호}": vol_paren,
        "{권호_국문}": vol_korean,
        # Pages: 정식 이름 {전체페이지}(논문이 실린 처음~끝 쪽, v0.10.20). {페이지}/{쪽}은 예전 이름 — 그대로 받는다
        "{전체페이지}": pages,
        "{페이지}": pages,
        "{쪽}": pages,
        # Publisher
        "{발행처}": publisher,
        "{출판사}": publisher,
        "{출판도시}": city,
        "{도시}": city,
        "{도서명}": book_title,
        "{책제목}": book_title,
        "{역자}": translator,
        "{번역자}": translator,
        "{ISBN}": isbn,
        # DOI / URL (국제 표준 영문 대문자 식별자 유지)
        "{DOI}": f"https://doi.org/{doi}" if doi and not doi.startswith("http") else doi,
        "{URL}": url,
        # Markers
        "{마커}": markers,
        "{커스텀마커}": markers
    }
    
    result = template
    if raw_dtype in ("book", "monograph"):
        result = result.replace("「{제목}」", "『{제목}』")
    if not pages:
        # Safely remove page token along with preceding comma or 'pp.' and succeeding '쪽'
        result = re.sub(r'(?:,\s*)?(?:pp\.?\s*|p\.?\s*)?\{(?:전체페이지|페이지|쪽)\}(?:\s*쪽)?', '', result, flags=re.IGNORECASE)

    for token, val in token_map.items():
        result = result.replace(token, val)
        
    # Clean up double whitespace and dangling punctuation
    # 1. Remove empty academic brackets
    result = re.sub(r'『\s*』|「\s*」|\(\s*\)|\[\s*\]', '', result)
    
    # 2. Clean up commas, periods, and spacing
    result = re.sub(r'[ \t]+', ' ', result)
    result = re.sub(r'(\s*,\s*)+', ', ', result)
    result = re.sub(r',\s*\.', '.', result)
    result = re.sub(r'\.\s+\.', '. ', result)
    result = re.sub(r'(?<!\.)\.{2}(?!\.)', '.', result)
    result = re.sub(r'^[ ,.]+|[, ]+$', '', result)
    
    return result.strip()

