import logging
"""
Paperdana Smart Academic Metadata Extractor
Comprehensive rewrite featuring:
  - Pass 0: Structured filename bibliographic parser (Comma-separated, brackets, year-anchor)
  - Pass 1: Fast signature hashing & Cover Sheet (DBpia/RISS banner) detector
  - Pass 2: Header/Footer band separation & One-shot bibliographic parsing
  - Pass 3: Column layout detection & Top-meta block slicing
  - Pass 4: Multi-line title synthesis, Subtitle separation, Author/Affiliation decoupling
  - Pass 5: Unified normalization via journal_normalizer
"""

import os
import re
import uuid
import hashlib
from pathlib import Path
from typing import Dict, Any, Tuple, List, Optional
import pymupdf as fitz
from PIL import Image
from backend.config import to_relative_posix
from backend.journal_normalizer import normalize_volume_issue, clean_month_value
from backend.language_normalizer import normalize_language

logger = logging.getLogger("paperdana.metadata_extractor")


BLACKLIST_AUTHORS = {
    'admin', 'user', 'pc1', 'pc2', 'writer', 'tester', 'administrator',
    'nurimedia', 'nurimedia contents team', '논 문', 'unknown', 'root',
    'guest', 'author', '작성자', '편집부', '학회', 'users', 'master',
    '한국학술정보', 'dbpia', 'riss', 'kiss', '교신저자', '책임저자'
}

BLACKLIST_TITLE_SUBSTRINGS = {
    '.hwp', 'dbpia', 'untitled', 'microsoft', '<b0ed', '<3030',
    'scan', 'document', '페이지', '본문.hwp', '목 차', '차 례',
    'all rights reserved', 'downloaded from', 'terms and conditions'
}

COVER_PAGE_SIGNATURES = [
    r'dbpia',
    r'한국학술정보',
    r'riss\.kr',
    r'kiss\.kstudy',
    r'science\s*direct',
    r'researchgate',
    r'downloaded\s+from',
    r'all\s+rights\s+reserved',
    r'terms\s+(?:and|&)\s+conditions',
    r'이\s+논문은\s+(?:dbpia|riss|kiss)'
]


# ==============================================================================
# Helper Validators & Sanitizers
# ==============================================================================

def is_valid_author(author: Optional[str]) -> bool:
    if not author:
        return False
    clean = author.strip()
    if len(clean) < 2 or len(clean) > 30:
        return False
    # Strict defense: Genuine author names MUST NOT contain numbers
    if re.search(r'\d', clean):
        return False
    # Reject table of contents, roman numerals, headings
    if re.search(r'[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩⅰⅱⅲⅳⅴⅵⅶⅷⅸⅹ]', clean):
        return False
    if re.search(r'(?:pp?\.?|vol\.?|no\.?|\b제?\s*[0-9일이삼사오육칠팔구십\s]*[장절편호집])', clean, re.IGNORECASE):
        return False
    if re.search(r'[장절편호집]$', clean) and any(w in clean for w in ['제', '장', '절', '편']):
        return False
    if re.search(r'(머리말|서\s*론|본\s*론|결\s*론|들어가며|나오며|맺음말|목\s*차|차\s*례|초\s*록|일러두기|발간사|개\s*요)', clean):
        return False
    # Reject affiliations, departments, academic roles
    if re.search(r'(대학교?|대학원|연구원|연구소|학회|학부|학과|편집부|교수|박사|석사|과정)', clean):
        return False
    # Reject sentence structures
    if re.search(r'[\?!]$|다\s*$|하며|하고|위하여|통하여|살펴본|바탕으로', clean):
        return False
    # Allowed character classes only: Korean, Hanja (CJK), English, spaces, parentheses, hyphens, periods, commas
    if not re.match(r'^[가-힣A-Za-z⺀-⿕㐀-䶿一-鿌豈-﫿\s\(\)\.,-]+$', clean):
        return False
    # Must contain at least one Korean, Hanja, or English character
    if not re.search(r'[가-힣A-Za-z一-鿌]', clean):
        return False
    low = clean.lower()
    if low in BLACKLIST_AUTHORS or re.search(r'^(admin|user|pc\d+|writer|tester|guest|root)', low):
        return False
    return True


def is_valid_title(title: Optional[str]) -> bool:
    if not title or len(title.strip()) < 3:
        return False
    low = title.lower().strip()
    if any(bad in low for bad in BLACKLIST_TITLE_SUBSTRINGS):
        return False
    if re.search(r'^<[0-9a-f]{8,}>$', low):  # Hex string like <B0EDB4...>
        return False
    return True


# ==============================================================================
# Pass 0: Filename Bibliographic Parser & Title/Subtitle Utility
# ==============================================================================

_SUBTITLE_DASH_EDGES = " \t-\u2013\u2014\u2015:：;,.·•|/\\*†‡"


def sanitize_subtitle(sub: Optional[str]) -> str:
    """
    Strips dash/colon/whitespace decorations from edges while preserving quotation
    marks and corner brackets that enclose words (e.g. '‘초고’의 기록과 관련하여').
    If the ENTIRE subtitle is enclosed in matched quotes/brackets, unwraps the outer pair.
    Rejects subtitles that contain no letter or digit (e.g. a lone ’ or '- -').
    """
    if not sub:
        return ""
    cleaned = re.sub(r'\s+', ' ', str(sub)).strip(_SUBTITLE_DASH_EDGES)

    # Unwrap only when the entire subtitle is enclosed in quotes/brackets
    quote_pairs = [
        ('"', '"'), (''', '''), ('‘', '’'), ('“', '”'),
        ('「', '」'), ('『', '』'), ('《', '》'), ('〈', '〉'),
        ('(', ')'), ('[', ']'), ('{', '}')
    ]
    for opener, closer in quote_pairs:
        if cleaned.startswith(opener) and cleaned.endswith(closer) and len(cleaned) >= 2:
            inner = cleaned[len(opener):-len(closer)].strip()
            # Preserve if the opener is part of an inner word pair like ‘A’ and ‘B’
            if opener not in inner:
                cleaned = inner
                break

    if not re.search(r'[0-9A-Za-z\u00C0-\u024F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7A3]', cleaned):
        return ""
    if len(cleaned) < 2:
        return ""
    return cleaned


def parse_title_and_subtitle(raw_title: str) -> Tuple[str, str]:
    """
    Separates main title and subtitle from a title string.
    e.g. "조선 후기 서지학의 전개 - 목판본과 활자본을 중심으로 -"
    -> ("조선 후기 서지학의 전개", "목판본과 활자본을 중심으로")
    """
    if not raw_title:
        return "", ""

    title = raw_title.strip()
    subtitle = ""

    # Subtitle delimiters: : 부제, - 부제 -, ― 부제 ―, - 부제
    sub_patterns = [
        # Colon delimiter: "메인제목: 부제"
        re.compile(r'[\s]*[:：]\s*(.*?)$'),
        # Dash/Hyphen delimiter: "메인제목 - 부제 -" or "메인제목 - 부제"
        re.compile(r'[\s]+[-–—―]{1,2}\s*(.*?)(?:\s*[-–—―]{1,2})?$'),
    ]

    for pat in sub_patterns:
        m = pat.search(title)
        if m:
            cand_sub = sanitize_subtitle(m.group(1))
            cand_main = title[:m.start()].strip()
            if len(cand_main) >= 2 and cand_sub:
                title = cand_main
                subtitle = cand_sub
                break

    return title, subtitle


def parse_filename_biblio(filename: str) -> Dict[str, str]:
    """
    Extracts structured bibliographic metadata from carefully named PDF files.
    Supports:
      1. Comma-separated academic format:
         "저자, 연도, 제목, 학술지명, 권호, 발행처.pdf"
      2. Corner brackets:
         "저자 (연도) 「제목」 『학술지』.pdf"
      3. Year anchor format:
         "[2024] 저자 - 제목.pdf" or "저자_2024_제목.pdf"
    """
    stem = Path(filename).stem.strip()
    result = {
        "title": "",
        "subtitle": "",
        "authors": "",
        "year": "",
        "journal": "",
        "volume": "",
        "issue": "",
        "publisher": ""
    }

    # 1. Check for Korean Corner Brackets 「제목」 and 『학술지』
    m_title_bracket = re.search(r'「(.*?)」', stem)
    m_journal_bracket = re.search(r'『(.*?)』', stem)
    if m_title_bracket:
        result["title"] = m_title_bracket.group(1).strip()
    if m_journal_bracket:
        result["journal"] = m_journal_bracket.group(1).strip()

    # 2. Comma-Separated Standard Pattern (User specified academic format)
    # e.g., "홍길동, 2024, 조선 후기 서지학의 전개, 인문서지연구, 5호, 한국서지학회"
    if ',' in stem:
        tokens = [t.strip() for t in stem.split(',') if t.strip()]
        # Check if 2nd token is a 4-digit year (classic Korean academic file naming)
        if len(tokens) >= 3 and re.match(r'^(19\d{2}|20\d{2})$', tokens[1]):
            result["authors"] = tokens[0]
            result["year"] = tokens[1]
            if not result["title"]:
                result["title"] = tokens[2]

            # 4th token: Journal
            if len(tokens) >= 4 and not result["journal"]:
                result["journal"] = tokens[3]

            # 5th token: Volume / Issue
            if len(tokens) >= 5:
                v_text = tokens[4]
                norm_v = normalize_volume_issue("", v_text) if not re.search(r'[권집]', v_text) else normalize_volume_issue(v_text, "")
                result["volume"] = norm_v["vol"]
                result["issue"] = norm_v["issue"]

            # 6th token: Publisher
            if len(tokens) >= 6:
                result["publisher"] = tokens[5]

            # Post-process title/subtitle before return
            if result["title"]:
                m_t, s_t = parse_title_and_subtitle(result["title"])
                result["title"] = m_t
                if not result["subtitle"] and s_t:
                    result["subtitle"] = s_t

            return result

        # Alternate: "연도, 저자, 제목..."
        if len(tokens) >= 3 and re.match(r'^(19\d{2}|20\d{2})$', tokens[0]):
            result["year"] = tokens[0]
            result["authors"] = tokens[1]
            if not result["title"]:
                result["title"] = tokens[2]
            if len(tokens) >= 4 and not result["journal"]:
                result["journal"] = tokens[3]
            return result

    # 3. Year Anchor & Delimiter Search (e.g. "[2023] 홍길동 - 제목" or "홍길동_2023_제목")
    year_match = re.search(r'(?:\[|\(|\b)(19\d{2}|20\d{2})(?:\.\d{1,2})?(?:\]|\)|\b)', stem)
    if year_match and not result["year"]:
        found_year = year_match.group(1)
        result["year"] = found_year
        
        # Split string around year
        start, end = year_match.span()
        before = stem[:start].strip(" _-[]()")
        after = stem[end:].strip(" _-[]()")

        # If author is before year (e.g. "홍길동 (2024) 논문제목")
        if before and is_valid_author(before) and not result["authors"]:
            result["authors"] = before
        elif after and " - " in after:
            # e.g. "[2024] 홍길동 - 논문제목"
            subparts = after.split(" - ", 1)
            if is_valid_author(subparts[0].strip()) and not result["authors"]:
                result["authors"] = subparts[0].strip()
                if not result["title"]:
                    result["title"] = subparts[1].strip()

        # If title not found yet, use after part
        if not result["title"] and after:
            # Clean trailing brackets like 『학술지』
            clean_after = re.sub(r'『.*?』|「.*?」', '', after).strip(" _-")
            if clean_after:
                result["title"] = clean_after

    # Post-process title/subtitle
    if result["title"]:
        m_t, s_t = parse_title_and_subtitle(result["title"])
        result["title"] = m_t
        if not result["subtitle"] and s_t:
            result["subtitle"] = s_t

    return result


# ==============================================================================
# Pass 1: Fast Hashing & Cover Page Detection
# ==============================================================================

def compute_fast_file_hash(file_path: Path) -> str:
    """
    Computes a fast deterministic SHA256 signature using file size + head 64KB + tail 64KB.
    Avoids reading the entire multi-megabyte PDF on every scan, preventing disk I/O bottlenecks.
    """
    hasher = hashlib.sha256()
    size = file_path.stat().st_size
    hasher.update(str(size).encode('utf-8'))

    with open(file_path, 'rb') as f:
        # Read first 65536 bytes
        head = f.read(65536)
        hasher.update(head)

        # If file is larger than 128KB, read the last 65536 bytes (contains PDF trailer & xref)
        if size > 131072:
            f.seek(size - 65536)
            tail = f.read(65536)
            hasher.update(tail)

    return hasher.hexdigest()[:32]


def detect_cover_sheet(doc: fitz.Document) -> int:
    """
    Deprecated cover sheet detection. Always returns 0 (first page).
    Cover sheet bypass heuristic was removed per user request so legitimate
    first-page covers with platform logos (e.g. DBpia) are never skipped.
    """
    return 0


# ==============================================================================
# Pass 2: Header / Footer Band Slicing & One-Shot Bibliographic Parsing
# ==============================================================================

# ==============================================================================
# Pass 2.5: Back-Matter Slicing (Last 3 Pages for Abstract & Pages Range)
# ==============================================================================

def extract_back_matter_biblio(doc: fitz.Document) -> Dict[str, str]:
    """
    Pass 2.5: Scans the last 3 pages of the document to extract:
    - Entire paper page range (e.g. 'pp. 123-158' or '123~158')
    - English / Original Title in back-matter Abstract
    - Back-matter DOI if missed in front
    """
    res = {"pages": "", "original_title": "", "doi": ""}
    page_count = len(doc)
    if page_count < 3:
        return res

    # Scan up to last 3 pages in reverse order (e.g. N-3, N-2, N-1)
    # But excluding the front cover / target page
    start_idx = max(2, page_count - 3)
    back_texts = []
    for idx in range(start_idx, page_count):
        try:
            p_txt = doc[idx].get_text()
            if p_txt:
                back_texts.append(p_txt)
        except Exception:
            pass

    if not back_texts:
        return res

    combined_back = "\n".join(back_texts)

    # 1. Page range extraction: pp. 123-158, pp.123~158, 123-158쪽
    pm = re.search(r'(?:pp?\.?|페이지|쪽)?\s*(\d{1,4})\s*[-–—~∼]\s*(\d{1,4})\s*(?:pp?\.?|페이지|쪽)?', combined_back, re.IGNORECASE)
    if pm:
        p_start, p_end = int(pm.group(1)), int(pm.group(2))
        # Valid page range check (start < end and plausible span <= 200 pages)
        if 0 < p_start < p_end and (p_end - p_start) <= 200:
            res["pages"] = f"{p_start}-{p_end}"

    # 2. DOI extraction in back matter if found
    if not res["doi"]:
        dm = re.search(r'\b10\.\d{4,9}/[-._;()/:A-Za-z0-9]+', combined_back)
        if dm:
            res["doi"] = dm.group(0).rstrip('.,;')

    return res


def extract_header_footer_biblio(page: fitz.Page) -> Dict[str, Any]:
    """
    Slices the top 9% and bottom 9% of the page to extract one-shot journal header metadata.
    This prevents society/banner texts from contaminating paper titles and avoids
    picking up random years or numbers from the introduction body.
    """
    h = page.rect.height
    header_threshold = h * 0.09
    footer_threshold = h * 0.91

    blocks = page.get_text("blocks")
    header_texts = []
    footer_texts = []

    for b in blocks:
        # b = (x0, y0, x1, y1, text, block_no, block_type)
        if len(b) >= 5 and b[6] == 0:  # text block
            y0, y1, text = b[1], b[3], b[4].strip()
            if not text:
                continue
            if y1 <= header_threshold:
                header_texts.append(text)
            elif y0 >= footer_threshold:
                footer_texts.append(text)

    combined_band = " ".join(header_texts + footer_texts)
    biblio = {
        "journal": "",
        "volume": "",
        "issue": "",
        "pages": "",
        "year": "",
        "month": "",
        "doi": "",
        "header_band_text": combined_band
    }

    if not combined_band:
        return biblio

    # 1. DOI in band
    doi_match = re.search(r'\b10\.\d{4,9}/[-._;()/:A-Za-z0-9]+', combined_band)
    if doi_match:
        biblio["doi"] = doi_match.group(0).rstrip('.,;')

    # 2. Journal Name from Header Band
    # e.g., "역사와 현실 제44호 (2024. 6)", "한국정보기술학회논문지 Vol. 22, No. 6", "Journal of Korean Studies"
    jm = re.search(r'([가-힣\w][가-힣\w \t]{1,24}(?:학회지|논문지|연구|학보|논총|리뷰|Review)|Journal of [A-Za-z0-9 \t,&\-]{2,50})', combined_band)
    if jm:
        cand_j = jm.group(1).strip()
        if len(cand_j) >= 3 and not re.search(r'^(목차|차례|페이지|논문|본문)', cand_j):
            biblio["journal"] = cand_j

    # 3. Pages in Band (e.g. pp. 101-135 or 101~135)
    pm = re.search(r'(?:pp?\.?|페이지|쪽)\s*(\d+\s*[-~–]\s*\d+)|\b(\d+\s*[-~–]\s*\d+)\s*(?:쪽|p\b)', combined_band, re.IGNORECASE)
    band_for_vol = combined_band
    if pm:
        raw_p = (pm.group(1) or pm.group(2) or "").strip()
        biblio["pages"] = re.sub(r'\s*[-~–]\s*', '-', raw_p)
        # Strip page range from vol/issue search to avoid confusing page numbers with vol-issue
        band_for_vol = re.sub(r'(?:pp?\.?|페이지|쪽)\s*\d+\s*[-~–]\s*\d+|\b\d+\s*[-~–]\s*\d+\s*(?:쪽|p\b)', '', band_for_vol, flags=re.IGNORECASE)

    # 4. Volume and Issue in Band
    vol_cand = ""
    issue_cand = ""

    # 4-a. Distinct Korean units: 제58권, 제3호, 58권, 3호, Vol. 22, No. 6
    vm = re.search(r'(?:제\s*(\d+)\s*권|\b(\d+)\s*권|Vol(?:ume)?\.?\s*(\d+))', band_for_vol, re.IGNORECASE)
    if vm:
        vol_cand = vm.group(1) or vm.group(2) or vm.group(3) or ""

    im = re.search(r'(?:제\s*(\d+)\s*호|\b(\d+)\s*호|No\.?\s*(\d+)|제\s*(\d+)\s*집|\b(\d+)\s*집)', band_for_vol, re.IGNORECASE)
    if im:
        issue_cand = im.group(1) or im.group(2) or im.group(3) or im.group(4) or im.group(5) or ""

    # 4-b. Combined notation: 22(6) or 22-6
    if not vol_cand and not issue_cand:
        comb_m = re.search(r'\b(\d{1,3})\s*[\(\-]\s*(\d{1,3})\s*\)?', band_for_vol)
        if comb_m:
            vol_cand = comb_m.group(1)
            issue_cand = comb_m.group(2)

    norm_v = normalize_volume_issue(vol_cand, issue_cand)
    biblio["volume"] = norm_v["vol"]
    biblio["issue"] = norm_v["issue"]

    # 5. Year and Month in Band
    # Check combined (2024.9) or (2024. 9) or 2024년 9월
    ymm = re.search(r'\(?(19\d{2}|20\d{2})[\.\s]+(\d{1,2}|Spring|Summer|Fall|Winter|특집호)(?:\s*월)?\)?', combined_band, re.IGNORECASE)
    if ymm:
        biblio["year"] = ymm.group(1)
        biblio["month"] = clean_month_value(ymm.group(2))
    else:
        ym = re.search(r'\b(19\d{2}|20\d{2})\b', combined_band)
        if ym:
            biblio["year"] = ym.group(1)
        mm = re.search(r'\b([1-9]|1[0-2])\s*월\b', combined_band)
        if mm:
            biblio["month"] = clean_month_value(mm.group(1))

    return biblio


# ==============================================================================
# Pass 3: Column Layout Slicing & Top-Meta Area Isolation
# ==============================================================================

def slice_top_metadata_spans(page: fitz.Page, header_h: float, footer_h: float) -> Tuple[List[Dict[str, Any]], float]:
    """
    Separates the single-column title/abstract area from the multi-column body.
    In almost all academic layouts, the Title, Subtitle, Author, Affiliation, and Abstract
    occupy the full page width, before the text splits into 2-columns (Introduction / 서론).
    """
    text_dict = page.get_text("dict")
    spans = []

    # Collect all text spans in body area (between header and footer bands)
    for b in text_dict.get("blocks", []):
        if "lines" in b:
            for l in b["lines"]:
                for s in l["spans"]:
                    t = s["text"].strip()
                    bbox = s["bbox"]
                    # Exclude header and footer bands
                    if len(t) > 0 and header_h < bbox[1] < footer_h:
                        spans.append({
                            "text": t,
                            "size": s["size"],
                            "bbox": bbox,
                            "x0": bbox[0],
                            "y0": bbox[1],
                            "x1": bbox[2],
                            "y1": bbox[3],
                            "font": s["font"]
                        })

    if not spans:
        return [], 0.0

    # Find the Y-boundary where 2-column layout begins
    # (where blocks appear both in left-half x < W*0.48 and right-half x > W*0.52 simultaneously)
    spans.sort(key=lambda s: s["y0"])
    
    # Check for introduction heading keywords which reliably mark the end of the metadata block
    intro_regex = re.compile(r'^(?:(?:1[\.\s]+|I[\.\s]+)?(?:머리말|들어가며|서\s*론|서론|차\s*례|목\s*차|Introduction|INTRODUCTION))\b')
    cutoff_y = page.rect.height * 0.75  # default max search height

    for s in spans:
        if intro_regex.search(s["text"]):
            cutoff_y = min(cutoff_y, s["y0"] - 5)
            break

    # Restrict metadata spans to those above the cutoff
    meta_spans = [s for s in spans if s["y1"] <= cutoff_y]
    return meta_spans, cutoff_y


# ==============================================================================
# Pass 4: Author / Affiliation Decoupling
# ==============================================================================

def clean_author_tokens(raw_author_str: str) -> str:
    """
    Cleans raw author candidate text:
      - Removes footnote numbers (*, †, 1, 2)
      - Strips affiliations (대학교, 연구원, etc.) and email addresses
      - Preserves Hanja (홍길동(洪吉童)) and English notations (Hong, Gil-Dong)
    """
    if not raw_author_str:
        return ""

    text = raw_author_str

    # Remove email addresses
    text = re.sub(r'[\w\.-]+@[\w\.-]+\.\w+', '', text)

    # Remove affiliations in parentheses or direct words: (연세대학교), 서울대학교 컴퓨터공학부
    text = re.sub(r'\([가-힣\w\s]*(?:대학교?|대학원|연구원|연구소|학부|학과|센터|교수|박사|석사|과정)[^\)]*\)', '', text)
    text = re.sub(r'(?:(?:사단법인|재단법인)\s*)?(?:한국|대한|[가-힣]{1,18})(?:대학교?|대학원|연구원|연구소|학회|학부|학과|센터)\b', '', text)
    text = re.sub(r'(?<=\s)(?:명예|정|부|조|객원|겸임)?교수\b|(?<=\s)(?:박사|석사)(?:과정|학위|수료)?\b', '', text)

    # Strip chapter, section, and part markers before numbers are removed
    text = re.sub(r'(?:제\s*[0-9일이삼사오육칠팔구십\s]*[장절편호집편권]|\b[0-9일이삼사오육칠팔구십]+\s*[장절편호집편권])', '', text)

    # Remove footnote markers, numbers and punctuation symbols
    text = re.sub(r'[\*†‡§#%&!?^~`_\|]+', '', text)
    text = re.sub(r'\(?\d+\)?', '', text)
    text = re.sub(r'\d+', '', text)

    # Strip roman numerals and section headings
    text = re.sub(r'[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩⅰⅱⅲⅳⅴⅵⅶⅷⅸⅹ]', '', text)
    text = re.sub(r'(?:머리말|서\s*론|본\s*론|결\s*론|들어가며|나오며|맺음말|목\s*차|차\s*례|초\s*록|일러두기|발간사|개\s*요)', '', text)

    # Normalize internal spaces in Korean names like '홍 길 동' -> '홍길동'
    text = re.sub(r'\b([가-힣])\s+([가-힣])\s+([가-힣])\b', r'\1\2\3', text)
    text = re.sub(r'\b([가-힣])\s+([가-힣])\b', r'\1\2', text)

    # Split into author tokens
    tokens = [t.strip() for t in re.split(r'[,;·•/]', text) if len(t.strip()) >= 2]
    valid_tokens = []
    for t in tokens:
        clean_t = re.sub(r'\s+', ' ', t).strip(' \t\r\n,.;:·•/"\'[]{}<>-–—')

        if is_valid_author(clean_t):
            valid_tokens.append(clean_t)

    return ", ".join(valid_tokens[:6]) if valid_tokens else ""


def extract_metadata_from_layout(page: fitz.Page) -> Dict[str, Any]:
    """
    Advanced typography and layout hierarchy analysis on page.
    Multi-line title synthesis, subtitle decoupling, and author detection.
    """
    h = page.rect.height
    header_threshold = h * 0.09
    footer_threshold = h * 0.91

    meta_spans, cutoff_y = slice_top_metadata_spans(page, header_threshold, footer_threshold)
    if not meta_spans:
        return {"title": "", "subtitle": "", "authors": ""}

    # 1. Identify Title Font Size: Maximum font size in the metadata block
    # Exclude obvious headers/labels
    non_label_spans = [
        s for s in meta_spans
        if not re.search(r'^(제?\d+집|차\s*례|목\s*차|머리말|pp\.|doi|http|국문초록|초\s*록)', s["text"], re.IGNORECASE)
    ]
    if not non_label_spans:
        return {"title": "", "subtitle": "", "authors": ""}

    max_font_size = max(s["size"] for s in non_label_spans)

    # Title lines: Spans within 1.6pt of maximum font size
    title_spans = [
        s for s in non_label_spans
        if s["size"] >= (max_font_size - 1.6)
    ]
    title_spans.sort(key=lambda s: (round(s["y0"], 1), s["x0"]))

    # Group into lines
    raw_title_lines = []
    for s in title_spans:
        txt = s["text"].strip()
        if txt and not any(txt == existing for existing in raw_title_lines):
            raw_title_lines.append(txt)

    combined_raw_title = " ".join(raw_title_lines).strip()
    # Strip footnote markings at the end of the title
    combined_raw_title = re.sub(r'[\*†\d\)]+$', '', combined_raw_title).strip()

    # Separate title and subtitle
    parsed_title, parsed_subtitle = parse_title_and_subtitle(combined_raw_title)

    # 2. Check for Subtitle Line right below Title (if not already extracted)
    # Often formatted with slightly smaller font (max_font_size - 2.5 ~ 4.5pt) or enclosed in - ... -
    subtitle_candidates = []
    if not parsed_subtitle and title_spans:
        max_title_bottom = max(s["y1"] for s in title_spans)
        subtitle_candidates = [
            s for s in non_label_spans
            if max_title_bottom < s["y0"] < (max_title_bottom + 45)
            and (max_font_size - 5.0) <= s["size"] < (max_font_size - 1.6)
            and re.search(r'[-–—―:：]|(?:연구|고찰|중심으로|분석)', s["text"])
        ]
        if subtitle_candidates:
            subtitle_candidates.sort(key=lambda s: s["x0"])
            parsed_subtitle = sanitize_subtitle(" ".join(s["text"] for s in subtitle_candidates))
            if not parsed_subtitle:
                subtitle_candidates = []

    # 3. Extract Author Spans
    # Authors are located directly below the title/subtitle block, before the abstract
    author_candidate_text = ""
    if title_spans:
        title_block_bottom = max(s["y1"] for s in title_spans)
        if parsed_subtitle and subtitle_candidates:
            title_block_bottom = max(title_block_bottom, max(s["y1"] for s in subtitle_candidates))

        # Search window: title bottom to +150pt
        # Stop collecting immediately if a section header, roman numeral, or abstract block is encountered
        candidate_spans = [
            s for s in non_label_spans
            if title_block_bottom < s["y0"] < (title_block_bottom + 150)
            and s["size"] < (max_font_size - 1.2)
        ]
        candidate_spans.sort(key=lambda s: (round(s["y0"], 1), s["x0"]))

        author_spans = []
        for s in candidate_spans:
            stxt = s["text"].strip()
            # Hard stop boundary: Section headings, Roman numerals, TOC, Abstract markers
            if re.search(r'(차\s*례|목\s*차|초\s*록|국문초록|Abstract|【초록】|머리말|서\s*론|들어가며|개\s*요)', stxt, re.IGNORECASE):
                break
            if re.search(r'^[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩⅰⅱⅲⅳⅴⅵⅶⅷⅸⅹI1]\s*[\.·\s]', stxt):
                break
            author_spans.append(s)

        raw_author_lines = [s["text"] for s in author_spans]
        author_candidate_text = clean_author_tokens(" ".join(raw_author_lines))

    return {
        "title": parsed_title,
        "subtitle": parsed_subtitle,
        "authors": author_candidate_text
    }


# ==============================================================================
# Pass 5: Abstract & Keywords Extractors
# ==============================================================================

def extract_abstract(text: str) -> str:
    """Extracts Korean or English abstract from initial text with search boundary guard."""
    if not text:
        return ""
    search_scope = text[:4000]
    patterns = [
        re.compile(r'(?:국문초록|초\s*록|【초\s*록】|요\s*약)[\s\:\—\-\|\/ｌ]+(.*?)(?=\n\s*(?:(?:1[\.\s]+|I[\.\s]+)?(?:머리말|들어가며|서론|서\s*론|차\s*례|목\s*차)|주제어|색인어|키워드)|\Z)', re.DOTALL),
        re.compile(r'(?:Abstract|ABSTRACT)[\s\:\—\-]+(.*?)(?=\n\s*(?:1[\.\s]+|I[\.\s]+)?(?:Introduction|INTRODUCTION|Keywords|Index Terms)|\Z)', re.DOTALL),
    ]
    for pat in patterns:
        m = pat.search(search_scope)
        if m:
            abstract = m.group(1).strip()
            abstract = re.sub(r'\s+', ' ', abstract)
            if len(abstract) > 1200:
                abstract = abstract[:1200] + "..."
            return abstract
    return ""


def extract_keywords(text: str) -> str:
    """Extracts keywords from initial text."""
    patterns = [
        re.compile(r'(?:주제어|색인어|키워드)[\s\:\—\|]+([^\n\r]+)', re.IGNORECASE),
        re.compile(r'(?:Key\s*words?|Keywords?)[\s\:\—\|]+([^\n\r]+)', re.IGNORECASE),
    ]
    for pat in patterns:
        m = pat.search(text[:3500])
        if m:
            raw = m.group(1).strip()
            raw = re.sub(r'[\(\)\[\]\{\}\<\>]+', '', raw)
            tokens = [t.strip() for t in re.split(r'[,;·•/]', raw) if len(t.strip()) >= 2]
            if tokens:
                return ", ".join(tokens[:8])
    return ""


def enrich_metadata_from_doi(doi: str, timeout: float = 4.0) -> Optional[Dict[str, Any]]:
    """
    DOI 식별자를 기반으로 공식 온라인 서지정보를 룩업합니다 (DOM-02).
    통합 DOI 서비스(backend.services.doi_service.resolve_doi_metadata)로 위임합니다.
    """
    from backend.services.doi_service import resolve_doi_metadata
    return resolve_doi_metadata(doi, timeout=timeout, include_landing_scrape=True)


def render_page_to_webp(
    page: fitz.Page,
    output_path: Path,
    target_width: int = 600,
    quality: int = 80
) -> bool:
    """
    PyMuPDF 페이지를 타겟 너비(기본 600px)에 맞추어 인메모리에서 초경량 WebP(quality 80)로 변환/저장.
    - 불필요한 고해상도 렌더링을 사전에 차단하여 PDF 래스터라이징 속도 3배 가속.
    - Pillow를 통해 순수 RAM 메모리 버퍼에서 WebP 압축 저장 (I/O 부하 0).
    """
    try:
        page_width = float(page.rect.width)
        zoom = (target_width / page_width) if page_width > 0 else 1.0
        mat = fitz.Matrix(zoom, zoom)

        # RGB 렌더링 (형광펜 등 주석 포함)
        pix = page.get_pixmap(matrix=mat, colorspace=fitz.csRGB, alpha=False, annots=True)
        if not pix:
            return False

        # RAM 메모리 버퍼에서 Pillow 이미지 생성 후 WebP 임시 저장 및 원자적 교체
        img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
        output_path.parent.mkdir(parents=True, exist_ok=True)
        temp_path = output_path.with_name(f"{output_path.stem}_{uuid.uuid4().hex[:6]}.tmp")
        try:
            img.save(str(temp_path), "WEBP", quality=quality, method=4)
            if not output_path.exists():
                try:
                    temp_path.rename(output_path)
                except FileExistsError:
                    os.replace(str(temp_path), str(output_path))
            else:
                os.replace(str(temp_path), str(output_path))
        except Exception:
            temp_path.unlink(missing_ok=True)
            raise
        return True
    except Exception as e:
        logger.error(f"[Thumbnail] Failed to render page to WebP: {e}")
        return False


# ==============================================================================
# Main Unified Parser Pipeline
# ==============================================================================

def parse_pdf(
    file_path: Path,
    thumbnails_dir: Path,
    enrich_doi: bool = False,
    thumb_cache_key: Optional[str] = None,
    skip_thumbnail: bool = False,
) -> Dict[str, Any]:
    """
    Main PDF parser executing the multi-pass pipeline:
      Pass 0: Filename bibliographic parsing
      Pass 1: Fast hashing & Cover sheet detection
      Pass 2: Header/footer band isolation & one-shot journal biblio parsing
      Pass 3: Column layout detection & Top-meta block slicing
      Pass 4: Multi-line title synthesis, Subtitle separation, Author/Affiliation decoupling
      Pass 5: Unified normalization via journal_normalizer
      Pass 6: DOI automatic online metadata enrichment (Crossref / Landing scraper)
    """
    doc = None
    try:
        # 1. 파일 오픈 시도 (Windows 경로 호환성 확보)
        try:
            doc = fitz.open(str(file_path))
        except Exception:
            # 엄격한 PDF/A 또는 트레일러 손상 문서 대비: 스트림 모드로 안전하게 오픈
            # DOM-07: 100MB 초과 대용량 파일은 메모리 OOM 방지를 위해 전량 적재 생략
            if file_path.stat().st_size > 100 * 1024 * 1024:
                raise
            with open(file_path, "rb") as f:
                pdf_bytes = f.read()
            doc = fitz.open(stream=pdf_bytes, filetype="pdf")

        page_count = len(doc)
        try:
            meta = doc.metadata or {}
        except Exception:
            meta = {}
        fn = file_path.name

        # ----------------------------------------------------
        # Pass Tier 0: Paperdana Embedded Metadata Fast Autonomous Recovery
        # ----------------------------------------------------
        from backend.pdf_metadata_engine import extract_metadata_from_pdf
        embedded_biblio, meta_status = extract_metadata_from_pdf(file_path, allow_read_protected=True)

        if meta_status == "synced" and embedded_biblio:
            final_subtitle = embedded_biblio.get("subtitle") or ""
            final_title = embedded_biblio.get("main_title") or embedded_biblio.get("title") or fn
            if final_subtitle and final_title.endswith(f": {final_subtitle}"):
                final_title = final_title[:-len(f": {final_subtitle}")].strip()
            final_author = embedded_biblio.get("authors") or ""
            final_journal = embedded_biblio.get("journal") or ""
            final_year = embedded_biblio.get("year") or ""
            final_month = embedded_biblio.get("month") or ""
            final_pages = embedded_biblio.get("pages") or ""
            final_publisher = embedded_biblio.get("publisher") or ""
            doi = embedded_biblio.get("doi") or ""
            online_url = embedded_biblio.get("url") or ""
            keywords = embedded_biblio.get("keywords") or ""
            abstract = embedded_biblio.get("abstract") or ""
            doc_type = embedded_biblio.get("doc_type") or ""
            # [언어 감사] 주입된 dc:language 를 회수해 DB 로 되돌린다.
            language = normalize_language(embedded_biblio.get("language"))
            norm_vol_issue = normalize_volume_issue(embedded_biblio.get("volume", ""), embedded_biblio.get("issue", ""), threshold=7)

            thumbnails_dir.mkdir(parents=True, exist_ok=True)
            content_hash = thumb_cache_key if thumb_cache_key else compute_fast_file_hash(file_path)
            thumb_filename = f"{content_hash}.webp"
            thumb_path = thumbnails_dir / thumb_filename
            if not thumb_path.exists() and page_count > 0:
                try:
                    render_page_to_webp(doc[0], thumb_path, target_width=600, quality=80)
                except Exception as e:
                    logger.warning(f"[MetadataExtractor] Fast recovery thumbnail notice for {fn}: {e}")

            from backend.services.dedup_service import extract_pdf_fingerprints_and_annots
            fp_data = extract_pdf_fingerprints_and_annots(file_path)

            return {
                "filename": fn,
                "filepath": to_relative_posix(file_path),
                "file_size": file_path.stat().st_size,
                "page_count": page_count,
                "title": final_title,
                "subtitle": final_subtitle,
                "authors": final_author,
                "year": final_year,
                "month": final_month,
                "journal": final_journal,
                "volume": norm_vol_issue["vol"],
                "issue": norm_vol_issue["issue"],
                "pages": final_pages,
                "publisher": final_publisher,
                "doc_type": doc_type,
                "keywords": keywords,
                "abstract": abstract,
                "doi": doi,
                "url": online_url,
                "issn": embedded_biblio.get("issn") or "",
                "isbn": embedded_biblio.get("isbn") or "",
                "language": language,
                "tags": "",
                "pdf_meta_status": "synced",
                "text_fp_0": fp_data.get("text_fp_0", ""),
                "text_fp_1": fp_data.get("text_fp_1", ""),
                "has_pdf_annotations": fp_data.get("has_pdf_annotations", 0),
                "thumbnail_path": thumb_filename if thumb_path.exists() else None
            }

        # ----------------------------------------------------
        # Pass 0: Filename Bibliographic Parsing
        # ----------------------------------------------------
        fn_meta = parse_filename_biblio(fn)

        # ----------------------------------------------------
        # Pass 1: Cover Sheet Detection & Target Page Selection
        # ----------------------------------------------------
        target_page_idx = detect_cover_sheet(doc) if page_count > 1 else 0
        target_page = doc[target_page_idx] if page_count > 0 else None

        # Gather text from target page and following page for context
        p_target_text = target_page.get_text() if target_page else ""
        p_next_text = doc[target_page_idx + 1].get_text() if page_count > (target_page_idx + 1) else ""
        full_body_text = p_target_text + "\n" + p_next_text

        # ----------------------------------------------------
        # Pass 2: Header/Footer Band Slicing (Bibliographic Block)
        # ----------------------------------------------------
        band_biblio = extract_header_footer_biblio(target_page) if target_page else {}

        # ----------------------------------------------------
        # Pass 2.5: Back-Matter Scanning (Last 3 Pages for Pages Range)
        # ----------------------------------------------------
        back_biblio = extract_back_matter_biblio(doc) if page_count >= 3 else {}

        # ----------------------------------------------------
        # Pass 3 & 4: Layout Typography Analysis on Target Page
        # ----------------------------------------------------
        layout_meta = {"title": "", "subtitle": "", "authors": ""}
        if target_page:
            try:
                layout_meta = extract_metadata_from_layout(target_page)
            except Exception as e:
                logger.error(f"[MetadataExtractor] Layout error on {fn}: {e}")

        # Embedded PDF metadata fallback
        raw_meta_title = meta.get("title", "")
        raw_meta_author = meta.get("author", "")
        meta_date = meta.get("creationDate", "") or meta.get("modDate", "")
        embedded_title = raw_meta_title.strip() if is_valid_title(raw_meta_title) else ""
        embedded_author = raw_meta_author.strip() if is_valid_author(raw_meta_author) else ""

        # ----------------------------------------------------
        # Synthesis & Best Choice
        # ----------------------------------------------------
        final_title = fn_meta.get("title") or layout_meta.get("title") or embedded_title
        if not final_title or len(final_title.strip()) < 3:
            stem = file_path.stem
            cleaned_stem = re.sub(r'\[.*?\]|\(.*?\)', '', stem).strip()
            final_title = cleaned_stem if cleaned_stem else stem
        final_title = re.sub(r'\s+', ' ', final_title).strip()

        final_subtitle = sanitize_subtitle(layout_meta.get("subtitle")) or sanitize_subtitle(fn_meta.get("subtitle")) or ""

        final_author = fn_meta.get("authors") or layout_meta.get("authors") or embedded_author
        if not is_valid_author(final_author):
            final_author = "Unknown"

        meta_year = ""
        if meta_date:
            my_m = re.search(r'(?:19|20)\d{2}', meta_date)
            if my_m:
                meta_year = my_m.group(0)

        ext_bib = embedded_biblio or {}
        final_year = fn_meta.get("year") or band_biblio.get("year") or ext_bib.get("year") or meta_year or "Unknown"
        final_month = band_biblio.get("month") or ext_bib.get("month") or ""

        final_journal = fn_meta.get("journal") or band_biblio.get("journal") or ext_bib.get("journal") or ""
        if not final_journal:
            jm = re.search(r'([가-힣\w][가-힣\w \t]{1,24}(?:학회지|논문지|연구|학보|논총|리뷰|Review))\s*제?\s*\d+\s*[권집]', full_body_text[:2500])
            if jm:
                final_journal = jm.group(1).strip()

        raw_vol = fn_meta.get("volume") or band_biblio.get("volume") or ext_bib.get("volume") or ""
        raw_issue = fn_meta.get("issue") or band_biblio.get("issue") or ext_bib.get("issue") or ""
        norm_vol_issue = normalize_volume_issue(raw_vol, raw_issue, threshold=7)

        final_pages = band_biblio.get("pages") or back_biblio.get("pages") or ext_bib.get("pages") or ""
        final_publisher = fn_meta.get("publisher") or ext_bib.get("publisher") or ""
        if not final_publisher:
            pubm = re.search(r'((?:사단법인\s*)?(?:한국|대한|[가-힣]{2,10})[가-힣]{2,10}학회)', full_body_text[:3000])
            if pubm:
                final_publisher = pubm.group(1).strip()

        doi = band_biblio.get("doi") or ext_bib.get("doi") or back_biblio.get("doi") or ""
        if not doi:
            doi_m = re.search(r'\b10\.\d{4,9}/[-._;()/:A-Za-z0-9]+', full_body_text)
            if doi_m:
                doi = doi_m.group(0).rstrip('.,;')

        # ----------------------------------------------------
        # Pass 6: DOI 기반 자동 온라인 서지정보 보강 (Auto-Enrichment)
        # ----------------------------------------------------
        online_url = ""
        abstract = ""
        # [언어 감사] PDF 에 박혀 있는 dc:language 는 출처와 무관하게 회수한다.
        # (Paperdana 주입본이 아니어도 출판사가 넣은 값이 유효한 언어 정보다.)
        language = normalize_language((embedded_biblio or {}).get("language"))
        if enrich_doi and doi:
            try:
                enriched = enrich_metadata_from_doi(doi, timeout=4.0)
                if enriched and (enriched.get("title") or enriched.get("authors")):
                    if enriched.get("title"):
                        final_title = enriched["title"]
                    if sanitize_subtitle(enriched.get("subtitle")):
                        final_subtitle = sanitize_subtitle(enriched["subtitle"])
                    if enriched.get("authors"):
                        final_author = enriched["authors"]
                    if enriched.get("journal"):
                        final_journal = enriched["journal"]
                    if enriched.get("volume") or enriched.get("issue"):
                        norm_vol_issue = normalize_volume_issue(enriched.get("volume", ""), enriched.get("issue", ""), threshold=7)
                    if enriched.get("year"):
                        final_year = enriched["year"]
                    if enriched.get("month"):
                        final_month = enriched["month"]
                    if enriched.get("pages"):
                        final_pages = enriched["pages"]
                    if enriched.get("publisher"):
                        final_publisher = enriched["publisher"]
                    if enriched.get("abstract"):
                        abstract = enriched["abstract"]
                    if enriched.get("url"):
                        online_url = enriched["url"]
                    if not language and enriched.get("language"):
                        language = normalize_language(enriched["language"])
            except Exception as e:
                logger.info(f"[MetadataExtractor] Online DOI enrichment note for {doi}: {e}")

        # Abstract & Keywords
        abstract = extract_abstract(full_body_text) if not abstract else abstract
        keywords = extract_keywords(full_body_text)

        # Document Type: 키워드 정규식 기반 자동 추론은 각주/사사표기(예: "석사학위논문 보완", "박사학위 취득")로 인한
        # 학술지 논문의 학위논문(thesis) 오분류가 빈번하므로 자동 파싱하지 않고 미확인("")으로 안전하게 기본 유지.
        # 공인 메타데이터(Crossref DOI API 등)나 사용자의 명시적 지정을 통해서만 신뢰성 있게 설정됨.
        doc_type = ""

        # ----------------------------------------------------
        # Generate Thumbnail (First Body Page Poster in WebP)
        # ----------------------------------------------------
        thumb_filename = ""
        thumb_path: Optional[Path] = None
        if not skip_thumbnail:
            thumbnails_dir.mkdir(parents=True, exist_ok=True)
            # H-03: 썸네일 캐시 키는 DB의 file_hash(64자 전체 SHA-256)와 동일한 값을 우선 사용한다.
            # compute_fast_file_hash()는 크기+머리64KB+꼬리64KB만 보므로 서로 다른 PDF가
            # 충돌할 수 있다 (표지/판권지만 다른 동일 템플릿 논문 등).
            if thumb_cache_key:
                content_hash = thumb_cache_key
            else:
                content_hash = compute_fast_file_hash(file_path)
            thumb_filename = f"{content_hash}.webp"
            thumb_path = thumbnails_dir / thumb_filename

            if not thumb_path.exists() and page_count > 0:
                try:
                    poster_page = doc[target_page_idx]
                    render_page_to_webp(poster_page, thumb_path, target_width=600, quality=80)
                except Exception as e:
                    logger.error(f"[MetadataExtractor] Failed to generate thumbnail for {fn}: {e}")

        from backend.services.dedup_service import extract_pdf_fingerprints_and_annots
        fp_data = extract_pdf_fingerprints_and_annots(file_path)

        return {
            "filename": fn,
            "filepath": to_relative_posix(file_path),
            "file_size": file_path.stat().st_size,
            "page_count": page_count,
            "title": final_title,
            "subtitle": final_subtitle,
            "authors": final_author,
            "year": final_year,
            "month": final_month,
            "journal": final_journal,
            "volume": norm_vol_issue["vol"],
            "issue": norm_vol_issue["issue"],
            "pages": final_pages,
            "publisher": final_publisher,
            "doc_type": doc_type,
            "keywords": keywords,
            "abstract": abstract,
            "doi": doi,
            "url": online_url,
            "language": language,
            "tags": "",
            "pdf_meta_status": meta_status,
            "text_fp_0": fp_data.get("text_fp_0", ""),
            "text_fp_1": fp_data.get("text_fp_1", ""),
            "has_pdf_annotations": fp_data.get("has_pdf_annotations", 0),
            "thumbnail_path": thumb_filename if (thumb_path is not None and thumb_path.exists()) else None
        }

    finally:
        # 정상 종료되든 중간에 에러가 나든 PDF 파일 핸들을 무조건 완전히 해제
        if doc:
            try:
                doc.close()
            except Exception:
                pass


def sanitize_filename(filename: str, force_pdf: bool = True) -> str:
    from .filename_engine import sanitize_filename as _engine_sanitize_filename
    return _engine_sanitize_filename(filename, force_pdf=force_pdf)


def sanitize_attachment_filename(filename: str) -> str:
    from .filename_engine import sanitize_attachment_filename as _engine_sanitize_attachment
    return _engine_sanitize_attachment(filename)

