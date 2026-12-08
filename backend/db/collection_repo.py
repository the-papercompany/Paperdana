import logging
import os
import json
from pathlib import Path
from typing import List, Dict, Any, Optional, Tuple
from contextlib import closing

from backend.config import (
    LIBRARY_ROOT, ATTACHMENTS_DIR, is_library_setup_completed, LIBRARY_WRITE_LOCK
)
from backend.db.connection import get_connection, db_session

logger = logging.getLogger("paperdana.collection_repo")

MAX_COLLECTION_DEPTH = 3

def get_collection_depth(cursor, collection_id: int) -> int:
    """Return the 0-indexed depth of a collection (Root=0, Child=1, Grandchild=2)."""
    depth = 0
    curr_id = collection_id
    visited = set()
    while curr_id:
        if curr_id in visited:
            break
        visited.add(curr_id)
        cursor.execute("SELECT parent_id FROM collections WHERE id = ?", (curr_id,))
        row = cursor.fetchone()
        if not row or row[0] is None:
            break
        curr_id = row[0]
        depth += 1
    return depth

def get_subtree_relative_depth(cursor, collection_id: int, visited: Optional[set] = None) -> int:
    """Return the relative depth of the deepest descendant under collection_id (0 if leaf)."""
    if visited is None:
        visited = set()
    if collection_id in visited:
        return 0
    visited.add(collection_id)
    cursor.execute("SELECT id FROM collections WHERE parent_id = ?", (collection_id,))
    children = [r[0] for r in cursor.fetchall() if r[0] not in visited]
    if not children:
        return 0
    return 1 + max(get_subtree_relative_depth(cursor, cid, visited) for cid in children)

def get_collections_with_counts(include_hidden: bool = False, only_hidden: bool = False) -> List[Dict[str, Any]]:
    if not is_library_setup_completed():
        return []

    with closing(get_connection()) as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM collections ORDER BY sort_order ASC, id ASC")
        rows = [dict(r) for r in cursor.fetchall()]
        if not rows:
            return []
        
        if only_hidden:
            hidden_condition = "WHERE p.is_hidden = 1 AND (p.is_deleted = 0 OR p.is_deleted IS NULL)"
        elif include_hidden:
            hidden_condition = "WHERE (p.is_deleted = 0 OR p.is_deleted IS NULL)"
        else:
            hidden_condition = "WHERE (p.is_hidden = 0 OR p.is_hidden IS NULL) AND (p.is_deleted = 0 OR p.is_deleted IS NULL)"

        # APP-12: Single batch query for all collection-paper mappings (O(1) DB roundtrip instead of N+1)
        cursor.execute(f"""
            SELECT pc.collection_id, pc.paper_id
            FROM paper_collections pc
            JOIN papers p ON pc.paper_id = p.id
            {hidden_condition}
        """)
        collection_papers: Dict[int, set] = {}
        for r in cursor.fetchall():
            collection_papers.setdefault(r["collection_id"], set()).add(r["paper_id"])

        # In-memory graph calculations for depths and descendant trees
        parent_map: Dict[int, Optional[int]] = {c["id"]: c.get("parent_id") for c in rows}
        children_map: Dict[Any, List[int]] = {}
        for c in rows:
            cid = c["id"]
            p_id = c.get("parent_id")
            children_map.setdefault(p_id, []).append(cid)
            
            # In-memory depth computation
            d = 0
            curr = p_id
            seen = {cid}
            while curr and curr not in seen:
                seen.add(curr)
                curr = parent_map.get(curr)
                d += 1
            c["depth"] = d
            c["direct_count"] = len(collection_papers.get(cid, set()))
            
        # Descendant tree traversal (cycle-safe) in-memory
        def get_all_descendant_ids(cid: int, visited: Optional[set] = None) -> set:
            if visited is None:
                visited = set()
            if cid in visited:
                return set()
            visited.add(cid)
            descendants = {cid}
            for child_id in children_map.get(cid, []):
                if child_id not in visited:
                    descendants.update(get_all_descendant_ids(child_id, visited))
            return descendants

        for c in rows:
            desc_ids = get_all_descendant_ids(c["id"])
            if len(desc_ids) == 1:
                c["total_count"] = c["direct_count"]
            else:
                combined_pids = set().union(*(collection_papers.get(did, set()) for did in desc_ids))
                c["total_count"] = len(combined_pids)
            c["paper_count"] = c["total_count"]
            c["count"] = c["total_count"]

    return rows

def get_uncategorized_paper_count(include_hidden: bool = False, only_hidden: bool = False) -> int:
    with closing(get_connection()) as conn:
        cursor = conn.cursor()
        if only_hidden:
            hidden_cond = "AND is_hidden = 1"
        elif include_hidden:
            hidden_cond = ""
        else:
            hidden_cond = "AND (is_hidden = 0 OR is_hidden IS NULL)"
        cursor.execute(f"""
            SELECT COUNT(*) FROM papers
            WHERE id NOT IN (SELECT DISTINCT paper_id FROM paper_collections)
            AND (is_deleted = 0 OR is_deleted IS NULL)
            {hidden_cond}
        """)
        res = cursor.fetchone()
        return res[0] if res else 0

def get_hidden_paper_count() -> int:
    with closing(get_connection()) as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT COUNT(*) FROM papers WHERE is_hidden = 1 AND (is_deleted = 0 OR is_deleted IS NULL)")
        res = cursor.fetchone()
        return res[0] if res else 0

def get_total_paper_count(include_hidden: bool = False) -> int:
    with closing(get_connection()) as conn:
        cursor = conn.cursor()
        if include_hidden:
            cursor.execute("SELECT COUNT(*) FROM papers WHERE (is_deleted = 0 OR is_deleted IS NULL)")
        else:
            cursor.execute("SELECT COUNT(*) FROM papers WHERE (is_hidden = 0 OR is_hidden IS NULL) AND (is_deleted = 0 OR is_deleted IS NULL)")
        res = cursor.fetchone()
        return res[0] if res else 0

def get_collection_by_id(collection_id: int) -> Optional[Dict[str, Any]]:
    with closing(get_connection()) as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM collections WHERE id = ?", (collection_id,))
        row = cursor.fetchone()
        return dict(row) if row else None

def get_collection_with_descendants(collection_id: int) -> List[Dict[str, Any]]:
    """지정된 컬렉션과 그 모든 하위 컬렉션(재귀)을 계층 순서대로 반환합니다."""
    with closing(get_connection()) as conn:
        cursor = conn.cursor()
        cursor.execute("""
            WITH RECURSIVE subcoll(id, depth) AS (
                SELECT id, 0 FROM collections WHERE id = ?
                UNION
                SELECT c.id, s.depth + 1 FROM collections c JOIN subcoll s ON c.parent_id = s.id WHERE s.depth < 10
            )
            SELECT c.*, s.depth 
            FROM collections c 
            JOIN subcoll s ON c.id = s.id 
            ORDER BY s.depth ASC, c.sort_order ASC, c.name ASC
        """, (collection_id,))
        rows = cursor.fetchall()
        return [dict(r) for r in rows]

def create_collection(
    name: str,
    parent_id: Optional[int] = None,
    icon: str = "folder-open",
    color: Optional[str] = "",
    description: Optional[str] = ""
) -> int:
    with db_session() as conn:
        cursor = conn.cursor()
        clean_p = parent_id if (parent_id and parent_id > 0) else None
        
        if clean_p is not None:
            p_depth = get_collection_depth(cursor, clean_p)
            if p_depth >= MAX_COLLECTION_DEPTH - 1:
                raise ValueError(f"컬렉션은 최대 {MAX_COLLECTION_DEPTH}단계(대분류-중분류-소분류)까지만 생성할 수 있습니다.")

        if clean_p is None:
            cursor.execute("SELECT COALESCE(MAX(sort_order), 0) + 10 FROM collections WHERE parent_id IS NULL")
        else:
            cursor.execute("SELECT COALESCE(MAX(sort_order), 0) + 10 FROM collections WHERE parent_id = ?", (clean_p,))
        next_order = cursor.fetchone()[0]
        cursor.execute("""
            INSERT INTO collections (name, parent_id, icon, color, description, sort_order, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        """, (name.strip(), clean_p, icon or "folder-open", color or "", description or "", next_order))
        return cursor.lastrowid

def _collect_descendants_with_cursor(cursor, cid: int, visited: Optional[set] = None) -> List[int]:
    if visited is None:
        visited = set()
    if cid in visited:
        return []
    visited.add(cid)
    cursor.execute("SELECT id FROM collections WHERE parent_id = ?", (cid,))
    child_ids = [r[0] for r in cursor.fetchall() if r[0] not in visited]
    all_ids = [cid]
    for child_id in child_ids:
        all_ids.extend(_collect_descendants_with_cursor(cursor, child_id, visited))
    return all_ids

def update_collection(
    collection_id: int,
    name: Optional[str] = None,
    parent_id: Optional[Any] = -999,
    icon: Optional[str] = None,
    color: Optional[str] = None,
    description: Optional[str] = None,
    notes: Optional[str] = None,
    sort_order: Optional[int] = None
) -> bool:
    with db_session() as conn:
        cursor = conn.cursor()
        fields = []
        params = []
        if name is not None:
            fields.append("name = ?")
            params.append(name.strip())
        if parent_id != -999:
            if parent_id == collection_id:
                parent_id = None
            target_p = parent_id if (parent_id and parent_id > 0) else None
            if target_p is not None:
                descendants = set(_collect_descendants_with_cursor(cursor, collection_id))
                if target_p in descendants:
                    raise ValueError("하위 컬렉션을 상위 부모 컬렉션으로 지정할 수 없습니다 (순환 참조 방지).")
                p_depth = get_collection_depth(cursor, target_p)
                subtree_rel_depth = get_subtree_relative_depth(cursor, collection_id)
                if p_depth + 1 + subtree_rel_depth > MAX_COLLECTION_DEPTH - 1:
                    raise ValueError(f"컬렉션 이동 시 최대 계층({MAX_COLLECTION_DEPTH}단계)을 초과할 수 없습니다.")
            fields.append("parent_id = ?")
            params.append(target_p)
        if icon is not None:
            fields.append("icon = ?")
            params.append(icon.strip() or "folder-open")
        if color is not None:
            fields.append("color = ?")
            params.append(color.strip())
        if description is not None:
            fields.append("description = ?")
            params.append(description.strip())
        if notes is not None:
            fields.append("notes = ?")
            params.append(notes)
        if sort_order is not None:
            fields.append("sort_order = ?")
            params.append(sort_order)
            
        if fields:
            fields.append("updated_at = CURRENT_TIMESTAMP")
            params.append(collection_id)
            cursor.execute(f"UPDATE collections SET {', '.join(fields)} WHERE id = ?", params)
    return True

def update_collection_notes(collection_id: int, notes: str) -> bool:
    """Updates the comprehensive research notes for a collection."""
    with db_session() as conn:
        cursor = conn.cursor()
        cursor.execute("UPDATE collections SET notes = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", (notes, collection_id))
        return cursor.rowcount > 0

def move_collection(collection_id: int, direction: str) -> bool:
    with db_session() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT id, parent_id, sort_order FROM collections WHERE id = ?", (collection_id,))
        curr = cursor.fetchone()
        if not curr:
            return False
        parent_id = curr["parent_id"]
        
        if parent_id is None:
            cursor.execute("SELECT id, sort_order FROM collections WHERE parent_id IS NULL ORDER BY sort_order ASC, id ASC")
        else:
            cursor.execute("SELECT id, sort_order FROM collections WHERE parent_id = ? ORDER BY sort_order ASC, id ASC", (parent_id,))
        siblings = [dict(r) for r in cursor.fetchall()]
        
        idx = next((i for i, s in enumerate(siblings) if s["id"] == collection_id), -1)
        if idx == -1:
            return False
            
        target_idx = idx - 1 if direction == "up" else idx + 1
        if 0 <= target_idx < len(siblings):
            siblings[idx], siblings[target_idx] = siblings[target_idx], siblings[idx]
            for new_order, s in enumerate(siblings):
                cursor.execute("UPDATE collections SET sort_order = ? WHERE id = ?", ((new_order + 1) * 10, s["id"]))
            return True
    return False

def delete_collection(collection_id: int) -> bool:
    files_to_unlink: List[Path] = []
    with LIBRARY_WRITE_LOCK:
        with db_session() as conn:
            cursor = conn.cursor()
            all_to_delete = _collect_descendants_with_cursor(cursor, collection_id)
            if not all_to_delete:
                return False
            placeholders = ",".join("?" * len(all_to_delete))

            cursor.execute(
                f"SELECT filename FROM collection_attachments WHERE collection_id IN ({placeholders})",
                all_to_delete,
            )
            candidate_names = {r[0] for r in cursor.fetchall() if r[0]}
            if candidate_names:
                cursor.execute(
                    f"SELECT filename FROM collection_attachments WHERE collection_id NOT IN ({placeholders})",
                    all_to_delete,
                )
                still_used = {r[0] for r in cursor.fetchall() if r[0]}
                cursor.execute("SELECT filename FROM paper_attachments")
                still_used.update(r[0] for r in cursor.fetchall() if r[0])
                for fname in candidate_names - still_used:
                    files_to_unlink.append(ATTACHMENTS_DIR / Path(fname).name)

            cursor.execute(f"DELETE FROM collection_attachments WHERE collection_id IN ({placeholders})", all_to_delete)
            cursor.execute(f"DELETE FROM paper_collections WHERE collection_id IN ({placeholders})", all_to_delete)
            cursor.execute(f"DELETE FROM collections WHERE id IN ({placeholders})", all_to_delete)

        # DAT-P1-03: DB 커밋 완료 이후에만 물리 첨부 파일 삭제 수행
        for fpath in files_to_unlink:
            try:
                fpath.unlink(missing_ok=True)
            except Exception as e:
                logger.error(f"Warning: Failed to delete collection attachment disk file ({fpath}): {e}")
    return True

def get_paper_collections(paper_id: int) -> List[Dict[str, Any]]:
    with closing(get_connection()) as conn:
        cursor = conn.cursor()
        cursor.execute("""
            SELECT c.*, pc.added_at
            FROM collections c
            JOIN paper_collections pc ON c.id = pc.collection_id
            WHERE pc.paper_id = ?
            ORDER BY c.sort_order ASC, c.name ASC
        """, (paper_id,))
        return [dict(r) for r in cursor.fetchall()]

def set_paper_collections(paper_id: int, collection_ids: List[int]):
    with db_session() as conn:
        cursor = conn.cursor()
        cursor.execute("DELETE FROM paper_collections WHERE paper_id = ?", (paper_id,))
        for cid in set(collection_ids):
            if cid and cid > 0:
                cursor.execute("""
                    INSERT OR IGNORE INTO paper_collections (paper_id, collection_id, added_at)
                    VALUES (?, ?, CURRENT_TIMESTAMP)
                """, (paper_id, cid))

def add_paper_to_collection(paper_id: int, collection_id: int):
    with db_session() as conn:
        cursor = conn.cursor()
        cursor.execute("""
            INSERT OR IGNORE INTO paper_collections (paper_id, collection_id, added_at)
            VALUES (?, ?, CURRENT_TIMESTAMP)
        """, (paper_id, collection_id))

def remove_paper_from_collection(paper_id: int, collection_id: int):
    with db_session() as conn:
        cursor = conn.cursor()
        cursor.execute("""
            DELETE FROM paper_collections WHERE paper_id = ? AND collection_id = ?
        """, (paper_id, collection_id))


# ---------------------------------------------------------------------------

def save_collection_attachment(
    collection_id: int,
    filename: str,
    original_name: str,
    file_size: int,
    file_ext: str
) -> Dict[str, Any]:
    with db_session() as conn:
        cursor = conn.cursor()
        cursor.execute("""
            INSERT INTO collection_attachments (collection_id, filename, original_name, file_size, file_ext, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        """, (collection_id, filename, original_name, file_size, file_ext))
        att_id = cursor.lastrowid
        cursor.execute("SELECT * FROM collection_attachments WHERE id = ?", (att_id,))
        row = cursor.fetchone()
        return dict(row) if row else {}

def get_collection_attachments(collection_id: int) -> List[Dict[str, Any]]:
    with closing(get_connection()) as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM collection_attachments WHERE collection_id = ? ORDER BY id ASC", (collection_id,))
        return [dict(r) for r in cursor.fetchall()]

def get_collection_attachment_by_id(att_id: int) -> Optional[Dict[str, Any]]:
    with closing(get_connection()) as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM collection_attachments WHERE id = ?", (att_id,))
        row = cursor.fetchone()
        return dict(row) if row else None

def delete_collection_attachment_by_id(att_id: int) -> Optional[Dict[str, Any]]:
    with db_session() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM collection_attachments WHERE id = ?", (att_id,))
        row = cursor.fetchone()
        if row:
            att = dict(row)
            cursor.execute("DELETE FROM collection_attachments WHERE id = ?", (att_id,))
            return att
        return None


def bulk_add_papers_to_collection(paper_ids: List[int], collection_id: int) -> int:
    """Assigns multiple papers to a collection."""
    if not paper_ids:
        return 0
    with db_session() as conn:
        cursor = conn.cursor()
        for pid in paper_ids:
            cursor.execute("INSERT OR IGNORE INTO paper_collections (paper_id, collection_id) VALUES (?, ?)", (pid, collection_id))
    return len(paper_ids)

def bulk_remove_papers_all_collections(paper_ids: List[int]) -> int:
    """Removes all collection associations for the given papers (uncategorized)."""
    if not paper_ids:
        return 0
    count = 0
    with db_session() as conn:
        cursor = conn.cursor()
        for i in range(0, len(paper_ids), 500):
            chunk = paper_ids[i:i + 500]
            placeholders = ",".join("?" for _ in chunk)
            cursor.execute(f"DELETE FROM paper_collections WHERE paper_id IN ({placeholders})", tuple(chunk))
            count += cursor.rowcount
    return count

def bulk_remove_papers_from_collection(paper_ids: List[int], collection_id: int) -> int:
    """Removes multiple papers from a specific collection."""
    if not paper_ids:
        return 0
    count = 0
    with db_session() as conn:
        cursor = conn.cursor()
        for i in range(0, len(paper_ids), 500):
            chunk = paper_ids[i:i + 500]
            placeholders = ",".join("?" for _ in chunk)
            cursor.execute(f"DELETE FROM paper_collections WHERE collection_id = ? AND paper_id IN ({placeholders})", (collection_id, *chunk))
            count += cursor.rowcount
    return count

def bulk_update_paper_collections(paper_ids: List[int], add_collection_ids: List[int], remove_collection_ids: List[int]) -> Dict[str, int]:
    """Atomically adds and/or removes collection associations for multiple papers."""
    if not paper_ids:
        return {"added": 0, "removed": 0}
    
    added_count = 0
    removed_count = 0
    
    with db_session() as conn:
        cursor = conn.cursor()
        
        # 1. Remove associations in safe batches (DATA-11)
        if remove_collection_ids:
            col_placeholders = ",".join("?" for _ in remove_collection_ids)
            for i in range(0, len(paper_ids), 450):
                chunk = paper_ids[i:i + 450]
                placeholders = ",".join("?" for _ in chunk)
                cursor.execute(
                    f"DELETE FROM paper_collections WHERE collection_id IN ({col_placeholders}) AND paper_id IN ({placeholders})",
                    (*remove_collection_ids, *chunk)
                )
                removed_count += cursor.rowcount
            
        # 2. Add associations
        if add_collection_ids:
            for cid in add_collection_ids:
                for pid in paper_ids:
                    cursor.execute(
                        "INSERT OR IGNORE INTO paper_collections (paper_id, collection_id) VALUES (?, ?)",
                        (pid, cid)
                    )
                    if cursor.rowcount > 0:
                        added_count += cursor.rowcount
        
    return {"added": added_count, "removed": removed_count}


def get_collection_web_links(collection_id: int) -> List[Dict[str, Any]]:
    """컬렉션에 연결된 웹 링크 목록을 JSON 컬럼에서 안전하게 파싱해 반환합니다."""
    from backend.db.paper_repo import normalize_external_url

    col = get_collection_by_id(collection_id)
    if not col:
        return []
    raw = col.get("web_links")
    if not raw:
        return []
    try:
        parsed = json.loads(raw) if isinstance(raw, str) else raw
    except Exception:
        return []
    if not isinstance(parsed, list):
        return []
    out: List[Dict[str, Any]] = []
    for item in parsed:
        if not isinstance(item, dict):
            continue
        safe_u = normalize_external_url(item.get("url", ""), reject_invalid=False)
        if not safe_u:
            continue
        clean_item = dict(item)
        clean_item["url"] = safe_u
        out.append(clean_item)
    return out


def save_collection_web_links(collection_id: int, links: List[Dict[str, Any]]) -> bool:
    """컬렉션의 web_links JSON 컬럼을 갱신합니다."""
    payload = json.dumps(links if isinstance(links, list) else [], ensure_ascii=False)
    with db_session() as conn:
        cursor = conn.cursor()
        cursor.execute(
            "UPDATE collections SET web_links = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            (payload, collection_id),
        )
        return cursor.rowcount > 0



