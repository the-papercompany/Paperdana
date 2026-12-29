"""
추가 기능 설치 복사본 · 내려받기 (v0.10.39). 설계: docs/plan/261109-addon_spec_v1.md §13

추가 기능은 앱 폴더(backend/addons/<id>/, '앱에 들어 있는 것')를 그대로 실행하지 않고,
이 PC 의 설치 자리에 복사해 둔 것을 실행한다 — 그래야 앱을 업데이트하지 않고 추가 기능만 바꾸거나,
앱이 업데이트돼도 추가 기능은 옛 버전으로 둘 수 있다.

    host_config/addon_code/<id>/<버전>_<임의>/   버전마다 따로 된 폴더 (이름을 다시 쓰지 않는다)
    host_config/addon_code/<id>/pointer.json     {"current": 지금 쓰는 폴더, "previous": 바로 전 폴더(되돌리기용, 하나만)}
  Windows 는 방금 지운 폴더의 이름을 (백신 검사 등이 잡고 있는 동안) 잠시 다시 쓰지 못한다 —
  그래서 'current' 같은 고정 이름으로 갈아 끼우지 않고, 새 폴더를 만들고 가리키는 이름만 바꾼다.
  가리키지 않는 옛 폴더는 그때그때 지우고, 못 지우면 다음에 다시 지운다.

새 버전을 얻는 곳(둘 중 새것):
- 앱에 들어 있는 것: 앱 업데이트로 함께 온다(인터넷 없이 설치 가능).
- GitHub Releases: 같은 저장소에 'addon-<id>-v<버전>' 태그로 올린 '<id>-<버전>.zip' (scripts/release_addon.py).
  저장소가 비공개라 앱 업데이트에 쓰는 GitHub 토큰이 있어야 한다. 받은 파일은 sha256 을 확인하고 안전하게 푼다.

개발 모드(PAPERDANA_ADDON_DEV=1, Paperdana_Debug.bat): 복사본 대신 앱 폴더를 바로 쓴다 — 고치면 곧바로 반영.
"""

import hashlib
import io
import json
import logging
import os
import re
import shutil
import tempfile
import threading
import time
import uuid
import zipfile
from collections.abc import Mapping
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple
from urllib.parse import urljoin, urlsplit

from backend.utils.xml_safe import safe_parse_xml_bytes

logger = logging.getLogger("paperdana.addons.store")

BUNDLE_DIR = Path(__file__).resolve().parent          # backend/addons — 앱에 들어 있는 것
REPO = "the-papercompany/Paperdana"
OFFICIAL_GITHUB_ORG = "the-papercompany"
CATALOG_INDEX_URL = "https://raw.githubusercontent.com/the-papercompany/Paperdana-Addon-Catalog/main/catalog-index.json"
MAX_CATALOG_INDEX_BYTES = 5 * 1024 * 1024
LEGACY_OFFICIAL_REPOS = ()
OFFICIAL_REPO_ALIASES = frozenset({REPO.lower(), *(r.lower() for r in LEGACY_OFFICIAL_REPOS)})
OFFICIAL_AUTHORS = ("페이퍼컴퍼니", "PaperCompany")
REPO_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
ID_RE = re.compile(r"^[a-z][a-z0-9_]{1,31}$")
TAG_RE = re.compile(r"^addon-([a-z][a-z0-9_]{1,31})-v(\d+\.\d+\.\d+)$")
STANDALONE_TAG_RE = re.compile(r"^v?(\d+\.\d+\.\d+)$")
MAX_ZIP_BYTES = 150 * 1024 * 1024
MAX_FILES = 2000
_ALLOWED_EXT = {
    # 코드 · 웹 자원 · 문서
    ".py", ".pyi", ".js", ".ts", ".css", ".json", ".md", ".wasm",
    ".svg", ".png", ".webp", ".jpg", ".jpeg", ".txt",
    ".woff2", ".woff", ".html", ".map",
    # 데이터 · 사전 · 말뭉치
    ".sqlite", ".sqlite3", ".db",
    ".csv", ".tsv", ".jsonl", ".ndjson",
    # 서지 · 인용 · 설정
    ".csl", ".bib", ".ris", ".xml",
    ".yaml", ".yml", ".toml",
}
_ALLOWED_BASENAMES = {"LICENSE", "NOTICE", "COPYING"}
_DANGEROUS_EXT = {".exe", ".bat", ".cmd", ".sh", ".ps1", ".vbs", ".dll", ".so", ".dylib", ".bin", ".com", ".scr", ".pif"}
_SKIP_PARTS = {"__pycache__", ".git", ".github", "tests", "dist", "build", ".vscode", ".idea"}
_WINDOWS_RESERVED_NAMES = (
    {"CON", "PRN", "AUX", "NUL"}
    | {f"COM{i}" for i in range(1, 10)}
    | {f"LPT{i}" for i in range(1, 10)}
)
_SVG_SAFE_TAGS = {
    "svg", "g", "defs", "title", "desc",
    "path", "circle", "rect", "line", "polyline", "polygon", "ellipse",
    "lineargradient", "radialgradient", "stop", "clippath", "mask",
}
_ALLOWED_GITHUB_HOSTS = {
    "github.com",
    "codeload.github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
    "api.github.com",
}
_TOKEN_ALLOWED_HOSTS = {"api.github.com", "github.com"}
_BRANCH_RE = re.compile(r"^[A-Za-z0-9._/-]+$")
_lock = threading.RLock()


def bundled_addon_ids() -> Set[str]:
    """backend/addons/<id>/addon.json 에 내장된 공식 애드온 ID 집합을 반환한다."""
    if not BUNDLE_DIR.is_dir():
        return set()
    return {
        p.name for p in BUNDLE_DIR.iterdir()
        if p.is_dir() and (p / "addon.json").is_file()
    }


def _validate_allowed_https_url(url: str):
    """GitHub 계열 HTTPS URL만 허용하고 임의 도메인·HTTP·userinfo를 차단한다."""
    parsed = urlsplit(str(url or "").strip())
    if parsed.scheme.lower() != "https" or parsed.username or parsed.password:
        raise ValueError(f"보안을 위해 HTTPS GitHub 주소만 허용됩니다: {url}")
    host = (parsed.hostname or "").lower()
    if host not in _ALLOWED_GITHUB_HOSTS:
        raise ValueError(f"허용되지 않는 외부 다운로드 호스트입니다: {host or url}")
    return parsed


def _emit_progress(progress_cb: Optional[Any], done: int, total: int) -> None:
    if not callable(progress_cb):
        return
    try:
        progress_cb(done, total)
    except Exception as exc:
        logger.debug("[Addons] progress callback skipped: %s", exc)


def _read_response_bounded(
    r: Any,
    max_bytes: int = MAX_ZIP_BYTES,
    progress_cb: Optional[Any] = None,
    total_hint: int = 0,
) -> bytes:
    """스트리밍 응답에서 Content-Length 및 누적 바이트 상한을 즉시 검사하고 초과 시 소켓을 닫는다 (SEC-P1-02)."""
    headers = getattr(r, "headers", None)
    header_total = 0
    if isinstance(headers, Mapping):
        cl_raw = headers.get("Content-Length") or headers.get("content-length")
        if cl_raw is not None:
            try:
                parsed_cl = int(str(cl_raw).strip())
                if parsed_cl > max_bytes:
                    close_fn = getattr(r, "close", None)
                    if callable(close_fn):
                        close_fn()
                    raise ValueError("애드온 파일이 너무 큽니다.")
                if parsed_cl > 0:
                    header_total = parsed_cl
            except ValueError as exc:
                if "너무 큽니다" in str(exc):
                    raise

    total_expected = header_total if header_total > 0 else max(0, int(total_hint or 0))
    _emit_progress(progress_cb, 0, total_expected)

    iter_fn = getattr(r, "iter_content", None)
    if callable(iter_fn):
        buf = bytearray()
        got_bytes = False
        last_reported = 0
        try:
            for chunk in iter_fn(chunk_size=65536):
                if not chunk or not isinstance(chunk, (bytes, bytearray, memoryview)):
                    continue
                got_bytes = True
                buf.extend(chunk)
                if len(buf) > max_bytes:
                    raise ValueError("애드온 파일이 너무 큽니다.")
                if callable(progress_cb) and (len(buf) - last_reported >= 131072 or (total_expected and len(buf) >= total_expected)):
                    last_reported = len(buf)
                    _emit_progress(progress_cb, len(buf), total_expected)
        finally:
            close_fn = getattr(r, "close", None)
            if callable(close_fn):
                try:
                    close_fn()
                except Exception as ce:
                    logger.debug("[Addons] response close skipped: %s", ce)
        if got_bytes:
            if len(buf) != last_reported:
                _emit_progress(progress_cb, len(buf), total_expected or len(buf))
            return bytes(buf)
        # Never invoke a lazy `.content` @property on streaming HTTP responses (prevents eager buffering/OOM);
        # only fall back for mock/fake response objects that store raw bytes directly in `__dict__`.
        if not isinstance(getattr(type(r), "content", None), property):
            raw_content = getattr(r, "content", None)
            if isinstance(raw_content, (bytes, bytearray, memoryview)):
                if len(raw_content) > max_bytes:
                    raise ValueError("애드온 파일이 너무 큽니다.")
                _emit_progress(progress_cb, len(raw_content), total_expected or len(raw_content))
                return bytes(raw_content)
        return b""

    raw_content = getattr(r, "content", None)
    if not isinstance(raw_content, (bytes, bytearray, memoryview)):
        return b""
    if len(raw_content) > max_bytes:
        raise ValueError("애드온 파일이 너무 큽니다.")
    _emit_progress(progress_cb, len(raw_content), total_expected or len(raw_content))
    return bytes(raw_content)


def _safe_github_download(
    url: str,
    token: str = "",
    accept: str = "*/*",
    timeout: int = 60,
    enforce_allowlist: bool = True,
    stream: bool = False,
):
    """허용된 GitHub 호스트로만 요청하고 리다이렉트 시 CDN 호스트로 Authorization 헤더가 유출되지 않도록 차단한다."""
    import requests

    current_url = str(url or "").strip()
    if enforce_allowlist:
        _validate_allowed_https_url(current_url)
    else:
        parsed_init = urlsplit(current_url)
        if parsed_init.scheme.lower() != "https" or parsed_init.username or parsed_init.password:
            raise ValueError(f"보안을 위해 HTTPS 주소만 허용됩니다: {current_url}")

    for _hop in range(5):
        host = (urlsplit(current_url).hostname or "").lower()
        # 카탈로그 sha256 검증(mock 테스트 포함)에서 첫 hop은 지정 URL로 보내되, 토큰은 GitHub 호스트에만 전송
        send_token = token if (host in _TOKEN_ALLOWED_HOSTS or (not enforce_allowlist and _hop == 0)) else ""
        r = requests.get(
            current_url,
            headers=_headers(send_token, accept=accept),
            timeout=timeout,
            allow_redirects=False,
            stream=stream,
        )
        if r.status_code in (301, 302, 303, 307, 308):
            loc = r.headers.get("Location") or r.headers.get("location") or ""
            close_fn = getattr(r, "close", None)
            if callable(close_fn):
                try:
                    close_fn()
                except Exception as ce:
                    logger.debug("[Addons] redirect close skipped: %s", ce)
            if not loc:
                raise ValueError("리다이렉트 대상 주소(Location)가 비어 있습니다.")
            next_url = urljoin(current_url, loc.strip())
            _validate_allowed_https_url(next_url)
            current_url = next_url
            continue
        return r

    raise ValueError("다운로드 리다이렉트 횟수 제한을 초과했습니다.")


def catalog_path() -> Path:
    return Path(__file__).resolve().parent / "catalog.json"


def load_catalog_index() -> Dict[str, Dict[str, Any]]:
    """backend/addons/catalog.json 에서 등록된 애드온 명세 목록(id -> {source, repo, min_version})을 읽는다."""
    p = catalog_path()
    if not p.is_file():
        return {}
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
        addons = data.get("addons") if isinstance(data, dict) else None
        if not isinstance(addons, dict):
            return {}
        out = {}
        for aid, meta in addons.items():
            if isinstance(meta, dict) and re.match(r"^[a-z][a-z0-9_]{0,31}$", aid):
                repo = str(meta.get("repo") or "").strip()
                if REPO_RE.match(repo):
                    raw_cats = meta.get("categories")
                    cats = (
                        [str(c).strip() for c in raw_cats if isinstance(c, str) and str(c).strip()][:8]
                        if isinstance(raw_cats, list)
                        else []
                    )
                    entry_out: Dict[str, Any] = {
                        "source": str(meta.get("source") or "community"),
                        "repo": repo,
                        "min_version": str(meta.get("min_version") or ""),
                    }
                    if cats:
                        entry_out["categories"] = cats
                    if meta.get("featured") is True:
                        entry_out["featured"] = True
                    out[aid] = entry_out
        return out
    except Exception as e:
        logger.warning("[Addons] catalog.json 읽기 실패: %s", e)
        return {}


def official_catalog_repos() -> frozenset:
    """본체 공식 저장소 + catalog.json 및 중앙 인덱스(source=='official')의 공식 조직 저장소(소문자) 집합."""
    _ensure_catalog_hydrated()
    repos = set(OFFICIAL_REPO_ALIASES)
    org_prefix = f"{OFFICIAL_GITHUB_ORG.lower()}/"
    for meta in load_catalog_index().values():
        if not isinstance(meta, dict):
            continue
        if str(meta.get("source") or "").strip().lower() != "official":
            continue
        repo = str(meta.get("repo") or "").strip().lower()
        if repo.startswith(org_prefix):
            repos.add(repo)
    with _lock:
        remote_meta = dict(_catalog_index_cache.get("meta") or {})
    for meta in remote_meta.values():
        if not isinstance(meta, dict):
            continue
        if str(meta.get("source") or "").strip().lower() != "official":
            continue
        repo = str(meta.get("repo") or "").strip().lower()
        if repo.startswith(org_prefix):
            repos.add(repo)
    return frozenset(repos)


def is_official_repo(repo: str) -> bool:
    """본체 또는 공식 카탈로그에 등록된 공식 조직(the-papercompany/*) 저장소인지 판별한다."""
    return str(repo or "").strip().lower() in official_catalog_repos()


def host_data_dir(addon_id: str) -> Path:
    """이 PC 의 host_config/addons/<id>/ (캐시·임시파일)."""
    return code_root().parent / "addons" / addon_id


def cached_static_file(addon_id: str, filename: str) -> Optional[Path]:
    if not ID_RE.match(str(addon_id or "")):
        return None
    safe_name = Path(str(filename or "")).name
    if not safe_name or safe_name != filename or safe_name in (".", ".."):
        return None
    static_root = host_data_dir(addon_id) / "static"
    p = static_root / safe_name
    try:
        if p.is_symlink() or not p.is_file():
            return None
        if not p.resolve().is_relative_to(static_root.resolve()):
            return None
        return p
    except OSError:
        return None


def _is_safe_cached_icon(icon_name: str, data: bytes) -> bool:
    """캐시 저장 전 SVG XSS 요소 차단 및 래스터 이미지 매직바이트를 검증한다 (SEC-P1-07)."""
    ext = Path(icon_name).suffix.lower()
    if ext == ".png":
        return data.startswith(b"\x89PNG\r\n\x1a\n")
    if ext == ".webp":
        return len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP"
    if ext in (".jpg", ".jpeg"):
        return data.startswith(b"\xff\xd8\xff")
    if ext == ".svg":
        try:
            root = safe_parse_xml_bytes(data, entry_name=icon_name, max_bytes=2 * 1024 * 1024)
        except Exception:
            return False
        root_tag = root.tag.split("}")[-1].lower()
        if root_tag != "svg":
            return False
        for el in root.iter():
            tag = el.tag.split("}")[-1].lower()
            if tag not in _SVG_SAFE_TAGS:
                return False
            for k, v in el.attrib.items():
                ak = k.split("}")[-1].lower()
                av = str(v or "").strip().lower()
                if ak.startswith("on") or "javascript:" in av or "data:text/html" in av:
                    return False
        return True
    return False


def cache_addon_icon(addon_id: str, repo: str, tag: str, icon_name: str, token: str = "") -> None:
    """미설치 애드온의 둘러보기 아이콘을 host_config/addons/<id>/static/<파일> 에 안전하게 검증 후 캐시한다."""
    if not ID_RE.match(str(addon_id or "")) or not REPO_RE.match(str(repo or "")):
        return
    clean_tag = str(tag or "").strip()
    if not clean_tag or ".." in clean_tag or "/" in clean_tag or "?" in clean_tag or "#" in clean_tag:
        return
    if not re.match(r"^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}\.(svg|png|webp|jpg|jpeg)$", icon_name):
        return
    # 앱에 들어 있는 것이면 이미 로컬에 있음
    if (bundle_dir(addon_id) / "static" / icon_name).is_file():
        return
    target = host_data_dir(addon_id) / "static" / icon_name
    if target.is_file() and target.stat().st_size > 0:
        return
    try:
        import requests
        candidate_paths = (
            [f"addons/{addon_id}/static/{icon_name}", f"static/{icon_name}"]
            if TAG_RE.match(clean_tag)
            else (
                [f"static/{icon_name}", f"addons/{addon_id}/static/{icon_name}"]
                if repo.lower().endswith("-essentials")
                else [f"static/{icon_name}"]
            )
        )
        # SEC-13: Do not send GitHub PAT to public third-party repositories and never follow redirects with auth headers
        is_official = is_official_repo(repo)
        icon_token = token if is_official else ""
        for rel_path in candidate_paths:
            raw_url = f"https://raw.githubusercontent.com/{repo}/{clean_tag}/{rel_path}"
            r = requests.get(raw_url, headers=_headers(icon_token), timeout=4, stream=True, allow_redirects=False)
            if r.status_code == 200:
                icon_bytes = _read_response_bounded(r, 2 * 1024 * 1024)
                if not _is_safe_cached_icon(icon_name, icon_bytes):
                    logger.warning("[Addons] %s 아이콘(%s) 안전 검증 실패로 캐싱을 거부했습니다.", addon_id, icon_name)
                    return
                target.parent.mkdir(parents=True, exist_ok=True)
                tmp_icon = target.with_name(f".{target.name}.{uuid.uuid4().hex[:8]}.tmp")
                try:
                    tmp_icon.write_bytes(icon_bytes)
                    os.replace(tmp_icon, target)
                finally:
                    tmp_icon.unlink(missing_ok=True)
                return
            close_fn = getattr(r, "close", None)
            if callable(close_fn):
                close_fn()
    except Exception as e:
        logger.debug("[Addons] %s 둘러보기 아이콘(%s) 캐싱 생략: %s", addon_id, icon_name, e)


def dev_mode() -> bool:
    """복사본 대신 앱 폴더를 바로 쓰는가. 시험(PAPERDANA_TESTING)도 기본은 앱 폴더 — 복사본 시험은 PAPERDANA_ADDON_DEV=0."""
    v = os.environ.get("PAPERDANA_ADDON_DEV")
    if v is not None:
        return v == "1"
    return os.environ.get("PAPERDANA_TESTING") == "1"


def code_root() -> Path:
    from backend.server_config import get_server_config_path
    return get_server_config_path().parent / "addon_code"


def _pointer_path(addon_id: str) -> Path:
    return code_root() / addon_id / "pointer.json"


def _pointer(addon_id: str) -> Dict[str, str]:
    try:
        data = json.loads(_pointer_path(addon_id).read_text(encoding="utf-8"))
        return {k: str(data.get(k) or "") for k in ("current", "previous")} if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _write_pointer(addon_id: str, current: str, previous: str) -> None:
    path = _pointer_path(addon_id)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps({"current": current, "previous": previous}), encoding="utf-8")
    os.replace(tmp, path)   # 파일은 덮어쓸 수 있다


def _named(addon_id: str, which: str) -> Path:
    name = _pointer(addon_id).get(which) or ""
    return code_root() / addon_id / name if re.match(r"^[0-9A-Za-z._-]+$", name) else code_root() / addon_id / "__none__"


def current_dir(addon_id: str) -> Path:
    return _named(addon_id, "current")


def previous_dir(addon_id: str) -> Path:
    return _named(addon_id, "previous")


def bundle_dir(addon_id: str) -> Path:
    return BUNDLE_DIR / addon_id


def read_manifest(folder: Path) -> Optional[Dict[str, Any]]:
    try:
        data = json.loads((folder / "addon.json").read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def installed_ids() -> List[str]:
    root = code_root()
    if not root.is_dir():
        return []
    return sorted(p.name for p in root.iterdir() if p.is_dir() and (current_dir(p.name) / "addon.json").is_file())


# ── 복사본 바꾸기 ────────────────────────────────────────────────────────────
def _ignore(_dir: str, names: List[str]) -> List[str]:
    return [n for n in names if n in _SKIP_PARTS or n.endswith(".pyc")]


def _cleanup(addon_id: str) -> None:
    """가리키지 않는 옛 폴더를 지운다(잠겨 있어 못 지우면 다음에)."""
    root = code_root() / addon_id
    if not root.is_dir():
        return
    keep = {v for v in _pointer(addon_id).values() if v} | {"pointer.json"}
    for d in root.iterdir():
        if d.name not in keep and not d.name.startswith(".staging_new"):
            if d.is_dir():
                shutil.rmtree(d, ignore_errors=True)


def _swap_in(addon_id: str, staged: Path, keep_previous: bool = True) -> None:
    """staged 폴더를 새 이름의 버전 폴더로 옮기고, 그것을 '지금'으로 가리킨다. 있던 '지금'은 '이전'(keep_previous)."""
    with _lock:
        m = read_manifest(staged) or {}
        ver = re.sub(r"[^0-9A-Za-z.]", "", str(m.get("version") or "0")) or "0"
        root = code_root() / addon_id
        root.mkdir(parents=True, exist_ok=True)
        final = root / f"{ver}_{int(time.time() * 1000)}_{os.urandom(3).hex()}"
        # Windows 백신·클라우드 동기화가 방금 해제된 대형 파일(.wasm 등) 핸들을 잠시 잡을 때 대비
        last_err: Optional[OSError] = None
        for attempt in range(6):
            try:
                os.replace(staged, final)   # 새 이름 — 겹치지 않는다
                last_err = None
                break
            except PermissionError as exc:
                last_err = exc
                time.sleep(0.25 * (attempt + 1))
        if last_err is not None:
            shutil.copytree(staged, final)
            shutil.rmtree(staged, ignore_errors=True)
        old = _pointer(addon_id).get("current", "")
        _write_pointer(addon_id, final.name, old if keep_previous else "")
        _cleanup(addon_id)


def _staging(addon_id: str) -> Path:
    root = code_root() / addon_id
    root.mkdir(parents=True, exist_ok=True)
    return Path(tempfile.mkdtemp(prefix=".staging_", dir=str(root)))


def install_from_bundle(addon_id: str, keep_previous: bool = True) -> Dict[str, Any]:
    src = bundle_dir(addon_id)
    if read_manifest(src) is None:
        raise ValueError("앱에 들어 있는 애드온이 아닙니다.")
    tmp = _staging(addon_id)
    staged = tmp / "pkg"
    shutil.copytree(src, staged, ignore=_ignore)
    _swap_in(addon_id, staged, keep_previous)
    shutil.rmtree(tmp, ignore_errors=True)
    return read_manifest(current_dir(addon_id)) or {}


def rollback(addon_id: str) -> Dict[str, Any]:
    """'지금'과 '이전'을 맞바꾼다 (되돌린 뒤 다시 누르면 새 버전으로 돌아간다)."""
    with _lock:
        ptr = _pointer(addon_id)
        if not ptr.get("previous") or not (previous_dir(addon_id) / "addon.json").is_file():
            raise ValueError("되돌릴 이전 버전이 없습니다.")
        _write_pointer(addon_id, ptr["previous"], ptr.get("current", ""))
    return read_manifest(current_dir(addon_id)) or {}


def remove(addon_id: str) -> None:
    """가리키는 파일을 먼저 지워 '설치 안 됨'으로 만들고, 폴더는 지울 수 있는 만큼 지운다."""
    with _lock:
        try:
            _pointer_path(addon_id).unlink(missing_ok=True)
        except OSError as e:
            logger.warning("[Addons] %s 가리키는 파일을 지우지 못했습니다: %s", addon_id, e)
        shutil.rmtree(code_root() / addon_id, ignore_errors=True)


def previous_version(addon_id: str) -> str:
    m = read_manifest(previous_dir(addon_id))
    return str(m.get("version") or "") if m else ""


# ── zip 풀기 (밖에서 받은 것) ──────────────────────────────────────────────────
def _validate_zip_entry_parts(name: str, parts: List[str], orig_filename: str) -> None:
    """ZIP 엔트리 경로 탈출·Windows 예약 파일명·심볼릭 세그먼트를 차단한다."""
    if not parts or name.startswith("/") or ".." in parts or ":" in name:
        raise ValueError(f"허용되지 않는 경로입니다: {orig_filename}")
    for part in parts:
        stem = part.split(".")[0].strip().upper()
        if stem in _WINDOWS_RESERVED_NAMES:
            raise ValueError(f"허용되지 않는 예약 파일명이 포함되어 있습니다: {orig_filename}")


def _extract_zip_entries_safely(
    zf: zipfile.ZipFile,
    infos: List[zipfile.ZipInfo],
    prefix: str,
    staged: Path,
    addon_id: str = "",
) -> None:
    """헤더 file_size 를 신뢰하지 않고 실제 해제 스트림 바이트를 상한 검사하며 안전하게 푼다."""
    staged_resolved = staged.resolve()
    total_actual = 0
    max_uncompressed = MAX_ZIP_BYTES * 3
    skipped: List[str] = []
    for info in infos:
        name = info.filename.replace("\\", "/")
        if prefix and name.startswith(prefix):
            name = name[len(prefix):]
        parts = [p for p in name.split("/") if p]
        _validate_zip_entry_parts(name, parts, info.filename)
        if any(p in _SKIP_PARTS for p in parts) or parts[-1].startswith("."):
            continue
        if (info.external_attr >> 16) & 0o170000 == 0o120000:
            raise ValueError(f"링크 파일은 받을 수 없습니다: {info.filename}")
        ext = Path(parts[-1]).suffix.lower()
        if ext in _DANGEROUS_EXT:
            raise ValueError(f"허용되지 않는 파일입니다: {info.filename}")
        if ext not in _ALLOWED_EXT and parts[-1].upper() not in _ALLOWED_BASENAMES:
            skipped.append("/".join(parts))
            continue
        if info.file_size > max_uncompressed:
            raise ValueError("애드온 파일을 풀면 너무 큽니다.")
        dest = staged.joinpath(*parts)
        dest_resolved = dest.resolve()
        if not dest_resolved.is_relative_to(staged_resolved):
            raise ValueError(f"허용되지 않는 경로입니다: {info.filename}")
        dest.parent.mkdir(parents=True, exist_ok=True)
        with zf.open(info) as src, open(dest, "wb") as out:
            while True:
                chunk = src.read(65536)
                if not chunk:
                    break
                total_actual += len(chunk)
                if total_actual > max_uncompressed:
                    raise ValueError("애드온 파일을 풀면 너무 큽니다.")
                out.write(chunk)
    if skipped:
        sample = ", ".join(skipped[:10])
        more = f" 외 {len(skipped) - 10}건" if len(skipped) > 10 else ""
        tag = f" {addon_id}" if addon_id else ""
        logger.warning(
            "[Addons]%s ZIP 설치 중 허용되지 않은 파일 %d건 제외: %s%s",
            tag,
            len(skipped),
            sample,
            more,
        )


def extract_zip(addon_id: str, data: bytes, expect_version: str) -> Path:
    """zip 을 검사하고 임시 자리에 푼다. 돌려준 폴더를 _swap_in 에 넘긴다.
    - 크기·개수 제한, 절대 경로·'..'·링크·허용 안 된 확장자·Zip Bomb 거부
    - 맨 위 폴더는 '<id>/' (없어도 됨). addon.json 의 id·version 이 태그와 같아야 한다."""
    if not ID_RE.match(str(addon_id or "")):
        raise ValueError("올바르지 않은 애드온 ID 형식입니다.")
    if len(data) > MAX_ZIP_BYTES:
        raise ValueError("애드온 파일이 너무 큽니다.")
    try:
        zf_ctx = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile:
        raise ValueError("애드온 파일(zip)이 깨졌습니다.")

    with zf_ctx as zf:
        infos = [i for i in zf.infolist() if not i.is_dir()]
        if not infos or len(infos) > MAX_FILES:
            raise ValueError("애드온 파일의 내용이 올바르지 않습니다.")
        # 단일 최상위 폴더(예: "{aid}/" 또는 GitHub zipball의 "{owner}-{repo}-{commit}/") 감지
        prefix = ""
        norm_names = [i.filename.replace("\\", "/") for i in infos]
        first_parts = [n.split("/")[0] for n in norm_names if "/" in n]
        if first_parts and len(set(first_parts)) == 1 and all(n.startswith(first_parts[0] + "/") for n in norm_names):
            prefix = first_parts[0] + "/"
        elif all(n.startswith(f"{addon_id}/") for n in norm_names):
            prefix = f"{addon_id}/"

        tmp = _staging(addon_id)
        staged = tmp / "pkg"
        staged.mkdir()
        try:
            _extract_zip_entries_safely(zf, infos, prefix, staged, addon_id=addon_id)
            m = read_manifest(staged)
            if not m or m.get("id") != addon_id or str(m.get("version")) != expect_version:
                raise ValueError("애드온 파일의 명세(addon.json)가 태그와 맞지 않습니다.")
        except Exception:
            shutil.rmtree(tmp, ignore_errors=True)
            raise
    return staged


def install_from_zip(addon_id: str, data: bytes, expect_version: str, keep_previous: bool = True) -> Dict[str, Any]:
    staged = extract_zip(addon_id, data, expect_version)
    _swap_in(addon_id, staged, keep_previous)
    shutil.rmtree(staged.parent, ignore_errors=True)
    return read_manifest(current_dir(addon_id)) or {}


def inspect_and_extract_uploaded_zip(data: bytes) -> Tuple[str, str, Path]:
    """업로드된 임의의 zip 파일에서 addon.json을 안전하게 찾아 분석하고,
    유효성을 검증한 후 임시 스테이징 폴더에 푼다.
    반환: (addon_id, version, staged_dir)
    """
    if len(data) > MAX_ZIP_BYTES:
        raise ValueError("애드온 파일이 너무 큽니다.")
    try:
        zf_ctx = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile:
        raise ValueError("애드온 파일(zip)이 깨졌습니다.")

    with zf_ctx as zf:
        infos = [i for i in zf.infolist() if not i.is_dir()]
        if not infos or len(infos) > MAX_FILES:
            raise ValueError("애드온 파일의 내용이 올바르지 않습니다.")

        # 1. 단일 루트 디렉터리가 존재하는지 확인
        prefix = ""
        norm_names = [i.filename.replace("\\", "/") for i in infos]
        first_parts = [n.split("/")[0] for n in norm_names if "/" in n]
        if first_parts and len(set(first_parts)) == 1 and all(n.startswith(first_parts[0] + "/") for n in norm_names):
            prefix = first_parts[0] + "/"

        # 2. addon.json 찾기 및 실제 바이트 크기 제한 읽기
        manifest_info = None
        target_manifest_path = f"{prefix}addon.json" if prefix else "addon.json"
        for i in infos:
            if i.filename.replace("\\", "/") == target_manifest_path:
                manifest_info = i
                break

        if not manifest_info:
            raise ValueError("애드온 명세 파일(addon.json)을 찾을 수 없습니다.")

        try:
            with zf.open(manifest_info) as mf:
                manifest_raw = mf.read(1024 * 1024 + 1)
                if len(manifest_raw) > 1024 * 1024:
                    raise ValueError("명세 파일(addon.json)이 너무 큽니다.")
                raw_manifest = json.loads(manifest_raw.decode("utf-8"))
        except ValueError:
            raise
        except Exception:
            raise ValueError("addon.json 파일의 형식이 올바르지 않습니다.")

        if not isinstance(raw_manifest, dict):
            raise ValueError("addon.json 내용이 올바른 객체가 아닙니다.")

        aid = str(raw_manifest.get("id") or "").strip()
        ver = str(raw_manifest.get("version") or "").strip()

        if not ID_RE.match(aid):
            raise ValueError("애드온 id는 영문 소문자로 시작하는 2~32자의 소문자, 숫자, 밑줄(_)만 가능합니다.")
        if not re.match(r"^[0-9A-Za-z._-]+$", ver):
            raise ValueError("애드온 버전 형식이 올바르지 않습니다.")

        # 3. 임시 staging 폴더에 실제 스트림 바이트 상한 검증하며 해제
        tmp = _staging(aid)
        staged = tmp / "pkg"
        staged.mkdir()

        try:
            _extract_zip_entries_safely(zf, infos, prefix, staged, addon_id=aid)
            m = read_manifest(staged)
            if not m or m.get("id") != aid or str(m.get("version")) != ver:
                raise ValueError("애드온 파일의 명세(addon.json)가 올바르지 않습니다.")
        except Exception:
            shutil.rmtree(tmp, ignore_errors=True)
            raise

    return aid, ver, staged


# ── GitHub Releases 목록 (ETag 조건부 요청 + host_config 로컬 캐시) ─────────────
_catalog: Dict[str, Any] = {"at": 0.0, "items": {}, "error": "", "repo_errors": []}
_catalog_repo_cache: Dict[str, Dict[str, Any]] = {}
_catalog_index_cache: Dict[str, Any] = {"etag": "", "generated_at": "", "items": {}, "meta": {}}
_catalog_disk_loaded_path: Optional[Path] = None
CATALOG_TTL = 3600  # 1시간 (ETag 304 조건부 요청으로 미변경 시 GitHub API 한도 0 차감)


def remote_catalog_meta(addon_id: Optional[str] = None) -> Dict[str, Any]:
    """중앙 카탈로그 인덱스(catalog-index.json)에서 검증·로드된 메타데이터를 반환한다."""
    _ensure_catalog_hydrated()
    with _lock:
        meta_map = {k: dict(v) for k, v in (_catalog_index_cache.get("meta") or {}).items() if isinstance(v, dict)}
    if addon_id is not None:
        return dict(meta_map.get(addon_id) or {})
    return meta_map


def _catalog_cache_path() -> Path:
    return code_root() / "catalog_cache.json"


def _ensure_catalog_hydrated() -> None:
    """앱 재시작 직후에도 ETag 와 마지막 카탈로그 목록을 기억하도록 로컬 캐시를 1회 복원한다."""
    global _catalog_disk_loaded_path
    try:
        cache_path = _catalog_cache_path()
    except Exception:
        return
    with _lock:
        if _catalog_disk_loaded_path == cache_path:
            return
        _catalog_disk_loaded_path = cache_path
        _catalog_repo_cache.clear()
        _catalog_index_cache.update(etag="", generated_at="", items={}, meta={})
        if not cache_path.is_file():
            return
        try:
            raw = json.loads(cache_path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            logger.debug("[Addons] 카탈로그 캐시 읽기 생략: %s", exc)
            return
        if not isinstance(raw, dict) or raw.get("version") != 1:
            return
        raw_repos = raw.get("repos")
        if isinstance(raw_repos, dict):
            for rk, rv in raw_repos.items():
                if not isinstance(rk, str) or not isinstance(rv, dict):
                    continue
                etag = str(rv.get("etag") or "").strip()
                r_items = rv.get("items")
                r_aids = rv.get("aids")
                if isinstance(r_items, dict):
                    _catalog_repo_cache[rk.lower()] = {
                        "etag": etag,
                        "aids": [str(x) for x in r_aids] if isinstance(r_aids, list) else [],
                        "docs_checked": bool(rv.get("docs_checked", False)),
                        "has_multiple_pages": bool(rv.get("has_multiple_pages", False)),
                        "items": dict(r_items),
                    }
        raw_idx = raw.get("index_cache")
        if isinstance(raw_idx, dict):
            idx_items = raw_idx.get("items")
            idx_meta = raw_idx.get("meta")
            if isinstance(idx_items, dict) and isinstance(idx_meta, dict):
                _catalog_index_cache.update(
                    etag=str(raw_idx.get("etag") or "").strip(),
                    generated_at=str(raw_idx.get("generated_at") or "").strip(),
                    items={str(k): dict(v) for k, v in idx_items.items() if isinstance(k, str) and isinstance(v, dict)},
                    meta={str(k): dict(v) for k, v in idx_meta.items() if isinstance(k, str) and isinstance(v, dict)},
                )
        if _catalog["at"] == 0.0 and not _catalog["items"]:
            raw_items = raw.get("items")
            raw_at = raw.get("at")
            if isinstance(raw_items, dict) and raw_items:
                _catalog["items"] = dict(raw_items)
            if isinstance(raw_at, (int, float)) and raw_at > 0:
                _catalog["at"] = float(raw_at)


def _save_catalog_disk_cache() -> None:
    """ETag 와 마지막 카탈로그 스냅샷을 host_config/addon_code/catalog_cache.json 에 원자적으로 저장한다."""
    try:
        cache_path = _catalog_cache_path()
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        with _lock:
            payload = {
                "version": 1,
                "at": float(_catalog.get("at") or 0.0),
                "items": dict(_catalog.get("items") or {}),
                "repos": {k: dict(v) for k, v in _catalog_repo_cache.items()},
                "index_cache": {
                    "etag": str(_catalog_index_cache.get("etag") or ""),
                    "generated_at": str(_catalog_index_cache.get("generated_at") or ""),
                    "items": {k: dict(v) for k, v in (_catalog_index_cache.get("items") or {}).items()},
                    "meta": {k: dict(v) for k, v in (_catalog_index_cache.get("meta") or {}).items()},
                },
            }
        tmp_path = cache_path.with_suffix(".json.tmp")
        tmp_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp_path, cache_path)
    except OSError as exc:
        logger.debug("[Addons] 카탈로그 캐시 저장 생략: %s", exc)


_git_cred: Dict[str, Any] = {"at": 0.0, "token": ""}


def _git_credential_token() -> str:
    """이 PC 에 저장된 git 의 GitHub 로그인(git credential)을 빌린다 — 오너 결정(v0.10.39): 토큰을 따로 만들지 않는다.
    창이 뜨지 않게 막고(GIT_TERMINAL_PROMPT=0 · GCM_INTERACTIVE=never), 값은 메모리에만 잠깐(10분) 둔다."""
    if os.environ.get("PAPERDANA_TESTING") == "1":
        return ""
    with _lock:
        if time.time() - _git_cred["at"] < 600:
            return _git_cred["token"]
    tok = ""
    try:
        import subprocess
        try:
            from backend.routers.system import find_git_executable
            git = find_git_executable() or "git"
        except Exception:
            git = "git"
        env = dict(os.environ, GIT_TERMINAL_PROMPT="0", GCM_INTERACTIVE="never", GIT_ASKPASS="", SSH_ASKPASS="")
        r = subprocess.run([git, "credential", "fill"], input="protocol=https\nhost=github.com\n\n",
                           capture_output=True, text=True, encoding="utf-8", timeout=10, env=env)
        if r.returncode == 0:
            m = re.search(r"^password=(\S+)$", r.stdout, re.M)
            tok = m.group(1) if m and re.match(r"^[A-Za-z0-9_.-]+$", m.group(1)) else ""
    except Exception as e:  # git 이 없거나 로그인이 저장돼 있지 않음
        logger.debug("[Addons] git 로그인을 읽지 못했습니다: %s", e)
    with _lock:
        _git_cred.update(at=time.time(), token=tok)
    return tok


def _token() -> str:
    """GitHub 인증: 설정의 GitHub 토큰, 없으면 git 로그인."""
    from backend.server_config import get_server_setting
    tok = str(get_server_setting("github_token", "") or "").strip()
    if tok and re.match(r"^[A-Za-z0-9_.-]+$", tok):
        return tok
    return _git_credential_token()


def _headers(
    token: str,
    accept: str = "application/vnd.github+json",
    extra: Optional[Dict[str, str]] = None,
) -> Dict[str, str]:
    h = {"User-Agent": "Paperdana-Addons/1.0", "Accept": accept}
    if token:
        h["Authorization"] = f"Bearer {token}"
    if extra:
        h.update(extra)
    return h


def _github_get_with_auth_fallback(
    url: str,
    token: str = "",
    accept: str = "application/vnd.github+json",
    timeout: float = 8.0,
    extra_headers: Optional[Dict[str, str]] = None,
):
    """공개 저장소 조회 시 만료된 과거 Git 자격증명(401)으로 실패하지 않도록 무인증 재시도를 수행한다."""
    import requests
    r = requests.get(url, headers=_headers(token, accept=accept, extra=extra_headers), timeout=timeout)
    if token and r.status_code == 401:
        close_fn = getattr(r, "close", None)
        if callable(close_fn):
            close_fn()
        r = requests.get(url, headers=_headers("", accept=accept, extra=extra_headers), timeout=timeout)
    return r


def _extract_release_notes(body: str) -> str:
    """릴리즈 본문에서 HTML 주석(<!-- changelog -->), sha256, JSON 매니페스트 블록을 제거한 순수 내역을 반환한다."""
    raw = str(body or "").strip()
    m = re.search(r"<!--\s*changelog\s*-->\s*(.*?)\s*<!--\s*/changelog\s*-->", raw, re.S)
    if m:
        return m.group(1).strip()[:20000]
    raw = re.sub(r"\n?sha256:\s*[0-9a-fA-F]{64}.*\Z", "", raw, flags=re.S)
    return raw.strip()[:20000]


def parse_release(rel: Dict[str, Any], expected_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """릴리즈 하나 → 추가 기능 항목.
    1. 공식 릴리즈 포맷: 본문에 'sha256: <hex>' 와 ```json 명세 ``` 가 포함되고 {aid}-{ver}.zip 에셋이 존재
    2. 일반 커뮤니티/외부 저장소 릴리즈: 태그 기반 버전 인식, 에셋 zip 또는 zipball 활용
    """
    if rel.get("draft"):
        return None
    tag_name = str(rel.get("tag_name") or "")
    m = TAG_RE.match(tag_name)
    aid = ""
    ver = ""
    if m:
        if expected_id and m.group(1) != expected_id:
            return None
        aid, ver = m.group(1), m.group(2)
    elif expected_id:
        sm = STANDALONE_TAG_RE.match(tag_name)
        if sm:
            aid, ver = expected_id, sm.group(1)
        else:
            return None
    else:
        return None

    body = str(rel.get("body") or "")
    sha = re.search(r"sha256:\s*([0-9a-f]{64})", body)
    asset = next((a for a in rel.get("assets") or [] if a.get("name") == f"{aid}-{ver}.zip"), None)
    sha_hex = sha.group(1) if sha else ""
    if not sha_hex and isinstance(asset, dict):
        raw_digest = str(asset.get("digest") or "").strip().lower()
        if raw_digest.startswith("sha256:") and re.match(r"^[0-9a-f]{64}$", raw_digest[7:]):
            sha_hex = raw_digest[7:]

    # 공식 릴리즈 포맷
    if sha_hex and asset:
        manifest = None
        mj = re.search(r"```json\s*(\{.*?\})\s*```", body, re.S)
        if mj:
            try:
                manifest = json.loads(mj.group(1))
            except ValueError:
                manifest = None
        return {
            "id": aid,
            "version": ver,
            "tag": rel.get("tag_name"),
            "sha256": sha_hex,
            "asset_api_url": asset.get("url"),
            "browser_download_url": asset.get("browser_download_url") or "",
            "size": int(asset.get("size") or 0),
            "manifest": manifest if isinstance(manifest, dict) and manifest.get("id") == aid else None,
            "notes": _extract_release_notes(body),
            "published_at": rel.get("published_at") or "",
        }

    # 일반 커뮤니티/외부 GitHub 릴리즈 (sha256 없거나 공식 규격 에셋명이 아닌 경우)
    if expected_id:
        # 본문에 명세가 있는데 id가 expected_id와 다르면 다른 애드온 릴리즈이므로 거부
        mj = re.search(r"```json\s*(\{.*?\})\s*```", body, re.S)
        if mj:
            try:
                body_m = json.loads(mj.group(1))
                if isinstance(body_m, dict) and body_m.get("id") and body_m["id"] != expected_id:
                    return None
            except (ValueError, TypeError) as e:
                logger.debug("[Addons] 릴리즈 명세 JSON 파싱 무시: %s", e)

        zip_assets = [a for a in rel.get("assets") or [] if isinstance(a, dict) and str(a.get("name", "")).lower().endswith(".zip")]
        first_zip = zip_assets[0] if zip_assets else None
        download_url = first_zip.get("url") if first_zip else rel.get("zipball_url")
        browser_url = first_zip.get("browser_download_url") if first_zip else ""
        return {
            "id": aid,
            "version": ver,
            "tag": rel.get("tag_name"),
            "sha256": "",
            "asset_api_url": download_url or "",
            "browser_download_url": browser_url,
            "download_type": "github_zipball",
            "size": int(first_zip.get("size") or 0) if first_zip else 0,
            "manifest": None,
            "notes": _extract_release_notes(body),
            "published_at": rel.get("published_at") or "",
        }

    return None


def _vt(v: str) -> tuple:
    return tuple(int(x) for x in re.findall(r"\d+", str(v or "0"))[:3]) or (0,)


def _fetch_github_repo_manifest(repo: str, ref: str, token: str = "") -> Optional[Dict[str, Any]]:
    """미설치 사용자 등록 저장소의 raw addon.json 을 1회 읽어 유효한 매니페스트 딕셔너리를 반환한다."""
    if not REPO_RE.match(str(repo or "")):
        return None
    clean_ref = str(ref or "HEAD").strip() or "HEAD"
    if ".." in clean_ref or "/" in clean_ref or "?" in clean_ref or "#" in clean_ref:
        return None
    m_tag = TAG_RE.match(clean_ref)
    rel_paths = [f"addons/{m_tag.group(1)}/addon.json", "addon.json"] if m_tag else ["addon.json"]
    raw_token = token if is_official_repo(repo) else ""
    for rel_path in rel_paths:
        try:
            raw_url = f"https://raw.githubusercontent.com/{repo}/{clean_ref}/{rel_path}"
            r = _github_get_with_auth_fallback(raw_url, token=raw_token, timeout=4.0)
            if r.status_code != 200 or len(r.content) > 512 * 1024:
                continue
            m = r.json()
            if isinstance(m, dict) and ID_RE.match(str(m.get("id") or "")):
                return m
        except Exception as e:
            logger.debug("[Addons] %s(%s/%s) addon.json 조회 생략: %s", repo, clean_ref, rel_path, e)
    return None


def _fetch_github_repo_doc(repo: str, ref: str, filename: str, aid: str = "", token: str = "") -> str:
    """미설치 저장소의 raw README.md/CHANGELOG.md 를 1회 읽어 정제된 마크다운 텍스트를 반환한다."""
    if not REPO_RE.match(str(repo or "")):
        return ""
    clean_ref = str(ref or "HEAD").strip() or "HEAD"
    if ".." in clean_ref or "/" in clean_ref or "?" in clean_ref or "#" in clean_ref:
        return ""
    m_tag = TAG_RE.match(clean_ref)
    target_aid = aid or (m_tag.group(1) if m_tag else "")
    rel_paths = (
        [f"addons/{target_aid}/{filename}", filename]
        if (target_aid and (m_tag or repo.lower().endswith("-essentials")))
        else [filename]
    )
    raw_token = token if is_official_repo(repo) else ""
    for rel_path in rel_paths:
        try:
            raw_url = f"https://raw.githubusercontent.com/{repo}/{clean_ref}/{rel_path}"
            r = _github_get_with_auth_fallback(raw_url, token=raw_token, timeout=4.0)
            if getattr(r, "status_code", 0) != 200:
                continue
            raw_bytes = getattr(r, "content", None)
            if not isinstance(raw_bytes, (bytes, bytearray)) or not raw_bytes or len(raw_bytes) > 512 * 1024:
                continue
            text = bytes(raw_bytes).decode("utf-8", errors="replace").strip()
            if text:
                return text[:60000]
        except Exception as e:
            logger.debug("[Addons] %s(%s/%s) %s 조회 생략: %s", repo, clean_ref, rel_path, filename, e)
    return ""


def _parse_catalog_index_payload(
    payload: Any,
    base_cat_index: Dict[str, Dict[str, Any]],
) -> Tuple[Dict[str, Dict[str, Any]], Dict[str, Dict[str, Any]]]:
    """중앙 catalog-index.json 페이로드를 검증하고 코어 이중 검증을 거쳐 항목·메타를 구성한다."""
    if not isinstance(payload, dict) or payload.get("schema_version") != 1:
        raise ValueError("유효하지 않은 카탈로그 인덱스 스키마")
    addons_raw = payload.get("addons")
    if not isinstance(addons_raw, dict):
        raise ValueError("카탈로그 인덱스 addons 누락")

    org_prefix = f"{OFFICIAL_GITHUB_ORG.lower()}/"
    items_out: Dict[str, Dict[str, Any]] = {}
    meta_out: Dict[str, Dict[str, Any]] = {}

    for aid, entry in addons_raw.items():
        if not isinstance(aid, str) or not ID_RE.match(aid) or not isinstance(entry, dict):
            continue
        src = str(entry.get("source") or "community").strip().lower()
        if src not in ("official", "partner", "community"):
            src = "community"
        repo = str(entry.get("repo") or "").strip()
        ver = str(entry.get("version") or "").strip()
        tag = str(entry.get("tag") or "").strip()
        download_url = str(entry.get("download_url") or "").strip()
        sha256 = str(entry.get("sha256") or "").strip().lower()
        manifest = entry.get("manifest")

        if not REPO_RE.match(repo) or not ver or not download_url:
            continue
        try:
            _validate_allowed_https_url(download_url)
        except ValueError:
            continue
        if src in ("official", "partner"):
            if not re.match(r"^[0-9a-f]{64}$", sha256):
                continue
            dl_lower = download_url.lower()
            if "/zipball" in dl_lower or not (
                dl_lower.startswith("https://api.github.com/repos/")
                or dl_lower.endswith(".zip")
            ):
                continue
        elif sha256 and not re.match(r"^[0-9a-f]{64}$", sha256):
            continue
        if not isinstance(manifest, dict) or manifest.get("id") != aid:
            continue

        author = str(manifest.get("author") or "").strip()
        verified_author = str(entry.get("verified_author") or "").strip()

        # 코어 이중 검증: 공식(official)은 the-papercompany/* + 공식 제작자 + 로컬 catalog.json 정합성 필수
        if src == "official":
            if not repo.lower().startswith(org_prefix) or author not in OFFICIAL_AUTHORS:
                continue
            local_meta = base_cat_index.get(aid)
            if local_meta and local_meta.get("source") == "official":
                if repo.lower() != str(local_meta.get("repo") or "").strip().lower():
                    continue
        elif src == "partner":
            if repo.lower().startswith(org_prefix):
                continue
            if not verified_author or author != verified_author:
                src = "community"
                verified_author = ""
        else:
            if repo.lower().startswith(org_prefix):
                continue

        min_v = str((base_cat_index.get(aid) or {}).get("min_version") or entry.get("min_version") or "").strip()
        if min_v and _vt(ver) < _vt(min_v):
            continue

        is_api_asset = download_url.lower().startswith("https://api.github.com/")
        notes_txt = _extract_release_notes(str(entry.get("notes") or ""))
        readme_txt = str(entry.get("readme") or "").strip()[:60000]
        changelog_txt = str(entry.get("changelog") or "").strip()[:60000]
        item: Dict[str, Any] = {
            "id": aid,
            "version": ver,
            "tag": tag,
            "sha256": sha256,
            "asset_api_url": download_url if is_api_asset else "",
            "browser_download_url": download_url,
            "size": int(entry.get("size") or 0),
            "manifest": manifest,
            "notes": notes_txt,
            "published_at": str(entry.get("published_at") or ""),
            "source": src,
            "repo": repo,
            "catalog_origin": "official_index",
        }
        if readme_txt:
            item["readme"] = readme_txt
        if changelog_txt:
            item["changelog"] = changelog_txt
        if not sha256:
            item["download_type"] = "github_zipball"
        if verified_author and src == "partner":
            item["verified_author"] = verified_author
        if entry.get("featured") is True:
            item["featured"] = True

        meta: Dict[str, Any] = {
            "source": src,
            "repo": repo,
            "min_version": min_v,
            "catalog_origin": "official_index",
        }
        if verified_author and src == "partner":
            meta["verified_author"] = verified_author
        if entry.get("featured") is True:
            meta["featured"] = True

        items_out[aid] = item
        meta_out[aid] = meta

    return items_out, meta_out


def _fetch_catalog_index(
    base_cat_index: Dict[str, Dict[str, Any]],
) -> Tuple[bool, Dict[str, Dict[str, Any]], Dict[str, Dict[str, Any]]]:
    """중앙 카탈로그 인덱스(catalog-index.json)를 1회 GET(ETag 304 + 상한 읽기)으로 조회한다."""
    import requests

    with _lock:
        cached_etag = str(_catalog_index_cache.get("etag") or "").strip()
        cached_items = {
            k: dict(v) for k, v in (_catalog_index_cache.get("items") or {}).items()
            if isinstance(v, dict)
        }
        cached_meta = {
            k: dict(v) for k, v in (_catalog_index_cache.get("meta") or {}).items()
            if isinstance(v, dict)
        }

    extra_hdrs = {"If-None-Match": cached_etag} if (cached_etag and cached_items) else None
    try:
        # SEC-13: raw.githubusercontent.com 공개 인덱스 조회 시 토큰·리다이렉트를 허용하지 않는다.
        r = requests.get(
            CATALOG_INDEX_URL,
            headers=_headers("", accept="application/json", extra=extra_hdrs),
            timeout=8.0,
            stream=True,
            allow_redirects=False,
        )
    except Exception as exc:
        logger.info("[Addons] 중앙 카탈로그 인덱스 조회 실패 (개별 저장소 폴백): %s", exc)
        return False, {}, {}

    resp_headers = getattr(r, "headers", None)
    resp_etag = str(
        (resp_headers.get("ETag") or resp_headers.get("etag") or "")
        if isinstance(resp_headers, Mapping)
        else ""
    ).strip()

    if r.status_code == 304 and cached_items:
        close_fn = getattr(r, "close", None)
        if callable(close_fn):
            close_fn()
        if resp_etag:
            with _lock:
                _catalog_index_cache["etag"] = resp_etag
        return True, cached_items, cached_meta

    if r.status_code != 200:
        close_fn = getattr(r, "close", None)
        if callable(close_fn):
            close_fn()
        logger.info("[Addons] 중앙 카탈로그 인덱스 HTTP %s (개별 저장소 폴백)", r.status_code)
        return False, {}, {}

    try:
        raw_bytes = _read_response_bounded(r, MAX_CATALOG_INDEX_BYTES)
        if raw_bytes:
            payload = json.loads(raw_bytes.decode("utf-8"))
        else:
            json_fn = getattr(r, "json", None)
            if not callable(json_fn):
                raise ValueError("빈 인덱스 응답")
            payload = json_fn()
        items_out, meta_out = _parse_catalog_index_payload(payload, base_cat_index)
        generated_at = str(payload.get("generated_at") or "").strip()
        with _lock:
            _catalog_index_cache.update(
                etag=resp_etag,
                generated_at=generated_at,
                items={k: dict(v) for k, v in items_out.items()},
                meta={k: dict(v) for k, v in meta_out.items()},
            )
        return True, items_out, meta_out
    except Exception as exc:
        logger.info("[Addons] 중앙 카탈로그 인덱스 파싱 실패 (개별 저장소 폴백): %s", exc)
        return False, {}, {}


def _cache_item_icons(item: Dict[str, Any], token: str = "") -> None:
    """카탈로그 항목의 아이콘(단일 또는 light/dark)을 안전하게 캐시한다."""
    repo = str(item.get("repo") or "").strip()
    aid = str(item.get("id") or "").strip()
    if not aid or not repo:
        return
    m = item.get("manifest") or {}
    icon_val = m.get("icon")
    icon_ref = str(item.get("tag") or "HEAD")
    if isinstance(icon_val, str):
        cache_addon_icon(aid, repo, icon_ref, icon_val, token)
    elif isinstance(icon_val, dict):
        for v_key in ("light", "dark"):
            v_icon = icon_val.get(v_key)
            if isinstance(v_icon, str):
                cache_addon_icon(aid, repo, icon_ref, v_icon, token)


def refresh_catalog(force: bool = False) -> Dict[str, Any]:
    """중앙 카탈로그 인덱스(1회 GET + ETag 304)를 우선 조회하고, 장애 시 개별 GitHub Releases 로 자동 폴백한다."""
    _ensure_catalog_hydrated()
    with _lock:
        if not force and time.time() - _catalog["at"] < CATALOG_TTL:
            return _catalog
    token = _token()

    official_repo = REPO
    try:
        from backend.server_config import get_update_repo
        official_repo = get_update_repo()
    except Exception:
        official_repo = REPO

    base_cat_index = dict(load_catalog_index())
    is_custom_update_repo = official_repo.lower() not in OFFICIAL_REPO_ALIASES

    index_ok = False
    idx_items: Dict[str, Dict[str, Any]] = {}
    if not is_custom_update_repo:
        index_ok, idx_items, _idx_meta = _fetch_catalog_index(base_cat_index)

    reserved_ids = set(base_cat_index.keys()) | set(idx_items.keys()) | bundled_addon_ids()
    if index_ok:
        cat_index: Dict[str, Dict[str, Any]] = {
            aid: dict(meta) for aid, meta in base_cat_index.items() if aid not in idx_items
        }
    else:
        cat_index = dict(base_cat_index)
        if not cat_index:
            cat_index = {aid: {"source": "official", "repo": official_repo, "min_version": ""}
                         for aid in bundled_addon_ids()}
        elif official_repo != REPO:
            cat_index = {
                aid: ({**meta, "repo": official_repo}
                      if meta.get("source") == "official" and meta.get("repo") in (REPO, "the-papercompany/PdAddon-essentials")
                      else meta)
                for aid, meta in cat_index.items()
            }

    # GitHub에서 직접 설치한 애드온 및 사용자 등록 저장소(custom_addon_repos)도 카탈로그 조회 대상에 포함
    custom_repos_set: Set[str] = set()
    custom_repos_lower: Set[str] = set()
    installed_repo_addons: Dict[str, List[str]] = {}
    try:
        from backend.server_config import load_server_config
        cfg = load_server_config()
        saved_addons = cfg.get("addons") or {}
        for aid, st in saved_addons.items():
            if isinstance(st, dict) and st.get("installed") and aid not in idx_items and aid not in cat_index and aid not in reserved_ids:
                gh_repo = str(st.get("github_repo") or "").strip()
                if gh_repo and "/" in gh_repo:
                    cat_index[aid] = {"source": "community", "repo": gh_repo, "min_version": ""}
                    installed_repo_addons.setdefault(gh_repo.lower(), []).append(aid)
        for cr in (cfg.get("custom_addon_repos") or []):
            if isinstance(cr, dict) and cr.get("repo"):
                r_str = str(cr["repo"]).strip()
                if "/" in r_str:
                    custom_repos_set.add(r_str)
                    custom_repos_lower.add(r_str.lower())
    except Exception as e:
        logger.warning("[Addons] 추가 저장소 목록을 카탈로그에 반영하지 못했습니다: %s", e)

    by_repo: Dict[str, List[str]] = {}
    by_repo_keys: Dict[str, str] = {}
    for aid, meta in cat_index.items():
        r_name = meta["repo"]
        r_key = r_name.lower()
        canonical = by_repo_keys.setdefault(r_key, r_name)
        by_repo.setdefault(canonical, []).append(aid)

    # 특정 애드온 ID가 지정되지 않은 사용자 등록 저장소는 빈 리스트로 릴리즈 전수 파싱 대상에 포함
    for r_str in custom_repos_set:
        if r_str.lower() not in by_repo_keys:
            by_repo_keys[r_str.lower()] = r_str
            by_repo[r_str] = []

    items: Dict[str, Dict[str, Any]] = {}
    all_failed = True
    if index_ok:
        for k, v in idx_items.items():
            it_copy = dict(v)
            _cache_item_icons(it_copy, token)
            items[k] = it_copy
        all_failed = False
    repo_errors: List[Dict[str, Any]] = []

    try:
        for repo, aids in by_repo.items():
            last_status = 0
            repo_key = repo.lower()
            sorted_aids = sorted(aids)
            with _lock:
                cached_entry = _catalog_repo_cache.get(repo_key)
                if isinstance(cached_entry, dict):
                    cached_entry = dict(cached_entry)
                else:
                    cached_entry = None
            cached_etag = ""
            if (
                cached_entry
                and isinstance(cached_entry.get("items"), dict)
                and cached_entry.get("aids") == sorted_aids
                and bool(cached_entry.get("docs_checked"))
                and not bool(cached_entry.get("has_multiple_pages"))
            ):
                cached_etag = str(cached_entry.get("etag") or "").strip()

            try:
                page = 1
                repo_items: Dict[str, Dict[str, Any]] = {}
                unresolved = set(aids)
                standalone_checked = False
                standalone_aid = ""
                standalone_manifest: Optional[Dict[str, Any]] = None
                page1_etag = cached_etag
                not_modified = False
                while page <= 2 and (unresolved or not aids):
                    url = f"https://api.github.com/repos/{repo}/releases?per_page=100&page={page}"
                    extra_hdrs = {"If-None-Match": cached_etag} if (page == 1 and cached_etag) else None
                    r = _github_get_with_auth_fallback(url, token=token, timeout=8.0, extra_headers=extra_hdrs)
                    resp_headers = getattr(r, "headers", None)
                    resp_etag = str(
                        (resp_headers.get("ETag") or resp_headers.get("etag") or "")
                        if isinstance(resp_headers, Mapping)
                        else ""
                    ).strip()
                    if page == 1 and r.status_code == 304 and cached_entry and isinstance(cached_entry.get("items"), dict):
                        repo_items = {
                            k: dict(v) for k, v in cached_entry["items"].items()
                            if isinstance(v, dict)
                        }
                        if resp_etag:
                            page1_etag = resp_etag
                        not_modified = True
                        break
                    if r.status_code != 200:
                        last_status = r.status_code
                        raise RuntimeError(f"HTTP {r.status_code}")
                    if page == 1:
                        page1_etag = resp_etag
                    releases = r.json() or []
                    if not isinstance(releases, list):
                        break
                    for rel in releases:
                        if not isinstance(rel, dict):
                            continue
                        if repo in (REPO, official_repo) or len(aids) > 1:
                            it = parse_release(rel)
                            if not it:
                                m_tag = TAG_RE.match(str(rel.get("tag_name") or ""))
                                if m_tag and m_tag.group(1) in aids:
                                    it = parse_release(rel, expected_id=m_tag.group(1))
                            if it and it["id"] in aids:
                                aid = it["id"]
                                min_v = cat_index.get(aid, {}).get("min_version") or ""
                                if min_v and _vt(it["version"]) < _vt(min_v):
                                    continue
                                if aid not in repo_items or _vt(it["version"]) > _vt(repo_items[aid]["version"]):
                                    it["source"] = cat_index.get(aid, {}).get("source", "official")
                                    it["repo"] = repo
                                    repo_items[aid] = it
                        elif len(aids) == 1:
                            single_aid = aids[0]
                            it = parse_release(rel, expected_id=single_aid)
                            if it:
                                min_v = cat_index.get(single_aid, {}).get("min_version") or ""
                                if min_v and _vt(it["version"]) < _vt(min_v):
                                    continue
                                if single_aid not in repo_items or _vt(it["version"]) > _vt(repo_items[single_aid]["version"]):
                                    it["source"] = cat_index.get(single_aid, {}).get("source", "community")
                                    it["repo"] = repo
                                    repo_items[single_aid] = it
                        else:
                            # 사용자 등록 저장소(미설치 상태 포함):
                            # 1) 공식 멀티애드온 태그(addon-<id>-v<ver>) 파싱
                            it = parse_release(rel)
                            if it:
                                aid = it["id"]
                                if aid in reserved_ids or aid in cat_index:
                                    continue
                                if not it.get("manifest"):
                                    it["manifest"] = _fetch_github_repo_manifest(repo, str(it.get("tag") or ""), token)
                                if aid not in repo_items or _vt(it["version"]) > _vt(repo_items[aid]["version"]):
                                    it["source"] = "community"
                                    it["repo"] = repo
                                    repo_items[aid] = it
                                continue

                            # 2) 단독 애드온 저장소(v0.x.y 등)는 첫 릴리즈에서 addon.json 1회 조회 후 매칭
                            tag_name = str(rel.get("tag_name") or "")
                            if not standalone_checked and STANDALONE_TAG_RE.match(tag_name):
                                standalone_checked = True
                                cand_m = _fetch_github_repo_manifest(repo, tag_name, token)
                                if not cand_m:
                                    cand_m = _fetch_github_repo_manifest(repo, "HEAD", token)
                                if cand_m:
                                    cand_aid = str(cand_m.get("id") or "")
                                    if cand_aid and cand_aid not in reserved_ids and cand_aid not in cat_index:
                                        standalone_aid = cand_aid
                                        standalone_manifest = cand_m
                            if standalone_aid:
                                it = parse_release(rel, expected_id=standalone_aid)
                                if it:
                                    if not it.get("manifest"):
                                        it["manifest"] = standalone_manifest
                                    if standalone_aid not in repo_items or _vt(it["version"]) > _vt(repo_items[standalone_aid]["version"]):
                                        it["source"] = "community"
                                        it["repo"] = repo
                                        repo_items[standalone_aid] = it

                    if aids:
                        unresolved = set(aids) - set(repo_items)
                    elif standalone_aid and standalone_aid in repo_items:
                        break
                    if len(releases) < 100:
                        break
                    page += 1

                # 릴리즈가 아예 없는 사용자 등록 저장소도 기본 브랜치(HEAD) addon.json 이 있으면 둘러보기에 노출
                if not not_modified and not aids and not repo_items:
                    head_m = _fetch_github_repo_manifest(repo, "HEAD", token)
                    if head_m:
                        head_aid = str(head_m.get("id") or "")
                        if head_aid and head_aid not in reserved_ids and head_aid not in cat_index:
                            repo_items[head_aid] = {
                                "id": head_aid,
                                "version": str(head_m.get("version") or "0.0.0"),
                                "tag": "",
                                "sha256": "",
                                "asset_api_url": f"https://api.github.com/repos/{repo}/zipball",
                                "browser_download_url": "",
                                "download_type": "github_zipball",
                                "size": 0,
                                "manifest": head_m,
                                "notes": "",
                                "published_at": "",
                                "source": "community",
                                "repo": repo,
                            }

                if not not_modified:
                    # 단독 카탈로그 레포 릴리즈 본문에 JSON 명세 블록이 없으면 해당 태그의 addon.json을 1회 조회해 보완
                    for it in repo_items.values():
                        ref = str(it.get("tag") or "HEAD")
                        aid_item = str(it.get("id") or "")
                        if not it.get("manifest"):
                            fetched_m = _fetch_github_repo_manifest(repo, ref, token)
                            if fetched_m:
                                it["manifest"] = fetched_m
                        if not it.get("readme"):
                            fetched_readme = _fetch_github_repo_doc(repo, ref, "README.md", aid=aid_item, token=token)
                            if fetched_readme:
                                it["readme"] = fetched_readme
                        if not it.get("changelog"):
                            fetched_cl = _fetch_github_repo_doc(repo, ref, "CHANGELOG.md", aid=aid_item, token=token)
                            if fetched_cl:
                                it["changelog"] = fetched_cl
                    for it in repo_items.values():
                        _cache_item_icons(dict(it, repo=repo), token)

                with _lock:
                    _catalog_repo_cache[repo_key] = {
                        "etag": page1_etag,
                        "aids": sorted_aids,
                        "docs_checked": True,
                        "has_multiple_pages": (page > 1),
                        "items": {k: dict(v) for k, v in repo_items.items()},
                    }

                for k, v in repo_items.items():
                    if k in reserved_ids and k not in aids:
                        continue
                    if k not in items:
                        items[k] = v
                all_failed = False
            except Exception as re_err:
                logger.info("[Addons] %s 릴리즈 목록을 읽지 못했습니다: %s", repo, re_err)
                err_sources: List[str] = []
                if is_custom_update_repo and repo_key == official_repo.lower():
                    err_sources.append("update_repo")
                if repo_key in custom_repos_lower:
                    err_sources.append("custom_repo")
                err_addon_ids = list(installed_repo_addons.get(repo_key, []))
                if err_addon_ids:
                    err_sources.append("installed_addon")
                is_official_entry = is_official_repo(repo)
                if not err_sources and is_official_entry:
                    err_sources.append("official")
                repo_errors.append({
                    "repo": repo,
                    "status": last_status,
                    "kind": "http" if last_status else "network",
                    "is_official": is_official_entry,
                    "sources": err_sources,
                    "addon_ids": err_addon_ids,
                })

        active_repo_keys = {r.lower() for r in by_repo}
        with _lock:
            for stale_k in list(_catalog_repo_cache.keys()):
                if stale_k not in active_repo_keys:
                    _catalog_repo_cache.pop(stale_k, None)
            if all_failed and by_repo:
                err = "http" if any(e.get("status") for e in repo_errors) else "network"
                prev_items = _catalog.get("items") or {}
                next_items = items if items else (dict(prev_items) if prev_items else items)
                retry_at = time.time() - max(0, CATALOG_TTL - 60)
                _catalog.update(at=retry_at, items=next_items, error=err, repo_errors=repo_errors)
            else:
                _catalog.update(at=time.time(), items=items, error="", repo_errors=repo_errors)
        if not all_failed or not by_repo or index_ok:
            _save_catalog_disk_cache()
    except Exception as e:
        logger.info("[Addons] 릴리즈 목록을 읽지 못했습니다: %s", e)
        with _lock:
            _catalog.update(at=time.time(), error="network", repo_errors=[])
    return _catalog


_bg = {"running": False}


def refresh_catalog_async() -> None:
    """오래됐으면 뒤에서 다시 읽는다(목록 요청이 기다리지 않게). 시험 중에는 하지 않는다."""
    if os.environ.get("PAPERDANA_TESTING") == "1":
        return
    _ensure_catalog_hydrated()
    with _lock:
        if _bg["running"] or time.time() - _catalog["at"] < CATALOG_TTL:
            return
        _bg["running"] = True

    def run() -> None:
        try:
            refresh_catalog(force=True)
        finally:
            _bg["running"] = False

    threading.Thread(target=run, name="PaperdanaAddonCatalog", daemon=True).start()


def catalog_item(addon_id: str) -> Optional[Dict[str, Any]]:
    _ensure_catalog_hydrated()
    return (_catalog.get("items") or {}).get(addon_id)


def catalog_error() -> str:
    _ensure_catalog_hydrated()
    return str(_catalog.get("error") or "")


def catalog_repo_errors() -> List[Dict[str, Any]]:
    _ensure_catalog_hydrated()
    raw = _catalog.get("repo_errors")
    return list(raw) if isinstance(raw, list) else []


def download(item: Dict[str, Any], progress_cb: Optional[Any] = None) -> bytes:
    token = _token()
    src = str(item.get("source") or "").strip().lower()
    if src in ("official", "partner") and (
        item.get("download_type") == "github_zipball" or not re.match(r"^[0-9a-f]{64}$", str(item.get("sha256") or "").strip().lower())
    ):
        raise ValueError("공식/파트너 애드온은 SHA-256 무결성 검증 없이 다운로드할 수 없습니다.")

    # GitHub zipball 또는 외부 GitHub 릴리즈인 경우
    if item.get("download_type") == "github_zipball" or not item.get("sha256"):
        repo = item.get("repo")
        tag = item.get("tag")
        if repo:
            target = f"https://github.com/{repo}/releases/tag/{tag}" if tag else f"https://github.com/{repo}"
            return download_from_github(target, progress_cb=progress_cb)
        if item.get("asset_api_url"):
            r = _safe_github_download(
                item["asset_api_url"],
                token=token,
                accept="application/octet-stream" if token else "*/*",
                timeout=60,
                stream=True,
            )
            if r.status_code == 200:
                return _read_response_bounded(r, MAX_ZIP_BYTES, progress_cb=progress_cb, total_hint=int(item.get("size") or 0))
            close_fn = getattr(r, "close", None)
            if callable(close_fn):
                close_fn()
        raise ValueError("GitHub 애드온의 다운로드 위치를 확인할 수 없습니다.")

    if item.get("size") and item["size"] > MAX_ZIP_BYTES:
        raise ValueError("애드온 파일이 너무 큽니다.")

    asset_api_url = str(item.get("asset_api_url") or "").strip()
    browser_url = str(item.get("browser_download_url") or "").strip()
    if not asset_api_url and not browser_url:
        raise ValueError("애드온 다운로드 주소를 확인할 수 없습니다.")

    if token and asset_api_url and asset_api_url.lower().startswith("https://api.github.com/"):
        r = _safe_github_download(
            asset_api_url,
            token=token,
            accept="application/octet-stream",
            timeout=60,
            enforce_allowlist=True,
            stream=True,
        )
        # 만료된 토큰(401) 등으로 실패한 경우 공개 browser_download_url 또는 무인증 API 폴백
        if r.status_code in (401, 403, 404):
            close_fn = getattr(r, "close", None)
            if callable(close_fn):
                close_fn()
            fallback_url = browser_url or asset_api_url
            fallback_accept = "*/*" if browser_url else "application/octet-stream"
            r = _safe_github_download(
                fallback_url,
                token="",
                accept=fallback_accept,
                timeout=60,
                enforce_allowlist=True,
                stream=True,
            )
    else:
        target_url = browser_url or asset_api_url
        target_accept = "*/*" if browser_url else "application/octet-stream"
        r = _safe_github_download(
            target_url,
            token="",
            accept=target_accept,
            timeout=60,
            enforce_allowlist=True,
            stream=True,
        )
    if r.status_code != 200:
        close_fn = getattr(r, "close", None)
        if callable(close_fn):
            close_fn()
        raise ValueError(f"애드온 파일을 내려받지 못했습니다 (HTTP {r.status_code}).")
    data = _read_response_bounded(r, MAX_ZIP_BYTES, progress_cb=progress_cb, total_hint=int(item.get("size") or 0))
    if hashlib.sha256(data).hexdigest() != item["sha256"]:
        raise ValueError("내려받은 파일의 확인값(sha256)이 맞지 않습니다. 다시 시도해 주세요.")
    return data


def parse_github_input(target: str) -> Dict[str, Any]:
    """GitHub URL 또는 owner/repo 입력을 정규화하고 파싱한다."""
    raw = str(target or "").strip()
    if not raw:
        raise ValueError("GitHub 저장소 주소 또는 owner/repo를 입력해 주세요.")
    if raw.lower().startswith("http://"):
        raise ValueError("보안을 위해 HTTPS GitHub 주소만 허용됩니다.")

    clean = raw.rstrip("/")
    if clean.endswith(".git"):
        clean = clean[:-4]

    # 직접적인 .zip 다운로드 링크인 경우 (releases/download/... 또는 archive/...)
    if clean.startswith("https://") and urlsplit(clean).path.lower().endswith(".zip"):
        _validate_allowed_https_url(clean)
        return {"type": "direct_zip", "url": clean}

    # github.com URL 형식 (예: https://github.com/owner/repo 또는 https://github.com/owner/repo/releases/tag/v1.0.0)
    m = re.match(r"^(?:https://)?(?:www\.)?github\.com/([^/]+)/([^/]+)(?:/(.*))?$", clean, re.IGNORECASE)
    if m:
        owner = m.group(1)
        repo = m.group(2)
        rest = (m.group(3) or "").strip()
    else:
        # 단축 형태: owner/repo
        parts = clean.split("/")
        if len(parts) == 2 and parts[0] and parts[1]:
            owner = parts[0]
            repo = parts[1]
            rest = ""
        else:
            raise ValueError(f"올바른 GitHub 주소 또는 owner/repo 형식이 아닙니다: {target}")

    if not re.match(r"^[A-Za-z0-9_.-]+$", owner) or not re.match(r"^[A-Za-z0-9_.-]+$", repo):
        raise ValueError(f"저장소 이름이 올바르지 않습니다: {owner}/{repo}")

    tag = None
    if rest:
        m_tag = re.match(r"^releases/tag/([^/]+)$", rest, re.IGNORECASE)
        if m_tag:
            cand_tag = m_tag.group(1).strip()
            if not re.match(r"^[A-Za-z0-9._+-]+$", cand_tag) or ".." in cand_tag:
                raise ValueError(f"릴리즈 태그 형식이 올바르지 않습니다: {cand_tag}")
            tag = cand_tag
        elif rest.lower() in ("releases", "releases/latest"):
            tag = None
        elif rest.startswith("tree/"):
            branch = rest[5:].strip()
            if (
                not branch
                or branch.startswith("/")
                or branch.endswith("/")
                or ".." in branch.split("/")
                or not _BRANCH_RE.match(branch)
            ):
                raise ValueError(f"올바르지 않은 브랜치 이름입니다: {branch}")
            return {
                "type": "direct_zip",
                "url": f"https://github.com/{owner}/{repo}/archive/refs/heads/{branch}.zip",
                "owner": owner,
                "repo": repo,
            }

    return {"type": "repo", "owner": owner, "repo": repo, "tag": tag}


def download_from_github(target: str, progress_cb: Optional[Any] = None) -> bytes:
    """GitHub 저장소 또는 릴리즈에서 애드온 ZIP 바이너리를 내려받는다."""
    import requests

    parsed = parse_github_input(target)
    token = _token()

    # 1. 직접 ZIP 링크
    if parsed["type"] == "direct_zip":
        url = parsed["url"]
        try:
            r = _safe_github_download(url, token=token, timeout=60, stream=True)
            if r.status_code != 200:
                close_fn = getattr(r, "close", None)
                if callable(close_fn):
                    close_fn()
                raise ValueError(f"파일을 내려받지 못했습니다 (HTTP {r.status_code}): {url}")
            data = _read_response_bounded(r, MAX_ZIP_BYTES, progress_cb=progress_cb)
        except requests.RequestException as e:
            raise ValueError(f"다운로드 중 네트워크 오류가 발생했습니다: {e}")
        return data

    owner = parsed["owner"]
    repo = parsed["repo"]
    tag = parsed.get("tag")

    download_url = None
    down_accept = "application/vnd.github+json"
    asset_size_hint = 0

    # 2. Releases API 조회
    api_url = (
        f"https://api.github.com/repos/{owner}/{repo}/releases/tags/{tag}"
        if tag
        else f"https://api.github.com/repos/{owner}/{repo}/releases/latest"
    )

    try:
        r = _github_get_with_auth_fallback(api_url, token=token, timeout=15.0)
        if r.status_code == 200:
            rel = r.json()
            if isinstance(rel, dict):
                assets = rel.get("assets") or []
                zip_assets = [a for a in assets if isinstance(a, dict) and str(a.get("name", "")).lower().endswith(".zip")]
                if zip_assets:
                    asset_size_hint = int(zip_assets[0].get("size") or 0)
                    if token and zip_assets[0].get("url"):
                        download_url = zip_assets[0].get("url")
                        down_accept = "application/octet-stream"
                    else:
                        download_url = zip_assets[0].get("browser_download_url") or zip_assets[0].get("url")
                        down_accept = "*/*"
                elif rel.get("zipball_url"):
                    download_url = rel.get("zipball_url")
                    down_accept = "application/vnd.github+json"
    except Exception:
        pass

    # 3. 릴리즈가 없거나 조회가 안 되면 기본 브랜치 소스 zipball 시도
    if not download_url:
        download_url = f"https://api.github.com/repos/{owner}/{repo}/zipball"
        down_accept = "application/vnd.github+json"

    try:
        r_down = _safe_github_download(download_url, token=token, accept=down_accept, timeout=60, stream=True)
        if r_down.status_code == 200:
            data = _read_response_bounded(r_down, MAX_ZIP_BYTES, progress_cb=progress_cb, total_hint=asset_size_hint)
        else:
            close_fn = getattr(r_down, "close", None)
            if callable(close_fn):
                close_fn()
            r_main = _safe_github_download(f"https://github.com/{owner}/{repo}/archive/refs/heads/main.zip", token=token, timeout=60, stream=True)
            if r_main.status_code == 200:
                data = _read_response_bounded(r_main, MAX_ZIP_BYTES, progress_cb=progress_cb)
            else:
                close_main = getattr(r_main, "close", None)
                if callable(close_main):
                    close_main()
                r_master = _safe_github_download(f"https://github.com/{owner}/{repo}/archive/refs/heads/master.zip", token=token, timeout=60, stream=True)
                if r_master.status_code == 200:
                    data = _read_response_bounded(r_master, MAX_ZIP_BYTES, progress_cb=progress_cb)
                else:
                    close_master = getattr(r_master, "close", None)
                    if callable(close_master):
                        close_master()
                    raise ValueError(f"GitHub 저장소({owner}/{repo})에서 파일을 내려받지 못했습니다 (HTTP {r_down.status_code}). 비공개 저장소이거나 존재하지 않는 주소일 수 있습니다.")
    except requests.RequestException as e:
        raise ValueError(f"다운로드 중 네트워크 오류가 발생했습니다: {e}")

    return data

