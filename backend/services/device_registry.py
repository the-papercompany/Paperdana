"""Paperdana Connected Device Registry (device_registry.py)

Tracks active client devices (tablets, smartphones, desktop PCs) connected to the Paperdana server.
Stores state in-memory with automatic TTL expiration to ensure zero disk I/O overhead.
"""

import hashlib
import ipaddress
import json
import logging
import os
import secrets
import socket
import tempfile
import threading
import time
from collections import OrderedDict
from pathlib import Path
from typing import Any, Dict, Optional
from fastapi import Request

from backend.routers.common import (
    is_local_same_pc, _PROXY_FORWARDING_HEADERS, _is_trusted_local_host,
)

logger = logging.getLogger("paperdana.services.device_registry")

# Device retention: match session cookie duration (24 hours)
DEVICE_RETENTION_SECONDS = 86400.0  # 24 hours, matches SESSION_COOKIE_MAX_AGE
DEVICE_ONLINE_THRESHOLD_SECONDS = 180.0  # 3 minutes active threshold
DEVICE_ACTIVE_TTL_SECONDS = DEVICE_RETENTION_SECONDS  # Backward compatibility alias
_MAX_ACTIVE_DEVICES = 1024

_registry_lock = threading.Lock()
_active_devices: OrderedDict[str, Dict[str, Any]] = OrderedDict()
_revoked_device_ids: set = set()
_revocation_loaded: bool = False

# SEC-04 / SEC-02 (261107) + P0-4 (261206): 서버 발급 세션 저장소
# 키는 session_id 의 SHA-256 해시이며, host_config/sessions.json 에 해시 형태로 영속화한다.
_active_sessions: Dict[str, Dict[str, Any]] = {}
_revoked_session_hashes: set = set()
_MAX_REVOKED_SESSION_HASHES = 512
_MAX_PERSISTED_SESSIONS = 512
_sessions_loaded_path: Optional[Path] = None
_revocation_loaded_path: Optional[Path] = None

SESSION_REMEMBER_TTL_SECONDS = 86400.0 * 30  # 30일


def _hash_session_id(session_id: str) -> str:
    return hashlib.sha256(str(session_id or "").encode("utf-8")).hexdigest()


def get_sessions_file_path() -> Path:
    """세션 영속화 파일 경로(server_config.json 과 동일 디렉터리, 테스트 격리 100% 준수)."""
    from backend.server_config import get_server_config_path
    return get_server_config_path().parent / "sessions.json"


def _prune_expired_sessions_unlocked(now: float) -> bool:
    expired = [h for h, meta in _active_sessions.items() if now > float(meta.get("expires_at", 0))]
    for h in expired:
        _active_sessions.pop(h, None)
    return bool(expired)


def _ensure_sessions_loaded_unlocked() -> None:
    """디스크의 sessions.json 에서 유효 세션을 1회 지연 복원한다 (경로 변경 시 자동 재로드)."""
    global _sessions_loaded_path
    target = get_sessions_file_path()
    if _sessions_loaded_path == target:
        return
    _active_sessions.clear()
    _revoked_session_hashes.clear()
    _sessions_loaded_path = target
    if not target.exists():
        return
    try:
        raw = json.loads(target.read_text(encoding="utf-8"))
        entries = raw.get("sessions") if isinstance(raw, dict) else None
        if not isinstance(entries, dict):
            return
        now = time.time()
        for h, meta in entries.items():
            if not isinstance(h, str) or len(h) != 64 or not isinstance(meta, dict):
                continue
            try:
                exp = float(meta.get("expires_at", 0))
                iat = float(meta.get("issued_at", 0))
            except (TypeError, ValueError):
                continue
            if exp <= now:
                continue
            role = str(meta.get("role") or "admin").strip().lower()
            if role not in ("admin", "editor", "viewer"):
                continue
            try:
                tgen = int(meta.get("token_gen", 1))
            except (TypeError, ValueError):
                tgen = 1
            _active_sessions[h] = {
                "device_id": str(meta.get("device_id") or "").strip()[:64],
                "role": role,
                "key_id": str(meta.get("key_id") or ("__admin__" if role == "admin" else "")).strip()[:64],
                "key_label": str(meta.get("key_label") or "").strip()[:64],
                "token_gen": tgen if tgen >= 1 else 1,
                "issued_at": iat,
                "expires_at": exp,
            }
            if len(_active_sessions) >= _MAX_PERSISTED_SESSIONS:
                break
    except Exception as exc:
        logger.debug("[DeviceRegistry] Failed loading persisted sessions from %s: %s", target, exc)


def _persist_sessions_unlocked() -> None:
    """해시된 세션 메타만 원자적으로 sessions.json 에 기록한다 (평문 세션 키 0바이트)."""
    target = get_sessions_file_path()
    now = time.time()
    _prune_expired_sessions_unlocked(now)
    if not _active_sessions:
        try:
            target.unlink(missing_ok=True)
        except OSError as exc:
            logger.debug("[DeviceRegistry] sessions.json unlink skipped: %s", exc)
        return

    # 최대 건수 초과 시 만료가 가장 가까운 항목부터 정리
    if len(_active_sessions) > _MAX_PERSISTED_SESSIONS:
        ordered = sorted(_active_sessions.items(), key=lambda kv: float(kv[1].get("expires_at", 0)))
        for h, _ in ordered[:-_MAX_PERSISTED_SESSIONS]:
            _active_sessions.pop(h, None)

    payload = {"version": 1, "sessions": _active_sessions}
    tmp_path: Optional[Path] = None
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=str(target.parent),
            prefix="sessions.",
            suffix=".tmp",
            delete=False,
        ) as tf:
            tmp_path = Path(tf.name)
            json.dump(payload, tf, ensure_ascii=False, indent=2)
            tf.flush()
        if os.name != "nt":
            try:
                os.chmod(tmp_path, 0o600)
            except OSError as exc:
                logger.debug("[DeviceRegistry] sessions.json chmod skipped: %s", exc)
        os.replace(tmp_path, target)
    except Exception as exc:
        logger.debug("[DeviceRegistry] Failed persisting sessions to %s: %s", target, exc)
        if tmp_path is not None:
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError as rm_exc:
                logger.debug("[DeviceRegistry] sessions tmp cleanup skipped: %s", rm_exc)


def reload_sessions_from_disk() -> None:
    """서버 재기동 시뮬레이션/테스트용: 메모리 세션 캐시를 비우고 디스크에서 다시 읽는다."""
    global _sessions_loaded_path
    with _registry_lock:
        _sessions_loaded_path = None
        _ensure_sessions_loaded_unlocked()


def create_session(
    device_id: str = "",
    ttl: float = DEVICE_RETENTION_SECONDS,
    role: str = "admin",
    key_id: str = "",
    key_label: str = "",
    token_gen: Optional[int] = None,
) -> str:
    """Issues a cryptographically random session token bound to device_id, role, and key_id (SEC-04 / P0-1)."""
    session_id = f"pds_{secrets.token_urlsafe(32)}"
    session_hash = _hash_session_id(session_id)
    now = time.time()
    clean_did = (device_id or "").strip()[:64]
    clean_role = str(role or "admin").strip().lower()
    if clean_role not in ("admin", "editor", "viewer"):
        clean_role = "viewer"
    clean_kid = (key_id or ("__admin__" if clean_role == "admin" else "")).strip()[:64]
    clean_label = (key_label or ("관리자" if clean_role == "admin" else "")).strip()[:64]
    if token_gen is None:
        try:
            from backend.server_config import get_admin_token_gen
            eff_gen = get_admin_token_gen() if clean_role == "admin" else 1
        except Exception:
            eff_gen = 1
    else:
        eff_gen = max(1, int(token_gen))

    with _registry_lock:
        _ensure_sessions_loaded_unlocked()
        _prune_expired_sessions_unlocked(now)
        _revoked_session_hashes.discard(session_hash)
        _active_sessions[session_hash] = {
            "device_id": clean_did,
            "role": clean_role,
            "key_id": clean_kid,
            "key_label": clean_label,
            "token_gen": eff_gen,
            "issued_at": now,
            "expires_at": now + float(ttl),
        }
        _persist_sessions_unlocked()
    return session_id


def get_session_info(
    session_id: str,
    request_device_id: str = "",
    require_device_binding: bool = False,
) -> Optional[Dict[str, Any]]:
    """세션 토큰을 검증하고 유효 시 {role, key_id, key_label, device_id} 메타를 반환한다."""
    raw = (session_id or "").strip()
    if not raw:
        return None
    session_hash = _hash_session_id(raw)
    clean_req_did = (request_device_id or "").strip()
    now = time.time()
    meta_snapshot: Optional[Dict[str, Any]] = None
    with _registry_lock:
        _ensure_revoked_devices_loaded()
        _ensure_sessions_loaded_unlocked()
        _prune_expired_sessions_unlocked(now)
        if session_hash in _revoked_session_hashes:
            return None
        meta = _active_sessions.get(session_hash)
        if not meta:
            return None
        bound_did = (meta.get("device_id") or "").strip()
        if bound_did and bound_did in _revoked_device_ids:
            _active_sessions.pop(session_hash, None)
            _revoked_session_hashes.add(session_hash)
            _persist_sessions_unlocked()
            return None
        if require_device_binding and bound_did and (not clean_req_did or bound_did != clean_req_did):
            # 변경/관리 요청 및 토큰 헤더 재사용에서는 바인딩된 기기 ID 일치 필수 (SEC-P2-03)
            return None
        if clean_req_did:
            if clean_req_did in _revoked_device_ids:
                _active_sessions.pop(session_hash, None)
                _revoked_session_hashes.add(session_hash)
                _persist_sessions_unlocked()
                return None
            if bound_did and bound_did != clean_req_did:
                # 다른 기기 ID로 세션을 재사용(또는 차단 우회용 기기 ID 교체)하는 시도를 거부
                return None
            if not bound_did:
                meta["device_id"] = clean_req_did
                _persist_sessions_unlocked()
        meta_snapshot = dict(meta)

    if meta_snapshot is None:
        return None

    # 락 외부에서 server_config 기반 키/세대 생존 검증 수행 (교착 방지)
    role = str(meta_snapshot.get("role") or "admin")
    key_id = str(meta_snapshot.get("key_id") or "")
    key_label = str(meta_snapshot.get("key_label") or "")

    if role == "admin":
        try:
            from backend.server_config import get_admin_token_gen
            if int(meta_snapshot.get("token_gen", 1)) != get_admin_token_gen():
                revoke_session(raw)
                return None
        except Exception as exc:
            logger.debug("[DeviceRegistry] admin_token_gen check skipped: %s", exc)
    elif role in ("editor", "viewer"):
        if not key_id:
            revoke_session(raw)
            return None
        try:
            from backend.server_config import is_access_key_alive
            alive = is_access_key_alive(key_id)
            if alive is None or alive.get("role") != role:
                revoke_session(raw)
                return None
            key_label = str(alive.get("label") or key_label)
        except Exception:
            return None

    return {
        "role": role,
        "key_id": key_id,
        "key_label": key_label,
        "device_id": str(meta_snapshot.get("device_id") or ""),
        "issued_at": float(meta_snapshot.get("issued_at", 0)),
        "expires_at": float(meta_snapshot.get("expires_at", 0)),
    }


def verify_session(session_id: str, request_device_id: str = "", require_device_binding: bool = False) -> bool:
    """Verifies a server-issued session token and enforces device revocation binding (SEC-04, SEC-02, SEC-P2-03)."""
    return get_session_info(
        session_id,
        request_device_id=request_device_id,
        require_device_binding=require_device_binding,
    ) is not None


def is_session_revoked(session_id: str) -> bool:
    """Returns True if the given session_id was explicitly revoked via device disconnect or key deletion."""
    raw = (session_id or "").strip()
    if not raw:
        return False
    session_hash = _hash_session_id(raw)
    with _registry_lock:
        _ensure_sessions_loaded_unlocked()
        return session_hash in _revoked_session_hashes


def revoke_session(session_id: str) -> None:
    """Revokes a single session token (e.g. on logout)."""
    raw = (session_id or "").strip()
    if not raw:
        return
    session_hash = _hash_session_id(raw)
    with _registry_lock:
        _ensure_sessions_loaded_unlocked()
        removed = _active_sessions.pop(session_hash, None)
        if removed is not None:
            _persist_sessions_unlocked()


def revoke_sessions_by_key_id(key_id: str) -> int:
    """특정 접속 키(key_id)로 발급된 세션만 정밀 폐기한다 (타 키·관리자 세션 무영향)."""
    clean_kid = (key_id or "").strip()
    if not clean_kid:
        return 0
    with _registry_lock:
        _ensure_sessions_loaded_unlocked()
        to_remove = [
            h for h, meta in _active_sessions.items()
            if str(meta.get("key_id") or "").strip() == clean_kid
        ]
        for h in to_remove:
            _active_sessions.pop(h, None)
            if len(_revoked_session_hashes) >= _MAX_REVOKED_SESSION_HASHES:
                _revoked_session_hashes.clear()
            _revoked_session_hashes.add(h)
        if to_remove:
            _persist_sessions_unlocked()
        return len(to_remove)


def revoke_sessions_by_role(role: str) -> int:
    """특정 역할(예: 'admin')의 세션만 선택 폐기한다."""
    clean_role = (role or "").strip().lower()
    if not clean_role:
        return 0
    with _registry_lock:
        _ensure_sessions_loaded_unlocked()
        to_remove = [
            h for h, meta in _active_sessions.items()
            if str(meta.get("role") or "").strip().lower() == clean_role
        ]
        for h in to_remove:
            _active_sessions.pop(h, None)
            if len(_revoked_session_hashes) >= _MAX_REVOKED_SESSION_HASHES:
                _revoked_session_hashes.clear()
            _revoked_session_hashes.add(h)
        if to_remove:
            _persist_sessions_unlocked()
        return len(to_remove)


def _revoke_sessions_for_device_unlocked(device_id: str) -> int:
    clean_did = (device_id or "").strip()
    if not clean_did:
        return 0
    _ensure_sessions_loaded_unlocked()
    to_remove = [
        h for h, meta in _active_sessions.items()
        if (meta.get("device_id") or "").strip() == clean_did
    ]
    for h in to_remove:
        _active_sessions.pop(h, None)
        if len(_revoked_session_hashes) >= _MAX_REVOKED_SESSION_HASHES:
            _revoked_session_hashes.clear()
        _revoked_session_hashes.add(h)
    if to_remove:
        _persist_sessions_unlocked()
    return len(to_remove)


def revoke_all_sessions() -> None:
    """Invalidates all server-issued sessions and cleans up persisted sessions.json."""
    global _sessions_loaded_path
    with _registry_lock:
        _active_sessions.clear()
        _revoked_session_hashes.clear()
        _sessions_loaded_path = get_sessions_file_path()
        _persist_sessions_unlocked()

def _ensure_revoked_devices_loaded():
    global _revocation_loaded, _revocation_loaded_path
    from backend.server_config import get_server_config_path
    target = get_server_config_path()
    if not _revocation_loaded or _revocation_loaded_path != target:
        _revoked_device_ids.clear()
        try:
            from backend.server_config import get_server_setting
            persisted = get_server_setting("revoked_devices")
            if isinstance(persisted, list):
                _revoked_device_ids.update(persisted)
        except Exception as e:
            logger.debug("Failed to load revoked devices from server_config: %s", e)
        _revocation_loaded = True
        _revocation_loaded_path = target

def _persist_revoked_devices():
    try:
        from backend.server_config import save_server_config
        save_server_config({"revoked_devices": sorted(list(_revoked_device_ids))})
    except Exception as e:
        logger.debug("Failed to persist revoked devices to server_config: %s", e)


def _get_effective_client_ip(request: Request) -> str:
    """Extracts effective client IP, respecting proxy headers only from trusted proxy peers (SEC-11)."""
    from backend.routers.common import is_trusted_proxy_peer

    state_obj = getattr(request, "state", None)
    raw_peer = getattr(state_obj, "raw_peer_ip", None) if state_obj else None
    peer_ip = (raw_peer if raw_peer is not None else (request.client.host if request.client and request.client.host else "127.0.0.1")).strip()

    if is_trusted_proxy_peer(peer_ip):
        cf_ip = request.headers.get("cf-connecting-ip")
        xff = request.headers.get("x-forwarded-for")
        x_real = request.headers.get("x-real-ip")
        if cf_ip and cf_ip.strip():
            return cf_ip.strip()
        elif xff and xff.split(",")[0].strip():
            return xff.split(",")[0].strip()
        elif x_real and x_real.strip():
            return x_real.strip()

    return peer_ip


def _classify_connection(request: Request, client_ip: str) -> tuple[str, str, str]:
    """
    Returns (connection_type, connection_label, css_class_name).
    Types: 'same_pc', 'same_network', 'external'
    """
    if any(request.headers.get(h) for h in _PROXY_FORWARDING_HEADERS) or not _is_trusted_local_host(request.headers.get("host")):
        return "external", "외부 접속", "is-external"

    is_same_pc = is_local_same_pc(request)

    is_private_network = False
    try:
        cip_obj = ipaddress.ip_address(client_ip)
        is_private_network = cip_obj.is_private or cip_obj.is_loopback
    except Exception:
        pass

    if is_same_pc:
        return "same_pc", "로컬 서버", "is-same-pc"
    elif is_private_network:
        return "same_network", "내부 접속", "is-same-network"
    else:
        return "external", "외부 접속", "is-external"


def _parse_device_user_agent(user_agent: Optional[str]) -> tuple[str, str, str, str]:
    """
    Parses User-Agent into (device_type, device_name, icon_name).
    device_type: 'tablet' | 'smartphone' | 'desktop'
    icon_name: Lucide icon name ('tablet', 'smartphone', 'monitor')
    """
    ua = (user_agent or "").strip()
    ua_lower = ua.lower()

    # 1. Base device category
    if "ipad" in ua_lower or ("macintosh" in ua_lower and "mobile" in ua_lower):
        device_type = "tablet"
        icon_name = "tablet"
        base_name = "iPad"
    elif "iphone" in ua_lower:
        device_type = "smartphone"
        icon_name = "smartphone"
        base_name = "iPhone"
    elif "android" in ua_lower:
        if "mobile" in ua_lower:
            device_type = "smartphone"
            icon_name = "smartphone"
            base_name = "Android 폰"
        else:
            device_type = "tablet"
            icon_name = "tablet"
            base_name = "Android 태블릿"
    elif "windows" in ua_lower:
        device_type = "desktop"
        icon_name = "monitor"
        base_name = "Windows PC"
    elif "macintosh" in ua_lower or "mac os" in ua_lower:
        device_type = "desktop"
        icon_name = "monitor"
        base_name = "Mac"
    elif "linux" in ua_lower:
        device_type = "desktop"
        icon_name = "monitor"
        base_name = "Linux PC"
    else:
        device_type = "desktop"
        icon_name = "monitor"
        base_name = "웹 브라우저"

    # 2. Browser hint
    browser = ""
    if "edg/" in ua_lower:
        browser = "Edge"
    elif "chrome/" in ua_lower or "crios/" in ua_lower:
        browser = "Chrome"
    elif "firefox/" in ua_lower or "fxios/" in ua_lower:
        browser = "Firefox"
    elif "safari/" in ua_lower and "chrome/" not in ua_lower:
        browser = "Safari"

    return device_type, base_name, browser, icon_name


_LAN_IP_CACHE_TTL_SECONDS = 300.0
_cached_primary_lan_ip: Optional[str] = None
_cached_primary_lan_ip_at: float = 0.0


def _get_cached_primary_lan_ip() -> str:
    """Returns the primary non-loopback LAN IP of the host with a 5-minute TTL cache."""
    global _cached_primary_lan_ip, _cached_primary_lan_ip_at
    now = time.time()
    if _cached_primary_lan_ip and (now - _cached_primary_lan_ip_at < _LAN_IP_CACHE_TTL_SECONDS):
        return _cached_primary_lan_ip
    lan_ip = ""
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.connect(("8.8.8.8", 80))
            candidate = s.getsockname()[0]
            if candidate and not candidate.startswith("127."):
                lan_ip = candidate
        finally:
            s.close()
    except Exception:
        lan_ip = ""
    if not lan_ip:
        try:
            host_ip = socket.gethostbyname(socket.gethostname())
            if host_ip and not host_ip.startswith("127."):
                lan_ip = host_ip
        except Exception:
            lan_ip = ""
    if lan_ip:
        _cached_primary_lan_ip = lan_ip
        _cached_primary_lan_ip_at = now
    return lan_ip


def touch_device(
    request: Request,
    device_id: str,
    device_name_override: Optional[str] = None,
    role: Optional[str] = None,
    key_label: Optional[str] = None,
) -> None:
    """
    Registers or updates the heartbeat / activity of a client device.
    Zero-overhead: purely in-memory dictionary operation.
    """
    clean_id = (device_id or "").strip()
    if not clean_id or len(clean_id) > 64:
        return

    with _registry_lock:
        _ensure_revoked_devices_loaded()
        if clean_id in _revoked_device_ids:
            return

    client_ip = _get_effective_client_ip(request)
    conn_type, conn_label, conn_cls = _classify_connection(request, client_ip)
    display_ip = client_ip
    if conn_type == "same_pc" and client_ip in ("127.0.0.1", "::1", "localhost", "testclient"):
        display_ip = _get_cached_primary_lan_ip() or client_ip
    ua = request.headers.get("user-agent", "")
    state_obj = getattr(request, "state", None)
    eff_role = str(role if role is not None else (getattr(state_obj, "auth_role", "") or "")).strip()
    eff_key_label = str(key_label if key_label is not None else (getattr(state_obj, "auth_key_label", "") or "")).strip()
    now = time.time()

    with _registry_lock:
        existing = _active_devices.get(clean_id)
        if existing:
            existing["last_seen"] = now
            existing["ip"] = display_ip
            existing["connection_type"] = conn_type
            existing["connection_label"] = conn_label
            existing["conn_cls"] = conn_cls
            if eff_role:
                existing["role"] = eff_role
            if eff_key_label or eff_role in ("local", "admin", "personal_no_auth"):
                existing["key_label"] = eff_key_label
            if device_name_override:
                existing["device_name"] = device_name_override
            _active_devices.move_to_end(clean_id)
        else:
            if len(_active_devices) >= _MAX_ACTIVE_DEVICES:
                expired_ids = [
                    did for did, d in _active_devices.items()
                    if (now - float(d.get("last_seen", 0))) > DEVICE_RETENTION_SECONDS
                ]
                for did in expired_ids:
                    _active_devices.pop(did, None)
                while len(_active_devices) >= _MAX_ACTIVE_DEVICES:
                    _active_devices.popitem(last=False)

            dev_type, base_name, browser, icon_name = _parse_device_user_agent(ua)
            dev_name = device_name_override or (f"{base_name} ({browser})" if browser else base_name)

            _active_devices[clean_id] = {
                "device_id": clean_id,
                "device_type": dev_type,
                "base_name": base_name,
                "browser": browser,
                "device_name": dev_name,
                "icon_name": icon_name,
                "ip": display_ip,
                "connection_type": conn_type,
                "connection_label": conn_label,
                "conn_cls": conn_cls,
                "role": eff_role,
                "key_label": eff_key_label,
                "first_seen": now,
                "last_seen": now,
            }


def _format_relative_time(diff_seconds: float) -> str:
    """Formats seconds into human-readable Korean relative time string."""
    diff = max(0, int(diff_seconds))
    if diff < 10:
        return "방금 전"
    elif diff < 60:
        return f"{diff}초 전"
    elif diff < 3600:
        mins = diff // 60
        return f"{mins}분 전"
    else:
        hours = diff // 3600
        return f"{hours}시간 전"


def get_active_devices(
    current_device_id: str = "",
    only_current_device: bool = False,
    mask_ip: bool = False,
) -> Dict[str, Any]:
    """
    Prunes expired entries (older than 24h) and returns sorted list of connected devices.
    Sorted: Current device first, then online devices by last_seen, then offline devices by last_seen.

    When `only_current_device=True` (e.g. unauthenticated remote / public tryout mode),
    other clients' devices and IP addresses are completely omitted from the response.
    """
    clean_current_id = (current_device_id or "").strip()
    now = time.time()

    with _registry_lock:
        # Prune expired devices (> 24 hours)
        expired_ids = [
            did for did, d in _active_devices.items()
            if (now - d["last_seen"]) > DEVICE_RETENTION_SECONDS
        ]
        for did in expired_ids:
            _active_devices.pop(did, None)

        # Snapshot items
        active_list = []
        online_count = 0
        for did, item in _active_devices.items():
            is_current = bool(clean_current_id and did == clean_current_id)
            if only_current_device and not is_current:
                continue
            diff_sec = now - item["last_seen"]
            is_online = diff_sec <= DEVICE_ONLINE_THRESHOLD_SECONDS
            if is_online:
                online_count += 1

            status_label = "온라인" if is_online else "오프라인"
            rel_time = _format_relative_time(diff_sec)
            status_text = f"{status_label} · {rel_time}"

            active_list.append({
                "device_id": did,
                "device_type": item["device_type"],
                "base_name": item.get("base_name") or item["device_name"],
                "browser": item.get("browser", ""),
                "device_name": item["device_name"],
                "icon_name": item["icon_name"],
                "ip": "비공개" if mask_ip else item["ip"],
                "connection_type": item["connection_type"],
                "connection_label": "로컬 서버" if item["connection_type"] == "same_pc" else ("내부 접속" if item["connection_type"] == "same_network" else "외부 접속"),
                "conn_cls": item["conn_cls"],
                "is_current": is_current,
                "is_online": is_online,
                "status_label": status_label,
                "status_text": status_text,
                "status_cls": "is-online" if is_online else "is-offline",
                "role": item.get("role", ""),
                "key_label": item.get("key_label", ""),
                "last_seen_epoch": item["last_seen"],
                "last_seen_relative": rel_time,
            })

    # Sort: Current device first, then online devices (by last_seen desc), then offline devices (by last_seen desc)
    active_list.sort(key=lambda d: (not d["is_current"], not d["is_online"], -d["last_seen_epoch"]))

    return {
        "devices": active_list,
        "total_count": len(active_list),
        "online_count": online_count,
    }


def revoke_device(device_id: str) -> bool:
    """Revokes a single device by ID. Returns True if revoked, False if device cannot be revoked (e.g. same_pc)."""
    clean_id = (device_id or "").strip()
    if not clean_id:
        return False
    with _registry_lock:
        _ensure_revoked_devices_loaded()
        existing = _active_devices.get(clean_id)
        if existing and existing.get("connection_type") == "same_pc":
            return False
        _revoked_device_ids.add(clean_id)
        _active_devices.pop(clean_id, None)
        _revoke_sessions_for_device_unlocked(clean_id)
        _persist_revoked_devices()
        return True


def revoke_all_other_devices(current_device_id: str) -> int:
    """Revokes all active devices except current device and any same_pc host server device."""
    clean_current = (current_device_id or "").strip()
    revoked_count = 0
    with _registry_lock:
        _ensure_revoked_devices_loaded()
        to_revoke = []
        for did, dev in _active_devices.items():
            if did != clean_current and dev.get("connection_type") != "same_pc":
                to_revoke.append(did)
        for did in to_revoke:
            _revoked_device_ids.add(did)
            _active_devices.pop(did, None)
            _revoke_sessions_for_device_unlocked(did)
            revoked_count += 1
        if revoked_count > 0:
            _persist_revoked_devices()
    return revoked_count


def is_device_revoked(device_id: str) -> bool:
    """Returns True if the device ID is currently in the revocation pool."""
    clean_id = (device_id or "").strip()
    if not clean_id:
        return False
    with _registry_lock:
        _ensure_revoked_devices_loaded()
        return clean_id in _revoked_device_ids


def unrevoke_device(device_id: str) -> None:
    """Removes a device ID from revocation pool upon successful re-authentication."""
    clean_id = (device_id or "").strip()
    if clean_id:
        with _registry_lock:
            _ensure_revoked_devices_loaded()
            _revoked_device_ids.discard(clean_id)
            _persist_revoked_devices()


def clear_all_devices_for_testing() -> None:
    """Utility function for unit tests to reset registry state."""
    global _sessions_loaded_path, _revocation_loaded, _revocation_loaded_path
    with _registry_lock:
        _active_devices.clear()
        _revoked_device_ids.clear()
        _active_sessions.clear()
        _revoked_session_hashes.clear()
        _sessions_loaded_path = None
        _revocation_loaded = False
        _revocation_loaded_path = None
        try:
            get_sessions_file_path().unlink(missing_ok=True)
        except OSError as exc:
            logger.debug("[DeviceRegistry] test sessions.json cleanup skipped: %s", exc)

