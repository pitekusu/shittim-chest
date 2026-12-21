"""Public-safe API contracts for Shittim Chest Records."""

from __future__ import annotations

from datetime import date
from typing import Annotated, Literal

from pydantic import (
    AwareDatetime,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    JsonValue,
    RootModel,
    model_validator,
)

RECORDS_API_SCHEMA_VERSION = 1

ParticipantSlot = Literal["participant-a", "participant-b", "participant-c"]
CostStatus = Literal["partial", "final", "unavailable"]
CostPeriod = Literal["today", "week", "month", "all"]
COST_CONTRACTS = ("subscription-credits-v1", "openai-breakdown-v1", "aws-breakdown-v1")
OpenAITokenType = Literal[
    "input",
    "output",
    "input_cached",
    "input_cache_write_30m",
    "input_cache_write_12h",
    "total",
    "other",
    "legacy",
]
AdminPromptAction = Literal["publish", "rollback"]
AdminHealthState = Literal["healthy", "warning", "critical", "unknown"]
MemorialStateName = Literal["locked", "unlocked", "queued", "generating", "ready", "failed"]
MemorialUploadContentType = Literal["image/jpeg", "image/png", "image/webp"]
AdminServiceName = Literal[
    "ecs",
    "ecr",
    "inspector",
    "s3",
    "dynamodb",
    "lambda",
    "cloudfront",
    "sqs",
    "apigateway",
    "eventbridge",
    "cloudformation",
    "sns",
    "ssm",
    "cost_governance",
    "signer",
    "external",
]

NonEmptyText = Annotated[str, Field(min_length=1, pattern=r"\S")]
RecordId = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{43}$")]
GALLERY_COLLECTION_CONTRACT = "gallery-collection-v1"
GALLERY_CARD_ID_PATTERN = r"^[A-Za-z0-9_-]{80}$"
GalleryCardId = Annotated[str, Field(pattern=GALLERY_CARD_ID_PATTERN)]
_ALL_PARTICIPANT_SLOTS = frozenset[ParticipantSlot](
    {"participant-a", "participant-b", "participant-c"}
)


def _complete_slot_json_schema(field_name: str) -> dict[str, JsonValue]:
    return {
        "allOf": [
            {
                "contains": {
                    "properties": {field_name: {"const": slot}},
                    "required": [field_name],
                    "type": "object",
                },
                "maxContains": 1,
                "minContains": 1,
            }
            for slot in sorted(_ALL_PARTICIPANT_SLOTS)
        ]
    }


def _require_complete_slots(slots: tuple[ParticipantSlot, ...], field_name: str) -> None:
    if frozenset(slots) != _ALL_PARTICIPANT_SLOTS:
        raise ValueError(f"{field_name} must contain every participant slot exactly once")


def _no_self_vote_json_schema() -> dict[str, JsonValue]:
    return {
        "allOf": [
            {
                "if": {
                    "properties": {"voter": {"const": slot}},
                    "required": ["voter"],
                },
                "then": {"properties": {"candidate": {"not": {"const": slot}}}},
            }
            for slot in sorted(_ALL_PARTICIPANT_SLOTS)
        ]
    }


def _admin_prompt_mode_json_schema() -> dict[str, JsonValue]:
    return {
        "allOf": [
            {
                "if": {
                    "properties": {"mode": {"const": "legacy"}},
                    "required": ["mode"],
                },
                "then": {
                    "properties": {
                        "activeRevision": {"type": "null"},
                        "createdAt": {"type": "null"},
                        "action": {"type": "null"},
                    }
                },
            },
            {
                "if": {
                    "properties": {"mode": {"const": "managed"}},
                    "required": ["mode"],
                },
                "then": {
                    "properties": {
                        "activeRevision": {"type": "string"},
                        "createdAt": {"type": "string"},
                        "action": {"type": "string"},
                    }
                },
            },
        ]
    }


def _to_camel(value: str) -> str:
    head, *tail = value.split("_")
    return head + "".join(part.capitalize() for part in tail)


class PublicModel(BaseModel):
    """Strict camel-case model used at the authenticated HTTP boundary."""

    model_config = ConfigDict(
        alias_generator=_to_camel,
        extra="forbid",
        frozen=True,
        populate_by_name=True,
    )


class ImageAvatarRef(PublicModel):
    kind: Literal["image"]
    url: NonEmptyText
    alt: NonEmptyText
    fallback_variant: Literal["cyan", "pink", "lavender"]


class PlaceholderAvatarRef(PublicModel):
    kind: Literal["placeholder"]
    url: None = None
    alt: NonEmptyText
    fallback_variant: Literal["cyan", "pink", "lavender"]


AvatarRef = ImageAvatarRef | PlaceholderAvatarRef


class RequesterSummary(PublicModel):
    display_name: NonEmptyText
    avatar: AvatarRef


class ParticipantSummary(PublicModel):
    slot: ParticipantSlot
    display_name: NonEmptyText
    avatar: AvatarRef


ParticipantCollection = Annotated[
    tuple[ParticipantSummary, ParticipantSummary, ParticipantSummary],
    Field(json_schema_extra=_complete_slot_json_schema("slot")),
]


class VoteCount(PublicModel):
    participant: ParticipantSlot
    count: Annotated[int, Field(ge=0, le=3)]


VoteCountCollection = Annotated[
    tuple[VoteCount, VoteCount, VoteCount],
    Field(json_schema_extra=_complete_slot_json_schema("participant")),
]


class RecordResultSummary(PublicModel):
    winner: ParticipantSlot
    vote_counts: VoteCountCollection
    tie_break_applied: bool

    @model_validator(mode="after")
    def require_consistent_vote_summary(self) -> RecordResultSummary:
        _require_complete_slots(
            tuple(item.participant for item in self.vote_counts),
            "vote_counts",
        )
        counts = {item.participant: item.count for item in self.vote_counts}
        if sum(counts.values()) != len(_ALL_PARTICIPANT_SLOTS):
            raise ValueError("vote_counts must account for the complete ballot")
        highest_count = max(counts.values())
        leaders = {slot for slot, count in counts.items() if count == highest_count}
        if self.winner not in leaders:
            raise ValueError("winner must be supported by the highest vote count")
        if self.tie_break_applied != (len(leaders) > 1):
            raise ValueError("tie_break_applied must match the vote count tie")
        return self


class RecordListItem(PublicModel):
    schema_version: Literal[1]
    record_id: RecordId
    completed_at: AwareDatetime
    question_preview: Annotated[str, Field(min_length=1, max_length=160, pattern=r"\S")]
    attachment_count: Annotated[int, Field(strict=True, ge=0, le=3)] = 0
    parent_record_id: RecordId | None = None
    parent_question_preview: Annotated[str, Field(min_length=1, max_length=160)] | None = None
    has_follow_ups: bool | None = None
    requester: RequesterSummary
    participants: ParticipantCollection
    result: RecordResultSummary

    @model_validator(mode="after")
    def require_complete_participants(self) -> RecordListItem:
        _require_complete_slots(tuple(item.slot for item in self.participants), "participants")
        return self


class RecordListResponse(PublicModel):
    schema_version: Literal[1]
    items: tuple[RecordListItem, ...]
    next_cursor: Annotated[str, Field(min_length=1, max_length=4096)] | None = None


class RecordFollowUpItem(PublicModel):
    record_id: RecordId
    question_preview: Annotated[str, Field(min_length=1, max_length=160)]
    completed_at: AwareDatetime


class RecordFollowUpsResponse(PublicModel):
    schema_version: Literal[1]
    items: Annotated[tuple[RecordFollowUpItem, ...], Field(max_length=12)]
    next_cursor: Annotated[str, Field(min_length=1, max_length=4096)] | None = None
    follow_up_available: bool


class RecordSearchRequest(PublicModel):
    search: Annotated[str, Field(max_length=1000, repr=False)] = ""
    requester: Annotated[str | None, Field(min_length=1, pattern=r"\S", repr=False)] = None
    winner: ParticipantSlot | None = None
    sort: Literal["newest", "oldest"] = "newest"
    limit: Annotated[int, Field(strict=True, ge=1, le=50)] = 12
    cursor: Annotated[str | None, Field(min_length=1, max_length=4096, repr=False)] = None


class RecordRequestersResponse(PublicModel):
    schema_version: Literal[1]
    items: tuple[RequesterSummary, ...]
    next_cursor: Annotated[str, Field(min_length=1, max_length=4096)] | None = None


class RecordSyncReference(PublicModel):
    record_id: RecordId
    revision: RecordId
    avatar_revision: RecordId


class RecordSyncIndexResponse(PublicModel):
    """Content-free inventory; clients download only missing or changed records."""

    schema_version: Literal[1]
    items: Annotated[tuple[RecordSyncReference, ...], Field(max_length=50)]
    next_cursor: Annotated[str, Field(min_length=1, max_length=4096)] | None = None


class InitialOpinionView(PublicModel):
    participant: ParticipantSlot
    summary: NonEmptyText
    proposal: NonEmptyText


InitialOpinionCollection = Annotated[
    tuple[InitialOpinionView, InitialOpinionView, InitialOpinionView],
    Field(json_schema_extra=_complete_slot_json_schema("participant")),
]


class FinalProposalView(PublicModel):
    participant: ParticipantSlot
    title: NonEmptyText
    proposal: NonEmptyText


FinalProposalCollection = Annotated[
    tuple[FinalProposalView, FinalProposalView, FinalProposalView],
    Field(json_schema_extra=_complete_slot_json_schema("participant")),
]


class VoteAssessmentView(PublicModel):
    candidate: ParticipantSlot
    entertainment: int = Field(ge=0, le=5)
    character: int = Field(ge=0, le=5)
    originality: int = Field(ge=0, le=5)
    responsiveness: int = Field(ge=0, le=5)
    interaction: int = Field(ge=0, le=5)
    reason: Annotated[str, Field(min_length=1, max_length=500, pattern=r"\S")]

    @property
    def total_score(self) -> int:
        return (
            self.entertainment * 5
            + self.character * 5
            + self.originality * 4
            + self.responsiveness * 4
            + self.interaction * 2
        )


class VotingSummary(PublicModel):
    rules_version: Literal["entertainment-v1"]
    decided_by: Literal["majority", "composite_score", "tie_lottery"]


class VoteView(PublicModel):
    model_config = ConfigDict(json_schema_extra=_no_self_vote_json_schema())

    voter: ParticipantSlot
    candidate: ParticipantSlot
    reason: Annotated[str, Field(min_length=1, max_length=500, pattern=r"\S")]
    assessments: tuple[VoteAssessmentView, VoteAssessmentView] | None = None

    @model_validator(mode="after")
    def reject_self_vote(self) -> VoteView:
        if self.voter == self.candidate:
            raise ValueError("a participant cannot vote for itself")
        if self.assessments is not None and {
            item.candidate for item in self.assessments
        } != _ALL_PARTICIPANT_SLOTS - {self.voter}:
            raise ValueError("assessment coverage must match the two other participants")
        return self


VoteCollection = Annotated[
    tuple[VoteView, VoteView, VoteView],
    Field(json_schema_extra=_complete_slot_json_schema("voter")),
]


class FinalDecisionView(PublicModel):
    winner: ParticipantSlot
    victory_message: (
        Annotated[
            str,
            Field(min_length=1, max_length=500, pattern=r"\S"),
        ]
        | None
    ) = None
    decision: NonEmptyText
    actions: tuple[NonEmptyText, ...]
    caveats: tuple[NonEmptyText, ...]


class AffectionParticipantView(PublicModel):
    model_config = ConfigDict(
        json_schema_extra={
            "allOf": [
                {
                    "if": {
                        "properties": {"reasonStatus": {"const": "available"}},
                        "required": ["reasonStatus"],
                    },
                    "then": {
                        "required": ["reason"],
                        "properties": {"reason": {"type": "string"}},
                    },
                    "else": {"properties": {"reason": {"type": "null"}}},
                },
                {
                    "if": {
                        "properties": {"questionScore": {"type": "null"}},
                        "required": ["questionScore"],
                    },
                    "then": {"properties": {"reasonStatus": {"not": {"const": "available"}}}},
                },
            ]
        }
    )

    participant: ParticipantSlot
    before: Annotated[int, Field(ge=0, le=1000)]
    question_score: Annotated[int, Field(ge=-100, le=100)] | None
    applied_delta: Annotated[int, Field(ge=-100, le=100)]
    after: Annotated[int, Field(ge=0, le=1000)]
    reason: Annotated[str, Field(min_length=1, max_length=500, pattern=r"\S")] | None = Field(
        default=None, repr=False
    )
    reason_status: Literal["available", "unavailable", "not_recorded"] = "not_recorded"

    @model_validator(mode="after")
    def require_consistent_change(self) -> AffectionParticipantView:
        if self.after - self.before != self.applied_delta:
            raise ValueError("applied_delta must match before and after")
        if self.question_score is None and self.applied_delta != 0:
            raise ValueError("an unavailable score cannot change affection")
        if (self.reason_status == "available") != (self.reason is not None):
            raise ValueError(
                "available reason status requires a reason and other statuses forbid it"
            )
        if self.question_score is None and self.reason_status == "available":
            raise ValueError("an unavailable score cannot expose a reason")
        return self


AffectionParticipantCollection = Annotated[
    tuple[AffectionParticipantView, AffectionParticipantView, AffectionParticipantView],
    Field(json_schema_extra=_complete_slot_json_schema("participant")),
]


class AffectionView(PublicModel):
    status: Literal["applied", "unavailable"]
    rubric_version: NonEmptyText
    participants: AffectionParticipantCollection

    @model_validator(mode="after")
    def require_complete_participants(self) -> AffectionView:
        _require_complete_slots(
            tuple(item.participant for item in self.participants),
            "participants",
        )
        if self.status == "applied" and any(
            item.question_score is None for item in self.participants
        ):
            raise ValueError("applied affection requires all question scores")
        if self.status == "unavailable" and any(
            item.question_score is not None for item in self.participants
        ):
            raise ValueError("unavailable affection cannot expose partial scores")
        return self


AttachmentId = Annotated[
    str, Field(pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
]


class DebateAttachmentImage(PublicModel):
    attachment_id: AttachmentId
    content_type: MemorialUploadContentType
    size_bytes: int = Field(ge=1, le=10 * 1024 * 1024)
    sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    width: int = Field(ge=1)
    height: int = Field(ge=1)

    @model_validator(mode="after")
    def bounded_pixels(self) -> DebateAttachmentImage:
        if self.width * self.height > 40_000_000:
            raise ValueError("image dimensions exceed the supported limit")
        return self


class RecordAttachmentImage(DebateAttachmentImage):
    url: str = Field(
        max_length=4096,
        pattern=r"^https://shittim-chest-production-records-media-[0-9]{12}\.s3\.ap-northeast-1\.amazonaws\.com/debate-images/",
    )
    thumbnail_url: str = Field(
        max_length=4096,
        pattern=r"^https://shittim-chest-production-records-media-[0-9]{12}\.s3\.ap-northeast-1\.amazonaws\.com/debate-images/",
    )
    url_expires_at: AwareDatetime


class WinnerIllustration(PublicModel):
    url: str = Field(
        max_length=4096,
        pattern=r"^https://shittim-chest-production-records-media-[0-9]{12}\.s3\.ap-northeast-1\.amazonaws\.com/winner-illustrations/[A-Za-z0-9_-]{43}\.webp\?",
    )
    url_expires_at: AwareDatetime
    width: Literal[1024, 1536]
    height: Literal[1024, 1536]
    size_bytes: int = Field(ge=1, le=20 * 1024 * 1024)
    sha256: str = Field(pattern=r"^[a-f0-9]{64}$")


class RecordDetailResponse(PublicModel):
    schema_version: Literal[2]
    record_id: RecordId
    completed_at: AwareDatetime
    question: NonEmptyText
    requester: RequesterSummary
    participants: ParticipantCollection
    initial_opinions: InitialOpinionCollection
    final_proposals: FinalProposalCollection
    votes: VoteCollection
    result: RecordResultSummary
    final_decision: FinalDecisionView
    affection: AffectionView | None
    attachments: Annotated[tuple[RecordAttachmentImage, ...], Field(max_length=3)] | None = None
    winner_illustration: WinnerIllustration | None = None
    voting: VotingSummary | None = None
    parent_record_id: RecordId | None = None
    parent_question_preview: Annotated[str, Field(min_length=1, max_length=160)] | None = None
    has_follow_ups: bool | None = None
    og_image_url: (
        Annotated[
            str,
            Field(pattern=r"^https://[a-z0-9.-]+/og/records/[A-Za-z0-9_-]{43}/[a-f0-9]{32}\.png$"),
        ]
        | None
    ) = None

    @model_validator(mode="after")
    def require_consistent_participants_and_winner(self) -> RecordDetailResponse:
        images = self.attachments or ()
        if len({image.attachment_id for image in images}) != len(images):
            raise ValueError("attachment IDs must be unique")
        _require_complete_slots(tuple(item.slot for item in self.participants), "participants")
        _require_complete_slots(
            tuple(item.participant for item in self.initial_opinions),
            "initial_opinions",
        )
        _require_complete_slots(
            tuple(item.participant for item in self.final_proposals),
            "final_proposals",
        )
        _require_complete_slots(tuple(item.voter for item in self.votes), "votes")
        if any((vote.assessments is not None) != (self.voting is not None) for vote in self.votes):
            raise ValueError("voting version and assessments must agree")
        ballot_counts = {slot: 0 for slot in _ALL_PARTICIPANT_SLOTS}
        for vote in self.votes:
            ballot_counts[vote.candidate] += 1
        summary_counts = {item.participant: item.count for item in self.result.vote_counts}
        if summary_counts != ballot_counts:
            raise ValueError("vote_counts must match the complete ballot")
        if self.result.winner != self.final_decision.winner:
            raise ValueError("result and final_decision must identify the same winner")
        if self.voting is not None:
            leaders = {
                slot
                for slot, count in ballot_counts.items()
                if count == max(ballot_counts.values())
            }
            decided_by = "majority"
            if len(leaders) > 1:
                scores = {slot: 0 for slot in _ALL_PARTICIPANT_SLOTS}
                for vote in self.votes:
                    for assessment in vote.assessments or ():
                        scores[assessment.candidate] += assessment.total_score
                highest = max(scores[slot] for slot in leaders)
                leaders = {slot for slot in leaders if scores[slot] == highest}
                decided_by = "composite_score" if len(leaders) == 1 else "tie_lottery"
            if self.result.winner not in leaders or self.voting.decided_by != decided_by:
                raise ValueError("composite winner and decision method must match assessments")
        return self


class SessionUser(PublicModel):
    display_name: NonEmptyText
    avatar: AvatarRef


class DiscordNames(PublicModel):
    """The three names from one login, never a shared requester profile."""

    username: NonEmptyText = Field(max_length=80, repr=False)
    global_name: NonEmptyText | None = Field(max_length=80, repr=False)
    guild_nickname: NonEmptyText | None = Field(max_length=80, repr=False)


class DiscordProfile(PublicModel):
    guild_verified_at: AwareDatetime
    names: DiscordNames | None


class AuthenticatedSession(PublicModel):
    schema_version: Literal[1]
    authenticated: Literal[True]
    user: SessionUser
    csrf_token: NonEmptyText
    is_admin: bool = False
    discord_profile: DiscordProfile | None = Field(default=None, repr=False)


class AnonymousSession(PublicModel):
    schema_version: Literal[1]
    authenticated: Literal[False]
    user: None = None
    csrf_token: None = None
    is_admin: Literal[False] = False


SessionState = AuthenticatedSession | AnonymousSession


class SessionResponse(RootModel[SessionState]):
    """Authenticated or anonymous session state with no ambiguous combinations."""


class RankingEntry(PublicModel):
    rank: Annotated[int, Field(ge=1)]
    display_name: NonEmptyText
    avatar: AvatarRef
    count: Annotated[int, Field(ge=0)]


class RankingsResponse(PublicModel):
    schema_version: Literal[1]
    wins: tuple[RankingEntry, ...]
    requests: tuple[RankingEntry, ...]
    generated_at: AwareDatetime


class AffectionRankingEntry(PublicModel):
    rank: Annotated[int, Field(ge=1)]
    display_name: NonEmptyText
    avatar: AvatarRef
    score: Annotated[int, Field(ge=0, le=1000)]
    reset_count: Annotated[int, Field(ge=0)] = 0


class ParticipantAffectionRanking(PublicModel):
    participant: ParticipantSlot
    display_name: NonEmptyText
    entries: tuple[AffectionRankingEntry, ...]


AffectionRankingCollection = Annotated[
    tuple[
        ParticipantAffectionRanking,
        ParticipantAffectionRanking,
        ParticipantAffectionRanking,
    ],
    Field(json_schema_extra=_complete_slot_json_schema("participant")),
]


class AffectionRankingsResponse(PublicModel):
    schema_version: Literal[1]
    generated_at: AwareDatetime
    default_score: Literal[500]
    max_score: Literal[1000]
    rankings: AffectionRankingCollection
    next_cursor: Annotated[str, Field(min_length=1, max_length=4096)] | None

    @model_validator(mode="after")
    def require_complete_rankings(self) -> AffectionRankingsResponse:
        _require_complete_slots(
            tuple(item.participant for item in self.rankings),
            "rankings",
        )
        return self


class RequesterAffectionParticipant(PublicModel):
    participant: ParticipantSlot
    display_name: NonEmptyText
    score: Annotated[int, Field(ge=0, le=1000)]
    reset_count: Annotated[int, Field(ge=0)]


RequesterAffectionParticipantCollection = Annotated[
    tuple[
        RequesterAffectionParticipant,
        RequesterAffectionParticipant,
        RequesterAffectionParticipant,
    ],
    Field(
        json_schema_extra={
            "allOf": [
                {
                    "minItems": 3,
                    "maxItems": 3,
                    "prefixItems": [
                        {"type": "object", "properties": {"participant": {"const": slot}}}
                        for slot in sorted(_ALL_PARTICIPANT_SLOTS)
                    ],
                }
            ]
        }
    ),
]


class RequesterAffectionRanking(PublicModel):
    display_name: NonEmptyText
    avatar: AvatarRef
    participants: RequesterAffectionParticipantCollection

    @model_validator(mode="after")
    def require_ordered_participants(self) -> RequesterAffectionRanking:
        if tuple(item.participant for item in self.participants) != tuple(
            sorted(_ALL_PARTICIPANT_SLOTS)
        ):
            raise ValueError("participants must contain every slot in participant order")
        return self


class RequesterAffectionRankingsResponse(PublicModel):
    schema_version: Literal[1]
    generated_at: AwareDatetime
    default_score: Literal[500]
    max_score: Literal[1000]
    requesters: Annotated[tuple[RequesterAffectionRanking, ...], Field(max_length=50)]
    next_cursor: Annotated[str, Field(min_length=1, max_length=4096)] | None


MemorialSha256 = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]
MemorialCycle = Annotated[int, Field(ge=1, le=1_000_000_000)]


def _require_exact_schema_version(value: object) -> object:
    if type(value) is not int or value != 1:
        raise ValueError("schemaVersion must be the integer 1")
    return value


MemorialSchemaVersion = Annotated[Literal[1], BeforeValidator(_require_exact_schema_version)]


class MemorialMemorySummary(PublicModel):
    cycle: MemorialCycle
    participant: ParticipantSlot
    unlocked_at: AwareDatetime
    generated_at: AwareDatetime

    @model_validator(mode="after")
    def require_generation_after_unlock(self) -> MemorialMemorySummary:
        if self.generated_at < self.unlocked_at:
            raise ValueError("memorial generation cannot precede its unlock")
        return self


class MemorialStateResponse(PublicModel):
    schema_version: Literal[1]
    state: MemorialStateName
    cycle: MemorialCycle
    reset_count: Annotated[int, Field(ge=0, le=999_999_999)]
    unlocked_participant: ParticipantSlot | None
    unlocked_at: AwareDatetime | None
    upload_ready: bool
    latest_ready_cycle: MemorialCycle | None
    memories: tuple[MemorialMemorySummary, ...]

    @model_validator(mode="after")
    def require_consistent_state(self) -> MemorialStateResponse:
        if self.cycle != self.reset_count + 1:
            raise ValueError("memorial cycle must follow the reset count")
        has_unlock = self.unlocked_participant is not None and self.unlocked_at is not None
        if (self.unlocked_participant is None) != (self.unlocked_at is None):
            raise ValueError("memorial unlock metadata must be complete")
        if self.state == "locked" and has_unlock:
            raise ValueError("a locked memorial cannot contain unlock metadata")
        if self.state != "locked" and not has_unlock:
            raise ValueError("an unlocked memorial requires unlock metadata")
        if self.upload_ready and self.state != "unlocked":
            raise ValueError("only an unlocked memorial can accept its reserved upload")
        if self.latest_ready_cycle is not None and self.latest_ready_cycle > self.cycle:
            raise ValueError("latest ready cycle cannot be in the future")
        if self.state == "ready" and self.latest_ready_cycle != self.cycle:
            raise ValueError("a ready memorial must expose its current cycle")
        cycles = tuple(memory.cycle for memory in self.memories)
        if cycles != tuple(sorted(set(cycles))) or any(cycle > self.cycle for cycle in cycles):
            raise ValueError("memories must contain unique ascending cycles")
        expected_latest = cycles[-1] if cycles else None
        if self.latest_ready_cycle != expected_latest:
            raise ValueError("latest ready cycle must match memories")
        if self.state == "ready":
            current = self.memories[-1]
            if (
                current.participant != self.unlocked_participant
                or current.unlocked_at != self.unlocked_at
            ):
                raise ValueError("ready memorial summary must match its unlock")
        return self


class MemorialUploadRequest(PublicModel):
    schema_version: MemorialSchemaVersion
    expected_cycle: MemorialCycle
    content_type: MemorialUploadContentType
    size_bytes: Annotated[int, Field(ge=1, le=10 * 1024 * 1024)]
    sha256: MemorialSha256


class MemorialUploadFields(PublicModel):
    key: Annotated[str, Field(min_length=1, max_length=1024, pattern=r"^[^\x00-\x1f\x7f]+$")]
    content_type: MemorialUploadContentType = Field(alias="Content-Type")
    checksum_sha256: Annotated[
        str,
        Field(pattern=r"^[A-Za-z0-9+/]{43}=$"),
    ] = Field(alias="x-amz-checksum-sha256")
    algorithm: Literal["AWS4-HMAC-SHA256"] = Field(alias="x-amz-algorithm")
    credential: Annotated[str, Field(min_length=1, max_length=1024)] = Field(
        alias="x-amz-credential"
    )
    signing_date: Annotated[str, Field(pattern=r"^[0-9]{8}T[0-9]{6}Z$")] = Field(alias="x-amz-date")
    security_token: Annotated[str, Field(min_length=1, max_length=4096)] | None = Field(
        default=None,
        alias="x-amz-security-token",
    )
    policy: Annotated[str, Field(min_length=1, max_length=16384, pattern=r"^[A-Za-z0-9+/]+=*$")]
    signature: Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")] = Field(alias="x-amz-signature")


class MemorialUploadResponse(PublicModel):
    schema_version: Literal[1]
    cycle: MemorialCycle
    method: Literal["POST"]
    upload_url: Annotated[str, Field(min_length=1, max_length=4096, pattern=r"^https://")]
    expires_at: AwareDatetime
    fields: MemorialUploadFields


class MemorialGenerateRequest(PublicModel):
    schema_version: MemorialSchemaVersion
    expected_cycle: MemorialCycle
    confirmation: Literal["GENERATE MEMORIAL"]


class MemorialResetRequest(PublicModel):
    schema_version: MemorialSchemaVersion
    expected_cycle: MemorialCycle
    confirmation: Literal["RESET AFFECTION"]


class MemorialImage(PublicModel):
    url: Annotated[str, Field(min_length=1, max_length=4096, pattern=r"^https://")]
    width: Literal[1920]
    height: Literal[1080]
    alt: NonEmptyText


class MemorialMemoryResponse(PublicModel):
    schema_version: Literal[1]
    cycle: MemorialCycle
    participant: ParticipantSlot
    unlocked_at: AwareDatetime
    generated_at: AwareDatetime
    image: MemorialImage
    narrative: Annotated[str, Field(min_length=1, max_length=2000, pattern=r"\S")]

    @model_validator(mode="after")
    def require_generation_after_unlock(self) -> MemorialMemoryResponse:
        if self.generated_at < self.unlocked_at:
            raise ValueError("memorial generation cannot precede its unlock")
        return self


CanonicalJpyAmount = Annotated[str, Field(pattern=r"^[0-9]+\.[0-9]{6}$")]


class CostBreakdown(PublicModel):
    fargate: CanonicalJpyAmount
    lambda_: Annotated[CanonicalJpyAmount, Field(alias="lambda")]
    openai: CanonicalJpyAmount
    other_aws: CanonicalJpyAmount


class CostBreakdownWithAws(CostBreakdown):
    dynamodb: CanonicalJpyAmount
    s3: CanonicalJpyAmount


class CostConversion(PublicModel):
    source: Literal["frankfurter-v2"]
    method: Literal["daily-reference-rate"]
    base_currency: Literal["USD"]
    updated_at: AwareDatetime | None


class NextOpenAISubscriptionCredit(PublicModel):
    date: date
    amount_usd: Annotated[str, Field(pattern=r"^[0-9]+\.[0-9]{2}$")]


class OpenAICostLine(PublicModel):
    model: Annotated[str, Field(pattern=r"^[a-z0-9][a-z0-9._-]{0,79}$")]
    token_type: OpenAITokenType
    amount: CanonicalJpyAmount


class CostsResponse(PublicModel):
    schema_version: Literal[1]
    period: CostPeriod
    time_zone: Literal["Asia/Tokyo"]
    start_date: date
    end_date: date
    currency: Literal["JPY"]
    total: CanonicalJpyAmount
    breakdown: CostBreakdownWithAws | CostBreakdown
    conversion: CostConversion
    updated_at: AwareDatetime | None
    status: CostStatus
    openai_subscription_credit: CanonicalJpyAmount | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    openai_next_subscription_credit: NextOpenAISubscriptionCredit | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    openai_breakdown: tuple[OpenAICostLine, ...] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )


PromptRevisionId = Annotated[
    str,
    Field(pattern=r"^r[0-9a-hjkmnp-tv-z]{26}$"),
]
PromptText = Annotated[str, Field(min_length=1, max_length=3500, pattern=r"\S")]
PromptChecksum = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]


class AdminPromptValues(PublicModel):
    system: PromptText
    moderator: PromptText
    participant_a: PromptText
    participant_b: PromptText
    participant_c: PromptText


class AdminPromptsResponse(PublicModel):
    model_config = ConfigDict(json_schema_extra=_admin_prompt_mode_json_schema())

    schema_version: Literal[1]
    mode: Literal["legacy", "managed"]
    active_revision: PromptRevisionId | None
    created_at: AwareDatetime | None
    action: AdminPromptAction | None
    prompts: AdminPromptValues

    @model_validator(mode="after")
    def require_consistent_mode(self) -> AdminPromptsResponse:
        metadata = (self.active_revision, self.created_at, self.action)
        if (self.mode == "managed" and any(value is None for value in metadata)) or (
            self.mode == "legacy" and any(value is not None for value in metadata)
        ):
            raise ValueError("managed prompt metadata must be complete")
        return self


class AdminPromptApplyRequest(PublicModel):
    schema_version: Literal[1]
    base_revision: PromptRevisionId | None
    prompts: AdminPromptValues
    system_confirmation: Annotated[str, Field(max_length=64)] | None


class AdminPromptRollbackRequest(PublicModel):
    schema_version: Literal[1]
    base_revision: PromptRevisionId
    source_revision: PromptRevisionId
    system_confirmation: Annotated[str, Field(max_length=64)] | None


class AdminPromptApplyResponse(PublicModel):
    schema_version: Literal[1]
    revision: PromptRevisionId
    state: Literal["saved"]


class AdminPromptRevisionSummary(PublicModel):
    revision: PromptRevisionId
    created_at: AwareDatetime
    action: AdminPromptAction
    base_revision: PromptRevisionId | None
    source_revision: PromptRevisionId | None
    checksum: PromptChecksum


class AdminPromptRevisionsResponse(PublicModel):
    schema_version: Literal[1]
    items: tuple[AdminPromptRevisionSummary, ...]
    next_cursor: PromptRevisionId | None


class AdminPromptRevisionResponse(PublicModel):
    schema_version: Literal[1]
    revision: PromptRevisionId
    created_at: AwareDatetime
    action: AdminPromptAction
    base_revision: PromptRevisionId | None
    source_revision: PromptRevisionId | None
    checksum: PromptChecksum
    prompts: AdminPromptValues


class AdminStatusMetric(PublicModel):
    name: Annotated[str, Field(min_length=1, max_length=64, pattern=r"^[a-z][a-z0-9_]*$")]
    value: str | int | bool | None


AdminImageTag = Annotated[str, Field(min_length=1, max_length=300, pattern=r"\S")]
AdminPackageText = Annotated[str, Field(min_length=1, max_length=256, pattern=r"\S")]


class AdminEcsDetails(PublicModel):
    kind: Literal["ecs"]
    next_task_image_tags: Annotated[
        tuple[AdminImageTag, ...],
        Field(min_length=1, max_length=100),
    ]


class AdminEcrImage(PublicModel):
    tags: Annotated[tuple[AdminImageTag, ...], Field(min_length=1, max_length=100)]
    media_type: Literal["OCI_IMAGE", "OCI_INDEX", "DOCKER_V2", "DOCKER_LIST", "OTHER"]
    size_bytes: Annotated[int, Field(ge=0)] | None
    pushed_at: AwareDatetime | None
    last_pulled_at: AwareDatetime | None


class AdminEcrDetails(PublicModel):
    kind: Literal["ecr"]
    images: tuple[AdminEcrImage, ...]


class AdminInspectorSeverityCounts(PublicModel):
    total: Annotated[int, Field(ge=0)]
    critical: Annotated[int, Field(ge=0)]
    high: Annotated[int, Field(ge=0)]
    medium: Annotated[int, Field(ge=0)]
    low: Annotated[int, Field(ge=0)]
    untriaged: Annotated[int, Field(ge=0)]


class AdminInspectorAffectedPackage(PublicModel):
    name: AdminPackageText
    installed_version: AdminPackageText
    fixed_version: AdminPackageText | None
    package_manager: AdminPackageText | None


class AdminInspectorFinding(PublicModel):
    vulnerability_id: Annotated[
        str,
        Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]*$"),
    ]
    severity: Literal["critical", "high"]
    summary_ja: Annotated[str, Field(min_length=100, max_length=300, pattern=r"\S")] | None
    affected_packages: Annotated[
        tuple[AdminInspectorAffectedPackage, ...],
        Field(min_length=1, max_length=100),
    ]
    fix_available: Literal["YES", "NO", "PARTIAL"] | None


class AdminInspectorImage(PublicModel):
    tags: Annotated[tuple[AdminImageTag, ...], Field(min_length=1, max_length=100)]
    scan_status: Literal["ACTIVE", "INACTIVE", "UNKNOWN"]
    last_scanned_at: AwareDatetime | None
    counts: AdminInspectorSeverityCounts
    findings: tuple[AdminInspectorFinding, ...]


class AdminInspectorDetails(PublicModel):
    kind: Literal["inspector"]
    images: tuple[AdminInspectorImage, ...]


AdminStatusDetails = AdminEcsDetails | AdminEcrDetails | AdminInspectorDetails


class AdminStatusSection(PublicModel):
    service: AdminServiceName
    state: AdminHealthState
    summary: Annotated[str, Field(min_length=1, max_length=160, pattern=r"\S")]
    metrics: tuple[AdminStatusMetric, ...]
    details: AdminStatusDetails | None = None


AdminAlarmCode = Literal[
    "bot-not-ready",
    "heartbeat-stale",
    "ingress-runtime-mismatch",
    "idle-still-running",
    "reconciler-failure",
    "status-publish-failure",
    "outbox-backlog",
    "dynamo-db-throttle",
]


class AdminActiveAlarm(PublicModel):
    code: AdminAlarmCode
    severity: Literal["critical", "warning"]
    service: AdminServiceName


class AdminStatusOverall(PublicModel):
    state: AdminHealthState
    critical_alarms: Annotated[int, Field(ge=0)]
    warning_alarms: Annotated[int, Field(ge=0)]
    partial: bool
    active_alarms: tuple[AdminActiveAlarm, ...] = ()


class AdminStatusResponse(PublicModel):
    schema_version: Literal[1]
    generated_at: AwareDatetime
    expires_at: AwareDatetime
    stale: bool
    overall: AdminStatusOverall
    sections: tuple[AdminStatusSection, ...]


class ErrorBody(PublicModel):
    code: NonEmptyText
    message: NonEmptyText
    request_id: NonEmptyText


class ErrorResponse(PublicModel):
    error: ErrorBody


DebateRequestId = Annotated[
    str, Field(pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
]
DebateRequestStatus = Literal[
    "accepted", "queued", "starting", "running", "publishing", "published", "failed", "cancelled"
]
DEBATE_CONTRACT_HEADER = "X-Records-Contract"
DEBATE_FOLLOW_UP_IMAGES_CONTRACT = "debate-follow-up-images-v1"


class DebateStartRequest(PublicModel):
    model_config = ConfigDict(hide_input_in_errors=True)

    request_id: DebateRequestId
    question: Annotated[str, Field(min_length=1, max_length=1000, pattern=r"\S", repr=False)]
    attachment_ids: list[AttachmentId] = Field(default_factory=list, max_length=3)
    parent_record_id: RecordId | None = None

    @model_validator(mode="after")
    def unique_attachments(self) -> DebateStartRequest:
        if len(set(self.attachment_ids)) != len(self.attachment_ids):
            raise ValueError("attachment IDs must be unique")
        return self


class DebateControlRequest(PublicModel):
    model_config = ConfigDict(hide_input_in_errors=True)

    operation_id: DebateRequestId
    attempt_token: str = Field(pattern=r"^[a-f0-9]{64}$", repr=False)


class DebateAttachmentUploadRequest(PublicModel):
    request_id: DebateRequestId
    attachment_id: DebateRequestId
    content_type: MemorialUploadContentType
    size_bytes: int = Field(ge=1, le=10 * 1024 * 1024)
    sha256: str = Field(pattern=r"^[a-f0-9]{64}$")


class DebateAttachmentUploadResponse(PublicModel):
    schema_version: Literal[1]
    attachment_id: AttachmentId
    method: Literal["POST"]
    upload_url: str = Field(pattern=r"^https://")
    fields: dict[str, str]
    expires_at: AwareDatetime


class DebateAttachmentStatusResponse(PublicModel):
    schema_version: Literal[1]
    attachment_id: AttachmentId
    request_id: DebateRequestId
    status: Literal["reserved", "promoting", "ready", "consumed", "expired"]
    image: DebateAttachmentImage | None


class DebateRequestResponse(PublicModel):
    model_config = ConfigDict(
        hide_input_in_errors=True,
        json_schema_extra={
            "allOf": [
                {
                    "if": {
                        "properties": {"status": {"const": "published"}},
                        "required": ["status"],
                    },
                    "then": {
                        "properties": {"recordId": {"type": "string"}},
                        "required": ["recordId"],
                    },
                    "else": {"properties": {"recordId": {"type": "null"}}},
                }
            ],
        },
    )

    request_id: DebateRequestId
    attachment_ids: list[AttachmentId] = Field(default_factory=list, max_length=3)
    question: Annotated[str, Field(min_length=1, max_length=1000, pattern=r"\S", repr=False)]
    status: DebateRequestStatus
    phase: str | None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    parent_record_id: RecordId | None = Field(default=None, exclude_if=lambda value: value is None)
    record_id: RecordId | None
    error_code: Literal["DEBATE_REJECTED", "DEBATE_FAILED", "DEBATE_CANCELLED"] | None
    attempt_token: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$", repr=False)
    can_cancel: bool = False
    can_retry: bool = False

    @model_validator(mode="after")
    def published_record_only(self) -> DebateRequestResponse:
        if (self.status == "published") != (self.record_id is not None):
            raise ValueError("record is available only after publication")
        if self.updated_at < self.created_at:
            raise ValueError("request update precedes creation")
        return self


class DebateRequestsResponse(PublicModel):
    items: list[DebateRequestResponse]
    next_cursor: str | None


class DebateControlResponse(PublicModel):
    operation_id: DebateRequestId
    action: Literal["cancel", "retry"]
    status: Literal["accepted", "completed", "failed"]
    error_code: Literal["DEBATE_CONTROL_FAILED"] | None
    request: DebateRequestResponse


MOMOTALK_ROOM_CONTRACTS = ("momotalk-selfie-v2", "momotalk-selfie-v3", "momotalk-room-v4")


class MomotalkWeek(PublicModel):
    week_id: date
    period_start: AwareDatetime
    period_end: AwareDatetime
    publish_at: AwareDatetime


class MomotalkWeeksResponse(PublicModel):
    schema_version: Literal[1] = 1
    weeks: list[MomotalkWeek]
    next_cursor: str | None = None


class MomotalkRoomSummary(PublicModel):
    room_id: RecordId
    requester: RequesterSummary
    question_count: int = Field(ge=0)
    state: Literal["preparing", "ready", "failed"]


class MomotalkRoomsResponse(PublicModel):
    schema_version: Literal[1] = 1
    week: MomotalkWeek
    rooms: list[MomotalkRoomSummary]
    next_cursor: str | None = None


class MomotalkMessage(PublicModel):
    id: int = Field(ge=1, le=15)
    participant: ParticipantSlot
    # Grapheme validation is performed by the generation boundary, not JSON Schema's
    # code-point maxLength (which would incorrectly reject combined emoji).
    text: NonEmptyText


class MomotalkImageSubject(PublicModel):
    participant: ParticipantSlot
    mood: Literal["happy", "unhappy"]


class MomotalkImageV3Subject(PublicModel):
    participant: ParticipantSlot
    mood: Literal["happy", "neutral", "unhappy"]


_MOMOTALK_SUBJECTS_SCHEMA: dict[str, JsonValue] = {
    "allOf": [
        {
            "contains": {
                "properties": {"participant": {"const": slot}},
                "required": ["participant"],
                "type": "object",
            },
            "maxContains": 1,
            "minContains": 0,
        }
        for slot in sorted(_ALL_PARTICIPANT_SLOTS)
    ]
}


class _MomotalkImageMedia(PublicModel):
    state: Literal["pending", "ready", "failed"]
    url: str | None = None
    thumbnail_url: str | None = None
    download_url: str | None = None

    def _validate_subjects(
        self,
        participant: ParticipantSlot,
        mood: str,
        subjects: list[MomotalkImageSubject] | list[MomotalkImageV3Subject],
    ) -> None:
        if len({subject.participant for subject in subjects}) != len(subjects):
            raise ValueError("selfie subjects must contain each participant at most once")
        lead = subjects[0]
        if (lead.participant, lead.mood) != (participant, mood):
            raise ValueError("selfie lead must match its first subject")


class MomotalkImage(_MomotalkImageMedia):
    participant: ParticipantSlot
    mood: Literal["happy", "unhappy"]
    subjects: (
        Annotated[
            list[MomotalkImageSubject],
            Field(min_length=1, max_length=3, json_schema_extra=_MOMOTALK_SUBJECTS_SCHEMA),
        ]
        | None
    ) = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def valid_subjects(self) -> MomotalkImage:
        if self.subjects is not None:
            self._validate_subjects(self.participant, self.mood, self.subjects)
        return self


class MomotalkImageV3(_MomotalkImageMedia):
    participant: ParticipantSlot
    mood: Literal["happy", "neutral", "unhappy"]
    subjects: list[MomotalkImageV3Subject] = Field(
        min_length=1, max_length=3, json_schema_extra=_MOMOTALK_SUBJECTS_SCHEMA
    )
    animated: bool

    @model_validator(mode="after")
    def valid_subjects(self) -> MomotalkImageV3:
        self._validate_subjects(self.participant, self.mood, self.subjects)
        return self


class _MomotalkConversation(PublicModel):
    schema_version: Literal[1] = 1
    week: MomotalkWeek
    room: MomotalkRoomSummary
    participants: ParticipantCollection
    messages: list[MomotalkMessage] = Field(max_length=15)


class MomotalkRoomResponse(_MomotalkConversation):
    # Existing rooms may contain one single-person photo for each mood.
    images: list[MomotalkImage] = Field(max_length=2)


class MomotalkRoomV3Response(_MomotalkConversation):
    images: list[MomotalkImageV3] = Field(max_length=2)


class MomotalkRoomV4Response(MomotalkRoomV3Response):
    affection_leader: ParticipantSlot | None


class GalleryCollector(PublicModel):
    id: RecordId
    display_name: NonEmptyText
    avatar: AvatarRef | None = None


class GalleryCard(PublicModel):
    card_id: GalleryCardId
    posted_at: AwareDatetime
    performer: ParticipantSlot
    student_name: Annotated[str, Field(min_length=1, max_length=60)]
    school_name: Annotated[str, Field(min_length=1, max_length=40)]
    rarity: Annotated[int, Field(ge=0, le=4, strict=True)] | None
    collector: GalleryCollector | None
    is_mine: bool
    thumbnail_ready: bool


class GalleryCollectionCard(GalleryCard):
    student_id: RecordId


class GalleryListResponse(PublicModel):
    schema_version: Literal[1]
    items: list[GalleryCard] = Field(max_length=100)
    next_cursor: Annotated[str, Field(min_length=1, max_length=256)] | None


class GalleryCollectionListResponse(PublicModel):
    schema_version: Literal[1]
    contract: Literal["gallery-collection-v1"]
    items: list[GalleryCollectionCard] = Field(max_length=100)
    next_cursor: Annotated[str, Field(min_length=1, max_length=256)] | None


class GalleryRosterEntry(PublicModel):
    student_id: RecordId
    student_name: Annotated[str, Field(min_length=1, max_length=60)] | None
    school_name: Annotated[str, Field(min_length=1, max_length=40)] | None
    rarity: Annotated[int, Field(ge=0, le=4, strict=True)]


class GalleryRosterResponse(PublicModel):
    schema_version: Literal[1]
    items: list[GalleryRosterEntry] = Field(min_length=1, max_length=2000)


class GalleryDetailResponse(PublicModel):
    schema_version: Literal[1]
    card: GalleryCard
    width: Annotated[int, Field(gt=0)]
    height: Annotated[int, Field(gt=0)]


class GalleryImage(PublicModel):
    url: Annotated[str, Field(min_length=1, max_length=4096, pattern=r"^https://")]
    expires_at: AwareDatetime


class GalleryThumbnail(GalleryImage):
    card_id: GalleryCardId


class GalleryThumbnailsResponse(PublicModel):
    schema_version: Literal[1]
    items: list[GalleryThumbnail] = Field(max_length=24)


class GalleryOriginalResponse(GalleryImage):
    schema_version: Literal[1]


class GallerySchoolLogosResponse(PublicModel):
    schema_version: Literal[1]
    logos: Annotated[
        dict[
            Annotated[str, Field(min_length=1, max_length=40)],
            Annotated[
                str,
                Field(max_length=16_384, pattern=r"^data:image/webp;base64,[A-Za-z0-9+/]+={0,2}$"),
            ],
        ],
        Field(max_length=64),
    ]


PUBLIC_RESPONSE_MODELS: tuple[type[BaseModel], ...] = (
    DebateControlResponse,
    DebateAttachmentUploadResponse,
    DebateAttachmentStatusResponse,
    DebateRequestResponse,
    DebateRequestsResponse,
    RecordListResponse,
    RecordRequestersResponse,
    RecordSyncIndexResponse,
    RecordDetailResponse,
    RecordFollowUpsResponse,
    RankingsResponse,
    AffectionRankingsResponse,
    RequesterAffectionRankingsResponse,
    CostsResponse,
    MemorialStateResponse,
    MemorialUploadResponse,
    MemorialMemoryResponse,
    MomotalkWeeksResponse,
    MomotalkRoomsResponse,
    MomotalkRoomResponse,
    MomotalkRoomV3Response,
    MomotalkRoomV4Response,
    SessionResponse,
    AdminPromptsResponse,
    AdminPromptApplyResponse,
    AdminPromptRevisionsResponse,
    AdminPromptRevisionResponse,
    AdminStatusResponse,
    ErrorResponse,
    GalleryListResponse,
    GalleryCollectionListResponse,
    GalleryRosterResponse,
    GalleryDetailResponse,
    GalleryThumbnailsResponse,
    GalleryOriginalResponse,
    GallerySchoolLogosResponse,
)

PUBLIC_REQUEST_MODELS: tuple[type[BaseModel], ...] = (
    DebateControlRequest,
    DebateAttachmentUploadRequest,
    RecordSearchRequest,
    DebateStartRequest,
    MemorialUploadRequest,
    MemorialGenerateRequest,
    MemorialResetRequest,
    AdminPromptApplyRequest,
    AdminPromptRollbackRequest,
)
