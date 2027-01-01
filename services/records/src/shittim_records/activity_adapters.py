"""Discord REST verification and conditional, short-lived Activity state."""

from __future__ import annotations

import math
import secrets
import time
from typing import TYPE_CHECKING, Annotated, Any

import httpx2
from botocore.exceptions import ClientError
from pydantic import BaseModel, ConfigDict, Field, TypeAdapter

from shittim_records.activity import (
    LEASE_MS,
    Exchange,
    Failure,
    Room,
    Strict,
    participant,
)
from shittim_records.auth import RecordsOAuthConfig
from shittim_records.auth_adapters import DISCORD_API_ROOT, DISCORD_TOKEN_URL

if TYPE_CHECKING:
    from mypy_boto3_dynamodb.client import DynamoDBClient

Snowflake = Annotated[str, Field(pattern=r"^[0-9]{17,20}$")]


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
        self, http: httpx2.Client, oauth: RecordsOAuthConfig, secret: str, bot_token: str
    ) -> None:
        self.http = http
        self.oauth = oauth
        self.secret = secret
        self._bot_token = bot_token
        self._flags_until = 0.0
        self._embedded = False

    def enabled(self) -> bool:
        # The guild command may be installed before the operator enables Activities.
        if time.monotonic() >= self._flags_until:
            app = self._get("/applications/@me")
            if app.get("id") != self.oauth.client_id:
                raise Failure(503)
            flags = int(app.get("flags_new", app.get("flags", 0)))
            self._embedded = bool(flags & (1 << 17))
            self._flags_until = time.monotonic() + 30
        return self._embedded

    def exchange(self, request: Exchange) -> str:
        from authlib.integrations.httpx_client import OAuth2ClientAuth
        from authlib.oauth2.client import OAuth2Client

        # Embedded OAuth has no web redirect. Never return a refresh token or broader scope.
        client = OAuth2Client(session=self.http, client_id=self.oauth.client_id)
        client.register_compliance_hook("access_token_response", self._success)
        payload = client.fetch_token(
            DISCORD_TOKEN_URL,
            grant_type="authorization_code",
            code=request.code,
            code_verifier=request.verifier,
            auth=OAuth2ClientAuth(self.oauth.client_id, self.secret, "client_secret_post"),
        )
        if (
            payload.get("token_type") != "Bearer"
            or payload.get("scope") != "identify"
            or not isinstance(payload.get("access_token"), str)
            or not payload["access_token"]
        ):
            raise Failure(403)
        return payload["access_token"]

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
        payload = self._success(response).json()
        if not isinstance(payload, dict):
            raise Failure(503)
        return payload

    def identify(self, access_token: str) -> str:
        auth = self._get("/oauth2/@me", bearer=access_token)
        if auth.get("application", {}).get("id") != self.oauth.client_id or auth.get("scopes") != [
            "identify"
        ]:
            raise Failure(403)
        return TypeAdapter(Snowflake).validate_python(auth["user"]["id"], strict=True)

    def in_voice(self, check: VoiceCheck) -> bool:
        if check.application != self.oauth.client_id or check.guild != self.oauth.guild_id:
            return False
        state = self._get(f"/guilds/{check.guild}/voice-states/{check.user}")
        return (
            state.get("user_id") == check.user
            and state.get("channel_id") == check.channel
            and state.get("guild_id", check.guild) == check.guild
        )

    def connected(self, instance: str, member: str) -> set[str]:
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
            or not self.in_voice(
                VoiceCheck(
                    application=app,
                    guild=self.oauth.guild_id,
                    channel=data.location.channel_id,
                    user=users[member],
                )
            )
        ):
            raise Failure(403)
        return set(users)


class DynamoRooms:
    """One strongly consistent item. A random write tag also fences delete/recreate races."""

    def __init__(self, client: DynamoDBClient, table_name: str) -> None:
        self.client = client
        self.table = table_name

    def read(self, key: str) -> tuple[str | None, Room | None]:
        item = self.client.get_item(
            TableName=self.table,
            ConsistentRead=True,
            Key={"PK": {"S": f"ACTIVITY#{key}"}, "SK": {"S": "WATCH_PARTY"}},
        ).get("Item")
        if not item:
            return None, None
        return item["etag"]["S"], Room.model_validate_json(item["room"]["S"])

    def replace(self, key: str, tag: str | None, room: Room | None) -> bool:
        address = {"PK": {"S": f"ACTIVITY#{key}"}, "SK": {"S": "WATCH_PARTY"}}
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
