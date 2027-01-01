"""Discord REST verification and conditional, short-lived Activity state."""

from __future__ import annotations

import logging
import math
import re
import secrets
import time
from typing import TYPE_CHECKING, Annotated, Any

import httpx2
from botocore.exceptions import ClientError
from pydantic import AliasPath, BaseModel, ConfigDict, Field, TypeAdapter, ValidationError

from shittim_records.activity import (
    LEASE_MS,
    Failure,
    Join,
    Presence,
    Room,
    Strict,
    participant,
)
from shittim_records.auth import RecordsOAuthConfig
from shittim_records.auth_adapters import DISCORD_API_ROOT, DISCORD_TOKEN_URL

if TYPE_CHECKING:
    from mypy_boto3_dynamodb.client import DynamoDBClient

Snowflake = Annotated[str, Field(pattern=r"^[0-9]{17,20}$")]
_SNOWFLAKE = TypeAdapter(Snowflake)
_GUILD_TEXT = 0
_GUILD_VOICE = 2
# Versions without voice binding must never supply a host or token to this room.
_ROOM_SORT_KEY = "WATCH_PARTY#2"
_LOGGER = logging.getLogger(__name__)
_OAUTH_ERRORS = frozenset(
    {
        "invalid_grant",
        "invalid_client",
        "invalid_request",
        "unauthorized_client",
        "unsupported_grant_type",
        "invalid_scope",
        "access_denied",
    }
)


class Authorization(BaseModel):
    model_config = ConfigDict(strict=True, hide_input_in_errors=True)
    application_id: Snowflake = Field(validation_alias=AliasPath("application", "id"))
    user_id: Snowflake = Field(validation_alias=AliasPath("user", "id"))
    scopes: list[str]


class VoiceCheck(Strict):
    application: Snowflake
    guild: Snowflake
    channel: Snowflake
    user: Snowflake


class Location(BaseModel):
    model_config = ConfigDict(strict=True)
    kind: str
    guild_id: Snowflake | None = None
    channel_id: Snowflake


class InstanceData(BaseModel):
    model_config = ConfigDict(strict=True)
    application_id: Snowflake
    instance_id: str
    location: Location
    users: list[Snowflake]


class RateLimit(Failure):
    def __init__(self, response: httpx2.Response) -> None:
        super().__init__(429)
        # Forward only a sanitized duration, never the upstream response or bucket.
        try:
            delay = float(response.headers.get("Retry-After", "5"))
            self.seconds = max(1, math.ceil(delay))
        except ValueError, OverflowError:
            self.seconds = 5


class DiscordAPI:
    def __init__(
        self,
        http: httpx2.Client,
        oauth: RecordsOAuthConfig,
        bot_token: str,
        *,
        text_channels: frozenset[str],
    ) -> None:
        self.http = http
        self.oauth = oauth
        self._bot_token = bot_token
        self._text_channels = text_channels
        self._channel_types: dict[str, tuple[int, float]] = {}
        self._flags_until = 0.0
        self._embedded = False

    def enabled(self) -> bool:
        # Recheck the Portal switch even when Discord still lists an existing instance.
        if time.monotonic() >= self._flags_until:
            app = self._get("/applications/@me")
            if app.get("id") != self.oauth.client_id:
                raise Failure(503)
            flags = int(app.get("flags_new", app.get("flags", 0)))
            self._embedded = bool(flags & (1 << 17))
            self._flags_until = time.monotonic() + 30
        return self._embedded

    def identify(self, request: Join) -> str:
        from authlib.integrations.httpx_client import OAuth2ClientAuth
        from authlib.oauth2.client import OAuth2Client

        # Exchange the S256 code locally. Neither Discord token leaves this request.
        client = OAuth2Client(session=self.http, client_id=self.oauth.client_id)
        client.register_compliance_hook("access_token_response", self._token_response)
        payload = client.fetch_token(
            DISCORD_TOKEN_URL,
            grant_type="authorization_code",
            code=request.code,
            code_verifier=request.verifier,
            auth=OAuth2ClientAuth(self.oauth.client_id, None, "none"),
        )
        token_type = payload.get("token_type")
        token = payload.get("access_token")
        if (
            not isinstance(token_type, str)
            or token_type.lower() != "bearer"
            or not isinstance(token, str)
            or len(token) > 512
            or not re.fullmatch(r"[A-Za-z0-9._~+/-]+=*", token)
        ):
            _LOGGER.warning("activity_oauth_denied cause=invalid_response")
            raise Failure(403, reason="auth")
        # Verify the exact bearer with Discord. Its effective permissions are a set,
        # and the token response's optional scope string need not equal "identify".
        # Only this authorization lookup uses the bearer, even with additional scopes.
        try:
            auth = Authorization.model_validate(self._get("/oauth2/@me", bearer=token))
        except ValidationError:
            _LOGGER.warning("activity_oauth_denied cause=invalid_authorization")
            raise Failure(403, reason="auth") from None
        if auth.application_id != self.oauth.client_id:
            _LOGGER.warning("activity_oauth_denied cause=application_mismatch")
            raise Failure(403, reason="auth")
        if "identify" not in auth.scopes:
            _LOGGER.warning("activity_oauth_denied cause=identify_missing")
            raise Failure(403, reason="auth")
        return auth.user_id

    @classmethod
    def _token_response(cls, response: httpx2.Response) -> httpx2.Response:
        if 400 <= response.status_code < 500 and response.status_code != 429:
            try:
                body = response.json()
            except ValueError:
                body = None
            error = body.get("error") if isinstance(body, dict) else None
            # Provider diagnostics can contain request values. Log fixed categories only.
            cause = (
                error if isinstance(error, str) and error in _OAUTH_ERRORS else "provider_rejected"
            )
            _LOGGER.warning("activity_oauth_denied cause=%s status=%d", cause, response.status_code)
            raise Failure(403, reason="auth")
        return cls._success(response)

    @staticmethod
    def _success(response: httpx2.Response) -> httpx2.Response:
        if response.status_code == 429:
            raise RateLimit(response)
        if 400 <= response.status_code < 500:
            raise Failure(403)
        if response.status_code != 200:
            raise Failure(503)
        return response

    def _get(self, path: str, *, bearer: str | None = None) -> dict[str, Any]:
        authorization = f"Bearer {bearer}" if bearer else f"Bot {self._bot_token}"
        response = self.http.get(
            DISCORD_API_ROOT + path,
            headers={"Authorization": authorization},
        )
        if response.status_code in (401, 403) and not bearer:
            # A Bot permission failure is different from a missing voice state (404).
            raise Failure(503)
        if response.status_code == 404 and "/voice-states/" in path:
            raise Failure(403, reason="voice")
        if bearer and response.status_code in (400, 401, 403):
            _LOGGER.warning("activity_oauth_denied cause=authorization_rejected")
            raise Failure(403, reason="auth")
        payload = self._success(response).json()
        if not isinstance(payload, dict):
            raise Failure(503)
        return payload

    def _channel_type(self, channel: str) -> int:
        # Share only channel metadata across requests, never a user's voice state.
        cached = self._channel_types.get(channel)
        if cached and time.monotonic() < cached[1]:
            return cached[0]
        data = self._get(f"/channels/{channel}")
        kind = data.get("type")
        if (
            data.get("id") != channel
            or data.get("guild_id") != self.oauth.guild_id
            or type(kind) is not int
        ):
            raise Failure(403)
        self._channel_types[channel] = (kind, time.monotonic() + 60)
        return kind

    def voice_channel(self, check: VoiceCheck) -> str | None:
        if check.application != self.oauth.client_id or check.guild != self.oauth.guild_id:
            return None
        state = self._get(f"/guilds/{check.guild}/voice-states/{check.user}")
        if (
            state.get("user_id") != check.user
            or state.get("guild_id", check.guild) != check.guild
            or not state.get("channel_id")
        ):
            return None
        voice = _SNOWFLAKE.validate_python(state["channel_id"], strict=True)
        # Discord can host the Activity in the text channel where /tv was sent.
        # A different VC, thread, DM or unlisted text channel cannot substitute for it.
        if check.channel != voice and (
            check.channel not in self._text_channels
            or self._channel_type(check.channel) != _GUILD_TEXT
        ):
            return None
        return voice if self._channel_type(voice) == _GUILD_VOICE else None

    def connected(self, instance: str, member: str) -> Presence:
        if not self.enabled():
            raise Failure(403)
        app = self.oauth.client_id
        data = InstanceData.model_validate(
            self._get(f"/applications/{app}/activity-instances/{instance}")
        )
        users = {participant(instance, user): user for user in data.users}
        if (
            data.application_id != app
            or data.instance_id != instance
            or data.location.kind != "gc"
            or data.location.guild_id != self.oauth.guild_id
            or member not in users
        ):
            raise Failure(403)
        voice = self.voice_channel(
            VoiceCheck(
                application=app,
                guild=self.oauth.guild_id,
                channel=data.location.channel_id,
                user=users[member],
            )
        )
        if voice is None:
            raise Failure(403, reason="voice")
        return Presence.in_voice(instance, voice, frozenset(users))


class DynamoRooms:
    """One strongly consistent item. A random write tag also fences delete/recreate races."""

    def __init__(self, client: DynamoDBClient, table_name: str) -> None:
        self.client = client
        self.table = table_name

    def read(self, key: str) -> tuple[str | None, Room | None]:
        item = self.client.get_item(
            TableName=self.table,
            ConsistentRead=True,
            Key={"PK": {"S": f"ACTIVITY#{key}"}, "SK": {"S": _ROOM_SORT_KEY}},
        ).get("Item")
        if not item:
            return None, None
        return item["etag"]["S"], Room.model_validate_json(item["room"]["S"])

    def replace(self, key: str, tag: str | None, room: Room | None) -> bool:
        address = {"PK": {"S": f"ACTIVITY#{key}"}, "SK": {"S": _ROOM_SORT_KEY}}
        try:
            if room is None:
                if not tag:
                    raise ValueError("missing tag")
                self.client.delete_item(
                    TableName=self.table,
                    Key=address,
                    ConditionExpression="etag = :tag",
                    ExpressionAttributeValues={":tag": {"S": tag}},
                )
            else:
                expires = (
                    max(min(v.checked + LEASE_MS, v.deadline) for v in room.viewers) + 999
                ) // 1000
                item = {
                    **address,
                    "etag": {"S": secrets.token_hex(16)},
                    "room": {"S": room.model_dump_json()},
                    "expiresAt": {"N": str(expires)},
                }
                if tag:
                    self.client.put_item(
                        TableName=self.table,
                        Item=item,
                        ConditionExpression="etag = :tag",
                        ExpressionAttributeValues={":tag": {"S": tag}},
                    )
                else:
                    self.client.put_item(
                        TableName=self.table,
                        Item=item,
                        ConditionExpression="attribute_not_exists(PK)",
                    )
        except ClientError as error:
            if error.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
                return False
            raise
        return True
