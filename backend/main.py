import os
import sys
import re
import socket
import hashlib
import hmac
import logging
import mimetypes
import threading
import zlib
mimetypes.add_type("font/woff2", ".woff2")
mimetypes.add_type("font/woff", ".woff")
mimetypes.add_type("text/plain", ".ftl")
from urllib.parse import quote, unquote, urlparse
from pathlib import Path
from typing import Optional, Dict, Any, Tuple
from contextlib import asynccontextmanager
from fastapi import FastAPI, HTTPException, Request
from fastapi.staticfiles import StaticFiles
from fastapi.responses import JSONResponse, HTMLResponse, RedirectResponse, Response, FileResponse
from fastapi.middleware.cors import CORSMiddleware
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware
from backend.version import __version__, __build__, __title__, __description__
from backend.config import (
    APP_DIR, STATIC_DIR, DEFAULT_LIBRARIES_DIR, PAPERS_DIR,
    LIBRARY_ROOT, is_library_setup_completed, ensure_library_structure,
    get_or_create_library_id, get_active_library_name, get_library_name_by_id
)
from backend.database import (
    init_db, SERVER_INSTANCE_ID, SERVER_HOSTNAME,
    maybe_create_auto_backup, is_library_read_only,
    set_library_read_only,
    check_db_integrity, get_system_recovery_state,
    set_system_recovery_state, is_system_in_recovery_mode,
    DB_PATH
)
from backend.scanner import scan_papers_directory, check_papers_directory_changed
from backend.vault_lock import (
    acquire_or_check_library_lock, read_library_lock,
    get_library_lock_path, library_lock_heartbeat_loop,
    AUTO_BACKUP_INTERVAL
)
from backend.routers.common import (
    is_local_same_pc, is_remote_client, get_configured_access_token,
    is_cloudflare_access_request, _get_client_ip, _check_login_rate_limit,
    _record_login_failure, _record_login_success,
    is_host_allowed, is_remote_no_auth_enabled, is_server_config_io_locked,
    REMOTE_LOCKED_DETAIL, extract_bearer_token,
    is_trusted_proxy_peer, get_trusted_proxy_hosts,
)

# Timing-safe token verification helper (SEC-01)

def _verify_token_constant_time(candidate: str, expected: str) -> bool:
    """Performs constant-time string comparison to prevent timing attacks."""
    if not candidate or not expected:
        return False
    return hmac.compare_digest(str(candidate).encode("utf-8"), str(expected).encode("utf-8"))

# Sensitive token masking filter for server logs (SEC-04)

class SensitiveDataFilter(logging.Filter):
    """Masks authentication tokens in access/server logs to prevent credential leakage (SEC-04 / SEC-07)."""
    _TOKEN_REGEX = re.compile(
        r'(token=|pd_session=|refresh_token["\']?\s*[:=]\s*["\']?|access_token["\']?\s*[:=]\s*["\']?|device_code["\']?\s*[:=]\s*["\']?)[^&\s;"\'\)]+|((?:Bearer\s+))\S+|(X-Paperdana-Token[\'"]?\s*[:=]\s*[\'"]?)[^\s,\'"]+',
        re.IGNORECASE,
    )

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.msg, str):
            record.msg = self._TOKEN_REGEX.sub(r'\1\2\3***MASKED***', record.msg)
        if record.args:
            if isinstance(record.args, dict):
                record.args = {k: (self._TOKEN_REGEX.sub(r'\1\2\3***MASKED***', str(v)) if isinstance(v, str) else v) for k, v in record.args.items()}
            elif isinstance(record.args, tuple):
                record.args = tuple((self._TOKEN_REGEX.sub(r'\1\2\3***MASKED***', str(v)) if isinstance(v, str) else v) for v in record.args)
        return True


_SENSITIVE_LOG_FILTER = SensitiveDataFilter()


def _install_sensitive_log_filter() -> None:
    """SEC-07: 자식 로거(paperdana.routers.*, paperdana.db.*)가 생성하는 레코드까지 모두 마스킹되도록
    핸들러 및 LogRecordFactory 양쪽에 SensitiveDataFilter 를 부착한다."""
    for logger_name in ("", "uvicorn", "uvicorn.access", "uvicorn.error", "paperdana"):
        lg = logging.getLogger(logger_name)
        if _SENSITIVE_LOG_FILTER not in lg.filters:
            lg.addFilter(_SENSITIVE_LOG_FILTER)
        for handler in lg.handlers:
            if _SENSITIVE_LOG_FILTER not in handler.filters:
                handler.addFilter(_SENSITIVE_LOG_FILTER)

    orig_factory = logging.getLogRecordFactory()
    if not getattr(orig_factory, "_paperdana_sensitive_wrapped", False):
        def _masked_record_factory(*args, **kwargs):
            record = orig_factory(*args, **kwargs)
            _SENSITIVE_LOG_FILTER.filter(record)
            return record
        _masked_record_factory._paperdana_sensitive_wrapped = True  # type: ignore[attr-defined]
        logging.setLogRecordFactory(_masked_record_factory)


_install_sensitive_log_filter()
from backend.telemetry import install_runtime_error_log_capture as _install_runtime_error_log_capture
_install_runtime_error_log_capture()

# Import 5 Domain Routers
from backend.routers.system import router as system_router
from backend.routers.libraries import router as libraries_router
from backend.routers.collections import router as collections_router
from backend.routers.exports import router as exports_router
from backend.routers.imports import router as imports_router
from backend.routers.papers import router as papers_router
from backend.routers.system_recovery import router as recovery_router
from backend.routers.fulltext import router as fulltext_router
from backend.routers.addons import router as addons_router
from backend.routers.account import router as account_router
from backend.routers.volleyball import router as volleyball_router
from backend.routers.transfer import router as transfer_router
from backend.services.fulltext_indexer import start_fulltext_indexer, stop_fulltext_indexer
from backend.telemetry import start_telemetry_worker, stop_telemetry_worker

@asynccontextmanager

async def lifespan(app: FastAPI):

    # Startup: ensure static dir; only create default libraries hub once setup is completed (avoid stray empty folders)
    STATIC_DIR.mkdir(parents=True, exist_ok=True)
    if os.environ.get("PAPERDANA_TESTING") != "1" and is_library_setup_completed():
        DEFAULT_LIBRARIES_DIR.mkdir(parents=True, exist_ok=True)
    _install_sensitive_log_filter()
    try:
        from backend.package_exporter import cleanup_stale_export_tempfiles
        cleanup_stale_export_tempfiles()
    except Exception as e:
        logger.debug("Startup export tempfile cleanup skipped: %s", e)
    try:
        from backend.services.export_staging_service import cleanup_stale_share_staging
        from backend.services.reimport_service import cleanup_stale_reimport_batches
        cleanup_stale_share_staging()
        cleanup_stale_reimport_batches()
    except Exception as e:
        logger.debug("Startup share/reimport staging cleanup skipped: %s", e)

    # Only initialize DB and scan papers if library setup has been completed!
    if is_library_setup_completed():
        try:
            from backend.library_runtime import runtime_manager, bind_request_runtime
            from backend.config import live_snapshot, get_or_create_library_id
            _boot_snap = live_snapshot()
            _boot_lid = _boot_snap.library_id or get_or_create_library_id(_boot_snap.root)
            _boot_rt = runtime_manager.get_or_create_for_snapshot(_boot_snap, library_id=_boot_lid)
            bind_request_runtime(_boot_rt)
        except Exception as exc:
            logger.debug("[Lifespan] Default runtime registration skipped: %s", exc)
        lock_state = acquire_or_check_library_lock(force=False)
        if not lock_state.get("read_only"):
            ensure_library_structure()
            # P1-5: Check SQLite integrity before initializing schema
            is_healthy, integrity_err = check_db_integrity(DB_PATH)
            if not is_healthy:
                logger.error(f"[Lifespan] CRITICAL: Active database is malformed or corrupted: {integrity_err}")
                set_system_recovery_state(True, integrity_err, str(DB_PATH))
                set_library_read_only(True)
            else:
                try:
                    init_db()
                except Exception as e:
                    logger.error(f"[Lifespan] CRITICAL: init_db failed: {e}")
                    set_system_recovery_state(True, str(e), str(DB_PATH))
                    set_library_read_only(True)
            try:
                from backend.library_runtime import current_runtime
                current_runtime().mount_initialized = True
            except Exception as exc:
                logger.debug("[Lifespan] mount_initialized flag skipped: %s", exc)
            if not is_system_in_recovery_mode():
                # Non-blocking background startup scan (DB-06): allows immediate port binding & UI responsiveness
                def _async_startup_scan():
                    try:
                        if check_papers_directory_changed(PAPERS_DIR):
                            scan_papers_directory(PAPERS_DIR)
                        maybe_create_auto_backup(min_interval_sec=AUTO_BACKUP_INTERVAL, force_if_modified=True)
                    except Exception as e:
                        logger.error(f"[StartupScan] Error during initial background scan: {e}")
                threading.Thread(target=_async_startup_scan, daemon=True, name="PaperdanaStartupScan").start()
        else:
            try:
                from backend.library_runtime import current_runtime
                current_runtime().mount_initialized = True
            except Exception as exc:
                logger.debug("[Lifespan] mount_initialized flag (ro) skipped: %s", exc)
    else:
        logger.info("[Lifespan] First run detected. Waiting for user Welcome Setup Wizard onboarding.")

    # 하트비트 백그라운드 스레드 시작
    threading.Thread(target=library_lock_heartbeat_loop, daemon=True, name="PaperdanaLockHeartbeat").start()
    # 본문 색인 작업자 (261108 PDF 인덱싱 계획). 서재 DB 와 색인 상태를 비교해 할 일을 스스로 찾는다.
    start_fulltext_indexer()
    start_telemetry_worker()
    yield

    stop_telemetry_worker()
    stop_fulltext_indexer()

    # Shutdown: 마운트된 모든 서재의 미백업 변경분 백업, WAL 체크포인트 정리 후 본인 점유 락 해제
    try:
        from backend.library_runtime import runtime_manager
        if runtime_manager.list_mounted():
            runtime_manager.shutdown_all()
        elif not is_library_read_only():
            maybe_create_auto_backup(min_interval_sec=0, force_if_modified=True)
            from backend.db.connection import checkpoint_and_close_wal
            checkpoint_and_close_wal(DB_PATH)
            lock_path = get_library_lock_path()
            existing = read_library_lock()
            if existing and existing.get("instance_id") == SERVER_INSTANCE_ID:
                lock_path.unlink(missing_ok=True)
    except Exception:
        pass
_COMPRESSIBLE_CONTENT_TYPES = (
    "text/",
    "application/json",
    "application/javascript",
    "application/xml",
    "application/manifest+json",
    "application/wasm",
    "image/svg+xml",
)


class SelectiveGZipMiddleware:
    """Pure-ASGI GZip middleware that compresses only text/JSON/HTML/CSS/JS/SVG >= minimum_size.

    Never touches binary payloads (PDF, WebP, PNG, ZIP, WOFF2) or 206 Partial Content Range streams,
    keeping PDF.js range streaming and thumbnail serving completely unaffected.
    """

    def __init__(self, app, minimum_size: int = 1024, compresslevel: int = 1):
        self.app = app
        self.minimum_size = minimum_size
        self.compresslevel = compresslevel

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope.get("method") == "HEAD":
            await self.app(scope, receive, send)
            return

        accept_encoding = ""
        for k, v in scope.get("headers") or ():
            if k == b"accept-encoding":
                accept_encoding = v.decode("latin1").lower()
                break
        if "gzip" not in accept_encoding:
            await self.app(scope, receive, send)
            return

        started = False
        should_compress = False
        initial_message = None
        compressor = None

        async def send_wrapper(message):
            nonlocal started, should_compress, initial_message, compressor
            msg_type = message["type"]
            if msg_type == "http.response.start":
                status = message.get("status", 200)
                raw_headers = list(message.get("headers") or ())
                hdr_map = {k.decode("latin1").lower(): v.decode("latin1") for k, v in raw_headers}
                ctype = hdr_map.get("content-type", "").split(";")[0].strip().lower()
                cenc = hdr_map.get("content-encoding", "").strip()
                clen_raw = hdr_map.get("content-length")
                clen = int(clen_raw) if (clen_raw and clen_raw.isdigit()) else None

                if (
                    status == 200
                    and not cenc
                    and any(ctype.startswith(p) for p in _COMPRESSIBLE_CONTENT_TYPES)
                    and (clen is None or clen >= self.minimum_size)
                ):
                    should_compress = True
                    initial_message = message
                    return
                started = True
                await send(message)
                return

            if msg_type == "http.response.body":
                if not should_compress:
                    await send(message)
                    return

                body = message.get("body", b"")
                more_body = message.get("more_body", False)

                if not started:
                    started = True
                    raw_headers = list(initial_message.get("headers") or ())
                    # Single-chunk body smaller than minimum_size: send uncompressed as-is
                    if not more_body and len(body) < self.minimum_size:
                        await send(initial_message)
                        await send(message)
                        return

                    # Rewrite headers for gzip
                    new_headers = []
                    has_vary_ae = False
                    for k, v in raw_headers:
                        kl = k.lower()
                        if kl == b"content-length":
                            continue
                        if kl == b"vary":
                            v_str = v.decode("latin1")
                            if "accept-encoding" not in v_str.lower():
                                v = f"{v_str}, Accept-Encoding".encode("latin1")
                            has_vary_ae = True
                        new_headers.append((k, v))
                    if not has_vary_ae:
                        new_headers.append((b"vary", b"Accept-Encoding"))
                    new_headers.append((b"content-encoding", b"gzip"))

                    if not more_body:
                        comp = zlib.compressobj(self.compresslevel, zlib.DEFLATED, 16 + zlib.MAX_WBITS)
                        gz_body = comp.compress(body) + comp.flush()
                        new_headers.append((b"content-length", str(len(gz_body)).encode("latin1")))
                        await send({**initial_message, "headers": new_headers})
                        await send({"type": "http.response.body", "body": gz_body, "more_body": False})
                        return

                    compressor = zlib.compressobj(self.compresslevel, zlib.DEFLATED, 16 + zlib.MAX_WBITS)
                    gz_chunk = compressor.compress(body) if body else b""
                    await send({**initial_message, "headers": new_headers})
                    await send({"type": "http.response.body", "body": gz_chunk, "more_body": True})
                    return

                # Subsequent streaming chunks
                gz_chunk = compressor.compress(body) if body else b""
                if not more_body:
                    gz_chunk += compressor.flush()
                await send({"type": "http.response.body", "body": gz_chunk, "more_body": more_body})
                return

            await send(message)

        await self.app(scope, receive, send_wrapper)


_enable_api_docs = os.environ.get("PAPERDANA_DEBUG_MODE", "").strip() == "1"
app = FastAPI(
    title=__title__,
    description=__description__,
    version=__version__,
    lifespan=lifespan,
    openapi_url="/openapi.json" if _enable_api_docs else None,
    docs_url="/docs" if _enable_api_docs else None,
    redoc_url="/redoc" if _enable_api_docs else None,
)

# Compress HTML/CSS/JS/JSON >= 1KB (excludes binary PDF/WebP/ZIP and 206 Range responses)
app.add_middleware(SelectiveGZipMiddleware, minimum_size=1024)

# Cloudflare Tunnel & Local Reverse Proxy Awareness (trust loopback + PAPERDANA_TRUSTED_PROXIES + Docker bridge)
app.add_middleware(ProxyHeadersMiddleware, trusted_hosts=get_trusted_proxy_hosts())
_cors_origins = [o.strip() for o in os.environ.get("PAPERDANA_CORS_ORIGINS", "").split(",") if o.strip()]
_cors_origins_lower = frozenset(o.rstrip("/").lower() for o in _cors_origins)

_CSP_POLICY = (
    "default-src 'self'; "
    # FE-01 (261107): 인라인 부트스트랩 스크립트를 static/js/boot/ 로 옮겨 해시 목록이 필요 없다.
    # 인라인 <script> 를 다시 추가하면 브라우저가 차단한다(check_frontend.py 가 0건을 강제).
    "script-src 'self' 'wasm-unsafe-eval' https://static.cloudflareinsights.com; "
    "style-src 'self' 'unsafe-inline'; "
    "font-src 'self' data:; "
    "img-src 'self' data: blob:; "
    "connect-src 'self' https://*.cloudflareaccess.com; "
    "frame-src 'self'; "
    "worker-src 'self' blob:; "
    "frame-ancestors 'self'; "
    "object-src 'none'; "
    "base-uri 'self'; "
    "form-action 'self'"
)
_SECURITY_HEADER_PAIRS = (
    (b"x-frame-options", b"SAMEORIGIN"),
    (b"x-content-type-options", b"nosniff"),
    (b"referrer-policy", b"same-origin"),
    (b"content-security-policy", _CSP_POLICY.encode("latin1")),
)


def _apply_security_headers(response: Response) -> Response:
    """A-02 / L-04: 모든 HTTP 응답에 공통 보안 헤더 및 Strict CSP를 강제 부여한다.

    @app.exception_handler(Exception) 은 Starlette 의 ServerErrorMiddleware 에
    등록되어 모든 사용자 미들웨어 바깥에서 동작한다. 따라서 이 함수를
    PaperdanaGuardMiddleware 와 global_exception_handler() 양쪽에서 호출해야
    500 응답에도 헤더가 붙는다 (M-10 / A-02 해소).
    """
    response.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Referrer-Policy", "same-origin")
    response.headers.setdefault("Content-Security-Policy", _CSP_POLICY)
    return response

from backend.db.connection import (
    _bind_request_client_id,
    _set_last_modifying_client_id,
    _get_last_modifying_client_id,
)

def set_last_modifying_client_id(client_id: str):
    _set_last_modifying_client_id(client_id)

def get_last_modifying_client_id() -> str:
    return _get_last_modifying_client_id()

_SKIP_DEVICE_TOUCH_PATHS = frozenset({
    "/",
    "/index.html",
    "/mobile.html",
    "/favicon.ico",
    "/manifest.webmanifest",
    "/sw.js",
    "/api/version",
    "/api/system/ping",
    "/api/system/view-mode",
    "/api/auth/status",
    "/api/auth/login",
    "/api/auth/logout",
})


_MUTATION_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})
_STATIC_EXEMPT_GUARD_PATHS = frozenset({"/static", "/favicon.ico", "/manifest.webmanifest", "/sw.js"})
_PUBLIC_REMOTE_AUTH_PATHS = frozenset({
    "/", "/index.html", "/mobile.html", "/favicon.ico", "/manifest.webmanifest", "/sw.js",
    "/api/auth/login", "/api/auth/status", "/api/auth/verify", "/api/version", "/api/system/ping",
})
_ALLOWED_IN_RECOVERY_PATHS = frozenset({
    "/api/system/recovery/status",
    "/api/system/recovery/retry",
    "/api/system/recovery/restore",
    "/api/system/conflicts",
    "/api/system/conflicts/resolve",
    "/api/system/conflicts/clean-clones",
    "/api/auth/login",
    "/api/auth/status",
    "/api/auth/verify",
    "/api/libraries",
    "/api/version",
})
_ALLOWED_WHEN_RO_PATHS = frozenset({
    "/api/auth/login",
    "/api/auth/verify",
    "/api/auth/logout",
    "/api/libraries/force-takeover",
    "/api/libraries/switch",
    "/api/libraries/scan-path",
    "/api/libraries/browse-folder",
    "/api/scan",
    "/api/scan/smart-sync",
    "/api/citations/render",
    "/api/metadata/lookup",
    "/api/system/heartbeat",
    "/api/system/recovery/retry",
    "/api/system/recovery/restore",
    "/api/system/conflicts/resolve",
    "/api/system/conflicts/clean-clones",
})
_EXEMPT_ACTIVE_LIB_MUTATION_PATHS = frozenset({
    "/api/auth/login",
    "/api/auth/verify",
    "/api/auth/status",
    "/api/libraries/switch",
    "/api/libraries/setup",
    "/api/libraries/scan-path",
    "/api/libraries/browse-folder",
    "/api/libraries/force-takeover",
    "/api/libraries/recent",
    "/api/system/view-mode",
    "/api/system/heartbeat",
    "/api/system/update",
    "/api/system/restart",
    "/api/system/clipboard/read",
    "/api/system/clipboard/write",
    "/api/citations/render",
    "/api/metadata/lookup",
    "/api/doi/lookup",
})

_LIBRARY_SHARING_PATH_RE = re.compile(r"^/api/libraries/[^/]+/sharing$")
_PUBLIC_TRANSFER_PATH_RE = re.compile(
    r"^(?:/transfer/[A-Za-z0-9_-]{16,64}|/api/transfer/public/[A-Za-z0-9_-]{16,64}(?:/(?:info|zip|upload|files/\d+))?)$"
)


def _is_public_transfer_path(path: str) -> bool:
    return bool(_PUBLIC_TRANSFER_PATH_RE.match(path or ""))

# 브라우저가 커스텀 헤더(X-Paperdana-Library-Id)를 붙일 수 없는 읽기 전용 리소스 GET 경로에 한해 ?lib= 허용
_LIB_QUERY_ALLOWED_PATTERNS = (
    re.compile(r"^/api/papers/\d+/(?:thumbnail|view|download|bundle)$"),
    re.compile(r"^/api/papers/\d+/export/excel$"),
    re.compile(r"^/api/papers/\d+/attachments/\d+/(?:view|download)$"),
    re.compile(r"^/api/papers/\d+/attachment/(?:view|download)$"),
    re.compile(r"^/api/collections/\d+/attachments/\d+/(?:view|download)$"),
    re.compile(r"^/api/export/"),
)

_NO_SHARED_LIB_EXEMPT_PATHS = frozenset({
    "/",
    "/index.html",
    "/mobile.html",
    "/favicon.ico",
    "/manifest.webmanifest",
    "/sw.js",
    "/api/version",
    "/api/system/ping",
    "/api/system/view-mode",
    "/api/system/recovery/status",
    "/api/auth/status",
    "/api/auth/login",
    "/api/auth/logout",
    "/api/auth/verify",
    "/api/libraries",
    "/api/settings",
})


_LIBRARY_DATA_API_PREFIXES = (
    "/api/papers",
    "/api/collections",
    "/api/export",
    "/api/import",
    "/api/fulltext",
    "/api/upload",
    "/api/scan",
    "/api/stats",
    "/api/tools/",
)


def _is_active_db_schema_ready() -> bool:
    """직접 DB_PATH를 바인딩하는 단위 테스트(init_db 완료)와 미초기화 빈 DB를 구분한다."""
    try:
        from backend.db import connection as db_conn
        p = Path(db_conn.DB_PATH)
        return p.exists() and p.is_file() and p.stat().st_size > 0
    except Exception:
        return False


def _is_lib_query_allowed_path(path: str) -> bool:
    return any(p.match(path) for p in _LIB_QUERY_ALLOWED_PATTERNS)


def _resolve_and_bind_request_library(request: Request) -> Optional[Response]:
    """요청의 X-Paperdana-Library-Id 헤더 또는 읽기 전용 리소스 ?lib= 쿼리를 인가·바인딩한다."""
    req_path = request.url.path
    if (
        req_path.startswith("/static/")
        or req_path in _STATIC_EXEMPT_GUARD_PATHS
        or req_path in _PUBLIC_REMOTE_AUTH_PATHS
        or _is_public_transfer_path(req_path)
    ):
        return None
    if not is_library_setup_completed():
        if req_path.startswith(_LIBRARY_DATA_API_PREFIXES) and not _is_active_db_schema_ready():
            return _apply_security_headers(JSONResponse(
                status_code=503,
                content={
                    "detail": "서재 초기 설정이 아직 완료되지 않았습니다. 먼저 서재를 생성하거나 연결해 주세요.",
                    "error_code": "LIBRARY_NOT_INITIALIZED",
                    "setup_required": True,
                },
            ))
        return None

    from backend.library_runtime import (
        runtime_manager,
        bind_request_runtime,
        get_accessible_library_ids,
    )
    from backend.config import get_default_library_id, live_snapshot

    method = request.method.upper()
    hdr_lib_id = unquote(request.headers.get("x-paperdana-library-id", "").strip())
    req_lib_id = hdr_lib_id
    if not req_lib_id and method == "GET" and _is_lib_query_allowed_path(req_path):
        req_lib_id = unquote((request.query_params.get("lib") or "").strip())

    client_id = (
        request.headers.get("x-paperdana-client-id")
        or request.headers.get("x-paperdana-device-id")
        or ""
    ).strip()

    accessible_ids, registered_map = get_accessible_library_ids(request)
    accessible_set = set(accessible_ids)
    default_id = get_default_library_id()
    role = getattr(getattr(request, "state", None), "auth_role", None)
    is_local_or_admin = is_local_same_pc(request) or role in ("local", "admin")

    # 호스트 설정/전환 라우트는 요청 서재가 비허용이어도 관리자 권한이면 통과 (엔트포인트 가드가 보호)
    is_host_scoped = (
        req_path in _EXEMPT_ACTIVE_LIB_MUTATION_PATHS
        or bool(_LIBRARY_SHARING_PATH_RE.match(req_path))
        or req_path.startswith("/api/auth/")
    )

    if req_lib_id:
        if req_lib_id in accessible_set:
            rt = runtime_manager.get_or_mount_by_id(req_lib_id, client_id=client_id)
            if rt is not None:
                bind_request_runtime(rt, client_id=client_id)
                return None
        elif req_lib_id in registered_map:
            # 등록된 서재지만 원격 비관리자에게 비공유(OFF)
            if not is_host_scoped and req_path not in _NO_SHARED_LIB_EXEMPT_PATHS:
                return _apply_security_headers(JSONResponse(
                    status_code=403,
                    content={
                        "detail": "원격 공유가 허용되지 않은 서재입니다.",
                        "error_code": "LIBRARY_ACCESS_DENIED",
                        "library_id": req_lib_id,
                    },
                ))
        else:
            # 미등록/삭제된 서재 ID
            if not is_host_scoped and req_path not in _NO_SHARED_LIB_EXEMPT_PATHS:
                if method in _MUTATION_METHODS:
                    # 기존 409 LIBRARY_MISMATCH 계약 위임
                    return None
                return _apply_security_headers(JSONResponse(
                    status_code=404,
                    content={
                        "detail": "지정된 서재를 찾을 수 없습니다.",
                        "error_code": "LIBRARY_NOT_FOUND",
                        "library_id": req_lib_id,
                    },
                ))

    # 미지정 또는 복구 가능 진입(/api/libraries 등) 자동 폴백
    if is_local_or_admin:
        snap = live_snapshot()
        rt = runtime_manager.get_or_create_for_snapshot(snap, library_id=default_id or snap.library_id, client_id=client_id)
        bind_request_runtime(rt, client_id=client_id)
        return None

    if not accessible_ids:
        request.state.no_shared_library = True
        if req_path in _NO_SHARED_LIB_EXEMPT_PATHS or not req_path.startswith("/api/"):
            return None
        return _apply_security_headers(JSONResponse(
            status_code=403,
            content={
                "detail": "현재 원격으로 공유된 서재가 없습니다.",
                "error_code": "NO_SHARED_LIBRARY",
            },
        ))

    fallback_id = default_id if default_id in accessible_set else accessible_ids[0]
    rt = runtime_manager.get_or_mount_by_id(fallback_id, client_id=client_id)
    if rt is not None:
        bind_request_runtime(rt, client_id=client_id)
    return None


def _check_device_revocation_and_touch(request: Request) -> Optional[Response]:
    """/api/* 요청의 기기·세션 폐기 검증 및 기기 활성 시각 갱신."""
    req_path = request.url.path
    if not req_path.startswith("/api/"):
        return None
    device_id = request.headers.get("x-paperdana-device-id")
    cookie_token = request.cookies.get("pd_session", "")
    auth_header = request.headers.get("authorization", "")
    bearer = extract_bearer_token(auth_header)
    custom_hdr = (request.headers.get("x-paperdana-token") or "").strip()
    try:
        from backend.services.device_registry import is_device_revoked, is_session_revoked, touch_device
        revoked = (
            (bool(device_id) and is_device_revoked(device_id))
            or (bool(cookie_token) and is_session_revoked(cookie_token))
            or (bool(bearer) and is_session_revoked(bearer))
            or (bool(custom_hdr) and is_session_revoked(custom_hdr))
        )
        if revoked:
            is_auth_route = req_path.startswith("/api/auth/") or req_path == "/api/version"
            if not is_auth_route:
                resp = JSONResponse(
                    status_code=401,
                    content={
                        "detail": "세션이 해제되었습니다. 다른 기기에서 이 기기의 연결을 해제했습니다.",
                        "error_code": "SESSION_REVOKED"
                    }
                )
                resp.delete_cookie(key="pd_session", path="/")
                return _apply_security_headers(resp)
        if device_id and req_path not in _SKIP_DEVICE_TOUCH_PATHS:
            touch_device(request, device_id)
    except Exception as e:
        logger.debug("Security header device/session check skipped: %s", e)
    return None


@app.exception_handler(Exception)

async def global_exception_handler(request: Request, exc: Exception):
    """
    내부 예외 발생 시 시스템 경로 및 스택 트레이스 노출을 차단합니다 (SEC-13).
    - 본체 PC 로컬 접속: 개발 및 진단을 위해 상세 에러 내용 제공
    - 원격/외부 접속: 안전한 표준 에러 메시지로 마스킹 (상세 내용은 서버 로그에 기록)
    """
    logging.getLogger("paperdana").error(
        f"Unhandled server error on {request.method} {request.url.path}: {exc}",
        exc_info=(type(exc), exc, exc.__traceback__),
    )
    if isinstance(exc, HTTPException):
        return _apply_security_headers(JSONResponse(status_code=exc.status_code, content={"detail": exc.detail}))
    if is_local_same_pc(request):
        return _apply_security_headers(JSONResponse(
            status_code=500,
            content={
                "detail": f"내부 서버 오류: {str(exc)}",
                "type": type(exc).__name__,
            }
        ))
    return _apply_security_headers(JSONResponse(
        status_code=500,
        content={
            "detail": "서버 내부 처리 중 오류가 발생했습니다. 서버 관리자 또는 콘솔 로그를 확인해 주세요."
        }
    ))

# Re-export for backwards compatibility with tests
from backend.routers.system import set_view_mode

logger = logging.getLogger("paperdana.main")


def _check_recovery_mode(request: Request) -> Optional[Response]:
    """DB 손상 또는 클라우드 동기화 미완료로 복구 모드 진입 시 관리 및 복구 API 외의 접근을 차단합니다 (P1-5)."""
    if is_system_in_recovery_mode() and request.url.path.startswith("/api/"):
        if request.url.path not in _ALLOWED_IN_RECOVERY_PATHS:
            state = dict(get_system_recovery_state() or {})
            if not is_local_same_pc(request):
                state["db_path"] = ""
            return _apply_security_headers(JSONResponse(
                status_code=503,
                content={
                    "error_code": "DB_CORRUPTED",
                    "detail": f"데이터베이스 손상 또는 클라우드 동기화 미완료가 감지되어 복구 모드로 전환되었습니다. 복구 메뉴에서 최신 백업으로 복원하거나 동기화 완료를 기다려 주세요. (오류: {state.get('error', '')})",
                    "recovery_mode": True,
                    "recovery_state": state
                }
            ))
    return None


def _check_read_only(request: Request) -> Optional[Response]:
    """서재가 다른 PC에 의해 점유되어 읽기 전용 모드일 때 모든 변경(POST/PUT/PATCH/DELETE) 요청을 차단합니다."""
    if is_library_read_only() and request.method in _MUTATION_METHODS:
        if request.url.path not in _ALLOWED_WHEN_RO_PATHS and not _LIBRARY_SHARING_PATH_RE.match(request.url.path):
            lock_info = read_library_lock() or {}
            other_host = lock_info.get("hostname", "다른 컴퓨터")
            is_local = is_local_same_pc(request)
            safe_owner = dict(lock_info) if is_local else {"hostname": other_host}
            return _apply_security_headers(JSONResponse(
                status_code=423,
                content={
                    "detail": f"현재 서재는 '{other_host}'에서 사용 중입니다. 동시 쓰기 충돌을 막기 위해 읽기 전용으로 열려 있습니다. (설정에서 권한을 가져올 수 있습니다)",
                    "read_only": True,
                    "locked_by": other_host,
                    "owner": safe_owner
                }
            ))
    return None


def _check_active_library_mutation(request: Request) -> Optional[Response]:
    """변경 요청의 X-Paperdana-Library-Id / Path 일치 검증 (불일치 시 409 반환)."""
    req_path = request.url.path
    if req_path.startswith("/static/") or req_path in _STATIC_EXEMPT_GUARD_PATHS or _is_public_transfer_path(req_path):
        return None
    if request.method in _MUTATION_METHODS and req_path not in _EXEMPT_ACTIVE_LIB_MUTATION_PATHS and not _LIBRARY_SHARING_PATH_RE.match(req_path):
        client_lib_id = unquote(request.headers.get("x-paperdana-library-id", "").strip())
        raw_lib_path = request.headers.get("x-paperdana-library-path", "").strip()
        client_lib_path = unquote(raw_lib_path) if raw_lib_path else ""
        current_id = get_or_create_library_id()
        current_path = str(LIBRARY_ROOT.resolve())
        current_name = get_active_library_name()
        mismatched = False

        # Guard 1: Library ID mismatch check
        if client_lib_id and client_lib_id != current_id:
            mismatched = True

        # Guard 2: Physical path mismatch check (independent double-lock)
        if client_lib_path:
            try:
                if Path(client_lib_path).resolve() != LIBRARY_ROOT.resolve():
                    mismatched = True
            except Exception:
                mismatched = True
        if mismatched:
            is_local = is_local_same_pc(request)
            client_lib_name = get_library_name_by_id(client_lib_id) or ""
            return _apply_security_headers(JSONResponse(
                status_code=409,
                content={
                    "detail": f"서재 불일치 감지: 다른 기기 또는 창에서 서재가 '{current_name}'(으)로 전환되어 저장을 차단했습니다.",
                    "error_code": "LIBRARY_MISMATCH",
                    "client_library_id": client_lib_id,
                    "client_library_name": client_lib_name,
                    "client_library_path": client_lib_path if is_local else "",
                    "current_library_id": current_id,
                    "current_library_path": current_path if is_local else "",
                    "current_library_name": current_name
                }
            ))
    return None


async def enforce_active_library_guard(request: Request, call_next):
    """
    서재 불일치 감지 및 교차 오염 방지 가드 (Cross-Vault Collision Guard).
    단위 테스트 직접 호출 하위 호환을 위해 독립 함수 시그니처를 유지하며,
    실제 런타임에서는 PaperdanaGuardMiddleware가 동일 로직을 순수 ASGI로 실행한다.
    """
    req_path = request.url.path
    if req_path.startswith("/static/") or req_path in _STATIC_EXEMPT_GUARD_PATHS:
        return await call_next(request)
    blocked = _check_active_library_mutation(request)
    if blocked is not None:
        return blocked
    response = await call_next(request)

    if response.status_code < 400 and not (request.method == "GET" and req_path.endswith("/thumbnail")):
        try:
            response.headers["X-Paperdana-Active-Library-Id"] = get_or_create_library_id()
            if is_local_same_pc(request):
                response.headers["X-Paperdana-Active-Library-Path"] = quote(str(LIBRARY_ROOT.resolve()))
            response.headers["X-Paperdana-Active-Library-Name"] = quote(get_active_library_name())
        except Exception as e:
            logger.debug("Active library header attach skipped: %s", e)
    return response


def _check_same_origin(request: Request) -> Optional[Response]:
    """브라우저 교차 출처(Cross-Origin) 및 샌드박스(Origin: null) 상태에서 발생하는 변경 요청(CSRF/Drive-by 공격)을 차단합니다."""
    if request.method not in _MUTATION_METHODS:
        return None
    raw_peer = getattr(getattr(request, "state", None), "raw_peer_ip", None)
    client_ip = (raw_peer if raw_peer is not None else (request.client.host if request.client else "")).strip()
    is_trusted_proxy = is_trusted_proxy_peer(client_ip)
    raw_fwd_host = request.headers.get("x-forwarded-host")
    req_host = (raw_fwd_host if (raw_fwd_host and is_trusted_proxy) else request.headers.get("host") or "").split(",")[0].strip().lower()
    origin = request.headers.get("origin")
    if origin is not None:
        clean_origin = origin.strip()
        if not clean_origin or clean_origin.lower() == "null":
            return _apply_security_headers(JSONResponse(
                status_code=403,
                content={"detail": "교차 출처(Origin: null) 변경 요청이 보안 정책에 의해 차단되었습니다."}
            ))
        parsed_origin = urlparse(clean_origin)
        origin_host = (parsed_origin.netloc or "").lower()
        if not origin_host:
            return _apply_security_headers(JSONResponse(
                status_code=403,
                content={"detail": "교차 출처(잘못된 Origin 형식) 변경 요청이 보안 정책에 의해 차단되었습니다."}
            ))
        if req_host and origin_host != req_host:
            if clean_origin.rstrip("/").lower() not in _cors_origins_lower:
                return _apply_security_headers(JSONResponse(
                    status_code=403,
                    content={"detail": "교차 출처(Cross-Origin) 변경 요청이 보안 정책에 의해 차단되었습니다."}
                ))
    else:
        sec_fetch_site = request.headers.get("sec-fetch-site", "").strip().lower()
        if sec_fetch_site == "cross-site":
            return _apply_security_headers(JSONResponse(
                status_code=403,
                content={"detail": "교차 출처(Sec-Fetch-Site: cross-site) 변경 요청이 보안 정책에 의해 차단되었습니다."}
            ))
        referer = request.headers.get("referer")
        if referer is not None and referer.strip():
            ref_host = (urlparse(referer.strip()).netloc or "").lower()
            if not ref_host or (req_host and ref_host != req_host):
                return _apply_security_headers(JSONResponse(
                    status_code=403,
                    content={"detail": "교차 출처(Referer mismatch) 변경 요청이 보안 정책에 의해 차단되었습니다."}
                ))
    return None


def _bind_request_auth_state(request: Request, role: str, key_id: str = "", key_label: str = "") -> None:
    try:
        request.state.auth_role = role
        request.state.auth_key_id = key_id
        request.state.auth_key_label = key_label
    except Exception as exc:
        logger.debug("auth_role state bind skipped: %s", exc)


def _resolve_elevated_identity(
    request: Request,
    cfg_token: Optional[str],
    device_id: str,
    require_did_on_cookie: bool,
) -> Optional[Tuple[str, str, str]]:
    """쿠키 또는 헤더 토큰에서 인증된 (role, key_id, key_label) 을 추출한다 (실패 카운트 없음)."""
    from backend.services.device_registry import get_session_info
    from backend.server_config import match_access_key

    auth_header = request.headers.get("authorization", "")
    bearer = extract_bearer_token(auth_header)
    custom_hdr = (request.headers.get("x-paperdana-token") or "").strip()
    cookie_token = (request.cookies.get("pd_session") or "").strip()

    direct_candidates = [t for t in (bearer, custom_hdr) if t and t != "****"]

    # 1) 헤더에 관리자 토큰/세션이 명시된 경우 최우선 승격(adminFetch 등)
    for t in direct_candidates:
        sess = get_session_info(t, device_id, require_device_binding=True)
        if sess is not None and sess.get("role") == "admin":
            return ("admin", str(sess.get("key_id") or "__admin__"), str(sess.get("key_label") or "관리자"))
        if cfg_token and _verify_token_constant_time(t, cfg_token):
            return ("admin", "__admin__", "관리자")

    # 2) pd_session 쿠키
    if cookie_token and cookie_token != "****":
        sess = get_session_info(cookie_token, device_id, require_device_binding=require_did_on_cookie)
        if sess is not None:
            return (str(sess.get("role") or "admin"), str(sess.get("key_id") or ""), str(sess.get("key_label") or ""))

    # 3) 헤더의 비관리자 세션 또는 모델 3 접속 키
    for t in direct_candidates:
        sess = get_session_info(t, device_id, require_device_binding=True)
        if sess is not None:
            return (str(sess.get("role") or "viewer"), str(sess.get("key_id") or ""), str(sess.get("key_label") or ""))
        mk = match_access_key(t)
        if mk is not None:
            return (str(mk.get("role") or "viewer"), str(mk.get("id") or ""), str(mk.get("label") or ""))

    return None


def _check_remote_auth(request: Request) -> Optional[Response]:
    """
    원격 접속(Tunnel/LAN) 클라이언트에 대해 설정된 Access Token / 접속 키 인증을 요구합니다 (AUD-04 / P0-1).
    - 로컬 본체 접속은 0-friction 유지 (role='local', SEC-01)
    - 미인증 외부 요청은 서재 가드 진입 전 401 차단하여 내부 정보 누출 방지
    """
    if is_local_same_pc(request):
        _bind_request_auth_state(request, "local")
        return None

    path = request.url.path
    is_browser_resource_get = (
        request.method in ("GET", "HEAD")
        and (
            not path.startswith("/api/")
            or path == "/api/system/view-mode"
            or any(pat.match(path) for pat in _LIB_QUERY_ALLOWED_PATTERNS)
        )
    )
    require_did_on_cookie = (request.method in _MUTATION_METHODS) or (
        path.startswith("/api/") and not is_browser_resource_get
    )
    device_id = (request.headers.get("x-paperdana-device-id") or "").strip()

    if is_remote_no_auth_enabled():
        from backend.server_config import is_remote_archive_mode_enabled
        cfg_token = get_configured_access_token()
        elevated = _resolve_elevated_identity(request, cfg_token, device_id, require_did_on_cookie)
        if elevated is not None:
            _bind_request_auth_state(request, *elevated)
        else:
            default_role = "viewer" if is_remote_archive_mode_enabled() else "personal_no_auth"
            _bind_request_auth_state(request, default_role)
        return None

    if path.startswith("/static/") or path in _PUBLIC_REMOTE_AUTH_PATHS or _is_public_transfer_path(path):
        return None

    if is_server_config_io_locked():
        return _apply_security_headers(JSONResponse(
            status_code=503,
            content={
                "detail": "서버 보안 설정 파일(server_config.json) 읽기 오류로 원격 접근을 차단했습니다.",
                "error_code": "CONFIG_IO_ERROR",
                "auth_required": False,
                "remote_locked": True,
            }
        ))

    cfg_token = get_configured_access_token()
    if not cfg_token:
        return _apply_security_headers(JSONResponse(
            status_code=401,
            content={
                "detail": REMOTE_LOCKED_DETAIL,
                "error_code": "REMOTE_LOCKED",
                "auth_required": False,
                "remote_locked": True,
            }
        ))

    auth_header = request.headers.get("authorization", "")
    bearer = extract_bearer_token(auth_header)
    custom_hdr = (request.headers.get("x-paperdana-token") or "").strip()
    cookie_token = request.cookies.get("pd_session", "")

    from backend.services.device_registry import is_device_revoked, is_session_revoked, get_session_info
    from backend.server_config import match_access_key
    if (
        (device_id and is_device_revoked(device_id))
        or (cookie_token and is_session_revoked(cookie_token))
        or (bearer and is_session_revoked(bearer))
        or (custom_hdr and is_session_revoked(custom_hdr))
    ):
        resp = JSONResponse(
            status_code=401,
            content={
                "detail": "세션이 해제되었습니다. 다른 기기에서 이 기기의 연결을 해제했습니다.",
                "error_code": "SESSION_REVOKED",
                "auth_required": True,
            }
        )
        resp.delete_cookie(key="pd_session", path="/")
        return _apply_security_headers(resp)

    client_ip = _get_client_ip(request)
    try:
        _check_login_rate_limit(client_ip)
    except HTTPException as rl_exc:
        return _apply_security_headers(JSONResponse(
            status_code=rl_exc.status_code,
            content={"detail": rl_exc.detail, "auth_required": True}
        ))

    direct_candidates = [t for t in (bearer, custom_hdr) if t and t != "****"]

    # 1) 직접 전달된 관리자 토큰/세션 우선 확인 (편집자·열람자 쿠키 보유 중 adminFetch 승격 지원)
    for t in direct_candidates:
        sess = get_session_info(t, device_id, require_device_binding=True)
        if sess is not None and sess.get("role") == "admin":
            _bind_request_auth_state(request, "admin", str(sess.get("key_id") or "__admin__"), str(sess.get("key_label") or "관리자"))
            return None
        if _verify_token_constant_time(t, cfg_token):
            _bind_request_auth_state(request, "admin", "__admin__", "관리자")
            return None

    # 2) pd_session 쿠키 확인
    if cookie_token and cookie_token != "****":
        sess = get_session_info(cookie_token, device_id, require_device_binding=require_did_on_cookie)
        if sess is not None:
            _bind_request_auth_state(
                request,
                str(sess.get("role") or "admin"),
                str(sess.get("key_id") or ""),
                str(sess.get("key_label") or ""),
            )
            return None

    # 3) 직접 전달된 비관리자 세션 또는 모델 3 접속 키 확인
    for t in direct_candidates:
        sess = get_session_info(t, device_id, require_device_binding=True)
        if sess is not None:
            _bind_request_auth_state(
                request,
                str(sess.get("role") or "viewer"),
                str(sess.get("key_id") or ""),
                str(sess.get("key_label") or ""),
            )
            return None
        mk = match_access_key(t)
        if mk is not None:
            _bind_request_auth_state(
                request,
                str(mk.get("role") or "viewer"),
                str(mk.get("id") or ""),
                str(mk.get("label") or ""),
            )
            return None

    if direct_candidates:
        _record_login_failure(client_ip)

    resp = JSONResponse(
        status_code=401,
        content={"detail": "원격 접근 인증이 필요합니다.", "auth_required": True}
    )
    if cookie_token:
        resp.delete_cookie(key="pd_session", path="/")
    return _apply_security_headers(resp)


def _check_role_capabilities(request: Request) -> Optional[Response]:
    """원격 역할(viewer/editor/personal_no_auth)의 Capability 기반 인가 검사 (P0-1)."""
    state_obj = getattr(request, "state", None)
    role = getattr(state_obj, "auth_role", None) if state_obj is not None else None
    if not role or role in ("local", "admin"):
        return None

    from backend.services.permissions import resolve_route_capability, has_capability, _EXACT_ROUTE_CAPS, _REGEX_ROUTE_CAPS
    from backend.server_config import get_role_permissions

    method = request.method.upper()
    path = request.url.path
    required_cap = resolve_route_capability(method, path)
    if required_cap is None or required_cap == "public":
        return None

    if has_capability(role, required_cap, get_role_permissions()):
        return None

    # 기존 1인 무암호 모드(personal_no_auth)가 선언된 system_admin 라우트에 접근할 때는
    # 기존 D-8 계약(verify_system_admin 의 정확한 403 문구: '잠겨'/'관리자 인증이 필요합니다.')을 100% 유지한다.
    # 단, 미등록 변경 라우트(default-deny)는 여기서 즉시 차단한다.
    if role == "personal_no_auth" and required_cap == "system_admin":
        is_declared = (method, path) in _EXACT_ROUTE_CAPS or any(
            pat.match(path) for _, pat, _ in _REGEX_ROUTE_CAPS.get(method, ())
        )
        if is_declared:
            return None

    if role == "viewer":
        return _apply_security_headers(JSONResponse(
            status_code=403,
            content={
                "detail": "열람자 권한에서는 이 작업을 수행할 수 없습니다.",
                "error_code": "VIEWER_READ_ONLY",
                "role": role,
                "required_capability": required_cap,
            },
        ))

    return _apply_security_headers(JSONResponse(
        status_code=403,
        content={
            "detail": "현재 권한에서는 이 작업을 수행할 수 없습니다.",
            "error_code": "PERMISSION_DENIED",
            "role": role,
            "required_capability": required_cap,
        },
    ))


def _build_host_not_allowed_response(host_header: str, method: str, path: str) -> Response:
    import html as _html
    safe_host = _html.escape(host_header[:255])
    logger.warning(f"[HostGuard] 허용되지 않은 Host 헤더 요청 차단: {host_header[:255]!r} {method} {path}")
    message = (
        f"허용되지 않은 접속 주소입니다: {host_header[:255]}. "
        "Cloudflare 터널·Tailscale 등 도메인으로 접속하려면 서버 본체 PC의 설정 > 원격 접속 > "
        "'허용 도메인'에 이 주소를 등록해주세요."
    )
    if path.startswith("/api/"):
        return _apply_security_headers(JSONResponse(
            status_code=421,
            content={"detail": message, "error_code": "HOST_NOT_ALLOWED", "host": host_header[:255]}
        ))
    page = (
        "<!doctype html><html lang=\"ko\"><head><meta charset=\"utf-8\"><title>Paperdana</title></head>"
        "<body style=\"font-family:sans-serif;max-width:640px;margin:48px auto;padding:0 16px;line-height:1.6\">"
        "<h1 style=\"font-size:1.2rem\">허용되지 않은 접속 주소</h1>"
        f"<p><code>{safe_host}</code> 주소는 이 Paperdana 서버의 허용 목록에 없습니다.</p>"
        "<p>Cloudflare 터널·Tailscale 등 도메인으로 접속하려면 <b>서버 본체 PC</b>에서 "
        "설정 &gt; 원격 접속 &gt; <b>허용 도메인</b>에 이 주소를 등록해주세요.</p>"
        "</body></html>"
    )
    return _apply_security_headers(HTMLResponse(content=page, status_code=421))

# Mount Domain Routers
app.include_router(system_router)
app.include_router(recovery_router)
app.include_router(libraries_router)
app.include_router(collections_router)
app.include_router(exports_router)
app.include_router(imports_router)
app.include_router(papers_router)
app.include_router(fulltext_router)
# v0.10.33: 추가 기능의 라우터는 본체가 직접 import 하지 않는다 — 등록부가 각 명세의 "backend.router" 를 읽어 붙인다
from backend.addons.registry import mount_routers as _mount_addon_routers  # noqa: E402
_mount_addon_routers(app)
app.include_router(addons_router)
app.include_router(account_router)
app.include_router(volleyball_router)
app.include_router(transfer_router)

# Static & Web Viewer Endpoints

@app.get("/manifest.webmanifest")
async def serve_pwa_manifest():
    manifest_file = STATIC_DIR / "manifest.webmanifest"
    if not manifest_file.exists():
        raise HTTPException(status_code=404, detail="Manifest not found")
    return FileResponse(
        path=str(manifest_file),
        media_type="application/manifest+json",
        headers={"Cache-Control": "no-cache, must-revalidate"}
    )

@app.get("/favicon.ico")
async def serve_favicon_ico():
    ico_file = STATIC_DIR / "favicon.ico"
    if not ico_file.exists():
        raise HTTPException(status_code=404, detail="Favicon not found")
    return FileResponse(
        path=str(ico_file),
        media_type="image/x-icon",
        headers={"Cache-Control": "no-cache, must-revalidate"}
    )

@app.get("/sw.js")
async def serve_pwa_service_worker():
    sw_file = STATIC_DIR / "sw.js"
    if not sw_file.exists():
        raise HTTPException(status_code=404, detail="Service Worker not found")
    return FileResponse(
        path=str(sw_file),
        media_type="application/javascript",
        headers={
            "Cache-Control": "no-cache, no-store, must-revalidate",
            "Service-Worker-Allowed": "/"
        }
    )

@app.get("/static/index.html")

async def redirect_static_index():
    return RedirectResponse(url="/", status_code=307)

@app.get("/static/mobile.html")

async def redirect_static_mobile():
    return RedirectResponse(url="/", status_code=307)

# PDF.js 뷰어 테마 주입 (PLAN-261019-PDFJS-DESIGN-INTEGRATION §0-2 / §0-3)

# 허용 테마 화이트리스트. 값은 <html data-pdf-theme="..."> 속성에 직접 삽입되므로

# 반드시 집합 비교로 검증한다 (정규식·이스케이프 의존 금지).
PDFJS_ALLOWED_THEMES = frozenset({"light", "dark"})
PDFJS_DEFAULT_THEME = "light"
PDFJS_ALLOWED_STYLES = frozenset({"solarized", "clean", "obsidian", "dana", "latte"})
PDFJS_DEFAULT_STYLE = "latte"

# 2-9: 임베드 컨텍스트 화이트리스트.

# mobile 이면 mobile.html 이 자체 상단바(48px)를 이미 그리므로

# PDF.js 툴바를 숨겨 이중 바를 없앤다 (Step 0-C 결정).
PDFJS_ALLOWED_EMBEDS = frozenset({"mobile"})
_STATIC_REV_CACHE_LOCK = threading.Lock()
_STATIC_REV_CACHE_MAX = 512
_STATIC_REV_CACHE: Dict[str, Any] = {}

def _static_revision(rel_path: str) -> str:
    """정적 파일 내용 해시 앞 8자 — 버전 범프 없이도 CDN 캐시를 우회한다.
    (mtime_ns, size) 기반 인메모리 캐시로 매 요청 디스크 전체 읽기(I/O)를 방지한다 (CSS-10).
    """
    try:
        target = STATIC_DIR / rel_path
        st = target.stat()
        cache_key = str(target)
        with _STATIC_REV_CACHE_LOCK:
            cached = _STATIC_REV_CACHE.get(cache_key)
        if cached and cached[0] == st.st_mtime_ns and cached[1] == st.st_size:
            return cached[2]
        digest = hashlib.sha256(target.read_bytes()).hexdigest()[:8]
        with _STATIC_REV_CACHE_LOCK:
            if len(_STATIC_REV_CACHE) >= _STATIC_REV_CACHE_MAX:
                _STATIC_REV_CACHE.clear()
            _STATIC_REV_CACHE[cache_key] = (st.st_mtime_ns, st.st_size, digest)
        return digest
    except OSError:
        return "0"

def _inject_static_asset_hashes(html: str) -> str:
    """HTML 내 /static/css/... 및 /static/js/... 링크에 버전·빌드·내용 해시(&h=)를 주입한다."""
    def _css_repl(m: re.Match) -> str:
        full_url = m.group(1)
        rel = full_url[len("/static/"):]
        rev = _static_revision(rel)
        return f'href="{full_url}?v={__version__}&b={__build__}&h={rev}"'

    def _js_repl(m: re.Match) -> str:
        full_url = m.group(1)
        rel = full_url[len("/static/"):]
        rev = _static_revision(rel)
        return f'src="{full_url}?v={__version__}&b={__build__}&h={rev}"'
    html = re.sub(r'href="(/static/css/[A-Za-z0-9_.-]+\.css)(?:\?[^"]*)?"', _css_repl, html)
    html = re.sub(r'src="(/static/js/[A-Za-z0-9_/.-]+\.js)(?:\?[^"]*)?"', _js_repl, html)
    return html

def _resolve_pdfjs_theme(raw_theme: Optional[str]) -> str:
    """쿼리 파라미터를 화이트리스트로 검증해 안전한 테마 식별자를 반환한다."""
    if raw_theme and raw_theme in PDFJS_ALLOWED_THEMES:
        return raw_theme
    return PDFJS_DEFAULT_THEME

def _resolve_pdfjs_style(raw_style: Optional[str]) -> str:
    """쿼리 파라미터를 화이트리스트로 검증해 안전한 서브 테마 스타일 식별자를 반환한다."""
    if raw_style and raw_style in PDFJS_ALLOWED_STYLES:
        return raw_style
    return PDFJS_DEFAULT_STYLE

def _resolve_pdfjs_embed(raw_embed: Optional[str]) -> Optional[str]:
    """임베드 컨텍스트를 화이트리스트로 검증한다. 미지정·불일치는 None."""
    if raw_embed and raw_embed in PDFJS_ALLOWED_EMBEDS:
        return raw_embed
    return None

_PDFJS_VIEWER_HTML_CACHE: Dict[Tuple[Any, ...], str] = {}
_PDFJS_VIEWER_HTML_CACHE_LOCK = threading.Lock()


def _peek_pdfjs_viewer_html(cache_key: Tuple[Any, ...]) -> Optional[str]:
    with _PDFJS_VIEWER_HTML_CACHE_LOCK:
        return _PDFJS_VIEWER_HTML_CACHE.get(cache_key)


def _store_pdfjs_viewer_html(cache_key: Tuple[Any, ...], rendered_html: str) -> None:
    with _PDFJS_VIEWER_HTML_CACHE_LOCK:
        if len(_PDFJS_VIEWER_HTML_CACHE) >= 32:
            _PDFJS_VIEWER_HTML_CACHE.clear()
        _PDFJS_VIEWER_HTML_CACHE[cache_key] = rendered_html


@app.get("/static/lib/pdfjs/web/viewer.html")
async def serve_pdfjs_viewer(request: Request):
    viewer_file = STATIC_DIR / "lib" / "pdfjs" / "web" / "viewer.html"
    try:
        v_stat = viewer_file.stat()
    except OSError:
        raise HTTPException(status_code=404, detail="PDF.js viewer not found")

    theme = _resolve_pdfjs_theme(request.query_params.get("paperdana_theme"))
    style = _resolve_pdfjs_style(request.query_params.get("paperdana_style"))
    embed = _resolve_pdfjs_embed(request.query_params.get("paperdana_embed"))
    readonly_pdf = request.query_params.get("paperdana_readonly") == "1"

    # 모든 주요 자산에 내용 해시(&h=)를 주입해 브라우저 immutable 캐시와 업데이트 즉시 갱신을 양립시킨다.
    bridge_rev = _static_revision("lib/pdfjs/web/paperdana_bridge.js")
    viewer_css_rev = _static_revision("lib/pdfjs/web/viewer.css")
    pdf_mjs_rev = _static_revision("lib/pdfjs/build/pdf.mjs")
    viewer_mjs_rev = _static_revision("lib/pdfjs/web/viewer.mjs")
    worker_mjs_rev = _static_revision("lib/pdfjs/build/pdf.worker.mjs")
    theme_rev = _static_revision("css/vendor/pdfjs_theme.css")

    cache_key = (
        theme, style, embed, readonly_pdf,
        v_stat.st_mtime_ns, v_stat.st_size,
        bridge_rev, viewer_css_rev, pdf_mjs_rev, viewer_mjs_rev, worker_mjs_rev, theme_rev,
        __version__, __build__,
    )
    cached_html = _peek_pdfjs_viewer_html(cache_key)
    if cached_html is not None:
        return HTMLResponse(
            content=cached_html,
            headers={
                "Cache-Control": "no-cache, no-store, must-revalidate",
                "Pragma": "no-cache",
                "Expires": "0"
            }
        )

    html_content = viewer_file.read_text(encoding="utf-8")

    pdf_mjs_url = f"../build/pdf.mjs?v={__version__}&b={__build__}&h={pdf_mjs_rev}"
    viewer_mjs_url = f"viewer.mjs?v={__version__}&b={__build__}&h={viewer_mjs_rev}"
    worker_mjs_url = f"../build/pdf.worker.mjs?v={__version__}&b={__build__}&h={worker_mjs_rev}"
    viewer_css_url = f"viewer.css?v={__version__}&b={__build__}&h={viewer_css_rev}"
    bridge_url = f"paperdana_bridge.js?v={__version__}&b={__build__}&h={bridge_rev}"

    # 브리지·PDF.js 핵심 스크립트에 내용 해시(&h=) 주입 (업스트림 viewer.html 무수정 원칙 유지)
    rendered_html = re.sub(
        r'src="paperdana_bridge\.js(?:\?[^"]*)?"',
        f'src="{bridge_url}"',
        html_content
    )
    rendered_html = re.sub(
        r'src="\.\./build/pdf\.mjs(?:\?[^"]*)?"',
        f'src="{pdf_mjs_url}"',
        rendered_html
    )
    rendered_html = re.sub(
        r'src="viewer\.mjs(?:\?[^"]*)?"',
        f'src="{viewer_mjs_url}"',
        rendered_html
    )

    # 0-3: 테마 + 해시된 워커 URL 을 서버에서 결정해 <html> 에 주입한다.
    # 브리지가 테마를 붙이면 type="module" 지연 때문에 첫 페인트가 깜빡인다(FOUC).
    rendered_html = re.sub(
        r"<html(?![^>]*\bdata-pdf-theme=)",
        f'<html data-pdf-theme="{theme}" data-pdf-style="{style}" data-pdf-worker-src="{worker_mjs_url}"',
        rendered_html,
        count=1
    )

    # 2-9: 모바일 임베드일 때만 data-pdf-embed="mobile" 을 덧붙인다.
    # 데스크톱 리더는 이 속성이 없으므로 툴바가 그대로 노출된다.
    if embed:
        rendered_html = re.sub(
            r"<html(?![^>]*\bdata-pdf-embed=)",
            f'<html data-pdf-embed="{embed}"',
            rendered_html,
            count=1
        )

    if readonly_pdf:
        rendered_html = re.sub(
            r"<html(?![^>]*\bdata-pdf-readonly=)",
            '<html data-pdf-readonly="1"',
            rendered_html,
            count=1
        )

    # PDF.js 핵심 ES 모듈 3종 병렬 프리로드 (modulepreload)
    preload_links = (
        f'<link rel="modulepreload" href="{pdf_mjs_url}" />\n'
        f'    <link rel="modulepreload" href="{viewer_mjs_url}" />\n'
        f'    <link rel="modulepreload" href="{worker_mjs_url}" />'
    )
    rendered_html = re.sub(
        r'(<script\s+src="\.\./build/pdf\.mjs[^"]*"[^>]*>)',
        lambda m: f"{preload_links}\n    {m.group(1)}",
        rendered_html,
        count=1
    )

    # 0-2: viewer.css 에 내용 해시(&h=)를 붙이고 바로 뒤에 테마 시트를 주입한다.
    theme_link = (
        '<link rel="stylesheet" '
        f'href="/static/css/vendor/pdfjs_theme.css?v={__version__}&b={__build__}'
        f'&h={theme_rev}" />'
    )
    rendered_html = re.sub(
        r'<link\s+rel="stylesheet"\s+href="viewer\.css"[^>]*>',
        f'<link rel="stylesheet" href="{viewer_css_url}" />\n    {theme_link}',
        rendered_html,
        count=1
    )

    _store_pdfjs_viewer_html(cache_key, rendered_html)

    return HTMLResponse(
        content=rendered_html,
        headers={
            "Cache-Control": "no-cache, no-store, must-revalidate",
            "Pragma": "no-cache",
            "Expires": "0"
        }
    )
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

_STATIC_CONTENT_HASH_RE = re.compile(r"^[0-9a-f]{8}$")
_QUERY_H_PARAM_RE = re.compile(rb"(?:^|&)h=([0-9a-f]{8})(?:&|$)")
_CACHE_NO_CACHE_BYTES = b"no-cache, must-revalidate"
_CACHE_SHORT_STATIC_BYTES = b"public, max-age=86400"
_CACHE_IMMUTABLE_BYTES = b"public, max-age=31536000, immutable"


def _compute_static_cache_control_bytes(path: str, query_bytes: bytes) -> Optional[bytes]:
    if path.startswith("/static/addons/"):
        if query_bytes and _QUERY_H_PARAM_RE.search(query_bytes):
            return _CACHE_IMMUTABLE_BYTES
        return _CACHE_NO_CACHE_BYTES
    if path.startswith("/static/") and path.endswith((".css", ".js", ".mjs")):
        if query_bytes and _QUERY_H_PARAM_RE.search(query_bytes):
            return _CACHE_IMMUTABLE_BYTES
        return _CACHE_NO_CACHE_BYTES
    if path.startswith("/static/lib/pdfjs/"):
        if path.endswith((".bcmap", ".ttf", ".pfb")):
            return _CACHE_IMMUTABLE_BYTES
        if path.endswith((".wasm", ".ftl")):
            if query_bytes and _QUERY_H_PARAM_RE.search(query_bytes):
                return _CACHE_IMMUTABLE_BYTES
            return _CACHE_SHORT_STATIC_BYTES
    if path.startswith("/static/fonts/") or path.endswith((".woff2", ".webp")):
        return _CACHE_IMMUTABLE_BYTES
    return None


class PaperdanaGuardMiddleware:
    """통합 순수 ASGI 보안·스냅샷·캐시 미들웨어.

    기존 9개의 `@app.middleware("http")`(Starlette BaseHTTPMiddleware)를 단일 순수 ASGI 계층으로
    통합해 매 요청마다 발생하던 9중 태스크 그룹·메모리 스트림 래핑 오버헤드를 0으로 제거한다.
    실행 순서는 기존 최외곽→최내곽 계약을 100% 동일하게 보존한다:
    1. Host 허용목록(DNS 리바인딩 방어)
    2. 정적 자산(`/static/`) 초경량 단축 경로 + Cache-Control / 보안 헤더 주입
    3. 활성 서재 스냅샷 & 원본 peer IP(`raw_peer_ip`) 바인딩
    4. 원격 Opt-in 인증(`_check_remote_auth`)
    5. 변경 요청 교차 출처 차단(`_check_same_origin`)
    6. 활성 서재 불일치 차단(`_check_active_library_mutation`)
    7. 읽기 전용 점유 서재 차단(`_check_read_only`)
    8. DB 복구 모드 차단(`_check_recovery_mode`)
    9. 기기·세션 폐기 검증, `client_id` 바인딩, 보안 헤더 및 활성 서재 응답 헤더 부착
    """

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        path: str = scope.get("path", "")
        method: str = scope.get("method", "GET")

        # 1. Host allowlist (extract host directly from ASGI headers without building Request)
        host_header = ""
        for hk, hv in scope.get("headers") or ():
            if hk == b"host":
                host_header = hv.decode("latin1")
                break
        if not is_host_allowed(host_header):
            resp = _build_host_not_allowed_response(host_header, method, path)
            await resp(scope, receive, send)
            return

        # 2. Ultra-fast pure-ASGI short-circuit for /static/* assets
        if path.startswith("/static/"):
            cc_val = _compute_static_cache_control_bytes(path, scope.get("query_string", b""))

            async def static_send_wrapper(message):
                if message["type"] == "http.response.start":
                    raw_hdrs = list(message.get("headers") or ())
                    existing = {k.lower() for k, _ in raw_hdrs}
                    for sk, sv in _SECURITY_HEADER_PAIRS:
                        if sk not in existing:
                            raw_hdrs.append((sk, sv))
                    if cc_val is not None:
                        raw_hdrs = [(k, v) for k, v in raw_hdrs if k.lower() != b"cache-control"]
                        raw_hdrs.append((b"cache-control", cc_val))
                    message = {**message, "headers": raw_hdrs}
                await send(message)

            await self.app(scope, receive, static_send_wrapper)
            return

        # 3. Normal request pipeline (1 Request object, 0 BaseHTTPMiddleware layers)
        request = Request(scope)

        from backend.config import bind_request_snapshot
        bind_request_snapshot()
        try:
            client = scope.get("client")
            request.state.raw_peer_ip = client[0] if client else ""
        except Exception as exc:
            logger.debug("raw_peer_ip bind skipped: %s", exc)

        # 4..8. Ordered security & state guards
        early = _check_remote_auth(request)
        if early is None and method in _MUTATION_METHODS:
            early = _check_same_origin(request)
        if early is None:
            early = _check_role_capabilities(request)
        if early is None:
            early = _resolve_and_bind_request_library(request)
        if early is None and method in _MUTATION_METHODS:
            early = _check_active_library_mutation(request)
        if early is None and method in _MUTATION_METHODS:
            early = _check_read_only(request)
        if early is None:
            early = _check_recovery_mode(request)
        if early is None:
            early = _check_device_revocation_and_touch(request)

        if early is not None:
            await early(scope, receive, send)
            return

        # 9. Client ID binding for mutations + response header decoration
        # SEC-06: Do not leak active library ID/name on Level 1 public routes or unauthenticated responses.
        # Multi-library: Level 1 public routes (_PUBLIC_REMOTE_AUTH_PATHS) are library-agnostic and skip
        # _resolve_and_bind_request_library, so never attach active-library headers on them (even locally).
        auth_role = getattr(getattr(request, "state", None), "auth_role", None)
        is_library_scoped_path = (
            path not in _PUBLIC_REMOTE_AUTH_PATHS
            and path not in _STATIC_EXEMPT_GUARD_PATHS
            and not path.startswith("/static/")
            and not _is_public_transfer_path(path)
        )
        is_authed_for_lib_headers = is_library_scoped_path and (
            is_local_same_pc(request) or auth_role is not None
        )
        attach_lib_headers = (
            is_authed_for_lib_headers
            and not (method == "GET" and path.endswith("/thumbnail"))
        )
        add_vary_lib_header = path.startswith("/api/") and is_library_scoped_path
        cc_val = _compute_static_cache_control_bytes(path, scope.get("query_string", b""))

        async def api_send_wrapper(message):
            if message["type"] == "http.response.start":
                status = message.get("status", 200)
                raw_hdrs = list(message.get("headers") or ())
                existing = {k.lower() for k, _ in raw_hdrs}
                for sk, sv in _SECURITY_HEADER_PAIRS:
                    if sk not in existing:
                        raw_hdrs.append((sk, sv))
                if cc_val is not None:
                    raw_hdrs = [(k, v) for k, v in raw_hdrs if k.lower() != b"cache-control"]
                    raw_hdrs.append((b"cache-control", cc_val))
                if add_vary_lib_header:
                    merged_vary = False
                    updated_hdrs = []
                    for k, v in raw_hdrs:
                        if k.lower() == b"vary":
                            v_str = v.decode("latin1")
                            if "x-paperdana-library-id" not in v_str.lower():
                                v = f"{v_str}, X-Paperdana-Library-Id".encode("latin1") if v_str.strip() else b"X-Paperdana-Library-Id"
                            merged_vary = True
                        updated_hdrs.append((k, v))
                    if not merged_vary:
                        updated_hdrs.append((b"vary", b"X-Paperdana-Library-Id"))
                    raw_hdrs = updated_hdrs
                if attach_lib_headers and status < 400 and not getattr(getattr(request, "state", None), "no_shared_library", False):
                    try:
                        # /api/libraries/switch 및 /setup 은 스레드풀에서 전역 기본 서재를 변경하므로
                        # 응답 헤더는 최신 live_snapshot() 기준으로 바인딩해 새 서재 ID·이름을 반환한다.
                        if path in ("/api/libraries/switch", "/api/libraries/setup"):
                            from backend.config import live_snapshot
                            from backend.library_runtime import runtime_manager, bind_request_runtime
                            _sw_snap = live_snapshot()
                            _sw_rt = runtime_manager.get_or_create_for_snapshot(_sw_snap, library_id=_sw_snap.library_id)
                            bind_request_runtime(_sw_rt)
                        lib_id = get_or_create_library_id()
                        lib_name = quote(get_active_library_name())
                        raw_hdrs.append((b"x-paperdana-active-library-id", lib_id.encode("latin1")))
                        if is_local_same_pc(request):
                            lib_path_q = quote(str(LIBRARY_ROOT.resolve()))
                            raw_hdrs.append((b"x-paperdana-active-library-path", lib_path_q.encode("latin1")))
                        raw_hdrs.append((b"x-paperdana-active-library-name", lib_name.encode("latin1")))
                    except Exception as exc:
                        logger.debug("Active library header attach skipped: %s", exc)
                message = {**message, "headers": raw_hdrs}
            await send(message)

        client_id = request.headers.get("x-paperdana-client-id") if method in _MUTATION_METHODS else ""
        if client_id:
            _bind_request_client_id(client_id)
        try:
            await self.app(scope, receive, api_send_wrapper)
        finally:
            if client_id:
                _bind_request_client_id("")


# SEC-01 (261107 감사 수용): Host 허용목록·스냅샷·인증을 수행한다.
app.add_middleware(PaperdanaGuardMiddleware)
# SEC-09: 명시적 PAPERDANA_CORS_ORIGINS 설정 시 CORSMiddleware를 최외곽에 배치해 프리플라이트 및 오류 응답에도 CORS 헤더를 일관 적용한다.
if _cors_origins:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=_cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
MOBILE_UA_REGEX = re.compile(
    r"Mobile|Android(?=.*\bMobile\b)|iP(hone|od)|IEMobile|BlackBerry|Kindle|Silk-Accelerated",
    re.IGNORECASE
)

def _apply_initial_dom_theme(html: str, theme: str) -> str:
    """`<html>` 시작 태그의 data-theme 만 골라 초기 테마를 주입한다.

    배경(버그) — v0.10.122 까지 `html.replace('data-theme="light"', ...)` 전역 치환을
    썼는데, 이는 문서 전체의 같은 문자열을 모두 바꾼다. 설정 화면의 테마 세그먼트
    버튼(`<button class="btn-segment" data-theme="light">라이트</button>`)도 같은
    속성 문자열을 쓰기 때문에, 서버가 다크로 렌더링하면 **'라이트' 버튼의
    data-theme 이 'dark' 로 오염**되었다.

    그 결과 두 버튼이 모두 data-theme="dark" 가 되어:
      · 다크 선택 시 두 버튼이 동시에 active 로 칠해지고(증상 A),
      · `querySelector('.btn-segment.active')` 가 DOM 첫 번째(=라이트 버튼)를
        반환해 다크→라이트 계산이 뒤집혔다(증상 B).

    또한 초기 active 클래스도 여기서 테마에 맞춰 명시한다. HTML 에는 active 가
    하드코딩되어 있지 않으므로, JS 가 채우기 전까지 두 버튼이 모두 비활성으로
    보이는 1프레임을 없앤다(제로 FOUC).

    `count=1` 로 **첫 번째 `<html ...>` 태그 하나만** 대상으로 삼아 버튼 오염을
    원천 차단한다. 원본에 data-theme 이 이미 있으면 값만 교체한다.
    """
    if theme not in ("light", "dark"):
        theme = "light"

    # 1) <html ...> 시작 태그를 찾아 data-theme 속성만 교체/삽입한다.
    html_open = re.search(r"<html\b[^>]*>", html)
    if html_open:
        tag = html_open.group(0)
        if re.search(r'\bdata-theme="[^"]*"', tag):
            new_tag = re.sub(r'\bdata-theme="[^"]*"', f'data-theme="{theme}"', tag, count=1)
        else:
            new_tag = tag[:-1] + f' data-theme="{theme}">'
        html = html[:html_open.start()] + new_tag + html[html_open.end():]

    # 2) 설정 테마 세그먼트의 초기 active 를 테마에 맞춰 명시한다.
    #    위 1)은 <html> 태그만 건드리므로 버튼의 data-theme 은 오염되지 않는다.
    #    여기서는 active 클래스만 정확히 한 버튼에 붙인다.
    def _fix_segment(match: "re.Match[str]") -> str:
        block = match.group(0)

        def _strip_active(m: "re.Match[str]") -> str:
            # class 속성값에서 active 토큰만 제거하고 나머지는 보존한다.
            classes = [c for c in m.group(1).split() if c != "active"]
            return 'class="' + " ".join(classes) + '"'

        block = re.sub(r'class="([^"]*)"', _strip_active, block)

        def _add_active(tag_match: "re.Match[str]") -> str:
            # data-theme 이 현재 테마와 일치하는 버튼 태그 하나의 class 에만 active 를 덧붙인다.
            # 주의: 실제 마크업은 class 가 data-theme 보다 앞에 온다.
            #   <button type="button" class="btn-segment" data-theme="light">
            # 따라서 버튼 태그 전체를 먼저 잡고, 그 안의 class 속성을 조작한다.
            tag = tag_match.group(0)

            def _add_class(m: "re.Match[str]") -> str:
                tokens = [c for c in m.group(1).split() if c != "active"]
                tokens.append("active")
                return 'class="' + " ".join(tokens) + '"'

            return re.sub(r'class="([^"]*)"', _add_class, tag, count=1)

        block = re.sub(
            r'<button\b[^>]*\bdata-theme="' + re.escape(theme) + r'"[^>]*>',
            _add_active,
            block,
            count=1,
        )
        return block

    html = re.sub(
        r'<div class="settings-segment-group" id="settingAppThemeSegment">.*?</div>',
        _fix_segment,
        html,
        count=1,
        flags=re.DOTALL,
    )
    return html


_INDEX_RENDER_CACHE_LOCK = threading.Lock()
_INDEX_RENDER_CACHE: Dict[Tuple[bool, str, str, bool], Tuple[Tuple[int, int], Tuple[str, ...], Tuple[str, ...], str]] = {}
_STATIC_ASSET_REL_RE = re.compile(r'(?:href|src)="/static/((?:css/[A-Za-z0-9_.-]+\.css)|(?:js/[A-Za-z0-9_/.-]+\.js))(?:\?[^"]*)?"')


def _get_rendered_entry_html(target_file: Path, is_mobile: bool, theme: str) -> str:
    """엔트리 HTML(index.html / mobile.html) 렌더링 결과를 (파일 stat, 참조 CSS/JS 해시 튜플)로 캐싱한다.
    HTML 또는 연결된 CSS/JS 중 하나라도 1바이트 수정되면 즉시 재렌더링한다.
    """
    from backend.config import get_display_version, should_hide_debug_ui

    display_version = get_display_version(__version__)
    hide_debug_ui = should_hide_debug_ui()
    cache_key = (is_mobile, theme, display_version, hide_debug_ui)
    try:
        st = target_file.stat()
        file_stat = (int(st.st_mtime_ns), int(st.st_size))
    except OSError:
        file_stat = (0, 0)

    if file_stat[0] > 0:
        with _INDEX_RENDER_CACHE_LOCK:
            cached = _INDEX_RENDER_CACHE.get(cache_key)
        if cached is not None:
            c_stat, c_rels, c_revs, c_html = cached
            if c_stat == file_stat:
                cur_revs = tuple(_static_revision(r) for r in c_rels)
                if cur_revs == c_revs:
                    return c_html

    html_content = target_file.read_text(encoding="utf-8")
    asset_rels = tuple(dict.fromkeys(_STATIC_ASSET_REL_RE.findall(html_content)))
    asset_revs = tuple(_static_revision(r) for r in asset_rels)

    rendered_html = (
        html_content
        .replace("{{VERSION}}", display_version)
        .replace("{{BUILD}}", __build__)
    )
    rendered_html = _apply_initial_dom_theme(rendered_html, theme)
    if hide_debug_ui:
        rendered_html = re.sub(
            r"<html\b([^>]*)>",
            r'<html\1 data-hide-debug-ui="1">',
            rendered_html,
            count=1,
        )
    rendered_html = _inject_static_asset_hashes(rendered_html)
    if not is_mobile:
        rendered_html = re.sub(
            r'<span class="brand-version"[^>]*>.*?</span>',
            f'<span class="brand-version" id="brandVersion" data-tooltip="Build {__build__}">v{display_version}</span>',
            rendered_html
        )

    if file_stat[0] > 0:
        with _INDEX_RENDER_CACHE_LOCK:
            _INDEX_RENDER_CACHE[cache_key] = (file_stat, asset_rels, asset_revs, rendered_html)
    return rendered_html


@app.api_route("/", methods=["GET", "HEAD"])

async def serve_index(request: Request):
    force_desktop = request.cookies.get("paperdana_force_desktop") == "true"
    force_mobile = request.cookies.get("paperdana_force_mobile") == "true"
    user_agent = request.headers.get("user-agent", "")
    is_mobile_ua = bool(MOBILE_UA_REGEX.search(user_agent))
    should_serve_mobile = (force_mobile or is_mobile_ua) and not force_desktop

    # Theme Cookie & DB fallback for zero-FOUC initial HTML streaming
    cookie_theme = request.cookies.get("paperdana_theme", "").strip().lower()
    if cookie_theme not in ("dark", "light"):
        try:
            from starlette.concurrency import run_in_threadpool
            from backend.database import get_all_settings
            st = await run_in_threadpool(get_all_settings)
            cookie_theme = str(st.get("theme", "light"))
        except Exception as theme_err:
            logger.debug("[Index] Theme fallback read skipped: %s", theme_err)
            cookie_theme = "light"
    if cookie_theme not in ("dark", "light"):
        cookie_theme = "light"

    mobile_file = STATIC_DIR / "mobile.html"
    index_file = STATIC_DIR / "index.html"
    if should_serve_mobile and mobile_file.exists():
        rendered_html = _get_rendered_entry_html(mobile_file, True, cookie_theme)
        return HTMLResponse(
            content=rendered_html,
            headers={
                "Cache-Control": "no-cache, no-store, must-revalidate",
                "Pragma": "no-cache",
                "Expires": "0"
            }
        )
    if not index_file.exists():
        return JSONResponse({"message": "Paperdana server is running. UI is initializing..."})
    rendered_html = _get_rendered_entry_html(index_file, False, cookie_theme)
    return HTMLResponse(
        content=rendered_html,
        headers={
            "Cache-Control": "no-cache, no-store, must-revalidate",
            "Pragma": "no-cache",
            "Expires": "0"
        }
    )
if __name__ == "__main__":
    import uvicorn
    from backend.server_config import load_server_config
    from backend.routers.common import get_configured_access_token
    cfg = load_server_config()
    allow_lan = bool(cfg.get("allow_lan_direct")) and bool(get_configured_access_token())
    bind_host = "0.0.0.0" if allow_lan else "127.0.0.1"
    server_port = int(cfg.get("server_port") or 8282)
    reload_mode = os.environ.get("PAPERDANA_DEV_RELOAD") == "1"
    uvicorn.run("backend.main:app", host=bind_host, port=server_port, reload=reload_mode)
