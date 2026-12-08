"""
Paperdana Filename Template Engine
Provides customizable filename formatting templates, preset formats,
token replacement, filesystem sanitization, and sample preview rendering.
"""

import re
import unicodedata
from typing import Dict, Any, List, Optional
from .journal_normalizer import normalize_volume_issue, clean_month_value
from .citation_engine import format_paper_markers


# Standard Default Presets
DEFAULT_FILENAME_PRESETS: List[Dict[str, str]] = [
    {
        "id": "preset_default",
        "name": "기본",
        "description": "Paperdana 기본 표준 파일 이름 형식",
        "template": "{저자} ({연도}) - {제목}"
    }
]


_WIN_RESERVED_NAMES = {
    "CON", "PRN", "AUX", "NUL",
    "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
    "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
}


def split_authors(raw: Optional[str]) -> List[str]:
    """세미콜론(;) 또는 쉼표(,)로 구분된 저자 문자열을 정제된 리스트로 분리합니다 (DOM-05)."""
    if not raw:
        return []
    s = unicodedata.normalize("NFC", str(raw).strip())
    if not s or s.lower() == "unknown":
        return []
    parts = re.split(r'[;；]', s) if (';' in s or '；' in s) else re.split(r'[,，]', s)
    return [p.strip() for p in parts if p.strip() and p.strip().lower() != "unknown"]


def _guard_win_reserved_stem(stem: str) -> str:
    if stem.upper() in _WIN_RESERVED_NAMES or stem.split('.')[0].upper() in _WIN_RESERVED_NAMES:
        return f"_{stem}"
    return stem


def sanitize_filename(name: str, max_len: int = 150, force_pdf: bool = True) -> str:
    """
    윈도우 및 유닉스 파일시스템에서 안전한 파일명으로 정제합니다.
    NFC 정규화, 불법 특수문자/제어문자 제거, Windows 예약 장치명 방어, 연속 공백 정리, 확장자 유지 보장.
    """
    if not name:
        return "논문.pdf" if force_pdf else "attachment"

    raw = unicodedata.normalize("NFC", str(name).strip())
    if force_pdf:
        stem = re.sub(r'\.pdf$', '', raw, flags=re.IGNORECASE)
        ext = ".pdf"
    else:
        # 확장자 보존 (마지막 점 기준, 단 숨김파일/점만 있는 경우 제외)
        m_ext = re.search(r'(\.[A-Za-z0-9]{1,12})$', raw)
        if m_ext and len(raw) > len(m_ext.group(1)):
            ext = m_ext.group(1)
            stem = raw[:-len(ext)]
        else:
            ext = ""
            stem = raw

    # 줄바꿈/탭을 공백으로 먼저 치환한 뒤 윈도우 금지 문자 및 제어문자 제거 (DOM-09)
    stem = re.sub(r'[\r\n\t]+', ' ', stem)
    clean_stem = re.sub(r'[\\/*?:"<>|\x00-\x1f\x7f]', '', stem)

    # 연속 공백 정리 및 앞뒤 마침표/공백 제거
    clean_stem = re.sub(r'[ \t]+', ' ', clean_stem).strip(' .')

    if not clean_stem:
        clean_stem = "논문" if force_pdf else "attachment"

    # 길이 제한 후 Windows 예약어(CON, NUL, AUX 등) 방어 (절삭 후 예약어가 되는 케이스까지 차단, DOM-09)
    clean_stem = clean_stem[:max_len].strip(' .')
    if not clean_stem:
        clean_stem = "논문" if force_pdf else "attachment"
    clean_stem = _guard_win_reserved_stem(clean_stem)

    return f"{clean_stem}{ext}"


def sanitize_attachment_filename(filename: str, max_len: int = 150) -> str:
    """첨부파일용 안전 파일명 정제 (원본 확장자 보존)."""
    return sanitize_filename(filename, max_len=max_len, force_pdf=False)


def render_filename_template(paper: Dict[str, Any], template: str) -> str:
    """
    논문 데이터와 파일명 템플릿을 받아 정제된 파일명(.pdf)을 생성합니다.
    지원 토큰:
      {저자}, {연도}, {월}, {제목}, {부제}, {학술지},
      {권호_단축}, {권호_괄호}, {권호_국문}, {권}, {호}, {발행처},
      {전체페이지}(논문이 실린 처음~끝 쪽, v0.10.20 — 예전 이름 {페이지}·{쪽}도 받는다)
    """
    if not template or not str(template).strip():
        template = "{저자} ({연도}) - {제목}"

    title = str(paper.get("title") or "").strip() or "(제목 없음)"
    subtitle = str(paper.get("subtitle") or "").strip()
    raw_author = str(paper.get("authors") or "").strip()
    author_list = split_authors(raw_author)
    author = ", ".join(author_list) if author_list else ""
    first_author = author_list[0] if author_list else ""
    if not author or author == "Unknown":
        author = "(저자 미상)"
    if not first_author or first_author == "Unknown":
        first_author = "(저자 미상)"

    raw_year = str(paper.get("year") or "").strip()
    year = raw_year if raw_year and raw_year != "Unknown" else "(연도 미상)"
    month = clean_month_value(paper.get("month")) or ""
    journal = str(paper.get("journal") or "").strip()
    publisher = str(paper.get("publisher") or "").strip()
    pages = str(paper.get("pages") or "").strip()   # v0.10.20: {전체페이지}

    # Normalized volume/issue
    norm = normalize_volume_issue(paper.get("volume"), paper.get("issue"), threshold=7)
    vol = norm["vol"]
    issue = norm["issue"]
    vol_short = norm["short"]
    vol_paren = norm["paren"]
    vol_korean = norm["korean"]
    markers = format_paper_markers(paper)

    # 한국어 표준 토큰 SSOT 단일화
    token_map = {
        "{제목}": title,
        "{부제}": subtitle,
        "{저자}": author,
        "{글쓴이}": author,
        "{대표저자}": first_author,
        "{제1저자}": first_author,
        "{연도}": year,
        "{월}": month,
        "{학술지}": journal,
        "{권}": vol,
        "{호}": issue,
        "{권호_단축}": vol_short,
        "{권호_괄호}": vol_paren,
        "{권호_국문}": vol_korean,
        "{발행처}": publisher,
        "{전체페이지}": pages,
        "{페이지}": pages,
        "{쪽}": pages,
        "{마커}": markers,
        "{커스텀마커}": markers
    }

    result = template
    for token, val in token_map.items():
        result = result.replace(token, val)

    # 비어있는 괄호 정리
    result = re.sub(r'\(\s*\)|\[\s*\]|\{\s*\}', '', result)
    result = re.sub(r' - \s*(?=$|[)\]])', '', result)
    result = re.sub(r'[ \t]+', ' ', result).strip(' ._-')

    return sanitize_filename(result)


def get_paper_stem_safe(paper: Dict[str, Any], template: Optional[str] = None, max_len: int = 75) -> str:
    """
    논문 데이터와 파일명 템플릿을 기반으로 지정된 최대 길이(max_len) 내에서
    {제목} 토큰을 지능적으로 우선 절삭(줄임표 '…' 부착)하여
    핵심 메타데이터(저자, 연도, 학술지, 권호 등)와 괄호가 온전히 보존된 안전한 스템을 생성합니다 (DOM-07).
    """
    if not template or not str(template).strip():
        template = "{저자} ({연도}) - {제목}"

    raw_title = str(paper.get("title") or paper.get("filename") or "").replace(".pdf", "").strip() or "제목없음"
    subtitle = str(paper.get("subtitle") or "").strip()
    raw_author = str(paper.get("authors") or "").strip()
    author_list = split_authors(raw_author)
    author = ", ".join(author_list) if author_list else ""
    first_author = author_list[0] if author_list else ""
    if not author or author == "Unknown":
        author = "(저자 미상)"
    if not first_author or first_author == "Unknown":
        first_author = "(저자 미상)"

    raw_year = str(paper.get("year") or "").strip()
    year = raw_year if raw_year and raw_year != "Unknown" else "(연도 미상)"
    month = clean_month_value(paper.get("month")) or ""
    journal = str(paper.get("journal") or paper.get("publication") or "").strip()
    publisher = str(paper.get("publisher") or "").strip()
    pages = str(paper.get("pages") or "").strip()   # v0.10.20: {전체페이지}

    norm = normalize_volume_issue(paper.get("volume"), paper.get("issue"), threshold=7)
    vol = norm["vol"]
    issue = norm["issue"]
    vol_short = norm["short"]
    vol_paren = norm["paren"]
    vol_korean = norm["korean"]
    markers = format_paper_markers(paper)

    token_map_non_title = {
        "{부제}": subtitle,
        "{저자}": author,
        "{글쓴이}": author,
        "{대표저자}": first_author,
        "{제1저자}": first_author,
        "{연도}": year,
        "{월}": month,
        "{학술지}": journal,
        "{권}": vol,
        "{호}": issue,
        "{권호_단축}": vol_short,
        "{권호_괄호}": vol_paren,
        "{권호_국문}": vol_korean,
        "{발행처}": publisher,
        "{전체페이지}": pages,
        "{페이지}": pages,
        "{쪽}": pages,
        "{마커}": markers,
        "{커스텀마커}": markers
    }

    # 1. {제목} 제외 나머지 메타데이터 토큰 먼저 치환
    skeletal = template
    for t, v in token_map_non_title.items():
        skeletal = skeletal.replace(t, v)

    # 비어있는 괄호 정리
    skeletal = re.sub(r'\(\s*\)|\[\s*\]|\{\s*\}', '', skeletal)

    def clean_stem_str(s: str) -> str:
        s = unicodedata.normalize("NFC", s)
        s = re.sub(r'[\r\n\t]+', ' ', s)
        s = re.sub(r'[\\/*?:"<>|\x00-\x1f\x7f]', '', s)
        s = re.sub(r'[ \t]+', ' ', s)
        return _guard_win_reserved_stem(s.strip(' ._-'))

    has_title_token = "{제목}" in skeletal

    if not has_title_token:
        final_str = clean_stem_str(skeletal)
        if len(final_str) > max_len:
            final_str = clean_stem_str(final_str[:max_len])
        return final_str or f"논문_{paper.get('id', 'item')}"

    # 2. 제목 전체를 넣었을 때 max_len 이하인지 검사
    full_str = skeletal.replace("{제목}", raw_title)
    full_str = re.sub(r' - \s*(?=$|[)\]])', '', full_str)
    full_str = clean_stem_str(full_str)

    if len(full_str) <= max_len:
        return full_str or f"논문_{paper.get('id', 'item')}"

    # 3. max_len 초과 시: 골격(제목 제외 나머지 부분)의 순수 길이 측정
    dummy_marker = "@@TITLE_DUMMY@@"
    dummy_str = skeletal.replace("{제목}", dummy_marker)
    dummy_str = clean_stem_str(dummy_str)
    other_len = len(dummy_str) - len(dummy_marker)

    avail_title_len = max_len - other_len - 1

    if avail_title_len >= 3:
        truncated_title = raw_title[:avail_title_len].strip(' ._-') + "…"
    elif avail_title_len > 0:
        truncated_title = raw_title[:avail_title_len].strip(' ._-')
    else:
        truncated_title = raw_title[:5].strip(' ._-') + "…" if len(raw_title) > 5 else raw_title

    smart_str = skeletal.replace("{제목}", truncated_title)
    smart_str = re.sub(r' - \s*(?=$|[)\]])', '', smart_str)
    smart_str = clean_stem_str(smart_str)

    if len(smart_str) > max_len:
        smart_str = clean_stem_str(smart_str[:max_len])

    return smart_str or f"논문_{paper.get('id', 'item')}"

