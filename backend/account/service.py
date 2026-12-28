"""Paperdana 계정 및 공식 애드온 소유권 서비스 조율 계층.

- 메모리 전용 `access_token` 관리 및 회전형 `refresh_token` 자동 갱신
- Ed25519 영수증 로컬 검증 + 24시간 주기 백그라운드 무음 갱신 (오프라인 30일 유예)
- 공식 애드온 스코프 제한 (`first_party` 또는 공식 allowlist)
"""

from __future__ import annotations

import hashlib
import logging
import os
import platform
import re
import sys
import threading
import time
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

from backend.account import client, receipt, store
from backend.config import is_dev_workspace
from backend.version import __version__

logger = logging.getLogger("paperdana.account.service")

_ADDON_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
_PRODUCT_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
_CLAIM_TYPE_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")

# 공식 소유권 브리지 허용 애드온 allowlist (catalog_origin == official_index / first_party와 병행)
OFFICIAL_ENTITLEMENT_ADDON_IDS = frozenset({"dana"})

_BACKGROUND_REFRESH_INTERVAL_SEC = 24 * 3600
_ACCESS_TOKEN_SAFETY_MARGIN_SEC = 60
_PROFILE_SYNC_MIN_INTERVAL_SEC = 2.0

_TOKEN_LOCK = threading.Lock()
_CACHED_ACCESS_TOKEN: str = ""
_CACHED_ACCESS_EXPIRES_AT: float = 0.0
_CACHED_ACCESS_USER_ID: str = ""
_LAST_UPSTREAM_OFFLINE: bool = False
_LAST_PROFILE_SYNC_AT: float = 0.0
_PROFILE_SYNC_LOCK = threading.Lock()

_BG_REFRESH_LOCK = threading.Lock()
_BG_REFRESH_INFLIGHT: set = set()

_VB_AVATAR_CACHE_LOCK = threading.Lock()
_VB_AVATAR_CACHE: Dict[str, Tuple[float, Optional[Tuple[bytes, str]]]] = {}
_VB_AVATAR_CACHE_MAX = 64
_VB_AVATAR_HIT_TTL_SEC = 600.0
_VB_AVATAR_MISS_TTL_SEC = 60.0
_VB_USER_ID_RE = re.compile(r"^[A-Za-z0-9_-]{4,64}$")

_VB_STATUS_CACHE_LOCK = threading.Lock()
_VB_STATUS_CACHE: Optional[Tuple[float, Dict[str, Any]]] = None
_VB_STATUS_TTL_SEC = 5.0


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _reset_memory_token() -> None:
    global _CACHED_ACCESS_TOKEN, _CACHED_ACCESS_EXPIRES_AT, _CACHED_ACCESS_USER_ID
    with _TOKEN_LOCK:
        _CACHED_ACCESS_TOKEN = ""
        _CACHED_ACCESS_EXPIRES_AT = 0.0
        _CACHED_ACCESS_USER_ID = ""


def reset_runtime_state_for_tests() -> None:
    """테스트 격리용 메모리 캐시 초기화."""
    global _LAST_UPSTREAM_OFFLINE, _LAST_PROFILE_SYNC_AT
    _reset_memory_token()
    with _TOKEN_LOCK:
        _LAST_UPSTREAM_OFFLINE = False
    with _PROFILE_SYNC_LOCK:
        _LAST_PROFILE_SYNC_AT = 0.0
    with _BG_REFRESH_LOCK:
        _BG_REFRESH_INFLIGHT.clear()
    with _VB_AVATAR_CACHE_LOCK:
        _VB_AVATAR_CACHE.clear()
    global _VB_STATUS_CACHE
    with _VB_STATUS_CACHE_LOCK:
        _VB_STATUS_CACHE = None
    store.clear_all_device_sessions()


def _set_memory_token(user_id: str, access_token: str, expires_in: int) -> None:
    global _CACHED_ACCESS_TOKEN, _CACHED_ACCESS_EXPIRES_AT, _CACHED_ACCESS_USER_ID, _LAST_UPSTREAM_OFFLINE
    ttl = max(60, min(86400, int(expires_in or 900)))
    with _TOKEN_LOCK:
        _CACHED_ACCESS_USER_ID = str(user_id or "")
        _CACHED_ACCESS_TOKEN = str(access_token or "")
        _CACHED_ACCESS_EXPIRES_AT = time.time() + ttl
        _LAST_UPSTREAM_OFFLINE = False


def _set_offline_flag(is_offline: bool) -> None:
    global _LAST_UPSTREAM_OFFLINE
    with _TOKEN_LOCK:
        _LAST_UPSTREAM_OFFLINE = bool(is_offline)


def is_addon_entitlement_eligible(addon_id: str) -> bool:
    """해당 애드온 ID가 공식 계정/소유권 브리지 사용 대상인지 검증한다."""
    aid = str(addon_id or "").strip()
    if not _ADDON_ID_RE.fullmatch(aid):
        return False

    # 1) 설치된 애드온 메타에서 검증된 first_party 티어인지 확인
    try:
        from backend.addons import registry
        manifests = registry.load_manifests()
        if aid in manifests:
            desc = registry.describe(aid)
            if desc and desc.get("tier") == "first_party":
                return True
    except Exception as exc:
        logger.debug("[AccountService] 애드온 매니페스트 조회 생략(%s): %s", aid, exc)

    # 2) 공식 allowlist (배포 전/테스트/개발 사이드로드 포함)
    if aid in OFFICIAL_ENTITLEMENT_ADDON_IDS:
        # 프로덕션에서 비공식 third_party로 위장 설치된 경우 차단
        try:
            from backend.addons import registry
            manifests = registry.load_manifests()
            if aid in manifests:
                desc = registry.describe(aid)
                if desc and desc.get("tier") == "first_party":
                    return True
                if os.environ.get("PAPERDANA_TESTING") == "1" or is_dev_workspace():
                    return True
                return False
        except Exception as exc:
            logger.debug("[AccountService] allowlist 애드온 티어 조회 생략(%s): %s", aid, exc)
        return True

    return False


def get_account_status() -> Dict[str, Any]:
    st = store.load_account_state()
    acct = st.get("account")
    signed_in = bool(acct and st.get("refresh_token"))
    with _TOKEN_LOCK:
        offline = _LAST_UPSTREAM_OFFLINE
    manage_url = f"{client.get_auth_base()}/account"
    if not signed_in:
        return {
            "signedIn": False,
            "provider": None,
            "label": "",
            "nickname": "",
            "emailMasked": "",
            "userId": None,
            "avatarUrl": None,
            "offline": False,
            "manageUrl": manage_url,
        }
    avatar_rev = str(acct.get("avatar_rev") or "").strip()
    has_avatar = bool(avatar_rev and acct.get("avatar_mime") and store.get_account_avatar_path().is_file())
    nick = str(acct.get("nickname") or acct.get("label") or "").strip()
    email_masked = str(acct.get("email_masked") or "").strip()
    return {
        "signedIn": True,
        "provider": acct.get("provider") or None,
        "label": nick,
        "nickname": nick,
        "emailMasked": email_masked,
        "userId": acct.get("user_id") or None,
        "avatarUrl": f"/api/account/avatar?v={avatar_rev}" if has_avatar else None,
        "offline": offline,
        "manageUrl": manage_url,
    }


def get_account_avatar() -> Optional[Tuple[bytes, str, str]]:
    """로컬 캐시된 프로필 이미지 (bytes, mime, rev)를 반환한다."""
    return store.load_account_avatar()


def start_device_login() -> Dict[str, Any]:
    res = client.start_device_auth()
    _set_offline_flag(False)
    device_id = store.create_device_session(
        device_code=res["device_code"],
        user_code=res["user_code"],
        verify_url=res["verify_url"],
        expires_in=res["expires_in"],
        interval_sec=res["interval_sec"],
    )
    return {
        "deviceId": device_id,
        "userCode": res["user_code"],
        "verifyUrl": res["verify_url"],
        "expiresIn": res["expires_in"],
        "intervalSec": res["interval_sec"],
    }


def _extract_receipt_map(payload: Dict[str, Any], *, expected_sub: str) -> Dict[str, Dict[str, Any]]:
    """로그인 응답에 초기 영수증이 동봉된 경우 서명을 검증해 캐시 맵을 만든다."""
    out: Dict[str, Dict[str, Any]] = {}
    now_ts = int(time.time())
    iss = client.get_api_base()

    raw_map = payload.get("receipts")
    if isinstance(raw_map, dict):
        for aid, tok in raw_map.items():
            if not isinstance(tok, str) or not _ADDON_ID_RE.fullmatch(str(aid)):
                continue
            vr = receipt.verify_receipt_token(tok, expected_addon=str(aid), expected_sub=expected_sub, expected_iss=iss)
            if vr.valid:
                out[str(aid)] = {"token": tok, "fetched_at": now_ts}

    single_tok = payload.get("receipt")
    single_aid = str(payload.get("addon_id") or payload.get("addon") or "").strip()
    if isinstance(single_tok, str) and single_tok and _ADDON_ID_RE.fullmatch(single_aid):
        vr = receipt.verify_receipt_token(single_tok, expected_addon=single_aid, expected_sub=expected_sub, expected_iss=iss)
        if vr.valid:
            out[single_aid] = {"token": single_tok, "fetched_at": now_ts}

    return out


def poll_device_login(device_id: str) -> Dict[str, Any]:
    sess = store.get_device_session(device_id)
    if sess is None:
        return {"status": "expired"}

    res = client.poll_device_auth(sess["device_code"])
    _set_offline_flag(False)
    status = str(res.get("status") or "").strip().lower()

    if status == "pending":
        return {"status": "pending"}
    if status in ("expired", "denied"):
        store.pop_device_session(device_id)
        return {"status": status}
    if status != "approved":
        return {"status": "pending"}

    acct_raw = res.get("account") if isinstance(res.get("account"), dict) else {}
    user_id = str(acct_raw.get("userId") or acct_raw.get("user_id") or res.get("user_id") or "").strip()
    provider = str(acct_raw.get("provider") or res.get("provider") or "").strip().lower()
    nickname = str(acct_raw.get("nickname") or acct_raw.get("label") or res.get("label") or "").strip()
    email_masked = str(acct_raw.get("emailMasked") or acct_raw.get("email_masked") or "").strip()
    label = nickname or email_masked
    avatar_url = str(acct_raw.get("avatarUrl") or acct_raw.get("avatar_url") or res.get("avatar_url") or "").strip()
    refresh_tok = str(res.get("refresh_token") or res.get("refreshToken") or "").strip()
    access_tok = str(res.get("access_token") or res.get("accessToken") or "").strip()
    try:
        expires_in = int(res.get("expires_in") or res.get("expiresIn") or 900)
    except Exception:
        expires_in = 900

    if not user_id or not refresh_tok:
        raise client.AccountUpstreamError("로그인 승인 응답에 필수 정보가 누락되었습니다.", status_code=502, code="invalid_response")

    store.pop_device_session(device_id)
    initial_receipts = _extract_receipt_map(res, expected_sub=user_id)
    store.save_account_session(
        user_id=user_id,
        provider=provider,
        label=label,
        nickname=nickname,
        email_masked=email_masked,
        refresh_token=refresh_tok,
        connected_at=_now_iso(),
        receipts=initial_receipts,
    )
    if avatar_url:
        dl = client.download_avatar_bytes(avatar_url)
        if dl is not None:
            raw_img, mime = dl
            rev = hashlib.sha256(raw_img).hexdigest()[:10]
            store.save_account_avatar(raw_img, mime, rev, source_url=avatar_url)
    if access_tok:
        _set_memory_token(user_id, access_tok, expires_in)
    else:
        _reset_memory_token()

    return {
        "status": "approved",
        "account": get_account_status(),
    }


def sync_account_profile(force: bool = False) -> Dict[str, Any]:
    """중앙 계정 서버(/v1/account/me)에서 최신 닉네임·아바타·연결 수단을 로컬로 동기화한다."""
    global _LAST_PROFILE_SYNC_AT
    st = store.load_account_state()
    acct = st.get("account")
    if not acct or not st.get("refresh_token"):
        return get_account_status()

    with _PROFILE_SYNC_LOCK:
        now_ts = time.time()
        if not force and (now_ts - _LAST_PROFILE_SYNC_AT) < _PROFILE_SYNC_MIN_INTERVAL_SEC:
            return get_account_status()

        try:
            res, user_id = _call_with_auth_retry(lambda tok: client.fetch_account_me(tok))
        except client.AccountUpstreamOfflineError:
            _set_offline_flag(True)
            return get_account_status()
        except client.AccountUpstreamError as exc:
            logger.debug("[AccountService] 프로필 동기화 생략: %s", exc)
            return get_account_status()

        _LAST_PROFILE_SYNC_AT = time.time()
        if not isinstance(res, dict) or not user_id:
            return get_account_status()
        if res.get("signedIn") is False:
            # 웹 계정 탈퇴/세션 폐기 여부 재확인 (refresh_token 401 시 로컬 세션 자동 정리)
            try:
                ref_tok, _ = _ensure_access_token(force_refresh=True)
                if not ref_tok:
                    return get_account_status()
                res2 = client.fetch_account_me(ref_tok)
                if not isinstance(res2, dict) or not res2.get("signedIn"):
                    _reset_memory_token()
                    store.clear_account_state()
                    return get_account_status()
                res = res2
            except client.AccountUpstreamOfflineError:
                _set_offline_flag(True)
                return get_account_status()
            except client.AccountUpstreamError:
                return get_account_status()

        _set_offline_flag(False)
        remote_nick = str(res.get("nickname") or res.get("label") or "").strip()[:32]
        remote_avatar_url = str(res.get("avatarUrl") or "").strip()[:1024]

        # 연결된 소셜 수단 목록에서 현재 provider 또는 첫 번째 수단으로 이메일·공급자 최신화
        cur_provider = str(acct.get("provider") or "").strip().lower()
        next_provider: Optional[str] = None
        next_email: Optional[str] = None
        idents = res.get("identities")
        if isinstance(idents, list) and idents:
            matched = next((x for x in idents if isinstance(x, dict) and str(x.get("provider") or "").lower() == cur_provider), None)
            chosen = matched or (idents[0] if isinstance(idents[0], dict) else None)
            if chosen:
                next_provider = str(chosen.get("provider") or "").strip().lower() or None
                next_email = str(chosen.get("email_masked") or "").strip()

        store.update_account_profile_fields(
            nickname=remote_nick or None,
            provider=next_provider,
            email_masked=next_email,
        )

        # 아바타 변경 / 숨김 동기화
        cur_source_url = str(acct.get("avatar_source_url") or "").strip()
        has_local_avatar = bool(acct.get("avatar_rev") and store.get_account_avatar_path().is_file())
        if not remote_avatar_url:
            if has_local_avatar or cur_source_url:
                store.clear_account_avatar()
        elif remote_avatar_url != cur_source_url or not has_local_avatar:
            dl = client.download_avatar_bytes(remote_avatar_url)
            if dl is not None:
                raw_img, mime = dl
                rev = hashlib.sha256(raw_img).hexdigest()[:10]
                store.save_account_avatar(raw_img, mime, rev, source_url=remote_avatar_url)

    return get_account_status()


def logout() -> Dict[str, Any]:
    global _LAST_PROFILE_SYNC_AT
    st = store.load_account_state()
    refresh_tok = str(st.get("refresh_token") or "").strip()
    if refresh_tok:
        try:
            client.revoke_refresh_token(refresh_tok)
        except Exception as exc:
            logger.debug("[AccountService] 중앙 로그아웃 호출 실패(로컬 정리 계속): %s", exc)
    _reset_memory_token()
    _set_offline_flag(False)
    with _PROFILE_SYNC_LOCK:
        _LAST_PROFILE_SYNC_AT = 0.0
    store.clear_account_state()
    return get_account_status()


def update_nickname(raw_nickname: str) -> Dict[str, Any]:
    nick = re.sub(r"\s+", " ", re.sub(r"[\x00-\x1f\x7f-\x9f]", "", str(raw_nickname or ""))).strip()
    if len(nick) < 2 or len(nick) > 12:
        return {"ok": False, "reason": "invalid_nickname", "msg": "닉네임은 2~12자로 입력해 주세요."}

    st = store.load_account_state()
    if not st.get("account") or not st.get("refresh_token"):
        return {"ok": False, "reason": "not_signed_in", "msg": "먼저 간편 로그인해 주세요."}

    try:
        res, user_id = _call_with_auth_retry(lambda tok: client.update_account_profile(tok, nick))
    except client.AccountUpstreamOfflineError:
        _set_offline_flag(True)
        return {"ok": False, "reason": "offline", "msg": "네트워크에 연결되어 있지 않아 닉네임을 변경할 수 없습니다."}
    except client.AccountUpstreamError as exc:
        return {"ok": False, "reason": exc.code or "update_failed", "msg": exc.message or "닉네임 변경에 실패했습니다."}

    if res is None or not user_id:
        return {"ok": False, "reason": "not_signed_in", "msg": "세션이 만료되었습니다. 다시 로그인해 주세요."}

    _set_offline_flag(False)
    saved_nick = str(res.get("nickname") or nick).strip()[:16]
    store.update_account_nickname(saved_nick)
    return {"ok": True, "nickname": saved_nick, "account": get_account_status()}


def _ensure_access_token(force_refresh: bool = False) -> Tuple[Optional[str], Optional[str]]:
    """유효한 (access_token, user_id)를 반환한다. 미로그인 시 (None, None)."""
    global _CACHED_ACCESS_TOKEN, _CACHED_ACCESS_EXPIRES_AT, _CACHED_ACCESS_USER_ID, _LAST_UPSTREAM_OFFLINE
    st = store.load_account_state()
    acct = st.get("account")
    refresh_tok = str(st.get("refresh_token") or "").strip()
    if not acct or not refresh_tok:
        _reset_memory_token()
        return None, None
    user_id = str(acct.get("user_id") or "")

    with _TOKEN_LOCK:
        now_ts = time.time()
        if (
            not force_refresh
            and _CACHED_ACCESS_TOKEN
            and _CACHED_ACCESS_USER_ID == user_id
            and _CACHED_ACCESS_EXPIRES_AT - _ACCESS_TOKEN_SAFETY_MARGIN_SEC > now_ts
        ):
            return _CACHED_ACCESS_TOKEN, user_id

    # 토큰 회전 요청 (단일 스레드 직렬화)
    with _TOKEN_LOCK:
        now_ts = time.time()
        if (
            not force_refresh
            and _CACHED_ACCESS_TOKEN
            and _CACHED_ACCESS_USER_ID == user_id
            and _CACHED_ACCESS_EXPIRES_AT - _ACCESS_TOKEN_SAFETY_MARGIN_SEC > now_ts
        ):
            return _CACHED_ACCESS_TOKEN, user_id

        # 최신 refresh_token 재확인
        latest = store.load_account_state()
        latest_refresh = str(latest.get("refresh_token") or "").strip()
        latest_acct = latest.get("account")
        if not latest_acct or not latest_refresh:
            return None, None
        user_id = str(latest_acct.get("user_id") or "")

        try:
            res = client.refresh_access_token(latest_refresh)
        except client.AccountUpstreamOfflineError:
            _LAST_UPSTREAM_OFFLINE = True
            raise
        except client.AccountUpstreamError as exc:
            if exc.status_code in (401, 403):
                # 토큰 만료/폐기/재사용 감지 -> 로컬 세션 정리
                _CACHED_ACCESS_TOKEN = ""
                _CACHED_ACCESS_EXPIRES_AT = 0.0
                _CACHED_ACCESS_USER_ID = ""
                store.clear_account_state()
                return None, None
            raise

        new_access = str(res.get("access_token") or res.get("accessToken") or "").strip()
        new_refresh = str(res.get("refresh_token") or res.get("refreshToken") or "").strip()
        try:
            expires_in = int(res.get("expires_in") or res.get("expiresIn") or 900)
        except Exception:
            expires_in = 900
        if not new_access:
            raise client.AccountUpstreamError("액세스 토큰 갱신 응답이 올바르지 않습니다.", status_code=502, code="invalid_response")
        if new_refresh and new_refresh != latest_refresh:
            store.update_refresh_token(new_refresh)

        _CACHED_ACCESS_USER_ID = user_id
        _CACHED_ACCESS_TOKEN = new_access
        _CACHED_ACCESS_EXPIRES_AT = time.time() + max(60, min(86400, expires_in))
        _LAST_UPSTREAM_OFFLINE = False
        return new_access, user_id


def _call_with_auth_retry(fn):
    """액세스 토큰으로 중앙 API를 호출하고 401 시 1회 토큰 회전 후 재시도한다."""
    token, user_id = _ensure_access_token(force_refresh=False)
    if not token or not user_id:
        return None, None
    try:
        return fn(token), user_id
    except client.AccountUpstreamError as exc:
        if exc.status_code == 401:
            token2, user_id2 = _ensure_access_token(force_refresh=True)
            if not token2 or not user_id2:
                return None, None
            return fn(token2), user_id2
        raise


def _verify_and_store_receipt(addon_id: str, raw_token: str, user_id: str) -> receipt.ReceiptVerificationResult:
    vr = receipt.verify_receipt_token(
        raw_token,
        expected_addon=addon_id,
        expected_sub=user_id,
        expected_iss=client.get_api_base(),
    )
    if vr.valid:
        store.save_cached_receipt(addon_id, raw_token)
    return vr


def _trigger_background_refresh(addon_id: str) -> None:
    with _BG_REFRESH_LOCK:
        if addon_id in _BG_REFRESH_INFLIGHT:
            return
        _BG_REFRESH_INFLIGHT.add(addon_id)

    def _worker() -> None:
        try:
            refresh_entitlements(addon_id)
        except Exception as exc:
            logger.debug("[AccountService] 백그라운드 영수증 갱신 생략(%s): %s", addon_id, exc)
        finally:
            with _BG_REFRESH_LOCK:
                _BG_REFRESH_INFLIGHT.discard(addon_id)

    threading.Thread(target=_worker, daemon=True, name=f"PaperdanaReceiptRefresh-{addon_id}").start()


def _entitlement_response(
    *,
    owned_ids: List[str],
    verified_at: Optional[str],
    expires_at: Optional[str],
    offline: bool,
    signed_in: bool,
    expired: bool = False,
) -> Dict[str, Any]:
    return {
        "ownedIds": list(owned_ids),
        "verifiedAt": verified_at,
        "expiresAt": expires_at,
        "offline": bool(offline),
        "signedIn": bool(signed_in),
        "expired": bool(expired),
    }


def get_entitlements(addon_id: str, *, allow_background_refresh: bool = True) -> Dict[str, Any]:
    """로컬 캐시 Ed25519 영수증을 검증해 즉시 반환하고, 24시간 경과 시 백그라운드 갱신을 수행한다."""
    st = store.load_account_state()
    acct = st.get("account")
    if not acct or not st.get("refresh_token"):
        return _entitlement_response(owned_ids=[], verified_at=None, expires_at=None, offline=False, signed_in=False)

    user_id = str(acct.get("user_id") or "")
    cached = (st.get("receipts") or {}).get(addon_id)
    now_ts = int(time.time())
    iss = client.get_api_base()

    if cached and cached.get("token"):
        vr = receipt.verify_receipt_token(
            str(cached["token"]),
            expected_addon=addon_id,
            expected_sub=user_id,
            expected_iss=iss,
            now=now_ts,
        )
        if vr.valid:
            fetched_at = int(cached.get("fetched_at") or 0)
            if allow_background_refresh and (now_ts - fetched_at) >= _BACKGROUND_REFRESH_INTERVAL_SEC:
                _trigger_background_refresh(addon_id)
            with _TOKEN_LOCK:
                offline = _LAST_UPSTREAM_OFFLINE
            return _entitlement_response(
                owned_ids=vr.owned_ids,
                verified_at=vr.verified_at,
                expires_at=vr.expires_at,
                offline=offline,
                signed_in=True,
                expired=False,
            )

        # 만료되거나 무효한 캐시: 온라인 재발급 시도, 오프라인이면 기본 상품으로 폴백
        try:
            return refresh_entitlements(addon_id)
        except client.AccountUpstreamOfflineError:
            return _entitlement_response(
                owned_ids=[],
                verified_at=None,
                expires_at=vr.expires_at,
                offline=True,
                signed_in=True,
                expired=vr.expired,
            )
        except client.AccountUpstreamError:
            return _entitlement_response(
                owned_ids=[],
                verified_at=None,
                expires_at=vr.expires_at,
                offline=True,
                signed_in=True,
                expired=vr.expired,
            )

    # 로그인은 되어 있으나 영수증 캐시가 아직 없는 경우 1회 조회 시도
    try:
        return refresh_entitlements(addon_id)
    except client.AccountUpstreamOfflineError:
        return _entitlement_response(owned_ids=[], verified_at=None, expires_at=None, offline=True, signed_in=True)
    except client.AccountUpstreamError:
        return _entitlement_response(owned_ids=[], verified_at=None, expires_at=None, offline=True, signed_in=True)


def refresh_entitlements(addon_id: str) -> Dict[str, Any]:
    """중앙 서버에서 최신 서명 영수증을 강제 재조회하고 검증 후 캐시에 반영한다."""
    st = store.load_account_state()
    acct = st.get("account")
    if not acct or not st.get("refresh_token"):
        return _entitlement_response(owned_ids=[], verified_at=None, expires_at=None, offline=False, signed_in=False)

    try:
        res, user_id = _call_with_auth_retry(lambda tok: client.fetch_entitlement_receipt(tok, addon_id))
    except client.AccountUpstreamOfflineError:
        _set_offline_flag(True)
        # 오프라인이면 기존 유효 캐시를 그대로 유지해 반환
        cached = (st.get("receipts") or {}).get(addon_id)
        if cached and cached.get("token"):
            vr = receipt.verify_receipt_token(
                str(cached["token"]),
                expected_addon=addon_id,
                expected_sub=str(acct.get("user_id") or ""),
                expected_iss=client.get_api_base(),
            )
            if vr.valid:
                return _entitlement_response(
                    owned_ids=vr.owned_ids,
                    verified_at=vr.verified_at,
                    expires_at=vr.expires_at,
                    offline=True,
                    signed_in=True,
                    expired=False,
                )
            return _entitlement_response(
                owned_ids=[],
                verified_at=None,
                expires_at=vr.expires_at,
                offline=True,
                signed_in=True,
                expired=vr.expired,
            )
        return _entitlement_response(owned_ids=[], verified_at=None, expires_at=None, offline=True, signed_in=True)

    if res is None or not user_id:
        return _entitlement_response(owned_ids=[], verified_at=None, expires_at=None, offline=False, signed_in=False)

    _set_offline_flag(False)
    raw_token = str(res.get("receipt") or "").strip()
    if not raw_token:
        raise client.AccountUpstreamError("영수증 응답이 비어 있습니다.", status_code=502, code="invalid_receipt")

    vr = _verify_and_store_receipt(addon_id, raw_token, user_id)
    if not vr.valid:
        logger.warning("[AccountService] 중앙 영수증 검증 실패(%s): %s", addon_id, vr.reason)
        raise client.AccountUpstreamError("서명 영수증 검증에 실패했습니다.", status_code=502, code=vr.reason or "invalid_receipt")

    return _entitlement_response(
        owned_ids=vr.owned_ids,
        verified_at=vr.verified_at,
        expires_at=vr.expires_at,
        offline=False,
        signed_in=True,
        expired=False,
    )


def redeem_promo_key(addon_id: str, raw_code: str) -> Dict[str, Any]:
    code = re.sub(r"\s+", "", str(raw_code or "").strip().upper())
    if not code or len(code) > 64:
        return {
            "ok": False,
            "unlockedIds": [],
            "ownedIds": [],
            "reason": "empty",
            "msg": "프로모션 KEY를 입력해 주세요.",
        }

    st = store.load_account_state()
    if not st.get("account") or not st.get("refresh_token"):
        return {
            "ok": False,
            "unlockedIds": [],
            "ownedIds": [],
            "reason": "not_signed_in",
            "msg": "먼저 간편 로그인해 주세요.",
        }

    try:
        res, user_id = _call_with_auth_retry(lambda tok: client.redeem_promo_key(tok, addon_id, code))
    except client.AccountUpstreamOfflineError:
        _set_offline_flag(True)
        return {
            "ok": False,
            "unlockedIds": [],
            "ownedIds": [],
            "reason": "offline",
            "msg": "네트워크에 연결되어 있지 않아 프로모션 KEY를 확인할 수 없습니다.",
        }
    except client.AccountUpstreamError as exc:
        return {
            "ok": False,
            "unlockedIds": [],
            "ownedIds": [],
            "reason": exc.code or "redeem_failed",
            "msg": exc.message or "프로모션 KEY 등록에 실패했습니다.",
        }

    if res is None or not user_id:
        return {
            "ok": False,
            "unlockedIds": [],
            "ownedIds": [],
            "reason": "not_signed_in",
            "msg": "세션이 만료되었습니다. 다시 로그인해 주세요.",
        }

    _set_offline_flag(False)
    ok = bool(res.get("ok", True))
    unlocked = [str(x) for x in (res.get("unlockedIds") or res.get("unlocked_ids") or []) if isinstance(x, str)]
    msg = str(res.get("msg") or ("프로모션 KEY를 등록했습니다." if ok else "프로모션 KEY 등록에 실패했습니다.")).strip()
    reason = str(res.get("reason") or "").strip()
    grant_kind = str(res.get("grantKind") or ("entitlement" if unlocked else "")).strip()
    try:
        granted_paper = max(0, int(res.get("grantedPaper") or 0))
    except Exception:
        granted_paper = 0
    balance_val = res.get("balance")

    owned_ids: List[str] = []
    if ok:
        raw_rcpt = str(res.get("receipt") or "").strip()
        if raw_rcpt:
            vr = _verify_and_store_receipt(addon_id, raw_rcpt, user_id)
            if vr.valid:
                owned_ids = vr.owned_ids
        if not owned_ids and isinstance(res.get("ownedIds"), list):
            owned_ids = [str(x) for x in res["ownedIds"] if isinstance(x, str)]
        if not owned_ids and grant_kind != "paper_compensation":
            try:
                refreshed = refresh_entitlements(addon_id)
                owned_ids = refreshed.get("ownedIds") or []
            except Exception as exc:
                logger.debug("[AccountService] 리딤 후 영수증 재조회 실패(%s): %s", addon_id, exc)

    out: Dict[str, Any] = {
        "ok": ok,
        "unlockedIds": unlocked,
        "ownedIds": owned_ids,
        "grantedPaper": granted_paper,
        "msg": msg,
    }
    if grant_kind:
        out["grantKind"] = grant_kind
    if isinstance(balance_val, (int, float)):
        out["balance"] = int(balance_val)
    if reason:
        out["reason"] = reason
    return out


def create_checkout_session(addon_id: str, product_id: str) -> Dict[str, Any]:
    pid = str(product_id or "").strip()
    if not _PRODUCT_ID_RE.fullmatch(pid):
        return {
            "ok": False,
            "reason": "invalid_product",
            "msg": "유효하지 않은 상품입니다.",
        }

    st = store.load_account_state()
    if not st.get("account") or not st.get("refresh_token"):
        return {
            "ok": False,
            "reason": "not_signed_in",
            "msg": "먼저 간편 로그인해 주세요.",
        }

    try:
        res, user_id = _call_with_auth_retry(lambda tok: client.create_checkout_session(tok, addon_id, pid))
    except client.AccountUpstreamOfflineError:
        _set_offline_flag(True)
        return {
            "ok": False,
            "reason": "offline",
            "msg": "네트워크에 연결되어 있지 않아 결제 페이지를 열 수 없습니다.",
        }
    except client.AccountUpstreamError as exc:
        return {
            "ok": False,
            "reason": exc.code or "checkout_failed",
            "msg": exc.message or "결제 세션을 생성하지 못했습니다.",
        }

    if res is None or not user_id:
        return {
            "ok": False,
            "reason": "not_signed_in",
            "msg": "세션이 만료되었습니다. 다시 로그인해 주세요.",
        }

    _set_offline_flag(False)
    return {
        "ok": True,
        "checkoutUrl": res["checkout_url"],
    }


def _empty_wallet_response(addon_id: str, *, signed_in: bool, offline: bool = False) -> Dict[str, Any]:
    return {
        "addonId": addon_id,
        "unitName": "페이퍼",
        "unitCode": "P",
        "signedIn": bool(signed_in),
        "offline": bool(offline),
        "balance": 0,
        "todayKst": None,
        "checkedInToday": False,
        "checkinStreak": 0,
        "nextStreakDay": 1,
        "claimedToday": {},
        "recentLedger": [],
    }


def get_currency_wallet(addon_id: str) -> Dict[str, Any]:
    st = store.load_account_state()
    if not st.get("account") or not st.get("refresh_token"):
        return _empty_wallet_response(addon_id, signed_in=False, offline=False)

    try:
        res, user_id = _call_with_auth_retry(lambda tok: client.fetch_currency_wallet(tok, addon_id))
    except client.AccountUpstreamOfflineError:
        _set_offline_flag(True)
        return _empty_wallet_response(addon_id, signed_in=True, offline=True)
    except client.AccountUpstreamError as exc:
        logger.debug("[AccountService] 지갑 조회 실패(%s): %s", addon_id, exc)
        return _empty_wallet_response(addon_id, signed_in=True, offline=True)

    if not isinstance(res, dict) or not user_id:
        return _empty_wallet_response(addon_id, signed_in=False, offline=False)

    _set_offline_flag(False)
    return {
        "addonId": str(res.get("addonId") or addon_id),
        "unitName": str(res.get("unitName") or "페이퍼"),
        "unitCode": str(res.get("unitCode") or "P"),
        "signedIn": True,
        "offline": False,
        "balance": int(res.get("balance") or 0),
        "todayKst": res.get("todayKst"),
        "checkedInToday": bool(res.get("checkedInToday")),
        "checkinStreak": int(res.get("checkinStreak") or 0),
        "nextStreakDay": int(res.get("nextStreakDay") or 1),
        "claimedToday": res.get("claimedToday") if isinstance(res.get("claimedToday"), dict) else {},
        "recentLedger": res.get("recentLedger") if isinstance(res.get("recentLedger"), list) else [],
    }


def checkin_currency(addon_id: str) -> Dict[str, Any]:
    st = store.load_account_state()
    if not st.get("account") or not st.get("refresh_token"):
        return {"ok": False, "reason": "not_signed_in", "grantedPaper": 0, "balance": 0, "msg": "먼저 간편 로그인해 주세요."}

    try:
        res, user_id = _call_with_auth_retry(lambda tok: client.claim_currency_checkin(tok, addon_id))
    except client.AccountUpstreamOfflineError:
        _set_offline_flag(True)
        return {"ok": False, "reason": "offline", "grantedPaper": 0, "msg": "네트워크에 연결되어 있지 않아 출석 보상을 받을 수 없습니다."}
    except client.AccountUpstreamError as exc:
        return {"ok": False, "reason": exc.code or "checkin_failed", "grantedPaper": 0, "msg": exc.message or "출석 처리에 실패했습니다."}

    if not isinstance(res, dict) or not user_id:
        return {"ok": False, "reason": "not_signed_in", "grantedPaper": 0, "msg": "세션이 만료되었습니다. 다시 로그인해 주세요."}

    _set_offline_flag(False)
    return {
        "ok": bool(res.get("ok", True)),
        "alreadyClaimed": bool(res.get("alreadyClaimed")),
        "grantedPaper": int(res.get("grantedPaper") or 0),
        "basePaper": int(res.get("basePaper") or 0),
        "streakBonusPaper": int(res.get("streakBonusPaper") or 0),
        "checkinStreak": int(res.get("checkinStreak") or 0),
        "nextStreakDay": int(res.get("nextStreakDay") or 1),
        "balance": int(res.get("balance") or 0),
        "todayKst": res.get("todayKst"),
        "msg": str(res.get("msg") or "").strip(),
    }


def claim_currency_reward(addon_id: str, claim_type: str, meta: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    ct = str(claim_type or "").strip()
    if not _CLAIM_TYPE_RE.fullmatch(ct):
        return {"ok": False, "reason": "invalid_claim_type", "grantedPaper": 0, "msg": "유효하지 않은 보상 유형입니다."}

    st = store.load_account_state()
    if not st.get("account") or not st.get("refresh_token"):
        return {"ok": False, "reason": "not_signed_in", "grantedPaper": 0, "msg": "먼저 간편 로그인해 주세요."}

    try:
        res, user_id = _call_with_auth_retry(lambda tok: client.claim_currency_reward(tok, addon_id, ct, meta))
    except client.AccountUpstreamOfflineError:
        _set_offline_flag(True)
        return {"ok": False, "reason": "offline", "grantedPaper": 0, "msg": "네트워크에 연결되어 있지 않아 보상을 받을 수 없습니다."}
    except client.AccountUpstreamError as exc:
        return {"ok": False, "reason": exc.code or "claim_failed", "grantedPaper": 0, "msg": exc.message or "보상 수령에 실패했습니다."}

    if not isinstance(res, dict) or not user_id:
        return {"ok": False, "reason": "not_signed_in", "grantedPaper": 0, "msg": "세션이 만료되었습니다. 다시 로그인해 주세요."}

    _set_offline_flag(False)
    return {
        "ok": bool(res.get("ok", True)),
        "alreadyClaimed": bool(res.get("alreadyClaimed")),
        "claimType": str(res.get("claimType") or ct),
        "grantedPaper": int(res.get("grantedPaper") or 0),
        "balance": int(res.get("balance") or 0),
        "todayKst": res.get("todayKst"),
        "msg": str(res.get("msg") or "").strip(),
    }


def exchange_currency_product(addon_id: str, product_id: str) -> Dict[str, Any]:
    pid = str(product_id or "").strip()
    if not _PRODUCT_ID_RE.fullmatch(pid):
        return {"ok": False, "reason": "unknown_product", "msg": "유효하지 않은 상품입니다."}

    st = store.load_account_state()
    if not st.get("account") or not st.get("refresh_token"):
        return {"ok": False, "reason": "not_signed_in", "msg": "먼저 간편 로그인해 주세요."}

    try:
        res, user_id = _call_with_auth_retry(lambda tok: client.exchange_currency_product(tok, addon_id, pid))
    except client.AccountUpstreamOfflineError:
        _set_offline_flag(True)
        return {"ok": False, "reason": "offline", "msg": "네트워크에 연결되어 있지 않아 교환할 수 없습니다."}
    except client.AccountUpstreamError as exc:
        out: Dict[str, Any] = {
            "ok": False,
            "reason": exc.code or "exchange_failed",
            "msg": exc.message or "복장 교환에 실패했습니다.",
        }
        if isinstance(exc.payload, dict):
            if isinstance(exc.payload.get("balance"), (int, float)):
                out["balance"] = int(exc.payload["balance"])
            if isinstance(exc.payload.get("requiredPaper"), (int, float)):
                out["requiredPaper"] = int(exc.payload["requiredPaper"])
        return out

    if not isinstance(res, dict) or not user_id:
        return {"ok": False, "reason": "not_signed_in", "msg": "세션이 만료되었습니다. 다시 로그인해 주세요."}

    _set_offline_flag(False)
    owned_ids: List[str] = []
    raw_rcpt = str(res.get("receipt") or "").strip()
    if raw_rcpt:
        vr = _verify_and_store_receipt(addon_id, raw_rcpt, user_id)
        if vr.valid:
            owned_ids = vr.owned_ids
    if not owned_ids and isinstance(res.get("ownedIds"), list):
        owned_ids = [str(x) for x in res["ownedIds"] if isinstance(x, str)]

    return {
        "ok": bool(res.get("ok", True)),
        "productId": str(res.get("productId") or pid),
        "spentPaper": int(res.get("spentPaper") or 0),
        "balance": int(res.get("balance") or 0),
        "ownedIds": owned_ids,
        "msg": str(res.get("msg") or "복장을 교환했습니다.").strip(),
    }


def _detect_safe_device_label() -> str:
    """호스트명·계정명 등 PII 없이 플랫폼 종류만 반환한다."""
    if os.environ.get("PAPERDANA_DOCKER") == "1" or os.path.exists("/.dockerenv"):
        return "Docker"
    sys_name = (platform.system() or sys.platform or "").lower()
    if sys_name.startswith("win"):
        return "Windows"
    if sys_name == "darwin":
        return "macOS"
    if sys_name.startswith("linux"):
        return "Linux"
    return ""


def get_settings_backup_meta() -> Dict[str, Any]:
    st = store.load_account_state()
    if not st.get("account") or not st.get("refresh_token"):
        return {"signedIn": False, "exists": False, "offline": False}
    try:
        res, user_id = _call_with_auth_retry(lambda tok: client.fetch_settings_backup_meta(tok))
    except client.AccountUpstreamOfflineError:
        _set_offline_flag(True)
        return {"signedIn": True, "exists": False, "offline": True}
    except client.AccountUpstreamError as exc:
        logger.debug("[AccountService] 설정 백업 메타 조회 실패: %s", exc)
        return {"signedIn": True, "exists": False, "offline": True}

    if not isinstance(res, dict) or not user_id:
        return {"signedIn": False, "exists": False, "offline": False}

    _set_offline_flag(False)
    if not res.get("exists"):
        return {"signedIn": True, "exists": False, "offline": False}
    return {
        "signedIn": True,
        "exists": True,
        "offline": False,
        "updatedAt": int(res.get("updatedAt") or 0),
        "sizeBytes": int(res.get("sizeBytes") or 0),
        "appVersion": str(res.get("appVersion") or ""),
        "deviceLabel": str(res.get("deviceLabel") or ""),
        "bundleHash": str(res.get("bundleHash") or ""),
    }


def upload_settings_backup(
    *,
    include_display: bool = True,
    include_library: bool = True,
    include_data: bool = False,
    include_application: bool = False,
    client_values: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    st = store.load_account_state()
    if not st.get("account") or not st.get("refresh_token"):
        return {"ok": False, "reason": "not_signed_in", "msg": "먼저 간편 로그인해 주세요."}

    from backend.services.settings_bundle_service import build_settings_bundle

    try:
        bundle = build_settings_bundle(
            include_display=include_display,
            include_library=include_library,
            include_data=include_data,
            include_application=include_application,
            client_values=client_values,
        )
    except ValueError as exc:
        return {"ok": False, "reason": "invalid_selection", "msg": str(exc)}

    dev_label = _detect_safe_device_label()
    try:
        res, user_id = _call_with_auth_retry(
            lambda tok: client.upload_settings_backup(
                tok,
                bundle,
                app_version=__version__,
                device_label=dev_label,
            )
        )
    except client.AccountUpstreamOfflineError:
        _set_offline_flag(True)
        return {"ok": False, "reason": "offline", "msg": "네트워크에 연결되어 있지 않아 계정에 저장할 수 없습니다."}
    except client.AccountUpstreamError as exc:
        return {"ok": False, "reason": exc.code or "upload_failed", "msg": exc.message or "설정 백업 저장에 실패했습니다."}

    if not isinstance(res, dict) or not user_id:
        return {"ok": False, "reason": "not_signed_in", "msg": "세션이 만료되었습니다. 다시 로그인해 주세요."}

    _set_offline_flag(False)
    return {
        "ok": True,
        "exists": True,
        "updatedAt": int(res.get("updatedAt") or 0),
        "sizeBytes": int(res.get("sizeBytes") or 0),
        "appVersion": str(res.get("appVersion") or __version__),
        "deviceLabel": str(res.get("deviceLabel") or dev_label),
        "bundleHash": str(res.get("bundleHash") or ""),
    }


def preview_cloud_settings_backup(current_client_values: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    st = store.load_account_state()
    if not st.get("account") or not st.get("refresh_token"):
        return {"ok": False, "reason": "not_signed_in", "msg": "먼저 간편 로그인해 주세요."}

    try:
        res, user_id = _call_with_auth_retry(lambda tok: client.fetch_settings_backup(tok))
    except client.AccountUpstreamOfflineError:
        _set_offline_flag(True)
        return {"ok": False, "reason": "offline", "msg": "네트워크에 연결되어 있지 않아 백업을 불러올 수 없습니다."}
    except client.AccountUpstreamError as exc:
        return {"ok": False, "reason": exc.code or "fetch_failed", "msg": exc.message or "설정 백업을 불러오지 못했습니다."}

    if not isinstance(res, dict) or not user_id:
        return {"ok": False, "reason": "not_signed_in", "msg": "세션이 만료되었습니다. 다시 로그인해 주세요."}

    _set_offline_flag(False)
    if not res.get("exists") or not isinstance(res.get("bundle"), dict):
        return {"ok": False, "exists": False, "reason": "no_backup", "msg": "계정에 저장된 설정 백업이 없습니다."}

    from backend.services.settings_bundle_service import preview_settings_bundle

    try:
        summary = preview_settings_bundle(res["bundle"], current_client_values=current_client_values)
    except ValueError as exc:
        return {"ok": False, "reason": "invalid_bundle", "msg": str(exc)}

    return {
        "ok": True,
        "exists": True,
        "meta": {
            "updatedAt": int(res.get("updatedAt") or 0),
            "sizeBytes": int(res.get("sizeBytes") or 0),
            "appVersion": str(res.get("appVersion") or ""),
            "deviceLabel": str(res.get("deviceLabel") or ""),
            "bundleHash": str(res.get("bundleHash") or ""),
        },
        "bundle": res["bundle"],
        "summary": summary,
    }


def delete_settings_backup() -> Dict[str, Any]:
    st = store.load_account_state()
    if not st.get("account") or not st.get("refresh_token"):
        return {"ok": False, "reason": "not_signed_in", "msg": "먼저 간편 로그인해 주세요."}

    try:
        res, user_id = _call_with_auth_retry(lambda tok: client.delete_settings_backup(tok))
    except client.AccountUpstreamOfflineError:
        _set_offline_flag(True)
        return {"ok": False, "reason": "offline", "msg": "네트워크에 연결되어 있지 않아 백업을 삭제할 수 없습니다."}
    except client.AccountUpstreamError as exc:
        return {"ok": False, "reason": exc.code or "delete_failed", "msg": exc.message or "설정 백업 삭제에 실패했습니다."}

    if not isinstance(res, dict) or not user_id:
        return {"ok": False, "reason": "not_signed_in", "msg": "세션이 만료되었습니다. 다시 로그인해 주세요."}

    _set_offline_flag(False)
    return {"ok": True, "exists": False}


# ============================================================================
# Dana Online Volleyball BFF Relay (REST + WebSocket target resolution)
# ============================================================================

def get_volleyball_status() -> Dict[str, Any]:
    """중앙 `GET /v1/volleyball/status` 공개 실시간 대기/경기 현황 조회 (5초 메모리 캐시)."""
    global _VB_STATUS_CACHE
    now = time.time()
    with _VB_STATUS_CACHE_LOCK:
        if _VB_STATUS_CACHE is not None and _VB_STATUS_CACHE[0] > now:
            return dict(_VB_STATUS_CACHE[1])
    try:
        res = client.fetch_volleyball_status()
        out = {
            "ok": bool(res.get("ok", True)),
            "queuingCount": max(0, int(res.get("queuingCount", 0))),
            "activeMatches": max(0, int(res.get("activeMatches", 0))),
        }
        with _VB_STATUS_CACHE_LOCK:
            _VB_STATUS_CACHE = (now + _VB_STATUS_TTL_SEC, dict(out))
        return out
    except client.AccountUpstreamError:
        return {"ok": False, "queuingCount": 0, "activeMatches": 0}


def get_volleyball_stats() -> Dict[str, Any]:
    st = store.load_account_state()
    if not st.get("account") or not st.get("refresh_token"):
        return {
            "available": False,
            "signedIn": False,
            "rating": 1000,
            "wins": 0,
            "losses": 0,
            "streak": 0,
            "bestRating": 1000,
            "matchesPlayed": 0,
        }
    try:
        res, user_id = _call_with_auth_retry(lambda tok: client.fetch_volleyball_stats(tok))
    except client.AccountUpstreamOfflineError:
        _set_offline_flag(True)
        return {
            "available": False,
            "offline": True,
            "rating": 1000,
            "wins": 0,
            "losses": 0,
            "streak": 0,
            "bestRating": 1000,
            "matchesPlayed": 0,
        }
    except client.AccountUpstreamError as exc:
        return {
            "available": False,
            "error": exc.code or "stats_failed",
            "msg": exc.message or "온라인 전적을 불러오지 못했습니다.",
        }

    if not isinstance(res, dict) or not user_id:
        return {"available": False, "signedIn": False}
    _set_offline_flag(False)
    return {
        "available": bool(res.get("available", True)),
        "rating": int(res.get("rating", 1000)),
        "wins": int(res.get("wins", 0)),
        "losses": int(res.get("losses", 0)),
        "streak": int(res.get("streak", 0)),
        "bestRating": int(res.get("bestRating", res.get("rating", 1000))),
        "matchesPlayed": int(res.get("matchesPlayed", 0)),
    }


def _volleyball_post(fn, default_err_msg: str) -> Dict[str, Any]:
    st = store.load_account_state()
    if not st.get("account") or not st.get("refresh_token"):
        return {"ok": False, "reason": "not_signed_in", "msg": "먼저 간편 로그인해 주세요."}
    try:
        res, user_id = _call_with_auth_retry(fn)
    except client.AccountUpstreamOfflineError:
        _set_offline_flag(True)
        return {"ok": False, "offline": True, "reason": "offline", "msg": "온라인 대전 서버에 연결할 수 없습니다."}
    except client.AccountUpstreamError as exc:
        out = dict(exc.payload) if isinstance(exc.payload, dict) else {}
        out["ok"] = False
        if not out.get("msg"):
            out["msg"] = exc.message or default_err_msg
        if not out.get("reason") and not out.get("code"):
            out["reason"] = exc.code or "upstream_error"
        return out

    if not isinstance(res, dict) or not user_id:
        return {"ok": False, "reason": "not_signed_in", "msg": "세션이 만료되었습니다. 다시 로그인해 주세요."}
    _set_offline_flag(False)
    return res


def join_volleyball_queue(payload: Dict[str, Any]) -> Dict[str, Any]:
    return _volleyball_post(
        lambda tok: client.join_volleyball_queue(tok, payload),
        "빠른 매칭 대기열에 참가하지 못했습니다.",
    )


def cancel_volleyball_queue() -> Dict[str, Any]:
    return _volleyball_post(
        lambda tok: client.cancel_volleyball_queue(tok),
        "매칭 취소에 실패했습니다.",
    )


def create_volleyball_room(payload: Dict[str, Any]) -> Dict[str, Any]:
    return _volleyball_post(
        lambda tok: client.create_volleyball_room(tok, payload),
        "친구 대전 방을 만들지 못했습니다.",
    )


def join_volleyball_room(payload: Dict[str, Any]) -> Dict[str, Any]:
    return _volleyball_post(
        lambda tok: client.join_volleyball_room(tok, payload),
        "친구 대전 방에 입장하지 못했습니다.",
    )


def get_volleyball_ws_target(ws_path: str, *, force_refresh: bool = False) -> Tuple[str, str]:
    """WebSocket 중계 대상 중앙 URL과 유효한 access_token을 반환한다."""
    upstream_url = client.build_volleyball_ws_url(ws_path)
    token, user_id = _ensure_access_token(force_refresh=force_refresh)
    if not token or not user_id:
        raise client.AccountUpstreamError("간편 로그인이 필요합니다.", status_code=401, code="not_signed_in")
    return upstream_url, token


def get_volleyball_avatar(user_id: str) -> Optional[Tuple[bytes, str]]:
    """Strict CSP 대응용 상대 프로필 사진 프록시 조회 (메모리 TTL 캐시 포함)."""
    uid = str(user_id or "").strip()
    if not _VB_USER_ID_RE.fullmatch(uid):
        return None
    now = time.time()
    with _VB_AVATAR_CACHE_LOCK:
        cached = _VB_AVATAR_CACHE.get(uid)
        if cached is not None and cached[0] > now:
            return cached[1]
    fetched = client.fetch_volleyball_avatar_bytes(uid)
    ttl = _VB_AVATAR_HIT_TTL_SEC if fetched is not None else _VB_AVATAR_MISS_TTL_SEC
    with _VB_AVATAR_CACHE_LOCK:
        if len(_VB_AVATAR_CACHE) >= _VB_AVATAR_CACHE_MAX and uid not in _VB_AVATAR_CACHE:
            oldest_key = min(_VB_AVATAR_CACHE.items(), key=lambda kv: kv[1][0])[0]
            _VB_AVATAR_CACHE.pop(oldest_key, None)
        _VB_AVATAR_CACHE[uid] = (now + ttl, fetched)
    return fetched
