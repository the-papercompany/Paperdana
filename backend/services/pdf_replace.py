"""
논문 PDF 안전하게 바꾸기 (본체 서비스, v0.10.35).

전에는 OCR 추가 기능 안(replacer.py)에 있었다. 추가 기능 규격 v1 에서 본체 통로(SDK)의
sdk.papers.replace_pdf / restore_original 이 이것을 쓴다 — 어떤 추가 기능이든 같은 방식으로 파일을 바꾸게.

- LIBRARY_WRITE_LOCK 아래에서 바꾼다.
- 최초 원본을 원하는 자리(backup_path)에 한 번만 보관한다(이미 있으면 덮어쓰지 않는다).
- Windows 파일 잠금에 대비해 os.replace 를 몇 번 다시 해 보고, 드라이브가 다르면 복사로 바꾼다.
- DB 의 파일 정보(크기·해시·쪽 수·지문)를 맞추고 본문 색인에 알린다.
"""

import hashlib
import logging
import os
import shutil
import tempfile
import time
from pathlib import Path
from typing import Any, Dict, Optional

import pymupdf as fitz

from backend.config import LIBRARY_WRITE_LOCK, current_snapshot, resolve_library_path, to_relative_posix
from backend.db.connection import is_library_read_only
from backend.db.paper_repo import get_paper_by_id, unlink_thumbnail_if_unreferenced, update_paper_file_info
from backend.services.fulltext_indexer import notify_fulltext_changed

logger = logging.getLogger("paperdana.services.pdf_replace")

# Windows: 본문 색인기·썸네일이 PDF 를 읽는 동안에는 바꿀 수 없다(WinError 5/32). 잠깐씩 늘려 가며 ~10초 기다린다.
# (v0.10.34 까지는 1초만 기다려, 색인 중인 논문을 바꾸면 '파일을 바꾸지 못했습니다'가 났다)
RETRY_DELAYS = (0.1, 0.2, 0.3, 0.5, 0.5, 0.8, 1.0, 1.0, 1.5, 1.5, 2.0)


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(65536):
            h.update(chunk)
    return h.hexdigest()


def paper_pdf_path(paper: Dict[str, Any]) -> Optional[Path]:
    """논문 PDF 의 실제 경로. 없으면 None. (심볼릭 링크 및 서재 경계 밖 경로 차단)"""
    from backend.config import PAPERS_DIR, get_library_root
    fpath = paper.get("filepath")
    if fpath:
        try:
            raw_p = Path(str(fpath).strip())
            raw_cand = raw_p if raw_p.is_absolute() else (get_library_root() / raw_p)
            if raw_cand.is_symlink():
                return None
        except Exception:
            pass
        target = resolve_library_path(fpath)
        if target is not None and not target.is_symlink() and target.exists():
            return target
    fname = paper.get("filename")
    if fname:
        safe_name = Path(fname).name
        if safe_name and safe_name not in (".", ".."):
            alt = PAPERS_DIR / safe_name
            try:
                if not alt.is_symlink() and alt.exists() and alt.resolve().is_relative_to(PAPERS_DIR.resolve()):
                    return alt
            except Exception:
                pass
    return None


def replace_pdf(
    paper_id: int,
    new_source: Path,
    backup_path: Optional[Path] = None,
    *,
    expected_root: Optional[Path] = None,
) -> Dict[str, Any]:
    """논문 PDF 를 new_source 로 바꾼다. backup_path 가 있으면 그 자리에 최초 원본을 (없을 때만) 보관한다.
    new_source 는 옮겨지므로(이동) 호출한 쪽에서 지우지 않아도 된다."""
    try:
        doc = fitz.open(str(new_source), filetype="pdf")
        new_pages = len(doc)
        doc.close()
    except Exception as e:
        raise ValueError(f"유효하지 않은 PDF 파일입니다: {e}")
    if new_pages <= 0:
        raise ValueError("바꿀 PDF 파일의 쪽 수가 0입니다.")

    from backend.library_runtime import runtime_manager
    caller_root = (expected_root or current_snapshot().root).resolve()
    if expected_root is not None and not runtime_manager.is_mounted(caller_root):
        raise RuntimeError("서재가 언마운트되었거나 대상이 변경되어 백그라운드 PDF 반영을 중단했습니다.")

    with LIBRARY_WRITE_LOCK:
        # DAT-P0-01: 읽기 전용 강등 또는 백그라운드 작업 중 서재 언마운트/불일치 시 오염 덮어쓰기 원천 차단
        if is_library_read_only():
            raise PermissionError("읽기 전용 상태에서는 논문 PDF 원본을 교체할 수 없습니다.")
        if current_snapshot().root.resolve() != caller_root or not runtime_manager.is_mounted(caller_root):
            raise RuntimeError("서재가 언마운트되었거나 대상이 변경되어 백그라운드 PDF 반영을 중단했습니다.")

        # DAT-P1-02: 이름 변경 등 동시 수정과 어긋나지 않도록 락 내부에서 논문 및 대상 경로 재조회
        paper = get_paper_by_id(paper_id)
        if not paper:
            raise ValueError(f"논문 #{paper_id}을 찾을 수 없습니다.")
        target = paper_pdf_path(paper)
        if target is None:
            raise FileNotFoundError(f"논문 #{paper_id}의 디스크 파일을 찾을 수 없습니다.")

        made_backup = False
        if backup_path is not None and not backup_path.exists():
            backup_path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(target, backup_path)
            made_backup = True
            logger.info("[PdfReplace] 논문 #%d 최초 원본 보관: %s", paper_id, backup_path)

        replaced, last_err = False, None
        for delay in (0.0,) + RETRY_DELAYS:
            if delay:
                time.sleep(delay)
            try:
                os.replace(new_source, target)
                replaced = True
                break
            except OSError as e:
                if getattr(e, "winerror", None) == 17 or "different disk drive" in str(e).lower():
                    try:
                        shutil.copyfile(new_source, target)
                        try:
                            Path(new_source).unlink(missing_ok=True)
                        except OSError as ue:
                            logger.debug("temp source cleanup skipped: %s", ue)
                        replaced = True
                        break
                    except Exception as ce:
                        last_err = ce
                else:
                    last_err = e
        if not replaced:
            if made_backup:   # 바꾸지 못했으면 방금 만든 '원본 보관'도 지운다 (되돌릴 것이 없는데 [원본으로 되돌리기]가 보이지 않게)
                try:
                    backup_path.unlink(missing_ok=True)  # type: ignore[union-attr]
                except OSError as ue:
                    logger.debug("backup cleanup skipped: %s", ue)
            logger.warning("[PdfReplace] 논문 #%d 파일 교체 실패: %s", paper_id, last_err)
            raise OSError("PDF 를 다른 곳(본문 색인, 리더 등)에서 쓰는 중이라 바꾸지 못했습니다. 잠시 뒤에 다시 시도해 주세요.")

        size = target.stat().st_size
        digest = _sha256(target)
        mtime = int(target.stat().st_mtime_ns)
        fp: Dict[str, Any] = {}
        try:
            from backend.services.dedup_service import extract_pdf_fingerprints_and_annots
            fp = extract_pdf_fingerprints_and_annots(target)
        except Exception as e:
            logger.debug("fingerprint extraction error on replace: %s", e)

        new_thumb: Optional[str] = None
        try:
            from backend.config import THUMBNAILS_DIR
            from backend.metadata_extractor import render_page_to_webp
            with fitz.open(str(target)) as pdf_doc:
                if len(pdf_doc) > 0:
                    THUMBNAILS_DIR.mkdir(parents=True, exist_ok=True)
                    thumb_name = f"{digest}.webp"
                    if render_page_to_webp(pdf_doc[0], THUMBNAILS_DIR / thumb_name):
                        new_thumb = thumb_name
        except Exception as thumb_err:
            logger.debug("thumbnail refresh error on replace: %s", thumb_err)

        old_thumb = (paper.get("thumbnail_path") or "").strip()
        update_paper_file_info(
            paper_id=paper_id, filename=target.name, filepath=to_relative_posix(target),
            file_size=size, file_hash=digest, page_count=new_pages, file_mtime_ns=mtime,
            thumbnail_path=new_thumb,
            text_fp_0=fp.get("text_fp_0", ""),
            text_fp_1=fp.get("text_fp_1", ""),
            has_pdf_annotations=fp.get("has_pdf_annotations", 0),
        )
        if old_thumb and new_thumb and Path(old_thumb).name != Path(new_thumb).name:
            unlink_thumbnail_if_unreferenced(old_thumb, exclude_paper_id=paper_id)
        notify_fulltext_changed([paper_id])

    logger.info("[PdfReplace] 논문 #%d 파일 교체 완료 (크기 %d)", paper_id, size)
    return {"paper_id": paper_id, "filename": target.name, "file_size": size, "page_count": new_pages,
            "original_kept": bool(backup_path is not None and backup_path.exists())}


def restore_from(paper_id: int, backup_path: Path) -> Dict[str, Any]:
    """보관한 원본으로 되돌리고 보관본은 지운다."""
    if not backup_path.exists():
        raise FileNotFoundError(f"논문 #{paper_id}의 보관한 원본을 찾을 수 없습니다.")
    fd, tmp = tempfile.mkstemp(prefix="restore_", suffix=".pdf.tmp")
    os.close(fd)
    tmp_path = Path(tmp)
    try:
        shutil.copy2(backup_path, tmp_path)
        res = replace_pdf(paper_id, tmp_path, backup_path=None)
    finally:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError as e:
            logger.debug("임시 복원 파일 정리 건너뜀: %s", e)
    try:
        backup_path.unlink(missing_ok=True)
    except OSError as e:
        logger.warning("보관본을 지우지 못했습니다: %s", e)
    return res
