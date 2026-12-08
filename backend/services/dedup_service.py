"""
Paperdana Content-Aware Deduplication Engine & Cleaner Service
Implements Tier 1 (Binary Hash), Tier 2 (Text Fingerprint Cross-Match),
and Tier 3 (Biblio Fingerprint) matching with smart recommendations and lossless asset merging.
Strictly adheres to docs/plan/261017-content_aware_deduplication_engine_and_cleaner_plan.md.
"""

import difflib
import hashlib
import json
import logging
import os
import re
import shutil
from datetime import datetime
from pathlib import Path
from typing import Dict, Any, List, Optional, Set, Tuple
from collections import defaultdict

import uuid
import pymupdf as fitz

from backend.config import PAPERS_DIR, THUMBNAILS_DIR, LIBRARY_WRITE_LOCK, resolve_library_path
from backend.db.connection import db_session
from backend.db.paper_repo import (
    get_paper_by_id, list_papers, update_paper_metadata, ALLOWED_PAPER_COLUMNS
)

logger = logging.getLogger("paperdana.dedup_service")


# ==============================================================================
# 1. PDF Fingerprint & Annotation Extraction
# ==============================================================================

def extract_pdf_fingerprints_and_annots(pdf_path: Path) -> Dict[str, Any]:
    """
    Extracts 0-page and 1-page normalized text fingerprints and detects
    annotations (highlights, ink, sticky notes) using PyMuPDF.

    261108 PDF 인덱싱 계획 D6: 단일 순회 추출기(pdf_index_extractor)의 light 모드를 부르는 래퍼다.
    서명·반환값·지문 계산식은 이전과 같다 (앞 2쪽 지문, 앞 10쪽 주석 유무).
    """
    if not pdf_path.exists() or not pdf_path.is_file():
        return {"text_fp_0": "", "text_fp_1": "", "has_pdf_annotations": 0}

    from backend.pdf_index_extractor import extract, STATUS_FAILED
    res = extract(pdf_path, mode="light")
    if res.status == STATUS_FAILED and res.error:
        logger.warning(f"Error extracting fingerprints for {pdf_path}: {res.error}")
    return {
        "text_fp_0": res.text_fp_0,
        "text_fp_1": res.text_fp_1,
        "has_pdf_annotations": res.has_annotations
    }


def detect_pdf_annotations(pdf_path: Path) -> int:
    """PDF 전 페이지를 훑어 주석(형광펜·밑줄·스티키노트·잉크) 유무를 0/1 로 돌려준다.

    `extract_pdf_fingerprints_and_annots` 는 지문 계산 비용 때문에 앞 10쪽만 보지만,
    리더에서 주석을 저장한 직후의 갱신에는 그 상한이 곧 오탐이 된다(뒤쪽 페이지에만
    형광펜을 그은 경우 0 으로 남는다). 여기서는 지문을 계산하지 않으므로 페이지 수와
    무관하게 전체를 검사한다.
    """
    if not pdf_path.exists() or not pdf_path.is_file():
        return 0
    try:
        doc = fitz.open(str(pdf_path))
    except Exception as e:
        logger.warning(f"Error opening PDF for annotation detect {pdf_path}: {e}")
        return 0
    try:
        for page in doc:
            try:
                for _ in page.annots():
                    return 1
            except Exception:
                continue
    finally:
        try:
            doc.close()
        except Exception:
            pass
    return 0


def reindex_library_fingerprints(limit: Optional[int] = None) -> int:
    """
    Populates missing text fingerprints for existing papers in the library.
    """
    updated_count = 0
    with db_session() as conn:
        cursor = conn.cursor()
        query = "SELECT id, filename, filepath FROM papers WHERE is_deleted = 0 AND (text_fp_0 = '' OR text_fp_0 IS NULL)"
        if limit:
            query += f" LIMIT {int(limit)}"
        cursor.execute(query)
        rows = cursor.fetchall()

    for row in rows:
        pid = row["id"]
        rel_path = row["filepath"] or row["filename"]
        abs_path = resolve_library_path(rel_path)
        if not abs_path.exists():
            abs_path = PAPERS_DIR / row["filename"]

        if abs_path.exists():
            fp_info = extract_pdf_fingerprints_and_annots(abs_path)
            with db_session() as conn:
                conn.cursor().execute("""
                    UPDATE papers
                    SET text_fp_0 = :text_fp_0,
                        text_fp_1 = :text_fp_1,
                        has_pdf_annotations = :has_pdf_annotations
                    WHERE id = :id
                """, {
                    "text_fp_0": fp_info["text_fp_0"],
                    "text_fp_1": fp_info["text_fp_1"],
                    "has_pdf_annotations": fp_info["has_pdf_annotations"],
                    "id": pid
                })
            updated_count += 1

    return updated_count


# ==============================================================================
# 2. Multi-Tier Deduplication Engine
# ==============================================================================

def _calculate_keep_score(p: Dict[str, Any]) -> int:
    """
    Smart Default Selection Scoring (Section 5.3):
    1. Paperdana notes present: +50 pts
    2. PDF internal annotations present: +40 pts
    3. Collections or markers present: +30 pts
    4. Earlier created_at (preserved context): +10 pts
    """
    score = 0
    if p.get("notes") and str(p["notes"]).strip():
        score += 50
    if p.get("has_pdf_annotations"):
        score += 40
    if p.get("collections") or p.get("is_starred") or p.get("is_favorite") or p.get("is_checked") or p.get("is_circle") or p.get("is_cross"):
        score += 30

    # Earlier created_at gets up to +10 pts bonus
    created_at = str(p.get("created_at") or "")
    if created_at:
        # Simple year bonus: older = higher
        y_match = re.search(r'\b(19\d{2}|20\d{2})\b', created_at)
        if y_match:
            score += max(0, 2030 - int(y_match.group(1)))

    return score


def get_duplicate_papers(match_type: str = "all", rescan: bool = False) -> Dict[str, Any]:
    """
    Scans the entire library and categorizes duplicate papers into 3 tiers using
    a unified Connected Components graph with transitive closure (Transitivity preservation).
    Prevents artificial group partitioning where an exact clone pair isolated an annotated original.
    """
    if rescan:
        reindex_library_fingerprints()

    # Load all active papers with collections & markers
    all_papers = list_papers(include_hidden=True)
    if not all_papers:
        return {"total_groups_count": 0, "total_copies_count": 0, "groups": []}

    paper_lookup = {p["id"]: p for p in all_papers}
    adj: Dict[int, Set[int]] = defaultdict(set)
    edge_types: Dict[Tuple[int, int], str] = {}

    def add_edge(u: int, v: int, t: str):
        if u == v:
            return
        adj[u].add(v)
        adj[v].add(u)
        pair = (min(u, v), max(u, v))
        if pair not in edge_types:
            edge_types[pair] = t
        else:
            ranks = {"exact_hash": 1, "text_fingerprint": 2, "biblio": 3}
            if ranks.get(t, 9) < ranks.get(edge_types[pair], 9):
                edge_types[pair] = t

    # 1. Tier 1: Exact Binary Hash (file_hash)
    if match_type in ("all", "exact_hash"):
        hash_map: Dict[str, List[int]] = defaultdict(list)
        for p in all_papers:
            fhash = str(p.get("file_hash") or "").strip()
            if fhash and fhash != "EMPTY" and len(fhash) >= 16:
                hash_map[fhash].append(p["id"])

        for fhash, pids in hash_map.items():
            if len(pids) > 1:
                first = pids[0]
                for other in pids[1:]:
                    add_edge(first, other, "exact_hash")

    # 2. Tier 2: Text Fingerprint (p0/p1 cross-match)
    if match_type in ("all", "text_fingerprint"):
        fp_map: Dict[str, List[int]] = defaultdict(list)
        for p in all_papers:
            pid = p["id"]
            fp0 = (p.get("text_fp_0") or "").strip()
            fp1 = (p.get("text_fp_1") or "").strip()
            if fp0:
                fp_map[fp0].append(pid)
            if fp1 and fp1 != fp0:
                fp_map[fp1].append(pid)

        for fp, pids in fp_map.items():
            if len(pids) > 1:
                first = pids[0]
                for other in pids[1:]:
                    add_edge(first, other, "text_fingerprint")

    # 3. Tier 3: Bibliographic Fingerprint (DOI or Title 95%+ & First Author)
    if match_type in ("all", "biblio"):
        doi_map: Dict[str, List[int]] = defaultdict(list)
        author_map: Dict[str, List[Tuple[int, str]]] = defaultdict(list)
        for p in all_papers:
            pid = p["id"]
            doi = str(p.get("doi") or "").strip().lower()
            if doi and doi.startswith("10."):
                doi_map[doi].append(pid)

            raw_title = str(p.get("title") or "").strip()
            raw_author = str(p.get("authors") or "").strip()
            clean_title = re.sub(r'[\s\W_]+', '', raw_title.lower())
            first_author = re.sub(r'[\s\W_]+', '', (raw_author.split(";")[0].split(",")[0]).lower())
            if clean_title and first_author:
                author_map[first_author].append((pid, clean_title))

        for doi, pids in doi_map.items():
            if len(pids) > 1:
                first = pids[0]
                for other in pids[1:]:
                    add_edge(first, other, "biblio")

        for fa, items in author_map.items():
            if len(items) > 1:
                for i in range(len(items)):
                    pid_A, t_A = items[i]
                    for j in range(i + 1, len(items)):
                        pid_B, t_B = items[j]
                        sim = difflib.SequenceMatcher(None, t_A, t_B).ratio()
                        if sim >= 0.95:
                            add_edge(pid_A, pid_B, "biblio")

    # Find connected components (Equivalence Classes)
    visited: Set[int] = set()
    groups: List[Dict[str, Any]] = []

    for start_node in sorted(adj.keys()):
        if start_node in visited:
            continue
        comp_ids: List[int] = []
        queue = [start_node]
        visited.add(start_node)
        while queue:
            curr = queue.pop(0)
            comp_ids.append(curr)
            for neighbor in sorted(adj[curr]):
                if neighbor not in visited:
                    visited.add(neighbor)
                    queue.append(neighbor)

        if len(comp_ids) > 1:
            comp_papers = [paper_lookup[pid] for pid in comp_ids]

            # Determine match_type for this component:
            # 1. Exact Binary Clone: All papers in the component share the exact same non-empty file_hash
            hashes = {p.get("file_hash") for p in comp_papers if p.get("file_hash")}
            if len(hashes) == 1 and all(p.get("file_hash") for p in comp_papers):
                group_match_type = "exact_hash"
                group_label = "바이너리 완전 일치 (100% 동일 파일)"
                group_badge = "exact_clone"
                group_id_prefix = f"exact_{list(hashes)[0][:8]}"
            else:
                # 2. Text Fingerprint Match (e.g. annotations / clean copy differences)
                has_text_fp = any(
                    edge_types.get((min(u, v), max(u, v))) in ("exact_hash", "text_fingerprint")
                    for u in comp_ids for v in comp_ids if u < v and (min(u, v), max(u, v)) in edge_types
                )
                if has_text_fp:
                    group_match_type = "text_fingerprint"
                    group_label = "본문 일치 (형광펜·필기 차이)"
                    group_badge = "annotated_diff"
                    fp = comp_papers[0].get("text_fp_0") or "fp"
                    group_id_prefix = f"txt_{fp[:8]}"
                else:
                    group_match_type = "biblio"
                    group_label = "서지정보 일치 (스캔본 또는 다른 판본)"
                    group_badge = "biblio_match"
                    group_id_prefix = f"bib_{comp_papers[0]['id']}"

            # If user explicitly requested a specific match_type filter, filter accordingly
            if match_type != "all" and group_match_type != match_type:
                continue

            for p in comp_papers:
                p["_score"] = _calculate_keep_score(p)
            sorted_comp = sorted(comp_papers, key=lambda x: x["_score"], reverse=True)
            for idx, p in enumerate(sorted_comp):
                p["is_recommended_keep"] = (idx == 0)

            groups.append({
                "group_id": group_id_prefix,
                "match_type": group_match_type,
                "match_label": group_label,
                "match_badge": group_badge,
                "papers": sorted_comp
            })

    total_copies = sum(len(g["papers"]) - 1 for g in groups)

    return {
        "total_groups_count": len(groups),
        "total_copies_count": total_copies,
        "groups": groups
    }


# ==============================================================================
# 3. Lossless Asset Merge & Resolution
# ==============================================================================

def _fetch_paper_in_tx(cursor, paper_id: int) -> Optional[Dict[str, Any]]:
    """현재 활성 트랜잭션 커서 내부에서 논문 레코드를 조회한다."""
    cursor.execute("SELECT * FROM papers WHERE id = ?", (paper_id,))
    row = cursor.fetchone()
    return dict(row) if row is not None else None


def resolve_duplicate_papers(resolutions: List[Dict[str, Any]]) -> Dict[str, Any]:
    """
    Applies user-confirmed duplicate paper resolutions:
    1. Trashed papers soft deleted (is_deleted = 1)
    2. Collections merged (Union)
    3. Custom markers merged (Union)
    4. Research notes & web links merged
    5. Clean PDF replacement option: backed up to .trash/ before replacement, with disk rollback on DB failure
    """
    resolved_groups_count = 0
    trashed_papers_count = 0
    collections_linked = 0
    markers_linked = 0
    notes_merged = 0
    clean_pdf_replaced = 0
    replaced_keep_ids: Set[int] = set()
    replaced_disk_files: List[Tuple[Path, Path]] = []

    with LIBRARY_WRITE_LOCK:
        try:
            with db_session() as conn:
                cursor = conn.cursor()

                for res in resolutions:
                    keep_id = res.get("keep_id")
                    raw_trash_ids = res.get("trash_ids") or []
                    trash_ids = [tid for tid in raw_trash_ids if tid and tid != keep_id]
                    if not keep_id or not trash_ids:
                        continue

                    keep_paper = _fetch_paper_in_tx(cursor, keep_id)
                    if not keep_paper:
                        continue

                    trash_papers_map: Dict[int, Dict[str, Any]] = {}
                    for tid in trash_ids:
                        tp = _fetch_paper_in_tx(cursor, tid)
                        if tp:
                            trash_papers_map[tid] = tp

                    merge_collections = res.get("merge_collections", True)
                    merge_markers = res.get("merge_markers", True)
                    merge_notes = res.get("merge_notes", True)
                    replace_clean = res.get("replace_with_clean_pdf", False)

                    # 1. Merge Collections
                    if merge_collections:
                        cursor.execute("SELECT collection_id FROM paper_collections WHERE paper_id = ?", (keep_id,))
                        keep_col_ids = {row[0] for row in cursor.fetchall()}

                        for tid in trash_ids:
                            cursor.execute("SELECT collection_id FROM paper_collections WHERE paper_id = ?", (tid,))
                            t_col_ids = {row[0] for row in cursor.fetchall()}
                            for cid in t_col_ids:
                                if cid not in keep_col_ids:
                                    cursor.execute("INSERT OR IGNORE INTO paper_collections (paper_id, collection_id) VALUES (?, ?)", (keep_id, cid))
                                    keep_col_ids.add(cid)
                                    collections_linked += 1

                    # 2. Merge Markers
                    if merge_markers:
                        marker_cols = ["is_starred", "is_favorite", "is_checked", "is_circle", "is_cross"]
                        marker_updates: Dict[str, int] = {}
                        for m_col in marker_cols:
                            if not keep_paper.get(m_col):
                                for tid in trash_ids:
                                    t_paper = trash_papers_map.get(tid)
                                    if t_paper and t_paper.get(m_col):
                                        marker_updates[m_col] = 1
                                        markers_linked += 1
                                        break
                        if marker_updates:
                            set_clause = ", ".join([f"{k} = :{k}" for k in marker_updates])
                            marker_updates["id"] = keep_id
                            cursor.execute(f"UPDATE papers SET {set_clause} WHERE id = :id", marker_updates)

                    # 3. Merge Notes
                    if merge_notes:
                        keep_notes = (keep_paper.get("notes") or "").strip()
                        merged_note_blocks = []
                        for tid in trash_ids:
                            t_paper = trash_papers_map.get(tid)
                            if t_paper and t_paper.get("notes") and str(t_paper["notes"]).strip():
                                t_note = str(t_paper["notes"]).strip()
                                if t_note not in keep_notes:
                                    fname = t_paper.get("filename") or f"Copy #{tid}"
                                    ts = str(t_paper.get("created_at") or "")[:10]
                                    block = f"\n\n---\n📌 [병합된 사본 메모 - {fname} ({ts})]:\n{t_note}"
                                    merged_note_blocks.append(block)
                                    notes_merged += 1

                        if merged_note_blocks:
                            final_notes = keep_notes + "".join(merged_note_blocks)
                            cursor.execute(
                                "UPDATE papers SET notes = ?, rev = rev + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                                (final_notes, keep_id),
                            )  # DAT-02: 메모가 바뀌면 rev 증가

                    # 3b. Migrate Paper Attachments & Web Links from Trash Copies (DATA-08 / DAT-P0-03)
                    link_updates: Dict[str, Any] = {}
                    curr_link = (keep_paper.get("link_url") or "").strip()
                    curr_gdoc = (keep_paper.get("google_doc_url") or "").strip()
                    try:
                        keep_extra = json.loads(keep_paper.get("extra_meta") or "{}")
                        if not isinstance(keep_extra, dict):
                            keep_extra = {}
                    except Exception:
                        keep_extra = {}
                    keep_web_links = list(keep_extra.get("web_links") or []) if isinstance(keep_extra.get("web_links"), list) else []
                    seen_urls = {
                        (wl.get("url") if isinstance(wl, dict) else str(wl)).strip()
                        for wl in keep_web_links
                        if (wl.get("url") if isinstance(wl, dict) else wl)
                    }
                    web_links_added = False

                    for tid in trash_ids:
                        cursor.execute(
                            "UPDATE paper_attachments SET paper_id = ?, updated_at = CURRENT_TIMESTAMP WHERE paper_id = ?",
                            (keep_id, tid),
                        )
                        t_paper = trash_papers_map.get(tid)
                        if not t_paper:
                            continue
                        t_link = (t_paper.get("link_url") or "").strip()
                        if t_link and not curr_link and "link_url" not in link_updates:
                            link_updates["link_url"] = t_link
                            curr_link = t_link
                        t_gdoc = (t_paper.get("google_doc_url") or "").strip()
                        if t_gdoc and not curr_gdoc and "google_doc_url" not in link_updates:
                            link_updates["google_doc_url"] = t_gdoc
                            curr_gdoc = t_gdoc
                        try:
                            t_extra = json.loads(t_paper.get("extra_meta") or "{}")
                        except Exception:
                            t_extra = {}
                        if isinstance(t_extra, dict) and isinstance(t_extra.get("web_links"), list):
                            for wl in t_extra["web_links"]:
                                url_val = (wl.get("url") if isinstance(wl, dict) else str(wl or "")).strip()
                                if url_val and url_val not in seen_urls:
                                    seen_urls.add(url_val)
                                    keep_web_links.append(wl)
                                    web_links_added = True

                    if web_links_added:
                        keep_extra["web_links"] = keep_web_links
                        link_updates["extra_meta"] = json.dumps(keep_extra, ensure_ascii=False)
                    if link_updates:
                        set_clause = ", ".join(f"{k} = :{k}" for k in link_updates)
                        link_updates["id"] = keep_id
                        cursor.execute(f"UPDATE papers SET {set_clause}, updated_at = CURRENT_TIMESTAMP WHERE id = :id", link_updates)

                    # 4. Clean PDF Replacement
                    if replace_clean:
                        clean_target: Optional[Dict[str, Any]] = None
                        for tid in trash_ids:
                            t_paper = trash_papers_map.get(tid)
                            if t_paper and not t_paper.get("has_pdf_annotations"):
                                clean_target = t_paper
                                break
                        if not clean_target and trash_ids:
                            clean_target = trash_papers_map.get(trash_ids[0])

                        if clean_target:
                            clean_rel = clean_target.get("filepath") or clean_target.get("filename")
                            try:
                                clean_path = resolve_library_path(clean_rel)
                            except Exception:
                                clean_path = PAPERS_DIR / clean_target.get("filename")
                            if not clean_path.exists():
                                clean_path = PAPERS_DIR / clean_target.get("filename")

                            keep_rel = keep_paper.get("filepath") or keep_paper.get("filename")
                            try:
                                keep_path = resolve_library_path(keep_rel)
                            except Exception:
                                keep_path = PAPERS_DIR / keep_paper.get("filename")
                            if not keep_path.exists():
                                keep_path = PAPERS_DIR / keep_paper.get("filename")

                            if clean_path.exists() and keep_path.exists():
                                trash_dir = PAPERS_DIR.parent / ".trash"
                                trash_dir.mkdir(parents=True, exist_ok=True)
                                ts_str = datetime.now().strftime("%Y%m%d_%H%M%S")
                                backup_name = f"{keep_path.stem}.annotated.{ts_str}.pdf"
                                backup_path = trash_dir / backup_name
                                shutil.copy2(str(keep_path), str(backup_path))

                                tmp_replace = keep_path.with_name(f"__dedup_tmp_{uuid.uuid4().hex[:8]}.pdf.tmp")
                                try:
                                    shutil.copy2(str(clean_path), str(tmp_replace))
                                    os.replace(str(tmp_replace), str(keep_path))
                                finally:
                                    if tmp_replace.exists():
                                        tmp_replace.unlink(missing_ok=True)

                                replaced_disk_files.append((keep_path, backup_path))

                                clean_hash = clean_target.get("file_hash") or ""
                                st_keep = keep_path.stat()
                                clean_size = st_keep.st_size
                                clean_mtime_ns = st_keep.st_mtime_ns
                                fp = extract_pdf_fingerprints_and_annots(keep_path)
                                new_page_count = keep_paper.get("page_count") or 1
                                new_thumb_path = keep_paper.get("thumbnail_path") or ""
                                try:
                                    from backend.metadata_extractor import render_page_to_webp
                                    with fitz.open(str(keep_path)) as doc:
                                        if len(doc) > 0:
                                            new_page_count = len(doc)
                                            THUMBNAILS_DIR.mkdir(parents=True, exist_ok=True)
                                            thumb_name = new_thumb_path or f"{(clean_hash or uuid.uuid4().hex[:16])}.webp"
                                            if render_page_to_webp(doc[0], THUMBNAILS_DIR / Path(thumb_name).name):
                                                new_thumb_path = Path(thumb_name).name
                                except Exception as ex:
                                    logger.debug("[DedupService] Thumbnail/page refresh skipped: %s", ex)

                                cursor.execute("""
                                    UPDATE papers
                                    SET file_hash = ?, file_size = ?, file_mtime_ns = ?,
                                        page_count = ?, thumbnail_path = ?,
                                        text_fp_0 = ?, text_fp_1 = ?,
                                        has_pdf_annotations = ?,
                                        rev = rev + 1, updated_at = CURRENT_TIMESTAMP
                                    WHERE id = ?
                                """, (
                                    clean_hash, clean_size, clean_mtime_ns,
                                    new_page_count, new_thumb_path,
                                    fp.get("text_fp_0", ""), fp.get("text_fp_1", ""),
                                    fp.get("has_pdf_annotations", 0),
                                    keep_id,
                                ))
                                clean_pdf_replaced += 1
                                replaced_keep_ids.add(keep_id)

                    # 5. Soft Delete Trash Papers
                    placeholders = ", ".join(["?"] * len(trash_ids))
                    cursor.execute(f"UPDATE papers SET is_deleted = 1, updated_at = CURRENT_TIMESTAMP WHERE id IN ({placeholders})", trash_ids)
                    trashed_papers_count += len(trash_ids)
                    resolved_groups_count += 1
        except Exception:
            for orig_path, bak_path in reversed(replaced_disk_files):
                try:
                    if bak_path.exists():
                        shutil.copy2(str(bak_path), str(orig_path))
                except Exception as rb_err:
                    logger.error("[DedupService] Failed compensating disk rollback for %s: %s", orig_path, rb_err)
            raise

    if replaced_keep_ids:
        try:
            from backend.services.fulltext_indexer import notify_fulltext_changed
            notify_fulltext_changed(replaced_keep_ids)
        except Exception as idx_err:
            logger.debug("[DedupService] Fulltext reindex notify skipped: %s", idx_err)

    return {
        "success": True,
        "resolved_groups_count": resolved_groups_count,
        "trashed_papers_count": trashed_papers_count,
        "merged_assets_summary": {
            "collections_linked": collections_linked,
            "markers_linked": markers_linked,
            "notes_merged": notes_merged,
            "clean_pdf_replaced": clean_pdf_replaced
        }
    }
