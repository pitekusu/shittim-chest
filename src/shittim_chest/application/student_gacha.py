"""Process one durable student-gacha publication or draw at a time."""

from __future__ import annotations

import asyncio
import logging
import secrets
from bisect import bisect_right
from dataclasses import replace
from datetime import datetime
from hashlib import sha256
from itertools import accumulate
from typing import TYPE_CHECKING, Protocol
from uuid import NAMESPACE_URL, uuid5

from shittim_chest.application.ports import RepositoryConflict, RepositoryUnavailable
from shittim_chest.application.student_gacha_discord import GachaDeliveryFailure
from shittim_chest.application.student_gacha_models import (
    GACHA_REVENGE_MAX_ATTEMPTS,
    GACHA_REVENGE_NO_CANDIDATES,
    GACHA_REVENGE_RESULT_MISSING,
    GACHA_SEXUAL_MODERATION_BLOCKED,
    GachaExpression,
    GachaGenerationFailure,
    GachaImageFormat,
    revenge_result_id,
    student_gacha_image_key,
)
from shittim_chest.application.student_gacha_state import GachaAcquisitionPending
from shittim_chest.domain import PARTICIPANTS

if TYPE_CHECKING:
    from shittim_chest.application.ports import Clock
    from shittim_chest.application.student_gacha_models import (
        GachaPresentation,
        SchoolBranding,
        StoredGachaImage,
        Student,
    )
    from shittim_chest.application.student_gacha_state import GachaJob, GachaOffer
    from shittim_chest.domain import ParticipantSlot

_LOGGER = logging.getLogger("shittim_chest")
_JOB_TIMEOUT_SECONDS = 330
_IDLE_POLL_SECONDS = 5
_NOTICE_ATTEMPTS = 8
_DRAW_ATTEMPTS = 12
_RARITY_WEIGHTS = (5, 55, 30, 8, 2)
_PROMOTED_RARITIES = (0, 3, 4)


class _Store(Protocol):
    async def get_offer(self, offer_id: str) -> GachaOffer | None: ...
    async def excluded_costumes(self) -> frozenset[str]: ...
    async def claim_next(self, *, claim_owner: str, at: datetime) -> GachaJob | None: ...
    async def checkpoint(
        self, expected: GachaJob, updated: GachaJob, *, at: datetime
    ) -> GachaJob: ...
    async def reschedule(self, expected: GachaJob, *, at: datetime) -> None: ...
    async def advance_revenge(self, expected: GachaJob, *, at: datetime) -> None: ...
    async def reroll(
        self,
        expected: GachaJob,
        *,
        at: datetime,
        award_id: str | None = None,
        image: StoredGachaImage | None = None,
    ) -> None: ...
    async def finish(
        self,
        expected: GachaJob,
        *,
        at: datetime,
        result_message_id: str | None = None,
        reopen: bool = False,
        park: bool = False,
        revenge_failed: bool = False,
    ) -> None: ...


class _Media(Protocol):
    async def roster(self) -> tuple[Student, ...]: ...
    async def loading_gif(self, *, promoted: bool = False) -> bytes: ...
    async def performer_reference(self, performer: ParticipantSlot) -> bytes: ...
    async def costume_reference(self, student: Student) -> bytes: ...
    async def school_branding(self, school: str) -> SchoolBranding: ...
    async def save(self, draw_id: str, apng: bytes) -> StoredGachaImage: ...
    async def save_moderation(
        self, draw_id: str, *, performer: ParticipantSlot, first_acquisition: bool
    ) -> StoredGachaImage: ...
    async def moderation_image(self, performer: ParticipantSlot) -> bytes: ...
    async def load(self, stored: StoredGachaImage) -> bytes: ...
    async def find(self, draw_id: str) -> StoredGachaImage | None: ...


class _Affection(Protocol):
    async def get_affection_score(self, requester_id: str, participant: ParticipantSlot) -> int: ...


class _Generator(Protocol):
    async def prepare(
        self, *, student: Student, performer: ParticipantSlot, costume_reference: bytes
    ) -> GachaPresentation: ...
    async def render(
        self,
        presentation: GachaPresentation,
        *,
        teacher_name: str,
        performer_reference: bytes,
        costume_reference: bytes,
        school_branding: SchoolBranding,
        expression: GachaExpression,
        first_acquisition: bool,
    ) -> bytes: ...


class _Discord(Protocol):
    async def send_progress(
        self,
        *,
        guild_id: str,
        channel_id: str,
        publication_id: str,
        after_message_id: str | None,
        remaining: int,
    ) -> str: ...
    async def send_offer(
        self,
        *,
        guild_id: str,
        channel_id: str,
        publication_id: str,
        after_message_id: str | None,
        offer_id: str,
        performer_ticket: bool = False,
    ) -> str: ...
    async def send_loading(
        self,
        *,
        guild_id: str,
        channel_id: str,
        publication_id: str,
        after_message_id: str | None,
        content: bytes,
        revenge_attempt: int | None = None,
    ) -> str: ...
    async def find_loading(
        self,
        *,
        guild_id: str,
        channel_id: str,
        publication_id: str,
        after_message_id: str | None,
        content: bytes,
    ) -> str | None: ...
    async def send_result(
        self,
        *,
        guild_id: str,
        channel_id: str,
        publication_id: str,
        after_message_id: str | None,
        content: bytes,
        image_format: GachaImageFormat,
        revenge_attempt: int | None = None,
    ) -> str: ...
    async def send_gallery_notice(
        self,
        *,
        guild_id: str,
        channel_id: str,
        publication_id: str,
        result_message_id: str,
    ) -> str: ...
    async def send_failure(
        self,
        *,
        guild_id: str,
        channel_id: str,
        publication_id: str,
        after_message_id: str | None,
        retryable: bool,
        performer_ticket: bool = False,
    ) -> str: ...
    async def send_moderation(
        self,
        *,
        guild_id: str,
        channel_id: str,
        publication_id: str,
        after_message_id: str | None,
        content: bytes,
    ) -> str: ...
    async def send_revenge_failure(
        self,
        *,
        guild_id: str,
        channel_id: str,
        publication_id: str,
        after_message_id: str | None,
        content: bytes,
        attempt: int,
    ) -> str: ...
    async def send_revenge_no_candidates(
        self,
        *,
        guild_id: str,
        channel_id: str,
        publication_id: str,
        after_message_id: str | None,
    ) -> str: ...
    async def disable_offer(self, *, guild_id: str, channel_id: str, message_id: str) -> None: ...
    async def delete_loading(
        self,
        *,
        guild_id: str,
        channel_id: str,
        message_id: str,
        revenge_attempt: int | None = None,
    ) -> None: ...


class StudentGachaWorker:
    def __init__(
        self,
        *,
        store: _Store,
        affection: _Affection,
        media: _Media,
        generator: _Generator,
        discord: _Discord,
        clock: Clock,
        claim_owner: str,
    ) -> None:
        self._store = store
        self._affection = affection
        self._media = media
        self._generator = generator
        self._discord = discord
        self._clock = clock
        self._claim_owner = claim_owner

    async def run(self, stop: asyncio.Event) -> None:
        while not stop.is_set():
            try:
                if await self.process_next():
                    continue
            except RepositoryUnavailable, RepositoryConflict:
                _LOGGER.warning("student_gacha_repository_retry")
            try:
                async with asyncio.timeout(_IDLE_POLL_SECONDS):
                    await stop.wait()
            except TimeoutError:
                pass

    async def process_next(self) -> bool:
        job = await self._store.claim_next(claim_owner=self._claim_owner, at=self._clock.now())
        if job is None:
            return False
        try:
            async with asyncio.timeout(_JOB_TIMEOUT_SECONDS):
                if job.kind == "draw":
                    await self._draw(job)
                else:
                    await self._notice(job)
        except TimeoutError:
            # A paid-call checkpoint or a Discord receipt may already exist.
            # Let lease recovery reload the latest durable job.
            _LOGGER.warning("student_gacha_job_timeout", extra={"draw_job_id": job.job_id})
        return True

    async def _notice(self, job: GachaJob) -> None:
        try:
            if job.kind == "offer":
                job = await self._offer(job)
            else:
                await self._discord.send_progress(
                    guild_id=job.guild_id,
                    channel_id=job.channel_id,
                    publication_id=job.job_id,
                    after_message_id=job.after_message_id,
                    remaining=_required(job.remaining),
                )
        except GachaDeliveryFailure as error:
            _LOGGER.warning("student_gacha_notice_failed", extra={"draw_job_id": job.job_id})
            if error.retryable and job.attempts < _NOTICE_ATTEMPTS:
                # The offer checkpoint may have advanced the lease's revision.
                # That path will be recovered from the persisted receipt.
                await self._store.reschedule(job, at=self._clock.now())
                return
        await self._store.finish(job, at=self._clock.now())

    async def _offer(self, job: GachaJob) -> GachaJob:
        offer_id = _required(job.offer_id)
        if job.offer_message_id is None:
            offer = await self._store.get_offer(offer_id)
            if offer is None or not offer.live:
                return job
            message_id = await self._discord.send_offer(
                guild_id=job.guild_id,
                channel_id=job.channel_id,
                publication_id=job.job_id,
                after_message_id=job.after_message_id,
                offer_id=offer_id,
                performer_ticket=offer.performer_ticket,
            )
            job = await self._checkpoint(job, offer_message_id=message_id)

        if job.offer_superseded:
            await self._disable(job.guild_id, job.channel_id, job.offer_message_id)
        elif job.previous_offer_channel_id is not None:
            await self._disable(
                job.guild_id, job.previous_offer_channel_id, job.previous_offer_message_id
            )
        return job

    async def _disable(self, guild_id: str, channel_id: str, message_id: str | None) -> None:
        if message_id is None:
            return
        try:
            await self._discord.disable_offer(
                guild_id=guild_id, channel_id=channel_id, message_id=message_id
            )
        except GachaDeliveryFailure:
            # The persisted offer binding already rejects the former button.
            _LOGGER.warning("student_gacha_disable_button_failed")

    async def _draw(self, job: GachaJob) -> None:
        if job.revenge_attempt is not None:
            await self._draw_revenge(job, attempt=job.revenge_attempt)
            return
        if job.failure_code is None and job.stored is None:
            prepared = await self._prepare_draw(job)
            if prepared is None:
                return
            job = prepared
        try:
            if job.failure_code == GACHA_SEXUAL_MODERATION_BLOCKED:
                await self._settle_moderation(job)
            elif job.paid_started and job.stored is None and job.failure_code is None:
                await self._store.reschedule(job, at=self._clock.now())
            elif job.failure_code is not None:
                await self._settle_failure(job)
            else:
                await self._publish_result(job)
        except GachaDeliveryFailure as error:
            _LOGGER.warning("student_gacha_delivery_failed", extra={"draw_job_id": job.job_id})
            # A permanent failure with ambiguous history cannot safely be
            # reopened from another channel. Preserve the saved image and IDs.
            if not error.retryable:
                await self._park(job)
            else:
                await self._reschedule_draw(job, ambiguous=error.ambiguous)
        except GachaGenerationFailure:
            # Read the same immutable S3 object again after a transient failure.
            await self._reschedule_draw(job, ambiguous=True)

    async def _draw_revenge(self, job: GachaJob, *, attempt: int) -> None:
        try:
            if job.failure_code is None and job.stored is None:
                if job.paid_started:
                    job = await self._recover_revenge_result(job)
                else:
                    job = await self._select_revenge_costume(job, attempt=attempt)
                    if job.failure_code is None:
                        job = await self._start_revenge_loading(job, attempt=attempt)
                        generated = await self._generate(job)
                        if generated is None:
                            return
                        job = generated
            if job.failure_code == GACHA_REVENGE_NO_CANDIDATES:
                await self._discord.send_revenge_no_candidates(
                    guild_id=job.guild_id,
                    channel_id=job.channel_id,
                    publication_id=job.job_id,
                    after_message_id=job.result_after_message_id or job.after_message_id,
                )
                await self._store.finish(job, at=self._clock.now(), reopen=True)
            elif job.failure_code is not None:
                job = await self._publish_revenge_failure(job, attempt=attempt)
                await self._remove_loading(job)
                if attempt < GACHA_REVENGE_MAX_ATTEMPTS:
                    await self._store.advance_revenge(job, at=self._clock.now())
                else:
                    await self._store.finish(job, at=self._clock.now(), revenge_failed=True)
                    await self._disable(job.guild_id, job.channel_id, job.after_message_id)
            else:
                await self._publish_result(job)
        except GachaDeliveryFailure as error:
            _LOGGER.warning("student_gacha_delivery_failed", extra={"draw_job_id": job.job_id})
            if error.retryable:
                await self._reschedule_draw(job, ambiguous=True)
            else:
                await self._park(job)
        except GachaGenerationFailure:
            await self._reschedule_draw(job, ambiguous=True)

    async def _select_revenge_costume(self, job: GachaJob, *, attempt: int) -> GachaJob:
        if job.student is not None:
            return job
        excluded = await self._store.excluded_costumes()
        if excluded:
            candidates = tuple(
                student for student in await self._media.roster() if student.name in excluded
            )
        else:
            candidates = ()
        if candidates:
            return await self._checkpoint(job, student=secrets.choice(candidates))
        if attempt == 1:
            return await self._checkpoint(
                job, failure_code=GACHA_REVENGE_NO_CANDIDATES, teacher_name=None
            )
        raise GachaGenerationFailure("gacha_revenge_candidate_unavailable")

    async def _start_revenge_loading(self, job: GachaJob, *, attempt: int) -> GachaJob:
        if job.loading_message_id is not None:
            return job
        message_id = await self._discord.send_loading(
            guild_id=job.guild_id,
            channel_id=job.channel_id,
            publication_id=f"{job.job_id}:revenge:{attempt}",
            after_message_id=job.result_after_message_id or job.after_message_id,
            content=await self._media.loading_gif(),
            revenge_attempt=attempt,
        )
        return await self._checkpoint(job, loading_message_id=message_id)

    async def _recover_revenge_result(self, job: GachaJob) -> GachaJob:
        if job.revenge_save_sha256 is None:
            # No worker can have saved this attempt without first recording its digest.
            return await self._checkpoint(job, failure_code="image_response_unknown")
        result_id = _result_id(job)
        stored = await self._media.find(result_id)
        if stored is None:
            return await self._checkpoint(job, failure_code=GACHA_REVENGE_RESULT_MISSING)
        if (
            stored.key != student_gacha_image_key(result_id, GachaImageFormat.APNG)
            or stored.sha256 != job.revenge_save_sha256
        ):
            raise GachaGenerationFailure("gacha_result_conflict", ambiguous=True)
        return await self._checkpoint(job, stored=stored, teacher_name=None)

    async def _publish_revenge_failure(self, job: GachaJob, *, attempt: int) -> GachaJob:
        if job.revenge_failure_message_id is not None:
            return job
        message_id = await self._discord.send_revenge_failure(
            guild_id=job.guild_id,
            channel_id=job.channel_id,
            publication_id=f"{job.job_id}:revenge:{attempt}",
            after_message_id=job.loading_message_id
            or job.result_after_message_id
            or job.after_message_id,
            content=await self._media.moderation_image(_required(job.performer)),
            attempt=attempt,
        )
        return await self._checkpoint(job, revenge_failure_message_id=message_id)

    async def _prepare_draw(self, job: GachaJob) -> GachaJob | None:
        if job.paid_started:
            try:
                stored = await self._media.find(_required(job.offer_id))
            except GachaGenerationFailure:
                await self._reschedule_draw(job, ambiguous=True)
                return None
            if stored is None:
                return await self._checkpoint(
                    job, failure_code="image_response_unknown", teacher_name=None
                )
            return await self._checkpoint(job, stored=stored, teacher_name=None)
        if job.loading_message_id is None:
            try:
                gif = await self._media.loading_gif(promoted=job.promoted)
                message_id = await self._discord.send_loading(
                    guild_id=job.guild_id,
                    channel_id=job.channel_id,
                    publication_id=job.loading_publication_id or job.job_id,
                    after_message_id=job.after_message_id,
                    content=gif,
                )
            except GachaGenerationFailure as error:
                return await self._checkpoint(job, failure_code=error.code, teacher_name=None)
            except GachaDeliveryFailure as error:
                _LOGGER.warning("student_gacha_loading_failed", extra={"draw_job_id": job.job_id})
                if not error.retryable or job.attempts >= _DRAW_ATTEMPTS:
                    if error.ambiguous:
                        job = await self._checkpoint(
                            job, failure_code="gacha_loading_unconfirmed", teacher_name=None
                        )
                    await self._park(job)
                else:
                    await self._store.reschedule(job, at=self._clock.now())
                return None
            job = await self._checkpoint(job, loading_message_id=message_id)
        return await self._generate(job)

    async def _reschedule_draw(self, job: GachaJob, *, ambiguous: bool) -> None:
        if job.attempts < _DRAW_ATTEMPTS:
            await self._store.reschedule(job, at=self._clock.now())
        elif ambiguous or job.loading_message_id is not None or job.stored is not None:
            await self._park(job)
        else:
            await self._store.finish(job, at=self._clock.now(), reopen=True)

    async def _park(self, job: GachaJob) -> None:
        await self._store.finish(job, at=self._clock.now(), park=True)
        _LOGGER.error("student_gacha_requires_recovery offer_id=%s", _required(job.offer_id))

    async def _generate(self, job: GachaJob) -> GachaJob | None:
        offer_id = _required(job.offer_id)
        try:
            teacher_name = job.teacher_name
            if teacher_name is None:
                raise GachaGenerationFailure("gacha_recovery_without_name")
            if job.revenge_attempt is None:
                selected = await self._select_costume(job)
                if selected is None:
                    return None
                job = selected
            performer = _required(job.performer)
            student = _required(job.student)
            if job.expression is None:
                expression = await self._draw_expression(offer_id, performer)
                job = await self._checkpoint(job, expression=expression)
            school_branding = await self._media.school_branding(student.school)
            costume_reference = await self._media.costume_reference(student)
            if job.presentation is None:
                presentation = await self._generator.prepare(
                    student=student, performer=performer, costume_reference=costume_reference
                )
                job = await self._checkpoint(job, presentation=presentation)
            performer_reference = await self._media.performer_reference(performer)
            job = await self._checkpoint(job, paid_started=True)
            apng = await self._generator.render(
                _required(job.presentation),
                teacher_name=teacher_name,
                performer_reference=performer_reference,
                costume_reference=costume_reference,
                school_branding=school_branding,
                expression=_required(job.expression),
                first_acquisition=job.first_acquisition,
            )
            if job.revenge_attempt is not None:
                job = await self._checkpoint(job, revenge_save_sha256=sha256(apng).hexdigest())
            stored = await self._media.save(_result_id(job), apng)
            return await self._checkpoint(job, stored=stored, teacher_name=None)
        except GachaAcquisitionPending:
            # Yield the queue for delivery recovery without starting an image call. If the
            # earlier card remains parked, do not hold the runtime open indefinitely.
            if job.attempts >= _DRAW_ATTEMPTS and job.revenge_attempt is None:
                return await self._checkpoint(
                    job, failure_code="gacha_acquisition_pending", teacher_name=None
                )
            await self._reschedule_draw(job, ambiguous=True)
            return None
        except GachaGenerationFailure as error:
            _LOGGER.warning(
                "student_gacha_generation_failed offer_id=%s reason_code=%s",
                offer_id,
                error.code,
            )
            if job.revenge_attempt is not None:
                if job.revenge_save_sha256 is not None:
                    await self._reschedule_draw(job, ambiguous=True)
                    return None
                return await self._checkpoint(job, failure_code=error.code)
            if error.ambiguous and job.paid_started:
                # Recovery consults S3 before allowing an explicit retry.
                return job
            if error.code == GACHA_SEXUAL_MODERATION_BLOCKED:
                return await self._checkpoint(job, failure_code=error.code)
            return await self._checkpoint(job, failure_code=error.code, teacher_name=None)

    async def _select_costume(self, job: GachaJob) -> GachaJob | None:
        excluded = await self._store.excluded_costumes()
        if job.student is not None:
            if job.student.name in excluded:
                await self._store.reroll(job, at=self._clock.now())
                return None
            return job
        roster = tuple(
            student for student in await self._media.roster() if student.name not in excluded
        )
        return await self._checkpoint(
            job,
            student=_draw_student(roster, promoted=job.promoted),
            performer=job.performer or secrets.choice(PARTICIPANTS),
        )

    async def _draw_expression(self, offer_id: str, performer: ParticipantSlot) -> GachaExpression:
        try:
            offer = _required(await self._store.get_offer(offer_id))
            score = await self._affection.get_affection_score(offer.requester_id, performer)
        except (RepositoryUnavailable, RepositoryConflict) as error:
            raise GachaGenerationFailure("gacha_affection_unavailable") from error
        if score < 300:
            return GachaExpression.UNHAPPY
        if score < 700:
            return GachaExpression.NEUTRAL
        return GachaExpression.SMILE

    async def _remove_loading(self, job: GachaJob) -> None:
        if job.loading_message_id is not None:
            await self._discord.delete_loading(
                guild_id=job.guild_id,
                channel_id=job.channel_id,
                message_id=job.loading_message_id,
                revenge_attempt=job.revenge_attempt,
            )

    async def _settle_failure(self, job: GachaJob) -> None:
        if job.failure_code == "gacha_loading_unconfirmed" and job.loading_message_id is None:
            message_id = await self._discord.find_loading(
                guild_id=job.guild_id,
                channel_id=job.channel_id,
                publication_id=job.loading_publication_id or job.job_id,
                after_message_id=job.after_message_id,
                content=await self._media.loading_gif(promoted=job.promoted),
            )
            if message_id is not None:
                job = await self._checkpoint(job, loading_message_id=message_id)
        await self._remove_loading(job)
        try:
            await self._discord.send_failure(
                guild_id=job.guild_id,
                channel_id=job.channel_id,
                publication_id=job.job_id,
                after_message_id=job.after_message_id,
                retryable=True,
                performer_ticket=job.performer_ticket,
            )
        except GachaDeliveryFailure as error:
            if error.retryable and job.attempts < _NOTICE_ATTEMPTS:
                await self._store.reschedule(job, at=self._clock.now())
                return
        await self._store.finish(job, at=self._clock.now(), reopen=True)

    async def _settle_moderation(self, job: GachaJob) -> None:
        award_id = uuid5(
            NAMESPACE_URL,
            f"shittim-chest:student-gacha:moderation:{_required(job.offer_id)}:"
            f"{_required(job.student).name}",
        ).hex
        image = await self._media.find(award_id)
        if image is None:
            image = await self._media.save_moderation(
                award_id,
                performer=_required(job.performer),
                first_acquisition=job.first_acquisition,
            )
        if image.image_format is not GachaImageFormat.PNG:
            raise GachaGenerationFailure("gacha_moderation_image_invalid")
        content = await self._media.load(image)
        try:
            await self._discord.send_moderation(
                guild_id=job.guild_id,
                channel_id=job.channel_id,
                publication_id=award_id,
                after_message_id=job.loading_message_id or job.after_message_id,
                content=content,
            )
        except GachaDeliveryFailure as error:
            if error.retryable and job.attempts < _NOTICE_ATTEMPTS:
                await self._store.reschedule(job, at=self._clock.now())
                return
            _LOGGER.warning("student_gacha_moderation_notice_failed")
        try:
            await self._remove_loading(job)
        except GachaDeliveryFailure:
            _LOGGER.warning("student_gacha_moderation_loading_delete_failed")
        await self._store.reroll(job, at=self._clock.now(), award_id=award_id, image=image)

    async def _publish_result(self, job: GachaJob) -> None:
        result_id = _result_id(job)
        if job.result_message_id is None:
            stored = _required(job.stored)
            content = await self._media.load(stored)
            await self._remove_loading(job)
            message_id = await self._discord.send_result(
                guild_id=job.guild_id,
                channel_id=job.channel_id,
                publication_id=result_id,
                after_message_id=job.result_after_message_id or job.after_message_id,
                content=content,
                image_format=stored.image_format,
                revenge_attempt=job.revenge_attempt,
            )
            job = await self._checkpoint(job, result_message_id=message_id)
        result_message_id = _required(job.result_message_id)
        await self._store.finish(job, at=self._clock.now(), result_message_id=result_message_id)
        try:
            await self._discord.send_gallery_notice(
                guild_id=job.guild_id,
                channel_id=job.channel_id,
                publication_id=result_id,
                result_message_id=result_message_id,
            )
        except GachaDeliveryFailure:
            _LOGGER.warning(
                "student_gacha_gallery_notice_failed", extra={"draw_job_id": job.job_id}
            )
        await self._disable(job.guild_id, job.channel_id, job.after_message_id)

    async def _checkpoint(self, job: GachaJob, **changes: object) -> GachaJob:
        return await self._store.checkpoint(job, replace(job, **changes), at=self._clock.now())


def _required[Value](value: Value | None) -> Value:
    if value is None:
        raise RepositoryConflict("student gacha job is incomplete")
    return value


def _result_id(job: GachaJob) -> str:
    offer_id = _required(job.offer_id)
    if job.revenge_attempt is None:
        return offer_id
    return revenge_result_id(offer_id, job.revenge_attempt)


def _draw_student(roster: tuple[Student, ...], *, promoted: bool = False) -> Student:
    rarities = _PROMOTED_RARITIES if promoted else range(len(_RARITY_WEIGHTS))
    groups = [
        (candidates, _RARITY_WEIGHTS[rarity])
        for rarity in rarities
        if (candidates := tuple(student for student in roster if student.rarity == rarity))
    ]
    if not groups:
        raise GachaGenerationFailure("gacha_costumes_exhausted")
    thresholds = tuple(accumulate(weight for _, weight in groups))
    group = bisect_right(thresholds, secrets.randbelow(thresholds[-1]))
    candidates, _ = groups[group]
    return secrets.choice(candidates)
