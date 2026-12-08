"""
Paperdana Fulltext Index Repository — 서재 DB 와 분리된 파생 색인 DB (fulltext.db) 의 경로·스키마·CRUD.

계획서 docs/plan/261108-pdf_indexing_pipeline_fulltext_search_and_annotation_mirror_plan.md D1·D2·D4, §5.3.

- 위치: get_state_path().parent / "fulltext_index" / "<library_id>.db"  (이 PC, 서재마다 한 파일)
- 백업·엑셀 미러·패키지 반출 대상이 아니다. PDF 에서 언제든 다시 만들 수 있는 캐시다.
- 서재 DB 의 _PaperdanaWriteConnection 을 쓰지 않는다 → 색인 쓰기는 library_change_seq 와 무관하다.
- 쪽 행 키: rowid = paper_id * 100000 + page_no
"""

import json
import logging
import re
import sqlite3
import threading
from contextlib import closing, contextmanager
from pathlib import Path
from typing import Any, Dict, Iterable, Iterator, List, Optional, Sequence

from backend.config import get_state_path, utc_db_timestamp
from backend.fulltext_normalizer import TOKENIZER_VERSION, fold_index_text, normalize_index_text

logger = logging.getLogger("paperdana.fulltext_repo")

INDEX_SCHEMA_VERSION = 2   # v0.10.22: 원문 표(page_text·annot_text) + 외부 콘텐츠 FTS
ROWID_STRIDE = 100000
MAX_PAGE_NO = ROWID_STRIDE - 1

# 프로세스 안의 색인 쓰기 직렬화. 락 순서: _SCAN_LOCK -> LIBRARY_WRITE_LOCK -> FULLTEXT_WRITE_LOCK
FULLTEXT_WRITE_LOCK = threading.RLock()

_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_\-]{1,128}$")

_SCHEMA_SQL = (
    "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    """CREATE TABLE IF NOT EXISTS doc_state (
        paper_id          INTEGER PRIMARY KEY,
        paper_uid         TEXT    NOT NULL,
        file_hash         TEXT    NOT NULL,
        page_count        INTEGER NOT NULL DEFAULT 0,
        text_pages        INTEGER NOT NULL DEFAULT 0,
        text_chars        INTEGER NOT NULL DEFAULT 0,
        annot_count       INTEGER NOT NULL DEFAULT 0,
        status            TEXT    NOT NULL,
        error             TEXT    NOT NULL DEFAULT '',
        extractor_version INTEGER NOT NULL,
        indexed_at        TEXT    NOT NULL
    )""",
    # B2 (v0.10.22): 원문은 page_text 에, 색인(page_fts)에는 이체자를 접은 값을 넣는다(외부 콘텐츠).
    # snippet() 은 page_text 의 원문을 같은 낱말 위치로 잘라 강조하므로 화면에는 원문 글자가 보인다.
    # 외부 콘텐츠 FTS 는 행을 지울 때 넣었던 값(접은 값)을 'delete' 명령으로 넘겨야 한다 — _delete_* 참고.
    # 'rebuild'·'integrity-check' 명령은 쓰지 않는다: 원문 표를 그대로 다시 색인해 이체자 접기가 사라진다.
    # 색인을 새로 만들려면 TOKENIZER_VERSION 을 올려 파일째 다시 만든다(open_index_connection).
    "CREATE TABLE IF NOT EXISTS page_text (id INTEGER PRIMARY KEY, body TEXT NOT NULL)",
    "CREATE VIRTUAL TABLE IF NOT EXISTS page_fts USING fts5(body, content = 'page_text', content_rowid = 'id', tokenize = 'unicode61 remove_diacritics 2')",
    """CREATE TABLE IF NOT EXISTS annotations (
        id           INTEGER PRIMARY KEY,
        paper_id     INTEGER NOT NULL,
        page_no      INTEGER NOT NULL,
        kind         TEXT    NOT NULL,
        color        TEXT    NOT NULL DEFAULT '',
        quote        TEXT    NOT NULL DEFAULT '',
        comment      TEXT    NOT NULL DEFAULT '',
        author       TEXT    NOT NULL DEFAULT '',
        pdf_created  TEXT    NOT NULL DEFAULT '',
        pdf_modified TEXT    NOT NULL DEFAULT '',
        rect         TEXT    NOT NULL DEFAULT '',
        nm           TEXT    NOT NULL DEFAULT '',
        y_order      REAL    NOT NULL DEFAULT 0
    )""",
    "CREATE INDEX IF NOT EXISTS idx_annot_paper ON annotations(paper_id, page_no, y_order)",
    "CREATE TABLE IF NOT EXISTS annot_text (id INTEGER PRIMARY KEY, body TEXT NOT NULL)",
    "CREATE VIRTUAL TABLE IF NOT EXISTS annot_fts USING fts5(body, content = 'annot_text', content_rowid = 'id', tokenize = 'unicode61 remove_diacritics 2')",
)


def get_fulltext_index_dir() -> Path:
    """색인 파일 폴더. 평소 host_config/fulltext_index/, 테스트에서는 격리 폴더, Docker 에서는 볼륨 아래."""
    return get_state_path().parent / "fulltext_index"


def get_fulltext_index_path(library_id: str) -> Path:
    lib = str(library_id or "").strip()
    if not _SAFE_ID_RE.match(lib):
        raise ValueError(f"유효하지 않은 서재 ID 입니다: {lib!r}")
    return get_fulltext_index_dir() / f"{lib}.db"


def _configure(conn: sqlite3.Connection) -> None:
    conn.row_factory = sqlite3.Row
    # 이 PC 위치(동기화 폴더 아님)이므로 WAL 허용 — 읽기·쓰기 동시성 이득 (§5.3)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA busy_timeout=5000")
    conn.execute("PRAGMA temp_store=MEMORY")


def _read_meta(conn: sqlite3.Connection, key: str) -> Optional[str]:
    try:
        row = conn.execute("SELECT value FROM meta WHERE key = ?", (key,)).fetchone()
        return row[0] if row else None
    except sqlite3.Error:
        return None


def _remove_db_files(path: Path) -> None:
    for suffix in ("", "-wal", "-shm", "-journal"):
        p = Path(str(path) + suffix)
        try:
            p.unlink(missing_ok=True)
        except OSError as e:
            logger.warning("[FulltextRepo] 색인 파일 삭제 실패 %s: %s", p, e)


def _create_schema(conn: sqlite3.Connection, library_id: str) -> None:
    for stmt in _SCHEMA_SQL:
        conn.execute(stmt)
    now = utc_db_timestamp()
    for k, v in (
        ("schema_version", str(INDEX_SCHEMA_VERSION)),
        ("tokenizer_version", str(TOKENIZER_VERSION)),
        ("library_id", library_id),
        ("created_at", now),
    ):
        conn.execute("INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)", (k, v))
    conn.commit()


def open_index_connection(
    library_id: str,
    create_if_missing: bool = True,
    read_only: bool = False,
) -> sqlite3.Connection:
    """색인 DB 연결을 연다. 없으면 만들고, 토크나이저 버전이 다르면 지우고 다시 만든다.

    read_only=True (DAT-P1-06): 조회 전용 경로는 PRAGMA WAL/DDL/_create_schema/commit을 절대 실행하지 않고
    PRAGMA query_only=ON 으로만 열어 색인기/미러 쓰기와의 잠금 경합을 피한다.
    """
    path = get_fulltext_index_path(library_id)
    if (read_only or not create_if_missing) and not path.exists():
        raise FileNotFoundError(str(path))
    if read_only:
        from backend.db.connection import to_sqlite_uri
        try:
            conn = sqlite3.connect(to_sqlite_uri(path, mode="ro"), uri=True, timeout=5.0)
        except sqlite3.OperationalError:
            conn = sqlite3.connect(str(path), timeout=5.0)
            conn.execute("PRAGMA query_only = ON")
        try:
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA busy_timeout=5000")
            tok = _read_meta(conn, "tokenizer_version")
            if tok is not None and tok != str(TOKENIZER_VERSION):
                conn.close()
                raise FileNotFoundError(str(path))
            return conn
        except Exception:
            conn.close()
            raise

    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), timeout=5.0)
    try:
        _configure(conn)
        tok = _read_meta(conn, "tokenizer_version")
        if tok is not None and tok != str(TOKENIZER_VERSION):
            logger.info("[FulltextRepo] 토크나이저 버전 변경(%s → %s): 색인을 다시 만듭니다.", tok, TOKENIZER_VERSION)
            conn.close()
            with FULLTEXT_WRITE_LOCK:
                _remove_db_files(path)
            conn = sqlite3.connect(str(path), timeout=5.0)
            _configure(conn)
        _create_schema(conn, library_id)
        return conn
    except Exception:
        conn.close()
        raise


@contextmanager
def index_session(library_id: str) -> Iterator[sqlite3.Connection]:
    conn = open_index_connection(library_id)
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def _page_rowid(paper_id: int, page_no: int) -> int:
    return int(paper_id) * ROWID_STRIDE + int(page_no)


def _delete_paper_rows(conn: sqlite3.Connection, paper_id: int) -> None:
    lo = _page_rowid(paper_id, 0)
    rows = conn.execute("SELECT id, body FROM page_text WHERE id BETWEEN ? AND ?", (lo, lo + MAX_PAGE_NO)).fetchall()
    # 외부 콘텐츠 FTS: 넣었던 값(접은 값)을 'delete' 로 넘긴 뒤 원문 행을 지운다
    conn.executemany("INSERT INTO page_fts(page_fts, rowid, body) VALUES('delete', ?, ?)",
                     [(r[0], fold_index_text(r[1])) for r in rows])
    conn.execute("DELETE FROM page_text WHERE id BETWEEN ? AND ?", (lo, lo + MAX_PAGE_NO))
    _delete_annotation_rows(conn, paper_id)


def _delete_annotation_rows(conn: sqlite3.Connection, paper_id: int) -> None:
    ids = [r[0] for r in conn.execute("SELECT id FROM annotations WHERE paper_id = ?", (paper_id,))]
    for i in range(0, len(ids), 500):
        chunk = ids[i:i + 500]
        marks = ",".join("?" * len(chunk))
        rows = conn.execute(f"SELECT id, body FROM annot_text WHERE id IN ({marks})", chunk).fetchall()
        conn.executemany("INSERT INTO annot_fts(annot_fts, rowid, body) VALUES('delete', ?, ?)",
                         [(r[0], fold_index_text(r[1])) for r in rows])
        conn.execute(f"DELETE FROM annot_text WHERE id IN ({marks})", chunk)
    conn.execute("DELETE FROM annotations WHERE paper_id = ?", (paper_id,))


def _insert_annotations(conn: sqlite3.Connection, paper_id: int, annotations: Sequence[Dict[str, Any]]) -> None:
    for a in annotations:
        cur = conn.execute(
            """INSERT INTO annotations (paper_id, page_no, kind, color, quote, comment, author,
                                       pdf_created, pdf_modified, rect, nm, y_order)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                paper_id, int(a.get("page_no") or 0), str(a.get("kind") or "other"),
                str(a.get("color") or ""), str(a.get("quote") or ""), str(a.get("comment") or ""),
                str(a.get("author") or ""), str(a.get("pdf_created") or ""), str(a.get("pdf_modified") or ""),
                json.dumps(list(a.get("rect") or [])), str(a.get("nm") or ""), float(a.get("y_order") or 0),
            ),
        )
        body = "\n".join(x for x in (str(a.get("quote") or ""), str(a.get("comment") or "")) if x)
        if body:
            norm = normalize_index_text(body)
            conn.execute("INSERT INTO annot_text(id, body) VALUES (?, ?)", (cur.lastrowid, norm))
            conn.execute("INSERT INTO annot_fts(rowid, body) VALUES (?, ?)", (cur.lastrowid, fold_index_text(norm)))


def replace_paper_annotations(conn: sqlite3.Connection, paper_id: int,
                              annotations: Sequence[Dict[str, Any]]) -> None:
    """주석 거울만 교체한다 (리더 저장 직후, 계획 §5.7). 본문 행과 doc_state 의 파일 키는 그대로 둔다.

    파일 키가 옛 값이라 작업자는 이 논문을 '낡음'으로 보고 본문까지 다시 색인한다. 그 사이에도
    주석 탭과 주석 검색은 새 주석을 보여 준다. 호출자가 커밋한다.
    """
    with FULLTEXT_WRITE_LOCK:
        _delete_annotation_rows(conn, paper_id)
        _insert_annotations(conn, paper_id, annotations)
        conn.execute("UPDATE doc_state SET annot_count = ? WHERE paper_id = ?", (len(annotations), paper_id))


def get_paper_annotations(conn: sqlite3.Connection, paper_id: int) -> List[Dict[str, Any]]:
    rows = conn.execute(
        """SELECT id, page_no, kind, color, quote, comment, author, pdf_created, pdf_modified, rect, nm, y_order
           FROM annotations WHERE paper_id = ? ORDER BY page_no, y_order, id""",
        (paper_id,),
    ).fetchall()
    return [dict(r) for r in rows]


def get_doc_ids_by_status(conn: sqlite3.Connection, statuses: Sequence[str]) -> List[int]:
    if not statuses:
        return []
    marks = ",".join("?" * len(statuses))
    return [int(r[0]) for r in conn.execute(f"SELECT paper_id FROM doc_state WHERE status IN ({marks})", list(statuses))]


def get_doc_state(conn: sqlite3.Connection, paper_id: int) -> Optional[Dict[str, Any]]:
    row = conn.execute("SELECT * FROM doc_state WHERE paper_id = ?", (paper_id,)).fetchone()
    return dict(row) if row else None


def replace_paper_index(
    conn: sqlite3.Connection,
    paper_id: int,
    paper_uid: str,
    file_key: str,
    status: str,
    page_count: int,
    pages: Sequence[Sequence[Any]],
    annotations: Sequence[Dict[str, Any]],
    text_chars: int,
    extractor_version: int,
    error: str = "",
) -> None:
    """논문 하나의 색인 행을 통째로 교체한다 (멱등). 호출자가 커밋한다.

    pages: [(물리 쪽, 원문 텍스트)], annotations: [{page_no, kind, color, quote, comment, ...}]
    """
    with FULLTEXT_WRITE_LOCK:
        _delete_paper_rows(conn, paper_id)
        page_rows = []
        for page_no, text in pages:
            if 1 <= int(page_no) <= MAX_PAGE_NO:
                page_rows.append((_page_rowid(paper_id, page_no), normalize_index_text(text)))
        if page_rows:
            conn.executemany("INSERT INTO page_text(id, body) VALUES (?, ?)", page_rows)
            conn.executemany("INSERT INTO page_fts(rowid, body) VALUES (?, ?)",
                             [(rid, fold_index_text(body)) for rid, body in page_rows])
        _insert_annotations(conn, paper_id, annotations)
        conn.execute(
            """INSERT INTO doc_state (paper_id, paper_uid, file_hash, page_count, text_pages, text_chars,
                                      annot_count, status, error, extractor_version, indexed_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(paper_id) DO UPDATE SET
                 paper_uid = excluded.paper_uid, file_hash = excluded.file_hash,
                 page_count = excluded.page_count, text_pages = excluded.text_pages,
                 text_chars = excluded.text_chars, annot_count = excluded.annot_count,
                 status = excluded.status, error = excluded.error,
                 extractor_version = excluded.extractor_version, indexed_at = excluded.indexed_at""",
            (
                paper_id, str(paper_uid or ""), str(file_key or ""), int(page_count or 0), len(page_rows),
                int(text_chars or 0), len(annotations), status, str(error or "")[:500],
                int(extractor_version), utc_db_timestamp(),
            ),
        )


def mark_paper_missing_in_index(conn: sqlite3.Connection, paper_id: int, paper_uid: str, file_key: str,
                                extractor_version: int) -> None:
    """파일이 없는 논문: 기존 색인은 그대로 두고 상태만 missing 으로 표시한다 (§5.8)."""
    with FULLTEXT_WRITE_LOCK:
        cur = conn.execute("UPDATE doc_state SET status = 'missing' WHERE paper_id = ?", (paper_id,))
        if cur.rowcount == 0:
            conn.execute(
                """INSERT INTO doc_state (paper_id, paper_uid, file_hash, status, extractor_version, indexed_at)
                   VALUES (?, ?, ?, 'missing', ?, ?)""",
                (paper_id, str(paper_uid or ""), str(file_key or ""), int(extractor_version), utc_db_timestamp()),
            )


def delete_paper_index(conn: sqlite3.Connection, paper_id: int) -> None:
    with FULLTEXT_WRITE_LOCK:
        _delete_paper_rows(conn, paper_id)
        conn.execute("DELETE FROM doc_state WHERE paper_id = ?", (paper_id,))


def get_doc_states(conn: sqlite3.Connection) -> Dict[int, Dict[str, Any]]:
    rows = conn.execute("SELECT paper_id, paper_uid, file_hash, status, extractor_version FROM doc_state").fetchall()
    return {int(r["paper_id"]): dict(r) for r in rows}


def prune_orphan_docs(conn: sqlite3.Connection, valid_paper_ids: Iterable[int]) -> int:
    """서재 DB 에 더 이상 없는 논문의 색인 행을 지운다. 지운 논문 수를 돌려준다."""
    valid = set(int(x) for x in valid_paper_ids)
    orphans = [pid for pid in get_doc_states(conn) if pid not in valid]
    for pid in orphans:
        delete_paper_index(conn, pid)
    return len(orphans)


def get_index_stats(conn: sqlite3.Connection) -> Dict[str, int]:
    stats = {"indexed": 0, "no_text": 0, "encrypted": 0, "failed": 0, "missing": 0, "annotations": 0, "pages": 0}
    for r in conn.execute("SELECT status, count(*) AS n, sum(annot_count) AS a, sum(text_pages) AS p FROM doc_state GROUP BY status"):
        if r["status"] in stats:
            stats[r["status"]] = int(r["n"] or 0)
        stats["annotations"] += int(r["a"] or 0)
        stats["pages"] += int(r["p"] or 0)
    return stats


def get_index_file_size(library_id: str) -> int:
    try:
        path = get_fulltext_index_path(library_id)
    except ValueError:
        return 0
    total = 0
    for suffix in ("", "-wal"):
        p = Path(str(path) + suffix)
        try:
            if p.exists():
                total += p.stat().st_size
        except OSError as e:
            logger.debug("index size stat skipped: %s", e)
    return total


def prune_unknown_index_files(valid_library_ids: Iterable[str]) -> List[str]:
    """known_libraries 에 없는 서재 ID 의 색인 파일을 지운다 (유령 서재 정화와 같은 원칙, D2)."""
    valid = {str(x) for x in valid_library_ids if x}
    if not valid:
        return []  # 서재 목록을 알 수 없으면 아무것도 지우지 않는다
    folder = get_fulltext_index_dir()
    removed: List[str] = []
    if not folder.exists():
        return removed
    for p in folder.glob("*.db"):
        if p.stem not in valid:
            with FULLTEXT_WRITE_LOCK:
                _remove_db_files(p)
            removed.append(p.stem)
    return removed


def check_index_integrity(library_id: str) -> bool:
    """색인 파일이 열리고 quick_check 를 통과하는지 확인한다 (깨졌으면 False)."""
    try:
        with closing(open_index_connection(library_id)) as conn:
            row = conn.execute("PRAGMA quick_check(1)").fetchone()
            return bool(row) and str(row[0]).lower() == "ok"
    except sqlite3.DatabaseError as e:
        logger.warning("[FulltextRepo] 색인 파일 점검 실패: %s", e)
        return False


def reset_index_file(library_id: str) -> None:
    """색인 파일을 지운다. 다음 연결 때 빈 색인으로 다시 만들어진다."""
    with FULLTEXT_WRITE_LOCK:
        _remove_db_files(get_fulltext_index_path(library_id))
