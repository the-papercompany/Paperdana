"""Paperdana 통합 검색 질의 파서 (B6-나: - 제외 · OR · "정확 일치").

공백으로 이어진 조건은 AND 로 묶이고, 대문자 `OR` 은 AND 절을 합집합으로 연결한다.
각 조건은 접두어(필드·유형·범위·색인 상태·진단) 또는 자유어이며, 선행 `-` 로 부정할 수 있고
큰따옴표(`"..."`)로 감싼 자유어·범위어·필드 값은 정확 구문(`quoted=True`)으로 보존된다.
"""
from dataclasses import dataclass
import re
from typing import Any, Dict, List, Optional, Sequence, Tuple

_SEARCH_TOKEN_RE = re.compile(r'(?:[^\s"]+|"[^"]*")+')
_BARE_OPERATOR_CHARS = frozenset(("*", "-", "+", "~", "^", ":", "(", ")"))

# (접두어 튜플, SQL 절, 파라미터 반복 수, 대상 컬럼 튜플)
FIELD_SEARCH_SPECS: Tuple[Tuple[Tuple[str, ...], str, int, Tuple[str, ...]], ...] = (
    (("keyword:", "keywords:", "k:", "키워드:"), "(COALESCE(keywords, '') LIKE ? ESCAPE '\\')", 1, ("keywords",)),
    (("tag:", "tags:", "g:", "태그:"), "(COALESCE(tags, '') LIKE ? ESCAPE '\\')", 1, ("tags",)),
    (("author:", "authors:", "a:", "저자:"), "(COALESCE(authors, '') LIKE ? ESCAPE '\\')", 1, ("authors",)),
    (("title:", "t:", "제목:"), "(COALESCE(title, '') LIKE ? ESCAPE '\\' OR COALESCE(subtitle, '') LIKE ? ESCAPE '\\')", 2, ("title", "subtitle")),
    (("year:", "y:", "연도:", "년:"), "(COALESCE(year, '') LIKE ? ESCAPE '\\')", 1, ("year",)),
    (("journal:", "j:", "학술지:", "저널:"), "(COALESCE(journal, '') LIKE ? ESCAPE '\\')", 1, ("journal",)),
    (
        ("vol:", "volume:", "issue:", "number:", "no:", "v:", "권호:", "권:", "호:"),
        "(COALESCE(volume, '') LIKE ? ESCAPE '\\' OR COALESCE(issue, '') LIKE ? ESCAPE '\\' OR COALESCE(journal_issue, '') LIKE ? ESCAPE '\\')",
        3,
        ("volume", "issue", "journal_issue"),
    ),
    (("publisher:", "p:", "발행처:", "출판사:"), "(COALESCE(publisher, '') LIKE ? ESCAPE '\\')", 1, ("publisher",)),
    (("memo:", "notes:", "note:", "n:", "메모:"), "(COALESCE(notes, '') LIKE ? ESCAPE '\\')", 1, ("notes",)),
)

# 방안 A: 식별·정형 단일 값 서지 필드(year/journal/volume/publisher)만 큰따옴표("...") 감쌈 시 정확 일치 적용.
# 제목(title)·다중 값/자유 텍스트(author/keyword/tag/memo)는 구문·띄어쓰기 검색(t:"조선 후기", a:"김 철수")을 위해 부분 포함을 유지한다.
EXACT_QUOTED_FIELD_INDICES: frozenset = frozenset(
    idx
    for idx, (_p, _s, _c, cols) in enumerate(FIELD_SEARCH_SPECS)
    if cols[0] in ("year", "journal", "volume", "publisher")
)

TYPE_SEARCH_PREFIXES: Tuple[str, ...] = ("type:", "d:", "doc_type:", "유형:", "형태:")
DOC_TYPE_QUERY_ALIASES: Dict[str, Tuple[str, ...]] = {
    "book": ("book", "monograph"),
    "monograph": ("book", "monograph"),
    "단행본": ("book", "monograph"),
    "도서": ("book", "monograph"),
    "책": ("book", "monograph"),
    "book_chapter": ("book_chapter",),
    "chapter": ("book_chapter",),
    "단행본내논문": ("book_chapter",),
    "수록논문": ("book_chapter",),
    "챕터": ("book_chapter",),
    "journal": ("journal", "article"),
    "article": ("journal", "article"),
    "학술지": ("journal", "article"),
    "학술지논문": ("journal", "article"),
    "논문": ("journal", "article"),
    "conference": ("conference",),
    "학회": ("conference",),
    "학회발표": ("conference",),
    "발표문": ("conference",),
    "thesis": ("thesis",),
    "학위": ("thesis",),
    "학위논문": ("thesis",),
    "report": ("report",),
    "보고서": ("report",),
    "연구보고서": ("report",),
    "other": ("other",),
    "기타": ("other",),
    "기타자료": ("other",),
}

FIELD_SEARCH_PREFIXES: Tuple[str, ...] = tuple(p for prefixes, _, _, _ in FIELD_SEARCH_SPECS for p in prefixes) + TYPE_SEARCH_PREFIXES

DIAG_NUM_IN_JOURNAL_POS: Tuple[str, ...] = ("has:num-in-journal", "has:num_in_journal", "has:n-i-j")
DIAG_NUM_IN_JOURNAL_NEG: Tuple[str, ...] = ("-has:num-in-journal", "-has:num_in_journal", "-has:n-i-j")
SPECIAL_SEARCH_TOKENS: Tuple[str, ...] = DIAG_NUM_IN_JOURNAL_POS + DIAG_NUM_IN_JOURNAL_NEG

# 서지 필드·자산 보유/누락 검색(has:<target> / -has:<target>)
HAS_FIELD_ALIASES: Dict[str, str] = {
    "title": "title", "t": "title", "제목": "title",
    "author": "authors", "authors": "authors", "a": "authors", "저자": "authors",
    "year": "year", "y": "year", "연도": "year", "년": "year",
    "journal": "journal", "j": "journal", "학술지": "journal", "저널": "journal",
    "vol": "volume", "volume": "volume", "issue": "volume", "number": "volume",
    "no": "volume", "v": "volume", "권호": "volume", "권": "volume", "호": "volume",
    "publisher": "publisher", "p": "publisher", "발행처": "publisher", "출판사": "publisher",
    "keyword": "keywords", "keywords": "keywords", "k": "keywords", "키워드": "keywords",
    "tag": "tags", "tags": "tags", "g": "tags", "태그": "tags",
    "memo": "notes", "notes": "notes", "note": "notes", "n": "notes", "메모": "notes",
    "abstract": "abstract", "abs": "abstract", "ab": "abstract", "초록": "abstract", "요약": "abstract",
    "doi": "doi",
    "pdf": "pdf", "원문": "pdf",
    "attachment": "attachment", "attachments": "attachment", "att": "attachment",
    "at": "attachment", "첨부": "attachment", "별첨": "attachment",
    "link": "link", "links": "link", "url": "link", "링크": "link",
}

MEMO_SEARCH_PREFIXES: Tuple[str, ...] = ("memo:", "notes:", "note:", "n:", "메모:")

SCOPE_SEARCH_PREFIXES: Dict[str, Tuple[str, ...]] = {
    "meta": ("meta:", "m:", "서지:"),
    "body": ("body:", "b:", "본문:"),
    "annot": ("annot:", "annotation:", "anno:", "highlight:", "h:", "주석:"),
}

INDEX_STATUS_PREFIXES: Tuple[str, ...] = ("index:", "i:", "색인:")
_NOT_INDEXED: Tuple[str, ...] = ("no_text", "encrypted", "failed")
INDEX_STATUS_VALUES: Dict[str, Tuple[str, ...]] = {
    "indexed": ("indexed",), "ok": ("indexed",),
    "됨": ("indexed",), "완료": ("indexed",), "정상": ("indexed",),
    "no_text": ("no_text",), "텍스트없음": ("no_text",), "text_none": ("no_text",),
    "scan": ("no_text",), "스캔본": ("no_text",), "스캔": ("no_text",),
    "encrypted": ("encrypted",), "암호": ("encrypted",),
    "failed": ("failed",), "실패": ("failed",),
    "안됨": _NOT_INDEXED, "not_indexed": _NOT_INDEXED, "none": _NOT_INDEXED, "no": _NOT_INDEXED,
}


@dataclass(frozen=True)
class SearchTerm:
    """파싱된 단일 검색 조건."""
    kind: str                  # 'free' | 'field' | 'type' | 'diag' | 'has' | 'scope' | 'index'
    value: str                 # 따옴표 제거된 순수 검색어
    negated: bool = False      # 선행 '-' 부정 여부
    quoted: bool = False       # 큰따옴표("...") 감쌈 여부
    prefix: str = ""           # 일치한 접두어 원문
    scope: str = ""            # 'meta' | 'body' | 'annot' (kind == 'scope' 전용)
    raw: str = ""              # 원문 토큰
    field_index: int = -1      # FIELD_SEARCH_SPECS 내 인덱스 (kind == 'field' 전용)
    invalid: bool = False      # 잘못된 index: 상태 값 등


def match_prefix(token_lower: str, prefixes: Sequence[str]) -> Optional[str]:
    """접두어 목록 중 가장 먼저 일치하는 접두어를 돌려준다."""
    for pre in prefixes:
        if token_lower.startswith(pre):
            return pre
    return None


def _strip_outer_quotes(raw_val: str) -> Tuple[str, bool]:
    s = (raw_val or "").strip()
    if len(s) >= 2 and s.startswith('"') and s.endswith('"'):
        return s[1:-1].strip(), True
    return s.strip('"').strip(), False


def _parse_single_token(token: str) -> Optional[SearchTerm]:
    tok = (token or "").strip()
    if not tok:
        return None
    t_lower = tok.lower()

    if t_lower in DIAG_NUM_IN_JOURNAL_POS:
        return SearchTerm(kind="diag", value="num_in_journal", negated=False, raw=tok)
    if t_lower in DIAG_NUM_IN_JOURNAL_NEG:
        return SearchTerm(kind="diag", value="num_in_journal", negated=True, raw=tok)

    negated = False
    body_tok = tok
    if tok.startswith("-") and len(tok) > 1:
        negated = True
        body_tok = tok[1:]
    elif tok in _BARE_OPERATOR_CHARS:
        return None

    body_lower = body_tok.lower()

    # 0. 보유/누락 접두어 (has:<field> / -has:<field>)
    if body_lower.startswith("has:"):
        raw_target, val_quoted = _strip_outer_quotes(body_tok[4:])
        norm_target = raw_target.lower().replace(" ", "")
        if not norm_target:
            return None
        if norm_target in ("num-in-journal", "num_in_journal", "n-i-j"):
            return SearchTerm(
                kind="diag",
                value="num_in_journal",
                negated=negated,
                quoted=val_quoted,
                prefix="has:",
                raw=tok,
            )
        canonical = HAS_FIELD_ALIASES.get(norm_target)
        return SearchTerm(
            kind="has",
            value=canonical or norm_target,
            negated=negated,
            quoted=val_quoted,
            prefix="has:",
            raw=tok,
            invalid=(canonical is None),
        )

    # 1. 색인 상태 접두어 (index:, i:, 색인:)
    status_pre = match_prefix(body_lower, INDEX_STATUS_PREFIXES)
    if status_pre:
        val, val_quoted = _strip_outer_quotes(body_tok[len(status_pre):])
        norm = val.lower().replace(" ", "")
        if not norm:
            return None
        return SearchTerm(
            kind="index",
            value=norm,
            negated=negated,
            quoted=val_quoted,
            prefix=status_pre,
            raw=tok,
            invalid=(norm not in INDEX_STATUS_VALUES),
        )

    # 2. 범위 접두어 (meta:, body:, annot: 및 별칭)
    for scope_name, prefixes in SCOPE_SEARCH_PREFIXES.items():
        pre = match_prefix(body_lower, prefixes)
        if pre:
            val_raw = body_tok[len(pre):].strip()
            val_negated = negated
            if not val_negated and val_raw.startswith("-") and not val_raw.startswith('-"') and len(val_raw) > 1:
                val_negated = True
                val_raw = val_raw[1:].strip()
            clean_val, val_quoted = _strip_outer_quotes(val_raw)
            if not clean_val or (not val_quoted and clean_val in _BARE_OPERATOR_CHARS):
                return None
            return SearchTerm(
                kind="scope",
                scope=scope_name,
                value=clean_val,
                negated=val_negated,
                quoted=val_quoted,
                prefix=pre,
                raw=tok,
            )

    # 3. 서지 필드 접두어
    for idx, (prefixes, _sql, _cnt, _cols) in enumerate(FIELD_SEARCH_SPECS):
        pre = match_prefix(body_lower, prefixes)
        if pre:
            val_raw = body_tok[len(pre):].strip()
            val_negated = negated
            if not val_negated and val_raw.startswith("-") and not val_raw.startswith('-"') and len(val_raw) > 1:
                val_negated = True
                val_raw = val_raw[1:].strip()
            clean_val, val_quoted = _strip_outer_quotes(val_raw)
            if not clean_val:
                return None
            return SearchTerm(
                kind="field",
                value=clean_val,
                negated=val_negated,
                quoted=val_quoted,
                prefix=pre,
                raw=tok,
                field_index=idx,
            )

    # 4. 자료유형 접두어
    type_pre = match_prefix(body_lower, TYPE_SEARCH_PREFIXES)
    if type_pre:
        clean_val, val_quoted = _strip_outer_quotes(body_tok[len(type_pre):])
        clean_val = clean_val.lower()
        if not clean_val:
            return None
        return SearchTerm(
            kind="type",
            value=clean_val,
            negated=negated,
            quoted=val_quoted,
            prefix=type_pre,
            raw=tok,
        )

    # 5. 일반 자유어 / 구문
    clean_val, val_quoted = _strip_outer_quotes(body_tok)
    if not clean_val:
        return None
    if not val_quoted and (clean_val in _BARE_OPERATOR_CHARS or not clean_val.strip("-")):
        return None
    return SearchTerm(
        kind="free",
        value=clean_val,
        negated=negated,
        quoted=val_quoted,
        raw=tok,
    )


def parse_search_clauses(search: Optional[str]) -> List[List[SearchTerm]]:
    """검색 문자열을 OR 절(내부는 AND 조건 리스트) 목록으로 파싱한다.

    규칙:
    - 큰따옴표 밖의 대문자 단독 토큰 `OR` 만 합집합 연산자로 인식한다.
    - 선행/후행/연속 `OR` 로 생기는 빈 절은 무시한다.
    """
    if not search or not isinstance(search, str) or not search.strip():
        return []
    clauses: List[List[SearchTerm]] = []
    current: List[SearchTerm] = []
    for raw_tok in _SEARCH_TOKEN_RE.findall(search.strip()):
        if raw_tok == "OR":
            if current:
                clauses.append(current)
                current = []
            continue
        parsed = _parse_single_token(raw_tok)
        if parsed is not None:
            current.append(parsed)
    if current:
        clauses.append(current)
    return clauses


def term_to_raw_token(term: SearchTerm) -> str:
    """SearchTerm 을 단일 질의 문자열 토큰으로 복원한다 (따옴표 보존)."""
    if term.kind == "scope" and term.scope == "meta":
        v = term.value
        core = f'"{v}"' if (term.quoted or " " in v) else v
        return f"-{core}" if term.negated else core
    return term.raw
