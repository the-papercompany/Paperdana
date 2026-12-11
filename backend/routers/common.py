import os
import sys
import time
import socket
import hashlib
import hmac
import ipaddress
import threading
from collections import OrderedDict
from pathlib import Path
from typing import Optional, Tuple, List
from contextlib import closing
from fastapi import Request, UploadFile, HTTPException
from backend.config import resolve_library_path
from backend.database import get_connection, get_all_settings

MAX_PDF_UPLOAD_BYTES = 500 * 1024 * 1024  # 500 MB upper bound for a single PDF upload

DANGEROUS_ATTACHMENT_EXTS = {
    ".exe", ".bat", ".cmd", ".vbs", ".vbe", ".js", ".jse",
    ".wsf", ".wsh", ".msc", ".scr", ".pif", ".com", ".msi",
    ".msp", ".msu", ".ps1", ".ps1xml", ".ps2", ".ps2xml", ".psc1", ".psc2",
    ".lnk", ".url", ".reg", ".hta", ".cpl", ".scf", ".jar",
    ".py", ".pyw", ".sh", ".application", ".gadget",
    ".chm", ".inf", ".sct", ".wsc", ".appref-ms", ".search-ms",
    ".diagcab", ".xll", ".xlam", ".docm", ".dotm", ".pptm", ".potm",
    ".ppam", ".sldm", ".vhd", ".vhdx", ".iso", ".img", ".dll", ".sys", ".ocx", ".drv"
}


def resolve_safe_attachment_path(attachments_dir: Path, stored_filename: Optional[str]) -> Path:
    """첨부파일 저장 경로가 attachments_dir 내부의 일반 파일(심볼릭 링크 아님)인지 검증합니다 (SEC-11)."""
    safe_stored = Path(str(stored_filename or "")).name
    if not safe_stored or safe_stored in (".", ".."):
        raise HTTPException(status_code=404, detail="디스크에서 첨부파일을 찾을 수 없습니다.")
    target_path = attachments_dir / safe_stored
    try:
        if target_path.is_symlink():
            raise HTTPException(status_code=400, detail="보안 정책상 심볼릭 링크 첨부파일은 허용되지 않습니다.")
        resolved = target_path.resolve()
        if not resolved.is_relative_to(attachments_dir.resolve()) or not resolved.is_file():
            raise HTTPException(status_code=404, detail="디스크에서 첨부파일을 찾을 수 없습니다.")
        return resolved
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=404, detail="디스크에서 첨부파일을 찾을 수 없습니다.")

def get_attachment_block_limit_bytes() -> int:
    """설정된 연결 문서(첨부파일) 차단 용량 상한(MB)을 바이트 단위로 반환합니다 (기본 100MB)."""
    try:
        settings = get_all_settings()
        mb = int(settings.get("attachment_limit_block_mb", 100) or 100)
        mb = max(1, min(2048, mb))
    except Exception:
        mb = 100
    return mb * 1024 * 1024

async def stream_upload_with_limit(
    upload_file: UploadFile,
    target_path: Path,
    max_bytes: int,
    require_pdf_magic: bool = False
) -> Tuple[int, str]:
    """
    UploadFile을 64KB 청크 단위로 target_path에 스트리밍 저장하면서
    1) require_pdf_magic=True일 때 선두 1024바이트 내 '%PDF-' 시그니처 검증 (위반 시 400)
    2) max_bytes 초과 여부를 실시간 감시하여 초과 즉시 임시 파일 삭제 후 413 반환
    3) SHA-256 해시를 동시 계산하여 (file_size, sha256_hex) 튜플을 반환합니다.
    """
    hasher = hashlib.sha256()
    total_bytes = 0
    header_buf = bytearray()
    header_checked = not require_pdf_magic

    try:
        with open(target_path, "wb") as buffer:
            while True:
                chunk = await upload_file.read(65536)
                if not chunk:
                    break
                total_bytes += len(chunk)
                if max_bytes > 0 and total_bytes > max_bytes:
                    limit_mb = max(1, round(max_bytes / (1024 * 1024)))
                    raise HTTPException(
                        status_code=413,
                        detail=f"파일 크기가 차단 기준({limit_mb}MB)을 초과하여 업로드가 차단되었습니다."
                    )
                if not header_checked:
                    needed = 1024 - len(header_buf)
                    if needed > 0:
                        header_buf.extend(chunk[:needed])
                    if len(header_buf) >= 5:
                        pdf_pos = header_buf.find(b"%PDF-")
                        if 0 <= pdf_pos <= 64:
                            header_checked = True
                        elif len(header_buf) >= 1024 or (pdf_pos > 64 and len(header_buf) >= 128):
                            raise HTTPException(
                                status_code=400,
                                detail="유효한 PDF 파일 형식이 아닙니다 (%PDF 헤더 누락 또는 비정상 선두 오프셋)."
                            )
                hasher.update(chunk)
                buffer.write(chunk)

        if require_pdf_magic:
            pdf_pos = header_buf.find(b"%PDF-")
            if pdf_pos < 0 or pdf_pos > 64:
                raise HTTPException(
                    status_code=400,
                    detail="유효한 PDF 파일 형식이 아닙니다 (%PDF 헤더 누락 또는 비정상 선두 오프셋)."
                )

        return total_bytes, hasher.hexdigest()
    except HTTPException:
        try:
            target_path.unlink(missing_ok=True)
        except Exception:
            pass
        raise
    except Exception as e:
        try:
            target_path.unlink(missing_ok=True)
        except Exception:
            pass
        raise HTTPException(status_code=500, detail=f"파일 저장 중 오류가 발생했습니다: {str(e)}")

def resolve_paper_pdf_path_or_404(
    filepath: Optional[str],
    detail: str = "PDF file not found on disk"
) -> Path:
    """
    논문 레코드의 filepath를 안전하게 해석하고 파일 존재 여부를 검증합니다.
    빈 문자열이거나 유효하지 않은 경로, 또는 디스크에 파일이 없으면 500 대신 404를 발생시킵니다.
    """
    if not filepath or not str(filepath).strip():
        raise HTTPException(status_code=404, detail=detail)
    try:
        pdf_path = resolve_library_path(filepath)
    except ValueError:
        raise HTTPException(status_code=404, detail=detail)
    if not pdf_path.exists() or not pdf_path.is_file():
        raise HTTPException(status_code=404, detail=detail)
    return pdf_path

def _get_active_export_templates() -> Tuple[str, str]:
    from backend.filename_engine import DEFAULT_FILENAME_PRESETS
    from backend.citation_engine import DEFAULT_CITATION_PRESETS
    settings = get_all_settings()
    fn_template_id = settings.get("active_filename_format", "preset_default")
    custom_fns = settings.get("custom_filename_formats", [])
    fn_tpl = "{저자} ({연도}) - {제목}"
    all_fns = DEFAULT_FILENAME_PRESETS + (custom_fns if isinstance(custom_fns, list) else [])
    for f in all_fns:
        if isinstance(f, dict) and f.get("id") == fn_template_id:
            fn_tpl = f.get("template", fn_tpl)
            break

    active_cite_id = settings.get("active_citation_format", "preset_default")
    if active_cite_id == "preset_kci":
        active_cite_id = "preset_default"
    custom_cites = settings.get("custom_citation_formats", [])
    cite_tpl = "{저자}, 「{제목}」, 『{학술지}』 {권호_단축}, {발행처}, {연도}"
    all_cites = DEFAULT_CITATION_PRESETS + (custom_cites if isinstance(custom_cites, list) else [])
    for c in all_cites:
        if isinstance(c, dict) and c.get("id") == active_cite_id:
            cite_tpl = c.get("template", cite_tpl)
            break
    return fn_tpl, cite_tpl

_LOCAL_IPS_CACHE: Optional[Tuple[float, str, List[str]]] = None
_LOCAL_IPS_CACHE_TTL: float = 300.0  # 5 minutes TTL to prevent blocking DNS lookup on every request (OPS-03)

def _get_cached_local_hostname_and_ips() -> Tuple[str, List[str]]:
    global _LOCAL_IPS_CACHE
    now = time.monotonic()
    if _LOCAL_IPS_CACHE is not None:
        cached_time, cached_hostname, cached_ips = _LOCAL_IPS_CACHE
        if now - cached_time < _LOCAL_IPS_CACHE_TTL:
            return cached_hostname, cached_ips

    hostname = ""
    ips: List[str] = []
    try:
        hostname = socket.gethostname().lower()
        ips = [ip.lower() for ip in socket.gethostbyname_ex(hostname)[2]]
    except Exception:
        pass
    _LOCAL_IPS_CACHE = (now, hostname, ips)
    return hostname, ips

def extract_bearer_token(auth_header: Optional[str]) -> str:
    """Authorization 헤더에서 대소문자 무관하게 Bearer 토큰을 추출합니다 (SEC-P2-02)."""
    raw = (auth_header or "").strip()
    if not raw:
        return ""
    parts = raw.split(None, 1)
    if len(parts) == 2 and parts[0].lower() == "bearer":
        return parts[1].strip()
    return ""


def _is_trusted_local_host(host_header: Optional[str]) -> bool:
    """DNS Rebinding 공격 방어: Host 헤더가 로컬 IP, localhost, 또는 머신 로컬 호스트명인지 검증합니다 (SEC-03, SEC-P2-02)."""
    if not host_header or not str(host_header).strip():
        return False
    h = str(host_header).strip()
    if h.startswith("[") and "]" in h:
        h_name = h[1:h.index("]")]
    else:
        h_name = h.split(":")[0]
    h_name = h_name.lower().strip()
    if not h_name:
        return False
    if h_name in ("127.0.0.1", "::1", "localhost"):
        return True
    if os.environ.get("PAPERDANA_TESTING") == "1" and h_name in ("testclient", "testserver"):
        return True
    try:
        hostname, local_ips = _get_cached_local_hostname_and_ips()
        if hostname and h_name == hostname:
            return True
        if h_name in local_ips:
            return True
    except Exception:
        pass
    return False

_PROXY_FORWARDING_HEADERS = (
    "cf-connecting-ip",
    "cf-ray",
    "cdn-loop",
    "true-client-ip",
    "x-client-ip",
    "x-forwarded-for",
    "x-real-ip",
    "x-forwarded-host",
    "x-forwarded-proto",
    "forwarded",
)

def is_local_same_pc(request: Request) -> bool:
    """요청이 서버 본체 PC(순수 루프백 또는 포워딩 없는 본체 LAN IP)에서 발생했는지 판별합니다."""
    # 1. DNS Rebinding 방어: Host 헤더가 로컬 IP나 localhost가 아니면 로컬 요청으로 인정하지 않음 (SEC-03)
    if not _is_trusted_local_host(request.headers.get("host")):
        return False

    if any(request.headers.get(h) for h in _PROXY_FORWARDING_HEADERS):
        return False
    state_obj = getattr(request, "state", None)
    raw_peer = getattr(state_obj, "raw_peer_ip", None) if state_obj else None
    client_obj = getattr(request, "client", None)
    peer_ip = (raw_peer if raw_peer is not None else (client_obj.host if client_obj and getattr(client_obj, "host", None) else "")).strip()
    if not peer_ip:
        return False
    is_loopback_peer = peer_ip in ("127.0.0.1", "::1", "localhost") or (
        os.environ.get("PAPERDANA_TESTING") == "1" and peer_ip == "testclient"
    )
    if is_loopback_peer:
        return True
    try:
        # PRF-02: 매 요청 블로킹 DNS 조회 대신 5분 TTL 캐시를 재사용한다.
        _, local_ips = _get_cached_local_hostname_and_ips()
        return peer_ip.lower() in local_ips
    except Exception:
        return False


LAN_REQUIRES_PASSWORD_DETAIL = (
    "LAN 직접 접속을 허용하려면 먼저 접속 비밀번호(8자 이상)를 설정해주세요. "
    "비밀번호 없이 허용하면 같은 네트워크의 누구나 서재를 열람·수정할 수 있습니다."
)

REMOTE_LOCKED_DETAIL = (
    "원격 접속이 잠겨 있습니다. 서버 PC의 설정 > 권한 설정에서 관리자 키를 설정하면 "
    "다른 기기에서도 이용할 수 있습니다."
)


# ==============================================================================
# SEC-01: Host 헤더 허용목록 (DNS 리바인딩 방어)
# ==============================================================================
_STATIC_ALLOWED_HOSTNAMES = frozenset({"localhost"})
_TESTING_ALLOWED_HOSTNAMES = frozenset({"testserver", "testclient"})


def is_docker_environment() -> bool:
    """컨테이너(Docker) 환경에서 실행 중인지 단일 기준으로 판별한다 (REL-06)."""
    return Path("/.dockerenv").exists() or os.environ.get("PAPERDANA_DOCKER") == "1"


def is_trusted_proxy_peer(peer_ip: str) -> bool:
    """X-Forwarded-For / CF-Connecting-IP 포워딩 헤더를 신뢰할 수 있는 프록시 피어인지 판별한다 (SEC-11).

    기본값: 루프백(127.0.0.1/::1), 명시적 환경변수 PAPERDANA_TRUSTED_PROXIES(IP/CIDR 쉼표 구분),
    그리고 Docker 컨테이너 실행 시 기본 브리지(172.17.0.0/16). 일반 LAN 사설 IP(192.168.x.x 등)는 신뢰하지 않는다.
    """
    ip_str = str(peer_ip or "").strip()
    if not ip_str:
        return False
    if ip_str in ("127.0.0.1", "::1", "localhost"):
        return True
    if os.environ.get("PAPERDANA_TESTING") == "1" and ip_str == "testclient":
        return True
    try:
        peer_obj = ipaddress.ip_address(ip_str)
    except ValueError:
        return False
    if peer_obj.is_loopback:
        return True

    env_proxies = os.environ.get("PAPERDANA_TRUSTED_PROXIES", "").strip()
    if env_proxies:
        for entry in env_proxies.split(","):
            cand = entry.strip()
            if not cand:
                continue
            try:
                if "/" in cand:
                    if peer_obj in ipaddress.ip_network(cand, strict=False):
                        return True
                elif peer_obj == ipaddress.ip_address(cand):
                    return True
            except ValueError:
                continue

    if is_docker_environment() and peer_obj.version == 4:
        if peer_obj in ipaddress.ip_network("172.17.0.0/16"):
            return True

    return False


def get_trusted_proxy_hosts() -> List[str]:
    """ProxyHeadersMiddleware에 전달할 신뢰 프록시 IP/CIDR 목록을 구성한다 (HIGH-01 / SEC-11)."""
    hosts: List[str] = ["127.0.0.1", "::1"]
    env_raw = os.environ.get("PAPERDANA_TRUSTED_PROXIES", "").strip()
    if env_raw:
        for entry in env_raw.split(","):
            cand = entry.strip()
            if not cand:
                continue
            normalized = cand
            try:
                if "/" in cand:
                    normalized = str(ipaddress.ip_network(cand, strict=False))
                else:
                    normalized = str(ipaddress.ip_address(cand))
            except ValueError:
                pass
            if normalized not in hosts:
                hosts.append(normalized)
    if is_docker_environment() and "172.17.0.0/16" not in hosts:
        hosts.append("172.17.0.0/16")
    return hosts


def _split_host_header(host_header: Optional[str]) -> str:
    """Host 헤더에서 포트를 떼어낸 호스트 이름(소문자)을 반환합니다. IPv6 리터럴은 대괄호를 벗깁니다."""
    h = (host_header or "").strip().lower()
    if not h:
        return ""
    if h.startswith("["):
        return h[1:h.index("]")] if "]" in h else h[1:]
    if h.count(":") > 1:
        return h  # 대괄호 없는 IPv6 리터럴
    return h.split(":", 1)[0].rstrip(".")


def get_extra_allowed_hosts() -> List[str]:
    """사용자가 등록한 추가 허용 호스트(Cloudflare 터널·Tailscale MagicDNS 도메인 등)를 반환합니다.

    출처: server_config.json 의 allowed_hosts + 환경변수 PAPERDANA_ALLOWED_HOSTS(쉼표 구분, Docker용).
    """
    hosts: List[str] = []
    try:
        from backend.server_config import get_server_setting
        raw = get_server_setting("allowed_hosts", []) or []
        if isinstance(raw, list):
            hosts.extend(str(x) for x in raw)
    except Exception:
        pass
    env_raw = os.environ.get("PAPERDANA_ALLOWED_HOSTS", "")
    if env_raw:
        hosts.extend(env_raw.split(","))
    cleaned = []
    for h in hosts:
        name = _split_host_header(h)
        if name and name not in cleaned:
            cleaned.append(name)
    return cleaned


def is_host_allowed(host_header: Optional[str]) -> bool:
    """요청 Host 가 Paperdana 가 응답해도 되는 주소인지 판정합니다 (SEC-01, SEC-P2-02).

    허용:
    1. IP 리터럴(127.0.0.1, 192.168.x.x, Tailscale 100.x 등)
    2. localhost, testserver, testclient, 이 PC 의 호스트명(및 .local/.lan 변형)
    3. 사용자가 등록한 allowed_hosts (Cloudflare 터널·Tailscale 도메인)
    (비어 있거나 malformed 된 Host 헤더는 거부합니다.)
    """
    name = _split_host_header(host_header)
    if not name:
        return False
    try:
        ipaddress.ip_address(name.split("%", 1)[0])
        return True
    except ValueError:
        pass
    if name in _STATIC_ALLOWED_HOSTNAMES:
        return True
    if os.environ.get("PAPERDANA_TESTING") == "1" and name in _TESTING_ALLOWED_HOSTNAMES:
        return True
    try:
        hostname, _ = _get_cached_local_hostname_and_ips()
        if hostname and name in (hostname, f"{hostname}.local", f"{hostname}.lan"):
            return True
    except Exception:
        pass
    return name in get_extra_allowed_hosts()


def is_remote_no_auth_enabled() -> bool:
    """서버 전역 설정의 '원격 무암호 허용(allow_remote_no_auth)' 상태를 반환합니다."""
    try:
        from backend.server_config import get_server_setting
        return bool(get_server_setting("allow_remote_no_auth", False))
    except Exception:
        try:
            return bool(get_all_settings().get("allow_remote_no_auth", False))
        except Exception:
            return False

def is_remote_client(request: Request) -> bool:
    """Cloudflare Tunnel, 외부망, 또는 다른 PC/모바일에서 접속한 원격 클라이언트인지 판별합니다."""
    return not is_local_same_pc(request)

def _build_inline_attachment_headers(encoded_name: str, ext: str) -> dict:
    if ext in (".html", ".htm"):
        # HTML 문서는 브라우저 내 스크립트 실행 공격을 방지하기 위해 강제 다운로드 처리
        return {
            "Content-Disposition": f"attachment; filename*=UTF-8''{encoded_name}",
            "X-Content-Type-Options": "nosniff"
        }
    headers = {"Content-Disposition": f"inline; filename*=UTF-8''{encoded_name}"}
    if ext == ".svg":
        headers["Content-Security-Policy"] = "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'"
        headers["X-Content-Type-Options"] = "nosniff"
    return headers

def _is_attachment_file_referenced_elsewhere(filename: str) -> bool:
    if not filename:
        return False
    with closing(get_connection()) as conn:
        cur = conn.cursor()
        cur.execute("SELECT COUNT(*) FROM paper_attachments WHERE filename = ?", (filename,))
        if cur.fetchone()[0] > 0:
            return True
        cur.execute("SELECT COUNT(*) FROM collection_attachments WHERE filename = ?", (filename,))
        if cur.fetchone()[0] > 0:
            return True
    return False

def get_configured_access_token() -> Optional[str]:
    """환경변수 PAPERDANA_ACCESS_TOKEN 또는 서버 전역 server_config.json의 access_token 설정을 반환합니다."""
    from backend.server_config import IO_ERROR_LOCKED_TOKEN
    env_token = str(os.environ.get("PAPERDANA_ACCESS_TOKEN") or "").strip()
    if env_token and env_token not in ("****", IO_ERROR_LOCKED_TOKEN):
        return env_token
    try:
        from backend.server_config import get_server_setting
        server_token = get_server_setting("access_token")
        if server_token:
            st = str(server_token).strip()
            if st and st not in ("****", IO_ERROR_LOCKED_TOKEN):
                return st
    except Exception:
        pass
    try:
        # Fallback to library settings for backward compatibility
        settings = get_all_settings()
        raw_val = settings.get("access_token")
        if raw_val is not None:
            db_token = str(raw_val).strip()
            # 마스크 대체문자열(****) 및 I/O 오류 센티넬은 유효 토큰으로 인정하지 않음 (SEC-02 / SEC-P0-02)
            if db_token and db_token not in ("****", IO_ERROR_LOCKED_TOKEN):
                return db_token
    except Exception:
        pass
    return None


def is_server_config_io_locked() -> bool:
    """server_config.json 손상/읽기 오류로 fail-closed 상태인지 확인합니다."""
    try:
        from backend.server_config import is_server_config_io_locked as _cfg_io_locked
        return _cfg_io_locked()
    except Exception:
        return False

def is_cloudflare_access_request(request: Request) -> bool:
    """Cloudflare Access의 Identity 검증 헤더(JWT 또는 인증 이메일)가 포함된 유효한 프록시 요청인지 확인합니다."""
    return bool(
        request.headers.get("cf-access-jwt-assertion")
        or request.headers.get("cf-access-authenticated-user-email")
    )

# ==============================================================================
# Shared In-memory Rate Limiting for Remote Auth & Token Verification (SEC-02)
# ==============================================================================
_login_rate_lock = threading.Lock()
_MAX_RATE_LIMIT_IPS = 4096
# IP -> (failure_count, first_failure_timestamp, blocked_until_timestamp, last_fail_timestamp)
_login_failures: OrderedDict[str, Tuple[int, float, float, float]] = OrderedDict()


def _get_client_ip(request: Request) -> str:
    """레이트리밋 키 산출용 클라이언트 IP (SEC-02 / HIGH-01).
    ProxyHeadersMiddleware 실행 전후와 무관하게 원본 소켓 peer가 신뢰 프록시(루프백·PAPERDANA_TRUSTED_PROXIES·Docker 브리지)일 때만 프록시 헤더를 신뢰합니다.
    """
    state_obj = getattr(request, "state", None)
    raw_peer = getattr(state_obj, "raw_peer_ip", None) if state_obj else None
    client_obj = getattr(request, "client", None)
    peer = (raw_peer if raw_peer is not None else (client_obj.host if client_obj and getattr(client_obj, "host", None) else "")).strip()

    if is_trusted_proxy_peer(peer):
        cf_ip = request.headers.get("cf-connecting-ip")
        if cf_ip:
            return cf_ip.strip()
        xff = request.headers.get("x-forwarded-for")
        if xff:
            first_xff = xff.split(",")[0].strip()
            if first_xff:
                return first_xff

    return peer or "unknown"


_RATE_LIMIT_MAX_FAILURES = 10     # 10회 실패 시 차단
_RATE_LIMIT_BLOCK_SECONDS = 15.0   # 15초간 일시 차단
_RATE_LIMIT_BURST_WINDOW = 1.0     # 1초 이내 병렬/연타 실패 요청은 단 1회로 간주 (디바운스)


def _check_login_rate_limit(client_ip: str) -> None:
    now = time.time()
    with _login_rate_lock:
        info = _login_failures.get(client_ip)
        if not info:
            return
        count, first_time, blocked_until, last_fail = info
        if blocked_until > now:
            remaining = int(blocked_until - now) + 1
            raise HTTPException(
                status_code=429,
                detail=f"연속 인증 실패로 인해 일시적으로 차단되었습니다. {remaining}초 후에 다시 시도해주세요."
            )
        if now - first_time > 60:
            _login_failures.pop(client_ip, None)


def _record_login_failure(client_ip: str, debounce: bool = True) -> None:
    now = time.time()
    with _login_rate_lock:
        if client_ip not in _login_failures and len(_login_failures) >= _MAX_RATE_LIMIT_IPS:
            # 1. 큐의 가장 오래된 앞쪽 항목들 중 만료된 키들을 O(1)로 최대 128개까지 빠르게 정리
            cleaned = 0
            while _login_failures and cleaned < 128:
                _oldest_ip, val = next(iter(_login_failures.items()))
                if now - val[1] > 60 and val[2] <= now:
                    _login_failures.popitem(last=False)
                    cleaned += 1
                else:
                    break
            # 2. 정리 후에도 여전히 상한 이상이면, 가장 오래된 항목 1개를 O(1)로 즉시 축출 (LRU)
            if len(_login_failures) >= _MAX_RATE_LIMIT_IPS:
                _login_failures.popitem(last=False)

        info = _login_failures.get(client_ip)
        if not info or (now - info[1] > 60):
            # (count, first_time, blocked_until, last_fail_time)
            _login_failures[client_ip] = (1, now, 0.0, now)
        else:
            count, first_time, blocked_until, last_fail = info
            # 1초 이내 병렬 API 실패 디바운스는 명시적 인증(login/verify)에는 미적용하며,
            # 적용 시에도 last_fail 시각을 갱신(슬라이딩 연장)하지 않고 직전 카운트 시각을 보존한다.
            if debounce and (now - last_fail < _RATE_LIMIT_BURST_WINDOW):
                _login_failures.move_to_end(client_ip)
                return

            new_count = count + 1
            if new_count >= _RATE_LIMIT_MAX_FAILURES:
                _login_failures[client_ip] = (new_count, first_time, now + _RATE_LIMIT_BLOCK_SECONDS, now)
            else:
                _login_failures[client_ip] = (new_count, first_time, 0.0, now)

        _login_failures.move_to_end(client_ip)


def _record_login_success(client_ip: str) -> None:
    with _login_rate_lock:
        _login_failures.pop(client_ip, None)


def verify_local_or_valid_token(request: Request, token: Optional[str] = None) -> None:
    """서재 내용 작업(업로드·주석 저장·논문 삭제·휴지통 비우기·컬렉션 첨부·가져오기 등)의 원격 인가.

    본체 PC, 원격 무암호 모드, 또는 유효한 접속 비밀번호 중 하나면 허용합니다.
    시스템 관리 작업은 verify_system_admin() 을 사용하세요 (D-8: 무암호 모드 미적용).
    """
    if is_local_same_pc(request):
        return
    if is_server_config_io_locked():
        raise HTTPException(
            status_code=503,
            detail="서버 보안 설정 파일(server_config.json) 읽기 오류로 원격 접근을 차단했습니다."
        )
    if is_remote_no_auth_enabled():
        return
    _require_valid_remote_token(request, token, admin_scope=False)


def verify_system_admin(request: Request, token: Optional[str] = None, debounce_failure: bool = True) -> None:
    """시스템 관리 작업(설정 변경·재시작·업데이트·DB 백업/복원/삭제·서재 생성/전환/병합/인수·복구·기기 해제)의 원격 인가.

    D-8 (261107 감사 수용): 원격 무암호 모드(allow_remote_no_auth)에서도 원격 요청은 반드시
    접속 비밀번호를 확인합니다. 본체 PC 는 기존처럼 무마찰입니다.
    """
    if is_local_same_pc(request):
        return
    _require_valid_remote_token(request, token, admin_scope=True, debounce_failure=debounce_failure)


def _require_valid_remote_token(request: Request, token: Optional[str], admin_scope: bool, debounce_failure: bool = True) -> None:
    if is_server_config_io_locked():
        raise HTTPException(
            status_code=503,
            detail="서버 보안 설정 파일(server_config.json) 읽기 오류로 원격 관리를 차단했습니다."
        )

    cfg_token = get_configured_access_token()

    # 1. 비밀번호가 미설정된 원격 환경은 잠금 처리 (SEC-01: 위조 가능한 미검증 CF 헤더 우회 제거)
    #    adminFetch 는 문구의 '잠겨'로 잠금 안내(비밀번호 모달 없음)를 판별한다.
    if not cfg_token:
        detail = "원격 관리가 잠겨 있습니다. 서버 PC에서 비밀번호를 설정해 주세요."
        raise HTTPException(status_code=403, detail=detail)

    # 2. 설정된 비밀번호(토큰) 또는 서버 발급 세션 ID 검증 및 무차별 대입 방어 (SEC-02, SEC-04)
    client_ip = _get_client_ip(request)
    _check_login_rate_limit(client_ip)

    from backend.services.device_registry import is_device_revoked, get_session_info
    from backend.server_config import match_access_key

    device_id = (request.headers.get("x-paperdana-device-id") or "").strip()
    if device_id and is_device_revoked(device_id):
        raise HTTPException(status_code=401, detail="세션이 해제되었습니다. 다른 기기에서 이 기기의 연결을 해제했습니다.")

    candidate = (token or "").strip()
    if not candidate:
        candidate = extract_bearer_token(request.headers.get("authorization"))
        if not candidate:
            candidate = (request.headers.get("x-paperdana-token") or "").strip()

    cookie_token = (request.cookies.get("pd_session") or "").strip()

    # SEC-04 / SEC-P2-03 + P0-1: pd_session 쿠키는 서버 발급 세션 ID + 기기 바인딩 + 역할(admin_scope 시 admin 필수) 검증
    non_admin_key_presented = False
    if cookie_token and cookie_token != "****":
        sess_info = get_session_info(cookie_token, device_id, require_device_binding=True)
        if sess_info is not None:
            if not admin_scope or sess_info.get("role") == "admin":
                _record_login_success(client_ip)
                return

    if candidate and candidate != "****":
        sess_info = get_session_info(candidate, device_id, require_device_binding=True)
        if sess_info is not None:
            if not admin_scope or sess_info.get("role") == "admin":
                _record_login_success(client_ip)
                return
            non_admin_key_presented = True
        elif hmac.compare_digest(candidate.encode("utf-8"), str(cfg_token).encode("utf-8")):
            _record_login_success(client_ip)
            return
        else:
            matched_key = match_access_key(candidate)
            if matched_key is not None:
                if not admin_scope:
                    _record_login_success(client_ip)
                    return
                non_admin_key_presented = True
            else:
                _record_login_failure(client_ip, debounce=debounce_failure)
    # SEC-02 보정: 만료된 pd_session 쿠키만 있는 경우 서버 재시작 등에 따른 세션 만료이므로
    # 무차별 대입 공격 카운트(_record_login_failure)를 증가시키지 않고 거부합니다.

    if admin_scope:
        detail = "관리자 키를 입력해 주세요." if non_admin_key_presented else "관리자 인증이 필요합니다."
    else:
        detail = "접근 인증이 필요합니다."
    raise HTTPException(status_code=403, detail=detail)

verify_admin_access = verify_system_admin


def has_valid_system_admin_auth(request: Request) -> bool:
    """Level 2 조회 라우트에서 민감한 다중 기기 정보 노출 여부를 판정하기 위한 비차단 관리자 인증 여부 검사.

    본체 PC(is_local_same_pc)이거나 유효한 관리자 세션(role='admin')/마스터 비밀번호가 있으면 True를 반환합니다.
    실패 시 예외나 로그인 실패 카운트를 발생시키지 않으며, 무암호 모드(allow_remote_no_auth)의
    비인증 원격 방문자나 편집자·열람자 세션은 False를 반환합니다.
    """
    if is_local_same_pc(request):
        return True
    if is_server_config_io_locked():
        return False
    cfg_token = get_configured_access_token()
    if not cfg_token:
        return False

    from backend.services.device_registry import is_device_revoked, get_session_info
    device_id = (request.headers.get("x-paperdana-device-id") or "").strip()
    if device_id and is_device_revoked(device_id):
        return False

    cookie_token = (request.cookies.get("pd_session") or "").strip()
    if cookie_token and cookie_token != "****":
        sess_info = get_session_info(cookie_token, device_id, require_device_binding=True)
        if sess_info is not None and sess_info.get("role") == "admin":
            return True

    bearer = extract_bearer_token(request.headers.get("authorization"))
    hdr_token = (request.headers.get("x-paperdana-token") or "").strip()
    for cand in (bearer, hdr_token):
        if not cand or cand == "****":
            continue
        sess_info = get_session_info(cand, device_id, require_device_binding=True)
        if sess_info is not None and sess_info.get("role") == "admin":
            return True
        if hmac.compare_digest(cand.encode("utf-8"), str(cfg_token).encode("utf-8")):
            return True
    return False


def get_request_auth_role(request: Request) -> str:
    """현재 요청에 바인딩된 역할(local/admin/editor/viewer/personal_no_auth)을 반환한다."""
    state_obj = getattr(request, "state", None)
    bound_role = getattr(state_obj, "auth_role", None) if state_obj is not None else None
    if bound_role:
        return str(bound_role)
    if is_local_same_pc(request):
        return "local"
    if has_valid_system_admin_auth(request):
        return "admin"
    from backend.server_config import is_remote_archive_mode_enabled
    if is_remote_no_auth_enabled():
        return "viewer" if is_remote_archive_mode_enabled() else "personal_no_auth"
    return "viewer"


def require_capability(request: Request, capability: str) -> None:
    """복합 권한 라우트(DELETE permanent, POST edit sync_pdf_metadata 등)의 2차 Capability 가드."""
    role = get_request_auth_role(request)
    if role in ("local", "admin"):
        return
    from backend.server_config import get_role_permissions
    from backend.services.permissions import has_capability
    if has_capability(role, capability, get_role_permissions()):
        return
    if role == "viewer":
        raise HTTPException(
            status_code=403,
            detail="열람자 권한에서는 이 작업을 수행할 수 없습니다.",
        )
    raise HTTPException(
        status_code=403,
        detail="현재 권한에서는 이 작업을 수행할 수 없습니다.",
    )


def open_path_in_os(target_path: Path) -> None:
    """Opens a local file or directory with the host OS default handler (Windows/macOS/Linux)."""
    resolved_str = str(target_path.resolve())
    if sys.platform == "win32":
        os.startfile(resolved_str)
    elif sys.platform == "darwin":
        import subprocess
        subprocess.Popen(["open", resolved_str])
    else:
        import subprocess
        subprocess.Popen(["xdg-open", resolved_str])


