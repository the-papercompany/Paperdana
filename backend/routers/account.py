"""Paperdana 계정(OAuth Device Flow) 및 공식 애드온 소유권 로컬 API 라우터.

인가 등급 (AGENTS.md §6, permissions.ROUTE_CAPABILITIES):
- GET  /api/account/status                    Level 2  (read_library)
- POST /api/account/login/start               Level 3b (system_admin)
- POST /api/account/login/poll                Level 3b (system_admin)
- POST /api/account/logout                    Level 3b (system_admin)
- GET  /api/entitlements/{addon_id}           Level 2  (read_library)
- POST /api/entitlements/{addon_id}/refresh   Level 3b (system_admin)
- POST /api/entitlements/{addon_id}/redeem    Level 3b (system_admin)
- POST /api/entitlements/{addon_id}/checkout  Level 3b (system_admin)
"""

from __future__ import annotations

import logging
from typing import Any, Dict, Optional
from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel

from backend.account import client, service
from backend.routers.common import verify_system_admin

logger = logging.getLogger("paperdana.routers.account")

router = APIRouter(tags=["Account"])


class DevicePollRequest(BaseModel):
    deviceId: str


class PromoRedeemRequest(BaseModel):
    code: str


class CheckoutSessionRequest(BaseModel):
    productId: str


class AccountProfileUpdateRequest(BaseModel):
    nickname: str


class CurrencyClaimRequest(BaseModel):
    claimType: str
    meta: Optional[Dict[str, Any]] = None


class CurrencyExchangeRequest(BaseModel):
    productId: str


class CloudSettingsBackupUploadRequest(BaseModel):
    include_display: bool = True
    include_library: bool = True
    include_data: bool = False
    include_application: bool = False
    client_values: Optional[Dict[str, Any]] = None


class CloudSettingsBackupPreviewRequest(BaseModel):
    current_client_values: Optional[Dict[str, Any]] = None


def _require_eligible_addon(addon_id: str) -> str:
    aid = str(addon_id or "").strip()
    if not service.is_addon_entitlement_eligible(aid):
        raise HTTPException(status_code=403, detail="소유권 브리지를 사용할 수 없는 애드온입니다.")
    return aid


@router.get("/api/account/status")
def get_account_status_route(sync: bool = False):
    if sync:
        return service.sync_account_profile()
    return service.get_account_status()


@router.get("/api/account/avatar")
def get_account_avatar_route():
    item = service.get_account_avatar()
    if item is None:
        raise HTTPException(status_code=404, detail="프로필 이미지가 없습니다.")
    raw_bytes, mime, _rev = item
    return Response(
        content=raw_bytes,
        media_type=mime,
        headers={
            "Cache-Control": "private, max-age=86400",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.post("/api/account/login/start")
def start_account_login_route(request: Request):
    verify_system_admin(request)
    try:
        return service.start_device_login()
    except client.AccountUpstreamOfflineError as exc:
        raise HTTPException(status_code=503, detail=exc.message)
    except client.AccountUpstreamError as exc:
        raise HTTPException(status_code=502 if exc.status_code >= 500 else exc.status_code, detail=exc.message)


@router.post("/api/account/login/poll")
def poll_account_login_route(body: DevicePollRequest, request: Request):
    verify_system_admin(request)
    device_id = str(body.deviceId or "").strip()
    if not device_id:
        raise HTTPException(status_code=400, detail="유효하지 않은 로그인 요청입니다.")
    try:
        return service.poll_device_login(device_id)
    except client.AccountUpstreamOfflineError as exc:
        raise HTTPException(status_code=503, detail=exc.message)
    except client.AccountUpstreamError as exc:
        raise HTTPException(status_code=502 if exc.status_code >= 500 else exc.status_code, detail=exc.message)


@router.post("/api/account/logout")
def logout_account_route(request: Request):
    verify_system_admin(request)
    return {"ok": True, "account": service.logout()}


@router.patch("/api/account/profile")
def update_account_profile_route(body: AccountProfileUpdateRequest, request: Request):
    verify_system_admin(request)
    return service.update_nickname(body.nickname)


@router.get("/api/entitlements/{addon_id}")
def get_entitlements_route(addon_id: str):
    aid = _require_eligible_addon(addon_id)
    return service.get_entitlements(aid)


@router.post("/api/entitlements/{addon_id}/refresh")
def refresh_entitlements_route(addon_id: str, request: Request):
    verify_system_admin(request)
    aid = _require_eligible_addon(addon_id)
    try:
        return service.refresh_entitlements(aid)
    except client.AccountUpstreamError as exc:
        raise HTTPException(status_code=502 if exc.status_code >= 500 else exc.status_code, detail=exc.message)


@router.post("/api/entitlements/{addon_id}/redeem")
def redeem_promo_key_route(addon_id: str, body: PromoRedeemRequest, request: Request):
    verify_system_admin(request)
    aid = _require_eligible_addon(addon_id)
    return service.redeem_promo_key(aid, body.code)


@router.post("/api/entitlements/{addon_id}/checkout")
def create_checkout_session_route(addon_id: str, body: CheckoutSessionRequest, request: Request):
    verify_system_admin(request)
    aid = _require_eligible_addon(addon_id)
    return service.create_checkout_session(aid, body.productId)


@router.get("/api/currency/{addon_id}/wallet")
def get_currency_wallet_route(addon_id: str):
    aid = _require_eligible_addon(addon_id)
    return service.get_currency_wallet(aid)


@router.post("/api/currency/{addon_id}/checkin")
def checkin_currency_route(addon_id: str, request: Request):
    verify_system_admin(request)
    aid = _require_eligible_addon(addon_id)
    return service.checkin_currency(aid)


@router.post("/api/currency/{addon_id}/claim")
def claim_currency_reward_route(addon_id: str, body: CurrencyClaimRequest, request: Request):
    verify_system_admin(request)
    aid = _require_eligible_addon(addon_id)
    return service.claim_currency_reward(aid, body.claimType, body.meta)


@router.post("/api/currency/{addon_id}/exchange")
def exchange_currency_product_route(addon_id: str, body: CurrencyExchangeRequest, request: Request):
    verify_system_admin(request)
    aid = _require_eligible_addon(addon_id)
    return service.exchange_currency_product(aid, body.productId)


@router.get("/api/account/settings-backup/meta")
def get_account_settings_backup_meta_route():
    return service.get_settings_backup_meta()


@router.post("/api/account/settings-backup/upload")
def upload_account_settings_backup_route(body: CloudSettingsBackupUploadRequest, request: Request):
    verify_system_admin(request)
    return service.upload_settings_backup(
        include_display=body.include_display,
        include_library=body.include_library,
        include_data=body.include_data,
        include_application=body.include_application,
        client_values=body.client_values,
    )


@router.post("/api/account/settings-backup/preview")
def preview_account_settings_backup_route(body: CloudSettingsBackupPreviewRequest, request: Request):
    verify_system_admin(request)
    return service.preview_cloud_settings_backup(current_client_values=body.current_client_values)


@router.delete("/api/account/settings-backup")
def delete_account_settings_backup_route(request: Request):
    verify_system_admin(request)
    return service.delete_settings_backup()
