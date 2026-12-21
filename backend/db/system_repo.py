import logging
import os
import re
import time
import json
import shutil
import sqlite3
import uuid
from pathlib import Path
from datetime import datetime
from typing import List, Dict, Any, Optional, Tuple
from contextlib import closing

from backend.config import (
    LIBRARY_ROOT, DB_PATH, DB_BACKUPS_DIR,
    is_library_setup_completed, get_or_create_library_id,
    get_active_library_name, LIBRARY_WRITE_LOCK
)
from backend.db.connection import (
    get_connection, db_session, is_library_read_only,
    BACKUPS_DIR
)
from backend.db.schema import init_db

logger = logging.getLogger("paperdana.system_repo")

# Database Backup & Safety Management
# ---------------------------------------------------------------------------
def format_size(size_bytes: int) -> str:
    if size_bytes < 1024:
        return f"{size_bytes} B"
    elif size_bytes < 1024 * 1024:
        return f"{size_bytes / 1024:.1f} KB"
    else:
        return f"{size_bytes / (1024 * 1024):.2f} MB"

def create_backup(tag: str = "manual") -> Dict[str, Any]:
    """
    Creates a transaction-safe SQLite snapshot of paperdana.db using the backup API.
    tag can be 'manual', 'auto', or 'pre_restore'.
    """
    BACKUPS_DIR.mkdir(parents=True, exist_ok=True)
    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    if tag == "auto":
        from backend.database import SERVER_HOSTNAME
        clean_host = re.sub(r'[^a-zA-Z0-9_\-]', '', SERVER_HOSTNAME)[:20] or "host"
        base_stem = f"paperdana_{tag}_{clean_host}_{timestamp}"
    else:
        base_stem = f"paperdana_{tag}_{timestamp}"
    backup_filename = f"{base_stem}.db"
    backup_path = BACKUPS_DIR / backup_filename
    suffix_idx = 1
    while backup_path.exists():
        backup_filename = f"{base_stem}_{suffix_idx}.db"
        backup_path = BACKUPS_DIR / backup_filename
        suffix_idx += 1

    with closing(sqlite3.connect(str(DB_PATH), timeout=30.0)) as src_conn, closing(sqlite3.connect(str(backup_path), timeout=30.0)) as dst_conn:
        with dst_conn:
            src_conn.backup(dst_conn)
        dst_conn.execute("PRAGMA journal_mode = DELETE;")
        dst_conn.commit()

    # Automatically clean up older auto backups (keep newest 10)
    if tag == "auto":
        cleanup_old_backups(keep_count=10, prefix="paperdana_auto_")

    st = backup_path.stat()
    return {
        "filename": backup_filename,
        "path": str(backup_path),
        "tag": tag,
        "size_bytes": st.st_size,
        "size_formatted": format_size(st.st_size),
        "created_at": datetime.fromtimestamp(st.st_mtime).astimezone().isoformat()
    }

def _read_db_change_seq(db_file: Path) -> Optional[int]:
    """SQLite 파일의 settings.library_change_seq 값을 경량 읽기 전용으로 조회한다 (DAT-P2-01)."""
    from backend.db.connection import to_sqlite_uri
    try:
        with closing(sqlite3.connect(to_sqlite_uri(db_file, mode="ro"), uri=True, timeout=5.0)) as conn:
            row = conn.execute("SELECT value FROM settings WHERE key = 'library_change_seq'").fetchone()
            if row and row[0] is not None:
                return int(row[0])
    except Exception:
        return None
    return None


def maybe_create_auto_backup(min_interval_sec: float = 1800.0, force_if_modified: bool = False) -> Optional[Dict[str, Any]]:
    """
    새 PDF 추가가 없더라도 연구 메모·서지정보·컬렉션 수정 등으로 paperdana.db가 변경되었다면
    자동으로 스냅샷(tag='auto', 최근 10개 유지)을 생성합니다.
    - 변경 사항이 전혀 없을 때(db_mtime <= last_backup_mtime)는 중복 백업을 만들지 않아 기존 백업 10개가 보존됩니다.
    - force_if_modified=True(서버 시작, 서재 전환, PC 제어권 강제 인수 시점)이면 30분 간격과 무관하게 미백업 변경분을 즉시 백업합니다.
    """
    if is_library_read_only() or not DB_PATH.exists():
        return None
    try:
        BACKUPS_DIR.mkdir(parents=True, exist_ok=True)
        db_mtime = DB_PATH.stat().st_mtime
        auto_backups = sorted(
            BACKUPS_DIR.glob("paperdana_auto_*.db"),
            key=lambda p: p.stat().st_mtime,
            reverse=True
        )
        if not auto_backups:
            return create_backup(tag="auto")

        last_backup = auto_backups[0]
        last_backup_mtime = last_backup.stat().st_mtime
        # DB가 마지막 자동 백업 이후 실제로 수정되었는지 확인 (0.5초 여유 + library_change_seq 비교)
        if db_mtime <= (last_backup_mtime + 0.5):
            active_seq = _read_db_change_seq(DB_PATH)
            backup_seq = _read_db_change_seq(last_backup)
            if active_seq is None or backup_seq is None or active_seq <= backup_seq:
                return None

        now = time.time()
        if force_if_modified or (now - last_backup_mtime) >= min_interval_sec:
            return create_backup(tag="auto")
    except Exception as e:
        logger.warning(f"Notice: Smart auto backup check skipped: {e}")
    return None

# 백업 파일명 규칙: paperdana_{tag}[_{부가정보}]_{YYYYmmdd}_{HHMMSS}.db
# 실제 생성 지점은 create_backup(tag=...) 호출부이며, 아래 표가 화면 표시 유형의 단일 진실원이다.
# (pre_migrate: db/schema.py, pre_merge: vault_merger.py — 과거 분류표에서 누락되어 'other'로 떨어지던 태그)
_BACKUP_TAG_PREFIXES = (
    ("paperdana_pre_restore_", "pre_restore"),
    ("paperdana_pre_migrate_", "pre_migrate"),
    ("paperdana_pre_merge_", "pre_merge"),
    ("paperdana_pre_transfer_", "pre_transfer"),
    ("paperdana_pre_import_", "pre_import"),
    ("paperdana_uploaded_", "uploaded"),
    ("paperdana_manual_", "manual"),
    ("paperdana_auto_", "auto"),
)


def _classify_backup_name(name: str) -> str:
    """파일명 접두사로 백업 유형을 판정한다. 매칭 실패 시 'other'."""
    for prefix, tag in _BACKUP_TAG_PREFIXES:
        if name.startswith(prefix):
            return tag
    return "other"


def list_backups() -> List[Dict[str, Any]]:
    """Lists all available .db backup snapshots sorted newest first."""
    BACKUPS_DIR.mkdir(parents=True, exist_ok=True)
    results = []
    for p in BACKUPS_DIR.glob("*.db"):
        st = p.stat()
        name = p.name
        tag = _classify_backup_name(name)

        host_tag = ""
        m_host = re.match(r'^paperdana_auto_([a-zA-Z0-9_\-]+)_\d{8}_\d{6}(?:_\d+)?\.db$', name)
        if m_host:
            host_tag = m_host.group(1)

        results.append({
            "filename": name,
            "path": str(p),
            "tag": tag,
            "host": host_tag,
            "size_bytes": st.st_size,
            "size_formatted": format_size(st.st_size),
            "mtime": st.st_mtime,
            "created_at": datetime.fromtimestamp(st.st_mtime).astimezone().isoformat()
        })

    results.sort(key=lambda x: x["mtime"], reverse=True)
    return results

def cleanup_old_backups(keep_count: int = 10, prefix: str = "paperdana_auto_"):
    """Removes older backups matching prefix, retaining the most recent keep_count."""
    BACKUPS_DIR.mkdir(parents=True, exist_ok=True)
    safe_prefix = Path(str(prefix or "paperdana_auto_")).name
    if safe_prefix != "paperdana_auto_":
        matching = sorted(BACKUPS_DIR.glob(f"{safe_prefix}*.db"), key=lambda p: p.stat().st_mtime, reverse=True)
        for old_file in matching[max(0, keep_count):]:
            try:
                old_file.unlink(missing_ok=True)
            except Exception as exc:
                logger.debug("백업 정리 건너뜀 (%s): %s", old_file.name, exc)
        return

    from backend.database import SERVER_HOSTNAME
    clean_host = re.sub(r'[^a-zA-Z0-9_\-]', '', SERVER_HOSTNAME)[:20] or "host"
    host_prefix = f"paperdana_auto_{clean_host}_"

    # 1. Clean current host's auto backups beyond keep_count
    my_matching = [p for p in BACKUPS_DIR.glob(f"{host_prefix}*.db")]
    my_matching.sort(key=lambda p: p.stat().st_mtime, reverse=True)
    if len(my_matching) > keep_count:
        for old_file in my_matching[keep_count:]:
            try:
                old_file.unlink(missing_ok=True)
            except Exception:
                pass

    # 2. Also clean legacy un-host-tagged auto backups beyond keep_count
    legacy_matching = [
        p for p in BACKUPS_DIR.glob("paperdana_auto_*.db")
        if not re.search(r'paperdana_auto_[a-zA-Z0-9_\-]+_\d{8}_\d{6}(?:_\d+)?\.db', p.name)
    ]
    legacy_matching.sort(key=lambda p: p.stat().st_mtime, reverse=True)
    if len(legacy_matching) > keep_count:
        for old_file in legacy_matching[keep_count:]:
            try:
                old_file.unlink(missing_ok=True)
            except Exception:
                pass

    # 3. Global safety threshold (at most 30 total auto backups across all hosts combined)
    all_auto = sorted([p for p in BACKUPS_DIR.glob("paperdana_auto_*.db")], key=lambda p: p.stat().st_mtime, reverse=True)
    if len(all_auto) > 30:
        for old_file in all_auto[30:]:
            try:
                old_file.unlink(missing_ok=True)
            except Exception:
                pass
    return

def restore_backup(backup_file_or_path: Path) -> Dict[str, Any]:
    """
    Safely restores paperdana.db from a given backup file.
    Always creates a 'pre_restore' backup of the active database before overwriting.
    Uses sqlite3.backup to avoid file lock issues on Windows.
    """
    target = Path(backup_file_or_path)
    if not target.exists():
        raise FileNotFoundError(f"백업 파일을 찾을 수 없습니다: {target.name}")

    # Verify backup is a valid SQLite DB and passes integrity_check (BE-16: read-only inspect)
    from backend.db.connection import to_sqlite_uri
    try:
        try:
            check_ctx = sqlite3.connect(to_sqlite_uri(target, mode="ro"), uri=True, timeout=30.0)
        except sqlite3.OperationalError:
            check_ctx = sqlite3.connect(str(target), timeout=30.0)
            check_ctx.execute("PRAGMA query_only = ON;")
        with closing(check_ctx) as check_conn:
            c = check_conn.cursor()
            c.execute("PRAGMA integrity_check")
            integrity_row = c.fetchone()
            if not integrity_row or str(integrity_row[0]).strip().lower() != "ok":
                raise ValueError(f"데이터베이스 무결성 검사 실패: {integrity_row[0] if integrity_row else 'unknown'}")
            c.execute("SELECT count(*) FROM sqlite_master WHERE type='table' AND name='papers'")
            has_papers = c.fetchone()[0]
        if not has_papers:
            raise ValueError("선택한 파일은 유효한 Paperdana DB 형식이 아닙니다.")
    except Exception as e:
        raise ValueError(f"유효하지 않은 데이터베이스 파일입니다: {e}")

    # 1. Take safety backup and safely overwrite DB_PATH via atomic temp restore under LIBRARY_WRITE_LOCK
    safety_backup_name = ""
    with LIBRARY_WRITE_LOCK:
        try:
            safety_backup = create_backup(tag="pre_restore")
            safety_backup_name = safety_backup.get("filename", "")
        except Exception as bk_err:
            logger.warning(
                "[Restore] Pre-restore SQLite backup failed (%s); falling back to raw file copy.",
                bk_err,
            )
            if DB_PATH.exists():
                BACKUPS_DIR.mkdir(parents=True, exist_ok=True)
                ts = datetime.now().strftime("%Y%m%d_%H%M%S")
                raw_bak = BACKUPS_DIR / f"paperdana_pre_restore_{ts}_{uuid.uuid4().hex[:6]}.db.corrupted"
                shutil.copy2(str(DB_PATH), str(raw_bak))
                safety_backup_name = raw_bak.name

        # 2. WAL 체크포인트·DELETE 전환 후 임시 DB로 복원, 잔여 WAL/SHM 제거 및 원자적 교체
        from backend.db.connection import checkpoint_and_close_wal, should_use_wal_mode
        checkpoint_and_close_wal(DB_PATH)
        tmp_restore = DB_PATH.with_name(f"paperdana_restore_{uuid.uuid4().hex[:8]}.db.tmp")
        try:
            with closing(sqlite3.connect(str(target), timeout=30.0)) as src_conn, closing(sqlite3.connect(str(tmp_restore), timeout=30.0)) as tmp_conn:
                with tmp_conn:
                    src_conn.backup(tmp_conn)
                use_wal, _wal_reason = should_use_wal_mode(DB_PATH)
                if not use_wal:
                    tmp_conn.execute("PRAGMA journal_mode = DELETE;")
                    tmp_conn.commit()
            for suffix in ("-wal", "-shm", "-journal"):
                sidecar = Path(str(DB_PATH) + suffix)
                if sidecar.exists():
                    try:
                        sidecar.unlink(missing_ok=True)
                    except OSError as sc_err:
                        logger.warning("[Restore] Failed removing stale sidecar %s: %s", sidecar.name, sc_err)
            os.replace(str(tmp_restore), str(DB_PATH))
        finally:
            if tmp_restore.exists():
                try:
                    tmp_restore.unlink(missing_ok=True)
                except OSError as rm_err:
                    logger.debug("[Restore] Temp file cleanup skipped: %s", rm_err)

        # Re-run init_db when writable (in recovery mode, caller clears lock/recovery first then invokes init_db)
        if not is_library_read_only():
            init_db()

    # Trigger background rescan & fulltext sync after restore so file discrepancies and FTS stay aligned (DB-09)
    try:
        import threading
        from backend.scanner import scan_papers_directory
        from backend.config import PAPERS_DIR
        threading.Thread(target=scan_papers_directory, args=(PAPERS_DIR,), daemon=True, name="PaperdanaRestoreRescan").start()
    except Exception as e:
        logger.error(f"[Restore] Notice: background rescan after restore failed to start: {e}")

    try:
        from backend.services.fulltext_indexer import notify_fulltext_changed
        notify_fulltext_changed()
    except Exception as idx_err:
        logger.debug("[Restore] Fulltext notify skipped: %s", idx_err)

    return {
        "status": "success",
        "message": "데이터베이스를 복원했습니다.",
        "safety_backup": safety_backup_name
    }

def delete_backup_file(filename: str) -> bool:
    """Deletes a backup file by filename preventing path traversal (also cleans paired .xlsx if present)."""
    safe_name = Path(filename).name
    if not safe_name or safe_name in (".", ".."):
        return False
    target = BACKUPS_DIR / safe_name
    if target.exists() and target.suffix in (".db", ".xlsx"):
        target.unlink()
        if target.suffix == ".db":
            paired_xlsx = target.with_suffix(".xlsx")
            if paired_xlsx.exists():
                paired_xlsx.unlink(missing_ok=True)
        return True
    return False

def delete_all_backups() -> int:
    """Deletes all backup files (.db and .xlsx) in the backups directory. Returns deleted count."""
    if not BACKUPS_DIR.exists():
        return 0
    deleted_count = 0
    for p in list(BACKUPS_DIR.glob("*")):
        if p.is_file() and p.suffix.lower() in (".db", ".xlsx"):
            try:
                p.unlink()
                deleted_count += 1
            except Exception as e:
                logger.error(f"[Backup] Failed to delete {p.name}: {e}")
    return deleted_count

# ---------------------------------------------------------------------------
# User Settings Management
# ---------------------------------------------------------------------------
DEFAULT_SETTINGS: Dict[str, Any] = {
    "library_name": "",  # Custom display name for active library (fallback to directory name)
    "server_port": 8282,
    "theme": "light",  # "light", "dark"
    "hidden_papers_mode": "off",  # "off" (숨긴 글 제외), "show" (포함), "only" (숨긴 글만 보기)
    "show_hidden_papers": False,  # 하위 호환: True이면 메인 서가 및 컬렉션에서 숨긴 논문도 포함하여 표시
    "marker_labels": {
        "star": "중요",
        "heart": "즐겨찾기",
        "circle": "완료",
        "cross": "보류",
        "check": "체크",
        "memo": "간단 메모",
        "attachment": "연결 문서",
        "missing": "파일 오류"
    },
    "card_display": {
        "show_thumbnail": True,
        "show_author": True,
        "show_year": True,
        "show_journal": True
    },
    "card_size": "medium",  # "small", "medium", "large", "xlarge"
    "thumbnail_height": "medium",  # "none" (숨김), "low" (1:0.471), "medium" (1:0.707), "high" (1:1.414)
    "view_layout": "card",  # "card", "list"
    "default_sort": "year_desc",  # "year_desc", "year_asc", "title", "title_desc", "author", "author_desc", "journal", "journal_desc"
    "include_subcollections": True,  # True (상위 컬렉션 선택 시 하위 컬렉션 포함), False (직속 포함 논문만)
    "github_token": "",  # GitHub Personal Access Token for remote updates and API rate limits
    "access_token": "",  # Optional Access Token for remote authentication over Tunnel/LAN
    "allow_remote_no_auth": False,  # True (Cloudflare Access/VPN 등 외부 인증 시 비밀번호 없이 원격 관리 허용)
    "allow_lan_direct": False,  # True (동일 네트워크/LAN 외부 기기 접속 허용)
    "active_citation_format": "preset_default",  # Active standard citation format ID (e.g. preset_default or custom ID)
    "custom_citation_formats": [],  # List of user custom citation formats [{id, name, template, created_at}]
    "active_filename_format": "preset_default",  # Active standard filename format ID (e.g. preset_default or custom ID)
    "custom_filename_formats": [],  # List of user custom filename formats [{id, name, template, created_at}]
    "attachment_limit_warning_mb": 50,  # Warning threshold in MB (10~500)
    "attachment_limit_block_mb": 100,  # Blocking threshold in MB (10~500, > warning)
    "invert_dark_thumbnails": True,  # True (다크 테마 활성화 시 썸네일 색상 반전 처리)
    "always_rescan_refresh": "off",  # "on" (페이지 새로고침 시 항상 라이브러리 전체 강제 스캔), "off" (기본값)
    # 배경 질감 (직교 축): "none" | 재질 프리셋 이름 (예: "mulberry-paper", "soft-plaster")
    # 테마 색상과 독립된 장식 레이어. 값이 곧 재질 이름이며,
    # CSS 가 프리셋별로 톤(밝게/어둡게)·블렌드·강도를 분기한다.
    # 프리셋 목록은 프론트엔드(app.js TEXTURE_PRESETS)가 단일 출처이므로
    # 백엔드는 값을 열거하지 않고 그대로 통과시킨다.
    "background_texture": "none",
    "highlight_recent_papers": True,  # True (최근 추가된 논문 강조 배지 및 테두리 표시)
    "recent_papers_threshold": 300,  # 최근 추가 기준 시간 (초 단위: 60, 300, 3600, 86400)
    "recent_read_days": 7  # 최근 읽음 시간 기준 (일 단위: 1=1일, 7=1주, 30=1개월, 0=전체)
}

def get_all_settings() -> Dict[str, Any]:
    from backend.server_config import load_server_config, SERVER_CONFIG_KEYS

    server_cfg = load_server_config()

    if not is_library_setup_completed():
        res = json.loads(json.dumps(DEFAULT_SETTINGS))
        for sk in SERVER_CONFIG_KEYS - ADDON_SERVER_KEYS:
            if sk in server_cfg:
                res[sk] = server_cfg[sk]
        try:
            res["server_port"] = int(res.get("server_port", 8282))
        except (ValueError, TypeError):
            res["server_port"] = 8282
        return res

    with closing(get_connection()) as conn:
        cursor = conn.cursor()
        try:
            cursor.execute("SELECT key, value FROM settings")
            rows = cursor.fetchall()
        except sqlite3.OperationalError:
            rows = []

    result = json.loads(json.dumps(DEFAULT_SETTINGS))  # deep copy defaults
    for row in rows:
        k, v = row["key"], row["value"]
        if k == "library_change_seq":
            continue
        default_val = DEFAULT_SETTINGS.get(k)
        # DAT-P1-08: 기본 스키마가 str 인 설정 키("library_name"="1234" 등)는 json.loads 에 의해 숫자/불린으로 왜곡되지 않도록 str 유지
        if isinstance(default_val, str):
            try:
                parsed = json.loads(v)
                result[k] = parsed if isinstance(parsed, str) else str(v)
            except Exception:
                result[k] = str(v) if v is not None else ""
            continue
        try:
            parsed = json.loads(v)
            if isinstance(parsed, dict) and isinstance(result.get(k), dict):
                result[k].update(parsed)
            else:
                result[k] = parsed
        except Exception:
            result[k] = v

    if result.get("active_citation_format") == "preset_kci":
        result["active_citation_format"] = "preset_default"

    for str_key in ("access_token", "github_token", "nl_api_key"):
        if str_key in result and result[str_key] is not None:
            result[str_key] = str(result[str_key]).strip()

    if "card_display" in result and isinstance(result["card_display"], dict):
        cd = result["card_display"]
        if "hide_thumbnails" in cd:
            if "show_thumbnail" not in cd:
                cd["show_thumbnail"] = not cd["hide_thumbnails"]
            cd.pop("hide_thumbnails", None)

    # Server-scoped settings from server_config.json ALWAYS override vault settings (Single Source of Truth)
    # 추가 기능 설치 상태·설정(비밀 값 포함)은 서재 설정 응답에 싣지 않는다 — /api/addons 가 따로 다룬다 (v0.10.33)
    for sk in SERVER_CONFIG_KEYS - ADDON_SERVER_KEYS:
        if sk in server_cfg:
            result[sk] = server_cfg[sk]

    try:
        result["server_port"] = int(result.get("server_port", 8282))
    except (ValueError, TypeError):
        result["server_port"] = 8282

    return result

def _is_masked_resubmission(key: str, val: str) -> bool:
    """클라이언트가 get_settings에서 받은 마스킹된 토큰(예: **** 또는 접두/접미만 남긴 마스크)을 수정 없이 그대로 전송했는지 판별합니다."""
    val = (val or "").strip()
    if not val:
        return False
    if val == "****":
        return True
    try:
        from backend.server_config import get_server_setting
        stored_server = str(get_server_setting(key) or "").strip()
        if stored_server:
            masked = stored_server[:4] + "*" * (len(stored_server) - 8) + stored_server[-4:] if len(stored_server) > 8 else "****"
            if val == masked:
                return True
    except Exception:
        pass
    try:
        with closing(get_connection()) as conn:
            cur = conn.cursor()
            cur.execute("SELECT value FROM settings WHERE key = ?", (key,))
            row = cur.fetchone()
            if row and row["value"]:
                try:
                    stored = json.loads(row["value"])
                except Exception:
                    stored = row["value"]
                stored_str = str(stored or "").strip()
                if stored_str:
                    masked = stored_str[:4] + "*" * (len(stored_str) - 8) + stored_str[-4:] if len(stored_str) > 8 else "****"
                    if val == masked:
                        return True
    except Exception:
        pass
    return False

# 추가 기능 전용 서버 설정 (v0.10.33): /api/settings 로 읽지도 쓰지도 않는다 (/api/addons/{id}/... 3b)
ADDON_SERVER_KEYS = {"addons", "addon_settings"}

READONLY_SETTING_KEYS = {
    "active_port", "has_github_token", "github_token_masked", "has_token", "token_masked",
    "has_access_token", "access_token_masked",
    "has_nl_api_key", "nl_api_key_masked",
    "default_libraries_dir",
    "telemetry_id", "telemetry_last_ping_date",
    "library_change_seq"
}

# 3-Tier Architecture: Device-scoped settings belong exclusively to client localStorage
DEVICE_SCOPED_SETTING_KEYS = {
    "theme", "theme_style", "theme_style_light", "theme_style_dark", "card_size", "thumbnail_height", "view_layout",
    "default_sort", "invert_dark_thumbnails", "card_display",
    # 배경 질감은 모니터 밝기/눈 피로도에 좌우되는 기기별 취향이므로 동기화하지 않는다.
    "background_texture",
    # 상세 보기 화면 너비 및 서가 리스트형 너비도 모니터 물리 크기/뷰포트 폭에 종속된다.
    # DEFAULT_SETTINGS 에는 넣지 않는다 — 서버가 값을 소유하지 않기 때문이다.
    # 이 집합은 save_settings() 의 저장 차단과 keys_to_purge 정화에 함께 쓰인다.
    "detail_content_width",
    "list_width",
    "list_row_height",
    "sheet_width"
}

def save_settings(new_settings: Dict[str, Any]) -> Dict[str, Any]:
    from backend.server_config import save_server_config, SERVER_CONFIG_KEYS

    vault_settings: Dict[str, Any] = {}
    server_updates: Dict[str, Any] = {}

    for k, v in new_settings.items():
        if k in READONLY_SETTING_KEYS or k in ADDON_SERVER_KEYS:
            continue
        # Device-scoped 보기 설정은 브라우저(기기)의 localStorage 소유이므로 서재 DB에 저장하지 않고 격리
        if k in DEVICE_SCOPED_SETTING_KEYS or k == "user_name":
            continue
        # 마스킹된 토큰 문자열(예: ghp_****1234 또는 ****)이 그대로 재전송된 경우 기존 토큰 보존 (SEC-02)
        if k in ("github_token", "access_token", "nl_api_key") and isinstance(v, str):
            if _is_masked_resubmission(k, v):
                continue
        if k == "access_token":
            tok = str(v or "").strip()
            if tok and len(tok) < 8:
                raise ValueError("보안 비밀번호는 최소 8자 이상이어야 합니다.")
            server_updates[k] = tok
            continue
        if k in (
            "allow_remote_no_auth",
            "allow_lan_direct",
            "fulltext_index_enabled",
            "open_in_app_window",
            "use_custom_update_repo",
            "telemetry_enabled",
            "remote_archive_mode",
            "dedicated_server_mode",
        ):
            server_updates[k] = bool(v)
            continue
        if k == "role_permissions":
            from backend.services.permissions import sanitize_role_permissions
            server_updates[k] = sanitize_role_permissions(v)
            continue
        if k == "close_behavior":
            from backend.server_config import sanitize_close_behavior
            server_updates[k] = sanitize_close_behavior(v)
            continue
        if k == "server_port":
            try:
                server_updates[k] = int(v)
            except Exception:
                pass
            continue
        if k in ("github_token", "nl_api_key"):
            tok = str(v or "").strip()
            server_updates[k] = tok
            continue
        if k == "update_repo":
            from backend.server_config import sanitize_github_repo
            server_updates[k] = sanitize_github_repo(v)
            continue
        if k == "allowed_hosts":
            # SEC-01 (261107): Cloudflare 터널·Tailscale 도메인 허용목록은 서버 전역 설정
            server_updates[k] = v if isinstance(v, list) else [x for x in str(v or "").replace("\n", ",").split(",")]
            continue
        if k in ("machine_id", "revoked_devices", "access_keys", "admin_token_gen", "key_pepper"):
            # 서버가 소유하거나 전용 API(/api/auth/keys)가 관리하는 값 — 일반 설정 저장으로 덮어쓸 수 없다.
            continue
        if k == "recent_read_days":
            try:
                days = int(v)
                vault_settings[k] = days if days in (0, 1, 7, 30) else 7
            except (ValueError, TypeError):
                vault_settings[k] = 7
            continue

        vault_settings[k] = v

    # SEC-05 / D-2 (261107): LAN 직접 접속(allow_lan_direct)은 접속 비밀번호가 있을 때만 허용한다.
    if "allow_lan_direct" in server_updates or "access_token" in server_updates:
        from backend.server_config import load_server_config
        current_cfg = load_server_config()
        env_token = str(os.environ.get("PAPERDANA_ACCESS_TOKEN") or "").strip()
        effective_lan = bool(server_updates.get("allow_lan_direct", current_cfg.get("allow_lan_direct", False)))
        effective_token = env_token or str(server_updates.get("access_token", current_cfg.get("access_token", "")) or "").strip()
        if effective_lan and not effective_token:
            from backend.routers.common import LAN_REQUIRES_PASSWORD_DETAIL
            raise ValueError(LAN_REQUIRES_PASSWORD_DETAIL)

    # 1 & 2. Server config + library DB settings atomic coordination (rollback server_config if DB write fails)
    prev_server_snapshot: Dict[str, Any] = {}
    if server_updates:
        from backend.server_config import load_server_config
        existing_srv = load_server_config()
        prev_server_snapshot = {sk: existing_srv.get(sk) for sk in server_updates}
        save_server_config(server_updates)

    # AUD-P0-01: 서재 온보딩 완료 전(또는 DB 미초기화 상태)에 호스트 전역 설정(예: telemetry_enabled)만
    # 저장할 때는 서재 DB를 열지 않는다. 미초기화 DB 접근 시 0바이트 유령 paperdana.db가 생성되고
    # 'no such table: settings' 예외로 server_config가 롤백되는 치명 결함을 차단한다.
    should_write_vault_db = bool(vault_settings) or (is_library_setup_completed() and DB_PATH.exists())
    if should_write_vault_db:
        try:
            with db_session() as conn:
                cursor = conn.cursor()
                # 기존 서재 DB에 남아있을 수 있는 서버 전역 및 디바이스 보기 설정 잔재 정화
                keys_to_purge = list(SERVER_CONFIG_KEYS | DEVICE_SCOPED_SETTING_KEYS)
                placeholders = ",".join("?" for _ in keys_to_purge)
                cursor.execute(f"DELETE FROM settings WHERE key IN ({placeholders})", keys_to_purge)

                for k, v in vault_settings.items():
                    val_str = json.dumps(v, ensure_ascii=False) if not isinstance(v, str) else v
                    cursor.execute("""
                        INSERT OR REPLACE INTO settings (key, value, updated_at)
                        VALUES (?, ?, CURRENT_TIMESTAMP)
                    """, (k, val_str))
        except Exception:
            if prev_server_snapshot:
                try:
                    save_server_config(prev_server_snapshot)
                except Exception as rb_err:
                    logger.error("[Settings] Failed rolling back server_config after DB failure: %s", rb_err)
            raise

    if server_updates:
        if "fulltext_index_enabled" in server_updates:
            from backend.services.fulltext_indexer import notify_fulltext_changed
            notify_fulltext_changed()
        if server_updates.get("telemetry_enabled"):
            try:
                from backend.telemetry import notify_telemetry_changed
                notify_telemetry_changed()
            except Exception as tm_err:
                logger.debug("[Settings] Telemetry notification skipped: %s", tm_err)
        if "dedicated_server_mode" in server_updates and not server_updates["dedicated_server_mode"]:
            try:
                from backend.db.connection import checkpoint_and_close_wal
                checkpoint_and_close_wal(DB_PATH)
            except Exception as wal_err:
                logger.debug("[Settings] WAL checkpoint on disable skipped: %s", wal_err)
        if "access_token" in server_updates:
            try:
                from backend.routers.common import _login_rate_lock, _login_failures
                with _login_rate_lock:
                    _login_failures.clear()
            except Exception as rl_err:
                logger.debug("[Settings] Rate limit reset skipped: %s", rl_err)

    filtered_settings = dict(vault_settings)
    filtered_settings.update(server_updates)

    if "library_name" in filtered_settings:
        try:
            from backend.config import LIBRARY_ROOT, _context, _read_library_meta, _write_library_meta
            lib_name = str(filtered_settings["library_name"]).strip()
            j_data = _read_library_meta(LIBRARY_ROOT)
            lib_id = j_data.get("id")
            if not lib_id:
                id_file = LIBRARY_ROOT / "data" / "library_id.txt"
                if id_file.exists():
                    try:
                        lib_id = id_file.read_text(encoding="utf-8").strip()
                    except Exception:
                        lib_id = ""
            j_data["id"] = lib_id or j_data.get("id", "")
            j_data["name"] = lib_name
            _write_library_meta(LIBRARY_ROOT, j_data)
            legacy_txt = LIBRARY_ROOT / "data" / "library_id.txt"
            if legacy_txt.exists():
                try:
                    legacy_txt.unlink(missing_ok=True)
                except Exception:
                    pass

            # Clean up legacy config/config.json and empty config dir
            legacy_cfg = LIBRARY_ROOT / "config" / "config.json"
            if legacy_cfg.exists():
                legacy_cfg.unlink(missing_ok=True)
            legacy_cfg_dir = LIBRARY_ROOT / "config"
            if legacy_cfg_dir.exists() and not any(legacy_cfg_dir.iterdir()):
                try:
                    legacy_cfg_dir.rmdir()
                except Exception:
                    pass

            _context.invalidate_cache()
        except Exception:
            pass

    if "github_token" in filtered_settings:
        try:
            from backend.config import DATA_DIR, APP_DIR

            # 클라우드 공유될 수 있는 서재 내부(<library>/data/github_token.txt)의 레거시 평문 토큰 파일은 즉시 제거
            legacy_lib_token = DATA_DIR / "github_token.txt"
            if legacy_lib_token.exists():
                legacy_lib_token.unlink(missing_ok=True)

            # 프로젝트 루트의 레거시 data/github_token.txt 및 빈 data 폴더 정리 (토큰은 server_config.json에 단일 저장)
            legacy_app_data = APP_DIR / "data"
            legacy_app_token = legacy_app_data / "github_token.txt"
            if legacy_app_token.exists():
                legacy_app_token.unlink(missing_ok=True)
            if legacy_app_data.exists():
                try:
                    legacy_app_data.rmdir()
                except Exception:
                    pass
        except Exception as e:
            logger.error(f"[SaveSettings] Token file sync error: {e}")

    return get_all_settings()

import threading as _sys_threading
_LIB_SUMMARY_CACHE_LOCK = _sys_threading.Lock()
_LIB_SUMMARY_CACHES: Dict[str, Tuple[Any, Dict[str, Any]]] = {}
_MAX_SUMMARY_CACHES = 16


def get_library_summary() -> Dict[str, Any]:
    """Returns total counts and statistics for the currently active library."""
    if not is_library_setup_completed():
        return {
            "id": "",
            "name": "",
            "path": "",
            "total_papers": 0,
            "missing_papers": 0,
            "total_collections": 0,
            "db_size_bytes": 0,
            "db_size_formatted": "0 B"
        }

    from backend.db.connection import get_db_cache_epoch
    is_ro = is_library_read_only()
    epoch = get_db_cache_epoch(DB_PATH)
    db_key = str(epoch[0])
    cache_key = (epoch, is_ro)
    if epoch[2] > 0 and not is_ro:
        with _LIB_SUMMARY_CACHE_LOCK:
            hit = _LIB_SUMMARY_CACHES.get(db_key)
            if hit is not None and hit[0] == cache_key:
                return dict(hit[1])

    with closing(get_connection()) as conn:
        cursor = conn.cursor()
        
        cursor.execute("SELECT count(*) FROM papers WHERE (is_deleted = 0 OR is_deleted IS NULL)")
        total_papers = cursor.fetchone()[0]
        
        cursor.execute("SELECT count(*) FROM papers WHERE is_missing = 1 AND (is_deleted = 0 OR is_deleted IS NULL)")
        missing_papers = cursor.fetchone()[0]

        cursor.execute("SELECT count(*) FROM papers WHERE is_deleted = 1")
        deleted_papers = cursor.fetchone()[0]
        
        cursor.execute("SELECT count(*) FROM collections")
        total_collections = cursor.fetchone()[0]

        # Fetch custom display name if set
        custom_name = ""
        try:
            cursor.execute("SELECT value FROM settings WHERE key = 'library_name'")
            row = cursor.fetchone()
            if row and row[0]:
                val = row[0]
                custom_name = json.loads(val) if val.startswith('"') else val
        except Exception:
            pass
    
    db_size = DB_PATH.stat().st_size if DB_PATH.exists() else 0
    display_name = custom_name.strip() if custom_name and custom_name.strip() else LIBRARY_ROOT.name
    
    locked_by = ""
    locked_since = ""
    if is_ro:
        try:
            from backend.vault_lock import read_library_lock
            lock_info = read_library_lock() or {}
            locked_by = lock_info.get("hostname", "")
            locked_since = lock_info.get("updated_iso", "")
        except Exception:
            pass

    result = {
        "id": get_or_create_library_id(),
        "name": display_name,
        "folder_name": LIBRARY_ROOT.name,
        "path": str(LIBRARY_ROOT),
        "total_papers": total_papers,
        "missing_papers": missing_papers,
        "deleted_papers": deleted_papers,
        "total_collections": total_collections,
        "db_size_bytes": db_size,
        "db_size_formatted": format_size(db_size),
        "read_only": is_ro,
        "locked_by": locked_by,
        "locked_since": locked_since
    }
    if epoch[2] > 0 and not is_ro:
        with _LIB_SUMMARY_CACHE_LOCK:
            if len(_LIB_SUMMARY_CACHES) >= _MAX_SUMMARY_CACHES and db_key not in _LIB_SUMMARY_CACHES:
                _LIB_SUMMARY_CACHES.pop(next(iter(_LIB_SUMMARY_CACHES)), None)
            _LIB_SUMMARY_CACHES[db_key] = (cache_key, dict(result))
    return result


