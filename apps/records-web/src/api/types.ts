export type ParticipantSlot = "participant-a" | "participant-b" | "participant-c";
export type SortOrder = "newest" | "oldest";
export type DebateRequestStatus =
  | "accepted"
  | "queued"
  | "starting"
  | "running"
  | "publishing"
  | "published"
  | "failed"
  | "cancelled";

export interface DebateStartRequest {
  readonly requestId: string;
  readonly question: string;
  readonly attachmentIds?: readonly string[];
}

export interface DebateRequestResponse {
  readonly requestId: string;
  readonly question: string;
  readonly status: DebateRequestStatus;
  readonly phase: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly recordId: string | null;
  readonly errorCode: "DEBATE_REJECTED" | "DEBATE_FAILED" | "DEBATE_CANCELLED" | null;
}

export interface DebateRequestsResponse {
  readonly items: readonly DebateRequestResponse[];
  readonly nextCursor: string | null;
}
export type AdminPromptKey =
  | "system"
  | "moderator"
  | "participantA"
  | "participantB"
  | "participantC";

export interface AvatarRef {
  readonly kind: "image" | "placeholder";
  readonly url?: string | null;
  readonly alt: string;
  readonly fallbackVariant: "cyan" | "pink" | "lavender";
}

export interface ParticipantSummary {
  readonly slot: ParticipantSlot;
  readonly displayName: string;
  readonly avatar: AvatarRef;
}

export interface RequesterSummary {
  readonly displayName: string;
  readonly avatar: AvatarRef;
}

export interface VoteCount {
  readonly participant: ParticipantSlot;
  readonly count: number;
}

export interface ResultSummary {
  readonly winner: ParticipantSlot;
  readonly voteCounts: readonly VoteCount[];
  readonly tieBreakApplied: boolean;
}

export interface RecordListItem {
  readonly schemaVersion: 1;
  readonly recordId: string;
  readonly completedAt: string;
  readonly questionPreview: string;
  readonly attachmentCount?: number;
  readonly parentRecordId?: string | null;
  readonly parentQuestionPreview?: string | null;
  readonly hasFollowUps?: boolean | null;
  readonly requester: RequesterSummary;
  readonly participants: readonly ParticipantSummary[];
  readonly result: ResultSummary;
}

export interface RecordListResponse {
  readonly schemaVersion: 1;
  readonly items: readonly RecordListItem[];
  readonly nextCursor: string | null;
}

export interface RecordSearchFilters extends RecordListFilters {
  readonly search: string;
  readonly requester?: string;
}

export interface RecordRequestersResponse {
  readonly schemaVersion: 1;
  readonly items: readonly RequesterSummary[];
  readonly nextCursor: string | null;
}

export interface RecordSyncReference {
  readonly recordId: string;
  readonly revision: string;
  readonly avatarRevision: string;
}

export interface RecordSyncIndexResponse {
  readonly schemaVersion: 1;
  readonly items: readonly RecordSyncReference[];
  readonly nextCursor: string | null;
}

export interface RankingEntry {
  readonly rank: number;
  readonly displayName: string;
  readonly avatar: AvatarRef;
  readonly count: number;
}

export interface RankingsResponse {
  readonly schemaVersion: 1;
  readonly wins: readonly RankingEntry[];
  readonly requests: readonly RankingEntry[];
  readonly generatedAt: string;
}

export interface AffectionRankingEntry {
  readonly rank: number;
  readonly displayName: string;
  readonly avatar: AvatarRef;
  readonly score: number;
  readonly resetCount?: number;
}

export interface ParticipantAffectionRanking {
  readonly participant: ParticipantSlot;
  readonly displayName: string;
  readonly entries: readonly AffectionRankingEntry[];
}

export interface AffectionRankingsResponse {
  readonly schemaVersion: 1;
  readonly generatedAt: string;
  readonly defaultScore: 500;
  readonly maxScore: 1000;
  readonly rankings: readonly ParticipantAffectionRanking[];
  readonly nextCursor: string | null;
}

export interface RequesterAffectionRanking {
  readonly displayName: string;
  readonly avatar: AvatarRef;
  readonly participants: readonly {
    readonly participant: ParticipantSlot;
    readonly displayName: string;
    readonly score: number;
    readonly resetCount: number;
  }[];
}

export interface RequesterAffectionRankingsResponse {
  readonly schemaVersion: 1;
  readonly generatedAt: string;
  readonly defaultScore: 500;
  readonly maxScore: 1000;
  readonly requesters: readonly RequesterAffectionRanking[];
  readonly nextCursor: string | null;
}

export interface ParticipantAffectionChange {
  readonly participant: ParticipantSlot;
  readonly before: number;
  readonly questionScore: number | null;
  readonly appliedDelta: number;
  readonly after: number;
  readonly reason?: string | null;
  readonly reasonStatus?: "available" | "unavailable" | "not_recorded";
}

export interface DebateAffection {
  readonly status: "applied" | "unavailable";
  readonly rubricVersion: string;
  readonly participants: readonly ParticipantAffectionChange[];
}

export type MemorialState = "locked" | "unlocked" | "queued" | "generating" | "ready" | "failed";
export type MemorialUploadContentType = "image/jpeg" | "image/png" | "image/webp";

export interface MemorialMemorySummary {
  readonly cycle: number;
  readonly participant: ParticipantSlot;
  readonly unlockedAt: string;
  readonly generatedAt: string;
}

export interface MemorialStateResponse {
  readonly schemaVersion: 1;
  readonly state: MemorialState;
  readonly cycle: number;
  readonly resetCount: number;
  readonly unlockedParticipant: ParticipantSlot | null;
  readonly unlockedAt: string | null;
  readonly uploadReady: boolean;
  readonly latestReadyCycle: number | null;
  readonly memories: readonly MemorialMemorySummary[];
}

export interface MemorialUploadRequest {
  readonly schemaVersion: 1;
  readonly expectedCycle: number;
  readonly contentType: MemorialUploadContentType;
  readonly sizeBytes: number;
  readonly sha256: string;
}

export interface MemorialUploadFields {
  readonly key: string;
  readonly "Content-Type": MemorialUploadContentType;
  readonly "x-amz-checksum-sha256": string;
  readonly "x-amz-algorithm": "AWS4-HMAC-SHA256";
  readonly "x-amz-credential": string;
  readonly "x-amz-date": string;
  readonly "x-amz-security-token"?: string | null;
  readonly policy: string;
  readonly "x-amz-signature": string;
}

export interface UploadResponse {
  readonly schemaVersion: 1;
  readonly cycle: number;
  readonly method: "POST";
  readonly uploadUrl: string;
  readonly expiresAt: string;
  readonly fields: MemorialUploadFields;
}

export interface MemorialGenerateRequest {
  readonly schemaVersion: 1;
  readonly expectedCycle: number;
  readonly confirmation: "GENERATE MEMORIAL";
}

export interface MemorialResetRequest {
  readonly schemaVersion: 1;
  readonly expectedCycle: number;
  readonly confirmation: "RESET AFFECTION";
}

export interface MemorialImage {
  readonly url: string;
  readonly width: 1920;
  readonly height: 1080;
  readonly alt: string;
}

export interface MemoryResponse {
  readonly schemaVersion: 1;
  readonly cycle: number;
  readonly participant: ParticipantSlot;
  readonly unlockedAt: string;
  readonly generatedAt: string;
  readonly image: MemorialImage;
  readonly narrative: string;
}

export type MemorialUploadResponse = UploadResponse;
export type MemorialMemoryResponse = MemoryResponse;

export type CostPeriod = "today" | "week" | "month" | "all";

export interface OpenAICostLine {
  readonly model: string;
  readonly tokenType:
    | "input"
    | "output"
    | "input_cached"
    | "input_cache_write_30m"
    | "input_cache_write_12h"
    | "total"
    | "other"
    | "legacy";
  readonly amount: string;
}

export interface CostsResponse {
  readonly schemaVersion: 1;
  readonly period: CostPeriod;
  readonly timeZone: "Asia/Tokyo";
  readonly startDate: string;
  readonly endDate: string;
  readonly currency: "JPY";
  readonly total: string;
  readonly openaiSubscriptionCredit?: string;
  readonly openaiBreakdown?: readonly OpenAICostLine[] | null;
  readonly openaiNextSubscriptionCredit?: {
    readonly date: string;
    readonly amountUsd: string;
  };
  readonly breakdown: {
    readonly fargate: string;
    readonly lambda: string;
    readonly openai: string;
    readonly dynamodb?: string;
    readonly s3?: string;
    readonly otherAws: string;
  };
  readonly conversion: {
    readonly source: "frankfurter-v2";
    readonly method: "daily-reference-rate";
    readonly baseCurrency: "USD";
    readonly updatedAt: string | null;
  };
  readonly updatedAt: string | null;
  readonly status: "partial" | "final" | "unavailable";
}

export interface RecordAttachment {
  readonly attachmentId: string;
  readonly contentType: "image/jpeg" | "image/png" | "image/webp";
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly width: number;
  readonly height: number;
  readonly url: string;
  readonly thumbnailUrl?: string | null;
  readonly urlExpiresAt: string;
}

export interface RecordDetailResponse {
  readonly attachments?: readonly RecordAttachment[] | null;
  readonly winnerIllustration?: Pick<
    RecordAttachment,
    "sizeBytes" | "sha256" | "width" | "height" | "url" | "urlExpiresAt"
  > | null;
  readonly ogImageUrl?: string | null;
  readonly parentRecordId?: string | null;
  readonly parentQuestionPreview?: string | null;
  readonly hasFollowUps?: boolean | null;
  readonly schemaVersion: 2;
  readonly recordId: string;
  readonly completedAt: string;
  readonly question: string;
  readonly requester: RequesterSummary;
  readonly participants: readonly ParticipantSummary[];
  readonly initialOpinions: readonly {
    readonly participant: ParticipantSlot;
    readonly summary: string;
    readonly proposal: string;
  }[];
  readonly finalProposals: readonly {
    readonly participant: ParticipantSlot;
    readonly title: string;
    readonly proposal: string;
  }[];
  readonly votes: readonly {
    readonly voter: ParticipantSlot;
    readonly candidate: ParticipantSlot;
    readonly reason: string;
    readonly assessments?:
      | readonly {
          readonly candidate: ParticipantSlot;
          readonly entertainment: number;
          readonly character: number;
          readonly originality: number;
          readonly responsiveness: number;
          readonly interaction: number;
          readonly reason: string;
        }[]
      | null;
  }[];
  readonly voting?: {
    readonly rulesVersion: "entertainment-v1";
    readonly decidedBy: "majority" | "composite_score" | "tie_lottery";
  } | null;
  readonly result: ResultSummary;
  readonly finalDecision: {
    readonly winner: ParticipantSlot;
    readonly victoryMessage: string | null;
    readonly decision: string;
    readonly actions: readonly string[];
    readonly caveats: readonly string[];
  };
  readonly affection: DebateAffection | null;
}

export interface RecordFollowUpsResponse {
  readonly schemaVersion: 1;
  readonly items: readonly {
    readonly recordId: string;
    readonly questionPreview: string;
    readonly completedAt: string;
  }[];
  readonly nextCursor?: string | null;
  readonly followUpAvailable: boolean;
}

export interface DiscordProfile {
  readonly guildVerifiedAt: string;
  readonly names: {
    readonly username: string;
    readonly globalName: string | null;
    readonly guildNickname: string | null;
  } | null;
}

export type SessionResponse =
  | {
      readonly schemaVersion: 1;
      readonly authenticated: false;
      readonly isAdmin?: false;
      readonly user: null;
      readonly csrfToken: null;
    }
  | {
      readonly schemaVersion: 1;
      readonly authenticated: true;
      readonly isAdmin?: boolean;
      readonly discordProfile?: DiscordProfile | null;
      readonly user: {
        readonly displayName: string;
        readonly avatar: AvatarRef;
      };
      readonly csrfToken: string;
    };

export type AdminPrompts = Readonly<Record<AdminPromptKey, string>>;

export interface AdminPromptsResponse {
  readonly schemaVersion: 1;
  readonly mode: "legacy" | "managed";
  readonly activeRevision: string | null;
  readonly createdAt: string | null;
  readonly action: "publish" | "rollback" | null;
  readonly prompts: AdminPrompts;
}

export interface AdminApplyRequest {
  readonly schemaVersion: 1;
  readonly baseRevision: string | null;
  readonly prompts: AdminPrompts;
  readonly systemConfirmation: string | null;
}

export interface AdminApplyResponse {
  readonly schemaVersion: 1;
  readonly revision: string;
  readonly state: "saved";
}

export interface AdminRevisionSummary {
  readonly revision: string;
  readonly createdAt: string;
  readonly action: "publish" | "rollback";
  readonly baseRevision: string | null;
  readonly sourceRevision: string | null;
  readonly checksum: string;
}

export interface AdminRevisionsResponse {
  readonly schemaVersion: 1;
  readonly items: readonly AdminRevisionSummary[];
  readonly nextCursor: string | null;
}

export interface AdminRevisionResponse extends AdminRevisionSummary {
  readonly schemaVersion: 1;
  readonly prompts: AdminPrompts;
}

export interface AdminRollbackRequest {
  readonly schemaVersion: 1;
  readonly baseRevision: string;
  readonly sourceRevision: string;
  readonly systemConfirmation: string | null;
}

export type AdminService =
  | "ecs"
  | "ecr"
  | "inspector"
  | "s3"
  | "dynamodb"
  | "lambda"
  | "cloudfront"
  | "sqs"
  | "apigateway"
  | "eventbridge"
  | "cloudformation"
  | "sns"
  | "ssm"
  | "cost_governance"
  | "signer"
  | "external";
export type AdminHealthState = "healthy" | "warning" | "critical" | "unknown";
export type AdminAlarmCode =
  | "bot-not-ready"
  | "heartbeat-stale"
  | "ingress-runtime-mismatch"
  | "idle-still-running"
  | "reconciler-failure"
  | "status-publish-failure"
  | "outbox-backlog"
  | "dynamo-db-throttle";

export interface AdminActiveAlarm {
  readonly code: AdminAlarmCode;
  readonly severity: "critical" | "warning";
  readonly service: AdminService;
}

export interface AdminEcsDetails {
  readonly kind: "ecs";
  readonly nextTaskImageTags: readonly string[];
}

export interface AdminEcrDetails {
  readonly kind: "ecr";
  readonly images: readonly {
    readonly tags: readonly string[];
    readonly mediaType: "OCI_IMAGE" | "OCI_INDEX" | "DOCKER_V2" | "DOCKER_LIST" | "OTHER";
    readonly sizeBytes: number | null;
    readonly pushedAt: string | null;
    readonly lastPulledAt: string | null;
  }[];
}

export interface AdminInspectorDetails {
  readonly kind: "inspector";
  readonly images: readonly {
    readonly tags: readonly string[];
    readonly scanStatus: "ACTIVE" | "INACTIVE" | "UNKNOWN";
    readonly lastScannedAt: string | null;
    readonly counts: {
      readonly total: number;
      readonly critical: number;
      readonly high: number;
      readonly medium: number;
      readonly low: number;
      readonly untriaged: number;
    };
    readonly findings: readonly {
      readonly vulnerabilityId: string;
      readonly severity: "critical" | "high";
      readonly summaryJa: string | null;
      readonly affectedPackages: readonly {
        readonly name: string;
        readonly installedVersion: string;
        readonly fixedVersion: string | null;
        readonly packageManager: string | null;
      }[];
      readonly fixAvailable: "YES" | "NO" | "PARTIAL" | null;
    }[];
  }[];
}

export type AdminStatusDetails = AdminEcsDetails | AdminEcrDetails | AdminInspectorDetails;

export interface AdminStatusResponse {
  readonly schemaVersion: 1;
  readonly generatedAt: string;
  readonly expiresAt: string;
  readonly stale: boolean;
  readonly overall: {
    readonly state: AdminHealthState;
    readonly criticalAlarms: number;
    readonly warningAlarms: number;
    readonly partial: boolean;
    readonly activeAlarms?: readonly AdminActiveAlarm[];
  };
  readonly sections: readonly {
    readonly service: AdminService;
    readonly state: AdminHealthState;
    readonly summary: string;
    readonly metrics: readonly {
      readonly name: string;
      readonly value: string | number | boolean | null;
    }[];
    readonly details?: AdminStatusDetails | null;
  }[];
}

export interface RecordListFilters {
  readonly cursor?: string;
  readonly sort?: SortOrder;
  readonly winner?: ParticipantSlot;
}
