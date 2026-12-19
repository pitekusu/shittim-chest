"""OAuth, DynamoDB, SSM, and avatar adapter contracts."""

from __future__ import annotations

import json
import traceback
from dataclasses import replace
from typing import Any, cast
from urllib.parse import parse_qs, urlsplit

import httpx2
import pytest
from botocore.exceptions import ClientError
from shittim_chest.adapters.dynamodb.codec import marshal_item, unmarshal_item

from shittim_records.archive import derive_requester_key
from shittim_records.auth import (
    AuthConfiguration,
    AuthFailure,
    DiscordTokens,
    RecordsOAuthConfig,
    SessionRecord,
)
from shittim_records.auth_adapters import (
    MAX_AVATAR_BYTES,
    AuthConfigurationRepository,
    DiscordOAuthClient,
    DynamoAuthStore,
    S3AvatarStore,
)

CLIENT_ID = "1" * 18
GUILD_ID = "2" * 18
USER_ID = "3" * 18


class FakeSsm:
    def __init__(self, response: dict[str, Any]) -> None:
        self.response = response
        self.calls: list[dict[str, Any]] = []

    def get_parameters(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(kwargs)
        return self.response


def _client_error(code: str, message: str) -> ClientError:
    return ClientError(
        {"Error": {"Code": code, "Message": message}},
        "GetParameters",
    )


class FakeDynamo:
    def __init__(self, item: dict[str, Any] | None = None) -> None:
        self.item = item
        self.updated = 0
        self.writes: list[dict[str, Any]] = []

    def transact_write_items(self, **kwargs: Any) -> None:
        self.writes = [entry["Put"]["Item"] for entry in kwargs["TransactItems"]]

    def get_item(self, **kwargs: Any) -> dict[str, Any]:
        assert kwargs["ConsistentRead"] is True
        return {} if self.item is None else {"Item": self.item}

    def update_item(self, **kwargs: Any) -> dict[str, Any]:
        assert "attribute_not_exists(claimed_at)" in kwargs["ConditionExpression"]
        self.updated += 1
        return {}


class FakeS3:
    def __init__(self) -> None:
        self.puts: list[dict[str, Any]] = []
        self.presigns: list[dict[str, Any]] = []

    def put_object(self, **kwargs: Any) -> dict[str, Any]:
        self.puts.append(kwargs)
        return {}

    def generate_presigned_url(self, operation: str, **kwargs: Any) -> str:
        self.presigns.append({"operation": operation, **kwargs})
        return "https://media.example.invalid/signed"


def oauth_config() -> RecordsOAuthConfig:
    return RecordsOAuthConfig(
        schema_version=1,
        client_id=CLIENT_ID,
        guild_id=GUILD_ID,
        allowed_origin="https://records.example.invalid",
        oauth_callback_url="https://records.example.invalid/api/v1/auth/discord/callback",
    )


def test_configuration_repository_loads_exact_five_parameters_once() -> None:
    names = ("identity", "oauth", "secret", "session", "admin")
    response = {
        "Parameters": [
            {"Name": "identity", "Value": "i" * 32},
            {"Name": "oauth", "Value": oauth_config().model_dump_json()},
            {"Name": "secret", "Value": "client-secret"},
            {"Name": "session", "Value": "s" * 32},
            {"Name": "admin", "Value": USER_ID},
        ]
    }
    client = FakeSsm(response)
    repository = AuthConfigurationRepository(
        cast(Any, client),
        identity_parameter_name=names[0],
        oauth_parameter_name=names[1],
        client_secret_parameter_name=names[2],
        session_key_parameter_name=names[3],
        admin_user_id_parameter_name=names[4],
    )

    first = repository.load()
    second = repository.load()

    assert first is second
    assert first.oauth == oauth_config()
    assert first.admin_requester_key == derive_requester_key(b"i" * 32, USER_ID)
    assert client.calls == [{"Names": list(names), "WithDecryption": True}]


def test_configuration_repository_rejects_missing_or_extra_oauth_fields() -> None:
    invalid = json.dumps({**oauth_config().model_dump(), "unexpected": True})
    client = FakeSsm(
        {
            "Parameters": [
                {"Name": "identity", "Value": "i" * 32},
                {"Name": "oauth", "Value": invalid},
                {"Name": "secret", "Value": "client-secret"},
                {"Name": "session", "Value": "s" * 32},
                {"Name": "admin", "Value": USER_ID},
            ]
        }
    )
    repository = AuthConfigurationRepository(
        cast(Any, client),
        identity_parameter_name="identity",
        oauth_parameter_name="oauth",
        client_secret_parameter_name="secret",  # noqa: S106 - parameter name, not a value.
        session_key_parameter_name="session",
        admin_user_id_parameter_name="admin",
    )

    with pytest.raises(AuthFailure) as caught:
        repository.load()
    assert caught.value.code == "configuration_invalid"


def test_configuration_repository_hides_provider_and_validation_inputs() -> None:
    private_user_id = "123456789" + "01234567"

    class InvalidSsm(FakeSsm):
        def get_parameters(self, **_kwargs: Any) -> dict[str, Any]:
            return {
                "Parameters": [
                    {"Name": "identity", "Value": "i" * 32},
                    {"Name": "oauth", "Value": json.dumps({"client_id": private_user_id})},
                    {"Name": "secret", "Value": "client-secret"},
                    {"Name": "session", "Value": "s" * 32},
                    {"Name": "admin", "Value": private_user_id},
                ]
            }

    repository = AuthConfigurationRepository(
        cast(Any, InvalidSsm({})),
        identity_parameter_name="identity",
        oauth_parameter_name="oauth",
        client_secret_parameter_name="secret",  # noqa: S106 - parameter name only.
        session_key_parameter_name="session",
        admin_user_id_parameter_name="admin",
    )

    with pytest.raises(AuthFailure) as caught:
        repository.load()

    assert caught.value.__cause__ is None
    assert private_user_id not in repr(caught.value)

    class FailingSsm(FakeSsm):
        def get_parameters(self, **_kwargs: Any) -> dict[str, Any]:
            raise _client_error("AccessDeniedException", private_user_id)

    provider_repository = AuthConfigurationRepository(
        cast(Any, FailingSsm({})),
        identity_parameter_name="identity",
        oauth_parameter_name="oauth",
        client_secret_parameter_name="secret",  # noqa: S106 - parameter name only.
        session_key_parameter_name="session",
        admin_user_id_parameter_name="admin",
    )

    with pytest.raises(AuthFailure) as provider_caught:
        provider_repository.load()

    assert provider_caught.value.__cause__ is None
    assert private_user_id not in repr(provider_caught.value)


def test_oauth_state_claim_uses_strong_read_and_conditional_update() -> None:
    item = marshal_item(
        {
            "PK": "OAUTH#opaque",
            "SK": "STATE",
            "schema_version": 1,
            "record_type": "oauth_state",
            "nonce_hash": "nonce-hash",
            "return_to": "/",
            "expiresAt": 200,
        }
    )
    client = FakeDynamo(item)

    state = DynamoAuthStore(cast(Any, client), "sessions").claim_oauth_state(
        state_hash="opaque",
        nonce_hash="nonce-hash",
        now_epoch=100,
        claimed_at="2026-08-17T00:00:00+00:00",
    )

    assert state.return_to == "/"
    assert client.updated == 1


def test_discord_oauth_uses_form_token_exchange_and_guild_member_endpoint() -> None:
    requests: list[httpx2.Request] = []

    def handler(request: httpx2.Request) -> httpx2.Response:
        requests.append(request)
        if request.url.path == "/api/v10/oauth2/token":
            assert request.headers["content-type"].startswith("application/x-www-form-urlencoded")
            assert b"grant_type=authorization_code" in request.content
            assert parse_qs(request.content.decode()) == {
                "client_id": [CLIENT_ID],
                "client_secret": ["client-secret"],
                "grant_type": ["authorization_code"],
                "code": ["code"],
                "redirect_uri": [oauth_config().oauth_callback_url],
            }
            return httpx2.Response(
                200,
                json={"access_token": "access-token", "token_type": "Bearer"},
            )
        if request.url.path == "/api/v10/users/@me":
            return httpx2.Response(
                200,
                json={
                    "id": USER_ID,
                    "username": "user",
                    "global_name": "Global",
                    "avatar": "a" * 32,
                },
            )
        if request.url.path.endswith(f"/guilds/{GUILD_ID}/member"):
            return httpx2.Response(200, json={"nick": "Guild", "avatar": "b" * 32})
        if request.url.host == "cdn.discordapp.com":
            return httpx2.Response(200, content=b"webp", headers={"content-type": "image/webp"})
        raise AssertionError(f"unexpected request path: {request.url}")

    transport = httpx2.Client(transport=httpx2.MockTransport(handler))
    client = DiscordOAuthClient(lambda: transport)
    configuration = AuthConfiguration(
        identity_hmac_key=b"i" * 32,
        session_hmac_key=b"s" * 32,
        admin_requester_key=derive_requester_key(b"i" * 32, USER_ID),
        oauth=oauth_config(),
        client_secret="client-secret",  # noqa: S106 - inert test credential.
    )

    tokens = client.exchange_code(code="code", configuration=configuration)
    identity = client.get_identity(tokens=tokens, guild_id=configuration.oauth.guild_id)
    avatar = client.fetch_avatar(identity=identity, guild_id=configuration.oauth.guild_id)

    assert identity.guild_nickname == "Guild"
    assert avatar == b"webp"
    assert requests[-1].url.path.startswith(f"/guilds/{GUILD_ID}/users/")


def test_discord_authorization_url_preserves_scope_callback_and_state() -> None:
    def unused_transport() -> httpx2.Client:
        pytest.fail("Authorization URL generation does not require HTTP")

    location = DiscordOAuthClient(unused_transport).authorization_url(
        configuration=oauth_config(), state="m.transaction.opaque-state"
    )

    parsed = urlsplit(location)
    assert f"{parsed.scheme}://{parsed.netloc}{parsed.path}" == (
        "https://discord.com/oauth2/authorize"
    )
    assert parse_qs(parsed.query) == {
        "client_id": [CLIENT_ID],
        "response_type": ["code"],
        "scope": ["identify guilds.members.read"],
        "redirect_uri": [oauth_config().oauth_callback_url],
        "state": ["m.transaction.opaque-state"],
    }


@pytest.mark.parametrize(
    ("status", "body", "category"),
    [
        (302, {}, "discord_token_exchange_failed"),
        (400, {"error": "invalid_grant"}, "discord_token_exchange_failed"),
        (
            200,
            {"error": "invalid_grant", "error_description": "private-provider-data"},
            "discord_token_response_invalid",
        ),
        (200, {"token_type": "Bearer"}, "discord_token_response_invalid"),
        (200, {"access_token": "inert"}, "discord_token_response_invalid"),
        (200, {"access_token": "", "token_type": "Bearer"}, "discord_token_response_invalid"),
        (200, {"access_token": 123, "token_type": "Bearer"}, "discord_token_response_invalid"),
        (200, {"access_token": "inert", "token_type": "Basic"}, "discord_token_response_invalid"),
        (200, [], "discord_token_response_invalid"),
        (200, None, "discord_token_response_invalid"),
    ],
)
def test_token_failure_is_sanitized_and_never_retried_or_redirected(
    status: int, body: object, category: str, caplog: pytest.LogCaptureFixture
) -> None:
    from tests.test_auth import configuration

    requests = []

    def handler(request: httpx2.Request) -> httpx2.Response:
        requests.append(request)
        return httpx2.Response(
            status,
            json=body,
            headers={"Location": "https://unexpected.example.invalid/credential-sink"},
        )

    with httpx2.Client(transport=httpx2.MockTransport(handler), follow_redirects=False) as http:
        client = DiscordOAuthClient(lambda: http)
        with pytest.raises(AuthFailure) as caught:
            client.exchange_code(code="inert-code", configuration=configuration())

    assert caught.value.code == category
    assert len(requests) == 1
    output = "".join(traceback.format_exception(caught.value)) + caplog.text
    assert configuration().client_secret not in output
    assert "private-provider-data" not in output


def test_token_timeout_has_no_retry_or_private_exception_context() -> None:
    from tests.test_auth import configuration

    calls = 0

    def handler(request: httpx2.Request) -> httpx2.Response:
        nonlocal calls
        calls += 1
        raise httpx2.ReadTimeout("private-provider-data", request=request)

    with (
        httpx2.Client(transport=httpx2.MockTransport(handler)) as http,
        pytest.raises(AuthFailure) as caught,
    ):
        DiscordOAuthClient(lambda: http).exchange_code(
            code="inert-code", configuration=configuration()
        )

    assert caught.value.code == "discord_token_exchange_failed"
    assert calls == 1
    assert "private-provider-data" not in "".join(traceback.format_exception(caught.value))


def test_token_exchange_does_not_reuse_a_previous_users_bearer_token() -> None:
    from tests.test_auth import configuration

    requests = []

    def handler(request: httpx2.Request) -> httpx2.Response:
        requests.append(request)
        assert "Authorization" not in request.headers
        code = parse_qs(request.content.decode())["code"][0]
        return httpx2.Response(200, json={"access_token": code, "token_type": "Bearer"})

    with httpx2.Client(transport=httpx2.MockTransport(handler)) as http:
        client = DiscordOAuthClient(lambda: http)
        for code in ("first", "second"):
            assert (
                client.exchange_code(code=code, configuration=configuration()).access_token == code
            )

    assert len(requests) == 2


def test_discord_non_member_never_returns_an_identity() -> None:
    def handler(request: httpx2.Request) -> httpx2.Response:
        if request.url.path == "/api/v10/users/@me":
            return httpx2.Response(200, json={"id": "user", "username": "name"})
        return httpx2.Response(404)

    transport = httpx2.Client(transport=httpx2.MockTransport(handler))
    client = DiscordOAuthClient(lambda: transport)
    with pytest.raises(AuthFailure) as caught:
        client.get_identity(
            tokens=DiscordTokens(access_token="token", token_type="Bearer"),  # noqa: S106
            guild_id=GUILD_ID,
        )
    assert caught.value.code == "guild_membership_required"


def test_avatar_store_limits_prefix_size_and_presign_ttl() -> None:
    client = FakeS3()
    store = S3AvatarStore(lambda: cast(Any, client), "media")

    store.put_requester_avatar(object_key="requesters/opaque/avatar.webp", body=b"webp")
    url = store.requester_avatar_url(object_key="requesters/opaque/avatar.webp")

    assert url.startswith("https://")
    assert client.puts[0]["ServerSideEncryption"] == "AES256"
    assert client.presigns[0]["ExpiresIn"] == 300
    with pytest.raises(ValueError):
        store.put_requester_avatar(object_key="participants/a.webp", body=b"webp")
    with pytest.raises(ValueError):
        store.put_requester_avatar(
            object_key="requesters/opaque/avatar.webp",
            body=b"x" * (MAX_AVATAR_BYTES + 1),
        )


def test_private_names_belong_only_to_the_browser_session() -> None:
    client = FakeDynamo()
    store = DynamoAuthStore(cast(Any, client), "sessions")
    session = SessionRecord(
        requester_key="requester",
        display_name="議事録の名前",
        avatar_asset_key=None,
        csrf_hash="csrf",
        guild_verified_at="2026-08-17T00:00:00+00:00",
        expires_at=200,
        encrypted_names="opaque-payload",
    )
    store.create_session(session_hash="opaque", session=session)
    saved, profile = client.writes
    assert unmarshal_item(profile) == {
        "PK": "PROFILE#REQUESTER",
        "SK": "requester",
        "schema_version": 1,
        "record_type": "requester_profile",
        "display_name": session.display_name,
        "avatar_asset_key": None,
        "updated_at": session.guild_verified_at,
    }
    client.item = saved
    assert store.get_session(session_hash="opaque") == session
    del saved["encrypted_names"]
    assert store.get_session(session_hash="opaque") == replace(session, encrypted_names=None)
    saved["encrypted_names"] = {"M": {}}
    with pytest.raises(AuthFailure, match="session_record_invalid"):
        store.get_session(session_hash="opaque")


def test_session_record_roundtrip_rejects_private_key_shape() -> None:
    item = marshal_item(
        {
            "PK": "SESSION#opaque",
            "SK": "META",
            "schema_version": 1,
            "record_type": "session",
            "requester_key": "requester",
            "display_name": "Requester",
            "avatar_asset_key": "private/raw/avatar.webp",
            "csrf_hash": "csrf",
            "guild_verified_at": "2026-08-17T00:00:00+00:00",
            "expiresAt": 200,
        }
    )
    client = FakeDynamo(item)

    with pytest.raises(AuthFailure) as caught:
        DynamoAuthStore(cast(Any, client), "sessions").get_session(session_hash="opaque")
    assert caught.value.code == "session_record_invalid"
    assert unmarshal_item(item)["requester_key"] == "requester"
