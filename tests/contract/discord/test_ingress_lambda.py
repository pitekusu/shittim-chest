"""End-to-end signed request contract through the thin Lambda boundary."""

import json
from dataclasses import fields
from datetime import UTC, datetime, timedelta
from typing import cast
from unittest.mock import Mock

import pytest
from nacl.signing import SigningKey

from shittim_chest.adapters.discord_http import (
    DiscordHttpBoundary,
    DiscordRequestVerifier,
)
from shittim_chest.application import DiscordHttpOperation
from shittim_chest.application.discord import (
    DISCORD_BOT_SLOTS,
    DiscordIdentityConfig,
    DiscordRuntimeConfig,
)
from shittim_chest.application.ingress import (
    DiscordIngressApplication,
    IngressAcceptance,
    IngressOutcome,
)
from shittim_chest.application.ports import Clock
from shittim_chest.lambda_handlers.discord_ingress import DiscordIngressLambda

NOW = datetime(2026, 7, 26, 8, 0, tzinfo=UTC)
BROADCAST_MS = int(NOW.timestamp()) * 1000
JOIN_ID = f"shittim:tv:v2:join:{BROADCAST_MS}:{BROADCAST_MS + 60_123}"


class FixedClock:
    def now(self) -> datetime:
        return NOW


class FakeApplication:
    def __init__(self) -> None:
        self.operations: list[DiscordHttpOperation] = []

    async def accept(self, operation: DiscordHttpOperation) -> IngressAcceptance:
        self.operations.append(operation)
        return IngressAcceptance(IngressOutcome.PENDING, created=True)


def test_signed_command_reaches_token_free_application_and_returns_type_four() -> None:
    signing_key = SigningKey.generate()
    application = FakeApplication()
    handler = DiscordIngressLambda(
        boundary=DiscordHttpBoundary(DiscordRequestVerifier(signing_key.verify_key.encode().hex())),
        application=lambda: cast(DiscordIngressApplication, application),
        clock=cast(Clock, FixedClock()),
    )
    event = _signed_event(signing_key)

    response = handler.handle(event)

    assert response["statusCode"] == 200
    body = json.loads(str(response["body"]))
    assert body["type"] == 4
    assert body["data"]["flags"] == 64
    assert body["data"]["allowed_mentions"] == {"parse": []}
    assert body["data"]["content"] == (
        "議論依頼を受け付けました。処理開始までお待ちください。\nチャンネルへ進行状況を表示します。"
    )
    assert len(application.operations) == 1
    operation = application.operations[0]
    assert operation.question == "question"
    assert "token" not in {item.name for item in fields(operation)}


def test_invalid_signature_returns_401_without_constructing_application() -> None:
    signing_key = SigningKey.generate()
    constructions = 0

    def load() -> DiscordIngressApplication:
        nonlocal constructions
        constructions += 1
        raise AssertionError("unauthenticated requests must not reach application adapters")

    handler = DiscordIngressLambda(
        boundary=DiscordHttpBoundary(DiscordRequestVerifier(signing_key.verify_key.encode().hex())),
        application=load,
        clock=cast(Clock, FixedClock()),
    )
    event = _signed_event(signing_key)
    event["headers"] = {
        "x-signature-ed25519": "00" * 64,
        "x-signature-timestamp": str(int(NOW.timestamp())),
    }

    response = handler.handle(event)

    assert response["statusCode"] == 401
    assert constructions == 0


def _activity_handler(key: SigningKey) -> DiscordIngressLambda:
    config = DiscordRuntimeConfig(
        guild_id="101",
        allowed_channel_ids=frozenset({"102"}),
        farewell_channel_id="102",
        identities=tuple(
            DiscordIdentityConfig(slot=slot, application_id=str(number))
            for number, slot in enumerate(DISCORD_BOT_SLOTS, start=201)
        ),
        schema_version="2",
    )
    # Any repository access must fail. Launch only uses the preloaded configuration.
    application = DiscordIngressApplication(
        runtime_config=config, ingress=Mock(spec_set=[]), debates=Mock(spec_set=[])
    )
    return DiscordIngressLambda(
        boundary=DiscordHttpBoundary(DiscordRequestVerifier(key.verify_key.encode().hex())),
        application=lambda: application,
        clock=cast(Clock, FixedClock()),
    )


@pytest.mark.parametrize(
    ("command_type", "name", "channel_type"),
    [
        (1, "tv", 0),
        (1, "tv", 2),
        (4, "Launch", 0),
        (4, "Launch", 2),
        (4, "launch", 0),
        (4, "launch", 2),
    ],
)
def test_signed_activity_launch_has_no_durable_or_remote_acceptance(
    command_type: int, name: str, channel_type: int
) -> None:
    key = SigningKey.generate()
    channel_id = "102" if channel_type == 0 else "106"
    event = _signed_event(
        key,
        data={"type": command_type, "name": name},
        channel_id=channel_id,
        channel={"id": channel_id, "type": channel_type},
    )
    response = _activity_handler(key).handle(event)
    assert response["statusCode"] == 200
    assert json.loads(str(response["body"])) == {"type": 12}


def _tv_invitation(custom_id: str = JOIN_ID) -> dict[str, object]:
    button = {"type": 2, "style": 1, "custom_id": custom_id, "label": "参加"}
    return {
        "type": 3,
        "data": {"component_type": 2, "custom_id": custom_id},
        "message": {
            "id": "333",
            "type": 0,
            "channel_id": "102",
            "author": {"id": "201", "bot": True},
            "components": [{"type": 1, "components": [button]}],
        },
    }


def _private_denial(response: dict[str, object]) -> str:
    assert response["statusCode"] == 200
    body = json.loads(str(response["body"]))
    assert body["type"] == 4 and body["data"]["flags"] == 64
    assert body["data"]["allowed_mentions"] == {"parse": []}
    assert "components" not in body["data"]
    return str(body["data"]["content"])


@pytest.mark.parametrize(
    ("elapsed_ms", "denial"),
    [
        (-180_001, "3分前"),
        (-180_000, None),
        (0, None),
        (60_122, None),
        (60_123, "終了"),
        (60_124, "終了"),
    ],
)
def test_tv_join_uses_server_time_and_exact_broadcast_end(
    elapsed_ms: int, denial: str | None
) -> None:
    key = SigningKey.generate()
    event = _signed_event(key, **_tv_invitation())
    response = _activity_handler(key).handle(
        event, received_at=NOW + timedelta(milliseconds=elapsed_ms)
    )
    if denial is None:
        assert json.loads(str(response["body"])) == {"type": 12}
    else:
        guide = _private_denial(response)
        assert denial in guide
        if elapsed_ms >= 60_123:
            assert "/tv" in guide


def test_tv_join_accepts_only_minute_aligned_bounded_broadcasts_and_retires_old_buttons() -> None:
    key = SigningKey.generate()
    handler = _activity_handler(key)
    start = BROADCAST_MS
    for duration in (1, 1_200_000):
        click = _tv_invitation(f"shittim:tv:v2:join:{start}:{start + duration}")
        cast(dict[str, object], click["message"]).update(application_id="201", guild_id="101")
        response = handler.handle(_signed_event(key, **click))
        assert json.loads(str(response["body"])) == {"type": 12}
    for invalid in (
        f"{start + 1}:{start + 60_000}",
        f"{start}:{start - 1}",
        f"{start}:{start}",
        f"{start}:{start + 1_200_001}",
        f"0{start}:{start + 1}",
        f"{start}:{start + 1}:extra",
        f"{start}:{start + 1}\n",
        f"{start}:{start + 1}".replace("0", "\N{FULLWIDTH DIGIT ZERO}"),
    ):
        click = _tv_invitation(f"shittim:tv:v2:join:{invalid}")
        _private_denial(handler.handle(_signed_event(key, **click)))
    old = _tv_invitation("shittim:tv:v1:join")
    cast(dict[str, object], old["message"]).update(type=20, webhook_id="201")
    guide = _private_denial(handler.handle(_signed_event(key, **old)))
    assert "終了" in guide and "/tv" in guide


def test_tv_join_requires_signed_button_on_our_ordinary_bot_post_in_allowed_chat() -> None:
    key = SigningKey.generate()
    handler = _activity_handler(key)
    click = _tv_invitation()
    message = cast(dict[str, object], click["message"])
    button = {"type": 2, "style": 1, "custom_id": JOIN_ID, "label": "参加"}
    for denied in (
        {"application_id": "202", "message": {**message, "author": {"id": "202", "bot": True}}},
        {"guild_id": "201"},
        {
            "channel_id": "109",
            "channel": {"id": "109", "type": 0},
            "message": {**message, "channel_id": "109"},
        },
        {"channel": {"id": "102", "type": 2}},
        {"context": 1},
        {"member": None},
        {"message": None},
        {"data": {"component_type": 3, "custom_id": JOIN_ID}},
        *(
            {"message": {**message, **changes}}
            for changes in (
                {"author": {"id": "202", "bot": True}, "application_id": "201"},
                {"author": {"id": "201", "bot": False}},
                {"application_id": "202"},
                {"webhook_id": "201"},
                {"type": 20},
                {"type": False},
                {"flags": 64},
                {"flags": 16384},
                {"flags": 32768},
                {"guild_id": "201"},
                {"channel_id": "103"},
                {"interaction_metadata": {"type": 2}},
                {"interaction": {"type": 2}},
                {"components": []},
                {"components": [{"type": 1, "components": [button, button]}]},
            )
        ),
        *(
            {
                "message": {
                    **message,
                    "components": [{"type": 1, "components": [{**button, **changes}]}],
                }
            }
            for changes in (
                {"disabled": True},
                {"label": "別のボタン"},
                {"custom_id": "shittim:tv:v1:join"},
                {"type": 3},
                {"style": 2},
                {"style": True},
                {"url": "https://example.invalid/"},
            )
        ),
    ):
        _private_denial(handler.handle(_signed_event(key, **{**click, **denied})))
    modified = _signed_event(key, **click)
    modified["body"] = str(modified["body"]).replace('"id":"333"', '"id":"334"')
    assert handler.handle(modified)["statusCode"] == 401


@pytest.mark.parametrize("command", [{"type": 1, "name": "tv"}, {"type": 4, "name": "Launch"}])
def test_signed_activity_denies_other_origins_with_private_guidance(
    command: dict[str, object],
) -> None:
    key = SigningKey.generate()
    handler = _activity_handler(key)
    for denied in (
        {"application_id": "202"},
        {"guild_id": "201"},
        {"guild_id": "201", "channel": {"id": "102", "type": 2}},
        {"channel_id": "106", "channel": {"id": "106", "type": 0}},
        {"channel": None},
        *({"channel": {"id": "102", "type": kind}} for kind in (1, 5, 10, 11, 12, 13, 15)),
        {
            "context": 1,
            "guild_id": None,
            "member": None,
            "user": {"id": "105"},
            "channel": {"id": "102", "type": 1},
        },
    ):
        response = handler.handle(_signed_event(key, data=command, **denied))
        assert response["statusCode"] == 200
        guide = json.loads(str(response["body"]))
        assert guide["type"] == 4 and guide["data"]["flags"] == 64
        assert guide["data"]["allowed_mentions"] == {"parse": []}
        assert "ボイスチャンネル" in guide["data"]["content"]
        assert "メインチャット" in guide["data"]["content"] and "/tv" in guide["data"]["content"]


def test_activity_rejects_invalid_signed_input_and_tampering_before_launch() -> None:
    key = SigningKey.generate()
    handler = _activity_handler(key)
    command = {"type": 1, "name": "tv"}
    for invalid in (
        {"data": {**command, "options": [{"name": "channel"}]}},
        {"data": {"type": 4, "name": "tv"}},
        {"data": {"type": 1, "name": "Launch"}},
        {"context": 1},
        {"member": None},
        {"channel": {"id": "106", "type": 2}},
        {"channel": {"id": "102", "type": False}},
    ):
        event = _signed_event(key, **{"data": command, **invalid})
        assert handler.handle(event)["statusCode"] == 400
    event = _signed_event(key, data=command, guild_id="201")
    event["body"] = str(event["body"]).replace('"guild_id":"201"', '"guild_id":"101"')
    assert handler.handle(event)["statusCode"] == 401
    assert handler.handle(_signed_event(SigningKey.generate(), data=command))["statusCode"] == 401


def _signed_event(signing_key: SigningKey, **overrides: object) -> dict[str, object]:
    payload: dict[str, object] = {
        "version": 1,
        "type": 2,
        "id": "301",
        "application_id": "201",
        "guild_id": "101",
        "channel_id": "102",
        "channel": {"id": "102", "type": 0},
        "member": {
            "user": {"id": "105", "username": "requester", "global_name": None},
            "nick": None,
            "permissions": "0",
        },
        "data": {
            "type": 1,
            "name": "shittim",
            "options": [{"name": "question", "type": 3, "value": "question"}],
        },
    }
    payload.update(overrides)
    body = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    timestamp = str(int(NOW.timestamp()))
    signature = signing_key.sign(timestamp.encode("ascii") + body.encode("utf-8")).signature
    return {
        "version": "2.0",
        "headers": {
            "x-signature-ed25519": signature.hex(),
            "x-signature-timestamp": timestamp,
        },
        "requestContext": {"http": {"method": "POST"}},
        "body": body,
        "isBase64Encoded": False,
    }
