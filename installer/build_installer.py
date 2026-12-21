"""Paperdana 오프라인 올인원 단일 설치 파일(`Paperdana-Setup-vX.Y.Z.exe`) 빌더. [공개 SSOT]

본 파일은 공개 저장소 루트의 `installer/` 트리에 있는 **빌드 로직 단일 진실원(SSOT)**이다.
비공개 개발 저장소의 `dev/installer/build_installer.py`는 이 파일을 import해 로컬 경로만
주입하는 얇은 래퍼다(261130-public_transparent_build_and_smartscreen_plan.md §10 D-2).
빌드 로직 변경은 반드시 이 파일에 반영한다.

구성 요소 (단일 `.exe` 내부에 압축 내장):
  1. 앱 런타임 트리 전체 (`APP_ROOT`, 순수 런타임 코드·정적 자산, `.venv`/임시파일 제외)
  2. `Paperdana.exe` (무콘솔 네이티브 실행기, `favicon.ico` 내장)
  3. `Uninstall-Paperdana.exe` (Windows '설치된 앱' 연동 제거기, `<내 문서>\\Paperdana` 서재 영구 보존)
  4. `runtime/python/` (재배치 가능한 독립 실행형 CPython 3.12, `__pycache__`/`*.pyc` 제거)
  5. `runtime/uv.exe` + `runtime/wheels/*.whl` (`pip` + `requirements.txt` 오프라인 휠 캐시)

경로 자동 감지:
  - 공개 저장소: 저장소 루트 = 앱 코드 루트 (`installer/`의 형제)
  - 비공개 개발 저장소: `installer/`는 루트에, 앱 코드는 `app/`에 (또는 `dev/installer/` 래퍼 경유)
  - `PAPERDANA_APP_ROOT` / `PAPERDANA_SRC_DIR` / `PAPERDANA_DIST_DIR` /
    `PAPERDANA_CACHE_DIR` / `PAPERDANA_BIN_DIR` / `PAPERDANA_UV_LOCAL` /
    `PAPERDANA_PYTHON_DIR` / `PAPERDANA_PYTHON_SOURCE` 환경 변수로 위 감지를
    명시적으로 재정의할 수 있다.
  - `PAPERDANA_PYTHON_SOURCE=pinned`: 페이로드에 팩킹할 사용자 재배치용 런타임을
    버전·SHA-256 고정 python-build-standalone 슬림 CPython(`ensure_pbs_runtime`)으로
    사용한다. 빌드 해석기(GitHub Actions setup-python 전체 CPython)와 분리해
    빌드 머신의 Doc/·인스톨러 바이너리·빌드 의존성 site-packages 가 페이로드에
    혼입되는 것을 막는다. `PAPERDANA_PYTHON_DIR` 로 디렉터리를 직접 지정할 수도 있다.

보안·개인정보 안전장치 (AGENTS.md §0, §9):
  - 앱 런타임 트리 내부에 개발 전용 파일이 유입되지 않았는지 검증
  - 페이로드 ZIP 내 모든 엔트리에 빌드 머신 사용자 계정명·호스트명·워크스페이스
    로컬 경로 바이트가 `0건`인지 전수 검사
  - 공개 저장소(GitHub Actions 러너)에서는 빌드 머신이 별도 컴퓨터이므로 개발 PC 정보
    혼입 자체가 구조적으로 불가능하다. 1차 검증(개발 저장소 공개 스테이징 게이트)과
    2차 검증(여기서의 하드코딩 문자열 스캔)의 이중 방어 구조다.

사용:
    python installer/build_installer.py             # 전체 설치 파일 빌드
    python installer/build_installer.py --out <경로> # 임의 출력 위치 지정
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import os
import re
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import time
import urllib.request
import zipfile
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

INSTALLER_DIR = Path(__file__).resolve().parent
REPO_ROOT = INSTALLER_DIR.parent


def _detect_app_root() -> Path:
    """앱 코드 루트를 자동 감지한다. (공개 저장소: 루트, 개발 저장소: app/)"""
    env_root = os.environ.get("PAPERDANA_APP_ROOT", "").strip()
    if env_root:
        p = Path(env_root).resolve()
        if (p / "backend" / "version.py").is_file():
            return p
        raise RuntimeError(f"PAPERDANA_APP_ROOT 가 유효하지 않습니다 (backend/version.py 부재): {p}")
    candidates = (
        REPO_ROOT / "app",        # 루트에 installer/와 app/가 나란한 개발 레이아웃
        REPO_ROOT,                # 공개 저장소 레이아웃 (앱 코드가 저장소 루트에 있음)
        REPO_ROOT.parent / "app", # dev/installer/ 래퍼 경유 개발 레이아웃
    )
    for c in candidates:
        if (c / "backend" / "version.py").is_file():
            return c
    raise RuntimeError(
        "app/backend/version.py 을 찾을 수 없습니다. PAPERDANA_APP_ROOT 환경 변수로 명시하십시오."
    )


APP_ROOT = _detect_app_root()
# PII 로컬 경로 토큰 대상 루트 (개발 저장소: 프로젝트 루트, 공개 빌드: 러너 체크아웃 루트)
WORKSPACE_ROOT = APP_ROOT.parent if APP_ROOT.name == "app" else APP_ROOT

_SRC_ENV = os.environ.get("PAPERDANA_SRC_DIR", "").strip()
SRC_DIR = Path(_SRC_ENV).resolve() if _SRC_ENV else INSTALLER_DIR / "src"
_CACHE_ENV = os.environ.get("PAPERDANA_CACHE_DIR", "").strip()
CACHE_DIR = Path(_CACHE_ENV).resolve() if _CACHE_ENV else INSTALLER_DIR / ".cache"
_DIST_ENV = os.environ.get("PAPERDANA_DIST_DIR", "").strip()
DIST_DIR = Path(_DIST_ENV).resolve() if _DIST_ENV else INSTALLER_DIR / "dist"
_BIN_ENV = os.environ.get("PAPERDANA_BIN_DIR", "").strip()
LAUNCHER_BIN_DIR = Path(_BIN_ENV).resolve() if _BIN_ENV else INSTALLER_DIR / "bin"

DEFAULT_PRIVATE_BLOCKLIST = WORKSPACE_ROOT / "dev" / "runtime" / "private_blocklist.txt"

WEBVIEW2_NUGET_VERSION = "1.0.4370.26"
WEBVIEW2_NUGET_SHA256 = "1c0dacac84b70109b3fd42f90c53a0ba942abc3a87590d7a4e0ccd86e4a06cf4"
WEBVIEW2_NUGET_URL = (
    f"https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/"
    f"{WEBVIEW2_NUGET_VERSION}/microsoft.web.webview2.{WEBVIEW2_NUGET_VERSION}.nupkg"
)
WEBVIEW2_SDK_ENTRIES = {
    "lib/net462/Microsoft.Web.WebView2.Core.dll": "Microsoft.Web.WebView2.Core.dll",
    "lib/net462/Microsoft.Web.WebView2.WinForms.dll": "Microsoft.Web.WebView2.WinForms.dll",
    "runtimes/win-x64/native/WebView2Loader.dll": "WebView2Loader.dll",
}

# uv 바이너리는 "latest"가 아니라 버전·SHA-256을 고정해 공개 빌드의 입력을 확정한다.
UV_VERSION = "0.13.9"
UV_SHA256 = "edd61f7f5728a56cc62455386661860bdfc7bab65872f39b0c25bdcc1d8e1beb"
UV_URL = (
    "https://github.com/astral-sh/uv/releases/download/"
    f"{UV_VERSION}/uv-x86_64-pc-windows-msvc.zip"
)

MAGIC_FOOTER = b"PDSETUP1"

# .git: 공개 저장소 Actions 체크아웃은 저장소 루트에 runner 의 .git(호스트명 포함 reflog)을 만들므로
# 런타임 페이로드에 포함되면 zero-PII 스캔(hostname_utf8)에 걸려 빌드가 중단된다. git 메타데이터는
# 런타임에 불필요해 항상 제외한다.
# .cache: 공개 레이아웃(저장소 루트 = APP_ROOT)에서는 이 빌드 실행 중 runner 가 installer/.cache 에
# 만드는 uv.exe/WebView2/오프라인 휠 캐시가 app/ 섹션에 중복 팩킹되는 문제를 막는다
# (동일 콘텐츠는 runtime/uv.exe, runtime/wheels/ 에 이미 포함).
# installer: 공개 레이아웃에서 저장소 루트 = APP_ROOT 이므로 빌드 소스·bin/·dist/ 가
# 사용자 설치 경로의 app/installer/ 아래로 중복 팩킹되지 않도록 제외한다.
APP_SKIP_DIRS = {".venv", "venv", "ENV", "__pycache__", "host_config", "Pd_Libraries", ".pytest_cache", ".ruff_cache", ".github", ".git", ".cache", "installer"}
APP_SKIP_EXTS = {".pyc", ".pyo", ".log", ".pid", ".port", ".bak"}
APP_SKIP_FILES = {".gitignore", ".dockerignore", "Dockerfile"}
# Doc: CPython 전체 배포판(actions/setup-python)에 들어 있는 공식 문서 디렉터리로 런타임에 불필요.
PY_SKIP_DIRS = {"__pycache__", "test", "tests", "idle_test", "Doc"}
# python-*.exe: CPython 전체 배포판 루트의 인스톨러 바이너리(약 27 MB)로 런타임에 불필요.
PY_SKIP_EXTS = {".pyc", ".pyo", ".pdb"}
VCPP_RUNTIME_DLLS = ("msvcp140.dll", "msvcp140_1.dll", "msvcp140_2.dll", "concrt140.dll")
REQUIRED_VCPP_DLLS = ("msvcp140.dll", "msvcp140_1.dll")


def _safe_relative(path: Path) -> Path:
    try:
        return path.relative_to(WORKSPACE_ROOT)
    except ValueError:
        return path


def read_app_version() -> str:
    ver_txt = (APP_ROOT / "backend" / "version.py").read_text(encoding="utf-8")
    m = re.search(r'__version__\s*=\s*["\']([^"\']+)["\']', ver_txt)
    if not m:
        raise RuntimeError("app/backend/version.py 에서 __version__ 을 찾을 수 없습니다.")
    ver = m.group(1).strip()
    if not re.match(r"^\d+\.\d+\.\d+$", ver):
        raise RuntimeError(f"app/backend/version.py 의 __version__ 이 SemVer 형식이 아닙니다: {ver!r}")
    return ver


def read_app_brand() -> dict[str, str]:
    """app/backend/version.py 단일 진실원에서 브랜드 상수들을 읽어온다."""
    import importlib.util

    ver_path = APP_ROOT / "backend" / "version.py"
    spec = importlib.util.spec_from_file_location("_paperdana_version_ssot", str(ver_path))
    if spec is None or spec.loader is None:
        raise RuntimeError(f"version.py 로드 실패: {ver_path}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return {
        "title": str(getattr(mod, "__title__", "Paperdana")),
        "title_ko": str(getattr(mod, "__title_ko__", "페이퍼다나")),
        "tagline_ko": str(getattr(mod, "__tagline_ko__", "인문학 공부를 위한 논문 관리 앱")),
        "description": str(getattr(mod, "__description__", "")),
        "description_ko": str(getattr(mod, "__description_ko__", "페이퍼다나: 인문학 공부를 위한 논문 관리 앱")),
        "shortcut_description": str(getattr(mod, "__shortcut_description__", "페이퍼다나 - 인문학 공부를 위한 논문 관리 앱")),
        "company_ko": str(getattr(mod, "__company_ko__", "페이퍼컴퍼니")),
        "copyright": str(getattr(mod, "__copyright__", "\u00A9 2026 페이퍼컴퍼니")),
        "homepage_url": str(getattr(mod, "__homepage_url__", "https://paperdana.com")),
        "repo_url": str(getattr(mod, "__repo_url__", "https://github.com/the-papercompany/Paperdana")),
    }


def _cs_escape(val: str) -> str:
    return val.replace("\\", "\\\\").replace('"', '\\"')


def find_csc_exe() -> Path:
    win_dir = Path(os.environ.get("WINDIR", r"C:\Windows"))
    candidates = [
        win_dir / "Microsoft.NET" / "Framework64" / "v4.0.30319" / "csc.exe",
        win_dir / "Microsoft.NET" / "Framework" / "v4.0.30319" / "csc.exe",
    ]
    for c in candidates:
        if c.is_file():
            return c
    raise RuntimeError(".NET Framework 4.x csc.exe 컴파일러를 찾을 수 없습니다.")


UV_EXE_SHA256 = "7e6349bc24cfc7249f892c41298e4371826a19008c3cbcfe13eacd08ac398470"
WEBVIEW2_DLL_SHA256S = {
    "Microsoft.Web.WebView2.Core.dll": "43319abb99f77a74cc7e05c987e8e3dc9029bfd95bb2bbb9eef61c4976998313",
    "Microsoft.Web.WebView2.WinForms.dll": "ad7fa76950f997368c17e8cc83cbaa2e75f8f9b4e66ad793ced7db82cb66caec",
    "WebView2Loader.dll": "37996d81f0f3a13e93549f74f722fce25d70b00e93e4a470c34b75d7231bfd1d",
}
PBS_ROOT_FILE_SHA256S = {
    "python.exe": "ef26fdfcf1bb24c3e353cf9232da1b906be1159fbe41430929e98e304a842fb0",
    "python312.dll": "ab3636ecb7b78d32aa80afc5f848515ac7a7a283925db5d195bc0602680cd205",
}


def _file_sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest().lower()


def ensure_uv_binary() -> Path:
    """고정 버전(`UV_VERSION`)의 uv.exe 를 캐시·반환한다. (공개 빌드 입력 고정 + 캐시 히트 SHA-256 재검증)"""
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cached_uv = CACHE_DIR / f"uv-{UV_VERSION}.exe"
    if cached_uv.is_file():
        if _file_sha256(cached_uv) == UV_EXE_SHA256:
            return cached_uv
        print(f"[!] Cached {cached_uv.name} SHA-256 mismatch — discarding and re-downloading...")
        cached_uv.unlink(missing_ok=True)

    # 로컬 우회(개발 PC의 기존 캐시 재사용): 버전과 SHA-256이 고정값과 정확히 일치해야 함
    local_uv = os.environ.get("PAPERDANA_UV_LOCAL", "").strip()
    if local_uv:
        lp = Path(local_uv)
        if lp.is_file() and _file_sha256(lp) == UV_EXE_SHA256:
            r = subprocess.run([str(lp), "--version"], capture_output=True, text=True, check=False)
            if r.returncode == 0 and r.stdout.strip().startswith(f"uv {UV_VERSION}"):
                shutil.copy2(lp, cached_uv)
                return cached_uv

    zip_path = CACHE_DIR / f"uv-{UV_VERSION}.zip"
    print(f"[*] Downloading pinned uv {UV_VERSION} for offline installer cache...")
    urllib.request.urlretrieve(UV_URL, zip_path)
    actual = hashlib.sha256(zip_path.read_bytes()).hexdigest()
    if actual != UV_SHA256:
        zip_path.unlink(missing_ok=True)
        raise RuntimeError(
            f"uv {UV_VERSION} 다운로드 파일 SHA-256 불일치: "
            f"기대 {UV_SHA256[:16]}... 실제 {actual[:16]}... "
            "(UV_VERSION/UV_SHA256 상수를 갱신했는지 확인)"
        )
    with zipfile.ZipFile(zip_path, "r") as zf:
        for member in zf.namelist():
            if member.endswith("uv.exe"):
                cached_uv.write_bytes(zf.read(member))
                break
    zip_path.unlink(missing_ok=True)
    if not cached_uv.is_file():
        raise RuntimeError("uv.exe 를 준비하지 못했습니다.")
    return cached_uv


def ensure_webview2_sdk() -> Path:
    """Microsoft.Web.WebView2 (.NET Framework 4.6.2 + x64 Loader) DLL 3종을 캐시·반환한다."""
    sdk_dir = CACHE_DIR / f"webview2_{WEBVIEW2_NUGET_VERSION}"
    marker = sdk_dir / ".complete"
    expected_names = tuple(WEBVIEW2_SDK_ENTRIES.values())
    if marker.is_file() and all((sdk_dir / name).is_file() for name in expected_names):
        if all(_file_sha256(sdk_dir / name) == WEBVIEW2_DLL_SHA256S[name] for name in expected_names):
            return sdk_dir
        print(f"[!] Cached WebView2 SDK ({WEBVIEW2_NUGET_VERSION}) SHA-256 mismatch — re-downloading...")
        shutil.rmtree(sdk_dir, ignore_errors=True)

    sdk_dir.mkdir(parents=True, exist_ok=True)
    nupkg_path = sdk_dir / f"microsoft.web.webview2.{WEBVIEW2_NUGET_VERSION}.nupkg"
    print(f"[*] Downloading Microsoft.Web.WebView2 ({WEBVIEW2_NUGET_VERSION}) for offline installer cache...")
    urllib.request.urlretrieve(WEBVIEW2_NUGET_URL, nupkg_path)
    try:
        actual_sha = hashlib.sha256(nupkg_path.read_bytes()).hexdigest()
        if actual_sha.lower() != WEBVIEW2_NUGET_SHA256.lower():
            raise RuntimeError(
                f"WebView2 SDK SHA-256 불일치: 기대={WEBVIEW2_NUGET_SHA256}, 실제={actual_sha} "
                "(WEBVIEW2_NUGET_VERSION/WEBVIEW2_NUGET_SHA256 상수를 확인하십시오)"
            )
        with zipfile.ZipFile(nupkg_path, "r") as zf:
            for member_path, out_name in WEBVIEW2_SDK_ENTRIES.items():
                data = zf.read(member_path)
                (sdk_dir / out_name).write_bytes(data)
    finally:
        nupkg_path.unlink(missing_ok=True)

    missing = [name for name in expected_names if not (sdk_dir / name).is_file()]
    if missing:
        raise RuntimeError(f"WebView2 SDK DLL을 준비하지 못했습니다: {missing}")
    marker.write_text(WEBVIEW2_NUGET_VERSION, encoding="utf-8")
    return sdk_dir


def ensure_offline_wheels() -> Path:
    req_file = APP_ROOT / "requirements.txt"
    req_hash = hashlib.sha256(req_file.read_bytes()).hexdigest()[:16]
    wheels_dir = CACHE_DIR / f"wheels_{req_hash}"
    marker = wheels_dir / ".complete"
    if marker.is_file() and any(wheels_dir.glob("*.whl")):
        print(f"[*] Reusing cached offline wheels ({wheels_dir.name})")
        return wheels_dir

    if wheels_dir.exists():
        shutil.rmtree(wheels_dir)
    wheels_dir.mkdir(parents=True, exist_ok=True)

    print("[*] Downloading offline wheels for pip + requirements.txt...")
    cmd = [
        sys.executable, "-m", "pip", "download",
        "--dest", str(wheels_dir),
        "--only-binary", ":all:",
        "pip",
        "-r", str(req_file),
    ]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        # Fallback without --only-binary if a pure package requires sdist wheel build
        cmd_fb = [
            sys.executable, "-m", "pip", "download",
            "--dest", str(wheels_dir),
            "pip",
            "-r", str(req_file),
        ]
        r2 = subprocess.run(cmd_fb, capture_output=True, text=True)
        if r2.returncode != 0:
            raise RuntimeError(f"pip download 실패:\n{r2.stdout}\n{r2.stderr}")
    marker.write_text(req_hash, encoding="utf-8")
    return wheels_dir


# python-build-standalone 고정 런타임: 공개 빌드 머신(GitHub Actions)은 setup-python 의
# "전체 CPython 배포판"(Doc/, python-3.x-amd64.exe 인스톨러 바이너리, 빌드 의존성
# site-packages 포함)이 페이로드에 혼입되어 개발 PC 빌드(슬림 python-build-standalone)의
# 약 2배 용량이 되는 문제를 막기 위해, 사용자 재배치용 런타임은 버전·SHA-256 고정
# python-build-standalone 슬림 빌드를 별도 입력으로 사용한다. (uv.exe 고정과 같은 원리)
PBS_TAG = "20261124"
PBS_ARCHIVE_NAME = f"cpython-3.12.16+{PBS_TAG}-x86_64-pc-windows-msvc-install_only.tar.gz"
PBS_SHA256 = "8152ff5b6c6c044ddbbaa3531dda59cb9ce5bd6cb670d4c9ac2e3ab91afa8778"
PBS_URL = (
    f"https://github.com/astral-sh/python-build-standalone/releases/download/"
    f"{PBS_TAG}/{PBS_ARCHIVE_NAME}"
)


def ensure_pbs_runtime() -> Path:
    """고정 릴리즈(`PBS_TAG`)의 python-build-standalone 슬림 CPython 을 캐시·반환한다. (공개 빌드 입력 고정)"""
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cached = CACHE_DIR / f"python-pbs-{PBS_TAG}"
    if (cached / "python.exe").is_file():
        if all(
            (cached / fname).is_file() and _file_sha256(cached / fname) == exp_sha
            for fname, exp_sha in PBS_ROOT_FILE_SHA256S.items()
        ):
            return cached
        print(f"[!] Cached python-pbs-{PBS_TAG} SHA-256 mismatch — discarding and re-downloading...")
        shutil.rmtree(cached, ignore_errors=True)

    staging = CACHE_DIR / f"python-pbs-{PBS_TAG}.staging"
    tar_path = CACHE_DIR / f"python-pbs-{PBS_TAG}.tar.gz"
    print(f"[*] Downloading pinned python-build-standalone {PBS_TAG} runtime for offline installer...")
    urllib.request.urlretrieve(PBS_URL, tar_path)
    actual = hashlib.sha256(tar_path.read_bytes()).hexdigest()
    if actual != PBS_SHA256:
        tar_path.unlink(missing_ok=True)
        raise RuntimeError(
            f"python-build-standalone {PBS_TAG} 다운로드 파일 SHA-256 불일치: "
            f"기대 {PBS_SHA256[:16]}... 실제 {actual[:16]}... "
            "(PBS_TAG/PBS_SHA256 상수를 갱신했는지 확인)"
        )
    if staging.exists():
        shutil.rmtree(staging)
    staging.mkdir(parents=True, exist_ok=True)
    r = subprocess.run(["tar", "-xzf", str(tar_path), "-C", str(staging)], capture_output=True, text=True)
    tar_path.unlink(missing_ok=True)
    if r.returncode != 0:
        shutil.rmtree(staging, ignore_errors=True)
        raise RuntimeError(f"python-build-standalone 추출 실패:\n{r.stdout}\n{r.stderr}")
    extracted = staging / "python"
    if not (extracted / "python.exe").is_file():
        shutil.rmtree(staging, ignore_errors=True)
        raise RuntimeError("python-build-standalone 해제 결과에서 python.exe 를 찾지 못했습니다.")
    if cached.exists():
        shutil.rmtree(cached)
    last_err: Exception | None = None
    for attempt in range(6):
        try:
            os.replace(str(extracted), str(cached))
            last_err = None
            break
        except PermissionError as exc:
            last_err = exc
            time.sleep(0.5 * (attempt + 1))
    if last_err is not None:
        # Windows Defender / 파일 인덱서 잠금으로 rename 이 계속 거부되면 복사로 폴백
        shutil.copytree(extracted, cached)
    shutil.rmtree(staging, ignore_errors=True)
    return cached


def resolve_standalone_python_dir() -> Path:
    # 페이로드에 팩킹할 Python 트리(사용자 재배치용 런타임) 선택:
    # - PAPERDANA_PYTHON_DIR: 명시적 디렉터리 지정(개발 PC uv-managed Python 재사용 등)
    # - PAPERDANA_PYTHON_SOURCE=pinned: 고정 python-build-standalone 슬림 빌드(공개 Actions 빌드 권장)
    # - 미지정: 빌드 해석기 base_prefix(개발 PC uv-managed Python = 기존 동작)
    env_dir = os.environ.get("PAPERDANA_PYTHON_DIR", "").strip()
    env_src = os.environ.get("PAPERDANA_PYTHON_SOURCE", "").strip().lower()
    if env_dir:
        base = Path(env_dir).resolve()
    elif env_src in ("pinned", "pbs", "python-build-standalone"):
        base = ensure_pbs_runtime()
    else:
        base = Path(sys.base_prefix).resolve()
    py_exe = base / "python.exe"
    if not py_exe.is_file():
        raise RuntimeError(f"독립 Python 실행 파일을 찾을 수 없습니다: {py_exe}")
    return base


def resolve_vcpp_runtime_dlls(py_base_dir: Path) -> list[Path]:
    """순정 Windows PC(VC++ 재배포 패키지 미설치 환경)에서 pymupdf/onnxruntime 로드에 필요한 VC++ 런타임 DLL을 수집한다."""
    win_dir = Path(os.environ.get("WINDIR", r"C:\Windows"))
    search_dirs = [py_base_dir, win_dir / "System32"]
    found: list[Path] = []
    found_names: set[str] = set()
    for dll_name in VCPP_RUNTIME_DLLS:
        for d in search_dirs:
            candidate = d / dll_name
            if candidate.is_file():
                found.append(candidate)
                found_names.add(dll_name.lower())
                break
    missing_req = [name for name in REQUIRED_VCPP_DLLS if name.lower() not in found_names]
    if missing_req:
        raise RuntimeError(
            f"필수 Visual C++ 런타임 DLL을 찾을 수 없습니다: {missing_req}. "
            "빌드 머신에 Microsoft Visual C++ 2015-2022 Redistributable (x64)가 설치되어 있어야 합니다."
        )
    return found


def compile_csharp(
    csc: Path,
    source_cs: Path,
    out_exe: Path,
    icon_ico: Path,
    version: str,
    references: list[str],
    resources: list[tuple[Path, str]] | None = None,
) -> None:
    parts = [int(x) for x in re.findall(r"\d+", version)[:3]]
    while len(parts) < 3:
        parts.append(0)
    ver4 = f"{parts[0]}.{parts[1]}.{parts[2]}.0"

    brand = read_app_brand()
    with tempfile.TemporaryDirectory(prefix="pd-csver-") as td:
        ver_cs = Path(td) / "VersionInfo.cs"
        ver_cs.write_text(
            f'using System.Reflection;\n'
            f'[assembly: AssemblyCompany("{_cs_escape(brand["company_ko"])}")]\n'
            f'[assembly: AssemblyVersion("{ver4}")]\n'
            f'[assembly: AssemblyFileVersion("{ver4}")]\n'
            f'[assembly: AssemblyInformationalVersion("{version}")]\n',
            encoding="utf-8",
        )
        brand_cs = Path(td) / "BrandInfo.cs"
        brand_cs.write_text(
            'internal static class PaperBrand\n'
            '{\n'
            f'    public const string Title = "{_cs_escape(brand["title"])}";\n'
            f'    public const string TitleKo = "{_cs_escape(brand["title_ko"])}";\n'
            f'    public const string TaglineKo = "{_cs_escape(brand["tagline_ko"])}";\n'
            f'    public const string Description = "{_cs_escape(brand["description"])}";\n'
            f'    public const string DescriptionKo = "{_cs_escape(brand["description_ko"])}";\n'
            f'    public const string ShortcutDescription = "{_cs_escape(brand["shortcut_description"])}";\n'
            f'    public const string CompanyKo = "{_cs_escape(brand["company_ko"])}";\n'
            f'    public const string Copyright = "{_cs_escape(brand["copyright"])}";\n'
            f'    public const string HomepageUrl = "{_cs_escape(brand["homepage_url"])}";\n'
            f'    public const string RepoUrl = "{_cs_escape(brand["repo_url"])}";\n'
            '}\n',
            encoding="utf-8",
        )
        res_flags = [f"/resource:{p},{name}" for p, name in (resources or []) if p.is_file()]
        cmd = [
            str(csc),
            "/nologo",
            "/optimize+",
            "/target:winexe",
            "/platform:x64",
            f"/out:{out_exe}",
            f"/win32icon:{icon_ico}",
            *[f"/r:{ref}" for ref in references],
            *res_flags,
            str(source_cs),
            str(ver_cs),
            str(brand_cs),
        ]
        r = subprocess.run(cmd, capture_output=True, text=True, errors="replace")
        if r.returncode != 0 or not out_exe.is_file():
            raise RuntimeError(f"C# 컴파일 실패 ({source_cs.name}):\n{r.stdout}\n{r.stderr}")


def build_payload_zip(
    zip_path: Path,
    launcher_exe: Path,
    uninstaller_exe: Path,
    py_base_dir: Path,
    uv_exe: Path,
    wheels_dir: Path,
    webview2_dir: Path,
) -> int:
    count = 0
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        # 1. app runtime tree
        for f in sorted(APP_ROOT.rglob("*")):
            if not f.is_file():
                continue
            rel = f.relative_to(APP_ROOT)
            if set(rel.parts) & APP_SKIP_DIRS:
                continue
            if f.suffix.lower() in APP_SKIP_EXTS or f.name in APP_SKIP_FILES:
                continue
            zf.write(f, f"app/{rel.as_posix()}")
            count += 1

        # 2. Native launcher (+ WebView2 runtime DLLs) & uninstaller
        zf.write(launcher_exe, "app/Paperdana.exe")
        count += 1
        for wv_name in WEBVIEW2_SDK_ENTRIES.values():
            zf.write(webview2_dir / wv_name, f"app/{wv_name}")
            count += 1
        zf.write(uninstaller_exe, "Uninstall-Paperdana.exe")
        count += 1

        # 3. Standalone Python 3.12 (strip __pycache__, .pyc, .pdb, test suites, Doc, installer exe)
        packed_py_root_files: set[str] = set()
        for f in sorted(py_base_dir.rglob("*")):
            if not f.is_file():
                continue
            rel = f.relative_to(py_base_dir)
            if set(rel.parts) & PY_SKIP_DIRS:
                continue
            if f.suffix.lower() in PY_SKIP_EXTS:
                continue
            # CPython 전체 배포판 루트의 python-3.x.y-<arch>.exe 인스톨러 바이너리 제외
            if len(rel.parts) == 1 and f.suffix.lower() == ".exe" and f.name.lower().startswith("python-"):
                continue
            rel_posix = rel.as_posix()
            zf.write(f, f"runtime/python/{rel_posix}")
            if len(rel.parts) == 1:
                packed_py_root_files.add(rel.name.lower())
            count += 1

        # 3b. Bundle Visual C++ runtime DLLs alongside python.exe for clean Windows machines
        for dll in resolve_vcpp_runtime_dlls(py_base_dir):
            if dll.name.lower() not in packed_py_root_files:
                zf.write(dll, f"runtime/python/{dll.name.lower()}")
                packed_py_root_files.add(dll.name.lower())
                count += 1

        # 4. uv.exe + offline wheels
        zf.write(uv_exe, "runtime/uv.exe")
        count += 1
        for whl in sorted(wheels_dir.glob("*.whl")):
            zf.write(whl, f"runtime/wheels/{whl.name}")
            count += 1

    return count


def load_private_blocklist(path: Path | None = None) -> tuple[str, ...]:
    """비추적 로컬 금지어 파일(dev/runtime/private_blocklist.txt)에서 개인 금지어 목록을 읽는다.

    파일이 없는 환경(예: 공개 저장소 GitHub Actions 러너)에서는 빈 목록을 반환한다."""
    target = path or DEFAULT_PRIVATE_BLOCKLIST
    if not target.is_file():
        return ()
    entries: list[str] = []
    seen: set[str] = set()
    try:
        for raw_line in target.read_text(encoding="utf-8", errors="ignore").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or len(line) < 3:
                continue
            key = line.lower()
            if key not in seen:
                seen.add(key)
                entries.append(line)
    except OSError:
        return ()
    return tuple(entries)


TEXT_SCAN_SUFFIXES: frozenset[str] = frozenset(
    {
        ".py", ".js", ".mjs", ".css", ".html", ".md", ".ps1", ".sh", ".bat", ".cmd",
        ".cs", ".swift", ".plist", ".json", ".txt", ".svg", ".yml", ".yaml", ".xml", ".ini", ".cfg", ".toml",
    }
)

TEXT_LEAK_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("windows_user_path", re.compile(r"[A-Za-z]:[/\\]Users[/\\](?!Public\b|Default\b|<)")),
    ("file_uri_drive", re.compile(r"file:///[A-Za-z]:[/\\]")),
    ("google_drive_path", re.compile(r"Google\s*Drive\s*\(")),
    ("private_dev_repo", re.compile(r"\bpaperdana-dev\b", re.IGNORECASE)),
    ("github_classic_token", re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b")),
    ("github_fine_token", re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}\b")),
    ("api_secret_key", re.compile(r"\b(?:AIza[0-9A-Za-z\-_]{30,}|sk-[A-Za-z0-9\-_]{20,})\b")),
    ("cloudflare_try_tunnel", re.compile(r"\b[A-Za-z0-9-]+\.trycloudflare\.com\b", re.IGNORECASE)),
    (
        "tailscale_magicdns",
        re.compile(
            r"(?<![A-Za-z0-9.-])(?!my-pc\.tailnet\.ts\.net\b)(?!tailnet\.ts\.net\b)"
            r"[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.ts\.net\b",
            re.IGNORECASE,
        ),
    ),
)


def _scan_text_for_pii(data: bytes) -> tuple[str, int] | None:
    candidates = [data.decode("utf-8", errors="ignore")]
    if b"\x00" in data:
        candidates.append(data.decode("utf-16le", errors="ignore"))
    for text in candidates:
        for label, pat in TEXT_LEAK_PATTERNS:
            m = pat.search(text)
            if m:
                line_no = text.count("\n", 0, m.start()) + 1
                return (label, line_no)
    return None


def _build_forbidden_byte_tokens(blocklist_path: Path | None = None) -> list[tuple[str, bytes, bool]]:
    """(label, token_bytes, case_insensitive) 튜플 목록을 만든다. 로그에 실제 금지어 문자열은 노출하지 않는다."""
    tokens: list[tuple[str, bytes, bool]] = []
    home_name = Path.home().name
    if len(home_name) >= 3 and home_name.lower() not in {"user", "admin", "runner", "runneradmin"}:
        tokens.append(("home_account_path_unix", f"/Users/{home_name}".encode("utf-8"), True))
        tokens.append(("home_account_path_linux", f"/home/{home_name}".encode("utf-8"), True))
        tokens.append(("home_account_path_win", f"Users\\{home_name}".encode("utf-8"), True))
        if home_name.lower() not in "paperdana":
            tokens.append(("home_account_utf8", home_name.encode("utf-8"), True))
            tokens.append(("home_account_utf16le", home_name.encode("utf-16le"), False))

    hostname = (socket.gethostname() or "").strip()
    if len(hostname) >= 4 and hostname.lower() not in {"localhost", "runner", "runnervm", "fv-az", "github"}:
        tokens.append(("hostname_utf8", hostname.encode("utf-8"), True))
        tokens.append(("hostname_utf16le", hostname.encode("utf-16le"), False))

    ws_resolved = WORKSPACE_ROOT.resolve()
    for variant in sorted({str(ws_resolved), ws_resolved.as_posix()}):
        tokens.append(("workspace_path_utf8", variant.encode("utf-8"), True))
        tokens.append(("workspace_path_utf16le", variant.encode("utf-16le"), False))

    for idx, entry in enumerate(load_private_blocklist(blocklist_path), start=1):
        label = f"private_blocklist_entry_{idx}"
        tokens.append((label, entry.encode("utf-8"), True))
        tokens.append((f"{label}_utf16le", entry.encode("utf-16le"), False))

    return tokens


def _scan_bytes_for_pii(data: bytes, tokens: list[tuple[str, bytes, bool]]) -> str | None:
    data_lower: bytes | None = None
    for label, tok, ci in tokens:
        if ci:
            if tok in data:
                return label
            if data_lower is None:
                data_lower = data.lower()
            if tok.lower() in data_lower:
                return label
        elif tok in data:
            return label
    return None


def verify_payload_zero_pii(zip_path: Path, *, blocklist_path: Path | None = None) -> None:
    """AGENTS.md §9: 빌드 머신 계정명·호스트명·로컬 경로·정규식 시크릿·로컬 금지어 유입 0건 검증."""
    forbidden_tokens = _build_forbidden_byte_tokens(blocklist_path)
    workspace_utf8_low = str(WORKSPACE_ROOT).encode("utf-8").lower()

    leaks: list[str] = []
    with zipfile.ZipFile(zip_path, "r") as zf:
        for info in zf.infolist():
            if info.is_dir():
                continue
            if info.filename.endswith(".whl"):
                # 공식 PyPI 휠은 외부 서드파티 배포본이므로 로컬 PC 경로만 검사
                data = zf.read(info.filename)
                if workspace_utf8_low in data.lower():
                    leaks.append(f"{info.filename} [workspace_path_utf8]")
                continue
            data = zf.read(info.filename)
            is_vendor_minified = (
                info.filename.startswith("app/static/lib/pdfjs/build/")
                or info.filename.startswith("app/static/lib/pdfjs/web/pdf.")
            )
            tokens_for_file = (
                [t for t in forbidden_tokens if t[0] != "home_account_utf8"]
                if is_vendor_minified
                else forbidden_tokens
            )
            hit = _scan_bytes_for_pii(data, tokens_for_file)
            if hit:
                leaks.append(f"{info.filename} [{hit}]")
                continue
            p_info = Path(info.filename)
            if p_info.suffix.lower() in TEXT_SCAN_SUFFIXES or p_info.name in {"LICENSE", ".gitignore", ".dockerignore", "Dockerfile"}:
                if info.filename.startswith("app/") and not is_vendor_minified:
                    text_hit = _scan_text_for_pii(data)
                    if text_hit:
                        leaks.append(f"{info.filename}:{text_hit[1]} [{text_hit[0]}]")

    if leaks:
        raise RuntimeError(f"개인정보/로컬 경로/시크릿 패턴이 페이로드에서 검출되어 빌드를 중단합니다: {leaks[:10]}")


def verify_binary_zero_pii(exe_paths: list[Path], *, blocklist_path: Path | None = None) -> None:
    """컴파일된 C# 바이너리(Setup 스텁·Launcher·Uninstaller)에 로컬 경로·계정명·금지어 바이트 0건 검증."""
    forbidden_tokens = _build_forbidden_byte_tokens(blocklist_path)
    leaks: list[str] = []
    for exe in exe_paths:
        if not exe.is_file():
            continue
        hit = _scan_bytes_for_pii(exe.read_bytes(), forbidden_tokens)
        if hit:
            leaks.append(f"{exe.name} [{hit}]")
    if leaks:
        raise RuntimeError(f"개인정보/로컬 경로 바이트가 설치 바이너리에서 검출되어 빌드를 중단합니다: {leaks[:10]}")


def assemble_self_extracting_exe(setup_stub: Path, payload_zip: Path, out_exe: Path) -> None:
    out_exe.parent.mkdir(parents=True, exist_ok=True)
    stub_bytes = setup_stub.read_bytes()
    zip_offset = len(stub_bytes)

    with out_exe.open("wb") as out:
        out.write(stub_bytes)
        with payload_zip.open("rb") as zp:
            shutil.copyfileobj(zp, out, length=1024 * 1024)
        out.write(struct.pack("<q", zip_offset))
        out.write(MAGIC_FOOTER)


def render_brand_wordmark_png(out_png: Path, *, dark: bool = False) -> Path | None:
    """static/fonts/outfit/outfit-latin-700-normal.woff2 와 테마별 그라디언트
    (라이트: #268bd2 -> #2aa198, 다크: #268bd2 -> #6c71c4)로 고해상도 투명 Paperdana 브랜드 로고 PNG를 생성한다."""
    woff2_path = APP_ROOT / "static" / "fonts" / "outfit" / "outfit-latin-700-normal.woff2"
    if not woff2_path.is_file():
        return None
    try:
        import io
        from fontTools.ttLib import TTFont
        from PIL import Image, ImageDraw, ImageFont

        tt = TTFont(str(woff2_path))
        tt.flavor = None
        ttf_buf = io.BytesIO()
        tt.save(ttf_buf)
        ttf_buf.seek(0)

        text = "Paperdana"
        font_size = 112  # ~4x retina for crisp downsampling at 100%~200% DPI
        tracking = -2.2  # matches letter-spacing: -0.5px at ~26px
        font = ImageFont.truetype(ttf_buf, font_size)

        # Measure each glyph with kerning/advance and render alpha mask
        mask_w = 1200
        mask_h = 220
        mask = Image.new("L", (mask_w, mask_h), 0)
        draw = ImageDraw.Draw(mask)
        x = 20.0
        y = 24.0
        for idx, ch in enumerate(text):
            draw.text((x, y), ch, font=font, fill=255)
            adv = font.getlength(ch)
            if idx + 1 < len(text):
                pair_adv = font.getlength(ch + text[idx + 1]) - font.getlength(text[idx + 1])
                x += pair_adv + tracking
            else:
                x += adv

        bbox = mask.getbbox()
        if not bbox:
            return None
        pad = 4
        crop_box = (
            max(0, bbox[0] - pad),
            max(0, bbox[1] - pad),
            min(mask_w, bbox[2] + pad),
            min(mask_h, bbox[3] + pad),
        )
        mask = mask.crop(crop_box)
        w, h = mask.size

        # 135deg linear gradient (Dana & Pepper - Latte SSOT · tokens.css):
        # Light (latte): #bc8d6b (188, 141, 107) -> #7f573e (127, 87, 62)
        # Dark  (latte): #d1a482 (209, 164, 130) -> #916649 (145, 102, 73)
        c0 = (209, 164, 130) if dark else (188, 141, 107)
        c1 = (145, 102, 73) if dark else (127, 87, 62)
        grad = Image.new("RGBA", (w, h))
        gpx = grad.load()
        mpx = mask.load()
        denom = float(max(1, w + h - 2))
        for py in range(h):
            for px in range(w):
                a = mpx[px, py]
                if a == 0:
                    continue
                t = (px + py) / denom
                r = int(round(c0[0] + (c1[0] - c0[0]) * t))
                g = int(round(c0[1] + (c1[1] - c0[1]) * t))
                b = int(round(c0[2] + (c1[2] - c0[2]) * t))
                gpx[px, py] = (r, g, b, a)

        grad.save(out_png, format="PNG", optimize=True)
        return out_png
    except Exception as exc:
        print(f"[!] Warning: Could not render Outfit brand wordmark PNG: {exc}")
        return None


def render_svg_white_mask_png(svg_path: Path, out_png: Path, *, size: int = 128) -> Path | None:
    """SVG 파일(fill='currentColor' 지원)을 순백색 투명 RGBA PNG로 고해상도 래스터화한다(WinForms ColorMatrix 틴팅용)."""
    if not svg_path.is_file():
        return None
    try:
        import pymupdf

        svg_text = svg_path.read_text(encoding="utf-8")
        svg_white = svg_text.replace("currentColor", "#ffffff")
        doc = pymupdf.open(stream=svg_white.encode("utf-8"), filetype="svg")
        try:
            page = doc[0]
            rect = page.rect
            scale_x = size / max(1.0, rect.width)
            scale_y = size / max(1.0, rect.height)
            scale = min(scale_x, scale_y)
            pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=True)
            pix.save(str(out_png))
        finally:
            doc.close()
        return out_png if out_png.is_file() else None
    except Exception as exc:
        print(f"[!] Warning: Could not render SVG icon {svg_path.name}: {exc}")
        return None


def render_setup_paper_texture_png(out_png: Path, *, dark: bool = False) -> Path | None:
    """네이티브 창(설치·제거·연결설정) 배경용 L-A(라이트)/D-A(다크) 은은한 닥나무 텍스처 PNG를 생성한다."""
    tex_name = "texture-mulberry-paper-dark.webp" if dark else "texture-mulberry-paper-light.webp"
    tex_path = APP_ROOT / "static" / "img" / "texture" / tex_name
    if not tex_path.is_file():
        return None
    try:
        from PIL import Image, ImageChops, ImageEnhance, ImageFilter

        size = 960
        src = Image.open(tex_path).convert("RGB")
        sw, sh = src.size
        crop_sz = min(440 if dark else 520, sw, sh)
        left = (sw - crop_sz) // 2
        top = (sh - crop_sz) // 2
        tex_sq = src.crop((left, top, left + crop_sz, top + crop_sz)).resize(
            (size, size), Image.Resampling.LANCZOS
        )

        if dark:
            # Cream Latte Dark: 잔입자를 블러로 부드럽게 정돈하고 바탕 #231d1a에 닥나무 결만 은은하게 유지
            tex_dark = ImageEnhance.Contrast(
                tex_sq.filter(ImageFilter.GaussianBlur(radius=3.2))
            ).enhance(1.5)
            base = Image.new("RGB", (size, size), (35, 29, 26))
            if hasattr(ImageChops, "screen"):
                blended = ImageChops.screen(base, tex_dark)
                out_img = Image.blend(base, blended, 0.14)
            elif hasattr(ImageChops, "soft_light"):
                blended = ImageChops.soft_light(base, tex_dark)
                out_img = Image.blend(base, blended, 0.24)
            else:
                blended = ImageChops.multiply(base, tex_dark)
                out_img = Image.blend(base, blended, 0.20)
        else:
            # Cream Latte Light: 잔 섬유 입자를 블러로 정돈하고 바탕 #f7f2eb에 은은한 결만 남김
            tex_smooth = ImageEnhance.Contrast(
                tex_sq.filter(ImageFilter.GaussianBlur(radius=2.2))
            ).enhance(1.15)
            inv_gamma = 1.0 / 1.85
            lut = [int(round(((i / 255.0) ** inv_gamma) * 255.0)) for i in range(256)]
            tex_light = tex_smooth.point(lut * 3)
            base = Image.new("RGB", (size, size), (247, 242, 235))
            blended = ImageChops.multiply(base, tex_light)
            out_img = Image.blend(base, blended, 0.24)

        out_img.save(out_png, format="PNG", optimize=True)
        return out_png
    except Exception as exc:
        print(f"[!] Warning: Could not render Setup paper background ({tex_name}): {exc}")
        return None


def ensure_installer_ui_fonts() -> list[tuple[Path, str]]:
    """앱 내장 PretendardGOVVariable(Latin + Hangul KS)에서 GDI/GDI+ 정적 TrueType
    (Regular 400 / SemiBold 600->Bold 슬롯)을 생성하고 gzip 압축해 캐시한다.
    OFL 1.1 §2·§3 준수: 저작권/라이선스 메타데이터 보존, 패밀리명은 'Paperdana UI' 사용."""
    latin_w2 = APP_ROOT / "static" / "fonts" / "pretendard" / "subsets" / "PretendardGOVVariable-latin.woff2"
    kor_w2 = APP_ROOT / "static" / "fonts" / "pretendard" / "subsets" / "PretendardGOVVariable-hangul-ks.woff2"
    if not latin_w2.is_file() or not kor_w2.is_file():
        return []

    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    h = hashlib.sha256()
    h.update(b"paperdana-ui-font-v1")
    h.update(latin_w2.read_bytes())
    h.update(kor_w2.read_bytes())
    tag = h.hexdigest()[:12]

    reg_gz = CACHE_DIR / f"paperdana_ui_reg_{tag}.ttf.gz"
    bold_gz = CACHE_DIR / f"paperdana_ui_bold_{tag}.ttf.gz"
    if reg_gz.is_file() and bold_gz.is_file():
        return [(reg_gz, "PaperdanaFontRegGz"), (bold_gz, "PaperdanaFontBoldGz")]

    try:
        import io
        from fontTools.merge import Merger
        from fontTools.ttLib import TTFont
        from fontTools.varLib.instancer import instantiateVariableFont

        print("[*] Preparing cached Pretendard UI font resources for installer...")

        def build_face(out_gz: Path, wght: int, is_bold: bool) -> None:
            with tempfile.TemporaryDirectory(prefix="pd-font-inst-") as td:
                parts: list[str] = []
                for idx, src in enumerate((latin_w2, kor_w2)):
                    tt = TTFont(str(src))
                    tt.flavor = None
                    inst = instantiateVariableFont(tt, {"wght": wght}, inplace=True)
                    for tbl in ("vhea", "vmtx", "STAT"):
                        if tbl in inst:
                            del inst[tbl]
                    part_ttf = Path(td) / f"part{idx}.ttf"
                    inst.save(str(part_ttf))
                    parts.append(str(part_ttf))

                merged = Merger().merge(parts)
                family = "Paperdana UI"
                subfamily = "Bold" if is_bold else "Regular"
                full_name = f"{family} Bold" if is_bold else family
                ps_name = "PaperdanaUI-Bold" if is_bold else "PaperdanaUI-Regular"

                nt = merged["name"]
                nt.names = []
                pid, eid, lid = (3, 1, 0x0409)
                nt.setName("Copyright (c) 2021-2026, Kil Hyung-jin (Pretendard, SIL OFL 1.1)", 0, pid, eid, lid)
                nt.setName(family, 1, pid, eid, lid)
                nt.setName(subfamily, 2, pid, eid, lid)
                nt.setName(full_name, 3, pid, eid, lid)
                nt.setName(full_name, 4, pid, eid, lid)
                nt.setName("Version 1.0", 5, pid, eid, lid)
                nt.setName(ps_name, 6, pid, eid, lid)
                nt.setName("SIL Open Font License, Version 1.1", 13, pid, eid, lid)
                nt.setName("http://scripts.sil.org/OFL", 14, pid, eid, lid)

                # Bold 슬롯은 실제 600(SemiBold) 아웃라인을 쓰되 OS/2 weight=700으로 지정해 GDI faux-bold 방지
                merged["OS/2"].usWeightClass = 700 if is_bold else 400
                fs_sel = merged["OS/2"].fsSelection
                if is_bold:
                    merged["OS/2"].fsSelection = (fs_sel & ~0x41) | 0x20
                    merged["head"].macStyle = (merged["head"].macStyle & ~0x02) | 0x01
                else:
                    merged["OS/2"].fsSelection = (fs_sel & ~0x21) | 0x40
                    merged["head"].macStyle &= ~0x03

                raw_buf = io.BytesIO()
                merged.save(raw_buf)
                tmp_gz = out_gz.with_suffix(".gz.tmp")
                with gzip.open(tmp_gz, "wb", compresslevel=9) as gz:
                    gz.write(raw_buf.getvalue())
                tmp_gz.replace(out_gz)

        build_face(reg_gz, 400, False)
        build_face(bold_gz, 600, True)
        return [(reg_gz, "PaperdanaFontRegGz"), (bold_gz, "PaperdanaFontBoldGz")]
    except Exception as exc:
        print(f"[!] Warning: Could not prepare Pretendard UI font for installer: {exc}")
        return []


def _launcher_compile_refs(webview2_dir: Path) -> list[str]:
    return [
        "System.dll",
        "System.Drawing.dll",
        "System.Security.dll",
        "System.Web.Extensions.dll",
        "System.Windows.Forms.dll",
        str(webview2_dir / "Microsoft.Web.WebView2.Core.dll"),
        str(webview2_dir / "Microsoft.Web.WebView2.WinForms.dll"),
    ]


def _build_wordmark_and_font_resources(tmp_dir: Path) -> list[tuple[Path, str]]:
    res: list[tuple[Path, str]] = []
    wordmark_light_png = render_brand_wordmark_png(tmp_dir / "wordmark_light.png", dark=False)
    wordmark_dark_png = render_brand_wordmark_png(tmp_dir / "wordmark_dark.png", dark=True)
    if wordmark_light_png and wordmark_light_png.is_file():
        res.append((wordmark_light_png, "PaperdanaWordmark"))
    if wordmark_dark_png and wordmark_dark_png.is_file():
        res.append((wordmark_dark_png, "PaperdanaWordmarkDark"))
    setup_bg_light = render_setup_paper_texture_png(tmp_dir / "setup_bg_light.png", dark=False)
    setup_bg_dark = render_setup_paper_texture_png(tmp_dir / "setup_bg_dark.png", dark=True)
    if setup_bg_light and setup_bg_light.is_file():
        res.append((setup_bg_light, "PaperdanaSetupBgLight"))
    if setup_bg_dark and setup_bg_dark.is_file():
        res.append((setup_bg_dark, "PaperdanaSetupBgDark"))
    res.extend(ensure_installer_ui_fonts())
    return res


def _build_launcher_webfont_resources() -> list[tuple[Path, str]]:
    """Launcher WebView2 오프라인 폴백 화면용 Pretendard GOV Variable 서브셋(WOFF2) 리소스 목록."""
    latin_w2 = APP_ROOT / "static" / "fonts" / "pretendard" / "subsets" / "PretendardGOVVariable-latin.woff2"
    kor_w2 = APP_ROOT / "static" / "fonts" / "pretendard" / "subsets" / "PretendardGOVVariable-hangul-ks.woff2"
    res: list[tuple[Path, str]] = []
    if latin_w2.is_file():
        res.append((latin_w2, "PaperdanaWebFontLatinWoff2"))
    if kor_w2.is_file():
        res.append((kor_w2, "PaperdanaWebFontKorWoff2"))
    return res


def build_launcher_only(out_dir: Path | None = None, icon_ico: Path | None = None) -> Path:
    """개발/테스트용 Paperdana.exe + WebView2 DLL 3종을 LAUNCHER_BIN_DIR 에 컴파일·배치한다."""
    version = read_app_version()
    csc = find_csc_exe()
    resolved_ico = Path(icon_ico) if icon_ico is not None else (APP_ROOT / "static" / "favicon.ico")
    if not resolved_ico.is_file():
        raise RuntimeError(f"아이콘 파일이 없습니다: {resolved_ico}")
    webview2_dir = ensure_webview2_sdk()
    target_dir = out_dir or LAUNCHER_BIN_DIR
    target_dir.mkdir(parents=True, exist_ok=True)
    launcher_exe = target_dir / "Paperdana.exe"
    with tempfile.TemporaryDirectory(prefix="pd-launcher-res-") as td:
        ui_res = _build_wordmark_and_font_resources(Path(td)) + _build_launcher_webfont_resources()
        compile_csharp(
            csc,
            SRC_DIR / "Launcher.cs",
            launcher_exe,
            resolved_ico,
            version,
            _launcher_compile_refs(webview2_dir),
            resources=ui_res or None,
        )
    for wv_name in WEBVIEW2_SDK_ENTRIES.values():
        shutil.copy2(webview2_dir / wv_name, target_dir / wv_name)
    verify_binary_zero_pii([launcher_exe])
    print(f"[SUCCESS] Built launcher -> {_safe_relative(launcher_exe)}")
    return launcher_exe


def build(output_path: Path | None = None) -> Path:
    version = read_app_version()
    csc = find_csc_exe()
    icon_ico = APP_ROOT / "static" / "favicon.ico"
    if not icon_ico.is_file():
        raise RuntimeError(f"아이콘 파일이 없습니다: {icon_ico}")

    uv_exe = ensure_uv_binary()
    webview2_dir = ensure_webview2_sdk()
    wheels_dir = ensure_offline_wheels()
    py_base_dir = resolve_standalone_python_dir()

    final_exe = output_path or (DIST_DIR / f"Paperdana-Setup-v{version}.exe")

    with tempfile.TemporaryDirectory(prefix="pd-installer-build-") as td:
        tmp = Path(td)
        launcher_exe = tmp / "Paperdana.exe"
        uninstaller_exe = tmp / "Uninstall-Paperdana.exe"
        setup_stub = tmp / "SetupStub.exe"
        payload_zip = tmp / "payload.zip"

        launcher_ui_res = _build_wordmark_and_font_resources(tmp)
        github_svg = APP_ROOT / "static" / "img" / "github_icon.svg"
        github_png = render_svg_white_mask_png(github_svg, tmp / "github_icon_white.png", size=128)
        shared_ui_res: list[tuple[Path, str]] = list(launcher_ui_res)
        if github_png and github_png.is_file():
            shared_ui_res.append((github_png, "PaperdanaGithubIconPng"))

        print(f"[1/4] Compiling native Windows binaries (v{version})...")
        launcher_all_res = list(launcher_ui_res) + _build_launcher_webfont_resources()
        compile_csharp(
            csc,
            SRC_DIR / "Launcher.cs",
            launcher_exe,
            icon_ico,
            version,
            _launcher_compile_refs(webview2_dir),
            resources=launcher_all_res or None,
        )
        compile_csharp(
            csc,
            SRC_DIR / "Uninstaller.cs",
            uninstaller_exe,
            icon_ico,
            version,
            ["System.dll", "System.Drawing.dll", "System.Management.dll", "System.Windows.Forms.dll"],
            resources=shared_ui_res or None,
        )
        setup_resources: list[tuple[Path, str]] = list(shared_ui_res)
        icon_png = APP_ROOT / "static" / "icon-192.png"
        if icon_png.is_file():
            setup_resources.append((icon_png, "PaperdanaIcon"))

        compile_csharp(
            csc,
            SRC_DIR / "Setup.cs",
            setup_stub,
            icon_ico,
            version,
            [
                "System.dll",
                "System.Drawing.dll",
                "System.IO.Compression.dll",
                "System.Management.dll",
                "System.Web.Extensions.dll",
                "System.Windows.Forms.dll",
            ],
            resources=setup_resources or None,
        )

        print("[2/4] Packing offline all-in-one payload (app + Python 3.12 + wheels)...")
        entry_count = build_payload_zip(
            payload_zip,
            launcher_exe,
            uninstaller_exe,
            py_base_dir,
            uv_exe,
            wheels_dir,
            webview2_dir,
        )
        print(f"      Packed {entry_count:,} entries ({payload_zip.stat().st_size / (1024 * 1024):.1f} MB compressed)")

        print("[3/4] Running strict zero-PII byte scan across payload and compiled binaries...")
        verify_payload_zero_pii(payload_zip)
        verify_binary_zero_pii(
            [setup_stub, launcher_exe, uninstaller_exe]
            + [webview2_dir / name for name in WEBVIEW2_SDK_ENTRIES.values()]
        )
        print("      OK: 0 local path / account / blocklist byte leaks")

        print(f"[4/4] Sealing single-file installer -> {_safe_relative(final_exe)}...")
        assemble_self_extracting_exe(setup_stub, payload_zip, final_exe)

    size_mb = final_exe.stat().st_size / (1024 * 1024)
    sha = hashlib.sha256(final_exe.read_bytes()).hexdigest()
    print(f"\n[SUCCESS] Built {final_exe.name} ({size_mb:.1f} MB, SHA256={sha[:16]}...)")
    return final_exe


def main() -> None:
    ap = argparse.ArgumentParser(description="Build Paperdana offline single-file Windows installer")
    ap.add_argument("--out", default="", help="Optional custom output .exe path")
    ap.add_argument("--launcher-only", action="store_true", help="Build only the native launcher + WebView2 DLLs")
    args = ap.parse_args()
    if args.launcher_only:
        build_launcher_only()
        return
    out = Path(args.out).resolve() if args.out else None
    build(out)


if __name__ == "__main__":
    main()