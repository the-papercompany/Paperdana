"""Ed25519(RFC 8032) 순수 파이썬 검증기 및 JWS Compact 영수증 검증 모듈.

- 외부 암호화 패키지 의존성 없이 표준 라이브러리(hashlib.sha512)만 사용한다.
- 코어앱에는 공개키만 상수 내장하며, 서명용 개인키는 중앙 서버(Cloudflare Workers Secrets)에만 둔다.
- 영수증 와이어 포맷(안 A):
    <base64url(header)>.<base64url(payload)>.<base64url(ed25519_sig)>
    header  = {"alg": "EdDSA", "typ": "PD-RCPT", "kid": "<key-id>"}
    message = ASCII("<header_b64>.<payload_b64>")
    payload = {"v": 1, "iss": "https://api.paperdana.com", "sub": "usr_...",
               "addon": "<addon_id>", "owned": [...], "iat": <int>, "exp": <int>}
"""

from __future__ import annotations

import base64
import hashlib
import json
import logging
import os
import re
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Dict, List, Mapping, Optional, Tuple

from backend.config import is_dev_workspace

logger = logging.getLogger("paperdana.account.receipt")

# ==============================================================================
# RFC 8032 Ed25519 Pure-Python Verification Only
# ==============================================================================

_P = (1 << 255) - 19
_L = (1 << 252) + 27742317777372353535851937790883648493
_D = (-121665 * pow(121666, _P - 2, _P)) % _P
_D2 = (2 * _D) % _P
_I = pow(2, (_P - 1) // 4, _P)

_BY = (4 * pow(5, _P - 2, _P)) % _P


def _recover_x(y: int, sign: int) -> Optional[int]:
    if y >= _P:
        return None
    y2 = (y * y) % _P
    u = (y2 - 1) % _P
    v = (_D * y2 + 1) % _P
    x2 = (u * pow(v, _P - 2, _P)) % _P
    if x2 == 0:
        if sign:
            return None
        return 0
    x = pow(x2, (_P + 3) // 8, _P)
    if (x * x - x2) % _P != 0:
        x = (x * _I) % _P
    if (x * x - x2) % _P != 0:
        return None
    if (x & 1) != sign:
        x = _P - x
    return x


_BX = _recover_x(_BY, 0)
assert _BX is not None
_BASE_POINT: Tuple[int, int, int, int] = (_BX, _BY, 1, (_BX * _BY) % _P)
_NEUTRAL_POINT: Tuple[int, int, int, int] = (0, 1, 1, 0)


def _point_add(
    p: Tuple[int, int, int, int],
    q: Tuple[int, int, int, int],
) -> Tuple[int, int, int, int]:
    x1, y1, z1, t1 = p
    x2, y2, z2, t2 = q
    a = ((y1 - x1) * (y2 - x2)) % _P
    b = ((y1 + x1) * (y2 + x2)) % _P
    c = (t1 * _D2 * t2) % _P
    d = (2 * z1 * z2) % _P
    e = (b - a) % _P
    f = (d - c) % _P
    g = (d + c) % _P
    h = (b + a) % _P
    return ((e * f) % _P, (g * h) % _P, (f * g) % _P, (e * h) % _P)


def _point_mul(s: int, p: Tuple[int, int, int, int]) -> Tuple[int, int, int, int]:
    q = _NEUTRAL_POINT
    addend = p
    k = s
    while k > 0:
        if k & 1:
            q = _point_add(q, addend)
        addend = _point_add(addend, addend)
        k >>= 1
    return q


def _point_equal(
    p: Tuple[int, int, int, int],
    q: Tuple[int, int, int, int],
) -> bool:
    if ((p[0] * q[2]) - (q[0] * p[2])) % _P != 0:
        return False
    if ((p[1] * q[2]) - (q[1] * p[2])) % _P != 0:
        return False
    return True


def _point_decompress(data: bytes) -> Optional[Tuple[int, int, int, int]]:
    if len(data) != 32:
        return None
    y = int.from_bytes(data, "little")
    sign = (y >> 255) & 1
    y &= (1 << 255) - 1
    x = _recover_x(y, sign)
    if x is None:
        return None
    return (x, y, 1, (x * y) % _P)


def verify_ed25519(public_key: bytes, message: bytes, signature: bytes) -> bool:
    """RFC 8032 Ed25519 서명을 검증한다. 유효하면 True, 아니면 False."""
    if not isinstance(public_key, (bytes, bytearray)) or len(public_key) != 32:
        return False
    if not isinstance(signature, (bytes, bytearray)) or len(signature) != 64:
        return False
    if not isinstance(message, (bytes, bytearray)):
        return False

    r_bytes = bytes(signature[:32])
    s_int = int.from_bytes(signature[32:], "little")
    if s_int < 0 or s_int >= _L:
        return False

    a_pt = _point_decompress(bytes(public_key))
    if a_pt is None:
        return False
    r_pt = _point_decompress(r_bytes)
    if r_pt is None:
        return False

    h_digest = hashlib.sha512(r_bytes + bytes(public_key) + bytes(message)).digest()
    k = int.from_bytes(h_digest, "little") % _L

    lhs = _point_mul(s_int, _BASE_POINT)
    rhs = _point_add(r_pt, _point_mul(k, a_pt))
    return _point_equal(lhs, rhs)


# ==============================================================================
# Receipt Constants & Public Key Registry
# ==============================================================================

DEFAULT_RECEIPT_ISSUER = "https://api.paperdana.com"
RECEIPT_TYP = "PD-RCPT"
RECEIPT_ALG = "EdDSA"
RECEIPT_VERSION = 1
MAX_RECEIPT_TOKEN_BYTES = 16 * 1024
MAX_CLOCK_SKEW_SECONDS = 300
MAX_OFFLINE_GRACE_SECONDS = 30 * 24 * 3600 + 3600  # 30일 + 1시간 여유
MAX_OWNED_ITEMS = 512

_PRODUCT_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
_ADDON_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")

# 프로덕션 공개키 맵 (kid -> 32-byte raw Ed25519 public key).
# 개인키는 api.paperdana.com Cloudflare Workers Secrets(RECEIPT_PRIVATE_KEY)에만 보관한다.
DEFAULT_PUBLIC_KEYS: Dict[str, bytes] = {
    "k1": bytes.fromhex("f375448233ade11f93340443b5d65de1b0b743d2c79e3caccea4a28843d79aa9"),
}


def _is_dev_or_test_env() -> bool:
    return os.environ.get("PAPERDANA_TESTING") == "1" or is_dev_workspace()


def _b64url_decode(segment: str) -> Optional[bytes]:
    if not segment or any(c.isspace() for c in segment):
        return None
    pad = "=" * ((4 - (len(segment) % 4)) % 4)
    try:
        return base64.urlsafe_b64decode(segment + pad)
    except Exception:
        return None


def _decode_public_key_value(raw: str) -> Optional[bytes]:
    val = str(raw or "").strip()
    if not val:
        return None
    if len(val) == 64:
        try:
            b = bytes.fromhex(val)
            if len(b) == 32:
                return b
        except ValueError as exc:
            logger.debug("[AccountReceipt] hex 공개키 파싱 생략(base64url 재시도): %s", exc)
    decoded = _b64url_decode(val)
    if decoded is not None and len(decoded) == 32:
        return decoded
    return None


def get_active_public_keys(
    override_keys: Optional[Mapping[str, bytes]] = None,
) -> Dict[str, bytes]:
    """영수증 검증용 공개키 맵을 반환한다.

    개발 워크스페이스 또는 테스트 환경(PAPERDANA_TESTING=1)에서만
    PAPERDANA_ACCOUNT_PUBLIC_KEYS(JSON: {"k1": "<base64url-or-hex>"}) 오버라이드를 허용한다.
    """
    if override_keys is not None:
        return {str(k): bytes(v) for k, v in override_keys.items() if isinstance(v, (bytes, bytearray)) and len(v) == 32}

    keys: Dict[str, bytes] = dict(DEFAULT_PUBLIC_KEYS)
    if _is_dev_or_test_env():
        env_raw = (os.environ.get("PAPERDANA_ACCOUNT_PUBLIC_KEYS") or "").strip()
        if env_raw:
            try:
                parsed = json.loads(env_raw)
                if isinstance(parsed, dict):
                    for kid, kval in parsed.items():
                        kid_s = str(kid or "").strip()
                        pk = _decode_public_key_value(str(kval or ""))
                        if kid_s and pk is not None:
                            keys[kid_s] = pk
            except Exception as exc:
                logger.debug("[AccountReceipt] 개발용 공개키 환경변수 파싱 실패: %s", exc)
    return keys


def _unix_to_iso(ts: Optional[int]) -> Optional[str]:
    if ts is None:
        return None
    try:
        return datetime.fromtimestamp(int(ts), tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    except Exception:
        return None


@dataclass(frozen=True)
class ReceiptVerificationResult:
    valid: bool
    expired: bool = False
    reason: str = ""
    kid: str = ""
    sub: str = ""
    addon: str = ""
    owned_ids: List[str] = field(default_factory=list)
    iat: Optional[int] = None
    exp: Optional[int] = None
    verified_at: Optional[str] = None
    expires_at: Optional[str] = None


def verify_receipt_token(
    token: str,
    *,
    expected_addon: str,
    expected_sub: Optional[str] = None,
    expected_iss: Optional[str] = None,
    public_keys: Optional[Mapping[str, bytes]] = None,
    now: Optional[int] = None,
) -> ReceiptVerificationResult:
    """JWS Compact 형식 Ed25519 영수증을 검증한다."""
    if not isinstance(token, str) or not token or len(token.encode("utf-8")) > MAX_RECEIPT_TOKEN_BYTES:
        return ReceiptVerificationResult(valid=False, reason="invalid_format")

    parts = token.split(".")
    if len(parts) != 3 or not all(parts):
        return ReceiptVerificationResult(valid=False, reason="invalid_format")

    header_b64, payload_b64, sig_b64 = parts
    header_bytes = _b64url_decode(header_b64)
    payload_bytes = _b64url_decode(payload_b64)
    sig_bytes = _b64url_decode(sig_b64)
    if header_bytes is None or payload_bytes is None or sig_bytes is None:
        return ReceiptVerificationResult(valid=False, reason="invalid_base64")
    if len(sig_bytes) != 64:
        return ReceiptVerificationResult(valid=False, reason="invalid_signature_length")

    try:
        header = json.loads(header_bytes.decode("utf-8"))
        payload = json.loads(payload_bytes.decode("utf-8"))
    except Exception:
        return ReceiptVerificationResult(valid=False, reason="invalid_json")

    if not isinstance(header, dict) or not isinstance(payload, dict):
        return ReceiptVerificationResult(valid=False, reason="invalid_json")

    if header.get("alg") != RECEIPT_ALG or header.get("typ") != RECEIPT_TYP:
        return ReceiptVerificationResult(valid=False, reason="invalid_header")

    kid = str(header.get("kid") or "").strip()
    if not kid or len(kid) > 64:
        return ReceiptVerificationResult(valid=False, reason="missing_kid")

    key_map = get_active_public_keys(public_keys)
    pubkey = key_map.get(kid)
    if pubkey is None:
        return ReceiptVerificationResult(valid=False, reason="unknown_kid", kid=kid)

    signing_input = f"{header_b64}.{payload_b64}".encode("ascii", errors="strict")
    if not verify_ed25519(pubkey, signing_input, sig_bytes):
        return ReceiptVerificationResult(valid=False, reason="invalid_signature", kid=kid)

    # 클레임 검증
    if payload.get("v") != RECEIPT_VERSION:
        return ReceiptVerificationResult(valid=False, reason="unsupported_version", kid=kid)

    iss_expected = (expected_iss or DEFAULT_RECEIPT_ISSUER).rstrip("/")
    iss_actual = str(payload.get("iss") or "").rstrip("/")
    if iss_actual != iss_expected:
        return ReceiptVerificationResult(valid=False, reason="issuer_mismatch", kid=kid)

    sub = str(payload.get("sub") or "").strip()
    if not sub or len(sub) > 128:
        return ReceiptVerificationResult(valid=False, reason="missing_sub", kid=kid)
    if expected_sub and sub != expected_sub:
        return ReceiptVerificationResult(valid=False, reason="subject_mismatch", kid=kid, sub=sub)

    addon = str(payload.get("addon") or "").strip()
    if not _ADDON_ID_RE.fullmatch(addon) or addon != expected_addon:
        return ReceiptVerificationResult(valid=False, reason="addon_mismatch", kid=kid, sub=sub, addon=addon)

    raw_owned = payload.get("owned")
    if not isinstance(raw_owned, list) or len(raw_owned) > MAX_OWNED_ITEMS:
        return ReceiptVerificationResult(valid=False, reason="invalid_owned", kid=kid, sub=sub, addon=addon)

    owned_ids: List[str] = []
    seen = set()
    for item in raw_owned:
        if not isinstance(item, str) or not _PRODUCT_ID_RE.fullmatch(item):
            return ReceiptVerificationResult(valid=False, reason="invalid_owned_item", kid=kid, sub=sub, addon=addon)
        if item not in seen:
            seen.add(item)
            owned_ids.append(item)

    iat = payload.get("iat")
    exp = payload.get("exp")
    if not isinstance(iat, int) or isinstance(iat, bool) or not isinstance(exp, int) or isinstance(exp, bool):
        return ReceiptVerificationResult(valid=False, reason="invalid_timestamps", kid=kid, sub=sub, addon=addon)
    if exp < iat or (exp - iat) > MAX_OFFLINE_GRACE_SECONDS:
        return ReceiptVerificationResult(valid=False, reason="invalid_validity_window", kid=kid, sub=sub, addon=addon)

    now_ts = int(time.time()) if now is None else int(now)
    if iat > now_ts + MAX_CLOCK_SKEW_SECONDS:
        return ReceiptVerificationResult(valid=False, reason="not_yet_valid", kid=kid, sub=sub, addon=addon, iat=iat, exp=exp)

    exp_iso = _unix_to_iso(exp)
    if now_ts > exp:
        return ReceiptVerificationResult(
            valid=False,
            expired=True,
            reason="expired",
            kid=kid,
            sub=sub,
            addon=addon,
            owned_ids=[],
            iat=iat,
            exp=exp,
            verified_at=None,
            expires_at=exp_iso,
        )

    return ReceiptVerificationResult(
        valid=True,
        expired=False,
        reason="",
        kid=kid,
        sub=sub,
        addon=addon,
        owned_ids=owned_ids,
        iat=iat,
        exp=exp,
        verified_at=_unix_to_iso(now_ts),
        expires_at=exp_iso,
    )
