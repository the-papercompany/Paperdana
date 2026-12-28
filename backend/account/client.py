"""중앙 계정 서버(https://api.paperdana.com) HTTPS BFF 클라이언트.

- 코어 Strict CSP를 유지하기 위해 모든 중앙 통신을 서버→서버 HTTPS로 중계한다.
- 외부 패키지 추가 없이 번들된 `requests`를 사용한다.
- 짧은 타임아웃(6s), 리다이렉트 미추적, 응답 크기 상한(2MB), 오리진 화이트리스트를 적용한다.
"""

from __future__ import annotations

import json
import os
from typing import Any, Dict, Optional
from urllib.parse import urlencode, urlparse

import requests

from backend.config import is_dev_workspace
from backend.version import __version__

DEFAULT_API_BASE = "https://api.paperdana.com"
DEFAULT_AUTH_BASE = "https://auth.paperdana.com"
DEFAULT_STORE_BASE = "https://store.paperdana.com"

_REQUEST_TIMEOUT_SEC = 6.0
_AVATAR_TIMEOUT_SEC = 4.0
_MAX_RESPONSE_BYTES = 2 * 1024 * 1024  # 2 MiB
_MAX_AVATAR_BYTES = 512 * 1024         # 512 KiB
_LOCAL_DEV_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
_ALLOWED_AVATAR_HOST_SUFFIXES = (
    ".googleusercontent.com",
    ".kakaocdn.net",
    ".kakao.com",
    ".pstatic.net",
)


class AccountUpstreamError(Exception):
    """중앙 API가 오류 응답을 반환했을 때 발생한다."""

    def __init__(
        self,
        message: str,
        *,
        status_code: int = 502,
        code: str = "upstream_error",
        payload: Optional[Dict[str, Any]] = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = int(status_code)
        self.code = str(code or "upstream_error")
        self.payload = payload if isinstance(payload, dict) else {}


class AccountUpstreamOfflineError(AccountUpstreamError):
    """네트워크 단절, DNS 실패, 타임아웃 등 오프라인 상태."""

    def __init__(self, message: str = "중앙 계정 서버에 연결할 수 없습니다.") -> None:
        super().__init__(message, status_code=503, code="offline")


def _is_dev_or_test_env() -> bool:
    return os.environ.get("PAPERDANA_TESTING") == "1" or is_dev_workspace()


def _resolve_base_url(env_key: str, default_url: str) -> str:
    if _is_dev_or_test_env():
        override = (os.environ.get(env_key) or "").strip().rstrip("/")
        if override:
            parsed = urlparse(override)
            if parsed.scheme == "https" and parsed.netloc:
                return f"{parsed.scheme}://{parsed.netloc}"
            if parsed.scheme == "http" and (parsed.hostname or "").lower() in _LOCAL_DEV_HOSTS and parsed.netloc:
                return f"{parsed.scheme}://{parsed.netloc}"
    return default_url.rstrip("/")


def get_api_base() -> str:
    return _resolve_base_url("PAPERDANA_ACCOUNT_API_BASE", DEFAULT_API_BASE)


def get_auth_base() -> str:
    return _resolve_base_url("PAPERDANA_ACCOUNT_AUTH_BASE", DEFAULT_AUTH_BASE)


def get_store_base() -> str:
    return _resolve_base_url("PAPERDANA_ACCOUNT_STORE_BASE", DEFAULT_STORE_BASE)


def validate_allowed_origin_url(candidate_url: str, allowed_base: str) -> str:
    """중앙 서버가 내려준 외부 링크가 허용된 오리진인지 검증한다."""
    raw = str(candidate_url or "").strip()
    if not raw or len(raw) > 2048 or any(ord(c) < 32 for c in raw):
        raise AccountUpstreamError("허용되지 않은 외부 이동 주소입니다.", status_code=502, code="invalid_redirect_url")
    target = urlparse(raw)
    base = urlparse(allowed_base)
    if target.scheme.lower() != base.scheme.lower() or target.netloc.lower() != base.netloc.lower():
        raise AccountUpstreamError("허용되지 않은 외부 이동 주소입니다.", status_code=502, code="invalid_redirect_url")
    if target.username or target.password:
        raise AccountUpstreamError("허용되지 않은 외부 이동 주소입니다.", status_code=502, code="invalid_redirect_url")
    return raw


def _read_bounded_json(resp: requests.Response) -> Dict[str, Any]:
    buf = bytearray()
    for chunk in resp.iter_content(chunk_size=16384):
        if not chunk:
            continue
        buf.extend(chunk)
        if len(buf) > _MAX_RESPONSE_BYTES:
            raise AccountUpstreamError("중앙 서버 응답 크기가 허용 한도를 초과했습니다.", status_code=502, code="response_too_large")
    if not buf:
        return {}
    try:
        parsed = json.loads(buf.decode("utf-8"))
        return parsed if isinstance(parsed, dict) else {}
    except Exception:
        return {}


def _request_json(
    method: str,
    path: str,
    *,
    json_body: Optional[Dict[str, Any]] = None,
    bearer_token: Optional[str] = None,
    query: Optional[Dict[str, str]] = None,
) -> Dict[str, Any]:
    url = f"{get_api_base()}{path}"
    if query:
        url = f"{url}?{urlencode(query)}"

    headers: Dict[str, str] = {
        "Accept": "application/json",
        "User-Agent": f"Paperdana/{__version__}",
    }
    if json_body is not None:
        headers["Content-Type"] = "application/json"
    if bearer_token:
        headers["Authorization"] = f"Bearer {bearer_token}"

    try:
        with requests.request(
            method=method.upper(),
            url=url,
            headers=headers,
            json=json_body,
            timeout=_REQUEST_TIMEOUT_SEC,
            allow_redirects=False,
            stream=True,
        ) as resp:
            data = _read_bounded_json(resp)
            if 200 <= resp.status_code < 300:
                return data
            err_code = str(data.get("reason") or data.get("code") or data.get("error") or "upstream_error").strip()
            err_msg = str(data.get("msg") or data.get("detail") or data.get("message") or f"중앙 서버 오류 (HTTP {resp.status_code})").strip()
            raise AccountUpstreamError(err_msg, status_code=resp.status_code, code=err_code, payload=data)
    except AccountUpstreamError:
        raise
    except requests.RequestException:
        raise AccountUpstreamOfflineError("중앙 계정 서버에 연결할 수 없습니다.")


def start_device_auth() -> Dict[str, Any]:
    data = _request_json("POST", "/v1/auth/device/start", json_body={"client": "paperdana-core", "version": __version__})
    device_code = str(data.get("device_code") or data.get("deviceCode") or "").strip()
    user_code = str(data.get("user_code") or data.get("userCode") or "").strip()
    verify_url_raw = str(data.get("verify_url") or data.get("verifyUrl") or data.get("verification_uri_complete") or "").strip()
    if not device_code or not user_code or not verify_url_raw:
        raise AccountUpstreamError("로그인 시작 응답이 올바르지 않습니다.", status_code=502, code="invalid_response")
    verify_url = validate_allowed_origin_url(verify_url_raw, get_auth_base())
    try:
        expires_in = max(30, min(900, int(data.get("expires_in") or data.get("expiresIn") or 300)))
    except Exception:
        expires_in = 300
    try:
        interval_sec = max(1, min(30, int(data.get("interval_sec") or data.get("intervalSec") or data.get("interval") or 3)))
    except Exception:
        interval_sec = 3
    return {
        "device_code": device_code,
        "user_code": user_code,
        "verify_url": verify_url,
        "expires_in": expires_in,
        "interval_sec": interval_sec,
    }


def poll_device_auth(device_code: str) -> Dict[str, Any]:
    return _request_json("POST", "/v1/auth/device/poll", json_body={"device_code": device_code})


def refresh_access_token(refresh_token: str) -> Dict[str, Any]:
    return _request_json("POST", "/v1/auth/refresh", json_body={"refresh_token": refresh_token})


def revoke_refresh_token(refresh_token: str) -> None:
    _request_json("POST", "/v1/auth/logout", json_body={"refresh_token": refresh_token})


def update_account_profile(access_token: str, nickname: str) -> Dict[str, Any]:
    return _request_json(
        "PATCH",
        "/v1/account/profile",
        bearer_token=access_token,
        json_body={"nickname": nickname},
    )


def fetch_entitlement_receipt(access_token: str, addon_id: str) -> Dict[str, Any]:
    return _request_json(
        "GET",
        "/v1/entitlements/receipt",
        bearer_token=access_token,
        query={"addon_id": addon_id},
    )


def redeem_promo_key(access_token: str, addon_id: str, code: str) -> Dict[str, Any]:
    return _request_json(
        "POST",
        "/v1/promo/redeem",
        bearer_token=access_token,
        json_body={"addon_id": addon_id, "code": code},
    )


def create_checkout_session(access_token: str, addon_id: str, product_id: str) -> Dict[str, Any]:
    data = _request_json(
        "POST",
        "/v1/checkout/session",
        bearer_token=access_token,
        json_body={"addon_id": addon_id, "product_id": product_id},
    )
    raw_url = str(data.get("checkout_url") or data.get("checkoutUrl") or "").strip()
    if not raw_url:
        raise AccountUpstreamError("결제 주소를 받지 못했습니다.", status_code=502, code="invalid_response")
    checkout_url = validate_allowed_origin_url(raw_url, get_store_base())
    return {"checkout_url": checkout_url, "order_id": str(data.get("order_id") or data.get("orderId") or "").strip()}


def fetch_currency_wallet(access_token: str, addon_id: str) -> Dict[str, Any]:
    return _request_json(
        "GET",
        "/v1/currency/wallet",
        bearer_token=access_token,
        query={"addon_id": addon_id},
    )


def claim_currency_checkin(access_token: str, addon_id: str) -> Dict[str, Any]:
    return _request_json(
        "POST",
        "/v1/currency/checkin",
        bearer_token=access_token,
        json_body={"addon_id": addon_id},
    )


def claim_currency_reward(
    access_token: str,
    addon_id: str,
    claim_type: str,
    meta: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    body: Dict[str, Any] = {"addon_id": addon_id, "claim_type": claim_type}
    if isinstance(meta, dict):
        body["meta"] = meta
    return _request_json(
        "POST",
        "/v1/currency/claim",
        bearer_token=access_token,
        json_body=body,
    )


def exchange_currency_product(access_token: str, addon_id: str, product_id: str) -> Dict[str, Any]:
    return _request_json(
        "POST",
        "/v1/currency/exchange",
        bearer_token=access_token,
        json_body={"addon_id": addon_id, "product_id": product_id},
    )


def fetch_settings_backup_meta(access_token: str) -> Dict[str, Any]:
    return _request_json(
        "GET",
        "/v1/account/settings-backup/meta",
        bearer_token=access_token,
    )


def fetch_settings_backup(access_token: str) -> Dict[str, Any]:
    return _request_json(
        "GET",
        "/v1/account/settings-backup",
        bearer_token=access_token,
    )


def upload_settings_backup(
    access_token: str,
    bundle: Dict[str, Any],
    *,
    app_version: str = "",
    device_label: str = "",
) -> Dict[str, Any]:
    return _request_json(
        "PUT",
        "/v1/account/settings-backup",
        bearer_token=access_token,
        json_body={
            "bundle": bundle,
            "appVersion": app_version or __version__,
            "deviceLabel": device_label,
        },
    )


def delete_settings_backup(access_token: str) -> Dict[str, Any]:
    return _request_json(
        "DELETE",
        "/v1/account/settings-backup",
        bearer_token=access_token,
    )


def fetch_volleyball_stats(access_token: str) -> Dict[str, Any]:
    return _request_json(
        "GET",
        "/v1/volleyball/stats",
        bearer_token=access_token,
    )


def fetch_volleyball_status() -> Dict[str, Any]:
    return _request_json(
        "GET",
        "/v1/volleyball/status",
    )


def join_volleyball_queue(access_token: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    return _request_json(
        "POST",
        "/v1/volleyball/queue/join",
        bearer_token=access_token,
        json_body=payload,
    )


def cancel_volleyball_queue(access_token: str) -> Dict[str, Any]:
    return _request_json(
        "POST",
        "/v1/volleyball/queue/cancel",
        bearer_token=access_token,
        json_body={},
    )


def create_volleyball_room(access_token: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    return _request_json(
        "POST",
        "/v1/volleyball/rooms",
        bearer_token=access_token,
        json_body=payload,
    )


def join_volleyball_room(access_token: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    return _request_json(
        "POST",
        "/v1/volleyball/rooms/join",
        bearer_token=access_token,
        json_body=payload,
    )


def build_volleyball_ws_url(ws_path: str) -> str:
    """화이트리스트 검증된 경로로 중앙 배구 WebSocket URL(wss://api.paperdana.com/v1/volleyball/ws/...)을 조립한다."""
    import re
    clean = str(ws_path or "").strip().lstrip("/")
    if not re.fullmatch(r"(?:queue|room/[A-Za-z0-9_-]{8,64})", clean):
        raise ValueError("유효하지 않은 WebSocket 경로입니다.")
    base = get_api_base()
    parsed = urlparse(base)
    ws_scheme = "ws" if parsed.scheme.lower() == "http" else "wss"
    return f"{ws_scheme}://{parsed.netloc}/v1/volleyball/ws/{clean}"


def fetch_volleyball_avatar_bytes(user_id: str) -> Optional[tuple]:
    """중앙 `GET /v1/account/avatar/{user_id}`에서 상대 프로필 사진을 받아 (bytes, mime)를 반환한다."""
    import re
    uid = str(user_id or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{4,64}", uid):
        return None
    url = f"{get_api_base()}/v1/account/avatar/{uid}"
    try:
        with requests.get(
            url,
            headers={"User-Agent": f"Paperdana/{__version__}"},
            timeout=_AVATAR_TIMEOUT_SEC,
            allow_redirects=False,
            stream=True,
        ) as resp:
            if resp.status_code != 200:
                return None
            buf = bytearray()
            for chunk in resp.iter_content(chunk_size=16384):
                if not chunk:
                    continue
                buf.extend(chunk)
                if len(buf) > _MAX_AVATAR_BYTES:
                    return None
            data = bytes(buf)
            mime = _detect_safe_image_mime(data)
            if not mime:
                return None
            return (data, mime)
    except requests.RequestException:
        return None


def _detect_safe_image_mime(data: bytes) -> Optional[str]:
    if len(data) < 12:
        return None
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    return None


def _is_allowed_avatar_url(raw_url: str) -> Optional[str]:
    raw = str(raw_url or "").strip()
    if not raw or len(raw) > 1024 or any(ord(c) < 32 for c in raw):
        return None
    parsed = urlparse(raw)
    if parsed.username or parsed.password:
        return None
    host = (parsed.hostname or "").lower()
    if parsed.scheme.lower() == "https" and any(
        host == suf[1:] or host.endswith(suf) for suf in _ALLOWED_AVATAR_HOST_SUFFIXES
    ):
        return raw
    auth_parsed = urlparse(get_auth_base())
    path = parsed.path or ""
    if (
        parsed.scheme.lower() == auth_parsed.scheme.lower()
        and parsed.netloc.lower() == auth_parsed.netloc.lower()
        and path.startswith("/assets/avatars/")
        and ".." not in path
    ):
        return raw
    if _is_dev_or_test_env():
        api_parsed = urlparse(get_api_base())
        if parsed.scheme.lower() == api_parsed.scheme.lower() and parsed.netloc.lower() == api_parsed.netloc.lower():
            return raw
    return None


def fetch_account_me(access_token: str) -> Dict[str, Any]:
    """중앙 계정 서버에서 최신 프로필(닉네임·아바타·연결 수단)을 조회한다."""
    return _request_json("GET", "/v1/account/me", bearer_token=access_token)


def download_avatar_bytes(avatar_url: str) -> Optional[tuple]:
    """신뢰된 OAuth 이미지 호스트에서 프로필 사진을 받아 (bytes, mime)를 반환한다."""
    safe_url = _is_allowed_avatar_url(avatar_url)
    if not safe_url:
        return None
    try:
        cur_url = safe_url
        for _hop in range(2):
            with requests.get(
                cur_url,
                headers={"User-Agent": f"Paperdana/{__version__}"},
                timeout=_AVATAR_TIMEOUT_SEC,
                allow_redirects=False,
                stream=True,
            ) as resp:
                if resp.status_code in (301, 302, 303, 307, 308):
                    loc = resp.headers.get("Location") or ""
                    next_url = _is_allowed_avatar_url(loc)
                    if not next_url:
                        return None
                    cur_url = next_url
                    continue
                if resp.status_code != 200:
                    return None
                buf = bytearray()
                for chunk in resp.iter_content(chunk_size=16384):
                    if not chunk:
                        continue
                    buf.extend(chunk)
                    if len(buf) > _MAX_AVATAR_BYTES:
                        return None
                data = bytes(buf)
                mime = _detect_safe_image_mime(data)
                if not mime:
                    return None
                return (data, mime)
        return None
    except requests.RequestException:
        return None
