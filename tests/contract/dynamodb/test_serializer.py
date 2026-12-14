"""Contract tests for SDK-independent DynamoDB records."""

from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime, timedelta

import pytest

from shittim_chest.adapters.dynamodb import (
    CURRENT_SCHEMA_VERSION,
    ItemTooLarge,
    OutboxOperation,
    OutboxStatus,
    PanelOperation,
    PanelOperationKind,
    PersistenceFormatError,
    deserialize_outbox,
    deserialize_panel_operation,
    deserialize_snapshot,
    migrate_item,
    serialize_outbox,
    serialize_panel_operation,
    serialize_snapshot,
)
from shittim_chest.adapters.dynamodb.serializer import (
    LEGACY_COMPLETED_DEBATE_SCHEMA_VERSION,
    PREVIOUS_SCHEMA_VERSION,
    DynamoItem,
    deserialize_affection_profile,
    serialize_affection_profile,
)
from shittim_chest.application import (
    DebateSnapshot,
    DiscordBotSlot,
    DiscordDeliveryTarget,
    GenerationCheckpoint,
    LeaseGrant,
    PanelRefreshState,
    PhaseDeliveryPlan,
    TerminalDeliveryPlan,
    content_sha256,
)
from shittim_chest.application.models import FollowUpParent, PreviousDebate
from shittim_chest.domain import (
    PARTICIPANTS,
    AffectionProfile,
    AffectionReasonStatus,
    AttemptId,
    DebateId,
    DebatePhase,
    DebateState,
    EscalationAssessment,
    EvidenceBundle,
    EvidenceItem,
    EvidenceSearchStatus,
    FinalDecision,
    FinalProposal,
    InitialOpinion,
    ParticipantSlot,
    SearchRequirement,
    Vote,
    assess_affection,
)

NOW = datetime(2026, 7, 17, 1, 2, 3, tzinfo=UTC)
REQUESTER_KEY = "B" * 43


def _as_previous_schema(item: DynamoItem) -> DynamoItem:
    """Build a previous-version item from a current snapshot item for migration tests."""

    migrated: DynamoItem = {key: value for key, value in item.items()}
    migrated["schema_version"] = PREVIOUS_SCHEMA_VERSION
    return migrated


def snapshot() -> DebateSnapshot:
    debate_id = DebateId.new()
    attempt_id = AttemptId.new()
    state = DebateState.accepted(debate_id, attempt_id, at=NOW)
    state = state.transition_to(DebatePhase.SCORING_AFFECTION, at=NOW + timedelta(seconds=1))
    state = state.transition_to(DebatePhase.PREPARING_EVIDENCE, at=NOW + timedelta(seconds=1))
    state = state.transition_to(
        DebatePhase.COLLECTING_INITIAL_OPINIONS,
        at=NOW + timedelta(seconds=2),
    )
    state = state.transition_to(DebatePhase.DISCUSSING, at=NOW + timedelta(seconds=3))
    state = state.transition_to(
        DebatePhase.COLLECTING_FINAL_PROPOSALS,
        at=NOW + timedelta(seconds=4),
    )
    state = state.transition_to(DebatePhase.SELECTING_WINNER, at=NOW + timedelta(seconds=5))
    state = state.transition_to(DebatePhase.GENERATING_DECISION, at=NOW + timedelta(seconds=6))
    opinions = tuple(
        InitialOpinion(slot, f"summary-{slot.value}", "proposal") for slot in PARTICIPANTS
    )
    proposals = tuple(
        FinalProposal(slot, f"title-{slot.value}", "proposal") for slot in PARTICIPANTS
    )
    votes = (
        Vote(ParticipantSlot.PARTICIPANT_A, ParticipantSlot.PARTICIPANT_C, 4, 3, 5, "reason-a"),
        Vote(ParticipantSlot.PARTICIPANT_B, ParticipantSlot.PARTICIPANT_A, 4, 4, 4, "reason-b"),
        Vote(ParticipantSlot.PARTICIPANT_C, ParticipantSlot.PARTICIPANT_B, 5, 3, 4, "reason-c"),
    )
    return DebateSnapshot(
        state=state,
        question="甘い朝食は何がいい?",
        requester_id="requester",
        requester_username="pitekusu",
        requester_display_name="ぬし",
        guild_id="guild",
        channel_id="channel",
        created_at=NOW,
        attempt_created_at=NOW,
        starter_message_id="101",
        thread_id="102",
        control_panel_message_id="103",
        lease=LeaseGrant("worker-1", 1, 42, NOW + timedelta(seconds=60)),
        evidence=EvidenceBundle(
            (
                EvidenceItem(
                    "https://example.test/source",
                    "Source",
                    "publisher=example",
                    "2026-07-17T01:02:03Z",
                    "a" * 64,
                ),
            ),
            required_search_satisfied=True,
            summary="Source-backed summary",
            search_requirement=SearchRequirement.OPTIONAL,
            search_status=EvidenceSearchStatus.COMPLETED,
            search_response_id="resp_evidence",
        ),
        initial_opinions=opinions,
        final_proposals=proposals,
        votes=votes,
        final_decision=FinalDecision(
            ParticipantSlot.PARTICIPANT_B,
            "フレンチトースト",
            ("パンを卵液に浸す",),
            ("アレルギーを確認する",),
            "私らしい朝食に決まりました。ありがとう。",
        ),
        escalation_assessment=EscalationAssessment(
            rules_version="escalation-shadow-v1",
            split_vote=True,
            winning_axis_low=False,
            winning_average_low=False,
            assessed_at=NOW,
        ),
    )


def test_composite_votes_roundtrip_and_reject_tampered_choice() -> None:
    from shittim_chest.domain.composite_voting import (
        CandidateAssessment,
        CompositeBallot,
        select_composite_winner,
    )

    source = snapshot()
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
    source = replace(
        source,
        voting_rules_version=result.rules_version,
        votes=result.votes,
        final_decision=None,
        escalation_assessment=None,
    )
    items = serialize_snapshot(source)
    assert deserialize_snapshot(items) == source
    item = next(item for item in items if item["record_type"] == "vote")
    item["candidate"] = item["voter"]
    with pytest.raises(PersistenceFormatError):
        deserialize_snapshot(items)


def test_snapshot_round_trip_preserves_current_attempt_and_vertical_items() -> None:
    source = snapshot()

    items = serialize_snapshot(source)
    restored = deserialize_snapshot(reversed(items))

    assert restored == source
    assert {str(item["record_type"]) for item in items} == {
        "debate_meta",
        "attempt_meta",
        "evidence_meta",
        "evidence",
        "initial_opinion",
        "final_proposal",
        "vote",
        "decision",
        "escalation_assessment",
    }
    debate_meta = next(item for item in items if item["record_type"] == "debate_meta")
    attempt_meta = next(item for item in items if item["record_type"] == "attempt_meta")
    assert debate_meta["gsi1pk"] == "THREAD#102"
    assert debate_meta["control_panel_message_id"] == "103"
    assert attempt_meta["gsi2pk"] == "RECOVERABLE"
    assert attempt_meta["fencing_token"] == 42


@pytest.fixture
def legacy_completed_items() -> tuple[DynamoItem, ...]:
    source = snapshot()
    completed_at = NOW + timedelta(seconds=8)
    source = replace(
        source,
        state=source.state.transition_to(DebatePhase.COMPLETED, at=completed_at),
        lease=None,
        terminal_delivery=TerminalDeliveryPlan(
            target_phase=DebatePhase.COMPLETED,
            operation_ids=("terminal-completed-0000",),
            content_hashes=("a" * 64,),
            staged_at=NOW + timedelta(seconds=7),
            completed_at=completed_at,
        ),
    )
    items = serialize_snapshot(source)
    for item in items:
        item["schema_version"] = LEGACY_COMPLETED_DEBATE_SCHEMA_VERSION
        if item["record_type"] == "attempt_meta":
            # Written before the addition of affection and versioned voting.
            del item["voting_rules_version"]
    return items


def test_legacy_completed_snapshot_can_supply_follow_up_context(
    legacy_completed_items: tuple[DynamoItem, ...],
) -> None:
    restored = deserialize_snapshot(legacy_completed_items)

    assert restored.state.phase is DebatePhase.COMPLETED
    assert restored.state.schema_version == CURRENT_SCHEMA_VERSION
    assert restored.terminal_delivery_complete
    assert restored.affection_assessment is None
    assert restored.voting_rules_version == "legacy-v1"
    assert restored.final_decision is not None
    assert PreviousDebate.from_result(restored.question, restored.final_decision) == PreviousDebate(
        "甘い朝食は何がいい?", "フレンチトースト", ("パンを卵液に浸す",), ("アレルギーを確認する",)
    )
    assert all(
        item["schema_version"] == LEGACY_COMPLETED_DEBATE_SCHEMA_VERSION
        for item in legacy_completed_items
    )
    with pytest.raises(PersistenceFormatError, match="unsupported schema version: 7"):
        migrate_item(legacy_completed_items[0])


@pytest.mark.parametrize(
    ("record_type", "bad_fields"),
    (
        ("debate_meta", {"current_phase": "accepted"}),
        ("attempt_meta", {"phase": "failed"}),
        ("attempt_meta", {"SK": "ATTEMPT#stale#META"}),
    ),
)
def test_legacy_schema_requires_canonical_completed_debate_and_attempt(
    legacy_completed_items: tuple[DynamoItem, ...],
    record_type: str,
    bad_fields: DynamoItem,
) -> None:
    invalid = tuple(
        {**item, **bad_fields} if item["record_type"] == record_type else item
        for item in legacy_completed_items
    )
    with pytest.raises(PersistenceFormatError, match="schema v7 requires completed"):
        deserialize_snapshot(invalid)


def test_follow_up_snapshot_round_trip_preserves_immutable_context() -> None:
    ordinary = snapshot()
    parent = FollowUpParent(DebateId.new(), AttemptId.new())
    context = PreviousDebate("前の質問", "前の結論", ("手順",), ("注意",))
    source = replace(
        ordinary,
        follow_up_parent=parent,
        previous_debate=context,
        follow_up_parent_thread_id="106",
    )
    items = serialize_snapshot(source)
    assert deserialize_snapshot(items) == source
    meta = next(item for item in items if item["record_type"] == "debate_meta")
    assert meta["follow_up_parent"] == {
        "debate_id": str(parent.debate_id),
        "attempt_id": str(parent.attempt_id),
    }
    assert meta["previous_debate"] == {
        "question": context.question,
        "decision": context.decision,
        "actions": ["手順"],
        "caveats": ["注意"],
    }
    assert deserialize_snapshot(serialize_snapshot(ordinary)).previous_debate is None
    del meta["previous_debate"]
    with pytest.raises(ValueError, match="invalid follow-up context"):
        deserialize_snapshot(items)


def test_legacy_decision_without_victory_message_remains_readable() -> None:
    source = snapshot()
    assert source.final_decision is not None
    legacy_items = tuple(
        {key: value for key, value in item.items() if key != "victory_message"}
        if item["record_type"] == "decision"
        else item
        for item in serialize_snapshot(source)
    )

    restored = deserialize_snapshot(legacy_items)

    assert restored.final_decision == replace(source.final_decision, victory_message=None)


def test_terminal_snapshot_removes_recoverable_index() -> None:
    source = snapshot()
    completed_state = source.state.transition_to(
        DebatePhase.COMPLETED,
        at=NOW + timedelta(seconds=7),
    )

    items = serialize_snapshot(replace(source, state=completed_state, lease=None))
    attempt_meta = next(item for item in items if item["record_type"] == "attempt_meta")

    assert "gsi2pk" not in attempt_meta
    assert deserialize_snapshot(items).state.phase is DebatePhase.COMPLETED


def test_terminal_delivery_round_trip_and_partial_fields_fail_closed() -> None:
    source = snapshot()
    staged_at = NOW + timedelta(seconds=7)
    plan = TerminalDeliveryPlan(
        target_phase=DebatePhase.COMPLETED,
        operation_ids=("terminal-completed-0000",),
        content_hashes=("a" * 64,),
        staged_at=staged_at,
    )
    staged = replace(
        source,
        state=replace(source.state, updated_at=staged_at),
        terminal_delivery=plan,
    )
    staged_items = serialize_snapshot(staged)

    assert deserialize_snapshot(staged_items) == staged
    terminal_fields = (
        "terminal_delivery_target",
        "terminal_delivery_operation_ids",
        "terminal_delivery_content_hashes",
        "terminal_delivery_staged_at",
    )
    for field in terminal_fields:
        malformed = tuple(
            {key: value for key, value in item.items() if key != field}
            if item["record_type"] == "attempt_meta"
            else item
            for item in staged_items
        )
        with pytest.raises(PersistenceFormatError, match="terminal delivery"):
            deserialize_snapshot(malformed)

    without_plan = tuple(
        {
            key: value
            for key, value in item.items()
            if key not in {*terminal_fields, "terminal_delivery_completed_at"}
        }
        if item["record_type"] == "attempt_meta"
        else item
        for item in staged_items
    )
    completed_without_plan = tuple(
        {
            **item,
            "terminal_delivery_completed_at": staged_at.isoformat(timespec="microseconds").replace(
                "+00:00", "Z"
            ),
        }
        if item["record_type"] == "attempt_meta"
        else item
        for item in without_plan
    )
    with pytest.raises(PersistenceFormatError, match="no staged plan"):
        deserialize_snapshot(completed_without_plan)

    completed_at = NOW + timedelta(seconds=8)
    completed = replace(
        staged,
        state=staged.state.transition_to(DebatePhase.COMPLETED, at=completed_at),
        lease=None,
        terminal_delivery=plan.complete(at=completed_at),
    )
    restored = deserialize_snapshot(serialize_snapshot(completed))
    assert restored == completed
    assert restored.terminal_delivery_complete


def test_generation_checkpoint_collection_is_strict_and_previous_absence_is_compatible() -> None:
    source = snapshot()
    checkpoints = (
        GenerationCheckpoint.planned(
            phase=DebatePhase.GENERATING_DECISION,
            participant=ParticipantSlot.PARTICIPANT_A,
            at=source.state.updated_at,
        ),
        GenerationCheckpoint.planned(
            phase=DebatePhase.GENERATING_DECISION,
            participant=ParticipantSlot.PARTICIPANT_B,
            at=source.state.updated_at,
        ),
    )
    versioned = replace(source, generation_checkpoints=checkpoints)
    items = serialize_snapshot(versioned)
    attempt = next(item for item in items if item["record_type"] == "attempt_meta")

    assert deserialize_snapshot(items) == versioned
    raw_checkpoints = attempt["generation_checkpoints"]
    assert isinstance(raw_checkpoints, list)
    assert len(raw_checkpoints) == 2

    without_collection = tuple(
        {key: value for key, value in item.items() if key != "generation_checkpoints"}
        if item["record_type"] == "attempt_meta"
        else item
        for item in items
    )
    assert deserialize_snapshot(without_collection).generation_checkpoints == ()

    first = raw_checkpoints[0]
    assert isinstance(first, dict)
    malformed_checkpoint = {**first, "unknown": "unsafe"}
    malformed = tuple(
        {
            **item,
            "generation_checkpoints": [malformed_checkpoint, *raw_checkpoints[1:]],
        }
        if item["record_type"] == "attempt_meta"
        else item
        for item in items
    )
    with pytest.raises(PersistenceFormatError, match="unknown fields"):
        deserialize_snapshot(malformed)


def test_reused_generation_checkpoints_round_trip_without_provider_claims() -> None:
    source = snapshot()
    checkpoints = tuple(
        GenerationCheckpoint.reused(
            phase=DebatePhase.COLLECTING_FINAL_PROPOSALS,
            participant=participant,
            at=source.state.updated_at,
        )
        for participant in PARTICIPANTS
    )
    versioned = replace(source, generation_checkpoints=checkpoints)

    restored = deserialize_snapshot(serialize_snapshot(versioned))

    assert restored == versioned
    assert all(checkpoint.logical_attempt == 0 for checkpoint in restored.generation_checkpoints)
    assert all(checkpoint.claim_owner is None for checkpoint in restored.generation_checkpoints)


def test_phase_delivery_pointer_matches_the_complete_plan() -> None:
    source = snapshot()
    staged_at = source.state.updated_at + timedelta(seconds=1)
    plan = PhaseDeliveryPlan(
        plan_id="terminal-completed",
        source_phase=source.state.phase,
        target_phase=DebatePhase.COMPLETED,
        operation_ids=("terminal-completed-0000",),
        content_hashes=("a" * 64,),
        delivery_sequences=(300,),
        staged_at=staged_at,
        deadline_at=staged_at + timedelta(minutes=15),
    )
    staged = replace(
        source,
        state=replace(source.state, updated_at=staged_at),
        terminal_delivery=plan,
    )
    items = serialize_snapshot(staged)

    assert deserialize_snapshot(items) == staged
    partial_pointer = tuple(
        {key: value for key, value in item.items() if key != "terminal_delivery_source"}
        if item["record_type"] == "attempt_meta"
        else item
        for item in items
    )
    with pytest.raises(PersistenceFormatError, match="pointer is incomplete"):
        deserialize_snapshot(partial_pointer)

    conflicting_pointer = tuple(
        {**item, "terminal_delivery_sequences": [301]}
        if item["record_type"] == "attempt_meta"
        else item
        for item in items
    )
    with pytest.raises(PersistenceFormatError, match="pointer conflicts"):
        deserialize_snapshot(conflicting_pointer)


def test_pending_terminal_panel_refresh_uses_distinct_due_index_and_round_trips() -> None:
    source = snapshot()
    completed_at = NOW + timedelta(seconds=7)
    pending = replace(
        source,
        state=source.state.transition_to(DebatePhase.COMPLETED, at=completed_at),
        lease=None,
        panel_refresh_required_at=completed_at,
        panel_refresh_claim_owner="panel-worker",
        panel_refresh_claim_expires_at=completed_at + timedelta(seconds=60),
        panel_refresh_delivery_attempt=1,
    )

    items = serialize_snapshot(pending)
    attempt_meta = next(item for item in items if item["record_type"] == "attempt_meta")

    assert attempt_meta["gsi2pk"] == "PANEL_REFRESH"
    assert str(attempt_meta["gsi2sk"]).startswith("2026-07-17T01:03:10")
    assert deserialize_snapshot(items) == pending


def test_abandoned_panel_refresh_round_trips_without_a_due_index() -> None:
    source = snapshot()
    completed_at = NOW + timedelta(seconds=7)
    failed_at = completed_at + timedelta(seconds=30)
    abandoned = replace(
        source,
        state=source.state.transition_to(DebatePhase.COMPLETED, at=completed_at),
        lease=None,
        panel_refresh_required_at=completed_at,
        panel_refresh_delivery_attempt=3,
        panel_refresh_failed_at=failed_at,
        panel_refresh_error_code="discord_permission_denied",
    )

    items = serialize_snapshot(abandoned)
    attempt_meta = next(item for item in items if item["record_type"] == "attempt_meta")
    restored = deserialize_snapshot(items)

    assert attempt_meta["panel_refresh_failed_at"] == failed_at.strftime("%Y-%m-%dT%H:%M:%S.%fZ")
    assert attempt_meta["panel_refresh_error_code"] == "discord_permission_denied"
    assert "gsi2pk" not in attempt_meta
    assert "gsi2sk" not in attempt_meta
    assert restored == abandoned
    assert restored.panel_refresh_state is PanelRefreshState.ABANDONED


def test_empty_evidence_bundle_is_distinct_from_missing_evidence() -> None:
    unavailable = EvidenceBundle(
        required_search_satisfied=False,
        search_requirement=SearchRequirement.OPTIONAL,
        search_status=EvidenceSearchStatus.OPTIONAL_UNAVAILABLE,
    )
    source = replace(snapshot(), evidence=unavailable)
    restored = deserialize_snapshot(serialize_snapshot(source))
    assert restored.evidence == unavailable

    without_evidence = replace(source, evidence=None)
    assert deserialize_snapshot(serialize_snapshot(without_evidence)).evidence is None


def test_previous_schema_is_upconverted_and_unknown_schema_fails_closed() -> None:
    current = serialize_snapshot(snapshot())
    previous = tuple(_as_previous_schema(item) for item in current)
    restored = deserialize_snapshot(previous)
    assert restored.state.schema_version == CURRENT_SCHEMA_VERSION
    assert restored.requester_username == "pitekusu"
    assert restored.requester_display_name == "ぬし"
    assert all(migrate_item(item)["schema_version"] == CURRENT_SCHEMA_VERSION for item in previous)

    re_serialized = serialize_snapshot(restored)
    assert all(item["schema_version"] == CURRENT_SCHEMA_VERSION for item in re_serialized)
    debate_meta = next(item for item in re_serialized if item["record_type"] == "debate_meta")
    assert debate_meta["requester_username"] == restored.requester_username
    assert debate_meta["requester_display_name"] == restored.requester_display_name

    with pytest.raises(PersistenceFormatError, match="unsupported schema"):
        migrate_item({**current[0], "schema_version": 5})
    with pytest.raises(PersistenceFormatError, match="unsupported schema"):
        migrate_item({**current[0], "schema_version": 99})


@pytest.mark.parametrize("profile_schema", [9, 10])
def test_affection_assessment_and_private_profile_round_trip_without_reason_text(
    profile_schema: int,
) -> None:
    source = snapshot()
    profile = AffectionProfile.initial(
        requester_key=REQUESTER_KEY,
        requester_username=source.requester_username,
        requester_display_name=source.requester_display_name,
        at=NOW,
    )
    updated_profile, assessment = assess_affection(
        profile,
        scores=(35, -43, 100),
        assessed_at=NOW + timedelta(seconds=7),
    )
    source = replace(source, affection_assessment=assessment)

    items = serialize_snapshot(source)
    item = next(value for value in items if value["record_type"] == "affection_assessment")
    assert item["SK"] == "AFFECTION"
    assert item["schema_version"] == CURRENT_SCHEMA_VERSION
    assert "reason" not in item
    raw_participants = item["participants"]
    assert isinstance(raw_participants, list)
    assert all(
        "reason" not in entry and "reason_status" not in entry
        for entry in raw_participants
        if isinstance(entry, dict)
    )
    assert deserialize_snapshot(items).affection_assessment == assessment

    profile_item = serialize_affection_profile(updated_profile)
    assert profile_item["PK"] == f"AFFECTION#REQUESTER#{REQUESTER_KEY}"
    assert profile_item["requester_key"] == REQUESTER_KEY
    assert "requester_id" not in profile_item
    assert profile_item["scores"] == [535, 457, 600]
    profile_item["schema_version"] = profile_schema
    assert deserialize_affection_profile(profile_item) == updated_profile
    with pytest.raises(PersistenceFormatError, match="partition"):
        deserialize_affection_profile({**profile_item, "PK": "AFFECTION#REQUESTER#wrong"})


def test_affection_public_reactions_round_trip_without_entering_the_current_profile() -> None:
    source = snapshot()
    profile = AffectionProfile.initial(
        requester_key=REQUESTER_KEY,
        requester_username=source.requester_username,
        requester_display_name=source.requester_display_name,
        at=NOW,
    )
    updated_profile, assessment = assess_affection(
        profile,
        scores=(35, -43, 0),
        reasons=("具体的な質問をもらえて嬉しいです。", None, "特別な変化は感じませんでした。"),
        assessed_at=NOW + timedelta(seconds=7),
    )
    items = serialize_snapshot(replace(source, affection_assessment=assessment))
    item = next(value for value in items if value["record_type"] == "affection_assessment")
    assert deserialize_snapshot(items).affection_assessment == assessment
    assert assessment.participants[1].reason_status is AffectionReasonStatus.UNAVAILABLE
    assert "reason" not in serialize_affection_profile(updated_profile)
    assert "reason_status" not in serialize_affection_profile(updated_profile)

    raw = item["participants"]
    assert isinstance(raw, list)
    first = raw[0]
    assert isinstance(first, dict)
    assert first["reason"] == assessment.participants[0].reason
    first["reason_status"] = "unavailable"
    with pytest.raises(ValueError, match="affection reason"):
        deserialize_snapshot(items)


def test_new_unavailable_affection_reactions_round_trip_with_explicit_failure_state() -> None:
    source = snapshot()
    profile = AffectionProfile.initial(
        requester_key=REQUESTER_KEY,
        requester_username=source.requester_username,
        requester_display_name=source.requester_display_name,
        at=NOW,
    )
    _, assessment = assess_affection(
        profile,
        scores=None,
        reasons=(None, None, None),
        assessed_at=NOW + timedelta(seconds=7),
    )
    items = serialize_snapshot(replace(source, affection_assessment=assessment))
    assert deserialize_snapshot(items).affection_assessment == assessment
    assert all(
        entry.reason_status is AffectionReasonStatus.UNAVAILABLE and entry.reason is None
        for entry in assessment.participants
    )


@pytest.mark.parametrize("missing_field", ["reason", "reason_status"])
def test_affection_reaction_requires_both_persistence_fields(missing_field: str) -> None:
    source = snapshot()
    profile = AffectionProfile.initial(
        requester_key=REQUESTER_KEY,
        requester_username=source.requester_username,
        requester_display_name=source.requester_display_name,
        at=NOW,
    )
    _, assessment = assess_affection(
        profile, scores=(0, 0, 0), reasons=(None, None, None), assessed_at=NOW
    )
    items = serialize_snapshot(replace(source, affection_assessment=assessment))
    item = next(value for value in items if value["record_type"] == "affection_assessment")
    raw = item["participants"]
    assert isinstance(raw, list)
    first = raw[0]
    assert isinstance(first, dict)
    del first[missing_field]
    with pytest.raises(PersistenceFormatError, match="reason and status must be stored together"):
        deserialize_snapshot(items)


def test_v8_affection_profile_requires_an_opaque_key_and_defaults_memorial_state() -> None:
    legacy: DynamoItem = {
        "PK": "AFFECTION#REQUESTER#private-requester",
        "SK": "PROFILE",
        "record_type": "affection_profile",
        "schema_version": 8,
        "requester_id": "private-requester",
        "requester_username": "requester",
        "requester_display_name": "Requester",
        "scores": [625, 55, 987],
        "version": 4,
        "updated_at": NOW.isoformat(),
    }

    with pytest.raises(PersistenceFormatError, match="opaque requester key"):
        deserialize_affection_profile(legacy)
    restored = deserialize_affection_profile(legacy, requester_key=REQUESTER_KEY)
    assert restored.requester_key == REQUESTER_KEY
    assert restored.reset_count == 0
    assert restored.memorial_cycle == 1
    assert restored.memorial_unlock is None


def test_memorial_retroactive_provenance_round_trips_and_is_required() -> None:
    source = snapshot()
    profile = AffectionProfile(
        requester_key=REQUESTER_KEY,
        requester_username=source.requester_username,
        requester_display_name=source.requester_display_name,
        scores=(1000, 500, 500),
        version=4,
        updated_at=NOW,
    )
    updated, assessment = assess_affection(
        profile,
        scores=(-10, 0, 0),
        assessed_at=NOW + timedelta(seconds=1),
        debate_id=source.state.debate_id,
        operation_seed="legacy",
        allow_existing_max_unlock=True,
    )
    assessment_item = next(
        item
        for item in serialize_snapshot(replace(source, affection_assessment=assessment))
        if item["record_type"] == "affection_assessment"
    )
    raw_unlock = assessment_item["memorial_unlock"]
    assert isinstance(raw_unlock, dict)
    assert raw_unlock["retroactive"] is True
    assert (
        deserialize_snapshot(
            serialize_snapshot(replace(source, affection_assessment=assessment))
        ).affection_assessment
        == assessment
    )

    profile_item = serialize_affection_profile(updated)
    assert profile_item["unlock_retroactive"] is True
    assert deserialize_affection_profile(profile_item) == updated
    with pytest.raises(PersistenceFormatError, match="partial memorial unlock"):
        deserialize_affection_profile(
            {key: value for key, value in profile_item.items() if key != "unlock_retroactive"}
        )

    malformed_unlock = dict(raw_unlock)
    malformed_unlock.pop("retroactive")
    malformed_assessment = {
        **assessment_item,
        "memorial_unlock": malformed_unlock,
    }
    other_items = tuple(
        item
        for item in serialize_snapshot(replace(source, affection_assessment=assessment))
        if item["record_type"] != "affection_assessment"
    )
    with pytest.raises(PersistenceFormatError, match="invalid memorial unlock"):
        deserialize_snapshot((*other_items, malformed_assessment))


@pytest.mark.parametrize(
    ("field", "value", "message"),
    (
        pytest.param("debate_id", str(DebateId.new()), "snapshot debate", id="other-debate"),
        ("requester_display_name", "別の表示名", "snapshot requester"),
    ),
)
def test_snapshot_rejects_memorial_unlock_from_another_aggregate_identity(
    field: str,
    value: str,
    message: str,
) -> None:
    source = snapshot()
    profile = AffectionProfile(
        requester_key=REQUESTER_KEY,
        requester_username=source.requester_username,
        requester_display_name=source.requester_display_name,
        scores=(999, 500, 500),
        version=1,
        updated_at=NOW,
    )
    _, assessment = assess_affection(
        profile,
        scores=(1, 0, 0),
        assessed_at=NOW + timedelta(seconds=7),
        debate_id=source.state.debate_id,
        operation_seed="serializer-integrity",
    )
    items = serialize_snapshot(replace(source, affection_assessment=assessment))
    affection_item = next(item for item in items if item["record_type"] == "affection_assessment")
    unlock = affection_item["memorial_unlock"]
    assert isinstance(unlock, dict)
    malformed_unlock = {**unlock, field: value}
    malformed = tuple(
        {**item, "memorial_unlock": malformed_unlock}
        if item["record_type"] == "affection_assessment"
        else item
        for item in items
    )

    with pytest.raises(ValueError, match=message):
        deserialize_snapshot(malformed)


def test_current_debate_meta_requires_requester_name_snapshots() -> None:
    items = list(serialize_snapshot(snapshot()))
    debate_meta = next(item for item in items if item["record_type"] == "debate_meta")
    for field in ("requester_username", "requester_display_name"):
        missing = tuple(
            {key: value for key, value in item.items() if key != field}
            if item["record_type"] == "debate_meta"
            else item
            for item in items
        )
        with pytest.raises(PersistenceFormatError, match=field):
            deserialize_snapshot(missing)

        empty = tuple(
            {**item, field: ""} if item["record_type"] == "debate_meta" else item for item in items
        )
        with pytest.raises(
            (PersistenceFormatError, ValueError),
            match=r"non-empty|must not be empty",
        ):
            deserialize_snapshot(empty)

    assert debate_meta["requester_username"] == "pitekusu"
    assert debate_meta["requester_display_name"] == "ぬし"


def test_malformed_item_collections_fail_closed() -> None:
    items = serialize_snapshot(snapshot())
    attempt_without_creation = tuple(
        {key: value for key, value in item.items() if key != "attempt_created_at"}
        if item["record_type"] == "attempt_meta"
        else item
        for item in items
    )
    invalid_lease_slot = tuple(
        {**item, "lease_slot": "zero"} if item["record_type"] == "attempt_meta" else item
        for item in items
    )
    mixed_partition = tuple(
        {**item, "PK": "DEBATE#another"} if item["record_type"] == "evidence" else item
        for item in items
    )
    opinion = next(item for item in items if item["record_type"] == "initial_opinion")

    for malformed, message in (
        (items[1:], "debate_meta"),
        ((*items, items[0]), "debate_meta"),
        (attempt_without_creation, "attempt_created_at"),
        (invalid_lease_slot, "lease_slot"),
        (mixed_partition, "multiple partition"),
        ((*items, opinion), "duplicate participant"),
    ):
        with pytest.raises(PersistenceFormatError, match=message):
            deserialize_snapshot(malformed)


def test_outbox_and_panel_records_have_stable_keys_and_versions() -> None:
    source = snapshot()
    outbox = OutboxOperation(
        operation_id="post-decision-0001",
        debate_id=source.state.debate_id,
        attempt_id=source.state.attempt_id,
        bot_slot=DiscordBotSlot.MODERATOR,
        thread_id="102",
        content="message",
        content_hash=content_sha256("message"),
        nonce="A" * 22,
        chunk_sequence=0,
        status=OutboxStatus.PREPARED,
        created_at=NOW,
    )
    panel = PanelOperation(
        operation_id="retry-operation",
        kind=PanelOperationKind.RETRY,
        debate_id=source.state.debate_id,
        source_attempt_id=source.state.attempt_id,
        result_attempt_id=AttemptId.new(),
        guild_id="guild",
        channel_id="channel",
        requester_id="requester",
        created_at=NOW,
        thread_id="102",
        message_id="103",
    )

    outbox_item = serialize_outbox(outbox)
    panel_item = serialize_panel_operation(panel)

    assert outbox_item["SK"] == f"ATTEMPT#{source.state.attempt_id}#OUTBOX#post-decision-0001"
    assert panel_item["PK"] == "OPERATION#retry-operation"
    assert panel_item["SK"] == "RESULT"
    assert outbox_item["schema_version"] == panel_item["schema_version"] == CURRENT_SCHEMA_VERSION
    assert deserialize_outbox(outbox_item) == outbox
    assert deserialize_panel_operation(panel_item) == panel
    with pytest.raises(PersistenceFormatError, match="not an outbox"):
        deserialize_outbox(panel_item)
    with pytest.raises(PersistenceFormatError, match="not a panel"):
        deserialize_panel_operation(outbox_item)

    previous_outbox = {**outbox_item, "schema_version": PREVIOUS_SCHEMA_VERSION}
    assert previous_outbox["bot_slot"] == DiscordBotSlot.MODERATOR.value
    assert deserialize_outbox(previous_outbox) == outbox
    with pytest.raises(PersistenceFormatError, match="unsupported schema"):
        deserialize_outbox(
            {
                **{key: value for key, value in outbox_item.items() if key != "bot_slot"},
                "bot_id": "moderator",
                "schema_version": 5,
            }
        )


def test_item_larger_than_400_kb_is_rejected_before_sdk_call() -> None:
    source = snapshot()
    oversized = replace(
        source,
        final_decision=FinalDecision(
            ParticipantSlot.PARTICIPANT_B,
            "x" * (400 * 1024),
            (),
            (),
        ),
    )

    with pytest.raises(ItemTooLarge, match="400 KB"):
        serialize_snapshot(oversized)


def test_number_larger_than_dynamodb_precision_is_rejected() -> None:
    source = snapshot()
    invalid = replace(
        source,
        lease=LeaseGrant("worker", 0, 10**38, NOW + timedelta(seconds=60)),
    )
    with pytest.raises(PersistenceFormatError, match="38 digits"):
        serialize_snapshot(invalid)


def test_outbox_validation_rejects_inconsistent_records() -> None:
    source = snapshot()
    valid = OutboxOperation(
        operation_id="operation",
        debate_id=source.state.debate_id,
        attempt_id=source.state.attempt_id,
        bot_slot=DiscordBotSlot.MODERATOR,
        thread_id="102",
        content="message",
        content_hash=content_sha256("message"),
        nonce="A" * 22,
        chunk_sequence=0,
        status=OutboxStatus.PREPARED,
        created_at=NOW,
    )
    with pytest.raises(ValueError, match="nonce"):
        replace(valid, nonce="short")
    with pytest.raises(ValueError, match="content hash"):
        replace(valid, content_hash="BAD")
    with pytest.raises(ValueError, match="must match"):
        replace(valid, content_hash="d" * 64)
    with pytest.raises(ValueError, match="chunk sequence"):
        replace(valid, chunk_sequence=-1)
    with pytest.raises(ValueError, match="delivery attempt"):
        replace(valid, delivery_attempt=-1)
    with pytest.raises(ValueError, match="owner and expiry"):
        replace(valid, status=OutboxStatus.CLAIMED)
    with pytest.raises(ValueError, match="only a sent"):
        replace(valid, message_id="104")
    with pytest.raises(ValueError, match="2000"):
        replace(valid, content="x" * 2_001)

    versioned = replace(
        valid,
        record_schema_version=2,
        phase=DebatePhase.COMPLETED,
        plan_id="terminal-completed",
        delivery_sequence=300,
        deadline_at=NOW + timedelta(minutes=15),
    )
    item = serialize_outbox(versioned)
    with pytest.raises(PersistenceFormatError, match="key conflicts"):
        deserialize_outbox({**item, "PK": "DEBATE#substituted"})
    with pytest.raises(PersistenceFormatError, match="invalid outbox"):
        deserialize_outbox({**item, "record_schema_version": 4})
    with pytest.raises(PersistenceFormatError, match="fields"):
        deserialize_outbox(
            {key: value for key, value in item.items() if key != "record_schema_version"}
        )
    with pytest.raises(PersistenceFormatError, match="fields"):
        deserialize_outbox({**item, "future_field": "unknown"})

    parent_channel = replace(
        versioned,
        record_schema_version=3,
        delivery_target=DiscordDeliveryTarget.CHANNEL,
        channel_id="103",
    )
    parent_channel_item = serialize_outbox(parent_channel)
    assert parent_channel_item["delivery_target"] == "channel"
    assert parent_channel_item["channel_id"] == "103"
    assert deserialize_outbox(parent_channel_item) == parent_channel
    with pytest.raises(PersistenceFormatError, match="fields"):
        deserialize_outbox(
            {key: value for key, value in parent_channel_item.items() if key != "channel_id"}
        )
    with pytest.raises(ValueError, match="outside the debate thread"):
        replace(parent_channel, channel_id=parent_channel.thread_id)

    legacy_item = serialize_outbox(valid)
    legacy_item.pop("record_schema_version")
    assert deserialize_outbox(legacy_item) == valid
    with pytest.raises(PersistenceFormatError, match="fields"):
        deserialize_outbox({**legacy_item, "phase": DebatePhase.COMPLETED.value})
    with pytest.raises(PersistenceFormatError, match="fields"):
        deserialize_outbox({**legacy_item, "future_field": "unknown"})


def test_sent_outbox_requires_complete_delivery_result() -> None:
    source = snapshot()
    sent = OutboxOperation(
        operation_id="sent",
        debate_id=source.state.debate_id,
        attempt_id=source.state.attempt_id,
        bot_slot=DiscordBotSlot.MODERATOR,
        thread_id="102",
        content="message",
        content_hash=content_sha256("message"),
        nonce="A" * 22,
        chunk_sequence=0,
        status=OutboxStatus.SENT,
        created_at=NOW,
        delivery_attempt=1,
        message_id="104",
        sent_at=NOW + timedelta(seconds=1),
    )
    assert serialize_outbox(sent)["status"] == "sent"


def test_panel_retry_and_non_retry_attempt_rules() -> None:
    source = snapshot()
    with pytest.raises(ValueError, match="new result"):
        PanelOperation(
            "operation",
            PanelOperationKind.RETRY,
            source.state.debate_id,
            source.state.attempt_id,
            source.state.attempt_id,
            "guild",
            "channel",
            "requester",
            NOW,
        )
    with pytest.raises(ValueError, match="preserve"):
        PanelOperation(
            "operation",
            PanelOperationKind.CANCEL,
            source.state.debate_id,
            source.state.attempt_id,
            AttemptId.new(),
            "guild",
            "channel",
            "requester",
            NOW,
        )


def test_original_image_descriptor_and_publication_receipts_roundtrip() -> None:
    from shittim_chest.domain.attachments import DebateImage

    identity = "12345678-1234-5678-1234-abcdefabcdef"
    image = DebateImage(
        identity,
        "image/png",
        123,
        "a" * 64,
        10,
        20,
        f"debate-images/{identity}/original.png",
        f"debate-images/{identity}/vision.webp",
        "original-version",
        "vision-version",
    )
    source = replace(snapshot(), attachments=(image,), attachment_message_ids=((identity, "123"),))
    items = serialize_snapshot(source)
    assert deserialize_snapshot(items) == source
    meta = next(item for item in items if item["record_type"] == "debate_meta")
    assert "attachments" in meta and "pending_attachments" not in meta


def test_pending_discord_image_roundtrips_but_legacy_snapshot_defaults_empty() -> None:
    from shittim_chest.application.models import PendingDiscordImage

    identity = "12345678-1234-5678-1234-abcdefabcdef"
    source = replace(
        snapshot(),
        pending_attachments=(
            PendingDiscordImage(
                identity,
                "123",
                "image/png",
                123,
                "https://cdn.discordapp.com/attachments/101/123/private.png?hm=private",
            ),
        ),
    )
    assert deserialize_snapshot(serialize_snapshot(source)) == source
    assert deserialize_snapshot(serialize_snapshot(snapshot())).attachments == ()
