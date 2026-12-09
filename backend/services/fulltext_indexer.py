"""
Paperdana Fulltext Indexer — 본문 색인 백그라운드 작업자.

계획서 docs/plan/261108-pdf_indexing_pipeline_fulltext_search_and_annotation_mirror_plan.md D7·D8, §5.6~5.8.

동작 원리 (정합성 점검 중심)
- 작업자는 서재 DB(papers)와 색인 DB(doc_state)를 비교해 '색인이 없거나 낡은' 논문을 스스로 찾는다.
- 스캔·업로드·파일 교체·주석 저장 같은 경로는 notify_fulltext_changed() 로 "변경이 있었다"는 신호만 보낸다.
  신호를 빠뜨려도 다음 주기 점검(RECONCILE_INTERVAL_SEC)에서 따라잡는다.
- 서재가 바뀌면 다음 점검에서 새 서재의 색인 파일로 자연스럽게 옮겨 간다. 처리 중에 바뀌면 즉시 멈춘다.

규율
- 파일 읽기: LIBRARY_WRITE_LOCK 을 짧게 잡고 바이트만 읽은 뒤 놓는다. 파싱은 락 밖 메모리 스트림에서 한다
  (사용자의 주석 저장 os.replace 가 Windows 파일 잠금에 걸리지 않게, D7).
- 서재 DB 파생 값(has_pdf_annotations, 비어 있는 지문)은 set_paper_derived_flags() 로 배치 반영한다
  (updated_at·rev 불변, 바뀐 행만, 배치당 커밋 1회, 읽기 전용이면 생략, D8).
- 테스트 실행(PAPERDANA_TESTING=1) 중에는 스레드를 자동으로 띄우지 않는다. 테스트는 run_pass() 를 직접 부른다.
"""

import gc
import logging
import os
import shutil
import tempfile
import threading
import time
from contextlib import closing
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Set, Tuple

from backend.config import (
    LIBRARY_WRITE_LOCK, PathSnapshot, get_library_context, get_or_create_library_id,
    is_library_setup_completed, load_state, resolve_library_path, utc_db_timestamp,
)
from backend.database import (
    get_papers_for_fulltext_reconcile, count_papers_for_fulltext, set_paper_derived_flags,
    open_index_connection, replace_paper_index, mark_paper_missing_in_index,
    get_doc_states, prune_orphan_docs, get_index_stats, get_index_file_size,
    prune_unknown_index_files, get_fulltext_index_dir, reset_index_file,
)
from backend.db.connection import is_system_in_recovery_mode
from backend.pdf_index_extractor import (
    EXTRACTOR_VERSION, STATUS_ENCRYPTED, STATUS_FAILED, extract,
)
from backend.server_config import get_server_setting

logger = logging.getLogger("paperdana.fulltext_indexer")

RECONCILE_INTERVAL_SEC = 600          # 신호가 없어도 이 간격으로 점검한다
LOCK_WAIT_SEC = 2.0                   # 파일 읽기 전 LIBRARY_WRITE_LOCK 대기 상한 (넘으면 다음 주기로 미룸)
LARGE_FILE_BYTES = 64 * 1024 * 1024   # 이보다 크면 메모리 대신 임시 사본을 파싱한다
FLAG_FLUSH_EVERY = 50                 # 서재 DB 파생 값 배치 크기
PAUSE_BETWEEN_PAPERS_SEC = 0.15       # 작업자 스레드에서 논문 사이 휴지 (CPU 과점유·UI 응답성 보호)
DEFER_BACKOFF_SCHEDULE = (5.0, 15.0, 60.0)  # 연속 보류(동기화 경합 등) 시 지수 백오프 대기(초)


def is_fulltext_enabled() -> bool:
    try:
        return bool(get_server_setting("fulltext_index_enabled", True))
    except Exception as e:
        logger.debug("fulltext enabled flag read failed: %s", e)
        return True


def _file_key(paper: Dict[str, Any]) -> str:
    h = str(paper.get("file_hash") or "").strip().lower()
    if h:
        return h
    return f"size:{int(paper.get('file_size') or 0)}:{int(paper.get('file_mtime_ns') or 0)}"


def _resolve_pdf(paper: Dict[str, Any]) -> Optional[Path]:
    candidates = [paper.get("filepath"), paper.get("filename")]
    for rel in candidates:
        if not rel:
            continue
        try:
            p = resolve_library_path(str(rel))
        except ValueError:
            continue
        if p is not None and p.exists() and p.is_file():
            return p
    return None


def _same_library(snap: PathSnapshot) -> bool:
    """작업 시작 때 고정한 서재가 여전히 마운트되어 유효한지 확인한다."""
    try:
        from backend.library_runtime import runtime_manager
        if runtime_manager.is_mounted(snap.root):
            return True
        current = PathSnapshot.from_context(get_library_context()).root
        return bool(current) and Path(current).resolve() == Path(snap.root).resolve()
    except Exception as e:
        logger.debug("library identity check failed: %s", e)
        return False


class FulltextIndexer:
    def __init__(self) -> None:
        self._pass_lock = threading.Lock()
        self._state_lock = threading.Lock()
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._priority_ids_by_lib: Dict[str, Set[int]] = {}
        self._status_by_lib: Dict[str, Dict[str, Any]] = {}
        self._status: Dict[str, Any] = {
            "state": "idle", "library_id": "", "pending": 0, "current_paper_id": None,
            "last_error": "", "last_pass_at": "", "processed_last_pass": 0,
        }
        self._pruned_unknown = False
        self._rebuild_requested_libs: Set[str] = set()
        self._consecutive_defer_passes = 0
        self._next_wait_sec: Optional[float] = None

    @staticmethod
    def _default_status(lib_id: str = "") -> Dict[str, Any]:
        return {
            "state": "idle", "library_id": lib_id, "pending": 0, "current_paper_id": None,
            "last_error": "", "last_pass_at": "", "processed_last_pass": 0,
        }

    # ------------------------------------------------------------------ 수명
    def start(self) -> None:
        """작업자 스레드를 띄운다 (이미 떠 있으면 무시). 테스트 실행 중에는 띄우지 않는다."""
        if os.environ.get("PAPERDANA_TESTING") == "1" and os.environ.get("PAPERDANA_FULLTEXT_WORKER") != "1":
            return
        with self._state_lock:
            if self._thread and self._thread.is_alive():
                return
            self._stop.clear()
            self._thread = threading.Thread(target=self._loop, daemon=True, name="PaperdanaFulltextIndexer")
            self._thread.start()
        self._wake.set()

    def stop(self, timeout: float = 5.0) -> None:
        self._stop.set()
        self._wake.set()
        t = self._thread
        if t and t.is_alive():
            t.join(timeout=timeout)

    def notify(self, paper_ids: Optional[Iterable[int]] = None, library_id: Optional[str] = None) -> None:
        """변경 신호. paper_ids 를 주면 해당 서재의 그 논문을 먼저 처리한다 (디스크 I/O 없음)."""
        lid = str(library_id or "").strip()
        if not lid:
            try:
                from backend.config import current_snapshot
                lid = str(current_snapshot().library_id or "").strip()
            except Exception as e:
                logger.debug("[FulltextIndexer] notify library_id resolve skipped: %s", e)
        if paper_ids:
            with self._state_lock:
                bucket = self._priority_ids_by_lib.setdefault(lid, set())
                for pid in paper_ids:
                    try:
                        bucket.add(int(pid))
                    except (TypeError, ValueError):
                        continue
        self._wake.set()

    def request_rebuild(self, library_id: Optional[str] = None) -> None:
        """전체 재색인 요청 (설정 > 'PDF 본문 색인' > 전체 재색인)."""
        lid = str(library_id or "").strip()
        if not lid:
            try:
                lid = get_or_create_library_id() if is_library_setup_completed() else ""
            except Exception as e:
                logger.debug("[FulltextIndexer] rebuild library_id resolve skipped: %s", e)
        with self._state_lock:
            self._rebuild_requested_libs.add(lid)
        self._wake.set()

    def _is_rebuild_requested(self, lib_id: str) -> bool:
        with self._state_lock:
            return (lib_id in self._rebuild_requested_libs) or ("" in self._rebuild_requested_libs)

    def _consume_rebuild(self, lib_id: str) -> bool:
        with self._state_lock:
            if lib_id not in self._rebuild_requested_libs and "" not in self._rebuild_requested_libs:
                return False
        try:
            reset_index_file(lib_id)
        except OSError as e:  # 검색 요청이 잠깐 파일을 쥐고 있으면 다음 주기에 다시 시도한다
            logger.info("[FulltextIndexer] 색인 파일을 아직 지울 수 없어 다음 주기에 다시 시도합니다: %s", e)
            self._wake.set()
            return False
        with self._state_lock:
            self._rebuild_requested_libs.discard(lib_id)
            self._rebuild_requested_libs.discard("")
        logger.info("[FulltextIndexer] 전체 재색인: 색인 파일을 새로 만듭니다 (%s).", lib_id)
        return True

    def _loop(self) -> None:
        while not self._stop.is_set():
            wait_sec = self._next_wait_sec if self._next_wait_sec is not None else RECONCILE_INTERVAL_SEC
            self._next_wait_sec = None
            self._wake.wait(timeout=wait_sec)
            self._wake.clear()
            if self._stop.is_set():
                break
            try:
                summary = self._run_all_mounted_passes(pause=PAUSE_BETWEEN_PAPERS_SEC)
                deferred = int(summary.get("deferred") or 0)
                processed = int(summary.get("processed") or 0)
                if deferred > 0 and processed == 0:
                    # 진전 없이 보류만 반복되는 경우(예: 클라우드 동기화 mtime 경합) 0초 무한 스핀루프 차단
                    if self._consecutive_defer_passes < len(DEFER_BACKOFF_SCHEDULE):
                        self._next_wait_sec = DEFER_BACKOFF_SCHEDULE[self._consecutive_defer_passes]
                    else:
                        self._next_wait_sec = RECONCILE_INTERVAL_SEC
                    self._consecutive_defer_passes += 1
                else:
                    self._consecutive_defer_passes = 0
            except Exception as e:
                logger.warning("[FulltextIndexer] 색인 주기 실패: %s", e)
                self._set(last_error=str(e)[:300], state="idle")

    def _run_all_mounted_passes(self, pause: float = 0.0) -> Dict[str, Any]:
        """마운트된 모든 서재를 라운드로빈으로 순회하며 색인한다."""
        from backend.library_runtime import runtime_manager, use_library_runtime
        from backend.config import live_snapshot

        agg: Dict[str, Any] = {"processed": 0, "pruned": 0, "missing": 0, "deferred": 0, "flags_changed": 0}
        if not is_library_setup_completed():
            return agg

        # 기본 서재 런타임 등록 보장
        def_snap = live_snapshot()
        def_rt = runtime_manager.get_or_create_for_snapshot(def_snap, library_id=def_snap.library_id)
        targets = runtime_manager.list_mounted() or [def_rt]

        for rt in targets:
            if self._stop.is_set() or not is_fulltext_enabled():
                break
            if rt.is_in_recovery_mode():
                continue
            with use_library_runtime(rt):
                res = self.run_pass(pause=pause)
                for k in ("processed", "pruned", "missing", "deferred", "flags_changed"):
                    agg[k] += int(res.get(k) or 0)
        return agg

    # ------------------------------------------------------------------ 상태
    def _set(self, lib_id: Optional[str] = None, **kw: Any) -> None:
        with self._state_lock:
            self._status.update(kw)
            target_lid = str(lib_id if lib_id is not None else kw.get("library_id") or self._status.get("library_id") or "").strip()
            if target_lid:
                st = self._status_by_lib.setdefault(target_lid, self._default_status(target_lid))
                st.update(kw)
                st["library_id"] = target_lid

    def status(self) -> Dict[str, Any]:
        lib_id = ""
        try:
            lib_id = get_or_create_library_id() if is_library_setup_completed() else ""
        except Exception as e:
            logger.debug("active library id read failed: %s", e)
        with self._state_lock:
            if lib_id and lib_id in self._status_by_lib:
                snap = dict(self._status_by_lib[lib_id])
            elif lib_id:
                snap = self._default_status(lib_id)
            else:
                snap = dict(self._status)
            rebuild_req = (lib_id in self._rebuild_requested_libs) or ("" in self._rebuild_requested_libs)
        snap["enabled"] = is_fulltext_enabled()
        snap["worker_running"] = bool(self._thread and self._thread.is_alive())
        snap["library_id"] = lib_id
        stats = {"indexed": 0, "no_text": 0, "encrypted": 0, "failed": 0, "missing": 0, "annotations": 0, "pages": 0}
        total = 0
        if lib_id:
            try:
                total = count_papers_for_fulltext()
                # DAT-P1-06: 상태 조회 경로는 read_only=True 로 열어 WAL/DDL/commit 쓰기 경합 방지
                with closing(open_index_connection(lib_id, create_if_missing=False, read_only=True)) as conn:
                    stats = get_index_stats(conn)
            except Exception as e:
                logger.debug("fulltext stats read failed: %s", e)
        snap.update(stats)
        snap["total"] = total
        done = stats["indexed"] + stats["no_text"] + stats["encrypted"] + stats["failed"] + stats["missing"]
        if snap.get("state") != "indexing":
            snap["pending"] = max(0, total - done)
        snap["size_bytes"] = get_index_file_size(lib_id) if lib_id else 0
        snap["rebuild_requested"] = rebuild_req
        if not snap["enabled"]:
            snap["state"] = "disabled"
        return snap

    # ------------------------------------------------------------------ 한 주기
    def run_pass(self, max_papers: Optional[int] = None, pause: float = 0.0) -> Dict[str, Any]:
        """점검 1회 + 낡은 논문 처리. 처리 결과 요약을 돌려준다 (테스트에서 직접 호출)."""
        if not self._pass_lock.acquire(blocking=False):
            return {"skipped": "busy"}
        try:
            return self._run_pass_locked(max_papers, pause)
        finally:
            self._pass_lock.release()

    def _run_pass_locked(self, max_papers: Optional[int], pause: float) -> Dict[str, Any]:
        from backend.library_runtime import current_runtime, use_library_runtime

        summary: Dict[str, Any] = {"processed": 0, "pruned": 0, "missing": 0, "deferred": 0, "flags_changed": 0}
        if not is_fulltext_enabled():
            self._set(state="disabled")
            summary["skipped"] = "disabled"
            return summary
        if not is_library_setup_completed() or is_system_in_recovery_mode():
            self._set(state="idle")
            summary["skipped"] = "unavailable"
            return summary

        rt = current_runtime()
        snap = rt.snapshot
        lib_id = rt.library_id or snap.library_id or get_or_create_library_id(snap.root)
        if not lib_id:
            summary["skipped"] = "no_library_id"
            return summary

        with use_library_runtime(rt):
            try:
                summary["rebuilt"] = self._consume_rebuild(lib_id)
                self._prune_unknown_files_once()
                papers = get_papers_for_fulltext_reconcile()
                by_id = {int(p["id"]): p for p in papers}
                with closing(open_index_connection(lib_id)) as conn:
                    summary["pruned"] = prune_orphan_docs(conn, by_id.keys())
                    conn.commit()
                    states = get_doc_states(conn)
                    todo, missing = self._plan(papers, states, lib_id=lib_id)
                    for pid in missing:
                        p = by_id[pid]
                        mark_paper_missing_in_index(conn, pid, p.get("uid") or "", _file_key(p), EXTRACTOR_VERSION)
                    summary["missing"] = len(missing)
                    conn.commit()

                    if max_papers is not None:
                        todo = todo[:max_papers]
                    self._set(lib_id=lib_id, state="indexing" if todo else "idle", library_id=lib_id, pending=len(todo))

                    pending_flags: List[Tuple[int, int, str, str]] = []
                    for i, pid in enumerate(todo):
                        if self._stop.is_set() or not is_fulltext_enabled() or self._is_rebuild_requested(lib_id):
                            break
                        if not _same_library(snap):
                            logger.info("[FulltextIndexer] 서재가 언마운트되어 이번 주기를 멈춥니다.")
                            break
                        self._set(lib_id=lib_id, current_paper_id=pid, pending=len(todo) - i)
                        outcome = self._index_one(conn, by_id[pid], snap=snap)
                        if outcome is None:
                            summary["deferred"] += 1
                            continue
                        conn.commit()
                        summary["processed"] += 1
                        if outcome is not False:
                            pending_flags.append(outcome)
                        if len(pending_flags) >= FLAG_FLUSH_EVERY:
                            from backend.db.connection import is_library_read_only
                            if not is_library_read_only() and _same_library(snap):
                                summary["flags_changed"] += set_paper_derived_flags(pending_flags, expected_library_id=lib_id)
                            pending_flags = []
                        if pause:
                            time.sleep(pause)
                    if pending_flags:
                        from backend.db.connection import is_library_read_only
                        if not is_library_read_only() and _same_library(snap):
                            summary["flags_changed"] += set_paper_derived_flags(pending_flags, expected_library_id=lib_id)
            finally:
                self._set(lib_id=lib_id, state="idle", current_paper_id=None, last_pass_at=utc_db_timestamp(),
                          processed_last_pass=summary["processed"])
                if summary["processed"] > 0 or summary["deferred"] > 0:
                    gc.collect()
                if self._is_rebuild_requested(lib_id):
                    self._wake.set()
        return summary

    def _plan(self, papers: List[Dict[str, Any]], states: Dict[int, Dict[str, Any]], lib_id: str = "") -> Tuple[List[int], List[int]]:
        todo: List[int] = []
        missing: List[int] = []
        for p in papers:
            if int(p.get("is_deleted") or 0):
                continue
            pid = int(p["id"])
            st = states.get(pid)
            if int(p.get("is_missing") or 0):
                if st is None or st.get("status") != "missing":
                    missing.append(pid)
                continue
            stale = (
                st is None
                or st.get("file_hash") != _file_key(p)
                or (st.get("paper_uid") or "") != (p.get("uid") or "")
                or int(st.get("extractor_version") or 0) != EXTRACTOR_VERSION
                or st.get("status") == "missing"
            )
            if stale:
                todo.append(pid)
        with self._state_lock:
            prio_bucket = self._priority_ids_by_lib.get(lib_id, set()) | self._priority_ids_by_lib.get("", set())
            prio = [pid for pid in todo if pid in prio_bucket]
            if lib_id in self._priority_ids_by_lib:
                self._priority_ids_by_lib[lib_id].difference_update(prio)
            if "" in self._priority_ids_by_lib:
                self._priority_ids_by_lib[""].difference_update(prio)
        prio_set = set(prio)
        rest = sorted((pid for pid in todo if pid not in prio_set), reverse=True)
        return prio + rest, missing

    def _read_source(self, path: Path) -> Tuple[Optional[Any], Optional[Path], Optional[Tuple[int, int]]]:
        """LIBRARY_WRITE_LOCK 을 짧게 잡고 바이트(또는 대형 파일 임시 사본)와 읽기 시점 stat 을 얻는다. 락을 못 잡으면 (None, None, None)."""
        if not LIBRARY_WRITE_LOCK.acquire(timeout=LOCK_WAIT_SEC):
            return None, None, None
        try:
            st = path.stat()
            stat_before = (int(st.st_size), int(st.st_mtime_ns))
            if st.st_size > LARGE_FILE_BYTES:
                folder = get_fulltext_index_dir()
                folder.mkdir(parents=True, exist_ok=True)
                fd, tmp = tempfile.mkstemp(prefix="extract_", suffix=".pdf", dir=str(folder))
                os.close(fd)
                shutil.copyfile(path, tmp)
                return None, Path(tmp), stat_before
            return path.read_bytes(), None, stat_before
        finally:
            LIBRARY_WRITE_LOCK.release()

    def _index_one(self, conn, paper: Dict[str, Any], snap: Optional[PathSnapshot] = None):
        """논문 하나를 색인한다. 반환: 파생 값 튜플 / False(파생 값 없음) / None(이번 주기 보류)."""
        pid = int(paper["id"])
        uid = paper.get("uid") or ""
        key = _file_key(paper)
        path = _resolve_pdf(paper)
        if path is None:
            mark_paper_missing_in_index(conn, pid, uid, key, EXTRACTOR_VERSION)
            return False
        tmp_copy: Optional[Path] = None
        stat_before: Optional[Tuple[int, int]] = None
        try:
            try:
                data, tmp_copy, stat_before = self._read_source(path)
            except OSError as e:
                logger.warning("[FulltextIndexer] 논문 #%s 파일 읽기 실패: %s", pid, e)
                replace_paper_index(conn, pid, uid, key, STATUS_FAILED, 0, [], [], 0, EXTRACTOR_VERSION, error=str(e))
                return False
            if data is None and tmp_copy is None:
                return None
            res = extract(data if data is not None else tmp_copy, mode="full")
        finally:
            if tmp_copy is not None:
                try:
                    tmp_copy.unlink(missing_ok=True)
                except OSError as e:
                    logger.debug("temp extract copy cleanup skipped: %s", e)

        # DAT-P1-06: 추출 도중 서재가 전환되었거나 파일/키가 변경된 경우(예: 리더 주석 저장) 최신 거울을 덮어쓰지 않고 보류
        if snap is not None and not _same_library(snap):
            return None
        try:
            from backend.db.paper_repo import get_paper_by_id
            latest_paper = get_paper_by_id(pid)
            if not latest_paper or int(latest_paper.get("is_deleted") or 0) or _file_key(latest_paper) != key:
                # 0초 무한 스핀루프 방지: _wake.set() 대신 deferred 반환 후 _loop 백오프/다음 정합성 점검에 위임
                return None
            curr_path = _resolve_pdf(latest_paper)
            if curr_path is None:
                mark_paper_missing_in_index(conn, pid, uid, key, EXTRACTOR_VERSION)
                return False
            st_disk = curr_path.stat()
            if stat_before is not None and (int(st_disk.st_size), int(st_disk.st_mtime_ns)) != stat_before:
                # 클라우드 동기화(Google Drive 등)의 mtime 갱신 경합 시 0초 즉시 재파싱 대신 백오프 재시도
                return None
        except OSError as st_err:
            logger.debug("[FulltextIndexer] Pre-write file key recheck skipped: %s", st_err)

        annots = [vars(a) for a in res.annotations]
        replace_paper_index(conn, pid, uid, key, res.status, res.page_count, res.pages, annots,
                            res.text_chars, EXTRACTOR_VERSION, error=res.error)
        if res.status in (STATUS_FAILED, STATUS_ENCRYPTED):
            return False
        return (pid, res.has_annotations, res.text_fp_0, res.text_fp_1)

    def _prune_unknown_files_once(self) -> None:
        if self._pruned_unknown:
            return
        self._pruned_unknown = True
        try:
            known = list((load_state().get("known_libraries") or {}).keys())
            active = get_or_create_library_id()
            if active:
                known.append(active)
            removed = prune_unknown_index_files(known)
            if removed:
                logger.info("[FulltextIndexer] 등록되지 않은 서재의 색인 %d개를 지웠습니다.", len(removed))
        except Exception as e:
            logger.debug("unknown index prune skipped: %s", e)


_indexer = FulltextIndexer()


def get_fulltext_indexer() -> FulltextIndexer:
    return _indexer


def start_fulltext_indexer() -> None:
    _indexer.start()


def stop_fulltext_indexer() -> None:
    _indexer.stop()


def notify_fulltext_changed(paper_ids: Optional[Iterable[int]] = None) -> None:
    """파일 변경 경로가 부르는 신호 함수. 실패해도 호출자에게 예외를 던지지 않는다."""
    try:
        _indexer.notify(paper_ids)
    except Exception as e:
        logger.debug("fulltext notify skipped: %s", e)
