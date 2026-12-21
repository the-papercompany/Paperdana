"""Paperdana macOS 앱 번들(`Paperdana.app`) 및 설치 이미지(`Paperdana-vX.Y.Z-<arch>.dmg`) 빌더.

Windows 설치 파일 빌더(`installer/build_installer.py`)와 동일한 철학으로,
1. 버전·SHA-256 고정 `python-build-standalone` (`arm64` / `x86_64` Apple Darwin) 런타임 캐시
2. `app/requirements.txt` 오프라인/독립 설치 (`Contents/Resources/runtime/python`)
3. 순수 런타임 `app/` 트리 복사 (`Contents/Resources/app`, 개발 전용/PII 오염 차단)
4. 경량 Swift `WKWebView` 런처(`PaperdanaLauncher.swift`) 컴파일 및 `.icns` 아이콘 생성
5. Ad-hoc 코드 서명(Apple Silicon 실행 필수) + `hdiutil` `.dmg` 패키징

사용 (macOS):
    python3 installer/macos/build_macos.py
    python3 installer/macos/build_macos.py --arch x86_64
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

MACOS_INSTALLER_DIR = Path(__file__).resolve().parent
INSTALLER_DIR = MACOS_INSTALLER_DIR.parent
REPO_ROOT = INSTALLER_DIR.parent

PBS_TAG = "20261124"
PBS_BASE_URL = (
    f"https://github.com/astral-sh/python-build-standalone/releases/download/{PBS_TAG}"
)
MACOS_ARCH_SPECS: dict[str, dict[str, str]] = {
    "arm64": {
        "pbs_triple": "aarch64-apple-darwin",
        "sha256": "431b99a9c2cdd37ad9b06e425be0e520d2dbce0552abe454257abef592fe3634",
        "swift_target": "arm64-apple-macosx13.0",
    },
    "x86_64": {
        "pbs_triple": "x86_64-apple-darwin",
        "sha256": "ccce24cfd3f56f62561d2c9480fcc567ca3a9bac68450cd73e11aeb631befa1f",
        "swift_target": "x86_64-apple-macosx13.0",
    },
}


def default_target_arch() -> str:
    """Return the default build architecture for the current macOS host."""
    if sys.platform == "darwin" and platform.machine().lower() in {"x86_64", "amd64"}:
        return "x86_64"
    return "arm64"


def get_arch_spec(arch: str) -> dict[str, str]:
    """Return python-build-standalone archive metadata and Swift target triple for `arch`."""
    spec = MACOS_ARCH_SPECS.get(arch)
    if spec is None:
        supported = ", ".join(MACOS_ARCH_SPECS)
        raise ValueError(f"지원하지 않는 macOS 아키텍처입니다: {arch} (지원: {supported})")
    archive_name = f"cpython-3.12.16+{PBS_TAG}-{spec['pbs_triple']}-install_only.tar.gz"
    return {
        "archive_name": archive_name,
        "sha256": spec["sha256"],
        "url": f"{PBS_BASE_URL}/{archive_name}",
        "swift_target": spec["swift_target"],
    }

APP_SKIP_DIRS = {
    ".venv", "venv", "ENV", "__pycache__", "host_config", "Pd_Libraries",
    ".pytest_cache", ".ruff_cache", ".github", ".git", ".cache", "installer",
}
APP_SKIP_EXTS = {".pyc", ".pyo", ".log", ".pid", ".port", ".bak"}
APP_SKIP_FILES = {".gitignore", ".dockerignore", "Dockerfile"}

PY_SKIP_DIRS = {"__pycache__", "test", "tests", "idle_test", "Doc", "ensurepip"}
PY_SKIP_EXTS = {".pyc", ".pyo"}


def detect_app_root() -> Path:
    env_root = os.environ.get("PAPERDANA_APP_ROOT", "").strip()
    if env_root:
        p = Path(env_root).resolve()
        if (p / "backend" / "version.py").is_file():
            return p
        raise RuntimeError(f"PAPERDANA_APP_ROOT 가 유효하지 않습니다: {p}")

    for candidate in (REPO_ROOT / "app", REPO_ROOT):
        if (candidate / "backend" / "version.py").is_file():
            return candidate
    raise RuntimeError("backend/version.py 을 찾을 수 없습니다. PAPERDANA_APP_ROOT 환경 변수로 지정해 주세요.")


def read_version_meta(app_root: Path) -> tuple[str, str]:
    ver_txt = (app_root / "backend" / "version.py").read_text(encoding="utf-8")
    m_ver = re.search(r'__version__\s*=\s*["\']([^"\']+)["\']', ver_txt)
    m_bld = re.search(r'__build__\s*=\s*["\']([^"\']+)["\']', ver_txt)
    if not m_ver:
        raise RuntimeError("backend/version.py 에서 __version__ 을 찾을 수 없습니다.")
    version = m_ver.group(1).strip()
    build = m_bld.group(1).strip() if m_bld else "1"
    return version, build


def run_cmd(cmd: list[str], *, cwd: Path | None = None, env: dict[str, str] | None = None) -> None:
    print("[cmd]", " ".join(cmd))
    res = subprocess.run(cmd, cwd=str(cwd) if cwd else None, env=env, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"명령 실행 실패 (exit {res.returncode}): {' '.join(cmd)}")


def ensure_pbs_macos_runtime(cache_dir: Path, arch: str = "arm64") -> Path:
    """Ensure the pinned `python-build-standalone` macOS runtime for `arch` is cached and verified."""
    spec = get_arch_spec(arch)
    cache_dir.mkdir(parents=True, exist_ok=True)
    cached = cache_dir / f"python-pbs-macos-{arch}-{PBS_TAG}"
    py_bin = cached / "bin" / "python3"
    marker = cached / ".verified.json"
    if py_bin.is_file() and marker.is_file():
        try:
            meta = json.loads(marker.read_text(encoding="utf-8"))
            if (
                isinstance(meta, dict)
                and str(meta.get("archive_sha256") or "").lower() == spec["sha256"].lower()
                and str(meta.get("python3_sha256") or "").lower() == hashlib.sha256(py_bin.read_bytes()).hexdigest().lower()
            ):
                print(f"[*] Reusing cached macOS ({arch}) Python runtime: {cached}")
                return cached
        except (OSError, ValueError):
            pass
        print(f"[!] Cached macOS ({arch}) Python runtime verification failed — re-downloading...")
        shutil.rmtree(cached, ignore_errors=True)
    elif py_bin.is_file():
        print(f"[!] Cached macOS ({arch}) Python runtime missing SHA-256 marker — re-downloading...")
        shutil.rmtree(cached, ignore_errors=True)

    tar_path = cache_dir / spec["archive_name"]
    staging = cache_dir / f"python-pbs-macos-{arch}-{PBS_TAG}.staging"
    if staging.exists():
        shutil.rmtree(staging)
    staging.mkdir(parents=True, exist_ok=True)

    print(f"[*] Downloading pinned python-build-standalone ({PBS_TAG}, macOS {arch})...")
    urllib.request.urlretrieve(spec["url"], tar_path)
    actual = hashlib.sha256(tar_path.read_bytes()).hexdigest()
    expected = spec["sha256"]
    if actual != expected:
        tar_path.unlink(missing_ok=True)
        raise RuntimeError(
            f"python-build-standalone ({arch}) SHA-256 불일치: expected={expected}, actual={actual}"
        )

    run_cmd(["tar", "-xzf", str(tar_path), "-C", str(staging)])
    tar_path.unlink(missing_ok=True)

    extracted = staging / "python"
    if not (extracted / "bin" / "python3").is_file():
        shutil.rmtree(staging, ignore_errors=True)
        raise RuntimeError("추출된 런타임에서 bin/python3 을 찾지 못했습니다.")

    if cached.exists():
        shutil.rmtree(cached)
    shutil.move(str(extracted), str(cached))
    shutil.rmtree(staging, ignore_errors=True)
    py3_path = cached / "bin" / "python3"
    (cached / ".verified.json").write_text(
        json.dumps({
            "archive_sha256": expected.lower(),
            "python3_sha256": hashlib.sha256(py3_path.read_bytes()).hexdigest().lower(),
        }, indent=2),
        encoding="utf-8",
    )
    return cached


def build_icns(src_png: Path, out_icns: Path, work_dir: Path) -> None:
    if not src_png.is_file():
        raise RuntimeError(f"아이콘 원본 PNG를 찾을 수 없습니다: {src_png}")

    iconset_dir = work_dir / "Paperdana.iconset"
    if iconset_dir.exists():
        shutil.rmtree(iconset_dir)
    iconset_dir.mkdir(parents=True, exist_ok=True)

    sizes = [
        ("icon_16x16.png", 16),
        ("icon_16x16@2x.png", 32),
        ("icon_32x32.png", 32),
        ("icon_32x32@2x.png", 64),
        ("icon_128x128.png", 128),
        ("icon_128x128@2x.png", 256),
        ("icon_256x256.png", 256),
        ("icon_256x256@2x.png", 512),
        ("icon_512x512.png", 512),
        ("icon_512x512@2x.png", 1024),
    ]
    for filename, px in sizes:
        dst = iconset_dir / filename
        run_cmd(["sips", "-z", str(px), str(px), str(src_png), "--out", str(dst)])

    out_icns.parent.mkdir(parents=True, exist_ok=True)
    run_cmd(["iconutil", "-c", "icns", str(iconset_dir), "-o", str(out_icns)])


def copy_clean_app_tree(app_root: Path, dst_app_dir: Path) -> None:
    if dst_app_dir.exists():
        shutil.rmtree(dst_app_dir)
    dst_app_dir.mkdir(parents=True, exist_ok=True)

    for src in sorted(app_root.rglob("*")):
        rel = src.relative_to(app_root)
        if set(rel.parts) & APP_SKIP_DIRS:
            continue
        if src.is_dir():
            continue
        if not src.is_file():
            continue
        if src.name in APP_SKIP_FILES or src.suffix.lower() in APP_SKIP_EXTS:
            continue
        dst = dst_app_dir / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dst)


def prune_python_runtime(py_root: Path) -> None:
    for root, dirs, files in os.walk(py_root, topdown=True):
        cur = Path(root)
        for d in list(dirs):
            if d in PY_SKIP_DIRS:
                shutil.rmtree(cur / d, ignore_errors=True)
                dirs.remove(d)
        for fn in files:
            p = cur / fn
            if p.suffix.lower() in PY_SKIP_EXTS:
                p.unlink(missing_ok=True)


def install_requirements_into_runtime(py_root: Path, req_file: Path) -> None:
    py_exe = py_root / "bin" / "python3"
    if not py_exe.is_file():
        raise RuntimeError(f"번들 Python 실행 파일을 찾을 수 없습니다: {py_exe}")

    env = os.environ.copy()
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    env["PIP_DISABLE_PIP_VERSION_CHECK"] = "1"

    uv_bin = shutil.which("uv")
    if uv_bin:
        try:
            run_cmd(
                [uv_bin, "pip", "install", "--python", str(py_exe), "--no-cache", "-r", str(req_file)],
                env=env,
            )
            return
        except Exception as exc:
            print(f"[warn] uv pip install 실패, python3 -m pip로 폴백합니다: {exc}")

    run_cmd(
        [str(py_exe), "-m", "pip", "install", "--no-cache-dir", "-r", str(req_file)],
        env=env,
    )


def create_dmg_with_retry(src_folder: Path, out_dmg: Path, vol_name: str) -> None:
    out_dmg.parent.mkdir(parents=True, exist_ok=True)
    if out_dmg.exists():
        out_dmg.unlink()

    last_err: Exception | None = None
    for attempt in range(3):
        try:
            run_cmd(
                [
                    "hdiutil",
                    "create",
                    "-volname",
                    vol_name,
                    "-srcfolder",
                    str(src_folder),
                    "-ov",
                    "-format",
                    "UDZO",
                    str(out_dmg),
                ]
            )
            return
        except Exception as exc:
            last_err = exc
            if attempt < 2:
                time.sleep(2.0 * (attempt + 1))
    if last_err:
        raise last_err


def verify_macos_bundle_zero_pii(app_bundle: Path, *, blocklist_path: Path | None = None) -> None:
    """REL-02: macOS 번들(`Contents/Resources/app`, `Info.plist`, `MacOS/Paperdana`)의 PII·시크릿 유입 0건을 검증한다."""
    import importlib.util

    bi_path = INSTALLER_DIR / "build_installer.py"
    spec = importlib.util.spec_from_file_location("_paperdana_macos_pii_bi", str(bi_path))
    if spec is None or spec.loader is None:
        raise RuntimeError(f"공통 PII 검증 모듈(build_installer.py)을 로드할 수 없습니다: {bi_path}")
    bi = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(bi)

    forbidden_tokens = bi._build_forbidden_byte_tokens(blocklist_path)
    leaks: list[str] = []

    scan_targets: list[Path] = []
    info_plist = app_bundle / "Contents" / "Info.plist"
    if info_plist.is_file():
        scan_targets.append(info_plist)
    launcher_bin = app_bundle / "Contents" / "MacOS" / "Paperdana"
    if launcher_bin.is_file():
        scan_targets.append(launcher_bin)
    bundle_app_dir = app_bundle / "Contents" / "Resources" / "app"
    if bundle_app_dir.is_dir():
        for f in sorted(bundle_app_dir.rglob("*")):
            if f.is_file() and not f.is_symlink():
                scan_targets.append(f)

    for f in scan_targets:
        rel = f.relative_to(app_bundle).as_posix()
        raw = f.read_bytes()
        is_vendor_minified = (
            rel.startswith("Contents/Resources/app/static/lib/pdfjs/build/")
            or rel.startswith("Contents/Resources/app/static/lib/pdfjs/web/pdf.")
        )
        tokens_for_file = (
            [t for t in forbidden_tokens if t[0] != "home_account_utf8"]
            if is_vendor_minified
            else forbidden_tokens
        )
        hit = bi._scan_bytes_for_pii(raw, tokens_for_file)
        if hit:
            leaks.append(f"{rel} [{hit}]")
            continue
        if f.suffix.lower() in bi.TEXT_SCAN_SUFFIXES or f.name in {"LICENSE", ".gitignore", "Dockerfile"}:
            if not rel.startswith("Contents/Resources/app/static/lib/"):
                text_hit = bi._scan_text_for_pii(raw)
                if text_hit:
                    leaks.append(f"{rel}:{text_hit[1]} [{text_hit[0]}]")

    if leaks:
        raise RuntimeError(f"개인정보/로컬 경로/시크릿 패턴이 macOS 번들에서 검출되어 빌드를 중단합니다: {leaks[:10]}")


def build_macos_dmg(dist_dir: Path, cache_dir: Path, *, arch: str = "arm64") -> Path:
    if sys.platform != "darwin":
        raise RuntimeError("이 스크립트는 macOS(darwin) 환경에서만 실행할 수 있습니다.")

    spec = get_arch_spec(arch)
    app_root = detect_app_root()
    version, build_num = read_version_meta(app_root)
    print(f"[*] Building Paperdana macOS bundle v{version} (build {build_num}, arch={arch})")
    print(f"[*] APP_ROOT = {app_root}")

    pbs_cached = ensure_pbs_macos_runtime(cache_dir, arch=arch)

    with tempfile.TemporaryDirectory(prefix="pd-macos-build-") as td:
        work_dir = Path(td)
        app_bundle = work_dir / "dmg_stage" / "Paperdana.app"
        contents_dir = app_bundle / "Contents"
        macos_dir = contents_dir / "MacOS"
        resources_dir = contents_dir / "Resources"
        bundle_app_dir = resources_dir / "app"
        bundle_py_dir = resources_dir / "runtime" / "python"

        macos_dir.mkdir(parents=True, exist_ok=True)
        resources_dir.mkdir(parents=True, exist_ok=True)

        # 1. Info.plist
        plist_tpl = (MACOS_INSTALLER_DIR / "Info.plist").read_text(encoding="utf-8")
        plist_rendered = plist_tpl.replace("{{VERSION}}", version).replace("{{BUILD}}", build_num)
        (contents_dir / "Info.plist").write_text(plist_rendered, encoding="utf-8")

        # 2. .icns 아이콘 생성
        src_png = app_root / "static" / "icon-512.png"
        build_icns(src_png, resources_dir / "Paperdana.icns", work_dir)

        # 3. Swift WKWebView 런처 컴파일
        swift_src = MACOS_INSTALLER_DIR / "PaperdanaLauncher.swift"
        out_bin = macos_dir / "Paperdana"
        target_triple = spec["swift_target"]
        run_cmd(
            [
                "xcrun",
                "--sdk",
                "macosx",
                "swiftc",
                "-O",
                "-target",
                target_triple,
                "-framework",
                "AppKit",
                "-framework",
                "WebKit",
                "-framework",
                "Security",
                "-o",
                str(out_bin),
                swift_src.name,
            ],
            cwd=MACOS_INSTALLER_DIR,
        )
        os.chmod(out_bin, 0o755)

        # 4. 순수 app/ 코드 복사
        copy_clean_app_tree(app_root, bundle_app_dir)

        # 5. 독립 Python 런타임 복사 및 의존성 설치
        bundle_py_dir.parent.mkdir(parents=True, exist_ok=True)
        shutil.copytree(pbs_cached, bundle_py_dir, symlinks=True)
        install_requirements_into_runtime(bundle_py_dir, bundle_app_dir / "requirements.txt")
        prune_python_runtime(bundle_py_dir)

        # 5.5. REL-02: macOS 번들(app/, Info.plist, Swift 바이너리) PII·시크릿 유입 0건 검증
        verify_macos_bundle_zero_pii(app_bundle)

        # 6. 코드 서명 (Apple Silicon에서 무서명 실행 차단을 막기 위한 무료 ad-hoc 서명)
        # TODO: 추후 Apple Developer 인증서 확보 시 "-" 대신 "Developer ID Application: ..."으로 교체하고
        #       `xcrun notarytool submit` 공증 단계를 연결한다.
        for item in app_bundle.rglob("*"):
            if not item.is_symlink():
                try:
                    mode = item.stat().st_mode
                    if not (mode & 0o200):
                        os.chmod(item, mode | 0o200)
                except OSError:
                    pass
        run_cmd(["codesign", "--force", "--deep", "--sign", "-", str(app_bundle)])

        # 7. DMG 스테이징 (/Applications 바로가기 심볼릭 링크 포함)
        dmg_stage = work_dir / "dmg_stage"
        apps_link = dmg_stage / "Applications"
        if not apps_link.exists():
            os.symlink("/Applications", apps_link)

        dmg_name = f"Paperdana-v{version}-{arch}.dmg"
        out_dmg = dist_dir / dmg_name
        create_dmg_with_retry(dmg_stage, out_dmg, f"Paperdana v{version}")
        print(f"[+] Created macOS DMG: {out_dmg} ({out_dmg.stat().st_size / (1024 * 1024):.1f} MB)")
        return out_dmg


def main() -> int:
    default_arch = default_target_arch()
    parser = argparse.ArgumentParser(description="Paperdana macOS .app / .dmg 빌더")
    parser.add_argument("--dist-dir", default=str(INSTALLER_DIR / "dist"), help="출력 DMG 디렉터리")
    parser.add_argument("--cache-dir", default=str(INSTALLER_DIR / ".cache"), help="다운로드 캐시 디렉터리")
    parser.add_argument(
        "--arch",
        default=default_arch,
        choices=tuple(MACOS_ARCH_SPECS),
        help=f"대상 아키텍처 (기본: 현재 환경={default_arch})",
    )
    args = parser.parse_args()

    build_macos_dmg(Path(args.dist_dir).resolve(), Path(args.cache_dir).resolve(), arch=args.arch)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
