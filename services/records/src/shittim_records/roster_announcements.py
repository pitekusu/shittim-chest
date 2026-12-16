# SPDX-License-Identifier: MIT
"""Publish a verified live roster change once, without accepting Discord text or routing."""

from __future__ import annotations

import base64
import hashlib
import json
import logging
import os
import re
from collections.abc import Mapping
from datetime import UTC, datetime
from typing import TYPE_CHECKING

import boto3
from shittim_chest.adapters.assets.student_gacha import ROSTER_KEY
from shittim_chest.adapters.discord.announcements import (
    AnnouncementError,
    announcement_nonce,
    create_discord_client,
    resolve_target_channel,
)
from shittim_chest.application.roster_announcement import roster_announcement
from shittim_chest.student_roster import MAX_ROSTER_BYTES

from shittim_records.discord_announcements import (
    SDK_CONFIG,
    DynamoAnnouncementReceipts,
    deliver_once,
    load_discord_config,
)

if TYPE_CHECKING:
    from mypy_boto3_s3.client import S3Client
    from mypy_boto3_s3.type_defs import GetObjectOutputTypeDef

LOGGER = logging.getLogger(__name__)
RECEIPTS_PK = "GACHA#ROSTER#ANNOUNCEMENTS"


def _version(value: object) -> str:
    if (
        not isinstance(value, str)
        or not 1 <= len(value.encode("utf-8")) <= 1024
        or not value.isprintable()
        or value == "null"
    ):
        raise AnnouncementError("invalid_roster_version")
    return value


def _read(response: GetObjectOutputTypeDef, version: str) -> bytes:
    body = response["Body"]
    try:
        if (
            response.get("VersionId") != version
            or response.get("ContentType") != "application/json"
            or not 1 <= response.get("ContentLength", 0) <= MAX_ROSTER_BYTES
            or response.get("ChecksumType") != "FULL_OBJECT"
        ):
            raise AnnouncementError("invalid_roster_object")
        content = body.read(MAX_ROSTER_BYTES + 1)
    finally:
        body.close()
    if len(content) != response["ContentLength"] or base64.b64encode(
        hashlib.sha256(content).digest()
    ).decode("ascii") != response.get("ChecksumSHA256"):
        raise AnnouncementError("invalid_roster_checksum")
    return content


def _renames(encoded: str | None) -> tuple[tuple[str, str], ...]:
    if encoded is None:
        return ()
    pairs = json.loads(base64.b64decode(encoded, validate=True).decode("utf-8"))
    if not isinstance(pairs, list) or not all(
        isinstance(pair, list) and len(pair) == 2 and all(isinstance(name, str) for name in pair)
        for pair in pairs
    ):
        raise AnnouncementError("invalid_roster_renames")
    return tuple((old, new) for old, new in pairs)


def _publish(event: Mapping[str, str]) -> str:
    if (
        not isinstance(event, Mapping)
        or set(event) != {"version", "sha256", "commit"}
        or not all(isinstance(value, str) for value in event.values())
        or not re.fullmatch("[0-9a-f]{64}", event["sha256"])
        or not re.fullmatch("[0-9a-f]{40}", event["commit"])
    ):
        raise AnnouncementError("invalid_roster_event")
    version = _version(event["version"])
    bucket = os.environ["MEDIA_BUCKET_NAME"]
    s3: S3Client = boto3.client("s3", config=SDK_CONFIG)
    # Omitting VersionId is intentional: a delayed invocation must never announce a stale version.
    current = s3.get_object(Bucket=bucket, Key=ROSTER_KEY, ChecksumMode="ENABLED")
    after = _read(current, version)
    metadata = current.get("Metadata", {})
    if (
        metadata.get("source-commit") != event["commit"]
        or hashlib.sha256(after).hexdigest() != event["sha256"]
    ):
        raise AnnouncementError("roster_release_mismatch")
    if "previous-version" not in metadata:
        # First publication or a legacy version without an immutable comparison baseline.
        return "unchanged"
    store = DynamoAnnouncementReceipts(
        boto3.client("dynamodb", config=SDK_CONFIG),
        os.environ["STATISTICS_TABLE_NAME"],
        RECEIPTS_PK,
    )
    receipt = store.load(version)
    if receipt is not None and receipt.state == "sent":
        return "already_posted"
    previous = _version(
        base64.b64decode(metadata["previous-version"], validate=True).decode("utf-8")
    )
    if previous == version:
        raise AnnouncementError("invalid_roster_baseline")
    before = _read(
        s3.get_object(Bucket=bucket, Key=ROSTER_KEY, VersionId=previous, ChecksumMode="ENABLED"),
        previous,
    )
    content = roster_announcement(before, after, renames=_renames(metadata.get("renames")))
    if content is None:
        return "unchanged"
    runtime, token = load_discord_config(
        boto3.client("ssm", config=SDK_CONFIG), os.environ["SHITTIM_RUNTIME_CONFIG_PARAMETER"]
    )
    with create_discord_client(token) as discord:
        target = resolve_target_channel(discord, runtime, channel_name="tic-disorders")
        if s3.head_object(Bucket=bucket, Key=ROSTER_KEY).get("VersionId") != version:
            raise AnnouncementError("roster_no_longer_current")
        state = deliver_once(
            store,
            discord,
            target,
            key=version,
            require_nonce=True,
            receipt=receipt,
            content=content,
            nonce=announcement_nonce(f"roster-{hashlib.sha256(version.encode()).hexdigest()}"),
            now=datetime.now(UTC),
        )
    if state not in {"posted_and_verified", "already_posted"}:
        raise AnnouncementError("roster_announcement_not_verified")
    return state


def handler(event: Mapping[str, str], _context: object) -> dict[str, str]:
    for name in ("boto3", "botocore", "httpx", "httpcore"):
        logging.getLogger(name).setLevel(logging.WARNING)
    try:
        return {"state": _publish(event)}
    except Exception as error:
        category = error.category if isinstance(error, AnnouncementError) else type(error).__name__
        LOGGER.error("roster_announcement_failed category=%s", category)
        raise RuntimeError("ROSTER_ANNOUNCEMENT_FAILED") from None
