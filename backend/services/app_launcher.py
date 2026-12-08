"""Paperdana 독립 앱 창(--app 모드) 및 브라우저 실행 공용 런처."""
import logging
import os
import shutil
import subprocess
import sys
import webbrowser
from pathlib import Path
from typing import Callable, Optional, Sequence, Tuple

from backend.server_config import load_server_config

logger = logging.getLogger("paperdana.app_launcher")

_WIN_CHROMIUM_NAMES: Tuple[str, ...] = (
    "msedge.exe",
    "chrome.exe",
    "brave.exe",
    "whale.exe",
    "vivaldi.exe",
)

_WIN_APP_TITLES = frozenset({"Paperdana", "페이퍼다나"})
_STATIC_FAVICON_ICO = Path(__file__).resolve().parent.parent.parent / "static" / "favicon.ico"
_APP_ROOT = Path(__file__).resolve().parent.parent.parent
_CACHED_WIN_HICONS: Optional[Tuple[int, int]] = None
_WEBVIEW2_REQUIRED_DLLS: Tuple[str, ...] = (
    "Microsoft.Web.WebView2.Core.dll",
    "Microsoft.Web.WebView2.WinForms.dll",
    "WebView2Loader.dll",
)
_WEBVIEW2_CLIENT_GUID = "{F3017226-FEFD-4020-87D5-01D2A9BAAC54}"

_MAC_CHROMIUM_APPS: Tuple[Tuple[str, str, str], ...] = (
    ("com.google.chrome", "Google Chrome.app", "Contents/MacOS/Google Chrome"),
    ("com.microsoft.edgemac", "Microsoft Edge.app", "Contents/MacOS/Microsoft Edge"),
    ("com.brave.browser", "Brave Browser.app", "Contents/MacOS/Brave Browser"),
    ("com.naver.whale", "Whale.app", "Contents/MacOS/Whale"),
    ("com.vivaldi.vivaldi", "Vivaldi.app", "Contents/MacOS/Vivaldi"),
)

_LINUX_CHROMIUM_BINS: Tuple[str, ...] = (
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
    "microsoft-edge",
    "brave-browser",
    "whale",
    "vivaldi",
)


def _extract_windows_exe_from_command(raw_cmd: str) -> str:
    cmd = str(raw_cmd or "").strip()
    if not cmd:
        return ""
    if cmd.startswith('"'):
        end = cmd.find('"', 1)
        if end > 1:
            return cmd[1:end].strip()
    lower = cmd.lower()
    exe_idx = lower.find(".exe")
    if exe_idx > 0:
        return cmd[: exe_idx + 4].strip()
    return cmd.split()[0].strip()


def find_default_windows_browser_exe() -> str:
    """Windows 기본 HTTP 브라우저 실행 파일 경로를 레지스트리에서 조회합니다."""
    if sys.platform != "win32":
        return ""
    try:
        import winreg
    except ImportError:
        return ""

    prog_id = ""
    try:
        key_path = r"Software\Microsoft\Windows\Shell\Associations\UrlAssociations\http\UserChoice"
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key_path) as k:
            val, _ = winreg.QueryValueEx(k, "ProgId")
            prog_id = str(val or "").strip()
    except OSError as err:
        logger.debug("[AppLauncher] failed reading UserChoice ProgId: %s", err)
        return ""

    if not prog_id:
        return ""

    cmd_subkey = rf"{prog_id}\shell\open\command"
    for root in (winreg.HKEY_CLASSES_ROOT, winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
        sub = cmd_subkey if root == winreg.HKEY_CLASSES_ROOT else rf"SOFTWARE\Classes\{cmd_subkey}"
        try:
            with winreg.OpenKey(root, sub) as k:
                raw_cmd, _ = winreg.QueryValueEx(k, "")
                exe_path = _extract_windows_exe_from_command(str(raw_cmd or ""))
                if exe_path and Path(exe_path).is_file():
                    return exe_path
        except OSError:
            continue
    return ""


def _lookup_windows_app_path(exe_name: str) -> str:
    if sys.platform != "win32":
        return ""
    try:
        import winreg
    except ImportError:
        return ""

    sub = rf"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{exe_name}"
    for root in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
        try:
            with winreg.OpenKey(root, sub) as k:
                val, _ = winreg.QueryValueEx(k, "")
                candidate = str(val or "").strip().strip('"')
                if candidate and Path(candidate).is_file():
                    return candidate
        except OSError:
            continue
    return ""


def find_windows_chromium_browser(
    default_finder: Optional[Callable[[], str]] = None,
    which_fn: Optional[Callable[[str], Optional[str]]] = None,
) -> str:
    """Windows에서 기본 브라우저를 우선해 Chromium(--app 지원) 실행 파일을 찾습니다."""
    get_default = default_finder or find_default_windows_browser_exe
    default_exe = get_default()
    if default_exe:
        base = Path(default_exe).name.lower()
        if base in _WIN_CHROMIUM_NAMES and Path(default_exe).is_file():
            return default_exe

    for exe_name in _WIN_CHROMIUM_NAMES:
        from_reg = _lookup_windows_app_path(exe_name)
        if from_reg:
            return from_reg

    pf = os.environ.get("ProgramFiles", r"C:\Program Files")
    pf86 = os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")
    local_app = os.environ.get("LOCALAPPDATA", "")
    known_rel_paths = (
        r"Microsoft\Edge\Application\msedge.exe",
        r"Google\Chrome\Application\chrome.exe",
        r"BraveSoftware\Brave-Browser\Application\brave.exe",
        r"Naver\Naver Whale\Application\whale.exe",
        r"Vivaldi\Application\vivaldi.exe",
    )
    for base_dir in (pf86, pf, local_app):
        if not base_dir:
            continue
        for rel in known_rel_paths:
            candidate = Path(base_dir) / rel
            if candidate.is_file():
                return str(candidate)

    resolve_which = which_fn or shutil.which
    for exe_name in _WIN_CHROMIUM_NAMES:
        found = resolve_which(exe_name)
        if found:
            return found
    return ""


def _is_matching_windows_app_title(title: str, cls_name: str, include_remote: bool = True) -> bool:
    is_local_title = (
        title in _WIN_APP_TITLES
        or title.startswith("Paperdana (")
        or title.startswith("페이퍼다나 (")
    )
    if cls_name.startswith("WindowsForms10."):
        if is_local_title:
            return True
        if include_remote:
            return title.startswith("Paperdana [") or title.startswith("페이퍼다나 [")
        return False
    if cls_name.startswith("Chrome_WidgetWin_"):
        return title in _WIN_APP_TITLES
    return False


def _get_hwnd_process_exe_path(hwnd: int) -> str:
    if sys.platform != "win32" or not hwnd:
        return ""
    try:
        import ctypes
        from ctypes import wintypes

        pid = wintypes.DWORD(0)
        ctypes.windll.user32.GetWindowThreadProcessId(ctypes.c_void_p(hwnd), ctypes.byref(pid))
        if not pid.value:
            return ""
        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
        hproc = ctypes.windll.kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid.value)
        if not hproc:
            return ""
        try:
            size = wintypes.DWORD(520)
            buf = ctypes.create_unicode_buffer(520)
            if ctypes.windll.kernel32.QueryFullProcessImageNameW(hproc, 0, buf, ctypes.byref(size)):
                return buf.value
        finally:
            ctypes.windll.kernel32.CloseHandle(hproc)
    except Exception:
        return ""
    return ""


def _find_windows_app_hwnds(include_webview: bool = True, include_remote: bool = True) -> list:
    """실행 중인 Paperdana 독립 앱 창(WebView2 / Chrome_WidgetWin_*)의 HWND 목록을 반환합니다."""
    if sys.platform != "win32":
        return []
    is_dev_sandbox = os.environ.get("PAPERDANA_DEV_SANDBOX") == "1"
    dev_bin_marker = os.sep + os.path.join("dev", "runtime", "bin").lower() + os.sep
    try:
        import ctypes
        from ctypes import wintypes

        user32 = ctypes.windll.user32
        hwnds = []
        enum_proc_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

        def _callback(hwnd, _lparam):
            if not user32.IsWindowVisible(hwnd):
                return True
            title_len = user32.GetWindowTextLengthW(hwnd)
            if title_len <= 0 or title_len > 128:
                return True
            title_buf = ctypes.create_unicode_buffer(title_len + 1)
            user32.GetWindowTextW(hwnd, title_buf, title_len + 1)
            title_val = title_buf.value.strip()

            cls_buf = ctypes.create_unicode_buffer(128)
            user32.GetClassNameW(hwnd, cls_buf, 128)
            cls_name = cls_buf.value
            if cls_name.startswith("WindowsForms10.") and not include_webview:
                return True
            if not _is_matching_windows_app_title(title_val, cls_name, include_remote=include_remote):
                return True

            if cls_name.startswith("WindowsForms10."):
                exe_low = _get_hwnd_process_exe_path(int(hwnd)).lower()
                if is_dev_sandbox:
                    if not exe_low or dev_bin_marker not in exe_low:
                        return True
                elif exe_low and dev_bin_marker in exe_low:
                    return True

            hwnds.append(int(hwnd))
            return True

        user32.EnumWindows(enum_proc_type(_callback), 0)
        return hwnds
    except Exception as err:
        logger.debug("[AppLauncher] EnumWindows skipped: %s", err)
        return []


def _get_or_load_win_hicons(ico_path: Optional[Path] = None) -> Optional[Tuple[int, int]]:
    """favicon.ico에서 고해상도 ICON_BIG(64px)·ICON_SMALL 핸들을 1회 로드해 캐시합니다."""
    global _CACHED_WIN_HICONS
    if sys.platform != "win32":
        return None
    if _CACHED_WIN_HICONS is not None:
        return _CACHED_WIN_HICONS

    target_ico = ico_path or _STATIC_FAVICON_ICO
    if not target_ico.is_file():
        return None
    try:
        import ctypes

        user32 = ctypes.windll.user32
        image_icon = 1
        lr_loadfromfile = 0x0010
        sm_cxsmicon = 49
        small_px = max(24, int(user32.GetSystemMetrics(sm_cxsmicon) or 24))

        h_big = int(user32.LoadImageW(None, str(target_ico), image_icon, 64, 64, lr_loadfromfile) or 0)
        h_small = int(user32.LoadImageW(None, str(target_ico), image_icon, small_px, small_px, lr_loadfromfile) or 0)
        if not h_big and not h_small:
            return None
        _CACHED_WIN_HICONS = (h_big or h_small, h_small or h_big)
        return _CACHED_WIN_HICONS
    except Exception as err:
        logger.debug("[AppLauncher] LoadImageW failed: %s", err)
        return None


def release_cached_win_hicons() -> None:
    """트레이 앱 종료 시 캐시한 HICON 핸들을 정리합니다."""
    global _CACHED_WIN_HICONS
    handles = _CACHED_WIN_HICONS
    _CACHED_WIN_HICONS = None
    if sys.platform != "win32" or not handles:
        return
    try:
        import ctypes
        user32 = ctypes.windll.user32
        for h in set(handles):
            if h:
                user32.DestroyIcon(ctypes.c_void_p(h))
    except Exception as err:
        logger.debug("[AppLauncher] DestroyIcon skipped: %s", err)


def ensure_windows_app_window_icons(ico_path: Optional[Path] = None) -> int:
    """Paperdana --app(Chromium 폴백) 창에 고해상도 WM_SETICON이 적용되어 있는지 확인하고 필요 시 설정합니다."""
    if sys.platform != "win32":
        return 0
    hwnds = _find_windows_app_hwnds(include_webview=False)
    if not hwnds:
        return 0
    icons = _get_or_load_win_hicons(ico_path)
    if not icons:
        return 0

    h_big, h_small = icons
    updated = 0
    try:
        import ctypes
        from ctypes import wintypes

        user32 = ctypes.windll.user32
        wm_geticon = 0x007F
        wm_seticon = 0x0080
        icon_small = 0
        icon_big = 1
        smto_abortifhung = 0x0002

        for hwnd in hwnds:
            cur_big = wintypes.LPARAM(0)
            ok = user32.SendMessageTimeoutW(
                ctypes.c_void_p(hwnd),
                wm_geticon,
                icon_big,
                0,
                smto_abortifhung,
                250,
                ctypes.byref(cur_big),
            )
            if ok and int(cur_big.value or 0) == h_big:
                continue

            res = wintypes.LPARAM(0)
            user32.SendMessageTimeoutW(
                ctypes.c_void_p(hwnd), wm_seticon, icon_big, ctypes.c_void_p(h_big), smto_abortifhung, 500, ctypes.byref(res)
            )
            user32.SendMessageTimeoutW(
                ctypes.c_void_p(hwnd), wm_seticon, icon_small, ctypes.c_void_p(h_small), smto_abortifhung, 500, ctypes.byref(res)
            )
            updated += 1
    except Exception as err:
        logger.debug("[AppLauncher] WM_SETICON skipped: %s", err)
    return updated


def focus_existing_windows_app_window() -> bool:
    """이미 실행 중인 Paperdana 독립 앱 창이 있으면 복원·전면 활성화합니다."""
    if sys.platform != "win32":
        return False
    hwnds = _find_windows_app_hwnds()
    if not hwnds:
        return False
    try:
        import ctypes

        user32 = ctypes.windll.user32
        hwnd_val = hwnds[0]
        sw_restore = 9
        if user32.IsIconic(hwnd_val):
            user32.ShowWindow(hwnd_val, sw_restore)
        user32.AllowSetForegroundWindow(-1)
        user32.SetForegroundWindow(hwnd_val)
        ensure_windows_app_window_icons()
        return True
    except Exception as err:
        logger.debug("[AppLauncher] focus existing window skipped: %s", err)
        return False


def close_local_windows_app_windows() -> int:
    """로컬 서버를 사용 중인 Paperdana 독립 앱 창에 조용한 닫기(0x8041) + WM_CLOSE를 전송해 함께 종료합니다."""
    if sys.platform != "win32":
        return 0
    hwnds = _find_windows_app_hwnds(include_webview=True, include_remote=False)
    if not hwnds:
        return 0
    closed = 0
    try:
        import ctypes

        user32 = ctypes.windll.user32
        wm_silent_close = 0x8041  # WM_APP + 0x41 (PaperdanaWebViewForm silent close without re-signaling/prompt)
        wm_close = 0x0010
        for hwnd in hwnds:
            user32.PostMessageW(ctypes.c_void_p(hwnd), wm_silent_close, 0, 0)
            if user32.PostMessageW(ctypes.c_void_p(hwnd), wm_close, 0, 0):
                closed += 1
    except Exception as err:
        logger.debug("[AppLauncher] close local windows skipped: %s", err)
    return closed


def _find_macos_default_bundle_id() -> str:
    if sys.platform != "darwin":
        return ""
    plist_path = Path.home() / "Library/Preferences/com.apple.LaunchServices/com.apple.launchservices.secure.plist"
    if not plist_path.is_file():
        return ""
    try:
        import plistlib
        with plist_path.open("rb") as fh:
            data = plistlib.load(fh)
        for handler in data.get("LSHandlers", []):
            if not isinstance(handler, dict):
                continue
            if str(handler.get("LSHandlerURLScheme") or "").lower() in ("http", "https"):
                bid = str(handler.get("LSHandlerRoleAll") or "").strip().lower()
                if bid:
                    return bid
    except Exception as err:
        logger.debug("[AppLauncher] macOS default browser lookup failed: %s", err)
    return ""


def find_macos_chromium_browser(
    app_roots: Optional[Sequence[Path]] = None,
    default_bundle_id: Optional[str] = None,
) -> str:
    """macOS에서 기본 브라우저를 우선해 설치된 Chromium(--app 지원) 실행 파일을 찾습니다."""
    roots = list(app_roots) if app_roots is not None else [Path("/Applications"), Path.home() / "Applications"]
    def_id = (default_bundle_id if default_bundle_id is not None else _find_macos_default_bundle_id()).lower()

    ordered = sorted(
        _MAC_CHROMIUM_APPS,
        key=lambda item: (0 if def_id and item[0] == def_id else 1),
    )
    for _, app_name, rel_bin in ordered:
        for root in roots:
            candidate = root / app_name / rel_bin
            if candidate.is_file():
                return str(candidate)
    return ""


def _find_linux_default_desktop() -> str:
    try:
        proc = subprocess.run(
            ["xdg-settings", "get", "default-web-browser"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=2.0,
        )
        if proc.returncode == 0:
            return proc.stdout.strip().lower()
    except Exception as err:
        logger.debug("[AppLauncher] xdg-settings lookup skipped: %s", err)
    return ""


def find_linux_chromium_browser(
    which_fn: Optional[Callable[[str], Optional[str]]] = None,
    default_desktop: Optional[str] = None,
) -> str:
    """Linux 데스크톱에서 기본 브라우저를 우선해 Chromium 실행 파일을 찾습니다."""
    resolve_which = which_fn or shutil.which
    desktop = (default_desktop if default_desktop is not None else _find_linux_default_desktop()).lower()

    candidates = list(_LINUX_CHROMIUM_BINS)
    if desktop:
        candidates.sort(key=lambda name: (0 if name in desktop or desktop.startswith(name) else 1))

    for bin_name in candidates:
        found = resolve_which(bin_name)
        if found:
            return found
    return ""


def is_windows_webview2_runtime_available() -> bool:
    """Windows PC에 Microsoft Edge WebView2 런타임이 설치되어 있는지 확인합니다."""
    if sys.platform != "win32":
        return False
    try:
        import winreg

        reg_checks = (
            (winreg.HKEY_LOCAL_MACHINE, rf"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{_WEBVIEW2_CLIENT_GUID}"),
            (winreg.HKEY_LOCAL_MACHINE, rf"SOFTWARE\Microsoft\EdgeUpdate\Clients\{_WEBVIEW2_CLIENT_GUID}"),
            (winreg.HKEY_CURRENT_USER, rf"Software\Microsoft\EdgeUpdate\Clients\{_WEBVIEW2_CLIENT_GUID}"),
        )
        for root, subkey in reg_checks:
            try:
                with winreg.OpenKey(root, subkey) as k:
                    pv, _ = winreg.QueryValueEx(k, "pv")
                    if str(pv or "").strip():
                        return True
            except OSError:
                continue
    except Exception as err:
        logger.debug("[AppLauncher] WebView2 registry lookup skipped: %s", err)

    for env_key in ("ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"):
        base_val = os.environ.get(env_key, "").strip()
        if not base_val:
            continue
        wv_root = Path(base_val) / "Microsoft" / "EdgeWebView" / "Application"
        if not wv_root.is_dir():
            continue
        try:
            for sub in wv_root.iterdir():
                if sub.is_dir() and (sub / "msedgewebview2.exe").is_file():
                    return True
        except OSError:
            continue
    return False


def find_windows_webview2_host(
    candidate_dirs: Optional[Sequence[Path]] = None,
    runtime_check: Optional[Callable[[], bool]] = None,
) -> str:
    """WebView2 네이티브 창을 띄울 Paperdana.exe(+필수 DLL 3종) 경로를 반환합니다."""
    if sys.platform != "win32":
        return ""
    dirs = list(candidate_dirs) if candidate_dirs is not None else [
        _APP_ROOT,
        _APP_ROOT.parent / "dev" / "runtime" / "bin",
    ]
    matched_exe = ""
    for d in dirs:
        exe = d / "Paperdana.exe"
        if not exe.is_file():
            continue
        if all((d / dll_name).is_file() for dll_name in _WEBVIEW2_REQUIRED_DLLS):
            matched_exe = str(exe)
            break
    if not matched_exe:
        return ""
    has_runtime = runtime_check() if runtime_check is not None else is_windows_webview2_runtime_available()
    return matched_exe if has_runtime else ""


def open_paperdana_window(
    url: str,
    *,
    force_browser: bool = False,
    prefer_app_window: Optional[bool] = None,
    is_main_entry: bool = True,
) -> str:
    """설정 및 OS 환경에 맞춰 독립 앱 창(WebView2 / --app) 또는 기본 브라우저를 엽니다."""
    if prefer_app_window is None:
        prefer_app_window = bool(load_server_config().get("open_in_app_window", True))

    use_app = bool(prefer_app_window) and not force_browser

    if sys.platform.startswith("linux") and not os.environ.get("DISPLAY") and not os.environ.get("WAYLAND_DISPLAY"):
        logger.debug("[AppLauncher] Linux headless session; skipping browser launch for %s", url)
        return "headless"

    if use_app:
        exe = ""
        if sys.platform == "win32":
            if is_main_entry and focus_existing_windows_app_window():
                return "focused"
            wv_host = find_windows_webview2_host()
            if wv_host:
                try:
                    subprocess.Popen([wv_host, "--window", url])
                    return "webview2"
                except Exception as err:
                    logger.warning("[AppLauncher] WebView2 host launch failed (%s): %s", wv_host, err)
            exe = find_windows_chromium_browser()
        elif sys.platform == "darwin":
            exe = find_macos_chromium_browser()
        elif sys.platform.startswith("linux"):
            exe = find_linux_chromium_browser()

        if exe:
            try:
                kwargs: dict = {}
                if sys.platform != "win32":
                    kwargs["start_new_session"] = True
                subprocess.Popen([exe, f"--app={url}"], **kwargs)
                return "app_window"
            except Exception as err:
                logger.warning("[AppLauncher] --app launch failed (%s), falling back to browser: %s", exe, err)

    webbrowser.open(url)
    return "browser"
