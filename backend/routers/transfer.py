"""Paperdana 논문 공유 스테이징 · 필기본 재반입 · HTTPS WebRTC P2P · LAN QR 전송 라우터."""

from __future__ import annotations

import asyncio
import logging
import re
import secrets
import tempfile
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import quote, urlparse

import requests
from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from pydantic import BaseModel
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool

from backend.account.client import get_api_base, get_auth_base
from backend.config import (
    STATIC_DIR,
    get_active_library_id,
    resolve_library_path,
)
from backend.db.paper_repo import get_paper_by_id
from backend.package_exporter import get_paper_stem_safe
from backend.routers.common import (
    MAX_PDF_UPLOAD_BYTES,
    _get_active_export_templates,
    get_configured_access_token,
    is_local_same_pc,
    stream_upload_with_limit,
    verify_local_or_valid_token,
)
from backend.server_config import load_server_config
from backend.services.export_staging_service import (
    ensure_paper_uid,
    prepare_share_staging,
    resolve_target_papers,
    tag_pdf_copy,
)
from backend.services.reimport_service import (
    analyze_reimport_files,
    commit_reimport_batch,
    delete_reimport_batch,
    get_replaced_backup_info,
    restore_replaced_pdf,
)
from backend.services.transfer_session_service import (
    analyze_session_uploads,
    create_transfer_session,
    detect_local_lan_ipv4s,
    get_session_status,
    get_valid_session,
    prepare_session_pdf_for_download,
    prepare_session_zip_for_download,
    record_session_uploaded_file,
    resolve_mdns_ipv4,
    revoke_session,
)
from backend.version import __build__, __version__

logger = logging.getLogger("paperdana.routers.transfer")

router = APIRouter(tags=["Share, Reimport & Tablet Transfer"])

_TOKEN_PATH_RE = re.compile(r"^[A-Za-z0-9_-]{16,64}$")
_P2P_ROOM_ID_RE = re.compile(r"^tr_[A-Za-z0-9_-]{8,32}$")
_P2P_HOST_TOKEN_RE = re.compile(r"^[A-Za-z0-9_-]{12,80}$")
_MAX_P2P_WS_FRAME_BYTES = 16 * 1024  # 16 KiB
_P2P_ROOM_CREATE_TIMEOUT_SEC = 6.0


class P2PRoomCreateRequest(BaseModel):
    mode: str = "send"  # "send" | "receive"
    paper_ids: Optional[List[int]] = None
    collection_id: Optional[int] = None
    include_sub: bool = True
    allow_upload: bool = True


class P2PResolveMdnsRequest(BaseModel):
    hostname: str


class SharePrepareRequest(BaseModel):
    paper_ids: Optional[List[int]] = None
    collection_id: Optional[int] = None
    include_sub: bool = True
    as_zip: Optional[bool] = None
    action: str = "copy"


class ReimportDecisionItem(BaseModel):
    item_id: str
    action: str = "skip"
    target_paper_id: Optional[int] = None


class ReimportCommitRequest(BaseModel):
    batch_id: str
    decisions: List[ReimportDecisionItem] = []
    collection_id: Optional[int] = None


class TransferSessionCreateRequest(BaseModel):
    paper_ids: Optional[List[int]] = None
    collection_id: Optional[int] = None
    include_sub: bool = True
    allow_upload: bool = True


# ==============================================================================
# 1. OS Native Share / Copy / Email / Reveal Staging (Local Host Only)
# ==============================================================================

@router.post("/api/share/prepare")
async def api_prepare_share_staging(req: SharePrepareRequest, request: Request):
    local_ok = is_local_same_pc(request)
    if not local_ok:
        raise HTTPException(status_code=403, detail="본체 PC에서만 파일 공유 준비를 사용할 수 있습니다.")
    try:
        return await run_in_threadpool(
            prepare_share_staging,
            paper_ids=req.paper_ids,
            collection_id=req.collection_id,
            include_sub=req.include_sub,
            as_zip=req.as_zip,
            action=req.action,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


# ==============================================================================
# 2. 3-Tier Annotated PDF Reimport & 1-Gen Undo Backup
# ==============================================================================

@router.post("/api/reimport/analyze")
async def api_reimport_analyze(
    request: Request,
    files: List[UploadFile] = File(...),
    collection_id: Optional[int] = Form(None),
):
    verify_local_or_valid_token(request)
    if not files:
        raise HTTPException(status_code=400, detail="분석할 PDF 파일이 없습니다.")

    staged_entries: List[Dict[str, Any]] = []
    tmp_dir = Path(tempfile.mkdtemp(prefix="pd_reimp_in_"))
    try:
        for file in files:
            fname = str(file.filename or "").strip()
            if not fname or not fname.lower().endswith(".pdf"):
                continue
            tmp_pdf = tmp_dir / f"in_{uuid.uuid4().hex[:8]}.pdf"
            await stream_upload_with_limit(
                upload_file=file,
                target_path=tmp_pdf,
                max_bytes=MAX_PDF_UPLOAD_BYTES,
                require_pdf_magic=True,
            )
            staged_entries.append({
                "temp_path": tmp_pdf,
                "original_filename": fname,
                "move_temp": True,
            })
            try:
                await file.close()
            except Exception as close_err:
                logger.debug("[Transfer] UploadFile close skipped: %s", close_err)

        if not staged_entries:
            raise HTTPException(status_code=400, detail="유효한 PDF 파일이 없습니다.")

        return await run_in_threadpool(
            analyze_reimport_files,
            staged_entries,
            source="upload",
            collection_id=collection_id,
        )
    finally:
        try:
            for leftover in tmp_dir.iterdir():
                leftover.unlink(missing_ok=True)
            tmp_dir.rmdir()
        except Exception as cleanup_err:
            logger.debug("[Transfer] Temp dir cleanup skipped: %s", cleanup_err)


@router.post("/api/reimport/commit")
async def api_reimport_commit(req: ReimportCommitRequest, request: Request):
    verify_local_or_valid_token(request)
    try:
        decisions_raw = [d.model_dump() for d in req.decisions]
        return await run_in_threadpool(
            commit_reimport_batch,
            req.batch_id,
            decisions_raw,
            collection_id=req.collection_id,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.delete("/api/reimport/{batch_id}")
async def api_reimport_cancel(batch_id: str, request: Request):
    verify_local_or_valid_token(request)
    deleted = await run_in_threadpool(delete_reimport_batch, batch_id)
    return {"ok": True, "deleted": deleted}


@router.get("/api/papers/{paper_id}/replaced-backup")
async def api_get_replaced_backup(paper_id: int):
    info = await run_in_threadpool(get_replaced_backup_info, paper_id)
    if not info:
        return {"exists": False}
    return {
        "exists": True,
        "paper_id": int(paper_id),
        "orig_filename": str(info.get("orig_filename") or ""),
        "replaced_at": str(info.get("replaced_at") or ""),
    }


@router.post("/api/papers/{paper_id}/restore-replaced")
async def api_restore_replaced_pdf(paper_id: int, request: Request):
    verify_local_or_valid_token(request)
    try:
        res = await run_in_threadpool(restore_replaced_pdf, paper_id)
        return {
            "status": "success",
            "paper": res.get("paper"),
            "message": "교체 전 원본 PDF로 되돌렸습니다.",
        }
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


# ==============================================================================
# 3. LAN QR Transfer Sessions (Host Control + Scoped Public Tablet Endpoints)
# ==============================================================================

@router.post("/api/transfer/sessions")
async def api_create_transfer_session(req: TransferSessionCreateRequest, request: Request):
    verify_local_or_valid_token(request)
    try:
        host_hint = request.headers.get("host") or ""
        scheme_hint = request.url.scheme or "http"
        return await run_in_threadpool(
            create_transfer_session,
            paper_ids=req.paper_ids,
            collection_id=req.collection_id,
            include_sub=req.include_sub,
            allow_upload=req.allow_upload,
            host_hint=host_hint,
            scheme_hint=scheme_hint,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.get("/api/transfer/sessions/{token}/status")
async def api_get_transfer_session_status(token: str):
    if not _TOKEN_PATH_RE.fullmatch(str(token or "")):
        raise HTTPException(status_code=404, detail="전송 세션을 찾을 수 없습니다.")
    status = get_session_status(token)
    if status is None:
        return JSONResponse(status_code=404, content={"active": False, "detail": "만료되었거나 종료된 전송 세션입니다."})
    return status


@router.post("/api/transfer/sessions/{token}/pull-uploads")
async def api_pull_transfer_session_uploads(token: str, request: Request):
    verify_local_or_valid_token(request)
    if not _TOKEN_PATH_RE.fullmatch(str(token or "")):
        raise HTTPException(status_code=404, detail="전송 세션을 찾을 수 없습니다.")
    try:
        return await run_in_threadpool(analyze_session_uploads, token)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.delete("/api/transfer/sessions/{token}")
async def api_revoke_transfer_session(token: str, request: Request):
    verify_local_or_valid_token(request)
    if not _TOKEN_PATH_RE.fullmatch(str(token or "")):
        return {"ok": True, "revoked": False}
    revoked = revoke_session(token)
    return {"ok": True, "revoked": revoked}


@router.get("/transfer/{token}")
async def serve_public_transfer_page(token: str):
    if not _TOKEN_PATH_RE.fullmatch(str(token or "")) or get_valid_session(token) is None:
        return HTMLResponse(
            content=(
                "<!doctype html><html lang=\"ko\"><head><meta charset=\"utf-8\">"
                "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
                "<title>Paperdana 기기 전송</title></head>"
                "<body><main style=\"font-family:sans-serif;max-width:420px;margin:48px auto;padding:0 16px;text-align:center\">"
                "<h1>전송 세션이 만료되었습니다</h1>"
                "<p>PC Paperdana에서 QR 전송을 다시 열어 주세요.</p>"
                "</main></body></html>"
            ),
            status_code=404,
            headers={"Cache-Control": "no-store"},
        )
    tpl_file = STATIC_DIR / "transfer.html"
    if not tpl_file.exists():
        raise HTTPException(status_code=404, detail="전송 페이지를 찾을 수 없습니다.")
    html = (
        tpl_file.read_text(encoding="utf-8")
        .replace("{{VERSION}}", __version__)
        .replace("{{BUILD}}", __build__)
    )
    return HTMLResponse(
        content=html,
        headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
    )


@router.get("/api/transfer/public/{token}/info")
async def api_public_transfer_info(token: str):
    if not _TOKEN_PATH_RE.fullmatch(str(token or "")):
        raise HTTPException(status_code=404, detail="유효하지 않은 전송 세션입니다.")
    status = get_session_status(token)
    if status is None:
        raise HTTPException(status_code=404, detail="만료되었거나 종료된 전송 세션입니다.")
    return status


@router.get("/api/transfer/public/{token}/files/{paper_id}")
async def api_public_transfer_download_file(token: str, paper_id: int):
    if not _TOKEN_PATH_RE.fullmatch(str(token or "")):
        raise HTTPException(status_code=404, detail="유효하지 않은 전송 세션입니다.")
    try:
        pdf_path, fname = await run_in_threadpool(prepare_session_pdf_for_download, token, paper_id)
    except KeyError:
        raise HTTPException(status_code=404, detail="만료되었거나 종료된 전송 세션입니다.")
    except PermissionError:
        raise HTTPException(status_code=403, detail="이 전송 세션에 포함되지 않은 논문입니다.")
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="PDF 파일을 찾을 수 없습니다.")

    encoded = quote(fname)
    return FileResponse(
        path=str(pdf_path),
        media_type="application/pdf",
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{encoded}",
            "Cache-Control": "no-store",
        },
    )


@router.get("/api/transfer/public/{token}/zip")
async def api_public_transfer_download_zip(token: str):
    if not _TOKEN_PATH_RE.fullmatch(str(token or "")):
        raise HTTPException(status_code=404, detail="유효하지 않은 전송 세션입니다.")
    try:
        zip_path, fname = await run_in_threadpool(prepare_session_zip_for_download, token)
    except KeyError:
        raise HTTPException(status_code=404, detail="만료되었거나 종료된 전송 세션입니다.")
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="다운로드할 파일이 없습니다.")

    encoded = quote(fname)
    return FileResponse(
        path=str(zip_path),
        media_type="application/zip",
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{encoded}",
            "Cache-Control": "no-store",
        },
    )


@router.post("/api/transfer/public/{token}/upload")
async def api_public_transfer_upload(token: str, files: List[UploadFile] = File(...)):
    if not _TOKEN_PATH_RE.fullmatch(str(token or "")) or get_valid_session(token) is None:
        raise HTTPException(status_code=404, detail="만료되었거나 종료된 전송 세션입니다.")
    if not files:
        raise HTTPException(status_code=400, detail="전송할 PDF 파일이 없습니다.")

    results: List[Dict[str, Any]] = []
    tmp_dir = Path(tempfile.mkdtemp(prefix="pd_qrup_"))
    try:
        for file in files:
            fname = str(file.filename or "").strip()
            if not fname or not fname.lower().endswith(".pdf"):
                continue
            tmp_pdf = tmp_dir / f"up_{uuid.uuid4().hex[:8]}.pdf"
            fsize, _ = await stream_upload_with_limit(
                upload_file=file,
                target_path=tmp_pdf,
                max_bytes=MAX_PDF_UPLOAD_BYTES,
                require_pdf_magic=True,
            )
            try:
                rec = await run_in_threadpool(
                    record_session_uploaded_file,
                    token,
                    tmp_pdf,
                    fname,
                    fsize,
                )
                results.append(rec)
            except KeyError as exc:
                raise HTTPException(status_code=404, detail=str(exc))
            except PermissionError as exc:
                raise HTTPException(status_code=403, detail=str(exc))
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc))
            finally:
                try:
                    await file.close()
                except Exception as close_err:
                    logger.debug("[Transfer] Public upload close skipped: %s", close_err)
    finally:
        try:
            for leftover in tmp_dir.iterdir():
                leftover.unlink(missing_ok=True)
            tmp_dir.rmdir()
        except Exception as cleanup_err:
            logger.debug("[Transfer] Public upload temp dir cleanup skipped: %s", cleanup_err)

    if not results:
        raise HTTPException(status_code=400, detail="유효한 PDF 파일이 없습니다.")

    return {
        "ok": True,
        "count": len(results),
        "uploaded_count": results[-1]["uploaded_count"],
        "files": results,
        "message": f"PDF {len(results)}편을 PC로 보냈습니다.",
    }


# ==============================================================================
# 4. HTTPS WebRTC P2P Direct Transfer (Zero-Storage Signaling Proxy)
# ==============================================================================

def _safe_unlink(path: Path) -> None:
    try:
        path.unlink(missing_ok=True)
    except Exception as exc:
        logger.debug("[TransferP2P] Temp PDF unlink skipped: %s", exc)


def _create_p2p_room_sync(req: P2PRoomCreateRequest) -> Dict[str, Any]:
    mode = "receive" if str(req.mode or "").strip().lower() == "receive" else "send"
    files_meta: List[Dict[str, Any]] = []
    bundle_label = "QR로 받기"

    if mode == "send":
        papers, bundle_label = resolve_target_papers(
            paper_ids=req.paper_ids,
            collection_id=req.collection_id,
            include_sub=req.include_sub,
        )
        fn_tpl, _ = _get_active_export_templates()
        used_names: set = set()
        for p in papers:
            rel_fp = str(p.get("filepath") or "")
            if not rel_fp:
                continue
            try:
                src_pdf = resolve_library_path(rel_fp)
            except ValueError:
                continue
            if not src_pdf.exists() or not src_pdf.is_file():
                continue

            stem_safe = get_paper_stem_safe(p, template=fn_tpl, max_len=80)
            filename = f"{stem_safe}.pdf"
            counter = 1
            while filename.lower() in used_names:
                filename = f"{stem_safe} ({counter}).pdf"
                counter += 1
            used_names.add(filename.lower())

            ensure_paper_uid(p)
            files_meta.append({
                "paper_id": int(p["id"]),
                "title": str(p.get("title") or filename),
                "author": str(p.get("authors") or ""),
                "year": str(p.get("year") or ""),
                "journal": str(p.get("journal") or ""),
                "volume": str(p.get("volume") or ""),
                "issue": str(p.get("issue") or ""),
                "publisher": str(p.get("publisher") or ""),
                "filename": filename,
                "file_size": int(src_pdf.stat().st_size),
            })

        if not files_meta:
            raise HTTPException(status_code=400, detail="전송할 수 있는 PDF 파일이 없습니다.")

    cfg = load_server_config()
    lan_fallback_available = bool(cfg.get("allow_lan_direct")) and bool(get_configured_access_token())

    api_base = get_api_base().rstrip("/")
    auth_base = get_auth_base().rstrip("/")
    try:
        resp = requests.post(
            f"{api_base}/v1/transfer/rooms",
            headers={
                "Content-Type": "application/json",
                "User-Agent": f"Paperdana/{__version__}",
            },
            json={},
            timeout=_P2P_ROOM_CREATE_TIMEOUT_SEC,
            allow_redirects=False,
        )
    except requests.RequestException as exc:
        logger.debug("[TransferP2P] Central signaling unreachable: %s", exc)
        return {
            "p2p": False,
            "offline": True,
            "lan_fallback_available": lan_fallback_available,
            "detail": "인터넷 연결을 확인해 주세요.",
        }

    if resp.status_code == 429:
        raise HTTPException(status_code=429, detail="잠시 후 다시 시도해 주세요.")

    try:
        data = resp.json()
    except Exception as exc:
        logger.debug("[TransferP2P] Invalid signaling JSON (%s): %s", resp.status_code, exc)
        data = {}

    if resp.status_code >= 500 or not isinstance(data, dict) or not data.get("ok"):
        return {
            "p2p": False,
            "offline": True,
            "lan_fallback_available": lan_fallback_available,
            "detail": "중계 서버가 일시적으로 응답하지 않습니다.",
        }

    room_id = str(data.get("roomId") or "").strip()
    host_token = str(data.get("hostToken") or "").strip()
    peer_token = str(data.get("peerToken") or "").strip()
    if not _P2P_ROOM_ID_RE.fullmatch(room_id) or not host_token or not peer_token:
        return {
            "p2p": False,
            "offline": True,
            "lan_fallback_available": lan_fallback_available,
            "detail": "중계 서버 응답 형식이 올바르지 않습니다.",
        }

    secret = secrets.token_urlsafe(16)
    qr_url = f"{auth_base}/transfer#{room_id}.{peer_token}.{secret}"

    return {
        "p2p": True,
        "mode": mode,
        "room_id": room_id,
        "host_token": host_token,
        "secret": secret,
        "qr_url": qr_url,
        "ice_servers": data.get("iceServers") if isinstance(data.get("iceServers"), list) else [],
        "local_lan_ips": detect_local_lan_ipv4s(),
        "expires_at": int(data.get("expiresAt") or 0),
        "ttl_sec": int(data.get("ttlSec") or 900),
        "bundle_label": bundle_label,
        "allow_upload": bool(req.allow_upload),
        "file_count": len(files_meta),
        "files": files_meta,
    }


@router.post("/api/transfer/p2p/rooms")
async def api_create_p2p_transfer_room(req: P2PRoomCreateRequest, request: Request):
    verify_local_or_valid_token(request)
    try:
        return await run_in_threadpool(_create_p2p_room_sync, req)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/api/transfer/p2p/resolve-mdns")
async def api_resolve_p2p_mdns(req: P2PResolveMdnsRequest, request: Request):
    verify_local_or_valid_token(request)
    ips = await run_in_threadpool(resolve_mdns_ipv4, req.hostname)
    logger.debug("[TransferP2P] resolve-mdns host=%s -> count=%d", str(req.hostname or "").strip(), len(ips))
    return {"hostname": str(req.hostname or "").strip(), "ips": ips}


def _prepare_p2p_tagged_pdf_sync(paper_id: int) -> tuple[Path, str]:
    paper = get_paper_by_id(int(paper_id))
    if not paper or paper.get("is_deleted"):
        raise FileNotFoundError("논문을 찾을 수 없습니다.")
    rel_fp = str(paper.get("filepath") or "")
    if not rel_fp:
        raise FileNotFoundError("PDF 파일 경로가 없습니다.")
    try:
        src_pdf = resolve_library_path(rel_fp)
    except ValueError:
        raise FileNotFoundError("PDF 파일을 찾을 수 없습니다.")
    if not src_pdf.exists() or not src_pdf.is_file():
        raise FileNotFoundError("PDF 파일을 찾을 수 없습니다.")

    uid = ensure_paper_uid(paper)
    lib_id = get_active_library_id() or ""
    file_hash = str(paper.get("file_hash") or "").strip().lower()
    fn_tpl, _ = _get_active_export_templates()
    stem_safe = get_paper_stem_safe(paper, template=fn_tpl, max_len=80)
    filename = f"{stem_safe}.pdf"

    fd, tmp_name = tempfile.mkstemp(prefix="pd_p2p_", suffix=".pdf")
    try:
        import os
        os.close(fd)
    except OSError as exc:
        logger.debug("[TransferP2P] mkstemp close skipped: %s", exc)
    tmp_path = Path(tmp_name)
    tag_pdf_copy(
        src_pdf,
        tmp_path,
        paper_uid=uid,
        export_hash=file_hash,
        library_id=lib_id,
    )
    return tmp_path, filename


@router.get("/api/transfer/p2p/files/{paper_id}")
async def api_get_p2p_transfer_file(paper_id: int):
    try:
        tmp_pdf, fname = await run_in_threadpool(_prepare_p2p_tagged_pdf_sync, paper_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))

    encoded = quote(fname)
    return FileResponse(
        path=str(tmp_pdf),
        media_type="application/pdf",
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{encoded}",
            "Cache-Control": "no-store",
        },
        background=BackgroundTask(_safe_unlink, tmp_pdf),
    )


def _log_p2p_signal_summary(direction: str, raw_text: str) -> None:
    import json

    try:
        msg = json.loads(raw_text)
    except Exception:
        return
    if not isinstance(msg, dict):
        return
    t = msg.get("t")
    if t != "rtc_signal":
        if t in ("ready", "peer_joined", "peer_left", "room_expired", "host_left"):
            logger.debug("[TransferP2PWS] %s t=%s", direction, t)
        return
    kind = msg.get("kind")
    if kind in ("offer", "answer"):
        logger.debug("[TransferP2PWS] %s kind=%s sdp_len=%d", direction, kind, len(str(msg.get("sdp") or "")))
    elif kind == "ice":
        cand_str = str((msg.get("candidate") or {}).get("candidate") or "").strip()
        parts = cand_str.split()
        if len(parts) >= 8:
            proto = parts[2]
            addr = parts[4]
            typ = parts[7]
            addr_kind = "mdns" if addr.lower().endswith(".local") else ("ipv6" if ":" in addr else "ipv4")
            logger.debug("[TransferP2PWS] %s ice proto=%s typ=%s addr=%s", direction, proto, typ, addr_kind)


def _is_p2p_ws_origin_allowed(websocket: WebSocket) -> bool:
    origin = (websocket.headers.get("origin") or "").strip()
    if not origin:
        return True
    host = (websocket.headers.get("host") or "").strip().lower()
    if not host:
        return False
    try:
        parsed = urlparse(origin)
        if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc:
            return False
        return parsed.netloc.lower() == host
    except Exception as exc:
        logger.debug("[TransferP2PWS] Origin parse failed: %s", exc)
        return False


def _is_p2p_ws_authorized(websocket: WebSocket) -> bool:
    if not _is_p2p_ws_origin_allowed(websocket):
        return False
    try:
        verify_local_or_valid_token(websocket)
        return True
    except HTTPException:
        return False


@router.websocket("/api/transfer/p2p/ws/{room_id}")
async def p2p_transfer_ws_proxy_route(websocket: WebSocket, room_id: str):
    if not _is_p2p_ws_authorized(websocket):
        await websocket.close(code=4403, reason="forbidden")
        return

    clean_room = str(room_id or "").strip()
    host_token = str(websocket.query_params.get("token") or "").strip()
    if not _P2P_ROOM_ID_RE.fullmatch(clean_room) or not _P2P_HOST_TOKEN_RE.fullmatch(host_token):
        await websocket.close(code=4400, reason="invalid_params")
        return

    api_base = get_api_base().rstrip("/")
    parsed = urlparse(api_base)
    ws_scheme = "wss" if parsed.scheme == "https" else "ws"
    upstream_url = f"{ws_scheme}://{parsed.netloc}/v1/transfer/ws/{clean_room}?role=host&token={quote(host_token, safe='')}"

    await websocket.accept()

    try:
        import websockets
    except ImportError:
        logger.error("[TransferP2PWS] websockets library not installed")
        await websocket.close(code=1011, reason="websockets_missing")
        return

    upstream = None
    try:
        upstream = await websockets.connect(
            upstream_url,
            additional_headers={"User-Agent": f"Paperdana/{__version__}"},
            max_size=_MAX_P2P_WS_FRAME_BYTES,
            open_timeout=8.0,
            ping_interval=None,
        )

        async def client_to_upstream():
            try:
                while True:
                    msg = await websocket.receive()
                    if msg.get("type") == "websocket.disconnect":
                        break
                    text = msg.get("text")
                    if text is not None:
                        if len(text.encode("utf-8")) > _MAX_P2P_WS_FRAME_BYTES:
                            continue
                        _log_p2p_signal_summary("host->peer", text)
                        await upstream.send(text)
            except WebSocketDisconnect:
                logger.debug("[TransferP2PWS] client disconnected")
            except Exception as exc:
                logger.debug("[TransferP2PWS] client->upstream ended: %s", exc)

        async def upstream_to_client():
            try:
                async for frame in upstream:
                    if isinstance(frame, str):
                        if len(frame.encode("utf-8")) > _MAX_P2P_WS_FRAME_BYTES:
                            continue
                        _log_p2p_signal_summary("peer->host", frame)
                        await websocket.send_text(frame)
            except Exception as exc:
                logger.debug("[TransferP2PWS] upstream->client ended: %s", exc)

        task_c2u = asyncio.create_task(client_to_upstream())
        task_u2c = asyncio.create_task(upstream_to_client())
        done, pending = await asyncio.wait(
            {task_c2u, task_u2c},
            return_when=asyncio.FIRST_COMPLETED,
        )
        for t in pending:
            t.cancel()
        await asyncio.gather(*pending, return_exceptions=True)
        for t in done:
            t.exception() if not t.cancelled() else None
    except Exception as exc:
        logger.debug("[TransferP2PWS] upstream connect/relay closed (%s): %s", clean_room, exc)
    finally:
        close_code = 1000
        close_reason = ""
        if upstream is not None:
            raw_code = getattr(upstream, "close_code", None)
            raw_reason = getattr(upstream, "close_reason", None)
            if isinstance(raw_code, int) and (
                raw_code in (1000, 1001, 1002, 1003, 1007, 1008, 1009, 1010, 1011)
                or 3000 <= raw_code <= 4999
            ):
                close_code = raw_code
                if isinstance(raw_reason, str):
                    close_reason = raw_reason[:120]
            try:
                await upstream.close()
            except Exception as exc:
                logger.debug("[TransferP2PWS] upstream close skipped: %s", exc)
        try:
            await websocket.close(code=close_code, reason=close_reason)
        except Exception as exc:
            logger.debug("[TransferP2PWS] client close skipped: %s", exc)
