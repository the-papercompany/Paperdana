"""
Paperdana Fulltext Normalizer — 본문 색인용 정규화·토큰화 순수 함수.

계획서 docs/plan/261108-pdf_indexing_pipeline_fulltext_search_and_annotation_mirror_plan.md §5.4, D3.

설계 요지
- 색인 텍스트는 NFKC 로 정규화한다 (강희 부수 ⼤→大, 호환 한자, 전각 문자, NFD 한글 자모 정리).
- 한·중·일 문자와 인접 문자 사이의 모든 경계에 \\x1f 를 넣는다. \\x1f 는 제어 문자라 FTS5 unicode61
  토크나이저가 구분자로 처리하므로, 한글 음절·한자·가나가 각각 하나의 토큰이 된다.
  라틴 문자·숫자는 원래 단어 단위를 유지한다.
- 질의는 CJK 가 섞인 낱말을 글자 토큰의 구문(phrase)으로, 라틴 낱말을 접두어("term"*)로 바꾼다.
- snippet() 결과에서 \\x1f 를 지우면 원문이 그대로 복원된다.
- 이체자 접기 (B2, v0.10.22): 정자·일본 신자체·중국 간체(國/国, 學/学, 發/発/发…)를 한 대표 글자로 접는다.
  색인(page_fts·annot_fts)과 질의에만 접은 글자를 쓰고, 원문은 그대로 둔다(외부 콘텐츠 표). 접기는 한 글자를
  한 글자로만 바꾸므로 낱말 위치가 원문과 같아, snippet() 이 원문 글자로 강조를 만든다.

이 모듈은 DB·파일 입출력을 하지 않는다 (단위 테스트 대상).
"""

import re
import unicodedata
from typing import Dict, Iterable, List, Optional

# 색인 형식이 바뀌면 올린다 → fulltext.db 가 자동으로 다시 만들어진다 (D3, §5.3).
# 2 (v0.10.22): 이체자 접기 + 원문을 외부 콘텐츠 표(page_text·annot_text)로 분리
TOKENIZER_VERSION = 2

SEP = "\x1f"
# 서지 부분 일치(B4)에서 열을 이어 붙일 때 쓰는 경계 문자 (paper_repo 의 char(57359)).
# 공백도 스니펫 강조 표지(U+E000·E001)도 아니어서 normalize_meta_text 를 거쳐도 남는다.
META_FIELD_SEP = ""
HIT_START = ""
HIT_END = ""

# 한글 자모·호환 자모·확장, 음절, 한자(기본·확장 A·호환·보조 평면 확장 B 이상), 반복 부호 々, 가나
_CJK_CLASS = (
    "ᄀ-ᇿ"
    "々"
    "぀-ヿ"
    "㄰-㆏"
    "ㇰ-ㇿ"
    "㐀-䶿"
    "一-鿿"
    "ꥠ-꥿"
    "가-힣"
    "ힰ-퟿"
    "豈-﫿"
    "\U00020000-\U0003134F"
)
_BOUNDARY_RE = re.compile(rf"(?<=[{_CJK_CLASS}])(?=\S)|(?<=\S)(?=[{_CJK_CLASS}])")
_HAS_CJK_RE = re.compile(rf"[{_CJK_CLASS}]")
_SPLIT_RE = re.compile(rf"[{SEP}\s]+")
# 한·중·일 글자에 붙은 공백 (서지 부분 일치에서 '문집 간행' = '문집간행')
_CJK_SPACE_RE = re.compile(rf"(?<=[{_CJK_CLASS}])\s+|\s+(?=[{_CJK_CLASS}])")
_WS_RE = re.compile(r"\s+")

# 단독으로는 의미가 없는 FTS5 연산자 문자
_OPERATOR_ONLY = {"*", "-", "+", "~", "^", ":", "(", ")", "AND", "OR", "NOT", "NEAR"}

MAX_QUERY_TERMS = 12
MAX_TERM_CHARS = 64


_FOLD_TABLE: Optional[Dict[int, str]] = None


def _fold_table() -> Dict[int, str]:
    global _FOLD_TABLE
    if _FOLD_TABLE is None:
        from backend.cjk_variants_data import FOLD_PAIRS
        _FOLD_TABLE = {ord(FOLD_PAIRS[i]): FOLD_PAIRS[i + 1] for i in range(0, len(FOLD_PAIRS) - 1, 2)}
    return _FOLD_TABLE


def fold_variants(text: str) -> str:
    """한자 이체자를 대표 글자로 접는다 (B2). 한 글자 → 한 글자라 글자 수·위치가 바뀌지 않는다."""
    return (text or "").translate(_fold_table())


def has_cjk(text: str) -> bool:
    return bool(_HAS_CJK_RE.search(text or ""))


def _clean_source(text: str) -> str:
    t = unicodedata.normalize("NFKC", text or "")
    # 내부 표지 문자는 원문에서 지운다 (스니펫 강조·분리와 충돌 방지)
    t = t.replace(SEP, " ").replace(HIT_START, "").replace(HIT_END, "")
    # 소프트 하이픈은 보이지 않는 줄바꿈 힌트이므로 지운다
    return t.replace("­", "")


def normalize_index_text(text: str) -> str:
    """본문 텍스트를 색인용으로 정규화한다 (NFKC + CJK 경계 \\x1f 삽입). 원문 표(page_text 등)에 저장하는 값."""
    return _BOUNDARY_RE.sub(SEP, _clean_source(text))


def fold_index_text(normalized: str) -> str:
    """normalize_index_text() 결과를 FTS 색인에 넣을 값으로 바꾼다 (이체자 접기, B2).

    외부 콘텐츠 FTS 의 'delete' 명령에도 같은 값을 넘겨야 하므로, 저장된 원문에서 언제든 다시 만들 수 있게
    순수 함수로 둔다.
    """
    return fold_variants(normalized)


def normalize_meta_text(text: str) -> str:
    """서지(제목·초록 등) 부분 일치용 정규화 (B4, v0.10.21).

    서지 색인(papers_fts)은 띄어쓰기 단위 앞부분 일치라 '인문서지'를 '서지'로 찾지 못한다.
    한·중·일 글자가 든 검색어는 이 함수로 정규화한 원문과 검색어를 부분 일치로 비교한다.
    - NFKC (본문 색인과 같은 정규화: 강희 부수·호환 한자·전각 문자)
    - 연속 공백을 단일 공백으로 정규화한 뒤 한·중·일 글자에 붙은 공백 제거 ('문집 간행' = '문집간행')
    - casefold (라틴 대소문자)
    - 이체자 접기 (B2, v0.10.22: 國 = 国 = 国)
    """
    return fold_variants(_CJK_SPACE_RE.sub("", _WS_RE.sub(" ", _clean_source(text)))).casefold()


def strip_index_markup(text: str) -> str:
    """색인 텍스트에서 \\x1f 를 지워 표시용 텍스트로 되돌린다."""
    return (text or "").replace(SEP, "")


def term_to_match(term: str, exact: bool = False) -> Optional[str]:
    """사용자 낱말 하나를 FTS5 MATCH 조각으로 바꾼다. 쓸 수 없는 낱말이면 None.

    exact=True (큰따옴표로 묶은 경우) 이면 라틴 단일어도 접두어 `*` 없이 정확 단어 일치로 만든다.
    """
    t = _clean_source(term).replace('"', "").strip()
    if not t or t.upper() in _OPERATOR_ONLY:
        return None
    t = t[:MAX_TERM_CHARS]
    if has_cjk(t):
        # 경계는 원문 글자로 정하고(색인과 같은 순서) 그다음 이체자를 접는다
        tokens = [fold_variants(x) for x in _SPLIT_RE.split(_BOUNDARY_RE.sub(SEP, t)) if x]
        if not tokens:
            return None
        return '"' + " ".join(tokens) + '"'
    tokens = [x for x in _WS_RE.split(t) if x]
    if not tokens:
        return None
    if len(tokens) == 1 and not exact:
        return f'"{tokens[0]}"*'
    # 큰따옴표 구문(2단어 이상 또는 exact=True): 접두어 `*` 없이 정확 일치
    return '"' + " ".join(tokens) + '"'


def build_match_query(terms: Iterable[str], exact_flags: Optional[Iterable[bool]] = None) -> Optional[str]:
    """여러 낱말을 AND 로 묶은 FTS5 MATCH 식을 만든다. 쓸 낱말이 없으면 None."""
    parts: List[str] = []
    if exact_flags is None:
        pairs = ((term, False) for term in terms)
    else:
        pairs = zip(terms, exact_flags)
    for term, is_exact in pairs:
        piece = term_to_match(term, exact=bool(is_exact))
        if piece:
            parts.append(piece)
        if len(parts) >= MAX_QUERY_TERMS:
            break
    return " ".join(parts) if parts else None


def split_query_terms(query: str) -> List[str]:
    """사용자 입력을 낱말 목록으로 나눈다. 큰따옴표로 묶은 부분은 하나의 낱말(구문)로 둔다."""
    out: List[str] = []
    for m in re.finditer(r'"([^"]*)"|(\S+)', query or ""):
        val = (m.group(1) if m.group(1) is not None else m.group(2) or "").strip()
        if val:
            out.append(val)
    return out


def snippet_to_segments(snippet: str) -> List[Dict[str, object]]:
    """FTS5 snippet() 결과를 [{t, hit}] 조각으로 바꾼다 (분리 문자 제거, 공백 축약, 인접 강조 병합).

    HTML 을 만들지 않는다. 클라이언트가 조각마다 이스케이프한 뒤 hit 조각만 강조한다 (§6.5).
    """
    text = strip_index_markup(snippet or "")
    segments: List[Dict[str, object]] = []
    hit = False
    buf: List[str] = []

    def _flush():
        if not buf:
            return
        chunk = _WS_RE.sub(" ", "".join(buf))
        buf.clear()
        if not chunk:
            return
        if segments and segments[-1]["hit"] == hit:
            segments[-1]["t"] = str(segments[-1]["t"]) + chunk
        else:
            segments.append({"t": chunk, "hit": hit})

    for ch in text:
        if ch == HIT_START:
            _flush()
            hit = True
        elif ch == HIT_END:
            _flush()
            hit = False
        else:
            buf.append(ch)
    _flush()

    # 강조 조각 사이의 공백만 있는 비강조 조각은 하나의 강조로 합친다 ("조선" "서지" 사이 공백)
    merged: List[Dict[str, object]] = []
    for seg in segments:
        if (
            merged
            and seg["hit"]
            and len(merged) >= 2
            and not merged[-1]["hit"]
            and str(merged[-1]["t"]).strip() == ""
            and merged[-2]["hit"]
        ):
            gap = merged.pop()
            merged[-1]["t"] = str(merged[-1]["t"]) + str(gap["t"]) + str(seg["t"])
            continue
        merged.append(seg)

    if merged:
        merged[0]["t"] = str(merged[0]["t"]).lstrip()
        merged[-1]["t"] = str(merged[-1]["t"]).rstrip()
    return [s for s in merged if s["t"]]
