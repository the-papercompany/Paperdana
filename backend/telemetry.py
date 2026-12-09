"""Anonymous Zero-PII Telemetry Client for Paperdana.

Enabled by default (opt-out) via host `server_config.json` (`telemetry_enabled = True`),
and can be disabled anytime in the installer, app settings, or with `PAPERDANA_DISABLE_TELEMETRY=1`.
When enabled, sends at most one lightweight HTTPS ping per UTC day containing only:
- `id`: random UUIDv4 (`telemetry_id`, isolated from `machine_id`, never generated while disabled)
- `v`: app version (`__version__`)
- `os`: `"win"` | `"mac"` | `"linux"`
- `docker`: boolean indicating container execution

Never sends library paths, paper titles, PDFs, notes, or IP-identifying payload fields.
Completely disabled under test/CI isolation (`PAPERDANA_TESTING=1`).
"""
from __future__ import annotations

import json
import logging
import os
import re
import sys
import threading
import urllib.error
import urllib.request
import uuid
from collections import deque
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Tuple

from backend.server_config import (
    IO_ERROR_FLAG_KEY,
    load_server_config,
    save_server_config,
)
from backend.version import __version__

logger = logging.getLogger("paperdana.telemetry")

DEFAULT_TELEMETRY_URL = "https://telemetry.paperdana.com/ping"
DEFAULT_FEEDBACK_URL = "https://telemetry.paperdana.com/feedback"
_PING_TIMEOUT_SEC = 3.0
_STARTUP_DELAY_SEC = 15.0
_RECHECK_INTERVAL_SEC = 6 * 3600.0
_UUID_V4_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
    re.I,
)

_PING_LOCK = threading.Lock()
_STOP_EVENT = threading.Event()
_WAKE_EVENT = threading.Event()
_WORKER_LOCK = threading.Lock()
_WORKER_THREAD: threading.Thread | None = None


def is_telemetry_blocked_by_env() -> bool:
    """Tests, CI, or explicit env opt-out block all outbound telemetry requests."""
    if os.environ.get("PAPERDANA_TESTING") == "1":
        return True
    if os.environ.get("PAPERDANA_DISABLE_TELEMETRY", "").strip().lower() in ("1", "true", "yes"):
        return True
    return False


def get_telemetry_endpoint() -> str:
    """Return configured telemetry ping URL."""
    override = os.environ.get("PAPERDANA_TELEMETRY_URL", "").strip()
    if override.startswith(("https://", "http://")):
        return override
    return DEFAULT_TELEMETRY_URL


def detect_os_name() -> str:
    """Normalize runtime OS into win / mac / linux."""
    plat = sys.platform.lower()
    if plat.startswith("win"):
        return "win"
    if plat == "darwin":
        return "mac"
    return "linux"


def is_docker_runtime() -> bool:
    """Return True when running inside a Docker container."""
    env_flag = os.environ.get("PAPERDANA_DOCKER", "").strip().lower()
    if env_flag in ("1", "true", "yes", "on"):
        return True
    return Path("/.dockerenv").exists()


def _utc_today_str() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def _ensure_telemetry_id(cfg: Dict[str, Any]) -> str:
    existing = str(cfg.get("telemetry_id") or "").strip()
    if _UUID_V4_RE.match(existing):
        return existing.lower()
    new_id = str(uuid.uuid4())
    save_server_config({"telemetry_id": new_id})
    return new_id


def build_telemetry_payload(telemetry_id: str) -> Dict[str, Any]:
    """Build the minimal anonymous telemetry payload."""
    return {
        "id": telemetry_id,
        "v": __version__,
        "os": detect_os_name(),
        "docker": is_docker_runtime(),
    }


def _post_telemetry_json(url: str, payload: Dict[str, Any], timeout: float = _PING_TIMEOUT_SEC) -> int:
    body = json.dumps(payload, ensure_ascii=True, separators=(",", ":")).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={
            "Content-Type": "application/json",
            "User-Agent": f"Paperdana/{__version__}",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return int(getattr(resp, "status", 204) or 204)


def send_telemetry_ping_once() -> bool:
    """Send today's anonymous ping if enabled and not yet sent for current UTC date."""
    if is_telemetry_blocked_by_env():
        return False

    # AUD-P0-01: 첫 실행 온보딩(환영 모달)이 끝나기 전에는 동의 여부를 결정하기 전이므로
    # 15초 타이머로 핑을 선전송하거나 telemetry_id를 발급하지 않는다.
    try:
        from backend.config import is_library_setup_completed
        if not is_library_setup_completed():
            return False
    except Exception:
        return False

    with _PING_LOCK:
        try:
            cfg = load_server_config()
            if cfg.get(IO_ERROR_FLAG_KEY) or not bool(cfg.get("telemetry_enabled", False)):
                return False

            today_utc = _utc_today_str()
            if str(cfg.get("telemetry_last_ping_date") or "").strip() == today_utc:
                return False

            tid = _ensure_telemetry_id(cfg)
            payload = build_telemetry_payload(tid)
            status = _post_telemetry_json(get_telemetry_endpoint(), payload, timeout=_PING_TIMEOUT_SEC)
            if 200 <= status < 300:
                save_server_config({"telemetry_last_ping_date": today_utc})
                return True
            return False
        except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
            logger.debug("[Telemetry] Ping skipped: %s", exc)
            return False
        except Exception as exc:
            logger.debug("[Telemetry] Unexpected error ignored: %s", exc)
            return False


def _telemetry_loop() -> None:
    # Delay slightly after boot so server startup stays completely crisp.
    _WAKE_EVENT.wait(_STARTUP_DELAY_SEC)
    while not _STOP_EVENT.is_set():
        _WAKE_EVENT.clear()
        send_telemetry_ping_once()
        _WAKE_EVENT.wait(_RECHECK_INTERVAL_SEC)


def start_telemetry_worker() -> None:
    """Start daemon telemetry worker unless blocked by test/CI env."""
    global _WORKER_THREAD
    if is_telemetry_blocked_by_env():
        return
    with _WORKER_LOCK:
        if _WORKER_THREAD is not None and _WORKER_THREAD.is_alive():
            return
        _STOP_EVENT.clear()
        _WAKE_EVENT.clear()
        _WORKER_THREAD = threading.Thread(
            target=_telemetry_loop,
            daemon=True,
            name="PaperdanaTelemetry",
        )
        _WORKER_THREAD.start()


def stop_telemetry_worker() -> None:
    """Signal telemetry background worker to stop promptly."""
    global _WORKER_THREAD
    _STOP_EVENT.set()
    _WAKE_EVENT.set()
    with _WORKER_LOCK:
        t = _WORKER_THREAD
        _WORKER_THREAD = None
    if t is not None and t.is_alive():
        t.join(timeout=1.5)


def notify_telemetry_changed() -> None:
    """Wake telemetry worker when the user enables telemetry in settings."""
    if is_telemetry_blocked_by_env():
        return
    _WAKE_EVENT.set()


def get_feedback_endpoint() -> str:
    """Return configured user feedback submission URL."""
    override = os.environ.get("PAPERDANA_FEEDBACK_URL", "").strip()
    if override.startswith(("https://", "http://")):
        return override
    tel_override = os.environ.get("PAPERDANA_TELEMETRY_URL", "").strip()
    if tel_override.startswith(("https://", "http://")) and tel_override.rstrip("/").endswith("/ping"):
        return tel_override.rstrip("/")[:-5] + "/feedback"
    return DEFAULT_FEEDBACK_URL


_WIN_USER_PATH_RE = re.compile(r"([A-Za-z]:\\Users\\)([^\\/:*?\"<>|\r\n]+)", re.I)
_MAC_USER_PATH_RE = re.compile(r"(/Users/)([^/\s]+)")
_LINUX_USER_PATH_RE = re.compile(r"(/home/)([^/\s]+)")
_SECRET_TOKEN_RE = re.compile(
    r"(Bearer\s+)[A-Za-z0-9_.\-=]+|((?:github_token|access_token|x-paperdana-token|pd_session)\s*[:=]\s*['\"]?)([^\s'\",;}]+)|(gh[pousr]_[A-Za-z0-9_]+)",
    re.I,
)


def mask_diagnostic_log(raw_text: str, max_lines: int = 40, max_chars: int = 3000) -> str:
    """Mask user profile paths and auth tokens before sharing error log tails."""
    if not raw_text:
        return ""
    lines = [ln.rstrip() for ln in str(raw_text).splitlines() if ln.strip()]
    tail = "\n".join(lines[-max_lines:])
    masked = _WIN_USER_PATH_RE.sub(r"\1<user>", tail)
    masked = _MAC_USER_PATH_RE.sub(r"\1<user>", masked)
    masked = _LINUX_USER_PATH_RE.sub(r"\1<user>", masked)

    def _redact_secret(m: re.Match) -> str:
        if m.group(1):
            return f"{m.group(1)}***"
        if m.group(2):
            return f"{m.group(2)}***"
        return "***"

    masked = _SECRET_TOKEN_RE.sub(_redact_secret, masked)
    if len(masked) > max_chars:
        masked = "...(truncated)\n" + masked[-(max_chars - 16):]
    return masked


_RUNTIME_LOG_LOCK = threading.Lock()
_RUNTIME_LOG_BUFFER: "deque[str]" = deque(maxlen=80)
_RUNTIME_LOG_HANDLER: "logging.Handler | None" = None


class _RuntimeErrorLogHandler(logging.Handler):
    """Capture recent WARNING/ERROR server logs into a bounded in-memory ring buffer."""

    def __init__(self) -> None:
        super().__init__(level=logging.WARNING)

    def emit(self, record: logging.LogRecord) -> None:
        try:
            ts = datetime.fromtimestamp(record.created).strftime("%H:%M:%S")
            msg = record.getMessage().replace("\r\n", " ").replace("\n", " ").strip()
            if len(msg) > 400:
                msg = msg[:397] + "..."
            exc_tail = ""
            if record.exc_info and record.exc_info[0] is not None:
                exc_cls = getattr(record.exc_info[0], "__name__", "Error")
                exc_val = str(record.exc_info[1] or "").strip().splitlines()
                exc_msg = exc_val[0][:200] if exc_val else ""
                if exc_cls not in msg and exc_msg not in msg:
                    exc_tail = f" ({exc_cls}: {exc_msg})" if exc_msg else f" ({exc_cls})"
            line = f"[{ts} {record.levelname} {record.name}] {msg}{exc_tail}"
            with _RUNTIME_LOG_LOCK:
                _RUNTIME_LOG_BUFFER.append(line)
        except Exception:
            pass


def install_runtime_error_log_capture() -> None:
    """Attach the bounded WARNING+ ring-buffer handler to the root logger (idempotent)."""
    global _RUNTIME_LOG_HANDLER
    root_logger = logging.getLogger()
    with _RUNTIME_LOG_LOCK:
        if _RUNTIME_LOG_HANDLER is None:
            _RUNTIME_LOG_HANDLER = _RuntimeErrorLogHandler()
        if _RUNTIME_LOG_HANDLER not in root_logger.handlers:
            root_logger.addHandler(_RUNTIME_LOG_HANDLER)


def get_runtime_error_log_lines() -> List[str]:
    """Return a snapshot of captured in-memory WARNING/ERROR log lines."""
    with _RUNTIME_LOG_LOCK:
        return list(_RUNTIME_LOG_BUFFER)


def clear_runtime_error_log_buffer() -> None:
    """Clear the in-memory runtime error log buffer (primarily for tests)."""
    with _RUNTIME_LOG_LOCK:
        _RUNTIME_LOG_BUFFER.clear()


def read_masked_error_log_excerpt(
    runtime_dir: Path,
    max_lines: int = 40,
    max_chars: int = 3000,
    include_runtime: bool = False,
) -> str:
    """Read tail of paperdana_error.log (and optionally in-memory WARNING+ logs) with PII masking."""
    file_raw = ""
    log_path = runtime_dir / "paperdana_error.log"
    if log_path.is_file():
        try:
            size = log_path.stat().st_size
            read_bytes = min(size, 32768)
            with log_path.open("rb") as f:
                if size > read_bytes:
                    f.seek(size - read_bytes)
                raw = f.read(read_bytes).decode("utf-8", errors="replace")
            if raw.strip():
                file_raw = raw
        except OSError:
            pass

    rt_raw = ""
    if include_runtime:
        rt_lines = get_runtime_error_log_lines()
        if rt_lines:
            rt_raw = "\n".join(rt_lines)

    if file_raw and rt_raw:
        # 파일 크래시 로그와 런타임 경고 로그가 공존할 때 한쪽이 다른 쪽을 밀어내지 않도록 예산을 분배한다.
        half_lines = max(1, max_lines // 2)
        half_chars = max(200, (max_chars - 4) // 2)
        part_file = mask_diagnostic_log(file_raw, max_lines=half_lines, max_chars=half_chars)
        part_rt = mask_diagnostic_log(rt_raw, max_lines=max_lines - half_lines, max_chars=max_chars - len(part_file) - 2)
        combined = f"{part_file}\n{part_rt}".strip()
        return combined[:max_chars]

    if file_raw:
        return mask_diagnostic_log(file_raw, max_lines=max_lines, max_chars=max_chars)
    if rt_raw:
        return mask_diagnostic_log(rt_raw, max_lines=max_lines, max_chars=max_chars)
    return ""


def submit_feedback_report(payload: Dict[str, Any], timeout: float = 8.0) -> Tuple[int, Dict[str, Any]]:
    """Explicitly submit user-initiated bug report or inquiry to feedback worker."""
    body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    req = urllib.request.Request(
        get_feedback_endpoint(),
        data=body,
        headers={
            "Content-Type": "application/json; charset=utf-8",
            "User-Agent": f"Paperdana/{__version__}",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            status = int(getattr(resp, "status", 200) or 200)
            raw = resp.read(65536).decode("utf-8", errors="replace") if hasattr(resp, "read") else ""
            data = json.loads(raw) if raw.strip().startswith("{") else {}
            return status, data if isinstance(data, dict) else {}
    except urllib.error.HTTPError as exc:
        raw = ""
        try:
            raw = exc.read(65536).decode("utf-8", errors="replace")
            data = json.loads(raw) if raw.strip().startswith("{") else {"error": raw}
        except Exception:
            data = {"error": str(exc)}
        return int(exc.code or 502), data if isinstance(data, dict) else {"error": str(exc)}
