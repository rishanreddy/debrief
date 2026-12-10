"""Local OAuth, OS-protected credentials, and explicit provider metadata."""

import base64
import hashlib
import ipaddress
import json
import secrets
import socket
import time
from datetime import UTC, datetime
from urllib.parse import urlencode, urlsplit
from uuid import uuid4

import httpx
import jwt
import keyring
from filelock import FileLock

from ..ai_models import AIConnection, ConnectionInput, DisconnectResult
from .analysis_storage import AnalysisStorage

AUTH = "https://auth.openai.com"
TOKEN = AUTH + "/api/accounts/oauth/token"
RESOURCE = "https://api.openai.com/v1"
SCOPES = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct"


class ConnectionProblem(ValueError):
    pass


class CredentialVault:
    def __init__(self, directory):
        installation = hashlib.sha256(str(directory.resolve()).encode()).hexdigest()[:24]
        # The keychain entry keeps its name from before the rename, so saved sign-ins still open.
        self.service = f"RoboDiagVR-{installation}"

    def require(self):
        backend = keyring.get_keyring()
        if hasattr(backend, "backends"):
            backends = list(backend.backends)
            if backends:
                backend = backends[0]
        module = type(backend).__module__
        protected = (
            "keyring.backends.macOS",
            "keyring.backends.Windows",
            "keyring.backends.SecretService",
            "keyring.backends.kwallet",
            "keyring.backends.libsecret",
        )
        if backend.priority <= 0 or not module.startswith(protected):
            raise ConnectionProblem(
                "Protected credential storage is unavailable. Enable your system keychain "
                "or use basic checks without an AI connection."
            )
        return backend

    def get(self, identity: str) -> dict:
        backend = self.require()
        try:
            value = backend.get_password(self.service, identity)
            if value is None:
                raise ConnectionProblem("Sign in or connect this AI account again.")
            return json.loads(value)
        except keyring.errors.KeyringError:
            raise ConnectionProblem("Unlock your system keychain, then try again.") from None

    def put(self, identity: str, data: dict) -> None:
        backend = self.require()
        try:
            backend.set_password(self.service, identity, json.dumps(data))
        except keyring.errors.KeyringError:
            raise ConnectionProblem("The system keychain could not save this connection.") from None

    def delete(self, identity: str) -> None:
        backend = self.require()
        try:
            backend.delete_password(self.service, identity)
        except keyring.errors.PasswordDeleteError:
            pass


def client() -> httpx.Client:
    return httpx.Client(timeout=15, follow_redirects=False, trust_env=False)


def checked_endpoint(provider: str, endpoint: str | None) -> str | None:
    if provider not in ("ollama", "compatible"):
        if endpoint:
            raise ConnectionProblem("This provider uses its official endpoint.")
        return None
    value = (endpoint or ("http://127.0.0.1:11434" if provider == "ollama" else "")).rstrip("/")
    parsed = urlsplit(value)
    if parsed.username or parsed.password or parsed.query or parsed.fragment or not parsed.hostname:
        raise ConnectionProblem(
            "Enter a server address without credentials, a query, or a fragment."
        )
    try:
        addresses = [
            ipaddress.ip_address(item[4][0])
            for item in socket.getaddrinfo(
                parsed.hostname,
                parsed.port or (443 if parsed.scheme == "https" else 80),
                type=socket.SOCK_STREAM,
            )
        ]
    except (OSError, ValueError):
        raise ConnectionProblem("The AI server address could not be resolved.") from None
    loopback = bool(addresses) and all(address.is_loopback for address in addresses)
    if provider == "ollama" and not loopback:
        raise ConnectionProblem("Use an Ollama server on this computer.")
    if not loopback and (parsed.scheme != "https" or not all(item.is_global for item in addresses)):
        raise ConnectionProblem("Use HTTPS for an external AI server, or a local loopback address.")
    if parsed.scheme not in ("http", "https"):
        raise ConnectionProblem("Use an HTTP or HTTPS AI server address.")
    return value


class AIConnections:
    def __init__(self, storage: AnalysisStorage, vault=None):
        self.storage = storage
        self.vault = vault or CredentialVault(storage.logs.directory)
        # Briefly cached provider model lists: connection id -> (time, models, updated_at).
        self.catalogs: dict = {}

    def list(self) -> list[AIConnection]:
        return [AIConnection.model_validate(item) for item in self.storage.values("ai_connections")]

    def get(self, identity: str) -> AIConnection:
        return AIConnection.model_validate(self.storage.data("ai_connections", identity))

    def save(self, connection: AIConnection) -> AIConnection:
        self.storage.put("ai_connections", str(connection.id), connection.model_dump(mode="json"))
        return connection

    def create(self, value: ConnectionInput) -> AIConnection:
        connection = self.prepare(value)
        if value.api_key:
            self.vault.put(
                str(connection.id), {"api_key": value.api_key.get_secret_value().strip()}
            )
        return self.save(connection)

    def prepare(self, value: ConnectionInput) -> AIConnection:
        """Validate a proposed connection without changing credentials or saved accounts."""
        endpoint = checked_endpoint(value.provider, value.endpoint)
        if value.provider not in ("ollama", "compatible") and not value.api_key:
            raise ConnectionProblem("Enter the API key for this provider.")
        if value.api_key:
            secret = value.api_key.get_secret_value().strip()
            if not secret or len(secret) > 8192:
                raise ConnectionProblem("Enter a valid provider API key.")
        connection = AIConnection(
            id=uuid4(),
            name=value.name,
            provider=value.provider,
            endpoint=endpoint,
            state="connected",
            updated_at=datetime.now(UTC),
            usage_source="local" if value.provider == "ollama" else "api",
            credential_required=value.provider != "ollama" and bool(value.api_key),
            review_allowed=value.allow_review,
            chosen_at=datetime.now(UTC),
        )
        return connection

    def start(
        self,
        redirect_uri: str,
        connection_id: str | None = None,
        session_id: str | None = None,
        allow_review: bool = False,
    ) -> str:
        self.vault.require()
        selected = self.get(connection_id) if connection_id else None
        if selected and selected.provider != "chatgpt_plan":
            raise ConnectionProblem("Choose a ChatGPT connection to sign in again.")
        host_path = self.storage.logs.directory / "chatgpt-host.json"
        with FileLock(str(host_path) + ".lock", timeout=5):
            if not host_path.exists():
                temporary = host_path.with_suffix(".pending")
                temporary.write_text(json.dumps({"host_id": f"urn:uuid:{uuid4()}"}))
                temporary.chmod(0o600)
                temporary.replace(host_path)
            host = json.loads(host_path.read_text())["host_id"]
        state, nonce, verifier = (secrets.token_urlsafe(32) for _ in range(3))
        identity = hashlib.sha256(state.encode()).hexdigest()
        self.vault.put("oauth:" + identity, {"nonce": nonce, "verifier": verifier})
        self.storage.put(
            "oauth_attempts",
            identity,
            {
                "expires": time.time() + 600,
                "redirect_uri": redirect_uri,
                "connection_id": str(selected.id) if selected else None,
                "client_id": selected.client_id if selected else None,
                "subject": selected.subject if selected else None,
                "session_id": session_id,
                "allow_review": allow_review,
            },
        )
        params = {
            "client_id": selected.client_id if selected else "dynamic_agent_client",
            "ext_agent_host_id": host,
            "response_type": "code",
            "redirect_uri": redirect_uri,
            "scope": SCOPES,
            "resource": RESOURCE,
            "state": state,
            "nonce": nonce,
            "code_challenge_method": "S256",
            "code_challenge": base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
            .rstrip(b"=")
            .decode(),
        }
        if selected and selected.account_label:
            params["login_hint"] = selected.account_label
        if not selected:
            params["agent_name_hint"] = "Debrief"
        return AUTH + "/api/accounts/authorize?" + urlencode(params)

    def callback(
        self,
        *,
        state: str,
        code: str | None,
        issued_client: str | None,
        error: str | None,
        redirect_uri: str,
    ) -> AIConnection:
        identity = hashlib.sha256(state.encode()).hexdigest()
        with FileLock(str(self.storage.logs.directory / "oauth-callback.lock"), timeout=5):
            try:
                attempt = self.storage.data("oauth_attempts", identity)
            except KeyError:
                raise ConnectionProblem(
                    "This sign-in has expired or was already used. Start again."
                ) from None
            self.storage.delete("oauth_attempts", identity)
            private = self.vault.get("oauth:" + identity)
            self.vault.delete("oauth:" + identity)
        if attempt["expires"] < time.time() or attempt["redirect_uri"] != redirect_uri:
            raise ConnectionProblem("This sign-in has expired. Start again from Debrief.")
        if error or not code:
            raise ConnectionProblem("Sign-in was not completed. You can continue without AI.")
        client_id = attempt["client_id"] or issued_client
        if (
            not client_id
            or client_id == "dynamic_agent_client"
            or (attempt["client_id"] and issued_client and client_id != issued_client)
        ):
            raise ConnectionProblem("The ChatGPT registration did not match. Start sign-in again.")
        connection = (
            self.get(attempt["connection_id"])
            if attempt["connection_id"]
            else AIConnection(
                id=uuid4(),
                name="ChatGPT plan",
                provider="chatgpt_plan",
                state="needs_sign_in",
                client_id=client_id,
                updated_at=datetime.now(UTC),
                usage_source="chatgpt_plan",
                review_allowed=bool(attempt.get("allow_review")),
            )
        )
        # Retain the issued registration if exchanging this one-time code fails.
        self.save(connection)
        with client() as http:
            response = http.post(
                TOKEN,
                data={
                    "grant_type": "authorization_code",
                    "client_id": client_id,
                    "code": code,
                    "code_verifier": private["verifier"],
                    "redirect_uri": redirect_uri,
                    "resource": RESOURCE,
                },
            )
            if response.status_code != 200:
                raise ConnectionProblem("ChatGPT could not finish sign-in. Reconnect this account.")
            tokens = response.json()
            id_token = tokens.get("id_token")
            if not isinstance(id_token, str):
                raise ConnectionProblem("ChatGPT did not return a verifiable identity.")
            try:
                header = jwt.get_unverified_header(id_token)
                response = http.get(AUTH + "/.well-known/jwks.json")
                response.raise_for_status()
                keys = jwt.PyJWKSet.from_dict(response.json())
                key = next(item.key for item in keys.keys if item.key_id == header.get("kid"))
                claims = jwt.decode(
                    id_token,
                    key,
                    algorithms=["RS256"],
                    audience=client_id,
                    issuer=AUTH,
                    options={"require": ["exp", "sub", "nonce"]},
                )
                if not secrets.compare_digest(claims["nonce"], private["nonce"]):
                    raise ValueError("Nonce mismatch")
                if attempt["subject"] and attempt["subject"] != claims["sub"]:
                    raise ValueError("Account mismatch")
            except (jwt.PyJWTError, ValueError, KeyError, StopIteration):
                raise ConnectionProblem(
                    "ChatGPT identity verification failed. Sign in again."
                ) from None
        scopes = str(tokens.get("scope", "")).split()
        if not isinstance(tokens.get("access_token"), str):
            raise ConnectionProblem("ChatGPT did not grant an access token.")
        tokens["expires_at"] = time.time() + int(tokens.get("expires_in", 0))
        tokens["scopes"] = scopes
        self.vault.put(str(connection.id), tokens)
        connection = connection.model_copy(
            update={
                "subject": claims["sub"],
                "account_label": claims.get("email", claims["sub"]),
                "name": connection.name
                if attempt["connection_id"]
                else self.plan_name(connection, claims.get("email", claims["sub"])),
                "state": "connected" if "chatgpt.tokens.use.direct" in scopes else "plan_disabled",
                "updated_at": datetime.now(UTC),
                "chosen_at": datetime.now(UTC),
                # Signing in again can add permission, never silently remove it.
                "review_allowed": connection.review_allowed or bool(attempt.get("allow_review")),
            }
        )
        return self.save(connection)

    def plan_name(self, connection: AIConnection, label: str) -> str:
        """The first ChatGPT sign-in gets a plain name; a second is told apart by its email."""
        taken = {item.name for item in self.list() if item.id != connection.id}
        return "ChatGPT plan" if "ChatGPT plan" not in taken else f"ChatGPT plan · {label}"

    def credential(self, connection: AIConnection) -> str:
        identity = str(connection.id)
        with FileLock(str(self.storage.logs.directory / f"credential-{identity}.lock"), timeout=20):
            connection = self.get(identity)
            if connection.state != "connected":
                raise ConnectionProblem("Reconnect this account and enable AI usage first.")
            if connection.provider == "ollama":
                return "local"
            if connection.provider == "opencode":
                # OpenCode keeps its own sign-ins. Debrief never sees them.
                return ""
            if connection.provider == "compatible" and not connection.credential_required:
                return ""
            data = self.vault.get(identity)
            if connection.provider != "chatgpt_plan":
                return data["api_key"]
            if "chatgpt.tokens.use.direct" not in data.get("scopes", []):
                raise ConnectionProblem("Enable ChatGPT plan usage before starting AI review.")
            if data.get("expires_at", 0) < time.time() + 60:
                with client() as http:
                    response = http.post(
                        TOKEN,
                        data={
                            "grant_type": "refresh_token",
                            "client_id": connection.client_id,
                            "refresh_token": data.get("refresh_token", ""),
                            "resource": RESOURCE,
                        },
                    )
                if response.status_code != 200:
                    self.save(connection.model_copy(update={"state": "needs_sign_in"}))
                    raise ConnectionProblem("ChatGPT access expired. Reconnect this account.")
                refreshed = response.json()
                refreshed["expires_at"] = time.time() + int(refreshed.get("expires_in", 0))
                refreshed["scopes"] = str(refreshed.get("scope", " ".join(data["scopes"]))).split()
                data.update(refreshed)
                self.vault.put(identity, data)
                if "chatgpt.tokens.use.direct" not in data["scopes"]:
                    self.save(connection.model_copy(update={"state": "plan_disabled"}))
                    raise ConnectionProblem("ChatGPT plan usage is not enabled for this account.")
            return data["access_token"]

    def disconnect(self, identity: str) -> DisconnectResult:
        with FileLock(str(self.storage.logs.directory / f"credential-{identity}.lock"), timeout=20):
            return self._disconnect(identity)

    def _disconnect(self, identity: str) -> DisconnectResult:
        connection = self.get(identity)
        self.catalogs.pop(identity, None)
        self.save(
            connection.model_copy(update={"state": "signed_out", "updated_at": datetime.now(UTC)})
        )
        confirmed = connection.provider != "chatgpt_plan"
        if connection.provider == "chatgpt_plan" and connection.state != "signed_out":
            try:
                data = self.vault.get(identity)
                with client() as http:
                    discovery = http.get(AUTH + "/.well-known/openid-configuration").json()
                    endpoint = discovery.get("revocation_endpoint", "")
                    if not endpoint.startswith(AUTH + "/"):
                        raise ConnectionProblem("Unknown revocation endpoint")
                    response = http.post(
                        endpoint,
                        data={
                            "token": data.get("refresh_token", ""),
                            "token_type_hint": "refresh_token",
                            "client_id": connection.client_id,
                        },
                    )
                    confirmed = response.status_code == 200
            except (httpx.HTTPError, ConnectionProblem, ValueError):
                confirmed = False
        if connection.provider != "ollama" and connection.credential_required:
            self.vault.delete(identity)
        return DisconnectResult(
            remote_revocation_confirmed=confirmed,
            message="Disconnected."
            if confirmed
            else (
                "Disconnected on this computer. Remote revocation was not confirmed. "
                "Disconnect Debrief in ChatGPT settings to finish."
            ),
        )
