"""
Paperdana Fulltext Service — 본문·주석 검색 실행, 결과 결합, 스니펫, 논리 쪽수.

계획서 docs/plan/261108-pdf_indexing_pipeline_fulltext_search_and_annotation_mirror_plan.md §6.

- 검색 범위: 'meta'(서지만) | 'all'(본문도 = 서지 + 본문 + 주석). 범위 접두어(m:/b:/h: 등)가 있으면 세그먼트보다 우선.
- 다중 검색어 판정 (§6.2): 같은 쪽 일치(모든 낱말이 한 쪽에) 우선, 논문 단위 일치(낱말이 서로 다른 쪽에)도 인정.
- '곳'은 쪽 단위: 한 쪽에 여러 번 나와도 1곳. 집계에는 상한이 없다 (0단계 PoC 수정).
- 스니펫은 HTML 없이 [{t, hit}] 조각으로 돌려준다.
"""

import json
import logging
import re
import unicodedata
from contextlib import closing
from typing import Any, Dict, List, Optional, Sequence, Tuple

from backend.config import get_or_create_library_id, is_library_setup_completed
from backend.database import (
    get_connection, list_papers, split_search_scopes, free_search_terms, memo_search_terms, get_meta_match_ids, open_index_connection,
)
from backend.db.fulltext_repo import ROWID_STRIDE, MAX_PAGE_NO
from backend.fulltext_normalizer import (
    HIT_END, HIT_START, SEP, build_match_query, fold_index_text, has_cjk,
    snippet_to_segments, term_to_match, normalize_meta_text,
)
from backend.search_query import INDEX_STATUS_VALUES, MEMO_SEARCH_PREFIXES, SearchTerm, parse_search_clauses
from backend.services.fulltext_indexer import is_fulltext_enabled

logger = logging.getLogger("paperdana.fulltext_service")

PAPER_LEVEL_MAX_TERMS = 4      # 이보다 낱말이 많으면 같은 쪽 일치만 본다
SNIPPET_TOKENS = 40
VALID_SCOPES = ("meta", "all")


# ------------------------------------------------------------------ 논리 쪽수
def logical_page(paper: Dict[str, Any], physical_page: int) -> int:
    """프런트 getLogicalPageNumber() 와 같은 규칙: page_offset 우선, 없으면 pages 첫 숫자 − 1 을 더한다."""
    phys = int(physical_page or 1)
    off = paper.get("page_offset")
    if off is not None and str(off).strip() != "":
        try:
            return phys + int(off)
        except (TypeError, ValueError):
            logger.debug("invalid page_offset %r", off)
    m = re.search(r"(\d+)", str(paper.get("pages") or ""))
    if m:
        start = int(m.group(1))
        if start > 0:
            return phys + start - 1
    return phys


# ------------------------------------------------------------------ 질의 조립
def _or_query(terms: Sequence[str], exact_flags: Optional[Sequence[bool]] = None) -> Optional[str]:
    flags = exact_flags if exact_flags is not None else [False] * len(terms)
    parts = [p for p in (term_to_match(t, exact=bool(ex)) for t, ex in zip(terms, flags)) if p]
    if not parts:
        return None
    return " OR ".join(f"({p})" for p in parts) if len(parts) > 1 else parts[0]


def _any_library_id() -> Optional[str]:
    """색인 사용 여부와 무관하게 현재 서재 id (꺼진 뒤에도 남아 있는 색인을 읽을 때)."""
    if not is_library_setup_completed():
        return None
    try:
        return get_or_create_library_id() or None
    except Exception as e:
        logger.debug("library id unavailable: %s", e)
        return None


def fulltext_library_id() -> Optional[str]:
    if not is_fulltext_enabled() or not is_library_setup_completed():
        return None
    try:
        return get_or_create_library_id() or None
    except Exception as e:
        logger.debug("library id unavailable: %s", e)
        return None


def _rows(conn, sql: str, params) -> List[Any]:
    try:
        return conn.execute(sql, params).fetchall()
    except Exception as e:  # 잘못된 질의·손상 색인은 '일치 없음'으로 다룬다
        logger.debug("fulltext query failed: %s", e)
        return []


# ------------------------------------------------------------------ 서재 전체 검색
def search_fulltext_terms(
    lib_id: str,
    term_specs: Sequence[Tuple[str, bool]],
    scope: str,
    with_score: bool = False,
) -> Dict[int, Dict[str, Any]]:
    """본문(body)·주석(annot)·둘 다(all) 에서 (낱말, exact) 목록에 일치하는 논문별 집계."""
    cleaned: List[Tuple[str, bool]] = [(t, bool(ex)) for t, ex in term_specs if t and t.strip()]
    if not cleaned:
        return {}
    terms = [t for t, _ in cleaned]
    flags = [ex for _, ex in cleaned]
    out: Dict[int, Dict[str, Any]] = {}

    def _entry(pid: int) -> Dict[str, Any]:
        return out.setdefault(pid, {"body_places": 0, "same_page_places": 0, "same_page": False,
                                    "annot_count": 0, "best_score": None})

    try:
        conn_ctx = closing(open_index_connection(lib_id, create_if_missing=False, read_only=True))
    except FileNotFoundError:
        return out

    with conn_ctx as conn:
        if scope in ("body", "all"):
            score_col = ", rank" if with_score else ""
            and_q = build_match_query(terms, flags)
            same_pages: Dict[int, set] = {}
            scores: Dict[int, float] = {}
            if and_q:
                for r in _rows(conn, f"SELECT rowid{score_col} FROM page_fts WHERE page_fts MATCH ?", (and_q,)):
                    pid = int(r[0]) // ROWID_STRIDE
                    same_pages.setdefault(pid, set()).add(int(r[0]))
                    if with_score:
                        scores[pid] = min(scores.get(pid, 0.0), float(r[1]))
            any_pages: Dict[int, set] = {pid: set(v) for pid, v in same_pages.items()}
            if len(cleaned) > 1 and len(cleaned) <= PAPER_LEVEL_MAX_TERMS:
                per_term: List[Dict[int, set]] = []
                for t, ex in cleaned:
                    q = build_match_query([t], [ex])
                    if not q:
                        continue
                    d: Dict[int, set] = {}
                    for r in _rows(conn, f"SELECT rowid{score_col} FROM page_fts WHERE page_fts MATCH ?", (q,)):
                        pid = int(r[0]) // ROWID_STRIDE
                        d.setdefault(pid, set()).add(int(r[0]))
                        if with_score and pid not in same_pages:
                            scores[pid] = min(scores.get(pid, 0.0), float(r[1]))
                    per_term.append(d)
                if per_term:
                    common = set.intersection(*(set(d.keys()) for d in per_term))
                    for pid in common:
                        u = any_pages.setdefault(pid, set())
                        for d in per_term:
                            u |= d.get(pid, set())
            for pid, pages in any_pages.items():
                e = _entry(pid)
                e["body_places"] = len(pages)
                e["same_page_places"] = len(same_pages.get(pid, ()))
                e["same_page"] = pid in same_pages
                if with_score and pid in scores:
                    e["best_score"] = round(scores[pid], 4)

        if scope in ("annot", "all"):
            and_q = build_match_query(terms, flags)
            if and_q:
                ids = [int(r[0]) for r in _rows(conn, "SELECT rowid FROM annot_fts WHERE annot_fts MATCH ?", (and_q,))]
                if ids:
                    for r in _rows(conn, "SELECT paper_id, count(*) FROM annotations WHERE id IN (SELECT value FROM json_each(?)) GROUP BY paper_id", (json.dumps(ids),)):
                        _entry(int(r[0]))["annot_count"] = int(r[1])
    return out


def search_fulltext(lib_id: str, terms: Sequence[str], scope: str, with_score: bool = False) -> Dict[int, Dict[str, Any]]:
    """본문(body)·주석(annot)·둘 다(all) 에서 낱말에 일치하는 논문별 집계 (기본 접두어/구문 규칙)."""
    return search_fulltext_terms(lib_id, [(t, False) for t in terms if t and t.strip()], scope, with_score)


# ------------------------------------------------------------------ 논문 하나의 일치 목록
def paper_hits_for_groups(
    lib_id: str,
    paper: Dict[str, Any],
    term_groups: Sequence[Sequence[Tuple[str, bool]]],
    scope: str = "all",
    limit: Optional[int] = None,
) -> Dict[str, Any]:
    """OR 로 묶인 AND-낱말 그룹들에 대해 논문 하나 안의 일치 쪽·주석 전체와 스니펫을 반환한다."""
    pid = int(paper["id"])
    groups: List[List[Tuple[str, bool]]] = []
    for g in term_groups:
        cg = [(t.strip(), bool(ex)) for t, ex in g if t and t.strip()]
        if cg:
            groups.append(cg)
    result: Dict[str, Any] = {"body_places": 0, "same_page_places": 0, "annot_count": 0, "hits": [], "more": False}
    if not groups:
        return result

    lo, hi = pid * ROWID_STRIDE, pid * ROWID_STRIDE + MAX_PAGE_NO
    hits: List[Dict[str, Any]] = []
    try:
        conn_ctx = closing(open_index_connection(lib_id, create_if_missing=False, read_only=True))
    except FileNotFoundError:
        return result

    with conn_ctx as conn:
        if scope in ("body", "all"):
            satisfied_body_terms: List[Tuple[str, bool]] = []
            seen_bt: set = set()
            same_rowids: set = set()
            for g in groups:
                g_terms = [t for t, _ in g]
                g_flags = [ex for _, ex in g]
                and_q = build_match_query(g_terms, g_flags)
                g_same = {
                    int(r[0]) for r in _rows(
                        conn,
                        "SELECT rowid FROM page_fts WHERE page_fts MATCH ? AND rowid BETWEEN ? AND ?",
                        (and_q, lo, hi),
                    )
                } if and_q else set()
                group_ok = bool(g_same)
                if not group_ok and len(g) <= PAPER_LEVEL_MAX_TERMS:
                    present = 0
                    for t, ex in g:
                        q = build_match_query([t], [ex])
                        if q and _rows(conn, "SELECT 1 FROM page_fts WHERE page_fts MATCH ? AND rowid BETWEEN ? AND ? LIMIT 1", (q, lo, hi)):
                            present += 1
                    group_ok = present == len(g)
                if group_ok:
                    same_rowids |= g_same
                    for pair in g:
                        if pair not in seen_bt:
                            seen_bt.add(pair)
                            satisfied_body_terms.append(pair)

            if satisfied_body_terms:
                or_q = _or_query([t for t, _ in satisfied_body_terms], [ex for _, ex in satisfied_body_terms])
                body_rows = _rows(
                    conn,
                    f"SELECT rowid, snippet(page_fts, 0, '{HIT_START}', '{HIT_END}', '…', {SNIPPET_TOKENS}) "
                    "FROM page_fts WHERE page_fts MATCH ? AND rowid BETWEEN ? AND ?",
                    (or_q, lo, hi),
                ) if or_q else []
                for rowid, snip in body_rows:
                    page = int(rowid) % ROWID_STRIDE
                    hits.append({"source": "body", "page": page, "logical_page": logical_page(paper, page),
                                 "same_page": int(rowid) in same_rowids, "segments": snippet_to_segments(snip)})
                result["body_places"] = len(body_rows)
                result["same_page_places"] = len(same_rowids)

        if scope in ("annot", "all"):
            satisfied_annot_terms: List[Tuple[str, bool]] = []
            seen_at: set = set()
            for g in groups:
                and_q = build_match_query([t for t, _ in g], [ex for _, ex in g])
                if and_q and _rows(
                    conn,
                    "SELECT 1 FROM annot_fts JOIN annotations a ON a.id = annot_fts.rowid WHERE annot_fts MATCH ? AND a.paper_id = ? LIMIT 1",
                    (and_q, pid),
                ):
                    for pair in g:
                        if pair not in seen_at:
                            seen_at.add(pair)
                            satisfied_annot_terms.append(pair)
            if satisfied_annot_terms:
                annot_or_q = _or_query([t for t, _ in satisfied_annot_terms], [ex for _, ex in satisfied_annot_terms])
                rows = _rows(
                    conn,
                    f"SELECT a.id, a.page_no, a.kind, a.color, snippet(annot_fts, 0, '{HIT_START}', '{HIT_END}', '…', {SNIPPET_TOKENS}) "
                    "FROM annot_fts JOIN annotations a ON a.id = annot_fts.rowid "
                    "WHERE annot_fts MATCH ? AND a.paper_id = ?",
                    (annot_or_q, pid),
                ) if annot_or_q else []
                for _, page, kind, color, snip in rows:
                    hits.append({"source": "annot", "page": int(page), "logical_page": logical_page(paper, int(page)),
                                 "kind": kind, "color": color, "same_page": True,
                                 "segments": snippet_to_segments(snip)})
                result["annot_count"] = len(rows)

    hits.sort(key=lambda h: (0 if h.get("same_page") else 1, h["page"], 0 if h["source"] == "body" else 1))
    result["hits"] = hits[:limit] if limit else hits
    result["more"] = bool(limit and len(hits) > limit)
    return result


def paper_hits(lib_id: str, paper: Dict[str, Any], terms: Sequence[str], scope: str = "all",
               limit: Optional[int] = None, exact_flags: Optional[Sequence[bool]] = None) -> Dict[str, Any]:
    """논문 하나 안의 일치 쪽·주석 전체와 스니펫 (상한 없음). limit 은 돌려줄 hits 개수만 자른다."""
    cleaned = [(t, bool(ex)) for t, ex in zip(terms, exact_flags if exact_flags is not None else [False] * len(terms)) if t and t.strip()]
    return paper_hits_for_groups(lib_id, paper, [cleaned] if cleaned else [], scope=scope, limit=limit)


def _clause_body_term_groups(clauses: Sequence[Sequence[SearchTerm]]) -> Tuple[List[List[Tuple[str, bool]]], str]:
    """검색 절 목록에서 본문/주석 스니펫 하이라이트용 긍정 그룹과 유효 범위를 추출한다."""
    groups: List[List[Tuple[str, bool]]] = []
    has_body = False
    has_annot = False
    for c in clauses:
        b = [(t.value, t.quoted) for t in c if not t.negated and t.kind == "scope" and t.scope == "body"]
        a = [(t.value, t.quoted) for t in c if not t.negated and t.kind == "scope" and t.scope == "annot"]
        f = [(t.value, t.quoted) for t in c if not t.negated and t.kind == "free"]
        if b:
            has_body = True
        if a:
            has_annot = True
        g = b + a if (b or a) else f
        if g:
            groups.append(g)
    eff_scope = "body" if (has_body and not has_annot) else ("annot" if (has_annot and not has_body) else "all")
    return groups, eff_scope


def paper_hits_for_clauses(
    lib_id: str,
    paper: Dict[str, Any],
    clauses: Sequence[Sequence[SearchTerm]],
    limit: Optional[int] = None,
) -> Dict[str, Any]:
    """파싱된 검색 절(OR / - / 정확구문 포함) 기준으로 논문 하나의 본문·주석 일치를 구한다."""
    groups, eff_scope = _clause_body_term_groups(clauses)
    return paper_hits_for_groups(lib_id, paper, groups, scope=eff_scope, limit=limit)


def _merge_search_hits(target: Dict[int, Dict[str, Any]], incoming: Dict[int, Dict[str, Any]]) -> None:
    for pid, e in incoming.items():
        cur = target.get(pid)
        if cur is None:
            target[pid] = dict(e)
            continue
        cur["body_places"] = max(int(cur.get("body_places") or 0), int(e.get("body_places") or 0))
        cur["same_page_places"] = max(int(cur.get("same_page_places") or 0), int(e.get("same_page_places") or 0))
        cur["same_page"] = bool(cur.get("same_page")) or bool(e.get("same_page"))
        cur["annot_count"] = max(int(cur.get("annot_count") or 0), int(e.get("annot_count") or 0))
        s_new = e.get("best_score")
        s_cur = cur.get("best_score")
        if s_new is not None:
            cur["best_score"] = s_new if s_cur is None else min(s_cur, s_new)


def _resolve_index_ids(conn, index_terms: Sequence[SearchTerm]) -> Tuple[Optional[set], set]:
    """절 내 긍정/부정 색인 상태 조건을 (필수 id 집합 or None, 제외 id 집합) 으로 푼다."""
    from backend.database import get_doc_ids_by_status
    req_ids: Optional[set] = None
    exc_ids: set = set()
    for term in index_terms:
        if not term.negated:
            if term.invalid:
                return set(), exc_ids
            statuses = list(INDEX_STATUS_VALUES.get(term.value, ()))
            ids = set(get_doc_ids_by_status(conn, statuses)) if conn and statuses else set()
            req_ids = ids if req_ids is None else (req_ids & ids)
        else:
            if not term.invalid and conn:
                statuses = list(INDEX_STATUS_VALUES.get(term.value, ()))
                if statuses:
                    exc_ids.update(get_doc_ids_by_status(conn, statuses))
    return req_ids, exc_ids


# ------------------------------------------------------------------ 목록 검색 파이프라인
def execute_paper_search(search: Optional[str], search_scope: str = "meta", sort_by: str = "newest",
                         **list_kwargs: Any) -> Dict[str, Any]:
    """GET /api/papers 와 문맥 목록이 함께 쓰는 검색 파이프라인 (B6-나: - 제외 · OR · "정확 일치" 지원).

    반환: {"papers": [...], "hits": {pid: 집계}, "terms": [본문용 낱말], "scope": 실제 적용 범위,
           "fulltext_ready": bool, "has_scope_prefix": bool}
    """
    scope = search_scope if search_scope in VALID_SCOPES else "meta"
    clauses = parse_search_clauses(search)
    has_scope_any = any(t.kind == "scope" for c in clauses for t in c)
    lib_id = fulltext_library_id() if clauses else None
    has_index_any = any(t.kind == "index" for c in clauses for t in c)
    status_lib_id = lib_id or (_any_library_id() if has_index_any else None)
    hits: Dict[int, Dict[str, Any]] = {}
    want_score = sort_by == "relevance"

    if not clauses:
        papers = list_papers(search=None, sort_by=("newest" if want_score else sort_by), **list_kwargs)
        for p in papers:
            p["notes_hit"] = False
        return {"papers": papers, "hits": hits, "terms": [], "memo_terms": [], "scope": scope,
                "fulltext_ready": lib_id is not None, "has_scope_prefix": False}

    # 긍정 본문·주석·자유어 목록 (문맥 목록·하이라이트 호환용)
    body_terms: List[str] = []
    seen_body: set = set()
    for c in clauses:
        c_scope_terms = [t.value for t in c if not t.negated and t.kind == "scope" and t.scope in ("body", "annot")]
        c_pick = c_scope_terms if c_scope_terms else (
            [t.value for t in c if not t.negated and t.kind == "free"] if scope == "all" else []
        )
        for v in c_pick:
            if v not in seen_body:
                seen_body.add(v)
                body_terms.append(v)

    idx_conn = None
    if status_lib_id and has_index_any:
        try:
            idx_conn = open_index_connection(status_lib_id, create_if_missing=False, read_only=True)
        except Exception as e:
            logger.debug("index status connection failed: %s", e)

    effective = "prefix" if has_scope_any else scope
    meta_hit_ids: set = set()
    matched_ids: set = set()

    try:
        # 단일 절이면서 OR/제외 fulltext 가 없는 단순 경로라도 동일 로직으로 처리 가능 (단일 호출 유지)
        single_clause_papers: Optional[List[Dict[str, Any]]] = None
        for idx_c, clause in enumerate(clauses):
            pos_body = [t for t in clause if t.kind == "scope" and t.scope == "body" and not t.negated]
            neg_body = [t for t in clause if t.kind == "scope" and t.scope == "body" and t.negated]
            pos_annot = [t for t in clause if t.kind == "scope" and t.scope == "annot" and not t.negated]
            neg_annot = [t for t in clause if t.kind == "scope" and t.scope == "annot" and t.negated]
            pos_meta_scope = [t for t in clause if t.kind == "scope" and t.scope == "meta" and not t.negated]
            pos_free = [t for t in clause if t.kind == "free" and not t.negated]
            neg_free = [t for t in clause if t.kind == "free" and t.negated]
            index_terms = [t for t in clause if t.kind == "index"]

            has_pos_scope = bool(pos_body or pos_annot or pos_meta_scope)
            req_set: Optional[set] = None
            exc_set: set = set()
            clause_hits: Dict[int, Dict[str, Any]] = {}
            union_ids: Optional[List[int]] = None

            if pos_body:
                h = search_fulltext_terms(lib_id, [(t.value, t.quoted) for t in pos_body], "body", want_score) if lib_id else {}
                req_set = set(h.keys())
                _merge_search_hits(clause_hits, h)
            if pos_annot:
                h = search_fulltext_terms(lib_id, [(t.value, t.quoted) for t in pos_annot], "annot", want_score) if lib_id else {}
                req_set = set(h.keys()) if req_set is None else (req_set & set(h.keys()))
                for pid, e in h.items():
                    clause_hits.setdefault(pid, e)["annot_count"] = e["annot_count"]

            if index_terms:
                st_req, st_exc = _resolve_index_ids(idx_conn, index_terms)
                if st_req is not None:
                    req_set = st_req if req_set is None else (req_set & st_req)
                exc_set.update(st_exc)

            if lib_id:
                for nt in neg_body:
                    exc_set.update(search_fulltext_terms(lib_id, [(nt.value, nt.quoted)], "body").keys())
                for nt in neg_annot:
                    exc_set.update(search_fulltext_terms(lib_id, [(nt.value, nt.quoted)], "annot").keys())

            if (not has_pos_scope) and scope == "all" and lib_id:
                if pos_free:
                    h = search_fulltext_terms(lib_id, [(t.value, t.quoted) for t in pos_free], "all", want_score)
                    _merge_search_hits(clause_hits, h)
                    union_ids = sorted(h.keys())
                for nt in neg_free:
                    exc_set.update(search_fulltext_terms(lib_id, [(nt.value, nt.quoted)], "all").keys())

            req_list = sorted(req_set) if req_set is not None else None
            exc_list = sorted(exc_set) if exc_set else None

            if len(clauses) == 1:
                single_clause_papers = list_papers(
                    clauses=[clause],
                    sort_by=("newest" if want_score else sort_by),
                    fulltext_union_ids=union_ids,
                    required_ids=req_list,
                    excluded_ids=exc_list,
                    **list_kwargs,
                )
                _merge_search_hits(hits, clause_hits)
                if clause_hits and pos_free:
                    meta_hit_ids.update(get_meta_match_ids(pos_free))
            else:
                eval_kwargs = {k: v for k, v in list_kwargs.items() if k not in ("summary", "limit", "offset")}
                c_papers = list_papers(
                    clauses=[clause],
                    sort_by="newest",
                    summary=True,
                    fulltext_union_ids=union_ids,
                    required_ids=req_list,
                    excluded_ids=exc_list,
                    **eval_kwargs,
                )
                c_ids = {int(p["id"]) for p in c_papers}
                matched_ids.update(c_ids)
                filtered_hits = {pid: e for pid, e in clause_hits.items() if pid in c_ids}
                _merge_search_hits(hits, filtered_hits)
                if filtered_hits and pos_free:
                    meta_hit_ids.update(get_meta_match_ids(pos_free))
                elif not filtered_hits and c_ids:
                    meta_hit_ids.update(c_ids)
    finally:
        if idx_conn is not None:
            idx_conn.close()

    if len(clauses) == 1:
        papers = single_clause_papers if single_clause_papers is not None else []
    else:
        papers = list_papers(
            search=None,
            sort_by=("newest" if want_score else sort_by),
            required_ids=sorted(matched_ids),
            **list_kwargs,
        )

    memo_terms = memo_search_terms(search)
    if memo_terms:
        norm_memo_terms = [normalize_meta_text(t) for t in memo_terms if t]
        for p in papers:
            notes = p.get("notes") or ""
            if not notes:
                p["notes_hit"] = False
                continue
            norm_notes = normalize_meta_text(notes)
            p["notes_hit"] = any(nt and nt in norm_notes for nt in norm_memo_terms)
    else:
        for p in papers:
            p["notes_hit"] = False

    _attach_abstract_hit_snippets(papers, clauses)

    for p in papers:
        h = hits.get(int(p["id"]))
        if h:
            h["meta_hit"] = int(p["id"]) in meta_hit_ids
            p["search_hits"] = h

    if want_score:
        def _rank(p):
            h = p.get("search_hits") or {}
            meta = 0 if (not h or h.get("meta_hit")) else 1
            level = 0 if h.get("same_page") else (1 if h.get("body_places") else 2)
            score = h.get("best_score")
            return (meta, level, score if score is not None else 0.0, -int(h.get("annot_count") or 0))
        papers.sort(key=_rank)

    return {"papers": papers, "hits": hits, "terms": body_terms, "memo_terms": memo_terms, "scope": effective,
            "fulltext_ready": lib_id is not None, "has_scope_prefix": has_scope_any}


def _attach_abstract_hit_snippets(papers: List[Dict[str, Any]], clauses: Sequence[Sequence[SearchTerm]]) -> None:
    """요약 목록(summary=True)에서 생략된 초록(abstract)이 검색어와 일치하면 짧은 문맥 스니펫만 덧붙인다."""
    if not papers or not clauses:
        return
    meta_terms: List[str] = []
    seen_terms: set = set()
    for clause in clauses:
        for term in clause:
            if term.negated:
                continue
            if term.kind == "free" or (term.kind == "scope" and term.scope == "meta"):
                val = (term.value or "").strip()
                if val and val not in seen_terms:
                    seen_terms.add(val)
                    meta_terms.append(val)
    if not meta_terms:
        return

    norm_terms = [normalize_meta_text(t) for t in meta_terms if t]
    norm_terms = [nt for nt in norm_terms if nt]
    if not norm_terms:
        return

    # summary=True 응답은 abstract 본문을 싣지 않으므로 has_abstract=1 인 행만 일괄 조회
    need_ids = [
        int(p["id"]) for p in papers
        if p.get("has_abstract") and not p.get("abstract")
    ]
    abs_map: Dict[int, str] = {}
    if need_ids:
        try:
            with closing(get_connection()) as conn:
                for start in range(0, len(need_ids), 500):
                    chunk = need_ids[start:start + 500]
                    ph = ",".join("?" * len(chunk))
                    rows = conn.execute(
                        f"SELECT id, abstract FROM papers WHERE id IN ({ph})",
                        chunk,
                    ).fetchall()
                    for r in rows:
                        if r["abstract"]:
                            abs_map[int(r["id"])] = str(r["abstract"])
        except Exception as e:
            logger.debug("abstract hit lookup failed: %s", e)

    for p in papers:
        abs_text = p.get("abstract") or abs_map.get(int(p["id"])) or ""
        if not abs_text:
            continue
        norm_abs = normalize_meta_text(abs_text)
        if not any(nt in norm_abs for nt in norm_terms):
            continue
        segs = memo_snippet_segments(abs_text, meta_terms, max_chars=96)
        if segs:
            p["abstract_hit_snippet"] = "".join(s.get("t", "") for s in segs).strip()
        else:
            clean = " ".join(abs_text.split())
            p["abstract_hit_snippet"] = clean[:96] + ("..." if len(clean) > 96 else "")


def memo_snippet_segments(notes: str, terms: Sequence[str], max_chars: int = 120) -> List[Dict[str, Any]]:
    """메모 텍스트에서 검색어 일치 위치 주변의 스니펫을 [{t, hit}] 조각으로 반환한다."""
    if not notes or not terms:
        return []
    clean_notes = " ".join(notes.split())
    if not clean_notes:
        return []
    lower_notes = clean_notes.lower()
    best_idx = -1
    best_len = 0
    for t in terms:
        t_clean = (t or "").strip().lower()
        if not t_clean:
            continue
        idx = lower_notes.find(t_clean)
        if idx != -1 and (best_idx == -1 or idx < best_idx):
            best_idx = idx
            best_len = len(t_clean)

    if best_idx == -1:
        # 공백 무시(CJK)·이체자·NFKC 정규화 형태로 일치 위치를 찾되, 원문(clean_notes)의 정확한 오프셋을 매핑한다 (DAT-P2-03)
        folded_pieces: List[str] = []
        folded_spans: List[Tuple[int, int]] = []
        for idx_c, ch in enumerate(clean_notes):
            if ch in (SEP, HIT_START, HIT_END, "\u00ad"):
                continue
            fc = fold_index_text(unicodedata.normalize("NFKC", ch)).casefold()
            if not fc:
                continue
            for sub_ch in fc:
                folded_pieces.append(sub_ch)
                folded_spans.append((idx_c, idx_c + 1))
        folded_notes = "".join(folded_pieces)

        if folded_notes:
            for t in terms:
                t_clean = (t or "").strip()
                if not t_clean:
                    continue
                t_sub = normalize_meta_text(t_clean)
                if not t_sub:
                    continue
                tokens = [tok for tok in t_sub.split() if tok]
                if not tokens:
                    continue
                if has_cjk(t_sub):
                    token_pats = [r"\s*".join(re.escape(c) for c in tok) for tok in tokens]
                    pat = r"\s*".join(token_pats)
                else:
                    token_pats = [re.escape(tok) for tok in tokens]
                    pat = r"\s+".join(token_pats)
                m = re.search(pat, folded_notes)
                if m and m.end() > m.start():
                    orig_start = folded_spans[m.start()][0]
                    orig_end = folded_spans[m.end() - 1][1]
                    if best_idx == -1 or orig_start < best_idx:
                        best_idx = orig_start
                        best_len = orig_end - orig_start

    if best_idx == -1:
        return []

    start = max(0, best_idx - 30)
    end = min(len(clean_notes), best_idx + best_len + 50)

    prefix = ("…" if start > 0 else "") + clean_notes[start:best_idx]
    hit_text = clean_notes[best_idx:best_idx + best_len]
    suffix = clean_notes[best_idx + best_len:end] + ("…" if end < len(clean_notes) else "")

    segments: List[Dict[str, Any]] = []
    if prefix:
        segments.append({"t": prefix, "hit": False})
    if hit_text:
        segments.append({"t": hit_text, "hit": True})
    if suffix:
        segments.append({"t": suffix, "hit": False})
    return segments


def build_passages(search: Optional[str], search_scope: str, sort_by: str, offset: int, limit: int,
                   per_paper: int = 3, **list_kwargs: Any) -> Dict[str, Any]:
    """인스펙터 문맥 목록: 검색 결과 중 본문·주석·메모에 일치한 논문을 목록 순서대로, 논문마다 상위 per_paper 곳."""
    res = execute_paper_search(search, search_scope, sort_by, **list_kwargs)
    lib_id = fulltext_library_id()
    clauses = parse_search_clauses(search)
    matched = [p for p in res["papers"] if p.get("search_hits") or p.get("notes_hit")]
    window = matched[offset:offset + limit]
    items = []
    for p in window:
        hits = []
        body_places = 0
        same_page_places = 0
        annot_count = 0
        memo_count = 0
        more = False
        if lib_id and clauses:
            ph = paper_hits_for_clauses(lib_id, p, clauses, limit=per_paper)
            body_places = ph["body_places"]
            same_page_places = ph["same_page_places"]
            annot_count = ph["annot_count"]
            hits.extend(ph["hits"])
            more = ph["more"]

        if p.get("notes_hit") and res.get("memo_terms") and p.get("notes"):
            memo_segs = memo_snippet_segments(p["notes"], res["memo_terms"])
            if memo_segs:
                hits.append({
                    "source": "memo",
                    "page": 1,
                    "logical_page": "메모",
                    "same_page": True,
                    "segments": memo_segs,
                })
                memo_count = 1

        items.append({
            "paper_id": p["id"], "title": p.get("title") or p.get("filename"),
            "authors": p.get("authors") or "", "year": p.get("year") or "",
            # v0.10.2: 서가 카드와 같은 학술지 권(호) 표기 (목록 API 가 만든 journal_cite 를 그대로)
            "journal_cite": p.get("journal_cite") or "",
            "body_places": body_places, "same_page_places": same_page_places,
            "annot_count": annot_count, "memo_count": memo_count,
            "hits": hits, "more": more,
        })
    return {
        "total_results": len(res["papers"]),
        "fulltext_papers": len(matched),
        "meta_only": len(res["papers"]) - len(matched),
        "offset": offset, "limit": limit, "items": items,
        "next_offset": offset + limit if offset + limit < len(matched) else None,
        "fulltext_ready": res["fulltext_ready"], "scope": res["scope"],
    }


# ------------------------------------------------------------------ 주석 거울 (3단계, 계획 §5.7·§7.4·§8)
ANNOT_READ_LOCK_WAIT_SEC = 5.0


def _parse_annot_rect(raw: Any) -> Optional[List[float]]:
    """annotations.rect(JSON 문자열 또는 4-시퀀스)를 [x0, y0, x1, y1] 실수 4개로 정규화한다."""
    vals = raw
    if isinstance(raw, str):
        s = raw.strip()
        if not s:
            return None
        try:
            vals = json.loads(s)
        except ValueError:
            return None
    if not isinstance(vals, (list, tuple)) or len(vals) != 4:
        return None
    try:
        x0, y0, x1, y1 = (round(float(v), 2) for v in vals)
    except (TypeError, ValueError):
        return None
    if x1 < x0 or y1 < y0 or (x0 == 0 and y0 == 0 and x1 == 0 and y1 == 0):
        return None
    return [x0, y0, x1, y1]


def _annot_view(paper: Dict[str, Any], a: Dict[str, Any]) -> Dict[str, Any]:
    page = int(a.get("page_no") or 0)
    return {
        "page": page,
        "logical_page": logical_page(paper, page) if page > 0 else page,
        "kind": str(a.get("kind") or "other"),
        "color": str(a.get("color") or ""),
        "quote": str(a.get("quote") or ""),
        "comment": str(a.get("comment") or ""),
        "author": str(a.get("author") or ""),
        "modified": str(a.get("pdf_modified") or a.get("pdf_created") or ""),
        "rect": _parse_annot_rect(a.get("rect")),
    }


def _sort_annots(items: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    return sorted(items, key=lambda a: (int(a.get("page_no") or 0), float(a.get("y_order") or 0)))


def extract_annotations_from_pdf(path) -> Optional[List[Dict[str, Any]]]:
    """PDF 파일에서 전 쪽 주석을 직접 읽는다. 바이트는 LIBRARY_WRITE_LOCK 안에서 짧게 읽는다.

    색인이 꺼졌거나 아직 없을 때의 대체 경로이자 주석 저장 직후 거울 갱신에 쓴다.
    LIBRARY_WRITE_LOCK 은 RLock 이라 PUT /pdf 처럼 이미 락을 잡은 스레드에서 불러도 된다. bytes 도 받는다.
    """
    from backend.pdf_index_extractor import extract, STATUS_FAILED, STATUS_ENCRYPTED
    from backend.config import LIBRARY_WRITE_LOCK

    source = path
    if not isinstance(path, (bytes, bytearray)):
        if not LIBRARY_WRITE_LOCK.acquire(timeout=ANNOT_READ_LOCK_WAIT_SEC):
            return None
        try:
            source = path.read_bytes()
        except OSError as e:
            logger.debug("annotation source read failed: %s", e)
            return None
        finally:
            LIBRARY_WRITE_LOCK.release()
    res = extract(source, mode="annots")
    if res.status in (STATUS_FAILED, STATUS_ENCRYPTED):
        return None
    return [vars(a) for a in res.annotations]


def refresh_annotation_mirror(paper_id: int, annots: Sequence[Dict[str, Any]]) -> bool:
    """주석 저장 직후 색인 DB 의 주석 행만 바꾼다. 색인이 꺼져 있으면 아무것도 하지 않는다."""
    from backend.database import index_session, replace_paper_annotations

    lib_id = fulltext_library_id()
    if not lib_id:
        return False
    try:
        with index_session(lib_id) as conn:
            replace_paper_annotations(conn, int(paper_id), list(annots))
        return True
    except Exception as e:  # 거울 갱신 실패는 저장을 막지 않는다 (작업자가 곧 다시 색인한다)
        logger.warning("annotation mirror refresh failed for paper #%s: %s", paper_id, e)
        return False


def list_paper_annotations(paper: Dict[str, Any]) -> Dict[str, Any]:
    """논문 하나의 주석 목록. 색인이 최신이면 색인에서, 아니면 PDF 에서 직접 읽는다."""
    from backend.database import get_doc_state, get_paper_annotations
    from backend.services.fulltext_indexer import _file_key, _resolve_pdf

    pid = int(paper["id"])
    rows: Optional[List[Dict[str, Any]]] = None
    source = "index"
    index_status = ""
    lib_id = fulltext_library_id()
    if lib_id:
        try:
            with closing(open_index_connection(lib_id, create_if_missing=False, read_only=True)) as conn:
                st = get_doc_state(conn, pid)
                if st and st.get("file_hash") == _file_key(paper):
                    index_status = str(st.get("status") or "")
                if st and st.get("status") not in ("missing", "failed") and st.get("file_hash") == _file_key(paper):
                    rows = get_paper_annotations(conn, pid)
        except Exception as e:
            logger.debug("annotation index read failed: %s", e)
    if rows is None:
        source = "pdf"
        path = _resolve_pdf(paper)
        rows = extract_annotations_from_pdf(path) if path is not None else None
        if rows is None:
            return {"paper_id": pid, "count": 0, "source": "none", "annotations": [], "available": False,
                    "index_status": index_status}
    items = [_annot_view(paper, a) for a in _sort_annots(rows)]
    # index_status: 색인이 이 파일 기준으로 최신일 때만 indexed|no_text|encrypted|failed, 아니면 '' (상세 화면 예외 한 줄용)
    return {"paper_id": pid, "count": len(items), "source": source, "annotations": items, "available": True,
            "index_status": index_status}


def paper_index_state(paper: Dict[str, Any]) -> Dict[str, Any]:
    """상세 화면 '본문 색인' 카드 (v0.10.1): 이 논문 PDF 의 색인 상태 한 벌.

    state: indexed | no_text | encrypted | failed | pending(아직 안 했거나 파일·추출기가 바뀜) | no_pdf
    enabled 가 False 면 화면은 '색인 꺼짐'을 함께 보여 주고, 남아 있는 마지막 색인 값을 그대로 쓴다.
    """
    from backend.database import get_doc_state
    from backend.pdf_index_extractor import EXTRACTOR_VERSION
    from backend.services.fulltext_indexer import _file_key, _resolve_pdf

    pid = int(paper["id"])
    enabled = is_fulltext_enabled()
    out: Dict[str, Any] = {"paper_id": pid, "enabled": enabled, "state": "pending", "page_count": 0,
                           "text_pages": 0, "indexed_at": "", "error": ""}
    if not paper.get("filepath") or paper.get("is_missing") or _resolve_pdf(paper) is None:
        out["state"] = "no_pdf"
        return out
    lib_id = _any_library_id()
    if not lib_id:
        return out
    try:
        with closing(open_index_connection(lib_id, create_if_missing=False, read_only=True)) as conn:
            st = get_doc_state(conn, pid)
    except Exception as e:
        logger.debug("index state read failed: %s", e)
        return out
    if not st or st.get("file_hash") != _file_key(paper) or st.get("status") == "missing":
        return out
    if int(st.get("extractor_version") or 0) != EXTRACTOR_VERSION and enabled:
        return out
    out.update({
        "state": str(st.get("status") or "pending"),
        "page_count": int(st.get("page_count") or 0),
        "text_pages": int(st.get("text_pages") or 0),
        "indexed_at": str(st.get("indexed_at") or ""),
        "error": str(st.get("error") or "")[:200] if st.get("status") == "failed" else "",
    })
    return out
