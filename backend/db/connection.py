import logging
import sqlite3
import os
import re
import threading
import time
import uuid
import socket
import contextvars
from pathlib import Path
from contextlib import contextmanager, closing
from typing import Optional, Tuple, Dict, Any

from backend.config import (
    LIBRARY_ROOT,
    PAPERS_DIR,
    ATTACHMENTS_DIR,
    DATA_DIR,
    DB_PATH,
    DB_BACKUPS_DIR,
    THUMBNAILS_DIR,
    ensure_library_structure,
    get_library_context
)

DB_DIR = DATA_DIR
BACKUPS_DIR = DB_BACKUPS_DIR
_conn_logger = logging.getLogger("paperdana.db.connection")

def natural_sort_key(text: str):
    """
    Splits text into numeric and non-numeric chunks for natural (human) alphanumeric sorting.
    e.g. '논문 1화' < '논문 2화' < '논문 10화' < '논문 20화'
    """
    if not text:
        return ()
    return tuple(
        (0, int(c), "") if (c.isascii() and c.isdigit()) else (1, 0, c.lower())
        for c in re.split(r'(\d+)', str(text))
        if c
    )

def natural_collation(str1: str, str2: str) -> int:
    """SQLite custom collation for natural sorting."""
    k1 = natural_sort_key(str1)
    k2 = natural_sort_key(str2)
    if k1 < k2:
        return -1
    elif k1 > k2:
        return 1
    return 0

SERVER_INSTANCE_ID = uuid.uuid4().hex[:12]
SERVER_HOSTNAME = socket.gethostname()

def set_library_read_only(readonly: bool) -> None:
    """현재 컨텍스트의 LibraryRuntime read_only 상태를 갱신합니다."""
    from backend.library_runtime import current_runtime

    rt = current_runtime()
    was_ro = bool(rt.read_only)
    new_ro = bool(readonly)
    rt.read_only = new_ro
    # 기본 서재일 경우 레거시 LibraryContext.read_only도 동기화 유지
    try:
        ctx = get_library_context()
        if ctx.root.resolve() == rt.root.resolve():
            ctx.set_read_only(new_ro)
    except Exception as exc:
        _conn_logger.debug("[Connection] legacy context read_only sync skipped: %s", exc)
    if new_ro and not was_ro:
        try:
            from backend.addons.sdk import cancel_running_jobs_for_library
            cancel_running_jobs_for_library(
                rt.library_id or None,
                reason="서재가 읽기 전용으로 전환되어 작업이 중지되었습니다.",
            )
        except Exception as e:
            _conn_logger.debug("[Connection] Addon job cancellation on read-only skipped: %s", e)

def is_library_read_only() -> bool:
    """현재 컨텍스트의 LibraryRuntime read_only 상태를 조회합니다."""
    from backend.library_runtime import current_runtime

    return bool(current_runtime().read_only)

SYSTEM_RECOVERY_STATE: Dict[str, Any] = {
    "is_corrupted": False,
    "error": "",
    "db_path": "",
    "detected_at": 0.0
}

def get_system_recovery_state() -> Dict[str, Any]:
    from backend.library_runtime import current_runtime

    return current_runtime().get_recovery_state()

def set_system_recovery_state(corrupted: bool, error: str = "", db_path: str = "") -> None:
    from backend.library_runtime import current_runtime

    rt = current_runtime()
    rt.set_recovery_state(corrupted, error, db_path)
    # 기본 서재일 경우 레거시 SYSTEM_RECOVERY_STATE 딕셔너리도 동기화 유지
    try:
        if get_library_context().root.resolve() == rt.root.resolve():
            SYSTEM_RECOVERY_STATE["is_corrupted"] = bool(corrupted)
            SYSTEM_RECOVERY_STATE["error"] = str(error)
            SYSTEM_RECOVERY_STATE["db_path"] = str(db_path)
            SYSTEM_RECOVERY_STATE["detected_at"] = time.time() if corrupted else 0.0
    except Exception as exc:
        _conn_logger.debug("[Connection] legacy recovery state sync skipped: %s", exc)

def is_system_in_recovery_mode() -> bool:
    from backend.library_runtime import current_runtime

    return current_runtime().is_in_recovery_mode()

def to_sqlite_uri(path: Any, mode: str = "ro") -> str:
    """
    Converts a filesystem Path or path string into a safe SQLite-compatible URI.
    Handles Windows UNC paths (e.g. \\server\\share\\... or mapped network drives resolved to UNC),
    which standard Path.as_uri() formats with a non-empty authority (file://server/share/...)
    causing sqlite3 to throw 'sqlite3.OperationalError: invalid uri authority: <server>'.
    """
    p = Path(path) if not isinstance(path, Path) else path
    resolved = p.resolve()
    resolved_str = str(resolved)
    if resolved_str.startswith(r"\\") or resolved_str.startswith("//"):
        clean_unc = resolved_str.lstrip(r"\/").replace("\\", "/")
        return f"file:////{clean_unc}?mode={mode}"
    return f"{resolved.as_uri()}?mode={mode}"


# DAT-04 (261107 감사 수용): 다중 기기 동기화용 단조 증가 시퀀스(library_change_seq) 및
# 실제 DB 쓰기 커밋 지점에서만 갱신되는 last_modifying_client_id 추적.
_request_client_id_var: contextvars.ContextVar[str] = contextvars.ContextVar(
    "paperdana_request_client_id", default=""
)
_last_modifying_client_id: str = ""
_db_write_gen_lock = threading.Lock()
_db_write_generation: int = 0


def bump_db_write_generation() -> int:
    """In-process monotonic write counter incremented on every DB commit (global + per-runtime)."""
    global _db_write_generation
    try:
        from backend.library_runtime import current_runtime
        current_runtime().bump_write_generation()
    except Exception as exc:
        _conn_logger.debug("[Connection] runtime write_generation bump skipped: %s", exc)
    with _db_write_gen_lock:
        _db_write_generation += 1
        return _db_write_generation


def get_db_write_generation() -> int:
    try:
        from backend.library_runtime import current_runtime
        return current_runtime().write_generation
    except Exception:
        return _db_write_generation


def get_db_cache_epoch(db_path: Path) -> Tuple[str, int, int, int, int, int, int]:
    """Returns a fast, tamper-proof cache epoch for a SQLite DB file:
    (path_str, in_process_write_gen, st_mtime_ns, st_size, sqlite_file_change_counter, wal_mtime_ns, wal_size).

    Reading SQLite's 4-byte file change counter at header offset 24 detects even
    same-millisecond in-place commits made by external processes or raw sqlite3 connections.
    In WAL mode, also tracks -wal sidecar (mtime_ns, size) since commits append to -wal first.
    """
    db_str = str(db_path)
    gen = _db_write_generation
    wal_mtime_ns = 0
    wal_size = 0
    try:
        wal_st = os.stat(db_str + "-wal")
        wal_mtime_ns = int(wal_st.st_mtime_ns)
        wal_size = int(wal_st.st_size)
    except OSError:
        wal_mtime_ns = 0
    try:
        st = os.stat(db_str)
        change_cnt = 0
        try:
            with open(db_str, "rb") as f:
                f.seek(24)
                hdr = f.read(4)
                if len(hdr) == 4:
                    change_cnt = int.from_bytes(hdr, "big")
        except OSError:
            pass
        return (db_str, gen, int(st.st_mtime_ns), int(st.st_size), change_cnt, wal_mtime_ns, wal_size)
    except OSError:
        return (db_str, gen, 0, 0, 0, wal_mtime_ns, wal_size)


def _bind_request_client_id(client_id: Optional[str]) -> None:
    _request_client_id_var.set(str(client_id or "").strip())


def _get_request_client_id() -> str:
    return _request_client_id_var.get()


def _set_last_modifying_client_id(client_id: str) -> None:
    global _last_modifying_client_id
    if client_id:
        cid = str(client_id)
        _last_modifying_client_id = cid
        try:
            from backend.library_runtime import current_runtime
            current_runtime().last_modifying_client_id = cid
        except Exception as exc:
            _conn_logger.debug("[Connection] runtime last_modifying_client_id sync skipped: %s", exc)


def _get_last_modifying_client_id() -> str:
    try:
        from backend.library_runtime import current_runtime
        return current_runtime().last_modifying_client_id
    except Exception:
        return _last_modifying_client_id


class _PaperdanaWriteConnection(sqlite3.Connection):
    """쓰기 트랜잭션이 실제로 행을 변경(total_changes 증가)하고 커밋될 때만
    동일 트랜잭션 안에서 settings.library_change_seq 를 +1 단조 증가시키고,
    요청의 X-Paperdana-Client-Id 를 마지막 변경자로 기록합니다 (DAT-04).
    """

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._committed_changes = 0
        self._bumping_seq = False

    def commit(self) -> None:
        if not self._bumping_seq and self.total_changes > self._committed_changes:
            self._bumping_seq = True
            try:
                super().execute(
                    "INSERT INTO settings (key, value, updated_at) VALUES ('library_change_seq', '1', CURRENT_TIMESTAMP) "
                    "ON CONFLICT(key) DO UPDATE SET "
                    "value = CAST(CAST(COALESCE(NULLIF(value, ''), '0') AS INTEGER) + 1 AS TEXT), "
                    "updated_at = CURRENT_TIMESTAMP"
                )
            except sqlite3.Error as exc:
                if "no such table" in str(exc).lower():
                    # settings 테이블 생성 전(초기 스키마 부트스트랩 등)에는 조용히 건너뜀
                    pass
                else:
                    _conn_logger.warning("[DB] library_change_seq 갱신 실패: %s", exc)
            finally:
                self._bumping_seq = False
            super().commit()
            self._committed_changes = self.total_changes
            bump_db_write_generation()
            req_cid = _get_request_client_id()
            if req_cid:
                _set_last_modifying_client_id(req_cid)
        else:
            super().commit()
            self._committed_changes = self.total_changes

    def rollback(self) -> None:
        super().rollback()
        self._committed_changes = self.total_changes


_ensured_library_roots_lock = threading.Lock()
_ensured_library_roots: set = set()

# P0-4 (261206): 전용 서버 opt-in SQLite WAL 모드 제어 및 클라우드 경로 자동 차단
_CLOUD_SYNC_PATH_MARKERS: Tuple[str, ...] = (
    "google drive",
    "googledrive",
    "my drive",
    "내 드라이브",
    "onedrive",
    "dropbox",
    "icloud",
    "box sync",
    "pcloud",
)
_wal_state_lock = threading.Lock()
_wal_configured_paths: set = set()
_wal_cloud_warned_paths: set = set()


def _is_cloud_sync_path(db_path: Path) -> bool:
    candidates = [str(db_path)]
    try:
        candidates.append(str(db_path.resolve()))
    except OSError as exc:
        _conn_logger.debug("[DB] path resolve skipped for cloud check: %s", exc)
    joined = " | ".join(candidates).lower()
    return any(marker in joined for marker in _CLOUD_SYNC_PATH_MARKERS)


def should_use_wal_mode(db_path: Optional[Path] = None) -> Tuple[bool, str]:
    """전용 서버용 SQLite WAL 모드 활성화 여부와 사유 코드를 반환한다 (P0-4).

    기본값은 Rollback Journal(DELETE) 유지.
    전용 서버(dedicated_server_mode / Docker / PAPERDANA_WAL_MODE=1)이더라도
    클라우드 동기화 폴더 경로가 감지되면 손상 방지를 위해 DELETE 모드를 강제한다.
    """
    if is_library_read_only():
        return (False, "read_only")

    env_wal = str(os.environ.get("PAPERDANA_WAL_MODE") or "").strip().lower()
    if env_wal in ("0", "false", "no", "off"):
        return (False, "env_disabled")

    is_candidate = False
    reason_if_enabled = "dedicated_server"
    if env_wal in ("1", "true", "yes", "on"):
        is_candidate = True
        reason_if_enabled = "env_enabled"
    else:
        try:
            from backend.server_config import is_dedicated_server_mode_enabled
            if is_dedicated_server_mode_enabled():
                is_candidate = True
        except Exception:
            if os.environ.get("PAPERDANA_DOCKER") == "1":
                is_candidate = True

    if not is_candidate:
        return (False, "default")

    target = Path(db_path) if db_path is not None else Path(str(DB_PATH))
    if _is_cloud_sync_path(target):
        t_str = str(target)
        with _wal_state_lock:
            should_warn = t_str not in _wal_cloud_warned_paths
            if should_warn:
                _wal_cloud_warned_paths.add(t_str)
        if should_warn:
            _conn_logger.warning(
                "[DB] 클라우드 동기화 폴더 경로가 감지되어 WAL 모드를 차단하고 DELETE 모드를 유지합니다: %s",
                target.name,
            )
        return (False, "cloud_path_blocked")

    return (True, reason_if_enabled)


def checkpoint_and_close_wal(db_path: Optional[Path] = None) -> bool:
    """WAL 로그를 메인 .db 파일로 완전 병합(TRUNCATE)하고 DELETE 모드로 전환하며 잔여 -wal/-shm 파일을 정리한다."""
    target = Path(db_path) if db_path is not None else Path(str(DB_PATH))
    t_str = str(target)
    with _wal_state_lock:
        _wal_configured_paths.discard(t_str)

    if not target.exists() or is_library_read_only():
        return False

    ok = False
    try:
        with closing(sqlite3.connect(t_str, timeout=15.0)) as conn:
            conn.execute("PRAGMA busy_timeout = 15000;")
            conn.execute("PRAGMA wal_checkpoint(TRUNCATE);")
            conn.execute("PRAGMA journal_mode = DELETE;")
        ok = True
    except Exception as exc:
        _conn_logger.warning("[DB] WAL 체크포인트/DELETE 전환 중 오류(%s): %s", target.name, exc)

    for suffix in ("-wal", "-shm"):
        sidecar = Path(t_str + suffix)
        if sidecar.exists():
            try:
                sidecar.unlink(missing_ok=True)
            except OSError as rm_err:
                _conn_logger.debug("[DB] WAL sidecar cleanup skipped (%s): %s", sidecar.name, rm_err)

    bump_db_write_generation()
    return ok


def get_connection():
    # COR-03 + P0-4:
    # - 기본값은 클라우드 동기화 폴더 손상 방지를 위해 Rollback Journal(DELETE) + busy_timeout=30000 유지.
    # - 전용 서버 모드(dedicated_server_mode / Docker / PAPERDANA_WAL_MODE=1)이고 클라우드 경로가 아닐 때만
    #   opt-in 으로 WAL + synchronous=NORMAL + wal_autocheckpoint=1000 을 활성화한다.
    use_wal = False
    if not is_library_read_only():
        # PRF-03 (261107): 매 DB 연결마다 6개 디렉터리에 mkdir() 시스템콜을 반복하지 않고,
        # 처음 열거나 DB 부모 폴더가 없을 때만 디렉터리 구조를 보장한다.
        curr_root = Path(str(LIBRARY_ROOT))
        curr_root_key = str(curr_root)
        db_parent = DB_PATH.parent
        with _ensured_library_roots_lock:
            already_ensured = curr_root_key in _ensured_library_roots
        if not already_ensured or not db_parent.exists():
            ensure_library_structure(curr_root)
            db_parent.mkdir(parents=True, exist_ok=True)
            with _ensured_library_roots_lock:
                if len(_ensured_library_roots) > 64:
                    _ensured_library_roots.clear()
                _ensured_library_roots.add(curr_root_key)
        use_wal, _ = should_use_wal_mode(DB_PATH)
        db_str = str(DB_PATH)
        if not use_wal:
            with _wal_state_lock:
                was_wal = db_str in _wal_configured_paths
            if was_wal:
                checkpoint_and_close_wal(DB_PATH)
        conn = sqlite3.connect(db_str, timeout=30.0, factory=_PaperdanaWriteConnection)
    else:
        # 읽기 전용 상태일 때는 불필요한 mkdir(Google Drive 동기화 churn)을 수행하지 않고
        # SQLite URI mode=ro로 연결하여 디스크 쓰기를 원천 차단 (P1-6 방어).
        # Windows UNC 경로(네트워크 드라이브 포함) 호환을 위해 to_sqlite_uri helper 사용.
        # COR-04: DB 파일 부재 시 쓰기 모드로 폴백하여 빈 DB 파일을 오생성하지 않도록 가드.
        if not DB_PATH.exists():
            raise FileNotFoundError(f"Read-only vault database does not exist: {DB_PATH}")

        uri_path = to_sqlite_uri(DB_PATH, mode="ro")
        try:
            conn = sqlite3.connect(uri_path, uri=True, timeout=15.0)
        except sqlite3.OperationalError:
            conn = sqlite3.connect(str(DB_PATH), timeout=15.0)
            conn.execute("PRAGMA query_only = ON;")
    conn.create_collation("NATSORT", natural_collation)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA busy_timeout = 30000;")
        conn.execute("PRAGMA foreign_keys = ON;")
        if use_wal:
            db_str = str(DB_PATH)
            with _wal_state_lock:
                need_init_wal = db_str not in _wal_configured_paths
            if need_init_wal:
                conn.execute("PRAGMA journal_mode = WAL;")
                conn.execute("PRAGMA wal_autocheckpoint = 1000;")
                with _wal_state_lock:
                    _wal_configured_paths.add(db_str)
            conn.execute("PRAGMA synchronous = NORMAL;")
    except Exception:
        pass
    return conn

@contextmanager
def db_session():
    """트랜잭션 자동 커밋/롤백 및 확실한 자원 반환을 보장하는 컨텍스트 매니저"""
    conn = get_connection()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

def check_db_integrity(db_path: Optional[Path] = None) -> Tuple[bool, str]:
    """
    Executes a fast, non-blocking PRAGMA quick_check(1) on the database.
    Returns (True, "ok") if healthy, or (False, error_detail) if malformed or inaccessible (P1-5).
    """
    target = db_path or DB_PATH
    if not target.exists():
        return True, "ok"
    if target.stat().st_size == 0:
        return False, "Database file is 0 bytes (sync in progress or corrupted)"
    try:
        uri = to_sqlite_uri(target, mode="ro")
        row = None
        try:
            with closing(sqlite3.connect(uri, uri=True, timeout=5.0)) as conn:
                cursor = conn.cursor()
                cursor.execute("PRAGMA quick_check(1);")
                row = cursor.fetchone()
        except sqlite3.OperationalError:
            # WAL(-wal/-shm) 존재 시 mode=ro URI 가 -shm 매핑에 실패할 수 있어 query_only 로 폴백 점검한다.
            with closing(sqlite3.connect(str(target), timeout=5.0)) as conn:
                conn.execute("PRAGMA query_only = ON;")
                cursor = conn.cursor()
                cursor.execute("PRAGMA quick_check(1);")
                row = cursor.fetchone()
        if row and row[0] == "ok":
            return True, "ok"
        err = row[0] if row else "unknown integrity error"
        return False, f"quick_check failed: {err}"
    except Exception as e:
        return False, str(e)


