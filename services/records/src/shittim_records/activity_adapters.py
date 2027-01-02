"""Discord REST verification and conditional, short-lived Activity state."""

from __future__ import annotations

import hashlib
import logging
import math
import re
import time
from contextlib import closing
from typing import TYPE_CHECKING, Annotated, Any

import httpx2
from botocore.exceptions import ClientError
from pydantic import AliasPath, BaseModel, ConfigDict, Field, ValidationError

from shittim_records.activity import Failure, Join, Lease, Slice, participant
from shittim_records.auth import RecordsOAuthConfig
from shittim_records.auth_adapters import DISCORD_API_ROOT, DISCORD_TOKEN_URL

if TYPE_CHECKING:
    from mypy_boto3_dynamodb.client import DynamoDBClient
    from mypy_boto3_s3.client import S3Client

Snowflake = Annotated[str, Field(pattern=r"^[0-9]{17,20}$")]
_GUILD_TEXT = 0
_GUILD_VOICE = 2
# Keep retired room data and credentials isolated until their TTL elapses.
_SESSION_SORT_KEY = "BROADCAST#1"
_LOGGER = logging.getLogger(__name__)


def read_media(s3: S3Client, bucket: str, part: Slice) -> bytes:
    # Both endpoints are determined by the validated catalogue. Don't proxy a
    # client-supplied key or Range, even when the caller has a valid session.
    last = part.offset + part.length - 1
    result = s3.get_object(Bucket=bucket, Key=part.object_key, Range=f"bytes={part.offset}-{last}")
    with closing(result["Body"]) as body:
        data = body.read(part.length + 1)
    if not data or len(data) != result["ContentLength"] or len(data) > part.length:
        raise Failure(503)
    if part.total is None:
        checksum = hashlib.sha256(data).hexdigest()
        if not data.startswith(b"WEBVTT") or part.object_key != f"activity-media/{checksum}.vtt":
            raise Failure(503)
    elif (
        len(data) != part.length
        or result["ContentRange"] != f"bytes {part.offset}-{last}/{part.total}"
        or data[4:8] != (b"ftyp" if part.offset == 0 else b"moof")
    ):
        raise Failure(503)
    return data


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

    def require_connected(self, instance: str, member: str) -> None:
        if not self.enabled():
            raise Failure(403)
        app = self.oauth.client_id
        data = InstanceData.model_validate(
            self._get(f"/applications/{app}/activity-instances/{instance}")
        )
        user = next((u for u in data.users if participant(instance, u) == member), None)
        if (
            data.application_id != app
            or data.instance_id != instance
            or data.location.kind != "gc"
            or data.location.guild_id != self.oauth.guild_id
            or user is None
        ):
            raise Failure(403)
        channel = data.location.channel_id
        kind = self._channel_type(channel)
        # Text launches only need verified participation in an allowed guild channel.
        # Do not inspect whether the viewer is in a call or ask them to switch calls.
        if kind == _GUILD_TEXT and channel in self._text_channels:
            return
        if kind != _GUILD_VOICE:
            raise Failure(403)
        guild = self.oauth.guild_id
        state = self._get(f"/guilds/{guild}/voice-states/{user}")
        if (
            state.get("user_id") != user
            or state.get("guild_id", guild) != guild
            or state.get("channel_id") != channel
        ):
            raise Failure(403, reason="voice")


class DynamoSessions:
    """One TTL-bound item per credential, no playback state or viewing history."""

    def __init__(self, client: DynamoDBClient, table_name: str) -> None:
        self.client = client
        self.table = table_name

    @staticmethod
    def _address(key: str) -> dict[str, dict[str, str]]:
        return {"PK": {"S": f"ACTIVITY#{key}"}, "SK": {"S": _SESSION_SORT_KEY}}

    def read(self, key: str) -> Lease | None:
        item = self.client.get_item(
            TableName=self.table,
            ConsistentRead=True,
            Key=self._address(key),
        ).get("Item")
        return Lease.model_validate_json(item["lease"]["S"]) if item else None

    def save(self, key: str, lease: Lease, *, previous: Lease | None = None) -> bool:
        item = {
            **self._address(key),
            "lease": {"S": lease.model_dump_json()},
            "expiresAt": {"N": str((lease.expires + 999) // 1000)},
        }
        try:
            if previous is None:
                self.client.put_item(
                    TableName=self.table,
                    Item=item,
                    ConditionExpression="attribute_not_exists(PK)",
                )
            else:
                self.client.put_item(
                    TableName=self.table,
                    Item=item,
                    ConditionExpression="#lease = :previous",
                    ExpressionAttributeNames={"#lease": "lease"},
                    ExpressionAttributeValues={":previous": {"S": previous.model_dump_json()}},
                )
        except ClientError as error:
            if error.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
                return False
            raise
        return True

    def delete(self, key: str) -> None:
        # A new login always has a new random key, even on the same device.
        self.client.delete_item(TableName=self.table, Key=self._address(key))
