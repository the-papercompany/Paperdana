"""
Paperdana - 시스템 트레이 런처
안정성, 고속 반응성, 자원 보호 최적화 버전 (v0.1.42)
"""
from __future__ import annotations

import os
import sys
import time
import copy
import socket
import logging
from logging.handlers import RotatingFileHandler
import threading
import subprocess
from datetime import datetime
from pathlib import Path
from typing import Optional, Tuple
from PIL import Image, ImageDraw

import uvicorn
try:
    import pystray
    from pystray import MenuItem as item
except Exception:
    pystray = None
    item = None

# 1. 기본 경로 설정 (backend/ 는 앱 루트 기준 1단계 하위, 런타임 파일은 host_config 에 격리)
BASE_DIR = Path(__file__).resolve().parent.parent

if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from backend.config import get_runtime_dir, is_store_distribution

RUNTIME_DIR = get_runtime_dir()
PORT_FILE = RUNTIME_DIR / "paperdana.port"
PID_FILE = RUNTIME_DIR / "paperdana.pid"
LOG_FILE = RUNTIME_DIR / "paperdana.log"

# 2. 회전 로깅 및 pythonw.exe 표준 입출력 조기 보호 (main 진입 시 호출)
def setup_logging():
    logger = logging.getLogger()
    logger.setLevel(logging.INFO)

    file_handler = RotatingFileHandler(
        str(LOG_FILE),
        maxBytes=5 * 1024 * 1024,  # 최대 5MB
        backupCount=3,
        encoding="utf-8"
    )
    formatter = logging.Formatter(
        "[%(asctime)s] [%(levelname)s] (%(threadName)s): %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S"
    )
    file_handler.setFormatter(formatter)
    logger.addHandler(file_handler)

    for name in ("uvicorn", "uvicorn.error", "uvicorn.access"):
        logging.getLogger(name).addHandler(file_handler)

    class LogStream:
        def write(self, text):
            msg = text.strip()
            if msg:
                logger.info(msg)

        def flush(self):
            pass

        def isatty(self):
            return False

    try:
        if sys.stdout is None:
            sys.stdout = LogStream()
        else:
            sys.stdout.write("")
    except Exception:
        sys.stdout = LogStream()

    try:
        if sys.stderr is None:
            sys.stderr = LogStream()
        else:
            sys.stderr.write("")
    except Exception:
        sys.stderr = LogStream()

    if sys.stdin is None:
        try:
            sys.stdin = open(os.devnull, "r")
        except Exception:
            pass

# 2-1. Windows 고해상도(High-DPI) 모니터 DPI 인식 활성화 (트레이 우클릭 메뉴 텍스트 흐림 방지)
def enable_windows_dpi_awareness():
    """Windows 고해상도(High-DPI) 모니터 DPI 인식 활성화 (트레이 메뉴 텍스트 흐림 방지)"""
    if sys.platform != "win32":
        return
    import ctypes
    # 1. Per Monitor v2 (Windows 10 1703 Creators Update 이상, Context = -4)
    # 팝업 메뉴(TrackPopupMenu), 대화상자, 비클라이언트 영역의 고해상도 네이티브 벡터 렌더링 지원
    try:
        user32 = ctypes.windll.user32
        if hasattr(user32, "SetProcessDpiAwarenessContext"):
            # DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4
            if user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4)):
                return
    except Exception:
        pass

    # 2. Per Monitor v1 (Windows 8.1 이상, PROCESS_PER_MONITOR_DPI_AWARE = 2)
    try:
        shcore = ctypes.windll.shcore
        if hasattr(shcore, "SetProcessDpiAwareness"):
            if shcore.SetProcessDpiAwareness(2) == 0:
                return
    except Exception:
        pass

    # 3. System DPI Aware (Windows Vista 이상 fallback)
    try:
        user32 = ctypes.windll.user32
        if hasattr(user32, "SetProcessDPIAware"):
            user32.SetProcessDPIAware()
    except Exception:
        pass

# 3. Windows 단일 인스턴스 뮤텍스 검사 및 핸들 누수 방지
_instance_mutex_handle = None


def _is_dev_sandbox() -> bool:
    return os.environ.get("PAPERDANA_DEV_SANDBOX") == "1"


def _should_use_dev_icon() -> bool:
    return _is_dev_sandbox() and os.environ.get("PAPERDANA_HIDE_DEBUG_UI") != "1"


def _apply_dev_hazard_band(img: Image.Image) -> Image.Image:
    """디버깅 앱 트레이 아이콘의 Pd 위(0~28.5%)·아래(84~100%)에 노랑/검정 경고 띠 2줄을 합성한다."""
    import math

    src = img.convert("RGBA")
    w, h = src.size
    ss = 2
    sw, sh = w * ss, h * ss
    border_px = max(2, int(round(sh * 0.022)))
    stripe_w = max(4, int(round(sw * 0.13)))
    yellow = (250, 204, 21, 255)
    black = (28, 25, 23, 255)

    combined = Image.new("RGBA", (sw, sh), (0, 0, 0, 0))
    for y0_r, y1_r, top_b, bot_b in ((0.00, 0.285, False, True), (0.84, 1.00, True, False)):
        y0 = int(round(sh * y0_r))
        y1 = int(round(sh * y1_r))
        overlay = Image.new("RGBA", (sw, sh), (0, 0, 0, 0))
        draw = ImageDraw.Draw(overlay)
        draw.rectangle([(0, y0), (sw, y1)], fill=yellow)
        band_h = y1 - y0
        period = stripe_w * 2
        x = -band_h - period
        while x < sw + band_h + period:
            draw.polygon([(x, y1), (x + stripe_w, y1), (x + stripe_w + band_h, y0), (x + band_h, y0)], fill=black)
            x += period
        band = Image.new("RGBA", (sw, sh), (0, 0, 0, 0))
        band.paste(overlay.crop((0, y0, sw, y1)), (0, y0))
        bdraw = ImageDraw.Draw(band)
        if top_b:
            bdraw.rectangle([(0, y0), (sw, y0 + border_px - 1)], fill=black)
        if bot_b:
            bdraw.rectangle([(0, y1 - border_px), (sw, y1 - 1)], fill=black)
        combined = Image.alpha_composite(combined, band)

    # 우상단 접힌 플랩(M72 0 V20 A8 8 0 0 0 80 28 H100 Z)은 원본 흰 플랩 그대로 보존
    flap_mask = Image.new("L", (sw, sh), 0)
    fdraw = ImageDraw.Draw(flap_mask)
    x72, x80, y20, y28 = 0.72 * sw, 0.80 * sw, 0.20 * sh, 0.28 * sh
    rx, ry = 0.08 * sw, 0.08 * sh
    pts = [(x72, 0.0), (x72, y20)]
    for step in range(1, 16):
        ang = math.pi - (math.pi / 2.0) * (step / 16.0)
        pts.append((x80 + rx * math.cos(ang), y20 + ry * math.sin(ang)))
    pts.extend([(x80, y28), (float(sw), y28), (float(sw), 0.0)])
    fdraw.polygon(pts, fill=255)

    c_bytes = combined.getchannel("A").tobytes()
    f_bytes = flap_mask.tobytes()
    combined.putalpha(Image.frombytes("L", (sw, sh), bytes(0 if f > 0 else c for c, f in zip(c_bytes, f_bytes))))
    combined = combined.resize((w, h), Image.Resampling.LANCZOS)

    orig_a = src.getchannel("A").tobytes()
    band_a = combined.getchannel("A").tobytes()
    combined.putalpha(Image.frombytes("L", (w, h), bytes(a if a < b else b for a, b in zip(orig_a, band_a))))
    return Image.alpha_composite(src, combined)


def _read_port_file(port_file: Path, default_port: int) -> int:
    if not port_file.exists():
        return default_port
    try:
        content = port_file.read_text(encoding="utf-8").strip()
        port_str = content.split(":")[0].strip()
        if port_str.isdigit():
            p = int(port_str)
            if 1 <= p <= 65535:
                return p
    except Exception:
        pass
    return default_port


def _is_local_port_listening(port: int, timeout: float = 0.25) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=timeout):
            return True
    except OSError:
        return False


def cleanup_own_runtime_files(
    port_file: Path = PORT_FILE,
    pid_file: Path = PID_FILE,
    expected_pid: Optional[int] = None,
) -> bool:
    """현재 프로세스(PID)가 소유한 런타임 파일만 안전하게 정리한다.

    종료 중인 구 인스턴스가 뒤늦게 신규 인스턴스의 paperdana.port / paperdana.pid를
    덮어지워 Launcher의 시작 감지(File.Exists(portFile))를 깨뜨리는 경합을 방지한다.
    """
    my_pid = os.getpid() if expected_pid is None else int(expected_pid)
    try:
        if pid_file.exists():
            raw = pid_file.read_text(encoding="utf-8").strip()
            if raw.isdigit() and int(raw) != my_pid:
                return False
    except Exception:
        pass

    try:
        port_file.unlink(missing_ok=True)
    except Exception:
        pass
    try:
        pid_file.unlink(missing_ok=True)
    except Exception:
        pass
    return True


def check_single_instance_or_activate() -> None:
    global _instance_mutex_handle
    if sys.platform != "win32":
        return

    import ctypes
    ERROR_ALREADY_EXISTS = 183
    kernel32 = ctypes.windll.kernel32
    mutex_name = "Local\\Paperdana_SingleInstance_Mutex_Dev" if _is_dev_sandbox() else "Local\\Paperdana_SingleInstance_Mutex"
    default_port = 8283 if _is_dev_sandbox() else 8282

    is_restart = "--restart" in sys.argv
    max_wait = 12.0 if is_restart else 6.0
    start_time = time.time()

    while True:
        h = kernel32.CreateMutexW(None, False, mutex_name)
        last_error = kernel32.GetLastError()
        if last_error != ERROR_ALREADY_EXISTS:
            # 성공적으로 단일 인스턴스 뮤텍스 획득
            _instance_mutex_handle = h
            return

        # 중복 핸들은 즉시 해제하여 누수 방지
        if h:
            kernel32.CloseHandle(h)

        # 일반 실행 시 기존 인스턴스가 실제로 포트 응답 중이면 대기 없이 즉시 창 활성화
        if not is_restart and PORT_FILE.exists():
            live_port = _read_port_file(PORT_FILE, default_port)
            if _is_local_port_listening(live_port):
                break

        if (time.time() - start_time) >= max_wait:
            break
        time.sleep(0.2)

    # 기존 인스턴스가 여전히 실행 중인 경우
    target_port = _read_port_file(PORT_FILE, default_port)

    if not is_restart:
        from backend.services.app_launcher import open_paperdana_window
        open_paperdana_window(f"http://localhost:{target_port}")
    sys.exit(0)

def release_single_instance_mutex() -> None:
    global _instance_mutex_handle
    handle = _instance_mutex_handle
    if not handle:
        main_mod = sys.modules.get("__main__")
        if main_mod and hasattr(main_mod, "_instance_mutex_handle"):
            handle = getattr(main_mod, "_instance_mutex_handle")

    if sys.platform == "win32" and handle:
        import ctypes
        try:
            ctypes.windll.kernel32.CloseHandle(handle)
        except Exception:
            pass
        _instance_mutex_handle = None
        main_mod = sys.modules.get("__main__")
        if main_mod and hasattr(main_mod, "_instance_mutex_handle"):
            try:
                setattr(main_mod, "_instance_mutex_handle", None)
            except Exception:
                pass

# 4. 백엔드 설정 및 메인 앱 임포트
from backend.config import STATIC_DIR
from backend.main import app
from backend.version import __version__, __build__
ICON_PATH = STATIC_DIR / "favicon.png"

def enable_windows_modern_menu():
    """Windows 10(1809+) 및 Windows 11에서 Win32 팝업 메뉴를 다크/모던 테마로 연동"""
    if sys.platform != "win32":
        return
    try:
        import ctypes
        uxtheme = ctypes.windll.uxtheme
        # ordinal 135: SetPreferredAppMode (0: Default, 1: AllowDark, 2: ForceDark)
        try:
            set_mode = ctypes.cast(uxtheme[135], ctypes.WINFUNCTYPE(ctypes.c_int, ctypes.c_int))
            set_mode(1)  # AllowDark: 시스템 윈도우 앱 테마(다크/라이트)를 자동 추종
        except Exception:
            pass
        # ordinal 136: FlushMenuThemes
        try:
            flush = ctypes.cast(uxtheme[136], ctypes.WINFUNCTYPE(None))
            flush()
        except Exception:
            pass
    except Exception:
        pass

# 5. 초고속 Win32 네이티브 클립보드 복사 (SSOT 일원화: fast_clipboard 모듈 위임)
def set_clipboard_text(text: str) -> bool:
    """초고속 클립보드 복사 (fast_clipboard.copy_to_clipboard로 일원화)."""
    try:
        from backend.utils.fast_clipboard import copy_to_clipboard
        return copy_to_clipboard(text)
    except Exception as e:
        logging.warning(f"클립보드 복사 예외: {e}")
        return False

# 6. 스마트 LAN IP 탐색 (오프라인 / 연구실 폐쇄망 지원)
def get_local_ip() -> str:
    # 1차: 표준 라우팅 소켓 테스트
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            return s.getsockname()[0]
    except Exception:
        pass

    # 2차: 폐쇄망/오프라인 환경 사설 IP 어댑터 탐색
    try:
        hostname = socket.gethostname()
        for info in socket.getaddrinfo(hostname, None):
            ip = info[4][0]
            if ip.startswith(("192.168.", "10.", "172.")):
                return ip
    except Exception:
        pass

    return "127.0.0.1"

# 7. 포트 가용성 검사 (Windows-safe 2단계 검증)
def check_port_available(port: int, bind_host: str = "127.0.0.1") -> bool:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.settimeout(0.3)
            if s.connect_ex(('127.0.0.1', port)) == 0:
                return False
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.bind((bind_host, port))
            return True
    except Exception:
        return False

def find_available_port(target_port: int, max_attempts: int = 50, bind_host: str = "127.0.0.1") -> Tuple[int, bool]:
    # 서버 재시작 직후 이전 소켓 정리 대기 (최대 3초)
    for _ in range(12):
        if check_port_available(target_port, bind_host=bind_host):
            return target_port, False
        time.sleep(0.25)

    for p in range(target_port + 1, target_port + max_attempts):
        if check_port_available(p, bind_host=bind_host):
            return p, True
    return target_port, False

# 8. 크로스플랫폼 폴더 탐색기
def open_directory_in_explorer(path: Path):
    path.mkdir(parents=True, exist_ok=True)
    if sys.platform == "win32":
        os.startfile(str(path))
    elif sys.platform == "darwin":
        subprocess.Popen(["open", str(path)])
    else:
        subprocess.Popen(["xdg-open", str(path)])

# 9. 윈도우 시작프로그램 바로가기 관리
def get_startup_shortcut_path() -> Optional[Path]:
    if sys.platform != "win32":
        return None
    appdata = os.environ.get("APPDATA")
    if appdata:
        return Path(appdata) / "Microsoft" / "Windows" / "Start Menu" / "Programs" / "Startup" / "Paperdana.lnk"
    return None

def is_startup_enabled() -> bool:
    p = get_startup_shortcut_path()
    return p is not None and p.exists()

def set_startup(enable: bool):
    if is_store_distribution():
        return
    p = get_startup_shortcut_path()
    if not p:
        return
    if enable:
        launcher_exe = BASE_DIR / "Paperdana.exe"
        run_ps1 = BASE_DIR / "scripts" / "run_paperdana.ps1"
        base_dir_str = str(BASE_DIR).replace("'", "''")
        p_str = str(p).replace("'", "''")
        ico_str = str(STATIC_DIR / "favicon.ico").replace("'", "''")
        if launcher_exe.exists():
            target_str = str(launcher_exe).replace("'", "''")
            args_stmt = "$s.Arguments = '--no-browser'; "
        else:
            target_str = "powershell.exe"
            ps1_str = str(run_ps1).replace("'", "''")
            args_stmt = f"$s.Arguments = '-WindowStyle Hidden -NoProfile -ExecutionPolicy Bypass -File \"{ps1_str}\" -NoBrowser -NonInteractive'; "
        ps_cmd = (
            f"$ws = New-Object -COM WScript.Shell; "
            f"$s = $ws.CreateShortcut([System.IO.Path]::GetFullPath('{p_str}')); "
            f"$s.TargetPath = '{target_str}'; "
            f"{args_stmt}"
            f"$s.WorkingDirectory = '{base_dir_str}'; "
            f"if (Test-Path '{ico_str}') {{ $s.IconLocation = '{ico_str}' }}; "
            f"$s.Save()"
        )
        try:
            creation_flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
            subprocess.run(
                ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps_cmd],
                capture_output=True,
                creationflags=creation_flags
            )
        except Exception as e:
            logging.error(f"시작프로그램 등록 실패: {e}")
    else:
        if p.exists():
            try:
                p.unlink()
            except Exception as e:
                logging.error(f"시작프로그램 해제 실패: {e}")

# 10. 트레이 아이콘 그래픽 생성
def create_default_icon() -> Image.Image:
    img = Image.new("RGBA", (64, 64), color=(0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    draw.rounded_rectangle([2, 2, 62, 62], radius=14, fill=(238, 232, 213, 255), outline=(147, 161, 161, 200), width=2)
    draw.rounded_rectangle([14, 16, 50, 48], radius=6, fill=(38, 139, 210, 255))
    return img

def load_tray_icon() -> Image.Image:
    candidates = (
        ICON_PATH,
        STATIC_DIR / "favicon.ico",
        STATIC_DIR / "img" / "icon.jpg",
    )
    for candidate in candidates:
        if candidate.exists():
            try:
                img = Image.open(candidate).convert("RGBA")
                resized = img.resize((64, 64), Image.Resampling.LANCZOS)
                return _apply_dev_hazard_band(resized) if _should_use_dev_icon() else resized
            except Exception:
                continue
    fallback = create_default_icon()
    return _apply_dev_hazard_band(fallback) if _should_use_dev_icon() else fallback

# 11. Uvicorn 스레드 서버 (Graceful Shutdown 지원)
class ServerThread(threading.Thread):
    def __init__(self, port: int, app_instance, bind_host: Optional[str] = None):
        super().__init__(name="PaperdanaUvicornThread", daemon=True)
        self.port = port
        self.app_instance = app_instance

        log_config = copy.deepcopy(uvicorn.config.LOGGING_CONFIG)
        if "formatters" in log_config:
            if "default" in log_config["formatters"]:
                log_config["formatters"]["default"]["fmt"] = "[%(asctime)s] %(levelprefix)s %(message)s"
                log_config["formatters"]["default"]["datefmt"] = "%Y-%m-%d %H:%M:%S"
                log_config["formatters"]["default"]["use_colors"] = False
            if "access" in log_config["formatters"]:
                log_config["formatters"]["access"]["fmt"] = '[%(asctime)s] %(levelprefix)s %(client_addr)s - "%(request_line)s" %(status_code)s'
                log_config["formatters"]["access"]["datefmt"] = "%Y-%m-%d %H:%M:%S"
                log_config["formatters"]["access"]["use_colors"] = False

        if not bind_host:
            allow_lan = False
            try:
                from backend.server_config import get_server_setting
                allow_lan = bool(get_server_setting("allow_lan_direct", False))
            except Exception:
                try:
                    from backend.config import is_library_setup_completed
                    if is_library_setup_completed():
                        from backend.database import get_all_settings
                        allow_lan = bool(get_all_settings().get("allow_lan_direct", False))
                except Exception:
                    allow_lan = False
            bind_host = "0.0.0.0" if allow_lan else "127.0.0.1"

        self.bind_host = bind_host
        self.config = uvicorn.Config(
            app=self.app_instance,
            host=bind_host,
            port=port,
            log_level="warning",
            loop="asyncio",
            log_config=log_config
        )
        self.server = uvicorn.Server(self.config)

    def run(self):
        self.server.run()

    def stop(self, timeout: float = 3.0):
        self.server.should_exit = True
        self.server.force_exit = True
        self.join(timeout=timeout)

def safe_notify(icon: pystray.Icon, message: str, title: str = "Paperdana"):
    try:
        if hasattr(icon, "notify"):
            icon.notify(message, title)
    except Exception as e:
        logging.warning(f"트레이 알림 전달 실패: {e}")

# 11-1. Windows 방화벽 인바운드 포트 허용 제어 (backend.utils.firewall 일원화)
from backend.utils.firewall import is_firewall_rule_active, set_firewall_rule_sync

_active_tray_icon: Optional[object] = None


def stop_active_tray_icon() -> None:
    """웹 기반 재시작/업데이트 종료 직전 트레이 아이콘을 정상 제거해 유령 아이콘 잔류를 방지한다."""
    global _active_tray_icon
    ic = _active_tray_icon
    _active_tray_icon = None
    main_mod = sys.modules.get("__main__")
    if ic is None and main_mod and hasattr(main_mod, "_active_tray_icon"):
        ic = getattr(main_mod, "_active_tray_icon")
    if main_mod and hasattr(main_mod, "_active_tray_icon"):
        try:
            setattr(main_mod, "_active_tray_icon", None)
        except Exception:
            pass
    if ic is not None:
        try:
            ic.visible = False
        except Exception as e:
            logging.debug(f"트레이 아이콘 숨김 생략: {e}")
        try:
            ic.stop()
        except Exception as e:
            logging.debug(f"트레이 아이콘 종료 생략: {e}")


def _cleanup_stale_runtime_files() -> None:
    """시작 시점에 이전 세션이 비정상 종료되어 남아 있는 죽은 PID/PORT 파일을 정리합니다."""
    if not PID_FILE.exists():
        return
    try:
        old_pid_str = PID_FILE.read_text(encoding="utf-8").strip()
        if not old_pid_str.isdigit():
            PID_FILE.unlink(missing_ok=True)
            PORT_FILE.unlink(missing_ok=True)
            return
        old_pid = int(old_pid_str)
        if old_pid == os.getpid():
            return
        alive = False
        if sys.platform == "win32":
            import ctypes
            PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
            h_proc = ctypes.windll.kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, old_pid)
            if h_proc:
                exit_code = ctypes.c_ulong(0)
                if ctypes.windll.kernel32.GetExitCodeProcess(h_proc, ctypes.byref(exit_code)):
                    if exit_code.value == 259:  # STILL_ACTIVE
                        alive = True
                ctypes.windll.kernel32.CloseHandle(h_proc)
        else:
            try:
                os.kill(old_pid, 0)
                alive = True
            except OSError:
                alive = False
        if not alive:
            PID_FILE.unlink(missing_ok=True)
            PORT_FILE.unlink(missing_ok=True)
    except Exception:
        pass


# 12. 메인 실행 함수
def main():
    setup_logging()
    enable_windows_dpi_awareness()
    _cleanup_stale_runtime_files()
    check_single_instance_or_activate()
    enable_windows_modern_menu()

    from backend.config import is_library_setup_completed
    from backend.server_config import load_server_config
    sc = load_server_config()
    configured_port = int(sc.get("server_port") or (8283 if _is_dev_sandbox() else 8282))
    has_access_token = bool(str(sc.get("access_token") or "").strip())
    allow_lan_direct = bool(sc.get("allow_lan_direct", False)) and has_access_token
    if is_library_setup_completed():
        try:
            from backend.database import get_all_settings
            settings = get_all_settings()
            configured_port = int(settings.get("server_port", configured_port) or configured_port)
            allow_lan_direct = bool(settings.get("allow_lan_direct", allow_lan_direct)) and bool(
                str(settings.get("access_token") or sc.get("access_token") or "").strip()
            )
        except Exception as e:
            logging.info(f"[TrayApp] Library startup note: {e}")

    if _is_dev_sandbox() and configured_port == 8282:
        configured_port = 8283

    target_bind_host = "0.0.0.0" if allow_lan_direct else "127.0.0.1"
    active_port, is_fallback = find_available_port(configured_port, bind_host=target_bind_host)

    # 포트 및 PID 기록 (paperdana.port는 기존 스크립트 호환용 순수 정수 유지, paperdana.pid 분리)
    app.state.active_port = active_port
    try:
        PORT_FILE.write_text(str(active_port), encoding="utf-8")
        PID_FILE.write_text(str(os.getpid()), encoding="utf-8")
    except Exception:
        pass

    local_ip = get_local_ip()
    server_thread = ServerThread(port=active_port, app_instance=app, bind_host=target_bind_host)
    server_thread.start()

    _fw_cache = {"ts": 0.0, "val": False}

    def get_firewall_active_cached(force: bool = False) -> bool:
        now = time.monotonic()
        if force or (now - _fw_cache["ts"]) > 5.0:
            _fw_cache["val"] = is_firewall_rule_active(active_port)
            _fw_cache["ts"] = now
        return _fw_cache["val"]

    def is_lan_effectively_enabled() -> bool:
        """실제 서버가 0.0.0.0으로 바인딩되어 있고 Windows 방화벽 규칙도 활성화된 경우에만 True."""
        return server_thread.bind_host == "0.0.0.0" and get_firewall_active_cached()

    def on_open_browser(icon=None, item=None):
        from backend.services.app_launcher import open_paperdana_window
        open_paperdana_window(f"http://localhost:{active_port}")

    def on_open_connect_dialog(icon=None, item=None):
        from backend.services.app_launcher import find_windows_webview2_host
        wv_host = find_windows_webview2_host()
        if wv_host:
            try:
                subprocess.Popen([wv_host, "--connect"])
            except Exception as err:
                logging.debug("[TrayApp] --connect launch skipped: %s", err)

    def on_open_papers_folder(icon, item):
        if not is_library_setup_completed():
            safe_notify(icon, "먼저 웹 화면에서 서재 초기 설정을 완료해 주세요.", "Paperdana")
            on_open_browser()
            return
        from backend.config import get_papers_dir
        open_directory_in_explorer(get_papers_dir())

    def on_toggle_startup(icon, item):
        new_state = not is_startup_enabled()
        set_startup(new_state)
        msg = "윈도우 시작 시 자동 실행으로 등록되었습니다." if new_state else "자동 실행이 해제되었습니다."
        safe_notify(icon, msg, "Paperdana")

    def on_open_startup_settings(icon, item):
        if sys.platform == "win32":
            try:
                os.startfile("ms-settings:startupapps")
            except Exception as e:
                logging.error(f"시작 프로그램 설정 열기 실패: {e}")

    def cleanup_runtime_files():
        cleanup_own_runtime_files(PORT_FILE, PID_FILE)

    def on_restart(icon, item):
        python_exe = sys.executable
        tray_script = BASE_DIR / "backend" / "tray_app.py"
        launched = False
        # 재시작 도우미: stop_active/icon.stop()로 MainThread가 종료되기 전에 먼저 기동한다 (못 띄울 때만 폴백).
        try:
            from backend.restart_helper import launch_restart_helper
            launched = launch_restart_helper(python_exe, BASE_DIR, os.getpid(), runtime_dir=RUNTIME_DIR)
        except Exception as e:
            logging.error(f"Restart helper launch error: {e}")

        cleanup_runtime_files()
        server_thread.stop(timeout=2.0)
        release_single_instance_mutex()
        try:
            icon.stop()
        except Exception:
            pass

        if sys.platform == "win32" and not launched:
            try:
                import ctypes
                res = ctypes.windll.shell32.ShellExecuteW(
                    None,
                    "open",
                    str(python_exe),
                    f'"{tray_script}" --restart',
                    str(BASE_DIR),
                    0  # SW_HIDE
                )
                if res > 32:
                    launched = True
            except Exception as e:
                logging.error(f"ShellExecuteW restart error: {e}")

        if not launched:
            creation_flags = 0
            if sys.platform == "win32":
                creation_flags = subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP
            try:
                subprocess.Popen(
                    [python_exe, str(tray_script), "--restart"],
                    cwd=str(BASE_DIR),
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    creationflags=creation_flags,
                    close_fds=True
                )
            except Exception as e:
                logging.error(f"Restart error: {e}")

        time.sleep(0.3)
        os._exit(0)

    def on_exit(icon, item=None, *, close_app_windows: bool = True):
        if close_app_windows and sys.platform == "win32":
            try:
                from backend.services.app_launcher import close_local_windows_app_windows
                close_local_windows_app_windows()
            except Exception as err:
                logging.debug("[TrayApp] close local app windows skipped: %s", err)
        cleanup_runtime_files()
        server_thread.stop(timeout=2.0)
        if icon:
            icon.stop()
        else:
            release_single_instance_mutex()

    if pystray is None:
        import signal
        stop_event = threading.Event()

        def _handle_stop_sig(_signum, _frame):
            stop_event.set()

        for sig_name in ("SIGTERM", "SIGINT"):
            sig_obj = getattr(signal, sig_name, None)
            if sig_obj is not None:
                try:
                    signal.signal(sig_obj, _handle_stop_sig)
                except (ValueError, OSError) as exc:
                    logging.debug("[TrayApp] Signal handler registration skipped for %s: %s", sig_name, exc)

        logging.info(f"[TrayApp] Headless mode active on http://{local_ip}:{active_port}")
        try:
            while server_thread.is_alive() and not stop_event.is_set():
                stop_event.wait(timeout=1.0)
        except KeyboardInterrupt:
            pass
        finally:
            cleanup_runtime_files()
            server_thread.stop(timeout=3.0)
            release_single_instance_mutex()
        return

    from backend.services.app_launcher import find_windows_webview2_host
    has_webview2_connect = (sys.platform == "win32") and bool(find_windows_webview2_host())

    is_store_pkg = is_store_distribution()
    startup_menu_item = (
        item("윈도우 부팅 시 자동 실행...", on_open_startup_settings)
        if is_store_pkg
        else item("윈도우 부팅 시 자동 실행", on_toggle_startup, checked=lambda _it: is_startup_enabled())
    )

    menu = pystray.Menu(
        item(f"Paperdana - v{__version__}", None, enabled=False),
        item("서버: 내 PC 로컬 서버", None, enabled=False),
        item(
            "원격 서버 연결 설정...",
            on_open_connect_dialog,
            visible=lambda _it: has_webview2_connect,
        ),
        pystray.Menu.SEPARATOR,
        item("Paperdana 앱 열기", on_open_browser, default=True),
        item("현재 연결된 서재 폴더 열기", on_open_papers_folder),
        pystray.Menu.SEPARATOR,
        startup_menu_item,
        item("앱 재시작", on_restart),
        item("앱 종료", on_exit),
    )

    tooltip_addr = f"{local_ip}:{active_port}" if server_thread.bind_host == "0.0.0.0" else f"localhost:{active_port}"
    is_dev_visual = _should_use_dev_icon()
    icon = pystray.Icon(
        name="PaperdanaDev" if is_dev_visual else "Paperdana",
        icon=load_tray_icon(),
        title=f"{'[DEV] ' if is_dev_visual else ''}Paperdana v{__version__}\n서버 실행 중 ({tooltip_addr})",
        menu=menu
    )
    global _active_tray_icon
    _active_tray_icon = icon

    def setup_notify(icon):
        icon.visible = True
        if is_fallback:
            safe_notify(
                icon,
                f"기본 포트({configured_port})가 사용 중이어서 {active_port} 포트로 실행되었습니다.\n"
                f"PC 접속: http://localhost:{active_port}",
                "Paperdana 포트 자동 변경"
            )
        else:
            lan_line = f"\n동일 네트워크 접속: http://{local_ip}:{active_port}" if is_lan_effectively_enabled() else ""
            safe_notify(
                icon,
                f"Paperdana 서버가 백그라운드에서 실행되었습니다.\n"
                f"PC 접속: http://localhost:{active_port}{lan_line}",
                "Paperdana 준비 완료"
            )

    icon_keeper_stop = threading.Event()
    stop_signal_path = RUNTIME_DIR / "stop_local_tray.signal"
    try:
        if stop_signal_path.is_file():
            stop_signal_path.unlink()
    except OSError as err:
        logging.debug("[TrayApp] stale stop signal cleanup skipped: %s", err)

    if sys.platform == "win32":
        def _win_app_icon_keeper():
            from backend.services.app_launcher import ensure_windows_app_window_icons
            while not icon_keeper_stop.is_set():
                if stop_signal_path.is_file():
                    reason = ""
                    try:
                        reason = stop_signal_path.read_text(encoding="utf-8-sig").strip().lower()
                        stop_signal_path.unlink()
                    except OSError as err:
                        logging.debug("[TrayApp] stop signal unlink skipped: %s", err)
                    logging.info("[TrayApp] Stop signal received (%s); exiting local tray cleanly.", reason or "remote")
                    if reason == "window_close":
                        on_exit(icon, None, close_app_windows=True)
                    else:
                        on_exit(icon, None, close_app_windows=False)
                    return
                try:
                    ensure_windows_app_window_icons()
                except Exception as err:
                    logging.debug("[TrayApp] app icon keeper note: %s", err)
                icon_keeper_stop.wait(0.8)

        threading.Thread(target=_win_app_icon_keeper, daemon=True, name="PaperdanaAppIconKeeper").start()

    try:
        icon.run(setup=setup_notify)
    finally:
        icon_keeper_stop.set()
        if sys.platform == "win32":
            from backend.services.app_launcher import release_cached_win_hicons
            release_cached_win_hicons()
        cleanup_runtime_files()
        release_single_instance_mutex()

if __name__ == "__main__":
    try:
        main()
    except Exception:
        import datetime
        import traceback
        RUNTIME_DIR.mkdir(parents=True, exist_ok=True)
        err_log = RUNTIME_DIR / "paperdana_error.log"
        with open(err_log, "a", encoding="utf-8") as f:
            f.write(f"\n--- {datetime.datetime.now().isoformat(timespec='seconds')} ---\n")
            traceback.print_exc(file=f)
        release_single_instance_mutex()
