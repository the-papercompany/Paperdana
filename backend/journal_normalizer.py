"""
Paperdana Journal Volume/Issue Normalizer & Parser
Provides standardized parsing, continuous publication (통권) heuristics,
and structured citation formatting for academic journals.
"""

import functools
import re
from typing import Optional, Union, Dict, Any

_RE_VOL_PREFIX = re.compile(r'^(?:volume|vol|number|no|issue|iss|통권)\.?\s*', re.IGNORECASE)
_RE_JE_PREFIX = re.compile(r'^제\s*(?=\d)')
_RE_COMBINED_SEP = re.compile(r'[\/·~]')
_RE_HAS_DIGIT = re.compile(r'\d')
_RE_KO_UNITS = re.compile(r'[제권호집輯\s]')
_RE_MULTI_WS = re.compile(r'\s+')
_RE_JOURNAL_QUOTE = re.compile(r'^[『"\'\s]+|[』"\'\s]+$')


@functools.lru_cache(maxsize=4096)
def _clean_journal_number_str(s: str) -> str:
    s = _RE_VOL_PREFIX.sub('', s)
    s = _RE_JE_PREFIX.sub('', s)
    s = _RE_COMBINED_SEP.sub('-', s)
    if _RE_HAS_DIGIT.search(s):
        s = _RE_KO_UNITS.sub('', s).strip()
    else:
        s = _RE_MULTI_WS.sub(' ', s).strip()
    if s == "0":
        return ""
    return s


def clean_journal_number(val: Optional[Union[str, int]]) -> str:
    """
    Cleans raw volume or issue strings into standardized alphanumeric tokens.
    Strips prefixes like Vol., No., issue, 제, 통권 and Korean affix chars (권, 호, 집, 輯).
    
    Examples:
      - 'Vol. 15' -> '15'
      - '제3호' -> '3'
      - '44집' -> '44'
      - '통권 85호' -> '85'
      - 'Spring' -> 'Spring'
    """
    if val is None:
        return ""
    s = str(val).strip()
    if not s:
        return ""
    return _clean_journal_number_str(s)


def clean_month_value(val: Optional[Union[str, int]]) -> str:
    """
    Standardizes month values to a pure numeric string ('1' ~ '12') while preserving
    valid seasonal strings (e.g. 'Spring', 'Summer', 'Fall', 'Winter', '특집호').
    Strips Korean '월' units and converts English month names to numbers.
    
    Examples:
      - '1월' -> '1'
      - '12월' -> '12'
      - ' 06 ' -> '6'
      - 'Spring' -> 'Spring'
      - 'December' -> '12'
      - '6' -> '6'
    """
    if val is None:
        return ""
    s = str(val).strip()
    if not s or s.lower() == "unknown":
        return ""
        
    # Check Korean number with optional '월': e.g. "6", "6월", "제6월", "06"
    m = re.match(r'^(?:제)?\s*(\d+)\s*월?$', s)
    if m:
        n = int(m.group(1))
        return str(n) if 1 <= n <= 12 else ""
            
    # Check English month names
    month_map = {
        'jan': '1', 'feb': '2', 'mar': '3', 'apr': '4',
        'may': '5', 'jun': '6', 'jul': '7', 'aug': '8',
        'sep': '9', 'oct': '10', 'nov': '11', 'dec': '12'
    }
    s_alpha = re.sub(r'[^a-zA-Z]', '', s).lower()
    if s_alpha[:3] in month_map:
        return month_map[s_alpha[:3]]
        
    return s


# Standard threshold for continuous publication heuristic (DOM-08)
VOLUME_ISSUE_THRESHOLD: int = 7


def normalize_volume_issue(
    volume: Optional[Union[str, int]],
    issue: Optional[Union[str, int]],
    threshold: int = VOLUME_ISSUE_THRESHOLD
) -> Dict[str, Any]:
    """
    Analyzes raw volume and issue values and returns a structured dictionary.
    
    Applies the continuous publication heuristic:
    - If volume and issue have the exact same number and number >= threshold (default 7),
      it is classified as continuous numbering duplicated in both fields (e.g. 44집, 44호).
    - If number < threshold (e.g. 2권 2호), it is treated as genuine volume and issue.
    
    Returns:
      {
        "vol": str,             # Cleaned volume number (e.g. "15" or "" if continuous issue-only)
        "issue": str,           # Cleaned issue number (e.g. "3" or "" if volume-only)
        "is_continuous": bool,  # True if continuous publication (통권)
        "continuous_num": str,  # The continuous number (e.g. "44") or ""
        "short": str,           # Compact format: "15-3" or "44" or ""
        "paren": str,           # Academic/APA format: "15(3)" or "44" or ""
        "korean": str           # Korean standard text: "15권 3호" or "44호" or ""
      }
    """
    vol_raw_str = str(volume).strip() if volume is not None else ""
    iss_raw_str = str(issue).strip() if issue is not None else ""
    if not vol_raw_str and not iss_raw_str:
        return {
            "vol": "",
            "issue": "",
            "is_continuous": False,
            "continuous_num": "",
            "short": "",
            "paren": "",
            "korean": ""
        }
    if vol_raw_str and not iss_raw_str:
        m_combined = re.match(
            r'^(?:제|vol\.?|volume)?\s*(\d+)\s*(?:권|집|輯|,)\s*(?:제|no\.?|number|issue|통권)?\s*(\d+(?:[-/·~]\d+)?)\s*호?$',
            vol_raw_str,
            flags=re.IGNORECASE
        )
        if not m_combined:
            m_combined = re.match(
                r'^(?:vol\.?|volume)\s*(\d+)\s+(?:no\.?|number|issue)\s*(\d+(?:[-/·~]\d+)?)$',
                vol_raw_str,
                flags=re.IGNORECASE
            )
        if not m_combined:
            m_combined = re.match(
                r'^(?:제|vol\.?|volume)?\s*(\d+)\s*(?:권|집|輯)?\s*\(\s*(?:제|no\.?|issue)?\s*(\d+(?:[-/·~]\d+)?)\s*호?\s*\)$',
                vol_raw_str,
                flags=re.IGNORECASE
            )
        if m_combined:
            volume = m_combined.group(1)
            issue = m_combined.group(2)

    clean_vol = clean_journal_number(volume)
    clean_issue = clean_journal_number(issue)
    
    # Continuous Issue Heuristics:
    # 1. Vol. 1 No. 96: If volume is 1 and issue is >= threshold (e.g. 7) and < 1900, Vol. 1 is dummy; treat as continuous issue.
    if clean_vol == "1" and clean_issue.isdigit() and threshold <= int(clean_issue) < 1900:
        clean_vol = ""

    # 2. Vol. 96 No. 0 (clean_issue is now ""): If volume >= threshold and < 1900 and issue is empty, treat as continuous issue.
    # Also support combined continuous issue ranges like "44-45" when leading number >= threshold.
    if not clean_issue and clean_vol:
        m_range = re.match(r'^(\d+)-\d+$', clean_vol)
        lead_num = int(clean_vol) if clean_vol.isdigit() else (int(m_range.group(1)) if m_range else 0)
        if threshold <= lead_num < 1900:
            clean_issue = clean_vol
            clean_vol = ""

    is_continuous = False
    cont_num = ""
    short_repr = ""
    paren_repr = ""
    korean_repr = ""
    
    if clean_vol and clean_issue:
        if clean_vol == clean_issue:
            is_digit = clean_vol.isdigit()
            n = int(clean_vol) if is_digit else 0
            if is_digit and threshold <= n < 1900:
                # Continuous numbering duplicated in volume and issue (e.g. 44집 -> 44)
                is_continuous = True
                cont_num = clean_vol
                short_repr = clean_vol
                paren_repr = clean_vol
                korean_repr = f"{clean_vol}호"
            else:
                # Genuine matching volume and issue (e.g. 2권 2호 -> 2-2)
                is_continuous = False
                short_repr = f"{clean_vol}-{clean_issue}"
                paren_repr = f"{clean_vol}({clean_issue})"
                korean_repr = f"{clean_vol}권 {clean_issue}호"
        else:
            is_continuous = False
            short_repr = f"{clean_vol}-{clean_issue}"
            paren_repr = f"{clean_vol}({clean_issue})"
            korean_repr = f"{clean_vol}권 {clean_issue}호"
            
    elif clean_vol:
        short_repr = clean_vol
        paren_repr = clean_vol
        korean_repr = f"{clean_vol}권"
            
    elif clean_issue:
        is_continuous = True
        cont_num = clean_issue
        short_repr = clean_issue
        paren_repr = clean_issue
        korean_repr = f"{clean_issue}호"
        
    return {
        "vol": clean_vol,
        "issue": clean_issue,
        "is_continuous": is_continuous,
        "continuous_num": cont_num,
        "short": short_repr,
        "paren": paren_repr,
        "korean": korean_repr
    }


@functools.lru_cache(maxsize=4096)
def _format_journal_cite_cached(
    journal: str,
    volume: str,
    issue: str,
    style: str,
    threshold: int,
) -> str:
    j_clean = _RE_JOURNAL_QUOTE.sub('', journal).strip()
    norm = normalize_volume_issue(volume, issue, threshold=threshold)
    num_part = norm.get(style) or norm.get("short") or ""
    if not j_clean:
        return num_part
    if not num_part:
        return j_clean
    return f"{j_clean} {num_part}"


def format_journal_cite(
    journal: Optional[str],
    volume: Optional[Union[str, int]],
    issue: Optional[Union[str, int]],
    style: str = "short",
    threshold: int = VOLUME_ISSUE_THRESHOLD
) -> str:
    """
    Formats the journal name and volume/issue into a standardized display string.
    
    Styles:
      - 'short' : "행정연구 15-3" or "인문논총 44"
      - 'paren' : "행정연구 15(3)" or "인문논총 44"
      - 'korean': "행정연구 15권 3호" or "인문논총 44호"
    """
    return _format_journal_cite_cached(
        (journal or "").strip(),
        str(volume).strip() if volume is not None else "",
        str(issue).strip() if issue is not None else "",
        style,
        threshold,
    )


def compute_journal_issue(
    journal: Optional[str],
    volume: Optional[Union[str, int]],
    issue: Optional[Union[str, int]],
    threshold: int = VOLUME_ISSUE_THRESHOLD
) -> str:
    """
    Computes a comprehensive, multi-token normalized string for SQLite full-text and LIKE search indexing.
    
    Examples:
      - journal='행정연구', vol='15', issue='3' ->
        '행정연구 15-3 행정연구 15(3) 행정연구 15권 3호 행정연구 15 3 행정연구 15권 행정연구 3호 행정연구 15 행정연구 3'
      - journal='인문논총', vol='44', issue='44' (or '44집') ->
        '인문논총 44 인문논총 44호 인문논총 44집 인문논총 통권 44호'
    """
    j_raw = (journal or "").strip()
    if not j_raw:
        return ""
    j = re.sub(r'^[『"\'\s]+|[』"\'\s]+$', '', j_raw).strip()
    if not j:
        return ""
        
    norm = normalize_volume_issue(volume, issue, threshold=threshold)
    v = norm["vol"]
    i = norm["issue"]
    
    parts = []
    
    if norm["is_continuous"] and norm["continuous_num"]:
        c = norm["continuous_num"]
        parts.append(f"{j} {c}")
    elif v and i:
        parts.append(f"{j} {v}-{i}")
        parts.append(f"{j} {v}({i})")
        parts.append(f"{j} {v} {i}")
        parts.append(f"{j} {v}")
        parts.append(f"{j} {i}")
    elif v and not i:
        parts.append(f"{j} {v}")
    elif i and not v:
        parts.append(f"{j} {i}")
    else:
        parts.append(j)
        
    seen = set()
    unique_parts = []
    for p in parts:
        cleaned = " ".join(p.split())
        if cleaned and cleaned not in seen:
            seen.add(cleaned)
            unique_parts.append(cleaned)
            
    return " ".join(unique_parts)


def has_embedded_issue(journal: Optional[Union[str, int]]) -> bool:
    """
    Checks if a journal string has volume, issue, book, or number indicators embedded at the end.

    Examples of embedded issues (returns True):
      - '역사와 현실 44호', '역사와 현실 제44호', '역사와 현실 44'
      - '한국사연구 150집', '대동문화연구 제80집'
      - '역사비평 통권 136호'
      - '진단학보 110'
      - '동방학지 (78)'
      - 'Journal of Asian Studies Vol. 45 No. 2', 'Journal of History No. 12'
      - 'Historical Research 50(3)'

    Legitimate journal titles without embedded issue (returns False):
      - '한국사연구', '역사와 현실'
      - '21세기 한국사학', '18세기 연구'
      - None, ''
    """
    if not journal:
        return False
    s = str(journal).strip()
    if not s or s.lower() == "unknown":
        return False

    # 1. Western Vol X No Y, Vol X, No Y, Issue Y
    if re.search(r'(?:[\s,]+)(?:vol\.?|volume)\s*\d+(?:\s*(?:no\.?|number|issue)\s*(?:\d+(?:[-/·~]\d+)?))?\s*$', s, re.I):
        return True
    if re.search(r'(?:[\s,]+)(?:no\.?|number|issue)\s*(?:\d+(?:[-/·~]\d+)?)\s*$', s, re.I):
        return True

    # 2. Vol(Issue) like 50(3)
    if re.search(r'(?:[\s,]+)\d+\s*\(\s*(?:\d+(?:[-/·~]\d+)?)\s*\)\s*$', s):
        return True

    # 3. Korean Vol + Issue: 15권 3호, 15집 3호, 제15집 제3호
    if re.search(r'(?:[\s,]+)(?:제\s*)?\d+\s*(?:권|집|輯)\s*(?:제\s*)?(?:\d+(?:[-/·~]\d+)?)\s*호?\s*$', s):
        return True

    # 4. Korean 통권: 통권 136호
    if re.search(r'(?:[\s,]+)통권\s*(?:\d+(?:[-/·~]\d+)?)\s*호?\s*$', s):
        return True

    # 5. Korean single unit: 44호, 제44호, 150집, 15권
    if re.search(r'(?:[\s,]+)(?:제\s*)?(?:\d+(?:[-/·~]\d+)?)\s*(?:권|집|輯|호)\s*$', s):
        return True

    # 6. Parenthesized number at end: (44), (44호), (제44호)
    if re.search(r'\s*\(\s*(?:제\s*)?(?:\d+(?:[-/·~]\d+)?)\s*(?:호|집|권)?\s*\)\s*$', s):
        return True

    # 7. Trailing pure number: "역사와 현실 44", "진단학보 110"
    m = re.search(r'(?:[\s,]+)(\d{1,4})\s*$', s)
    if m:
        base = s[:m.start()].strip(' ,')
        if len(base) >= 2:
            return True

    return False


def is_num_in_journal_sqlite(val: Any) -> int:
    """SQLite UDF adapter returning 1 if true, 0 if false."""
    return 1 if has_embedded_issue(val) else 0

