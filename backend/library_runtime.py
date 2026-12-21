"""Paperdana Per-Request Multi-Library Runtime Manager (SSOT).

Manages concurrently mounted LibraryRuntime instances keyed by canonical resolved root path,
providing:
- Per-library PathSnapshot, RLock (via context-aware DynamicLibraryWriteLock), read_only flag,
  recovery_state, last_modifying_client_id, write_generation, cached_name, and lock observations.
- On-demand mount (up to MAX_MOUNTED_LIBRARIES) with first-mount lock, integrity, and schema checks.
- Idle unmount (IDLE_UNMOUNT_SEC = 180s) and immediate lock release when switching the host default
  library without active peers (ACTIVE_PEER_WINDOW_SEC = 60s), preserving cloud-sync safety.
- Canonical lock ordering (acquire_ordered_library_locks) for deadlock-free cross-library operations.
- Context manager (use_library_runtime) for background threads and addon jobs.
"""

from __future__ import annotations

import contextvars
import logging
import threading
import time
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional, Tuple

logger = logging.getLogger("paperdana.library_runtime")

MAX_MOUNTED_LIBRARIES = 16
IDLE_UNMOUNT_SEC = 180.0       # 3분 유휴 비기본 서재 자동 언마운트 & .paperdana.lock 해제
ACTIVE_PEER_WINDOW_SEC = 60.0  # 기본 서재 전환 시 타 클라이언트 활성 판정 창(60초)


def _norm_root_key(root: Path) -> str:
    try:
        return str(root.resolve())
    except Exception:
        return str(root)


@dataclass
class LibraryRuntime:
    """Per-library mutable runtime state isolated from other concurrently mounted libraries."""

    library_id: str
    root: Path
    snapshot: Any  # backend.config.PathSnapshot
    write_lock: threading.RLock = field(default_factory=threading.RLock)
    read_only: bool = False
    recovery_state: Dict[str, Any] = field(
        default_factory=lambda: {
            "is_corrupted": False,
            "error": "",
            "db_path": "",
            "detected_at": 0.0,
        }
    )
    last_modifying_client_id: str = ""
    write_generation: int = 0
    cached_name: Optional[str] = None
    last_accessed_mono: float = field(default_factory=time.monotonic)
    recent_clients: Dict[str, float] = field(default_factory=dict)
    peer_lock_observations: Dict[str, Any] = field(default_factory=dict)
    mount_initialized: bool = False
    _state_lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    @property
    def root_key(self) -> str:
        return _norm_root_key(self.root)

    def touch(self, client_id: str = "") -> None:
        now = time.monotonic()
        with self._state_lock:
            self.last_accessed_mono = now
            cid = str(client_id or "").strip()
            if cid:
                self.recent_clients[cid] = now
                if len(self.recent_clients) > 64:
                    cutoff = now - (ACTIVE_PEER_WINDOW_SEC * 2.0)
                    self.recent_clients = {
                        k: v for k, v in self.recent_clients.items() if v >= cutoff
                    }

    def has_active_other_clients(
        self,
        exclude_client_id: str = "",
        window_sec: float = ACTIVE_PEER_WINDOW_SEC,
    ) -> bool:
        now = time.monotonic()
        excl = str(exclude_client_id or "").strip()
        with self._state_lock:
            for cid, ts in list(self.recent_clients.items()):
                if (now - ts) > window_sec:
                    continue
                if excl and cid == excl:
                    continue
                return True
        return False

    def bump_write_generation(self) -> int:
        with self._state_lock:
            self.write_generation += 1
            return self.write_generation

    def get_recovery_state(self) -> Dict[str, Any]:
        with self._state_lock:
            return dict(self.recovery_state)

    def set_recovery_state(
        self,
        corrupted: bool,
        error: str = "",
        db_path: str = "",
    ) -> None:
        with self._state_lock:
            self.recovery_state["is_corrupted"] = bool(corrupted)
            self.recovery_state["error"] = str(error)
            self.recovery_state["db_path"] = str(db_path)
            self.recovery_state["detected_at"] = time.time() if corrupted else 0.0

    def is_in_recovery_mode(self) -> bool:
        with self._state_lock:
            return bool(self.recovery_state.get("is_corrupted"))


_request_runtime: contextvars.ContextVar[Optional[LibraryRuntime]] = (
    contextvars.ContextVar("paperdana_library_runtime", default=None)
)


def _build_snapshot_for_root(root: Path, library_id: str = "") -> Any:
    from backend.config import PathSnapshot

    resolved = root.resolve()
    data_dir = resolved / "data"
    return PathSnapshot(
        root=resolved,
        papers_dir=resolved / "papers",
        attachments_dir=resolved / "attachments",
        data_dir=data_dir,
        db_path=data_dir / "paperdana.db",
        db_backups_dir=data_dir / "db_backups",
        thumbnails_dir=data_dir / "thumbnails",
        library_id=library_id or "",
    )


class LibraryRuntimeManager:
    """Process-wide registry of concurrently mounted LibraryRuntime instances."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._runtimes: Dict[str, LibraryRuntime] = {}

    def get_by_root(self, root: Path) -> Optional[LibraryRuntime]:
        key = _norm_root_key(root)
        with self._lock:
            return self._runtimes.get(key)

    def get_by_id(self, library_id: str) -> Optional[LibraryRuntime]:
        lid = str(library_id or "").strip()
        if not lid:
            return None
        with self._lock:
            for rt in self._runtimes.values():
                if rt.library_id == lid:
                    return rt
        return None

    def is_mounted(self, root_or_id: Any) -> bool:
        if isinstance(root_or_id, Path):
            return self.get_by_root(root_or_id) is not None
        s = str(root_or_id or "").strip()
        if not s:
            return False
        with self._lock:
            if s in self._runtimes:
                return True
            for rt in self._runtimes.values():
                if rt.library_id == s:
                    return True
        return False

    def list_mounted(self) -> List[LibraryRuntime]:
        with self._lock:
            return list(self._runtimes.values())

    def get_or_create_for_snapshot(
        self,
        snap: Any,
        *,
        library_id: str = "",
        client_id: str = "",
    ) -> LibraryRuntime:
        resolved = snap.root.resolve()
        key = str(resolved)
        lid = str(library_id or getattr(snap, "library_id", "") or "").strip()
        with self._lock:
            rt = self._runtimes.get(key)
            if rt is not None:
                if lid and not rt.library_id:
                    rt.library_id = lid
                    rt.snapshot = _build_snapshot_for_root(resolved, lid)
                if client_id:
                    rt.touch(client_id)
                return rt

            # Evict oldest idle non-default runtime if cap reached
            if len(self._runtimes) >= MAX_MOUNTED_LIBRARIES:
                self._evict_one_lru_locked(exclude_key=key)

            snap_norm = _build_snapshot_for_root(resolved, lid)
            rt = LibraryRuntime(
                library_id=lid,
                root=resolved,
                snapshot=snap_norm,
            )
            if client_id:
                rt.touch(client_id)
            self._runtimes[key] = rt
            return rt

    def get_or_mount_by_id(
        self,
        library_id: str,
        *,
        client_id: str = "",
        initialize: bool = True,
    ) -> Optional[LibraryRuntime]:
        from backend.config import get_library_path_by_id, resolve_and_sync_library_id

        lid = str(library_id or "").strip()
        if not lid:
            return None

        existing = self.get_by_id(lid)
        if existing is not None:
            if not (existing.root / "data" / "paperdana.db").exists():
                self.unmount_by_root(existing.root, force=True, skip_io=True)
                return None
            existing.touch(client_id)
            if initialize and not existing.mount_initialized:
                self._initialize_runtime(existing)
            return existing

        lib_path = get_library_path_by_id(lid)
        if lib_path is None:
            return None
        resolved = lib_path.resolve()
        if not (resolved / "data" / "paperdana.db").exists():
            return None

        # Verify actual library ID on disk matches (guards stale known_libraries entries)
        try:
            disk_id = resolve_and_sync_library_id(resolved, auto_heal_clones=False)
            if disk_id and disk_id != lid:
                return None
        except Exception as exc:
            logger.debug("[LibraryRuntime] disk ID check skipped (%s): %s", resolved, exc)

        snap = _build_snapshot_for_root(resolved, lid)
        rt = self.get_or_create_for_snapshot(snap, library_id=lid, client_id=client_id)
        if initialize and not rt.mount_initialized:
            self._initialize_runtime(rt)
        return rt

    def _initialize_runtime(self, rt: LibraryRuntime) -> None:
        """Performs first-mount lock acquisition, DB integrity check, and schema check."""
        with rt.write_lock:
            if rt.mount_initialized:
                return
            with use_library_runtime(rt):
                try:
                    from backend.vault_lock import acquire_or_check_library_lock
                    from backend.db.connection import check_db_integrity
                    from backend.db.schema import init_db
                    from backend.config import ensure_library_structure

                    lock_state = acquire_or_check_library_lock(force=False)
                    if not lock_state.get("read_only"):
                        ensure_library_structure(rt.root)
                        is_healthy, integrity_err = check_db_integrity(rt.snapshot.db_path)
                        if not is_healthy:
                            logger.error(
                                "[LibraryRuntime] Malformed DB on mount (%s): %s",
                                rt.library_id or rt.root.name,
                                integrity_err,
                            )
                            rt.set_recovery_state(True, integrity_err, str(rt.snapshot.db_path))
                            rt.read_only = True
                        else:
                            try:
                                init_db()
                            except Exception as exc:
                                logger.error(
                                    "[LibraryRuntime] init_db failed on mount (%s): %s",
                                    rt.library_id or rt.root.name,
                                    exc,
                                )
                                rt.set_recovery_state(True, str(exc), str(rt.snapshot.db_path))
                                rt.read_only = True
                except Exception as exc:
                    logger.warning("[LibraryRuntime] Mount init failed (%s): %s", rt.root, exc)
                finally:
                    rt.mount_initialized = True

    def _has_running_addon_jobs(self, library_id: str, root: Optional[Path] = None) -> bool:
        lid = str(library_id or "").strip()
        if not lid and root is not None:
            try:
                from backend.config import get_library_id
                lid = str(get_library_id(root) or "").strip()
            except Exception:
                lid = ""
        if not lid:
            return False
        try:
            from backend.addons.sdk import has_running_jobs_for_library

            return has_running_jobs_for_library(lid)
        except Exception:
            return False

    def _default_root_key(self) -> str:
        from backend.config import live_snapshot

        try:
            return _norm_root_key(live_snapshot().root)
        except Exception:
            return ""

    def _evict_one_lru_locked(self, exclude_key: str = "") -> None:
        default_key = self._default_root_key()
        candidates: List[Tuple[float, str, LibraryRuntime]] = []
        for k, rt in self._runtimes.items():
            if k in (exclude_key, default_key):
                continue
            if self._has_running_addon_jobs(rt.library_id, rt.root):
                continue
            candidates.append((rt.last_accessed_mono, k, rt))
        if not candidates:
            return
        candidates.sort(key=lambda item: item[0])
        _, victim_key, victim_rt = candidates[0]
        self._cleanup_and_remove_runtime_locked(victim_key, victim_rt, skip_io=False)

    def _cleanup_and_remove_runtime_locked(
        self,
        root_key: str,
        rt: LibraryRuntime,
        *,
        skip_io: bool = False,
    ) -> None:
        if not skip_io:
            try:
                with rt.write_lock:
                    with use_library_runtime(rt):
                        if not rt.read_only and rt.snapshot.db_path.exists():
                            from backend.db.system_repo import maybe_create_auto_backup
                            from backend.db.connection import checkpoint_and_close_wal
                            from backend.vault_lock import get_library_lock_path, read_library_lock
                            from backend.db.connection import SERVER_INSTANCE_ID

                            try:
                                maybe_create_auto_backup(min_interval_sec=0, force_if_modified=True)
                            except Exception as exc:
                                logger.debug("[LibraryRuntime] Unmount backup skipped (%s): %s", rt.root, exc)
                            try:
                                checkpoint_and_close_wal(rt.snapshot.db_path)
                            except Exception as exc:
                                logger.debug("[LibraryRuntime] Unmount WAL checkpoint skipped (%s): %s", rt.root, exc)
                            try:
                                lock_path = get_library_lock_path()
                                existing = read_library_lock()
                                if existing and existing.get("instance_id") == SERVER_INSTANCE_ID:
                                    lock_path.unlink(missing_ok=True)
                            except Exception as exc:
                                logger.debug("[LibraryRuntime] Unmount lock unlink skipped (%s): %s", rt.root, exc)
            except Exception as exc:
                logger.debug("[LibraryRuntime] Cleanup during unmount failed (%s): %s", rt.root, exc)
        self._runtimes.pop(root_key, None)

    def unmount_by_root(
        self,
        root: Path,
        *,
        force: bool = False,
        skip_io: bool = False,
    ) -> bool:
        key = _norm_root_key(root)
        with self._lock:
            rt = self._runtimes.get(key)
            if rt is None:
                return False
            if not force:
                if key == self._default_root_key():
                    return False
                if self._has_running_addon_jobs(rt.library_id, rt.root):
                    return False
            self._cleanup_and_remove_runtime_locked(key, rt, skip_io=skip_io)
            return True

    def unmount_if_no_active_peers(
        self,
        root: Path,
        *,
        exclude_client_id: str = "",
        window_sec: float = ACTIVE_PEER_WINDOW_SEC,
    ) -> bool:
        """기본 서재 전환 시 최근 60초 내 타 클라이언트 접근과 실행 중인 애드온 잡이 없으면 즉시 언마운트·락 해제."""
        key = _norm_root_key(root)
        with self._lock:
            rt = self._runtimes.get(key)
            if rt is None:
                return False
            if key == self._default_root_key():
                return False
            if self._has_running_addon_jobs(rt.library_id, rt.root):
                return False
            if rt.has_active_other_clients(exclude_client_id=exclude_client_id, window_sec=window_sec):
                return False
            self._cleanup_and_remove_runtime_locked(key, rt, skip_io=False)
            return True

    def unmount_idle_runtimes(self, idle_sec: float = IDLE_UNMOUNT_SEC) -> int:
        """유휴 비기본 서재를 자동 언마운트해 .paperdana.lock 및 파일 핸들을 회수한다."""
        now = time.monotonic()
        default_key = self._default_root_key()
        to_unmount: List[Tuple[str, LibraryRuntime]] = []
        with self._lock:
            for k, rt in list(self._runtimes.items()):
                if k == default_key:
                    continue
                if (now - rt.last_accessed_mono) < idle_sec:
                    continue
                if self._has_running_addon_jobs(rt.library_id):
                    continue
                to_unmount.append((k, rt))
            for k, rt in to_unmount:
                self._cleanup_and_remove_runtime_locked(k, rt, skip_io=False)
        return len(to_unmount)

    def shutdown_all(self) -> None:
        """서버 종료 시 마운트된 모든 서재의 미백업 변경분 백업·WAL 체크포인트·본인 락 해제를 수행한다."""
        with self._lock:
            items = list(self._runtimes.items())
            for k, rt in items:
                self._cleanup_and_remove_runtime_locked(k, rt, skip_io=False)

    def reset_for_tests(self) -> None:
        with self._lock:
            self._runtimes.clear()


runtime_manager = LibraryRuntimeManager()


def current_runtime() -> LibraryRuntime:
    """Returns the LibraryRuntime bound to the current request/worker context.

    Falls back to the active PathSnapshot (default library) when outside a bound context,
    or if a unit test switched the active context mid-call.
    """
    from backend.config import current_snapshot

    snap = current_snapshot()
    bound = _request_runtime.get()
    if bound is not None and bound.root_key == _norm_root_key(snap.root):
        return bound
    return runtime_manager.get_or_create_for_snapshot(snap)


def bind_request_runtime(rt: LibraryRuntime, *, client_id: str = "") -> None:
    """Binds both the LibraryRuntime and its PathSnapshot to the current request context."""
    from backend.config import set_request_snapshot

    rt.touch(client_id)
    _request_runtime.set(rt)
    set_request_snapshot(rt.snapshot)


@contextmanager
def use_library_runtime(rt: LibraryRuntime) -> Iterator[LibraryRuntime]:
    """Context manager that binds a LibraryRuntime (and its PathSnapshot) for a worker/thread scope."""
    from backend.config import set_request_snapshot_token, reset_request_snapshot_token

    tok_rt = _request_runtime.set(rt)
    tok_snap = set_request_snapshot_token(rt.snapshot)
    try:
        yield rt
    finally:
        reset_request_snapshot_token(tok_snap)
        _request_runtime.reset(tok_rt)


class DynamicLibraryWriteLock:
    """Context-aware RLock proxy delegating to current_runtime().write_lock.

    Keeps a thread-local stack of acquired lock instances so release() always releases
    the exact RLock that was acquired on entry, even if the context changes inside the block.
    """

    def __init__(self) -> None:
        self._tls = threading.local()

    def _stack(self) -> List[threading.RLock]:
        stk = getattr(self._tls, "locks", None)
        if stk is None:
            stk = []
            self._tls.locks = stk
        return stk

    def acquire(self, blocking: bool = True, timeout: float = -1) -> bool:
        lock = current_runtime().write_lock
        ok = lock.acquire(blocking, timeout) if timeout != -1 else lock.acquire(blocking)
        if ok:
            self._stack().append(lock)
        return ok

    def release(self) -> None:
        stk = self._stack()
        if stk:
            lock = stk.pop()
            lock.release()
        else:
            current_runtime().write_lock.release()

    def __enter__(self) -> bool:
        return self.acquire()

    def __exit__(self, exc_type, exc_val, exc_tb) -> None:
        self.release()


@contextmanager
def acquire_ordered_library_locks(root_a: Path, root_b: Path) -> Iterator[Tuple[LibraryRuntime, LibraryRuntime]]:
    """Acquires write locks for two libraries in canonical sorted path order to prevent deadlocks."""
    from backend.config import resolve_and_sync_library_id

    res_a = root_a.resolve()
    res_b = root_b.resolve()
    key_a = str(res_a)
    key_b = str(res_b)

    def _rt_for(p: Path) -> LibraryRuntime:
        existing = runtime_manager.get_by_root(p)
        if existing is not None:
            return existing
        lid = ""
        try:
            if (p / "data" / "paperdana.db").exists():
                lid = resolve_and_sync_library_id(p, auto_heal_clones=False) or ""
        except Exception:
            lid = ""
        snap = _build_snapshot_for_root(p, lid)
        return runtime_manager.get_or_create_for_snapshot(snap, library_id=lid)

    rt_a = _rt_for(res_a)
    rt_b = _rt_for(res_b)

    if key_a == key_b:
        with rt_a.write_lock:
            yield rt_a, rt_b
        return

    first, second = (rt_a, rt_b) if key_a < key_b else (rt_b, rt_a)
    with first.write_lock:
        with second.write_lock:
            yield rt_a, rt_b


def get_accessible_library_ids(request: Any) -> Tuple[List[str], Dict[str, Path]]:
    """Returns (accessible_library_ids, all_registered_map) for the current request's auth role.

    - local / admin: all registered valid libraries on this host.
    - editor / viewer / personal_no_auth: only libraries with remote sharing ON (shared_library_ids).
    (Future extension point: intersect with per-key allowed_library_ids here.)
    """
    from backend.config import get_all_registered_libraries, get_default_library_id
    from backend.server_config import get_effective_shared_library_ids
    from backend.routers.common import is_local_same_pc

    registered = get_all_registered_libraries()
    if not registered:
        return [], registered

    is_local = True if request is None else is_local_same_pc(request)
    role = getattr(getattr(request, "state", None), "auth_role", None) if request is not None else "local"
    if is_local or role in ("local", "admin"):
        def_id = get_default_library_id()
        ordered = []
        if def_id and def_id in registered:
            ordered.append(def_id)
        for lid in registered:
            if lid not in ordered:
                ordered.append(lid)
        return ordered, registered

    def_id = get_default_library_id()
    shared = get_effective_shared_library_ids(set(registered.keys()), default_library_id=def_id)
    return [lid for lid in shared if lid in registered], registered

