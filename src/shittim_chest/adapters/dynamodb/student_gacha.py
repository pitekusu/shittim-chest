"""Recruitment progress, Discord offers, and claim-fenced Core work in DynamoDB."""

from __future__ import annotations

import asyncio
import hashlib
import json
import re
import secrets
from collections.abc import Callable
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, ParamSpec, TypeVar
from uuid import NAMESPACE_URL, uuid5

from botocore.exceptions import BotoCoreError, ClientError

from shittim_chest.adapters.dynamodb.codec import marshal_item, unmarshal_item
from shittim_chest.adapters.dynamodb.deployment_lock import deployment_lock_open_check
from shittim_chest.adapters.dynamodb.serializer import RUNTIME_STATE_KEY, DynamoItem
from shittim_chest.adapters.dynamodb.student_gacha_activity import (
    STUDENT_GACHA_ACTIVITY_KEY,
    STUDENT_GACHA_ACTIVITY_TYPE,
)
from shittim_chest.application.ports import RepositoryConflict, RepositoryUnavailable
from shittim_chest.application.scale_to_zero import RuntimeStatus
from shittim_chest.application.student_gacha_models import (
    GACHA_REVENGE_MAX_ATTEMPTS,
    GACHA_REVENGE_NO_CANDIDATES,
    GACHA_REVENGE_RESULT_MISSING,
    GACHA_SEXUAL_MODERATION_BLOCKED,
    STUDENT_GACHA_RARITIES,
    GachaExpression,
    GachaImageFormat,
    GachaPresentation,
    StoredGachaImage,
    Student,
    normalize_teacher_name,
    revenge_result_id,
    student_gacha_image_key,
)
from shittim_chest.application.student_gacha_state import (
    GachaAcquisitionPending,
    GachaJob,
    GachaJobKind,
    GachaOffer,
)
from shittim_chest.domain import ParticipantSlot

if TYPE_CHECKING:
    from mypy_boto3_dynamodb.client import DynamoDBClient
    from mypy_boto3_dynamodb.type_defs import ConditionCheckTypeDef, TransactWriteItemTypeDef

_GACHA_INTERVAL = 3
_GACHA_PROMOTION_PERCENT = 5
_PERFORMER_TICKET_INTERVAL = 10
_PENDING_TICKET_NOTICE_PREFIX = "TICKET_NOTICE#"
# Persisted counts use the original five-debate scale.
_GACHA_COUNT_LIMIT = 5
_CLAIM_TIME = timedelta(minutes=6)
_RETRY_DELAY = timedelta(seconds=15)
_WARNING_INTERVAL = timedelta(minutes=1)
_JOB_QUERY_LIMIT = 16
_ACTIVITY_LIMIT = 100_000
_COSTUME_EXCLUSIONS = "GACHA#COSTUME_EXCLUSIONS"
_COSTUME_EXCLUSION_TYPE = "gacha_costume_exclusion"
_PARKED_STATES = frozenset({"delivery_unconfirmed", "revenge_delivery_unconfirmed"})
_SHA256 = re.compile(r"[0-9a-f]{64}")
P = ParamSpec("P")
T = TypeVar("T")


class DynamoDbStudentGachaRepository:
    """Keep recruitment rights separate from runnable jobs."""

    def __init__(self, *, client: DynamoDBClient, table_name: str) -> None:
        self._client = client
        self._table_name = table_name

    def admission_actions(
        self,
        *,
        debate_id: str,
        owner_key: str,
        guild_id: str,
        channel_id: str,
        status_message_id: str,
        at: datetime,
    ) -> tuple[TransactWriteItemTypeDef, ...]:
        """Record eligibility and reannounce offers waiting for delivery."""

        owner = self._get(_owner_key(owner_key))
        generation = 0 if owner is None else _number(owner, "generation")
        active_offer_id = None if owner is None else _optional_text(owner, "active_offer_id")
        eligible: DynamoItem = {
            **_eligible_key(debate_id),
            "owner_key": owner_key,
            "status_message_id": status_message_id,
            # The original Core consumes generation as a required field on completion.
            "generation": generation if active_offer_id is None else 0,
            "performer_ticket_eligible": True,
        }
        actions = [self._owner_fence(owner_key, owner)]
        jobs: list[GachaJob] = []
        if active_offer_id is not None:
            offer = self._require_offer(active_offer_id)
            if _text(offer, "state") == "open" and "notice_job_id" not in offer:
                job = _reminder_job(
                    offer, active_offer_id, debate_id, channel_id, status_message_id, at
                )
                actions.append(self._replace(offer, {**offer, "notice_job_id": job.job_id}))
                jobs.append(job)
            else:
                actions.append(self._version_check(offer))
        actions.append(self._put_new(eligible))

        pointer = self._pending_ticket_notice(owner_key)
        if pointer is not None:
            offer_id = _text(pointer, "offer_id")
            offer = self._require_offer(offer_id)
            if (
                _is_performer_ticket(offer)
                and offer.get("owner_key") == owner_key
                and offer.get("guild_id") == guild_id
                and offer.get("state") == "open"
                and "message_id" not in offer
                and "notice_job_id" not in offer
            ):
                job = _reminder_job(offer, offer_id, debate_id, channel_id, status_message_id, at)
                actions.extend(
                    (
                        self._replace(offer, {**offer, "notice_job_id": job.job_id}),
                        self._delete({"PK": _text(pointer, "PK"), "SK": _text(pointer, "SK")}),
                    )
                )
                jobs.append(job)
        return (*actions, *self._enqueue_actions(*jobs))

    def completion_actions(
        self, *, debate_id: str, guild_id: str, channel_id: str, at: datetime
    ) -> tuple[TransactWriteItemTypeDef, ...]:
        """Advance each eligible recruitment cycle in successful finalization."""

        eligible = self._get(_eligible_key(debate_id))
        if eligible is None:
            return ()
        owner_key = _text(eligible, "owner_key")
        owner = self._get(_owner_key(owner_key))
        generation = 0 if owner is None else _number(owner, "generation")
        updated: DynamoItem = (
            {**_owner_key(owner_key), "count": 0, "generation": 0} if owner is None else {**owner}
        )
        actions: list[TransactWriteItemTypeDef] = [
            {
                "Delete": {
                    "TableName": self._table_name,
                    "Key": marshal_item(_eligible_key(debate_id)),
                    "ConditionExpression": "attribute_exists(PK)",
                }
            }
        ]
        jobs: list[GachaJob] = []
        after_message_id = _text(eligible, "status_message_id")
        if _number(eligible, "generation") == generation and "active_offer_id" not in updated:
            count = _number(updated, "count")
            if count >= _GACHA_COUNT_LIMIT:
                raise RepositoryConflict("gacha progress exceeds count limit")
            remaining = min(_GACHA_COUNT_LIMIT - count, _GACHA_INTERVAL) - 1
            offer_id = _id("offer", debate_id) if remaining == 0 else None
            job = GachaJob(
                job_id=_id("progress", debate_id),
                kind=GachaJobKind.PROGRESS if offer_id is None else GachaJobKind.OFFER,
                guild_id=guild_id,
                channel_id=channel_id,
                after_message_id=after_message_id,
                remaining=remaining if offer_id is None else None,
                offer_id=offer_id,
                created_at=at,
                next_available_at=at,
            )
            if offer_id is None:
                updated["count"] = _GACHA_COUNT_LIMIT - remaining
            else:
                updated.update(count=0, generation=generation + 1, active_offer_id=offer_id)
                actions.append(self._create_offer(job, owner_key, debate_id))
            actions.append(
                self._put_new({**updated, "version": 0})
                if owner is None
                else self._replace(owner, updated)
            )
            jobs.append(job)
        if eligible.get("performer_ticket_eligible") is True:
            progress_key = _ticket_progress_key(owner_key)
            progress = self._get(progress_key)
            completions = 1 if progress is None else _number(progress, "completions") + 1
            ticket_progress = {**progress_key, "completions": completions}
            actions.append(
                self._put_new({**ticket_progress, "version": 0})
                if progress is None
                else self._replace(progress, ticket_progress)
            )
            if completions % _PERFORMER_TICKET_INTERVAL == 0:
                job = GachaJob(
                    job_id=_id("ticket-notice", debate_id),
                    kind=GachaJobKind.OFFER,
                    guild_id=guild_id,
                    channel_id=channel_id,
                    after_message_id=after_message_id,
                    offer_id=_id("ticket", debate_id),
                    created_at=at,
                    next_available_at=at,
                    performer_ticket=True,
                )
                actions.append(self._create_offer(job, owner_key, debate_id))
                jobs.append(job)
        return (*actions, *self._enqueue_actions(*jobs))

    def _create_offer(
        self, job: GachaJob, owner_key: str, debate_id: str
    ) -> TransactWriteItemTypeDef:
        item: DynamoItem = {
            **_offer_key(_require_id(job.offer_id)),
            "owner_key": owner_key,
            "debate_id": debate_id,
            "guild_id": job.guild_id,
            "channel_id": job.channel_id,
            "state": "open",
            "notice_job_id": job.job_id,
            "version": 0,
        }
        if job.performer_ticket:
            item["performer_ticket"] = True
        elif secrets.randbelow(100) < _GACHA_PROMOTION_PERCENT:
            item["promoted"] = True
        return self._put_new(item)

    def _pending_ticket_notice(self, owner_key: str) -> DynamoItem | None:
        response = self._client.query(
            TableName=self._table_name,
            ConsistentRead=True,
            KeyConditionExpression="PK=:pk AND begins_with(SK,:prefix)",
            ExpressionAttributeValues=marshal_item(
                {":pk": _owner_key(owner_key)["PK"], ":prefix": _PENDING_TICKET_NOTICE_PREFIX}
            ),
            Limit=1,
        )
        items = response.get("Items", ())
        return unmarshal_item(items[0]) if items else None

    async def recovery_state(self, offer_id: str) -> str:
        """Read only the public-safe lifecycle state for operator verification."""

        _validate_offer_id(offer_id)
        return await self._run(self._recovery_state, offer_id)

    async def resume_parked(self, offer_id: str, *, at: datetime) -> bool:
        """Requeue a parked job at its saved draw and delivery checkpoints."""

        _validate_offer_id(offer_id)
        return await self._run(self._resume_parked, offer_id, at)

    async def get_offer(self, offer_id: str) -> GachaOffer | None:
        return await self._run(self._get_offer, offer_id)

    async def claim_warning(
        self, *, offer_id: str, guild_id: str, channel_id: str, message_id: str, at: datetime
    ) -> bool:
        return await self._run(self._claim_warning, offer_id, guild_id, channel_id, message_id, at)

    async def submit(
        self,
        *,
        offer_id: str,
        guild_id: str,
        channel_id: str,
        requester_id: str,
        message_id: str,
        interaction_id: str,
        teacher_name: str,
        at: datetime,
        performer_ticket: bool = False,
        performer: ParticipantSlot | None = None,
        revenge: bool = False,
    ) -> bool:
        if (
            type(revenge) is not bool
            or (revenge and not performer_ticket)
            or performer_ticket != (performer is not None)
            or (performer is not None and not isinstance(performer, ParticipantSlot))
        ):
            return False
        teacher = normalize_teacher_name(teacher_name)
        return await self._run(
            self._submit,
            offer_id,
            guild_id,
            channel_id,
            requester_id,
            message_id,
            interaction_id,
            teacher,
            at,
            performer_ticket=performer_ticket,
            performer=performer,
            revenge=revenge,
        )

    async def claim_next(self, *, claim_owner: str, at: datetime) -> GachaJob | None:
        return await self._run(self._claim_next, claim_owner, at)

    async def checkpoint(self, expected: GachaJob, updated: GachaJob, *, at: datetime) -> GachaJob:
        return await self._run(self._checkpoint, expected, updated, at)

    async def excluded_costumes(self) -> frozenset[str]:
        return await self._run(self._excluded_costumes)

    async def reroll(
        self,
        expected: GachaJob,
        *,
        at: datetime,
        award_id: str | None = None,
        image: StoredGachaImage | None = None,
    ) -> None:
        await self._run(self._reroll, expected, at, award_id, image)

    async def reschedule(self, expected: GachaJob, *, at: datetime) -> None:
        await self._run(self._reschedule, expected, at)

    async def advance_revenge(self, expected: GachaJob, *, at: datetime) -> None:
        await self._run(self._advance_revenge, expected, at)

    async def finish(
        self,
        expected: GachaJob,
        *,
        at: datetime,
        result_message_id: str | None = None,
        reopen: bool = False,
        park: bool = False,
        revenge_failed: bool = False,
    ) -> None:
        await self._run(self._finish, expected, at, result_message_id, reopen, park, revenge_failed)

    def _recovery_state(self, offer_id: str) -> str:
        item = self._get(_offer_key(offer_id))
        if item is None:
            return "missing"
        state = _text(item, "state")
        if state not in {"open", "claimed", "redeemed", "revenge_failed", *_PARKED_STATES}:
            raise RepositoryConflict("gacha offer state is invalid")
        return state

    def _resume_parked(self, offer_id: str, at: datetime) -> bool:
        offer = self._get(_offer_key(offer_id))
        if offer is None or _text(offer, "state") not in _PARKED_STATES:
            return False
        revenge_attempt = _revenge_attempt(offer)
        if (offer.get("state") == "revenge_delivery_unconfirmed") != (revenge_attempt is not None):
            raise RepositoryConflict("gacha parked revenge attempt is invalid")
        owner = self._normal_offer_owner(offer, offer_id)
        stored = _stored(offer)
        paid_started = _bool(offer, "parked_paid_started")
        failure_code = _optional_text(offer, "failure_code")
        teacher_name = _optional_text(offer, "parked_teacher_name")
        if failure_code is None and stored is None and not paid_started and teacher_name is None:
            failure_code = "gacha_recovery_without_name"
        job = GachaJob(
            job_id=_text(offer, "parked_job_id"),
            kind=GachaJobKind.DRAW,
            guild_id=_text(offer, "guild_id"),
            channel_id=_text(offer, "result_channel_id"),
            after_message_id=_text(offer, "parked_after_message_id"),
            created_at=_datetime(offer, "parked_job_created_at"),
            next_available_at=at,
            offer_id=offer_id,
            teacher_name=teacher_name,
            student=_student(offer),
            performer=_performer(offer),
            expression=_expression(offer),
            presentation=_presentation(offer),
            paid_started=paid_started,
            first_acquisition=_first_acquisition(offer),
            stored=stored,
            loading_message_id=_optional_text(offer, "loading_message_id"),
            loading_publication_id=_optional_text(offer, "loading_publication_id"),
            result_message_id=_optional_text(offer, "result_message_id"),
            result_after_message_id=_optional_text(offer, "result_after_message_id"),
            failure_code=failure_code,
            version=_number(offer, "parked_job_version") + 1,
            performer_ticket=_is_performer_ticket(offer),
            promoted=_is_promoted(offer),
            revenge_attempt=revenge_attempt,
            revenge_save_sha256=_optional_text(offer, "revenge_save_sha256"),
            revenge_failure_message_id=_optional_text(offer, "revenge_failure_message_id"),
        )
        updated: DynamoItem = {**offer, "state": "claimed", "draw_job_id": job.job_id}
        for key in (
            "parked_job_id",
            "parked_at",
            "parked_job_version",
            "parked_job_created_at",
            "parked_after_message_id",
            "parked_paid_started",
            "first_acquisition",
            "parked_teacher_name",
            "loading_message_id",
            "loading_publication_id",
            "result_message_id",
            "failure_code",
            "revenge_attempt",
            "revenge_save_sha256",
            "revenge_failure_message_id",
        ):
            updated.pop(key, None)
        try:
            self._transact(
                *((self._version_check(owner),) if owner is not None else ()),
                self._replace(offer, updated),
                *self._enqueue_actions(job),
            )
        except RepositoryConflict:
            if self._recovery_state(offer_id) not in _PARKED_STATES:
                return False
            raise
        return True

    def _get_offer(self, offer_id: str) -> GachaOffer | None:
        item = self._get(_offer_key(offer_id))
        if item is None:
            return None
        return GachaOffer(
            offer_id=offer_id,
            guild_id=_text(item, "guild_id"),
            channel_id=_text(item, "channel_id"),
            message_id=_optional_text(item, "message_id"),
            requester_id=self._offer_requester(item),
            live=_text(item, "state") == "open",
            performer_ticket=_is_performer_ticket(item),
            performer=_performer(item),
            locked_revenge=_locked_revenge(item),
        )

    def _offer_requester(self, offer: DynamoItem) -> str:
        meta = self._get({"PK": f"DEBATE#{_text(offer, 'debate_id')}", "SK": "META"})
        if meta is None or meta.get("record_type") != "debate_meta":
            raise RepositoryConflict("gacha offer has no debate owner")
        return _text(meta, "requester_id")

    def _claim_warning(
        self, offer_id: str, guild_id: str, channel_id: str, message_id: str, at: datetime
    ) -> bool:
        offer = self._get(_offer_key(offer_id))
        if (
            offer is None
            or offer.get("guild_id") != guild_id
            or offer.get("channel_id") != channel_id
            or offer.get("message_id") != message_id
            or offer.get("state") != "open"
        ):
            return False
        previous = _optional_datetime(offer, "last_warning_at")
        if previous is not None and at < previous + _WARNING_INTERVAL:
            return False
        try:
            self._transact(self._replace(offer, {**offer, "last_warning_at": _timestamp(at)}))
        except RepositoryConflict:
            return False
        return True

    def _submit(
        self,
        offer_id: str,
        guild_id: str,
        channel_id: str,
        requester_id: str,
        message_id: str,
        interaction_id: str,
        teacher_name: str,
        at: datetime,
        *,
        performer_ticket: bool,
        performer: ParticipantSlot | None,
        revenge: bool,
    ) -> bool:
        offer = self._get(_offer_key(offer_id))
        if (
            offer is None
            or offer.get("guild_id") != guild_id
            or _is_performer_ticket(offer) != performer_ticket
            or self._offer_requester(offer) != requester_id
        ):
            return False
        saved_performer = _performer(offer)
        if performer_ticket and saved_performer is not None and performer != saved_performer:
            return False
        job_id = _id("draw", interaction_id)
        receipt: DynamoItem = {
            "PK": f"GACHA#JOB#{job_id}",
            "SK": "SUBMIT",
            "offer_id": offer_id,
            "guild_id": guild_id,
            "channel_id": channel_id,
            "message_id": message_id,
        }
        if performer is not None:
            receipt["performer"] = performer.value
        if revenge:
            receipt["revenge"] = True
        receipt_key = {"PK": receipt["PK"], "SK": "SUBMIT"}
        if self._get(receipt_key) == receipt:
            return True
        locked_revenge = _locked_revenge(offer)
        if (
            offer.get("channel_id") != channel_id
            or offer.get("message_id") != message_id
            or offer.get("state") != "open"
            or (locked_revenge is not None and locked_revenge != revenge)
        ):
            return False
        result_after_message_id = interaction_id if revenge else message_id
        if not revenge and channel_id == offer.get("result_channel_id"):
            result_after_message_id = _optional_text(offer, "result_after_message_id")
        job = GachaJob(
            job_id=job_id,
            kind=GachaJobKind.DRAW,
            guild_id=guild_id,
            channel_id=channel_id,
            after_message_id=message_id,
            offer_id=offer_id,
            teacher_name=teacher_name,
            student=_student(offer),
            performer=performer if performer_ticket else saved_performer,
            expression=_expression(offer),
            presentation=_presentation(offer),
            paid_started="stored" in offer,
            first_acquisition=_first_acquisition(offer),
            stored=_stored(offer),
            result_after_message_id=result_after_message_id,
            created_at=at,
            next_available_at=at,
            performer_ticket=performer_ticket,
            promoted=_is_promoted(offer),
            revenge_attempt=1 if revenge else None,
        )
        updated: DynamoItem = {**offer, "state": "claimed", "draw_job_id": job_id}
        if performer is not None:
            updated["performer"] = performer.value
            updated["revenge"] = revenge
        try:
            self._transact(
                self._replace(offer, updated),
                self._put_new(receipt),
                *self._enqueue_actions(job),
            )
        except RepositoryConflict:
            return self._get(receipt_key) == receipt
        return True

    def _claim_next(self, claim_owner: str, at: datetime) -> GachaJob | None:
        response = self._client.query(
            TableName=self._table_name,
            ConsistentRead=True,
            KeyConditionExpression="PK=:pk AND SK BETWEEN :first AND :last",
            ExpressionAttributeValues=marshal_item(
                {
                    ":pk": STUDENT_GACHA_ACTIVITY_KEY["PK"],
                    ":first": "JOB#",
                    ":last": f"JOB#{_timestamp(at)}#~",
                }
            ),
            Limit=_JOB_QUERY_LIMIT,
        )
        for item in response.get("Items", ()):
            pointer = unmarshal_item(item)
            job = self._get_job(_text(pointer, "job_id"))
            if job is None or _job_pointer_key(job)["SK"] != pointer.get("SK"):
                continue
            if job.next_available_at > at:
                continue
            claimed = replace(
                job,
                attempts=job.attempts + 1,
                claim_owner=claim_owner,
                claim_expires_at=at + _CLAIM_TIME,
                next_available_at=at + _CLAIM_TIME,
                version=job.version + 1,
            )
            # A warm task still polls during IDLE. Wait until wake recovery opens
            # READY/BUSY so its generation change cannot interrupt a fresh claim.
            runtime_ready: TransactWriteItemTypeDef = {
                "ConditionCheck": {
                    "TableName": self._table_name,
                    "Key": marshal_item(RUNTIME_STATE_KEY),
                    "ConditionExpression": (
                        "#state IN (:ready, :busy) AND runtime_instance_id = :owner"
                    ),
                    "ExpressionAttributeNames": {"#state": "state"},
                    "ExpressionAttributeValues": marshal_item(
                        {
                            ":ready": RuntimeStatus.READY.value,
                            ":busy": RuntimeStatus.BUSY.value,
                            ":owner": claim_owner,
                        }
                    ),
                }
            }
            try:
                self._transact(runtime_ready, *self._move_job(job, claimed))
            except RepositoryConflict:
                continue
            return claimed
        return None

    def _checkpoint(self, expected: GachaJob, updated: GachaJob, at: datetime) -> GachaJob:
        _require_lease(expected, at)
        if (
            replace(
                updated,
                student=expected.student,
                performer=expected.performer,
                expression=expected.expression,
                presentation=expected.presentation,
                teacher_name=expected.teacher_name,
                paid_started=expected.paid_started,
                stored=expected.stored,
                loading_message_id=expected.loading_message_id,
                result_message_id=expected.result_message_id,
                offer_message_id=expected.offer_message_id,
                failure_code=expected.failure_code,
                revenge_save_sha256=expected.revenge_save_sha256,
                revenge_failure_message_id=expected.revenge_failure_message_id,
            )
            != expected
        ):
            raise ValueError("gacha checkpoint cannot change job identity or lease")
        if (
            (expected.teacher_name != updated.teacher_name and updated.teacher_name is not None)
            or (expected.student is not None and updated.student != expected.student)
            or (expected.performer is not None and updated.performer != expected.performer)
            or (expected.expression is not None and updated.expression != expected.expression)
            or (expected.presentation is not None and updated.presentation != expected.presentation)
            or (expected.paid_started and not updated.paid_started)
            or (expected.stored is not None and updated.stored != expected.stored)
            or (
                expected.result_message_id is not None
                and updated.result_message_id != expected.result_message_id
            )
            or (
                expected.loading_message_id is not None
                and updated.loading_message_id != expected.loading_message_id
            )
            or (
                expected.offer_message_id is not None
                and updated.offer_message_id != expected.offer_message_id
            )
            or (
                expected.revenge_save_sha256 is not None
                and updated.revenge_save_sha256 != expected.revenge_save_sha256
            )
            or (
                expected.revenge_failure_message_id is not None
                and updated.revenge_failure_message_id != expected.revenge_failure_message_id
            )
        ):
            raise ValueError("gacha checkpoint cannot replace a saved selection or receipt")
        if updated.revenge_save_sha256 is not None and (
            updated.revenge_attempt is None
            or not updated.paid_started
            or _SHA256.fullmatch(updated.revenge_save_sha256) is None
            or (updated.stored is not None and updated.stored.sha256 != updated.revenge_save_sha256)
        ):
            raise ValueError("gacha revenge save checkpoint is invalid")
        if updated.revenge_failure_message_id is not None and (
            updated.revenge_attempt is None
            or updated.failure_code is None
            or updated.stored is not None
            or updated.result_message_id is not None
        ):
            raise ValueError("gacha revenge failure receipt requires a failed attempt")
        actions: list[TransactWriteItemTypeDef] = []
        if not expected.paid_started and updated.paid_started:
            if expected.kind is not GachaJobKind.DRAW or updated.student is None:
                raise ValueError("gacha image call requires a selected costume")
            actions.append(
                self._check_costume_exclusion(
                    updated.student.name, excluded=updated.revenge_attempt is not None
                )
            )
            # Fence the first card together with the paid call, before rendering any pixels.
            updated = self._reserve_first_acquisition(updated, actions)
        if (
            updated.failure_code == GACHA_SEXUAL_MODERATION_BLOCKED
            and expected.failure_code != GACHA_SEXUAL_MODERATION_BLOCKED
        ):
            if (
                expected.kind is not GachaJobKind.DRAW
                or not expected.paid_started
                or expected.student is None
                or updated.stored is not None
                or updated.result_message_id is not None
            ):
                raise ValueError("gacha moderation failure requires a rejected draw")
            if expected.revenge_attempt is None:
                actions.append(
                    {
                        "Update": {
                            "TableName": self._table_name,
                            "Key": marshal_item(_costume_exclusion_key(expected.student.name)),
                            "ConditionExpression": "attribute_not_exists(PK) OR record_type=:type",
                            "UpdateExpression": "SET record_type=:type",
                            "ExpressionAttributeValues": marshal_item(
                                {":type": _COSTUME_EXCLUSION_TYPE}
                            ),
                        }
                    }
                )
        if (
            expected.kind is GachaJobKind.OFFER
            and expected.offer_message_id is None
            and updated.offer_message_id is not None
        ):
            offer = self._require_offer(_require_id(expected.offer_id))
            if offer.get("notice_job_id") != expected.job_id:
                raise RepositoryConflict("gacha notice job changed")
            if offer.get("state") == "open":
                actions.append(
                    self._replace(
                        offer,
                        {
                            **offer,
                            "channel_id": expected.channel_id,
                            "message_id": updated.offer_message_id,
                        },
                    )
                )
            else:
                updated = replace(updated, offer_superseded=True)
        updated = replace(updated, version=expected.version + 1)
        actions.append(self._replace(_serialize_job(expected), _serialize_job(updated)))
        self._transact(*actions)
        return updated

    def _reserve_first_acquisition(
        self, job: GachaJob, actions: list[TransactWriteItemTypeDef]
    ) -> GachaJob:
        key = _acquisition_key(job)
        existing = self._get(key)
        if existing is not None:
            if existing.get("state") == "pending":
                # A saved reveal may still be waiting for Discord or for receipt recovery.
                raise GachaAcquisitionPending
            if existing.get("state") != "acquired":
                raise RepositoryConflict("invalid gacha acquisition state")
            return job

        # Lazily index pre-existing results. A filtered Query may have empty intermediate pages.
        pages = self._client.get_paginator("query").paginate(
            TableName=self._table_name,
            ConsistentRead=True,
            KeyConditionExpression="PK=:pk AND begins_with(SK, :prefix)",
            FilterExpression="#student.#name=:name",
            ExpressionAttributeNames={"#student": "student", "#name": "name"},
            ExpressionAttributeValues=marshal_item(
                {":pk": f"GACHA#GUILD#{job.guild_id}", ":prefix": "RESULT#", ":name": key["SK"]}
            ),
            Select="COUNT",
        )
        if any(page["Count"] for page in pages):
            actions.append(self._put_new({**key, "state": "acquired"}))
            return job
        actions.append(
            self._put_new({**key, "state": "pending", "offer_id": _require_id(job.offer_id)})
        )
        return replace(job, first_acquisition=True)

    def _settle_acquisition(
        self, job: GachaJob, *, acquired: bool
    ) -> tuple[TransactWriteItemTypeDef, ...]:
        if not job.first_acquisition:
            return ()
        key = _acquisition_key(job)
        owner = marshal_item({":offer": _require_id(job.offer_id)})
        if acquired:
            return (
                {
                    "Put": {
                        "TableName": self._table_name,
                        "Item": marshal_item({**key, "state": "acquired"}),
                        "ConditionExpression": "offer_id=:offer",
                        "ExpressionAttributeValues": owner,
                    }
                },
            )
        return (
            {
                "Delete": {
                    "TableName": self._table_name,
                    "Key": marshal_item(key),
                    "ConditionExpression": "offer_id=:offer",
                    "ExpressionAttributeValues": owner,
                }
            },
        )

    def _check_costume_exclusion(self, name: str, *, excluded: bool) -> TransactWriteItemTypeDef:
        condition: ConditionCheckTypeDef = {
            "TableName": self._table_name,
            "Key": marshal_item(_costume_exclusion_key(name)),
            "ConditionExpression": "attribute_not_exists(PK)",
        }
        if excluded:
            condition["ConditionExpression"] = "record_type=:type"
            condition["ExpressionAttributeValues"] = marshal_item(
                {":type": _COSTUME_EXCLUSION_TYPE}
            )
        return {"ConditionCheck": condition}

    def _excluded_costumes(self) -> frozenset[str]:
        pages = self._client.get_paginator("query").paginate(
            TableName=self._table_name,
            ConsistentRead=True,
            KeyConditionExpression="PK=:pk",
            ExpressionAttributeValues=marshal_item({":pk": _COSTUME_EXCLUSIONS}),
            ProjectionExpression="SK",
        )
        return frozenset(
            _text(unmarshal_item(item), "SK") for page in pages for item in page.get("Items", ())
        )

    def _reroll(
        self,
        expected: GachaJob,
        at: datetime,
        award_id: str | None,
        image: StoredGachaImage | None,
    ) -> None:
        _require_lease(expected, at)
        moderated = expected.failure_code == GACHA_SEXUAL_MODERATION_BLOCKED
        if (
            expected.kind is not GachaJobKind.DRAW
            or expected.revenge_attempt is not None
            or expected.student is None
            or expected.stored is not None
            or expected.result_message_id is not None
            or expected.paid_started != moderated
            or expected.failure_code not in {None, GACHA_SEXUAL_MODERATION_BLOCKED}
            or (award_id is None) != (image is None)
            or (award_id is not None) != moderated
        ):
            raise ValueError("gacha reroll requires an excluded draw with no uncertain result")
        offer_id = _require_id(expected.offer_id)
        offer = self._require_offer(offer_id)
        if (
            offer.get("state") != "claimed"
            or offer.get("draw_job_id") != expected.job_id
            or offer.get("guild_id") != expected.guild_id
        ):
            raise RepositoryConflict("gacha draw job changed")
        owner = self._normal_offer_owner(offer, offer_id)

        pending = replace(
            expected,
            student=None,
            presentation=None,
            paid_started=False,
            first_acquisition=False,
            failure_code=None,
            stored=None,
            loading_message_id=None if moderated else expected.loading_message_id,
            loading_publication_id=(
                f"{award_id}:loading" if award_id is not None else expected.loading_publication_id
            ),
            claim_owner=None,
            claim_expires_at=None,
            attempts=0,
            next_available_at=at,
            version=expected.version + 1,
        )
        updated = {**offer}
        for key in ("student", "presentation", "stored"):
            updated.pop(key, None)
        exclusion = self._check_costume_exclusion(expected.student.name, excluded=True)
        award = (
            self._secondary_result_actions(
                replace(expected, stored=image), offer, award_id, GachaImageFormat.PNG, at
            )
            if award_id is not None and image is not None
            else ()
        )
        self._transact(
            exclusion,
            *((self._version_check(owner),) if owner is not None else ()),
            self._replace(offer, updated),
            *self._move_job(expected, pending),
            *award,
            *self._settle_acquisition(expected, acquired=moderated),
        )

    def _secondary_result_actions(
        self,
        job: GachaJob,
        offer: DynamoItem,
        result_id: str,
        image_format: GachaImageFormat,
        at: datetime,
    ) -> tuple[TransactWriteItemTypeDef, ...]:
        _validate_offer_id(result_id)
        if (
            result_id == job.offer_id
            or job.stored is None
            or job.stored.key != student_gacha_image_key(result_id, image_format)
        ):
            raise ValueError("gacha secondary result image does not match its identity")
        result = replace(job, presentation=None, expression=None)
        # Records resolves the collector from the redeemed record at the card's result ID.
        identity: DynamoItem = {
            **_offer_key(result_id),
            "guild_id": job.guild_id,
            "owner_key": _text(offer, "owner_key"),
            "state": "redeemed",
            **_serialize_selection(result),
        }
        return (
            self._put_new(
                {
                    **identity,
                    "channel_id": job.channel_id,
                    "debate_id": _text(offer, "debate_id"),
                    "version": 0,
                }
            ),
            self._gallery_result(result, offer_id=result_id, at=at),
        )

    def _reschedule(self, expected: GachaJob, at: datetime) -> None:
        _require_lease(expected, at)
        pending = replace(
            expected,
            claim_owner=None,
            claim_expires_at=None,
            version=expected.version + 1,
            next_available_at=at + _RETRY_DELAY,
        )
        self._transact(*self._move_job(expected, pending))

    def _advance_revenge(self, expected: GachaJob, at: datetime) -> None:
        _require_lease(expected, at)
        attempt = expected.revenge_attempt
        if (
            attempt is None
            or not 1 <= attempt < GACHA_REVENGE_MAX_ATTEMPTS
            or not _has_revenge_failure_receipt(expected)
            or expected.teacher_name is None
        ):
            raise ValueError("gacha revenge advance requires a posted failure and another attempt")
        offer = self._require_offer(_require_id(expected.offer_id))
        if (
            offer.get("state") != "claimed"
            or offer.get("draw_job_id") != expected.job_id
            or _locked_revenge(offer) is not True
        ):
            raise RepositoryConflict("gacha revenge draw job changed")

        pending = replace(
            expected,
            revenge_attempt=attempt + 1,
            revenge_save_sha256=None,
            revenge_failure_message_id=None,
            student=None,
            presentation=None,
            paid_started=False,
            first_acquisition=False,
            failure_code=None,
            loading_message_id=None,
            loading_publication_id=None,
            result_after_message_id=expected.revenge_failure_message_id,
            claim_owner=None,
            claim_expires_at=None,
            attempts=0,
            next_available_at=at,
            version=expected.version + 1,
        )
        updated = {**offer}
        for key in ("student", "presentation", "stored"):
            updated.pop(key, None)
        self._transact(
            self._replace(offer, updated),
            *self._move_job(expected, pending),
            *self._settle_acquisition(expected, acquired=False),
        )

    def _finish(
        self,
        expected: GachaJob,
        at: datetime,
        result_message_id: str | None,
        reopen: bool,
        park: bool,
        revenge_failed: bool,
    ) -> None:
        _require_lease(expected, at)
        special = sum((reopen, park, revenge_failed))
        if special and (expected.kind is not GachaJobKind.DRAW or special > 1):
            raise ValueError("gacha draw settlement is invalid")
        if revenge_failed and (
            expected.revenge_attempt != GACHA_REVENGE_MAX_ATTEMPTS
            or not _has_revenge_failure_receipt(expected)
            or result_message_id is not None
        ):
            raise ValueError("gacha revenge finish requires the posted final failure")
        if (
            reopen
            and expected.revenge_attempt is not None
            and (
                expected.revenge_attempt != 1
                or expected.failure_code != GACHA_REVENGE_NO_CANDIDATES
                or expected.paid_started
                or expected.student is not None
                or expected.stored is not None
                or expected.result_message_id is not None
            )
        ):
            raise ValueError("only a gacha revenge with no initial candidates may reopen")
        actions: list[TransactWriteItemTypeDef] = [
            self._delete(_job_key(expected.job_id), version=expected.version),
            self._delete(_job_pointer_key(expected)),
            self._activity_action(-1),
        ]
        if expected.kind is GachaJobKind.OFFER:
            offer_id = _require_id(expected.offer_id)
            offer = self._require_offer(offer_id)
            if offer.get("notice_job_id") != expected.job_id:
                raise RepositoryConflict("gacha notice job changed")
            updated = {**offer}
            del updated["notice_job_id"]
            actions.append(self._replace(offer, updated))
            if (
                _is_performer_ticket(offer)
                and offer.get("state") == "open"
                and "message_id" not in offer
            ):
                actions.append(
                    self._put_new(
                        {
                            "PK": _owner_key(_text(offer, "owner_key"))["PK"],
                            "SK": f"{_PENDING_TICKET_NOTICE_PREFIX}{_timestamp(at)}#{offer_id}",
                            "offer_id": offer_id,
                        }
                    )
                )
        if expected.kind is GachaJobKind.DRAW:
            offer_id = _require_id(expected.offer_id)
            offer = self._require_offer(offer_id)
            if offer.get("state") != "claimed" or offer.get("draw_job_id") != expected.job_id:
                raise RepositoryConflict("gacha draw job changed")
            if (_locked_revenge(offer) is True) != (expected.revenge_attempt is not None):
                raise RepositoryConflict("gacha draw mode changed")
            updated = {**offer}
            del updated["draw_job_id"]
            updated.update(_serialize_selection(expected))
            if expected.first_acquisition:
                if park or (reopen and expected.stored is not None):
                    updated["first_acquisition"] = True
                else:
                    updated.pop("first_acquisition", None)
                    actions.extend(self._settle_acquisition(expected, acquired=not special))
            if reopen or park:
                updated["state"] = "open"
                updated["result_channel_id"] = expected.channel_id
                updated["result_after_message_id"] = (
                    expected.result_after_message_id or expected.after_message_id
                )
                if park:
                    updated["state"] = "delivery_unconfirmed"
                    if expected.revenge_attempt is not None:
                        updated["state"] = "revenge_delivery_unconfirmed"
                        updated["revenge_attempt"] = expected.revenge_attempt
                        if expected.revenge_save_sha256 is not None:
                            updated["revenge_save_sha256"] = expected.revenge_save_sha256
                        if expected.revenge_failure_message_id is not None:
                            updated["revenge_failure_message_id"] = (
                                expected.revenge_failure_message_id
                            )
                    updated["parked_job_id"] = expected.job_id
                    updated["parked_at"] = _timestamp(at)
                    updated["parked_job_version"] = expected.version
                    updated["parked_job_created_at"] = _timestamp(expected.created_at)
                    updated["parked_after_message_id"] = expected.after_message_id
                    updated["parked_paid_started"] = expected.paid_started
                    if expected.teacher_name is not None and (
                        expected.failure_code == GACHA_SEXUAL_MODERATION_BLOCKED
                        or expected.revenge_attempt is not None
                    ):
                        updated["parked_teacher_name"] = expected.teacher_name
                    if expected.loading_message_id is not None:
                        updated["loading_message_id"] = expected.loading_message_id
                    if expected.loading_publication_id is not None:
                        updated["loading_publication_id"] = expected.loading_publication_id
                    if expected.result_message_id is not None:
                        updated["result_message_id"] = expected.result_message_id
                    if expected.failure_code is not None:
                        updated["failure_code"] = expected.failure_code
                elif expected.revenge_attempt is not None:
                    updated.pop("revenge", None)
                    updated.pop("expression", None)
            elif revenge_failed:
                updated["state"] = "revenge_failed"
                updated["revenge_failure_message_id"] = _require_id(
                    expected.revenge_failure_message_id
                )
                for key in ("student", "presentation", "stored", "expression"):
                    updated.pop(key, None)
            else:
                message_id = expected.result_message_id
                if message_id is None or (
                    result_message_id is not None and message_id != result_message_id
                ):
                    raise ValueError("gacha finish requires a verified result receipt")
                updated["state"] = "redeemed"
                updated.pop("expression", None)
                updated["result_message_id"] = message_id
                updated["result_channel_id"] = expected.channel_id
                if expected.revenge_attempt is None:
                    actions.append(self._gallery_result(expected, offer_id=offer_id, at=at))
                else:
                    actions.extend(
                        self._secondary_result_actions(
                            expected,
                            offer,
                            revenge_result_id(offer_id, expected.revenge_attempt),
                            GachaImageFormat.APNG,
                            at,
                        )
                    )
                owner = self._normal_offer_owner(offer, offer_id)
                if owner is not None:
                    owner_updated = {**owner}
                    del owner_updated["active_offer_id"]
                    actions.append(self._replace(owner, owner_updated))
            actions.append(self._replace(offer, updated))
        self._transact(*actions)

    def _gallery_result(
        self, job: GachaJob, *, offer_id: str, at: datetime
    ) -> TransactWriteItemTypeDef:
        if job.student is None or job.performer is None or job.stored is None:
            raise ValueError("gacha gallery requires the saved reveal")
        posted_at = _timestamp(at)
        selection = _serialize_selection(job)
        return self._put_new(
            {
                "PK": f"GACHA#GUILD#{job.guild_id}",
                "SK": f"RESULT#{posted_at}#{offer_id}",
                "offer_id": offer_id,
                "posted_at": posted_at,
                "performer": selection["performer"],
                "student": selection["student"],
                "stored": selection["stored"],
            }
        )

    def _require_offer(self, offer_id: str) -> DynamoItem:
        offer = self._get(_offer_key(offer_id))
        if offer is None:
            raise RepositoryConflict("gacha offer is missing")
        return offer

    def _normal_offer_owner(self, offer: DynamoItem, offer_id: str) -> DynamoItem | None:
        if _is_performer_ticket(offer):
            return None
        owner = self._get(_owner_key(_text(offer, "owner_key")))
        if owner is None or owner.get("active_offer_id") != offer_id:
            raise RepositoryConflict("gacha active offer changed")
        return owner

    def _get_job(self, job_id: str) -> GachaJob | None:
        item = self._get(_job_key(job_id))
        return None if item is None else _deserialize_job(job_id, item)

    def _owner_fence(self, owner_key: str, owner: DynamoItem | None) -> TransactWriteItemTypeDef:
        if owner is None:
            return {
                "ConditionCheck": {
                    "TableName": self._table_name,
                    "Key": marshal_item(_owner_key(owner_key)),
                    "ConditionExpression": "attribute_not_exists(PK)",
                }
            }
        return {
            "ConditionCheck": {
                "TableName": self._table_name,
                "Key": marshal_item(_owner_key(owner_key)),
                "ConditionExpression": "version=:version",
                "ExpressionAttributeValues": marshal_item({":version": _number(owner, "version")}),
            }
        }

    def _version_check(self, item: DynamoItem) -> TransactWriteItemTypeDef:
        return {
            "ConditionCheck": {
                "TableName": self._table_name,
                "Key": marshal_item({"PK": _text(item, "PK"), "SK": _text(item, "SK")}),
                "ConditionExpression": "version=:version",
                "ExpressionAttributeValues": marshal_item({":version": _number(item, "version")}),
            }
        }

    def _enqueue_actions(self, *jobs: GachaJob) -> tuple[TransactWriteItemTypeDef, ...]:
        if not jobs:
            return ()
        actions: list[TransactWriteItemTypeDef] = []
        for job in jobs:
            actions.append(self._put_new(_serialize_job(job)))
            actions.append(self._put_new({**_job_pointer_key(job), "job_id": job.job_id}))
        actions.append(self._activity_action(len(jobs)))
        return tuple(actions)

    def _move_job(
        self, expected: GachaJob, updated: GachaJob
    ) -> tuple[TransactWriteItemTypeDef, ...]:
        change = self._replace(_serialize_job(expected), _serialize_job(updated))
        before, after = _job_pointer_key(expected), _job_pointer_key(updated)
        if before == after:
            return (change,)
        return (change, self._delete(before), self._put_new({**after, "job_id": updated.job_id}))

    def _activity_action(self, delta: int) -> TransactWriteItemTypeDef:
        values: DynamoItem = {
            ":type": STUDENT_GACHA_ACTIVITY_TYPE,
            ":zero": 0,
            ":limit": _ACTIVITY_LIMIT,
            ":delta": delta,
        }
        if delta > 0:
            values[":limit"] = _ACTIVITY_LIMIT - delta
            condition = (
                "attribute_not_exists(PK) OR "
                "(record_type=:type AND #count >= :zero AND #count <= :limit)"
            )
        else:
            values[":minimum"] = -delta
            condition = "record_type=:type AND #count >= :minimum AND #count <= :limit"
        return {
            "Update": {
                "TableName": self._table_name,
                "Key": marshal_item(STUDENT_GACHA_ACTIVITY_KEY),
                "ConditionExpression": condition,
                "UpdateExpression": (
                    "SET record_type=:type, #count=if_not_exists(#count, :zero)+:delta"
                ),
                "ExpressionAttributeNames": {"#count": "count"},
                "ExpressionAttributeValues": marshal_item(values),
            }
        }

    def _get(self, key: DynamoItem) -> DynamoItem | None:
        response = self._client.get_item(
            TableName=self._table_name,
            Key=marshal_item(key),
            ConsistentRead=True,
        )
        item = response.get("Item")
        return None if item is None else unmarshal_item(item)

    def _put_new(self, item: DynamoItem) -> TransactWriteItemTypeDef:
        return {
            "Put": {
                "TableName": self._table_name,
                "Item": marshal_item(item),
                "ConditionExpression": "attribute_not_exists(PK)",
            }
        }

    def _replace(self, expected: DynamoItem, updated: DynamoItem) -> TransactWriteItemTypeDef:
        version = _number(expected, "version")
        return {
            "Put": {
                "TableName": self._table_name,
                "Item": marshal_item({**updated, "version": version + 1}),
                "ConditionExpression": "version=:version",
                "ExpressionAttributeValues": marshal_item({":version": version}),
            }
        }

    def _delete(self, key: DynamoItem, *, version: int | None = None) -> TransactWriteItemTypeDef:
        if version is None:
            return {"Delete": {"TableName": self._table_name, "Key": marshal_item(key)}}
        return {
            "Delete": {
                "TableName": self._table_name,
                "Key": marshal_item(key),
                "ConditionExpression": "version=:version",
                "ExpressionAttributeValues": marshal_item({":version": version}),
            }
        }

    def _transact(self, *actions: TransactWriteItemTypeDef) -> None:
        # Bound every admission/claim to an open deployment lock and reuse the token
        # when the SDK retries this exact payload.
        transaction = [deployment_lock_open_check(table_name=self._table_name), *actions]
        token = hashlib.sha256(json.dumps(transaction, sort_keys=True).encode()).hexdigest()[:36]
        try:
            self._client.transact_write_items(TransactItems=transaction, ClientRequestToken=token)
        except self._client.exceptions.TransactionCanceledException as error:
            reasons = error.response.get("CancellationReasons", [])
            if reasons and all(
                reason.get("Code") in {"None", "ConditionalCheckFailed", "TransactionConflict"}
                for reason in reasons
            ):
                raise RepositoryConflict("gacha transaction conflict") from None
            raise RepositoryUnavailable from None

    async def _run(self, function: Callable[P, T], *args: P.args, **kwargs: P.kwargs) -> T:
        try:
            return await asyncio.to_thread(function, *args, **kwargs)
        except BotoCoreError, ClientError:
            raise RepositoryUnavailable from None


def _validate_offer_id(offer_id: str) -> None:
    if re.fullmatch(r"[0-9a-f]{32}", offer_id) is None:
        raise ValueError("gacha offer ID is invalid")


def _id(kind: str, key: str) -> str:
    return uuid5(NAMESPACE_URL, f"shittim-chest:student-gacha:{kind}:{key}").hex


def _require_id(value: str | None) -> str:
    if not value:
        raise RepositoryConflict("gacha offer identity is missing")
    return value


def _owner_key(owner_key: str) -> DynamoItem:
    return {"PK": f"GACHA#OWNER#{owner_key}", "SK": "STATE"}


def _ticket_progress_key(owner_key: str) -> DynamoItem:
    return {**_owner_key(owner_key), "SK": "TICKET_PROGRESS"}


def _is_performer_ticket(item: DynamoItem) -> bool:
    return "performer_ticket" in item and _bool(item, "performer_ticket")


def _locked_revenge(item: DynamoItem) -> bool | None:
    if not _is_performer_ticket(item):
        return None
    if "revenge" in item:
        return _bool(item, "revenge")
    # Previously reopened tickets can already have an ordinary selection or result.
    if "student" in item or "stored" in item:
        return False
    return None


def _revenge_attempt(item: DynamoItem) -> int | None:
    if "revenge_attempt" not in item:
        return None
    attempt = _number(item, "revenge_attempt")
    if not 1 <= attempt <= GACHA_REVENGE_MAX_ATTEMPTS or not _is_performer_ticket(item):
        raise RepositoryConflict("gacha revenge attempt is invalid")
    return attempt


def _has_revenge_failure_receipt(job: GachaJob) -> bool:
    return (
        job.performer_ticket
        and job.failure_code not in {None, GACHA_REVENGE_NO_CANDIDATES}
        and bool(job.revenge_failure_message_id)
        and (job.revenge_save_sha256 is None or job.failure_code == GACHA_REVENGE_RESULT_MISSING)
        and job.stored is None
        and job.result_message_id is None
    )


def _is_promoted(item: DynamoItem) -> bool:
    return "promoted" in item and _bool(item, "promoted")


def _reminder_job(
    offer: DynamoItem,
    offer_id: str,
    debate_id: str,
    channel_id: str,
    status_message_id: str,
    at: datetime,
) -> GachaJob:
    is_ticket = _is_performer_ticket(offer)
    return GachaJob(
        job_id=_id("ticket-reminder" if is_ticket else "reminder", debate_id),
        kind=GachaJobKind.OFFER,
        guild_id=_text(offer, "guild_id"),
        channel_id=channel_id,
        after_message_id=status_message_id,
        offer_id=offer_id,
        created_at=at,
        next_available_at=at,
        previous_offer_channel_id=_optional_text(offer, "channel_id"),
        previous_offer_message_id=_optional_text(offer, "message_id"),
        performer_ticket=is_ticket,
    )


def _eligible_key(debate_id: str) -> DynamoItem:
    return {"PK": f"GACHA#DEBATE#{debate_id}", "SK": "ELIGIBILITY"}


def _offer_key(offer_id: str) -> DynamoItem:
    return {"PK": f"GACHA#OFFER#{offer_id}", "SK": "META"}


def _costume_exclusion_key(costume: str) -> DynamoItem:
    return {"PK": _COSTUME_EXCLUSIONS, "SK": costume}


def _acquisition_key(job: GachaJob) -> DynamoItem:
    if job.student is None:
        raise ValueError("gacha acquisition requires a student")
    return {"PK": f"GACHA#ACQUISITION#{job.guild_id}", "SK": job.student.name}


def _first_acquisition(item: DynamoItem) -> bool:
    return "first_acquisition" in item and _bool(item, "first_acquisition")


def _job_key(job_id: str) -> DynamoItem:
    return {"PK": f"GACHA#JOB#{job_id}", "SK": "META"}


def _job_pointer_key(job: GachaJob) -> DynamoItem:
    return {
        "PK": STUDENT_GACHA_ACTIVITY_KEY["PK"],
        "SK": f"JOB#{_timestamp(job.next_available_at)}#{job.job_id}",
    }


def _serialize_selection(job: GachaJob) -> DynamoItem:
    item: DynamoItem = {}
    if job.student is not None:
        student: DynamoItem = {"name": job.student.name, "school": job.student.school}
        if job.student.rarity is not None:
            student["rarity"] = job.student.rarity
        item["student"] = student
    if job.performer is not None:
        item["performer"] = job.performer.value
    if job.expression is not None:
        item["expression"] = job.expression.value
    if job.presentation is not None:
        item["presentation"] = {
            "appearance": job.presentation.appearance,
            "club": job.presentation.club,
            "role": job.presentation.role,
            "weapon": job.presentation.weapon,
            "greeting": list(job.presentation.greeting),
        }
    if job.stored is not None:
        item["stored"] = {
            "key": job.stored.key,
            "version_id": job.stored.version_id,
            "sha256": job.stored.sha256,
        }
    return item


def _serialize_job(job: GachaJob) -> DynamoItem:
    item: DynamoItem = {
        **_job_key(job.job_id),
        "kind": job.kind.value,
        "guild_id": job.guild_id,
        "channel_id": job.channel_id,
        "after_message_id": job.after_message_id,
        "created_at": _timestamp(job.created_at),
        "next_available_at": _timestamp(job.next_available_at),
        "paid_started": job.paid_started,
        "offer_superseded": job.offer_superseded,
        "attempts": job.attempts,
        "version": job.version,
        **_serialize_selection(job),
    }
    optional: DynamoItem = {
        "remaining": job.remaining,
        "offer_id": job.offer_id,
        "teacher_name": job.teacher_name,
        "loading_message_id": job.loading_message_id,
        "loading_publication_id": job.loading_publication_id,
        "result_message_id": job.result_message_id,
        "result_after_message_id": job.result_after_message_id,
        "offer_message_id": job.offer_message_id,
        "previous_offer_channel_id": job.previous_offer_channel_id,
        "previous_offer_message_id": job.previous_offer_message_id,
        "failure_code": job.failure_code,
        "claim_owner": job.claim_owner,
        "revenge_attempt": job.revenge_attempt,
        "revenge_save_sha256": job.revenge_save_sha256,
        "revenge_failure_message_id": job.revenge_failure_message_id,
        "claim_expires_at": (
            None if job.claim_expires_at is None else _timestamp(job.claim_expires_at)
        ),
    }
    item.update({key: value for key, value in optional.items() if value is not None})
    if job.performer_ticket:
        item["performer_ticket"] = True
    if job.promoted:
        item["promoted"] = True
    if job.first_acquisition:
        item["first_acquisition"] = True
    return item


def _deserialize_job(job_id: str, item: DynamoItem) -> GachaJob:
    return GachaJob(
        job_id=job_id,
        kind=GachaJobKind(_text(item, "kind")),
        guild_id=_text(item, "guild_id"),
        channel_id=_text(item, "channel_id"),
        after_message_id=_text(item, "after_message_id"),
        created_at=_datetime(item, "created_at"),
        next_available_at=_datetime(item, "next_available_at"),
        remaining=None if "remaining" not in item else _number(item, "remaining"),
        offer_id=_optional_text(item, "offer_id"),
        teacher_name=_optional_text(item, "teacher_name"),
        student=_student(item),
        performer=_performer(item),
        expression=_expression(item),
        presentation=_presentation(item),
        paid_started=_bool(item, "paid_started"),
        first_acquisition=_first_acquisition(item),
        stored=_stored(item),
        loading_message_id=_optional_text(item, "loading_message_id"),
        loading_publication_id=_optional_text(item, "loading_publication_id"),
        result_message_id=_optional_text(item, "result_message_id"),
        result_after_message_id=_optional_text(item, "result_after_message_id"),
        offer_message_id=_optional_text(item, "offer_message_id"),
        previous_offer_channel_id=_optional_text(item, "previous_offer_channel_id"),
        previous_offer_message_id=_optional_text(item, "previous_offer_message_id"),
        offer_superseded=_bool(item, "offer_superseded"),
        failure_code=_optional_text(item, "failure_code"),
        attempts=_number(item, "attempts"),
        version=_number(item, "version"),
        claim_owner=_optional_text(item, "claim_owner"),
        claim_expires_at=_optional_datetime(item, "claim_expires_at"),
        performer_ticket=_is_performer_ticket(item),
        promoted=_is_promoted(item),
        revenge_attempt=_revenge_attempt(item),
        revenge_save_sha256=_optional_text(item, "revenge_save_sha256"),
        revenge_failure_message_id=_optional_text(item, "revenge_failure_message_id"),
    )


def _student(item: DynamoItem) -> Student | None:
    source = _optional_map(item, "student")
    if source is None:
        return None
    rarity = _number(source, "rarity") if "rarity" in source else None
    if rarity is not None and rarity not in STUDENT_GACHA_RARITIES:
        raise RepositoryConflict("gacha student rarity is invalid")
    return Student(_text(source, "name"), _text(source, "school"), rarity=rarity)


def _performer(item: DynamoItem) -> ParticipantSlot | None:
    value = _optional_text(item, "performer")
    return None if value is None else ParticipantSlot(value)


def _expression(item: DynamoItem) -> GachaExpression | None:
    value = _optional_text(item, "expression")
    try:
        return None if value is None else GachaExpression(value)
    except ValueError as error:
        raise RepositoryConflict("gacha expression is invalid") from error


def _presentation(item: DynamoItem) -> GachaPresentation | None:
    source = _optional_map(item, "presentation")
    if source is None:
        return None
    student = _student(item)
    performer = _performer(item)
    greeting = source.get("greeting")
    if student is None or performer is None or not isinstance(greeting, list) or len(greeting) != 3:
        raise RepositoryConflict("gacha presentation is invalid")
    first, second, third = greeting
    if not isinstance(first, str) or not isinstance(second, str) or not isinstance(third, str):
        raise RepositoryConflict("gacha greeting is invalid")
    return GachaPresentation(
        student=student,
        performer=performer,
        appearance=_text(source, "appearance"),
        club=_text(source, "club"),
        role=_text(source, "role"),
        weapon=_text(source, "weapon"),
        greeting=(first, second, third),
    )


def _stored(item: DynamoItem) -> StoredGachaImage | None:
    source = _optional_map(item, "stored")
    if source is None:
        return None
    return StoredGachaImage(
        key=_text(source, "key"),
        version_id=_text(source, "version_id"),
        sha256=_text(source, "sha256"),
    )


def _optional_map(item: DynamoItem, name: str) -> DynamoItem | None:
    value = item.get(name)
    if value is None or isinstance(value, dict):
        return value
    raise RepositoryConflict("gacha record contains an invalid map")


def _bool(item: DynamoItem, name: str) -> bool:
    value = item.get(name)
    if not isinstance(value, bool):
        raise RepositoryConflict("gacha record contains an invalid boolean")
    return value


def _number(item: DynamoItem, name: str) -> int:
    value = item.get(name)
    if type(value) is not int or value < 0:
        raise RepositoryConflict("gacha record contains an invalid number")
    return value


def _text(item: DynamoItem, name: str) -> str:
    value = item.get(name)
    if not isinstance(value, str) or not value:
        raise RepositoryConflict("gacha record contains invalid text")
    return value


def _optional_text(item: DynamoItem, name: str) -> str | None:
    return None if name not in item else _text(item, name)


def _timestamp(at: datetime) -> str:
    if at.tzinfo is None or at.utcoffset() != UTC.utcoffset(at):
        raise ValueError("gacha time must be UTC")
    return at.isoformat(timespec="microseconds").replace("+00:00", "Z")


def _datetime(item: DynamoItem, name: str) -> datetime:
    value = datetime.fromisoformat(_text(item, name))
    _timestamp(value)
    return value


def _optional_datetime(item: DynamoItem, name: str) -> datetime | None:
    return None if name not in item else _datetime(item, name)


def _require_lease(job: GachaJob, at: datetime) -> None:
    if job.claim_owner is None or job.claim_expires_at is None or job.claim_expires_at <= at:
        raise RepositoryConflict("gacha claim has expired")
