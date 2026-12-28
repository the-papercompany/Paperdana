"""Paperdana PDF 필기본 3단계 재반입 매칭 · 교체 · 1세대 원본 백업 서비스.

- 1차: 내보내기 시 PDF XMP/Info에 기록한 `Paperdana-UID` 일치 (정확 매칭 + exported_hash 충돌 감지)
- 2차: 본문 텍스트 지문(`text_fp_0` / `text_fp_1`) + 페이지 수 근접 매칭 (외부 앱이 메타를 삭제했을 때 폴백)
- 3차: 스캔본(텍스트 없음) 전용 페이지 수 + 정규화 파일명 + 1쪽 8×8 dHash 후보 제시 (수동 확인)
- 교체 시 기존 원본 PDF를 `<LIBRARY_ROOT>/backups/replaced_pdfs/`에 논문별 1세대 보관하여 되돌리기 지원.
"""

from __future__ import annotations

import difflib
import hashlib
import json
import logging
import os
import re
import secrets
import shutil
import tempfile
import time
import uuid
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import pymupdf as fitz

from backend.config import (
    ATTACHMENTS_DIR,
    LIBRARY_ROOT,
    LIBRARY_WRITE_LOCK,
    PAPERS_DIR,
    THUMBNAILS_DIR,
    get_active_library_id,
    resolve_library_path,
    to_relative_posix,
)
from backend.db.collection_repo import add_paper_to_collection, get_collection_by_id
from backend.db.connection import get_connection
from backend.db.paper_repo import (
    disambiguate_trashed_collision,
    get_paper_by_filename,
    get_paper_by_hash,
    get_paper_by_id,
    get_paper_by_uid,
    save_attachment,
    update_paper_file_replacement,
)
from backend.filename_engine import sanitize_attachment_filename, sanitize_filename
from backend.metadata_extractor import parse_pdf
from backend.scanner import scan_papers_directory
from backend.services.dedup_service import (
    detect_pdf_annotations,
    extract_pdf_fingerprints_and_annots,
)
from backend.services.export_staging_service import extract_paperdana_pdf_meta
from backend.services.fulltext_indexer import notify_fulltext_changed

logger = logging.getLogger("paperdana.reimport")

REIMPORT_BATCH_TTL_SEC = 30 * 60  # 30분
REPLACED_BACKUP_MAX_AGE_SEC = 30 * 24 * 3600  # 30일
REPLACED_BACKUP_MAX_TOTAL_BYTES = 500 * 1024 * 1024  # 500 MiB

_ANNOTATED_SUFFIX_RE = re.compile(
    r"(?:[\s_-]*(?:annotated|edited|marked|notes|note|copy|tablet|ipad|galaxy|필기|주석|수정|메모|태블릿|복사본)"
    r"|[\s_-]*\(\d+\)|[\s_-]+v?\d+)$",
    re.IGNORECASE,
)


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while True:
            chunk = f.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def _normalize_stem_for_scan_match(filename: str) -> str:
    stem = Path(str(filename or "")).stem.strip()
    prev = ""
    while stem and stem != prev:
        prev = stem
        stem = _ANNOTATED_SUFFIX_RE.sub("", stem).strip()
    stem = re.sub(r"[\s_.\-]+", " ", stem).strip().lower()
    return stem


def compute_first_page_dhash(pdf_path: Path) -> Optional[int]:
    """PDF 첫 페이지의 9×8 그레이스케일 픽셀맵에서 64비트 dHash를 계산한다."""
    if not pdf_path.exists() or not pdf_path.is_file():
        return None
    doc = None
    try:
        doc = fitz.open(str(pdf_path))
        if len(doc) == 0:
            return None
        page = doc[0]
        rect = page.rect
        if rect.width <= 0 or rect.height <= 0:
            return None
        sx = 9.0 / rect.width
        sy = 8.0 / rect.height
        pix = page.get_pixmap(matrix=fitz.Matrix(sx, sy), colorspace=fitz.csGRAY, alpha=False)
        w, h = pix.width, pix.height
        if w < 2 or h < 1:
            return None
        samples = pix.samples
        bits = 0
        for row in range(min(8, h)):
            row_off = row * w
            for col in range(min(8, w - 1)):
                bits <<= 1
                if samples[row_off + col] > samples[row_off + col + 1]:
                    bits |= 1
        return bits
    except Exception as exc:
        logger.debug("[Reimport] dHash computation skipped for %s: %s", pdf_path.name, exc)
        return None
    finally:
        if doc is not None:
            try:
                doc.close()
            except Exception as close_err:
                logger.debug("[Reimport] Close PDF skipped: %s", close_err)


def _hamming_distance_64(a: int, b: int) -> int:
    return bin((a ^ b) & ((1 << 64) - 1)).count("1")


def _get_reimport_staging_root() -> Path:
    root = Path(tempfile.gettempdir()) / "paperdana_reimport_staging"
    root.mkdir(parents=True, exist_ok=True)
    return root


def _get_replaced_backup_dir() -> Path:
    bdir = LIBRARY_ROOT / "backups" / "replaced_pdfs"
    bdir.mkdir(parents=True, exist_ok=True)
    return bdir


def cleanup_stale_reimport_batches(max_age_sec: int = REIMPORT_BATCH_TTL_SEC) -> int:
    removed = 0
    now = time.time()
    for root in (
        Path(tempfile.gettempdir()) / "paperdana_reimport_staging",
        LIBRARY_ROOT / ".cache" / "reimport_staging",
    ):
        if not root.exists():
            continue
        for child in list(root.iterdir()):
            try:
                if not child.is_dir():
                    continue
                if max_age_sec <= 0 or (now - child.stat().st_mtime > max_age_sec):
                    shutil.rmtree(child, ignore_errors=True)
                    removed += 1
            except Exception as exc:
                logger.debug("[Reimport] Stale batch cleanup skipped: %s", exc)
    return removed


def _prune_replaced_backups() -> None:
    """교체 전 원본 PDF 백업 디렉터리의 보존 기한(30일)과 용량 상한(500 MiB)을 유지한다."""
    bdir = LIBRARY_ROOT / "backups" / "replaced_pdfs"
    if not bdir.exists():
        return
    now = time.time()
    pdfs: List[Tuple[float, int, Path]] = []
    for f in bdir.iterdir():
        if not f.is_file() or f.suffix.lower() != ".pdf":
            continue
        try:
            st = f.stat()
            if now - st.st_mtime > REPLACED_BACKUP_MAX_AGE_SEC:
                f.unlink(missing_ok=True)
                continue
            pdfs.append((st.st_mtime, st.st_size, f))
        except Exception:
            continue

    pdfs.sort(key=lambda x: x[0])  # oldest first
    total = sum(sz for _, sz, _ in pdfs)
    while total > REPLACED_BACKUP_MAX_TOTAL_BYTES and pdfs:
        _, sz, oldest = pdfs.pop(0)
        try:
            oldest.unlink(missing_ok=True)
            total -= sz
        except Exception:
            break


def _backup_old_paper_pdf(paper: Dict[str, Any], old_pdf_path: Path) -> Optional[Path]:
    """교체 직전 기존 논문 PDF를 1세대 백업하고 최신 메타 JSON을 갱신한다."""
    if not old_pdf_path.exists() or not old_pdf_path.is_file():
        return None
    paper_id = int(paper["id"])
    bdir = _get_replaced_backup_dir()
    meta_file = bdir / f"paper_{paper_id}.latest.json"

    # 기존 1세대 백업 파일 제거
    if meta_file.exists():
        try:
            prev_meta = json.loads(meta_file.read_text(encoding="utf-8"))
            prev_file = bdir / str(prev_meta.get("backup_filename") or "")
            if prev_file.is_file() and prev_file.parent == bdir:
                prev_file.unlink(missing_ok=True)
        except Exception as exc:
            logger.debug("[Reimport] Previous backup unlink skipped: %s", exc)

    ts_tag = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
    safe_orig = sanitize_filename(paper.get("filename") or old_pdf_path.name) or f"paper_{paper_id}.pdf"
    backup_filename = f"paper_{paper_id}_{ts_tag}_{safe_orig}"
    backup_path = bdir / backup_filename
    shutil.copy2(str(old_pdf_path), str(backup_path))

    meta = {
        "paper_id": paper_id,
        "backup_filename": backup_filename,
        "orig_filename": str(paper.get("filename") or old_pdf_path.name),
        "orig_hash": str(paper.get("file_hash") or ""),
        "replaced_at": _utc_now_iso(),
    }
    meta_file.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    _prune_replaced_backups()
    return backup_path


def get_replaced_backup_info(paper_id: int) -> Optional[Dict[str, Any]]:
    bdir = LIBRARY_ROOT / "backups" / "replaced_pdfs"
    meta_file = bdir / f"paper_{int(paper_id)}.latest.json"
    if not meta_file.exists():
        return None
    try:
        meta = json.loads(meta_file.read_text(encoding="utf-8"))
        bpath = bdir / str(meta.get("backup_filename") or "")
        if not bpath.exists() or not bpath.is_file():
            return None
        meta["backup_path"] = str(bpath)
        return meta
    except Exception:
        return None


def _unlink_thumbnail_if_unreferenced(thumb_rel: str, exclude_paper_id: int) -> None:
    if not thumb_rel:
        return
    try:
        with closing(get_connection()) as conn:
            row = conn.cursor().execute(
                "SELECT 1 FROM papers WHERE id != ? AND thumbnail_path = ? LIMIT 1",
                (exclude_paper_id, thumb_rel),
            ).fetchone()
        if not row:
            thumb_name = Path(thumb_rel).name
            tpath = THUMBNAILS_DIR / thumb_name
            if tpath.exists() and tpath.is_file():
                tpath.unlink(missing_ok=True)
    except Exception as exc:
        logger.debug("[Reimport] Thumbnail cleanup skipped: %s", exc)


def commit_paper_pdf_replacement(
    paper_id: int,
    src_pdf_path: Path,
    display_filename: str,
    *,
    preserve_filename: bool = True,
    backup_old: bool = True,
    delete_source: bool = False,
) -> Dict[str, Any]:
    """기존 논문의 PDF 파일만 교체하고 서지·메모·마커·컬렉션·첨부파일을 보존한다."""
    paper = get_paper_by_id(paper_id)
    if not paper:
        raise ValueError("논문을 찾을 수 없습니다.")
    if not src_pdf_path.exists() or not src_pdf_path.is_file():
        raise ValueError("교체할 PDF 파일을 찾을 수 없습니다.")

    PAPERS_DIR.mkdir(parents=True, exist_ok=True)
    old_filepath = str(paper.get("filepath") or "")
    old_filename = str(paper.get("filename") or "")
    old_thumb = str(paper.get("thumbnail_path") or "")

    file_size = int(src_pdf_path.stat().st_size)
    computed_hash = _sha256_file(src_pdf_path)

    with LIBRARY_WRITE_LOCK:
        old_pdf_path: Optional[Path] = None
        if old_filepath:
            try:
                old_pdf_path = resolve_library_path(old_filepath)
            except ValueError:
                old_pdf_path = None

        backup_created = False
        if backup_old and old_pdf_path and old_pdf_path.exists() and old_pdf_path.is_file():
            try:
                if _backup_old_paper_pdf(paper, old_pdf_path) is not None:
                    backup_created = True
            except Exception as b_err:
                logger.warning("[Reimport] Pre-replace backup skipped for paper %s: %s", paper_id, b_err)

        # 파일명 결정: 재반입 시 기존 서재 파일명 보존을 기본으로 한다
        if preserve_filename and old_filename and old_filename.lower().endswith(".pdf"):
            clean_name = old_filename
            target_path = PAPERS_DIR / clean_name
            if old_pdf_path and old_pdf_path.parent.resolve() == PAPERS_DIR.resolve():
                target_path = old_pdf_path
                clean_name = old_pdf_path.name
        else:
            clean_name = sanitize_filename(display_filename) or f"paper_{paper_id}.pdf"
            if not clean_name.lower().endswith(".pdf"):
                clean_name += ".pdf"
            target_path = PAPERS_DIR / clean_name
            counter = 1
            stem = Path(clean_name).stem
            while target_path.exists() and (not old_pdf_path or target_path.resolve() != old_pdf_path.resolve()):
                clean_name = f"{stem}_{counter}.pdf"
                target_path = PAPERS_DIR / clean_name
                counter += 1

        tmp_target = target_path.parent / f"__reimport_tmp_{uuid.uuid4().hex[:8]}.tmp"
        if delete_source:
            try:
                os.replace(str(src_pdf_path), str(tmp_target))
            except OSError:
                shutil.copy2(str(src_pdf_path), str(tmp_target))
                src_pdf_path.unlink(missing_ok=True)
        else:
            shutil.copy2(str(src_pdf_path), str(tmp_target))

        # Windows 잠금 재시도 원자 교체
        replaced_ok = False
        last_err: Optional[Exception] = None
        for _ in range(5):
            try:
                os.replace(str(tmp_target), str(target_path))
                replaced_ok = True
                break
            except PermissionError as pe:
                last_err = pe
                time.sleep(0.2)
            except OSError as oe:
                last_err = oe
                try:
                    shutil.move(str(tmp_target), str(target_path))
                    replaced_ok = True
                    break
                except Exception as me:
                    last_err = me
                    time.sleep(0.2)
        if not replaced_ok:
            tmp_target.unlink(missing_ok=True)
            raise RuntimeError(f"PDF 교체 실패: {last_err}")

        try:
            meta = parse_pdf(target_path, THUMBNAILS_DIR, thumb_cache_key=computed_hash)
        except Exception as exc:
            logger.warning("[Reimport] Re-parse fallback for %s: %s", clean_name, exc)
            from backend.scanner import create_fallback_paper_meta
            meta = create_fallback_paper_meta(target_path, computed_hash)

        new_rel_posix = to_relative_posix(target_path)
        new_thumb = meta.get("thumbnail_path")
        fp_info: Dict[str, Any] = {}
        try:
            fp_info = extract_pdf_fingerprints_and_annots(target_path)
            if not fp_info.get("has_pdf_annotations"):
                fp_info["has_pdf_annotations"] = detect_pdf_annotations(target_path)
        except Exception as fp_err:
            logger.debug("[Reimport] Fingerprint extract skipped: %s", fp_err)

        replaced_mtime_ns = int(target_path.stat().st_mtime_ns)
        update_paper_file_replacement(
            paper_id=paper_id,
            filename=clean_name,
            filepath=new_rel_posix,
            file_size=file_size,
            page_count=meta.get("page_count", 1),
            file_hash=computed_hash,
            thumbnail_path=new_thumb,
            file_mtime_ns=replaced_mtime_ns,
            text_fp_0=fp_info.get("text_fp_0", ""),
            text_fp_1=fp_info.get("text_fp_1", ""),
            has_pdf_annotations=fp_info.get("has_pdf_annotations", 0),
        )

        # 경로가 달라졌고 다른 논문이 참조하지 않는 기존 PDF / 썸네일 정리
        try:
            from backend.database import _is_pdf_referenced_by_other_paper
            if old_filepath and old_filepath != new_rel_posix:
                if not _is_pdf_referenced_by_other_paper(paper_id, old_filepath, old_filename):
                    if old_pdf_path and old_pdf_path.exists() and old_pdf_path.resolve() != target_path.resolve():
                        old_pdf_path.unlink(missing_ok=True)
            if old_thumb and old_thumb != new_thumb:
                _unlink_thumbnail_if_unreferenced(old_thumb, exclude_paper_id=paper_id)
        except Exception as cleanup_err:
            logger.debug("[Reimport] Old artifact cleanup skipped: %s", cleanup_err)

    updated = get_paper_by_id(paper_id)
    notify_fulltext_changed([paper_id])
    return {
        "paper": updated,
        "paper_id": paper_id,
        "file_hash": computed_hash,
        "backup_created": backup_created,
    }


def restore_replaced_pdf(paper_id: int) -> Dict[str, Any]:
    """교체 전 1세대 백업본으로 논문 PDF를 되돌린다."""
    info = get_replaced_backup_info(paper_id)
    if not info:
        raise ValueError("복원할 직전 원본 PDF 백업이 없습니다.")
    bpath = Path(info["backup_path"])
    res = commit_paper_pdf_replacement(
        paper_id=paper_id,
        src_pdf_path=bpath,
        display_filename=str(info.get("orig_filename") or bpath.name),
        preserve_filename=True,
        backup_old=False,
        delete_source=False,
    )
    # 복원 완료 후 사용된 백업 메타 제거
    try:
        bdir = LIBRARY_ROOT / "backups" / "replaced_pdfs"
        (bdir / f"paper_{int(paper_id)}.latest.json").unlink(missing_ok=True)
        bpath.unlink(missing_ok=True)
    except Exception as exc:
        logger.debug("[Reimport] Backup meta cleanup skipped: %s", exc)
    return res


def attach_pdf_copy_to_paper(paper_id: int, src_pdf_path: Path, display_filename: str) -> Dict[str, Any]:
    """충돌 시 들어온 필기 PDF를 기존 논문의 연결 문서(첨부파일)로 보관한다."""
    paper = get_paper_by_id(paper_id)
    if not paper:
        raise ValueError("논문을 찾을 수 없습니다.")
    ATTACHMENTS_DIR.mkdir(parents=True, exist_ok=True)
    clean_orig = sanitize_attachment_filename(display_filename) or f"annotated_{paper_id}.pdf"
    if not clean_orig.lower().endswith(".pdf"):
        clean_orig += ".pdf"
    stored_name = f"att_{paper_id}_{uuid.uuid4().hex[:8]}_{clean_orig}"
    dst_path = ATTACHMENTS_DIR / stored_name
    with LIBRARY_WRITE_LOCK:
        shutil.copy2(str(src_pdf_path), str(dst_path))
    fsize = int(dst_path.stat().st_size)
    att = save_attachment(
        paper_id=paper_id,
        filename=stored_name,
        original_name=clean_orig,
        file_size=fsize,
        file_ext=".pdf",
    )
    return att


def _load_active_papers_for_matching() -> List[Dict[str, Any]]:
    with closing(get_connection()) as conn:
        rows = conn.cursor().execute(
            """
            SELECT id, uid, title, authors, year, filename, filepath, file_hash,
                   file_size, page_count, text_fp_0, text_fp_1, has_pdf_annotations
            FROM papers
            WHERE is_deleted = 0
            """
        ).fetchall()
        return [dict(r) for r in rows]


def _get_pdf_page_count(pdf_path: Path) -> int:
    doc = None
    try:
        doc = fitz.open(str(pdf_path))
        return max(1, len(doc))
    except Exception:
        return 1
    finally:
        if doc is not None:
            try:
                doc.close()
            except Exception as close_err:
                logger.debug("[Reimport] Close PDF skipped: %s", close_err)


def analyze_reimport_files(
    staged_entries: List[Dict[str, Any]],
    *,
    source: str = "upload",
    collection_id: Optional[int] = None,
) -> Dict[str, Any]:
    """스테이징된 PDF 파일 목록을 3단계 매칭 엔진으로 분석하고 검토용 배치를 생성한다.

    staged_entries 각 원소:
      - temp_path: Path (이 함수가 batch 디렉터리로 이동·보관)
      - original_filename: str
    """
    cleanup_stale_reimport_batches()
    batch_id = f"ri_{int(time.time())}_{secrets.token_hex(6)}"
    batch_dir = _get_reimport_staging_root() / batch_id
    batch_dir.mkdir(parents=True, exist_ok=True)

    active_papers = _load_active_papers_for_matching()
    by_uid = {str(p.get("uid") or "").strip(): p for p in active_papers if str(p.get("uid") or "").strip()}
    by_hash = {str(p.get("file_hash") or "").strip().lower(): p for p in active_papers if str(p.get("file_hash") or "").strip()}
    by_fp0: Dict[str, List[Dict[str, Any]]] = {}
    by_fp1: Dict[str, List[Dict[str, Any]]] = {}
    for p in active_papers:
        fp0 = str(p.get("text_fp_0") or "").strip()
        fp1 = str(p.get("text_fp_1") or "").strip()
        if fp0:
            by_fp0.setdefault(fp0, []).append(p)
        if fp1:
            by_fp1.setdefault(fp1, []).append(p)

    active_lib_id = get_active_library_id() or ""
    dhash_cache: Dict[int, Optional[int]] = {}

    items: List[Dict[str, Any]] = []
    seen_batch_hashes: set = set()
    counts = {
        "replace": 0,
        "conflict": 0,
        "candidate": 0,
        "new": 0,
        "unchanged": 0,
    }

    for idx, entry in enumerate(staged_entries):
        src_path = Path(entry["temp_path"])
        orig_name = str(entry.get("original_filename") or src_path.name)
        item_id = f"item_{idx}_{secrets.token_hex(3)}"
        stored_pdf = batch_dir / f"{item_id}.pdf"
        if entry.get("move_temp", True):
            try:
                os.replace(str(src_path), str(stored_pdf))
            except OSError:
                shutil.copy2(str(src_path), str(stored_pdf))
                src_path.unlink(missing_ok=True)
        else:
            shutil.copy2(str(src_path), str(stored_pdf))

        file_size = int(stored_pdf.stat().st_size)
        file_hash = _sha256_file(stored_pdf).lower()
        page_count = _get_pdf_page_count(stored_pdf)

        # 동일 바이너리 해시 체크 (변경 없음)
        exact_hash_paper = by_hash.get(file_hash)
        if exact_hash_paper is not None or file_hash in seen_batch_hashes:
            counts["unchanged"] += 1
            items.append({
                "item_id": item_id,
                "stored_filename": stored_pdf.name,
                "original_filename": orig_name,
                "file_size": file_size,
                "file_hash": file_hash,
                "page_count": page_count,
                "has_pdf_annotations": int((exact_hash_paper or {}).get("has_pdf_annotations") or 0),
                "match_tier": "identical",
                "confidence": 1.0,
                "conflict": False,
                "default_action": "skip",
                "matched_paper": {
                    "id": int(exact_hash_paper["id"]),
                    "title": str(exact_hash_paper.get("title") or exact_hash_paper.get("filename") or ""),
                    "authors": str(exact_hash_paper.get("authors") or ""),
                    "year": str(exact_hash_paper.get("year") or ""),
                    "filename": str(exact_hash_paper.get("filename") or ""),
                    "file_size": int(exact_hash_paper.get("file_size") or 0),
                    "has_pdf_annotations": int(exact_hash_paper.get("has_pdf_annotations") or 0),
                } if exact_hash_paper else None,
            })
            continue
        seen_batch_hashes.add(file_hash)

        pdf_meta = extract_paperdana_pdf_meta(stored_pdf)
        fp_info = extract_pdf_fingerprints_and_annots(stored_pdf)
        has_annots = int(fp_info.get("has_pdf_annotations") or 0)
        if not has_annots:
            has_annots = detect_pdf_annotations(stored_pdf)
        fp0 = str(fp_info.get("text_fp_0") or "").strip()
        fp1 = str(fp_info.get("text_fp_1") or "").strip()

        matched_paper: Optional[Dict[str, Any]] = None
        match_tier = "new"
        confidence = 0.0
        conflict = False
        export_hash_ref = str(pdf_meta.get("export_hash") or "").strip().lower()

        # 1차 매칭: Paperdana-UID (다른 서재 UID는 무시)
        if matched_paper is None and pdf_meta.get("paper_uid"):
            meta_lib = str(pdf_meta.get("library_id") or "").strip()
            if not meta_lib or not active_lib_id or meta_lib == active_lib_id:
                cand = by_uid.get(pdf_meta["paper_uid"])
                if cand is not None:
                    matched_paper = cand
                    match_tier = "uid"
                    confidence = 1.0

        # 2차 매칭: 본문 텍스트 지문(text_fp_0 / text_fp_1) + 페이지 수 근접
        if matched_paper is None and (fp0 or fp1):
            candidates: Dict[int, Dict[str, Any]] = {}
            if fp0 and fp0 in by_fp0:
                for c in by_fp0[fp0]:
                    if abs(int(c.get("page_count") or 1) - page_count) <= 2:
                        candidates[int(c["id"])] = c
            if fp1 and fp1 in by_fp1:
                for c in by_fp1[fp1]:
                    if abs(int(c.get("page_count") or 1) - page_count) <= 2:
                        candidates[int(c["id"])] = c
            if len(candidates) == 1:
                matched_paper = next(iter(candidates.values()))
                match_tier = "fingerprint"
                confidence = 0.9
            elif len(candidates) > 1:
                # 파일명 유사도로 1건 특정 가능한 경우만 후보 제시
                in_stem = _normalize_stem_for_scan_match(orig_name)
                scored = sorted(
                    candidates.values(),
                    key=lambda c: difflib.SequenceMatcher(
                        None, in_stem, _normalize_stem_for_scan_match(c.get("filename") or "")
                    ).ratio(),
                    reverse=True,
                )
                matched_paper = scored[0]
                match_tier = "scan_candidate"
                confidence = 0.7

        # 3차 매칭: 텍스트 없는 스캔본 전용 (페이지 수 + 파일명 정규화 + 1쪽 dHash)
        if matched_paper is None and not fp0 and not fp1:
            in_stem = _normalize_stem_for_scan_match(orig_name)
            in_dhash = compute_first_page_dhash(stored_pdf)
            best_cand: Optional[Dict[str, Any]] = None
            best_score = 0.0
            for c in active_papers:
                if abs(int(c.get("page_count") or 1) - page_count) > 1:
                    continue
                c_stem = _normalize_stem_for_scan_match(c.get("filename") or "")
                name_ratio = difflib.SequenceMatcher(None, in_stem, c_stem).ratio() if (in_stem and c_stem) else 0.0
                if name_ratio < 0.72:
                    continue
                if in_dhash is not None:
                    cid = int(c["id"])
                    if cid not in dhash_cache:
                        try:
                            cpath = resolve_library_path(c.get("filepath") or "")
                            dhash_cache[cid] = compute_first_page_dhash(cpath)
                        except Exception:
                            dhash_cache[cid] = None
                    c_dhash = dhash_cache.get(cid)
                    if c_dhash is not None and _hamming_distance_64(in_dhash, c_dhash) > 10:
                        continue
                if name_ratio > best_score:
                    best_score = name_ratio
                    best_cand = c
            if best_cand is not None:
                matched_paper = best_cand
                match_tier = "scan_candidate"
                confidence = 0.6

        # 충돌 판정: export_hash가 알려져 있고 현재 DB의 file_hash가 달라졌다면 양쪽 동시 수정
        if matched_paper is not None:
            cur_db_hash = str(matched_paper.get("file_hash") or "").strip().lower()
            if export_hash_ref and cur_db_hash and export_hash_ref != cur_db_hash:
                conflict = True

        if matched_paper is None:
            default_action = "import_new"
            counts["new"] += 1
        elif conflict:
            default_action = "skip"
            counts["conflict"] += 1
        elif match_tier == "scan_candidate":
            default_action = "skip"
            counts["candidate"] += 1
        else:
            default_action = "replace"
            counts["replace"] += 1

        items.append({
            "item_id": item_id,
            "stored_filename": stored_pdf.name,
            "original_filename": orig_name,
            "file_size": file_size,
            "file_hash": file_hash,
            "page_count": page_count,
            "has_pdf_annotations": has_annots,
            "match_tier": match_tier,
            "confidence": confidence,
            "conflict": conflict,
            "default_action": default_action,
            "matched_paper": {
                "id": int(matched_paper["id"]),
                "title": str(matched_paper.get("title") or matched_paper.get("filename") or ""),
                "authors": str(matched_paper.get("authors") or ""),
                "year": str(matched_paper.get("year") or ""),
                "filename": str(matched_paper.get("filename") or ""),
                "file_size": int(matched_paper.get("file_size") or 0),
                "page_count": int(matched_paper.get("page_count") or 1),
                "has_pdf_annotations": int(matched_paper.get("has_pdf_annotations") or 0),
            } if matched_paper else None,
        })

    manifest = {
        "batch_id": batch_id,
        "source": source,
        "collection_id": collection_id,
        "created_at": _utc_now_iso(),
        "items": items,
    }
    (batch_dir / "batch.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    has_reimport_candidates = (counts["replace"] + counts["conflict"] + counts["candidate"]) > 0
    return {
        "batch_id": batch_id,
        "source": source,
        "collection_id": collection_id,
        "has_reimport_candidates": has_reimport_candidates,
        "summary": counts,
        "items": items,
    }


def delete_reimport_batch(batch_id: str) -> bool:
    clean_id = re.sub(r"[^A-Za-z0-9_-]", "", str(batch_id or ""))
    if not clean_id:
        return False
    bdir = Path(tempfile.gettempdir()) / "paperdana_reimport_staging" / clean_id
    if bdir.exists() and bdir.is_dir():
        shutil.rmtree(bdir, ignore_errors=True)
        return True
    return False


def commit_reimport_batch(
    batch_id: str,
    decisions: List[Dict[str, Any]],
    *,
    collection_id: Optional[int] = None,
) -> Dict[str, Any]:
    """검토 모달에서 확정된 항목별 액션(replace / attach_copy / import_new / skip)을 일괄 적용한다."""
    clean_id = re.sub(r"[^A-Za-z0-9_-]", "", str(batch_id or ""))
    if not clean_id:
        raise ValueError("유효하지 않은 배치 ID입니다.")
    batch_dir = Path(tempfile.gettempdir()) / "paperdana_reimport_staging" / clean_id
    manifest_path = batch_dir / "batch.json"
    if not manifest_path.exists():
        raise ValueError("재반입 검토 세션이 만료되었거나 존재하지 않습니다.")

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    items_by_id = {str(it["item_id"]): it for it in manifest.get("items") or []}
    effective_col_id = collection_id if collection_id is not None else manifest.get("collection_id")

    decision_map: Dict[str, Dict[str, Any]] = {}
    for d in decisions or []:
        iid = str(d.get("item_id") or "")
        if iid in items_by_id:
            decision_map[iid] = d

    replaced_papers: List[Dict[str, Any]] = []
    attached_papers: List[Dict[str, Any]] = []
    imported_filenames: List[str] = []
    precomputed_hashes: Dict[str, str] = {}
    skipped_count = 0
    errors: List[Dict[str, str]] = []
    connected_duplicates = 0

    target_col = get_collection_by_id(int(effective_col_id)) if effective_col_id else None

    for iid, item in items_by_id.items():
        dec = decision_map.get(iid) or {}
        action = str(dec.get("action") or item.get("default_action") or "skip").strip().lower()
        target_pid = dec.get("target_paper_id")
        if target_pid is None and item.get("matched_paper"):
            target_pid = item["matched_paper"]["id"]

        stored_pdf = batch_dir / str(item["stored_filename"])
        orig_name = str(item.get("original_filename") or "문헌.pdf")

        if item.get("match_tier") == "identical":
            if effective_col_id and target_col and item.get("matched_paper"):
                add_paper_to_collection(int(item["matched_paper"]["id"]), int(effective_col_id))
                connected_duplicates += 1
            skipped_count += 1
            continue

        if action == "skip" or not stored_pdf.exists():
            skipped_count += 1
            continue

        try:
            if action == "replace":
                if not target_pid:
                    raise ValueError("교체 대상 논문이 지정되지 않았습니다.")
                res = commit_paper_pdf_replacement(
                    paper_id=int(target_pid),
                    src_pdf_path=stored_pdf,
                    display_filename=orig_name,
                    preserve_filename=True,
                    backup_old=True,
                    delete_source=False,
                )
                replaced_papers.append({
                    "paper_id": int(target_pid),
                    "title": str((res.get("paper") or {}).get("title") or orig_name),
                    "file_hash": res.get("file_hash") or "",
                    "backup_created": bool(res.get("backup_created")),
                })
            elif action == "attach_copy":
                if not target_pid:
                    raise ValueError("첨부 대상 논문이 지정되지 않았습니다.")
                att = attach_pdf_copy_to_paper(int(target_pid), stored_pdf, orig_name)
                attached_papers.append({
                    "paper_id": int(target_pid),
                    "attachment_id": att.get("id"),
                    "filename": att.get("original_name") or orig_name,
                })
            elif action == "import_new":
                PAPERS_DIR.mkdir(parents=True, exist_ok=True)
                clean_name = sanitize_filename(orig_name) or "문헌.pdf"
                if not clean_name.lower().endswith(".pdf"):
                    clean_name += ".pdf"
                fhash = str(item.get("file_hash") or _sha256_file(stored_pdf))
                disambiguate_trashed_collision(fhash, clean_name)
                with LIBRARY_WRITE_LOCK:
                    dst_path = PAPERS_DIR / clean_name
                    counter = 1
                    stem = Path(clean_name).stem
                    while dst_path.exists():
                        clean_name = f"{stem}_{counter}.pdf"
                        dst_path = PAPERS_DIR / clean_name
                        counter += 1
                    shutil.copy2(str(stored_pdf), str(dst_path))
                imported_filenames.append(clean_name)
                precomputed_hashes[clean_name] = fhash
            else:
                skipped_count += 1
        except Exception as exc:
            logger.error("[Reimport] Commit error for %s (%s): %s", orig_name, action, exc)
            errors.append({"item_id": iid, "filename": orig_name, "error": str(exc)})

    if imported_filenames:
        scan_papers_directory(PAPERS_DIR, False, precomputed_hashes, True)
        if effective_col_id and target_col:
            for fn in imported_filenames:
                p = get_paper_by_filename(fn)
                if p:
                    add_paper_to_collection(int(p["id"]), int(effective_col_id))

    if replaced_papers or attached_papers or imported_filenames or connected_duplicates:
        try:
            from backend.database import maybe_create_auto_backup
            maybe_create_auto_backup(min_interval_sec=0, force_if_modified=True)
        except Exception as b_err:
            logger.debug("[Reimport] Auto backup skipped: %s", b_err)

    shutil.rmtree(batch_dir, ignore_errors=True)

    parts: List[str] = []
    if replaced_papers:
        parts.append(f"PDF 교체 {len(replaced_papers)}편")
    if attached_papers:
        parts.append(f"첨부 보관 {len(attached_papers)}편")
    if imported_filenames:
        parts.append(f"신규 등록 {len(imported_filenames)}편")
    if connected_duplicates:
        parts.append(f"기존 논문 컬렉션 추가 {connected_duplicates}편")
    if not parts and skipped_count:
        parts.append(f"변경 없음 {skipped_count}편")
    message = " · ".join(parts) if parts else "반영할 항목이 없습니다."

    return {
        "status": "success",
        "replaced_count": len(replaced_papers),
        "replaced_papers": replaced_papers,
        "attached_count": len(attached_papers),
        "attached_papers": attached_papers,
        "imported_count": len(imported_filenames),
        "imported_files": imported_filenames,
        "connected_count": connected_duplicates,
        "skipped_count": skipped_count,
        "errors": errors,
        "message": message,
    }
