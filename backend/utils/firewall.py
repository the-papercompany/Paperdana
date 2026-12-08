"""
Windows Defender 방화벽 인바운드 포트 허용 제어 유틸리티 (UAC 권한 승격 지원)
"""
from __future__ import annotations

import ctypes
import logging
import os
import subprocess
import sys
from ctypes import wintypes
from pathlib import Path


def is_firewall_rule_active(port: int) -> bool:
    """Windows Defender 방화벽에 해당 포트의 Paperdana 인바운드 허용 규칙이 등록되어 있는지 확인합니다."""
    if sys.platform != "win32":
        return False
    try:
        rule_name = f"Paperdana Web Server (Port {port})"
        creation_flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
        res = subprocess.run(
            ["netsh", "advfirewall", "firewall", "show", "rule", f"name={rule_name}"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=creation_flags,
        )
        return res.returncode == 0
    except Exception:
        return False


def set_firewall_rule_sync(port: int, enable: bool, timeout: float = 45.0) -> bool:
    """Windows UAC 권한 승격을 통해 해당 포트 및 Python 실행파일의 방화벽 인바운드 규칙을 등록 또는 삭제합니다 (동기 대기).

    H-02: %TEMP%에 배치 파일을 생성하지 않는다. 임시 파일 경로 예측 및 쓰기~실행 사이
    내용 변조(TOCTOU) 취약점을 원천 차단하기 위해, PowerShell 인라인 -Command로 호출하고
    실제 프로세스 종료 코드를 검증한다.
    """
    if sys.platform != "win32":
        return False

    rule_name_port = f"Paperdana Web Server (Port {port})"
    rule_name_legacy_app = "Paperdana Python App"
    rule_name_exe = f"Paperdana Python {port}"
    rule_name_base_exe = f"Paperdana Python Base {port}"

    # 포트 정수 검증 및 작은따옴표 문자열 이중화 (PowerShell 주입 방어)
    safe_port = int(port)
    ps_port = str(safe_port)
    exe_paths = []
    try:
        cur_exe = Path(sys.executable).resolve()
        exe_paths.append(cur_exe)
    except Exception as e:
        logging.debug(f"sys.executable 경로 확인 생략: {e}")
    try:
        base_py = (Path(sys.base_prefix) / "python.exe").resolve()
        if base_py.is_file() and all(str(base_py).lower() != str(p).lower() for p in exe_paths):
            exe_paths.append(base_py)
    except Exception as e:
        logging.debug(f"base_prefix python.exe 경로 확인 생략: {e}")

    ps_exe = str(exe_paths[0]).replace("'", "''") if exe_paths else str(Path(sys.executable)).replace("'", "''")
    ps_base_exe = str(exe_paths[1]).replace("'", "''") if len(exe_paths) > 1 else ""

    if enable:
        base_rule_stmt = (
            f"; New-NetFirewallRule -DisplayName '{rule_name_base_exe}' -Direction Inbound "
            f"-Action Allow -Program '{ps_base_exe}' -Profile Any -ErrorAction Stop | Out-Null"
            if ps_base_exe
            else ""
        )
        script = (
            f"Remove-NetFirewallRule -DisplayName '{rule_name_port}' -ErrorAction SilentlyContinue; "
            f"Remove-NetFirewallRule -DisplayName '{rule_name_legacy_app}' -ErrorAction SilentlyContinue; "
            f"Remove-NetFirewallRule -DisplayName '{rule_name_exe}' -ErrorAction SilentlyContinue; "
            f"Remove-NetFirewallRule -DisplayName '{rule_name_base_exe}' -ErrorAction SilentlyContinue; "
            f"New-NetFirewallRule -DisplayName '{rule_name_port}' -Direction Inbound "
            f"-Action Allow -Protocol TCP -LocalPort {ps_port} -Profile Any "
            f"-ErrorAction Stop | Out-Null; "
            f"New-NetFirewallRule -DisplayName '{rule_name_exe}' -Direction Inbound "
            f"-Action Allow -Program '{ps_exe}' -Profile Any -ErrorAction Stop | Out-Null"
            f"{base_rule_stmt}"
        )
    else:
        script = (
            f"Remove-NetFirewallRule -DisplayName '{rule_name_port}' -ErrorAction SilentlyContinue; "
            f"Remove-NetFirewallRule -DisplayName '{rule_name_legacy_app}' -ErrorAction SilentlyContinue; "
            f"Remove-NetFirewallRule -DisplayName '{rule_name_exe}' -ErrorAction SilentlyContinue; "
            f"Remove-NetFirewallRule -DisplayName '{rule_name_base_exe}' -ErrorAction SilentlyContinue"
        )

    class SHELLEXECUTEINFO(ctypes.Structure):
        _fields_ = [
            ("cbSize", wintypes.DWORD),
            ("fMask", wintypes.ULONG),
            ("hwnd", wintypes.HWND),
            ("lpVerb", wintypes.LPCWSTR),
            ("lpFile", wintypes.LPCWSTR),
            ("lpParameters", wintypes.LPCWSTR),
            ("lpDirectory", wintypes.LPCWSTR),
            ("nShow", ctypes.c_int),
            ("hInstApp", wintypes.HINSTANCE),
            ("lpIDList", ctypes.c_void_p),
            ("lpClass", wintypes.LPCWSTR),
            ("hkeyClass", wintypes.HKEY),
            ("dwHotKey", wintypes.DWORD),
            ("hIconOrMonitor", wintypes.HANDLE),
            ("hProcess", wintypes.HANDLE),
        ]

    SEE_MASK_NOCLOSEPROCESS = 0x00000040
    SW_HIDE = 0

    sei = SHELLEXECUTEINFO()
    sei.cbSize = ctypes.sizeof(SHELLEXECUTEINFO)
    sei.fMask = SEE_MASK_NOCLOSEPROCESS
    sei.lpVerb = "runas"
    sei.lpFile = "powershell.exe"
    sei.lpParameters = (
        f"-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden "
        f"-Command \"{script}\""
    )
    sei.lpDirectory = None
    sei.nShow = SW_HIDE

    try:
        success = ctypes.windll.shell32.ShellExecuteExW(ctypes.byref(sei))
        if not success:
            return False

        if not sei.hProcess:
            return False

        # H-02: 실제 종료 코드를 대기 및 확인하여 성공 여부 반환
        ctypes.windll.kernel32.WaitForSingleObject(sei.hProcess, int(timeout * 1000))
        exit_code = wintypes.DWORD()
        ok = ctypes.windll.kernel32.GetExitCodeProcess(sei.hProcess, ctypes.byref(exit_code))
        ctypes.windll.kernel32.CloseHandle(sei.hProcess)
        return bool(ok) and exit_code.value == 0
    except Exception as e:
        logging.error(f"Firewall ShellExecuteExW error: {e}")
        return False
