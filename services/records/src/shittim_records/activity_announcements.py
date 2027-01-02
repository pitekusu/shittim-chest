# SPDX-License-Identifier: MIT
"""Publish and retire a scheduled TV invitation without accepting routing or content."""

from __future__ import annotations

import json
import logging
import math
import os
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from time import sleep, time_ns
from typing import TYPE_CHECKING

import boto3
import httpx
from shittim_chest.adapters.discord.announcements import (
    AnnouncementError,
    AnnouncementTarget,
    announcement_fingerprint,
    announcement_nonce,
    create_discord_client,
    find_existing_announcement,
    request_json,
    require_object,
    require_snowflake,
    resolve_target_channel,
)
from shittim_chest.adapters.discord.status import discord_retry_after
from shittim_chest.adapters.discord_http import has_tv_join_button
from shittim_chest.adapters.dynamodb.codec import marshal_item, unmarshal_item
from shittim_chest.application.discord import DiscordBotSlot, sanitize_discord_model_text
from shittim_chest.application.discord_http import TV_JOIN_BUTTON_PREFIX, TV_JOIN_LABEL

from shittim_records.activity import NOTICE_MS, Episode, load_catalog
from shittim_records.discord_announcements import SDK_CONFIG, load_discord_config

if TYPE_CHECKING:
    from mypy_boto3_dynamodb.client import DynamoDBClient

LOGGER = logging.getLogger(__name__)
RECEIPTS_PK = "TV#ANNOUNCEMENTS"
MINUTE = 60_000
# Two four-second Discord calls (POST and readback) plus the final receipt write.
RETRY_RESERVE_MS = 10_000


def _now_ms() -> int:
    return time_ns() // 1_000_000


def _wait_until(target_ms: int) -> None:
    remaining = target_ms - _now_ms()
    if remaining > 2 * MINUTE:
        raise AnnouncementError("invalid_announcement_time")
    if remaining > 0:
        sleep(remaining / 1000)
    if _now_ms() < target_ms:
        raise AnnouncementError("announcement_clock_moved")


@dataclass(frozen=True, slots=True)
class Notice:
    start: int
    episode: Episode
    lead_in_ms: int = 0

    @property
    def end(self) -> int:
        return self.start + self.lead_in_ms + self.episode.durationMs

    @property
    def send_until(self) -> int:
        # The scheduler wakes one minute before the notice. Its two-minute
        # delivery window ends one minute after the planned send.
        return self.start - NOTICE_MS + MINUTE

    @property
    def key(self) -> dict[str, str]:
        return {"PK": RECEIPTS_PK, "SK": str(self.start)}

    @property
    def button(self) -> str:
        return f"{TV_JOIN_BUTTON_PREFIX}{self.start}:{self.end}"

    @property
    def poster(self) -> str:
        return f"https://shittim.pitekusu.dev/{self.episode.posterObjectKey}"

    def content(self, *, closed: bool) -> str:
        title = sanitize_discord_model_text(" ".join(self.episode.title.split()))
        headline = f"**アロプラ安倍ちゃんねる**\n<t:{self.start // 1000}:F> 放送「{title}」\n"
        if closed:
            return headline + "放送は終了しました。`/tv` のアーカイブからご覧ください。"
        return (
            headline + "「参加」を押すと、開始時刻に自動で再生します。\n"
            "通話は不要です。放送中でも途中から参加できます。"
        )

    def payload(self, *, closed: bool) -> dict[str, object]:
        button = {"type": 2, "style": 1, "custom_id": self.button, "label": TV_JOIN_LABEL}
        return {
            "content": self.content(closed=closed),
            "allowed_mentions": {"parse": []},
            "embeds": [{"image": {"url": self.poster}}],
            "components": [] if closed else [{"type": 1, "components": [button]}],
        }


def due_notice(event: Mapping[str, object]) -> tuple[Notice, bool] | None:
    stamp = event.get("time")
    if (
        set(event) != {"source", "time"}
        or event["source"] != "aws.scheduler"
        or not isinstance(stamp, str)
        or (scheduled := datetime.fromisoformat(stamp)).tzinfo is None
    ):
        raise AnnouncementError("invalid_announcement_event")
    at = int(scheduled.timestamp() * 1000)
    now = _now_ms()
    age = now - at
    # Allow delayed receipt checks and edits, even after the POST window closes.
    if not 0 <= age < 6 * MINUTE:
        return None
    # Scheduler has minute precision. Wake one minute before the target minute,
    # leaving time for routing checks without displaying a button before it works.
    minute = at // MINUTE + 1
    catalog = load_catalog()
    for slot in catalog.schedule:
        notice = Notice(slot.starts_at_ms, catalog.episode(slot), slot.leadInMs)
        if minute == (notice.start - NOTICE_MS) // MINUTE:
            return notice, False
        if minute == notice.end // MINUTE:
            return notice, True
    return None


def _is_closed(
    discord: httpx.Client, target: AnnouncementTarget, notice: Notice, message_id: str
) -> bool:
    message = require_object(
        request_json(discord, "GET", f"/channels/{target.channel_id}/messages/{message_id}")
    )
    author = require_object(message.get("author"))
    embeds = message.get("embeds")
    if (
        message.get("id") != message_id
        or message.get("channel_id") != target.channel_id
        or message.get("guild_id", target.guild_id) != target.guild_id
        or type(message.get("type")) is not int
        or message.get("type") != 0
        or message.get("webhook_id") is not None
        or author.get("id") != target.bot_id
        or author.get("bot") is not True
        or not isinstance(embeds, list)
        or len(embeds) != 1
        or require_object(require_object(embeds[0]).get("image")).get("url") != notice.poster
    ):
        raise AnnouncementError("post_verification_failed")
    components = message.get("components", [])
    if message.get("content") == notice.content(closed=True) and components == []:
        return True
    if message.get("content") != notice.content(closed=False) or not has_tv_join_button(
        components, notice.button
    ):
        raise AnnouncementError("post_verification_failed")
    return False


def _post(
    discord: httpx.Client,
    path: str,
    payload: dict[str, object],
    notice: Notice,
    context: object,
) -> str:
    # A 429 explicitly rejected this attempt. Any ambiguous outcome must go
    # through receipt recovery, never a second POST.
    response = discord.post(path, json=payload)
    if response.status_code == 429:
        delay = discord_retry_after(response)
        remaining = getattr(context, "get_remaining_time_in_millis", None)
        if delay is not None and callable(remaining):
            now = _now_ms()
            budget = min(notice.send_until - now, remaining() - RETRY_RESERVE_MS)
            if delay < budget / 1000:
                _wait_until(now + math.ceil(delay * 1000))
                if _now_ms() < notice.send_until and remaining() > RETRY_RESERVE_MS:
                    response = discord.post(path, json=payload)
    return require_snowflake(require_object(response.raise_for_status().json()).get("id"))


def deliver(
    database: DynamoDBClient,
    table: str,
    discord: httpx.Client,
    target: AnnouncementTarget,
    notice: Notice,
    *,
    receipt: Mapping[str, object],
    closed: bool,
    context: object,
) -> str:
    # Unlike permanent banner announcements, this one needs a short-lived, verified
    # message address to remove its button even after it scrolls out of recent history.
    address = marshal_item(notice.key)
    payload = notice.payload(closed=False)
    fingerprint = announcement_fingerprint(target, json.dumps(payload, sort_keys=True))
    nonce = announcement_nonce(f"tv-{notice.start}")
    path = f"/channels/{target.channel_id}/messages"
    if receipt:
        if receipt.get("fingerprint") != fingerprint:
            raise AnnouncementError("announcement_conflict")
        if receipt.get("closed") is True:
            return "already_closed"
        if "message_id" in receipt:
            message_id = require_snowflake(receipt["message_id"])
            if not closed:
                return "already_posted"
        else:
            # A POST may have succeeded before a timeout. Never repeat it.
            recovered = find_existing_announcement(
                discord, target, content=notice.content(closed=False), nonce=nonce
            )
            if recovered is None:
                raise AnnouncementError("announcement_unconfirmed")
            message_id = recovered
    else:
        _wait_until(notice.start - NOTICE_MS)
        if closed or _now_ms() >= notice.send_until:
            return "not_posted"
        try:
            database.put_item(
                TableName=table,
                Item=marshal_item(
                    {
                        **notice.key,
                        "fingerprint": fingerprint,
                        "expiresAt": notice.end // 1000 + 900,
                    }
                ),
                ConditionExpression="attribute_not_exists(PK)",
            )
        except database.exceptions.ConditionalCheckFailedException:
            return "in_progress"
        if not notice.start - NOTICE_MS <= _now_ms() < notice.send_until:
            return "not_posted"
        message_id = _post(
            discord, path, {**payload, "nonce": nonce, "enforce_nonce": True}, notice, context
        )

    if closed:
        _wait_until(notice.end)
    ended = _is_closed(discord, target, notice, message_id)
    if closed and not ended:
        discord.patch(f"{path}/{message_id}", json=notice.payload(closed=True)).raise_for_status()
        if not _is_closed(discord, target, notice, message_id):
            raise AnnouncementError("edit_verification_failed")
    if closed or ended:
        database.update_item(
            TableName=table,
            Key=address,
            UpdateExpression="SET #closed = :yes REMOVE message_id",
            ConditionExpression="fingerprint = :fingerprint",
            ExpressionAttributeNames={"#closed": "closed"},
            ExpressionAttributeValues=marshal_item({":fingerprint": fingerprint, ":yes": True}),
        )
        return "closed"
    database.update_item(
        TableName=table,
        Key=address,
        UpdateExpression="SET message_id = :id",
        ConditionExpression="fingerprint = :fingerprint AND attribute_not_exists(#closed)",
        ExpressionAttributeNames={"#closed": "closed"},
        ExpressionAttributeValues=marshal_item({":fingerprint": fingerprint, ":id": message_id}),
    )
    return "posted_and_verified"


def handler(event: Mapping[str, object], context: object) -> dict[str, str]:
    for name in ("boto3", "botocore", "httpx", "httpcore"):
        logging.getLogger(name).setLevel(logging.WARNING)
    try:
        due = due_notice(event)
        if due is None:
            return {"state": "not_due"}
        notice, closed = due
        database = boto3.client("dynamodb", config=SDK_CONFIG)
        table = os.environ["SESSION_TABLE_NAME"]
        item = database.get_item(
            TableName=table, Key=marshal_item(notice.key), ConsistentRead=True
        ).get("Item")
        if not item and (closed or _now_ms() >= notice.send_until):
            return {"state": "not_posted"}
        if os.environ["RECORDS_PUBLIC_HOSTNAME"] != "shittim.pitekusu.dev":
            raise AnnouncementError("unexpected_records_hostname")
        runtime, token = load_discord_config(
            boto3.client("ssm", config=SDK_CONFIG), os.environ["SHITTIM_RUNTIME_CONFIG_PARAMETER"]
        )
        with create_discord_client(token) as discord:
            discord.timeout = 4
            target = resolve_target_channel(
                discord, runtime, channel_id=runtime.farewell_channel_id
            )
            # The shared resolver also allows announcement channels. TV requires a
            # regular text channel and the exact author accepted by the signed ingress.
            channel = require_object(request_json(discord, "GET", f"/channels/{target.channel_id}"))
            if (
                target.bot_id != runtime.application_id_for(DiscordBotSlot.MODERATOR)
                or channel.get("id") != target.channel_id
                or channel.get("guild_id") != runtime.guild_id
                or type(channel.get("type")) is not int
                or channel.get("type") != 0
            ):
                raise AnnouncementError("invalid_tv_target")
            state = deliver(
                database,
                table,
                discord,
                target,
                notice,
                receipt=unmarshal_item(item) if item else {},
                closed=closed,
                context=context,
            )
        return {"state": state}
    except Exception as error:
        category = error.category if isinstance(error, AnnouncementError) else type(error).__name__
        LOGGER.error("activity_announcement_failed category=%s", category)
        raise RuntimeError("ACTIVITY_ANNOUNCEMENT_FAILED") from None
