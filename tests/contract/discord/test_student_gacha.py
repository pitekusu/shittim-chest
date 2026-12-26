"""Signed Arona interaction authorization and Discord delivery recovery."""

from __future__ import annotations

import hashlib
import io
import json
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import cast
from unittest.mock import AsyncMock

import discord
import pytest
from nacl.signing import SigningKey
from PIL import Image, ImageChops

from shittim_chest.adapters.discord import student_gacha as delivery
from shittim_chest.adapters.discord_http import (
    STUDENT_GACHA_BUTTON_PREFIX,
    STUDENT_GACHA_MODAL_PREFIX,
    STUDENT_GACHA_ROUTE,
    STUDENT_GACHA_TICKET_BUTTON_PREFIX,
    STUDENT_GACHA_TICKET_MODAL_PREFIX,
    DiscordHttpBoundary,
    DiscordRequestVerifier,
)
from shittim_chest.application.discord import (
    DISCORD_BOT_SLOTS,
    DiscordBotSlot,
    DiscordIdentityConfig,
    DiscordRuntimeConfig,
)
from shittim_chest.application.ingress import DiscordIngressApplication
from shittim_chest.application.student_gacha_discord import (
    GachaDeliveryFailure,
    StudentGachaInteractions,
)
from shittim_chest.application.student_gacha_models import (
    GACHA_APNG_FRAME_DURATIONS,
    GACHA_LEGACY_APNG_FRAME_DURATIONS,
    GachaImageFormat,
)
from shittim_chest.application.student_gacha_state import GachaOffer
from shittim_chest.domain import ParticipantSlot
from shittim_chest.lambda_handlers.discord_ingress import DiscordIngressLambda

NOW = datetime(2026, 11, 13, tzinfo=UTC)
OFFER_ID = "a" * 32
MODERATOR = SigningKey(b"a" * 32)
ARONA = SigningKey(b"b" * 32)


@dataclass
class _Clock:
    def now(self) -> datetime:
        return NOW


def _config() -> DiscordRuntimeConfig:
    return DiscordRuntimeConfig(
        guild_id="101",
        allowed_channel_ids=frozenset({"102"}),
        farewell_channel_id="102",
        identities=tuple(
            DiscordIdentityConfig(slot=slot, application_id=str(number))
            for number, slot in enumerate(DISCORD_BOT_SLOTS, start=201)
        ),
        schema_version="2",
    )


class _Store:
    def __init__(
        self,
        *,
        performer_ticket: bool = False,
        performer: ParticipantSlot | None = None,
        locked_revenge: bool | None = None,
    ) -> None:
        self.warning_available = True
        self.owner_id = "104"
        self.warning_count = 0
        self.submissions: list[dict[str, object]] = []
        self.reads = 0
        self.performer_ticket = performer_ticket
        self.performer = performer
        self.locked_revenge = locked_revenge

    async def get_offer(self, offer_id: str) -> GachaOffer | None:
        self.reads += 1
        assert offer_id == OFFER_ID
        return GachaOffer(
            offer_id=offer_id,
            guild_id="101",
            channel_id="102",
            message_id="103",
            requester_id=self.owner_id,
            performer_ticket=self.performer_ticket,
            performer=self.performer,
            locked_revenge=self.locked_revenge,
        )

    async def claim_warning(
        self, *, offer_id: str, guild_id: str, channel_id: str, message_id: str, at: datetime
    ) -> bool:
        assert (offer_id, guild_id, channel_id, message_id, at) == (
            OFFER_ID,
            "101",
            "102",
            "103",
            NOW,
        )
        self.warning_count += 1
        available = self.warning_available
        self.warning_available = False
        return available

    async def submit(self, **values: object) -> bool:
        self.submissions.append(values)
        return (
            values["requester_id"] == self.owner_id
            and values["message_id"] == "103"
            and values["performer_ticket"] == self.performer_ticket
            and (self.performer is None or values["performer"] == self.performer)
            and (self.locked_revenge is None or values["revenge"] is self.locked_revenge)
        )


def _lambda(store: _Store) -> DiscordIngressLambda:
    def old_application() -> DiscordIngressApplication:
        raise AssertionError("gacha must use the separate application")

    return DiscordIngressLambda(
        boundary=DiscordHttpBoundary(
            DiscordRequestVerifier(bytes(MODERATOR.verify_key).hex()),
            student_gacha_verifier=DiscordRequestVerifier(bytes(ARONA.verify_key).hex()),
        ),
        clock=_Clock(),
        application=old_application,
        student_gacha=lambda: StudentGachaInteractions(store=store, config=_config()),
    )


def _event(
    *,
    signing_key: SigningKey = ARONA,
    route: str = STUDENT_GACHA_ROUTE,
    requester: str = "104",
    message_id: str = "103",
    application_id: str = "202",
    author_id: str = "202",
    teacher_name: str | None = None,
    channel_type: int = 0,
    performer_ticket: bool = False,
    performer_values: tuple[object, ...] = (),
    extra_modal_components: tuple[dict[str, object], ...] = (),
) -> dict[str, object]:
    prefix = STUDENT_GACHA_TICKET_BUTTON_PREFIX if performer_ticket else STUDENT_GACHA_BUTTON_PREFIX
    data: dict[str, object] = {
        "component_type": 2,
        "custom_id": prefix + OFFER_ID + ":" + "c" * 22,
    }
    if teacher_name is not None:
        prefix = (
            STUDENT_GACHA_TICKET_MODAL_PREFIX if performer_ticket else STUDENT_GACHA_MODAL_PREFIX
        )
        components: list[dict[str, object]] = [
            {
                "type": 18,
                "component": {"type": 4, "custom_id": "teacher_name", "value": teacher_name},
            },
        ]
        if performer_ticket:
            components.insert(
                0,
                {
                    "type": 18,
                    "component": {"type": 3, "custom_id": "performer", "values": performer_values},
                },
            )
        components.extend(extra_modal_components)
        data = {
            "custom_id": prefix + OFFER_ID,
            "components": components,
        }
    body = json.dumps(
        {
            "type": 3 if teacher_name is None else 5,
            "version": 1,
            "id": "111",
            "application_id": application_id,
            "guild_id": "101",
            "channel_id": "102",
            "channel": {"id": "102", "type": channel_type},
            "member": {"user": {"id": requester}, "permissions": "8192"},
            "message": {"id": message_id, "channel_id": "102", "author": {"id": author_id}},
            "data": data,
        },
    )
    timestamp = str(int(NOW.timestamp()))
    signature = signing_key.sign(timestamp.encode() + body.encode()).signature.hex()
    return {
        "version": "2.0",
        "requestContext": {"http": {"method": "POST"}, "routeKey": route},
        "headers": {"x-signature-ed25519": signature, "x-signature-timestamp": timestamp},
        "body": body,
    }


def _revenge_checkbox(**component: object) -> dict[str, object]:
    return {"type": 18, "component": {"type": 23, "custom_id": "revenge", **component}}


def _body(response: dict[str, object]) -> dict[str, object]:
    assert response["statusCode"] == 200
    body = response["body"]
    assert isinstance(body, str)
    return cast(dict[str, object], json.loads(body))


def test_owner_opens_current_label_modal_and_submits_normalized_name() -> None:
    store = _Store()
    handler = _lambda(store)
    modal = _body(handler.handle(_event()))
    assert modal["type"] == 9
    data = cast(dict[str, object], modal["data"])
    assert data["custom_id"] == STUDENT_GACHA_MODAL_PREFIX + OFFER_ID
    label = cast(list[dict[str, object]], data["components"])[0]
    assert label["type"] == 18 and label["label"] == "先生の名前"
    assert label["component"] == {
        "type": 4,
        "custom_id": "teacher_name",
        "style": 1,
        "required": True,
        "min_length": 1,
        "max_length": 24,
    }
    assert store.submissions == []

    response = _body(handler.handle(_event(teacher_name=" 先生か\u3099 ")))
    assert response["type"] == 4
    assert cast(dict[str, object], response["data"])["flags"] == 64
    assert len(store.submissions) == 1
    assert store.submissions[0]["teacher_name"] == "先生が"
    assert store.submissions[0]["message_id"] == "103"
    assert store.submissions[0]["performer_ticket"] is False
    assert store.submissions[0]["performer"] is None
    assert store.submissions[0]["revenge"] is False


def test_ticket_modal_offers_performers_and_revenge_and_accepts_old_form() -> None:
    store = _Store(performer_ticket=True)
    handler = _lambda(store)
    modal = _body(handler.handle(_event(performer_ticket=True)))
    assert modal["type"] == 9
    data = cast(dict[str, object], modal["data"])
    assert data["custom_id"] == STUDENT_GACHA_TICKET_MODAL_PREFIX + OFFER_ID
    performer, teacher_name, revenge, description = cast(
        list[dict[str, object]], data["components"]
    )
    assert performer["component"] == {
        "type": 3,
        "custom_id": "performer",
        "required": True,
        "min_values": 1,
        "max_values": 1,
        "options": [
            {"label": "アロナ", "value": "participant-a", "default": False},
            {"label": "プラナ", "value": "participant-b", "default": False},
            {"label": "安倍晋三", "value": "participant-c", "default": False},
        ],
    }
    assert teacher_name["label"] == "先生の名前"
    assert revenge == {
        "type": 18,
        "label": "リベンジガチャ",
        "component": {"type": 23, "custom_id": "revenge", "default": False},
    }
    assert description == {
        "type": 10,
        "content": (
            "エッチ判定になったキャラクターにリベンジできます。"
            "このガチャに限り、排出確率は★に関係なく同一です。"
            "ガチャは最大３回試行され、３回とも失敗した場合は**ガチャ失敗**となります"
        ),
    }
    assert store.submissions == []

    response = _body(
        handler.handle(
            _event(
                teacher_name=" 先生 ", performer_ticket=True, performer_values=("participant-c",)
            )
        )
    )
    assert cast(dict[str, object], response["data"])["content"] == "✅ 生徒募集を受け付けました!"
    assert len(store.submissions) == 1
    assert store.submissions[0]["teacher_name"] == "先生"
    assert store.submissions[0]["performer_ticket"] is True
    assert store.submissions[0]["performer"] is ParticipantSlot.PARTICIPANT_C
    assert store.submissions[0]["revenge"] is False


@pytest.mark.parametrize("revenge", [False, True])
def test_ticket_submits_checkbox_value(revenge: bool) -> None:
    store = _Store(performer_ticket=True)
    response = _body(
        _lambda(store).handle(
            _event(
                teacher_name="先生",
                performer_ticket=True,
                performer_values=("participant-b",),
                extra_modal_components=(_revenge_checkbox(value=revenge), {"type": 10, "id": 7}),
            )
        )
    )
    content = cast(dict[str, object], response["data"])["content"]
    assert content == (
        "✅ リベンジガチャを受け付けました!" if revenge else "✅ 生徒募集を受け付けました!"
    )
    assert store.submissions[0]["revenge"] is revenge
    assert store.submissions[0]["performer"] is ParticipantSlot.PARTICIPANT_B


@pytest.mark.parametrize("locked_revenge", [False, True])
def test_ticket_retry_prefills_the_locked_selection(locked_revenge: bool) -> None:
    store = _Store(
        performer_ticket=True,
        performer=ParticipantSlot.PARTICIPANT_B,
        locked_revenge=locked_revenge,
    )
    modal = _body(_lambda(store).handle(_event(performer_ticket=True)))
    data = cast(dict[str, object], modal["data"])
    performer, _, revenge, _ = cast(list[dict[str, object]], data["components"])
    select = cast(dict[str, object], performer["component"])
    assert select["options"] == [{"label": "プラナ", "value": "participant-b", "default": True}]
    assert cast(dict[str, object], revenge["component"])["default"] is locked_revenge
    assert revenge["description"] == "最初に選んだ設定で再開します。"
    assert store.submissions == []


@pytest.mark.parametrize(
    ("performer_ticket", "extra_modal_components"),
    [
        (False, (_revenge_checkbox(value=True),)),
        (True, (_revenge_checkbox(value=1),)),
        (True, (_revenge_checkbox(value="true"),)),
        (True, (_revenge_checkbox(),)),
        (True, (_revenge_checkbox(custom_id="other", value=True),)),
        (True, (_revenge_checkbox(type=4, value=True),)),
        (True, (_revenge_checkbox(value=True), _revenge_checkbox(value=False))),
    ],
)
def test_gacha_rejects_forged_checkbox_payloads(
    performer_ticket: bool, extra_modal_components: tuple[dict[str, object], ...]
) -> None:
    store = _Store(performer_ticket=performer_ticket)
    response = _lambda(store).handle(
        _event(
            teacher_name="先生",
            performer_ticket=performer_ticket,
            performer_values=("participant-b",),
            extra_modal_components=extra_modal_components,
        )
    )
    assert response["statusCode"] == 400
    assert store.submissions == []


@pytest.mark.parametrize(
    "performer_values",
    [(), ("unavailable",), ("participant-a", "participant-b"), (1,)],
)
def test_ticket_rejects_malformed_selection(performer_values: tuple[object, ...]) -> None:
    store = _Store(performer_ticket=True)
    response = _lambda(store).handle(
        _event(teacher_name="先生", performer_ticket=True, performer_values=performer_values)
    )
    assert response["statusCode"] == 400
    assert store.submissions == []


def test_ticket_rejects_wrong_owner_stale_messages_and_normal_controls() -> None:
    store = _Store(performer_ticket=True)
    handler = _lambda(store)
    for event in (
        _event(),
        _event(teacher_name="先生"),
        _event(performer_ticket=True, message_id="150"),
        _event(
            teacher_name="先生",
            performer_ticket=True,
            performer_values=("participant-a",),
            requester="105",
        ),
        _event(
            teacher_name="先生",
            performer_ticket=True,
            performer_values=("participant-a",),
            message_id="150",
        ),
    ):
        response = _body(handler.handle(event))
        assert response["type"] == 4
        assert cast(dict[str, object], response["data"])["flags"] == 64
        assert "利用できません" in cast(str, cast(dict[str, object], response["data"])["content"])
    assert store.warning_count == 0


@pytest.mark.parametrize("performer_ticket", [False, True])
def test_wrong_owner_warning_is_public_only_once_and_never_opens_modal(
    performer_ticket: bool,
) -> None:
    store = _Store(performer_ticket=performer_ticket)
    handler = _lambda(store)
    first = _body(handler.handle(_event(requester="105", performer_ticket=performer_ticket)))
    assert first["type"] == 4
    warning = cast(dict[str, object], first["data"])
    assert "flags" not in warning
    assert warning["allowed_mentions"] == {"parse": [], "users": ["104", "105"]}
    assert warning["content"] == (
        "今回の生徒募集は<@104>先生だけができるんです\uff01<@105>先生は押しちゃダメですよっ\uff01"
    )

    repeated = _body(handler.handle(_event(requester="105", performer_ticket=performer_ticket)))
    assert cast(dict[str, object], repeated["data"])["flags"] == 64
    assert store.submissions == []


def test_invalid_stored_owner_cannot_be_interpolated_into_a_warning() -> None:
    store = _Store()
    store.owner_id = "104> @everyone"
    response = _body(_lambda(store).handle(_event(requester="105")))
    data = cast(dict[str, object], response["data"])
    assert data["flags"] == 64
    assert data["allowed_mentions"] == {"parse": []}
    assert store.warning_count == 0


def test_stale_or_wrong_origin_cannot_trigger_a_public_warning() -> None:
    store = _Store()
    handler = _lambda(store)
    for event in (
        _event(requester="105", message_id="150"),
        _event(requester="105", application_id="201"),
        _event(requester="105", author_id="201"),
        _event(requester="105", channel_type=11),
    ):
        response = _body(handler.handle(event))
        assert cast(dict[str, object], response["data"])["flags"] == 64
    assert store.reads == 1
    assert store.warning_count == 0


def test_route_uses_its_own_signature_key_before_store_access() -> None:
    store = _Store()
    handler = _lambda(store)
    assert handler.handle(_event(signing_key=MODERATOR))["statusCode"] == 401
    assert handler.handle(_event(route="POST /interactions/discord"))["statusCode"] == 401
    assert store.reads == 0


def test_invalid_name_and_stale_modal_never_acknowledge_generation() -> None:
    store = _Store()
    handler = _lambda(store)
    invalid = _body(handler.handle(_event(teacher_name="先生\n別名")))
    assert "文字" in cast(str, cast(dict[str, object], invalid["data"])["content"])
    assert store.submissions == []
    stale = _body(handler.handle(_event(teacher_name="先生", message_id="150")))
    assert "利用できません" in cast(str, cast(dict[str, object], stale["data"])["content"])


@pytest.mark.asyncio
async def test_progress_recovers_nonce_less_message_without_reposting(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    gateway = delivery.DiscordStudentGacha(
        clients={DiscordBotSlot.PARTICIPANT_A: cast(discord.Client, object())},
        config=_config(),
    )
    channel = SimpleNamespace(id=102, send=AsyncMock())

    async def history(**_kwargs: object) -> AsyncIterator[object]:
        yield SimpleNamespace(
            id=120,
            author=SimpleNamespace(id=202),
            channel=channel,
            nonce=None,
            content="✨ あと4回で生徒ガチャにチャレンジできます!",
            components=[],
            embeds=[],
            reference=discord.MessageReference(message_id=103, channel_id=102),
            attachments=[],
        )

    channel.history = history
    monkeypatch.setattr(gateway, "_channel", AsyncMock(return_value=channel))
    assert (
        await gateway.send_progress(
            guild_id="101",
            channel_id="102",
            publication_id="debate-progress",
            after_message_id="103",
            remaining=4,
        )
        == "120"
    )
    channel.send.assert_not_awaited()


@pytest.mark.asyncio
async def test_gallery_notice_links_to_gallery_and_recovers_the_same_reply(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    gateway = delivery.DiscordStudentGacha(
        clients={DiscordBotSlot.PARTICIPANT_A: cast(discord.Client, object())},
        config=_config(),
    )
    channel = SimpleNamespace(id=102, guild=SimpleNamespace(id=101), send=AsyncMock())
    content = "過去の募集結果は[生徒図鑑](https://shittim.pitekusu.dev/gallery)で見れますよ\uff01"
    notice = SimpleNamespace(
        id=121,
        author=SimpleNamespace(id=202),
        channel=channel,
        nonce=None,
        content=content,
        components=[],
        embeds=[discord.Embed(type="link", url="https://shittim.pitekusu.dev/gallery")],
        reference=discord.MessageReference(message_id=120, channel_id=102),
        attachments=[],
    )

    async def history(**kwargs: object) -> AsyncIterator[object]:
        assert kwargs["after"] == discord.Object(id=120)
        if channel.send.await_count:
            yield notice

    channel.history = history
    channel.send.return_value = notice
    monkeypatch.setattr(gateway, "_channel", AsyncMock(return_value=channel))

    for _ in range(2):
        assert (
            await gateway.send_gallery_notice(
                guild_id="101", channel_id="102", publication_id=OFFER_ID, result_message_id="120"
            )
            == "121"
        )

    channel.send.assert_awaited_once()
    assert channel.send.await_args.args == (content,)
    options = channel.send.await_args.kwargs
    assert options["reference"].message_id == 120
    assert options["nonce"] == delivery._nonce(f"{OFFER_ID}:gallery")
    assert options["allowed_mentions"].to_dict() == discord.AllowedMentions.none().to_dict()
    assert not options.get("suppress_embeds", False)
    assert "embeds" not in options


@pytest.mark.asyncio
@pytest.mark.parametrize("image_format", (GachaImageFormat.PNG, GachaImageFormat.GIF))
@pytest.mark.parametrize("revenge_attempt", [None, 2])
async def test_result_attachment_keeps_its_saved_format_when_reconciling(
    monkeypatch: pytest.MonkeyPatch, image_format: GachaImageFormat, revenge_attempt: int | None
) -> None:
    gateway = delivery.DiscordStudentGacha(
        clients={DiscordBotSlot.PARTICIPANT_A: cast(discord.Client, object())},
        config=_config(),
    )
    channel = SimpleNamespace(id=102, send=AsyncMock())
    content = b"saved card"
    nonce = delivery._nonce(f"{OFFER_ID}:result")
    digest = hashlib.sha256(content).hexdigest()[:16]
    filename = f"student-{nonce}-{digest}.{image_format.value}"
    message = SimpleNamespace(
        id=120,
        author=SimpleNamespace(id=202),
        channel=channel,
        nonce=None,
        content="✨ 生徒募集の結果です!"
        if revenge_attempt is None
        else "✨ リベンジ成功! (2/3回目)",
        components=[],
        attachments=[
            SimpleNamespace(
                filename=filename, size=len(content), content_type=image_format.content_type
            )
        ],
    )

    async def history(**_kwargs: object) -> AsyncIterator[object]:
        if channel.send.await_count:
            yield message

    channel.history = history
    channel.send.return_value = message
    monkeypatch.setattr(gateway, "_channel", AsyncMock(return_value=channel))

    for _ in range(2):
        assert (
            await gateway.send_result(
                guild_id="101",
                channel_id="102",
                publication_id=OFFER_ID,
                after_message_id="103",
                content=content,
                image_format=image_format,
                revenge_attempt=revenge_attempt,
            )
            == "120"
        )
    channel.send.assert_awaited_once()
    assert channel.send.await_args.kwargs["files"][0].filename == filename


@pytest.mark.asyncio
async def test_moderation_post_uses_arona_and_reconciles_the_same_attachment(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    gateway = delivery.DiscordStudentGacha(
        clients={DiscordBotSlot.PARTICIPANT_A: cast(discord.Client, object())},
        config=_config(),
    )
    channel = SimpleNamespace(id=102, send=AsyncMock())
    content = b"saved moderation PNG"
    nonce = delivery._nonce(f"{OFFER_ID}:moderation")
    digest = hashlib.sha256(content).hexdigest()[:16]
    filename = f"moderation-{nonce}-{digest}.png"
    message = SimpleNamespace(
        id=120,
        author=SimpleNamespace(id=202),
        channel=channel,
        nonce=None,
        content="エッチだったので再募集します\uff01",
        components=[],
        attachments=[
            SimpleNamespace(filename=filename, size=len(content), content_type="image/png")
        ],
    )

    def send(text: str, *, files: list[discord.File], **options: object) -> object:
        assert text == message.content
        assert options["nonce"] == nonce
        assert files[0].filename == filename
        assert files[0].fp.read() == content
        return message

    async def history(**_kwargs: object) -> AsyncIterator[object]:
        if channel.send.await_count:
            yield message

    channel.history = history
    channel.send.side_effect = send
    monkeypatch.setattr(gateway, "_channel", AsyncMock(return_value=channel))

    for _ in range(2):
        assert (
            await gateway.send_moderation(
                guild_id="101",
                channel_id="102",
                publication_id=OFFER_ID,
                after_message_id="103",
                content=content,
            )
            == "120"
        )
    channel.send.assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("attempt", "next_step"), [(1, "次の試行へ進みます。"), (3, "**ガチャ失敗**です。")]
)
async def test_revenge_failure_recovers_the_same_discord_only_fallback(
    monkeypatch: pytest.MonkeyPatch, attempt: int, next_step: str
) -> None:
    gateway = delivery.DiscordStudentGacha(
        clients={DiscordBotSlot.PARTICIPANT_A: cast(discord.Client, object())},
        config=_config(),
    )
    channel = SimpleNamespace(id=102, send=AsyncMock())
    publication_id = f"{OFFER_ID}-{attempt}"
    nonce = delivery._nonce(f"{publication_id}:revenge-failure")
    filename = f"moderation-{nonce}.png"
    message = SimpleNamespace(
        id=120,
        author=SimpleNamespace(id=202),
        channel=channel,
        nonce=None,
        content=f"リベンジガチャ ({attempt}/3回目) の生成に失敗しました。{next_step}",
        components=[],
        attachments=[SimpleNamespace(filename=filename, size=6, content_type="image/png")],
    )

    async def history(**_kwargs: object) -> AsyncIterator[object]:
        if channel.send.await_count:
            yield message

    channel.history = history
    channel.send.return_value = message
    monkeypatch.setattr(gateway, "_channel", AsyncMock(return_value=channel))

    for content in (b"original fallback", b"updated fallback"):
        assert (
            await gateway.send_revenge_failure(
                guild_id="101",
                channel_id="102",
                publication_id=publication_id,
                after_message_id="103",
                content=content,
                attempt=attempt,
            )
            == "120"
        )

    channel.send.assert_awaited_once()
    assert channel.send.await_args.args == (message.content,)
    assert channel.send.await_args.kwargs["files"][0].filename == filename


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("frame_delays", "loop_duration"),
    (
        pytest.param(GACHA_LEGACY_APNG_FRAME_DURATIONS, 1500, id="legacy-1500ms"),
        pytest.param(GACHA_APNG_FRAME_DURATIONS, 1800, id="current-1800ms"),
    ),
)
async def test_apng_result_sends_lossless_webp_and_reconciles_by_saved_image(
    monkeypatch: pytest.MonkeyPatch,
    frame_delays: tuple[int, ...],
    loop_duration: int,
) -> None:
    frames = [
        Image.new("RGB", GachaImageFormat.APNG.size, (13 * index, 161, 203))
        for index in range(len(frame_delays))
    ]
    with io.BytesIO() as output:
        frames[0].save(
            output,
            format="PNG",
            save_all=True,
            append_images=frames[1:],
            duration=frame_delays,
            loop=0,
        )
        apng = output.getvalue()
    gateway = delivery.DiscordStudentGacha(
        clients={DiscordBotSlot.PARTICIPANT_A: cast(discord.Client, object())}, config=_config()
    )
    channel = SimpleNamespace(id=102, send=AsyncMock())
    nonce = delivery._nonce(f"{OFFER_ID}:result")
    filename = f"student-{nonce}-{hashlib.sha256(apng).hexdigest()[:16]}.webp"
    captured = b""

    def send(*_args: object, files: list[discord.File], **_kwargs: object) -> object:
        nonlocal captured
        captured = files[0].fp.read()
        assert files[0].filename == filename
        return message

    async def history(**_kwargs: object) -> AsyncIterator[object]:
        if captured:
            yield message

    message = SimpleNamespace(
        id=120,
        author=SimpleNamespace(id=202),
        channel=channel,
        nonce=None,
        content="✨ 生徒募集の結果です!",
        components=[],
        attachments=[SimpleNamespace(filename=filename, size=1, content_type="image/webp")],
    )
    channel.history = history
    channel.send.side_effect = send
    monkeypatch.setattr(gateway, "_channel", AsyncMock(return_value=channel))

    async def publish() -> str:
        return await gateway.send_result(
            guild_id="101",
            channel_id="102",
            publication_id=OFFER_ID,
            after_message_id="103",
            content=apng,
            image_format=GachaImageFormat.APNG,
        )

    assert await publish() == "120"
    with Image.open(io.BytesIO(captured), formats=["WEBP"]) as animation:
        assert animation.info["loop"] == 0
        assert getattr(animation, "n_frames", 1) == len(frames)
        durations = []
        for index, expected in enumerate(frames):
            animation.seek(index)
            actual = animation.convert("RGB")
            durations.append(animation.info["duration"])
            assert ImageChops.difference(actual, expected).getbbox() is None
        assert tuple(durations) == frame_delays
        assert sum(durations) == loop_duration

    # A later encoder can produce different compressed bytes for the same saved pixels.
    monkeypatch.setattr(delivery, "encode_gacha_discord_webp", lambda _content: b"different WebP")
    assert await publish() == "120"
    channel.send.assert_awaited_once()


@pytest.mark.asyncio
async def test_loading_cleanup_checks_sender_and_attachment_before_delete(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    gateway = delivery.DiscordStudentGacha(
        clients={DiscordBotSlot.PARTICIPANT_A: cast(discord.Client, object())},
        config=_config(),
    )
    channel = SimpleNamespace(id=102, fetch_message=AsyncMock())
    message = SimpleNamespace(
        author=SimpleNamespace(id=202),
        channel=channel,
        content="⏳ 生徒を募集しています!",
        attachments=[SimpleNamespace(filename="student.png")],
        delete=AsyncMock(),
    )
    channel.fetch_message.return_value = message
    monkeypatch.setattr(gateway, "_channel", AsyncMock(return_value=channel))
    with pytest.raises(GachaDeliveryFailure, match="student_gacha_discord_delivery_failed"):
        await gateway.delete_loading(guild_id="101", channel_id="102", message_id="150")
    message.delete.assert_not_awaited()

    message.attachments[0].filename = f"show-{delivery._nonce('draw')}.gif"
    await gateway.delete_loading(guild_id="101", channel_id="102", message_id="150")
    message.delete.assert_awaited_once()


@pytest.mark.asyncio
async def test_revenge_loading_shows_each_attempt_and_reconciles_without_reposting(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    gateway = delivery.DiscordStudentGacha(
        clients={DiscordBotSlot.PARTICIPANT_A: cast(discord.Client, object())},
        config=_config(),
    )
    channel = SimpleNamespace(id=102, send=AsyncMock(), fetch_message=AsyncMock())
    posted: list[SimpleNamespace] = []

    async def history(**_kwargs: object) -> AsyncIterator[object]:
        for message in posted:
            yield message

    def send(text: str, *, files: list[discord.File], **_kwargs: object) -> SimpleNamespace:
        message = SimpleNamespace(
            id=120 + len(posted),
            author=SimpleNamespace(id=202),
            channel=channel,
            nonce=None,
            content=text,
            components=[],
            attachments=[
                SimpleNamespace(filename=files[0].filename, size=6, content_type="image/gif")
            ],
            delete=AsyncMock(),
        )
        posted.append(message)
        return message

    channel.history = history
    channel.send.side_effect = send
    monkeypatch.setattr(gateway, "_channel", AsyncMock(return_value=channel))

    for attempt in range(1, 4):
        message_id = await gateway.send_loading(
            guild_id="101",
            channel_id="102",
            publication_id=f"{OFFER_ID}-{attempt}",
            after_message_id="103",
            content=b"GIF89a",
            revenge_attempt=attempt,
        )
        assert posted[-1].content == f"⏳ リベンジガチャを生成中 ({attempt}/3回目)"
        recovered = await gateway.find_loading(
            guild_id="101",
            channel_id="102",
            publication_id=f"{OFFER_ID}-{attempt}",
            after_message_id="103",
            content=b"GIF89a",
            revenge_attempt=attempt,
        )
        assert recovered == message_id == str(119 + attempt)

    assert channel.send.await_count == len(posted) == 3
    channel.fetch_message.return_value = posted[1]
    with pytest.raises(GachaDeliveryFailure):
        await gateway.delete_loading(
            guild_id="101", channel_id="102", message_id="121", revenge_attempt=1
        )
    posted[1].delete.assert_not_awaited()
    await gateway.delete_loading(
        guild_id="101", channel_id="102", message_id="121", revenge_attempt=2
    )
    posted[1].delete.assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize("performer_ticket", [False, True])
async def test_reoffer_does_not_recover_an_older_message_with_the_same_offer(
    monkeypatch: pytest.MonkeyPatch, performer_ticket: bool
) -> None:
    gateway = delivery.DiscordStudentGacha(
        clients={DiscordBotSlot.PARTICIPANT_A: cast(discord.Client, object())},
        config=_config(),
    )
    channel = SimpleNamespace(id=102, send=AsyncMock(), fetch_message=AsyncMock())
    prefix = STUDENT_GACHA_TICKET_BUTTON_PREFIX if performer_ticket else STUDENT_GACHA_BUTTON_PREFIX
    label = "キャラ確定生徒募集" if performer_ticket else "１回募集"
    style = discord.ButtonStyle.success if performer_ticket else discord.ButtonStyle.primary
    content = (
        delivery.STUDENT_GACHA_TICKET_APPROVAL
        if performer_ticket
        else delivery.STUDENT_GACHA_APPROVAL
    )

    def offer_message(publication_id: str, message_id: int) -> SimpleNamespace:
        nonce = delivery._nonce(publication_id)
        return SimpleNamespace(
            id=message_id,
            author=SimpleNamespace(id=202),
            channel=channel,
            nonce=None,
            content=content,
            components=[
                discord.ActionRow(
                    {
                        "type": 1,
                        "components": [
                            {
                                "type": 2,
                                "style": style.value,
                                "label": label,
                                "custom_id": f"{prefix}{OFFER_ID}:{nonce}",
                            },
                        ],
                    },
                ),
            ],
            embeds=[],
            attachments=[],
            edit=AsyncMock(),
        )

    async def history(**_kwargs: object) -> AsyncIterator[object]:
        yield offer_message("old", 120)

    channel.history = history
    message = offer_message("new", 121)
    channel.send.return_value = message
    monkeypatch.setattr(gateway, "_channel", AsyncMock(return_value=channel))
    assert (
        await gateway.send_offer(
            guild_id="101",
            channel_id="102",
            publication_id="new",
            after_message_id="103",
            offer_id=OFFER_ID,
            performer_ticket=performer_ticket,
        )
        == "121"
    )
    channel.send.assert_awaited_once()
    assert channel.send.await_args.args[0] == content
    posted = channel.send.await_args.kwargs["view"].children[0]
    assert posted.label == label
    assert posted.style == style
    assert (str(posted.emoji) if posted.emoji is not None else None) == (
        "✨" if performer_ticket else None
    )

    channel.fetch_message.return_value = message
    await gateway.disable_offer(guild_id="101", channel_id="102", message_id="121")
    message.edit.assert_awaited_once()
    disabled = message.edit.await_args.kwargs["view"].children[0]
    assert disabled.disabled
    assert disabled.custom_id == posted.custom_id
    assert disabled.label == label
    assert disabled.style == style


@pytest.mark.asyncio
@pytest.mark.parametrize("history_case", ["missing", "matching", "conflict", "truncated"])
async def test_find_loading_only_reconciles_verified_history(
    monkeypatch: pytest.MonkeyPatch, history_case: str
) -> None:
    gateway = delivery.DiscordStudentGacha(
        clients={DiscordBotSlot.PARTICIPANT_A: cast(discord.Client, object())},
        config=_config(),
    )
    channel = SimpleNamespace(id=102, send=AsyncMock())
    filename = f"show-{delivery._nonce('draw:loading')}.gif"

    async def history(**kwargs: object) -> AsyncIterator[object]:
        assert cast(discord.Object, kwargs["after"]).id == 103
        assert kwargs["limit"] == delivery._HISTORY_LIMIT + 1
        if history_case in {"matching", "conflict"}:
            yield SimpleNamespace(
                id=120,
                author=SimpleNamespace(id=202),
                channel=channel,
                nonce=None,
                content="⏳ 生徒を募集しています!",
                components=[],
                attachments=[
                    SimpleNamespace(
                        filename=filename,
                        content_type="image/gif" if history_case == "matching" else "image/png",
                        size=10,
                    ),
                ],
            )
        elif history_case == "truncated":
            for _ in range(delivery._HISTORY_LIMIT + 1):
                yield SimpleNamespace(author=SimpleNamespace(id=555))

    channel.history = history
    resolve = AsyncMock(return_value=channel)
    monkeypatch.setattr(gateway, "_channel", resolve)

    async def find() -> str | None:
        return await gateway.find_loading(
            guild_id="101",
            channel_id="102",
            publication_id="draw",
            after_message_id="103",
            content=b"GIF89a",
        )

    if history_case in {"conflict", "truncated"}:
        with pytest.raises(GachaDeliveryFailure) as caught:
            await find()
        assert caught.value.ambiguous
    else:
        assert await find() == ("120" if history_case == "matching" else None)
    resolve.assert_awaited_once_with("101", "102", send_messages=False)
    channel.send.assert_not_awaited()
