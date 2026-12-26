# SPDX-License-Identifier: MIT
"""Durable Discord announcements shared by Records publishers."""

import re
from dataclasses import dataclass
from datetime import UTC, date, datetime
from typing import TYPE_CHECKING, Literal

import httpx
from botocore.config import Config
from shittim_chest.adapters.discord.announcements import (
    RECENT_MESSAGE_LIMIT,
    AnnouncementError,
    AnnouncementTarget,
    announcement_banner,
    announcement_fingerprint,
    find_existing_announcement,
    post_announcement,
    request_json,
    require_snowflake,
    verify_posted_announcement,
)
from shittim_chest.adapters.dynamodb.codec import marshal_item, unmarshal_item
from shittim_chest.application.discord import DiscordRuntimeConfig
from shittim_chest.config.models import parse_discord_runtime_config
from shittim_chest.config.status_publisher import MODERATOR_TOKEN_PARAMETER

if TYPE_CHECKING:
    from mypy_boto3_dynamodb.client import DynamoDBClient
    from mypy_boto3_ssm.client import SSMClient

SDK_CONFIG = Config(
    connect_timeout=5,
    read_timeout=10,
    retries={"total_max_attempts": 1, "mode": "standard"},
)


@dataclass(frozen=True, slots=True)
class Receipt:
    fingerprint: str
    state: Literal["attempted", "sent"]
    attempted_at: datetime | None = None


class DynamoAnnouncementReceipts:
    """Persist one content-free send attempt per publication in a dedicated partition."""

    def __init__(self, client: DynamoDBClient, table_name: str, partition: str) -> None:
        self.client = client
        self.table_name = table_name
        self.partition = partition

    def load(self, key: date | str) -> Receipt | None:
        result = self.client.get_item(
            TableName=self.table_name,
            Key=marshal_item({"PK": self.partition, "SK": str(key)}),
            ConsistentRead=True,
        )
        if not result.get("Item"):
            return None
        item = unmarshal_item(result["Item"])
        fingerprint = item.get("fingerprint")
        state = item.get("state")
        if (
            item.get("schema_version") != 1
            or not isinstance(fingerprint, str)
            or re.fullmatch(r"[0-9a-f]{64}", fingerprint) is None
            or state not in ("attempted", "sent")
        ):
            raise AnnouncementError("announcement_receipt_invalid")
        stamp = item.get("attempted_at")
        return Receipt(
            fingerprint,
            "sent" if state == "sent" else "attempted",
            datetime.fromisoformat(stamp) if isinstance(stamp, str) else None,
        )

    def reserve(self, key: date | str, fingerprint: str, now: datetime) -> bool:
        try:
            self.client.put_item(
                TableName=self.table_name,
                Item=marshal_item(
                    {
                        "PK": self.partition,
                        "SK": str(key),
                        "schema_version": 1,
                        "fingerprint": fingerprint,
                        "state": "attempted",
                        "attempted_at": now.astimezone(UTC).isoformat(),
                    }
                ),
                ConditionExpression="attribute_not_exists(PK)",
            )
        except self.client.exceptions.ConditionalCheckFailedException:
            return False
        return True

    def mark_sent(self, key: date | str, fingerprint: str, now: datetime) -> None:
        self.client.update_item(
            TableName=self.table_name,
            Key=marshal_item({"PK": self.partition, "SK": str(key)}),
            UpdateExpression="SET #state = :sent, verified_at = :now",
            ConditionExpression="fingerprint = :fingerprint AND #state = :attempted",
            ExpressionAttributeNames={"#state": "state"},
            ExpressionAttributeValues=marshal_item(
                {
                    ":fingerprint": fingerprint,
                    ":attempted": "attempted",
                    ":sent": "sent",
                    ":now": now.astimezone(UTC).isoformat(),
                }
            ),
        )


def _recover_by_nonce(discord: httpx.Client, target: AnnouncementTarget, nonce: str) -> str | None:
    # Public text may recur across roster versions. Only recover this reserved attempt.
    history = request_json(
        discord,
        "GET",
        f"/channels/{target.channel_id}/messages",
        params={"limit": str(RECENT_MESSAGE_LIMIT)},
    )
    if not isinstance(history, list):
        raise AnnouncementError("invalid_discord_response")
    for message in history:
        if (
            isinstance(message, dict)
            and message.get("nonce") == nonce
            and message.get("channel_id") == target.channel_id
            and isinstance(message.get("author"), dict)
            and message["author"].get("id") == target.bot_id
        ):
            return require_snowflake(message.get("id"))
    return None


def deliver_once(
    store: DynamoAnnouncementReceipts,
    discord: httpx.Client,
    target: AnnouncementTarget,
    *,
    key: date | str,
    receipt: Receipt | None,
    content: str,
    nonce: str,
    now: datetime,
    require_nonce: bool = False,
) -> str:
    """Recover a verified send from history, but never retry an ambiguous POST."""

    if receipt is not None and receipt.state == "sent":
        return "already_posted"
    fingerprint = announcement_fingerprint(target, content)
    if receipt is not None and receipt.fingerprint != fingerprint:
        raise AnnouncementError("announcement_id_reused_for_different_content_or_target")
    if require_nonce:
        existing = _recover_by_nonce(discord, target, nonce) if receipt is not None else None
    else:
        existing = find_existing_announcement(discord, target, content=content, nonce=nonce)
    if existing is not None:
        verify_posted_announcement(discord, target, existing, content)
        if receipt is None and not store.reserve(key, fingerprint, now):
            return "in_progress"
        store.mark_sent(key, fingerprint, now)
        return "already_posted"
    if receipt is not None:
        # The POST may have succeeded before a timeout. Keep the receipt indefinitely;
        # recent Discord history and enforce_nonce both have bounded deduplication windows.
        raise AnnouncementError("previous_send_attempt_exists_check_discord_before_retry")
    announcement_banner()
    if not store.reserve(key, fingerprint, now):
        return "in_progress"
    posted = post_announcement(discord, target, content=content, nonce=nonce)
    verify_posted_announcement(discord, target, posted, content)
    store.mark_sent(key, fingerprint, now)
    return "posted_and_verified"


def load_discord_config(client: SSMClient, runtime_name: str) -> tuple[DiscordRuntimeConfig, str]:
    if re.fullmatch(r"/shittim-chest/production/runtime/v[0-9]{4}", runtime_name) is None:
        raise AnnouncementError("invalid_runtime_parameter")
    parameter = client.get_parameter(Name=runtime_name, WithDecryption=True).get("Parameter", {})
    value = parameter.get("Value")
    if parameter.get("Name") != runtime_name or not isinstance(value, str) or not value:
        raise AnnouncementError("invalid_ssm_parameter")
    runtime, version = parse_discord_runtime_config(value)
    if runtime_name.rsplit("/", 1)[-1] != version:
        raise AnnouncementError("unexpected_runtime_version")
    parameter = client.get_parameter(Name=MODERATOR_TOKEN_PARAMETER, WithDecryption=True).get(
        "Parameter", {}
    )
    token = parameter.get("Value")
    if (
        parameter.get("Name") != MODERATOR_TOKEN_PARAMETER
        or not isinstance(token, str)
        or not token
        or token != token.strip()
        or "\r" in token
        or "\n" in token
    ):
        raise AnnouncementError("invalid_moderator_token")
    return runtime, token
