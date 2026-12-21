"""Test recruitment probabilities and durable draw recovery."""

from dataclasses import replace
from datetime import UTC, datetime
from hashlib import sha256
from typing import cast
from unittest.mock import AsyncMock, Mock

import pytest

from shittim_chest.application.ports import Clock, RepositoryUnavailable
from shittim_chest.application.student_gacha import (
    StudentGachaWorker,
    _Affection,
    _Discord,
    _draw_student,
    _Generator,
    _Media,
    _Store,
)
from shittim_chest.application.student_gacha_discord import GachaDeliveryFailure
from shittim_chest.application.student_gacha_models import (
    GACHA_REVENGE_NO_CANDIDATES,
    GACHA_REVENGE_RESULT_MISSING,
    GACHA_SEXUAL_MODERATION_BLOCKED,
    GachaExpression,
    GachaGenerationFailure,
    GachaImageFormat,
    GachaPresentation,
    SchoolBranding,
    StoredGachaImage,
    Student,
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

NOW = datetime(2026, 11, 14, tzinfo=UTC)
OFFER = "e" * 32
REQUESTER = "104"
STORED = StoredGachaImage(f"student-gacha/results/{OFFER}.png", "v1", "f" * 64)
REVENGE_APNG = b"generated revenge card"


def _revenge_stored(attempt: int) -> StoredGachaImage:
    return StoredGachaImage(
        student_gacha_image_key(revenge_result_id(OFFER, attempt), GachaImageFormat.APNG),
        "v1",
        sha256(REVENGE_APNG).hexdigest(),
    )


@pytest.mark.parametrize(
    ("promoted", "expected_weights"),
    [(False, (5, 55, 30, 8, 2)), (True, (5, 0, 0, 8, 2))],
)
def test_student_draw_uses_exact_rarity_probabilities(
    monkeypatch: pytest.MonkeyPatch, promoted: bool, expected_weights: tuple[int, ...]
) -> None:
    roster = tuple(
        Student(f"student-{rank}-{index}", "school", rank)
        for rank in range(5)
        for index in range(rank + 1)
    )
    expected = [rank for rank, weight in enumerate(expected_weights) for _ in range(weight)]
    rolls = iter(range(len(expected)))
    groups: list[tuple[Student, ...]] = []

    def roll(limit: int) -> int:
        assert limit == len(expected)
        return next(rolls)

    def select(candidates: tuple[Student, ...]) -> Student:
        groups.append(candidates)
        return candidates[-1]

    monkeypatch.setattr("shittim_chest.application.student_gacha.secrets.randbelow", roll)
    monkeypatch.setattr("shittim_chest.application.student_gacha.secrets.choice", select)

    rarities = [_draw_student(roster, promoted=promoted).rarity for _ in expected]

    assert rarities == expected
    assert groups == [
        tuple(student for student in roster if student.rarity == rank) for rank in expected
    ]


@pytest.mark.parametrize(
    ("roster", "promoted"), [((), False), ((Student("Common", "school", 2),), True)]
)
def test_student_draw_reports_exhaustion(roster: tuple[Student, ...], promoted: bool) -> None:
    with pytest.raises(GachaGenerationFailure, match="gacha_costumes_exhausted"):
        _draw_student(roster, promoted=promoted)


def _job(**changes: object) -> GachaJob:
    return replace(
        GachaJob(
            job_id="d" * 32,
            kind=GachaJobKind.DRAW,
            guild_id="100",
            channel_id="101",
            after_message_id="102",
            teacher_name="試験先生",
            offer_id=OFFER,
            created_at=NOW,
            next_available_at=NOW,
            attempts=1,
        ),
        **changes,
    )


@pytest.fixture
def affection() -> AsyncMock:
    reader = AsyncMock(spec=_Affection)
    reader.get_affection_score.return_value = 500
    return reader


@pytest.fixture
def worker_fixture(
    affection: AsyncMock,
) -> tuple[StudentGachaWorker, AsyncMock, AsyncMock, AsyncMock, AsyncMock]:
    store, media, generator, discord = (AsyncMock() for _ in range(4))
    clock = Mock()
    clock.now.return_value = NOW
    worker = StudentGachaWorker(
        store=cast(_Store, store),
        affection=cast(_Affection, affection),
        media=cast(_Media, media),
        generator=cast(_Generator, generator),
        discord=cast(_Discord, discord),
        clock=cast(Clock, clock),
        claim_owner="test-runtime",
    )
    store.checkpoint.side_effect = lambda old, new, **kwargs: new
    store.get_offer.return_value = GachaOffer(OFFER, "100", "101", "102", REQUESTER, live=False)
    store.excluded_costumes.return_value = frozenset()
    media.costume_reference.return_value = b"costume WebP"
    media.school_branding.return_value = SchoolBranding("ゲヘナ学園", b"logo")
    return worker, store, media, generator, discord


@pytest.mark.asyncio
async def test_ticket_notice_uses_the_offer_kind(
    worker_fixture: tuple[StudentGachaWorker, AsyncMock, AsyncMock, AsyncMock, AsyncMock],
) -> None:
    worker, store, _, _, discord = worker_fixture
    store.claim_next.return_value = _job(kind=GachaJobKind.OFFER, teacher_name=None)
    store.get_offer.return_value = GachaOffer(
        OFFER, "100", "101", None, REQUESTER, performer_ticket=True
    )
    discord.send_offer.return_value = "103"

    await worker.process_next()

    discord.send_offer.assert_awaited_once_with(
        guild_id="100",
        channel_id="101",
        publication_id=store.claim_next.return_value.job_id,
        after_message_id="102",
        offer_id=OFFER,
        performer_ticket=True,
    )
    assert store.finish.await_args.args[0].offer_message_id == "103"


@pytest.mark.asyncio
async def test_ticket_draw_randomizes_costume_and_keeps_selected_performer(
    worker_fixture: tuple[StudentGachaWorker, AsyncMock, AsyncMock, AsyncMock, AsyncMock],
    affection: AsyncMock,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    worker, store, media, generator, discord = worker_fixture
    student = Student("キキョウ(水着)", "百鬼夜行", 4)
    performer = ParticipantSlot.PARTICIPANT_C
    store.claim_next.return_value = _job(
        performer=performer, performer_ticket=True, loading_message_id="103"
    )
    media.roster.return_value = (student,)
    generator.prepare.side_effect = GachaGenerationFailure("gacha_presentation_unavailable")

    def choose(candidates: tuple[Student, ...]) -> Student:
        assert candidates == (student,)
        return candidates[0]

    monkeypatch.setattr("shittim_chest.application.student_gacha.secrets.choice", choose)
    await worker.process_next()

    affection.get_affection_score.assert_awaited_once_with(REQUESTER, performer)
    generator.prepare.assert_awaited_once_with(
        student=student, performer=performer, costume_reference=b"costume WebP"
    )
    discord.send_failure.assert_awaited_once_with(
        guild_id="100",
        channel_id="101",
        publication_id=store.claim_next.return_value.job_id,
        after_message_id="102",
        retryable=True,
        performer_ticket=True,
    )
    job = store.finish.await_args.args[0]
    assert (job.student, job.performer) == (student, performer)
    assert store.finish.await_args.kwargs["reopen"] is True


@pytest.mark.asyncio
@pytest.mark.parametrize("promoted", [False, True])
async def test_moderation_awards_image_and_redraws_only_the_costume(
    worker_fixture: tuple[StudentGachaWorker, AsyncMock, AsyncMock, AsyncMock, AsyncMock],
    affection: AsyncMock,
    promoted: bool,
) -> None:
    worker, store, media, generator, discord = worker_fixture
    blocked = Student("blocked outfit", "school", 3)
    eligible = Student("eligible outfit", "school", 3)
    performer = ParticipantSlot.PARTICIPANT_B
    presentation = GachaPresentation(
        blocked, performer, "costume", "club", "role", "weapon", ("{teacher}", "line", "line")
    )
    original = _job(
        student=blocked,
        performer=performer,
        expression=GachaExpression.SMILE,
        presentation=presentation,
        loading_message_id="103",
        promoted=promoted,
    )
    store.claim_next.return_value = original
    store.checkpoint.side_effect = lambda old, new, **kwargs: replace(
        new, first_acquisition=new.paid_started and new.student == blocked
    )
    store.excluded_costumes.side_effect = [frozenset(), frozenset({blocked.name})]
    generator.render.side_effect = [
        GachaGenerationFailure(GACHA_SEXUAL_MODERATION_BLOCKED),
        b"new image",
    ]
    replacement = replace(presentation, student=eligible)

    async def prepare_after_reveal(**_kwargs: object) -> GachaPresentation:
        discord.send_loading.assert_awaited_once()
        return replacement

    generator.prepare.side_effect = prepare_after_reveal
    common = (Student("common outfit", "school", 1),) if promoted else ()
    media.roster.return_value = (blocked, eligible, *common)
    media.find.return_value = None
    media.loading_gif.return_value = b"loading GIF"
    media.save_moderation.side_effect = lambda award, *, performer, first_acquisition: replace(
        STORED, key=f"student-gacha/results/{award}.png"
    )
    media.load.side_effect = [b"moderation image", b"new image"]
    media.save.return_value = STORED
    discord.send_result.return_value = "105"
    discord.send_loading.return_value = "104"

    await worker.process_next()

    attempt = store.reroll.await_args
    rejected = attempt.args[0]
    assert rejected.failure_code == GACHA_SEXUAL_MODERATION_BLOCKED
    assert rejected.teacher_name == original.teacher_name
    assert rejected.paid_started
    award_id = attempt.kwargs["award_id"]
    media.save_moderation.assert_awaited_once_with(
        award_id, performer=performer, first_acquisition=True
    )
    store.claim_next.return_value = replace(
        original,
        student=None,
        presentation=None,
        loading_message_id=None,
        loading_publication_id=f"{award_id}:loading",
    )
    assert award_id != OFFER
    assert attempt.kwargs["image"].key == f"student-gacha/results/{award_id}.png"
    discord.send_moderation.assert_awaited_once_with(
        guild_id="100",
        channel_id="101",
        publication_id=award_id,
        after_message_id="103",
        content=b"moderation image",
    )
    store.finish.assert_not_awaited()
    discord.send_result.assert_not_awaited()
    discord.delete_loading.assert_awaited_once_with(
        guild_id="100", channel_id="101", message_id="103", revenge_attempt=None
    )

    await worker.process_next()

    media.loading_gif.assert_awaited_once_with(promoted=promoted)
    discord.send_loading.assert_awaited_once_with(
        guild_id="100",
        channel_id="101",
        publication_id=f"{award_id}:loading",
        after_message_id="102",
        content=b"loading GIF",
    )
    generator.prepare.assert_awaited_once_with(
        student=eligible, performer=performer, costume_reference=b"costume WebP"
    )
    assert generator.render.await_count == 2
    assert [call.kwargs["first_acquisition"] for call in generator.render.await_args_list] == [
        True,
        False,
    ]
    assert generator.render.await_args.args[0] == replacement
    assert generator.render.await_args.kwargs["expression"] is GachaExpression.SMILE
    affection.get_affection_score.assert_not_awaited()
    media.save.assert_awaited_once_with(OFFER, b"new image")
    assert discord.send_result.await_args.kwargs["publication_id"] == OFFER
    assert store.finish.await_args.kwargs["result_message_id"] == "105"


@pytest.mark.asyncio
async def test_unconfirmed_promotion_reconciles_the_same_loading_gif(
    worker_fixture: tuple[StudentGachaWorker, AsyncMock, AsyncMock, AsyncMock, AsyncMock],
) -> None:
    worker, store, media, generator, discord = worker_fixture
    store.claim_next.return_value = _job(promoted=True, loading_publication_id="recruitment")
    media.loading_gif.return_value = b"promoted GIF"
    discord.send_loading.side_effect = GachaDeliveryFailure(retryable=False, ambiguous=True)
    discord.find_loading.return_value = "103"

    await worker.process_next()

    assert store.finish.await_args.kwargs["park"] is True
    parked = store.finish.await_args.args[0]
    assert parked.promoted
    assert parked.failure_code == "gacha_loading_unconfirmed"
    store.claim_next.return_value = parked

    await worker.process_next()

    assert media.loading_gif.await_count == 2
    assert all(call.kwargs == {"promoted": True} for call in media.loading_gif.await_args_list)
    assert discord.find_loading.await_args == discord.send_loading.await_args
    discord.send_loading.assert_awaited_once()
    discord.delete_loading.assert_awaited_once_with(
        guild_id="100", channel_id="101", message_id="103", revenge_attempt=None
    )
    generator.render.assert_not_awaited()
    assert store.finish.await_args.kwargs["reopen"] is True


@pytest.mark.asyncio
async def test_previously_excluded_selection_rerolls_without_a_new_award(
    worker_fixture: tuple[StudentGachaWorker, AsyncMock, AsyncMock, AsyncMock, AsyncMock],
) -> None:
    worker, store, media, generator, discord = worker_fixture
    blocked = Student("blocked outfit", "school", 1)
    job = _job(student=blocked, performer=ParticipantSlot.PARTICIPANT_B, loading_message_id="103")
    store.claim_next.return_value = job
    store.excluded_costumes.return_value = frozenset({blocked.name})

    await worker.process_next()

    store.reroll.assert_awaited_once_with(job, at=NOW)
    generator.prepare.assert_not_awaited()
    generator.render.assert_not_awaited()
    media.save_moderation.assert_not_awaited()
    discord.send_moderation.assert_not_awaited()


@pytest.mark.asyncio
async def test_moderation_notice_retry_reuses_the_saved_card(
    worker_fixture: tuple[StudentGachaWorker, AsyncMock, AsyncMock, AsyncMock, AsyncMock],
) -> None:
    worker, store, media, generator, discord = worker_fixture
    job = _job(
        student=Student("blocked outfit", "school", 1),
        performer=ParticipantSlot.PARTICIPANT_C,
        paid_started=True,
        failure_code=GACHA_SEXUAL_MODERATION_BLOCKED,
        loading_message_id="103",
    )
    store.claim_next.return_value = job
    media.find.side_effect = lambda award: replace(STORED, key=f"student-gacha/results/{award}.png")
    media.load.return_value = b"placeholder PNG"
    discord.send_moderation.side_effect = [
        GachaDeliveryFailure(retryable=True, ambiguous=True),
        "104",
    ]

    await worker.process_next()

    store.reschedule.assert_awaited_once_with(job, at=NOW)
    store.reroll.assert_not_awaited()
    discord.delete_loading.assert_not_awaited()

    await worker.process_next()

    assert discord.send_moderation.await_args_list[0] == discord.send_moderation.await_args_list[1]
    assert store.reroll.await_args.kwargs["award_id"] == media.find.await_args.args[0]
    media.save_moderation.assert_not_awaited()
    generator.render.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("image_format", list(GachaImageFormat))
async def test_stored_draw_resumes_after_discord_failure(
    worker_fixture: tuple[StudentGachaWorker, AsyncMock, AsyncMock, AsyncMock, AsyncMock],
    image_format: GachaImageFormat,
) -> None:
    worker, store, media, generator, discord = worker_fixture
    stored = replace(STORED, key=f"student-gacha/results/{OFFER}.{image_format.value}")
    job = _job(stored=stored, paid_started=True, loading_message_id="103")
    store.claim_next.return_value = job
    media.load.return_value = b"saved media"
    discord.send_result.side_effect = [
        GachaDeliveryFailure(retryable=True, ambiguous=True),
        "104",
    ]

    await worker.process_next()
    store.reschedule.assert_awaited_once()
    store.finish.assert_not_awaited()
    discord.send_gallery_notice.assert_not_awaited()

    async def verify_gallery_notice(**_kwargs: object) -> str:
        assert store.finish.await_args.kwargs["result_message_id"] == "104"
        return "105"

    discord.send_gallery_notice.side_effect = verify_gallery_notice
    await worker.process_next()

    generator.render.assert_not_awaited()
    assert discord.send_result.await_count == 2
    assert discord.send_result.await_args_list[0] == discord.send_result.await_args_list[1]
    assert discord.send_result.await_args.kwargs["publication_id"] == OFFER
    assert discord.send_result.await_args.kwargs["image_format"] is image_format
    assert [call[0] for call in discord.mock_calls[:4]] == [
        "delete_loading",
        "send_result",
        "delete_loading",
        "send_result",
    ]
    discord.send_gallery_notice.assert_awaited_once_with(
        guild_id="100", channel_id="101", publication_id=OFFER, result_message_id="104"
    )
    assert store.finish.await_args.kwargs["result_message_id"] == "104"


@pytest.mark.asyncio
async def test_gallery_notice_failure_keeps_the_confirmed_draw_complete(
    worker_fixture: tuple[StudentGachaWorker, AsyncMock, AsyncMock, AsyncMock, AsyncMock],
) -> None:
    worker, store, media, generator, discord = worker_fixture
    job = _job(stored=STORED, paid_started=True, result_message_id="104")
    store.claim_next.return_value = job
    discord.send_gallery_notice.side_effect = GachaDeliveryFailure(retryable=True, ambiguous=True)

    await worker.process_next()

    media.load.assert_not_awaited()
    generator.render.assert_not_awaited()
    discord.send_result.assert_not_awaited()
    store.finish.assert_awaited_once_with(job, at=NOW, result_message_id="104")
    store.reschedule.assert_not_awaited()
    discord.disable_offer.assert_awaited_once_with(
        guild_id="100", channel_id="101", message_id="102"
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("attempts", [1, 12])
async def test_pending_first_card_defers_the_paid_call_and_preserves_the_draw(
    worker_fixture: tuple[StudentGachaWorker, AsyncMock, AsyncMock, AsyncMock, AsyncMock],
    attempts: int,
) -> None:
    worker, store, _, generator, discord = worker_fixture
    student = Student("生徒", "学校", 1)
    job = _job(
        student=student,
        performer=ParticipantSlot.PARTICIPANT_A,
        attempts=attempts,
        loading_message_id="103",
    )
    store.claim_next.return_value = job

    def checkpoint(old: GachaJob, new: GachaJob, *, at: datetime) -> GachaJob:
        if new.paid_started:
            raise GachaAcquisitionPending
        return new

    store.checkpoint.side_effect = checkpoint
    await worker.process_next()
    generator.render.assert_not_awaited()
    discord.send_result.assert_not_awaited()
    if attempts == 1:
        store.reschedule.assert_awaited_once()
        store.finish.assert_not_awaited()
        discord.delete_loading.assert_not_awaited()
        pending = store.reschedule.await_args.args[0]
    else:
        store.reschedule.assert_not_awaited()
        discord.delete_loading.assert_awaited_once()
        assert store.finish.await_args.kwargs == {"at": NOW, "reopen": True}
        pending = store.finish.await_args.args[0]
    assert pending.student == student and not pending.paid_started
    assert pending.presentation == generator.prepare.return_value


@pytest.mark.asyncio
async def test_card_preparation_failure_reopens_the_same_draw(
    worker_fixture: tuple[StudentGachaWorker, AsyncMock, AsyncMock, AsyncMock, AsyncMock],
    affection: AsyncMock,
    caplog: pytest.LogCaptureFixture,
) -> None:
    worker, store, media, generator, discord = worker_fixture
    student = Student("キキョウ(水着)", "百鬼夜行")
    performer = ParticipantSlot.PARTICIPANT_A
    store.claim_next.return_value = _job(student=student, performer=performer)
    media.loading_gif.return_value = b"loop GIF"
    discord.send_loading.return_value = "103"
    generator.prepare.side_effect = GachaGenerationFailure("gacha_presentation_unavailable")

    await worker.process_next()

    generator.render.assert_not_awaited()
    discord.delete_loading.assert_awaited_once()
    job = store.finish.await_args.args[0]
    assert (job.offer_id, job.student, job.performer) == (OFFER, student, performer)
    assert job.expression is GachaExpression.NEUTRAL
    assert job.teacher_name is None
    assert store.finish.await_args.kwargs["reopen"] is True
    assert "reason_code=gacha_presentation_unavailable" in caplog.text
    assert "試験先生" not in caplog.text

    # A change to affection between submissions must not change the selected expression.
    affection.get_affection_score.return_value = 1000
    store.claim_next.return_value = _job(
        student=student, performer=performer, expression=job.expression
    )
    generator.prepare.side_effect = None
    discord.send_result.return_value = "105"
    await worker.process_next()

    affection.get_affection_score.assert_awaited_once_with(REQUESTER, performer)
    assert generator.render.await_args.kwargs["expression"] is GachaExpression.NEUTRAL


@pytest.mark.asyncio
async def test_affection_read_failure_reopens_without_rendering(
    worker_fixture: tuple[StudentGachaWorker, AsyncMock, AsyncMock, AsyncMock, AsyncMock],
    affection: AsyncMock,
) -> None:
    worker, store, _, generator, discord = worker_fixture
    student = Student("コハル", "トリニティ")
    store.claim_next.return_value = _job(
        student=student, performer=ParticipantSlot.PARTICIPANT_A, loading_message_id="103"
    )
    affection.get_affection_score.side_effect = RepositoryUnavailable()

    await worker.process_next()

    generator.prepare.assert_not_awaited()
    generator.render.assert_not_awaited()
    discord.delete_loading.assert_awaited_once()
    job = store.finish.await_args.args[0]
    assert job.student == student and job.expression is None
    assert job.failure_code == "gacha_affection_unavailable"
    assert store.finish.await_args.kwargs["reopen"] is True


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("score", "expression"),
    [
        (0, GachaExpression.UNHAPPY),
        (299, GachaExpression.UNHAPPY),
        (300, GachaExpression.NEUTRAL),
        (699, GachaExpression.NEUTRAL),
        (700, GachaExpression.SMILE),
        (1000, GachaExpression.SMILE),
    ],
)
async def test_ambiguous_paid_call_uses_saved_state_instead_of_rendering_again(
    worker_fixture: tuple[StudentGachaWorker, AsyncMock, AsyncMock, AsyncMock, AsyncMock],
    affection: AsyncMock,
    score: int,
    expression: GachaExpression,
) -> None:
    worker, store, media, generator, discord = worker_fixture
    student = Student("アコ(ドレス)", "ゲヘナ")
    performer = ParticipantSlot.PARTICIPANT_C
    presentation = GachaPresentation(
        student,
        performer,
        "青いドレス",
        "戦略研究会",
        "サポーター",
        "HG",
        ("{teacher}、お待たせしました。", "準備は万全です。", "どうぞこちらへ。"),
    )
    store.claim_next.return_value = _job(student=student, performer=performer)
    media.loading_gif.return_value = b"loop GIF"
    discord.send_loading.return_value = "103"
    portrait = b"portrait"
    media.performer_reference.return_value = portrait
    costume = b"costume WebP"
    media.costume_reference.return_value = costume
    generator.prepare.return_value = presentation
    affection.get_affection_score.return_value = score
    generator.render.side_effect = GachaGenerationFailure("image_unavailable", ambiguous=True)

    await worker.process_next()
    generator.render.assert_awaited_once()
    media.costume_reference.assert_awaited_once_with(student)
    media.school_branding.assert_awaited_once_with(student.school)
    generator.prepare.assert_awaited_once_with(
        student=student, performer=performer, costume_reference=costume
    )
    media.performer_reference.assert_awaited_once_with(performer)
    assert generator.render.await_args.kwargs["performer_reference"] is portrait
    assert generator.render.await_args.kwargs["costume_reference"] is costume
    assert generator.render.await_args.kwargs["expression"] is expression
    affection.get_affection_score.assert_awaited_once_with(REQUESTER, performer)
    assert (
        generator.render.await_args.kwargs["school_branding"] is media.school_branding.return_value
    )
    store.finish.assert_not_awaited()
    pending = store.reschedule.await_args.args[0]
    assert pending.paid_started and pending.presentation == presentation
    assert pending.expression is expression

    store.claim_next.return_value = pending
    media.find.return_value = None
    await worker.process_next()

    generator.render.assert_awaited_once()
    affection.get_affection_score.assert_awaited_once()
    assert store.finish.await_args.kwargs["reopen"] is True
    assert store.finish.await_args.args[0].teacher_name is None
    discord.delete_loading.assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("asset", "code"),
    [
        ("costume_reference", "gacha_costume_source_unavailable"),
        ("school_branding", "gacha_school_catalog_invalid"),
    ],
)
async def test_failed_asset_read_leaves_image_request_unstarted(
    worker_fixture: tuple[StudentGachaWorker, AsyncMock, AsyncMock, AsyncMock, AsyncMock],
    asset: str,
    code: str,
) -> None:
    worker, store, media, generator, discord = worker_fixture
    student = Student("アツコ\uff08水着\uff09", "アリウス", 1)
    performer = ParticipantSlot.PARTICIPANT_C
    store.claim_next.return_value = _job(student=student, performer=performer)
    media.loading_gif.return_value = b"loop GIF"
    discord.send_loading.return_value = "103"
    getattr(media, asset).side_effect = GachaGenerationFailure(code)

    await worker.process_next()

    generator.prepare.assert_not_awaited()
    generator.render.assert_not_awaited()
    finished = store.finish.await_args.args[0]
    assert finished.student == student
    assert finished.performer is performer
    assert not finished.paid_started
    assert store.finish.await_args.kwargs["reopen"] is True
    discord.delete_loading.assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize("success_on", [1, 2, None])
async def test_revenge_draws_with_replacement_and_settles_once(
    worker_fixture: tuple[StudentGachaWorker, AsyncMock, AsyncMock, AsyncMock, AsyncMock],
    affection: AsyncMock,
    monkeypatch: pytest.MonkeyPatch,
    success_on: int | None,
) -> None:
    worker, store, media, generator, discord = worker_fixture
    performer = ParticipantSlot.PARTICIPANT_B
    blocked = Student("blocked", "school", 1)
    rare = Student("rare blocked outfit", "school", 4)
    excluded = frozenset({blocked.name, rare.name, "removed from roster"})
    store.claim_next.return_value = _job(
        performer_ticket=True, performer=performer, revenge_attempt=1
    )
    store.excluded_costumes.return_value = excluded
    media.roster.return_value = (blocked, Student("eligible for ordinary draw", "school", 1), rare)
    media.loading_gif.return_value = b"loop GIF"
    media.moderation_image.return_value = b"bundled fallback PNG"
    if success_on is not None:
        media.save.return_value = _revenge_stored(success_on)
    discord.send_loading.side_effect = ["103", "105", "107"]
    discord.send_revenge_failure.side_effect = ["104", "106", "108"]
    discord.send_result.return_value = "109"
    count = success_on or 3
    failures = count if success_on is None else count - 1

    candidates_seen: list[tuple[Student, ...]] = []
    choices = (blocked, rare, blocked) if success_on == 2 else (blocked, blocked, rare)

    def select(candidates: tuple[Student, ...]) -> Student:
        index = len(candidates_seen)
        candidates_seen.append(candidates)
        return choices[index]

    def advance(job: GachaJob, *, at: datetime) -> None:
        assert at == NOW
        assert job.revenge_attempt is not None
        assert job.revenge_failure_message_id is not None
        store.claim_next.return_value = _job(
            performer_ticket=True,
            performer=job.performer,
            expression=job.expression,
            revenge_attempt=job.revenge_attempt + 1,
            result_after_message_id=job.revenge_failure_message_id,
        )

    monkeypatch.setattr("shittim_chest.application.student_gacha.secrets.choice", select)
    store.advance_revenge.side_effect = advance
    generator.render.side_effect = [
        REVENGE_APNG if attempt == success_on else GachaGenerationFailure(code)
        for attempt, code in enumerate(
            (
                GACHA_SEXUAL_MODERATION_BLOCKED,
                "gacha_image_invalid",
                "gacha_image_moderation_blocked",
            ),
            start=1,
        )
    ]

    for _ in range(count):
        assert await worker.process_next()

    assert candidates_seen == [(blocked, rare)] * count
    assert [call.kwargs["student"] for call in generator.prepare.await_args_list] == list(
        choices[:count]
    )
    assert {call.kwargs["performer"] for call in generator.prepare.await_args_list} == {performer}
    assert discord.send_loading.await_count == count
    assert [
        call.kwargs["revenge_attempt"] for call in discord.send_loading.await_args_list
    ] == list(range(1, count + 1))
    assert [call.kwargs["after_message_id"] for call in discord.send_loading.await_args_list] == [
        "102",
        "104",
        "106",
    ][:count]
    assert discord.delete_loading.await_count == count
    assert store.advance_revenge.await_count == count - 1
    assert [
        call.kwargs["attempt"] for call in discord.send_revenge_failure.await_args_list
    ] == list(range(1, failures + 1))
    affection.get_affection_score.assert_awaited_once_with(REQUESTER, performer)
    store.reroll.assert_not_awaited()
    media.save_moderation.assert_not_awaited()
    discord.send_moderation.assert_not_awaited()
    store.finish.assert_awaited_once()
    discord.disable_offer.assert_awaited_once()
    finished = store.finish.await_args.args[0]
    if success_on is None:
        assert store.finish.await_args.kwargs == {"at": NOW, "revenge_failed": True}
        assert finished.revenge_failure_message_id == "108"
        media.save.assert_not_awaited()
        discord.send_result.assert_not_awaited()
        discord.send_gallery_notice.assert_not_awaited()
    else:
        assert store.finish.await_args.kwargs == {"at": NOW, "result_message_id": "109"}
        assert finished.stored == _revenge_stored(success_on)
        assert finished.teacher_name is None
        result_id = revenge_result_id(OFFER, success_on)
        media.save.assert_awaited_once_with(result_id, REVENGE_APNG)
        assert discord.send_result.await_args.kwargs["revenge_attempt"] == success_on
        assert discord.send_result.await_args.kwargs["publication_id"] == result_id
        assert discord.send_gallery_notice.await_args.kwargs["publication_id"] == result_id


@pytest.mark.asyncio
@pytest.mark.parametrize("attempt", [1, 2])
async def test_revenge_pool_empty_before_and_during_a_draw(
    worker_fixture: tuple[StudentGachaWorker, AsyncMock, AsyncMock, AsyncMock, AsyncMock],
    attempt: int,
) -> None:
    worker, store, media, generator, discord = worker_fixture
    job = _job(
        performer_ticket=True,
        performer=ParticipantSlot.PARTICIPANT_A,
        revenge_attempt=attempt,
        attempts=12,
    )
    store.claim_next.return_value = job
    store.excluded_costumes.return_value = frozenset({"removed from roster"})
    media.roster.return_value = (Student("another outfit", "school", 1),)

    await worker.process_next()

    if attempt == 1:
        discord.send_revenge_no_candidates.assert_awaited_once()
        reopened = store.finish.await_args.args[0]
        assert (reopened.failure_code, reopened.teacher_name) == (GACHA_REVENGE_NO_CANDIDATES, None)
        assert store.finish.await_args.kwargs == {"at": NOW, "reopen": True}
    else:
        discord.send_revenge_no_candidates.assert_not_awaited()
        store.finish.assert_awaited_once_with(job, at=NOW, park=True)
    discord.send_loading.assert_not_awaited()
    discord.send_revenge_failure.assert_not_awaited()
    generator.render.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("receipt", [None, _revenge_stored(1), _revenge_stored(2)])
async def test_revenge_recovers_only_the_matching_saved_result(
    worker_fixture: tuple[StudentGachaWorker, AsyncMock, AsyncMock, AsyncMock, AsyncMock],
    receipt: StoredGachaImage | None,
) -> None:
    worker, store, media, generator, discord = worker_fixture
    saved = _revenge_stored(2)
    job = _job(
        performer_ticket=True,
        performer=ParticipantSlot.PARTICIPANT_A,
        student=Student("blocked", "school", 4),
        revenge_attempt=2,
        paid_started=True,
        revenge_save_sha256=saved.sha256,
        loading_message_id="105",
    )
    store.claim_next.return_value = job
    media.find.return_value = receipt
    media.moderation_image.return_value = b"fallback PNG"
    discord.send_revenge_failure.return_value = "106"
    discord.send_result.return_value = "106"

    await worker.process_next()

    media.find.assert_awaited_once_with(revenge_result_id(OFFER, 2))
    generator.render.assert_not_awaited()
    if receipt is None:
        failed = store.advance_revenge.await_args.args[0]
        assert failed.failure_code == GACHA_REVENGE_RESULT_MISSING
        assert failed.revenge_failure_message_id == "106"
        discord.send_result.assert_not_awaited()
    elif receipt == saved:
        assert store.finish.await_args.args[0].stored == saved
        assert store.finish.await_args.kwargs["result_message_id"] == "106"
    else:
        store.reschedule.assert_awaited_once_with(job, at=NOW)
        discord.send_result.assert_not_awaited()
    if receipt is not None:
        store.advance_revenge.assert_not_awaited()
        discord.send_revenge_failure.assert_not_awaited()


@pytest.mark.asyncio
async def test_revenge_lost_fallback_receipt_reuses_the_attempt_publication(
    worker_fixture: tuple[StudentGachaWorker, AsyncMock, AsyncMock, AsyncMock, AsyncMock],
) -> None:
    worker, store, media, generator, discord = worker_fixture
    store.claim_next.return_value = _job(
        performer_ticket=True,
        performer=ParticipantSlot.PARTICIPANT_C,
        student=Student("blocked", "school", 1),
        revenge_attempt=1,
        paid_started=True,
        loading_message_id="103",
    )
    media.moderation_image.return_value = b"bundled fallback PNG"
    discord.send_revenge_failure.side_effect = [
        GachaDeliveryFailure(retryable=True, ambiguous=True),
        "104",
    ]

    await worker.process_next()

    store.advance_revenge.assert_not_awaited()
    pending = store.reschedule.await_args.args[0]
    assert pending.failure_code == "image_response_unknown"
    store.claim_next.return_value = pending

    await worker.process_next()

    assert (
        discord.send_revenge_failure.await_args_list[0]
        == discord.send_revenge_failure.await_args_list[1]
    )
    assert store.advance_revenge.await_args.args[0].revenge_failure_message_id == "104"
    generator.render.assert_not_awaited()
    media.find.assert_not_awaited()
