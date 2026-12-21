"""
추가 기능 서버 통로 (SDK) — 규격 v1, api_version 1 (v0.10.35).
설계: docs/plan/261109-addon_spec_v1.md §9

추가 기능 코드는 이것을 먼저 쓴다. 본체가 바꾸지 않겠다고 약속한 부분이라, 이것만 쓴 추가 기능은
앱이 업데이트돼도 그대로 돈다. (본체 내부를 직접 써도 막지는 않는다 — 규격 원칙 2·5)

    from backend.addons.sdk import Sdk
    sdk = Sdk("ocr")
    router = sdk.router()                         # 주소: /api/x/ocr/…

    @router.post("/papers/{paper_id}/run", level="3a")
    def run(paper_id: int): ...

약속을 넓히기만 하면 API_VERSION 그대로, 바꾸거나 빼면 올린다(규격 §12).
"""

import logging
import re
import shutil
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

from fastapi import APIRouter, Depends, Request

API_VERSION = 1
SUPPORTED_API_VERSIONS = (1,)
ROUTE_LEVELS = (1, 2, "3a", "3b")
SECRET_PREFIX = "secret_"   # 이 이름으로 시작하는 설정은 화면에 가린 값만 나간다


# ── 라우트 ───────────────────────────────────────────────────────────────────
def _active_guard(addon_id: str) -> Callable[[], None]:
    def guard() -> None:
        from backend.addons.registry import require_addon
        require_addon(addon_id)
    guard._paperdana_addon_guard = True  # type: ignore[attr-defined]
    return guard


def _guard_3a(request: Request) -> None:
    from backend.routers.common import verify_local_or_valid_token
    verify_local_or_valid_token(request)


def _guard_3b(request: Request) -> None:
    from backend.routers.common import verify_system_admin
    verify_system_admin(request)


def _guard_capability(capability: str) -> Callable[[Request], None]:
    def guard(request: Request) -> None:
        from backend.routers.common import require_capability
        require_capability(request, capability)
    return guard


class AddonRouter(APIRouter):
    """주소를 /api/x/<id>/ 아래로 고정하고, 모든 라우트에 등급(level)을 받는다.
    - 켜져 있지 않으면 404 (require_addon)
    - level "3a" → 서재 원본을 바꾸는 일(verify_local_or_valid_token), "3b" → 이 PC 설정(verify_system_admin)
    - 1·2 는 본체 미들웨어 규칙 그대로. 본체 검사기(check_auth_contract)가 level 선언을 확인한다."""

    def __init__(self, addon_id: str):
        super().__init__(prefix=f"/api/x/{addon_id}", tags=[f"addon:{addon_id}"])
        self._addon_id = addon_id

    @staticmethod
    def _has_addon_guard(kwargs: Dict[str, Any]) -> bool:
        for dep in (kwargs.get("dependencies") or ()):
            if getattr(getattr(dep, "dependency", None), "_paperdana_addon_guard", False):
                return True
        return False

    def _with_level(self, level: Any, kwargs: Dict[str, Any]) -> Dict[str, Any]:
        if level in ("1", "2"):
            level = int(level)
        if level not in ROUTE_LEVELS:
            raise ValueError(f"애드온 라우트에는 level 을 밝혀야 합니다 ({ROUTE_LEVELS}): {level!r}")
        out = dict(kwargs)
        capability = out.pop("capability", None)
        deps = list(out.pop("dependencies", None) or [])
        deps.append(Depends(_active_guard(self._addon_id)))
        if level == "3a":
            deps.append(Depends(_guard_3a))
        elif level == "3b":
            deps.append(Depends(_guard_3b))
        if capability:
            deps.append(Depends(_guard_capability(str(capability))))
        out["dependencies"] = deps
        return out

    def _prepare_level_kwargs(self, level: Any, kwargs: Dict[str, Any]) -> Dict[str, Any]:
        if level is None and self._has_addon_guard(kwargs):
            return kwargs
        return self._with_level(level, kwargs)

    def get(self, path: str, *, level: Any = None, **kwargs: Any):  # type: ignore[override]
        return super().get(path, **self._with_level(level, kwargs))

    def post(self, path: str, *, level: Any = None, **kwargs: Any):  # type: ignore[override]
        return super().post(path, **self._with_level(level, kwargs))

    def put(self, path: str, *, level: Any = None, **kwargs: Any):  # type: ignore[override]
        return super().put(path, **self._with_level(level, kwargs))

    def patch(self, path: str, *, level: Any = None, **kwargs: Any):  # type: ignore[override]
        return super().patch(path, **self._with_level(level, kwargs))

    def delete(self, path: str, *, level: Any = None, **kwargs: Any):  # type: ignore[override]
        return super().delete(path, **self._with_level(level, kwargs))

    def options(self, path: str, *, level: Any = None, **kwargs: Any):  # type: ignore[override]
        return super().options(path, **self._with_level(level, kwargs))

    def head(self, path: str, *, level: Any = None, **kwargs: Any):  # type: ignore[override]
        return super().head(path, **self._with_level(level, kwargs))

    def trace(self, path: str, *, level: Any = None, **kwargs: Any):  # type: ignore[override]
        return super().trace(path, **self._with_level(level, kwargs))

    def api_route(self, path: str, *, level: Any = None, **kwargs: Any):  # type: ignore[override]
        return super().api_route(path, **self._prepare_level_kwargs(level, kwargs))

    def add_api_route(self, path: str, endpoint: Any, *, level: Any = None, **kwargs: Any):  # type: ignore[override]
        return super().add_api_route(path, endpoint, **self._prepare_level_kwargs(level, kwargs))

    def include_router(self, *args: Any, **kwargs: Any):  # type: ignore[override]
        raise RuntimeError("보안 정책상 애드온 라우터에서는 include_router()를 사용할 수 없습니다. sdk.router()에 직접 level= 을 선언하세요.")

    def add_route(self, *args: Any, **kwargs: Any):  # type: ignore[override]
        raise RuntimeError("보안 정책상 애드온 라우터에서는 add_route()를 사용할 수 없습니다.")

    def websocket(self, *args: Any, **kwargs: Any):  # type: ignore[override]
        raise RuntimeError("보안 정책상 애드온 라우터에서는 websocket()을 사용할 수 없습니다.")

    def add_websocket_route(self, *args: Any, **kwargs: Any):  # type: ignore[override]
        raise RuntimeError("보안 정책상 애드온 라우터에서는 add_websocket_route()를 사용할 수 없습니다.")


_WIN_PATH_RE = re.compile(r"[A-Za-z]:\\(?:[^\\/:*?\"<>|\r\n'\"]+\\)*([^\\/:*?\"<>|\r\n'\"]+)")
_UNIX_PATH_RE = re.compile(r"(?<![A-Za-z0-9_:])/(?:[\w.\- ()]+/){2,}([\w.\- ()]+)")


def sanitize_error_message(msg: Any) -> str:
    """오류 문자열에서 서버 로컬 절대 경로(Windows 드라이브 경로 및 Unix 절대 경로)를 마스킹하고 파일명만 남긴다."""
    s = str(msg or "").strip()
    if not s:
        return ""
    s = _WIN_PATH_RE.sub(r"\1", s)
    s = _UNIX_PATH_RE.sub(r"\1", s)
    return s


def sanitize_csv_cell(value: Any) -> str:
    """엑셀/스프레드시트 CSV 수식 인젝션(=, +, -, @, 탭/개행 접두)을 중립화한다."""
    if value is None:
        return ""
    s = str(value)
    stripped = s.lstrip("\r\n\t ")
    if stripped and stripped[0] in ("=", "+", "-", "@"):
        return "'" + s
    if s and s[0] in ("\t", "\r", "\n"):
        return "'" + s
    return s


# ── 설정 ─────────────────────────────────────────────────────────────────────
class _Settings:
    def __init__(self, addon_id: str):
        self._id = addon_id

    def get(self, key: str, default: str = "") -> str:
        from backend.addons.registry import get_setting
        return get_setting(self._id, key, default)

    def set(self, key: str, value: str) -> None:
        """이름이 secret_ 으로 시작하면 비밀 값(화면에 가린 값만)."""
        from backend.server_config import update_server_config
        aid = self._id
        k = str(key)
        v = str(value)

        def _mutate(cfg: Dict[str, Any]) -> Dict[str, Any]:
            all_settings = dict(cfg.get("addon_settings") or {})
            cur = dict(all_settings.get(aid) or {})
            cur[k] = v
            all_settings[aid] = cur
            return {"addon_settings": all_settings}

        update_server_config(_mutate)

    def delete(self, key: str) -> None:
        from backend.server_config import update_server_config
        aid = self._id
        k = str(key)

        def _mutate(cfg: Dict[str, Any]) -> Optional[Dict[str, Any]]:
            all_settings = dict(cfg.get("addon_settings") or {})
            cur = dict(all_settings.get(aid) or {})
            if cur.pop(k, None) is None:
                return None
            all_settings[aid] = cur
            return {"addon_settings": all_settings}

        update_server_config(_mutate)


# ── 논문 · 파일 · 색인 ────────────────────────────────────────────────────────
class _Papers:
    def __init__(self, sdk: "Sdk"):
        self._sdk = sdk

    def get(self, paper_id: int) -> Optional[Dict[str, Any]]:
        """논문 정보(읽기 전용 사본). 없으면 None."""
        from backend.db.paper_repo import get_paper_by_id
        p = get_paper_by_id(int(paper_id))
        return dict(p) if p else None

    def pdf_path(self, paper_id: int) -> Optional[Path]:
        """PDF 경로(읽기용). 파일이 없으면 None. 바꿀 때는 replace_pdf 를 쓴다."""
        from backend.services.pdf_replace import paper_pdf_path
        p = self.get(paper_id)
        return paper_pdf_path(p) if p else None

    def original_path(self, paper_id: int) -> Optional[Path]:
        """replace_pdf 가 최초 원본을 보관하는 자리: <서재>/addons/<id>/originals/<논문id>_<파일이름>
        논문 파일 이름이 나중에 바뀌었더라도 <논문id>_ 접두사로 기존 보관 파일을 우선 찾는다."""
        orig_dir = self._sdk.library_dir(create=False) / "originals"
        prefix = f"{int(paper_id)}_"
        if orig_dir.is_dir():
            try:
                for f in orig_dir.iterdir():
                    if f.is_file() and f.name.startswith(prefix) and f.stat().st_size > 0:
                        return f
            except OSError as e:
                self._sdk.logger.debug("원본 보관 폴더 탐색 건너뜀: %s", e)
        p = self.get(paper_id)
        if not p:
            return None
        name = Path(str(p.get("filename") or f"{paper_id}.pdf")).name
        return orig_dir / f"{int(paper_id)}_{name}"

    def has_original(self, paper_id: int) -> bool:
        op = self.original_path(paper_id)
        return bool(op and op.is_file() and op.stat().st_size > 0)

    def replace_pdf(self, paper_id: int, new_file: Path, keep_original: bool = True) -> Dict[str, Any]:
        """PDF 를 안전하게 바꾼다(최초 원본은 처음 한 번만 보관, DB·색인까지). new_file 은 옮겨진다."""
        from backend.config import current_snapshot
        from backend.services.pdf_replace import replace_pdf
        caller_snap = current_snapshot()
        return replace_pdf(
            int(paper_id),
            Path(new_file),
            self.original_path(paper_id) if keep_original else None,
            expected_root=caller_snap.root,
        )

    def restore_original(self, paper_id: int) -> Dict[str, Any]:
        from backend.services.pdf_replace import restore_from
        op = self.original_path(paper_id)
        if not op:
            raise ValueError(f"논문 #{paper_id}을 찾을 수 없습니다.")
        return restore_from(int(paper_id), op)


class _Index:
    def request(self, paper_ids: List[int]) -> None:
        """본문 색인 다시 만들기 요청 (배경 색인기가 처리)."""
        from backend.services.fulltext_indexer import notify_fulltext_changed
        notify_fulltext_changed([int(x) for x in paper_ids])


# ── 배경 작업 ────────────────────────────────────────────────────────────────
_jobs_lock = threading.Lock()
_jobs: Dict[str, Dict[str, Dict[str, Any]]] = {}   # addon_id → job_id → job
_job_seq = 0
_MAX_KEEP = 30


class JobCancelledError(Exception):
    """사용자가 백그라운드 작업 중지를 요청했을 때 발생한다."""


def cancel_running_jobs_for_library(
    library_id: Optional[str] = None,
    reason: str = "서재 상태 변경으로 작업이 중지되었습니다.",
) -> int:
    """서재 전환 또는 읽기 전용 강등 시 실행 중인 애드온 배경 작업에 취소 플래그를 일괄 전파한다 (DAT-P0-01)."""
    cancelled = 0
    now = time.time()
    with _jobs_lock:
        for mine in _jobs.values():
            for job in mine.values():
                if job.get("status") != "running":
                    continue
                job_lib = str((job.get("meta") or {}).get("library_id") or "").strip()
                if library_id is None or not job_lib or job_lib == library_id:
                    job["_cancel"] = True
                    job["cancel_requested"] = True
                    job["message"] = reason
                    job["updated_at"] = now
                    cancelled += 1
    return cancelled


def has_running_jobs_for_library(library_id: str) -> bool:
    """특정 서재에서 현재 실행 중인 애드온 백그라운드 작업이 있는지 반환한다."""
    lid = str(library_id or "").strip()
    if not lid:
        return False
    with _jobs_lock:
        for mine in _jobs.values():
            for job in mine.values():
                if job.get("status") != "running":
                    continue
                job_lib = str((job.get("meta") or {}).get("library_id") or "").strip()
                if job_lib == lid:
                    return True
    return False


def list_all_running_jobs() -> List[Dict[str, Any]]:
    """현재 실행 중인 모든 추가 기능 백그라운드 작업 목록을 반환한다."""
    running: List[Dict[str, Any]] = []
    with _jobs_lock:
        for addon_id, addon_jobs in _jobs.items():
            for job in addon_jobs.values():
                if job.get("status") == "running":
                    pub = {k: v for k, v in job.items() if not k.startswith("_")}
                    pub["addon_id"] = addon_id
                    running.append(pub)
    return running


class _Jobs:
    """한 추가 기능에 한 번에 한 작업. 시작 때의 서재 경로를 고정한다(작업 중 서재를 바꿔도 원래 서재에서).
    기록은 메모리에만(앱을 다시 시작하면 사라진다)."""

    def __init__(self, sdk: "Sdk"):
        self._sdk = sdk

    def _mine(self) -> Dict[str, Dict[str, Any]]:
        return _jobs.setdefault(self._sdk.id, {})

    @staticmethod
    def _public(job: Dict[str, Any]) -> Dict[str, Any]:
        return {k: v for k, v in job.items() if not k.startswith("_")}

    @staticmethod
    def _current_lib_id() -> str:
        try:
            from backend.config import get_or_create_library_id, is_library_setup_completed
            return get_or_create_library_id() if is_library_setup_completed() else ""
        except Exception:
            return ""

    @staticmethod
    def _matches_lib(job: Dict[str, Any], lib_id: str) -> bool:
        if not lib_id:
            return True
        job_lib = str((job.get("meta") or {}).get("library_id") or "").strip()
        return (not job_lib) or (job_lib == lib_id)

    def get(self, job_id: str) -> Optional[Dict[str, Any]]:
        cur_lib = self._current_lib_id()
        with _jobs_lock:
            job = self._mine().get(job_id)
            if job and not self._matches_lib(job, cur_lib):
                return None
            return self._public(job) if job else None

    def running(self, **meta: Any) -> Optional[Dict[str, Any]]:
        cur_lib = "" if "library_id" in meta else self._current_lib_id()
        with _jobs_lock:
            for job in self._mine().values():
                if (
                    job["status"] == "running"
                    and self._matches_lib(job, cur_lib)
                    and all(job["meta"].get(k) == v for k, v in meta.items())
                ):
                    return self._public(job)
        return None

    def latest(self, **meta: Any) -> Optional[Dict[str, Any]]:
        """meta 가 모두 같은 가장 최근 작업 (예: latest(paper_id=3))"""
        cur_lib = "" if "library_id" in meta else self._current_lib_id()
        with _jobs_lock:
            found = [
                j for j in self._mine().values()
                if self._matches_lib(j, cur_lib) and all(j["meta"].get(k) == v for k, v in meta.items())
            ]
            return self._public(max(found, key=lambda j: (j["started_at"], j.get("_seq", 0)))) if found else None

    def cancel(self, job_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
        """실행 중인 작업에 중지 요청 플래그(_cancel)를 세운다."""
        cur_lib = self._current_lib_id()
        with _jobs_lock:
            mine = self._mine()
            if job_id:
                target = mine.get(job_id)
                if target and not self._matches_lib(target, cur_lib):
                    return None
            else:
                target = next(
                    (j for j in mine.values() if j["status"] == "running" and self._matches_lib(j, cur_lib)),
                    None,
                )
            if not target:
                return None
            if target["status"] == "running":
                target["_cancel"] = True
                target["cancel_requested"] = True
                target["message"] = "변환 중지 중…"
                target["updated_at"] = time.time()
            return self._public(target)

    def is_cancelled(self, job_id: str) -> bool:
        with _jobs_lock:
            job = self._mine().get(job_id)
            return bool(job and job.get("_cancel"))

    def _update(self, job_id: str, **kw: Any) -> None:
        with _jobs_lock:
            job = self._mine().get(job_id)
            if job:
                job.update(kw)
                job["updated_at"] = time.time()

    def start(self, fn: Callable[..., Any], *args: Any, meta: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """fn(progress, *args) 를 배경에서 돌린다. progress(현재, 전체, 말). 같은 서재에 이미 도는 작업이 있으면 ValueError."""
        from backend.config import get_or_create_library_id
        from backend.library_runtime import current_runtime, runtime_manager, use_library_runtime

        captured_rt = current_runtime()
        snap = captured_rt.snapshot
        job_meta = dict(meta or {})
        if not job_meta.get("library_id"):
            try:
                resolved_lid = captured_rt.library_id or snap.library_id or get_or_create_library_id(snap.root)
                job_meta["library_id"] = resolved_lid
                if resolved_lid and not captured_rt.library_id:
                    captured_rt.library_id = resolved_lid
            except Exception as e:
                self._sdk.logger.debug("[Sdk.jobs] library_id meta resolution skipped: %s", e)
        target_lib_id = str(job_meta.get("library_id") or "").strip()

        global _job_seq
        with _jobs_lock:
            mine = self._mine()
            if any(
                j["status"] == "running"
                and (not target_lib_id or not str((j.get("meta") or {}).get("library_id") or "").strip() or str((j.get("meta") or {}).get("library_id") or "").strip() == target_lib_id)
                for j in mine.values()
            ):
                raise ValueError("이미 도는 작업이 있습니다. 끝난 뒤에 시작해 주세요.")
            _job_seq += 1
            job_id = uuid.uuid4().hex[:12]
            now = time.time()
            mine[job_id] = {"id": job_id, "status": "running", "current": 0, "total": 0, "message": "준비 중",
                            "result": None, "error": "", "meta": job_meta, "started_at": now, "updated_at": now,
                            "cancel_requested": False, "_cancel": False, "_seq": _job_seq}
            if len(mine) > _MAX_KEEP:
                for old in sorted((j for j in mine.values() if j["status"] != "running"), key=lambda j: j["updated_at"])[: len(mine) - _MAX_KEEP]:
                    mine.pop(old["id"], None)

        log = self._sdk.logger

        def progress(cur: int, total: int, msg: str = "") -> None:
            if self.is_cancelled(job_id):
                raise JobCancelledError("사용자가 변환을 중지했습니다.")
            if captured_rt.read_only or not runtime_manager.is_mounted(captured_rt.root):
                self.cancel(job_id)
                raise JobCancelledError("서재가 언마운트되었거나 읽기 전용 상태로 변경되어 작업을 중지했습니다.")
            self._update(job_id, current=int(cur), total=int(total), message=str(msg or ""))

        def run() -> None:
            with use_library_runtime(captured_rt):
                try:
                    result = fn(progress, *args)
                    if self.is_cancelled(job_id):
                        self._update(job_id, status="cancelled", error="변환이 중지되었습니다.", message="중지됨")
                    else:
                        self._update(job_id, status="done", result=result, message="완료")
                except JobCancelledError as e:
                    log.info("작업 중지됨: %s", e)
                    self._update(job_id, status="cancelled", error=sanitize_error_message(e)[:500] or "변환이 중지되었습니다.", message="중지됨")
                except Exception as e:  # 실패는 작업 상태로 알린다
                    log.warning("작업 실패: %s", e)
                    self._update(job_id, status="failed", error=sanitize_error_message(e)[:500], message="실패")

        with _jobs_lock:
            created_pub = self._public(mine[job_id])
        threading.Thread(target=run, name=f"PaperdanaAddonJob-{self._sdk.id}-{job_id}", daemon=True).start()
        return created_pub


# ── 통로 ─────────────────────────────────────────────────────────────────────
class Sdk:
    def __init__(self, addon_id: str):
        self.id = addon_id.rsplit(".", 1)[-1]   # "backend.addons.ocr" 도 받는다
        self.logger = logging.getLogger(f"paperdana.addon.{self.id}")
        self.settings = _Settings(self.id)
        self.papers = _Papers(self)
        self.index = _Index()
        self.jobs = _Jobs(self)

    def router(self) -> AddonRouter:
        return AddonRouter(self.id)

    def library_dir(self, create: bool = True) -> Path:
        """지금 서재의 addons/<id>/ (서재를 옮기면 같이 간다)."""
        from backend.config import get_library_root
        d = Path(get_library_root()) / "addons" / self.id
        if create:
            d.mkdir(parents=True, exist_ok=True)
        return d

    def library_data_dir(self, create: bool = True) -> Path:
        """library_dir()의 별칭 (하위 호환용)."""
        return self.library_dir(create=create)

    def pc_dir(self, create: bool = True) -> Path:
        """이 PC 의 host_config/addons/<id>/ (캐시·모델 등)."""
        from backend.server_config import get_server_config_path
        d = get_server_config_path().parent / "addons" / self.id
        if create:
            d.mkdir(parents=True, exist_ok=True)
        return d

    def delete_library_data(self) -> bool:
        """지금 서재의 addons/<id>/ 를 지운다 (삭제 때 '서재에 남긴 데이터도 지우기')."""
        d = self.library_dir(create=False)
        if d.exists():
            shutil.rmtree(d, ignore_errors=True)
            return not d.exists()
        return False
