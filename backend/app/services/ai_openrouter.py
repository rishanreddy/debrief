"""OpenRouter through its official SDK: one key reaches many hosted models.

A person can sign in with their OpenRouter account (the SDK's PKCE exchange hands back a key
for this app) or paste a key they already have. Either way the key stays in the system keychain.
"""

import base64
import hashlib
import re
import secrets
import time
from datetime import UTC, datetime
from urllib.parse import urlencode
from uuid import UUID

import httpx
from openrouter import OpenRouter, errors
from openrouter.utils import BackoffStrategy, RetryConfig
from pydantic import SecretStr

from ..ai_models import AIConnection, AvailableModel, ConnectionInput
from .ai_connections import AIConnections, ConnectionProblem

AUTHORIZE = "https://openrouter.ai/auth"
TITLE = "Debrief"
# The largest log section sent for review is about 80,000 characters, so a model needs room.
MIN_CONTEXT = 64_000
# Reasoning models count their thinking toward this limit, so it is generous.
LISTED = 100


def transport() -> httpx.Client:
    # A proxy or address set in the environment must never redirect an API key.
    return httpx.Client(trust_env=False, follow_redirects=False)


# The SDK retries server errors and dropped connections for up to an hour unless told not to. A
# review has its own time limit and can be cancelled, so a failure is reported at once instead.
NO_RETRIES = RetryConfig("none", BackoffStrategy(500, 1000, 1.5, 1000), False)


def router(http: httpx.Client, token: str, timeout: float) -> OpenRouter:
    return OpenRouter(
        api_key=token or None,
        client=http,
        timeout_ms=int(timeout * 1000),
        retry_config=NO_RETRIES,
        x_open_router_title=TITLE,
    )


def problem(error: Exception) -> ConnectionProblem:
    """Plain words for what OpenRouter said, never its raw reply (which can echo request data).
    The status code decides, so a newer SDK with new error classes is still understood."""
    if isinstance(error, ConnectionProblem):
        return error
    if isinstance(error, httpx.TimeoutException):
        return ConnectionProblem("OpenRouter took too long to respond. Try again.")
    if isinstance(error, httpx.TransportError):
        return ConnectionProblem(
            "OpenRouter could not be reached. Check this computer's internet connection."
        )
    status = getattr(error, "status_code", None)
    if status == 401:
        return ConnectionProblem(
            "OpenRouter rejected this connection. Sign in again or check the API key."
        )
    if status == 402:
        return ConnectionProblem(
            "This OpenRouter account has no credit for this model. Add credit at "
            "openrouter.ai/credits, or choose a free model."
        )
    if status == 403:
        return ConnectionProblem(
            "OpenRouter would not run this request. Check the key's access and its model limits."
        )
    if status == 404:
        return ConnectionProblem(
            "OpenRouter has no provider for this model that can return the findings format. "
            "Choose another model."
        )
    if status in (400, 422):
        return ConnectionProblem(
            "OpenRouter could not use this model for a review. Choose another."
        )
    if status == 413:
        return ConnectionProblem(
            "This section exceeds the model's input limit. Choose another model."
        )
    if status == 429:
        return ConnectionProblem(
            "This OpenRouter account reached its usage limit. Try later or choose another model."
        )
    if status in (408, 504, 524):
        return ConnectionProblem("OpenRouter took too long to respond. Try again.")
    if isinstance(error, errors.ResponseValidationError):
        # A successful reply this version of the SDK could not read.
        return ConnectionProblem(
            "OpenRouter sent a reply Debrief could not read. Try another model."
        )
    return ConnectionProblem("OpenRouter is unavailable right now. Try again later.")


def free_tier(sdk: OpenRouter) -> bool:
    """Whether the account never added credit. A rejected key raises; a reply with extra or missing
    detail the SDK cannot read still proves the key works, so that only means "unknown"."""
    try:
        return bool(sdk.api_keys.get_current_key_metadata().data.is_free_tier)
    except errors.ResponseValidationError as error:
        if 200 <= error.status_code < 300:
            return False
        raise


def usable(item, parameters: set[str]) -> bool:
    return (
        # A reply must be readable by the app and bounded, so unsupported models are not offered.
        {"structured_outputs", "max_tokens"} <= parameters
        and (item.context_length or 0) >= MIN_CONTEXT
        # Routers pick a different model each time, and batch models answer much later.
        and not item.id.startswith("openrouter/")
        and not item.id.endswith(":batch")
    )


def models(token: str) -> list[AvailableModel]:
    """Models that can review a log, most used first. The key is checked first, because the
    model list itself is public and would accept any key."""
    try:
        with transport() as http, router(http, token, 20) as sdk:
            free_only = free_tier(sdk)
            listing = sdk.models.list(output_modalities="text", sort="top-weekly").result.data
    except Exception as error:
        raise problem(error) from None
    found = [
        item
        for item in listing
        if usable(item, {str(name) for name in item.supported_parameters or []})
    ]
    paid = [item for item in found if not item.id.endswith(":free")]
    free = [item for item in found if item.id.endswith(":free")]
    # An account that never added credit can only run free models, so those come first for it.
    ordered = free + paid if free_only else paid + free
    return [AvailableModel(id=item.id, name=item.name or item.id) for item in ordered[:LISTED]]


# OpenRouter's sign-in is a PKCE exchange: the browser returns a one-time code that only the app
# holding the verifier can turn into a key.
CALLBACK = "/oauth/openrouter/callback/"


def verifier_challenge(verifier: str) -> str:
    return (
        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    )


def start(
    connections: AIConnections, origin: str, session_id: str | None, allow_review: bool
) -> str:
    """The OpenRouter page to send the person to. Returning here finishes in `finish`."""
    connections.vault.require()
    state, verifier = secrets.token_urlsafe(24), secrets.token_urlsafe(48)
    identity = hashlib.sha256(state.encode()).hexdigest()
    redirect = origin + CALLBACK + state
    connections.vault.put("oauth:" + identity, {"verifier": verifier})
    connections.storage.put(
        "oauth_attempts",
        identity,
        {
            "expires": time.time() + 600,
            "redirect_uri": redirect,
            "provider": "openrouter",
            "session_id": session_id,
            "allow_review": allow_review,
        },
    )
    query = {
        "callback_url": redirect,
        "code_challenge": verifier_challenge(verifier),
        "code_challenge_method": "S256",
    }
    return AUTHORIZE + "?" + urlencode(query)


def attempt(connections: AIConnections, state: str) -> dict:
    """The pending sign-in for this state, which can be used once."""
    if not re.fullmatch(r"[A-Za-z0-9_-]{16,64}", state):
        raise ConnectionProblem("This sign-in has expired or was already used. Start again.")
    identity = hashlib.sha256(state.encode()).hexdigest()
    try:
        saved = connections.storage.data("oauth_attempts", identity)
    except KeyError:
        raise ConnectionProblem(
            "This sign-in has expired or was already used. Start again."
        ) from None
    if saved.get("provider") != "openrouter":
        raise ConnectionProblem("This sign-in has expired or was already used. Start again.")
    return saved


def finish(
    connections: AIConnections, state: str, code: str | None, error: str | None
) -> AIConnection:
    saved = attempt(connections, state)
    identity = hashlib.sha256(state.encode()).hexdigest()
    connections.storage.delete("oauth_attempts", identity)
    private = connections.vault.get("oauth:" + identity)
    connections.vault.delete("oauth:" + identity)
    if saved["expires"] < time.time():
        raise ConnectionProblem("This sign-in has expired. Start again from Debrief.")
    if error or not code:
        raise ConnectionProblem("Sign-in was not completed. You can continue without AI.")
    try:
        with transport() as http, router(http, "", 20) as sdk:
            granted = sdk.o_auth.exchange_auth_code_for_api_key(
                code=code, code_verifier=private["verifier"], code_challenge_method="S256"
            )
    except Exception as failure:
        # A refused code is about sign-in, not about a model, so it gets its own words.
        if getattr(failure, "status_code", None) in (400, 401, 403, 404, 422):
            raise ConnectionProblem(
                "OpenRouter could not finish sign-in. Start again from Debrief."
            ) from None
        raise problem(failure) from None
    token = granted.key
    # The key is checked before anything is saved, so a bad exchange leaves nothing behind.
    available = models(token)
    if not available:
        raise ConnectionProblem("No models are available to this OpenRouter account.")
    now = datetime.now(UTC)
    existing = next((item for item in connections.list() if item.provider == "openrouter"), None)
    if existing is None:
        account = connections.create(
            ConnectionInput(
                name="OpenRouter",
                provider="openrouter",
                api_key=SecretStr(token),
                allow_review=bool(saved.get("allow_review")),
            )
        )
    else:
        # Signing in again replaces the key of the one OpenRouter connection.
        connections.vault.put(str(existing.id), {"api_key": token})
        account = connections.save(
            existing.model_copy(
                update={
                    "state": "connected",
                    "updated_at": now,
                    "chosen_at": now,
                    "review_allowed": existing.review_allowed or bool(saved.get("allow_review")),
                }
            )
        )
    connections.catalogs[str(account.id)] = (time.monotonic(), available, account.updated_at)
    return account


def session_of(saved: dict) -> UUID | None:
    try:
        return UUID(saved["session_id"]) if saved.get("session_id") else None
    except ValueError:
        return None
