import logging
import json
import os
import re
import sys
import tempfile
import threading
import uuid
import contextvars
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Dict, Any, List, Optional, Tuple
from backend.library_runtime import DynamicLibraryWriteLock

logger = logging.getLogger("paperdana.config")

# Paperdana Application Root (Where backend/, static/, scripts/ live)
APP_DIR = Path(__file__).resolve().parent.parent


def is_dev_workspace(app_dir: Path = APP_DIR) -> bool:
    """True when running from `<workspace>/app` alongside `<workspace>/dev`."""
    try:
        resolved = app_dir.resolve()
        return resolved.name == "app" and (resolved.parent / "dev").is_dir() and (resolved.parent / ".git").exists()
    except OSError:
        return False


_DISPLAY_VERSION_RE = re.compile(r"^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$")


def should_hide_debug_ui(app_dir: Path = APP_DIR) -> bool:
    """개발 워크스페이스/샌드박스에서 PAPERDANA_HIDE_DEBUG_UI=1 일 때만 디버그 배지 표시를 숨긴다."""
    if not (is_dev_workspace(app_dir) or os.environ.get("PAPERDANA_DEV_SANDBOX") == "1"):
        return False
    return os.environ.get("PAPERDANA_HIDE_DEBUG_UI") == "1"


def get_display_version(actual_version: str, app_dir: Path = APP_DIR) -> str:
    """개발 워크스페이스/샌드박스 전용 표시 버전 오버라이드(PAPERDANA_DISPLAY_VERSION).
    배포 환경(프로덕션)에서는 절대 동작하지 않는다.
    """
    if not (is_dev_workspace(app_dir) or os.environ.get("PAPERDANA_DEV_SANDBOX") == "1"):
        return actual_version
    raw = (os.environ.get("PAPERDANA_DISPLAY_VERSION") or "").strip().lstrip("vV")
    if raw and _DISPLAY_VERSION_RE.fullmatch(raw):
        return raw
    return actual_version


def _has_msix_package_identity() -> bool:
    """Windows MSIX(패키지 ID) 컨텍스트에서 실행 중인지 Win32 API로 판별한다."""
    if sys.platform != "win32":
        return False
    try:
        import ctypes

        length = ctypes.c_uint32(0)
        rc = ctypes.windll.kernel32.GetCurrentPackageFullName(ctypes.byref(length), None)
        # 0 = ERROR_SUCCESS, 122 = ERROR_INSUFFICIENT_BUFFER (패키지 ID 존재)
        # 15700 = APPMODEL_ERROR_NO_PACKAGE (비패키지 일반 실행)
        return rc in (0, 122)
    except Exception:
        return False


def _find_store_channel_marker(app_dir: Path = APP_DIR) -> Optional[Path]:
    for name in ("store_channel.json", ".store_channel"):
        candidate = app_dir / name
        if candidate.is_file():
            return candidate
    return None


def _read_store_channel_metadata(app_dir: Path = APP_DIR) -> Dict[str, str]:
    """MSIX 패키지 루트의 `store_channel.json`(또는 `.store_channel`) 마커 파일을 읽는다."""
    marker = _find_store_channel_marker(app_dir)
    if marker is None:
        return {}
    try:
        raw = marker.read_text(encoding="utf-8").strip()
        if not raw:
            return {"channel": "msstore"}
        if raw.startswith("{"):
            parsed = json.loads(raw)
            if isinstance(parsed, dict):
                return {str(k).strip().lower(): str(v).strip() for k, v in parsed.items() if v is not None}
        out: Dict[str, str] = {"channel": "msstore"}
        for line in raw.splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            out[k.strip().lower()] = v.strip()
        return out
    except Exception:
        return {"channel": "msstore"}


def get_distribution_channel(app_dir: Path = APP_DIR) -> str:
    """현재 실행 배포 채널을 반환한다: 'msstore' | 'docker' | 'direct'."""
    env_ch = (os.environ.get("PAPERDANA_DISTRIBUTION_CHANNEL") or "").strip().lower()
    if env_ch in ("msstore", "store", "msix"):
        return "msstore"
    if env_ch == "docker":
        return "docker"
    if env_ch in ("direct", "standalone", "github"):
        return "direct"

    if _find_store_channel_marker(app_dir) is not None:
        return "msstore"
    if _has_msix_package_identity():
        return "msstore"
    if Path("/.dockerenv").exists() or os.environ.get("PAPERDANA_DOCKER") == "1":
        return "docker"
    return "direct"


def is_store_distribution(app_dir: Path = APP_DIR) -> bool:
    """Microsoft Store(MSIX) 배포판 여부."""
    return get_distribution_channel(app_dir) == "msstore"


def get_store_product_id(app_dir: Path = APP_DIR) -> str:
    """Microsoft Store Product ID (Partner Center 발급값, 미설정 시 빈 문자열)."""
    raw = (os.environ.get("PAPERDANA_STORE_PRODUCT_ID") or "").strip()
    if not raw:
        meta = _read_store_channel_metadata(app_dir)
        raw = meta.get("product_id", "")
    cleaned = "".join(ch for ch in raw if ch.isalnum())
    return cleaned if 8 <= len(cleaned) <= 24 else ""


def get_store_pdp_url(app_dir: Path = APP_DIR) -> str:
    """Microsoft Store 앱 페이지 딥링크 (`ms-windows-store://pdp/?productid=...`)."""
    pid = get_store_product_id(app_dir)
    return f"ms-windows-store://pdp/?productid={pid}" if pid else ""


def get_user_documents_dir() -> Path:
    """Resolves the user's real Documents directory (Windows Shell Known Folder FOLDERID_Documents aware)."""
    if sys.platform == "win32":
        try:
            import ctypes
            from ctypes import wintypes

            class _GUID(ctypes.Structure):
                _fields_ = [
                    ("Data1", wintypes.DWORD),
                    ("Data2", wintypes.WORD),
                    ("Data3", wintypes.WORD),
                    ("Data4", ctypes.c_ubyte * 8),
                ]

            # FOLDERID_Documents = {FDD39AD0-238F-46AF-ADB4-6C85480369C7}
            folder_id = _GUID(
                0xFDD39AD0,
                0x238F,
                0x46AF,
                (ctypes.c_ubyte * 8)(0xAD, 0xB4, 0x6C, 0x85, 0x48, 0x03, 0x69, 0xC7),
            )
            path_ptr = ctypes.c_wchar_p()
            hr = ctypes.windll.shell32.SHGetKnownFolderPath(
                ctypes.byref(folder_id), 0, None, ctypes.byref(path_ptr)
            )
            try:
                if hr == 0 and path_ptr.value:
                    return Path(path_ptr.value)
            finally:
                if path_ptr:
                    ctypes.windll.ole32.CoTaskMemFree(path_ptr)
        except Exception as exc:
            logger.debug("[Config] SHGetKnownFolderPath fallback to ~/Documents: %s", exc)
    return Path.home() / "Documents"


def resolve_default_host_config_dir(app_dir: Path = APP_DIR) -> Path:
    """Resolves per-machine host_config directory (`%LOCALAPPDATA%\\Paperdana\\host_config` or `dev/runtime/host_config`)."""
    env_dir = (os.environ.get("PAPERDANA_HOST_CONFIG_DIR") or "").strip()
    if env_dir:
        return Path(env_dir).resolve()
    if is_dev_workspace(app_dir):
        return (app_dir.resolve().parent / "dev" / "runtime" / "host_config").resolve()
    if sys.platform == "win32":
        local_app_data = (os.environ.get("LOCALAPPDATA") or "").strip()
        base = Path(local_app_data) if local_app_data else (Path.home() / "AppData" / "Local")
        return (base / "Paperdana" / "host_config").resolve()
    if sys.platform == "darwin":
        return (Path.home() / "Library" / "Application Support" / "Paperdana" / "host_config").resolve()
    xdg = (os.environ.get("XDG_DATA_HOME") or "").strip()
    base = Path(xdg) if xdg else (Path.home() / ".local" / "share")
    return (base / "Paperdana" / "host_config").resolve()


def _read_configured_default_libraries_dir(app_dir: Path) -> str:
    """host_config/server_config.json 의 default_libraries_dir 설정을 안전하게 읽는다."""
    try:
        cfg_file = Path(
            os.environ.get(
                "PAPERDANA_SERVER_CONFIG_FILE",
                str(resolve_default_host_config_dir(app_dir) / "server_config.json"),
            )
        )
        if not cfg_file.is_file():
            return ""
        raw = json.loads(cfg_file.read_text(encoding="utf-8"))
        if not isinstance(raw, dict):
            return ""
        val = str(raw.get("default_libraries_dir") or "").strip()
        if not val or "\x00" in val or "\n" in val or "\r" in val:
            return ""
        p = Path(val)
        if not p.is_absolute():
            return ""
        return str(p.resolve())
    except Exception as exc:
        logger.debug("[Config] default_libraries_dir read skipped: %s", exc)
        return ""


def resolve_default_libraries_dir(app_dir: Path = APP_DIR) -> Path:
    """Resolves default library hub container (`<Documents>\\Paperdana` or configured default_libraries_dir)."""
    env_dir = (os.environ.get("PAPERDANA_LIBRARIES_DIR") or "").strip()
    if env_dir:
        return Path(env_dir).resolve()
    if is_dev_workspace(app_dir):
        return (app_dir.resolve().parent / "dev" / "runtime" / "libraries").resolve()
    configured = _read_configured_default_libraries_dir(app_dir)
    if configured:
        return Path(configured)
    return (get_user_documents_dir() / "Paperdana").resolve()


HOST_CONFIG_DIR = resolve_default_host_config_dir(APP_DIR)
STATE_FILE_PATH = Path(os.environ.get("PAPERDANA_STATE_FILE", os.environ.get("PAPERDANA_CONFIG_FILE", str(HOST_CONFIG_DIR / "state.json"))))
SERVER_CONFIG_PATH = Path(os.environ.get("PAPERDANA_SERVER_CONFIG_FILE", str(HOST_CONFIG_DIR / "server_config.json")))
STATIC_DIR = APP_DIR / "static"
# Primary default folder for user libraries (<Documents>/Paperdana in standard installs)
DEFAULT_LIBRARIES_DIR = resolve_default_libraries_dir(APP_DIR)

# Backward compatibility alias
CONFIG_FILE = STATE_FILE_PATH

_config_lock = threading.RLock()
LIBRARY_WRITE_LOCK = DynamicLibraryWriteLock()

_test_isolation_lock = threading.Lock()


def get_test_isolation_dir() -> Optional[Path]:
    """TST-01: 테스트 실행(PAPERDANA_TESTING=1) 중에는 호스트 설정 파일을 프로세스 전용 임시 디렉터리로 격리한다.

    경로 환경변수(PAPERDANA_STATE_FILE / PAPERDANA_CONFIG_FILE / PAPERDANA_SERVER_CONFIG_FILE)를
    명시하지 않은 테스트가 실제 host_config/ 의 접속 비밀번호·GitHub 토큰·포트를 덮어쓰는 사고를 막는다.
    운영 환경에서는 PAPERDANA_TESTING 을 설정하지 않으므로 None 을 반환한다.
    """
    if os.environ.get("PAPERDANA_TESTING") != "1":
        return None
    with _test_isolation_lock:
        tmp = os.environ.get("PAPERDANA_TEST_TMPDIR")
        if not tmp:
            tmp = tempfile.mkdtemp(prefix="paperdana-test-hostcfg-")
            os.environ["PAPERDANA_TEST_TMPDIR"] = tmp
    path = Path(tmp)
    path.mkdir(parents=True, exist_ok=True)
    return path


def utc_db_timestamp() -> str:
    """DB 시각 컬럼용 UTC 문자열 — SQLite CURRENT_TIMESTAMP 와 같은 'YYYY-MM-DD HH:MM:SS' 형식 (DAT-03)."""
    from datetime import timezone
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


def get_state_path() -> Path:
    """Returns the resolved Path for host runtime state (state.json)."""
    env_file = os.environ.get("PAPERDANA_STATE_FILE") or os.environ.get("PAPERDANA_CONFIG_FILE")
    if env_file:
        return Path(env_file).resolve()
    env_dir = (os.environ.get("PAPERDANA_HOST_CONFIG_DIR") or "").strip()
    if env_dir:
        return (Path(env_dir) / "state.json").resolve()
    isolated = get_test_isolation_dir()
    if isolated is not None:
        return (isolated / "state.json").resolve()
    return (HOST_CONFIG_DIR / "state.json").resolve()


def get_runtime_dir() -> Path:
    """Returns the directory for host runtime files (PID, port, logs), isolated during tests."""
    rt_dir = get_state_path().parent
    try:
        rt_dir.mkdir(parents=True, exist_ok=True)
    except OSError:
        pass
    return rt_dir

def prune_ghost_libraries(state_data: Dict[str, Any]) -> bool:
    """
    Purges ghost libraries (paths that no longer exist on disk) and
    temporary directories (such as unit test artifacts created in tempfile.gettempdir())
    from known_libraries and recent_libraries.
    Returns True if any items were modified or removed.
    """
    if not isinstance(state_data, dict):
        return False

    modified = False
    temp_dir = Path(tempfile.gettempdir()).resolve()
    state_file = get_state_path()
    # Check if we are running against the real host state (not an isolated test state file)
    is_real_host_state = (state_file == (HOST_CONFIG_DIR / "state.json").resolve())

    def is_invalid_path(p_str: Any) -> bool:
        if not p_str or not isinstance(p_str, str):
            return True
        try:
            p = Path(p_str).resolve()
            # 1. Non-existent on disk
            if not p.exists():
                return True
            # 2. Resides in system temp directory (unit test artifacts)
            if is_real_host_state:
                try:
                    if p == temp_dir or p.is_relative_to(temp_dir):
                        return True
                except (ValueError, AttributeError):
                    pass
            return False
        except Exception:
            return True

    # 1. Clean recent_libraries
    recents = state_data.get("recent_libraries", [])
    if isinstance(recents, list):
        clean_recents = [r for r in recents if not is_invalid_path(r)]
        if len(clean_recents) != len(recents):
            state_data["recent_libraries"] = clean_recents
            modified = True

    # 2. Clean current_library if invalid
    curr = state_data.get("current_library")
    if curr and is_invalid_path(curr):
        clean_recents = state_data.get("recent_libraries", [])
        state_data["current_library"] = clean_recents[0] if clean_recents else ""
        modified = True

    # 3. Clean and deduplicate known_libraries
    known = state_data.get("known_libraries", {})
    if isinstance(known, dict):
        clean_known = {}
        path_to_best_id: Dict[str, str] = {}
        for k, v in list(known.items()):
            if isinstance(v, dict) and not is_invalid_path(v.get("path", "")):
                try:
                    norm_path = str(Path(v["path"]).resolve())
                    real_meta = _read_library_meta(Path(norm_path))
                    real_id = str(real_meta.get("id") or "").strip()
                    if not real_id:
                        real_id_file = Path(norm_path) / "data" / "library_id.txt"
                        if real_id_file.exists():
                            try:
                                real_id = real_id_file.read_text(encoding="utf-8").strip()
                            except Exception:
                                real_id = ""

                    if norm_path not in path_to_best_id:
                        path_to_best_id[norm_path] = k
                        clean_known[k] = v
                    else:
                        prev_id = path_to_best_id[norm_path]
                        if real_id and k == real_id and prev_id != real_id:
                            clean_known.pop(prev_id, None)
                            path_to_best_id[norm_path] = k
                            clean_known[k] = v
                            modified = True
                        elif real_id and prev_id == real_id:
                            modified = True
                        else:
                            curr_ls = v.get("last_seen", "")
                            prev_ls = clean_known.get(prev_id, {}).get("last_seen", "")
                            if curr_ls > prev_ls:
                                clean_known.pop(prev_id, None)
                                path_to_best_id[norm_path] = k
                                clean_known[k] = v
                            modified = True
                except Exception:
                    clean_known[k] = v
            else:
                modified = True
        if modified:
            state_data["known_libraries"] = clean_known

    return modified

_STATE_CACHE_KEY: Tuple[str, int, int] = ("", 0, 0)
_STATE_CACHE_DATA: Optional[Dict[str, Any]] = None


def _clone_state_dict(src: Dict[str, Any]) -> Dict[str, Any]:
    out = dict(src)
    if isinstance(src.get("recent_libraries"), list):
        out["recent_libraries"] = list(src["recent_libraries"])
    if isinstance(src.get("known_libraries"), dict):
        out["known_libraries"] = {
            k: (dict(v) if isinstance(v, dict) else v)
            for k, v in src["known_libraries"].items()
        }
    return out


def load_state() -> Dict[str, Any]:
    """
    Loads host runtime state from host_config/state.json.
    Automatically migrates legacy paperdana_config.json if state.json does not exist yet,
    and prunes dead ghost libraries.
    """
    global _STATE_CACHE_KEY, _STATE_CACHE_DATA
    state_file = get_state_path()
    with _config_lock:
        # 1. If state.json exists, check mtime/size cache before disk parse + ghost prune
        if state_file.exists():
            try:
                st = os.stat(str(state_file))
                cur_key = (str(state_file), int(st.st_mtime_ns), int(st.st_size))
                if _STATE_CACHE_DATA is not None and _STATE_CACHE_KEY == cur_key:
                    return _clone_state_dict(_STATE_CACHE_DATA)
            except OSError:
                cur_key = ("", 0, 0)
            try:
                with open(state_file, "r", encoding="utf-8") as f:
                    data = json.load(f)
                    if isinstance(data, dict):
                        if "known_libraries" not in data or not isinstance(data["known_libraries"], dict):
                            data["known_libraries"] = {}
                        if prune_ghost_libraries(data):
                            save_state(data)
                            try:
                                st2 = os.stat(str(state_file))
                                cur_key = (str(state_file), int(st2.st_mtime_ns), int(st2.st_size))
                            except OSError:
                                cur_key = ("", 0, 0)
                        if cur_key[1] > 0:
                            _STATE_CACHE_KEY = cur_key
                            _STATE_CACHE_DATA = _clone_state_dict(data)
                        return data
            except Exception as e:
                logger.error(f"[Config] Error loading {state_file}: {e}")

        # 2. Default empty state
        default_state: Dict[str, Any] = {
            "current_library": "",
            "recent_libraries": [],
            "known_libraries": {}
        }
        return default_state

# Backward compatibility alias
load_config = load_state

def save_state(state_data: Dict[str, Any]) -> None:
    """
    Saves host runtime state to host_config/state.json with thread-safe lock,
    ghost library pruning, and atomic file replacement.
    """
    global _STATE_CACHE_KEY, _STATE_CACHE_DATA
    state_file = get_state_path()
    with _config_lock:
        _STATE_CACHE_KEY = ("", 0, 0)
        _STATE_CACHE_DATA = None
        prune_ghost_libraries(state_data)
        temp_path: Optional[Path] = None
        try:
            state_file.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(
                mode="w",
                encoding="utf-8",
                dir=str(state_file.parent),
                prefix=f"{state_file.stem}.",
                suffix=".tmp",
                delete=False,
            ) as tf:
                temp_path = Path(tf.name)
                json.dump(state_data, tf, ensure_ascii=False, indent=2)
                tf.flush()
            try:
                os.replace(temp_path, state_file)
            except (PermissionError, OSError):
                import shutil
                shutil.copyfile(temp_path, state_file)
                try:
                    temp_path.unlink(missing_ok=True)
                except Exception:
                    pass
        except Exception as e:
            logger.error(f"[Config] Error saving {state_file}: {e}")
            if temp_path is not None:
                try:
                    temp_path.unlink(missing_ok=True)
                except Exception:
                    pass

# Backward compatibility alias
save_config = save_state


def _read_library_meta(lib_path: Path) -> Dict[str, Any]:
    """Reads data/library.json safely; returns empty dict on missing or corrupted JSON."""
    meta_file = lib_path / "data" / "library.json"
    if meta_file.exists() and meta_file.is_file():
        try:
            return json.loads(meta_file.read_text(encoding="utf-8"))
        except Exception:
            return {}
    return {}


def _write_library_meta(lib_path: Path, meta: Dict[str, Any]) -> None:
    """
    Atomically writes data/library.json using NamedTemporaryFile in data/ + os.replace.
    Preserves existing keys while safely recording metadata.
    """
    data_dir = lib_path / "data"
    data_dir.mkdir(parents=True, exist_ok=True)
    meta_file = data_dir / "library.json"
    temp_path: Optional[Path] = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=str(data_dir),
            prefix="library.",
            suffix=".tmp",
            delete=False,
        ) as tf:
            temp_path = Path(tf.name)
            json.dump(meta, tf, ensure_ascii=False, indent=2)
            tf.flush()
        try:
            os.replace(temp_path, meta_file)
        except (PermissionError, OSError):
            import shutil
            shutil.copyfile(temp_path, meta_file)
            try:
                temp_path.unlink(missing_ok=True)
            except Exception as exc:
                logger.debug("[Config] snapshot root resolve check skipped: %s", exc)
    finally:
        if temp_path is not None and temp_path.exists():
            try:
                temp_path.unlink(missing_ok=True)
            except Exception as exc:
                logger.debug("[Config] snapshot root resolve check skipped: %s", exc)

_LIB_META_STAT_CACHE_LOCK = threading.RLock()
_LIB_NAME_CACHE: Dict[str, Tuple[Tuple[int, int, int, int], str]] = {}
_LIB_ID_READONLY_CACHE: Dict[str, Tuple[Tuple[int, int, int, int], str]] = {}
_LIB_PAPERS_COUNT_CACHE: Dict[str, Tuple[Tuple[int, int, int, int, int], int]] = {}


def _stat_mtime_size(p: Path) -> Tuple[int, int]:
    try:
        st = os.stat(str(p))
        return (int(st.st_mtime_ns), int(st.st_size))
    except OSError:
        return (0, 0)


def _library_meta_fingerprint(lib_path: Path) -> Tuple[int, int, int, int]:
    db_m, db_s = _stat_mtime_size(lib_path / "data" / "paperdana.db")
    lj_m, _ = _stat_mtime_size(lib_path / "data" / "library.json")
    cf_m, _ = _stat_mtime_size(lib_path / "config" / "config.json")
    return (db_m, db_s, lj_m, cf_m)


def get_library_name_from_path(lib_path: Path) -> str:
    """
    Reads the display name of a library.
    Priority:
    1. settings table (library_name) in data/paperdana.db
    2. data/library.json (name)
    3. config/config.json (library_name) [legacy fallback & auto-migrated]
    4. Directory name (fallback)
    """
    try:
        cache_key = str(lib_path.resolve())
    except Exception:
        cache_key = str(lib_path)
    fp = _library_meta_fingerprint(lib_path)
    with _LIB_META_STAT_CACHE_LOCK:
        cached = _LIB_NAME_CACHE.get(cache_key)
        if cached and cached[0] == fp:
            return cached[1]

    resolved_name = _read_library_name_from_path_uncached(lib_path)
    with _LIB_META_STAT_CACHE_LOCK:
        if len(_LIB_NAME_CACHE) > 256:
            _LIB_NAME_CACHE.clear()
        _LIB_NAME_CACHE[cache_key] = (fp, resolved_name)
    return resolved_name


def _read_library_name_from_path_uncached(lib_path: Path) -> str:
    try:
        db_file = lib_path / "data" / "paperdana.db"
        if db_file.exists() and db_file.is_file():
            import sqlite3
            conn = None
            cursor = None
            try:
                conn = sqlite3.connect(str(db_file), timeout=2.0)
                cursor = conn.cursor()
                cursor.execute("SELECT value FROM settings WHERE key = 'library_name'")
                row = cursor.fetchone()
                if row and row[0]:
                    val = row[0].strip()
                    if val.startswith('"') and val.endswith('"'):
                        import json
                        try:
                            val = json.loads(val)
                        except Exception:
                            pass
                    if val:
                        return str(val).strip()
            except Exception as exc:
                logger.debug("[Config] snapshot root resolve check skipped: %s", exc)
            finally:
                if cursor:
                    try:
                        cursor.close()
                    except Exception:
                        pass
                if conn:
                    try:
                        conn.close()
                    except Exception:
                        pass
    except Exception:
        pass

    # Priority 2: data/library.json
    lib_json = lib_path / "data" / "library.json"
    if lib_json.exists() and lib_json.is_file():
        try:
            import json
            j_data = json.loads(lib_json.read_text(encoding="utf-8"))
            if j_data.get("name"):
                return str(j_data["name"]).strip()
            if j_data.get("library_name"):
                return str(j_data["library_name"]).strip()
        except Exception:
            pass

    # Priority 3 (Legacy migration): config/config.json
    cfg_file = lib_path / "config" / "config.json"
    if cfg_file.exists() and cfg_file.is_file():
        try:
            import json
            c_data = json.loads(cfg_file.read_text(encoding="utf-8"))
            if c_data.get("library_name"):
                migrated_name = str(c_data["library_name"]).strip()
                try:
                    meta = _read_library_meta(lib_path)
                    lid = meta.get("id") or ""
                    if not lid:
                        id_file = lib_path / "data" / "library_id.txt"
                        if id_file.exists():
                            try:
                                lid = id_file.read_text(encoding="utf-8").strip()
                                id_file.unlink(missing_ok=True)
                            except Exception:
                                lid = ""
                    meta["id"] = lid
                    meta["name"] = migrated_name
                    _write_library_meta(lib_path, meta)
                    cfg_file.unlink(missing_ok=True)
                    cfg_dir = lib_path / "config"
                    if cfg_dir.exists() and not any(cfg_dir.iterdir()):
                        cfg_dir.rmdir()
                except Exception:
                    pass
                return migrated_name
        except Exception:
            pass

    return lib_path.name

def resolve_and_sync_library_id(root: Optional[Path] = None, auto_heal_clones: bool = True) -> str:
    """
    Returns the persistent unique ID for the library, synchronizing it with the central
    registry in `host_config/state.json` (`known_libraries`).

    Auto-heals Cloned Vaults:
    If a library folder was duplicated via OS copy-paste (having the same library.json ID
    as an existing active library on disk), this function detects the clone, retains the
    original library's ID intact, and assigns a freshly generated UUID to the cloned folder.
    
    Auto-updates Renamed/Moved Vaults:
    If the previously registered path for this ID no longer exists on disk, it recognizes
    that the vault was moved or renamed, updates the registry path, and preserves the ID.
    """
    try:
        r = root
        if not r:
            r = _context.root if "_context" in globals() else None
        if not r or not r.exists():
            return ""
        resolved_path = r.resolve()
        resolved_str = str(resolved_path)

        # Fast-path cache for read-only discovery scans (auto_heal_clones=False)
        id_fp: Optional[Tuple[int, int, int, int]] = None
        if not auto_heal_clones:
            lj_m, lj_s = _stat_mtime_size(resolved_path / "data" / "library.json")
            db_m, _ = _stat_mtime_size(resolved_path / "data" / "paperdana.db")
            cfg_m, _ = _stat_mtime_size(get_state_path())
            id_fp = (lj_m, lj_s, db_m, cfg_m)
            if lj_m > 0:
                with _LIB_META_STAT_CACHE_LOCK:
                    cached_id = _LIB_ID_READONLY_CACHE.get(resolved_str)
                    if cached_id and cached_id[0] == id_fp and cached_id[1]:
                        return cached_id[1]

        lib_meta = _read_library_meta(resolved_path)
        candidate_id = str(lib_meta.get("id") or "").strip()

        # Legacy 1-time migration: if library.json lacks ID but legacy library_id.txt exists
        legacy_txt_file = resolved_path / "data" / "library_id.txt"
        if not candidate_id and legacy_txt_file.exists():
            try:
                candidate_id = legacy_txt_file.read_text(encoding="utf-8").strip()
                if candidate_id:
                    # Do not mutate in read-only mode (P1-7)
                    is_ro = False
                    try:
                        if _context.is_setup_completed() and _context.root and _context.root.resolve() == resolved_path and _context.is_read_only():
                            is_ro = True
                    except Exception:
                        pass
                    if not is_ro:
                        lib_meta["id"] = candidate_id
                        if not lib_meta.get("name"):
                            lib_meta["name"] = get_library_name_from_path(resolved_path)
                        _write_library_meta(resolved_path, lib_meta)
                        try:
                            legacy_txt_file.unlink(missing_ok=True)
                        except Exception:
                            pass
            except Exception:
                candidate_id = ""

        cfg = load_config()
        known = cfg.setdefault("known_libraries", {})
        lib_name = get_library_name_from_path(resolved_path)
        now_iso = datetime.now().isoformat()

        if candidate_id:
            if candidate_id in known:
                reg_entry = known[candidate_id]
                reg_path_str = reg_entry.get("path", "")
                reg_path = Path(reg_path_str).resolve() if reg_path_str else None

                if reg_path and reg_path == resolved_path:
                    # Same library: only write config if library display name actually changed
                    if reg_entry.get("name") != lib_name:
                        reg_entry["name"] = lib_name
                        reg_entry["last_seen"] = now_iso
                        save_config(cfg)
                    if not auto_heal_clones and id_fp is not None and id_fp[0] > 0:
                        with _LIB_META_STAT_CACHE_LOCK:
                            if len(_LIB_ID_READONLY_CACHE) > 256:
                                _LIB_ID_READONLY_CACHE.clear()
                            _LIB_ID_READONLY_CACHE[resolved_str] = (id_fp, candidate_id)
                    return candidate_id
                else:
                    # Path mismatch! Check if the registered path still exists on disk
                    reg_alive = bool(
                        reg_path
                        and reg_path.exists()
                        and (reg_path / "data" / "paperdana.db").exists()
                    )
                    if reg_alive:
                        # Original library is still alive! This is a CLONED copy!
                        if auto_heal_clones:
                            # 서재가 읽기 전용 상태일 때는 메타데이터를 변경하지 않음 (P1-7 준수)
                            try:
                                if _context.is_setup_completed() and _context.root and _context.root.resolve() == resolved_path and _context.is_read_only():
                                    return candidate_id
                            except Exception:
                                pass
                            new_id = f"lib_{uuid.uuid4().hex[:12]}"
                            lib_meta["id"] = new_id
                            lib_meta["name"] = lib_name
                            _write_library_meta(resolved_path, lib_meta)
                            legacy_txt_file = resolved_path / "data" / "library_id.txt"
                            if legacy_txt_file.exists():
                                try:
                                    legacy_txt_file.unlink(missing_ok=True)
                                except Exception:
                                    pass
                            known[new_id] = {
                                "path": resolved_str,
                                "name": lib_name,
                                "cloned_from": candidate_id,
                                "last_seen": now_iso
                            }
                            save_config(cfg)
                            logger.info(f"[Config] Cloned vault detected at {resolved_str}. Assigned new ID: {new_id} (original ID {candidate_id} retained by {reg_path_str})")
                            return new_id
                        else:
                            return candidate_id
                    else:
                        # Original path no longer exists! The vault was MOVED or RENAMED.
                        reg_entry["path"] = resolved_str
                        reg_entry["name"] = lib_name
                        reg_entry["last_seen"] = now_iso
                        save_config(cfg)
                        logger.info(f"[Config] Moved/renamed vault detected. Updated registry path for {candidate_id} to {resolved_str}")
                        return candidate_id
            else:
                # candidate_id not in registry yet: register it
                known[candidate_id] = {
                    "path": resolved_str,
                    "name": lib_name,
                    "last_seen": now_iso
                }
                save_config(cfg)
                return candidate_id

        # No candidate_id yet (brand new library)
        try:
            if _context.is_setup_completed() and _context.root and _context.root.resolve() == resolved_path and _context.is_read_only():
                return "lib_default"
            # 초기 설정 완료 전, 실물 DB(data/paperdana.db)가 아직 없는 미생성 경로에는
            # 빈 data/ 폴더와 library.json을 미리 만들지 않는다.
            if not _context.is_setup_completed() and not (resolved_path / "data" / "paperdana.db").is_file():
                return ""
        except Exception:
            pass
        new_id = f"lib_{uuid.uuid4().hex[:12]}"
        lib_meta["id"] = new_id
        lib_meta["name"] = lib_name
        _write_library_meta(resolved_path, lib_meta)
        legacy_txt_file = resolved_path / "data" / "library_id.txt"
        if legacy_txt_file.exists():
            try:
                legacy_txt_file.unlink(missing_ok=True)
            except Exception as exc:
                logger.debug("[Config] snapshot root resolve check skipped: %s", exc)
        known[new_id] = {
            "path": resolved_str,
            "name": lib_name,
            "last_seen": now_iso
        }
        save_config(cfg)
        return new_id
    except Exception as e:
        logger.error(f"[Config] Error resolving library ID: {e}")
        try:
            r = root or (_context.root if "_context" in globals() else None)
            if r:
                import hashlib
                return f"lib_{hashlib.sha256(str(r.resolve()).encode()).hexdigest()[:12]}"
            return "lib_default"
        except Exception:
            return "lib_default"

def get_or_create_library_id(root: Optional[Path] = None) -> str:
    """Returns persistent unique ID for library (context-aware for per-request multi-library)."""
    if root is None and "_context" in globals():
        snap = _request_snapshot.get() if "_request_snapshot" in globals() else None
        if snap is not None:
            if snap.library_id:
                return snap.library_id
            try:
                if snap.root.resolve() != _context.root.resolve():
                    return resolve_and_sync_library_id(snap.root)
            except Exception as exc:
                logger.debug("[Config] snapshot root resolve check skipped: %s", exc)
        with _context._lock:
            if _context._cached_id:
                return _context._cached_id
            lib_id = resolve_and_sync_library_id(_context.root)
            if lib_id:
                _context._cached_id = lib_id
            return lib_id
    return resolve_and_sync_library_id(root)


def get_default_library_id() -> str:
    """Returns the host's default (global) active library ID, ignoring per-request snapshot binding."""
    if "_context" not in globals():
        return ""
    with _context._lock:
        if _context._cached_id:
            return _context._cached_id
        if not (_context.root / "data" / "paperdana.db").exists():
            return ""
        lib_id = resolve_and_sync_library_id(_context.root)
        if lib_id:
            _context._cached_id = lib_id
        return lib_id


def get_all_registered_libraries() -> Dict[str, Path]:
    """Returns {library_id: resolved_path} for all valid registered/discovered libraries on this host."""
    out: Dict[str, Path] = {}
    seen_paths: set = set()

    def _try_add(p: Path, hint_id: str = "") -> None:
        try:
            res = p.resolve()
        except Exception:
            return
        res_s = str(res)
        if res_s in seen_paths:
            return
        db_f = res / "data" / "paperdana.db"
        if not (db_f.exists() and db_f.is_file()):
            return
        seen_paths.add(res_s)
        lid = resolve_and_sync_library_id(res, auto_heal_clones=False) or hint_id
        if lid and lid not in out:
            out[lid] = res

    if "_context" in globals() and is_library_setup_completed():
        _try_add(_context.root, _context._cached_id or "")

    try:
        cfg = load_config()
        curr = cfg.get("current_library")
        if curr:
            _try_add(Path(curr))
        for r_str in cfg.get("recent_libraries", []):
            if r_str:
                _try_add(Path(r_str))
        known = cfg.get("known_libraries", {})
        if isinstance(known, dict):
            for k_id, k_info in known.items():
                if isinstance(k_info, dict) and k_info.get("path"):
                    _try_add(Path(k_info["path"]), str(k_id))
    except Exception as exc:
        logger.debug("[Config] registered libraries state scan skipped: %s", exc)

    try:
        for d in scan_libraries_in_dir(DEFAULT_LIBRARIES_DIR):
            if d.get("path"):
                _try_add(Path(d["path"]), str(d.get("id") or ""))
    except Exception as exc:
        logger.debug("[Config] registered libraries hub scan skipped: %s", exc)

    return out

def _read_library_papers_count_from_db(db_file: Path) -> Optional[int]:
    """Reads active (non-trashed) paper count directly from data/paperdana.db."""
    if not (db_file.exists() and db_file.is_file()):
        return None
    import sqlite3
    conn = None
    try:
        conn = sqlite3.connect(str(db_file), timeout=2.0)
        conn.execute("PRAGMA query_only = ON")
        cursor = conn.cursor()
        cursor.execute("SELECT COUNT(*) FROM papers WHERE (is_deleted = 0 OR is_deleted IS NULL)")
        row = cursor.fetchone()
        return int(row[0]) if row and row[0] is not None else 0
    except Exception:
        return None
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception as exc:
                logger.debug("[Config] snapshot root resolve check skipped: %s", exc)


def get_library_papers_count(lib_path: Path) -> int:
    """
    Returns active (non-trashed) paper count for a library directory.
    Queries data/paperdana.db (excluding is_deleted = 1 trash items) with DB+WAL stat caching,
    and falls back to counting .pdf files in papers/ only when the DB cannot be read.
    """
    db_file = lib_path / "data" / "paperdana.db"
    wal_file = lib_path / "data" / "paperdana.db-wal"
    papers_dir = lib_path / "papers"
    try:
        cache_key = str(lib_path.resolve())
    except Exception:
        cache_key = str(lib_path)

    db_m, db_s = _stat_mtime_size(db_file)
    wal_m, wal_s = _stat_mtime_size(wal_file)
    p_m, _ = _stat_mtime_size(papers_dir)
    fp = (db_m, db_s, wal_m, wal_s, p_m)

    with _LIB_META_STAT_CACHE_LOCK:
        cached = _LIB_PAPERS_COUNT_CACHE.get(cache_key)
        if cached and cached[0] == fp:
            return cached[1]

    count = _read_library_papers_count_from_db(db_file)
    if count is None:
        count = 0
        if papers_dir.exists() and papers_dir.is_dir():
            try:
                p_key = str(papers_dir.resolve())
                count = sum(
                    1 for entry in os.scandir(p_key)
                    if entry.is_file() and entry.name.lower().endswith(".pdf")
                )
            except Exception:
                count = 0

    with _LIB_META_STAT_CACHE_LOCK:
        if len(_LIB_PAPERS_COUNT_CACHE) > 256:
            _LIB_PAPERS_COUNT_CACHE.clear()
        _LIB_PAPERS_COUNT_CACHE[cache_key] = (fp, count)
    return count


def scan_libraries_in_dir(target_dir: Path) -> List[Dict[str, Any]]:
    """
    Scans a hub directory (e.g. <Documents>/Paperdana) for valid individual libraries.
    A valid library must have `data/paperdana.db` inside it.
    """
    results: List[Dict[str, Any]] = []
    if not target_dir.exists() or not target_dir.is_dir():
        return results

    try:
        for item in sorted(target_dir.iterdir(), key=lambda x: x.name.lower()):
            if not item.is_dir():
                continue
            db_file = item / "data" / "paperdana.db"
            if db_file.exists() and db_file.is_file():
                lib_id = resolve_and_sync_library_id(item, auto_heal_clones=False)
                lib_name = get_library_name_from_path(item)
                papers_count = get_library_papers_count(item)

                results.append({
                    "id": lib_id,
                    "name": lib_name,
                    "path": str(item.resolve()),
                    "papers_count": papers_count,
                    "exists": True,
                    "has_db": True
                })
    except Exception as e:
        logger.error(f"[Config] Error scanning directory {target_dir}: {e}")

    return results

def inspect_folder_type(target_path: Path) -> Dict[str, Any]:
    """
    Inspects whether a target folder is:
    - 'library' (Type A: single library root with data/paperdana.db)
    - 'hub' (Type B: libraries hub containing 1 or more Type A libraries)
    - 'plain' (Type C: plain folder that can be initialized as a new library)
    """
    try:
        p = target_path.resolve()
        if not p.exists():
            return {"status": "not_found", "path": str(p), "type": "none"}
        if not p.is_dir():
            return {"status": "not_a_directory", "path": str(p), "type": "none"}

        # Check Type A (Single Library)
        db_file = p / "data" / "paperdana.db"
        if db_file.exists() and db_file.is_file():
            count = get_library_papers_count(p)
            return {
                "status": "success",
                "type": "library",
                "name": p.name,
                "path": str(p),
                "papers_count": count
            }

        # Check Type B (Libraries Hub)
        child_libraries = scan_libraries_in_dir(p)
        if child_libraries:
            return {
                "status": "success",
                "type": "hub",
                "name": p.name,
                "path": str(p),
                "child_libraries": child_libraries
            }

        # Type C (Plain folder)
        pdf_count = 0
        try:
            pdf_count = len([f for f in p.iterdir() if f.is_file() and f.suffix.lower() == ".pdf"])
        except Exception:
            pdf_count = 0

        return {
            "status": "success",
            "type": "plain",
            "name": p.name,
            "path": str(p),
            "pdf_count": pdf_count
        }
    except Exception as e:
        return {"status": "error", "path": str(target_path), "detail": str(e), "type": "none"}

def pick_folder_native_sync(initial_dir: str = "") -> Optional[str]:
    """Pop up native desktop folder browser in an isolated subprocess (thread-safe under Uvicorn/tray)."""
    import subprocess

    if sys.platform != "win32" and sys.platform != "darwin" and not os.environ.get("DISPLAY"):
        raise RuntimeError("GUI 디스플레이가 없는 헤드리스 환경에서는 네이티브 폴더 선택기를 사용할 수 없습니다.")

    start_dir = ""
    for candidate in (initial_dir, str(DEFAULT_LIBRARIES_DIR), str(get_user_documents_dir()), str(Path.home())):
        if candidate and Path(candidate).is_dir():
            start_dir = str(Path(candidate))
            break

    if sys.platform == "darwin":
        escaped_dir = start_dir.replace("\\", "\\\\").replace('"', '\\"')
        default_clause = f' default location POSIX file "{escaped_dir}"' if start_dir else ""
        script = (
            'POSIX path of (choose folder with prompt '
            f'"Paperdana 서재 또는 보관소 폴더 선택"{default_clause})'
        )
        try:
            osa_proc = subprocess.run(
                ["osascript", "-e", script],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=300,
            )
            if osa_proc.returncode == 0:
                picked = (osa_proc.stdout or "").strip()
                if picked and picked != "/":
                    picked = picked.rstrip("/")
                return picked or None
            osa_err = (osa_proc.stderr or osa_proc.stdout or "").strip()
            if "-128" in osa_err or "user canceled" in osa_err.lower():
                return None
        except Exception as exc:
            logger.debug("[Config] macOS osascript folder picker fallback to tkinter: %s", exc)

    helper_code = (
        "import sys, tkinter as tk\n"
        "from tkinter import filedialog\n"
        "start_dir = sys.argv[1] if len(sys.argv) > 1 else ''\n"
        "root = tk.Tk()\n"
        "root.withdraw()\n"
        "try:\n"
        "    root.attributes('-topmost', True)\n"
        "except Exception:\n"
        "    pass\n"
        "try:\n"
        "    folder = filedialog.askdirectory(initialdir=start_dir, title='Paperdana 서재 또는 보관소 폴더 선택')\n"
        "finally:\n"
        "    root.destroy()\n"
        "if folder:\n"
        "    sys.stdout.write(folder)\n"
    )
    env = os.environ.copy()
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    env["PYTHONUTF8"] = "1"
    py_bin = Path(sys.executable)
    creation_flags = 0
    if sys.platform == "win32":
        pyw_candidate = py_bin.with_name("pythonw.exe")
        if pyw_candidate.is_file():
            py_bin = pyw_candidate
        else:
            creation_flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    proc = subprocess.run(
        [str(py_bin), "-c", helper_code, start_dir],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=env,
        creationflags=creation_flags,
        timeout=300,
    )
    if proc.returncode != 0:
        err_msg = (proc.stderr or proc.stdout or "").strip() or f"exit code {proc.returncode}"
        raise RuntimeError(f"네이티브 폴더 선택기 실행 실패: {err_msg}")
    folder = (proc.stdout or "").strip()
    return folder if folder else None

class LibraryContext:
    """
    Encapsulates the state and paths of the currently active library.
    Allows dynamic hot-swapping at runtime without restarting the server.
    """
    def __init__(self):
        self._lock = threading.RLock()
        self._cached_id: Optional[str] = None
        self._cached_name: Optional[str] = None
        self._root: Path = self._determine_initial_root()
        self.read_only: bool = False
        self._ensure_paths()

    def invalidate_cache(self) -> None:
        with self._lock:
            self._cached_id = None
            self._cached_name = None
        try:
            from backend.library_runtime import current_runtime
            rt = current_runtime()
            rt.cached_name = None
        except Exception as exc:
            logger.debug("[Config] runtime cached_name reset skipped: %s", exc)
        try:
            snap = _request_snapshot.get()
            if snap is None or snap.root.resolve() == self._root.resolve():
                _request_snapshot.set(None)
        except Exception as exc:
            logger.debug("[Config] request snapshot reset skipped: %s", exc)

    def is_read_only(self) -> bool:
        return bool(self.read_only)

    def set_read_only(self, readonly: bool) -> None:
        self.read_only = bool(readonly)

    def _determine_initial_root(self) -> Path:
        env_root = os.environ.get("PAPERDANA_LIBRARY_ROOT")
        if env_root:
            return Path(env_root).resolve()
        cfg = load_config()
        curr = cfg.get("current_library")
        if curr and curr.strip():
            p = Path(curr).resolve()
            if p.exists() and (p / "data" / "paperdana.db").exists():
                return p

        # Check recents
        recents = cfg.get("recent_libraries", [])
        for r in recents:
            p = Path(r).resolve()
            if p.exists() and (p / "data" / "paperdana.db").exists():
                cfg["current_library"] = str(p)
                save_config(cfg)
                return p

        # TST-01: 테스트 격리 모드에서는 실물 기본 보관소(내 문서\Paperdana 등) 스캔을 건너뛴다.
        isolated = get_test_isolation_dir()
        if isolated is not None:
            return (isolated / "Paperdana" / "내 페이퍼다나 서재").resolve()

        # Check discovered libraries in DEFAULT_LIBRARIES_DIR (<Documents>/Paperdana)
        discovered = scan_libraries_in_dir(DEFAULT_LIBRARIES_DIR)
        if len(discovered) == 1:
            # Auto-heal: Exactly one valid library exists in hub! Reconnect automatically
            single_path = Path(discovered[0]["path"]).resolve()
            cfg["current_library"] = str(single_path)
            if str(single_path) not in recents:
                cfg["recent_libraries"] = [str(single_path)] + recents
            save_config(cfg)
            logger.info(f"[Config] Auto-reconnected to single library in hub: {single_path.name}")
            return single_path

        # Default placeholder reference before onboarding setup
        return (DEFAULT_LIBRARIES_DIR / "내 페이퍼다나 서재").resolve()

    def _ensure_paths(self):
        with self._lock:
            self.root = self._root
            self.papers_dir = self.root / "papers"
            self.attachments_dir = self.root / "attachments"
            self.data_dir = self.root / "data"
            self.db_path = self.data_dir / "paperdana.db"
            self.db_backups_dir = self.data_dir / "db_backups"
            self.thumbnails_dir = self.data_dir / "thumbnails"
            self._cached_id = None
            self._cached_name = None
        try:
            _request_snapshot.set(None)
        except Exception:
            pass

    def is_setup_completed(self) -> bool:
        """Checks if a valid configured library exists with a non-empty database."""
        cfg = load_config()
        curr = cfg.get("current_library")
        if not curr or not curr.strip():
            return False
        p = Path(curr)
        db_file = p / "data" / "paperdana.db"
        try:
            return p.exists() and db_file.exists() and db_file.is_file() and db_file.stat().st_size > 0
        except Exception:
            return False

    def ensure_structure(self, target_root: Optional[Path] = None):
        if get_test_isolation_dir() is None:
            DEFAULT_LIBRARIES_DIR.mkdir(parents=True, exist_ok=True)
        r = target_root or (self.root if self.is_setup_completed() else None)
        if not r:
            # Do NOT create phantom library directories if setup is not finished yet
            return
        (r / "papers").mkdir(parents=True, exist_ok=True)
        (r / "attachments").mkdir(parents=True, exist_ok=True)
        (r / "data").mkdir(parents=True, exist_ok=True)
        (r / "data" / "db_backups").mkdir(parents=True, exist_ok=True)
        (r / "data" / "thumbnails").mkdir(parents=True, exist_ok=True)

    def switch(self, new_root_path: Path) -> Path:
        """Switch the active library to a new root directory."""
        with self._lock:
            resolved = new_root_path.resolve()
            self.ensure_structure(resolved)
            
            # A-01: Ensure library ID is resolved and registered BEFORE switching paths
            new_id = resolve_and_sync_library_id(resolved)
            
            self._root = resolved
            self._cached_id = new_id
            self._cached_name = None  # Reset cached display name
            self._ensure_paths()

            # Update config file
            cfg = load_config()
            root_str = str(resolved)
            cfg["current_library"] = root_str
            
            recents = cfg.get("recent_libraries", [])
            if root_str in recents:
                recents.remove(root_str)
            recents.insert(0, root_str)
            cfg["recent_libraries"] = recents[:10]  # keep top 10
            save_config(cfg)
            
            try:
                bind_request_snapshot()
            except Exception as exc:
                logger.debug("[Config] snapshot root resolve check skipped: %s", exc)

            return resolved

    switch_library = switch

    def remove_recent(self, path_str: str) -> List[str]:
        """Remove a library from recent history."""
        cfg = load_config()
        recents = cfg.get("recent_libraries", [])
        resolved_str = str(Path(path_str).resolve())
        updated = [r for r in recents if str(Path(r).resolve()) != resolved_str]
        cfg["recent_libraries"] = updated
        save_config(cfg)
        return updated

# Global active context
_context = LibraryContext()

@dataclass(frozen=True)
class PathSnapshot:
    """Immutable snapshot of active library paths bound to a single request lifecycle (A-01)."""
    root: Path
    papers_dir: Path
    attachments_dir: Path
    data_dir: Path
    db_path: Path
    db_backups_dir: Path
    thumbnails_dir: Path
    library_id: str

    @classmethod
    def from_context(cls, ctx: "LibraryContext") -> "PathSnapshot":
        with ctx._lock:
            return cls(
                root=ctx.root,
                papers_dir=ctx.papers_dir,
                attachments_dir=ctx.attachments_dir,
                data_dir=ctx.data_dir,
                db_path=ctx.db_path,
                db_backups_dir=ctx.db_backups_dir,
                thumbnails_dir=ctx.thumbnails_dir,
                library_id=ctx._cached_id or "",
            )

_request_snapshot: contextvars.ContextVar[Optional[PathSnapshot]] = \
    contextvars.ContextVar("paperdana_path_snapshot", default=None)

def current_snapshot() -> PathSnapshot:
    """Returns the immutable path snapshot for the current request scope.
    Falls back to a fresh snapshot from _context if called outside of request scope.
    """
    snap = _request_snapshot.get()
    if snap is None:
        snap = PathSnapshot.from_context(_context)
    return snap

def live_snapshot() -> PathSnapshot:
    """_request_snapshot ContextVar를 우회하여 현재 프로세스의 실제 전역 활성 서재 스냅샷을 반환한다 (DAT-P0-01)."""
    return PathSnapshot.from_context(_context)

def bind_request_snapshot() -> None:
    """Binds the active library paths snapshot to the current async request scope."""
    snap = PathSnapshot.from_context(_context)
    _request_snapshot.set(snap)


def set_request_snapshot(snap: Optional[PathSnapshot]) -> None:
    """Sets an explicit PathSnapshot on the current request/worker context."""
    _request_snapshot.set(snap)


def set_request_snapshot_token(snap: Optional[PathSnapshot]) -> contextvars.Token:
    """Sets PathSnapshot and returns a ContextVar reset token."""
    return _request_snapshot.set(snap)


def reset_request_snapshot_token(token: contextvars.Token) -> None:
    """Restores PathSnapshot using a previously obtained ContextVar token."""
    _request_snapshot.reset(token)

def get_library_root() -> Path:
    return current_snapshot().root

def get_papers_dir() -> Path:
    return current_snapshot().papers_dir

def get_attachments_dir() -> Path:
    return current_snapshot().attachments_dir

def get_data_dir() -> Path:
    return current_snapshot().data_dir

def get_db_path() -> Path:
    return current_snapshot().db_path

def get_db_backups_dir() -> Path:
    return current_snapshot().db_backups_dir

def get_thumbnails_dir() -> Path:
    return current_snapshot().thumbnails_dir

def get_active_library_id() -> str:
    return current_snapshot().library_id

def is_library_setup_completed() -> bool:
    return _context.is_setup_completed()

def ensure_library_structure(root: Optional[Path] = None) -> None:
    _context.ensure_structure(root)

def switch_active_library(new_path: Path) -> Path:
    prev = live_snapshot()
    res = _context.switch(new_path)
    bind_request_snapshot()
    try:
        from backend.library_runtime import runtime_manager, bind_request_runtime
        curr = live_snapshot()
        rt = runtime_manager.get_or_create_for_snapshot(curr, library_id=curr.library_id)
        bind_request_runtime(rt)
        if curr.root.resolve() != prev.root.resolve():
            prev_rt = runtime_manager.get_by_root(prev.root)
            has_peers = bool(prev_rt and prev_rt.has_active_other_clients())
            if not has_peers:
                try:
                    from backend.addons.sdk import cancel_running_jobs_for_library
                    cancel_running_jobs_for_library(
                        (prev_rt.library_id if prev_rt else prev.library_id) or None,
                        reason="활성 서재가 전환되어 작업이 중지되었습니다.",
                    )
                except Exception as cancel_err:
                    logger.debug("[Config] Addon job cancellation on library switch skipped: %s", cancel_err)
                runtime_manager.unmount_by_root(prev.root, force=True)
    except Exception as e:
        logger.debug("[Config] Runtime bind on library switch skipped: %s", e)
    return res

switch_library = switch_active_library

def remove_recent_library(path_str: str) -> List[str]:
    return _context.remove_recent(path_str)

def get_library_context() -> LibraryContext:
    return _context

def _read_library_name_from_db(db_path: Path) -> Optional[str]:
    """지정한 서재 DB 파일에서 library_name 설정을 읽기 전용으로 직접 읽는다."""
    import sqlite3
    from contextlib import closing
    from backend.db.connection import to_sqlite_uri
    with closing(sqlite3.connect(to_sqlite_uri(db_path, mode="ro"), uri=True, timeout=5.0)) as conn:
        row = conn.execute("SELECT value FROM settings WHERE key = 'library_name'").fetchone()
    if not row or not row[0]:
        return None
    val = str(row[0])
    name = json.loads(val) if val.startswith('"') else val
    name = str(name or "").strip()
    return name or None


def get_active_library_name() -> str:
    """Returns the display name of the request-bound (or default) library without creating an empty DB."""
    from backend.library_runtime import current_runtime

    snap = current_snapshot()
    rt = current_runtime()
    root_at_start = snap.root
    db_path = snap.db_path
    if rt.cached_name and rt.root == root_at_start:
        return rt.cached_name

    def _cache(name: str) -> str:
        if rt.root == root_at_start:
            rt.cached_name = name
        try:
            with _context._lock:
                if _context.root == root_at_start:
                    _context._cached_name = name
        except Exception as exc:
            logger.debug("[Config] legacy context name sync skipped: %s", exc)
        return name

    try:
        if not db_path.exists() or db_path.stat().st_size == 0:
            return root_at_start.name or "내 페이퍼다나 서재"
        name = _read_library_name_from_db(db_path)
        if name:
            return _cache(name)
    except Exception:
        pass
    try:
        fallback_name = root_at_start.name
        if fallback_name and db_path.exists() and db_path.stat().st_size > 0:
            return _cache(fallback_name)
        return fallback_name or "내 페이퍼다나 서재"
    except Exception:
        return "내 페이퍼다나 서재"


def get_library_name_by_id(lib_id: str) -> Optional[str]:
    """Finds the registered display name of a library by its unique library_id."""
    if not lib_id:
        return None
    try:
        cfg = load_config()
        known = cfg.get("known_libraries", {})
        if lib_id in known and isinstance(known[lib_id], dict):
            name = known[lib_id].get("name")
            if name:
                return str(name).strip()
            p_str = known[lib_id].get("path")
            if p_str:
                p = Path(p_str)
                if p.name:
                    return p.name
    except Exception:
        pass
    return None


def get_library_path_by_id(lib_id: str) -> Optional[Path]:
    """Resolves the filesystem Path of a known library by its unique library_id (SEC-08)."""
    if not lib_id:
        return None
    try:
        cfg = load_config()
        known = cfg.get("known_libraries", {})
        if lib_id in known and isinstance(known[lib_id], dict):
            p_str = known[lib_id].get("path")
            if p_str:
                return Path(p_str).resolve()
        for r_str in cfg.get("recent_libraries", []):
            r_path = Path(r_str)
            if (r_path / "data" / "paperdana.db").exists():
                if resolve_and_sync_library_id(r_path, auto_heal_clones=False) == lib_id:
                    return r_path.resolve()
        for d in scan_libraries_in_dir(DEFAULT_LIBRARIES_DIR):
            if d.get("id") == lib_id and d.get("path"):
                return Path(d["path"]).resolve()
    except Exception:
        pass
    return None


class DynamicPath:
    """
    A path proxy that delegates dynamically to the active LibraryContext.
    Ensures that imports like 'from backend.config import DB_PATH' remain
    responsive to runtime library switches without requiring re-imports.
    """
    def __init__(self, getter):
        self._getter = getter

    @property
    def _path(self) -> Path:
        return self._getter()

    def __fspath__(self) -> str:
        return str(self._path)

    def __str__(self) -> str:
        return str(self._path)

    def __repr__(self) -> str:
        return repr(self._path)

    def __truediv__(self, other) -> Path:
        return self._path / other

    def __rtruediv__(self, other) -> Path:
        return Path(other) / self._path

    def __getattr__(self, item: str):
        return getattr(self._path, item)

    def __eq__(self, other) -> bool:
        if self is other:
            return True
        return self._path == other or str(self._path) == str(other)

    def __hash__(self) -> int:
        # COR-05 & DB-10: Hash delegates to the resolved target Path so that
        # a == b implies hash(a) == hash(b), satisfying the Python hash/eq contract.
        return hash(self._path)

# Module-level dynamic path exports delegating to current request PathSnapshot
LIBRARY_ROOT = DynamicPath(get_library_root)
PAPERS_DIR = DynamicPath(get_papers_dir)
ATTACHMENTS_DIR = DynamicPath(get_attachments_dir)
DATA_DIR = DynamicPath(get_data_dir)
DB_PATH = DynamicPath(get_db_path)
DB_BACKUPS_DIR = DynamicPath(get_db_backups_dir)
THUMBNAILS_DIR = DynamicPath(get_thumbnails_dir)

# Backward-compatible attribute access (Proxy to _context)
class _ConfigModuleProxy:
    def __getattr__(self, name: str):
        if name == "LIBRARY_ROOT":
            return LIBRARY_ROOT
        elif name == "PAPERS_DIR":
            return PAPERS_DIR
        elif name == "ATTACHMENTS_DIR":
            return ATTACHMENTS_DIR
        elif name == "DATA_DIR":
            return DATA_DIR
        elif name == "DB_PATH":
            return DB_PATH
        elif name == "DB_BACKUPS_DIR":
            return DB_BACKUPS_DIR
        elif name == "THUMBNAILS_DIR":
            return THUMBNAILS_DIR
        elif name == "DEFAULT_LIBRARIES_DIR":
            return DEFAULT_LIBRARIES_DIR
        raise AttributeError(f"module {__name__} has no attribute {name}")

_proxy = _ConfigModuleProxy()

def __getattr__(name: str):
    return getattr(_proxy, name)

def resolve_library_path(rel_or_abs_path: str, must_exist: bool = False) -> Optional[Path]:
    """
    Resolve a stored path string to an absolute Path strictly confined within the active LIBRARY_ROOT.
    Supports POSIX relative paths (e.g. 'papers/test.pdf') and safe filename fallback in PAPERS_DIR.

    COR-06 Contract:
    - If rel_or_abs_path is empty/invalid/escapes library: raises ValueError.
    - If must_exist is True and the file does not exist on disk: returns None.
    - Otherwise returns the resolved Path confined inside LIBRARY_ROOT.
    """
    if not rel_or_abs_path or not str(rel_or_abs_path).strip():
        raise ValueError("빈 파일 경로입니다.")

    cleaned_str = str(rel_or_abs_path).strip()
    if cleaned_str in (".", "..", "/", "\\"):
        raise ValueError("빈 파일 경로입니다.")

    root_resolved = get_library_root().resolve()
    papers_resolved = get_papers_dir().resolve()
    p = Path(cleaned_str)

    try:
        candidate = p.resolve() if p.is_absolute() else (root_resolved / p).resolve()
    except Exception:
        candidate = None

    if (
        candidate is not None
        and candidate != root_resolved
        and candidate != papers_resolved
        and candidate.is_relative_to(root_resolved)
    ):
        if candidate.exists() and candidate.is_file():
            return candidate
        # If must_exist is True, do not return non-existent path
        if must_exist:
            return None
        # Even if not yet existing on disk, if it's cleanly inside root_resolved and relative, allow it
        if not p.is_absolute() and not candidate.is_dir():
            return candidate

    # Fallback attempt in active papers directory using only the safe basename
    safe_name = p.name
    if safe_name and safe_name not in (".", ".."):
        fallback = (papers_resolved / safe_name).resolve()
        if fallback != papers_resolved and fallback.is_relative_to(papers_resolved):
            if must_exist and not (fallback.exists() and fallback.is_file()):
                return None
            return fallback

    raise ValueError(f"서재 외부 경로 접근이 차단되었습니다: {rel_or_abs_path}")

def to_relative_posix(abs_or_rel_path: Path) -> str:
    """
    Convert a path inside active LIBRARY_ROOT to a clean POSIX relative path.
    """
    try:
        rel = abs_or_rel_path.resolve().relative_to(get_library_root().resolve())
        return rel.as_posix()
    except Exception:
        return abs_or_rel_path.as_posix()
