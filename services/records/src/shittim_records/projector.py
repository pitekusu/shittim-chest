"""Projector and bounded backfill application services."""

from __future__ import annotations

import logging
from collections.abc import Callable
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from typing import Protocol

from pydantic import AwareDatetime, TypeAdapter, ValidationError
from shittim_chest.adapters.dynamodb.serializer import (
    LEGACY_AFFECTION_SCHEMA_VERSION,
    OPAQUE_AFFECTION_SCHEMA_VERSIONS,
    DynamoItem,
    DynamoValue,
)
from shittim_chest.application import DebateSnapshot

from shittim_records.adapters import (
    AffectionProjectionRepository,
    ArchiveRepository,
    BackfillMode,
    ConfigurationRepository,
    SourceDebateRepository,
    StatisticsRepository,
)
from shittim_records.archive import (
    ArchiveProjection,
    derive_record_key,
    derive_requester_key,
    project_completed_debate,
)
from shittim_records.record_link_notifications import RecordLinkNotificationService

PARTICIPANT_SLOTS = ("participant-a", "participant-b", "participant-c")
OPAQUE_KEY_LENGTH = 43


class IllustrationInProgress(Exception):
    """An earlier invocation still owns its bounded generation window."""


class MobileNotificationQueue(Protocol):
    def enqueue(self, record_id: str) -> None: ...


@dataclass(frozen=True, slots=True)
class ProjectionResult:
    created: bool


class ProjectorService:
    """Re-read, validate, and immutably project one source partition."""

    def __init__(
        self,
        *,
        source: SourceDebateRepository,
        archive: ArchiveRepository,
        configuration: ConfigurationRepository,
        record_link_notifications: RecordLinkNotificationService | None = None,
        mobile_notifications: MobileNotificationQueue | None = None,
        illustration_start: datetime | None = None,
        enqueue_illustration: Callable[[str], None] | None = None,
        illustrate: Callable[[ArchiveProjection, DebateSnapshot], DynamoItem | None] | None = None,
    ) -> None:
        self._source = source
        self._archive = archive
        self._configuration = configuration
        self._record_link_notifications = record_link_notifications
        self._mobile_notifications = mobile_notifications
        self._illustration_start = illustration_start
        self._enqueue_illustration = enqueue_illustration
        self._illustrate = illustrate

    def project_partition(
        self, partition_key: str, *, now: datetime, last_art_attempt: bool = False
    ) -> ProjectionResult:
        projection, snapshot = self._prepare_partition(partition_key, now=now)
        illustration_eligible = (
            self._illustration_start is not None
            and snapshot.state.updated_at >= self._illustration_start
        )
        if illustration_eligible and not self._archive.is_published(projection):
            if self._illustrate is None:
                # A live event is durably handed to SQS. The historical backfill shares
                # the cutoff, so it cannot race a live record into the public index.
                if self._enqueue_illustration is not None:
                    self._enqueue_illustration(partition_key)
                return ProjectionResult(created=False)
            try:
                image = self._illustrate(projection, snapshot)
            except IllustrationInProgress:
                raise
            except Exception:
                if not last_art_attempt:
                    raise
                # Exhausting media recovery must not strand a validated decision in
                # the DLQ. Archive/notification failures below remain retryable.
                logging.getLogger(__name__).warning("winner_illustration_recovery_unavailable")
                image = None
            if image is not None:
                items = tuple(
                    {**item, "illustration": image}
                    if item["SK"] == "DECISION"
                    else {**item, "illustration_sha256": image["sha256"]}
                    if item["SK"] == "META"
                    else item
                    for item in projection.items
                )
                projection = replace(projection, items=items)
        created = self._archive.put_projection(
            projection,
            notification_created_at=(now if self._record_link_notifications is not None else None),
            mobile_notification_created_at=(
                now if self._mobile_notifications is not None else None
            ),
        )
        if created and self._mobile_notifications is not None:
            try:
                self._mobile_notifications.enqueue(projection.record_id)
            except Exception:
                # The minute sweep recovers the durable outbox; never fail Web/Discord
                # publication because the independent push queue is unavailable.
                logging.getLogger(__name__).warning("MOBILE_PUSH_ENQUEUE_FAILED")
        if self._record_link_notifications is not None:
            self._record_link_notifications.publish(
                snapshot=snapshot,
                record_id=projection.record_id,
                source_fingerprint=projection.source_fingerprint,
                now=now,
                clear_preparation=illustration_eligible,
            )
        return ProjectionResult(created=created)

    def backfill_follow_up_source(self, partition_key: str, *, now: datetime, apply: bool) -> bool:
        projection, _ = self._prepare_partition(partition_key, now=now)
        return self._archive.backfill_follow_up_source(projection, apply=apply)

    def validate_partition(self, partition_key: str, *, now: datetime) -> None:
        """Run the complete source validation without writing the Archive."""

        self._prepare_partition(partition_key, now=now)

    def _prepare_partition(
        self,
        partition_key: str,
        *,
        now: datetime,
    ) -> tuple[ArchiveProjection, DebateSnapshot]:
        config = self._configuration.load()
        loaded = self._source.load_partition_for_projection(partition_key)
        return (
            project_completed_debate(
                loaded.snapshot,
                identity_hmac_key=config.identity_hmac_key,
                presentation=config.presentation,
                projected_at=now,
                source_schema_version=loaded.schema_version,
            ),
            loaded.snapshot,
        )


class AffectionProjectorService:
    """Project private source profiles to opaque, monotonic Statistics rows."""

    def __init__(
        self,
        *,
        source: SourceDebateRepository,
        statistics: AffectionProjectionRepository,
        configuration: ConfigurationRepository,
    ) -> None:
        self._source = source
        self._statistics = statistics
        self._configuration = configuration

    def project_partition(self, partition_key: str) -> ProjectionResult:
        config = self._configuration.load()
        source = self._source.find_affection_profile(partition_key)
        if source is None:
            requester_id = _legacy_requester_id(partition_key)
            if requester_id is None:
                raise ValueError("source affection profile does not exist")
            requester_key = derive_requester_key(config.identity_hmac_key, requester_id)
            source = self._source.find_affection_profile(f"AFFECTION#REQUESTER#{requester_key}")
            if source is None:
                raise ValueError("source affection profile does not exist")
        item = project_affection_profile(source, identity_hmac_key=config.identity_hmac_key)
        return ProjectionResult(created=self._statistics.put_profile(item))


def _legacy_requester_id(partition_key: str) -> str | None:
    prefix = "AFFECTION#REQUESTER#"
    suffix = partition_key.removeprefix(prefix)
    if (
        partition_key.startswith(prefix)
        and 17 <= len(suffix) <= 20
        and suffix.isascii()
        and suffix.isdigit()
    ):
        return suffix
    return None


def project_affection_profile(
    source: DynamoItem,
    *,
    identity_hmac_key: bytes,
) -> DynamoItem:
    """Validate a source profile and remove its private identity before projection."""

    if len(identity_hmac_key) < 32:
        raise ValueError("identity HMAC key must contain at least 32 bytes")
    prefix = "AFFECTION#REQUESTER#"
    source_schema_version = source.get("schema_version")
    pk = source.get("PK")
    scores = source.get("scores")
    version = source.get("version")
    display_name = source.get("requester_display_name")
    updated_at_text = source.get("updated_at")
    if (
        source_schema_version
        not in {LEGACY_AFFECTION_SCHEMA_VERSION, *OPAQUE_AFFECTION_SCHEMA_VERSIONS}
        or source.get("SK") != "PROFILE"
        or source.get("record_type") != "affection_profile"
        or not isinstance(pk, str)
        or not pk.startswith(prefix)
        or not isinstance(display_name, str)
        or not display_name.strip()
        or isinstance(version, bool)
        or not isinstance(version, int)
        or version < 1
        or not isinstance(scores, list)
        or len(scores) != len(PARTICIPANT_SLOTS)
        or not isinstance(updated_at_text, str)
    ):
        raise ValueError("source affection profile is invalid")
    common_fields = {
        "PK",
        "SK",
        "record_type",
        "schema_version",
        "requester_username",
        "requester_display_name",
        "scores",
        "version",
        "updated_at",
    }
    expected_fields = (
        {*common_fields, "requester_id"}
        if source_schema_version == LEGACY_AFFECTION_SCHEMA_VERSION
        else {
            *common_fields,
            "requester_key",
            "reset_count",
            "memorial_cycle",
            *(
                {
                    "unlocked_participant",
                    "unlocked_at",
                    "unlock_debate_id",
                    "unlock_display_name",
                    "unlock_retroactive",
                }
                if "unlocked_participant" in source
                else set()
            ),
        }
    )
    if set(source) != expected_fields:
        raise ValueError("source affection profile fields are invalid")
    clean_scores: dict[str, DynamoValue] = {}
    for slot, score in zip(PARTICIPANT_SLOTS, scores, strict=True):
        if isinstance(score, bool) or not isinstance(score, int) or not 0 <= score <= 1000:
            raise ValueError("source affection score is invalid")
        clean_scores[slot] = score
    try:
        updated_at = TypeAdapter(AwareDatetime).validate_python(updated_at_text).astimezone(UTC)
    except OverflowError, ValidationError:
        raise ValueError("source affection timestamp is invalid") from None
    source_timestamp = updated_at.isoformat(timespec="microseconds").replace("+00:00", "Z")
    if source_timestamp != updated_at_text:
        raise ValueError("source affection timestamp is not canonical UTC")
    reset_count = 0
    memorial_cycle = 1
    unlock_projection: DynamoItem = {}
    if source_schema_version == LEGACY_AFFECTION_SCHEMA_VERSION:
        requester_id = source.get("requester_id")
        if not isinstance(requester_id, str) or not requester_id or pk != f"{prefix}{requester_id}":
            raise ValueError("source affection profile identity is invalid")
        requester_key = derive_requester_key(identity_hmac_key, requester_id)
    else:
        requester_key = source.get("requester_key")
        reset_count = source.get("reset_count")
        memorial_cycle = source.get("memorial_cycle")
        if (
            not _is_opaque_key(requester_key)
            or pk != f"{prefix}{requester_key}"
            or isinstance(reset_count, bool)
            or not isinstance(reset_count, int)
            or reset_count < 0
            or isinstance(memorial_cycle, bool)
            or not isinstance(memorial_cycle, int)
            or memorial_cycle < 1
            or memorial_cycle != reset_count + 1
        ):
            raise ValueError("source affection profile identity is invalid")
        unlock_projection = _project_memorial_unlock(
            source,
            identity_hmac_key=identity_hmac_key,
            memorial_cycle=memorial_cycle,
        )
    return {
        "PK": "AFFECTION#PROFILE",
        "SK": requester_key,
        "schema_version": 2,
        "record_type": "affection_profile",
        "source_version": version,
        "display_name": display_name,
        "scores": clean_scores,
        "updated_at": updated_at.isoformat(),
        "reset_count": reset_count,
        "memorial_cycle": memorial_cycle,
        **unlock_projection,
    }


def _project_memorial_unlock(
    source: DynamoItem,
    *,
    identity_hmac_key: bytes,
    memorial_cycle: int,
) -> DynamoItem:
    fields = {
        "unlocked_participant",
        "unlocked_at",
        "unlock_debate_id",
        "unlock_display_name",
        "unlock_retroactive",
    }
    present = fields.intersection(source)
    if not present:
        return {}
    if present != fields:
        raise ValueError("source memorial unlock is incomplete")
    participant = source.get("unlocked_participant")
    unlocked_at_text = source.get("unlocked_at")
    debate_id = source.get("unlock_debate_id")
    display_name = source.get("unlock_display_name")
    retroactive = source.get("unlock_retroactive")
    if (
        participant not in PARTICIPANT_SLOTS
        or not isinstance(unlocked_at_text, str)
        or not isinstance(debate_id, str)
        or not debate_id
        or not isinstance(display_name, str)
        or not display_name.strip()
        or not isinstance(retroactive, bool)
    ):
        raise ValueError("source memorial unlock is invalid")
    try:
        unlocked_at = TypeAdapter(AwareDatetime).validate_python(unlocked_at_text).astimezone(UTC)
    except OverflowError, ValidationError:
        raise ValueError("source memorial unlock timestamp is invalid") from None
    canonical = unlocked_at.isoformat(timespec="microseconds").replace("+00:00", "Z")
    if canonical != unlocked_at_text:
        raise ValueError("source memorial unlock timestamp is not canonical UTC")
    return {
        "unlocked_participant": participant,
        "unlocked_at": unlocked_at.isoformat(),
        "unlock_record_id": derive_record_key(identity_hmac_key, debate_id),
        "unlock_display_name": display_name,
        "unlock_memorial_cycle": memorial_cycle,
        "unlock_retroactive": retroactive,
    }


def _is_opaque_key(value: object) -> bool:
    return (
        isinstance(value, str)
        and len(value) == OPAQUE_KEY_LENGTH
        and value.isascii()
        and all(character.isalnum() or character in "_-" for character in value)
    )


@dataclass(frozen=True, slots=True)
class BackfillResult:
    candidates: int
    validated: int
    projected: int
    skipped: int
    complete: bool


class BackfillService:
    """Process one bounded source Scan page through the same Projector."""

    def __init__(
        self,
        *,
        source: SourceDebateRepository,
        projector: ProjectorService,
        statistics: StatisticsRepository,
        follow_up_sources_only: bool = False,
    ) -> None:
        self._source = source
        self._projector = projector
        self._statistics = statistics
        self._follow_up_sources_only = follow_up_sources_only

    def run_page(
        self,
        *,
        apply: bool,
        now: datetime,
        page_limit: int = 100,
    ) -> BackfillResult:
        mode: BackfillMode = "apply" if apply else "dry-run"
        checkpoint = self._statistics.load_backfill_checkpoint(mode=mode)
        if checkpoint is not None and checkpoint.complete:
            return BackfillResult(
                candidates=checkpoint.candidate_count,
                validated=checkpoint.validated_count,
                projected=checkpoint.projected_count,
                skipped=checkpoint.skipped_count,
                complete=True,
            )
        partition_keys, last_key = self._source.scan_completed_meta(
            exclusive_start_key=(
                checkpoint.exclusive_start_key if checkpoint is not None else None
            ),
            limit=page_limit,
        )
        validated = 0
        projected = 0
        skipped = 0
        for partition_key in partition_keys:
            if self._follow_up_sources_only:
                added = self._projector.backfill_follow_up_source(
                    partition_key, now=now, apply=apply
                )
                validated += 1
                if apply:
                    projected += int(added)
                    skipped += int(not added)
                continue
            if not apply:
                self._projector.validate_partition(partition_key, now=now)
                validated += 1
                continue
            result = self._projector.project_partition(partition_key, now=now)
            validated += 1
            if result.created:
                projected += 1
            else:
                skipped += 1
        previous_candidates = checkpoint.candidate_count if checkpoint is not None else 0
        previous_validated = checkpoint.validated_count if checkpoint is not None else 0
        previous_projected = checkpoint.projected_count if checkpoint is not None else 0
        previous_skipped = checkpoint.skipped_count if checkpoint is not None else 0
        cumulative_candidates = previous_candidates + len(partition_keys)
        cumulative_validated = previous_validated + validated
        cumulative_projected = previous_projected + projected
        cumulative_skipped = previous_skipped + skipped
        self._statistics.save_backfill_checkpoint(
            mode=mode,
            exclusive_start_key=last_key,
            candidate_count=cumulative_candidates,
            validated_count=cumulative_validated,
            projected_count=cumulative_projected,
            skipped_count=cumulative_skipped,
            updated_at=now.astimezone(UTC).isoformat(),
        )
        return BackfillResult(
            candidates=cumulative_candidates,
            validated=cumulative_validated,
            projected=cumulative_projected,
            skipped=cumulative_skipped,
            complete=last_key is None,
        )
