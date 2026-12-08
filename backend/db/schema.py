import logging
logger = logging.getLogger("paperdana.schema")
import sqlite3
import uuid
from typing import Dict, Any, Optional

from backend.db.connection import get_connection, db_session, is_library_read_only
from backend.journal_normalizer import (

    clean_journal_number,
    clean_month_value,
    normalize_volume_issue,
    format_journal_cite,
    compute_journal_issue
)

CURRENT_SCHEMA_VERSION = 9

def _migrate_v1_to_v2(cursor: sqlite3.Cursor):
    """Schema v2: Adds immutable 'uid' (UUIDv4) column and index to papers table."""
    cursor.execute("PRAGMA table_info(papers)")
    existing_cols = {row[1] for row in cursor.fetchall()}
    if "uid" not in existing_cols:
        cursor.execute("ALTER TABLE papers ADD COLUMN uid TEXT DEFAULT ''")

    cursor.execute("SELECT id FROM papers WHERE uid IS NULL OR uid = ''")
    rows = cursor.fetchall()
    for row in rows:
        paper_id = row[0] if isinstance(row, (tuple, list)) else row["id"]
        cursor.execute("UPDATE papers SET uid = ? WHERE id = ?", (str(uuid.uuid4()), paper_id))

    cursor.execute("CREATE INDEX IF NOT EXISTS idx_papers_uid ON papers(uid);")

def _migrate_v2_to_v3(cursor: sqlite3.Cursor):
    """Schema v3: Adds 'pdf_meta_status' column and index to papers table."""
    cursor.execute("PRAGMA table_info(papers)")
    existing_cols = {row[1] for row in cursor.fetchall()}
    if "pdf_meta_status" not in existing_cols:
        cursor.execute("ALTER TABLE papers ADD COLUMN pdf_meta_status TEXT DEFAULT 'none'")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_papers_pdf_meta_status ON papers(pdf_meta_status);")

def _migrate_v3_to_v4(cursor: sqlite3.Cursor):
    """Schema v4: Adds 'last_read_page' and 'last_read_at' to papers table for multi-device reading sync."""
    cursor.execute("PRAGMA table_info(papers)")
    existing_cols = {row[1] for row in cursor.fetchall()}
    if "last_read_page" not in existing_cols:
        cursor.execute("ALTER TABLE papers ADD COLUMN last_read_page INTEGER DEFAULT 1")
    if "last_read_at" not in existing_cols:
        cursor.execute("ALTER TABLE papers ADD COLUMN last_read_at TEXT DEFAULT ''")

def _migrate_v4_to_v5(cursor: sqlite3.Cursor):
    """Schema v5: Adds 'text_fp_0', 'text_fp_1', and 'has_pdf_annotations' for content-aware deduplication."""
    cursor.execute("PRAGMA table_info(papers)")
    existing_cols = {row[1] for row in cursor.fetchall()}
    if "text_fp_0" not in existing_cols:
        cursor.execute("ALTER TABLE papers ADD COLUMN text_fp_0 TEXT DEFAULT ''")
    if "text_fp_1" not in existing_cols:
        cursor.execute("ALTER TABLE papers ADD COLUMN text_fp_1 TEXT DEFAULT ''")
    if "has_pdf_annotations" not in existing_cols:
        cursor.execute("ALTER TABLE papers ADD COLUMN has_pdf_annotations INTEGER DEFAULT 0")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_papers_text_fp_0 ON papers(text_fp_0);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_papers_text_fp_1 ON papers(text_fp_1);")

def _migrate_v5_to_v6(cursor: sqlite3.Cursor):
    """Schema v6: Adds 'page_offset' for logical page mapping."""
    cursor.execute("PRAGMA table_info(papers)")
    existing_cols = {row[1] for row in cursor.fetchall()}
    if "page_offset" not in existing_cols:
        cursor.execute("ALTER TABLE papers ADD COLUMN page_offset INTEGER DEFAULT NULL")

def _migrate_v6_to_v7(cursor: sqlite3.Cursor):
    """Schema v7: Adds integer 'rev' column for atomic Optimistic Concurrency Control (OCC)."""
    cursor.execute("PRAGMA table_info(papers)")
    existing_cols = {row[1] for row in cursor.fetchall()}
    if "rev" not in existing_cols:
        cursor.execute("ALTER TABLE papers ADD COLUMN rev INTEGER NOT NULL DEFAULT 0")

def _migrate_v7_to_v8(cursor: sqlite3.Cursor):
    """Schema v8 (DAT-03, 261107 감사): 로컬 시각 ISO 형식으로 기록된 updated_at 을 UTC 로 정정한다.

    v0.9.69 이전의 '서지정보/썸네일 재추출'은 updated_at 에 datetime.now().isoformat()
    (시간대 표기 없는 로컬 시각, 'T' 구분자, 마이크로초)을 썼다. 나머지 경로는 모두 SQLite
    CURRENT_TIMESTAMP(UTC, 'YYYY-MM-DD HH:MM:SS')를 쓰므로, 동기화 epoch(MAX(strftime('%s', updated_at)))이
    시차만큼 미래로 튀어 다중 기기 변경 감지가 멈췄다. 'T' 형식 행만 골라 이 PC 의 로컬 시간대 기준으로 UTC 로 바꾼다.
    (다른 시간대의 PC 가 기록한 값이라면 그 차이만큼 오차가 남지만, 형식 혼재와 미래 epoch 은 사라진다.)
    """
    from datetime import datetime, timezone
    # 아주 오래된(미버전) 서재 DB 에는 updated_at 컬럼이 없을 수 있다 — 그 경우 정정할 값도 없다.
    cursor.execute("PRAGMA table_info(papers)")
    if "updated_at" not in {row[1] for row in cursor.fetchall()}:
        return
    cursor.execute("SELECT id, updated_at FROM papers WHERE updated_at LIKE '____-__-__T%'")
    rows = cursor.fetchall()
    fixed = 0
    for row in rows:
        paper_id, raw = row[0], str(row[1] or "")
        try:
            parsed = datetime.fromisoformat(raw)
            utc_dt = parsed.astimezone(timezone.utc)  # 시간대 표기 없는 값은 이 PC 의 로컬 시각으로 해석된다
            normalized = utc_dt.strftime("%Y-%m-%d %H:%M:%S")
        except ValueError:
            continue
        cursor.execute("UPDATE papers SET updated_at = ? WHERE id = ?", (normalized, paper_id))
        fixed += 1
    if fixed:
        logger.info(f"[Schema] v8: updated_at 로컬 ISO 형식 {fixed}건을 UTC 로 정정했습니다.")

def _migrate_v8_to_v9(cursor: sqlite3.Cursor):
    """Schema v9 (DB-04): FTS5 papers_au 트리거를 전문 색인 대상 텍스트 컬럼 변경 시에만 발화하도록 한정한다."""
    cursor.execute("DROP TRIGGER IF EXISTS papers_au")
    _setup_fts(cursor, rebuild=False)


# Version migration map: { target_version: callable(cursor) }
# Registered functions must accept cursor and apply changes for that specific version step.
MIGRATIONS = {
    2: _migrate_v1_to_v2,
    3: _migrate_v2_to_v3,
    4: _migrate_v3_to_v4,
    5: _migrate_v4_to_v5,
    6: _migrate_v5_to_v6,
    7: _migrate_v6_to_v7,
    8: _migrate_v7_to_v8,
    9: _migrate_v8_to_v9,
}


def _table_exists(cursor: sqlite3.Cursor, table_name: str) -> bool:
    cursor.execute("SELECT name FROM sqlite_master WHERE type='table' AND name=?", (table_name,))
    return cursor.fetchone() is not None


def _backup_before_migration():
    """Takes a pre_migrate backup snapshot before altering schema if database has content."""
    try:
        from backend.db.system_repo import create_backup
        from backend.config import DB_PATH
        if DB_PATH.exists() and DB_PATH.stat().st_size > 0:
            create_backup(tag="pre_migrate")
    except Exception as e:
        logger.error(f"[Schema] Notice: pre-migration backup skipped or failed: {e}")


def _create_paper_indexes(cursor: sqlite3.Cursor):
    """Creates performance indexes for papers table."""
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_papers_title ON papers(title);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_papers_authors ON papers(authors);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_papers_year ON papers(year);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_papers_journal ON papers(journal);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_papers_journal_issue ON papers(journal_issue);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_papers_publisher ON papers(publisher);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_papers_keywords ON papers(keywords);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_papers_doi ON papers(doi);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_papers_issn ON papers(issn);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_papers_isbn ON papers(isbn);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_papers_starred ON papers(is_starred);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_papers_favorite ON papers(is_favorite);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_papers_checked ON papers(is_checked);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_papers_circle ON papers(is_circle);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_papers_cross ON papers(is_cross);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_papers_hidden ON papers(is_hidden);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_papers_file_hash ON papers(file_hash);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_papers_missing ON papers(is_missing);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_papers_deleted ON papers(is_deleted);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_papers_uid ON papers(uid);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_papers_pdf_meta_status ON papers(pdf_meta_status);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_papers_text_fp_0 ON papers(text_fp_0);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_papers_text_fp_1 ON papers(text_fp_1);")


def _setup_fts(cursor: sqlite3.Cursor, rebuild: bool = False):
    """
    Sets up SQLite FTS5 virtual table and synchronization triggers for full-text search (APP-11).
    Uses external content table linking to papers.id to minimize storage overhead.
    """
    try:
        cursor.execute("""
            CREATE VIRTUAL TABLE IF NOT EXISTS papers_fts USING fts5(
                title,
                subtitle,
                authors,
                journal,
                publisher,
                keywords,
                filename,
                abstract,
                year,
                tags,
                notes,
                journal_issue,
                volume,
                issue,
                content='papers',
                content_rowid='id',
                tokenize='unicode61 remove_diacritics 2'
            );
        """)

        cursor.execute("""
            CREATE TRIGGER IF NOT EXISTS papers_ai AFTER INSERT ON papers BEGIN
                INSERT INTO papers_fts(rowid, title, subtitle, authors, journal, publisher, keywords, filename, abstract, year, tags, notes, journal_issue, volume, issue)
                VALUES (new.id, new.title, new.subtitle, new.authors, new.journal, new.publisher, new.keywords, new.filename, new.abstract, new.year, new.tags, new.notes, new.journal_issue, new.volume, new.issue);
            END;
        """)

        cursor.execute("""
            CREATE TRIGGER IF NOT EXISTS papers_ad AFTER DELETE ON papers BEGIN
                INSERT INTO papers_fts(papers_fts, rowid, title, subtitle, authors, journal, publisher, keywords, filename, abstract, year, tags, notes, journal_issue, volume, issue)
                VALUES ('delete', old.id, old.title, old.subtitle, old.authors, old.journal, old.publisher, old.keywords, old.filename, old.abstract, old.year, old.tags, old.notes, old.journal_issue, old.volume, old.issue);
            END;
        """)

        cursor.execute("""
            CREATE TRIGGER IF NOT EXISTS papers_au AFTER UPDATE OF
                title, subtitle, authors, journal, publisher, keywords, filename, abstract, year, tags, notes, journal_issue, volume, issue
            ON papers BEGIN
                INSERT INTO papers_fts(papers_fts, rowid, title, subtitle, authors, journal, publisher, keywords, filename, abstract, year, tags, notes, journal_issue, volume, issue)
                VALUES ('delete', old.id, old.title, old.subtitle, old.authors, old.journal, old.publisher, old.keywords, old.filename, old.abstract, old.year, old.tags, old.notes, old.journal_issue, old.volume, old.issue);
                INSERT INTO papers_fts(rowid, title, subtitle, authors, journal, publisher, keywords, filename, abstract, year, tags, notes, journal_issue, volume, issue)
                VALUES (new.id, new.title, new.subtitle, new.authors, new.journal, new.publisher, new.keywords, new.filename, new.abstract, new.year, new.tags, new.notes, new.journal_issue, new.volume, new.issue);
            END;
        """)

        if rebuild:
            try:
                cursor.execute("INSERT INTO papers_fts(papers_fts) VALUES('rebuild');")
            except Exception:
                pass
    except Exception as e:
        logger.warning(f"[Schema] Warning setting up FTS5: {e}")


def _create_full_schema(cursor: sqlite3.Cursor):
    """Creates complete, clean database schema for fresh libraries."""
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS papers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uid TEXT DEFAULT '',
            filename TEXT UNIQUE NOT NULL,
            filepath TEXT NOT NULL,
            file_size INTEGER NOT NULL DEFAULT 0,
            file_mtime_ns INTEGER DEFAULT 0,
            page_count INTEGER NOT NULL DEFAULT 1,
            file_hash TEXT DEFAULT '',
            is_missing INTEGER DEFAULT 0,
            is_deleted INTEGER DEFAULT 0,
            title TEXT,
            subtitle TEXT,
            authors TEXT,
            year TEXT,
            month TEXT,
            journal TEXT,
            volume TEXT,
            issue TEXT,
            pages TEXT,
            publisher TEXT,
            journal_issue TEXT DEFAULT '',
            doc_type TEXT DEFAULT '',
            keywords TEXT,
            abstract TEXT,
            doi TEXT,
            url TEXT DEFAULT '',
            issn TEXT DEFAULT '',
            isbn TEXT DEFAULT '',
            language TEXT DEFAULT '',
            tags TEXT,
            thumbnail_path TEXT,
            is_starred INTEGER DEFAULT 0,
            is_favorite INTEGER DEFAULT 0,
            is_checked INTEGER DEFAULT 0,
            is_circle INTEGER DEFAULT 0,
            is_cross INTEGER DEFAULT 0,
            is_hidden INTEGER DEFAULT 0,
            notes TEXT DEFAULT '',
            extra_meta TEXT DEFAULT '{}',
            pdf_meta_status TEXT DEFAULT 'none',
            last_read_page INTEGER DEFAULT 1,
            last_read_at TEXT DEFAULT '',
            text_fp_0 TEXT DEFAULT '',
            text_fp_1 TEXT DEFAULT '',
            has_pdf_annotations INTEGER DEFAULT 0,
            google_doc_url TEXT DEFAULT '',
            link_url TEXT DEFAULT '',
            page_offset INTEGER DEFAULT NULL,
            rev INTEGER NOT NULL DEFAULT 0,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)

    _create_paper_indexes(cursor)

    cursor.execute("""
        CREATE TABLE IF NOT EXISTS collections (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            description TEXT DEFAULT '',
            notes TEXT DEFAULT '',
            web_links TEXT DEFAULT '[]',
            icon TEXT DEFAULT '📁',
            color TEXT DEFAULT '',
            parent_id INTEGER NULL REFERENCES collections(id) ON DELETE CASCADE,
            sort_order INTEGER DEFAULT 0,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_collections_parent ON collections(parent_id);")

    cursor.execute("""
        CREATE TABLE IF NOT EXISTS paper_collections (
            paper_id INTEGER NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
            collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
            added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (paper_id, collection_id)
        )
    """)
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_paper_collections_paper ON paper_collections(paper_id);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_paper_collections_collection ON paper_collections(collection_id);")

    cursor.execute("""
        CREATE TABLE IF NOT EXISTS collection_attachments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            collection_id INTEGER NOT NULL,
            filename TEXT NOT NULL,
            original_name TEXT NOT NULL,
            file_size INTEGER NOT NULL,
            file_ext TEXT NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (collection_id) REFERENCES collections (id) ON DELETE CASCADE
        )
    """)
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_collection_attachments_col_id ON collection_attachments(collection_id);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_collection_attachments_filename ON collection_attachments(filename);")

    cursor.execute("""
        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)

    cursor.execute("""
        CREATE TABLE IF NOT EXISTS paper_attachments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            paper_id INTEGER NOT NULL,
            filename TEXT NOT NULL,
            original_name TEXT NOT NULL,
            file_size INTEGER NOT NULL,
            file_ext TEXT NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (paper_id) REFERENCES papers (id) ON DELETE CASCADE
        )
    """)
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_paper_attachments_paper_id ON paper_attachments(paper_id);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_paper_attachments_filename ON paper_attachments(filename);")

    _setup_fts(cursor, rebuild=False)


def _migrate_legacy_schema(cursor: sqlite3.Cursor):
    """Migrates existing pre-user_version databases to current schema."""
    cursor.execute("PRAGMA table_info(papers)")
    existing_cols = {row[1] for row in cursor.fetchall()}

    new_cols = [
        ("file_size", "INTEGER DEFAULT 0"),
        ("file_mtime_ns", "INTEGER DEFAULT 0"),
        ("page_count", "INTEGER DEFAULT 1"),
        ("subtitle", "TEXT"),
        ("month", "TEXT"),
        ("journal", "TEXT"),
        ("volume", "TEXT"),
        ("issue", "TEXT"),
        ("pages", "TEXT"),
        ("publisher", "TEXT"),
        ("journal_issue", "TEXT DEFAULT ''"),
        ("doc_type", "TEXT DEFAULT ''"),
        ("keywords", "TEXT"),
        ("abstract", "TEXT DEFAULT ''"),
        ("doi", "TEXT DEFAULT ''"),
        ("tags", "TEXT DEFAULT ''"),
        ("thumbnail_path", "TEXT DEFAULT ''"),
        ("file_hash", "TEXT DEFAULT ''"),
        ("file_ext", "TEXT DEFAULT ''"),
        ("is_missing", "INTEGER DEFAULT 0"),
        ("is_deleted", "INTEGER DEFAULT 0"),
        ("is_starred", "INTEGER DEFAULT 0"),
        ("is_favorite", "INTEGER DEFAULT 0"),
        ("is_checked", "INTEGER DEFAULT 0"),
        ("is_circle", "INTEGER DEFAULT 0"),
        ("is_cross", "INTEGER DEFAULT 0"),
        ("is_hidden", "INTEGER DEFAULT 0"),
        ("notes", "TEXT DEFAULT ''"),
        ("url", "TEXT DEFAULT ''"),
        ("issn", "TEXT DEFAULT ''"),
        ("isbn", "TEXT DEFAULT ''"),
        ("language", "TEXT DEFAULT ''"),
        ("extra_meta", "TEXT DEFAULT '{}'"),
        ("google_doc_url", "TEXT DEFAULT ''"),
        ("link_url", "TEXT DEFAULT ''"),
        ("uid", "TEXT DEFAULT ''"),
        ("pdf_meta_status", "TEXT DEFAULT 'none'"),
        ("last_read_page", "INTEGER DEFAULT 1"),
        ("last_read_at", "TEXT DEFAULT ''"),
        ("text_fp_0", "TEXT DEFAULT ''"),
        ("text_fp_1", "TEXT DEFAULT ''"),
        ("has_pdf_annotations", "INTEGER DEFAULT 0")
    ]
    for col_name, col_type in new_cols:
        if col_name not in existing_cols:
            cursor.execute(f"ALTER TABLE papers ADD COLUMN {col_name} {col_type}")

    if "google_doc_url" in existing_cols:
        try:
            cursor.execute("UPDATE papers SET link_url = google_doc_url WHERE (link_url IS NULL OR link_url = '') AND (google_doc_url IS NOT NULL AND google_doc_url != '')")
        except Exception:
            pass

    try:
        cursor.execute("SELECT id FROM papers WHERE uid IS NULL OR uid = ''")
        for r in cursor.fetchall():
            pid = r[0] if isinstance(r, (tuple, list)) else r["id"]
            cursor.execute("UPDATE papers SET uid = ? WHERE id = ?", (str(uuid.uuid4()), pid))
    except Exception:
        pass

    _create_paper_indexes(cursor)

    # Backfill journal_issue
    try:
        cursor.execute("SELECT id, journal, volume, issue FROM papers WHERE (journal IS NOT NULL AND journal != '') AND (journal_issue IS NULL OR journal_issue = '')")
        rows_to_update = cursor.fetchall()
        for r in rows_to_update:
            ji = compute_journal_issue(r["journal"], r["volume"], r["issue"])
            if ji:
                cursor.execute("UPDATE papers SET journal_issue = ? WHERE id = ?", (ji, r["id"]))
    except Exception:
        pass

    # Normalize month
    try:
        cursor.execute("SELECT id, month FROM papers WHERE month IS NOT NULL AND month LIKE '%월'")
        rows_month = cursor.fetchall()
        for rm in rows_month:
            cm = clean_month_value(rm["month"])
            if cm != rm["month"]:
                cursor.execute("UPDATE papers SET month = ? WHERE id = ?", (cm, rm["id"]))
    except Exception:
        pass

    cursor.execute("""
        CREATE TABLE IF NOT EXISTS collections (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            description TEXT DEFAULT '',
            web_links TEXT DEFAULT '[]',
            icon TEXT DEFAULT '📁',
            color TEXT DEFAULT '',
            parent_id INTEGER NULL REFERENCES collections(id) ON DELETE CASCADE,
            sort_order INTEGER DEFAULT 0,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)

    cursor.execute("PRAGMA table_info(collections)")
    existing_coll_cols = {row[1] for row in cursor.fetchall()}
    coll_new_cols = [
        ("description", "TEXT DEFAULT ''"),
        ("notes", "TEXT DEFAULT ''"),
        ("web_links", "TEXT DEFAULT '[]'"),
        ("icon", "TEXT DEFAULT '📁'"),
        ("color", "TEXT DEFAULT ''"),
        ("parent_id", "INTEGER NULL"),
        ("sort_order", "INTEGER DEFAULT 0")
    ]
    for col_name, col_type in coll_new_cols:
        if col_name not in existing_coll_cols:
            cursor.execute(f"ALTER TABLE collections ADD COLUMN {col_name} {col_type}")

    cursor.execute("""
        CREATE TABLE IF NOT EXISTS paper_collections (
            paper_id INTEGER NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
            collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
            added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (paper_id, collection_id)
        )
    """)
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_collections_parent ON collections(parent_id);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_paper_collections_paper ON paper_collections(paper_id);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_paper_collections_collection ON paper_collections(collection_id);")

    cursor.execute("""
        CREATE TABLE IF NOT EXISTS collection_attachments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            collection_id INTEGER NOT NULL,
            filename TEXT NOT NULL,
            original_name TEXT NOT NULL,
            file_size INTEGER NOT NULL,
            file_ext TEXT NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (collection_id) REFERENCES collections (id) ON DELETE CASCADE
        )
    """)
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_collection_attachments_col_id ON collection_attachments(collection_id);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_collection_attachments_filename ON collection_attachments(filename);")
    cursor.execute("UPDATE collection_attachments SET file_ext = LTRIM(file_ext, '.') WHERE file_ext LIKE '.%';")

    cursor.execute("SELECT COUNT(*) FROM collections WHERE sort_order != 0")
    non_zero = cursor.fetchone()[0]
    if non_zero == 0:
        cursor.execute("SELECT id FROM collections ORDER BY id ASC")
        for idx, (cid,) in enumerate(cursor.fetchall()):
            cursor.execute("UPDATE collections SET sort_order = ? WHERE id = ?", ((idx + 1) * 10, cid))

    cursor.execute("""
        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)

    cursor.execute("""
        CREATE TABLE IF NOT EXISTS paper_attachments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            paper_id INTEGER NOT NULL,
            filename TEXT NOT NULL,
            original_name TEXT NOT NULL,
            file_size INTEGER NOT NULL,
            file_ext TEXT NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (paper_id) REFERENCES papers (id) ON DELETE CASCADE
        )
    """)
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_paper_attachments_paper_id ON paper_attachments(paper_id);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_paper_attachments_filename ON paper_attachments(filename);")

    # Migrate paper_attachments UNIQUE constraint
    try:
        cursor.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='paper_attachments'")
        t_row = cursor.fetchone()
        if t_row and t_row[0] and "UNIQUE" in t_row[0].upper():
            cursor.execute("PRAGMA foreign_keys = OFF;")
            cursor.execute("""
                CREATE TABLE paper_attachments_v2 (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    paper_id INTEGER NOT NULL,
                    filename TEXT NOT NULL,
                    original_name TEXT NOT NULL,
                    file_size INTEGER NOT NULL,
                    file_ext TEXT NOT NULL,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    FOREIGN KEY (paper_id) REFERENCES papers (id) ON DELETE CASCADE
                )
            """)
            cursor.execute("INSERT INTO paper_attachments_v2 SELECT * FROM paper_attachments")
            cursor.execute("DROP TABLE paper_attachments")
            cursor.execute("ALTER TABLE paper_attachments_v2 RENAME TO paper_attachments")
            cursor.execute("CREATE INDEX IF NOT EXISTS idx_paper_attachments_paper_id ON paper_attachments(paper_id);")
            cursor.execute("CREATE INDEX IF NOT EXISTS idx_paper_attachments_filename ON paper_attachments(filename);")
            cursor.execute("PRAGMA foreign_keys = ON;")
    except Exception as e:
        logger.warning(f"[Schema] Notice during paper_attachments migration: {e}")

    _setup_fts(cursor, rebuild=True)


def init_db(force: bool = False):
    """
    Initializes database schema with PRAGMA user_version gate (APP-06).
    If database schema is already up-to-date, returns immediately without redundant DDL checks.
    Supports linear multi-step migrations and triggers pre-migration backups before alterations.
    """
    if is_library_read_only():
        return
    with db_session() as conn:
        cursor = conn.cursor()
        cursor.execute("PRAGMA journal_mode = DELETE;")
        cursor.execute("PRAGMA synchronous = NORMAL;")
        cursor.execute("PRAGMA user_version")
        row = cursor.fetchone()
        current_v = row[0] if row else 0

        if not force and current_v >= CURRENT_SCHEMA_VERSION:
            return

        has_papers = _table_exists(cursor, "papers")

        # Case 1: Fresh clean database setup
        if not has_papers:
            _create_full_schema(cursor)
            cursor.execute(f"PRAGMA user_version = {CURRENT_SCHEMA_VERSION}")
            return

        # Case 2: Existing library requiring schema migration
        _backup_before_migration()

        # Step 2a: Unversioned legacy schema (v0) -> Migrate to v1
        if current_v == 0:
            logger.info("[Schema] Migrating legacy unversioned database to schema v1...")
            _migrate_legacy_schema(cursor)
            current_v = 1
            cursor.execute("PRAGMA user_version = 1")

        # Step 2b: Linear migration chain from current_v + 1 to CURRENT_SCHEMA_VERSION
        for target_v in range(current_v + 1, CURRENT_SCHEMA_VERSION + 1):
            migrate_fn = MIGRATIONS.get(target_v)
            if migrate_fn is None:
                raise RuntimeError(f"[Schema] Missing migration function for schema target v{target_v}")
            logger.info(f"[Schema] Applying database migration to v{target_v}...")
            migrate_fn(cursor)
            cursor.execute(f"PRAGMA user_version = {target_v}")

        if force:
            _create_paper_indexes(cursor)
            _setup_fts(cursor, rebuild=False)
            cursor.execute(f"PRAGMA user_version = {CURRENT_SCHEMA_VERSION}")


def ensure_schema_migrated_on_connection(conn: sqlite3.Connection) -> int:
    """Ensures an arbitrary target SQLite connection is migrated to CURRENT_SCHEMA_VERSION.

    Used by cross-library operations (e.g. vault_transfer_service) before writing into
    an inactive Target Vault DB that may have been last opened by an older Paperdana version.
    """
    cursor = conn.cursor()
    cursor.execute("PRAGMA user_version")
    row = cursor.fetchone()
    current_v = int(row[0]) if row else 0

    has_papers = _table_exists(cursor, "papers")
    if not has_papers:
        _create_full_schema(cursor)
        cursor.execute(f"PRAGMA user_version = {CURRENT_SCHEMA_VERSION}")
        conn.commit()
        return CURRENT_SCHEMA_VERSION

    if current_v < CURRENT_SCHEMA_VERSION:
        if current_v == 0:
            _migrate_legacy_schema(cursor)
            current_v = 1
            cursor.execute("PRAGMA user_version = 1")
        for target_v in range(current_v + 1, CURRENT_SCHEMA_VERSION + 1):
            migrate_fn = MIGRATIONS.get(target_v)
            if migrate_fn is None:
                raise RuntimeError(f"[Schema] Missing migration function for schema target v{target_v}")
            migrate_fn(cursor)
            cursor.execute(f"PRAGMA user_version = {target_v}")
        current_v = CURRENT_SCHEMA_VERSION

    # Ensure collections.web_links exists even on older v1~v8 vaults
    if _table_exists(cursor, "collections"):
        cursor.execute("PRAGMA table_info(collections)")
        coll_cols = {r[1] for r in cursor.fetchall()}
        if "web_links" not in coll_cols:
            cursor.execute("ALTER TABLE collections ADD COLUMN web_links TEXT DEFAULT '[]'")

    conn.commit()
    return current_v
