"""Announce a readable weekly MomoTalk once, using the manual announcement gateway."""

import logging
import os
from collections.abc import Mapping
from datetime import UTC, date, datetime, time, timedelta
from typing import TYPE_CHECKING, Any

import boto3
import httpx
from shittim_chest.adapters.discord.announcements import (
    AnnouncementError,
    announcement_fingerprint,
    announcement_nonce,
    create_discord_client,
    resolve_target_channel,
)
from shittim_chest.adapters.dynamodb.codec import marshal_item, unmarshal_item
from shittim_chest.application.discord import DiscordRuntimeConfig

from shittim_records.contracts import MomotalkWeek
from shittim_records.discord_announcements import (
    SDK_CONFIG,
    DynamoAnnouncementReceipts,
    deliver_once,
    load_discord_config,
)
from shittim_records.momotalk import TOKYO, MomotalkFailure, validate_week_id, week_for_schedule
from shittim_records.momotalk_adapters import WEEKS_PK, DynamoMomotalkStore

if TYPE_CHECKING:
    from mypy_boto3_dynamodb.client import DynamoDBClient

LOGGER = logging.getLogger(__name__)
RECEIPTS_PK = "MOMOTALK#ANNOUNCEMENTS"


class DynamoMomotalkAnnouncements(DynamoAnnouncementReceipts):
    def __init__(self, client: DynamoDBClient, table_name: str) -> None:
        super().__init__(client, table_name, RECEIPTS_PK)

    def readable(self, week_id: date, now: datetime) -> bool:
        expected = week_for_schedule(datetime.combine(week_id, time(18), TOKYO))
        if now < expected.publish_at:
            return False
        result = self.client.get_item(
            TableName=self.table_name,
            Key=marshal_item({"PK": WEEKS_PK, "SK": str(week_id)}),
            ProjectionExpression="#week",
            ExpressionAttributeNames={"#week": "week"},
            ConsistentRead=True,
        )
        if not result.get("Item"):
            return False
        week = MomotalkWeek.model_validate(unmarshal_item(result["Item"])["week"])
        if week != expected:
            raise AnnouncementError("momotalk_publication_invalid")
        # Use the read API's checkpoint validation, not just the saved ready flag.
        # Room contents stay in memory and are never included in the notice or logs.
        has_ready_room = False
        for page in self.client.get_paginator("query").paginate(
            TableName=self.table_name,
            KeyConditionExpression="PK = :pk",
            ExpressionAttributeValues=marshal_item({":pk": f"MOMOTALK#WEEK#{week_id}"}),
            ConsistentRead=True,
        ):
            for item in page.get("Items", []):
                try:
                    room = DynamoMomotalkStore.decode_room(unmarshal_item(item))
                except KeyError, ValueError, MomotalkFailure:
                    raise AnnouncementError("momotalk_publication_invalid") from None
                if room.week_id != week_id:
                    raise AnnouncementError("momotalk_publication_invalid")
                if room.state == "ready":
                    has_ready_room = True
        return has_ready_room


def announcement_content(week_id: date, public_hostname: str) -> str:
    if public_hostname != "shittim.pitekusu.dev":
        raise AnnouncementError("unexpected_records_hostname")
    # Include the week so content-based duplicate discovery never matches another week.
    return (
        "**新しいモモトークが公開されました!**\n\n"
        f"{week_id.year}年{week_id.month}月{week_id.day}日公開分\n"
        "アロナ・プラナ・安倍晋三AIの新しい会話をお楽しみください。\n\n"
        f"[モモトークを開く](https://{public_hostname}/momotalk)"
    )


def publish_announcement(
    store: DynamoMomotalkAnnouncements,
    discord: httpx.Client,
    runtime: DiscordRuntimeConfig,
    *,
    week_id: date,
    now: datetime,
    public_hostname: str,
) -> str:
    receipt = store.load(week_id)
    if receipt is not None and receipt.state == "sent":
        return "already_posted"
    if not store.readable(week_id, now):
        return "not_ready"
    target = resolve_target_channel(discord, runtime, channel_id=runtime.farewell_channel_id)
    content = announcement_content(week_id, public_hostname)
    if receipt is not None:
        # A send reserved before previews were enabled must recover its exact original body.
        url = f"https://{public_hostname}/momotalk"
        legacy = content.replace(f"({url})", f"(<{url}>)")
        if receipt.fingerprint == announcement_fingerprint(target, legacy):
            content = legacy
    nonce = announcement_nonce(f"momotalk-{week_id}")
    return deliver_once(
        store, discord, target, key=week_id, receipt=receipt, content=content, nonce=nonce, now=now
    )


def event_week(event: Mapping[str, Any], now: datetime) -> date:
    if event.get("source") == "aws.events" and event.get("detail-type") == "Scheduled Event":
        scheduled = datetime.fromisoformat(event["time"])
        if scheduled.tzinfo is None or not timedelta(0) <= now - scheduled <= timedelta(days=1):
            raise AnnouncementError("invalid_announcement_event")
        local = scheduled.astimezone(TOKYO)
        if local.weekday() != 6 or local.hour != 20 or local.minute != 0:
            raise AnnouncementError("invalid_announcement_event")
        return local.date()
    if event.get("source") == "shittim.momotalk" and set(event) == {"source", "weekId"}:
        return validate_week_id(event["weekId"])
    raise AnnouncementError("invalid_announcement_event")


def handler(event: Mapping[str, Any], _context: object) -> dict[str, str]:
    for name in ("boto3", "botocore", "httpx", "httpcore"):
        logging.getLogger(name).setLevel(logging.WARNING)
    try:
        now = datetime.now(UTC)
        week_id = event_week(event, now)
        store = DynamoMomotalkAnnouncements(
            boto3.client("dynamodb", config=SDK_CONFIG), os.environ["STATISTICS_TABLE_NAME"]
        )
        receipt = store.load(week_id)
        if receipt is not None and receipt.state == "sent":
            return {"state": "already_posted"}
        if not store.readable(week_id, now):
            return {"state": "not_ready"}
        runtime, token = load_discord_config(
            boto3.client("ssm", config=SDK_CONFIG), os.environ["SHITTIM_RUNTIME_CONFIG_PARAMETER"]
        )
        with create_discord_client(token) as discord:
            state = publish_announcement(
                store,
                discord,
                runtime,
                week_id=week_id,
                now=now,
                public_hostname=os.environ["RECORDS_PUBLIC_HOSTNAME"],
            )
        return {"state": state}
    except Exception as error:
        category = error.category if isinstance(error, AnnouncementError) else type(error).__name__
        LOGGER.error("momotalk_announcement_failed category=%s", category)
        raise RuntimeError("MOMOTALK_ANNOUNCEMENT_FAILED") from None
