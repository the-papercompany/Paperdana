"""
Paperdana 추가 기능 등록부 — 규격 v1 (v0.10.35) · 따로 내려받기 (v0.10.39). 설계: docs/plan/261109-addon_spec_v1.md

- 폴더 하나가 추가 기능 하나: addon.json (명세) · README.md · CHANGELOG.md · hooks.py · router.py · static/main.js · static/style.css
  본체는 파일 이름으로 찾는다(명세에 적지 않음).
- 실행하는 것은 이 PC 의 **설치 복사본**(store.py: host_config/addon_code/<id>/current). 앱 폴더의 backend/addons/<id>/ 는
  '앱에 들어 있는 버전'일 뿐이다 — 그래서 앱과 따로 추가 기능만 바꾸거나 옛 버전으로 둘 수 있다(오너 결정, v0.10.39).
  개발 모드(PAPERDANA_ADDON_DEV=1)는 앱 폴더를 바로 쓴다.
- 새 버전을 얻는 곳: 앱에 들어 있는 것 · GitHub Releases(store.refresh_catalog). 업데이트는 **알려 주고 직접 누른다**.
  바로 전 버전 하나를 보관해 되돌릴 수 있다. 서버 코드(router.py)가 이미 붙어 있으면 바꾼 뒤 '다시 시작'이 필요하다.
- 설치 상태: host_config/server_config.json "addons" {"<id>": {installed, enabled, installed_version}}
- 설정: 같은 파일 "addon_settings" {"<id>": {"<key>": "값"}} — 이름이 secret_ 으로 시작하면 화면에 가린 값만.
- 호환: 명세 api_version 이 본체 통로(SDK) 버전 범위 안이어야 한다(규격 §12).
- 상태: hooks.status() → {"state": ready|needs_setup|error, "message": 20자 이내}. 색·앞말은 본체가 정한다(규격 §6.2).
- 추가 기능 API 는 require_addon(id) 로 막는다(SDK 라우터가 자동으로): 설치·켜짐이 아니면 404.
"""

import hashlib
import importlib
import logging
import os
import re
import shutil
import sys
import tempfile
import threading
import time
import types
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException

from backend.addons import store
from backend.addons.sdk import SECRET_PREFIX, SUPPORTED_API_VERSIONS, Sdk
from backend.config import is_dev_workspace

logger = logging.getLogger("paperdana.addons.registry")

ADDONS_DIR = Path(__file__).resolve().parent
_ID_RE = re.compile(r"^[a-z][a-z0-9_]{1,31}$")
_KEY_RE = re.compile(r"^[a-z][a-z0-9_]{0,63}$")
_STATIC_RE = re.compile(r"^(?:[A-Za-z0-9_][A-Za-z0-9_-]{0,63}/)*[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}\.(js|css|svg|png|webp|jpg|jpeg|wasm)$")
_IMAGE_RE = re.compile(r"^(?:[A-Za-z0-9_][A-Za-z0-9_-]{0,63}/)*[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}\.(svg|png|webp|jpg|jpeg)$")
_LUCIDE_RE = re.compile(r"^[a-z0-9-]{1,40}$")
_ENTRY_KINDS = ("right_rail", "context_menu", "overlay", "workspace_page")
_OVERLAY_SCOPES = ("library", "reader", "detail", "collection", "addon_page")
_DEFAULT_OVERLAY_SCOPES = ("library", "reader")
_STATES = ("ready", "needs_setup", "error")

# 고정 카테고리 allowlist (외부 자유 태그 불허, 애드온당 최대 2개 선택)
ADDON_CATEGORIES: Tuple[Tuple[str, str], ...] = (
    ("reading", "열람"),
    ("editing", "편집"),
    ("citation", "인용"),
    ("language", "언어"),
    ("organize", "정리"),
    ("analysis", "분석"),
    ("integration", "연동"),
    ("ai", "AI"),
    ("utility", "편의"),
    ("decor", "꾸미기"),
)
ADDON_CATEGORY_KEYS = frozenset(k for k, _ in ADDON_CATEGORIES)
MAX_ADDON_CATEGORIES = 2


def normalize_categories(raw: Any) -> List[str]:
    """addon.json 'categories'를 고정 allowlist 기준 중복 제거 후 최대 2개로 정규화한다."""
    if not isinstance(raw, (list, tuple)):
        return []
    out: List[str] = []
    seen = set()
    for item in raw:
        if not isinstance(item, str):
            continue
        key = item.strip().lower()
        if key in ADDON_CATEGORY_KEYS and key not in seen:
            seen.add(key)
            out.append(key)
            if len(out) >= MAX_ADDON_CATEGORIES:
                break
    return out


def category_definitions() -> List[Dict[str, str]]:
    return [{"id": k, "label": lbl} for k, lbl in ADDON_CATEGORIES]
_bundled: Optional[Dict[str, Dict[str, Any]]] = None
_app: Any = None
_mounted: Dict[str, str] = {}          # 지금 프로세스에 붙은 라우터: id → 그때의 버전
_pending_restart: Dict[str, str] = {}   # 서버 코드를 바꿨는데 아직 다시 시작하지 않음: id → 바꾼 버전

# ── 애드온 개발자 인증 티어 규격 (Developer Verification Tiers) ─────────────────
# 1. first_party: 본체(backend/addons/)에 내장되어 함께 배포되는 공식 애드온 (페이퍼컴퍼니)
# 2. second_party: 코어팀의 심사/감사를 통과한 공식 파트너 개발팀
# 3. third_party: 외부에서 ZIP/GitHub으로 배포되는 일반 독립 개발자
VERIFIED_PARTNERS: Dict[str, Dict[str, str]] = {
    # 향후 공식 파트너 등록 시 추가 (규격 예시: "danas_day": {"author": "다나의 하루 개발팀", "repo": "the-papercompany/danas_day"})
}


def _official_catalog_repo(aid: str) -> str:
    """catalog.json 또는 공식 카탈로그 인덱스에 source=='official'로 등록된 공식 조직(the-papercompany/*) 저장소를 반환한다."""
    org_prefix = f"{store.OFFICIAL_GITHUB_ORG.lower()}/"
    cat_meta = store.load_catalog_index().get(aid) or {}
    if str(cat_meta.get("source") or "").strip().lower() == "official":
        repo = str(cat_meta.get("repo") or "").strip()
        if repo.lower().startswith(org_prefix):
            return repo
    remote_meta = store.remote_catalog_meta(aid)
    if (
        remote_meta.get("catalog_origin") == "official_index"
        and str(remote_meta.get("source") or "").strip().lower() == "official"
    ):
        repo = str(remote_meta.get("repo") or "").strip()
        if repo.lower().startswith(org_prefix):
            return repo
    return ""


def _reserved_addon_repo(aid: str) -> Optional[str]:
    """내장/공식 카탈로그/검증 파트너로 예약된 애드온 ID이면 기대 저장소(owner/repo)를, 아니면 None을 반환한다."""
    if aid in bundled_manifests():
        return store.REPO
    if aid in VERIFIED_PARTNERS:
        return str(VERIFIED_PARTNERS[aid].get("repo") or "").strip()
    cat_meta = store.load_catalog_index().get(aid)
    if cat_meta:
        return str(cat_meta.get("repo") or "").strip()
    remote_meta = store.remote_catalog_meta(aid)
    if remote_meta.get("catalog_origin") == "official_index" and remote_meta.get("source") in ("official", "partner"):
        return str(remote_meta.get("repo") or "").strip()
    return None


def _reserved_catalog_repos() -> set:
    """공식 및 카탈로그/파트너로 이미 예약된 GitHub 저장소(소문자 owner/repo) 집합."""
    repos = set(store.OFFICIAL_REPO_ALIASES)
    for meta in store.load_catalog_index().values():
        if isinstance(meta, dict) and meta.get("repo"):
            repos.add(str(meta["repo"]).strip().lower())
    for meta in store.remote_catalog_meta().values():
        if isinstance(meta, dict) and meta.get("source") in ("official", "partner") and meta.get("repo"):
            repos.add(str(meta["repo"]).strip().lower())
    for meta in VERIFIED_PARTNERS.values():
        if isinstance(meta, dict) and meta.get("repo"):
            repos.add(str(meta["repo"]).strip().lower())
    return repos


def _catalog_indexed_repos() -> set:
    """공식·파트너·커뮤니티를 포함해 중앙/로컬 카탈로그에 이미 등재된 GitHub 저장소(소문자 owner/repo) 집합."""
    repos = _reserved_catalog_repos()
    for meta in store.remote_catalog_meta().values():
        if isinstance(meta, dict) and meta.get("repo"):
            repos.add(str(meta["repo"]).strip().lower())
    return repos


def _version_tuple(v: str) -> Tuple[int, ...]:
    parts = []
    for p in str(v or "0").split("."):
        m = re.match(r"\d+", p)
        parts.append(int(m.group(0)) if m else 0)
    return tuple(parts)


def _text(v: Any, limit: int = 4000) -> str:
    return str(v)[:limit] if isinstance(v, (str, int, float)) else ""


def _valid(m: Optional[Dict[str, Any]], aid: str) -> bool:
    return isinstance(m, dict) and str(m.get("id") or "") == aid and bool(_ID_RE.match(aid))


# ── 명세: 앱에 들어 있는 것 · 설치 복사본 · 릴리즈 ────────────────────────────────
def bundled_manifests(force: bool = False) -> Dict[str, Dict[str, Any]]:
    global _bundled
    # 한 번 읽어 둔다 (v0.10.42 되살림 — 5484c76 에서 빠져 매번 폴더를 훑었다). 폴더를 다시 읽는 것은
    # 추가 기능 화면 [새로고침](refresh-catalog → load_manifests(force=True))과 다시 시작.
    if _bundled is not None and not force:
        return _bundled
    found: Dict[str, Dict[str, Any]] = {}
    for mf in sorted(ADDONS_DIR.glob("*/addon.json")):
        data = store.read_manifest(mf.parent)
        aid = mf.parent.name
        if not _valid(data, aid):
            logger.warning("[Addons] 명세 id 가 폴더 이름과 다르거나 형식이 틀립니다: %s", mf)
            continue
        data.setdefault("version", "0.0.0")
        found[aid] = data
    _bundled = found
    return found


def _installed_manifest(aid: str) -> Optional[Dict[str, Any]]:
    if store.dev_mode() and aid in bundled_manifests():
        return None
    m = store.read_manifest(store.current_dir(aid))
    return m if _valid(m, aid) else None


def load_manifests(force: bool = False) -> Dict[str, Dict[str, Any]]:
    """알려진 추가 기능 전부: 설치 복사본 > 앱에 들어 있는 것 > 릴리즈 명세 순으로 '지금의 명세'를 고른다."""
    store._ensure_catalog_hydrated()
    bundled = bundled_manifests(force)
    out: Dict[str, Dict[str, Any]] = {}
    ids = list(bundled) + [i for i in store.installed_ids() if i not in bundled]
    ids += [i for i in (store._catalog.get("items") or {}) if i not in ids]
    for aid in ids:
        m = _installed_manifest(aid) if get_state(aid)["installed"] else None
        m = m or bundled.get(aid)
        if not m:
            it = store.catalog_item(aid)
            m = it.get("manifest") if it else None
        if _valid(m, aid):
            m = dict(m)
            m.setdefault("version", "0.0.0")
            out[aid] = m
    return out


def get_manifest(addon_id: str) -> Dict[str, Any]:
    m = load_manifests().get(addon_id)
    if not m:
        raise KeyError(addon_id)
    return m


def _code_dir(aid: str) -> Optional[Path]:
    """실행·화면 파일·문서를 읽을 폴더: 개발 모드면 앱 폴더, 설치돼 있으면 복사본, 아니면 앱 폴더(둘러보기용)."""
    if (not store.dev_mode() or aid not in bundled_manifests()) and get_state(aid)["installed"] and (store.current_dir(aid) / "addon.json").is_file():
        return store.current_dir(aid)
    b = store.bundle_dir(aid)
    return b if (b / "addon.json").is_file() else None


def _pkg(aid: str) -> Optional[str]:
    """파이썬 모듈 이름. 앱 폴더면 backend.addons.<id>, 복사본이면 paperdana_addon_<id> (그 폴더를 가리키는 꾸러미)."""
    d = _code_dir(aid)
    if d is None:
        return None
    if d == store.bundle_dir(aid):
        return f"backend.addons.{aid}"
    name = f"paperdana_addon_{aid}"
    mod = sys.modules.get(name)
    if mod is None or list(getattr(mod, "__path__", [])) != [str(d)]:
        _purge(aid)
        mod = types.ModuleType(name)
        mod.__path__ = [str(d)]  # type: ignore[attr-defined]
        mod.__package__ = name
        sys.modules[name] = mod
    return name


def _purge(aid: str) -> None:
    """복사본을 바꾼 뒤 옛 모듈을 버린다(다음 import 때 새 코드). 이미 붙은 라우터는 다시 시작 전까지 옛 코드로 돈다."""
    name = f"paperdana_addon_{aid}"
    for k in [k for k in sys.modules if k == name or k.startswith(name + ".")]:
        sys.modules.pop(k, None)
    importlib.invalidate_caches()


def _import(aid: str, sub: str) -> Any:
    pkg = _pkg(aid)
    if not pkg:
        raise ImportError(aid)
    return importlib.import_module(f"{pkg}.{sub}")


# ── 설치 상태 ────────────────────────────────────────────────────────────────
def _all_states() -> Dict[str, Dict[str, Any]]:
    from backend.server_config import get_server_setting
    raw = get_server_setting("addons", {}) or {}
    return raw if isinstance(raw, dict) else {}


def _save_states(states: Dict[str, Dict[str, Any]]) -> None:
    from backend.server_config import save_server_config
    save_server_config({"addons": states})


def get_state(addon_id: str) -> Dict[str, Any]:
    st = _all_states().get(addon_id) or {}
    return {
        "installed": bool(st.get("installed", False)),
        "enabled": bool(st.get("enabled", False)),
        "installed_version": str(st.get("installed_version") or ""),
        "installed_at": str(st.get("installed_at") or ""),   # v0.10.41: 설치된 기능 '설치순' 정렬 (그 전 설치는 비어 있음)
        "install_source": str(st.get("install_source") or ""),
        "github_repo": str(st.get("github_repo") or ""),
    }


def _now() -> str:
    import datetime
    return datetime.datetime.now().isoformat(timespec="seconds")


def _set_state(aid: str, **kw: Any) -> None:
    from backend.server_config import update_server_config

    def _mutate(cfg: Dict[str, Any]) -> Dict[str, Any]:
        states = dict(cfg.get("addons") or {})
        cur = dict(states.get(aid) or {})
        cur.update(kw)
        cur.pop("updated_from", None)   # v0.10.34 자동 업데이트 알림용 — 더 쓰지 않는다
        states[aid] = cur
        return {"addons": states}

    update_server_config(_mutate)


def compat(m: Dict[str, Any]) -> Tuple[bool, str]:
    """명세 api_version 이 본체 통로 범위 안인지. 아니면 (False, 사유)."""
    try:
        v = int(m.get("api_version") or 0)
    except (TypeError, ValueError):
        v = 0
    if v > max(SUPPORTED_API_VERSIONS):
        return False, "앱 업데이트가 필요합니다"
    if v not in SUPPORTED_API_VERSIONS:
        return False, "애드온 업데이트가 필요합니다"
    return True, ""


def is_active(addon_id: str) -> bool:
    m = load_manifests().get(addon_id)
    if not m:
        return False
    st = get_state(addon_id)
    return st["installed"] and st["enabled"] and compat(m)[0]


def require_addon(addon_id: str) -> None:
    """설치·켜짐이 아니면 없는 기능처럼 404. (SDK 라우터가 모든 애드온 라우트에 자동으로 붙인다)"""
    if not is_active(addon_id):
        raise HTTPException(status_code=404, detail="이 애드온은 설치되어 있지 않거나 꺼져 있습니다.")


# ── 생명 주기 훅 (hooks.py, 선택) ────────────────────────────────────────────
def _hooks(addon_id: str) -> Any:
    d = _code_dir(addon_id)
    if d is None or not (d / "hooks.py").exists():
        return None
    try:
        return _import(addon_id, "hooks")
    except Exception as e:  # 훅이 깨져도 본체 동작은 계속
        logger.error("[Addons] %s hooks.py 를 불러오지 못했습니다: %s", addon_id, e)
        return None


def _call_hook(addon_id: str, name: str, *args: Any) -> Any:
    mod = _hooks(addon_id)
    fn = getattr(mod, name, None) if mod else None
    if not callable(fn):
        return None
    try:
        return fn(Sdk(addon_id), *args)
    except Exception as e:
        logger.error("[Addons] %s.%s 실패: %s", addon_id, name, e)
        return None


def _status(addon_id: str) -> Dict[str, str]:
    mod = _hooks(addon_id)
    if not callable(getattr(mod, "status", None)):
        return {"state": "ready", "message": ""}
    raw = _call_hook(addon_id, "status")
    if not isinstance(raw, dict):
        return {"state": "error", "message": "상태를 알 수 없음"}
    state = raw.get("state") if raw.get("state") in _STATES else "error"
    msg = re.sub(r"\s+", " ", _text(raw.get("message"), 200)).strip()[:20]
    return {"state": state, "message": msg}


def _sync_installed(aid: str, st: Dict[str, Any]) -> Dict[str, Any]:
    """설치 기록을 실제 복사본에 맞추고, 구 내장 공식 애드온의 github_repo를 최신 공식 저장소로 자동 마이그레이션한다."""
    if not st["installed"]:
        return st
    if store.dev_mode() and aid in bundled_manifests():
        v = (bundled_manifests().get(aid) or {}).get("version", st["installed_version"])
    else:
        m = store.read_manifest(store.current_dir(aid))
        if not m and aid in bundled_manifests():
            try:
                m = store.install_from_bundle(aid, keep_previous=False)
                logger.info("[Addons] %s 설치 복사본을 만들었습니다 (앱에 들어 있던 %s)", aid, m.get("version"))
            except Exception as e:
                logger.error("[Addons] %s 복사본을 만들지 못했습니다: %s", aid, e)
        v = (m or {}).get("version", st["installed_version"])

    updates: Dict[str, Any] = {}
    if v and v != st["installed_version"]:
        updates["installed_version"] = v

    local_cat_meta = store.load_catalog_index().get(aid) or {}
    if str(local_cat_meta.get("source") or "").strip().lower() == "official":
        target_repo = str(local_cat_meta.get("repo") or "").strip()
        inst_src = str(st.get("install_source") or "").strip().lower()
        cur_repo = str(st.get("github_repo") or "").strip()
        if (
            target_repo
            and target_repo.lower().startswith(f"{store.OFFICIAL_GITHUB_ORG.lower()}/")
            and inst_src in ("", "bundle", "catalog")
            and cur_repo.lower() != target_repo.lower()
        ):
            updates["github_repo"] = target_repo

    if updates:
        _set_state(aid, **updates)
        st = dict(st, **updates)
    return st


# ── 새 버전 고르기 ────────────────────────────────────────────────────────────
def _candidates(aid: str) -> List[Dict[str, Any]]:
    """설치할 수 있는 버전들: [{'source': 'bundle'|'release', 'version', 'manifest', 'notes'}] — 새것부터."""
    out: List[Dict[str, Any]] = []
    b = bundled_manifests().get(aid)
    if b:
        out.append({"source": "bundle", "version": str(b.get("version")), "manifest": b, "notes": ""})
    it = store.catalog_item(aid)
    if it:
        m = it.get("manifest")
        if not m and aid in load_manifests():
            # GitHub 직접 설치 애드온 등 manifest가 없는 외부 릴리즈의 경우 기존 설치된 manifest 기반으로 가상 manifest 구성
            base_m = dict(load_manifests()[aid])
            base_m["version"] = it["version"]
            m = base_m
        if m:
            out.append({"source": "release", "version": it["version"], "manifest": m, "notes": it.get("notes", ""), "item": it})
    out.sort(key=lambda c: (_version_tuple(c["version"]), c["source"] == "bundle"), reverse=True)
    return out


def _best(aid: str) -> Optional[Dict[str, Any]]:
    return next((c for c in _candidates(aid) if compat(c["manifest"])[0]), None)


_ADDON_STATIC_REV_CACHE_LOCK = threading.Lock()
_ADDON_STATIC_REV_CACHE_MAX = 512
_ADDON_STATIC_REV_CACHE: Dict[str, tuple] = {}


def _addon_static_hash(addon_id: str, name: str) -> str:
    """애드온 정적 파일 내용 SHA-256 앞 8자리((mtime_ns, size) 캐시).
    파일이 존재하지 않거나 읽을 수 없으면 빈 문자열 반환."""
    try:
        folder = _code_dir(addon_id)
        target = None
        if folder is not None:
            base = (folder / "static").resolve()
            cand = (base / name).resolve()
            if cand.is_relative_to(base) and cand != base and cand.is_file():
                target = cand
        if target is None and _IMAGE_RE.match(name or ""):
            target = store.cached_static_file(addon_id, name)
        if target is None:
            return ""
        st = target.stat()
        key = str(target)
        with _ADDON_STATIC_REV_CACHE_LOCK:
            cached = _ADDON_STATIC_REV_CACHE.get(key)
        if cached and cached[0] == st.st_mtime_ns and cached[1] == st.st_size:
            return cached[2]
        digest = hashlib.sha256(target.read_bytes()).hexdigest()[:8]
        with _ADDON_STATIC_REV_CACHE_LOCK:
            if len(_ADDON_STATIC_REV_CACHE) >= _ADDON_STATIC_REV_CACHE_MAX:
                _ADDON_STATIC_REV_CACHE.clear()
            _ADDON_STATIC_REV_CACHE[key] = (st.st_mtime_ns, st.st_size, digest)
        return digest
    except OSError:
        return ""


# ── 명세 → 화면용 ────────────────────────────────────────────────────────────
def _static_url(addon_id: str, name: str, version: str) -> str:
    rev = _addon_static_hash(addon_id, name)
    if rev:
        return f"/static/addons/{addon_id}/{name}?v={version}&h={rev}"
    return f"/static/addons/{addon_id}/{name}?v={version}"


def icon_spec(addon_id: str, raw: Any, version: str, fallback: str = "blocks") -> Dict[str, str]:
    """아이콘 (규격 §10.3):
    "icon.svg" → 한 색, 글자색으로 칠함(mask) · "icon.png" → 그대로
    {"light": "...", "dark": "..."} → 테마에 맞는 그림(한쪽만 있으면 두 테마 모두) · "scan-text" → Lucide 이름"""
    if isinstance(raw, dict):
        light = _text(raw.get("light"), 80)
        dark = _text(raw.get("dark"), 80)
        light = light if _IMAGE_RE.match(light) else ""
        dark = dark if _IMAGE_RE.match(dark) else ""
        if light or dark:
            return {"type": "image", "light": _static_url(addon_id, light or dark, version),
                    "dark": _static_url(addon_id, dark or light, version)}
        return {"type": "lucide", "name": fallback}
    s = _text(raw, 80)
    if _IMAGE_RE.match(s):
        url = _static_url(addon_id, s, version)
        return {"type": "mask", "url": url} if s.endswith(".svg") else {"type": "image", "light": url, "dark": url}
    return {"type": "lucide", "name": s if _LUCIDE_RE.match(s) else fallback}


def _entries(addon_id: str, m: Dict[str, Any]) -> Dict[str, Dict[str, Any]]:
    raw = m.get("entries") if isinstance(m.get("entries"), dict) else {}
    out: Dict[str, Dict[str, Any]] = {}
    for kind in _ENTRY_KINDS:
        e = raw.get(kind)
        if isinstance(e, dict):
            entry_info: Dict[str, Any] = {
                "icon": icon_spec(addon_id, e.get("icon", m.get("icon")), str(m.get("version") or "0.0.0")),
                "label": _text(e.get("label") or m.get("name"), 80),
            }
            if "tooltip" in e:
                entry_info["tooltip"] = _text(e["tooltip"], 120)
            if "default_position" in e:
                pos = str(e["default_position"]).strip().lower()
                if pos in ("bottom-right", "bottom-left", "top-right", "top-left"):
                    entry_info["default_position"] = pos
            if "allow_toggle" in e:
                entry_info["allow_toggle"] = bool(e["allow_toggle"])
            if "multi_select" in e:
                entry_info["multi_select"] = bool(e["multi_select"])
            if kind == "overlay":
                raw_scopes = e.get("scopes")
                scopes: List[str] = []
                if isinstance(raw_scopes, str):
                    if raw_scopes.strip().lower() in ("*", "all"):
                        scopes = list(_OVERLAY_SCOPES)
                    elif raw_scopes.strip().lower() in _OVERLAY_SCOPES:
                        scopes = [raw_scopes.strip().lower()]
                elif isinstance(raw_scopes, (list, tuple)):
                    for item in raw_scopes:
                        s = str(item or "").strip().lower()
                        if s in ("*", "all"):
                            scopes = list(_OVERLAY_SCOPES)
                            break
                        if s in _OVERLAY_SCOPES and s not in scopes:
                            scopes.append(s)
                entry_info["scopes"] = scopes if scopes else list(_DEFAULT_OVERLAY_SCOPES)
            if kind == "workspace_page":
                layout = str(e.get("layout") or "document").strip().lower()
                entry_info["layout"] = layout if layout in ("document", "canvas") else "document"
                entry_info["singleton"] = bool(e.get("singleton", True))
                lmode = str(e.get("launch_mode") or "inspector_expand").strip().lower()
                entry_info["launch_mode"] = lmode if lmode in ("tab", "inspector_expand") else "inspector_expand"
                default_toolbar = True
                entry_info["toolbar"] = bool(e.get("toolbar", default_toolbar))
                tmode = str(e.get("toolbar_mode") or "overlay").strip().lower()
                entry_info["toolbar_mode"] = tmode if tmode in ("overlay", "docked") else "overlay"
            out[kind] = entry_info
    return out


def _read_doc(folder: Optional[Path], name: str) -> str:
    if folder is None:
        return ""
    p = folder / name
    try:
        return p.read_text(encoding="utf-8")[:60000] if p.is_file() else ""
    except OSError:
        return ""


def _last_updated(changelog: str) -> str:
    """CHANGELOG 맨 위 날짜 파싱: '## 0.0.3 — 2026-11-10', '## 0.1.0 (2026-11-12)', '## [0.1.0] - 2026-11-12' 등 수용"""
    m = re.search(r"^##\s*\[?v?[\d.]+\]?\s*[\s—\-–(]*(\d{4}-\d{2}-\d{2})", changelog, re.M)
    return m.group(1) if m else ""


def _folder_size(folder: Optional[Path]) -> int:
    """애드온 폴더 전체 물리적 사용 용량 (바이트) 계산."""
    if not folder or not folder.is_dir():
        return 0
    total = 0
    try:
        for p in folder.rglob("*"):
            try:
                if p.is_file():
                    total += p.stat().st_size
            except OSError as ex:
                logger.debug("애드온 파일 크기 조회 실패 %s: %s", p, ex)
    except Exception as ex:
        logger.debug("애드온 폴더 순회 실패 %s: %s", folder, ex)
    return total


def describe(addon_id: str) -> Dict[str, Any]:
    st = _sync_installed(addon_id, get_state(addon_id))
    m = get_manifest(addon_id)
    ok, why = compat(m)
    active = st["installed"] and st["enabled"] and ok
    v = m["version"]
    folder = _code_dir(addon_id)
    static = folder / "static" if folder else None
    changelog = _read_doc(folder, "CHANGELOG.md")
    best = _best(addon_id)
    latest = best["version"] if best else ""
    dev = store.dev_mode()
    # 번들된 애드온이 아니거나(외부 설치), 외부에서 내려받아 설치한 복사본이면 dev_mode여도 업데이트 허용
    is_external = addon_id not in bundled_manifests()
    update = bool(st["installed"] and (not dev or is_external) and latest and _version_tuple(latest) > _version_tuple(st["installed_version"]))
    cat_meta = store.load_catalog_index().get(addon_id, {})
    remote_meta = store.remote_catalog_meta(addon_id)
    it = store.catalog_item(addon_id)
    if update and best:
        # 바뀐 내역은 새 버전의 것을 보여 준다(앱에 들어 있는 새 버전이면 그 CHANGELOG, 릴리즈면 릴리즈 본문)
        changelog = _read_doc(store.bundle_dir(addon_id), "CHANGELOG.md") if best["source"] == "bundle" else (best.get("notes") or changelog)
    elif not folder:
        # 미설치 상태: 카탈로그 전체 CHANGELOG.md 우선, 없으면 정제된 릴리즈 본문
        changelog = (
            (str(it.get("changelog") or "") if it else "")
            or (str(best.get("notes") or "") if best else "")
            or (str(it.get("notes") or "") if it else "")
        )
    source = cat_meta.get("source") or remote_meta.get("source") or ("official" if addon_id in bundled_manifests() else "community")
    raw_repo = m.get("repository") or (
        f"https://github.com/{cat_meta['repo']}" if cat_meta.get("repo")
        else (
            f"https://github.com/{remote_meta['repo']}" if remote_meta.get("repo")
            else (f"https://github.com/{it['repo']}" if it and it.get("repo") else "")
        )
    )
    repo = _text(raw_repo, 500)
    last_up = _last_updated(changelog)
    if not last_up and it and it.get("published_at"):
        last_up = str(it["published_at"])[:10]

    # 개발자 인증 티어 판정 준비
    official_authors = ("페이퍼컴퍼니", "PaperCompany")
    author_clean = _text(m.get("author"), 60)
    is_bundled = addon_id in bundled_manifests()
    bundled_author = _text((bundled_manifests().get(addon_id) or {}).get("author"), 60) if is_bundled else ""
    official_cat_repo = _official_catalog_repo(addon_id)

    # 설치 출처 결정: 명시적 install_source 가 있으면 우선, 없으면 번들/마이그레이션된 공식 카탈로그는 bundle / 외부는 zip 기본
    raw_source = str(st.get("install_source") or "").strip().lower()
    st_repo = str(st.get("github_repo") or "").strip()
    if raw_source:
        resolved_source = raw_source
    elif st["installed"]:
        if is_bundled or (official_cat_repo and st_repo.lower() == official_cat_repo.lower()):
            resolved_source = "bundle"
        else:
            resolved_source = "zip"
    else:
        resolved_source = ""

    # 개발자 인증 티어 판정 (물리적 번들 · 공식 카탈로그 · 검증 파트너 레지스트리/인덱스 + 실제 설치 출처·저장소 교차 검증)
    if is_bundled and (author_clean in official_authors or bundled_author in official_authors):
        verified_bundled_install = (
            (resolved_source in ("bundle", "catalog") and (not st_repo or store.is_official_repo(st_repo)))
            or (resolved_source == "github" and bool(st_repo) and store.is_official_repo(st_repo))
        )
        if not st["installed"] or verified_bundled_install:
            tier = "first_party"
            if bundled_author in official_authors and author_clean not in official_authors:
                author_clean = bundled_author
        else:
            tier = "third_party"
    elif official_cat_repo and author_clean in official_authors:
        if st["installed"]:
            verified_official = (
                resolved_source in ("bundle", "catalog", "github")
                and st_repo.lower() == official_cat_repo.lower()
            )
        else:
            verified_official = (not it) or (str(it.get("repo") or "").strip().lower() == official_cat_repo.lower())
        tier = "first_party" if verified_official else "third_party"
    elif addon_id in VERIFIED_PARTNERS and author_clean == VERIFIED_PARTNERS[addon_id].get("author"):
        partner_repo = str(VERIFIED_PARTNERS[addon_id].get("repo") or "").strip().lower()
        if st["installed"]:
            verified_partner_install = (
                resolved_source in ("catalog", "github", "bundle")
                and bool(partner_repo)
                and st_repo.lower() == partner_repo
            )
        else:
            verified_partner_install = bool(partner_repo) and cat_meta.get("repo", "").lower() == partner_repo
        tier = "second_party" if verified_partner_install else "third_party"
    elif remote_meta.get("catalog_origin") == "official_index" and remote_meta.get("source") == "partner":
        partner_author = str(remote_meta.get("verified_author") or "").strip()
        partner_repo = str(remote_meta.get("repo") or "").strip().lower()
        if (
            partner_author
            and partner_repo
            and not partner_repo.startswith(f"{store.OFFICIAL_GITHUB_ORG.lower()}/")
            and author_clean == partner_author
        ):
            if st["installed"]:
                verified_partner_install = (
                    resolved_source in ("catalog", "github", "bundle")
                    and st_repo.lower() == partner_repo
                )
            else:
                verified_partner_install = bool(
                    it and it.get("catalog_origin") == "official_index"
                    and str(it.get("repo") or "").strip().lower() == partner_repo
                )
            tier = "second_party" if verified_partner_install else "third_party"
        else:
            tier = "third_party"
    else:
        tier = "third_party"

    # 구 버전 설치본의 addon.json 에 이전 저장소 URL(예: the-papercompany/Paperdana)이 남아 있어도
    # 검증된 1st-party 공식 애드온은 현재 공식 카탈로그 저장소 URL로 일관되게 표시한다.
    if tier == "first_party" and official_cat_repo:
        repo = f"https://github.com/{official_cat_repo}"

    # 용량 자동 산출: 로컬 코드가 있으면 설치/번들 폴더 크기, 카탈로그 둘러보기 상태면 다운로드 ZIP 크기
    size_bytes = _folder_size(folder)
    if size_bytes == 0 and it and it.get("size"):
        try:
            size_bytes = int(it["size"])
        except (ValueError, TypeError) as ex:
            logger.debug("카탈로그 에셋 크기 파싱 실패 %s: %s", addon_id, ex)

    # 등록된 저장소 추적 여부 (카탈로그 인덱스에 있거나 사용자 등록 저장소에 포함되어 업데이트 추적 중인지)
    tracked_repo = ""
    st_repo = str(st.get("github_repo") or "").strip()
    if st_repo:
        tracked_repo = st_repo
    elif cat_meta.get("repo"):
        tracked_repo = cat_meta["repo"]
    elif it and it.get("repo"):
        tracked_repo = str(it["repo"]).strip()
    elif repo and "github.com" in repo:
        try:
            parsed = store.parse_github_input(repo)
            if parsed.get("owner") and parsed.get("repo"):
                tracked_repo = f"{parsed['owner']}/{parsed['repo']}"
        except Exception as ex:
            logger.debug("저장소 파싱 생략: %s", ex)

    # 사용자 등록 저장소 목록에 실질적으로 등록되어 있거나 공식 번들/카탈로그 저장소인지
    is_repo_registered = False
    is_custom_repo_registered = False
    in_catalog = False
    if tracked_repo:
        try:
            from backend.server_config import load_server_config
            cfg_repos = {str(r.get("repo", "")).lower() for r in (load_server_config().get("custom_addon_repos") or []) if isinstance(r, dict)}
            in_official_index = (
                remote_meta.get("catalog_origin") == "official_index"
                and tracked_repo.lower() == str(remote_meta.get("repo") or "").strip().lower()
            )
            in_local_catalog = bool(
                cat_meta.get("repo")
                and tracked_repo.lower() == str(cat_meta.get("repo") or "").strip().lower()
            )
            in_catalog = bool(in_official_index or in_local_catalog)
            if tracked_repo.lower() in cfg_repos and not in_catalog and tracked_repo.lower() not in _catalog_indexed_repos():
                is_custom_repo_registered = True
            if tracked_repo.lower() in cfg_repos or store.is_official_repo(tracked_repo) or in_catalog:
                is_repo_registered = True
        except Exception as ex:
            logger.debug("등록 저장소 여부 조회 실패: %s", ex)

    cats = normalize_categories(m.get("categories"))
    if not cats and isinstance(cat_meta, dict) and cat_meta.get("categories"):
        cats = normalize_categories(cat_meta.get("categories"))

    readme = _read_doc(folder, "README.md")
    if not readme:
        readme = (
            (str(it.get("readme") or "") if it else "")
            or _text(m.get("description"), 200)
        )

    return {
        "id": addon_id,
        "name": _text(m.get("name"), 40) or addon_id,
        "version": v,
        "description": _text(m.get("description"), 200),
        "categories": cats,
        "icon": icon_spec(addon_id, m.get("icon"), v),
        "author": author_clean,
        "tier": tier,
        "account_bridge": bool(
            tier == "first_party"
            or (
                addon_id in ("dana",)
                and (os.environ.get("PAPERDANA_TESTING") == "1" or is_dev_workspace())
            )
        ),
        "license": _text(m.get("license"), 60),
        "source": source,
        "repository": repo if re.match(r"^https?://", repo, re.IGNORECASE) else "",
        "github_repo": tracked_repo,
        "in_catalog": in_catalog,
        "featured": bool(remote_meta.get("featured") is True or cat_meta.get("featured") is True),
        "repo_registered": is_repo_registered,
        "custom_repo_registered": is_custom_repo_registered,
        "api_version": m.get("api_version"),
        "compatible": ok,
        "compat_reason": why,
        "entries": _entries(addon_id, m),
        "has_settings": bool(m.get("has_settings")),
        "readme": readme,
        "changelog": changelog,
        "last_updated": last_up,
        "size_bytes": size_bytes,
        "scripts": [_static_url(addon_id, "main.js", v)] if static and (static / "main.js").is_file() else [],
        "styles": [_static_url(addon_id, "style.css", v)] if static and (static / "style.css").is_file() else [],
        # v0.10.39 따로 내려받기
        "bundled_version": str((bundled_manifests().get(addon_id) or {}).get("version") or ""),
        "release_version": it["version"] if it else "",
        "latest_version": latest,
        "update_available": update,
        "previous_version": "" if (dev and not is_external) else store.previous_version(addon_id),
        "pending_restart": addon_id in _pending_restart,
        "dev_mode": bool(dev and not is_external),
        "downloadable": bool(not folder and it),   # 앱에 들어 있지 않고 릴리즈에만 있는 것
        "sideloaded": bool(
            st["installed"] and tier not in ("first_party", "second_party") and (
                resolved_source in ("zip", "github")
                or (
                    addon_id not in bundled_manifests()
                    and addon_id not in store.load_catalog_index()
                    and not remote_meta
                )
            )
        ),
        "install_source": resolved_source,
        "installed": st["installed"],
        "enabled": st["enabled"],
        "installed_version": st["installed_version"],
        "installed_at": st["installed_at"],
        "active": active,
        "status": _status(addon_id) if active else {"state": "", "message": ""},
    }


def list_addons() -> List[Dict[str, Any]]:
    items = [describe(aid) for aid in load_manifests()]
    # 정렬: 1순위 최신 업데이트 날짜(내림차순), 2순위 이름(가나다순 — 오름차순).
    # 두 번 정렬한다(파이썬 정렬은 안정적): 한 번에 reverse=True 로 하면 이름까지 거꾸로(ㅎ→ㄱ) 된다.
    items.sort(key=lambda a: a.get("name") or "")
    items.sort(key=lambda a: a.get("last_updated") or "", reverse=True)
    return items


def catalog_info() -> Dict[str, Any]:
    """둘러보기 화면용: 릴리즈 목록 조회 상태와 저장소별 오류 목록을 반환한다."""
    return {
        "error": store.catalog_error(),
        "checked": bool(store._catalog.get("at")),
        "repo_errors": store.catalog_repo_errors(),
    }


# ── 설치 진행률 (대형 애드온 ZIP/GitHub 설치·업데이트 표시) ──────────────────
_PROGRESS_TASK_RE = re.compile(r"^[A-Za-z0-9_-]{4,64}$")
_install_progress_lock = threading.Lock()
_install_progress: Dict[str, Dict[str, Any]] = {}


def _valid_progress_task_id(task_id: Optional[str]) -> str:
    raw = str(task_id or "").strip()
    return raw if _PROGRESS_TASK_RE.match(raw) else ""


def set_install_progress(
    task_id: Optional[str],
    stage: str,
    *,
    bytes_done: int = 0,
    bytes_total: int = 0,
    label: str = "",
) -> None:
    tid = _valid_progress_task_id(task_id)
    if not tid:
        return
    now = time.monotonic()
    pct: Optional[int] = None
    if stage == "done":
        pct = 100
    elif bytes_total > 0:
        pct = max(0, min(99, int((bytes_done / bytes_total) * 100)))
    with _install_progress_lock:
        if len(_install_progress) > 64:
            stale = [k for k, v in _install_progress.items() if now - float(v.get("ts") or 0) > 300.0]
            for k in stale:
                _install_progress.pop(k, None)
        _install_progress[tid] = {
            "stage": stage,
            "bytes_done": max(0, int(bytes_done)),
            "bytes_total": max(0, int(bytes_total)),
            "percent": pct,
            "label": str(label or "")[:160],
            "ts": now,
        }


def get_install_progress(task_id: str) -> Dict[str, Any]:
    tid = _valid_progress_task_id(task_id)
    if not tid:
        return {"stage": "idle", "bytes_done": 0, "bytes_total": 0, "percent": None, "label": ""}
    with _install_progress_lock:
        rec = dict(_install_progress.get(tid) or {})
    if not rec:
        return {"stage": "idle", "bytes_done": 0, "bytes_total": 0, "percent": None, "label": ""}
    rec.pop("ts", None)
    return rec


def library_data_summary(addon_id: str) -> Dict[str, Any]:
    """현재 서재 내 <서재>/addons/<id>/ 폴더의 존재 여부·파일 수·총 바이트를 반환한다."""
    if not _ID_RE.match(str(addon_id or "")):
        return {"exists": False, "file_count": 0, "total_bytes": 0, "dir": None}
    lib_dir = Sdk(addon_id).library_dir(create=False)
    if not lib_dir.is_dir():
        return {"exists": False, "file_count": 0, "total_bytes": 0, "dir": None}
    base = lib_dir.resolve()
    file_count = 0
    total_bytes = 0
    try:
        for p in base.rglob("*"):
            try:
                if p.is_symlink() or not p.is_file():
                    continue
                if not p.resolve().is_relative_to(base):
                    continue
                file_count += 1
                total_bytes += int(p.stat().st_size)
            except OSError:
                continue
    except Exception as ex:
        logger.debug("서재 애드온 데이터 크기 조회 실패 %s: %s", addon_id, ex)
    return {
        "exists": True,
        "file_count": file_count,
        "total_bytes": total_bytes,
        "dir": lib_dir,
    }


def create_library_data_backup_zip(addon_id: str) -> Path:
    """<서재>/addons/<id>/ 폴더를 임시 ZIP 아카이브로 묶어 경로를 반환한다."""
    summary = library_data_summary(addon_id)
    lib_dir: Optional[Path] = summary.get("dir")
    if not lib_dir or not summary.get("file_count"):
        raise FileNotFoundError("백업할 애드온 서재 데이터가 없습니다.")
    base = lib_dir.resolve()
    with tempfile.NamedTemporaryFile(prefix=f"pd_addon_data_{addon_id}_", suffix=".zip", delete=False) as tf:
        tmp_zip = Path(tf.name)
    try:
        with zipfile.ZipFile(tmp_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            for p in sorted(base.rglob("*")):
                try:
                    if p.is_symlink() or not p.is_file():
                        continue
                    resolved = p.resolve()
                    if not resolved.is_relative_to(base):
                        continue
                    arc = f"{addon_id}/{resolved.relative_to(base).as_posix()}"
                    zf.write(resolved, arcname=arc)
                except OSError:
                    continue
    except Exception:
        tmp_zip.unlink(missing_ok=True)
        raise
    return tmp_zip


# ── 설치 · 업데이트 · 되돌리기 · 켜기/끄기 · 삭제 ─────────────────────────────────
def _put_code(aid: str, cand: Dict[str, Any], keep_previous: bool, task_id: Optional[str] = None) -> Dict[str, Any]:
    if cand["source"] == "bundle":
        set_install_progress(task_id, "extracting")
        return store.install_from_bundle(aid, keep_previous=keep_previous)
    set_install_progress(task_id, "downloading", bytes_done=0, bytes_total=int((cand.get("item") or {}).get("size") or 0))
    data = store.download(
        cand["item"],
        progress_cb=lambda done, total: set_install_progress(task_id, "downloading", bytes_done=done, bytes_total=total),
    )
    set_install_progress(task_id, "extracting", bytes_done=len(data), bytes_total=len(data))
    return store.install_from_zip(aid, data, cand["version"], keep_previous=keep_previous)


def _after_code_change(aid: str) -> None:
    """복사본을 바꾼 뒤: 옛 모듈 버리기, 서버 코드가 이미 붙어 있으면 다시 시작 필요, 처음이면 지금 붙이기."""
    _purge(aid)
    load_manifests(force=True)
    d = _code_dir(aid)
    if d is None or not (d / "router.py").is_file():
        return
    ver = str((store.read_manifest(d) or {}).get("version") or "")
    if aid in _mounted:
        if _mounted[aid] != ver:
            _pending_restart[aid] = ver
        else:
            _pending_restart.pop(aid, None)
    else:
        _mount_one(aid)


def install(addon_id: str, task_id: Optional[str] = None, *, reset_settings: bool = False) -> Dict[str, Any]:
    set_install_progress(task_id, "checking")
    try:
        if store.dev_mode() and addon_id in bundled_manifests():
            get_manifest(addon_id)
            b = bundled_manifests().get(addon_id)
            if not b:
                raise ValueError("개발 모드에서는 앱에 들어 있는 애드온만 설치할 수 있습니다.")
            ok, why = compat(b)
            if not ok:
                raise ValueError(f"이 앱에서는 설치할 수 없습니다 ({why}).")
            _set_state(
                addon_id,
                installed=True,
                enabled=True,
                installed_version=str(b.get("version")),
                installed_at=_now(),
                install_source="bundle",
                github_repo=store.REPO,
            )
            if reset_settings:
                from backend.server_config import update_server_config
                def _clear_dev_settings(cfg: Dict[str, Any]) -> Optional[Dict[str, Any]]:
                    all_s = dict(cfg.get("addon_settings") or {})
                    if all_s.pop(addon_id, None) is None:
                        return None
                    return {"addon_settings": all_s}
                update_server_config(_clear_dev_settings)
            _after_code_change(addon_id)
            _call_hook(addon_id, "on_install")
            set_install_progress(task_id, "done")
            return describe(addon_id)
        get_manifest(addon_id)
        best = _best(addon_id)
        if not best:
            reasons = [compat(c["manifest"])[1] for c in _candidates(addon_id)]
            raise ValueError(f"이 앱에서는 설치할 수 없습니다 ({reasons[0] if reasons else '설치할 버전 없음'}).")
        m = _put_code(addon_id, best, keep_previous=False, task_id=task_id)
        cat_meta = store.load_catalog_index().get(addon_id) or store.remote_catalog_meta(addon_id) or {}
        src_type = "bundle" if best.get("source") == "bundle" else "catalog"
        best_item = best.get("item") if isinstance(best.get("item"), dict) else {}
        gh_repo = str(cat_meta.get("repo") or best.get("repo") or best_item.get("repo") or (store.REPO if addon_id in bundled_manifests() else "")).strip()
        state_kw: Dict[str, Any] = {
            "installed": True,
            "enabled": True,
            "installed_version": str(m.get("version")),
            "installed_at": _now(),
            "install_source": src_type,
        }
        if gh_repo:
            state_kw["github_repo"] = gh_repo
        _set_state(addon_id, **state_kw)
        if reset_settings:
            from backend.server_config import update_server_config
            def _clear_settings(cfg: Dict[str, Any]) -> Optional[Dict[str, Any]]:
                all_s = dict(cfg.get("addon_settings") or {})
                if all_s.pop(addon_id, None) is None:
                    return None
                return {"addon_settings": all_s}
            update_server_config(_clear_settings)
        _after_code_change(addon_id)
        _call_hook(addon_id, "on_install")
        set_install_progress(task_id, "done")
        return describe(addon_id)
    except Exception:
        set_install_progress(task_id, "error")
        raise


def install_from_zip_bytes(
    data: bytes,
    source: str = "zip",
    github_repo: Optional[str] = None,
    register_repo: bool = False,
    task_id: Optional[str] = None,
) -> Dict[str, Any]:
    """업로드된 ZIP 파일로부터 추가 기능을 직접 설치한다."""
    set_install_progress(task_id, "extracting", bytes_done=len(data), bytes_total=len(data))
    try:
        aid, ver, staged = store.inspect_and_extract_uploaded_zip(data)
        m = store.read_manifest(staged)
        if not m:
            shutil.rmtree(staged.parent, ignore_errors=True)
            raise ValueError("addon.json 명세를 읽을 수 없습니다.")
        ok, why = compat(m)
        if not ok:
            shutil.rmtree(staged.parent, ignore_errors=True)
            raise ValueError(f"이 앱 버전에서는 설치할 수 없습니다 ({why}).")

        # SEC-P0-03 (Q1-a): 내장/카탈로그/검증 파트너로 예약된 ID는 외부 ZIP 및 비공식 저장소에서 덮어쓸 수 없다.
        reserved_repo = _reserved_addon_repo(aid)
        if reserved_repo is not None:
            is_verified_official_gh = (
                source == "github"
                and bool(github_repo)
                and bool(reserved_repo)
                and github_repo.strip().lower() == reserved_repo.lower()
            )
            if not is_verified_official_gh:
                shutil.rmtree(staged.parent, ignore_errors=True)
                raise ValueError(
                    f"공식 또는 인증 파트너로 예약된 애드온 ID('{aid}')는 외부 ZIP이나 비공식 저장소로 덮어쓸 수 없습니다."
                )

        try:
            store._swap_in(aid, staged, keep_previous=True)
        finally:
            shutil.rmtree(staged.parent, ignore_errors=True)

        extracted_repo = github_repo
        raw_repo = str(m.get("repository") or "").strip()
        if not extracted_repo and raw_repo:
            try:
                parsed = store.parse_github_input(raw_repo)
                if parsed.get("owner") and parsed.get("repo"):
                    candidate_repo = f"{parsed['owner']}/{parsed['repo']}"
                    # 매니페스트의 미검증 repository 필드가 공식/예약 저장소를 사칭하지 않도록 차단
                    if candidate_repo.lower() not in _reserved_catalog_repos():
                        extracted_repo = candidate_repo
            except Exception as ex:
                logger.debug("매니페스트 내 저장소 파싱 생략: %s", ex)

        state_kw: Dict[str, Any] = {
            "installed": True,
            "enabled": True,
            "installed_version": ver,
            "installed_at": _now(),
            "install_source": source,
        }
        if extracted_repo:
            state_kw["github_repo"] = extracted_repo
        _set_state(aid, **state_kw)
        _after_code_change(aid)

        # 사용자가 저장소 등록을 체크했고 중앙 카탈로그에 미등재된 외부 저장소인 경우, 검증 완료 후 등록한다 (SEC-P2-04)
        if register_repo and extracted_repo and extracted_repo.lower() not in _catalog_indexed_repos():
            try:
                add_custom_repo(extracted_repo, name=str(m.get("name") or aid), auto_registered=True)
            except Exception as ex:
                logger.debug("자동 저장소 등록 실패(무시): %s", ex)

        _call_hook(aid, "on_install")
        set_install_progress(task_id, "done")
        return describe(aid)
    except Exception:
        set_install_progress(task_id, "error")
        raise


def install_from_github(url_or_repo: str, task_id: Optional[str] = None) -> Dict[str, Any]:
    """GitHub 저장소(owner/repo 또는 URL)에서 추가 기능을 내려받아 설치한다."""
    from urllib.parse import urlsplit
    set_install_progress(task_id, "checking")
    try:
        parsed = store.parse_github_input(url_or_repo)
        github_repo = f"{parsed['owner']}/{parsed['repo']}" if parsed.get("owner") and parsed.get("repo") else None
        if not github_repo and parsed.get("type") == "direct_zip":
            u_parts = [seg for seg in urlsplit(parsed.get("url") or "").path.split("/") if seg]
            if (urlsplit(parsed.get("url") or "").hostname or "").lower() == "github.com" and len(u_parts) >= 2:
                github_repo = f"{u_parts[0]}/{u_parts[1]}"
        set_install_progress(task_id, "downloading")
        data = store.download_from_github(
            url_or_repo,
            progress_cb=lambda done, total: set_install_progress(task_id, "downloading", bytes_done=done, bytes_total=total),
        )
        should_register = bool(github_repo and github_repo.lower() not in _catalog_indexed_repos())
        return install_from_zip_bytes(data, source="github", github_repo=github_repo, register_repo=should_register, task_id=task_id)
    except Exception:
        set_install_progress(task_id, "error")
        raise


def update(addon_id: str, task_id: Optional[str] = None) -> Dict[str, Any]:
    """가장 새 버전(앱에 들어 있는 것·릴리즈 중 쓸 수 있는 것)으로 바꾼다. 지금 버전은 '이전 버전'으로 보관."""
    set_install_progress(task_id, "checking")
    try:
        if store.dev_mode() and addon_id in bundled_manifests():
            raise ValueError("개발 모드에서는 앱 폴더의 코드를 바로 씁니다 (업데이트할 것이 없습니다).")
        st = get_state(addon_id)
        if not st["installed"]:
            raise ValueError("설치되어 있지 않습니다.")
        best = _best(addon_id)
        if not best or _version_tuple(best["version"]) <= _version_tuple(st["installed_version"]):
            raise ValueError("이미 가장 새 버전입니다.")
        from_v = st["installed_version"]
        m = _put_code(addon_id, best, keep_previous=True, task_id=task_id)
        cat_meta = store.load_catalog_index().get(addon_id) or store.remote_catalog_meta(addon_id) or {}
        if best.get("source") == "bundle":
            new_source = "bundle"
            new_repo = str(cat_meta.get("repo") or store.REPO).strip()
        else:
            best_item = best.get("item") or {}
            new_repo = str(best_item.get("repo") or cat_meta.get("repo") or "").strip()
            cat_repo = str(cat_meta.get("repo") or "").strip()
            is_catalog_release = bool(cat_meta and (not cat_repo or not new_repo or new_repo.lower() == cat_repo.lower()))
            new_source = "catalog" if is_catalog_release else "github"
        state_kw: Dict[str, Any] = {
            "installed_version": str(m.get("version")),
            "install_source": new_source,
        }
        if new_repo:
            state_kw["github_repo"] = new_repo
        _set_state(addon_id, **state_kw)
        _after_code_change(addon_id)
        _call_hook(addon_id, "on_update", from_v)
        set_install_progress(task_id, "done")
        return describe(addon_id)
    except Exception:
        set_install_progress(task_id, "error")
        raise


def rollback(addon_id: str) -> Dict[str, Any]:
    """바로 전 버전으로 되돌린다(지금 버전과 맞바꿈)."""
    if store.dev_mode() and addon_id in bundled_manifests():
        raise ValueError("개발 모드에서는 되돌릴 수 없습니다.")
    if not get_state(addon_id)["installed"]:
        raise ValueError("설치되어 있지 않습니다.")
    m = store.rollback(addon_id)
    _set_state(addon_id, installed_version=str(m.get("version")))
    _after_code_change(addon_id)
    return describe(addon_id)


def set_enabled(addon_id: str, enabled: bool) -> Dict[str, Any]:
    m = get_manifest(addon_id)
    st = _all_states().get(addon_id) or {}
    if not st.get("installed"):
        raise ValueError("설치되어 있지 않습니다.")
    ok, why = compat(m)
    if enabled and not ok:
        raise ValueError(f"이 앱에서는 켤 수 없습니다 ({why}).")
    _set_state(addon_id, enabled=bool(enabled))
    _call_hook(addon_id, "on_enable" if enabled else "on_disable")
    return describe(addon_id)


def uninstall(addon_id: str, delete_library_data: bool = False, remove_custom_repo: bool = False) -> Dict[str, Any]:
    """설치 상태·설정·설치 복사본(이전 버전 포함)을 지운다. 서재 데이터는 기본으로 남기고, 고르면 지금 서재의 것을 지운다.
    remove_custom_repo=True 이면 해당 애드온과 연결된 비공식 사용자 등록 저장소(다른 설치 애드온이 쓰지 않을 때)도 함께 해제한다.
    이미 붙은 라우터는 다시 시작 전까지 남지만 require_addon 이 404 로 막는다."""
    get_manifest(addon_id)
    prev_state = _all_states().get(addon_id) or {}
    prev_repo = str(prev_state.get("github_repo") or "").strip()
    _call_hook(addon_id, "on_uninstall", bool(delete_library_data))
    if delete_library_data:
        Sdk(addon_id).delete_library_data()
    from backend.server_config import update_server_config
    remaining_states: Dict[str, Any] = {}

    def _mutate_uninstall(cfg: Dict[str, Any]) -> Dict[str, Any]:
        nonlocal remaining_states
        states = dict(cfg.get("addons") or {})
        states.pop(addon_id, None)
        remaining_states = states
        updates: Dict[str, Any] = {"addons": states}
        all_settings = dict(cfg.get("addon_settings") or {})
        if all_settings.pop(addon_id, None) is not None:
            updates["addon_settings"] = all_settings
        return updates

    update_server_config(_mutate_uninstall)
    states = remaining_states
    if not store.dev_mode() or addon_id not in bundled_manifests():
        store.remove(addon_id)
        _purge(addon_id)
    if addon_id in _mounted:
        _mounted[addon_id] = "__uninstalled__"  # SEC-P1-02: 동일 버전 재설치 시에도 재시작 요구 유지
    _pending_restart.pop(addon_id, None)
    if remove_custom_repo and prev_repo and prev_repo.lower() not in _reserved_catalog_repos():
        still_used = any(
            isinstance(st, dict)
            and st.get("installed")
            and str(st.get("github_repo") or "").strip().lower() == prev_repo.lower()
            for st in states.values()
        )
        if not still_used:
            _detach_custom_repo(prev_repo, clear_addon_links=False)
    load_manifests(force=True)
    return describe(addon_id) if addon_id in load_manifests() else {"id": addon_id, "installed": False}


# ── 설정 ─────────────────────────────────────────────────────────────────────
def _all_settings() -> Dict[str, Dict[str, str]]:
    from backend.server_config import get_server_setting
    raw = get_server_setting("addon_settings", {}) or {}
    return raw if isinstance(raw, dict) else {}


def _save_all_settings(values: Dict[str, Dict[str, str]]) -> None:
    from backend.server_config import save_server_config
    save_server_config({"addon_settings": values})


def get_setting(addon_id: str, key: str, default: str = "") -> str:
    v = (_all_settings().get(addon_id) or {}).get(key)
    return str(v) if isinstance(v, str) and v else default


def _mask(v: str) -> str:
    return f"{v[:4]}****{v[-4:]}" if len(v) > 10 else ("****" if v else "")


def settings_view(addon_id: str) -> Dict[str, Any]:
    """화면용(api.settings.get): secret_ 으로 시작하는 칸은 저장 여부와 가린 값만."""
    get_manifest(addon_id)
    out: Dict[str, Any] = {}
    for k, v in (_all_settings().get(addon_id) or {}).items():
        v = str(v or "")
        out[k] = {"set": bool(v), "masked": _mask(v)} if k.startswith(SECRET_PREFIX) else {"set": bool(v), "value": v}
    return {"values": out}


def save_settings(addon_id: str, updates: Dict[str, Any]) -> Dict[str, Any]:
    """화면에서 저장(api.settings.set). 비밀 칸에 빈 값·가린 값이 오면 기존 값을 둔다(바꿀 때만 입력)."""
    get_manifest(addon_id)
    from backend.server_config import update_server_config

    def _mutate(cfg: Dict[str, Any]) -> Dict[str, Any]:
        all_settings = dict(cfg.get("addon_settings") or {})
        cur = dict(all_settings.get(addon_id) or {})
        for k, v in list((updates or {}).items())[:32]:
            if not isinstance(k, str) or not _KEY_RE.match(k) or not isinstance(v, (str, int, float)):
                continue
            s = str(v).strip()[:2000]
            if k.startswith(SECRET_PREFIX) and (not s or "****" in s):
                continue
            cur[k] = s
        all_settings[addon_id] = cur
        return {"addon_settings": all_settings}

    update_server_config(_mutate)
    return settings_view(addon_id)


# ── 본체에 붙이기 ────────────────────────────────────────────────────────────
def _mount_one(aid: str) -> bool:
    if _app is None:
        return False
    d = _code_dir(aid)
    if d is None or not (d / "router.py").is_file():
        return False
    try:
        from backend.addons.sdk import AddonRouter
        mod = _import(aid, "router")
        router_obj = getattr(mod, "router", None)
        expected_prefix = f"/api/x/{aid}"
        if not isinstance(router_obj, AddonRouter) or getattr(router_obj, "prefix", "") != expected_prefix:
            logger.error("[Addons] %s router.py 가 AddonRouter(%s) 규격을 위반해 마운트를 차단합니다.", aid, expected_prefix)
            return False
        _app.include_router(router_obj)
        _mounted[aid] = str((store.read_manifest(d) or {}).get("version") or "")
        return True
    except Exception as e:  # 추가 기능 하나가 깨져도 앱은 떠야 한다
        logger.error("[Addons] %s 라우터를 붙이지 못했습니다: %s", aid, e)
        return False


def mount_routers(app: Any) -> List[str]:
    """앱 시작 때: 설치된 추가 기능의 라우터를 붙인다(개발 모드는 앱 폴더에 있는 것 전부).
    v0.10.38 이전 설치는 여기서 복사본을 만든다. 나중에 처음 설치하는 것은 install() 이 그때 붙인다."""
    global _app
    _app = app
    mounted: List[str] = []
    dev = store.dev_mode()
    for aid in load_manifests(force=True):
        st = get_state(aid)
        if not dev and not st["installed"]:
            continue
        _sync_installed(aid, st)
        if _mount_one(aid):
            mounted.append(aid)
    return mounted


def list_custom_repos() -> List[Dict[str, Any]]:
    """사용자가 등록한 추가 저장소 목록을 반환한다."""
    try:
        from backend.server_config import load_server_config
        return list(load_server_config().get("custom_addon_repos") or [])
    except Exception as ex:
        logger.debug("사용자 등록 저장소 목록 조회 실패: %s", ex)
        return []


def add_custom_repo(repo_str: str, name: str = "", auto_registered: bool = False) -> List[Dict[str, Any]]:
    """사용자 지정 GitHub 저장소를 등록하고 최신 카탈로그를 갱신한다."""
    parsed = store.parse_github_input(repo_str)
    if not parsed.get("owner") or not parsed.get("repo"):
        raise ValueError("올바른 GitHub 저장소 형식이 아닙니다.")
    clean_repo = f"{parsed['owner']}/{parsed['repo']}"
    if clean_repo.lower() in _catalog_indexed_repos():
        raise ValueError("공식 또는 중앙 카탈로그에 이미 등록된 저장소는 사용자 저장소로 중복 등록할 수 없습니다.")
    from backend.server_config import update_server_config
    added = False
    result_repos: List[Dict[str, Any]] = []

    def _mutate_add(cfg: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        nonlocal added, result_repos
        repos = list(cfg.get("custom_addon_repos") or [])
        for r in repos:
            if isinstance(r, dict) and r.get("repo", "").lower() == clean_repo.lower():
                result_repos = repos
                return None
        repos.append({
            "repo": clean_repo,
            "name": name or clean_repo,
            "added_at": _now()[:19],
            "auto_registered": auto_registered,
        })
        added = True
        result_repos = repos
        return {"custom_addon_repos": repos}

    update_server_config(_mutate_add)
    if not added:
        return result_repos
    try:
        store.refresh_catalog(force=True)
    except Exception as ex:
        logger.debug("카탈로그 갱신 실패(저장소 추가 후): %s", ex)
    return result_repos


def _detach_custom_repo(repo_str: str, clear_addon_links: bool = True) -> List[Dict[str, Any]]:
    """등록된 GitHub 저장소를 제거하고, 필요 시 해당 저장소를 추적하던 비공식 애드온 연결도 함께 끊는다."""
    clean_repo = str(repo_str or "").strip().lower()
    if not clean_repo:
        return list_custom_repos()
    from backend.server_config import update_server_config
    reserved_ids = (
        set(bundled_manifests().keys()) | set(store.load_catalog_index().keys()) | set(store.remote_catalog_meta().keys())
        if clear_addon_links else set()
    )
    changed = False
    new_repos: List[Dict[str, Any]] = []

    def _mutate_detach(cfg: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        nonlocal changed, new_repos
        repos = list(cfg.get("custom_addon_repos") or [])
        filtered = [
            r for r in repos
            if isinstance(r, dict) and str(r.get("repo") or "").strip().lower() != clean_repo
        ]
        new_repos = filtered
        updates: Dict[str, Any] = {}
        local_changed = len(filtered) != len(repos)
        if local_changed:
            updates["custom_addon_repos"] = filtered
        if clear_addon_links:
            saved_addons = cfg.get("addons") or {}
            if isinstance(saved_addons, dict):
                new_addons = dict(saved_addons)
                addons_changed = False
                for aid, st in saved_addons.items():
                    if aid in reserved_ids or not isinstance(st, dict):
                        continue
                    if str(st.get("github_repo") or "").strip().lower() == clean_repo:
                        st_copy = dict(st)
                        st_copy["github_repo"] = ""
                        new_addons[aid] = st_copy
                        addons_changed = True
                if addons_changed:
                    updates["addons"] = new_addons
                    local_changed = True
        changed = local_changed
        return updates or None

    update_server_config(_mutate_detach)

    if changed:
        # 캐시 내 잔여 에러/항목 즉시 정리 후 최신 카탈로그 재조회
        with store._lock:
            store._catalog_repo_cache.pop(clean_repo, None)
            prev_errs = list(store._catalog.get("repo_errors") or [])
            rem_errs = [e for e in prev_errs if str(e.get("repo") or "").strip().lower() != clean_repo]
            if len(rem_errs) != len(prev_errs):
                store._catalog["repo_errors"] = rem_errs
                if not rem_errs:
                    store._catalog["error"] = ""
            prev_items = dict(store._catalog.get("items") or {})
            rem_items = {
                k: v for k, v in prev_items.items()
                if str((v or {}).get("repo") or "").strip().lower() != clean_repo
            }
            if len(rem_items) != len(prev_items):
                store._catalog["items"] = rem_items
        try:
            store.refresh_catalog(force=True)
        except Exception as ex:
            logger.debug("카탈로그 갱신 실패(저장소 삭제 후): %s", ex)
    return new_repos


def remove_custom_repo(repo_str: str) -> List[Dict[str, Any]]:
    """등록된 GitHub 저장소를 삭제하고, 해당 저장소를 가리키던 외부 애드온 업데이트 추적도 함께 해제한다."""
    return _detach_custom_repo(repo_str, clear_addon_links=True)


def static_file(addon_id: str, filename: str) -> Optional[Path]:
    """/static/addons/<id>/<파일>: .js·.css 는 설치된 것만, 그림은 둘러보기 아이콘을 위해 설치 전에도(앱에 들어 있는 것 또는 PC 캐시)."""
    if addon_id not in load_manifests() or not _STATIC_RE.match(filename or ""):
        return None
    if not _IMAGE_RE.match(filename) and not get_state(addon_id)["installed"]:
        return None
    folder = _code_dir(addon_id)
    if folder is not None:
        base = (folder / "static").resolve()
        path = (base / filename).resolve()
        if path.is_relative_to(base) and path != base and path.is_file():
            return path
    # 설치 전이거나 앱에 없는 릴리즈 전용 애드온: host_config/addons/<id>/static/<파일> 캐시 서빙
    if _IMAGE_RE.match(filename):
        cached = store.cached_static_file(addon_id, filename)
        if cached is not None:
            return cached
    return None
