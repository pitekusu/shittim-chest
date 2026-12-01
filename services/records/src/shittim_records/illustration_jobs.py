"""Durable publication handoff and single paid attempt per completed debate."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import logging
from datetime import UTC, datetime, timedelta
from functools import cached_property, lru_cache
from typing import TYPE_CHECKING

import boto3
from botocore.exceptions import ClientError
from shittim_chest.adapters.aws import SsmParameterReader
from shittim_chest.adapters.dynamodb.codec import marshal_item, unmarshal_item
from shittim_chest.adapters.dynamodb.serializer import DynamoItem
from shittim_chest.application import DebateSnapshot

from shittim_records.archive import ArchiveProjection
from shittim_records.contracts import ParticipantSlot
from shittim_records.lambda_support import SDK_CONFIG, environment, regional_s3_client
from shittim_records.projector import IllustrationInProgress
from shittim_records.winner_art_metadata import SEXUAL_MODERATION_FALLBACK, winner_art_size

if TYPE_CHECKING:
    from typing import Protocol

    from mypy_boto3_dynamodb.client import DynamoDBClient
    from mypy_boto3_s3.client import S3Client
    from mypy_boto3_sqs.client import SQSClient
    from openai import OpenAI

    from shittim_records.memorial_adapters import ParticipantReferenceSource

    class PreparationAnnouncement(Protocol):
        def __call__(
            self, *, snapshot: DebateSnapshot, record_id: str, source_fingerprint: str
        ) -> None: ...


class IllustrationQueue:
    def __init__(self, client: SQSClient, url: str) -> None:
        self.client = client
        self.url = url

    @cached_property
    def start(self) -> datetime:
        # Queue creation is a stable, deployment-specific cutoff for live and backfill.
        attrs = self.client.get_queue_attributes(
            QueueUrl=self.url, AttributeNames=["CreatedTimestamp"]
        )["Attributes"]
        return datetime.fromtimestamp(int(attrs["CreatedTimestamp"]), UTC)

    def enqueue(self, partition_key: str) -> None:
        self.client.send_message(
            QueueUrl=self.url,
            MessageBody=partition_key,
            MessageGroupId=partition_key,
            MessageDeduplicationId=partition_key,
        )


@lru_cache(maxsize=1)
def illustration_queue() -> IllustrationQueue:
    return IllustrationQueue(
        boto3.client("sqs", config=SDK_CONFIG), environment("ILLUSTRATION_QUEUE_URL")
    )


class WinnerIllustrations:
    def __init__(self, db: DynamoDBClient, statistics: str, s3: S3Client, bucket: str) -> None:
        self.db = db
        self.statistics = statistics
        self.s3 = s3
        self.bucket = bucket

    @cached_property
    def _provider(self) -> tuple[OpenAI, ParticipantReferenceSource]:
        from shittim_records.image_provider import create_records_image_client
        from shittim_records.memorial_adapters import (
            MEMORIAL_PARTICIPANT_REFERENCE_ASSET_KEYS,
            S3MemorialAssetStore,
        )

        name = environment("ILLUSTRATION_API_KEY_PARAMETER")
        reader = SsmParameterReader(client=boto3.client("ssm", config=SDK_CONFIG))
        key = asyncio.run(reader.get_parameters((name,)))[name]
        return create_records_image_client(key), S3MemorialAssetStore(
            self.s3,
            upload_bucket_name=self.bucket,
            media_bucket_name=self.bucket,
            participant_asset_keys=MEMORIAL_PARTICIPANT_REFERENCE_ASSET_KEYS,
        )

    def prepare(
        self,
        projection: ArchiveProjection,
        snapshot: DebateSnapshot,
        *,
        announce_preparation: PreparationAnnouncement | None = None,
    ) -> DynamoItem | None:
        from shittim_records.winner_art import render_winner_art

        decision = snapshot.final_decision
        if decision is None:
            raise ValueError("completed record lacks a decision")
        participant = decision.winner.value
        proposal = next(p for p in snapshot.final_proposals if p.participant is decision.winner)
        key = f"winner-illustrations/{projection.record_id}.webp"
        if not self._claim(projection):
            return self._recover(key, projection.source_fingerprint, participant)
        try:
            client, refs = self._provider
        except Exception:
            logging.getLogger(__name__).warning(
                "winner_illustration_unavailable stage=provider_setup"
            )
            return None
        if announce_preparation is not None:
            try:
                announce_preparation(
                    snapshot=snapshot,
                    record_id=projection.record_id,
                    source_fingerprint=projection.source_fingerprint,
                )
            except Exception:
                logging.getLogger(__name__).warning("record_preparation_notice_unavailable")
        try:
            art = render_winner_art(
                participant,
                proposal.title,
                proposal.proposal,
                decision.decision,
                decision.actions,
                references=refs,
                client=client,
            )
        except Exception:
            # A rejected, invalid or ambiguous provider response must not cost a second
            # image or prevent publication of the decision. No provider text is logged.
            return None
        image = art.content
        metadata = {"source-fingerprint": projection.source_fingerprint}
        if art.fallback:
            metadata["kind"] = SEXUAL_MODERATION_FALLBACK
        digest = hashlib.sha256(image).digest()
        try:
            response = self.s3.put_object(
                Bucket=self.bucket,
                Key=key,
                Body=image,
                ContentType="image/webp",
                IfNoneMatch="*",
                ChecksumSHA256=base64.b64encode(digest).decode("ascii"),
                CacheControl="private, no-store",
                Metadata=metadata,
            )
        except ClientError as error:
            if error.response["Error"].get("Code") == "PreconditionFailed":
                return self._recover(key, projection.source_fingerprint, participant)
            status = error.response.get("ResponseMetadata", {}).get("HTTPStatusCode", 0)
            if 400 <= status < 500 and status not in {408, 409, 429}:
                logging.getLogger(__name__).warning(
                    "winner_illustration_upload_rejected status=%s", status
                )
                return None
            raise
        return _descriptor(
            key,
            response.get("VersionId"),
            digest,
            len(image),
            participant,
            fallback=art.fallback,
        )

    def _claim(self, projection: ArchiveProjection) -> bool:
        key = {"PK": "WINNER_ILLUSTRATION", "SK": projection.record_id}
        now = datetime.now(UTC)
        try:
            self.db.put_item(
                TableName=self.statistics,
                Item=marshal_item(
                    {
                        **key,
                        "source_fingerprint": projection.source_fingerprint,
                        # Exceeds the worker Lambda's hard deadline. An expired claim can
                        # recover a completed upload, but cannot repeat the paid request.
                        "recover_after": int((now + timedelta(minutes=7)).timestamp()),
                    }
                ),
                ConditionExpression="attribute_not_exists(PK)",
            )
        except self.db.exceptions.ConditionalCheckFailedException:
            response = self.db.get_item(
                TableName=self.statistics,
                Key=marshal_item(key),
                ConsistentRead=True,
            )
            existing = unmarshal_item(response["Item"])
            until = existing.get("recover_after")
            if existing.get("source_fingerprint") != projection.source_fingerprint:
                raise ValueError("illustration source conflict") from None
            if type(until) is not int:
                raise ValueError("invalid illustration reservation") from None
            if now.timestamp() < until:
                raise IllustrationInProgress from None
            return False
        return True

    def _recover(
        self,
        key: str,
        source_fingerprint: str,
        participant: ParticipantSlot,
    ) -> DynamoItem | None:
        # HeadObject returns 403 for an absent object without unrestricted ListBucket.
        # Use an exact, prefix-constrained listing to distinguish absence from denial.
        listed = self.s3.list_objects_v2(Bucket=self.bucket, Prefix=key, MaxKeys=1)
        if not any(obj.get("Key") == key for obj in listed.get("Contents", ())):
            logging.getLogger(__name__).warning(
                "winner_illustration_unavailable stage=storage_recovery reason=object_missing"
            )
            return None
        existing = self.s3.head_object(Bucket=self.bucket, Key=key, ChecksumMode="ENABLED")
        metadata = {"source-fingerprint": source_fingerprint}
        fallback_metadata = {**metadata, "kind": SEXUAL_MODERATION_FALLBACK}
        stored_metadata = existing.get("Metadata")
        if (
            stored_metadata not in (metadata, fallback_metadata)
            or existing.get("ContentType") != "image/webp"
        ):
            raise ValueError("stored illustration conflicts with completed debate")
        return _descriptor(
            key,
            existing.get("VersionId"),
            base64.b64decode(existing.get("ChecksumSHA256", ""), validate=True),
            existing.get("ContentLength", 0),
            participant,
            fallback=stored_metadata == fallback_metadata,
        )


def _descriptor(
    key: str,
    version: str | None,
    digest: bytes,
    length: int,
    participant: ParticipantSlot,
    *,
    fallback: bool,
) -> DynamoItem:
    from shittim_records.winner_art import MAX_WINNER_ART_BYTES

    if (
        not version
        or version == "null"
        or len(digest) != 32
        or not 0 < length <= MAX_WINNER_ART_BYTES
    ):
        raise ValueError("invalid stored illustration")
    width, height = winner_art_size(participant, fallback=fallback)
    descriptor: DynamoItem = {
        "key": key,
        "version_id": version,
        "sha256": digest.hex(),
        "size_bytes": length,
        "width": width,
        "height": height,
    }
    if fallback:
        descriptor["kind"] = SEXUAL_MODERATION_FALLBACK
    return descriptor


@lru_cache(maxsize=1)
def winner_illustrations() -> WinnerIllustrations:
    return WinnerIllustrations(
        boto3.client("dynamodb", config=SDK_CONFIG),
        environment("STATISTICS_TABLE_NAME"),
        regional_s3_client(),
        environment("MEDIA_BUCKET_NAME"),
    )
