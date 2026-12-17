# SPDX-License-Identifier: MIT
"""Publish an organization spend cutoff independently of any user's debate request."""

from __future__ import annotations

import logging
import os
from contextlib import suppress
from datetime import UTC, date, datetime, timedelta
from typing import TYPE_CHECKING

import boto3
from shittim_chest.adapters.discord.announcements import (
    AnnouncementError,
    announcement_nonce,
    create_discord_client,
    resolve_target_channel,
)
from shittim_chest.adapters.dynamodb.codec import marshal_item, unmarshal_item
from shittim_chest.adapters.dynamodb.ingress import spend_limit_key
from shittim_chest.application.openai_spend import SPEND_LIMIT_USD, recharge_notice, spend_period

from shittim_records.discord_announcements import (
    SDK_CONFIG,
    DynamoAnnouncementReceipts,
    deliver_once,
    load_discord_config,
)

if TYPE_CHECKING:
    from mypy_boto3_dynamodb.client import DynamoDBClient

    from shittim_records.cost_adapters import OpenAICostSource

LOGGER = logging.getLogger(__name__)
RECEIPTS_PK = "OPENAI_SPEND#ANNOUNCEMENTS"


def _reached_at(client: DynamoDBClient, table: str, now: datetime) -> datetime | None:
    key = spend_limit_key(now)
    response = client.get_item(TableName=table, Key=marshal_item(key), ConsistentRead=True)
    if "Item" not in response:
        return None
    item = unmarshal_item(response["Item"])
    stamp = item.get("reached_at")
    if (
        item.get("PK") != key["PK"]
        or item.get("SK") != key["SK"]
        or item.get("schema_version") != 1
        or not isinstance(stamp, str)
    ):
        raise AnnouncementError("spend_marker_invalid")
    reached = datetime.fromisoformat(stamp)
    if (
        reached.utcoffset() != timedelta(0)
        or reached > now
        or spend_period(reached) != spend_period(now)
    ):
        raise AnnouncementError("spend_marker_invalid")
    return reached


def check_spend(
    source: OpenAICostSource, client: DynamoDBClient, table: str, now: datetime
) -> bool:
    """Latch only a complete USD total. Corrections cannot re-open this cycle."""
    if _reached_at(client, table, now) is not None:
        return True
    period = spend_period(now)
    total = source.organization_spend(
        start=period.start, end=now.astimezone(UTC).date() + date.resolution
    )
    if total < SPEND_LIMIT_USD:
        return False
    # A concurrent poll may have won the race. Both can safely request delivery.
    with suppress(client.exceptions.ConditionalCheckFailedException):
        client.put_item(
            TableName=table,
            Item=marshal_item(
                {
                    **spend_limit_key(now),
                    "schema_version": 1,
                    "reached_at": now.astimezone(UTC).isoformat(),
                }
            ),
            ConditionExpression="attribute_not_exists(PK)",
        )
    return True


def notice_pending(client: DynamoDBClient, table: str, now: datetime) -> bool:
    receipt = DynamoAnnouncementReceipts(client, table, RECEIPTS_PK).load(spend_period(now).start)
    return receipt is None or receipt.state != "sent"


def _publish() -> str:
    now = datetime.now(UTC)
    client = boto3.client("dynamodb", config=SDK_CONFIG)
    reached = _reached_at(client, os.environ["SOURCE_TABLE_NAME"], now)
    if reached is None:
        return "not_reached"
    start = spend_period(reached).start
    store = DynamoAnnouncementReceipts(client, os.environ["STATISTICS_TABLE_NAME"], RECEIPTS_PK)
    receipt = store.load(start)
    if receipt is not None and receipt.state == "sent":
        return "already_posted"
    runtime, token = load_discord_config(
        boto3.client("ssm", config=SDK_CONFIG), os.environ["SHITTIM_RUNTIME_CONFIG_PARAMETER"]
    )
    with create_discord_client(token) as discord:
        target = resolve_target_channel(discord, runtime, channel_name="tic-disorders")
        now = datetime.now(UTC)
        if spend_period(now).start != start:
            return "expired"
        # Use the actual send day. Reconstruct the same text if recovery crosses UTC midnight.
        message_at = receipt.attempted_at if receipt is not None else now
        if message_at is None or not reached <= message_at <= now:
            raise AnnouncementError("spend_receipt_invalid")
        return deliver_once(
            store,
            discord,
            target,
            key=start,
            receipt=receipt,
            require_nonce=True,
            content=recharge_notice(message_at),
            nonce=announcement_nonce(f"openai-spend-{start}"),
            now=now,
        )


def handler(_event: object, _context: object) -> dict[str, str]:
    # An invocation supplies neither the destination, the spend decision nor message text.
    for name in ("boto3", "botocore", "httpx", "httpcore"):
        logging.getLogger(name).setLevel(logging.WARNING)
    try:
        return {"state": _publish()}
    except Exception as error:
        category = error.category if isinstance(error, AnnouncementError) else type(error).__name__
        LOGGER.error("spend_notice_failed category=%s", category)
        raise RuntimeError("SPEND_NOTICE_FAILED") from None
