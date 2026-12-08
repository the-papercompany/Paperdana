"""
Paperdana Fulltext Router — 본문 색인 상태·검색 일치·문맥 목록 API.

계획서 docs/plan/261108-pdf_indexing_pipeline_fulltext_search_and_annotation_mirror_plan.md §6.3.
- 1단계: GET /api/fulltext/status
- 2단계: GET /api/papers/{paper_id}/search-hits, GET /api/fulltext/passages
- 3단계: GET /api/papers/{paper_id}/annotations
- 4단계: POST /api/fulltext/rebuild (3a)
- v0.10.1: GET /api/papers/{paper_id}/index-state (상세 화면 '본문 색인' 카드)
- v0.10.23: POST /api/fulltext/delete-index (3a, 색인을 껐을 때 색인 파일 지우기)
"""

from typing import Optional

from fastapi import APIRouter, HTTPException, Query, Request

from backend.database import get_paper_by_id, split_search_scopes, free_search_terms, memo_search_terms, get_index_file_size, reset_index_file
from backend.routers.common import verify_local_or_valid_token
from backend.search_query import parse_search_clauses
from backend.services.fulltext_indexer import get_fulltext_indexer, is_fulltext_enabled
from backend.services.fulltext_service import (
    fulltext_library_id, build_passages, paper_hits, paper_hits_for_clauses, memo_snippet_segments, list_paper_annotations, paper_index_state, _any_library_id,
)

router = APIRouter()


@router.get("/api/fulltext/status")
def get_fulltext_status():
    """색인 상태·통계·용량 (Level 2). 원격 노출 정책에 맞춰 파일 경로는 돌려주지 않는다."""
    st = get_fulltext_indexer().status()
    return {
        "enabled": st.get("enabled", True),
        "state": st.get("state", "idle"),
        "worker_running": st.get("worker_running", False),
        "total": st.get("total", 0),
        "indexed": st.get("indexed", 0),
        "no_text": st.get("no_text", 0),
        "encrypted": st.get("encrypted", 0),
        "failed": st.get("failed", 0),
        "missing": st.get("missing", 0),
        "pending": st.get("pending", 0),
        "pages": st.get("pages", 0),
        "annotations": st.get("annotations", 0),
        "size_bytes": st.get("size_bytes", 0),
        "last_pass_at": st.get("last_pass_at", ""),
        "rebuild_requested": st.get("rebuild_requested", False),
        "location": "host",
    }


@router.post("/api/fulltext/rebuild")
def rebuild_fulltext_index(request: Request):
    """현재 서재의 본문 색인을 새로 만든다 (Level 3a, CPU 를 많이 쓰는 대량 작업).

    색인 파일을 지우고 전 논문을 다시 색인한다. 실제 삭제·재색인은 작업자가 뒤에서 한다.
    """
    verify_local_or_valid_token(request)
    if not is_fulltext_enabled():
        raise HTTPException(status_code=409, detail="본문 색인이 꺼져 있습니다. '색인 사용'을 켠 뒤 다시 시도해 주세요.")
    indexer = get_fulltext_indexer()
    indexer.request_rebuild()
    return {"status": "accepted", "message": "전체 재색인을 시작했습니다. 완료될 때까지 본문 검색 결과가 일부 빠질 수 있습니다."}


@router.post("/api/fulltext/delete-index")
def delete_fulltext_index(request: Request):
    """현재 서재의 본문 색인 파일을 지운다 (후속 과제 B6, v0.10.23. Level 3a — 재색인과 같은 등급).

    색인을 껐을 때만 된다(켜져 있으면 작업자가 곧 다시 만들므로 409). 색인은 PDF 에서 언제든 다시 만들 수 있는
    캐시라 서재 DB·PDF 는 건드리지 않는다. 검색 요청이 파일을 잠깐 쥐고 있으면(Windows) 409 로 다시 시도를 안내한다.
    """
    verify_local_or_valid_token(request)
    if is_fulltext_enabled():
        raise HTTPException(status_code=409, detail="본문 색인이 켜져 있습니다. '색인 사용'을 끈 뒤 지워 주세요.")
    lib_id = _any_library_id()
    if not lib_id:
        raise HTTPException(status_code=409, detail="서재가 열려 있지 않습니다.")
    freed = get_index_file_size(lib_id)
    try:
        reset_index_file(lib_id)
    except OSError:
        raise HTTPException(status_code=409, detail="색인 파일을 쓰는 중이라 지우지 못했습니다. 잠시 뒤 다시 시도해 주세요.")
    if get_index_file_size(lib_id) > 0:
        raise HTTPException(status_code=409, detail="색인 파일을 쓰는 중이라 지우지 못했습니다. 잠시 뒤 다시 시도해 주세요.")
    return {"status": "deleted", "freed_bytes": freed}


@router.get("/api/papers/{paper_id}/search-hits")
def get_paper_search_hits(
    paper_id: int,
    q: str = Query("", description="검색 문자열 (목록 검색과 같은 문법)"),
    limit: Optional[int] = Query(None, ge=1, le=500),
):
    """논문 하나 안의 본문·주석·메모 일치 쪽 전체와 스니펫 (Level 2, 상한 없는 정확한 개수)."""
    paper = get_paper_by_id(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="논문을 찾을 수 없습니다.")
    lib_id = fulltext_library_id()
    clauses = parse_search_clauses(q)
    memo_terms = memo_search_terms(q)

    res = {
        "paper_id": paper_id, "body_places": 0, "same_page_places": 0, "annot_count": 0,
        "memo_count": 0, "hits": [], "more": False, "fulltext_ready": lib_id is not None
    }
    if lib_id and clauses:
        res = paper_hits_for_clauses(lib_id, paper, clauses, limit=limit)
        res.update({"paper_id": paper_id, "fulltext_ready": True, "memo_count": 0})

    if memo_terms and paper.get("notes"):
        memo_segs = memo_snippet_segments(paper["notes"], memo_terms)
        if memo_segs:
            res["hits"].append({
                "source": "memo",
                "page": 1,
                "logical_page": "메모",
                "same_page": True,
                "segments": memo_segs,
            })
            res["memo_count"] = 1

    return res


@router.get("/api/papers/{paper_id}/annotations")
def get_paper_annotations_route(paper_id: int):
    """PDF 주석 거울 목록 (Level 2): 쪽·종류·색·인용문·코멘트·논리 쪽. 색인이 낡았으면 PDF 에서 직접 읽는다."""
    paper = get_paper_by_id(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="논문을 찾을 수 없습니다.")
    return list_paper_annotations(paper)


@router.get("/api/papers/{paper_id}/index-state")
def get_paper_index_state(paper_id: int):
    """논문 하나의 본문 색인 상태 (Level 2): 상태·글자 있는 쪽·색인 일시. 파일 경로는 돌려주지 않는다."""
    paper = get_paper_by_id(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="논문을 찾을 수 없습니다.")
    return paper_index_state(paper)


@router.get("/api/fulltext/passages")
def get_fulltext_passages(
    search: Optional[str] = Query(None),
    search_scope: str = Query("all"),
    sort: str = Query("newest"),
    markers: Optional[str] = Query(None),
    marker_mode: str = Query("and"),
    collection_id: Optional[int] = Query(None),
    uncategorized: bool = Query(False),
    include_subcollections: bool = Query(True),
    include_missing: bool = Query(True),
    only_hidden: bool = Query(False),
    include_hidden: bool = Query(False),
    offset: int = Query(0, ge=0),
    limit: int = Query(20, ge=1, le=50),
):
    """인스펙터 문맥 목록 (Level 2): 목록과 같은 검색·필터·정렬로 본문·주석 일치 논문을 고르고 논문마다 상위 3곳."""
    return build_passages(
        search, search_scope, sort, offset, limit,
        markers=markers, marker_mode=marker_mode, collection_id=collection_id,
        uncategorized=uncategorized, include_subcollections=include_subcollections,
        include_missing=include_missing, only_hidden=only_hidden, include_hidden=include_hidden,
        summary=True,
    )
