"""Paperdana 설정 묶음(설정 탭 기준 4계층) 내보내기 · 미리보기 · 가져오기 서비스 (A5)."""
import logging
from copy import deepcopy
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple
from uuid import uuid4

from backend.db.system_repo import (
    DEFAULT_SETTINGS,
    get_all_settings,
    is_library_setup_completed,
    save_settings,
)
from backend.server_config import load_server_config
from backend.version import __version__

logger = logging.getLogger("paperdana.settings_bundle")

BUNDLE_EXPORT_TYPE = "settings_bundle"
BUNDLE_VERSION = 1

# 1. 화면 보기 (panelDisplay): 브라우저 UI/보기 설정 + 최근 추가 강조 DB 규칙
DISPLAY_LOCAL_KEYS: Tuple[str, ...] = (
    "paperdana_theme",
    "paperdana_theme_style",
    "paperdana_theme_style_light",
    "paperdana_theme_style_dark",
    "paperdana_dark_thumbnail_invert",
    "paperdana_marker_palette",
    "paperdana_bg_texture",
    "paperdana_bg_texture_strength",
    "paperdana_bg_texture_scope_off",
    "paperdana_view_layout",
    "paperdana_card_size",
    "paperdana_thumbnail_height",
    "paperdana_card_display",
    "paperdana_list_width",
    "paperdana_list_row_height",
    "paperdana_sheet_width",
    "paperdana_sheet_columns",
    "paperdana_detail_content_width",
    "paperdana_default_sort",
    "paperdana_search_scope",
    "paperdana_sidebar_stage",
    "paperdana_right_sidebar_stage",
    "paperdana_right_sidebar_hidden",
    "paperdana_auto_expand_right_sidebar",
    "paperdana_mini_rail",
    "paperdana_mini_rail_btn",
    "paperdana_right_sidebar_full_w",
    "pd_rail_button_settings",
    "pd_rail_lower_buttons",
    "paperdana_topbar_mode",
    "paperdana_tabbar_hidden",
    "paperdana_tabbar_label_mode",
    "paperdana_reader_auto_notes",
    "paperdana_shelf_dblclick_action",
    "paperdana_reader_dock_collapsed",
    "paperdana_shortcut_edit_meta_m",
    "paperdana_swap_citation_shortcuts",
    "paperdana_autotag_pdf_citation",
)
DISPLAY_LOCAL_KEY_SET = frozenset(DISPLAY_LOCAL_KEYS)

DISPLAY_VAULT_KEYS: Tuple[str, ...] = (
    "highlight_recent_papers",
    "recent_papers_threshold",
)

# 2. 서재 규칙 (panelLibrary)
LIBRARY_VAULT_KEYS: Tuple[str, ...] = (
    "include_subcollections",
    "hidden_papers_mode",
    "marker_labels",
    "custom_citation_formats",
    "active_citation_format",
    "custom_filename_formats",
    "active_filename_format",
    "attachment_limit_warning_mb",
    "attachment_limit_block_mb",
    "recent_read_days",
)

# 3. 데이터 관리 (panelData)
DATA_SERVER_KEYS: Tuple[str, ...] = (
    "fulltext_index_enabled",
)

# 4. 애플리케이션 (panelServer)
APP_SERVER_KEYS: Tuple[str, ...] = (
    "server_port",
    "allow_lan_direct",
    "allow_remote_no_auth",
    "allowed_hosts",
    "use_custom_update_repo",
    "update_repo",
    "telemetry_enabled",
    "open_in_app_window",
    "close_behavior",
)
APP_VAULT_KEYS: Tuple[str, ...] = (
    "always_rescan_refresh",
)
APP_LOCAL_KEYS: Tuple[str, ...] = (
    "paperdana_brand_wordmark",
    "paperdana_library_radius",
)

CLIENT_LOCAL_KEY_SET = DISPLAY_LOCAL_KEY_SET | frozenset(APP_LOCAL_KEYS)

# 어떤 경우에도 묶음 파일에 포함하지 않는 민감·기기/서재 종속 키
SENSITIVE_EXCLUDED_KEYS = frozenset({
    "access_token",
    "access_keys",
    "key_pepper",
    "admin_token_gen",
    "refresh_token",
    "github_token",
    "nl_api_key",
    "machine_id",
    "revoked_devices",
    "telemetry_id",
    "telemetry_last_ping_date",
    "default_libraries_dir",
    "addons",
    "addon_settings",
    "custom_addon_repos",
    "remote_archive_mode",
    "role_permissions",
    "dedicated_server_mode",
    "shared_library_ids",
    "shared_libraries_migrated",
    "library_name",
    "library_change_seq",
    "has_access_token",
    "has_github_token",
    "has_nl_api_key",
    "read_only",
    "paperdana_admin_token",
    "paperdana_device_id",
    "paperdana_active_lib_id",
    "paperdana_active_lib_path",
    "paperdana_current_lib_name",
    "paperdana_vault_epoch",
    "paperdana_expanded_collections",
})

_DISPLAY_LABELS: Dict[str, str] = {
    "paperdana_theme": "테마",
    "paperdana_theme_style": "세부 테마 스타일",
    "paperdana_theme_style_light": "라이트 스타일",
    "paperdana_theme_style_dark": "다크 스타일",
    "paperdana_dark_thumbnail_invert": "다크 썸네일 색상 반전",
    "paperdana_marker_palette": "마커 색상 스타일",
    "paperdana_bg_texture": "배경 질감",
    "paperdana_bg_texture_strength": "배경 질감 강도",
    "paperdana_bg_texture_scope_off": "배경 질감 적용 표면",
    "paperdana_view_layout": "서가 보기 방식",
    "paperdana_card_size": "카드 크기",
    "paperdana_thumbnail_height": "썸네일 비율",
    "paperdana_card_display": "카드 표시 항목",
    "paperdana_list_width": "리스트형 너비",
    "paperdana_list_row_height": "줄 높이",
    "paperdana_sheet_width": "시트형 너비",
    "paperdana_sheet_columns": "시트형 열 구성",
    "paperdana_detail_content_width": "상세 화면 너비",
    "paperdana_default_sort": "기본 정렬",
    "paperdana_search_scope": "검색 범위",
    "paperdana_sidebar_stage": "왼쪽 사이드바",
    "paperdana_right_sidebar_stage": "오른쪽 사이드바",
    "paperdana_right_sidebar_hidden": "오른쪽 사이드바 숨김",
    "paperdana_auto_expand_right_sidebar": "오른쪽 사이드바 자동 펼치기",
    "paperdana_mini_rail": "미니 사이드바 너비",
    "paperdana_mini_rail_btn": "미니 사이드바 버튼 크기",
    "paperdana_right_sidebar_full_w": "오른쪽 사이드바 너비",
    "pd_rail_button_settings": "미니 레일 버튼 구성",
    "pd_rail_lower_buttons": "미니 레일 하단 버튼",
    "paperdana_topbar_mode": "상단 도킹바 표시",
    "paperdana_tabbar_hidden": "하단 탭 바 상태",
    "paperdana_tabbar_label_mode": "하단 탭 표기",
    "paperdana_reader_auto_notes": "PDF 메모창 자동 열림",
    "paperdana_shelf_dblclick_action": "서가 항목 더블클릭",
    "paperdana_reader_dock_collapsed": "PDF 도구바 접기",
    "paperdana_shortcut_edit_meta_m": "M 키 서지 편집 단축키",
    "paperdana_swap_citation_shortcuts": "인용 복사 단축키 전환",
    "paperdana_autotag_pdf_citation": "PDF 인용 자동 표기",
    "highlight_recent_papers": "최근 추가된 글 강조",
    "recent_papers_threshold": "최근 추가 기준 시간",
}

_LIBRARY_LABELS: Dict[str, str] = {
    "include_subcollections": "하위 컬렉션 포함",
    "hidden_papers_mode": "숨긴 글 표시",
    "marker_labels": "마커 라벨",
    "custom_citation_formats": "인용 형식",
    "active_citation_format": "기본 인용 형식",
    "custom_filename_formats": "파일 이름 형식",
    "active_filename_format": "기본 파일 이름 형식",
    "attachment_limit_warning_mb": "첨부 용량 경고 기준",
    "attachment_limit_block_mb": "첨부 용량 불가 기준",
    "recent_read_days": "최근 읽음 시간 기준",
}

_DATA_LABELS: Dict[str, str] = {
    "fulltext_index_enabled": "PDF 본문 색인",
}

_APP_LABELS: Dict[str, str] = {
    "server_port": "서버 포트",
    "allow_lan_direct": "같은 네트워크 접속",
    "allow_remote_no_auth": "비밀번호 요구",
    "allowed_hosts": "허용 도메인",
    "use_custom_update_repo": "커스텀 업데이트 저장소",
    "update_repo": "업데이트 저장소 주소",
    "telemetry_enabled": "익명 사용 통계",
    "open_in_app_window": "실행 창 방식",
    "close_behavior": "창 닫기 동작",
    "always_rescan_refresh": "새로고침 시 스캔",
    "paperdana_brand_wordmark": "로고 글꼴",
    "paperdana_library_radius": "서가 항목 모서리",
}

_MARKER_KEYS: Tuple[str, ...] = (
    "star", "heart", "circle", "cross", "check", "memo", "attachment", "missing"
)

_THEME_STYLE_LABELS: Dict[str, str] = {
    "latte": "다나 & 페퍼 - 라떼",
    "dana": "다나 & 페퍼 - 레드",
    "solarized": "솔라라이즈드",
    "clean": "클린 모던",
    "obsidian": "옵시디언 차콜",
}

_DISPLAY_VALUE_MAPS: Dict[str, Dict[str, str]] = {
    "paperdana_theme": {"light": "라이트", "solarized-light": "라이트", "dark": "다크", "solarized-dark": "다크"},
    "paperdana_theme_style": _THEME_STYLE_LABELS,
    "paperdana_theme_style_light": _THEME_STYLE_LABELS,
    "paperdana_theme_style_dark": _THEME_STYLE_LABELS,
    "paperdana_dark_thumbnail_invert": {"true": "켜기", "false": "끄기"},
    "paperdana_marker_palette": {"colorful": "컬러풀", "theme": "테마 색상"},
    "paperdana_bg_texture": {
        "none": "없음",
        "gray-texture": "잔결 종이",
        "white-paper": "주름진 종이",
        "mulberry-paper": "닥나무 종이",
        "soft-plaster": "부드러운 석고",
    },
    "paperdana_bg_texture_strength": {"weak": "약하게", "normal": "보통", "strong": "진하게"},
    "paperdana_view_layout": {"card": "카드형", "list": "리스트형", "sheet": "시트형"},
    "paperdana_card_size": {"small": "S", "medium": "M", "large": "L", "xlarge": "XL"},
    "paperdana_thumbnail_height": {"small": "낮음", "medium": "보통", "large": "정사각", "xlarge": "높음"},
    "paperdana_list_width": {"small": "S", "medium": "M", "large": "L", "xlarge": "XL"},
    "paperdana_list_row_height": {"small": "좁게", "medium": "보통", "large": "넓게", "xlarge": "더 넓게"},
    "paperdana_sheet_width": {"small": "S", "medium": "M", "large": "L", "xlarge": "XL"},
    "paperdana_detail_content_width": {"narrow": "좁게", "medium": "보통", "wide": "넓게", "full": "더 넓게"},
    "paperdana_default_sort": {
        "year_desc": "발행연도 (최신순)",
        "year_asc": "발행연도 (과거순)",
        "title": "제목 (A→Z)",
        "title_desc": "제목 (Z→A)",
        "author": "저자 (A→Z)",
        "author_desc": "저자 (Z→A)",
        "journal": "학술지 (A→Z)",
        "journal_desc": "학술지 (Z→A)",
    },
    "paperdana_search_scope": {"meta": "서지만 검색", "all": "본문도 검색"},
    "paperdana_sidebar_stage": {"1": "전체", "2": "축소", "3": "숨김"},
    "paperdana_right_sidebar_stage": {"1": "전체", "2": "미니", "3": "숨김"},
    "paperdana_auto_expand_right_sidebar": {"true": "자동 펼침", "false": "수동"},
    "paperdana_topbar_mode": {"off": "끄기", "auto": "자동", "on": "켜기"},
    "paperdana_tabbar_hidden": {"true": "숨김", "false": "기본"},
    "paperdana_tabbar_label_mode": {"full": "전체", "compact": "간략", "icon": "아이콘만"},
    "paperdana_reader_auto_notes": {"true": "자동 열림", "false": "닫힘"},
    "paperdana_shelf_dblclick_action": {"read": "바로 열람", "detail": "상세 보기"},
    "paperdana_shortcut_edit_meta_m": {"true": "켜기", "false": "끄기"},
    "paperdana_swap_citation_shortcuts": {"true": "켜기", "false": "끄기"},
    "paperdana_autotag_pdf_citation": {"true": "켜기", "false": "끄기"},
}

_LIBRARY_RADIUS_LABELS: Dict[str, str] = {
    "none": "없음",
    "default": "기본",
    "large": "크게",
    "xlarge": "더 크게",
}

_RECENT_READ_DAYS_LABELS: Dict[int, str] = {
    0: "전체",
    1: "1일",
    7: "1주",
    30: "1개월",
}


def _format_display_preview_value(key: str, val: Any) -> str:
    if key == "highlight_recent_papers":
        return "켜기" if val else "끄기"
    if key == "recent_papers_threshold":
        try:
            sec = int(val)
            if sec < 3600:
                return f"{max(1, round(sec / 60))}분"
            if sec < 86400:
                return f"{max(1, round(sec / 3600))}시간"
            return f"{max(1, round(sec / 86400))}일"
        except (ValueError, TypeError):
            return "변경"
    if key in (
        "paperdana_card_display",
        "paperdana_sheet_columns",
        "paperdana_bg_texture_scope_off",
        "pd_rail_button_settings",
        "pd_rail_lower_buttons",
    ):
        return "사용자 구성"
    val_map = _DISPLAY_VALUE_MAPS.get(key)
    if val_map is not None:
        return val_map.get(str(val), "변경")
    return "변경"


def sanitize_client_values(raw: Any, allowed_keys: Tuple[str, ...]) -> Dict[str, str]:
    """허용된 브라우저 localStorage 키만 문자열로 정제하여 반환합니다."""
    if not isinstance(raw, dict):
        return {}
    cleaned: Dict[str, str] = {}
    for key in allowed_keys:
        if key not in raw:
            continue
        val = raw[key]
        if val is None:
            continue
        if isinstance(val, bool):
            text = "true" if val else "false"
        elif isinstance(val, (int, float)):
            text = str(val)
        elif isinstance(val, str):
            text = val
        else:
            continue
        if len(text) > 16384:
            continue
        cleaned[key] = text

    return cleaned


def _normalize_format_list(raw_list: Any) -> List[Dict[str, str]]:
    if not isinstance(raw_list, list):
        return []
    out: List[Dict[str, str]] = []
    seen_names = set()
    for item in raw_list:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()
        if not name or name in seen_names:
            continue
        seen_names.add(name)
        fmt_id = str(item.get("id") or "").strip()
        template = str(item.get("template") or "")
        out.append({"id": fmt_id, "name": name, "template": template})
    return out


def merge_named_formats(
    existing_list: Any,
    incoming_list: Any,
    existing_active: Any = None,
    incoming_active: Any = None,
    default_active_id: str = "preset_default",
    id_prefix: str = "custom",
) -> Dict[str, Any]:
    """이름(name) 기준으로 인용·파일명 형식을 병합합니다."""
    existing = _normalize_format_list(existing_list)
    incoming = _normalize_format_list(incoming_list)

    merged: List[Dict[str, str]] = [deepcopy(item) for item in existing]
    used_ids = {item["id"] for item in merged if item.get("id")}
    by_name: Dict[str, int] = {item["name"]: idx for idx, item in enumerate(merged)}

    id_map: Dict[str, str] = {}
    added_names: List[str] = []
    updated_names: List[str] = []
    unchanged_matched = 0

    for inc in incoming:
        inc_id = inc["id"]
        name = inc["name"]
        template = inc["template"]

        if name in by_name:
            target = merged[by_name[name]]
            target_id = target["id"] or f"{id_prefix}_{uuid4().hex[:8]}"
            target["id"] = target_id
            used_ids.add(target_id)
            if target["template"] != template:
                target["template"] = template
                updated_names.append(name)
            else:
                unchanged_matched += 1
            if inc_id:
                id_map[inc_id] = target_id
        else:
            candidate = inc_id if (inc_id and not inc_id.startswith("preset_") and inc_id not in used_ids) else ""
            new_id = candidate or f"{id_prefix}_{uuid4().hex[:8]}"
            while new_id in used_ids:
                new_id = f"{id_prefix}_{uuid4().hex[:8]}"
            used_ids.add(new_id)
            merged.append({"id": new_id, "name": name, "template": template})
            by_name[name] = len(merged) - 1
            added_names.append(name)
            if inc_id:
                id_map[inc_id] = new_id

    merged_ids = {item["id"] for item in merged}
    inc_act = str(incoming_active or "").strip()
    cur_act = str(existing_active or default_active_id).strip() or default_active_id

    if inc_act in id_map:
        next_active = id_map[inc_act]
    elif inc_act.startswith("preset_"):
        next_active = inc_act
    elif inc_act and inc_act in merged_ids:
        next_active = inc_act
    else:
        next_active = cur_act if (cur_act.startswith("preset_") or cur_act in merged_ids) else default_active_id

    preserved_count = max(0, len(existing) - len(updated_names) - unchanged_matched)
    return {
        "formats": merged,
        "active_id": next_active,
        "added_names": added_names,
        "updated_names": updated_names,
        "kept_count": preserved_count + unchanged_matched,
    }


def _sanitize_display_section(raw: Any) -> Dict[str, Any]:
    if not isinstance(raw, dict):
        return {}
    cleaned = dict(sanitize_client_values(raw, DISPLAY_LOCAL_KEYS))

    if "highlight_recent_papers" in raw:
        cleaned["highlight_recent_papers"] = bool(raw["highlight_recent_papers"])

    if "recent_papers_threshold" in raw:
        try:
            sec = int(raw["recent_papers_threshold"])
            if sec > 0:
                cleaned["recent_papers_threshold"] = sec
        except (ValueError, TypeError) as err:
            logger.debug("[SettingsBundle] skip invalid recent_papers_threshold: %s", err)

    return cleaned


def _sanitize_library_section(raw: Any) -> Dict[str, Any]:
    if not isinstance(raw, dict):
        return {}
    cleaned: Dict[str, Any] = {}

    if "include_subcollections" in raw:
        cleaned["include_subcollections"] = bool(raw["include_subcollections"])

    if "hidden_papers_mode" in raw:
        mode = str(raw["hidden_papers_mode"] or "off")
        cleaned["hidden_papers_mode"] = mode if mode in ("off", "show", "only") else "off"

    if isinstance(raw.get("marker_labels"), dict):
        base_markers = deepcopy(DEFAULT_SETTINGS["marker_labels"])
        for mk in _MARKER_KEYS:
            if mk in raw["marker_labels"]:
                base_markers[mk] = str(raw["marker_labels"][mk] or "")
        cleaned["marker_labels"] = base_markers

    if "custom_citation_formats" in raw:
        cleaned["custom_citation_formats"] = _normalize_format_list(raw["custom_citation_formats"])
    if "active_citation_format" in raw:
        cleaned["active_citation_format"] = str(raw.get("active_citation_format") or "preset_default")

    if "custom_filename_formats" in raw:
        cleaned["custom_filename_formats"] = _normalize_format_list(raw["custom_filename_formats"])
    if "active_filename_format" in raw:
        cleaned["active_filename_format"] = str(raw.get("active_filename_format") or "preset_default")

    if "attachment_limit_warning_mb" in raw:
        try:
            warn = int(raw["attachment_limit_warning_mb"])
            if 10 <= warn <= 500:
                cleaned["attachment_limit_warning_mb"] = warn
        except (ValueError, TypeError) as err:
            logger.debug("[SettingsBundle] skip invalid attachment_limit_warning_mb: %s", err)

    if "attachment_limit_block_mb" in raw:
        try:
            block = int(raw["attachment_limit_block_mb"])
            if 10 <= block <= 500:
                cleaned["attachment_limit_block_mb"] = block
        except (ValueError, TypeError) as err:
            logger.debug("[SettingsBundle] skip invalid attachment_limit_block_mb: %s", err)

    if (
        "attachment_limit_warning_mb" in cleaned
        and "attachment_limit_block_mb" in cleaned
        and cleaned["attachment_limit_warning_mb"] >= cleaned["attachment_limit_block_mb"]
    ):
        raise ValueError("첨부 파일 경고 기준 용량은 불가 기준 용량 미만이어야 합니다.")

    if "recent_read_days" in raw:
        try:
            days = int(raw["recent_read_days"])
            if days in (0, 1, 7, 30):
                cleaned["recent_read_days"] = days
        except (ValueError, TypeError) as err:
            logger.debug("[SettingsBundle] skip invalid recent_read_days: %s", err)

    return cleaned


def _sanitize_data_section(raw: Any) -> Dict[str, Any]:
    if not isinstance(raw, dict):
        return {}
    cleaned: Dict[str, Any] = {}
    if "fulltext_index_enabled" in raw:
        cleaned["fulltext_index_enabled"] = bool(raw["fulltext_index_enabled"])

    return cleaned


def _sanitize_application_section(raw: Any) -> Dict[str, Any]:
    if not isinstance(raw, dict):
        return {}
    cleaned: Dict[str, Any] = dict(sanitize_client_values(raw, APP_LOCAL_KEYS))

    if "server_port" in raw:
        try:
            port = int(raw["server_port"])
            if not (1024 <= port <= 65535):
                raise ValueError("서버 포트는 1024에서 65535 사이여야 합니다.")
            cleaned["server_port"] = port
        except ValueError:
            raise
        except TypeError:
            raise ValueError("서버 포트는 유효한 정수여야 합니다.")

    for bool_key in ("allow_lan_direct", "allow_remote_no_auth", "use_custom_update_repo", "telemetry_enabled", "open_in_app_window"):
        if bool_key in raw:
            cleaned[bool_key] = bool(raw[bool_key])
    if "close_behavior" in raw:
        from backend.server_config import sanitize_close_behavior
        cleaned["close_behavior"] = sanitize_close_behavior(raw["close_behavior"])

    if "update_repo" in raw:
        from backend.server_config import sanitize_github_repo
        cleaned["update_repo"] = sanitize_github_repo(raw["update_repo"])

    if "allowed_hosts" in raw:
        raw_hosts = raw["allowed_hosts"]
        if isinstance(raw_hosts, list):
            hosts = [str(h).strip() for h in raw_hosts if str(h).strip()]
        else:
            hosts = [h.strip() for h in str(raw_hosts or "").replace("\n", ",").split(",") if h.strip()]
        cleaned["allowed_hosts"] = hosts

    if "always_rescan_refresh" in raw:
        cleaned["always_rescan_refresh"] = "on" if str(raw["always_rescan_refresh"]) == "on" else "off"

    return cleaned


def build_settings_bundle(
    include_display: bool = True,
    include_library: bool = True,
    include_data: bool = False,
    include_application: bool = False,
    client_values: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """선택한 설정 탭 기준으로 묶음 JSON 객체를 생성합니다."""
    if not any((include_display, include_library, include_data, include_application)):
        raise ValueError("내보낼 설정 탭을 하나 이상 선택해주세요.")

    current_all = get_all_settings()
    current_srv = load_server_config()
    sections: Dict[str, Any] = {}

    if include_display:
        display_payload = dict(sanitize_client_values(client_values or {}, DISPLAY_LOCAL_KEYS))
        for key in DISPLAY_VAULT_KEYS:
            if key in SENSITIVE_EXCLUDED_KEYS:
                continue
            val = current_all.get(key, DEFAULT_SETTINGS.get(key))
            display_payload[key] = deepcopy(val)
        sections["display"] = display_payload

    if include_library:
        library_payload: Dict[str, Any] = {}
        for key in LIBRARY_VAULT_KEYS:
            if key in SENSITIVE_EXCLUDED_KEYS:
                continue
            val = current_all.get(key, DEFAULT_SETTINGS.get(key))
            library_payload[key] = deepcopy(val)
        sections["library"] = library_payload

    if include_data:
        data_payload: Dict[str, Any] = {}
        for key in DATA_SERVER_KEYS:
            if key in SENSITIVE_EXCLUDED_KEYS:
                continue
            if key in current_srv:
                data_payload[key] = deepcopy(current_srv[key])
        sections["data"] = data_payload

    if include_application:
        app_payload: Dict[str, Any] = {}
        for key in APP_SERVER_KEYS:
            if key in SENSITIVE_EXCLUDED_KEYS:
                continue
            if key in current_srv:
                app_payload[key] = deepcopy(current_srv[key])
        for key in APP_VAULT_KEYS:
            if key in SENSITIVE_EXCLUDED_KEYS:
                continue
            val = current_all.get(key, DEFAULT_SETTINGS.get(key))
            app_payload[key] = deepcopy(val)
        app_payload.update(sanitize_client_values(client_values or {}, APP_LOCAL_KEYS))
        sections["application"] = app_payload

    return {
        "paperdana_export_type": BUNDLE_EXPORT_TYPE,
        "bundle_version": BUNDLE_VERSION,
        "exported_at": datetime.now(timezone.utc).replace(microsecond=0).isoformat(),
        "app_version": __version__,
        "sections": sections,
    }


def validate_bundle_payload(bundle: Any) -> Dict[str, Any]:
    """가져온 설정 묶음 JSON의 형식과 버전을 검증하고 정제된 sections를 반환합니다."""
    if not isinstance(bundle, dict):
        raise ValueError("올바른 Paperdana 설정 묶음 파일이 아닙니다.")
    if bundle.get("paperdana_export_type") != BUNDLE_EXPORT_TYPE:
        raise ValueError("Paperdana 설정 묶음 파일이 아닙니다.")
    version = bundle.get("bundle_version")
    if version != BUNDLE_VERSION:
        raise ValueError(f"지원하지 않는 설정 묶음 버전입니다. (v{version})")

    raw_sections = bundle.get("sections")
    if not isinstance(raw_sections, dict):
        raise ValueError("설정 묶음에 sections 데이터가 없습니다.")

    sanitized_sections: Dict[str, Any] = {}
    if isinstance(raw_sections.get("display"), dict):
        sanitized_sections["display"] = _sanitize_display_section(raw_sections["display"])
    if isinstance(raw_sections.get("library"), dict):
        sanitized_sections["library"] = _sanitize_library_section(raw_sections["library"])
    if isinstance(raw_sections.get("data"), dict):
        sanitized_sections["data"] = _sanitize_data_section(raw_sections["data"])
    if isinstance(raw_sections.get("application"), dict):
        sanitized_sections["application"] = _sanitize_application_section(raw_sections["application"])

    if not sanitized_sections:
        raise ValueError("가져올 수 있는 설정 항목이 없습니다.")

    return {
        "bundle_version": version,
        "exported_at": str(bundle.get("exported_at") or ""),
        "app_version": str(bundle.get("app_version") or ""),
        "sections": sanitized_sections,
    }


def preview_settings_bundle(
    bundle: Any,
    current_client_values: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """설정 묶음 적용 전 탭별 변경 요약과 경고를 계산합니다 (상태를 변경하지 않음)."""
    validated = validate_bundle_payload(bundle)
    sections = validated["sections"]
    current_settings = get_all_settings()
    current_srv = load_server_config()
    cur_display_local = sanitize_client_values(current_client_values or {}, DISPLAY_LOCAL_KEYS)
    cur_app_local = sanitize_client_values(current_client_values or {}, APP_LOCAL_KEYS)

    # 1. 화면 보기
    display_summary: Dict[str, Any] = {"available": False, "changed_keys": [], "unchanged_count": 0, "changes": []}
    if "display" in sections:
        inc = sections["display"]
        display_summary["available"] = True
        changes: List[Dict[str, str]] = []
        unchanged = 0
        for key in DISPLAY_LOCAL_KEYS:
            if key not in inc:
                continue
            if cur_display_local.get(key) != inc[key]:
                changes.append({"key": key, "label": _DISPLAY_LABELS.get(key, key), "summary": _format_display_preview_value(key, inc[key])})
            else:
                unchanged += 1
        for key in DISPLAY_VAULT_KEYS:
            if key not in inc:
                continue
            if current_settings.get(key) != inc[key]:
                changes.append({"key": key, "label": _DISPLAY_LABELS.get(key, key), "summary": _format_display_preview_value(key, inc[key])})
            else:
                unchanged += 1
        display_summary["changed_keys"] = [c["key"] for c in changes]
        display_summary["unchanged_count"] = unchanged
        display_summary["changes"] = changes

    # 2. 서재 규칙
    library_summary: Dict[str, Any] = {"available": False, "changed_keys": [], "unchanged_count": 0, "changes": []}
    if "library" in sections:
        inc = sections["library"]
        library_summary["available"] = True
        changes = []
        unchanged = 0

        if "custom_citation_formats" in inc or "active_citation_format" in inc:
            cite_merge = merge_named_formats(
                current_settings.get("custom_citation_formats", []),
                inc.get("custom_citation_formats", []),
                current_settings.get("active_citation_format", "preset_default"),
                inc.get("active_citation_format"),
                "preset_default",
                "custom",
            )
            library_summary["citation_merge"] = cite_merge
            if cite_merge["added_names"] or cite_merge["updated_names"]:
                parts = []
                if cite_merge["added_names"]:
                    parts.append(f"추가 {len(cite_merge['added_names'])}")
                if cite_merge["updated_names"]:
                    parts.append(f"갱신 {len(cite_merge['updated_names'])}")
                changes.append({"key": "custom_citation_formats", "label": _LIBRARY_LABELS["custom_citation_formats"], "summary": " · ".join(parts)})
            else:
                unchanged += 1
            if "active_citation_format" in inc:
                if cite_merge["active_id"] != current_settings.get("active_citation_format", "preset_default"):
                    changes.append({"key": "active_citation_format", "label": _LIBRARY_LABELS["active_citation_format"], "summary": "활성 형식 변경"})
                else:
                    unchanged += 1

        if "custom_filename_formats" in inc or "active_filename_format" in inc:
            fn_merge = merge_named_formats(
                current_settings.get("custom_filename_formats", []),
                inc.get("custom_filename_formats", []),
                current_settings.get("active_filename_format", "preset_default"),
                inc.get("active_filename_format"),
                "preset_default",
                "fn",
            )
            library_summary["filename_merge"] = fn_merge
            if fn_merge["added_names"] or fn_merge["updated_names"]:
                parts = []
                if fn_merge["added_names"]:
                    parts.append(f"추가 {len(fn_merge['added_names'])}")
                if fn_merge["updated_names"]:
                    parts.append(f"갱신 {len(fn_merge['updated_names'])}")
                changes.append({"key": "custom_filename_formats", "label": _LIBRARY_LABELS["custom_filename_formats"], "summary": " · ".join(parts)})
            else:
                unchanged += 1
            if "active_filename_format" in inc:
                if fn_merge["active_id"] != current_settings.get("active_filename_format", "preset_default"):
                    changes.append({"key": "active_filename_format", "label": _LIBRARY_LABELS["active_filename_format"], "summary": "활성 형식 변경"})
                else:
                    unchanged += 1

        for key in LIBRARY_VAULT_KEYS:
            if key in ("custom_citation_formats", "active_citation_format", "custom_filename_formats", "active_filename_format"):
                continue
            if key not in inc:
                continue
            if current_settings.get(key) != inc[key]:
                if key == "recent_read_days":
                    val_text = _RECENT_READ_DAYS_LABELS.get(int(inc[key]), "변경")
                else:
                    val_text = "변경"
                changes.append({"key": key, "label": _LIBRARY_LABELS.get(key, key), "summary": val_text})
            else:
                unchanged += 1

        library_summary["changed_keys"] = [c["key"] for c in changes]
        library_summary["unchanged_count"] = unchanged
        library_summary["changes"] = changes

    # 3. 데이터 관리
    data_summary: Dict[str, Any] = {"available": False, "changed_keys": [], "unchanged_count": 0, "changes": []}
    if "data" in sections:
        inc = sections["data"]
        data_summary["available"] = True
        changes = []
        unchanged = 0
        for key in DATA_SERVER_KEYS:
            if key not in inc:
                continue
            if current_srv.get(key) != inc[key]:
                val_label = "켜짐" if inc[key] else "꺼짐"
                changes.append({"key": key, "label": _DATA_LABELS.get(key, key), "summary": val_label})
            else:
                unchanged += 1
        data_summary["changed_keys"] = [c["key"] for c in changes]
        data_summary["unchanged_count"] = unchanged
        data_summary["changes"] = changes

    # 4. 애플리케이션
    app_summary: Dict[str, Any] = {"available": False, "changed_keys": [], "unchanged_count": 0, "changes": [], "warnings": []}
    if "application" in sections:
        inc = sections["application"]
        app_summary["available"] = True
        changes = []
        unchanged = 0
        warnings: List[str] = []

        for key in APP_SERVER_KEYS:
            if key not in inc:
                continue
            if current_srv.get(key) != inc[key]:
                if key == "open_in_app_window":
                    summary_text = "독립 앱 창" if inc[key] else "브라우저 탭"
                elif key == "close_behavior":
                    summary_text = "트레이 상주" if inc[key] == "tray" else "완전 종료"
                else:
                    summary_text = "변경"
                changes.append({"key": key, "label": _APP_LABELS.get(key, key), "summary": summary_text})
            else:
                unchanged += 1
        for key in APP_VAULT_KEYS:
            if key not in inc:
                continue
            if current_settings.get(key) != inc[key]:
                changes.append({"key": key, "label": _APP_LABELS.get(key, key), "summary": "항상" if inc[key] == "on" else "변경 감지 시"})
            else:
                unchanged += 1
        for key in APP_LOCAL_KEYS:
            if key not in inc:
                continue
            if cur_app_local.get(key) != inc[key]:
                if key == "paperdana_brand_wordmark":
                    summary_text = "페이퍼다나" if inc[key] == "ko" else "Paperdana"
                elif key == "paperdana_library_radius":
                    summary_text = _LIBRARY_RADIUS_LABELS.get(str(inc[key]), "기본")
                else:
                    summary_text = "변경"
                changes.append({"key": key, "label": _APP_LABELS.get(key, key), "summary": summary_text})
            else:
                unchanged += 1

        if inc.get("allow_lan_direct") and not str(current_srv.get("access_token") or "").strip():
            warnings.append("같은 네트워크 접속을 켜려면 보안 비밀번호가 먼저 설정되어 있어야 합니다.")
        if "server_port" in inc and inc["server_port"] != current_srv.get("server_port"):
            warnings.append("서버 포트가 바뀌면 앱 재시작이 필요합니다.")
        if "allow_lan_direct" in inc and bool(inc["allow_lan_direct"]) != bool(current_srv.get("allow_lan_direct")):
            warnings.append("같은 네트워크 접속 설정이 바뀌면 앱 재시작이 필요합니다.")

        app_summary["changed_keys"] = [c["key"] for c in changes]
        app_summary["unchanged_count"] = unchanged
        app_summary["changes"] = changes
        app_summary["warnings"] = warnings

    return {
        "bundle_version": validated["bundle_version"],
        "exported_at": validated["exported_at"],
        "app_version": validated["app_version"],
        "sections_present": list(sections.keys()),
        "display": display_summary,
        "library": library_summary,
        "data": data_summary,
        "application": app_summary,
    }


def apply_settings_bundle(
    bundle: Any,
    apply_display: bool = True,
    apply_library: bool = True,
    apply_data: bool = False,
    apply_application: bool = False,
) -> Dict[str, Any]:
    """검증된 설정 묶음을 선택한 탭별로 저장·적용합니다."""
    validated = validate_bundle_payload(bundle)
    sections = validated["sections"]
    current_settings = get_all_settings()
    current_srv = load_server_config()

    payload_to_save: Dict[str, Any] = {}
    applied_sections: List[str] = []
    client_updates: Dict[str, str] = {}
    cite_merge_result: Optional[Dict[str, Any]] = None
    fn_merge_result: Optional[Dict[str, Any]] = None
    requires_restart = False

    if apply_display and "display" in sections:
        inc = sections["display"]
        client_updates.update(sanitize_client_values(inc, DISPLAY_LOCAL_KEYS))
        has_display_vault = any(k in inc for k in DISPLAY_VAULT_KEYS)
        if has_display_vault:
            if not is_library_setup_completed():
                raise ValueError("서재가 설정되어 있지 않아 일부 화면 보기 규칙을 적용할 수 없습니다.")
            for key in DISPLAY_VAULT_KEYS:
                if key in inc:
                    payload_to_save[key] = inc[key]
        applied_sections.append("display")

    if apply_library and "library" in sections:
        if not is_library_setup_completed():
            raise ValueError("서재가 설정되어 있지 않아 서재 규칙을 적용할 수 없습니다.")
        inc = sections["library"]
        for key in LIBRARY_VAULT_KEYS:
            if key in ("custom_citation_formats", "active_citation_format", "custom_filename_formats", "active_filename_format"):
                continue
            if key in inc:
                payload_to_save[key] = inc[key]

        if "custom_citation_formats" in inc or "active_citation_format" in inc:
            cite_merge_result = merge_named_formats(
                current_settings.get("custom_citation_formats", []),
                inc.get("custom_citation_formats", []),
                current_settings.get("active_citation_format", "preset_default"),
                inc.get("active_citation_format"),
                "preset_default",
                "custom",
            )
            payload_to_save["custom_citation_formats"] = cite_merge_result["formats"]
            if "active_citation_format" in inc:
                payload_to_save["active_citation_format"] = cite_merge_result["active_id"]

        if "custom_filename_formats" in inc or "active_filename_format" in inc:
            fn_merge_result = merge_named_formats(
                current_settings.get("custom_filename_formats", []),
                inc.get("custom_filename_formats", []),
                current_settings.get("active_filename_format", "preset_default"),
                inc.get("active_filename_format"),
                "preset_default",
                "fn",
            )
            payload_to_save["custom_filename_formats"] = fn_merge_result["formats"]
            if "active_filename_format" in inc:
                payload_to_save["active_filename_format"] = fn_merge_result["active_id"]

        if "attachment_limit_warning_mb" in payload_to_save or "attachment_limit_block_mb" in payload_to_save:
            warn = int(payload_to_save.get("attachment_limit_warning_mb", current_settings.get("attachment_limit_warning_mb", 50)))
            block = int(payload_to_save.get("attachment_limit_block_mb", current_settings.get("attachment_limit_block_mb", 100)))
            if warn >= block:
                raise ValueError("첨부 파일 경고 기준 용량은 불가 기준 용량 미만이어야 합니다.")

        applied_sections.append("library")

    if apply_data and "data" in sections:
        inc = sections["data"]
        for key in DATA_SERVER_KEYS:
            if key in inc:
                payload_to_save[key] = inc[key]
        applied_sections.append("data")

    if apply_application and "application" in sections:
        inc = sections["application"]
        for key in APP_SERVER_KEYS:
            if key in inc:
                payload_to_save[key] = inc[key]
        for key in APP_VAULT_KEYS:
            if key in inc and is_library_setup_completed():
                payload_to_save[key] = inc[key]
        client_updates.update(sanitize_client_values(inc, APP_LOCAL_KEYS))

        if "server_port" in inc and inc["server_port"] != current_srv.get("server_port"):
            requires_restart = True
        if "allow_lan_direct" in inc and bool(inc["allow_lan_direct"]) != bool(current_srv.get("allow_lan_direct")):
            requires_restart = True
        applied_sections.append("application")

    updated_settings = save_settings(payload_to_save) if payload_to_save else get_all_settings()

    return {
        "applied_sections": applied_sections,
        "settings": updated_settings,
        "client_values": client_updates,
        "requires_restart": requires_restart,
        "citation_merge": cite_merge_result,
        "filename_merge": fn_merge_result,
    }
