"""
Paperdana PDF Index Extractor — PDF 를 한 번 열어 본문·주석·지문·상태를 함께 뽑는 단일 순회 추출기.

계획서 docs/plan/261108-pdf_indexing_pipeline_fulltext_search_and_annotation_mirror_plan.md §5.5, D5, D6.

- full 모드: 전 쪽 텍스트 + 전 쪽 주석 + 앞 2쪽 지문 (색인 작업자용)
- light 모드: 앞 2쪽 지문 + 앞 10쪽 주석 유무 (기존 extract_pdf_fingerprints_and_annots 호환)

지문 계산식은 기존 dedup 엔진과 바이트 단위로 같아야 한다 (NFKC 이전 원문 사용).
이 모듈은 DB 에 쓰지 않는다.
"""

import hashlib
import logging
import math
import re
import unicodedata
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple, Union

import pymupdf as fitz

logger = logging.getLogger("paperdana.pdf_index_extractor")

# 추출 결과의 형식이 바뀌면 올린다 → 모든 문서가 '낡음'으로 표시되어 차례로 다시 색인된다 (§5.3).
# 2 (v0.10.1): 머리말·꼬리말 반복 줄 제외, 글자가 있는 쪽은 모두 색인
EXTRACTOR_VERSION = 2

# 문서 전체의 쪽당 평균 글자 수가 이보다 적으면 텍스트 없음(no_text)으로 본다 (반복 줄을 뺀 뒤에 센다).
# 쪽 하나하나는 글자가 한 자라도 있으면 색인한다 (도판 설명·지도 지명처럼 짧은 쪽도 검색되게).
MIN_PAGE_CHARS = 30

# 머리말·꼬리말 판정 (v0.10.1): 쪽 위아래 띠 안의 줄 중, 쪽 번호·숫자를 뺀 글자가
# 문서의 RUNNING_MIN_RATIO 이상 쪽에서 같으면 반복 줄로 보고 본문 색인에서 뺀다.
# 홀짝 쪽에 제목·학술지명이 번갈아 찍히는 경우를 잡으려고 비율을 절반보다 낮게 둔다.
RUNNING_BAND_RATIO = 0.12
RUNNING_MIN_RATIO = 0.3
RUNNING_MIN_PAGES = 4          # 이보다 짧은 문서에는 적용하지 않는다
_RUNNING_KEY_STRIP_RE = re.compile(r"[\s\d\W_]+")
# 띠 안의 쪽 번호 줄: "12", "- 12 -", "(12)", "xii" 등 (쉼표·글자가 섞인 각주 조각은 남긴다)
_PAGE_NO_LINE_RE = re.compile(r"^[\-–—·•\s(\[〈<|]*(\d{1,4}|[ivxlcdm]{1,7}|[IVXLCDM]{1,7})[\s\-–—·•)\]〉>|]*$")

STATUS_INDEXED = "indexed"
STATUS_NO_TEXT = "no_text"
STATUS_ENCRYPTED = "encrypted"
STATUS_FAILED = "failed"

# PyMuPDF 주석 종류 → 저장용 kind
_KIND_MAP = {
    "Highlight": "highlight",
    "Underline": "underline",
    "Squiggly": "squiggly",
    "StrikeOut": "strikeout",
    "Text": "note",
    "FreeText": "freetext",
    "Ink": "ink",
    "Stamp": "stamp",
}
_MARKUP_KINDS = {"highlight", "underline", "squiggly", "strikeout"}
_FP_CLEAN_RE = re.compile(r"[\s\W_]+")


@dataclass
class AnnotRecord:
    page_no: int
    kind: str
    color: str = ""
    quote: str = ""
    comment: str = ""
    author: str = ""
    pdf_created: str = ""
    pdf_modified: str = ""
    rect: Tuple[float, float, float, float] = (0.0, 0.0, 0.0, 0.0)
    nm: str = ""
    y_order: float = 0.0


@dataclass
class ExtractResult:
    status: str
    page_count: int = 0
    pages: List[Tuple[int, str]] = field(default_factory=list)  # (물리 쪽, 원문 텍스트)
    annotations: List[AnnotRecord] = field(default_factory=list)
    text_fp_0: str = ""
    text_fp_1: str = ""
    text_chars: int = 0
    error: str = ""

    @property
    def has_annotations(self) -> int:
        return 1 if self.annotations else 0


def compute_text_fingerprint(raw_text: str) -> str:
    """기존 dedup 엔진과 같은 지문: 소문자 → [\\s\\W_]+ 제거 → 앞 800자 → SHA-256 (30자 미만이면 빈 값)."""
    clean = _FP_CLEAN_RE.sub("", (raw_text or "").lower())[:800]
    if len(clean) >= 30:
        return hashlib.sha256(clean.encode("utf-8")).hexdigest()
    return ""


def _color_hex(colors: Any) -> str:
    try:
        rgb = (colors or {}).get("stroke") or (colors or {}).get("fill") or []
        if len(rgb) >= 3:
            r, g, b = (max(0, min(255, int(round(float(c) * 255)))) for c in rgb[:3])
            return f"#{r:02x}{g:02x}{b:02x}"
    except Exception as e:
        logger.debug("annotation color parse skipped: %s", e)
    return ""


def _page_chars(page: "fitz.Page") -> List[Tuple[float, float, str, int, int]]:
    """쪽의 글자 목록 (중심 x, 중심 y, 글자, 블록 번호, 줄 번호) — 형광펜 인용문 추출용."""
    chars: List[Tuple[float, float, str, int, int]] = []
    raw = page.get_text("rawdict")
    for b_idx, block in enumerate(raw.get("blocks", [])):
        for l_idx, line in enumerate(block.get("lines", [])):
            for span in line.get("spans", []):
                for ch in span.get("chars", []):
                    x0, y0, x1, y1 = ch.get("bbox", (0, 0, 0, 0))
                    chars.append(((x0 + x1) / 2.0, (y0 + y1) / 2.0, ch.get("c", ""), b_idx, l_idx))
    return chars


def _quote_from_quads(annot: "fitz.Annot", chars: List[Tuple[float, float, str, int, int]]) -> str:
    """형광펜 등 텍스트 마크업 주석이 덮은 글자를 읽기 순서로 잇는다 (글자 중심점이 쿼드 안에 있는 글자만)."""
    verts = annot.vertices or []
    rects = []
    for i in range(0, len(verts) - 3, 4):
        try:
            rects.append(fitz.Quad(verts[i:i + 4]).rect)
        except Exception as e:
            logger.debug("annotation quad parse skipped: %s", e)
    if not rects:
        rects = [annot.rect]
    out: List[str] = []
    last_line: Optional[Tuple[int, int]] = None
    for cx, cy, c, b_idx, l_idx in chars:
        if any(r.x0 <= cx <= r.x1 and r.y0 <= cy <= r.y1 for r in rects):
            if last_line is not None and (b_idx, l_idx) != last_line and out and not out[-1].endswith(" "):
                out.append(" ")
            out.append(c)
            last_line = (b_idx, l_idx)
    return re.sub(r"\s+", " ", "".join(out)).strip()


def _read_annotations(page: "fitz.Page", page_no: int, chars_cache: Dict[int, list]) -> List[AnnotRecord]:
    records: List[AnnotRecord] = []
    for annot in page.annots() or []:
        try:
            type_name = annot.type[1] if annot.type else ""
            kind = _KIND_MAP.get(type_name, "other")
            if type_name in ("Link", "Widget", "Popup"):
                continue
            info = annot.info or {}
            rect = annot.rect
            quote = ""
            if kind in _MARKUP_KINDS:
                if page_no not in chars_cache:
                    chars_cache[page_no] = _page_chars(page)
                quote = _quote_from_quads(annot, chars_cache[page_no])
            records.append(AnnotRecord(
                page_no=page_no,
                kind=kind,
                color=_color_hex(annot.colors),
                quote=quote,
                comment=str(info.get("content") or "").strip(),
                author=str(info.get("title") or "").strip(),
                pdf_created=str(info.get("creationDate") or ""),
                pdf_modified=str(info.get("modDate") or ""),
                rect=(round(rect.x0, 2), round(rect.y0, 2), round(rect.x1, 2), round(rect.y1, 2)),
                nm=str(info.get("id") or ""),
                y_order=round(rect.y0, 2),
            ))
        except Exception as e:
            logger.debug("annotation on page %s skipped: %s", page_no, e)
    return records


def _running_key(line: str) -> str:
    """반복 줄 비교용 열쇠: NFKC → 소문자 → 공백·숫자·기호 제거 (쪽 번호·권호가 달라도 같은 줄로 본다)."""
    return _RUNNING_KEY_STRIP_RE.sub("", unicodedata.normalize("NFKC", line or "").lower())


def _page_lines_with_band(page: "fitz.Page") -> List[Tuple[str, bool]]:
    """쪽의 글자 줄을 원래 순서대로, 위아래 띠 안에 있는지와 함께 돌려준다 (이미지 블록 제외)."""
    height = page.rect.height or 1.0
    top, bottom = height * RUNNING_BAND_RATIO, height * (1 - RUNNING_BAND_RATIO)
    out: List[Tuple[str, bool]] = []
    for block in page.get_text("blocks") or []:
        if len(block) < 7 or block[6] != 0:
            continue
        y0, y1, text = block[1], block[3], block[4] or ""
        band = y1 <= top or y0 >= bottom
        for ln in text.split("\n"):
            if ln.strip():
                out.append((ln, band))
    return out


def find_running_keys(page_lines: List[List[Tuple[str, bool]]]) -> Optional[set]:
    """여러 쪽의 위아래 띠에 되풀이되는 줄의 열쇠 모음 (머리말·꼬리말·DB 워터마크).

    문서가 RUNNING_MIN_PAGES 쪽보다 짧으면 None (반복 줄·쪽 번호 줄을 하나도 빼지 않는다).
    """
    n = len(page_lines)
    if n < RUNNING_MIN_PAGES:
        return None
    counts: Dict[str, int] = {}
    for lines in page_lines:
        for key in {_running_key(ln) for ln, band in lines if band}:
            if len(key) >= 2:
                counts[key] = counts.get(key, 0) + 1
    need = max(3, math.ceil(n * RUNNING_MIN_RATIO))
    return {k for k, c in counts.items() if c >= need}


def is_running_line(line: str, running: Optional[set]) -> bool:
    """띠 안의 줄이 반복 줄이거나 쪽 번호 줄인가 (짧은 문서 = running None 이면 늘 False)."""
    if running is None:
        return False
    key = _running_key(line)
    if key:
        return key in running
    return bool(_PAGE_NO_LINE_RE.match(line.strip()))


def _open(source: Union[Path, str, bytes]) -> "fitz.Document":
    if isinstance(source, (bytes, bytearray)):
        return fitz.open(stream=bytes(source), filetype="pdf")
    return fitz.open(str(source))


def extract(source: Union[Path, str, bytes], mode: str = "full") -> ExtractResult:
    """PDF 를 한 번 열어 쪽 텍스트·주석·지문·상태를 돌려준다. 예외를 밖으로 던지지 않는다.

    mode: full(색인) | light(앞 2쪽 지문 + 앞 10쪽 주석 유무) | annots(전 쪽 주석만)
    """
    try:
        doc = _open(source)
    except Exception as e:
        return ExtractResult(status=STATUS_FAILED, error=f"open: {e}"[:500])

    try:
        if doc.needs_pass and not doc.authenticate(""):
            return ExtractResult(status=STATUS_ENCRYPTED, page_count=doc.page_count, error="password required")

        page_count = doc.page_count
        result = ExtractResult(status=STATUS_INDEXED, page_count=page_count)
        chars_cache: Dict[int, list] = {}

        if mode == "light":
            for p_idx in range(min(2, page_count)):
                raw = doc[p_idx].get_text("text") or ""
                fp = compute_text_fingerprint(raw)
                if p_idx == 0:
                    result.text_fp_0 = fp
                else:
                    result.text_fp_1 = fp
            for p_idx in range(min(10, page_count)):
                try:
                    if any(True for _ in doc[p_idx].annots()):
                        result.annotations.append(AnnotRecord(page_no=p_idx + 1, kind="other"))
                        break
                except Exception as e:
                    logger.debug("light annotation probe skipped: %s", e)
            return result

        if mode == "annots":
            # 주석 거울 즉시 갱신용 (PUT /pdf): 본문은 읽지 않고 전 쪽의 주석만 모은다
            for p_idx in range(page_count):
                try:
                    result.annotations.extend(_read_annotations(doc[p_idx], p_idx + 1, chars_cache))
                except Exception as e:
                    logger.debug("annotations on page %s skipped: %s", p_idx + 1, e)
                finally:
                    chars_cache.clear()
            return result

        page_lines: List[List[Tuple[str, bool]]] = []
        for p_idx in range(page_count):
            page = doc[p_idx]
            if p_idx < 2:
                # 지문은 기존 dedup 엔진과 바이트 단위로 같아야 하므로 get_text("text") 원문으로 계산한다
                fp = compute_text_fingerprint(page.get_text("text") or "")
                if p_idx == 0:
                    result.text_fp_0 = fp
                else:
                    result.text_fp_1 = fp
            page_lines.append(_page_lines_with_band(page))
            try:
                result.annotations.extend(_read_annotations(page, p_idx + 1, chars_cache))
            except Exception as e:
                logger.debug("annotations on page %s skipped: %s", p_idx + 1, e)
            finally:
                # 쪽당 rawdict 글자 캐시는 해당 쪽 처리 직후 즉시 해제해 누적 메모리 피크 방지
                chars_cache.clear()

        running = find_running_keys(page_lines)
        total_chars = 0
        for p_idx in range(len(page_lines)):
            lines = page_lines[p_idx]
            page_lines[p_idx] = []
            text = "\n".join(ln for ln, band in lines if not (band and is_running_line(ln, running)))
            stripped = text.strip()
            total_chars += len(stripped)
            if stripped:
                result.pages.append((p_idx + 1, text))
        page_lines.clear()

        result.text_chars = total_chars
        if page_count == 0 or total_chars / max(page_count, 1) < MIN_PAGE_CHARS:
            result.status = STATUS_NO_TEXT
        return result
    except Exception as e:
        logger.warning("PDF index extraction failed: %s", e)
        return ExtractResult(status=STATUS_FAILED, error=str(e)[:500])
    finally:
        try:
            doc.close()
        except Exception as e:
            logger.debug("PDF close skipped: %s", e)
        try:
            fitz.TOOLS.store_shrink(100)
        except Exception as e:
            logger.debug("MuPDF store_shrink skipped: %s", e)
