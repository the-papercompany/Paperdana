"""
Paperdana 재시작 도우미 (표준 라이브러리만 사용 — backend 의 다른 모듈을 불러오지 않는다).

옛 서버가 `os._exit` 로 사라진 뒤에도 살아 있는 독립 프로세스로, 새 트레이 앱이 '정말 떴는지'까지 책임진다.
- 옛 프로세스가 완전히 끝날 때까지 기다린다 (포트·뮤텍스가 확실히 풀린 뒤에 새로 띄운다).
- 의존성(requirements.txt)이 바뀌었으면 서버가 꺼진 지금 설치한다 (실행 중에는 .pyd 가 잠겨 설치가 깨질 수 있다).
- 새 트레이 앱의 stdout/stderr 를 paperdana_error.log 에 남긴다 (창 없이 뜨다 죽어도 원인이 보이게).
- paperdana.pid 가 생기고 서버 포트가 열릴 때까지 확인하고, 안 뜨면 최대 3번 다시 시도한다.
  두 번째 시도부터는 의존성을 강제로 다시 맞춘다 (반쯤 깨진 설치 복구).
- 과정은 paperdana_restart.log 에 남긴다.

사용: python backend/restart_helper.py --old-pid <PID> --base-dir <앱 폴더>
"""

import os
import sys
from pathlib import Path

_HERE = Path(__file__).resolve().parent
if __name__ == "__main__":
    # backend/ 안의 모듈이 표준 라이브러리 이름을 가리지 않게 스크립트 폴더를 검색 경로에서 뺀다
    def _is_here(p):
        try:
            return bool(p) and Path(p).resolve() == _HERE
        except Exception:
            return False

    sys.path = [p for p in sys.path if not _is_here(p)]

import argparse  # noqa: E402
import hashlib  # noqa: E402
import socket  # noqa: E402
import subprocess  # noqa: E402
import time  # noqa: E402

MAX_ATTEMPTS = 3
OLD_EXIT_WAIT_SEC = 20.0
ATTEMPT_TIMEOUT_SEC = 45.0
PIP_TIMEOUT_SEC = 300.0

_CREATE_NO_WINDOW = 0x08000000
_CREATE_NEW_PROCESS_GROUP = 0x00000200


# ── 호출하는 쪽에서 쓰는 함수 ─────────────────────────────────────────────────
def launch_restart_helper(python_exe, base_dir, old_pid, runtime_dir=None) -> bool:
    """이 파일을 독립 프로세스로 띄운다. 띄우지 못하면 False (호출한 쪽이 옛 방식으로 폴백)."""
    if sys.platform != "win32":
        return False
    helper = Path(__file__).resolve()
    base = str(Path(base_dir))
    # AUD-P1-05: MSIX 패키지 컨텍스트 보존과 핸들 격리를 위해 CreateProcessW(subprocess.Popen)를 1순위로 사용하고
    # 예외 발생 시에만 ShellExecuteW 폴백을 시도한다.
    try:
        cmd = [str(python_exe), str(helper), "--old-pid", str(int(old_pid)), "--base-dir", base]
        if runtime_dir:
            cmd.extend(["--runtime-dir", str(Path(runtime_dir))])
        subprocess.Popen(
            cmd,
            cwd=base,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=_CREATE_NO_WINDOW | _CREATE_NEW_PROCESS_GROUP,
            close_fds=True,
        )
        return True
    except Exception as exc:
        _log(Path(runtime_dir) if runtime_dir else Path(base_dir), f"Popen 기동 실패, ShellExecute 폴백 시도: {exc}")
    rt_arg = f' --runtime-dir "{Path(runtime_dir)}"' if runtime_dir else ""
    try:
        import ctypes

        params = f'"{helper}" --old-pid {int(old_pid)} --base-dir "{base}"{rt_arg}'
        # SW_HIDE = 0: 폴백 경로
        res = ctypes.windll.shell32.ShellExecuteW(None, "open", str(python_exe), params, base, 0)
        return bool(res > 32)
    except Exception:
        return False


# ── 작은 도구 ─────────────────────────────────────────────────────────────────
def _log(base: Path, msg: str) -> None:
    try:
        with (base / "paperdana_restart.log").open("a", encoding="utf-8") as f:
            f.write(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] {msg}\n")
    except OSError:
        return


def _alive(pid: int) -> bool:
    if not pid or pid <= 0:
        return False
    if sys.platform == "win32":
        try:
            import ctypes

            k32 = ctypes.windll.kernel32
            h = k32.OpenProcess(0x1000, False, int(pid))  # PROCESS_QUERY_LIMITED_INFORMATION
            if not h:
                return False
            code = ctypes.c_ulong(0)
            ok = k32.GetExitCodeProcess(h, ctypes.byref(code))
            k32.CloseHandle(h)
            return bool(ok) and code.value == 259  # STILL_ACTIVE
        except Exception:
            return False
    try:
        os.kill(int(pid), 0)
        return True
    except OSError:
        return False


def _read_int(path: Path) -> int:
    try:
        return int(path.read_text(encoding="utf-8").strip().split(":")[0])
    except (OSError, ValueError):
        return 0


def _port_open(port: int) -> bool:
    if not port:
        return False
    try:
        with socket.create_connection(("127.0.0.1", int(port)), timeout=1.0):
            return True
    except OSError:
        return False


def _kill_tree(pid: int) -> None:
    if sys.platform == "win32":
        try:
            subprocess.run(
                ["taskkill", "/F", "/T", "/PID", str(int(pid))],
                capture_output=True,
                timeout=15,
                creationflags=_CREATE_NO_WINDOW,
            )
        except Exception:
            return
    else:
        try:
            os.kill(int(pid), 9)
        except OSError:
            return


def _flags() -> int:
    return (_CREATE_NO_WINDOW | _CREATE_NEW_PROCESS_GROUP) if sys.platform == "win32" else 0


def _tail(path: Path, n: int = 600) -> str:
    try:
        data = path.read_bytes()[-n:]
        return data.decode("utf-8", errors="replace").strip()
    except OSError:
        return ""


# ── 의존성 ────────────────────────────────────────────────────────────────────
def _sync_requirements(base: Path, py: str, force: bool = False, runtime_dir: Path | None = None) -> bool:
    """앱 폴더(또는 개발 루트)의 .venv 를 쓸 때만, requirements.txt 가 마지막으로 설치한 것과 다르면(또는 force) 설치한다."""
    req = base / "requirements.txt"
    if not req.is_file():
        return True
    venv = base / ".venv"
    if not venv.is_dir() and base.name == "app" and (base.parent / "dev").is_dir() and (base.parent / ".venv").is_dir():
        venv = base.parent / ".venv"
    if not venv.is_dir():
        return True
    try:
        if not Path(py).resolve().is_relative_to(venv.resolve()):
            return True  # 이 앱의 .venv 가 아닌 파이썬은 건드리지 않는다
    except OSError:
        return True
    log_dir = runtime_dir if runtime_dir is not None else base
    mark = venv / ".requirements.sha256"
    cur = hashlib.sha256(req.read_bytes()).hexdigest().upper()
    try:
        saved = mark.read_text(encoding="utf-8").strip().upper()
    except OSError:
        saved = ""
    if saved == cur and not force:
        return True

    _log(log_dir, f"의존성 설치 시작 (force={force})")
    try:
        r = subprocess.run(
            [py, "-m", "pip", "install", "-r", str(req), "--quiet"],
            cwd=str(base),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=PIP_TIMEOUT_SEC,
            creationflags=_flags(),
        )
    except Exception as e:
        _log(log_dir, f"의존성 설치 예외: {e}")
        return False
    if r.returncode == 0:
        try:
            mark.write_text(cur, encoding="utf-8")
        except OSError as e:
            _log(log_dir, f"의존성 기록 실패: {e}")
        _log(log_dir, "의존성 설치 완료")
        return True
    _log(log_dir, f"의존성 설치 실패(코드 {r.returncode}): {(r.stderr or r.stdout or '').strip()[-300:]}")
    return False


# ── 본체 ──────────────────────────────────────────────────────────────────────
def run(old_pid: int, base: Path, py: str, runtime_dir: Path | None = None) -> bool:
    """옛 프로세스가 끝나길 기다린 뒤 새 트레이 앱을 띄우고, 뜬 것을 확인한다. 뜨면 True."""
    base = Path(base)
    rt = Path(runtime_dir) if runtime_dir is not None else base
    try:
        rt.mkdir(parents=True, exist_ok=True)
    except OSError:
        pass
    pid_file = rt / "paperdana.pid"
    port_file = rt / "paperdana.port"
    err_file = rt / "paperdana_error.log"
    tray = base / "backend" / "tray_app.py"
    _log(rt, f"재시작 도우미 시작 (옛 PID {old_pid})")

    deadline = time.time() + OLD_EXIT_WAIT_SEC
    while _alive(old_pid) and time.time() < deadline:
        time.sleep(0.2)
    if _alive(old_pid):
        _log(rt, "옛 프로세스가 끝나지 않아 강제 종료합니다")
        _kill_tree(old_pid)
        time.sleep(1.0)
    if _read_int(pid_file) == old_pid:
        try:
            pid_file.unlink()
        except OSError as e:
            _log(rt, f"옛 PID 파일 삭제 실패: {e}")

    for attempt in range(1, MAX_ATTEMPTS + 1):
        _sync_requirements(base, py, force=(attempt > 1), runtime_dir=rt)
        _log(rt, f"새 트레이 앱 기동 시도 {attempt}/{MAX_ATTEMPTS}")
        try:
            with err_file.open("ab") as ef:
                ef.write(f"\n--- restart attempt {attempt} ({time.strftime('%Y-%m-%d %H:%M:%S')}) ---\n".encode("utf-8"))
                ef.flush()
                proc = subprocess.Popen(
                    [py, str(tray), "--restart"],
                    cwd=str(base),
                    stdin=subprocess.DEVNULL,
                    stdout=ef,
                    stderr=ef,
                    creationflags=_flags(),
                    close_fds=True,
                )
        except Exception as e:
            _log(rt, f"기동 실패: {e}")
            time.sleep(1.0)
            continue

        deadline = time.time() + ATTEMPT_TIMEOUT_SEC
        died = False
        while time.time() < deadline:
            new_pid = _read_int(pid_file)
            if new_pid and new_pid != old_pid and _alive(new_pid) and _port_open(_read_int(port_file)):
                _log(rt, f"새 서버 확인 완료 (PID {new_pid})")
                return True
            if proc.poll() is not None:
                died = True
                break
            time.sleep(0.5)

        reason = "시작 중 종료됨" if died else "시간 안에 서버가 열리지 않음"
        _log(rt, f"시도 {attempt} 실패: {reason}. 오류 로그 끝부분: {_tail(err_file) or '(없음)'}")
        if not died:
            _kill_tree(proc.pid)
            time.sleep(1.0)

    _log(rt, "재시작에 실패했습니다. Paperdana를 다시 실행해 주세요.")
    return False


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--old-pid", type=int, default=0)
    ap.add_argument("--base-dir", required=True)
    ap.add_argument("--runtime-dir", default="")
    ap.add_argument("--python", default=sys.executable)
    args = ap.parse_args(argv)
    rt = Path(args.runtime_dir) if args.runtime_dir else None
    ok = run(args.old_pid, Path(args.base_dir), args.python, runtime_dir=rt)
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
