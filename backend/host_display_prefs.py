"""본체 PC 로컬 클라이언트(WebView2 창 ↔ 일반 브라우저 탭) 간 화면 보기 설정 동기화 저장소.

- 원격·모바일 기기의 독립 localStorage / 무암호 UX(`v0.12.46`)를 침범하지 않기 위해
  서재 DB(`.sqlite`)나 `server_config.json` 이 아닌 별도 `host_config/host_display_prefs.json` 에 보관한다.
- 모든 읽기/쓰기 API 는 `is_local_same_pc(request)` 가드로 본체 PC 요청에만 제한된다.
"""
import json
import logging
import os
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Dict, FrozenSet, Optional

from backend.config import HOST_CONFIG_DIR, get_test_isolation_dir

logger = logging.getLogger("paperdana.host_display_prefs")

_prefs_lock = threading.RLock()

HOST_DISPLAY_PREF_KEYS: FrozenSet[str] = frozenset({
    "paperdana_theme",
    "paperdana_theme_style",
    "paperdana_theme_style_light",
    "paperdana_theme_style_dark",
    "paperdana_card_size",
    "paperdana_thumbnail_height",
    "paperdana_view_layout",
    "paperdana_default_sort",
    "paperdana_dark_thumbnail_invert",
    "paperdana_marker_palette",
    "paperdana_card_display",
    "paperdana_bg_texture",
    "paperdana_bg_texture_last_active",
    "paperdana_bg_texture_scope_off",
    "paperdana_bg_texture_strength",
    "paperdana_detail_content_width",
    "paperdana_list_width",
    "paperdana_sheet_width",
    "paperdana_list_row_height",
    "paperdana_mini_rail",
    "paperdana_mini_rail_btn",
    "paperdana_sheet_columns",
    "paperdana_right_sidebar_full_w",
    "pd_rail_button_settings",
    "pd_rail_lower_buttons",
    "paperdana_topbar_mode",
    "paperdana_tabbar_hidden",
    "paperdana_tabbar_label_mode",
    "paperdana_brand_wordmark",
    "paperdana_library_radius",
    "paperdana_reader_auto_notes",
    "paperdana_shelf_dblclick_action",
    "paperdana_autotag_pdf_citation",
    "paperdana_shortcut_edit_meta_m",
    "paperdana_swap_citation_shortcuts",
})

MAX_PREF_VALUE_LEN = 8192


def get_host_display_prefs_path() -> Path:
    """운영·테스트 환경에 맞는 host_display_prefs.json 경로를 반환한다."""
    env_override = (os.environ.get("PAPERDANA_HOST_DISPLAY_PREFS_FILE") or "").strip()
    if env_override:
        p = Path(env_override)
        p.parent.mkdir(parents=True, exist_ok=True)
        return p
    iso_dir = get_test_isolation_dir()
    if iso_dir is not None:
        return iso_dir / "host_display_prefs.json"
    HOST_CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    return HOST_CONFIG_DIR / "host_display_prefs.json"


def _normalize_pref_value(value: Any) -> Optional[str]:
    """허용된 표시 설정 값을 localStorage 호환 문자열로 정규화한다. None 이면 키 삭제."""
    if value is None:
        return None
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (dict, list)):
        text = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    else:
        text = str(value)
    if len(text) > MAX_PREF_VALUE_LEN:
        raise ValueError("표시 설정 값이 최대 길이를 초과했습니다.")
    return text


def _sanitize_prefs_dict(raw_prefs: Any) -> Dict[str, str]:
    if not isinstance(raw_prefs, dict):
        return {}
    clean: Dict[str, str] = {}
    for k, v in raw_prefs.items():
        if k not in HOST_DISPLAY_PREF_KEYS or v is None:
            continue
        try:
            norm = _normalize_pref_value(v)
        except ValueError:
            continue
        if norm is not None:
            clean[k] = norm
    return clean


def load_host_display_prefs() -> Dict[str, Any]:
    """본체 PC 표시 설정과 최종 갱신 시각을 반환한다."""
    with _prefs_lock:
        path = get_host_display_prefs_path()
        if not path.is_file():
            return {"updated_at": 0.0, "prefs": {}}
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except Exception as err:
            logger.warning("[HostDisplayPrefs] read failed (%s): %s", path.name, err)
            return {"updated_at": 0.0, "prefs": {}}
        if not isinstance(data, dict):
            return {"updated_at": 0.0, "prefs": {}}
        try:
            updated_at = float(data.get("updated_at") or 0.0)
        except (TypeError, ValueError):
            updated_at = 0.0
        prefs = _sanitize_prefs_dict(data.get("prefs"))
        return {"updated_at": updated_at, "prefs": prefs}


def save_host_display_prefs(patch: Dict[str, Any], *, replace: bool = False) -> Dict[str, Any]:
    """본체 PC 표시 설정 patch 를 검증 후 원자적으로 저장한다."""
    if not isinstance(patch, dict):
        raise ValueError("표시 설정은 JSON 객체여야 합니다.")

    with _prefs_lock:
        path = get_host_display_prefs_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        current = {} if replace else load_host_display_prefs().get("prefs", {})
        merged = dict(current)
        changed = bool(replace)

        for k, v in patch.items():
            if k not in HOST_DISPLAY_PREF_KEYS:
                continue
            norm = _normalize_pref_value(v)
            if norm is None:
                if k in merged:
                    merged.pop(k, None)
                    changed = True
            elif merged.get(k) != norm:
                merged[k] = norm
                changed = True

        existing_ts = 0.0
        if path.is_file():
            try:
                existing_ts = float(json.loads(path.read_text(encoding="utf-8")).get("updated_at") or 0.0)
            except Exception as err:
                logger.debug("[HostDisplayPrefs] existing timestamp read skipped: %s", err)

        if not changed and path.is_file():
            return {"updated_at": existing_ts, "prefs": merged}

        now_ts = max(time.time(), existing_ts + 0.001)
        payload = {"updated_at": round(now_ts, 3), "prefs": merged}

        fd, tmp_name = tempfile.mkstemp(prefix=".host_display_prefs_", suffix=".tmp", dir=str(path.parent))
        tmp_path = Path(tmp_name)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                json.dump(payload, fh, ensure_ascii=False, indent=2)
            os.replace(tmp_path, path)
        finally:
            if tmp_path.exists():
                try:
                    tmp_path.unlink()
                except OSError as err:
                    logger.debug("[HostDisplayPrefs] temp cleanup skipped: %s", err)

        return payload
