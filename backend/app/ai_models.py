"""Only non-secret connection metadata is returned to the browser."""

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import Field, SecretStr

from .models import ApiModel

Provider = Literal[
    "openai",
    "chatgpt_plan",
    "anthropic",
    "gemini",
    "openrouter",
    "ollama",
    "compatible",
    "opencode",
]


class ConnectionInput(ApiModel):
    name: str = Field(min_length=1, max_length=100)
    provider: Literal["openai", "anthropic", "gemini", "openrouter", "ollama", "compatible"]
    api_key: SecretStr | None = None
    endpoint: str | None = Field(default=None, max_length=400)
    # The person connecting an external provider allowed readings and part names to be sent.
    allow_review: bool = False


class AIConnection(ApiModel):
    id: UUID
    name: str
    provider: Provider
    endpoint: str | None = None
    state: Literal["connected", "signed_out", "plan_disabled", "needs_sign_in"]
    account_label: str | None = None
    client_id: str | None = None
    subject: str | None = None
    updated_at: datetime
    usage_source: Literal["api", "chatgpt_plan", "local"]
    credential_required: bool = True
    # Stored consent: this provider may receive decoded readings, part names, and the
    # robot description from logs the person opens. Local models never need it.
    review_allowed: bool = False
    preferred_model: str | None = Field(default=None, max_length=180)
    chosen_at: datetime | None = None


class AvailableModel(ApiModel):
    id: str
    name: str


class OpenCodeProvider(ApiModel):
    id: str
    name: str
    models: int


class OpenCodeStatus(ApiModel):
    """How far OpenCode setup has come: installed, signed in to a provider, model chosen."""

    installed: bool
    version: str | None = None
    providers: list[OpenCodeProvider] = []
    models: list[AvailableModel] = []
    problem: str | None = None
    connection: AIConnection | None = None


class OpenCodeAccountCheck(ApiModel):
    """What one signed-in OpenCode account did when asked a tiny question (no log is sent)."""

    provider_id: str
    provider_name: str
    model_id: str
    model_name: str
    ok: bool
    problem: str | None = None


class OpenCodeChoice(ApiModel):
    model_id: str = Field(min_length=3, max_length=180)
    # The person allowed readings and part names to go to the provider behind this model.
    allow_review: bool = False


class AIChoice(ApiModel):
    connection_id: UUID
    model_id: str | None = Field(default=None, min_length=1, max_length=180)
    allow_review: bool | None = None


class AIDefault(ApiModel):
    """What Debrief will use automatically, or the one thing still needed."""

    state: Literal["ready", "needs_connection", "needs_permission", "needs_sign_in", "unavailable"]
    connection: AIConnection | None = None
    model_id: str | None = None
    message: str | None = None


class OAuthStart(ApiModel):
    connection_id: UUID | None = None
    session_id: UUID | None = None
    allow_review: bool = False


class OAuthRedirect(ApiModel):
    authorization_url: str


class DisconnectResult(ApiModel):
    remote_revocation_confirmed: bool
    message: str
