"""Pure OAuth, session, and authorization services for Records."""

from __future__ import annotations

import hmac
import re
import secrets
from base64 import urlsafe_b64encode
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Protocol
from urllib.parse import urlsplit

from cryptography.fernet import Fernet, InvalidToken
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

lazy from shittim_records.archive import derive_requester_key
lazy from shittim_records.contracts import GALLERY_CARD_ID_PATTERN, DiscordNames, DiscordProfile

OAUTH_COOKIE_NAME = "__Host-shittim-records-oauth"
SESSION_COOKIE_NAME = "__Host-shittim-records-session"
CSRF_COOKIE_NAME = "__Host-shittim-records-csrf"
OAUTH_TTL = timedelta(minutes=10)
SESSION_TTL = timedelta(days=90)
DISCORD_AUTHORIZE_URL = "https://discord.com/oauth2/authorize"
HOSTNAME_PATTERN = re.compile(
    r"(?=.{1,253}\Z)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+"
    r"[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?\Z"
)


class AuthFailure(RuntimeError):
    """Stable authentication failure that contains no private value."""

    def __init__(self, code: str) -> None:
        self.code = code
        super().__init__(code)


class RecordsOAuthConfig(BaseModel):
    """Exact private OAuth configuration loaded from SSM."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    schema_version: int = Field(ge=1, le=1)
    client_id: str = Field(pattern=r"^[0-9]{17,20}$")
    guild_id: str = Field(pattern=r"^[0-9]{17,20}$")
    allowed_origin: str = Field(pattern=r"^https://[a-z0-9.-]+$")
    oauth_callback_url: str

    @model_validator(mode="after")
    def require_callback_on_allowed_origin(self) -> RecordsOAuthConfig:
        try:
            parsed = urlsplit(self.allowed_origin)
            port = parsed.port
        except ValueError as error:
            raise ValueError("Records origin is invalid") from error
        hostname = parsed.hostname
        if (
            parsed.scheme != "https"
            or hostname is None
            or HOSTNAME_PATTERN.fullmatch(hostname.lower()) is None
            or parsed.username is not None
            or parsed.password is not None
            or port not in (None, 443)
            or parsed.path
            or parsed.query
            or parsed.fragment
            or self.allowed_origin != f"https://{hostname.lower()}"
        ):
            raise ValueError("Records origin is invalid")
        expected = f"{self.allowed_origin}/api/v1/auth/discord/callback"
        if self.oauth_callback_url != expected:
            raise ValueError("OAuth callback must use the configured Records origin")
        return self


@dataclass(frozen=True, slots=True)
class AuthConfiguration:
    identity_hmac_key: bytes = field(repr=False)
    session_hmac_key: bytes = field(repr=False)
    admin_requester_key: str = field(repr=False)
    oauth: RecordsOAuthConfig
    client_secret: str = field(repr=False)


@dataclass(frozen=True, slots=True)
class OAuthState:
    nonce_hash: str
    return_to: str
    expires_at: int


@dataclass(frozen=True, slots=True)
class SessionRecord:
    requester_key: str
    display_name: str
    avatar_asset_key: str | None
    csrf_hash: str
    guild_verified_at: str
    expires_at: int
    encrypted_names: str | None = field(default=None, repr=False)


@dataclass(frozen=True, slots=True)
class DiscordTokens:
    access_token: str = field(repr=False)
    token_type: str


@dataclass(frozen=True, slots=True)
class DiscordIdentity:
    user_id: str
    username: str
    global_name: str | None
    user_avatar_hash: str | None
    guild_nickname: str | None
    guild_avatar_hash: str | None


@dataclass(frozen=True, slots=True)
class OAuthStart:
    location: str
    oauth_cookie: str = field(repr=False)


@dataclass(frozen=True, slots=True)
class OAuthCompletion:
    location: str
    session_cookie: str = field(repr=False)
    csrf_cookie: str = field(repr=False)
    clear_oauth_cookie: str


class BrowserSessionReader(Protocol):
    def get_session(self, *, session_hash: str) -> SessionRecord | None: ...


class AuthStore(BrowserSessionReader, Protocol):
    def create_oauth_state(self, *, state_hash: str, state: OAuthState) -> None: ...

    def claim_oauth_state(
        self,
        *,
        state_hash: str,
        nonce_hash: str,
        now_epoch: int,
        claimed_at: str,
    ) -> OAuthState: ...

    def create_session(
        self,
        *,
        session_hash: str,
        session: SessionRecord,
    ) -> None: ...

    def delete_session(self, *, session_hash: str) -> None: ...


class DiscordOAuth(Protocol):
    def authorization_url(self, *, configuration: RecordsOAuthConfig, state: str) -> str: ...

    def exchange_code(self, *, code: str, configuration: AuthConfiguration) -> DiscordTokens: ...

    def get_identity(
        self,
        *,
        tokens: DiscordTokens,
        guild_id: str,
    ) -> DiscordIdentity: ...

    def fetch_avatar(self, *, identity: DiscordIdentity, guild_id: str) -> bytes | None: ...


class AvatarStore(Protocol):
    def put_requester_avatar(self, *, object_key: str, body: bytes) -> None: ...

    def requester_avatar_url(self, *, object_key: str) -> str: ...


@dataclass(frozen=True, slots=True)
class AuthenticatedRequester:
    """Verified server-only identity; never serialize directly into a public profile."""

    requester_key: str = field(repr=False)
    display_name: str = field(repr=False)
    avatar_asset_key: str | None = field(repr=False)
    discord_user_id: str = field(repr=False)
    discord_username: str = field(repr=False)
    global_name: str | None = field(repr=False)
    guild_nickname: str | None = field(repr=False)


def authenticate_discord_requester(
    *, code: str, discord: DiscordOAuth, avatars: AvatarStore, configuration: AuthConfiguration
) -> AuthenticatedRequester:
    """Share the existing Discord identity/Guild checks and best-effort avatar cache."""

    tokens = discord.exchange_code(code=code, configuration=configuration)
    identity = discord.get_identity(tokens=tokens, guild_id=configuration.oauth.guild_id)
    display_name = (identity.guild_nickname or identity.global_name or identity.username).strip()
    if not display_name:
        raise AuthFailure("discord_identity_invalid")
    requester_key = derive_requester_key(configuration.identity_hmac_key, identity.user_id)
    avatar_asset_key = None
    try:
        body = discord.fetch_avatar(identity=identity, guild_id=configuration.oauth.guild_id)
        if body is not None:
            object_key = f"requesters/{requester_key}/avatar.webp"
            avatars.put_requester_avatar(object_key=object_key, body=body)
            avatar_asset_key = object_key
    except Exception:
        # Avatar availability must not decide login eligibility; never log private failures.
        avatar_asset_key = None
    return AuthenticatedRequester(
        requester_key=requester_key,
        display_name=display_name,
        avatar_asset_key=avatar_asset_key,
        discord_user_id=identity.user_id,
        discord_username=identity.username,
        global_name=identity.global_name,
        guild_nickname=identity.guild_nickname,
    )


def _names_cipher(key: bytes, raw_session: str) -> Fernet:
    # A TTL-pending item or backup must not disclose the extra names. The random
    # cookie is never stored and this key is separate from the session lookup hash.
    material = bytes.fromhex(_digest(key, "discord-names-v1", raw_session))
    return Fernet(urlsafe_b64encode(material))


def session_discord_profile(
    *, session: SessionRecord, session_key: bytes, raw_session: str, now: datetime
) -> DiscordProfile:
    """Read only the authenticated browser's snapshot. Old sessions have no names."""
    now_epoch = int(_utc(now).timestamp())
    if session.expires_at <= now_epoch:
        raise AuthFailure("session_required")
    try:
        names = None
        if session.encrypted_names is not None:
            clear = _names_cipher(session_key, raw_session).decrypt_at_time(
                session.encrypted_names,
                ttl=int(SESSION_TTL.total_seconds()),
                current_time=now_epoch,
            )
            names = DiscordNames.model_validate_json(clear)
        return DiscordProfile(
            guild_verified_at=datetime.fromisoformat(session.guild_verified_at), names=names
        )
    except ValueError, InvalidToken:
        raise AuthFailure("session_record_invalid") from None


class AuthService:
    """Execute OAuth and session transitions without leaking browser secrets."""

    def __init__(
        self,
        *,
        store: AuthStore,
        discord: DiscordOAuth,
        avatars: AvatarStore,
        configuration: AuthConfiguration,
    ) -> None:
        self._store = store
        self._discord = discord
        self._avatars = avatars
        self._configuration = configuration

    @property
    def allowed_origin(self) -> str:
        return self._configuration.oauth.allowed_origin

    @property
    def session_hmac_key(self) -> bytes:
        return self._configuration.session_hmac_key

    def begin(self, *, return_to: str | None, now: datetime) -> OAuthStart:
        now = _utc(now)
        safe_return_to = validate_return_to(return_to)
        state = secrets.token_urlsafe(32)
        nonce = secrets.token_urlsafe(32)
        state_hash = _digest(self._configuration.session_hmac_key, "oauth-state", state)
        nonce_hash = _digest(self._configuration.session_hmac_key, "oauth-nonce", nonce)
        self._store.create_oauth_state(
            state_hash=state_hash,
            state=OAuthState(
                nonce_hash=nonce_hash,
                return_to=safe_return_to,
                expires_at=int((now + OAUTH_TTL).timestamp()),
            ),
        )
        return OAuthStart(
            location=self._discord.authorization_url(
                configuration=self._configuration.oauth, state=state
            ),
            oauth_cookie=_cookie(OAUTH_COOKIE_NAME, nonce, max_age=int(OAUTH_TTL.total_seconds())),
        )

    def complete(
        self,
        *,
        code: str,
        state: str,
        browser_nonce: str,
        now: datetime,
    ) -> OAuthCompletion:
        now = _utc(now)
        if not code or not state or not browser_nonce:
            raise AuthFailure("oauth_request_invalid")
        session_key = self._configuration.session_hmac_key
        claimed = self._store.claim_oauth_state(
            state_hash=_digest(session_key, "oauth-state", state),
            nonce_hash=_digest(session_key, "oauth-nonce", browser_nonce),
            now_epoch=int(now.timestamp()),
            claimed_at=now.isoformat(),
        )
        requester = authenticate_discord_requester(
            code=code,
            discord=self._discord,
            avatars=self._avatars,
            configuration=self._configuration,
        )
        raw_session = secrets.token_urlsafe(32)
        raw_csrf = secrets.token_urlsafe(32)
        expires_at = int((now + SESSION_TTL).timestamp())
        try:
            names = DiscordNames(
                username=requester.discord_username,
                global_name=requester.global_name,
                guild_nickname=requester.guild_nickname,
            )
        except ValidationError:
            raise AuthFailure("discord_identity_invalid") from None
        encrypted_names = _names_cipher(session_key, raw_session).encrypt_at_time(
            names.model_dump_json().encode(), current_time=int(now.timestamp())
        )
        self._store.create_session(
            session_hash=_digest(session_key, "session", raw_session),
            session=SessionRecord(
                requester_key=requester.requester_key,
                display_name=requester.display_name,
                avatar_asset_key=requester.avatar_asset_key,
                csrf_hash=_digest(session_key, "csrf", raw_csrf),
                guild_verified_at=now.isoformat(),
                expires_at=expires_at,
                encrypted_names=encrypted_names.decode("ascii"),
            ),
        )
        return OAuthCompletion(
            location=f"{self._configuration.oauth.allowed_origin}{claimed.return_to}",
            session_cookie=_cookie(
                SESSION_COOKIE_NAME,
                raw_session,
                max_age=int(SESSION_TTL.total_seconds()),
            ),
            csrf_cookie=_cookie(
                CSRF_COOKIE_NAME,
                raw_csrf,
                max_age=int(SESSION_TTL.total_seconds()),
                http_only=False,
            ),
            clear_oauth_cookie=_clear_cookie(OAUTH_COOKIE_NAME),
        )

    def authenticate(self, *, raw_session: str | None, now: datetime) -> SessionRecord | None:
        return authenticate_browser_session(
            store=self._store,
            session_key=self._configuration.session_hmac_key,
            raw_session=raw_session,
            now=now,
        )

    def avatar_url(self, *, asset_key: str) -> str:
        """Return a short-lived URL only for a validated requester asset key."""

        if not _valid_requester_asset_key(asset_key):
            raise AuthFailure("session_record_invalid")
        return self._avatars.requester_avatar_url(object_key=asset_key)

    def is_admin(self, session: SessionRecord) -> bool:
        """Compare only opaque HMAC-derived requester keys."""

        return hmac.compare_digest(
            self._configuration.admin_requester_key,
            session.requester_key,
        )

    def logout(
        self,
        *,
        raw_session: str | None,
        raw_csrf: str | None,
        csrf_header: str | None,
        origin: str | None,
        now: datetime,
    ) -> tuple[str, str]:
        require_same_origin(origin=origin, allowed_origin=self._configuration.oauth.allowed_origin)
        session = self.authenticate(raw_session=raw_session, now=now)
        if session is None or not raw_csrf or not csrf_header:
            raise AuthFailure("session_required")
        require_csrf_submission(
            session=session,
            session_key=self._configuration.session_hmac_key,
            raw_csrf=raw_csrf,
            csrf_header=csrf_header,
        )
        if raw_session is None:
            raise AuthFailure("session_required")
        self._store.delete_session(
            session_hash=_digest(self._configuration.session_hmac_key, "session", raw_session)
        )
        return _clear_cookie(SESSION_COOKIE_NAME), _clear_cookie(
            CSRF_COOKIE_NAME,
            http_only=False,
        )


def authenticate_browser_session(
    *,
    store: BrowserSessionReader,
    session_key: bytes,
    raw_session: str | None,
    now: datetime,
) -> SessionRecord | None:
    """Read a live cookie session without extending its absolute expiry or relying on TTL."""

    if not raw_session:
        return None
    session = store.get_session(session_hash=session_hash(session_key, raw_session))
    if session is None or session.expires_at <= int(_utc(now).timestamp()):
        return None
    return session


def require_same_origin(*, origin: str | None, allowed_origin: str) -> None:
    if origin != allowed_origin:
        raise AuthFailure("origin_invalid")


def csrf_token_matches(*, session: SessionRecord, session_key: bytes, token: str | None) -> bool:
    """Validate a session's CSRF cookie; this alone does not authorize a write."""

    if not token:
        return False
    return hmac.compare_digest(csrf_hash(session_key, token), session.csrf_hash)


def require_csrf_submission(
    *,
    session: SessionRecord,
    session_key: bytes,
    raw_csrf: str | None,
    csrf_header: str | None,
) -> None:
    """A write needs matching cookie/header tokens bound to the authenticated session."""

    if (
        not raw_csrf
        or not csrf_header
        or not raw_csrf.isascii()
        or not csrf_header.isascii()
        or not hmac.compare_digest(raw_csrf, csrf_header)
        or not csrf_token_matches(session=session, session_key=session_key, token=raw_csrf)
    ):
        raise AuthFailure("csrf_invalid")


def validate_return_to(value: str | None) -> str:
    """Allow only explicitly owned SPA destinations, never external redirects."""

    if value in (
        None,
        "",
        "/",
        "/insights",
        "/admin",
        "/admin/prompts",
        "/momotalk",
        "/memorial",
        "/gallery",
    ):
        return value if value else "/"
    prefix = "/records/"
    if value.startswith(prefix) and _is_record_id(value.removeprefix(prefix)):
        return value
    prefix = "/gallery/"
    if value.startswith(prefix) and re.fullmatch(
        GALLERY_CARD_ID_PATTERN, value.removeprefix(prefix)
    ):
        return value
    raise AuthFailure("return_to_invalid")


def session_hash(key: bytes, raw_session: str) -> str:
    """Return the stable session lookup key for an opaque browser token."""

    return _digest(key, "session", raw_session)


def csrf_hash(key: bytes, raw_csrf: str) -> str:
    """Return the stable CSRF verifier for an opaque browser token."""

    return _digest(key, "csrf", raw_csrf)


def _is_record_id(value: str) -> bool:
    return len(value) == 43 and all(character.isalnum() or character in "_-" for character in value)


def _valid_requester_asset_key(value: str) -> bool:
    return (
        value.startswith("requesters/")
        and len(value) <= 256
        and ".." not in value
        and all(character.isalnum() or character in "/._-" for character in value)
    )


def _digest(key: bytes, domain: str, value: str) -> str:
    if len(key) < 32:
        raise AuthFailure("configuration_invalid")
    # Values are independent 256-bit random bearer tokens, not low-entropy passwords;
    # keyed HMAC-SHA256 is the intentional lookup-key derivation required by the design.

    # codeql[py/weak-sensitive-data-hashing]
    return hmac.digest(key, f"records:{domain}:{value}".encode(), "sha256").hex()


def _cookie(name: str, value: str, *, max_age: int, http_only: bool = True) -> str:
    attributes = [f"{name}={value}", "Path=/", f"Max-Age={max_age}", "Secure", "SameSite=Lax"]
    if http_only:
        attributes.append("HttpOnly")
    return "; ".join(attributes)


def _clear_cookie(name: str, *, http_only: bool = True) -> str:
    return _cookie(name, "", max_age=0, http_only=http_only)


def _utc(value: datetime) -> datetime:
    if value.tzinfo is None or value.utcoffset() is None:
        raise ValueError("timestamp must be timezone-aware")
    return value.astimezone(UTC)
