"""Authenticated Archive mapping and cursor tests."""

from __future__ import annotations

from dataclasses import replace
from datetime import date, timedelta
from decimal import Decimal
from typing import Any, Literal, cast

import pytest
from shittim_chest.domain import (
    AFFECTION_RULES_VERSION,
    AffectionAssessment,
    AffectionAssessmentStatus,
    AffectionReasonStatus,
    ParticipantAffection,
    ParticipantSlot,
)
from shittim_chest.domain.attachments import DebateImage
from tests.factories import NOW, completed_snapshot, presentation

from shittim_records.archive import project_completed_debate
from shittim_records.contracts import RecordSearchRequest
from shittim_records.costs import CostCategory, OpenAISubscription, StoredDailyCost, StoredDailyRate
from shittim_records.read_api import (
    AffectionRankingQuery,
    ArchivePage,
    CursorCodec,
    ListQuery,
    ReadFailure,
    RecordsReadService,
    RequesterProfile,
)
from shittim_records.winner_art_metadata import SEXUAL_MODERATION_FALLBACK

HMAC_KEY = b"records-test-key-that-is-longer-than-32-bytes"
SESSION_KEY = b"session-key-that-is-longer-than-32-bytes"


class FakeReader:
    def __init__(self) -> None:
        projection = project_completed_debate(
            completed_snapshot(),
            identity_hmac_key=HMAC_KEY,
            presentation=presentation(),
            projected_at=NOW,
        )
        self.record_id = projection.record_id
        self.items = projection.items
        self.meta = next(item for item in self.items if item["SK"] == "META")
        self.page = ArchivePage(items=(self.meta,), last_evaluated_key=None, index_name="gsi1")
        self.list_calls: list[dict[str, Any]] = []
        self.affection_page_calls: list[tuple[int, ...]] = []
        self.ranking_items = ranking_items()
        (
            self.affection_pointer,
            self.affection_generation,
            self.affection_pages,
        ) = affection_ranking_items()
        self.costs = tuple(
            StoredDailyCost(
                cost_date=date(2026, 8, 14),
                category=cast(CostCategory, category),
                amount_usd=Decimal(str(index)),
                estimated=False,
                collected_at=NOW,
                dynamodb_usd=Decimal("1.25") if category == "OTHER_AWS" else Decimal(0),
                s3_usd=Decimal("0.5") if category == "OTHER_AWS" else Decimal(0),
            )
            for index, category in enumerate(
                ("FARGATE", "LAMBDA", "OPENAI", "OTHER_AWS"),
                1,
            )
        )
        self.rates = (
            StoredDailyRate(
                rate_date=date(2026, 8, 14),
                usd_jpy=Decimal("150"),
                collected_at=NOW,
            ),
        )
        self.openai_subscription: OpenAISubscription | None = None

    def list_meta(self, **kwargs: Any) -> ArchivePage:
        self.list_calls.append(kwargs)
        return self.page

    def load_record(self, *, record_id: str) -> tuple[dict[str, Any], ...]:
        return self.items if record_id == self.record_id else ()

    def follow_up_parents(self, record_ids: tuple[str, ...]) -> frozenset[str]:
        return frozenset()

    def load_record_meta(self, record_id: str) -> dict[str, Any] | None:
        return self.meta if record_id == self.record_id else None

    def has_follow_up_source(self, record_id: str) -> bool:
        return False

    def load_follow_ups(
        self, record_id: str, *, after: str | None
    ) -> tuple[tuple[dict[str, Any], ...], str | None]:
        return (), None

    def load_ranking_snapshots(self) -> tuple[dict[str, Any], ...]:
        return self.ranking_items

    def load_affection_ranking_pointer(self) -> dict[str, Any] | None:
        return self.affection_pointer

    def load_affection_ranking_generation(
        self, *, generation_id: str, view: Literal["participants", "requesters"] = "participants"
    ) -> dict[str, Any] | None:
        if view == "requesters":
            return next(
                (
                    item
                    for item in self.affection_pages
                    if item["SK"] == "REQUESTERS#META" and item["generation_id"] == generation_id
                ),
                None,
            )
        return (
            self.affection_generation
            if generation_id == self.affection_generation["generation_id"]
            else None
        )

    def load_affection_ranking_pages(
        self,
        *,
        generation_id: str,
        page_indices: tuple[int, ...],
        view: Literal["participants", "requesters"] = "participants",
    ) -> tuple[dict[str, Any], ...]:
        assert generation_id == self.affection_generation["generation_id"]
        self.affection_page_calls.append(page_indices)
        prefix = "REQUESTERS#PAGE#" if view == "requesters" else "PAGE#"
        return tuple(
            page
            for page in self.affection_pages
            if page["SK"].startswith(prefix) and page["page_index"] in page_indices
        )

    def load_cost_ledger(
        self,
    ) -> tuple[tuple[StoredDailyCost, ...], tuple[StoredDailyRate, ...]]:
        return self.costs, self.rates

    def load_openai_subscription(self) -> OpenAISubscription | None:
        return self.openai_subscription

    def load_profiles(
        self,
        *,
        requester_keys: tuple[str, ...],
    ) -> dict[str, RequesterProfile]:
        return {
            key: RequesterProfile(
                display_name="Current Requester",
                avatar_asset_key=f"requesters/{key}/avatar.webp",
            )
            for key in requester_keys
        }

    def attachment_url(self, image: DebateImage, *, thumbnail: bool = False) -> str:
        key = image.vision_asset_key if thumbnail else image.asset_key
        return (
            "https://shittim-chest-production-records-media-000000000000"
            f".s3.ap-northeast-1.amazonaws.com/{key}?signed=fixture"
        )

    def winner_illustration_url(self, *, record_id: str, version: str) -> str:
        assert record_id == self.record_id
        return (
            "https://shittim-chest-production-records-media-000000000000"
            f".s3.ap-northeast-1.amazonaws.com/winner-illustrations/{record_id}.webp"
            f"?versionId={version}&signed=fixture"
        )

    def avatar_url(self, *, asset_key: str) -> str:
        return f"https://media.example.invalid/{asset_key}"


def service(reader: FakeReader | None = None) -> tuple[RecordsReadService, FakeReader]:
    actual = reader or FakeReader()
    return RecordsReadService(reader=actual, cursor_codec=CursorCodec(SESSION_KEY)), actual


def test_sync_inventory_is_content_free_and_revisions_do_not_use_signed_urls(monkeypatch):
    records, reader = service()
    monkeypatch.setattr(
        reader, "avatar_url", lambda **kwargs: pytest.fail("inventory must not sign images")
    )
    first = records.get_sync_index(cursor=None, now=NOW)
    assert first == records.get_sync_index(cursor=None, now=NOW, include_illustration=True)
    assert first == records.get_sync_index(cursor=None, now=NOW + timedelta(minutes=10))
    payload = first.model_dump(by_alias=True, mode="json")
    assert set(payload["items"][0]) == {"recordId", "revision", "avatarRevision"}
    question = reader.meta["question"]
    assert isinstance(question, str)
    assert question not in str(payload)
    assert reader.list_calls[-1]["limit"] == 50
    monkeypatch.setattr(
        reader,
        "load_profiles",
        lambda **kwargs: {
            reader.meta["requester_key"]: RequesterProfile(
                "Updated name", "requesters/new/avatar.webp"
            )
        },
    )
    changed = records.get_sync_index(cursor=None, now=NOW)
    assert changed.items[0].revision != first.items[0].revision
    assert changed.items[0].avatar_revision != first.items[0].avatar_revision


def test_sync_cursor_is_bound_to_sync_not_regular_list():
    records, reader = service()
    reader.page = replace(
        reader.page,
        last_evaluated_key={
            "PK": reader.meta["PK"],
            "SK": "META",
            "gsi1pk": reader.meta["gsi1pk"],
            "gsi1sk": reader.meta["gsi1sk"],
        },
    )
    index = records.get_sync_index(cursor=None, now=NOW)
    assert index.next_cursor
    records.get_sync_index(cursor=index.next_cursor, now=NOW)
    with pytest.raises(ReadFailure, match="CURSOR_INVALID"):
        records.list_records(query=ListQuery(limit=50, cursor=index.next_cursor), now=NOW)
    regular = records.list_records(query=ListQuery(limit=50), now=NOW)
    with pytest.raises(ReadFailure, match="CURSOR_INVALID"):
        records.get_sync_index(cursor=regular.next_cursor, now=NOW)
    with pytest.raises(ReadFailure, match="CURSOR_INVALID"):
        records.get_sync_index(cursor=index.next_cursor, now=NOW + timedelta(hours=2))


@pytest.mark.parametrize("corruption", [None, "lower-score", "reason"])
def test_composite_archive_projects_and_reads_both_assessments(corruption: str | None) -> None:
    from shittim_chest.domain import PARTICIPANTS
    from shittim_chest.domain.composite_voting import (
        CandidateAssessment,
        CompositeBallot,
        select_composite_winner,
    )

    from shittim_records.contracts import RecordDetailResponse

    source = completed_snapshot()
    result = select_composite_winner(
        tuple(
            CompositeBallot(
                voter,
                tuple(
                    CandidateAssessment(slot, 3, 4, 5, 4, 3, "fixture")
                    for slot in PARTICIPANTS
                    if slot != voter
                ),
            )
            for voter in PARTICIPANTS
        ),
        debate_key=str(source.state.debate_id),
    )
    assert source.final_decision is not None
    source = replace(
        source,
        voting_rules_version=result.rules_version,
        votes=result.votes,
        final_decision=replace(source.final_decision, winner=result.winner),
    )
    projection = project_completed_debate(
        source,
        identity_hmac_key=HMAC_KEY,
        presentation=presentation(),
        projected_at=NOW,
    )
    records, reader = service()
    reader.items = projection.items
    reader.record_id = projection.record_id
    if corruption is not None:
        vote = next(item for item in reader.items if item["SK"] == "VOTE#participant-a")
        if corruption == "reason":
            vote["reason"] = "mismatched reason"
        else:
            assessments = cast(list[dict[str, Any]], vote["assessments"])
            selected = next(item for item in assessments if item["candidate"] == vote["candidate"])
            selected["entertainment"] = 0
        with pytest.raises(ReadFailure, match="ARCHIVE_UNAVAILABLE"):
            records.get_record(record_id=reader.record_id, now=NOW)
        return
    response = records.get_record(record_id=reader.record_id, now=NOW)
    parsed = RecordDetailResponse.model_validate(response)
    assert parsed.voting is not None
    assert parsed.voting.rules_version == result.rules_version
    assert all(vote.assessments is not None and len(vote.assessments) == 2 for vote in parsed.votes)
    assert source.requester_id not in repr(response)


def ranking_items() -> tuple[dict[str, Any], ...]:
    common = {
        "SK": "CURRENT",
        "schema_version": 1,
        "record_type": "ranking_snapshot",
        "generated_at": NOW.isoformat(),
        "archive_count": 4,
    }
    return (
        {
            **common,
            "PK": "RANKING#WINS",
            "ranking_kind": "wins",
            "entries": [
                {"participant": "participant-a", "display_name": "Arona", "count": 2, "rank": 1},
                {
                    "participant": "participant-c",
                    "display_name": "Participant C",
                    "count": 1,
                    "rank": 2,
                },
                {"participant": "participant-b", "display_name": "Plana", "count": 1, "rank": 2},
            ],
        },
        {
            **common,
            "PK": "RANKING#REQUESTS",
            "ranking_kind": "requests",
            "entries": [
                {"requester_key": "requester-a", "display_name": "Stored A", "count": 2, "rank": 1},
                {"requester_key": "requester-b", "display_name": "Stored B", "count": 2, "rank": 1},
            ],
        },
    )


def affection_ranking_items(
    *,
    profile_count: int = 2,
    generation_id: str = "a" * 32,
    requester_view: bool = False,
) -> tuple[
    dict[str, Any],
    dict[str, Any],
    tuple[dict[str, Any], ...],
]:
    generated_at = NOW.isoformat()
    checksum = "b" * 64
    if profile_count == 2:
        entries = [
            {
                "requester_key": "requester-a",
                "display_name": "Stored A",
                "score": 700,
                "rank": 1,
                "reset_count": 2,
            },
            {
                "requester_key": "requester-b",
                "display_name": "Stored B",
                "score": 500,
                "rank": 2,
            },
        ]
    else:
        entries = [
            {
                "requester_key": f"requester-{index:03d}",
                "display_name": f"Requester {index:03d}",
                "score": 1000 - index,
                "rank": index + 1,
            }
            for index in range(profile_count)
        ]
    page_count = (profile_count + 49) // 50
    pages: tuple[dict[str, Any], ...] = tuple(
        {
            "PK": f"RANKING#AFFECTION#GEN#{generation_id}",
            "SK": f"PAGE#{page_index:06d}",
            "schema_version": 1,
            "record_type": "affection_ranking_page",
            "generation_id": generation_id,
            "page_index": page_index,
            "offset": page_index * 50,
            "entry_count": len(entries[page_index * 50 : (page_index + 1) * 50]),
            "rankings": [
                {
                    "participant": slot,
                    "entries": [
                        dict(entry) for entry in entries[page_index * 50 : (page_index + 1) * 50]
                    ],
                }
                for slot in (
                    "participant-a",
                    "participant-b",
                    "participant-c",
                )
            ],
        }
        for page_index in range(page_count)
    )
    result = (
        {
            "PK": "RANKING#AFFECTION",
            "SK": "CURRENT",
            "schema_version": 1,
            "record_type": "affection_ranking_pointer",
            "generation_id": generation_id,
            "generated_at": generated_at,
            "profile_count": profile_count,
            "page_count": page_count,
            "checksum": checksum,
        },
        {
            "PK": f"RANKING#AFFECTION#GEN#{generation_id}",
            "SK": "META",
            "schema_version": 1,
            "record_type": "affection_ranking_generation",
            "generation_id": generation_id,
            "generated_at": generated_at,
            "profile_count": profile_count,
            "page_count": page_count,
            "page_size": 50,
            "checksum": checksum,
            "participants": [
                {"participant": "participant-a", "display_name": "Arona"},
                {"participant": "participant-b", "display_name": "Plana"},
                {"participant": "participant-c", "display_name": "Participant C"},
            ],
        },
        pages,
    )
    if not requester_view:
        return result
    requester_meta = {
        **result[1],
        "SK": "REQUESTERS#META",
        "record_type": "requester_affection_ranking_generation",
    }
    requester_pages = tuple(
        {
            **{key: value for key, value in page.items() if key != "rankings"},
            "SK": f"REQUESTERS#PAGE#{page['page_index']:06d}",
            "record_type": "requester_affection_ranking_page",
            "requesters": [
                {
                    "requester_key": entry["requester_key"],
                    "display_name": entry["display_name"],
                    "participants": [
                        {
                            "participant": slot,
                            "score": entry["score"],
                            "reset_count": entry.get("reset_count", 0),
                        }
                        for slot in ("participant-a", "participant-b", "participant-c")
                    ],
                }
                for entry in page["rankings"][0]["entries"]
            ],
        }
        for page in pages
    )
    return result[0], result[1], (*pages, requester_meta, *requester_pages)


def requester_page(reader: FakeReader, index: int = 0) -> dict[str, Any]:
    return next(
        page for page in reader.affection_pages if page["SK"] == f"REQUESTERS#PAGE#{index:06d}"
    )


def test_list_normalizes_preview_and_uses_profile_avatar() -> None:
    records, reader = service()
    reader.meta["question"] = "  one\n two\tthree  "

    result = records.list_records(query=ListQuery(), now=NOW)

    assert len(result.items) == 1
    assert result.items[0].record_id == reader.record_id
    assert result.items[0].question_preview == "one two three"
    assert result.items[0].requester.display_name == "Current Requester"
    assert result.items[0].requester.avatar.kind == "image"
    assert reader.list_calls[0]["limit"] == 12
    assert reader.list_calls[0]["sort"] == "newest"


def test_rankings_use_atomic_snapshots_and_current_requester_profiles() -> None:
    records, _reader = service()

    result = records.get_rankings(now=NOW)
    payload = result.model_dump(by_alias=True, mode="json")

    assert [(entry.display_name, entry.count, entry.rank) for entry in result.wins] == [
        ("Arona", 2, 1),
        ("Participant C", 1, 2),
        ("Plana", 1, 2),
    ]
    assert [(entry.display_name, entry.count, entry.rank) for entry in result.requests] == [
        ("Current Requester", 2, 1),
        ("Current Requester", 2, 1),
    ]
    assert all(entry.avatar.kind == "image" for entry in result.requests)
    assert "requesterKey" not in repr(payload)


def test_affection_rankings_return_all_three_personas_without_internal_keys() -> None:
    records, _reader = service()

    result = records.get_affection_rankings(query=AffectionRankingQuery(), now=NOW)
    payload = result.model_dump(by_alias=True, mode="json")

    assert result.default_score == 500
    assert result.max_score == 1000
    assert [ranking.participant for ranking in result.rankings] == [
        "participant-a",
        "participant-b",
        "participant-c",
    ]
    assert all(len(ranking.entries) == 2 for ranking in result.rankings)
    assert result.rankings[0].entries[0].display_name == "Stored A"
    assert result.rankings[0].entries[0].score == 700
    assert result.rankings[0].entries[0].reset_count == 2
    assert result.rankings[0].entries[1].reset_count == 0
    assert result.next_cursor is None
    assert "requesterKey" not in repr(payload)


def test_affection_rankings_cursor_reads_every_profile_from_one_immutable_generation() -> None:
    records, reader = service()
    (
        reader.affection_pointer,
        reader.affection_generation,
        reader.affection_pages,
    ) = affection_ranking_items(profile_count=55)

    first = records.get_affection_rankings(
        query=AffectionRankingQuery(limit=50),
        now=NOW,
    )

    assert all(len(ranking.entries) == 50 for ranking in first.rankings)
    assert first.next_cursor is not None
    reader.affection_pointer = {"corrupt": True}

    second = records.get_affection_rankings(
        query=AffectionRankingQuery(limit=50, cursor=first.next_cursor),
        now=NOW,
    )

    assert all(len(ranking.entries) == 5 for ranking in second.rankings)
    assert [ranking.entries[0].rank for ranking in second.rankings] == [51, 51, 51]
    assert second.next_cursor is None
    assert second.generated_at == first.generated_at


def test_requester_affection_rankings_preserve_duplicate_names_and_three_scores() -> None:
    records, reader = service()
    (reader.affection_pointer, reader.affection_generation, reader.affection_pages) = (
        affection_ranking_items(requester_view=True)
    )
    for item in requester_page(reader)["requesters"]:
        item["display_name"] = "同名の依頼者"
    requester_page(reader)["requesters"][0]["participants"][1]["score"] = 1000

    result = records.get_requester_affection_rankings(
        query=AffectionRankingQuery(view="requesters", limit=10), now=NOW
    )

    assert [item.display_name for item in result.requesters] == ["同名の依頼者"] * 2
    assert [item.participant for item in result.requesters[0].participants] == [
        "participant-a",
        "participant-b",
        "participant-c",
    ]
    assert [item.score for item in result.requesters[0].participants] == [700, 1000, 700]
    assert result.requesters[0].participants[0].reset_count == 2
    assert result.requesters[1].participants[0].reset_count == 0
    assert all(item.avatar.kind == "image" for item in result.requesters)
    payload = result.model_dump(by_alias=True, mode="json")
    assert "requesterKey" not in repr(payload)
    assert "requester_key" not in repr(payload)
    assert "rank" not in payload["requesters"][0]["participants"][0]


def test_requester_affection_pagination_is_bounded_and_keeps_generation_and_expiry() -> None:
    records, reader = service()
    (reader.affection_pointer, reader.affection_generation, reader.affection_pages) = (
        affection_ranking_items(profile_count=105, requester_view=True)
    )
    first = records.get_requester_affection_rankings(
        query=AffectionRankingQuery(view="requesters", limit=50), now=NOW
    )
    assert first.next_cursor is not None
    assert reader.affection_page_calls == [(0,)]
    reader.affection_pointer = {"replaced": True}
    second = records.get_requester_affection_rankings(
        query=AffectionRankingQuery(view="requesters", limit=50, cursor=first.next_cursor),
        now=NOW + timedelta(minutes=59),
    )
    assert second.next_cursor is not None
    assert len(second.requesters) == 50
    assert second.requesters[0].display_name == "Requester 050"
    assert second.generated_at == first.generated_at
    assert reader.affection_page_calls == [(0,), (0, 1)]
    _generation, offset, expiry = CursorCodec(SESSION_KEY).decode_affection(
        cursor=second.next_cursor, limit=50, view="requesters", now=NOW
    )
    assert offset == 100 and expiry == int((NOW + timedelta(hours=1)).timestamp())
    third = records.get_requester_affection_rankings(
        query=AffectionRankingQuery(view="requesters", limit=50, cursor=second.next_cursor),
        now=NOW + timedelta(minutes=59),
    )
    assert len(third.requesters) == 5 and third.next_cursor is None
    assert reader.affection_page_calls[-1] == (1, 2)


def test_affection_cursor_cannot_cross_views_and_legacy_cursor_still_reads_participants() -> None:
    records, reader = service()
    (reader.affection_pointer, reader.affection_generation, reader.affection_pages) = (
        affection_ranking_items(profile_count=55, requester_view=True)
    )
    participants = records.get_affection_rankings(query=AffectionRankingQuery(), now=NOW)
    requesters = records.get_requester_affection_rankings(
        query=AffectionRankingQuery(view="requesters"), now=NOW
    )
    assert participants.next_cursor is not None and requesters.next_cursor is not None
    with pytest.raises(ReadFailure, match="CURSOR_INVALID"):
        records.get_requester_affection_rankings(
            query=AffectionRankingQuery(view="requesters", cursor=participants.next_cursor), now=NOW
        )
    with pytest.raises(ReadFailure, match="CURSOR_INVALID"):
        records.get_affection_rankings(
            query=AffectionRankingQuery(cursor=requesters.next_cursor), now=NOW
        )
    remaining = records.get_affection_rankings(
        query=AffectionRankingQuery(cursor=participants.next_cursor), now=NOW
    )
    assert len(remaining.rankings[0].entries) == 5


@pytest.mark.parametrize("profile_count", [0, 2])
def test_legacy_affection_snapshot_retains_participant_view_until_refresh(
    profile_count: int,
) -> None:
    records, reader = service()
    (reader.affection_pointer, reader.affection_generation, reader.affection_pages) = (
        affection_ranking_items(profile_count=profile_count)
    )
    assert records.get_affection_rankings(query=AffectionRankingQuery(), now=NOW) is not None
    with pytest.raises(ReadFailure, match="INSIGHTS_UNAVAILABLE") as unavailable:
        records.get_requester_affection_rankings(
            query=AffectionRankingQuery(view="requesters"), now=NOW
        )
    assert unavailable.value.status == 503


def test_requester_affection_empty_snapshot_is_ready() -> None:
    records, reader = service()
    (reader.affection_pointer, reader.affection_generation, reader.affection_pages) = (
        affection_ranking_items(profile_count=0, requester_view=True)
    )
    result = records.get_requester_affection_rankings(
        query=AffectionRankingQuery(view="requesters"), now=NOW
    )
    assert result.requesters == () and result.next_cursor is None


@pytest.mark.parametrize("corruption", ["order", "duplicate", "missing_slot", "score", "reset"])
def test_requester_affection_rejects_corrupt_rows(corruption: str) -> None:
    records, reader = service()
    (reader.affection_pointer, reader.affection_generation, reader.affection_pages) = (
        affection_ranking_items(requester_view=True)
    )
    requesters = requester_page(reader)["requesters"]
    if corruption == "order":
        requesters.reverse()
    elif corruption == "duplicate":
        requesters[1]["requester_key"] = requesters[0]["requester_key"]
    elif corruption == "missing_slot":
        requesters[0]["participants"].pop()
    elif corruption == "score":
        requesters[0]["participants"][0]["score"] = 1001
    else:
        requesters[0]["participants"][0]["reset_count"] = True
    with pytest.raises(ReadFailure, match="INSIGHTS_UNAVAILABLE"):
        records.get_requester_affection_rankings(
            query=AffectionRankingQuery(view="requesters"), now=NOW
        )


def test_affection_cursor_chain_keeps_initial_expiry_after_late_next_page() -> None:
    reader = FakeReader()
    (
        reader.affection_pointer,
        reader.affection_generation,
        reader.affection_pages,
    ) = affection_ranking_items(profile_count=105)
    codec = CursorCodec(SESSION_KEY)
    records = RecordsReadService(reader=reader, cursor_codec=codec)

    first = records.get_affection_rankings(
        query=AffectionRankingQuery(limit=50),
        now=NOW,
    )
    assert first.next_cursor is not None
    _generation, _offset, initial_expiry = codec.decode_affection(
        cursor=first.next_cursor,
        limit=50,
        now=NOW,
    )
    assert initial_expiry == int((NOW + timedelta(hours=1)).timestamp())
    reader.affection_pointer = {"replaced": True}
    late = NOW + timedelta(minutes=59)

    second = records.get_affection_rankings(
        query=AffectionRankingQuery(limit=50, cursor=first.next_cursor),
        now=late,
    )

    assert second.next_cursor is not None
    _generation, offset, inherited_expiry = codec.decode_affection(
        cursor=second.next_cursor,
        limit=50,
        now=late,
    )
    assert offset == 100
    assert inherited_expiry == initial_expiry


def test_affection_rankings_cursor_is_bound_to_limit_and_signature() -> None:
    records, reader = service()
    (
        reader.affection_pointer,
        reader.affection_generation,
        reader.affection_pages,
    ) = affection_ranking_items(profile_count=55)
    first = records.get_affection_rankings(
        query=AffectionRankingQuery(limit=50),
        now=NOW,
    )
    assert first.next_cursor is not None
    replacement = "A" if first.next_cursor[-1] != "A" else "B"

    with pytest.raises(ReadFailure) as wrong_limit:
        records.get_affection_rankings(
            query=AffectionRankingQuery(limit=49, cursor=first.next_cursor),
            now=NOW,
        )
    with pytest.raises(ReadFailure) as tampered:
        records.get_affection_rankings(
            query=AffectionRankingQuery(
                limit=50,
                cursor=f"{first.next_cursor[:-1]}{replacement}",
            ),
            now=NOW,
        )

    assert wrong_limit.value.code == "CURSOR_INVALID"
    assert wrong_limit.value.status == 400
    assert tampered.value.code == "CURSOR_INVALID"
    assert tampered.value.status == 400


def test_affection_rankings_reject_corrupt_competition_rank_across_pages() -> None:
    records, reader = service()
    (
        reader.affection_pointer,
        reader.affection_generation,
        reader.affection_pages,
    ) = affection_ranking_items(profile_count=55)
    for ranking in reader.affection_pages[1]["rankings"]:
        ranking["entries"][0]["score"] = 951
    first = records.get_affection_rankings(
        query=AffectionRankingQuery(limit=49),
        now=NOW,
    )
    assert first.next_cursor is not None

    with pytest.raises(ReadFailure) as failure:
        records.get_affection_rankings(
            query=AffectionRankingQuery(limit=49, cursor=first.next_cursor),
            now=NOW,
        )

    assert failure.value.code == "INSIGHTS_UNAVAILABLE"
    assert failure.value.status == 503


def test_affection_rankings_reject_corrupt_rank_at_an_aligned_page_boundary() -> None:
    records, reader = service()
    (
        reader.affection_pointer,
        reader.affection_generation,
        reader.affection_pages,
    ) = affection_ranking_items(profile_count=55)
    first = records.get_affection_rankings(
        query=AffectionRankingQuery(limit=50),
        now=NOW,
    )
    assert first.next_cursor is not None
    for ranking in reader.affection_pages[1]["rankings"]:
        ranking["entries"][0]["rank"] = 1

    with pytest.raises(ReadFailure) as failure:
        records.get_affection_rankings(
            query=AffectionRankingQuery(limit=50, cursor=first.next_cursor),
            now=NOW,
        )

    assert failure.value.code == "INSIGHTS_UNAVAILABLE"
    assert failure.value.status == 503


def test_detail_maps_archive_v2_affection_and_historical_v1_remains_null() -> None:
    records, reader = service()
    historical = records.get_record(record_id=reader.record_id, now=NOW)
    assert historical.schema_version == 2
    assert historical.affection is None

    assessment = AffectionAssessment(
        status=AffectionAssessmentStatus.APPLIED,
        rules_version=AFFECTION_RULES_VERSION,
        participants=(
            ParticipantAffection(ParticipantSlot.PARTICIPANT_A, 500, 25, 25, 525),
            ParticipantAffection(ParticipantSlot.PARTICIPANT_B, 500, -10, -10, 490),
            ParticipantAffection(ParticipantSlot.PARTICIPANT_C, 990, 50, 10, 1000),
        ),
        assessed_at=NOW,
    )
    projection = project_completed_debate(
        replace(completed_snapshot(), affection_assessment=assessment),
        identity_hmac_key=HMAC_KEY,
        presentation=presentation(),
        projected_at=NOW,
    )
    reader.record_id = projection.record_id
    reader.items = projection.items

    current = records.get_record(record_id=projection.record_id, now=NOW)

    assert current.affection is not None
    assert current.affection.participants[2].applied_delta == 10
    assert all(item.reason is None for item in current.affection.participants)
    assert all(item.reason_status == "not_recorded" for item in current.affection.participants)


def affection_records() -> tuple[RecordsReadService, FakeReader]:
    records, reader = service()
    assessment = AffectionAssessment(
        status=AffectionAssessmentStatus.APPLIED,
        rules_version=AFFECTION_RULES_VERSION,
        participants=(
            ParticipantAffection(
                ParticipantSlot.PARTICIPANT_A,
                500,
                25,
                25,
                525,
                reason="\U0002000b" * 500,
                reason_status=AffectionReasonStatus.AVAILABLE,
            ),
            ParticipantAffection(
                ParticipantSlot.PARTICIPANT_B,
                500,
                -10,
                -10,
                490,
                reason_status=AffectionReasonStatus.UNAVAILABLE,
            ),
            ParticipantAffection(ParticipantSlot.PARTICIPANT_C, 990, 50, 10, 1000),
        ),
        assessed_at=NOW,
    )
    projection = project_completed_debate(
        replace(completed_snapshot(), affection_assessment=assessment),
        identity_hmac_key=HMAC_KEY,
        presentation=presentation(),
        projected_at=NOW,
    )
    reader.items = projection.items
    reader.record_id = projection.record_id
    reader.meta = next(item for item in reader.items if item["SK"] == "META")
    return records, reader


def test_detail_maps_affection_reasons_by_participant_and_preserves_legacy_state() -> None:
    records, reader = affection_records()
    current = records.get_record(record_id=reader.record_id, now=NOW)
    assert current.affection is not None
    assert tuple(item.reason_status for item in current.affection.participants) == (
        "available",
        "unavailable",
        "not_recorded",
    )
    assert current.affection.participants[0].reason == "\U0002000b" * 500
    assert current.affection.participants[1].reason is None
    assert current.affection.participants[2].reason is None


@pytest.mark.parametrize(
    "mutation",
    (
        lambda item: item.pop("reason"),
        lambda item: item.pop("reason_status"),
        lambda item: item.update(reason_status="unavailable"),
        lambda item: item.update(reason_status="unknown"),
        lambda item: item.update(reason="\U0002000b" * 501),
        lambda item: item.update(reason=" \n　"),
        lambda item: item.update(reason=None),
        lambda item: item.update(internal_note="private"),
    ),
)
def test_detail_rejects_corrupt_archived_affection_reasons(mutation: Any) -> None:
    records, reader = affection_records()
    affection = cast(dict[str, Any], reader.meta["affection"])
    mutation(affection["participants"][0])
    with pytest.raises(ReadFailure, match="ARCHIVE_UNAVAILABLE"):
        records.get_record(record_id=reader.record_id, now=NOW)


@pytest.mark.parametrize(
    "mutate",
    (
        lambda reader: setattr(reader, "ranking_items", reader.ranking_items[:1]),
        lambda reader: reader.ranking_items[1]["entries"][0].update({"count": 0}),
        lambda reader: reader.ranking_items[1].update(
            {"generated_at": (NOW + timedelta(seconds=1)).isoformat()}
        ),
    ),
)
def test_rankings_fail_closed_on_incomplete_or_malformed_snapshot(mutate: Any) -> None:
    records, reader = service()
    mutate(reader)

    with pytest.raises(ReadFailure) as caught:
        records.get_rankings(now=NOW)

    assert (caught.value.code, caught.value.status) == ("INSIGHTS_UNAVAILABLE", 503)


def test_costs_return_jpy_breakdown_with_japanese_calendar_dates() -> None:
    records, _reader = service()

    result = records.get_costs(period="all", now=NOW)
    payload = result.model_dump(by_alias=True, mode="json")

    assert payload["timeZone"] == "Asia/Tokyo"
    assert payload["currency"] == "JPY"
    assert payload["startDate"] == "2026-08-14"
    assert payload["breakdown"] == {
        "fargate": "150.000000",
        "lambda": "300.000000",
        "openai": "450.000000",
        "otherAws": "600.000000",
    }
    assert payload["total"] == "1500.000000"
    assert payload["updatedAt"].endswith("+09:00")
    assert "amountUsd" not in repr(payload)


def test_costs_fail_closed_on_duplicate_stored_daily_record() -> None:
    records, reader = service()
    reader.costs = (*reader.costs, reader.costs[0])

    with pytest.raises(ReadFailure) as caught:
        records.get_costs(period="week", now=NOW)

    assert (caught.value.code, caught.value.status) == ("INSIGHTS_UNAVAILABLE", 503)


def test_subscription_credits_adjust_both_contracts_and_only_new_contract_reports_details() -> None:
    records, reader = service()
    reader.openai_subscription = OpenAISubscription.model_validate(
        {
            "grants": [
                {"start_date": "2026-08-14", "end_date": "2026-08-15", "amount_usd": "2.50"}
            ],
            "monthly_renewal": {"start_date": "2026-08-26", "amount_usd": "10.00"},
        }
    )

    legacy = records.get_costs(period="all", now=NOW).model_dump(by_alias=True, mode="json")
    current = records.get_costs(
        period="all", now=NOW, include_subscription_credits=True
    ).model_dump(by_alias=True, mode="json")

    detailed = records.get_costs(
        period="all", now=NOW, include_subscription_credits=True, include_openai_breakdown=True
    ).model_dump(by_alias=True, mode="json")
    assert detailed == {
        **current,
        "openaiBreakdown": [{"model": "other", "tokenType": "legacy", "amount": "450.000000"}],
    }
    split = records.get_costs(
        period="all",
        now=NOW,
        include_subscription_credits=True,
        include_openai_breakdown=True,
        include_aws_breakdown=True,
    ).model_dump(by_alias=True, mode="json")
    assert split == {
        **detailed,
        "breakdown": {
            **detailed["breakdown"],
            "dynamodb": "187.500000",
            "s3": "75.000000",
            "otherAws": "337.500000",
        },
    }
    assert current.pop("openaiSubscriptionCredit") == "375.000000"
    assert current.pop("openaiNextSubscriptionCredit") == {
        "date": "2026-08-26",
        "amountUsd": "10.00",
    }
    assert current == legacy
    assert legacy["breakdown"]["openai"] == "75.000000"
    assert legacy["total"] == "1125.000000"


@pytest.mark.parametrize(
    ("field", "value"),
    (
        ("gsi1pk", "ARCHIVE#UNKNOWN"),
        ("gsi1sk", "2026-08-17T00:00:00+00:00#wrong-record"),
    ),
)
def test_list_rejects_malformed_selected_gsi1_projection(field: str, value: str) -> None:
    records, reader = service()
    reader.meta[field] = value

    with pytest.raises(ReadFailure) as caught:
        records.list_records(query=ListQuery(), now=NOW)

    assert (caught.value.code, caught.value.status) == ("ARCHIVE_UNAVAILABLE", 503)


def test_winner_filtered_list_rejects_a_row_for_another_winner() -> None:
    records, reader = service()
    requested_winner = cast(Any, reader.meta["winner"])
    conflicting_winner = next(
        slot
        for slot in ("participant-a", "participant-b", "participant-c")
        if slot != requested_winner
    )
    reader.meta["winner"] = conflicting_winner
    reader.page = ArchivePage(
        items=(reader.meta,),
        last_evaluated_key=None,
        index_name="gsi2",
    )

    with pytest.raises(ReadFailure) as caught:
        records.list_records(query=ListQuery(winner=requested_winner), now=NOW)

    assert (caught.value.code, caught.value.status) == ("ARCHIVE_UNAVAILABLE", 503)


@pytest.mark.parametrize(
    ("field", "value"),
    (
        ("gsi2pk", "WINNER#participant-unknown"),
        ("gsi2sk", "2026-08-17T00:00:00+00:00#wrong-record"),
    ),
)
def test_winner_filtered_list_rejects_malformed_selected_gsi2_projection(
    field: str,
    value: str,
) -> None:
    records, reader = service()
    requested_winner = cast(Any, reader.meta["winner"])
    reader.meta[field] = value
    reader.page = ArchivePage(
        items=(reader.meta,),
        last_evaluated_key=None,
        index_name="gsi2",
    )

    with pytest.raises(ReadFailure) as caught:
        records.list_records(query=ListQuery(winner=requested_winner), now=NOW)

    assert (caught.value.code, caught.value.status) == ("ARCHIVE_UNAVAILABLE", 503)


def test_list_converts_stored_timestamp_overflow_to_archive_unavailable() -> None:
    records, reader = service()
    reader.meta["completed_at"] = "9999-12-31T23:59:59-01:00"

    with pytest.raises(ReadFailure) as caught:
        records.list_records(query=ListQuery(), now=NOW)

    assert (caught.value.code, caught.value.status) == ("ARCHIVE_UNAVAILABLE", 503)


def test_cursor_is_bound_to_filters_limit_sort_index_and_expiry() -> None:
    codec = CursorCodec(SESSION_KEY)
    query = ListQuery(limit=12, sort="oldest", winner="participant-b")
    key = {
        "PK": f"RECORD#{'r' * 43}",
        "SK": "META",
        "gsi2pk": "WINNER#participant-b",
        "gsi2sk": f"2026-08-17T00:00:00+00:00#{'r' * 43}",
    }
    cursor = codec.encode(
        query=query,
        index_name="gsi2",
        last_evaluated_key=cast(Any, key),
        now=NOW,
    )

    index, restored = codec.decode(
        query=ListQuery(limit=12, sort="oldest", winner="participant-b", cursor=cursor),
        now=NOW,
    )
    assert index == "gsi2"
    assert restored == key

    for changed in (
        ListQuery(limit=13, winner="participant-b", cursor=cursor),
        ListQuery(limit=12, winner="participant-a", cursor=cursor),
        ListQuery(limit=12, sort="newest", winner="participant-b", cursor=cursor),
    ):
        with pytest.raises(ReadFailure) as caught:
            codec.decode(query=changed, now=NOW)
        assert caught.value.code == "CURSOR_INVALID"
    with pytest.raises(ReadFailure):
        codec.decode(
            query=ListQuery(limit=12, sort="oldest", winner="participant-b", cursor=cursor),
            now=NOW + timedelta(hours=1),
        )


def test_tampered_cursor_is_rejected() -> None:
    codec = CursorCodec(SESSION_KEY)
    query = ListQuery()
    cursor = codec.encode(
        query=query,
        index_name="gsi1",
        last_evaluated_key={
            "PK": "p",
            "SK": "s",
            "gsi1pk": "ARCHIVE#COMPLETED",
            "gsi1sk": "completed#record",
        },
        now=NOW,
    )

    with pytest.raises(ReadFailure) as caught:
        codec.decode(query=ListQuery(cursor=f"x{cursor}"), now=NOW)
    assert caught.value.status == 400


def test_cursor_rejects_a_key_for_the_wrong_index() -> None:
    codec = CursorCodec(SESSION_KEY)

    with pytest.raises(ReadFailure) as caught:
        codec.encode(
            query=ListQuery(),
            index_name="gsi1",
            last_evaluated_key={
                "PK": "p",
                "SK": "s",
                "gsi2pk": "WINNER#participant-b",
                "gsi2sk": "completed#record",
            },
            now=NOW,
        )
    assert (caught.value.code, caught.value.status) == ("ARCHIVE_UNAVAILABLE", 503)


def test_detail_reconstructs_exact_twelve_items_without_internal_fields() -> None:
    records, reader = service()

    result = records.get_record(record_id=reader.record_id, now=NOW)
    payload = result.model_dump(by_alias=True, mode="json")

    assert result.result.winner == "participant-b"
    assert len(result.initial_opinions) == 3
    assert len(result.final_proposals) == 3
    assert len(result.votes) == 3
    assert [participant.avatar.url for participant in result.participants] == [
        "https://media.example.invalid/participants/participant-a/avatar.webp",
        "https://media.example.invalid/participants/participant-b/avatar.webp",
        "https://media.example.invalid/participants/participant-c/avatar.webp",
    ]
    serialized = repr(payload)
    for forbidden in (
        "accuracyScore",
        "usefulnessScore",
        "safetyScore",
        "requesterKey",
        "sourceFingerprint",
        "attemptId",
        "evidence",
    ):
        assert forbidden not in serialized


def test_detail_og_image_matches_public_preview_version() -> None:
    from datetime import datetime

    from shittim_records.ogp import RecordPreview

    reader = FakeReader()
    records = RecordsReadService(
        reader=reader,
        cursor_codec=CursorCodec(SESSION_KEY),
        public_origin="https://shittim.pitekusu.dev",
    )
    result = records.get_record(record_id=reader.record_id, now=NOW)
    profile = next(
        iter(reader.load_profiles(requester_keys=(str(reader.meta["requester_key"]),)).values())
    )
    expected = RecordPreview(
        reader.record_id,
        str(reader.meta["question"]),
        profile.display_name,
        datetime.fromisoformat(str(reader.meta["completed_at"])),
        profile.avatar_asset_key,
        profile.updated_at,
    )
    assert result.og_image_url == "https://shittim.pitekusu.dev" + expected.image_path


def test_detail_ignores_legacy_archived_participant_avatar_key() -> None:
    records, reader = service()
    participants = cast(dict[str, dict[str, Any]], reader.meta["participants"])
    participants["participant-a"]["avatar_asset_key"] = "participants/participant-a/historical.webp"

    result = records.get_record(record_id=reader.record_id, now=NOW)

    assert result.participants[0].avatar.url == (
        "https://media.example.invalid/participants/participant-a/avatar.webp"
    )


def test_detail_rejects_conflicting_saved_winners() -> None:
    reader = FakeReader()
    decision = next(item for item in reader.items if item["SK"] == "DECISION")
    decision["winner"] = "participant-a"
    records, _reader = service(reader)

    with pytest.raises(ReadFailure) as caught:
        records.get_record(record_id=reader.record_id, now=NOW)

    assert (caught.value.code, caught.value.status) == ("ARCHIVE_UNAVAILABLE", 503)


@pytest.mark.parametrize(
    "mutation",
    (
        lambda items: items[:-1],
        lambda items: (*items, items[0]),
        lambda items: ({**items[0], "SK": "UNKNOWN"}, *items[1:]),
    ),
)
def test_detail_fails_closed_on_missing_duplicate_or_unknown_items(mutation: Any) -> None:
    reader = FakeReader()
    reader.items = tuple(mutation(reader.items))
    records, _reader = service(reader)

    with pytest.raises(ReadFailure) as caught:
        records.get_record(record_id=reader.record_id, now=NOW)
    assert (caught.value.code, caught.value.status) == ("ARCHIVE_UNAVAILABLE", 503)


def test_invalid_record_id_and_missing_record_are_distinct() -> None:
    records, _reader = service()
    with pytest.raises(ReadFailure) as invalid:
        records.get_record(record_id="short", now=NOW)
    assert invalid.value.status == 400

    with pytest.raises(ReadFailure) as missing:
        records.get_record(record_id="x" * 43, now=NOW)
    assert missing.value.status == 404


def test_list_query_rejects_unknown_sort() -> None:
    records, _reader = service()
    with pytest.raises(ReadFailure) as caught:
        records.list_records(query=ListQuery(sort=cast(Any, "unknown")), now=NOW)

    assert (caught.value.code, caught.value.status) == ("REQUEST_INVALID", 400)


class PagedSearchReader(FakeReader):
    """Realistic ordered META pages, without fetching discussion details."""

    def __init__(self, count: int) -> None:
        super().__init__()
        self.rows: list[dict[str, Any]] = []
        self.profiles: dict[str, RequesterProfile] | None = None
        for number in range(count):
            record_id = f"{number:043d}"
            self.rows.append(
                {
                    **self.meta,
                    "record_id": record_id,
                    "PK": f"RECORD#{record_id}",
                    "gsi1sk": f"{self.meta['completed_at']}#{record_id}",
                    "gsi2sk": f"{self.meta['completed_at']}#{record_id}",
                    "question": "unrelated topic",
                }
            )

    def list_meta(self, **kwargs: Any) -> ArchivePage:
        self.list_calls.append(kwargs)
        rows = sorted(self.rows, key=lambda row: row["gsi1sk"], reverse=kwargs["sort"] == "newest")
        if kwargs["winner"]:
            rows = [row for row in rows if row["winner"] == kwargs["winner"]]
        start = kwargs["exclusive_start_key"]
        if start:
            offset = next(index for index, row in enumerate(rows) if row["PK"] == start["PK"]) + 1
            rows = rows[offset:]
        page = rows[: kwargs["limit"]]
        index_name = "gsi2" if kwargs["winner"] else "gsi1"
        key = (
            {field: page[-1][field] for field in ("PK", "SK", f"{index_name}pk", f"{index_name}sk")}
            if len(rows) > len(page)
            else None
        )
        return ArchivePage(items=tuple(page), last_evaluated_key=key, index_name=index_name)

    def load_profiles(self, *, requester_keys: tuple[str, ...]) -> dict[str, RequesterProfile]:
        if self.profiles is None:
            return super().load_profiles(requester_keys=requester_keys)
        return {key: value for key, value in self.profiles.items() if key in requester_keys}

    def load_record(self, *, record_id: str) -> tuple[dict[str, Any], ...]:
        raise AssertionError("search must not fetch every discussion's details")


def test_search_finds_full_question_after_empty_partial_page() -> None:
    reader = PagedSearchReader(300)
    reader.rows[0]["question"] = "x" * 180 + " unique needle"
    records, _ = service(reader)
    first = records.search_records(query=RecordSearchRequest(search=" UNIQUE NEEDLE "), now=NOW)
    assert first.items == ()
    assert first.next_cursor is not None
    assert sum(call["limit"] for call in reader.list_calls) <= 250
    second = records.search_records(
        query=RecordSearchRequest(search="unique needle", cursor=first.next_cursor), now=NOW
    )
    assert [item.record_id for item in second.items] == [reader.rows[0]["record_id"]]
    assert "unique needle" not in second.items[0].question_preview
    assert second.next_cursor is None


def test_search_mid_batch_cursor_keeps_every_remaining_match() -> None:
    reader = PagedSearchReader(6)
    for row in reader.rows[:5]:
        row["question"] = "matching subject"
    records, _ = service(reader)
    ids = []
    cursor = None
    for _page in range(3):
        response = records.search_records(
            query=RecordSearchRequest(search="matching", limit=2, cursor=cursor), now=NOW
        )
        ids.extend(item.record_id for item in response.items)
        cursor = response.next_cursor
    assert ids == [row["record_id"] for row in reversed(reader.rows[:5])]
    assert cursor is None


def test_search_combines_winner_name_requester_current_name_and_sort() -> None:
    reader = PagedSearchReader(3)
    reader.rows[1]["requester_key"] = "another-requester"
    reader.profiles = {
        cast(str, reader.meta["requester_key"]): RequesterProfile("Renamed requester", None),
        "another-requester": RequesterProfile("Other", None),
    }
    records, _ = service(reader)
    winner_name = reader.rows[0]["participants"]["participant-b"]["display_name"]
    result = records.search_records(
        query=RecordSearchRequest(
            search=winner_name.upper(),
            requester="Renamed requester",
            winner="participant-b",
            sort="oldest",
        ),
        now=NOW,
    )
    assert [item.record_id for item in result.items] == [
        reader.rows[0]["record_id"],
        reader.rows[2]["record_id"],
    ]
    assert all(item.requester.display_name == "Renamed requester" for item in result.items)
    assert reader.list_calls[0]["winner"] == "participant-b"
    none = records.search_records(query=RecordSearchRequest(requester="renamed requester"), now=NOW)
    assert none.items == ()


def test_search_does_not_join_separate_fields_into_a_false_match() -> None:
    reader = PagedSearchReader(1)
    reader.rows[0]["question"] = "question only"
    winner_name = reader.rows[0]["participants"]["participant-b"]["display_name"]
    records, _ = service(reader)
    result = records.search_records(
        query=RecordSearchRequest(search=f"only {winner_name}"), now=NOW
    )
    assert result.items == ()
    assert result.next_cursor is None


def test_search_stops_work_with_resumable_cursor_at_time_budget() -> None:
    reader = PagedSearchReader(300)
    ticks = iter((0.0, 5.0))
    records = RecordsReadService(
        reader=reader, cursor_codec=CursorCodec(SESSION_KEY), search_clock=lambda: next(ticks)
    )
    result = records.search_records(query=RecordSearchRequest(search="absent"), now=NOW)
    assert result.items == ()
    assert result.next_cursor is not None
    assert len(reader.list_calls) == 1


@pytest.mark.parametrize(
    "changed",
    (
        {"search": "other"},
        {"requester": "Different"},
        {"winner": "participant-b"},
        {"sort": "oldest"},
        {"limit": 49},
    ),
)
def test_search_cursor_binds_every_condition_without_exposing_private_text(
    changed: dict[str, Any],
) -> None:
    import base64
    import json

    reader = PagedSearchReader(300)
    records, _ = service(reader)
    query = RecordSearchRequest(
        search="Private search phrase", requester="Private requester", limit=50
    )
    response = records.search_records(query=query, now=NOW)
    assert response.next_cursor is not None
    encoded = response.next_cursor.split(".")[0]
    payload = json.loads(base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4)))
    assert "private" not in json.dumps(payload).lower()
    assert "Private" not in repr(query)
    assert sum(call["limit"] for call in reader.list_calls) == 250
    with pytest.raises(ReadFailure, match="CURSOR_INVALID"):
        records.search_records(
            query=query.model_copy(update={**changed, "cursor": response.next_cursor}), now=NOW
        )
    with pytest.raises(ReadFailure, match="CURSOR_INVALID"):
        records.list_requesters(cursor=response.next_cursor, now=NOW)
    with pytest.raises(ReadFailure, match="CURSOR_INVALID"):
        records.search_records(
            query=query.model_copy(update={"cursor": response.next_cursor}),
            now=NOW + timedelta(hours=2),
        )
    with pytest.raises(ReadFailure, match="CURSOR_INVALID"):
        records.search_records(
            query=query.model_copy(update={"cursor": response.next_cursor + "x"}), now=NOW
        )


def test_requesters_cover_all_pages_preserving_avatars_current_names_and_same_names() -> None:
    reader = PagedSearchReader(260)
    reader.profiles = {}
    for number, row in enumerate(reader.rows):
        row["requester_key"] = f"requester-{number}"
        row["requester_display_name"] = f"Stored {number}"
    reader.profiles["requester-259"] = RequesterProfile("Current name", "requesters/newest.webp")
    reader.profiles["requester-258"] = RequesterProfile("Current name", "requesters/older.webp")
    records, _ = service(reader)
    first = records.list_requesters(cursor=None, now=NOW)
    assert len(first.items) == 249
    assert first.items[0].display_name == "Current name"
    assert first.items[0].avatar.kind == "image"
    assert first.items[0].avatar.url == "https://media.example.invalid/requesters/newest.webp"
    assert first.next_cursor is not None
    second = records.list_requesters(cursor=first.next_cursor, now=NOW)
    assert len(second.items) == 10
    assert second.items[0].display_name == "Stored 9"
    assert second.items[0].avatar.kind == "placeholder"
    assert second.next_cursor is None
    assert "requesterKey" not in first.model_dump_json(by_alias=True)
    with pytest.raises(ReadFailure, match="CURSOR_INVALID"):
        records.search_records(query=RecordSearchRequest(cursor=first.next_cursor), now=NOW)


def test_follow_up_navigation_and_selective_sync_revision() -> None:
    class FollowUpReader(FakeReader):
        parent_ids: frozenset[str] = frozenset()
        cursor_after: str | None = None

        def follow_up_parents(self, record_ids):
            return self.parent_ids.intersection(record_ids)

        def load_record_meta(self, record_id):
            return self.meta if record_id == self.record_id else None

        def has_follow_up_source(self, record_id):
            return record_id == self.record_id

        def load_follow_ups(self, record_id, *, after):
            assert record_id == self.record_id
            self.cursor_after = after
            return (
                (
                    {
                        "record_id": "c" * 43,
                        "question_preview": "チキンカレーは?",
                        "completed_at": NOW.isoformat(),
                    },
                ),
                None if after else f"CHILD#{NOW.isoformat()}#{'c' * 43}",
            )

    reader = FollowUpReader()
    records = RecordsReadService(
        reader=reader, cursor_codec=CursorCodec(SESSION_KEY), follow_ups_enabled=True
    )
    prior = records.get_sync_index(cursor=None, now=NOW).items[0].revision
    assert (
        records.get_sync_index(cursor=None, now=NOW, include_follow_ups=True).items[0].revision
        == prior
    )
    reader.parent_ids = frozenset({reader.record_id})
    assert (
        records.list_records(query=ListQuery(), now=NOW, include_follow_ups=True)
        .items[0]
        .has_follow_ups
    )
    assert records.get_record(
        record_id=reader.record_id, now=NOW, include_follow_ups=True
    ).has_follow_ups
    assert (
        records.get_sync_index(cursor=None, now=NOW, include_follow_ups=True).items[0].revision
        != prior
    )
    assert records.get_sync_index(cursor=None, now=NOW).items[0].revision == prior

    mobile = records.get_follow_ups(record_id=reader.record_id, cursor=None, now=NOW, mobile=True)
    assert mobile.follow_up_available and mobile.items[0].question_preview == "チキンカレーは?"
    assert mobile.next_cursor is not None
    web = records.get_follow_ups(
        record_id=reader.record_id, cursor=mobile.next_cursor, now=NOW, mobile=False
    )
    assert not web.follow_up_available and web.next_cursor is None and reader.cursor_after
    with pytest.raises(ReadFailure, match="CURSOR_INVALID"):
        records.get_follow_ups(record_id="x" * 43, cursor=mobile.next_cursor, now=NOW, mobile=True)


def test_new_sync_contract_only_revises_entries_with_winner_art():
    records, reader = service()
    original = records.get_sync_index(cursor=None, now=NOW, include_follow_ups=True)
    reader.meta["illustration_sha256"] = "a" * 64
    assert original == records.get_sync_index(cursor=None, now=NOW, include_follow_ups=True)
    refreshed = records.get_sync_index(
        cursor=None, now=NOW, include_follow_ups=True, include_illustration=True
    )
    assert original.items[0].revision != refreshed.items[0].revision
    assert original.items[0].avatar_revision == refreshed.items[0].avatar_revision


@pytest.mark.parametrize(
    ("kind", "size", "accepted"),
    [
        (None, (1024, 1536), True),
        (None, (1536, 1024), False),
        ("unknown", (1024, 1536), False),
        (SEXUAL_MODERATION_FALLBACK, (1024, 1536), True),
        (SEXUAL_MODERATION_FALLBACK, (1536, 1024), False),
    ],
)
def test_winner_c_requires_portrait_for_generated_and_moderated_art(kind, size, accepted):
    snapshot = completed_snapshot()
    assert snapshot.final_decision is not None
    winner = ParticipantSlot.PARTICIPANT_C
    snapshot = replace(
        snapshot,
        votes=tuple(
            replace(vote, candidate=winner) if vote.voter is not winner else vote
            for vote in snapshot.votes
        ),
        final_decision=replace(snapshot.final_decision, winner=winner),
    )
    projection = project_completed_debate(
        snapshot, identity_hmac_key=HMAC_KEY, presentation=presentation(), projected_at=NOW
    )
    records, reader = service()
    reader.record_id = projection.record_id
    reader.items = projection.items
    rows = {item["SK"]: item for item in reader.items}
    digest = "a" * 64
    rows["META"]["illustration_sha256"] = digest
    rows["DECISION"]["illustration"] = {
        "key": f"winner-illustrations/{reader.record_id}.webp",
        "version_id": "v1",
        "sha256": digest,
        "size_bytes": 42,
        "width": size[0],
        "height": size[1],
        **({"kind": kind} if kind is not None else {}),
    }

    if accepted:
        record = records.get_record(record_id=reader.record_id, now=NOW, include_illustration=True)
        assert record.winner_illustration is not None
        art = record.winner_illustration
        assert (art.width, art.height) == size
        assert "?versionId=v1" in art.url
    else:
        with pytest.raises(ReadFailure, match="ARCHIVE_UNAVAILABLE"):
            records.get_record(record_id=reader.record_id, now=NOW, include_illustration=True)
