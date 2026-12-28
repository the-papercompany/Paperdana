"""Paperdana 원격 역할 · Capability 권한 단일 진실원 (SSOT) 및 접속 키 암호화 헬퍼.

설계 기준: dev/docs/plan/261206-lab_archive_and_remote_role_separation_plan.md
- 3계층 역할: 관리자(admin) · 편집자(editor) · 열람자(viewer) + 로컬(local) · 개인 무암호(personal_no_auth)
- Capability 커스터마이징: server_config.json 의 role_permissions (read_library·system_admin 고정)
- 접속 키(모델 3): 평문 미저장, key_pepper 기반 HMAC-SHA256 지문 O(1) 조회 + scrypt 솔트 해시 검증
"""

import hashlib
import hmac
import re
import secrets
from typing import Any, Dict, List, Optional, Tuple

VALID_ROLES: Tuple[str, ...] = ("local", "admin", "editor", "viewer", "personal_no_auth")
ASSIGNABLE_KEY_ROLES: Tuple[str, ...] = ("editor", "viewer")

ALL_CAPABILITIES: Tuple[str, ...] = (
    "read_library",
    "export_library",
    "edit_biblio",
    "edit_notes",
    "upload_pdf",
    "soft_delete",
    "run_write_addons",
    "permanent_delete",
    "system_admin",
)

CUSTOMIZABLE_CAPABILITIES: Tuple[str, ...] = (
    "export_library",
    "edit_biblio",
    "edit_notes",
    "upload_pdf",
    "soft_delete",
    "run_write_addons",
    "permanent_delete",
)

DEFAULT_ROLE_CAPABILITIES: Dict[str, Dict[str, bool]] = {
    "local": {cap: True for cap in ALL_CAPABILITIES},
    "admin": {cap: True for cap in ALL_CAPABILITIES},
    # 기존 1인 무암호 모드(allow_remote_no_auth=True, remote_archive_mode=False):
    # D-8 계약 100% 유지 — 일상 편집 및 Level 3-a 허용, Level 3-b(system_admin)만 관리자 비밀번호 요구.
    "personal_no_auth": {
        "read_library": True,
        "export_library": True,
        "edit_biblio": True,
        "edit_notes": True,
        "upload_pdf": True,
        "soft_delete": True,
        "run_write_addons": True,
        "permanent_delete": True,
        "system_admin": False,
    },
    "editor": {
        "read_library": True,
        "export_library": True,
        "edit_biblio": True,
        "edit_notes": True,
        "upload_pdf": True,
        "soft_delete": True,
        "run_write_addons": True,
        "permanent_delete": False,
        "system_admin": False,
    },
    "viewer": {
        "read_library": True,
        "export_library": True,
        "edit_biblio": False,
        "edit_notes": False,
        "upload_pdf": False,
        "soft_delete": False,
        "run_write_addons": False,
        "permanent_delete": False,
        "system_admin": False,
    },
}

MAX_ACCESS_KEYS = 64
MIN_ACCESS_KEY_LENGTH = 8
MAX_ACCESS_KEY_LABEL_LENGTH = 48
_KEY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
_MUTATION_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})


def sanitize_role_permissions(raw: Any) -> Dict[str, Dict[str, bool]]:
    """role_permissions 오버라이드를 정제한다.

    viewer/editor 외 역할과 read_library/system_admin 고정 권한 변경 시도는 무시한다.
    """
    if not isinstance(raw, dict):
        return {}
    out: Dict[str, Dict[str, bool]] = {}
    for role in ASSIGNABLE_KEY_ROLES:
        role_raw = raw.get(role)
        if not isinstance(role_raw, dict):
            continue
        cleaned: Dict[str, bool] = {}
        for cap in CUSTOMIZABLE_CAPABILITIES:
            if cap in role_raw:
                cleaned[cap] = bool(role_raw[cap])
        if cleaned:
            out[role] = cleaned
    return out


def get_effective_capabilities(
    role: str,
    overrides: Optional[Dict[str, Any]] = None,
) -> Dict[str, bool]:
    """역할과 서버 오버라이드를 합쳐 최종 Capability 맵을 반환한다 (SSOT)."""
    norm_role = role if role in DEFAULT_ROLE_CAPABILITIES else "viewer"
    caps = dict(DEFAULT_ROLE_CAPABILITIES[norm_role])
    if norm_role in ASSIGNABLE_KEY_ROLES and overrides:
        clean_overrides = sanitize_role_permissions(overrides)
        role_ov = clean_overrides.get(norm_role)
        if role_ov:
            caps.update(role_ov)
    # 고정 불변식 강제
    caps["read_library"] = True
    if norm_role not in ("local", "admin"):
        caps["system_admin"] = False
    return caps


def has_capability(
    role: str,
    capability: str,
    overrides: Optional[Dict[str, Any]] = None,
) -> bool:
    if capability == "public":
        return True
    return bool(get_effective_capabilities(role, overrides).get(capability, False))


# ==============================================================================
# Access Key Crypto & Sanitization (Model 3)
# ==============================================================================

def generate_access_key() -> str:
    """읽기 쉽고 충돌 없는 고엔트로피 접속 키(pd-XXXX-XXXX-XXXX)를 생성한다."""
    groups = [
        "".join(secrets.choice(_KEY_ALPHABET) for _ in range(4))
        for _ in range(3)
    ]
    return f"pd-{groups[0]}-{groups[1]}-{groups[2]}"


def generate_key_pepper() -> str:
    return secrets.token_hex(32)


def compute_key_fingerprint(token: str, pepper: str) -> str:
    """O(1) 접속 키 조회용 서버 전용 HMAC-SHA256 지문을 계산한다."""
    tok_bytes = str(token or "").encode("utf-8")
    pep_bytes = str(pepper or "").encode("utf-8")
    return hmac.new(pep_bytes, tok_bytes, hashlib.sha256).hexdigest()


def hash_access_key(token: str, salt_hex: Optional[str] = None) -> Tuple[str, str]:
    """접속 키를 솔트와 함께 scrypt(폴백 pbkdf2_hmac)로 해시한다. (salt_hex, secret_hash) 반환."""
    salt = salt_hex or secrets.token_hex(16)
    salt_bytes = bytes.fromhex(salt)
    tok_bytes = str(token or "").encode("utf-8")
    if hasattr(hashlib, "scrypt"):
        dk = hashlib.scrypt(tok_bytes, salt=salt_bytes, n=2**14, r=8, p=1, dklen=32)
        return salt, f"scrypt${dk.hex()}"
    dk = hashlib.pbkdf2_hmac("sha256", tok_bytes, salt_bytes, 200_000, dklen=32)
    return salt, f"pbkdf2${dk.hex()}"


def verify_access_key_secret(token: str, salt_hex: str, secret_hash: str) -> bool:
    """저장된 솔트·해시와 입력 키를 상수 시간으로 비교한다."""
    if not token or not salt_hex or not secret_hash:
        return False
    try:
        salt_bytes = bytes.fromhex(salt_hex)
    except ValueError:
        return False
    tok_bytes = str(token).encode("utf-8")
    if secret_hash.startswith("scrypt$"):
        expected = secret_hash[len("scrypt$"):]
        if not hasattr(hashlib, "scrypt"):
            return False
        actual = hashlib.scrypt(tok_bytes, salt=salt_bytes, n=2**14, r=8, p=1, dklen=32).hex()
        return hmac.compare_digest(actual, expected)
    if secret_hash.startswith("pbkdf2$"):
        expected = secret_hash[len("pbkdf2$"):]
        actual = hashlib.pbkdf2_hmac("sha256", tok_bytes, salt_bytes, 200_000, dklen=32).hex()
        return hmac.compare_digest(actual, expected)
    # 레거시/접두어 없는 raw scrypt hex 호환
    if hasattr(hashlib, "scrypt"):
        actual = hashlib.scrypt(tok_bytes, salt=salt_bytes, n=2**14, r=8, p=1, dklen=32).hex()
        return hmac.compare_digest(actual, secret_hash)
    return False


def sanitize_access_keys(raw: Any) -> List[Dict[str, Any]]:
    """server_config.json 에 저장되는 access_keys 목록을 정제한다 (평문 키 저장 불가)."""
    if not isinstance(raw, list):
        return []
    out: List[Dict[str, Any]] = []
    seen_ids = set()
    for item in raw:
        if not isinstance(item, dict):
            continue
        kid = str(item.get("id") or "").strip()[:32]
        role = str(item.get("role") or "").strip().lower()
        salt = str(item.get("secret_salt") or "").strip()
        shash = str(item.get("secret_hash") or "").strip()
        fp = str(item.get("fingerprint") or "").strip()
        if not kid or kid in seen_ids or role not in ASSIGNABLE_KEY_ROLES:
            continue
        if not salt or not shash:
            continue
        seen_ids.add(kid)
        label = str(item.get("label") or "").strip()[:MAX_ACCESS_KEY_LABEL_LENGTH]
        if not label:
            label = "편집자 키" if role == "editor" else "열람자 키"
        out.append({
            "id": kid,
            "label": label,
            "role": role,
            "secret_salt": salt,
            "secret_hash": shash,
            "fingerprint": fp,
            "created_at": str(item.get("created_at") or "")[:32],
            "last_used_at": str(item.get("last_used_at") or "")[:32],
        })
        if len(out) >= MAX_ACCESS_KEYS:
            break
    return out


def strip_access_key_secrets(entry: Dict[str, Any], *, source: str = "config") -> Dict[str, Any]:
    """비밀 해시·솔트·지문을 제거한 안전한 접속 키 메타데이터만 반환한다."""
    return {
        "id": str(entry.get("id") or ""),
        "label": str(entry.get("label") or ""),
        "role": str(entry.get("role") or "viewer"),
        "created_at": str(entry.get("created_at") or ""),
        "last_used_at": str(entry.get("last_used_at") or ""),
        "source": source,
        "readonly": source == "env",
    }


# ==============================================================================
# Declarative Route Capability Mapping (SSOT for Middleware & AST Contract)
# ==============================================================================

ROUTE_CAPABILITIES: Dict[Tuple[str, str], str] = {
    # --- main.py (공개 진입점 및 뷰어) ---
    ("GET", "/manifest.webmanifest"): "public",
    ("GET", "/favicon.ico"): "public",
    ("GET", "/sw.js"): "public",
    ("GET", "/static/index.html"): "public",
    ("GET", "/static/mobile.html"): "public",
    ("GET", "/static/lib/pdfjs/web/viewer.html"): "public",
    ("API_ROUTE", "/"): "public",

    # --- collections.py ---
    ("GET", "/api/collections"): "read_library",
    ("POST", "/api/collections/{collection_id}/move"): "edit_biblio",
    ("POST", "/api/collections"): "edit_biblio",
    ("PATCH", "/api/collections/{collection_id}"): "edit_biblio",
    ("PUT", "/api/collections/{collection_id}"): "edit_biblio",
    ("DELETE", "/api/collections/{collection_id}"): "permanent_delete",
    ("GET", "/api/collections/{collection_id}/notes"): "read_library",
    ("PUT", "/api/collections/{collection_id}/notes"): "edit_notes",
    ("POST", "/api/collections/{collection_id}/notes/convert-attachment"): "edit_notes",
    ("GET", "/api/collections/{collection_id}/attachments"): "read_library",
    ("POST", "/api/collections/{collection_id}/attachments"): "upload_pdf",
    ("GET", "/api/collections/{collection_id}/attachments/{att_id}/view"): "read_library",
    ("GET", "/api/collections/{collection_id}/attachments/{att_id}/download"): "export_library",
    ("POST", "/api/collections/{collection_id}/attachments/{att_id}/open-system"): "system_admin",
    ("DELETE", "/api/collections/{collection_id}/attachments/{att_id}"): "permanent_delete",
    ("GET", "/api/collections/{collection_id}/web-links"): "read_library",
    ("POST", "/api/collections/{collection_id}/web-links"): "edit_notes",
    ("PUT", "/api/collections/{collection_id}/web-links/{link_id}"): "edit_notes",
    ("DELETE", "/api/collections/{collection_id}/web-links/{link_id}"): "edit_notes",
    ("POST", "/api/papers/bulk/collections"): "edit_biblio",
    ("GET", "/api/papers/{paper_id}/collections"): "read_library",
    ("POST", "/api/papers/{paper_id}/collections"): "edit_biblio",
    ("PUT", "/api/papers/{paper_id}/collections"): "edit_biblio",
    ("POST", "/api/papers/bulk/metadata"): "edit_biblio",  # 2차 가드: sync_pdf_metadata -> upload_pdf
    ("POST", "/api/collections/uncategorized/papers/bulk"): "edit_biblio",
    ("POST", "/api/collections/{collection_id}/papers/bulk"): "edit_biblio",
    ("POST", "/api/collections/{collection_id}/papers/{paper_id}"): "edit_biblio",
    ("DELETE", "/api/collections/{collection_id}/papers/{paper_id}"): "edit_biblio",

    # --- exports.py ---
    ("GET", "/api/export/biblio"): "export_library",
    ("GET", "/api/export/ris"): "export_library",
    ("GET", "/api/export/bibtex"): "export_library",
    ("GET", "/api/export/pdf-zip"): "export_library",
    ("GET", "/api/export/package"): "export_library",
    ("POST", "/api/export/papers"): "export_library",
    ("GET", "/api/export/collections/{collection_id}"): "export_library",
    ("GET", "/api/export/formats/{format_type}"): "export_library",

    # --- imports.py ---
    ("POST", "/api/import/ris/dry-run"): "edit_biblio",
    ("POST", "/api/import/ris/commit"): "edit_biblio",
    ("POST", "/api/import/bibtex/dry-run"): "edit_biblio",
    ("POST", "/api/import/bibtex/commit"): "edit_biblio",
    ("POST", "/api/import/sheet/dry-run"): "edit_biblio",
    ("POST", "/api/import/sheet/commit"): "edit_biblio",
    ("POST", "/api/import/package/dry-run"): "upload_pdf",
    ("POST", "/api/import/package/commit"): "upload_pdf",
    ("DELETE", "/api/import/package/stage/{token}"): "upload_pdf",

    # --- libraries.py ---
    ("GET", "/api/libraries"): "read_library",
    ("POST", "/api/libraries/scan-path"): "system_admin",
    ("POST", "/api/libraries/browse-folder"): "system_admin",
    ("POST", "/api/libraries/open-folder"): "system_admin",
    ("POST", "/api/libraries/setup"): "system_admin",
    ("POST", "/api/libraries/switch"): "system_admin",
    ("POST", "/api/libraries/force-takeover"): "system_admin",
    ("DELETE", "/api/libraries/recent"): "system_admin",
    ("POST", "/api/libraries/merge"): "system_admin",
    ("GET", "/api/libraries/{library_id}/collections"): "system_admin",
    ("POST", "/api/libraries/transfer/preview"): "system_admin",
    ("POST", "/api/libraries/transfer"): "system_admin",
    ("PATCH", "/api/libraries/{library_id}/sharing"): "system_admin",

    # --- papers.py ---
    ("GET", "/api/papers"): "read_library",
    ("POST", "/api/papers/bulk/trash"): "soft_delete",
    ("POST", "/api/papers/bulk/clean-missing"): "soft_delete",
    ("PATCH", "/api/papers/bulk/markers"): "edit_biblio",
    ("PATCH", "/api/papers/{paper_id}/markers"): "edit_biblio",
    ("PATCH", "/api/papers/{paper_id}/notes"): "edit_notes",
    ("PATCH", "/api/papers/{paper_id}/page-offset"): "edit_notes",
    ("PATCH", "/api/papers/{paper_id}/reading-progress"): "edit_notes",
    ("POST", "/api/papers/{paper_id}/notes/convert-attachment"): "edit_notes",
    ("GET", "/api/papers/{paper_id}/web-links"): "read_library",
    ("POST", "/api/papers/{paper_id}/web-links"): "edit_notes",
    ("PUT", "/api/papers/{paper_id}/web-links/{link_id}"): "edit_notes",
    ("DELETE", "/api/papers/{paper_id}/web-links/{link_id}"): "edit_notes",
    ("PUT", "/api/papers/{paper_id}/link-url"): "edit_notes",
    ("PUT", "/api/papers/{paper_id}/google-docs"): "edit_notes",
    ("PUT", "/api/papers/{paper_id}/tags"): "edit_biblio",
    ("PATCH", "/api/papers/{paper_id}/hidden"): "edit_biblio",
    ("GET", "/api/papers/hidden-count"): "read_library",
    ("GET", "/api/papers/trash"): "read_library",
    ("DELETE", "/api/papers/trash/empty"): "permanent_delete",
    ("POST", "/api/papers/trash/restore-all"): "soft_delete",
    ("GET", "/api/papers/{paper_id}"): "read_library",
    ("GET", "/api/papers/{paper_id}/thumbnail"): "read_library",
    ("GET", "/api/papers/{paper_id}/view"): "read_library",
    ("GET", "/api/papers/{paper_id}/download"): "export_library",
    ("PUT", "/api/papers/{paper_id}/pdf"): "upload_pdf",
    ("DELETE", "/api/papers/{paper_id}"): "soft_delete",  # 2차 가드: permanent/delete_file -> permanent_delete
    ("POST", "/api/papers/{paper_id}/restore"): "soft_delete",
    ("POST", "/api/papers/{paper_id}/replace-file"): "upload_pdf",
    ("GET", "/api/papers/{paper_id}/export/excel"): "export_library",
    ("POST", "/api/papers/{paper_id}/attachment"): "upload_pdf",
    ("POST", "/api/papers/{paper_id}/attachments"): "upload_pdf",
    ("GET", "/api/papers/{paper_id}/attachments"): "read_library",
    ("GET", "/api/papers/{paper_id}/attachment"): "read_library",
    ("POST", "/api/papers/{paper_id}/attachments/{att_id}/unlink"): "upload_pdf",
    ("DELETE", "/api/papers/{paper_id}/attachments/{att_id}"): "permanent_delete",
    ("POST", "/api/papers/{paper_id}/attachment/unlink"): "upload_pdf",
    ("DELETE", "/api/papers/{paper_id}/attachment"): "permanent_delete",
    ("GET", "/api/papers/{paper_id}/attachments/{att_id}/view"): "read_library",
    ("GET", "/api/papers/{paper_id}/attachments/{att_id}/download"): "export_library",
    ("GET", "/api/papers/{paper_id}/attachment/view"): "read_library",
    ("GET", "/api/papers/{paper_id}/attachment/download"): "export_library",
    ("POST", "/api/papers/{paper_id}/attachment/open"): "system_admin",
    ("GET", "/api/papers/{paper_id}/suggest-name"): "read_library",
    ("POST", "/api/papers/{paper_id}/rescan"): "edit_biblio",
    ("GET", "/api/papers/{paper_id}/bundle"): "export_library",
    ("POST", "/api/papers/bulk/rename"): "edit_biblio",
    ("POST", "/api/papers/{paper_id}/rename"): "edit_biblio",
    ("POST", "/api/papers/{paper_id}/edit"): "edit_biblio",  # 2차 가드: sync_pdf_metadata -> upload_pdf
    ("GET", "/api/doi/lookup"): "read_library",
    ("POST", "/api/metadata/lookup"): "edit_biblio",
    ("GET", "/api/scrapers/book"): "read_library",
    ("GET", "/api/papers/{paper_id}/citations"): "read_library",
    ("GET", "/api/citations/presets"): "read_library",
    ("POST", "/api/citations/render"): "read_library",
    ("POST", "/api/upload"): "upload_pdf",
    ("POST", "/api/scan"): "edit_biblio",
    ("POST", "/api/scan/smart-sync"): "edit_biblio",
    ("GET", "/api/stats"): "read_library",
    ("GET", "/api/tools/duplicate-hashes"): "read_library",
    ("POST", "/api/tools/duplicate-hashes/rescan"): "edit_biblio",
    ("POST", "/api/tools/duplicate-hashes/resolve"): "edit_biblio",
    ("GET", "/api/tools/duplicate-papers"): "read_library",
    ("POST", "/api/tools/duplicate-papers/resolve"): "edit_biblio",
    ("POST", "/api/tools/duplicate-papers/reindex"): "edit_biblio",

    # --- system.py ---
    ("GET", "/api/version"): "public",
    ("GET", "/api/settings"): "read_library",
    ("GET", "/api/host-display-prefs"): "read_library",
    ("PUT", "/api/host-display-prefs"): "system_admin",
    ("GET", "/api/settings/check-port"): "system_admin",
    ("POST", "/api/settings"): "system_admin",
    ("POST", "/api/settings/bundle/export"): "system_admin",
    ("POST", "/api/settings/bundle/preview"): "system_admin",
    ("POST", "/api/settings/bundle/import"): "system_admin",
    # /api/auth/verify 는 비관리자가 관리자 비밀번호를 본문으로 제출해 승격 검증하는 경로이므로
    # 미들웨어 단계는 통과시키고 엔드포인트 내부 verify_system_admin() 이 관리자 토큰을 엄격 검증한다.
    ("POST", "/api/auth/verify"): "public",
    ("GET", "/api/auth/keys"): "system_admin",
    ("POST", "/api/auth/keys"): "system_admin",
    ("PATCH", "/api/auth/keys/{key_id}"): "system_admin",
    ("DELETE", "/api/auth/keys/{key_id}"): "system_admin",
    ("GET", "/api/system/sync-status"): "read_library",
    ("GET", "/api/system/version"): "read_library",
    ("GET", "/api/system/network-info"): "read_library",
    ("GET", "/api/system/connected-devices"): "read_library",
    ("POST", "/api/system/heartbeat"): "public",
    ("POST", "/api/system/connected-devices/disconnect-all"): "system_admin",
    ("POST", "/api/system/connected-devices/{target_device_id}/disconnect"): "system_admin",
    ("POST", "/api/system/firewall/toggle"): "system_admin",
    ("POST", "/api/system/clipboard/read"): "system_admin",
    ("POST", "/api/system/clipboard/write"): "system_admin",
    ("GET", "/api/system/check-update"): "system_admin",
    ("POST", "/api/system/verify-update-repo"): "system_admin",
    ("GET", "/api/system/feedback-diagnostics"): "read_library",
    ("POST", "/api/system/feedback"): "edit_biblio",
    ("POST", "/api/system/restart"): "system_admin",
    ("POST", "/api/system/update"): "system_admin",
    ("GET", "/api/system/ping"): "public",
    ("GET", "/api/system/active-tasks"): "read_library",
    ("GET", "/api/backups"): "system_admin",
    ("POST", "/api/backups"): "system_admin",
    ("GET", "/api/backups/download"): "system_admin",
    ("GET", "/api/backups/export/excel"): "system_admin",
    ("GET", "/api/backups/{filename}/download"): "system_admin",
    ("POST", "/api/backups/{filename}/restore"): "system_admin",
    ("POST", "/api/backups/inspect-upload"): "system_admin",
    ("POST", "/api/backups/upload-restore"): "system_admin",
    ("DELETE", "/api/backups"): "system_admin",
    ("DELETE", "/api/backups/{filename}"): "system_admin",
    ("GET", "/api/storage/breakdown"): "system_admin",
    ("GET", "/api/system/view-mode"): "public",
    ("GET", "/api/auth/status"): "public",
    ("POST", "/api/auth/login"): "public",
    ("POST", "/api/auth/logout"): "public",

    # --- system_recovery.py ---
    ("GET", "/api/system/recovery/status"): "read_library",
    ("POST", "/api/system/recovery/retry"): "system_admin",
    ("POST", "/api/system/recovery/restore"): "system_admin",
    ("GET", "/api/system/conflicts"): "system_admin",
    ("POST", "/api/system/conflicts/resolve"): "system_admin",
    ("POST", "/api/system/conflicts/clean-clones"): "system_admin",

    # --- fulltext.py ---
    ("GET", "/api/fulltext/status"): "read_library",
    ("GET", "/api/papers/{paper_id}/search-hits"): "read_library",
    ("GET", "/api/fulltext/passages"): "read_library",
    ("GET", "/api/papers/{paper_id}/annotations"): "read_library",
    ("GET", "/api/papers/{paper_id}/index-state"): "read_library",
    ("POST", "/api/fulltext/rebuild"): "edit_biblio",
    ("POST", "/api/fulltext/delete-index"): "edit_biblio",

    # --- addons.py (본체 애드온 관리 라우트) ---
    ("GET", "/api/addons"): "read_library",
    ("GET", "/api/addons/repos"): "read_library",
    ("POST", "/api/addons/repos"): "system_admin",
    ("DELETE", "/api/addons/repos/{owner}/{repo}"): "system_admin",
    ("POST", "/api/addons/install-from-zip"): "system_admin",
    ("POST", "/api/addons/install-from-github"): "system_admin",
    ("POST", "/api/addons/{addon_id}/install"): "system_admin",
    ("POST", "/api/addons/{addon_id}/enable"): "system_admin",
    ("POST", "/api/addons/{addon_id}/disable"): "system_admin",
    ("POST", "/api/addons/{addon_id}/uninstall"): "system_admin",
    ("POST", "/api/addons/{addon_id}/update"): "system_admin",
    ("POST", "/api/addons/{addon_id}/rollback"): "system_admin",
    ("POST", "/api/addons/refresh-catalog"): "system_admin",
    ("GET", "/api/addons/{addon_id}/settings"): "read_library",
    ("POST", "/api/addons/{addon_id}/settings"): "system_admin",
    ("GET", "/api/addons/install-progress/{task_id}"): "read_library",
    ("GET", "/api/addons/{addon_id}/data-summary"): "system_admin",
    ("POST", "/api/addons/{addon_id}/data/open-folder"): "system_admin",
    ("GET", "/api/addons/{addon_id}/data/backup"): "system_admin",
    ("GET", "/static/addons/{addon_id}/{file_path:path}"): "public",

    # --- account.py (페이퍼다나 계정 OAuth & 공식 애드온 소유권) ---
    ("GET", "/api/account/status"): "read_library",
    ("GET", "/api/account/avatar"): "read_library",
    ("POST", "/api/account/login/start"): "system_admin",
    ("POST", "/api/account/login/poll"): "system_admin",
    ("POST", "/api/account/logout"): "system_admin",
    ("PATCH", "/api/account/profile"): "system_admin",
    ("GET", "/api/account/settings-backup/meta"): "read_library",
    ("POST", "/api/account/settings-backup/upload"): "system_admin",
    ("POST", "/api/account/settings-backup/preview"): "system_admin",
    ("DELETE", "/api/account/settings-backup"): "system_admin",
    ("GET", "/api/entitlements/{addon_id}"): "read_library",
    ("POST", "/api/entitlements/{addon_id}/refresh"): "system_admin",
    ("POST", "/api/entitlements/{addon_id}/redeem"): "system_admin",
    ("POST", "/api/entitlements/{addon_id}/checkout"): "system_admin",
    ("GET", "/api/currency/{addon_id}/wallet"): "read_library",
    ("POST", "/api/currency/{addon_id}/checkin"): "system_admin",
    ("POST", "/api/currency/{addon_id}/claim"): "system_admin",
    ("POST", "/api/currency/{addon_id}/exchange"): "system_admin",

    # --- volleyball.py (도서관 배구 온라인 대전 로컬 중계) ---
    ("GET", "/api/volleyball/status"): "read_library",
    ("GET", "/api/volleyball/stats"): "read_library",
    ("GET", "/api/volleyball/avatar/{user_id}"): "read_library",
    ("POST", "/api/volleyball/queue/join"): "system_admin",
    ("POST", "/api/volleyball/queue/cancel"): "system_admin",
    ("POST", "/api/volleyball/rooms"): "system_admin",
    ("POST", "/api/volleyball/rooms/join"): "system_admin",

    # --- transfer.py (공유 경로 · 필기본 재반입 · QR 전송) ---
    ("POST", "/api/share/prepare"): "system_admin",
    ("POST", "/api/reimport/analyze"): "upload_pdf",
    ("POST", "/api/reimport/commit"): "upload_pdf",
    ("DELETE", "/api/reimport/{batch_id}"): "upload_pdf",
    ("GET", "/api/papers/{paper_id}/replaced-backup"): "read_library",
    ("POST", "/api/papers/{paper_id}/restore-replaced"): "upload_pdf",
    ("POST", "/api/transfer/sessions"): "export_library",
    ("GET", "/api/transfer/sessions/{token}/status"): "read_library",
    ("POST", "/api/transfer/sessions/{token}/pull-uploads"): "upload_pdf",
    ("DELETE", "/api/transfer/sessions/{token}"): "export_library",
    ("GET", "/transfer/{token}"): "public",
    ("GET", "/api/transfer/public/{token}/info"): "public",
    ("GET", "/api/transfer/public/{token}/files/{paper_id}"): "public",
    ("GET", "/api/transfer/public/{token}/zip"): "public",
    ("POST", "/api/transfer/public/{token}/upload"): "public",
    ("POST", "/api/transfer/p2p/rooms"): "export_library",
    ("POST", "/api/transfer/p2p/resolve-mdns"): "export_library",
    ("GET", "/api/transfer/p2p/files/{paper_id}"): "export_library",
}

_PARAM_SEG_RE = re.compile(r"\{[^}]+\}")
_EXACT_ROUTE_CAPS: Dict[Tuple[str, str], str] = {}
_REGEX_ROUTE_CAPS: Dict[str, List[Tuple[int, re.Pattern, str]]] = {}


def _build_route_matchers() -> None:
    _EXACT_ROUTE_CAPS.clear()
    _REGEX_ROUTE_CAPS.clear()
    for (method, tpl), cap in ROUTE_CAPABILITIES.items():
        if method == "API_ROUTE":
            for m in ("GET", "HEAD"):
                _EXACT_ROUTE_CAPS[(m, tpl)] = cap
            continue
        if "{" not in tpl:
            _EXACT_ROUTE_CAPS[(method, tpl)] = cap
            continue
        parts = tpl.split("/")
        regex_parts: List[str] = []
        literal_count = 0
        for part in parts:
            if not part:
                regex_parts.append("")
            elif ":path}" in part:
                regex_parts.append(r".+")
            elif _PARAM_SEG_RE.fullmatch(part):
                regex_parts.append(r"[^/]+")
            else:
                literal_count += 1
                regex_parts.append(re.escape(part))
        pattern = re.compile("^" + "/".join(regex_parts) + "$")
        _REGEX_ROUTE_CAPS.setdefault(method, []).append((literal_count, pattern, cap))
    for method in _REGEX_ROUTE_CAPS:
        _REGEX_ROUTE_CAPS[method].sort(key=lambda item: -item[0])


_build_route_matchers()


def resolve_route_capability(method: str, path: str) -> Optional[str]:
    """HTTP 메서드와 경로에 필요한 Capability를 반환한다.

    - 등록된 정적/파라미터 라우트: 선언된 Capability 반환
    - /api/x/* (애드온 실행 라우트): GET/HEAD/OPTIONS -> read_library, 변경 메서드 -> run_write_addons
    - 미등록 변경 메서드(_MUTATION_METHODS): 기본 거부('system_admin')
    - 미등록 읽기 경로: None
    """
    m = (method or "GET").upper()
    p = path or "/"

    exact = _EXACT_ROUTE_CAPS.get((m, p))
    if exact is not None:
        return exact

    for _, pat, cap in _REGEX_ROUTE_CAPS.get(m, ()):
        if pat.match(p):
            return cap

    if p.startswith("/api/x/"):
        return "run_write_addons" if m in _MUTATION_METHODS else "read_library"

    if m in _MUTATION_METHODS:
        return "system_admin"
    return None
