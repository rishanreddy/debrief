"""Headset access. Changing it is limited to this computer; a paired headset can only read."""

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response

from ..headset_models import (
    HeadsetIdentity,
    HeadsetReport,
    HeadsetStatus,
    PairInput,
    QuestCheck,
    QuestCheckInput,
)
from ..services.headset import PAIRED_DAYS, Headset, HeadsetUnavailable, PairingRefused
from ..services.headset_gate import ADMITTED, COOKIE
from ..services.model_uploads import current_asset

router = APIRouter(prefix="/api/v1/headset", tags=["Headset"])


def service(request: Request) -> Headset:
    return request.app.state.headset


def this_computer(request: Request) -> None:
    """The headset door never forwards these routes. This keeps them local even if it did."""
    if request.scope.get(ADMITTED) is not None:
        raise HTTPException(403, "Only the computer running Debrief can change headset access.")


@router.get("", response_model=HeadsetStatus, dependencies=[Depends(this_computer)])
def status(request: Request):
    return service(request).status()


@router.post("/enable", response_model=HeadsetStatus, dependencies=[Depends(this_computer)])
def enable(request: Request):
    headset = service(request)
    try:
        headset.start()
    except HeadsetUnavailable as error:
        raise HTTPException(503, str(error)) from error
    headset.new_code()
    return headset.status()


@router.post("/code", response_model=HeadsetStatus, dependencies=[Depends(this_computer)])
def code(request: Request):
    headset = service(request)
    if not headset.running:
        raise HTTPException(409, "Turn on headset access first.")
    headset.new_code()
    return headset.status()


@router.post("/disable", response_model=HeadsetStatus, dependencies=[Depends(this_computer)])
def disable(request: Request):
    service(request).stop()
    return service(request).status()


@router.delete("/devices/{device_id}", status_code=204, dependencies=[Depends(this_computer)])
def remove(device_id: UUID, request: Request):
    if not service(request).revoke(device_id):
        raise HTTPException(404, "That headset is not paired.")


@router.get("/checks", response_model=list[QuestCheck], dependencies=[Depends(this_computer)])
def checks(request: Request):
    return service(request).checks()


# Routes below are also reachable through the headset door.
@router.get("/me", response_model=HeadsetIdentity)
def me(request: Request):
    if request.scope.get(ADMITTED) is None:
        return HeadsetIdentity(paired=True, name="This computer", local=True)
    device = service(request).authenticate(request.cookies.get(COOKIE))
    return HeadsetIdentity(paired=device is not None, name=device["name"] if device else None)


@router.post("/pair", status_code=204)
def pair(value: PairInput, request: Request, response: Response):
    if request.scope.get(ADMITTED) is None:
        raise HTTPException(409, "This computer is already trusted. Pairing is for a headset.")
    try:
        cookie = service(request).pair(
            value.code.replace(" ", ""), request.headers.get("user-agent", "")
        )
    except PairingRefused as error:
        raise HTTPException(403, str(error)) from error
    response.set_cookie(
        COOKIE,
        cookie,
        max_age=PAIRED_DAYS * 86400,
        httponly=True,
        secure=True,
        samesite="strict",
        path="/",
    )


@router.post("/sign-out", status_code=204)
def sign_out(request: Request, response: Response):
    device = service(request).authenticate(request.cookies.get(COOKIE))
    if device:
        service(request).revoke(device["id"])
    response.delete_cookie(COOKIE, path="/", secure=True, httponly=True, samesite="strict")


@router.get("/reports", response_model=list[HeadsetReport])
def reports(request: Request):
    # A report made without a chosen CAD opens the CAD in use now, as the computer's page does.
    current = current_asset(request.app.state.log_storage.directory)
    storage = request.app.state.analysis_storage
    listed = []
    for item in storage.recent_reports(20):
        dismissed = storage.dismissed(str(item.id))
        listed.append(
            HeadsetReport(
                id=item.id,
                session_id=item.session_id,
                filename=item.filename,
                created_at=item.created_at,
                findings=len(item.findings) - len(dismissed),
                sample_data=item.sample_data,
                model_asset_id=item.model_asset_id or (current.id if current else None),
                dismissed_findings=dismissed,
            )
        )
    return listed


@router.post("/checks", response_model=QuestCheck, status_code=201)
def record(value: QuestCheckInput, request: Request):
    admitted = request.scope.get(ADMITTED)
    device = service(request).authenticate(request.cookies.get(COOKIE)) if admitted else None
    return service(request).record_check(value, device["name"] if device else "This computer")
