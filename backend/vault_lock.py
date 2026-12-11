import logging
logger = logging.getLogger("paperdana.vault_lock")
import os
import sys
import time
import json
import threading
from pathlib import Path
from typing import Optional, Dict, Any

import uuid
from backend.config import (
    LIBRARY_ROOT
)
from backend.server_config import get_machine_id

_MACHINE_ID_CACHE: Optional[str] = None
_LOCK_WRITE_GUARD = threading.Lock()

def get_server_machine_id() -> str:
    """Lazy getter for machine ID to prevent import-time side-effects (OPS-02)."""
    global _MACHINE_ID_CACHE
    if _MACHINE_ID_CACHE is None:
        _MACHINE_ID_CACHE = get_machine_id()
    return _MACHINE_ID_CACHE

# Retain backward-compatible module attribute via PEP 562 lazy lookup (OPS-02)
def __getattr__(name: str) -> Any:
    if name == "SERVER_MACHINE_ID":
        return get_server_machine_id()
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
from backend.database import (

    SERVER_INSTANCE_ID, SERVER_HOSTNAME,
    set_library_read_only, is_library_read_only,
    init_db, maybe_create_auto_backup
)

LOCK_HEARTBEAT_INTERVAL = 30.0     # 30초마다 신호 갱신 및 백업 조건 점검
LOCK_STALE_THRESHOLD = 90.0        # 90초 이상 갱신 없으면 비정상 종료(Stale)로 간주
CLOCK_SKEW_PAST_TOLERANCE = 3600.0 # Q2-a: 과거 타임스탬프 오차 허용 상한(1시간). 이내는 90초 단조 관측 대기
AUTO_BACKUP_INTERVAL = 1800.0      # 메모·서지정보 수정 시 30분 간격으로 자동 스냅샷 생성

def get_library_lock_path() -> Path:
    return LIBRARY_ROOT / ".paperdana.lock"

def read_library_lock(max_retries: int = 3, retry_delay: float = 0.05) -> Optional[Dict[str, Any]]:
    """
    서재 루트의 .paperdana.lock 파일을 읽습니다.
    - 파일이 없으면 점유자 없음(None)을 반환합니다.
    - Google Drive 등 클라우드 동기화 중 일시적 잠금이나 빈 파일(0바이트) 발생 시 짧게 재시도합니다.
    - 재시도 후에도 파일이 존재하나 손상되었거나 파싱할 수 없는 경우,
      점유자 없음으로 오판하여 동시 쓰기(Split Brain)가 발생하는 것을 막기 위해
      안전한 가상 점유 상태(is_corrupted=True)를 반환합니다.
    """
    lock_path = get_library_lock_path()
    if not lock_path.exists():
        return None

    last_err = None
    for attempt in range(max_retries):
        try:
            content = lock_path.read_text(encoding="utf-8").strip()
            if not content:
                if attempt < max_retries - 1:
                    time.sleep(retry_delay)
                    continue
                raise ValueError("Lock file exists but is empty (0 bytes)")
            data = json.loads(content)
            if isinstance(data, dict):
                return data
        except Exception as e:
            last_err = e
            if attempt < max_retries - 1:
                time.sleep(retry_delay)
                continue

    # 파일이 디스크에 실재하지만 읽기/파싱에 실패한 경우:
    # 클라우드 동기화 중이거나 부분 업로드 상태일 수 있으므로 보수적으로 점유 중 취급
    logger.warning(f"Warning: .paperdana.lock exists but is unreadable or corrupted: {last_err}")
    mtime = 0.0
    try:
        mtime = lock_path.stat().st_mtime
    except Exception:
        mtime = time.time()
    return {
        "status": "corrupted",
        "instance_id": "__corrupted_or_syncing__",
        "hostname": "동기화 중 또는 알 수 없는 PC",
        "machine_id": "__unknown__",
        "updated_at": mtime,
        "is_corrupted": True
    }

def write_library_lock(max_retries: int = 3, retry_delay: float = 0.05) -> Optional[Dict[str, Any]]:
    """
    .paperdana.lock 파일을 원자적으로 씁니다.
    - 임시 파일에 기록 후 os.replace로 덮어씁니다.
    - Google Drive 동기화 프로세스 등에 의한 일시적 공유 위반(SharingViolation) 발생 시 재시도합니다.
    - 최종 실패 시 절대로 payload를 반환하지 않고 None을 반환하여 쓰기 권한이 오부여되지 않도록 방어합니다.
    """
    lock_path = get_library_lock_path()
    payload = {
        "instance_id": SERVER_INSTANCE_ID,
        "hostname": SERVER_HOSTNAME,
        "machine_id": get_server_machine_id(),
        "pid": os.getpid(),
        "updated_at": time.time(),
        "updated_iso": time.strftime("%Y-%m-%d %H:%M:%S")
    }
    tmp_lock = lock_path.with_name(
        f".paperdana.lock.{os.getpid()}.{threading.get_ident()}.{uuid.uuid4().hex[:8]}.tmp"
    )
    last_err = None
    with _LOCK_WRITE_GUARD:
        for attempt in range(max_retries):
            try:
                lock_path.parent.mkdir(parents=True, exist_ok=True)
                tmp_lock.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
                os.replace(tmp_lock, lock_path)
                return payload
            except Exception as e:
                last_err = e
                if attempt < max_retries - 1:
                    time.sleep(retry_delay)
                    continue

    logger.error(f"Warning: Failed to write .paperdana.lock after {max_retries} attempts: {last_err}")
    try:
        if tmp_lock.exists():
            tmp_lock.unlink(missing_ok=True)
    except Exception:
        pass
    return None

def _is_different_machine(existing: Dict[str, Any]) -> bool:
    owner_machine = existing.get("machine_id")
    owner_host = existing.get("hostname")
    if owner_machine:
        return owner_machine != get_server_machine_id()
    return bool(owner_host and owner_host != SERVER_HOSTNAME)


# Track peer lock observations by owner_id -> (last_remote_updated_at, local_monotonic_seen_at)
# so extreme wall-clock skew between PCs cannot cause mutual lock stealing every 30s (DATA-07).
_peer_lock_observations: Dict[str, Any] = {}


def _get_peer_observations() -> Dict[str, Any]:
    try:
        from backend.library_runtime import current_runtime
        return current_runtime().peer_lock_observations
    except Exception:
        return _peer_lock_observations


def acquire_or_check_library_lock(force: bool = False) -> Dict[str, Any]:
    """
    서재 시작 또는 하트비트 시점에 점유 상태를 확인합니다.
    - 다른 활성 PC가 점유 중이고 force=False이면 현재 서재를 읽기 전용(Read-Only)으로 전환합니다.
    - 락 파일이 존재하나 손상/0바이트(동기화 중)인 경우에도 안전을 위해 읽기 전용으로 전환합니다.
    - 내가 점유 중이었는데 다른 PC가 강제 인수(instance_id 변경)한 경우에도 즉시 읽기 전용으로 강등합니다.
    - 락 파일 쓰기에 실패할 경우 절대로 쓰기 권한을 주지 않고 읽기 전용으로 강등/유지합니다.
    """
    existing = read_library_lock()
    now = time.time()
    mono_now = time.monotonic()
    peer_obs = _get_peer_observations()

    if not force and existing:
        owner_id = existing.get("instance_id")
        last_ts = float(existing.get("updated_at") or 0)
        # Protect against clock skew (DB-08 & DATA-07)
        time_diff = now - last_ts
        if time_diff < -60:
            # DAT-P0-04 / Q2-a: 상대 PC 시계가 60초 초과 앞서 있어 미래 타임스탬프가 찍힌 경우
            # 첫 발견(prev_obs is None) 시에도 즉시 탈취하지 않고 단조 시계 기준 90초 관측 대기
            if owner_id:
                prev_obs = peer_obs.get(owner_id)
                if prev_obs is None:
                    peer_obs[owner_id] = (last_ts, mono_now)
                    is_fresh = True
                elif prev_obs[0] != last_ts:
                    peer_obs[owner_id] = (last_ts, mono_now)
                    is_fresh = True
                elif (mono_now - prev_obs[1]) < LOCK_STALE_THRESHOLD:
                    is_fresh = True
                else:
                    is_fresh = False
            else:
                is_fresh = False
        elif time_diff < 0:  # Slight clock drift (<60s in future)
            is_fresh = True
            if owner_id:
                peer_obs[owner_id] = (last_ts, mono_now)
        else:
            is_fresh = time_diff < LOCK_STALE_THRESHOLD
            if owner_id and not is_fresh:
                prev_obs = peer_obs.get(owner_id)
                if prev_obs is not None and prev_obs[0] != last_ts:
                    peer_obs[owner_id] = (last_ts, mono_now)
                    is_fresh = True
                elif prev_obs is not None and (mono_now - prev_obs[1]) < LOCK_STALE_THRESHOLD:
                    is_fresh = True
                elif prev_obs is None and time_diff <= CLOCK_SKEW_PAST_TOLERANCE:
                    # Q2-a: 과거 90초~1시간 오차 범위 내 최초 발견 시 90초 관측 대기(시계 지연 PC 보호)
                    peer_obs[owner_id] = (last_ts, mono_now)
                    is_fresh = True
            elif owner_id and is_fresh:
                peer_obs[owner_id] = (last_ts, mono_now)

        # 락 파일이 손상/동기화 중인 경우: 90초 이내 수정본이면 타 PC 동기화 가능성이 높으므로 읽기 전용으로 대기
        if existing.get("is_corrupted"):
            if is_fresh:
                set_library_read_only(True)
                return {
                    "status": "occupied_by_other",
                    "read_only": True,
                    "owner": existing,
                    "reason": "Lock file is corrupted or currently syncing"
                }

        # 오직 '서로 다른 컴퓨터(machine_id 또는 hostname 불일치)'가 최근 90초 이내에 하트비트를 찍고 있을 때만 타 PC 점유로 판정
        is_different_host = _is_different_machine(existing)

        if owner_id and owner_id != SERVER_INSTANCE_ID and is_fresh and is_different_host:
            # 다른 PC가 활발히 점유 중 -> 즉시 읽기 전용 전환
            set_library_read_only(True)
            return {
                "status": "occupied_by_other",
                "read_only": True,
                "owner": existing
            }

    # 점유 파일이 없거나, Stale(90초 경과)이거나, 동일 PC 재시작이거나, 내가 소유자이거나, force=True인 경우 점유 갱신 시도
    my_lock = write_library_lock()
    if not my_lock:
        # 락 파일 기록 실패 (예: Google Drive 동기화 독점 잠금, 퍼미션 오류 등)
        # 쓰기 권한을 부여하지 않고 읽기 전용으로 안전하게 강등/유지
        set_library_read_only(True)
        return {
            "status": "lock_write_failed",
            "read_only": True,
            "owner": existing,
            "error": "Failed to write .paperdana.lock"
        }

    if existing and existing.get("instance_id"):
        peer_obs.pop(existing.get("instance_id"), None)

    set_library_read_only(False)
    return {
        "status": "acquired",
        "read_only": False,
        "owner": my_lock
    }


def _heartbeat_single_runtime(rt) -> None:
    from backend.library_runtime import use_library_runtime

    with use_library_runtime(rt):
        was_read_only = is_library_read_only()
        lock_state = acquire_or_check_library_lock(force=False)
        if was_read_only and not lock_state.get("read_only"):
            try:
                init_db()
                from backend.config import get_papers_dir
                from backend.scanner import scan_papers_directory
                p_dir = get_papers_dir()
                if p_dir.exists():
                    scan_papers_directory(p_dir)
            except Exception as exc:
                logger.warning("[VaultLock] Promotion init_db/rescan skipped: %s", exc)
        if not lock_state.get("read_only"):
            maybe_create_auto_backup(min_interval_sec=AUTO_BACKUP_INTERVAL, force_if_modified=False)


def library_lock_heartbeat_loop():
    from backend.config import is_library_setup_completed, live_snapshot
    from backend.library_runtime import runtime_manager

    while True:
        time.sleep(LOCK_HEARTBEAT_INTERVAL)
        try:
            # 초기 설정(웰컴 모달) 완료 전에는 미생성 기본 경로에 락/DB/백업 폴더를 만들지 않는다.
            if not is_library_setup_completed():
                continue
            # 기본 서재가 런타임 매니저에 등록되도록 보장
            def_snap = live_snapshot()
            runtime_manager.get_or_create_for_snapshot(def_snap, library_id=def_snap.library_id)

            # 유휴 비기본 서재(3분 이상 무요청 & 활성 잡 없음) 자동 언마운트 · 락 해제
            try:
                runtime_manager.unmount_idle_runtimes()
            except Exception as exc:
                logger.debug("[VaultLock] Idle unmount skipped: %s", exc)

            # 마운트된 모든 서재에 대해 독립적으로 하트비트 · 승격 · 자동 백업 수행
            for rt in runtime_manager.list_mounted():
                try:
                    _heartbeat_single_runtime(rt)
                except Exception as exc:
                    logger.debug("[VaultLock] Heartbeat failed for %s: %s", rt.root, exc)
        except Exception:
            pass
