"""Paperdana 계정 상태·토큰·영수증 캐시 호스트 저장소.

- `server_config.json`과 분리된 `host_config/account_state.json`에 저장한다.
  따라서 `/api/settings`, `settings_bundle_service` 내보내기 등에 `refresh_token`이 혼입되지 않는다.
- `get_server_config_path().parent` 기준으로 경로를 결정하므로 `PAPERDANA_TESTING=1` 및
  `PAPERDANA_HOST_CONFIG_DIR` 격리를 그대로 승계한다.
- Device Authorization의 실제 `device_code`는 디스크에 쓰지 않고 프로세스 메모리 전용 TTL 맵에만 둔다.
"""

from __future__ import annotations

import copy
import json
import logging
import os
import secrets
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Dict, Optional

from backend.server_config import get_server_config_path

logger = logging.getLogger("paperdana.account.store")

_STATE_LOCK = threading.RLock()
_DEVICE_SESSIONS_LOCK = threading.Lock()
_DEVICE_SESSIONS: Dict[str, Dict[str, Any]] = {}

_MAX_DEVICE_SESSIONS = 32
_MAX_CACHED_RECEIPTS = 64
_VALID_PROVIDERS = frozenset({"google", "kakao", "naver"})


def get_account_state_path() -> Path:
    """호스트 단위 account_state.json 경로를 반환한다."""
    return (get_server_config_path().parent / "account_state.json").resolve()


def get_account_avatar_path() -> Path:
    """호스트 단위 로컬 캐시 프로필 이미지 경로를 반환한다."""
    return (get_server_config_path().parent / "account_avatar.bin").resolve()


def _empty_state() -> Dict[str, Any]:
    return {
        "version": 1,
        "account": None,
        "refresh_token": "",
        "receipts": {},
    }


def _sanitize_account_meta(raw: Any) -> Optional[Dict[str, str]]:
    if not isinstance(raw, dict):
        return None
    user_id = str(raw.get("user_id") or "").strip()[:128]
    provider = str(raw.get("provider") or "").strip().lower()
    if provider not in _VALID_PROVIDERS:
        provider = ""
    label = str(raw.get("label") or "").strip()[:128]
    nickname = str(raw.get("nickname") or label).strip()[:32]
    email_masked = str(raw.get("email_masked") or "").strip()[:128]
    connected_at = str(raw.get("connected_at") or "").strip()[:40]
    avatar_mime = str(raw.get("avatar_mime") or "").strip()[:32]
    avatar_rev = str(raw.get("avatar_rev") or "").strip()[:24]
    avatar_source_url = str(raw.get("avatar_source_url") or "").strip()[:1024]
    if avatar_mime not in ("image/png", "image/jpeg", "image/webp", "image/gif"):
        avatar_mime = ""
        avatar_rev = ""
        avatar_source_url = ""
    if not user_id:
        return None
    return {
        "user_id": user_id,
        "provider": provider,
        "label": label or nickname,
        "nickname": nickname,
        "email_masked": email_masked,
        "connected_at": connected_at,
        "avatar_mime": avatar_mime,
        "avatar_rev": avatar_rev,
        "avatar_source_url": avatar_source_url,
    }


def _sanitize_receipts(raw: Any) -> Dict[str, Dict[str, Any]]:
    if not isinstance(raw, dict):
        return {}
    out: Dict[str, Dict[str, Any]] = {}
    for addon_id, entry in raw.items():
        if len(out) >= _MAX_CACHED_RECEIPTS:
            break
        aid = str(addon_id or "").strip()
        if not aid or len(aid) > 64 or not isinstance(entry, dict):
            continue
        tok = str(entry.get("token") or "").strip()
        if not tok:
            continue
        try:
            fetched_at = int(entry.get("fetched_at") or 0)
        except Exception:
            fetched_at = 0
        out[aid] = {
            "token": tok,
            "fetched_at": max(0, fetched_at),
        }
    return out


def _sanitize_state(raw: Any) -> Dict[str, Any]:
    if not isinstance(raw, dict):
        return _empty_state()
    refresh_token = str(raw.get("refresh_token") or "").strip()[:4096]
    account = _sanitize_account_meta(raw.get("account"))
    if not refresh_token or account is None:
        return _empty_state()
    return {
        "version": 1,
        "account": account,
        "refresh_token": refresh_token,
        "receipts": _sanitize_receipts(raw.get("receipts")),
    }


def load_account_state() -> Dict[str, Any]:
    """저장된 계정 상태를 읽는다. 파일이 없거나 손상되면 빈 상태를 반환한다."""
    path = get_account_state_path()
    with _STATE_LOCK:
        if not path.is_file():
            return _empty_state()
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            return copy.deepcopy(_sanitize_state(data))
        except Exception as exc:
            logger.warning("[AccountStore] 계정 상태 읽기 실패: %s", exc)
            return _empty_state()


def _write_state_unlocked(state: Dict[str, Any]) -> Dict[str, Any]:
    clean = _sanitize_state(state)
    path = get_account_state_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path: Optional[Path] = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            prefix="account_state_",
            suffix=".tmp",
            dir=str(path.parent),
            delete=False,
        ) as tf:
            tmp_path = Path(tf.name)
            json.dump(clean, tf, ensure_ascii=False, indent=2)
            tf.flush()
            os.fsync(tf.fileno())
        if os.name != "nt":
            try:
                os.chmod(tmp_path, 0o600)
            except OSError as exc:
                logger.debug("[AccountStore] 임시 파일 chmod 생략: %s", exc)
        os.replace(str(tmp_path), str(path))
        tmp_path = None
        if os.name != "nt":
            try:
                os.chmod(path, 0o600)
            except OSError as exc:
                logger.debug("[AccountStore] 상태 파일 chmod 생략: %s", exc)
    finally:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)
    return copy.deepcopy(clean)


def save_account_session(
    *,
    user_id: str,
    provider: str,
    label: str,
    nickname: str = "",
    email_masked: str = "",
    refresh_token: str,
    connected_at: str,
    receipts: Optional[Dict[str, Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """로그인 세션을 원자적으로 저장한다."""
    with _STATE_LOCK:
        prev = load_account_state()
        merged_receipts: Dict[str, Dict[str, Any]] = {}
        if prev.get("account") and prev["account"].get("user_id") == user_id:
            merged_receipts = dict(prev.get("receipts") or {})
        if receipts:
            merged_receipts.update(receipts)
        nick = str(nickname or label or "").strip()[:32]
        return _write_state_unlocked({
            "version": 1,
            "account": {
                "user_id": user_id,
                "provider": provider,
                "label": nick or str(label or "").strip(),
                "nickname": nick,
                "email_masked": str(email_masked or "").strip()[:128],
                "connected_at": connected_at,
            },
            "refresh_token": refresh_token,
            "receipts": merged_receipts,
        })


def update_account_nickname(nickname: str) -> bool:
    """저장된 계정의 닉네임을 원자적으로 갱신한다."""
    nick = str(nickname or "").strip()[:32]
    if not nick:
        return False
    with _STATE_LOCK:
        st = load_account_state()
        if not st.get("account") or not st.get("refresh_token"):
            return False
        acct = dict(st["account"])
        acct["nickname"] = nick
        acct["label"] = nick
        st["account"] = acct
        _write_state_unlocked(st)
        return True


def update_account_profile_fields(
    *,
    nickname: Optional[str] = None,
    provider: Optional[str] = None,
    email_masked: Optional[str] = None,
) -> bool:
    """중앙 프로필 동기화 결과를 로컬 계정 메타에 원자적으로 반영한다."""
    with _STATE_LOCK:
        st = load_account_state()
        if not st.get("account") or not st.get("refresh_token"):
            return False
        acct = dict(st["account"])
        changed = False
        if nickname is not None:
            nick = str(nickname).strip()[:32]
            if nick and (acct.get("nickname") != nick or acct.get("label") != nick):
                acct["nickname"] = nick
                acct["label"] = nick
                changed = True
        if provider is not None:
            prov = str(provider).strip().lower()
            if prov in _VALID_PROVIDERS and acct.get("provider") != prov:
                acct["provider"] = prov
                changed = True
        if email_masked is not None:
            em = str(email_masked).strip()[:128]
            if acct.get("email_masked") != em:
                acct["email_masked"] = em
                changed = True
        if not changed:
            return False
        st["account"] = acct
        _write_state_unlocked(st)
        return True


def update_refresh_token(new_refresh_token: str) -> bool:
    """회전된 refresh_token을 원자적으로 갱신한다."""
    tok = str(new_refresh_token or "").strip()
    if not tok:
        return False
    with _STATE_LOCK:
        st = load_account_state()
        if not st.get("account") or not st.get("refresh_token"):
            return False
        st["refresh_token"] = tok
        _write_state_unlocked(st)
        return True


def save_cached_receipt(addon_id: str, token: str, fetched_at: Optional[int] = None) -> bool:
    """검증된 영수증 토큰을 addon_id별로 저장한다."""
    aid = str(addon_id or "").strip()
    tok = str(token or "").strip()
    if not aid or not tok:
        return False
    ts = int(time.time()) if fetched_at is None else int(fetched_at)
    with _STATE_LOCK:
        st = load_account_state()
        if not st.get("account") or not st.get("refresh_token"):
            return False
        receipts = dict(st.get("receipts") or {})
        receipts[aid] = {"token": tok, "fetched_at": ts}
        st["receipts"] = receipts
        _write_state_unlocked(st)
        return True


def save_account_avatar(raw_bytes: bytes, mime: str, rev: str, source_url: str = "") -> bool:
    """검증된 프로필 이미지 바이트를 호스트 로컬에 원자적으로 캐시한다."""
    if not raw_bytes or mime not in ("image/png", "image/jpeg", "image/webp", "image/gif"):
        return False
    avatar_path = get_account_avatar_path()
    with _STATE_LOCK:
        st = load_account_state()
        if not st.get("account") or not st.get("refresh_token"):
            return False
        avatar_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path: Optional[Path] = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="wb",
                prefix="account_avatar_",
                suffix=".tmp",
                dir=str(avatar_path.parent),
                delete=False,
            ) as tf:
                tmp_path = Path(tf.name)
                tf.write(raw_bytes)
                tf.flush()
                os.fsync(tf.fileno())
            if os.name != "nt":
                try:
                    os.chmod(tmp_path, 0o600)
                except OSError as exc:
                    logger.debug("[AccountStore] 아바타 임시 파일 chmod 생략: %s", exc)
            os.replace(str(tmp_path), str(avatar_path))
            tmp_path = None
        finally:
            if tmp_path is not None:
                tmp_path.unlink(missing_ok=True)
        acct = dict(st["account"])
        acct["avatar_mime"] = mime
        acct["avatar_rev"] = str(rev or "")[:24]
        acct["avatar_source_url"] = str(source_url or "").strip()[:1024]
        st["account"] = acct
        _write_state_unlocked(st)
        return True


def clear_account_avatar() -> bool:
    """캐시된 프로필 이미지 파일과 메타를 제거한다 (웹에서 '숨김' 선택 시)."""
    avatar_path = get_account_avatar_path()
    with _STATE_LOCK:
        st = load_account_state()
        if not st.get("account") or not st.get("refresh_token"):
            return False
        try:
            avatar_path.unlink(missing_ok=True)
        except OSError as exc:
            logger.debug("[AccountStore] 아바타 파일 제거 생략: %s", exc)
        acct = dict(st["account"])
        if not acct.get("avatar_mime") and not acct.get("avatar_rev") and not acct.get("avatar_source_url"):
            return False
        acct["avatar_mime"] = ""
        acct["avatar_rev"] = ""
        acct["avatar_source_url"] = ""
        st["account"] = acct
        _write_state_unlocked(st)
        return True


def load_account_avatar() -> Optional[tuple]:
    """캐시된 (bytes, mime, rev)를 반환한다. 없거나 미로그인 시 None."""
    avatar_path = get_account_avatar_path()
    with _STATE_LOCK:
        st = load_account_state()
        acct = st.get("account")
        if not acct or not st.get("refresh_token"):
            return None
        mime = str(acct.get("avatar_mime") or "")
        rev = str(acct.get("avatar_rev") or "")
        if not mime or not avatar_path.is_file():
            return None
        try:
            data = avatar_path.read_bytes()
            if not data:
                return None
            return (data, mime, rev)
        except OSError as exc:
            logger.debug("[AccountStore] 아바타 읽기 실패: %s", exc)
            return None


def clear_account_state() -> None:
    """저장된 토큰·계정 메타·영수증·아바타 캐시를 즉시 삭제한다."""
    path = get_account_state_path()
    avatar_path = get_account_avatar_path()
    with _STATE_LOCK:
        try:
            path.unlink(missing_ok=True)
        except OSError as exc:
            logger.warning("[AccountStore] 계정 상태 파일 삭제 실패: %s", exc)
        try:
            avatar_path.unlink(missing_ok=True)
        except OSError as exc:
            logger.debug("[AccountStore] 아바타 캐시 파일 삭제 실패: %s", exc)


# ==============================================================================
# In-Memory Device Authorization Session Store (device_code never sent to browser)
# ==============================================================================

def _prune_device_sessions_unlocked(now_ts: float) -> None:
    expired = [k for k, v in _DEVICE_SESSIONS.items() if float(v.get("expires_at", 0)) <= now_ts]
    for k in expired:
        _DEVICE_SESSIONS.pop(k, None)


def create_device_session(
    *,
    device_code: str,
    user_code: str,
    verify_url: str,
    expires_in: int,
    interval_sec: int,
) -> str:
    """중앙 device_code를 메모리에만 보관하고 브라우저용 불투명 deviceId를 반환한다."""
    now_ts = time.time()
    ttl = max(30, min(900, int(expires_in or 300)))
    device_id = secrets.token_urlsafe(24)
    with _DEVICE_SESSIONS_LOCK:
        _prune_device_sessions_unlocked(now_ts)
        while len(_DEVICE_SESSIONS) >= _MAX_DEVICE_SESSIONS:
            oldest_key = min(_DEVICE_SESSIONS, key=lambda k: float(_DEVICE_SESSIONS[k].get("created_at", 0)))
            _DEVICE_SESSIONS.pop(oldest_key, None)
        _DEVICE_SESSIONS[device_id] = {
            "device_code": str(device_code),
            "user_code": str(user_code),
            "verify_url": str(verify_url),
            "interval_sec": max(1, min(30, int(interval_sec or 3))),
            "created_at": now_ts,
            "expires_at": now_ts + ttl,
        }
    return device_id


def get_device_session(device_id: str) -> Optional[Dict[str, Any]]:
    did = str(device_id or "").strip()
    if not did:
        return None
    now_ts = time.time()
    with _DEVICE_SESSIONS_LOCK:
        _prune_device_sessions_unlocked(now_ts)
        entry = _DEVICE_SESSIONS.get(did)
        return dict(entry) if entry is not None else None


def pop_device_session(device_id: str) -> Optional[Dict[str, Any]]:
    did = str(device_id or "").strip()
    if not did:
        return None
    with _DEVICE_SESSIONS_LOCK:
        entry = _DEVICE_SESSIONS.pop(did, None)
        return dict(entry) if entry is not None else None


def clear_all_device_sessions() -> None:
    with _DEVICE_SESSIONS_LOCK:
        _DEVICE_SESSIONS.clear()
