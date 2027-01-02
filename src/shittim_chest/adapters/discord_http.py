"""Pure API Gateway v2 boundary for Discord's signed HTTP interactions."""

from __future__ import annotations

import base64
import binascii
import json
import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import cast
from urllib.parse import urlsplit
from uuid import NAMESPACE_URL, uuid5

from discord import ButtonStyle, InteractionResponseType, MessageFlags
from nacl.exceptions import BadSignatureError
from nacl.signing import VerifyKey

from shittim_chest.application.discord import PanelAction, PanelCustomId
from shittim_chest.application.discord_http import (
    FOLLOW_UP_CUSTOM_ID_PREFIX,
    FOLLOW_UP_QUESTION_FIELD,
    SHITTIM_COMMAND_NAME,
    TV_BUTTON_PREFIX,
    TV_COMMAND_NAME,
    TV_ENTRY_NAMES,
    TV_JOIN_LABEL,
    TV_LAUNCH_GUIDE,
    ActivityLaunch,
    DiscordFollowUpOperation,
    DiscordHttpInput,
    DiscordHttpOperation,
    DiscordHttpPing,
    FollowUpCustomId,
    tv_join_denial,
)
from shittim_chest.application.ingress import IngressOutcome
from shittim_chest.application.models import PendingDiscordImage
from shittim_chest.application.openai_spend import recharge_notice
from shittim_chest.application.scale_to_zero import IngressKind
from shittim_chest.application.student_gacha_discord import (
    DiscordStudentGachaOperation,
    GachaInteractionOutcome,
    GachaInteractionResult,
)
from shittim_chest.application.student_gacha_models import normalize_teacher_name
from shittim_chest.domain import ParticipantSlot
from shittim_chest.domain.attachments import MAX_DEBATE_IMAGES, MAX_IMAGE_BYTES

DISCORD_SIGNATURE_REPLAY_TOLERANCE = timedelta(minutes=5)
# Discord interactions are small JSON documents. Bound attacker-controlled input
# before Ed25519 work or JSON parsing, while preserving the exact signed bytes.
DISCORD_HTTP_MAX_RAW_BODY_BYTES = 64 * 1024
DISCORD_HTTP_MAX_BASE64_BODY_CHARACTERS = ((DISCORD_HTTP_MAX_RAW_BODY_BYTES + 2) // 3) * 4

_APPLICATION_COMMAND = 2
_MESSAGE_COMPONENT = 3
_MODAL_SUBMIT = 5
_LABEL_COMPONENT = 18
_TEXT_INPUT_COMPONENT = 4
_STRING_SELECT_COMPONENT = 3
_TEXT_DISPLAY_COMPONENT = 10
_FILE_UPLOAD_COMPONENT = 19
_CHECKBOX_COMPONENT = 23
_FOLLOW_UP_IMAGES_FIELD = "follow_up_images"
_FOLLOW_UP_IMAGE_LIMITS = (
    f"JPEG・PNG・静止WebP、1枚{MAX_IMAGE_BYTES // (1024 * 1024)} MiBまで、"
    f"最大{MAX_DEBATE_IMAGES}枚。"
)
STUDENT_GACHA_ROUTE = "POST /interactions/student-gacha"
STUDENT_GACHA_OFFER_ID = re.compile(r"[0-9a-f]{32}\Z")
STUDENT_GACHA_OFFER_BUTTON = re.compile(r"([0-9a-f]{32}):[A-Za-z0-9_-]{22}\Z")
STUDENT_GACHA_BUTTON_PREFIX = "shittim:gacha:v1:offer:"
STUDENT_GACHA_MODAL_PREFIX = "shittim:gacha:v1:teacher:"
STUDENT_GACHA_TICKET_BUTTON_PREFIX = "shittim:gacha:v1:ticket:"
STUDENT_GACHA_TICKET_MODAL_PREFIX = "shittim:gacha:v1:ticket-form:"
_STUDENT_GACHA_TEACHER_FIELD = "teacher_name"
_STUDENT_GACHA_PERFORMER_FIELD = "performer"
_STUDENT_GACHA_REVENGE_FIELD = "revenge"
_STUDENT_GACHA_REVENGE_HELP = (
    "エッチ判定になったキャラクターにリベンジできます。"
    "このガチャに限り、排出確率は★に関係なく同一です。"
    "ガチャは最大３回試行され、３回とも失敗した場合は**ガチャ失敗**となります"
)
_STUDENT_GACHA_PERFORMER_LABELS = {
    ParticipantSlot.PARTICIPANT_A: "アロナ",
    ParticipantSlot.PARTICIPANT_B: "プラナ",
    ParticipantSlot.PARTICIPANT_C: "安倍晋三",
}
STUDENT_GACHA_APPROVAL = "🎉 生徒募集の準備ができました! 承認をお願いします!"
STUDENT_GACHA_TICKET_APPROVAL = "🎟️ キャラ確定ガチャチケットを獲得しました!"
STUDENT_GACHA_TICKET_LABEL = "キャラ確定生徒募集"
_PING = 1
_CHAT_INPUT_COMMAND = 1
_STRING_OPTION = 3
_BUTTON_COMPONENT = 2
_ACTION_ROW_COMPONENT = 1
_INVALID_TV_MESSAGE_FLAGS = MessageFlags(ephemeral=True, forwarded=True, components_v2=True).value
_ADMINISTRATOR_PERMISSION = 1 << 3
_VIEW_AND_SEND_MESSAGES_PERMISSIONS = (1 << 10) | (1 << 11)
_MANAGE_MESSAGES_PERMISSION = 1 << 13
_PUBLIC_KEY_PATTERN = re.compile(r"[0-9a-fA-F]{64}\Z")
_SIGNATURE_PATTERN = re.compile(r"[0-9a-fA-F]{128}\Z")
_TIMESTAMP_PATTERN = re.compile(r"[0-9]{1,20}\Z")
_CONTENT_TYPE = "application/json; charset=utf-8"


class DiscordHttpBoundaryError(Exception):
    """Content-free base error safe to map at the public HTTP boundary."""

    code = "discord_http_invalid_request"
    status_code = 400

    def __init__(self) -> None:
        super().__init__(self.code)


class DiscordHttpAuthenticationError(DiscordHttpBoundaryError):
    """An interaction whose signature or timestamp cannot be trusted."""

    code = "discord_http_authentication_failed"
    status_code = 401


class DiscordHttpPayloadError(DiscordHttpBoundaryError):
    """A signed request that does not match the supported payload contract."""


class _DiscordHttpAttachmentMetadataError(DiscordHttpPayloadError):
    """A resolved attachment outside the supported image limits."""


class _InvalidTvInvitation(DiscordHttpPayloadError):
    """A signed click that cannot open a current broadcast."""

    def __init__(self, guide: str = TV_LAUNCH_GUIDE) -> None:
        super().__init__()
        self.guide = guide


class DiscordHttpPayloadTooLargeError(DiscordHttpPayloadError):
    """An interaction body rejected before signature verification or parsing."""

    code = "discord_http_payload_too_large"
    status_code = 413


class DiscordPublicKeyError(ValueError):
    """Fail-closed startup error for an invalid configured Discord public key."""

    def __init__(self) -> None:
        super().__init__("invalid Discord application public key")


@dataclass(frozen=True, slots=True)
class DiscordSignedHttpRequest:
    """Raw signed values restored from API Gateway without sensitive repr output."""

    raw_body: bytes = field(repr=False)
    signature_hex: str = field(repr=False)
    timestamp_header: str = field(repr=False)


@dataclass(frozen=True, slots=True)
class ApiGatewayV2Response:
    """A small typed response that can be returned directly by a Lambda handler."""

    status_code: int
    body: str

    def as_event(self) -> dict[str, object]:
        """Convert to the payload shape required by API Gateway HTTP API v2."""

        return {
            "statusCode": self.status_code,
            "headers": {"content-type": _CONTENT_TYPE},
            "body": self.body,
            "isBase64Encoded": False,
        }


@dataclass(frozen=True, slots=True)
class DiscordHttpReception:
    """Exactly one early HTTP response or one authenticated typed input."""

    response: ApiGatewayV2Response | None = None
    interaction: DiscordHttpInput | DiscordStudentGachaOperation | None = None

    def __post_init__(self) -> None:
        if (self.response is None) is (self.interaction is None):
            raise ValueError("HTTP reception requires exactly one result")


class DiscordRequestVerifier:
    """Verify Discord's Ed25519 signature and bounded timestamp before JSON parsing."""

    __slots__ = ("_replay_tolerance", "_verify_key")

    def __init__(
        self,
        public_key_hex: str,
        *,
        replay_tolerance: timedelta = DISCORD_SIGNATURE_REPLAY_TOLERANCE,
    ) -> None:
        if _PUBLIC_KEY_PATTERN.fullmatch(public_key_hex) is None:
            raise DiscordPublicKeyError
        if replay_tolerance <= timedelta(0):
            raise ValueError("Discord replay tolerance must be positive")
        try:
            self._verify_key = VerifyKey(bytes.fromhex(public_key_hex))
        except ValueError:
            raise DiscordPublicKeyError from None
        self._replay_tolerance = replay_tolerance

    def verify(self, request: DiscordSignedHttpRequest, *, now: datetime) -> None:
        """Authenticate the request while using the signed timestamp only for freshness."""

        if now.tzinfo is None or now.utcoffset() != timedelta(0):
            raise ValueError("verification clock must be timezone-aware UTC")
        if _TIMESTAMP_PATTERN.fullmatch(request.timestamp_header) is None:
            raise DiscordHttpAuthenticationError
        if _SIGNATURE_PATTERN.fullmatch(request.signature_hex) is None:
            raise DiscordHttpAuthenticationError
        try:
            timestamp_seconds = int(request.timestamp_header)
            signed_at = datetime.fromtimestamp(timestamp_seconds, tz=UTC)
            signature = bytes.fromhex(request.signature_hex)
        except OverflowError, OSError, ValueError:
            raise DiscordHttpAuthenticationError from None
        if abs((now - signed_at).total_seconds()) > self._replay_tolerance.total_seconds():
            raise DiscordHttpAuthenticationError
        signed_message = request.timestamp_header.encode("ascii") + request.raw_body
        try:
            self._verify_key.verify(signed_message, signature)
        except BadSignatureError, ValueError:
            raise DiscordHttpAuthenticationError from None


class DiscordHttpBoundary:
    """Authenticate and parse one event without invoking application or AWS services."""

    __slots__ = ("_student_gacha_verifier", "_verifier")

    def __init__(
        self,
        verifier: DiscordRequestVerifier,
        *,
        student_gacha_verifier: DiscordRequestVerifier | None = None,
    ) -> None:
        self._verifier = verifier
        self._student_gacha_verifier = student_gacha_verifier

    def receive(self, event: Mapping[str, object], *, now: datetime) -> DiscordHttpReception:
        """Return PONG/error immediately, otherwise one token-free typed operation."""

        try:
            request_context = _mapping(event.get("requestContext"))
            is_student_gacha = request_context.get("routeKey") == STUDENT_GACHA_ROUTE
            verifier = self._student_gacha_verifier if is_student_gacha else self._verifier
            if verifier is None:
                return DiscordHttpReception(response=_json_response(404, {"error": "not_found"}))
            request = extract_api_gateway_v2_request(event)
            verifier.verify(request, now=now)
            interaction = (
                _parse_student_gacha(request.raw_body, received_at=now)
                if is_student_gacha
                else parse_verified_interaction(request.raw_body, received_at=now)
            )
        except DiscordHttpBoundaryError as error:
            return DiscordHttpReception(response=error_response(error))
        if isinstance(interaction, DiscordHttpPing):
            return DiscordHttpReception(response=pong_response())
        return DiscordHttpReception(interaction=interaction)


def extract_api_gateway_v2_request(
    event: Mapping[str, object],
) -> DiscordSignedHttpRequest:
    """Restore raw body bytes and security headers from an HTTP API payload v2 event."""

    if event.get("version") != "2.0":
        raise DiscordHttpPayloadError
    request_context = _mapping(event.get("requestContext"))
    http_context = _mapping(request_context.get("http"))
    if http_context.get("method") != "POST":
        raise DiscordHttpPayloadError

    raw_headers = _mapping(event.get("headers"), authentication=True)
    headers: dict[str, str] = {}
    for raw_name, raw_value in raw_headers.items():
        if not isinstance(raw_name, str) or not isinstance(raw_value, str):
            raise DiscordHttpAuthenticationError
        name = raw_name.casefold()
        if name in headers:
            raise DiscordHttpAuthenticationError
        headers[name] = raw_value
    try:
        signature = headers["x-signature-ed25519"]
        timestamp = headers["x-signature-timestamp"]
    except KeyError:
        raise DiscordHttpAuthenticationError from None

    body = event.get("body")
    if not isinstance(body, str):
        raise DiscordHttpPayloadError
    encoded = event.get("isBase64Encoded", False)
    if not isinstance(encoded, bool):
        raise DiscordHttpPayloadError
    if encoded:
        # Reject an impossible-to-fit encoded body before allocating decoded bytes.
        if len(body) > DISCORD_HTTP_MAX_BASE64_BODY_CHARACTERS:
            raise DiscordHttpPayloadTooLargeError
        try:
            raw_body = base64.b64decode(body.encode("ascii"), validate=True)
        except UnicodeEncodeError, binascii.Error, ValueError:
            raise DiscordHttpPayloadError from None
    else:
        # UTF-8 uses at least one byte per Python code point, so an oversized
        # character count cannot fit and must not allocate another bytes object.
        if len(body) > DISCORD_HTTP_MAX_RAW_BODY_BYTES:
            raise DiscordHttpPayloadTooLargeError
        try:
            raw_body = body.encode("utf-8")
        except UnicodeEncodeError:
            raise DiscordHttpPayloadError from None
    if len(raw_body) > DISCORD_HTTP_MAX_RAW_BODY_BYTES:
        raise DiscordHttpPayloadTooLargeError
    return DiscordSignedHttpRequest(
        raw_body=raw_body,
        signature_hex=signature,
        timestamp_header=timestamp,
    )


def _decode_verified_payload(raw_body: bytes) -> Mapping[str, object]:
    try:
        decoded = raw_body.decode("utf-8")
        parsed = cast(
            object,
            json.loads(
                decoded,
                object_pairs_hook=_unique_object,
                parse_constant=_reject_json_constant,
            ),
        )
    except UnicodeDecodeError, ValueError, RecursionError, DiscordHttpPayloadError:
        raise DiscordHttpPayloadError from None
    payload = _mapping(parsed)
    if _integer(payload.get("version")) != 1:
        raise DiscordHttpPayloadError
    return payload


def parse_verified_interaction(
    raw_body: bytes,
    *,
    received_at: datetime,
) -> DiscordHttpInput:
    """Parse only a body that the caller has already authenticated."""

    payload = _decode_verified_payload(raw_body)
    interaction_type = _integer(payload.get("type"))
    if interaction_type == _PING:
        return DiscordHttpPing(received_at=received_at)
    if interaction_type not in {_APPLICATION_COMMAND, _MESSAGE_COMPONENT, _MODAL_SUBMIT}:
        raise DiscordHttpPayloadError

    interaction_id = _snowflake(payload.get("id"))
    application_id = _snowflake(payload.get("application_id"))
    channel_id = _snowflake(payload.get("channel_id"))
    channel_type, parent_channel_id = _channel_context(payload, channel_id=channel_id)
    data = _mapping(payload.get("data"))

    if interaction_type == _APPLICATION_COMMAND:
        name = _text(data.get("name"))
        kind = _integer(data.get("type"))
        if (kind == _CHAT_INPUT_COMMAND and name == TV_COMMAND_NAME) or (
            kind == 4 and name in TV_ENTRY_NAMES
        ):
            if _sequence(data.get("options", [])):
                raise DiscordHttpPayloadError
            context = _integer(payload.get("context", 0))
            launch_guild = _optional_snowflake(payload.get("guild_id"))
            if context == 0 and launch_guild is not None:
                _requester(payload)
            elif context in {1, 2} and launch_guild is None:
                # A signed DM can receive private guidance but can never launch.
                _snowflake(_mapping(payload.get("user")).get("id"))
            else:
                raise DiscordHttpPayloadError
            return ActivityLaunch(application_id, launch_guild, channel_id, channel_type)

    button_id = data.get("custom_id")
    if (
        interaction_type == _MESSAGE_COMPONENT
        and isinstance(button_id, str)
        and button_id.startswith(TV_BUTTON_PREFIX)
    ):
        denial = tv_join_denial(button_id, received_at=received_at)
        if denial is not None:
            raise _InvalidTvInvitation(denial)
        try:
            if (
                channel_type != 0
                or _integer(payload.get("context", 0)) != 0
                or _integer(data.get("component_type")) != _BUTTON_COMPONENT
            ):
                raise DiscordHttpPayloadError
            _requester(payload)
            guild_id = _snowflake(payload.get("guild_id"))
            _require_tv_invitation(
                _mapping(payload.get("message")),
                custom_id=button_id,
                application_id=application_id,
                guild_id=guild_id,
                channel_id=channel_id,
            )
        except DiscordHttpPayloadError:
            raise _InvalidTvInvitation from None
        return ActivityLaunch(application_id, guild_id, channel_id, channel_type)

    guild_id = _snowflake(payload.get("guild_id"))
    requester_id, username, display_name, permissions = _requester(payload)
    if interaction_type == _APPLICATION_COMMAND:
        return _parse_command(
            data,
            interaction_id=interaction_id,
            application_id=application_id,
            guild_id=guild_id,
            channel_id=channel_id,
            channel_type=channel_type,
            parent_channel_id=parent_channel_id,
            requester_id=requester_id,
            username=username,
            display_name=display_name,
            permissions=permissions,
            received_at=received_at,
        )
    custom_id = _text(data.get("custom_id"))
    if custom_id.startswith(FOLLOW_UP_CUSTOM_ID_PREFIX):
        return _parse_follow_up(
            data,
            _mapping(payload.get("message")),
            interaction_id=interaction_id,
            application_id=application_id,
            guild_id=guild_id,
            channel_id=channel_id,
            channel_type=channel_type,
            requester_id=requester_id,
            username=username,
            display_name=display_name,
            permissions=permissions,
            received_at=received_at,
            is_modal=interaction_type == _MODAL_SUBMIT,
            custom_id=custom_id,
        )
    if interaction_type == _MODAL_SUBMIT:
        raise DiscordHttpPayloadError
    return _parse_component(
        payload,
        data,
        interaction_id=interaction_id,
        application_id=application_id,
        guild_id=guild_id,
        channel_id=channel_id,
        channel_type=channel_type,
        parent_channel_id=parent_channel_id,
        requester_id=requester_id,
        username=username,
        display_name=display_name,
        permissions=permissions,
        received_at=received_at,
    )


def has_tv_join_button(components: object, custom_id: str) -> bool:
    """Match the single enabled action sent by the scheduled broadcast publisher."""
    try:
        rows = _sequence(components)
        if len(rows) != 1:
            return False
        row = _mapping(rows[0])
        buttons = _sequence(row.get("components"))
        if _integer(row.get("type")) != _ACTION_ROW_COMPONENT or len(buttons) != 1:
            return False
        button = _mapping(buttons[0])
        return (
            _integer(button.get("type")) == _BUTTON_COMPONENT
            and _integer(button.get("style")) == ButtonStyle.primary.value
            and button.get("custom_id") == custom_id
            and button.get("label") == TV_JOIN_LABEL
            and button.get("disabled", False) is False
            and button.get("url") is None
            and button.get("sku_id") is None
        )
    except DiscordHttpPayloadError:
        return False


def _require_tv_invitation(
    message: Mapping[str, object],
    *,
    custom_id: str,
    application_id: str,
    guild_id: str,
    channel_id: str,
) -> None:
    _snowflake(message.get("id"))
    author = _mapping(message.get("author"))
    if (
        _integer(message.get("type")) != 0
        or _snowflake(message.get("channel_id")) != channel_id
        or _optional_snowflake(message.get("guild_id")) not in (None, guild_id)
        or author.get("bot") is not True
        or _snowflake(author.get("id")) != application_id
        or _optional_snowflake(message.get("application_id")) not in (None, application_id)
        or message.get("webhook_id") is not None
        or message.get("interaction_metadata") is not None
        or message.get("interaction") is not None
        or _integer(message.get("flags", 0)) & _INVALID_TV_MESSAGE_FLAGS
        or not has_tv_join_button(message.get("components"), custom_id)
    ):
        raise DiscordHttpPayloadError


def _parse_follow_up(
    data: Mapping[str, object],
    message: Mapping[str, object],
    *,
    interaction_id: str,
    application_id: str,
    guild_id: str,
    channel_id: str,
    channel_type: int | None,
    requester_id: str,
    username: str,
    display_name: str,
    permissions: int,
    received_at: datetime,
    is_modal: bool,
    custom_id: str,
) -> DiscordFollowUpOperation:
    try:
        binding = FollowUpCustomId.parse(custom_id, modal=is_modal)
    except ValueError:
        raise DiscordHttpPayloadError from None
    _snowflake(message.get("id"))
    author = _mapping(message.get("author"))
    # Discord routes the signed interaction to the publishing application. The
    # component binds the actual Bot user because its ID may differ from the app's.
    if (
        _snowflake(message.get("channel_id")) != channel_id
        or _snowflake(author.get("id")) != binding.author_id
        or author.get("bot") is not True
        or message.get("webhook_id") is not None
        or not _has_enabled_button(message, binding.encode())
    ):
        raise DiscordHttpPayloadError
    if not is_modal and _integer(data.get("component_type")) != _BUTTON_COMPONENT:
        raise DiscordHttpPayloadError
    question = None
    pending_attachments: tuple[PendingDiscordImage, ...] | None = ()
    if is_modal:
        value, pending_attachments = _parse_follow_up_modal(data)
        if value.strip() and len(value) <= 1_000:
            question = value
    return DiscordFollowUpOperation(
        interaction_id=interaction_id,
        application_id=application_id,
        guild_id=guild_id,
        channel_id=channel_id,
        channel_type=channel_type,
        requester_id=requester_id,
        requester_username=username,
        requester_display_name=display_name,
        may_post=(
            bool(permissions & _ADMINISTRATOR_PERMISSION)
            or permissions & _VIEW_AND_SEND_MESSAGES_PERMISSIONS
            == _VIEW_AND_SEND_MESSAGES_PERMISSIONS
        ),
        received_at=received_at,
        binding=binding,
        is_modal=is_modal,
        question=question,
        pending_attachments=pending_attachments,
    )


def _parse_follow_up_modal(
    data: Mapping[str, object],
) -> tuple[str, tuple[PendingDiscordImage, ...] | None]:
    labels = _sequence(data.get("components"))
    fields: dict[str, Mapping[str, object]] = {}
    for label in labels:
        component = _parse_modal_label(label)
        field = _text(component.get("custom_id"))
        if field not in {FOLLOW_UP_QUESTION_FIELD, _FOLLOW_UP_IMAGES_FIELD} or field in fields:
            raise DiscordHttpPayloadError
        fields[field] = component
    text_input = fields.get(FOLLOW_UP_QUESTION_FIELD)
    if text_input is None:
        raise DiscordHttpPayloadError
    question = _parse_modal_text(text_input, field=FOLLOW_UP_QUESTION_FIELD)

    upload = fields.get(_FOLLOW_UP_IMAGES_FIELD)
    if upload is None:
        # A form opened before the upload field was added remains valid.
        return question, ()
    if _integer(upload.get("type")) != _FILE_UPLOAD_COMPONENT:
        raise DiscordHttpPayloadError
    attachment_ids = tuple(_snowflake(value) for value in _sequence(upload.get("values")))
    try:
        return question, _parse_resolved_images(data, attachment_ids)
    except _DiscordHttpAttachmentMetadataError:
        return question, None


def _has_enabled_button(message: Mapping[str, object], custom_id: str) -> bool:
    count = 0
    for raw_row in _sequence(message.get("components")):
        row = _mapping(raw_row)
        if _integer(row.get("type")) != _ACTION_ROW_COMPONENT:
            continue
        for raw_component in _sequence(row.get("components")):
            component = _mapping(raw_component)
            if (
                component.get("custom_id") == custom_id
                and _integer(component.get("type")) == _BUTTON_COMPONENT
                and component.get("disabled", False) is False
            ):
                count += 1
    return count == 1


def _parse_student_gacha(
    raw_body: bytes,
    *,
    received_at: datetime,
) -> DiscordHttpPing | DiscordStudentGachaOperation:
    payload = _decode_verified_payload(raw_body)
    interaction_type = _integer(payload.get("type"))
    if interaction_type == _PING:
        return DiscordHttpPing(received_at=received_at)
    if interaction_type not in {_MESSAGE_COMPONENT, _MODAL_SUBMIT}:
        raise DiscordHttpPayloadError
    is_modal = interaction_type == _MODAL_SUBMIT
    data = _mapping(payload.get("data"))
    custom_id = _text(data.get("custom_id"))
    normal_prefix, ticket_prefix = (
        (STUDENT_GACHA_MODAL_PREFIX, STUDENT_GACHA_TICKET_MODAL_PREFIX)
        if is_modal
        else (STUDENT_GACHA_BUTTON_PREFIX, STUDENT_GACHA_TICKET_BUTTON_PREFIX)
    )
    performer_ticket = custom_id.startswith(ticket_prefix)
    prefix = ticket_prefix if performer_ticket else normal_prefix
    binding = custom_id.removeprefix(prefix)
    if binding == custom_id:
        raise DiscordHttpPayloadError
    teacher_name = None
    performer = None
    revenge = False
    if is_modal:
        if STUDENT_GACHA_OFFER_ID.fullmatch(binding) is None:
            raise DiscordHttpPayloadError
        offer_id = binding
        components = _sequence(data.get("components"))
        if len(components) not in ((2, 3, 4) if performer_ticket else (1,)):
            raise DiscordHttpPayloadError
        teacher_name = _parse_teacher_name(components[1 if performer_ticket else 0])
        if performer_ticket:
            performer = _parse_gacha_performer(components[0])
            if len(components) > 2:
                revenge = _parse_gacha_revenge(components[2:])
    else:
        button = STUDENT_GACHA_OFFER_BUTTON.fullmatch(binding)
        if _integer(data.get("component_type")) != _BUTTON_COMPONENT or button is None:
            raise DiscordHttpPayloadError
        offer_id = button.group(1)
    message = _mapping(payload.get("message"))
    channel_id = _snowflake(payload.get("channel_id"))
    if _snowflake(message.get("channel_id")) != channel_id:
        raise DiscordHttpPayloadError
    channel_type, _ = _channel_context(payload, channel_id=channel_id)
    member = _mapping(payload.get("member"))
    user = _mapping(member.get("user"))
    return DiscordStudentGachaOperation(
        interaction_id=_snowflake(payload.get("id")),
        application_id=_snowflake(payload.get("application_id")),
        guild_id=_snowflake(payload.get("guild_id")),
        channel_id=channel_id,
        channel_type=channel_type,
        requester_id=_snowflake(user.get("id")),
        offer_id=offer_id,
        message_id=_snowflake(message.get("id")),
        message_author_id=_snowflake(_mapping(message.get("author")).get("id")),
        received_at=received_at,
        teacher_name=teacher_name,
        is_modal=is_modal,
        performer_ticket=performer_ticket,
        performer=performer,
        revenge=revenge,
    )


def _parse_teacher_name(component: object) -> str | None:
    value = _parse_modal_text(_parse_modal_label(component), field=_STUDENT_GACHA_TEACHER_FIELD)
    try:
        return normalize_teacher_name(value)
    except ValueError:
        # A legitimate user's input error should receive an ephemeral callback.
        return None


def _parse_gacha_performer(component: object) -> ParticipantSlot:
    select = _parse_modal_label(component)
    if (
        _integer(select.get("type")) != _STRING_SELECT_COMPONENT
        or select.get("custom_id") != _STUDENT_GACHA_PERFORMER_FIELD
    ):
        raise DiscordHttpPayloadError
    values = _sequence(select.get("values"))
    if len(values) != 1:
        raise DiscordHttpPayloadError
    try:
        return ParticipantSlot(_text(values[0]))
    except ValueError:
        raise DiscordHttpPayloadError from None


def _parse_gacha_revenge(components: tuple[object, ...]) -> bool:
    checkbox = _parse_modal_label(components[0])
    value = checkbox.get("value")
    if (
        _integer(checkbox.get("type")) != _CHECKBOX_COMPONENT
        or checkbox.get("custom_id") != _STUDENT_GACHA_REVENGE_FIELD
        or not isinstance(value, bool)
    ):
        raise DiscordHttpPayloadError
    if len(components) == 2:
        explanation = _mapping(components[1])
        if (
            _integer(explanation.get("type")) != _TEXT_DISPLAY_COMPONENT
            or _integer(explanation.get("id")) < 1
        ):
            raise DiscordHttpPayloadError
    return value


def _parse_modal_label(raw_label: object) -> Mapping[str, object]:
    label = _mapping(raw_label)
    if _integer(label.get("type")) != _LABEL_COMPONENT:
        raise DiscordHttpPayloadError
    return _mapping(label.get("component"))


def _parse_modal_text(text_input: Mapping[str, object], *, field: str) -> str:
    if (
        _integer(text_input.get("type")) != _TEXT_INPUT_COMPONENT
        or text_input.get("custom_id") != field
    ):
        raise DiscordHttpPayloadError
    value = text_input.get("value")
    if not isinstance(value, str):
        raise DiscordHttpPayloadError
    return value


def follow_up_modal_response(binding: FollowUpCustomId) -> ApiGatewayV2Response:
    """Collect the next question and optional images from the completion button."""

    return _json_response(
        200,
        {
            "type": 9,
            "data": {
                "custom_id": binding.encode(modal=True),
                "title": "更問する",
                "components": [
                    {
                        "type": _LABEL_COMPONENT,
                        "label": "追加の質問",
                        "component": {
                            "type": _TEXT_INPUT_COMPONENT,
                            "custom_id": FOLLOW_UP_QUESTION_FIELD,
                            "style": 2,
                            "required": True,
                            "min_length": 1,
                            "max_length": 1_000,
                        },
                    },
                    {
                        "type": _LABEL_COMPONENT,
                        "label": "画像 (任意)",
                        "description": _FOLLOW_UP_IMAGE_LIMITS,
                        "component": {
                            "type": _FILE_UPLOAD_COMPONENT,
                            "custom_id": _FOLLOW_UP_IMAGES_FIELD,
                            "min_values": 0,
                            "max_values": MAX_DEBATE_IMAGES,
                            "required": False,
                            "file_types": [".jpg", ".jpeg", ".png", ".webp"],
                        },
                    },
                ],
            },
        },
    )


def student_gacha_modal_response(
    offer_id: str,
    *,
    performer_ticket: bool = False,
    locked_performer: ParticipantSlot | None = None,
    locked_revenge: bool | None = None,
) -> ApiGatewayV2Response:
    """Open the modal directly in the button interaction's initial response."""

    components: list[dict[str, object]] = [
        {
            "type": _LABEL_COMPONENT,
            "label": "先生の名前",
            "description": "先生のサインをお願いしますっ\uff01",
            "component": {
                "type": _TEXT_INPUT_COMPONENT,
                "custom_id": _STUDENT_GACHA_TEACHER_FIELD,
                "style": 1,
                "required": True,
                "min_length": 1,
                "max_length": 24,
            },
        },
    ]
    if performer_ticket:
        options = [
            {"label": label, "value": slot.value, "default": slot == locked_performer}
            for slot, label in _STUDENT_GACHA_PERFORMER_LABELS.items()
            if locked_performer is None or slot == locked_performer
        ]
        components.insert(
            0,
            {
                "type": _LABEL_COMPONENT,
                "label": "着用者",
                "component": {
                    "type": _STRING_SELECT_COMPONENT,
                    "custom_id": _STUDENT_GACHA_PERFORMER_FIELD,
                    "required": True,
                    "min_values": 1,
                    "max_values": 1,
                    "options": options,
                },
            },
        )
        revenge: dict[str, object] = {
            "type": _LABEL_COMPONENT,
            "label": "リベンジガチャ",
            "component": {
                "type": _CHECKBOX_COMPONENT,
                "custom_id": _STUDENT_GACHA_REVENGE_FIELD,
                "default": locked_revenge is True,
            },
        }
        if locked_revenge is not None:
            revenge["description"] = "最初に選んだ設定で再開します。"
        components.append(revenge)
        components.append({"type": _TEXT_DISPLAY_COMPONENT, "content": _STUDENT_GACHA_REVENGE_HELP})
    prefix = STUDENT_GACHA_TICKET_MODAL_PREFIX if performer_ticket else STUDENT_GACHA_MODAL_PREFIX
    return _json_response(
        200,
        {
            "type": 9,
            "data": {
                "custom_id": prefix + offer_id,
                "title": STUDENT_GACHA_TICKET_LABEL if performer_ticket else "承認をお願いします!",
                "components": components,
            },
        },
    )


def student_gacha_response(
    operation: DiscordStudentGachaOperation,
    result: GachaInteractionResult,
) -> ApiGatewayV2Response:
    outcome = result.outcome
    if outcome is GachaInteractionOutcome.OPEN_MODAL:
        return student_gacha_modal_response(
            operation.offer_id,
            performer_ticket=operation.performer_ticket,
            locked_performer=result.locked_performer,
            locked_revenge=result.locked_revenge,
        )
    if result.warned_users is not None:
        owner, clicker = result.warned_users
        return _json_response(
            200,
            {
                "type": 4,
                "data": {
                    "content": (
                        f"今回の生徒募集は<@{owner}>先生だけができるんです\uff01"
                        f"<@{clicker}>先生は押しちゃダメですよっ\uff01"
                    ),
                    "allowed_mentions": {"parse": [], "users": [owner, clicker]},
                },
            },
        )
    content = {
        GachaInteractionOutcome.ACCEPTED: (
            "✅ リベンジガチャを受け付けました!"
            if operation.revenge
            else "✅ 生徒募集を受け付けました!"
        ),
        GachaInteractionOutcome.UNAVAILABLE: (
            "この募集ボタンは利用できません。最新の案内をご確認ください。"
        ),
        GachaInteractionOutcome.WRONG_OWNER: "この募集ボタンは対象の先生だけが使えます。",
        GachaInteractionOutcome.INVALID_TEACHER_NAME: (
            "先生の名前を１〜２４文字で入力してください。"
        ),
    }[outcome]
    return _json_response(
        200,
        {"type": 4, "data": {"content": content, "allowed_mentions": {"parse": []}, "flags": 64}},
    )


def pong_response() -> ApiGatewayV2Response:
    """Return Discord's required PONG callback with an explicit JSON content type."""

    return _json_response(200, {"type": _PING})


def error_response(error: DiscordHttpBoundaryError) -> ApiGatewayV2Response:
    """Map a content-free boundary error to its stable public status code."""

    if isinstance(error, _InvalidTvInvitation):
        return _ephemeral_response(error.guide)
    if isinstance(error, DiscordHttpAuthenticationError):
        public_code = "invalid_request_signature"
    elif isinstance(error, DiscordHttpPayloadTooLargeError):
        public_code = "request_too_large"
    else:
        public_code = "invalid_request"
    return _json_response(error.status_code, {"error": public_code})


def ingress_response(outcome: IngressOutcome, *, received_at: datetime) -> ApiGatewayV2Response:
    """Map a durable application result to one token-free ephemeral callback."""

    if outcome is IngressOutcome.RECHARGING:
        return _ephemeral_response(recharge_notice(received_at))
    content = {
        IngressOutcome.STARTING: (
            "\u2705 議論依頼を受け付けました。処理開始を準備しています。"
            "\n推定待ち時間: 通常は約1分以内。連続実行時はDiscordの制限により"
            "約5分かかる場合があります。"
            "\nチャンネルへ進行状況を表示します。"
        ),
        IngressOutcome.ACCEPTED: (
            "\u2705 議論依頼を受け付けました。\nチャンネルへ進行状況を表示します。"
        ),
        IngressOutcome.PENDING: (
            "議論依頼を受け付けました。処理開始までお待ちください。"
            "\nチャンネルへ進行状況を表示します。"
        ),
        IngressOutcome.RETRY_STARTING: (
            "\u23f3 再試行を受け付け、シッテムの箱を起動しています。"
            "\nチャンネルへ操作状況を表示します。"
        ),
        IngressOutcome.RETRY_ACCEPTED: (
            "\u2705 再試行を受け付けました。\nチャンネルへ操作状況を表示します。"
        ),
        IngressOutcome.CANCEL_STARTING: (
            "\u23f3 取り消しを受け付け、シッテムの箱を起動しています。"
            "\nチャンネルへ操作状況を表示します。"
        ),
        IngressOutcome.CANCEL_ACCEPTED: (
            "\u2705 取り消しを受け付けました。\nチャンネルへ操作状況を表示します。"
        ),
        IngressOutcome.COMPLETED: "この依頼はすでに処理を完了しています。",
        IngressOutcome.REJECTED: "この依頼は受け付けられませんでした。",
        IngressOutcome.TERMINAL_FAILED: "この依頼は処理期限内に開始できませんでした。",
        IngressOutcome.QUEUE_FULL: (
            "\u274c 現在20件の依頼が待機しています。\nしばらくしてから再実行してください。"
        ),
        IngressOutcome.INVALID_FOLLOW_UP_QUESTION: "追加の質問を1〜1,000文字で入力してください。",
        IngressOutcome.INVALID_FOLLOW_UP_ATTACHMENTS: (
            f"添付画像を確認してください。{_FOLLOW_UP_IMAGE_LIMITS}"
        ),
        IngressOutcome.NOT_ALLOWED: "この場所または操作では利用できません。",
    }[outcome]
    return _ephemeral_response(content)


def activity_response(*, allowed: bool) -> ApiGatewayV2Response:
    """Acknowledge the caller without sending a channel message."""
    if not allowed:
        return _ephemeral_response(TV_LAUNCH_GUIDE)
    return _json_response(200, {"type": InteractionResponseType.launch_activity.value})


def _ephemeral_response(content: str) -> ApiGatewayV2Response:
    return _json_response(
        200,
        {
            "data": {
                "allowed_mentions": {"parse": []},
                "content": content,
                "flags": 64,
            },
            "type": 4,
        },
    )


def ingress_unavailable_response() -> ApiGatewayV2Response:
    """Fail without claiming Discord acceptance when durable persistence is unknown."""

    return _json_response(503, {"error": "ingress_unavailable"})


def verified_ingress_unavailable_response() -> ApiGatewayV2Response:
    """Acknowledge a verified request without claiming durable acceptance."""

    return _json_response(
        200,
        {
            "data": {
                "allowed_mentions": {"parse": []},
                "content": (
                    "受付結果を時間内に確認できませんでした。"
                    "\nチャンネルに状態が表示されない場合のみ、もう一度実行してください。"
                ),
                "flags": 64,
            },
            "type": 4,
        },
    )


def _parse_command(
    data: Mapping[str, object],
    *,
    interaction_id: str,
    application_id: str,
    guild_id: str,
    channel_id: str,
    channel_type: int | None,
    parent_channel_id: str | None,
    requester_id: str,
    username: str,
    display_name: str,
    permissions: int,
    received_at: datetime,
) -> DiscordHttpOperation:
    if _integer(data.get("type")) != _CHAT_INPUT_COMMAND:
        raise DiscordHttpPayloadError
    command_name = _text(data.get("name"))
    if command_name != SHITTIM_COMMAND_NAME:
        raise DiscordHttpPayloadError
    options = _sequence(data.get("options"))
    if not 1 <= len(options) <= 4:
        raise DiscordHttpPayloadError
    by_name: dict[str, Mapping[str, object]] = {}
    for raw_option in options:
        option = _mapping(raw_option)
        name = _text(option.get("name"))
        if name not in {"question", "image1", "image2", "image3"} or name in by_name:
            raise DiscordHttpPayloadError
        by_name[name] = option
    question_option = by_name.get("question")
    if question_option is None or _integer(question_option.get("type")) != _STRING_OPTION:
        raise DiscordHttpPayloadError
    question = _text(question_option.get("value"))
    attachment_ids: list[str] = []
    for name in ("image1", "image2", "image3"):
        option = by_name.get(name)
        if option is None:
            continue
        if _integer(option.get("type")) != 11:
            raise DiscordHttpPayloadError
        attachment_ids.append(_snowflake(option.get("value")))
    pending = _parse_resolved_images(data, tuple(attachment_ids))
    try:
        return DiscordHttpOperation(
            interaction_id=interaction_id,
            operation_id=interaction_id,
            kind=IngressKind.NEW_DEBATE,
            application_id=application_id,
            guild_id=guild_id,
            channel_id=channel_id,
            channel_type=channel_type,
            parent_channel_id=parent_channel_id,
            requester_id=requester_id,
            requester_username=username,
            requester_display_name=display_name,
            can_manage_messages=bool(permissions & _MANAGE_MESSAGES_PERMISSION),
            received_at=received_at,
            command_name=command_name,
            question=question,
            pending_attachments=pending,
        )
    except TypeError, ValueError:
        raise DiscordHttpPayloadError from None


def _parse_resolved_images(
    data: Mapping[str, object], attachment_ids: tuple[str, ...]
) -> tuple[PendingDiscordImage, ...]:
    if not attachment_ids:
        return ()
    if len(attachment_ids) > MAX_DEBATE_IMAGES or len(set(attachment_ids)) != len(attachment_ids):
        raise DiscordHttpPayloadError
    resolved = _mapping(_mapping(data.get("resolved")).get("attachments"))
    return tuple(
        _parse_resolved_image(_mapping(resolved.get(attachment_id)), attachment_id)
        for attachment_id in attachment_ids
    )


def _parse_resolved_image(
    attachment: Mapping[str, object], attachment_id: str
) -> PendingDiscordImage:
    if _text(attachment.get("id")) != attachment_id:
        raise DiscordHttpPayloadError
    url = _text(attachment.get("url"))
    try:
        location = urlsplit(url)
        parts = location.path.split("/")
        if (
            location.scheme != "https"
            or location.hostname != "cdn.discordapp.com"
            or location.username is not None
            or location.password is not None
            or location.port not in (None, 443)
            or location.fragment
            or len(parts) != 5
            or parts[1] not in {"attachments", "ephemeral-attachments"}
            or parts[3] != attachment_id
            or not parts[2].isdecimal()
            or not parts[4]
        ):
            raise ValueError("invalid image source")
    except ValueError:
        raise DiscordHttpPayloadError from None

    content_type = attachment.get("content_type")
    if not isinstance(content_type, str):
        raise _DiscordHttpAttachmentMetadataError
    width = attachment.get("width")
    height = attachment.get("height")
    try:
        return PendingDiscordImage(
            attachment_id=str(uuid5(NAMESPACE_URL, "discord-attachment:" + attachment_id)),
            discord_attachment_id=attachment_id,
            content_type=content_type,
            size_bytes=_integer(attachment.get("size")),
            url=url,
            width=None if width is None else _integer(width),
            height=None if height is None else _integer(height),
        )
    except ValueError:
        raise _DiscordHttpAttachmentMetadataError from None


def _parse_component(
    payload: Mapping[str, object],
    data: Mapping[str, object],
    *,
    interaction_id: str,
    application_id: str,
    guild_id: str,
    channel_id: str,
    channel_type: int | None,
    parent_channel_id: str | None,
    requester_id: str,
    username: str,
    display_name: str,
    permissions: int,
    received_at: datetime,
) -> DiscordHttpOperation:
    if _integer(data.get("component_type")) != _BUTTON_COMPONENT:
        raise DiscordHttpPayloadError
    custom_id = _text(data.get("custom_id"))
    try:
        panel_id = PanelCustomId.parse(custom_id)
        expected_attempt_id = panel_id.expected_attempt_id()
    except ValueError:
        raise DiscordHttpPayloadError from None
    kind = IngressKind.CANCEL if panel_id.action is PanelAction.CANCEL else IngressKind.RETRY
    message = _mapping(payload.get("message"))
    source_message_id = _snowflake(message.get("id"))
    try:
        return DiscordHttpOperation(
            interaction_id=interaction_id,
            operation_id=panel_id.operation_id,
            kind=kind,
            application_id=application_id,
            guild_id=guild_id,
            channel_id=channel_id,
            channel_type=channel_type,
            parent_channel_id=parent_channel_id,
            requester_id=requester_id,
            requester_username=username,
            requester_display_name=display_name,
            can_manage_messages=bool(permissions & _MANAGE_MESSAGES_PERMISSION),
            received_at=received_at,
            debate_id=panel_id.debate_id,
            expected_attempt_id=expected_attempt_id,
            custom_id=custom_id,
            source_message_id=source_message_id,
            source_thread_id=channel_id,
        )
    except TypeError, ValueError:
        raise DiscordHttpPayloadError from None


def _requester(payload: Mapping[str, object]) -> tuple[str, str, str, int]:
    member = _mapping(payload.get("member"))
    user = _mapping(member.get("user"))
    requester_id = _snowflake(user.get("id"))
    username = _text(user.get("username"))
    global_name = _optional_text(user.get("global_name"))
    nickname = _optional_text(member.get("nick"))
    raw_permissions = _text(member.get("permissions"))
    if not raw_permissions.isascii() or not raw_permissions.isdecimal():
        raise DiscordHttpPayloadError
    try:
        permissions = int(raw_permissions)
    except ValueError:
        raise DiscordHttpPayloadError from None
    return requester_id, username, nickname or global_name or username, permissions


def _channel_context(
    payload: Mapping[str, object],
    *,
    channel_id: str,
) -> tuple[int | None, str | None]:
    raw_channel = payload.get("channel")
    if raw_channel is None:
        return None, None
    channel = _mapping(raw_channel)
    if _snowflake(channel.get("id")) != channel_id:
        raise DiscordHttpPayloadError
    channel_type = _integer(channel.get("type"))
    if not 0 <= channel_type <= 255:
        raise DiscordHttpPayloadError
    parent_channel_id = _optional_snowflake(channel.get("parent_id"))
    return channel_type, parent_channel_id


def _mapping(value: object, *, authentication: bool = False) -> Mapping[str, object]:
    if not isinstance(value, Mapping):
        if authentication:
            raise DiscordHttpAuthenticationError
        raise DiscordHttpPayloadError
    return cast(Mapping[str, object], value)


def _sequence(value: object) -> tuple[object, ...]:
    if not isinstance(value, list):
        raise DiscordHttpPayloadError
    return tuple(value)


def _integer(value: object) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise DiscordHttpPayloadError
    return value


def _text(value: object) -> str:
    if not isinstance(value, str) or not value.strip():
        raise DiscordHttpPayloadError
    return value


def _optional_text(value: object) -> str | None:
    if value is None:
        return None
    return _text(value)


def _snowflake(value: object) -> str:
    text = _text(value)
    if not text.isascii() or not text.isdecimal():
        raise DiscordHttpPayloadError
    try:
        numeric = int(text)
    except ValueError:
        raise DiscordHttpPayloadError from None
    if not 0 < numeric < 2**64:
        raise DiscordHttpPayloadError
    return text


def _optional_snowflake(value: object) -> str | None:
    if value is None:
        return None
    return _snowflake(value)


def _unique_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result: dict[str, object] = {}
    for name, value in pairs:
        if name in result:
            raise DiscordHttpPayloadError
        result[name] = value
    return result


def _reject_json_constant(value: str) -> object:
    del value
    raise DiscordHttpPayloadError


def _json_response(status_code: int, payload: Mapping[str, object]) -> ApiGatewayV2Response:
    return ApiGatewayV2Response(
        status_code=status_code,
        body=json.dumps(payload, ensure_ascii=False, separators=(",", ":"), sort_keys=True),
    )


__all__ = (
    "DISCORD_HTTP_MAX_BASE64_BODY_CHARACTERS",
    "DISCORD_HTTP_MAX_RAW_BODY_BYTES",
    "DISCORD_SIGNATURE_REPLAY_TOLERANCE",
    "ApiGatewayV2Response",
    "DiscordHttpAuthenticationError",
    "DiscordHttpBoundary",
    "DiscordHttpBoundaryError",
    "DiscordHttpPayloadError",
    "DiscordHttpPayloadTooLargeError",
    "DiscordHttpReception",
    "DiscordPublicKeyError",
    "DiscordRequestVerifier",
    "DiscordSignedHttpRequest",
    "activity_response",
    "error_response",
    "extract_api_gateway_v2_request",
    "has_tv_join_button",
    "ingress_response",
    "ingress_unavailable_response",
    "parse_verified_interaction",
    "pong_response",
    "verified_ingress_unavailable_response",
)
