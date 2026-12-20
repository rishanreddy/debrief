"""Account settings never expose saved credentials. Debrief picks the connection and model."""

import hashlib
import os
import time
from datetime import UTC, datetime
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import HTMLResponse, RedirectResponse

from ..ai_models import (
    AIChoice,
    AIConnection,
    AIDefault,
    AvailableModel,
    ConnectionInput,
    DisconnectResult,
    OAuthRedirect,
    OAuthStart,
    OpenCodeAccountCheck,
    OpenCodeChoice,
    OpenCodeProvider,
    OpenCodeStatus,
)
from ..services import ai_openrouter, ai_providers, opencode_runtime
from ..services.ai_connections import ConnectionProblem
from .logs import current, storage

router = APIRouter(tags=["AI connections"])


def connections(request: Request):
    return request.app.state.ai_connections


LOCAL_ENDPOINT = "http://127.0.0.1:11434"
LOCAL_RECHECK_SECONDS = 10


def local_connection(request: Request) -> AIConnection:
    """The one connection for Ollama on this computer, restored if it was disconnected."""
    service = connections(request)
    now = datetime.now(UTC)
    existing = next(
        (
            item
            for item in service.list()
            if item.provider == "ollama" and item.endpoint in (None, LOCAL_ENDPOINT)
        ),
        None,
    )
    if existing is None:
        return service.create(ConnectionInput(name="Local Ollama", provider="ollama"))
    if existing.state != "connected":
        existing = service.save(
            existing.model_copy(update={"state": "connected", "updated_at": now, "chosen_at": now})
        )
    return existing


def detect_local(request: Request, accounts: list[AIConnection]) -> AIConnection | None:
    """Use Ollama that is already running, but never undo a person's earlier disconnect."""
    if os.getenv("DEBRIEF_DETECT_LOCAL_AI", "1") == "0":
        return None
    if any(item.provider == "ollama" for item in accounts):
        return None
    state = request.app.state
    now = time.monotonic()
    if now - getattr(state, "local_ai_checked", -LOCAL_RECHECK_SECONDS) < LOCAL_RECHECK_SECONDS:
        return None
    state.local_ai_checked = now
    return local_connection(request) if ai_providers.detect_ollama() else None


def resolve_default(request: Request) -> AIDefault:
    """Choose the connection and model to use, or say the single thing still needed."""
    service = connections(request)
    accounts = service.list()
    usable = [item for item in accounts if item.state == "connected"]
    if not usable:
        detected = detect_local(request, accounts)
        usable = [detected] if detected else []
    if not usable:
        stale = next((item for item in accounts if item.state != "signed_out"), None)
        if stale:
            return AIDefault(
                state="needs_sign_in",
                connection=stale,
                message=(
                    f"Plan usage is not enabled for {stale.name}. Sign in again and allow it."
                    if stale.state == "plan_disabled"
                    else f"Sign in to {stale.name} again to continue AI review."
                ),
            )
        return AIDefault(
            state="needs_connection", message="Connect AI to review logs automatically."
        )
    chosen = max(usable, key=lambda item: (item.chosen_at or item.updated_at).timestamp())
    try:
        available = ai_providers.catalog(service, chosen)
    except ConnectionProblem as error:
        # A failed token refresh signs the connection out. Report the step needed, not the failure.
        if service.get(str(chosen.id)).state != "connected":
            return resolve_default(request)
        return AIDefault(state="unavailable", connection=chosen, message=str(error))
    except Exception:
        return AIDefault(
            state="unavailable",
            connection=chosen,
            message="The model list could not be loaded. Check this connection and try again.",
        )
    if not available:
        return AIDefault(
            state="unavailable",
            connection=chosen,
            message="No models are available for this connection. Check your provider or "
            "local model server.",
        )
    identifiers = [item.id for item in available]
    model = chosen.preferred_model if chosen.preferred_model in identifiers else identifiers[0]
    if chosen.usage_source != "local" and not chosen.review_allowed:
        return AIDefault(
            state="needs_permission",
            connection=chosen,
            model_id=model,
            message=f"Allow {chosen.name} to review your logs.",
        )
    return AIDefault(state="ready", connection=chosen, model_id=model)


@router.get("/api/v1/ai/default", response_model=AIDefault)
def get_default(request: Request):
    return resolve_default(request)


@router.put("/api/v1/ai/default", response_model=AIDefault)
def choose_default(value: AIChoice, request: Request):
    service = connections(request)
    try:
        selected = service.get(str(value.connection_id))
    except KeyError:
        raise HTTPException(404, "This connection is no longer available.") from None
    if selected.state != "connected":
        raise HTTPException(409, "Sign in to this connection again before choosing it.")
    updates: dict = {"chosen_at": datetime.now(UTC)}
    if value.model_id:
        try:
            available = ai_providers.catalog(service, selected, refresh=True)
        except ConnectionProblem:
            raise
        except Exception:
            raise HTTPException(
                502, "The model list could not be loaded. Check this connection and try again."
            ) from None
        if value.model_id not in {item.id for item in available}:
            raise HTTPException(
                422, "This model is not available to this AI account. Refresh the list."
            )
        updates["preferred_model"] = value.model_id
    if value.allow_review is not None:
        updates["review_allowed"] = value.allow_review
    service.save(selected.model_copy(update=updates))
    return resolve_default(request)


@router.post("/api/v1/ai/local", response_model=AIDefault)
def use_local(request: Request):
    found = ai_providers.detect_ollama()
    if found is None:
        raise HTTPException(
            409, "Ollama was not found on this computer. Start Ollama, then try again."
        )
    if not found:
        raise HTTPException(
            409, "Ollama is running, but no model is installed yet. Install one, then try again."
        )
    selected = local_connection(request)
    connections(request).save(selected.model_copy(update={"chosen_at": datetime.now(UTC)}))
    return resolve_default(request)


def opencode_connection(request: Request) -> AIConnection | None:
    return next((item for item in connections(request).list() if item.provider == "opencode"), None)


@router.get("/api/v1/ai/opencode", response_model=OpenCodeStatus)
def opencode_status(request: Request):
    """What the setup guide shows: is OpenCode installed, and which accounts does it have?"""
    saved = opencode_connection(request)
    path = opencode_runtime.binary()
    if not path:
        return OpenCodeStatus(installed=False, connection=saved)
    status = OpenCodeStatus(
        installed=True, version=opencode_runtime.version(path), connection=saved
    )
    try:
        providers = opencode_runtime.runtime.providers()
    except ConnectionProblem as error:
        return status.model_copy(update={"problem": str(error)})
    usable = [
        (identity, name, ai_providers.rank_models("opencode", models))
        for identity, name, models in providers
    ]
    return status.model_copy(
        update={
            "providers": [
                OpenCodeProvider(id=identity, name=name, models=len(models))
                for identity, name, models in usable
                if models
            ],
            "models": [model for _, _, models in usable for model in models][:500],
        }
    )


@router.post("/api/v1/ai/opencode/check", response_model=list[OpenCodeAccountCheck])
def opencode_check(request: Request):
    """Which of the accounts signed in to OpenCode can answer right now? No log is sent."""
    return opencode_runtime.runtime.check_accounts()


@router.post("/api/v1/ai/opencode", response_model=AIDefault, status_code=201)
def use_opencode(value: OpenCodeChoice, request: Request):
    """Try the chosen model once, then make OpenCode the AI that reviews logs."""
    service = connections(request)
    available = ai_providers.rank_models("opencode", opencode_runtime.runtime.models())
    if value.model_id not in {item.id for item in available}:
        raise HTTPException(422, "This model is not in OpenCode's list. Check again and choose.")
    opencode_runtime.runtime.verify(value.model_id)
    now = datetime.now(UTC)
    saved = opencode_connection(request)
    if saved is None and len(service.list()) >= 30:
        raise HTTPException(409, "This installation has reached its saved connection limit.")
    account = saved or AIConnection(
        id=uuid4(),
        name="OpenCode",
        provider="opencode",
        state="connected",
        updated_at=now,
        usage_source="api",
        credential_required=False,
    )
    account = service.save(
        account.model_copy(
            update={
                "state": "connected",
                "updated_at": now,
                "chosen_at": now,
                "preferred_model": value.model_id,
                # Choosing another model can add permission, never silently remove it.
                "review_allowed": account.review_allowed or value.allow_review,
            }
        )
    )
    service.catalogs[str(account.id)] = (time.monotonic(), available, account.updated_at)
    return resolve_default(request)


@router.get("/api/v1/ai/connections", response_model=list[AIConnection])
def list_connections(request: Request):
    return connections(request).list()


@router.post("/api/v1/ai/connections", response_model=AIConnection, status_code=201)
def add_connection(value: ConnectionInput, request: Request):
    if len(connections(request).list()) >= 30:
        raise HTTPException(409, "This installation has reached its saved connection limit.")
    return connections(request).create(value)


@router.post("/api/v1/ai/connect", response_model=AIDefault, status_code=201)
def connect_checked(value: ConnectionInput, request: Request):
    """Check this account's own catalog before selecting it for automatic review."""
    service = connections(request)
    if len(service.list()) >= 30:
        raise HTTPException(409, "This installation has reached its saved connection limit.")
    proposed = service.prepare(value)
    if value.api_key:
        service.vault.require()
    token = value.api_key.get_secret_value().strip() if value.api_key else ""
    try:
        available = ai_providers.models_for_token(proposed, token)
        if not available:
            raise ConnectionProblem(
                "No chat models are available. Check this provider's model access, then try again."
            )
    except Exception as error:
        if isinstance(error, ConnectionProblem):
            raise
        raise HTTPException(502, "The connection could not be checked. Try again.") from None
    account = service.create(value)
    service.catalogs[str(account.id)] = (time.monotonic(), available, account.updated_at)
    return AIDefault(
        state="ready"
        if account.usage_source == "local" or account.review_allowed
        else "needs_permission",
        connection=account,
        model_id=available[0].id,
    )


@router.get("/api/v1/ai/connections/{connection_id}/models", response_model=list[AvailableModel])
def list_models(connection_id: UUID, request: Request):
    try:
        selected = connections(request).get(str(connection_id))
        return ai_providers.catalog(connections(request), selected, refresh=True)
    except KeyError:
        raise HTTPException(404, "This connection is no longer available.") from None
    except ConnectionProblem:
        raise
    except Exception:
        raise HTTPException(
            502, "The model list could not be loaded. Check this connection and try again."
        ) from None


@router.post("/api/v1/ai/connections/{connection_id}/disconnect", response_model=DisconnectResult)
def disconnect(connection_id: UUID, request: Request):
    try:
        return connections(request).disconnect(str(connection_id))
    except KeyError:
        raise HTTPException(404, "This connection is no longer available.") from None


@router.post("/api/v1/ai/chatgpt/start", response_model=OAuthRedirect)
def sign_in(value: OAuthStart, request: Request):
    if value.session_id:
        current(storage(request), value.session_id)
    if request.url.scheme != "http":
        raise HTTPException(400, "Open Debrief on this computer to sign in with ChatGPT.")
    port = request.url.port or (443 if request.url.scheme == "https" else 80)
    # OAuth requires the literal loopback host, independent of the app's localhost URL.
    redirect = f"http://127.0.0.1:{port}/oauth/chatgpt/callback"
    try:
        return OAuthRedirect(
            authorization_url=connections(request).start(
                redirect,
                str(value.connection_id) if value.connection_id else None,
                str(value.session_id) if value.session_id else None,
                value.allow_review,
            )
        )
    except KeyError:
        raise HTTPException(404, "This ChatGPT connection is no longer available.") from None


def loopback_origin(request: Request, service: str) -> str:
    """OAuth needs the literal loopback host, whatever name the app was opened with."""
    if request.url.scheme != "http":
        raise HTTPException(400, f"Open Debrief on this computer to sign in with {service}.")
    return f"http://127.0.0.1:{request.url.port or 80}"


@router.post("/api/v1/ai/openrouter/start", response_model=OAuthRedirect)
def openrouter_sign_in(value: OAuthStart, request: Request):
    """Send the person to OpenRouter to approve Debrief. No key is copied or pasted."""
    if value.session_id:
        current(storage(request), value.session_id)
    origin = loopback_origin(request, "OpenRouter")
    return OAuthRedirect(
        authorization_url=ai_openrouter.start(
            connections(request),
            origin,
            str(value.session_id) if value.session_id else None,
            value.allow_review,
        )
    )


def sign_in_result(
    request: Request,
    *,
    session: str | UUID | None,
    account: AIConnection | None = None,
    cancelled: bool = False,
):
    headers = {
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    }
    if request.app.state.desktop_sign_in:
        if account:
            title, instructions = "AI connected", "Return to the Debrief app to continue."
        elif cancelled:
            title, instructions = "Sign-in cancelled", "Return to Debrief to try again."
        else:
            title, instructions = "Sign-in could not finish", "Start a new sign-in in Debrief."
        return HTMLResponse(
            f'<!doctype html><html lang="en"><meta charset="utf-8"><title>{title} · Debrief</title>'
            f"<main><h1>{title}</h1><p>{instructions}</p></main></html>",
            headers=headers,
        )
    suffix = f"&log={session}" if session else ""
    if account:
        target = f"/?ai=connected&connection={account.id}"
    else:
        target = f"/?ai=settings&ai_status={'cancelled' if cancelled else 'failed'}"
    return RedirectResponse(target + suffix, status_code=303, headers=headers)


@router.get("/oauth/openrouter/callback/{state}", include_in_schema=False)
def openrouter_callback(state: str, request: Request):
    parameters = request.state.oauth_parameters
    session = None
    try:
        session = ai_openrouter.session_of(ai_openrouter.attempt(connections(request), state))
    except ConnectionProblem:
        pass
    code = parameters.get("code")
    try:
        account = ai_openrouter.finish(connections(request), state, code, parameters.get("error"))
    except Exception as error:
        # A one-time code that did not exchange cannot be retried, so start the sign-in again.
        cancelled = isinstance(error, ConnectionProblem) and not code
        return sign_in_result(request, session=session, cancelled=cancelled)
    return sign_in_result(request, session=session, account=account)


@router.get("/oauth/chatgpt/callback", include_in_schema=False)
def callback(request: Request):
    parameters = request.state.oauth_parameters
    if any(len(parameters.getlist(name)) > 1 for name in ("state", "code", "client_id", "error")):
        raise HTTPException(400, "Invalid sign-in callback.")
    session_id = None
    attempt = None
    try:
        attempt_id = hashlib.sha256(parameters.get("state", "").encode()).hexdigest()
        attempt = request.app.state.analysis_storage.data("oauth_attempts", attempt_id)
        if attempt.get("session_id"):
            session_id = str(UUID(attempt["session_id"]))
    except (KeyError, ValueError):
        pass
    try:
        account = connections(request).callback(
            state=parameters.get("state", ""),
            code=parameters.get("code"),
            issued_client=parameters.get("client_id"),
            error=parameters.get("error"),
            redirect_uri=f"http://127.0.0.1:{request.url.port or 80}/oauth/chatgpt/callback",
        )
    except Exception:
        cancelled = bool(attempt and parameters.get("error") == "access_denied")
        return sign_in_result(request, session=session_id, cancelled=cancelled)
    return sign_in_result(request, session=session_id, account=account)
