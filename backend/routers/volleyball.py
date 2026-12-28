"""도서관 배구 온라인 대전 로컬 BFF & WebSocket 패스스루 라우터 (Phase 1 MVP).

Paperdana 코어앱의 Strict CSP(`connect-src 'self' ...`)를 완화하지 않고,
로컬 FastAPI가 저장된 `access_token`을 부착해 중앙 `api.paperdana.com`으로 REST/WS를 중계한다.

인가 등급 (AGENTS.md §6, permissions.ROUTE_CAPABILITIES):
- GET  /api/volleyball/status        Level 2  (read_library)
- GET  /api/volleyball/stats         Level 2  (read_library)
- GET  /api/volleyball/avatar/{id}   Level 2  (read_library)
- POST /api/volleyball/queue/join    Level 3b (system_admin)
- POST /api/volleyball/queue/cancel  Level 3b (system_admin)
- POST /api/volleyball/rooms         Level 3b (system_admin)
- POST /api/volleyball/rooms/join    Level 3b (system_admin)
- WS   /api/volleyball/ws/{path}     Origin + 본체 PC/관리자 인증 + 경로 화이트리스트 검증
"""

from __future__ import annotations

import asyncio
import logging
import re
from typing import Any, Dict, Optional
from urllib.parse import urlparse

from fastapi import APIRouter, Request, Response, WebSocket, WebSocketDisconnect
from pydantic import BaseModel

from backend.account import client, service
from backend.routers.common import (
    has_valid_system_admin_auth,
    is_local_same_pc,
    verify_system_admin,
)
from backend.version import __version__

logger = logging.getLogger("paperdana.routers.volleyball")

router = APIRouter(tags=["Volleyball"])

_WS_PATH_RE = re.compile(r"^(?:queue|room/[A-Za-z0-9_-]{8,64})$")
_MAX_WS_FRAME_BYTES = 16 * 1024  # 16 KiB


class QueueJoinRequest(BaseModel):
    costumeId: str = "default_hanbok"
    skillId: str = "shoryuken"
    major: str = ""
    simVersion: str = "0.9.1"
    protocolVersion: int = 1


class RoomCreateRequest(BaseModel):
    costumeId: str = "default_hanbok"
    skillId: str = "shoryuken"
    major: str = ""
    rules: Optional[Dict[str, Any]] = None
    simVersion: str = "0.9.1"
    protocolVersion: int = 1


class RoomJoinRequest(BaseModel):
    roomCode: str
    costumeId: str = "default_hanbok"
    skillId: str = "shoryuken"
    major: str = ""
    simVersion: str = "0.9.1"
    protocolVersion: int = 1


@router.get("/api/volleyball/status")
def get_volleyball_status_route():
    return service.get_volleyball_status()


@router.get("/api/volleyball/stats")
def get_volleyball_stats_route():
    return service.get_volleyball_stats()


@router.get("/api/volleyball/avatar/{user_id}")
def get_volleyball_avatar_route(user_id: str):
    item = service.get_volleyball_avatar(user_id)
    if item is None:
        return Response(
            status_code=404,
            headers={
                "Cache-Control": "private, max-age=60",
                "X-Content-Type-Options": "nosniff",
            },
        )
    raw_bytes, mime = item
    return Response(
        content=raw_bytes,
        media_type=mime,
        headers={
            "Cache-Control": "private, max-age=600",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.post("/api/volleyball/queue/join")
def join_volleyball_queue_route(body: QueueJoinRequest, request: Request):
    verify_system_admin(request)
    return service.join_volleyball_queue(body.model_dump())


@router.post("/api/volleyball/queue/cancel")
def cancel_volleyball_queue_route(request: Request):
    verify_system_admin(request)
    return service.cancel_volleyball_queue()


@router.post("/api/volleyball/rooms")
def create_volleyball_room_route(body: RoomCreateRequest, request: Request):
    verify_system_admin(request)
    return service.create_volleyball_room(body.model_dump())


@router.post("/api/volleyball/rooms/join")
def join_volleyball_room_route(body: RoomJoinRequest, request: Request):
    verify_system_admin(request)
    return service.join_volleyball_room(body.model_dump())


def _is_ws_origin_allowed(websocket: WebSocket) -> bool:
    """Cross-Site WebSocket Hijacking(CSWSH) 방어: Origin 헤더가 있으면 요청 Host와 일치해야 한다."""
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
    except Exception:
        return False


def _is_ws_authorized(websocket: WebSocket) -> bool:
    if not _is_ws_origin_allowed(websocket):
        return False
    if is_local_same_pc(websocket):
        return True
    return has_valid_system_admin_auth(websocket)


@router.websocket("/api/volleyball/ws/{path:path}")
async def volleyball_ws_proxy_route(websocket: WebSocket, path: str):
    if not _is_ws_authorized(websocket):
        await websocket.close(code=4403, reason="forbidden")
        return

    clean_path = str(path or "").strip().lstrip("/")
    if not _WS_PATH_RE.fullmatch(clean_path):
        await websocket.close(code=4400, reason="invalid_path")
        return

    try:
        upstream_url, access_token = await asyncio.to_thread(service.get_volleyball_ws_target, clean_path)
    except ValueError:
        await websocket.close(code=4400, reason="invalid_path")
        return
    except client.AccountUpstreamOfflineError:
        await websocket.close(code=4503, reason="offline")
        return
    except client.AccountUpstreamError as exc:
        code = 4401 if exc.status_code == 401 else 4502
        await websocket.close(code=code, reason=exc.code or "auth_error")
        return

    await websocket.accept()

    try:
        import websockets
    except ImportError:
        logger.error("[VolleyballWS] websockets library not installed")
        await websocket.close(code=1011, reason="websockets_missing")
        return

    def _is_ws_401_error(exc: Exception) -> bool:
        resp = getattr(exc, "response", None)
        if resp is not None and getattr(resp, "status_code", None) == 401:
            return True
        if getattr(exc, "status_code", None) == 401:
            return True
        return "HTTP 401" in str(exc)

    async def _open_upstream(tok: str):
        hdrs = {
            "Authorization": f"Bearer {tok}",
            "User-Agent": f"Paperdana/{__version__}",
        }
        return await websockets.connect(
            upstream_url,
            additional_headers=hdrs,
            max_size=_MAX_WS_FRAME_BYTES,
            open_timeout=8.0,
            ping_interval=None,
        )

    upstream = None
    try:
        try:
            upstream = await _open_upstream(access_token)
        except Exception as first_exc:
            if not _is_ws_401_error(first_exc):
                raise
            # Access token rejected by upstream (key rotation / clock skew) -> force-refresh once and retry
            upstream_url, refreshed_tok = await asyncio.to_thread(
                service.get_volleyball_ws_target, clean_path, force_refresh=True
            )
            upstream = await _open_upstream(refreshed_tok)

        async def client_to_upstream():
            try:
                while True:
                    msg = await websocket.receive()
                    mtype = msg.get("type")
                    if mtype == "websocket.disconnect":
                        break
                    text = msg.get("text")
                    raw_bytes = msg.get("bytes")
                    if text is not None:
                        if len(text.encode("utf-8")) > _MAX_WS_FRAME_BYTES:
                            continue
                        await upstream.send(text)
                    elif raw_bytes is not None:
                        if len(raw_bytes) > _MAX_WS_FRAME_BYTES:
                            continue
                        await upstream.send(raw_bytes)
            except WebSocketDisconnect:
                pass
            except Exception as exc:
                logger.debug("[VolleyballWS] client->upstream ended: %s", exc)

        async def upstream_to_client():
            try:
                async for frame in upstream:
                    if isinstance(frame, str):
                        if len(frame.encode("utf-8")) > _MAX_WS_FRAME_BYTES:
                            continue
                        await websocket.send_text(frame)
                    elif isinstance(frame, (bytes, bytearray)):
                        if len(frame) > _MAX_WS_FRAME_BYTES:
                            continue
                        await websocket.send_bytes(bytes(frame))
            except Exception as exc:
                logger.debug("[VolleyballWS] upstream->client ended: %s", exc)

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
        logger.debug("[VolleyballWS] upstream connect/relay closed (%s): %s", clean_path, exc)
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
                logger.debug("[VolleyballWS] upstream close skipped: %s", exc)
        try:
            await websocket.close(code=close_code, reason=close_reason)
        except Exception as exc:
            logger.debug("[VolleyballWS] client close skipped: %s", exc)
