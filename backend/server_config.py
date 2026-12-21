import logging
"""
Paperdana Host PC Server-Scoped Configuration Module (SSOT for Host & Remote Security).
Manages host-level settings that are shared across all libraries on this machine:
- server_port: Local TCP port
- allow_lan_direct: Physical 0.0.0.0 vs 127.0.0.1 binding
- access_token: Master admin password for remote access
- allow_remote_no_auth: Zero-friction remote trust toggle (e.g. for Tailscale/Cloudflare Access)
- github_token: Update checks and GitHub API rate limits
"""
import os
import re
import sys
import copy
import json
import time
import shutil
import sqlite3
import tempfile
import threading
from pathlib import Path
from typing import Dict, Any, Optional, Tuple, Callable

from backend.config import APP_DIR, SERVER_CONFIG_PATH, get_test_isolation_dir

logger = logging.getLogger("paperdana.server_config")

_server_config_lock = threading.RLock()
_cached_server_config: Optional[Dict[str, Any]] = None
_cached_server_config_mtime: float = -1.0
_cached_server_config_key: Optional[Tuple[str, int, int]] = None
_cached_server_config_gen: int = 0
_server_config_io_locked: bool = False
_last_corrupt_backup_mtime: float = -1.0
_volatile_machine_id: str = ""


def _stat_cache_key(cfg_file: Path, stat_res: os.stat_result) -> Tuple[str, int, int]:
    return (str(cfg_file.resolve()), int(stat_res.st_mtime_ns), int(stat_res.st_size))

IO_ERROR_LOCKED_TOKEN = "__IO_ERROR_LOCKED__"
IO_ERROR_FLAG_KEY = "_io_error_locked"

DEFAULT_GITHUB_REPO = "the-papercompany/Paperdana"
_GITHUB_REPO_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
_TELEMETRY_UUID_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
    re.I,
)
_PING_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _sanitize_telemetry_id(value: Any) -> str:
    s = str(value or "").strip()
    if s and _TELEMETRY_UUID_RE.match(s):
        return s.lower()
    return ""


def _sanitize_ping_date(value: Any) -> str:
    s = str(value or "").strip()
    if s and _PING_DATE_RE.match(s):
        return s
    return ""

def default_close_behavior(platform_name: Optional[str] = None) -> str:
    """OS별 창 닫기(×) 초기 기본값: Windows='exit'(완전 종료), macOS='tray'(메뉴바/트레이 상주)."""
    plat = (platform_name if platform_name is not None else sys.platform).lower()
    return "tray" if plat == "darwin" else "exit"


def sanitize_close_behavior(value: Any, platform_name: Optional[str] = None) -> str:
    s = str(value or "").strip().lower()
    if s in ("exit", "tray"):
        return s
    return default_close_behavior(platform_name)


DEFAULT_SERVER_CONFIG: Dict[str, Any] = {
    "server_port": 8282,
    "allow_lan_direct": False,
    "access_token": "",
    "allow_remote_no_auth": False,
    "github_token": "",
    "use_custom_update_repo": False,
    "nl_api_key": "",
    "update_repo": "",
    "default_libraries_dir": "",
    "machine_id": "",
    "revoked_devices": [],
    # SEC-01 (261107): Host 헤더 허용목록에 추가할 도메인 (Cloudflare 터널·Tailscale MagicDNS 등)
    "allowed_hosts": [],
    # 261108 PDF 인덱싱 계획: 이 PC 에서 본문 색인을 만들지 여부 (설정 > 데이터 관리 > PDF 본문 색인)
    "fulltext_index_enabled": True,
    # v0.12.51: 실행 창 방식 (True: 독립 앱 창 --app, False: 기본 브라우저 탭)
    "open_in_app_window": True,
    # v0.15.2: 데스크톱 앱 창 닫기(×) 동작 ('exit': 완전 종료, 'tray': 트레이 상주; OS별 기본값 분기)
    "close_behavior": default_close_behavior(),
    # v0.10.26 추가 기능 설치 상태 (이 PC): {"<id>": {"installed", "enabled", "installed_version"}}
    "addons": {},
    # v0.10.33 추가 기능 설정 (이 PC): {"<id>": {"<key>": "값"}} — 칸은 각 추가 기능의 명세가 정한다
    "addon_settings": {},
    # v0.10.130 사용자 등록 추가 기능 저장소 (이 PC): [{"repo": "owner/repo", "name": "...", "added_at": "..."}]
    "custom_addon_repos": [],
    # 익명 사용 통계 (Zero-PII 텔레메트리): 기본 켜짐 (앱 설정·설치기에서 언제든 해제 가능)
    "telemetry_enabled": True,
    "telemetry_id": "",
    "telemetry_last_ping_date": "",
    # 261206 소규모 연구실 공용 서고 · 원격 3계층 역할 분리 (P0)
    "remote_archive_mode": False,
    "access_keys": [],
    "role_permissions": {},
    "dedicated_server_mode": False,
    "admin_token_gen": 1,
    "key_pepper": "",
    # 261209 요청 단위 다중 서재 동시 서빙: 서재별 원격 공유 ON/OFF (호스트 단위 정책)
    "shared_library_ids": [],
    "shared_libraries_migrated": False,
}

SERVER_CONFIG_KEYS = set(DEFAULT_SERVER_CONFIG.keys())

MAX_REVOKED_DEVICES = 512
MAX_ALLOWED_HOSTS = 32
MAX_CUSTOM_ADDON_REPOS = 64

_KEY_FINGERPRINT_CACHE_LOCK = threading.Lock()
_KEY_FINGERPRINT_CACHE_KEY: Optional[Tuple[float, str, int]] = None
_KEY_FINGERPRINT_MAP: Dict[str, Dict[str, Any]] = {}


def _sanitize_revoked_devices(value: Any) -> list:
    if not isinstance(value, (list, tuple, set)):
        return []
    cleaned = sorted({str(x).strip() for x in value if str(x).strip() and len(str(x).strip()) <= 64})
    return cleaned[:MAX_REVOKED_DEVICES]


def _sanitize_allowed_hosts(value: Any) -> list:
    """도메인 이름만 남긴다: 스킴·경로·포트 제거, 소문자화, 중복 제거."""
    if isinstance(value, str):
        value = value.replace("\n", ",").split(",")
    if not isinstance(value, (list, tuple, set)):
        return []
    out = []
    for raw in value:
        h = str(raw or "").strip().lower()
        if "://" in h:
            h = h.split("://", 1)[1]
        h = h.split("/", 1)[0].split("?", 1)[0]
        if h.startswith("["):
            h = h[1:h.index("]")] if "]" in h else h[1:]
        elif h.count(":") == 1:
            h = h.split(":", 1)[0]
        h = h.rstrip(".")
        if not h or len(h) > 253 or any(c.isspace() for c in h):
            continue
        if h not in out:
            out.append(h)
    return out[:MAX_ALLOWED_HOSTS]

def sanitize_github_repo(value: Any) -> str:
    """유효한 'owner/repo' 형식만 반환하고, 비어 있거나 형식이 맞지 않으면 빈 문자열을 반환한다."""
    s = str(value or "").strip()
    if s and _GITHUB_REPO_RE.match(s):
        return s
    return ""


def get_update_repo() -> str:
    """업데이트·공식 애드온 조회용 GitHub 저장소를 반환한다.

    우선순위:
    1) 환경변수 PAPERDANA_GITHUB_REPO
    2) host_config/server_config.json 의 use_custom_update_repo 가 켜져 있을 때 update_repo
    3) 기본값 DEFAULT_GITHUB_REPO ('the-papercompany/Paperdana')
    """
    env_repo = sanitize_github_repo(os.environ.get("PAPERDANA_GITHUB_REPO", ""))
    if env_repo:
        return env_repo
    try:
        cfg = load_server_config()
        if cfg.get("use_custom_update_repo"):
            cfg_repo = sanitize_github_repo(cfg.get("update_repo", ""))
            if cfg_repo:
                return cfg_repo
    except Exception:
        pass
    return DEFAULT_GITHUB_REPO


def get_server_config_path() -> Path:
    """Returns the resolved Path for server_config.json.

    TST-01: PAPERDANA_TESTING=1 이고 경로를 명시하지 않았다면 실제 host_config/ 대신
    프로세스 전용 임시 디렉터리를 사용한다(get_test_isolation_dir).
    """
    env_file = os.environ.get("PAPERDANA_SERVER_CONFIG_FILE")
    if env_file:
        return Path(env_file).resolve()
    env_dir = (os.environ.get("PAPERDANA_HOST_CONFIG_DIR") or "").strip()
    if env_dir:
        return (Path(env_dir) / "server_config.json").resolve()
    isolated = get_test_isolation_dir()
    if isolated is not None:
        return (isolated / "server_config.json").resolve()
    return Path(SERVER_CONFIG_PATH).resolve()


def _migrate_legacy_settings_from_vaults(cfg_path: Path) -> Dict[str, Any]:
    """
    One-time automatic migration:
    If server_config.json does not exist yet, inspect any existing library databases
    to inherit previously configured network & security settings.
    """
    migrated = dict(DEFAULT_SERVER_CONFIG)
    found_any = False

    # Check active or recent library DB
    try:
        from backend.config import load_config
        app_cfg = load_config()
        candidate_roots = []
        curr = app_cfg.get("current_library")
        if curr:
            candidate_roots.append(Path(curr))
        for r in app_cfg.get("recent_libraries", []):
            if r and Path(r) not in candidate_roots:
                candidate_roots.append(Path(r))

        for lib_root in candidate_roots:
            db_file = lib_root / "data" / "paperdana.db"
            if db_file.exists() and db_file.is_file():
                try:
                    conn = sqlite3.connect(str(db_file), timeout=2.0)
                    conn.row_factory = sqlite3.Row
                    cur = conn.cursor()
                    cur.execute("SELECT key, value FROM settings WHERE key IN ('server_port', 'allow_lan_direct', 'access_token', 'allow_remote_no_auth', 'github_token')")
                    rows = cur.fetchall()
                    conn.close()

                    for row in rows:
                        k, v = row["key"], row["value"]
                        if not v:
                            continue
                        try:
                            parsed = json.loads(v)
                        except Exception:
                            parsed = v

                        if k == "server_port":
                            try:
                                p = int(parsed)
                                if 1024 <= p <= 65535:
                                    migrated["server_port"] = p
                                    found_any = True
                            except Exception:
                                pass
                        elif k in ("allow_lan_direct", "allow_remote_no_auth"):
                            migrated[k] = bool(parsed)
                            found_any = True
                        elif k in ("access_token", "github_token"):
                            s = str(parsed).strip()
                            if s and s != "****":
                                migrated[k] = s
                                found_any = True
                    if found_any:
                        break
                except Exception:
                    pass
    except Exception:
        pass

    return migrated

def load_server_config() -> Dict[str, Any]:
    """
    Load host server configuration with thread-safe lock and mtime caching (AUD-09).
    If the file exists but reading fails, preserves in-memory cache and prevents accidental overwrite (AUD-03).
    If the file does not exist, triggers automatic migration from existing databases.
    """
    global _cached_server_config, _cached_server_config_mtime, _cached_server_config_key, _cached_server_config_gen, _server_config_io_locked, _last_corrupt_backup_mtime
    cfg_file = get_server_config_path()
    with _server_config_lock:
        if cfg_file.exists():
            try:
                stat_res = cfg_file.stat()
                mtime = stat_res.st_mtime
                cache_key = _stat_cache_key(cfg_file, stat_res)
                if (
                    _cached_server_config is not None
                    and mtime == _cached_server_config_mtime
                    and cache_key == _cached_server_config_key
                ):
                    _server_config_io_locked = False
                    return copy.deepcopy(_cached_server_config)

                with open(cfg_file, "r", encoding="utf-8") as f:
                    data = json.load(f)
                    if not isinstance(data, dict):
                        raise ValueError("server_config.json root must be a JSON object")
                    result = copy.deepcopy(DEFAULT_SERVER_CONFIG)
                    result.update({k: v for k, v in data.items() if k in SERVER_CONFIG_KEYS})
                    # Type sanitization
                    try:
                        result["server_port"] = int(result.get("server_port", 8282))
                    except Exception:
                        result["server_port"] = 8282
                    result["allow_lan_direct"] = bool(result.get("allow_lan_direct", False))
                    result["allow_remote_no_auth"] = bool(result.get("allow_remote_no_auth", False))
                    result["access_token"] = str(result.get("access_token") or "").strip()
                    result["github_token"] = str(result.get("github_token") or "").strip()
                    result["update_repo"] = sanitize_github_repo(result.get("update_repo", ""))
                    if "use_custom_update_repo" in data:
                        result["use_custom_update_repo"] = bool(data.get("use_custom_update_repo"))
                    else:
                        result["use_custom_update_repo"] = bool(result["update_repo"])
                    result["default_libraries_dir"] = str(result.get("default_libraries_dir") or "").strip()
                    result["machine_id"] = str(result.get("machine_id") or "").strip()
                    result["revoked_devices"] = _sanitize_revoked_devices(result.get("revoked_devices"))
                    result["allowed_hosts"] = _sanitize_allowed_hosts(result.get("allowed_hosts"))
                    result["fulltext_index_enabled"] = bool(result.get("fulltext_index_enabled", True))
                    result["open_in_app_window"] = bool(result.get("open_in_app_window", True))
                    result["close_behavior"] = sanitize_close_behavior(data.get("close_behavior"))
                    result["addons"] = _sanitize_addons(result.get("addons"))
                    result["addon_settings"] = _sanitize_addon_settings(_fold_legacy_addon_settings(data))
                    result["custom_addon_repos"] = _sanitize_custom_addon_repos(result.get("custom_addon_repos"))
                    result["telemetry_enabled"] = bool(result.get("telemetry_enabled", True))
                    result["telemetry_id"] = _sanitize_telemetry_id(result.get("telemetry_id"))
                    result["telemetry_last_ping_date"] = _sanitize_ping_date(result.get("telemetry_last_ping_date"))
                    from backend.services.permissions import sanitize_access_keys, sanitize_role_permissions
                    result["remote_archive_mode"] = bool(result.get("remote_archive_mode", False))
                    result["access_keys"] = sanitize_access_keys(result.get("access_keys"))
                    result["role_permissions"] = sanitize_role_permissions(result.get("role_permissions"))
                    result["dedicated_server_mode"] = bool(result.get("dedicated_server_mode", False))
                    try:
                        gen_val = int(result.get("admin_token_gen", 1))
                        result["admin_token_gen"] = gen_val if gen_val >= 1 else 1
                    except Exception:
                        result["admin_token_gen"] = 1
                    result["key_pepper"] = str(result.get("key_pepper") or "").strip()[:128]
                    result["shared_library_ids"] = _sanitize_shared_library_ids(result.get("shared_library_ids"))
                    result["shared_libraries_migrated"] = bool(result.get("shared_libraries_migrated", False))

                    _cached_server_config = copy.deepcopy(result)
                    _cached_server_config_mtime = mtime
                    _cached_server_config_key = cache_key
                    _cached_server_config_gen += 1
                    _server_config_io_locked = False
                    return copy.deepcopy(result)
            except Exception as e:
                logger.error(f"[ServerConfig] CRITICAL: Error reading {cfg_file}: {e}")
                _server_config_io_locked = True
                # Save backup copy of corrupted file for investigation (AUD-03, deduplicated per mtime)
                try:
                    err_mtime = cfg_file.stat().st_mtime
                except Exception:
                    err_mtime = -2.0
                if err_mtime != _last_corrupt_backup_mtime:
                    try:
                        corrupt_backup = cfg_file.with_name(f"{cfg_file.name}.corrupt-{int(time.time())}")
                        shutil.copy2(cfg_file, corrupt_backup)
                        _last_corrupt_backup_mtime = err_mtime
                    except Exception as be:
                        logger.debug("[ServerConfig] Corrupt backup copy skipped: %s", be)

                # If we have an existing verified memory cache, return a deep copy rather than aliasing or wiping credentials (AUD-03 / DB-03)
                if _cached_server_config is not None:
                    logger.info("[ServerConfig] Using last verified in-memory configuration cache.")
                    return copy.deepcopy(_cached_server_config)

                # Return fail-closed safe fallback without saving/overwriting disk file
                fallback = copy.deepcopy(DEFAULT_SERVER_CONFIG)
                fallback["access_token"] = IO_ERROR_LOCKED_TOKEN
                fallback[IO_ERROR_FLAG_KEY] = True
                return fallback

        # If file strictly does not exist, attempt one-time legacy migration and persist
        _server_config_io_locked = False
        migrated = _migrate_legacy_settings_from_vaults(cfg_file)
        saved = save_server_config(migrated)
        return saved


def is_server_config_io_locked() -> bool:
    """server_config.json 읽기/파싱 실패로 fail-closed 잠금 폴백 상태인지 반환합니다."""
    global _server_config_io_locked
    if not get_server_config_path().exists():
        _server_config_io_locked = False
        return False
    cfg = load_server_config()
    return bool(
        _server_config_io_locked
        or cfg.get(IO_ERROR_FLAG_KEY)
        or str(cfg.get("access_token") or "").strip() == IO_ERROR_LOCKED_TOKEN
    )

def save_server_config(updates: Dict[str, Any], *, force_recover: bool = False) -> Dict[str, Any]:
    """
    Atomically save updates to server_config.json with thread-safe lock and temporary file.
    Refuses to overwrite an existing unreadable/corrupted server_config.json unless force_recover=True (SEC-P0-01).
    """
    global _cached_server_config, _cached_server_config_mtime, _cached_server_config_key, _cached_server_config_gen, _server_config_io_locked
    cfg_file = get_server_config_path()
    with _server_config_lock:
        current = copy.deepcopy(DEFAULT_SERVER_CONFIG)
        if cfg_file.exists() and not force_recover:
            try:
                with open(cfg_file, "r", encoding="utf-8") as f:
                    data = json.load(f)
                if not isinstance(data, dict):
                    raise ValueError("server_config.json root must be a JSON object")
                current.update({k: v for k, v in data.items() if k in SERVER_CONFIG_KEYS})
                current["addon_settings"] = _sanitize_addon_settings(_fold_legacy_addon_settings(data))
                current["custom_addon_repos"] = _sanitize_custom_addon_repos(data.get("custom_addon_repos"))
            except Exception as e:
                _server_config_io_locked = True
                logger.error(f"[ServerConfig] CRITICAL: Refusing to overwrite unreadable/corrupt {cfg_file}: {e}")
                raise OSError(
                    f"server_config.json 읽기/파싱 오류로 인해 기존 설정 보호를 위해 저장을 중단했습니다: {cfg_file.name}"
                ) from e

        prev_access_token = str(current.get("access_token") or "").strip()
        access_token_changed = False
        for k, v in updates.items():
            if k not in SERVER_CONFIG_KEYS:
                continue
            if k == "server_port":
                try:
                    p = int(v)
                    if not (1024 <= p <= 65535):
                        raise ValueError("포트 번호는 1024에서 65535 사이여야 합니다.")
                    current[k] = p
                except (ValueError, TypeError) as e:
                    raise ValueError(f"유효하지 않은 포트 번호입니다: {e}")
            elif k in (
                "allow_lan_direct",
                "allow_remote_no_auth",
                "fulltext_index_enabled",
                "open_in_app_window",
                "use_custom_update_repo",
                "telemetry_enabled",
                "remote_archive_mode",
                "dedicated_server_mode",
                "shared_libraries_migrated",
            ):
                current[k] = bool(v)
            elif k == "close_behavior":
                current[k] = sanitize_close_behavior(v)
            elif k == "access_token":
                tok = str(v or "").strip()
                if tok and len(tok) < 8:
                    raise ValueError("보안 비밀번호는 최소 8자 이상이어야 합니다.")
                if tok != prev_access_token:
                    access_token_changed = True
                current[k] = tok
            elif k == "access_keys":
                from backend.services.permissions import sanitize_access_keys
                current[k] = sanitize_access_keys(v)
            elif k == "role_permissions":
                from backend.services.permissions import sanitize_role_permissions
                current[k] = sanitize_role_permissions(v)
            elif k == "admin_token_gen":
                try:
                    gv = int(v)
                    current[k] = gv if gv >= 1 else 1
                except (TypeError, ValueError) as exc:
                    logger.debug("[ServerConfig] invalid admin_token_gen ignored: %s", exc)
            elif k == "key_pepper":
                current[k] = str(v or "").strip()[:128]
            elif k == "shared_library_ids":
                current[k] = _sanitize_shared_library_ids(v)
                if "shared_libraries_migrated" not in updates:
                    current["shared_libraries_migrated"] = True
            elif k in ("github_token", "nl_api_key"):
                current[k] = str(v or "").strip()
            elif k == "update_repo":
                clean_repo = sanitize_github_repo(v)
                current[k] = clean_repo
                if "use_custom_update_repo" not in updates:
                    current["use_custom_update_repo"] = bool(clean_repo)
            elif k == "default_libraries_dir":
                current[k] = str(v or "").strip()
            elif k == "machine_id":
                current[k] = str(v or "").strip()
            elif k == "revoked_devices":
                # SEC-02 (261107): 이전에는 이 분기가 없어 기기 차단 목록이 항상 버려졌다.
                current[k] = _sanitize_revoked_devices(v)
            elif k == "allowed_hosts":
                current[k] = _sanitize_allowed_hosts(v)
            elif k == "addons":
                current[k] = _sanitize_addons(v)
            elif k == "addon_settings":
                current[k] = _sanitize_addon_settings(v)
            elif k == "custom_addon_repos":
                current[k] = _sanitize_custom_addon_repos(v)
            elif k == "telemetry_id":
                current[k] = _sanitize_telemetry_id(v)
            elif k == "telemetry_last_ping_date":
                current[k] = _sanitize_ping_date(v)
            else:
                logger.warning(f"[ServerConfig] 저장 분기가 없는 키를 무시합니다: {k}")

        if access_token_changed and "admin_token_gen" not in updates:
            try:
                current["admin_token_gen"] = max(1, int(current.get("admin_token_gen", 1))) + 1
            except Exception:
                current["admin_token_gen"] = 2

        temp_path: Optional[Path] = None
        try:
            cfg_file.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(
                mode="w",
                encoding="utf-8",
                dir=str(cfg_file.parent),
                prefix=f"{cfg_file.stem}.",
                suffix=".tmp",
                delete=False,
            ) as tf:
                temp_path = Path(tf.name)
                json.dump(current, tf, ensure_ascii=False, indent=2)
                tf.flush()

            try:
                os.replace(temp_path, cfg_file)
            except (PermissionError, OSError):
                import shutil
                shutil.copyfile(temp_path, cfg_file)
                try:
                    temp_path.unlink(missing_ok=True)
                except Exception:
                    pass
        except Exception as e:
            logger.error(f"[ServerConfig] Error saving {cfg_file}: {e}")
            if temp_path is not None:
                try:
                    temp_path.unlink(missing_ok=True)
                except Exception:
                    pass
            raise

        _cached_server_config = copy.deepcopy(current)
        _server_config_io_locked = False
        try:
            st_after = cfg_file.stat()
            _cached_server_config_mtime = st_after.st_mtime
            _cached_server_config_key = _stat_cache_key(cfg_file, st_after)
        except Exception:
            _cached_server_config_mtime = -1.0
            _cached_server_config_key = None
        _cached_server_config_gen += 1

    if access_token_changed:
        try:
            if not str(current.get("access_token") or "").strip():
                from backend.services.device_registry import revoke_all_sessions
                revoke_all_sessions()
            else:
                from backend.services.device_registry import revoke_sessions_by_role
                revoke_sessions_by_role("admin")
        except Exception:
            pass

    return copy.deepcopy(current)


def update_server_config(
    mutator: Callable[[Dict[str, Any]], Optional[Dict[str, Any]]],
    *,
    force_recover: bool = False,
) -> Dict[str, Any]:
    """Atomically load, mutate, and persist server_config.json under _server_config_lock (BE-08)."""
    with _server_config_lock:
        current = load_server_config()
        if current.get(IO_ERROR_FLAG_KEY) and not force_recover:
            raise OSError("server_config.json 읽기/파싱 오류로 인해 기존 설정 보호를 위해 저장을 중단했습니다.")
        updates = mutator(copy.deepcopy(current))
        if not updates:
            return copy.deepcopy(current)
        return save_server_config(updates, force_recover=force_recover)


def _sanitize_addons(value: Any) -> Dict[str, Dict[str, Any]]:
    """추가 기능 설치 상태 정리: id → {installed, enabled, installed_version, updated_from, installed_at, install_source, github_repo} 만 남긴다."""
    out: Dict[str, Dict[str, Any]] = {}
    if not isinstance(value, dict):
        return out
    for aid, st in value.items():
        if not isinstance(aid, str) or not aid or len(aid) > 32 or not isinstance(st, dict):
            continue
        out[aid] = {
            "installed": bool(st.get("installed", False)),
            "enabled": bool(st.get("enabled", False)),
            "installed_version": str(st.get("installed_version") or "")[:32],
            "updated_from": str(st.get("updated_from") or "")[:32],   # v0.10.34 자동 업데이트 전 버전 (알림용)
            "installed_at": str(st.get("installed_at") or "")[:32],   # v0.10.42 설치 시각 (설치된 기능 '설치순' 정렬)
            "install_source": str(st.get("install_source") or "")[:32],
            "github_repo": str(st.get("github_repo") or "")[:128],
        }
    return out


def _sanitize_addon_settings(value: Any) -> Dict[str, Dict[str, str]]:
    """추가 기능 설정 정리 (v0.10.33): id → {key: 문자열} 만 남긴다. 칸의 뜻은 각 추가 기능 명세가 정한다."""
    out: Dict[str, Dict[str, str]] = {}
    if not isinstance(value, dict):
        return out
    for aid, kv in list(value.items())[:64]:
        if not isinstance(aid, str) or not aid or len(aid) > 32 or not isinstance(kv, dict):
            continue
        clean = {str(k)[:32]: str(v).strip()[:2000] for k, v in list(kv.items())[:32]
                 if isinstance(k, str) and k and isinstance(v, (str, int, float))}
        if clean:
            out[aid] = clean
    return out


def _sanitize_custom_addon_repos(value: Any) -> list:
    """사용자 등록 GitHub 애드온 저장소 목록 정리: [{repo, name, added_at, auto_registered}] 만 남긴다."""
    if not isinstance(value, (list, tuple)):
        return []
    repo_re = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
    out = []
    seen = set()
    for item in value:
        if isinstance(item, str):
            item = {"repo": item}
        if not isinstance(item, dict):
            continue
        repo = str(item.get("repo") or "").strip()
        if not repo_re.match(repo):
            continue
        repo_lower = repo.lower()
        if repo_lower in seen:
            continue
        seen.add(repo_lower)
        out.append({
            "repo": repo,
            "name": str(item.get("name") or "")[:64],
            "added_at": str(item.get("added_at") or "")[:32],
            "auto_registered": bool(item.get("auto_registered", False)),
        })
    return out[:MAX_CUSTOM_ADDON_REPOS]


def _fold_legacy_addon_settings(data: Dict[str, Any]) -> Dict[str, Any]:
    """v0.10.24~32 에는 OCR 키를 최상위 "ocr_google_api_key" 에 두었다 → addon_settings.ocr.secret_api_key 로 옮긴다.
    다음 저장 때 옛 칸은 파일에서 빠진다(SERVER_CONFIG_KEYS 에 없으므로)."""
    raw = data.get("addon_settings")
    out: Dict[str, Any] = dict(raw) if isinstance(raw, dict) else {}
    legacy = str(data.get("ocr_google_api_key") or "").strip()
    if legacy:
        ocr = dict(out.get("ocr") or {}) if isinstance(out.get("ocr"), dict) else {}
        if not ocr.get("secret_api_key") and not ocr.get("api_key"):
            ocr["secret_api_key"] = legacy   # v0.10.35: 비밀 칸은 secret_ 으로 시작 (규격 v1)
            out["ocr"] = ocr
    return out


def get_server_setting(key: str, default: Any = None) -> Any:
    """Convenience getter for a single server-scoped setting."""
    cfg = load_server_config()
    return cfg.get(key, default)

def get_machine_id() -> str:
    """
    Returns the persistent unique machine identifier for this host installation.
    - If machine_id is already stored in server_config.json, returns it.
    - If not, reads Windows MachineGuid or generates a new UUID, persists it, and returns it.
    - Guarantees 100% stability across network adapters, VPN toggles, and reboots (P2-11).
    """
    global _volatile_machine_id
    cfg = load_server_config()
    existing_id = str(cfg.get("machine_id") or "").strip()
    if existing_id:
        return existing_id

    if is_server_config_io_locked():
        if _volatile_machine_id:
            return _volatile_machine_id
        generated_volatile = ""
        if os.name == "nt":
            try:
                import winreg
                with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Cryptography") as key:
                    val, _ = winreg.QueryValueEx(key, "MachineGuid")
                    if val:
                        generated_volatile = f"win_{str(val).strip()}"
            except Exception as e:
                logger.debug("[ServerConfig] MachineGuid lookup skipped: %s", e)
        if not generated_volatile:
            import uuid
            generated_volatile = f"node_{uuid.uuid4().hex[:16]}"
        _volatile_machine_id = generated_volatile
        return _volatile_machine_id

    generated_id = ""
    if os.name == "nt":
        try:
            import winreg
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Cryptography") as key:
                val, _ = winreg.QueryValueEx(key, "MachineGuid")
                if val:
                    generated_id = f"win_{str(val).strip()}"
        except Exception:
            pass

    if not generated_id:
        import uuid
        generated_id = f"node_{uuid.uuid4().hex[:16]}"

    try:
        save_server_config({"machine_id": generated_id})
    except Exception as e:
        logger.error(f"[ServerConfig] Warning: Failed to persist machine_id: {e}")
    return generated_id


# ==============================================================================
# Remote Archive Mode, Role Permissions & Model-3 Access Key Helpers (P0)
# ==============================================================================

def _parse_env_bool(name: str) -> Optional[bool]:
    raw = os.environ.get(name)
    if raw is None:
        return None
    s = str(raw).strip().lower()
    if s in ("1", "true", "yes", "on"):
        return True
    if s in ("0", "false", "no", "off"):
        return False
    return None


def is_remote_archive_mode_enabled() -> bool:
    """서고 모드 활성화 여부 (환경변수 PAPERDANA_REMOTE_ARCHIVE_MODE 우선)."""
    env_val = _parse_env_bool("PAPERDANA_REMOTE_ARCHIVE_MODE")
    if env_val is not None:
        return env_val
    try:
        return bool(get_server_setting("remote_archive_mode", False))
    except Exception:
        return False


def is_dedicated_server_mode_enabled() -> bool:
    """전용 서버 모드 활성화 여부 (환경변수 PAPERDANA_DEDICATED_SERVER > 설정 > Docker 기본 True)."""
    env_val = _parse_env_bool("PAPERDANA_DEDICATED_SERVER")
    if env_val is not None:
        return env_val
    try:
        cfg = load_server_config()
        if bool(cfg.get("dedicated_server_mode", False)):
            return True
    except Exception as exc:
        logger.debug("[ServerConfig] dedicated_server_mode lookup skipped: %s", exc)
    if os.environ.get("PAPERDANA_DOCKER") == "1":
        return True
    try:
        if Path("/.dockerenv").exists():
            return True
    except OSError as exc:
        logger.debug("[ServerConfig] dockerenv probe skipped: %s", exc)
    return False


def get_role_permissions() -> Dict[str, Dict[str, bool]]:
    try:
        from backend.services.permissions import sanitize_role_permissions
        return sanitize_role_permissions(get_server_setting("role_permissions", {}))
    except Exception:
        return {}


def get_admin_token_gen() -> int:
    try:
        gv = int(get_server_setting("admin_token_gen", 1) or 1)
        return gv if gv >= 1 else 1
    except Exception:
        return 1


def get_or_create_key_pepper() -> str:
    """access_keys 지문 계산용 서버 전용 비밀 pepper를 반환(없으면 1회 생성·저장)."""
    cfg = load_server_config()
    pepper = str(cfg.get("key_pepper") or "").strip()
    if pepper:
        return pepper
    from backend.services.permissions import generate_key_pepper
    new_pepper = generate_key_pepper()
    if not is_server_config_io_locked():
        try:
            save_server_config({"key_pepper": new_pepper})
        except Exception as exc:
            logger.warning("[ServerConfig] Failed persisting key_pepper: %s", exc)
    return new_pepper


def get_virtual_env_access_keys() -> list:
    """환경변수(PAPERDANA_EDITOR_TOKEN / PAPERDANA_VIEWER_TOKEN)로 주입된 가상 키 목록."""
    out = []
    editor_tok = str(os.environ.get("PAPERDANA_EDITOR_TOKEN") or "").strip()
    if editor_tok and editor_tok not in ("****", IO_ERROR_LOCKED_TOKEN):
        out.append({
            "id": "__env_editor__",
            "label": "환경변수 (편집자)",
            "role": "editor",
            "secret": editor_tok,
            "created_at": "",
            "last_used_at": "",
            "source": "env",
            "readonly": True,
        })
    viewer_tok = str(os.environ.get("PAPERDANA_VIEWER_TOKEN") or "").strip()
    if viewer_tok and viewer_tok not in ("****", IO_ERROR_LOCKED_TOKEN):
        out.append({
            "id": "__env_viewer__",
            "label": "환경변수 (열람자)",
            "role": "viewer",
            "secret": viewer_tok,
            "created_at": "",
            "last_used_at": "",
            "source": "env",
            "readonly": True,
        })
    return out


def has_any_access_keys() -> bool:
    if get_virtual_env_access_keys():
        return True
    try:
        keys = get_server_setting("access_keys", [])
        return bool(isinstance(keys, list) and len(keys) > 0)
    except Exception:
        return False


def _get_fingerprint_map(cfg: Dict[str, Any]) -> Dict[str, Dict[str, Any]]:
    global _KEY_FINGERPRINT_CACHE_KEY, _KEY_FINGERPRINT_MAP
    keys = cfg.get("access_keys") or []
    pepper = str(cfg.get("key_pepper") or "")
    key_sig = tuple(
        (str(item.get("id") or ""), str(item.get("fingerprint") or ""))
        for item in keys
        if isinstance(item, dict)
    )
    with _server_config_lock:
        cache_key = (_cached_server_config_gen, _cached_server_config_key, pepper, key_sig)
        with _KEY_FINGERPRINT_CACHE_LOCK:
            if _KEY_FINGERPRINT_CACHE_KEY == cache_key:
                return dict(_KEY_FINGERPRINT_MAP)
            mapping: Dict[str, Dict[str, Any]] = {}
            for item in keys:
                if isinstance(item, dict):
                    fp = str(item.get("fingerprint") or "").strip()
                    if fp:
                        mapping[fp] = dict(item)
            _KEY_FINGERPRINT_MAP = mapping
            _KEY_FINGERPRINT_CACHE_KEY = cache_key
            return dict(_KEY_FINGERPRINT_MAP)


def match_access_key(candidate: str, *, touch_last_used: bool = False) -> Optional[Dict[str, Any]]:
    """입력된 접속 키 문자열을 환경변수 가상 키 및 저장된 access_keys(O(1) 지문 조회)와 대조한다."""
    import hmac as _hmac
    tok = str(candidate or "").strip()
    if not tok or tok in ("****", IO_ERROR_LOCKED_TOKEN):
        return None

    # 1) 환경변수 가상 키 우선 대조
    for vkey in get_virtual_env_access_keys():
        if _hmac.compare_digest(tok.encode("utf-8"), vkey["secret"].encode("utf-8")):
            return {
                "id": vkey["id"],
                "label": vkey["label"],
                "role": vkey["role"],
                "source": "env",
            }

    # 2) server_config.json access_keys O(1) HMAC 지문 조회 -> scrypt 1회 검증
    cfg = load_server_config()
    keys = cfg.get("access_keys") or []
    if not keys:
        return None

    from backend.services.permissions import compute_key_fingerprint, verify_access_key_secret
    pepper = str(cfg.get("key_pepper") or "").strip()
    matched_entry: Optional[Dict[str, Any]] = None

    if pepper:
        fp = compute_key_fingerprint(tok, pepper)
        fp_map = _get_fingerprint_map(cfg)
        cand_entry = fp_map.get(fp)
        if cand_entry is not None:
            if verify_access_key_secret(
                tok,
                str(cand_entry.get("secret_salt") or ""),
                str(cand_entry.get("secret_hash") or ""),
            ):
                matched_entry = cand_entry

    # 지문이 비어 있는 레거시 항목만 폴백 검사
    if matched_entry is None:
        for item in keys:
            if not isinstance(item, dict) or item.get("fingerprint"):
                continue
            if verify_access_key_secret(
                tok,
                str(item.get("secret_salt") or ""),
                str(item.get("secret_hash") or ""),
            ):
                matched_entry = item
                break

    if matched_entry is None:
        return None

    if touch_last_used and not is_server_config_io_locked():
        try:
            from datetime import datetime, timezone
            now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
            target_id = matched_entry.get("id")
            # Atomic read-modify-write under _server_config_lock so concurrent key add/revoke is never lost (DB-03)
            with _server_config_lock:
                if not is_server_config_io_locked():
                    latest_cfg = load_server_config()
                    latest_keys = latest_cfg.get("access_keys") or []
                    updated_keys = []
                    changed = False
                    for item in latest_keys:
                        copied = dict(item)
                        if copied.get("id") == target_id and copied.get("last_used_at") != now_iso:
                            copied["last_used_at"] = now_iso
                            changed = True
                        updated_keys.append(copied)
                    if changed:
                        save_server_config({"access_keys": updated_keys})
        except Exception as exc:
            logger.debug("[ServerConfig] last_used_at update skipped: %s", exc)

    return {
        "id": str(matched_entry.get("id") or ""),
        "label": str(matched_entry.get("label") or ""),
        "role": str(matched_entry.get("role") or "viewer"),
        "source": "config",
    }


def is_access_key_alive(key_id: str) -> Optional[Dict[str, Any]]:
    """key_id 가 현재 살아있는지 확인하고 최신 메타({id, label, role})를 반환한다."""
    kid = str(key_id or "").strip()
    if not kid:
        return None
    for vkey in get_virtual_env_access_keys():
        if vkey["id"] == kid:
            return {"id": kid, "label": vkey["label"], "role": vkey["role"], "source": "env"}
    cfg = load_server_config()
    for item in cfg.get("access_keys") or []:
        if isinstance(item, dict) and str(item.get("id") or "") == kid:
            return {
                "id": kid,
                "label": str(item.get("label") or ""),
                "role": str(item.get("role") or "viewer"),
                "source": "config",
            }
    return None


MAX_SHARED_LIBRARIES = 128


def _sanitize_shared_library_ids(raw: Any) -> list:
    if not isinstance(raw, (list, tuple, set)):
        return []
    out = []
    seen = set()
    for item in raw:
        s = str(item or "").strip()
        if not s or len(s) > 128 or "\x00" in s or "\n" in s or "\r" in s:
            continue
        if s in seen:
            continue
        seen.add(s)
        out.append(s)
        if len(out) >= MAX_SHARED_LIBRARIES:
            break
    return out


def is_env_share_all_libraries() -> bool:
    """PAPERDANA_SHARED_LIBRARIES='*' 환경변수 설정 시 등록된 모든 서재를 원격 공유한다."""
    return (os.environ.get("PAPERDANA_SHARED_LIBRARIES") or "").strip() == "*"


def get_env_shared_library_ids() -> Optional[list]:
    """PAPERDANA_SHARED_LIBRARIES 환경변수가 명시된 경우 해당 ID 목록을 반환한다."""
    raw = (os.environ.get("PAPERDANA_SHARED_LIBRARIES") or "").strip()
    if not raw or raw == "*":
        return None
    parts = [p.strip() for p in raw.split(",") if p.strip()]
    return _sanitize_shared_library_ids(parts)


def get_effective_shared_library_ids(
    registered_ids: set,
    default_library_id: str = "",
) -> list:
    """현재 서버에서 원격 비관리자에게 공유 ON 된 유효 서재 ID 목록을 반환한다.

    하위 호환 규칙:
    - PAPERDANA_SHARED_LIBRARIES='*' → 등록된 모든 서재
    - PAPERDANA_SHARED_LIBRARIES='id1,id2' → 명시 목록 ∩ 등록 서재
    - shared_libraries_migrated=True (명시 설정 완료) → shared_library_ids ∩ 등록 서재 (빈 목록 허용 = 0개 공유)
    - shared_libraries_migrated=False 이고 shared_library_ids=[] (미설정/업그레이드 직후) →
      기존 단일 서재 호환을 위해 default_library_id 1개만 암묵 공유 (다른 개인 서재 미노출).
    """
    reg = {str(x).strip() for x in (registered_ids or ()) if str(x).strip()}
    if not reg:
        return []

    if is_env_share_all_libraries():
        return sorted(reg)

    env_ids = get_env_shared_library_ids()
    if env_ids is not None:
        return [lid for lid in env_ids if lid in reg]

    cfg = load_server_config()
    explicit = _sanitize_shared_library_ids(cfg.get("shared_library_ids"))
    migrated = bool(cfg.get("shared_libraries_migrated", False))
    if migrated or explicit:
        return [lid for lid in explicit if lid in reg]

    # Pre-migration compatibility: expose only the current default library
    def_id = str(default_library_id or "").strip()
    if def_id and def_id in reg:
        return [def_id]
    return []


def set_library_shared(
    library_id: str,
    shared: bool,
    *,
    registered_ids: Optional[set] = None,
    default_library_id: str = "",
) -> list:
    """특정 서재의 원격 공유 ON/OFF를 server_config.json에 원자적으로 반영한다."""
    lid = str(library_id or "").strip()
    if not lid:
        raise ValueError("유효한 서재 ID가 필요합니다.")

    with _server_config_lock:
        cfg = load_server_config()
        migrated = bool(cfg.get("shared_libraries_migrated", False))
        cur_list = _sanitize_shared_library_ids(cfg.get("shared_library_ids"))

        # 최초 1회 토글 시 기존 암묵 공유 상태(default_library_id)를 초기 시드로 계승
        if not migrated and not cur_list and default_library_id:
            if registered_ids is None or default_library_id in registered_ids:
                cur_list = [default_library_id]

        if shared:
            if lid not in cur_list:
                cur_list.append(lid)
        else:
            cur_list = [x for x in cur_list if x != lid]

        if registered_ids is not None:
            cur_list = [x for x in cur_list if x in registered_ids]

        saved = save_server_config({
            "shared_library_ids": cur_list,
            "shared_libraries_migrated": True,
        })
        return _sanitize_shared_library_ids(saved.get("shared_library_ids"))




