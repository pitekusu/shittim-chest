package dev.pitekusu.shittim.records

import dev.pitekusu.shittim.records.auth.RECORDS_ORIGIN
import dev.pitekusu.shittim.records.auth.mobileOpaqueValue
import io.ktor.client.HttpClient
import io.ktor.client.call.body
import io.ktor.client.engine.HttpClientEngine
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.client.request.accept
import io.ktor.client.request.bearerAuth
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.parameter
import io.ktor.client.request.prepareGet
import io.ktor.client.statement.bodyAsChannel
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.contentType
import io.ktor.serialization.kotlinx.json.json
import io.ktor.utils.io.readBuffer
import java.io.Closeable
import java.io.IOException
import java.net.URI
import java.time.Instant
import java.time.OffsetDateTime
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import kotlinx.io.readByteArray
import kotlinx.serialization.Serializable
import kotlinx.serialization.Transient
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement

internal enum class RecordReadFailure {
  AUTH_REQUIRED,
  NOT_FOUND,
  UNAVAILABLE,
  CURSOR_INVALID,
  INVALID_RESPONSE,
  STORAGE_UNAVAILABLE,
}

internal class RecordReadException(
  val failure: RecordReadFailure,
  val serverRejectedSession: Boolean = false,
) : Exception("record_read_${failure.name.lowercase()}")

@Serializable
internal class RecordPreview(
  val question: String,
  val decision: String,
  val winnerName: String,
  val opinions: List<RecordOpinion> = emptyList(),
  val voting: RecordVoting? = null,
  val victoryMessage: String? = null,
  val actions: List<String> = emptyList(),
  val caveats: List<String> = emptyList(),
  val affection: RecordAffection? = null,
  val winnerSlot: String? = null,
  val attachments: List<RecordAttachment> = emptyList(),
  val parentRecordId: String? = null,
  val parentQuestionPreview: String? = null,
  val hasFollowUps: Boolean = false,
  val winnerIllustration: WinnerIllustration? = null,
) {
  fun privateImages(): List<RecordImageDescriptor> = attachments + listOfNotNull(winnerIllustration)

  fun cachedImages() =
    RecordPreview(
      question,
      decision,
      winnerName,
      opinions,
      voting,
      victoryMessage,
      actions,
      caveats,
      affection,
      winnerSlot,
      attachments.map { it.cached() },
      parentRecordId,
      parentQuestionPreview,
      hasFollowUps,
      winnerIllustration?.cached(),
    )
}

@Serializable
internal class RecordOpinion(
  val participantName: String,
  val summary: String,
  val initialProposal: String,
  val finalTitle: String,
  val finalProposal: String,
  val participantSlot: String? = null,
)

@Serializable
internal class RecordVoting(
  val votes: List<RecordVote>,
  val counts: List<RecordVoteCount>,
  val decidedBy: VoteDecisionMethod?,
  val legacyTieBreakApplied: Boolean,
)

@Serializable
internal class RecordVote(
  val voterName: String,
  val candidateName: String,
  val reason: String,
  val assessments: List<RecordAssessment>?,
  val voterSlot: String? = null,
  val candidateSlot: String? = null,
)

@Serializable
internal class RecordVoteCount(
  val participantName: String,
  val count: Int,
  val participantSlot: String? = null,
)

@Serializable
internal class RecordAssessment(
  val candidateName: String,
  val entertainment: Int,
  val character: Int,
  val originality: Int,
  val responsiveness: Int,
  val interaction: Int,
  val reason: String,
  val total: Int,
  val candidateSlot: String? = null,
)

@Serializable
internal enum class VoteDecisionMethod {
  MAJORITY,
  COMPOSITE_SCORE,
  TIE_LOTTERY,
}

@Serializable
internal enum class RecordAffectionStatus {
  APPLIED,
  UNAVAILABLE,
}

@Serializable
internal enum class RecordAffectionReasonStatus {
  AVAILABLE,
  UNAVAILABLE,
  NOT_RECORDED,
}

@Serializable
internal class RecordAffection(
  val status: RecordAffectionStatus,
  val changes: List<RecordAffectionChange>,
)

@Serializable
internal class RecordAffectionChange(
  val participantName: String,
  val before: Int,
  val questionScore: Int?,
  val appliedDelta: Int,
  val after: Int,
  val participantSlot: String? = null,
  val reason: String? = null,
  val reasonStatus: RecordAffectionReasonStatus? = null,
)

internal sealed interface RecordReadResult {
  data object Empty : RecordReadResult

  class Found(val preview: RecordPreview, val listEntry: RecordListEntry? = null) : RecordReadResult
}

@Serializable
internal class RecordListEntry(
  val recordId: String,
  val questionPreview: String,
  val requesterName: String,
  val requesterAvatar: RecordAvatar,
  @Serializable(with = CachedRecordInstantSerializer::class) val completedAt: Instant,
  val winnerName: String,
  val winnerSlot: String? = null,
  val attachmentCount: Int = 0,
  @Transient val attachmentCountKnown: Boolean = true,
  val parentRecordId: String? = null,
  val parentQuestionPreview: String? = null,
  val hasFollowUps: Boolean = false,
)

@Serializable
internal class RecordAvatar(
  val url: String?,
  val fallbackVariant: String,
  @Transient val bytes: ByteArray? = null,
  val revision: String? = null,
)

@Serializable
internal class RecordSyncReference(
  val recordId: String,
  val revision: String,
  val avatarRevision: String,
)

@Serializable
internal class RecordSyncIndex(
  val schemaVersion: Int,
  val items: List<RecordSyncReference>,
  val nextCursor: String? = null,
)

internal class RecordListPage(val items: List<RecordListEntry>, val nextCursor: String?)

private const val RECORD_FOLLOW_UP_CONTRACT = "record-followups-v1"
private const val RECORD_ILLUSTRATION_CONTRACT = "record-illustration-v1"

@Serializable
internal class RecordFollowUpSummary(
  val recordId: String,
  val questionPreview: String,
  val completedAt: String,
) {
  override fun toString(): String = "RecordFollowUpSummary(<redacted>)"
}

@Serializable
internal class RecordFollowUpsPage(
  val schemaVersion: Int,
  val items: List<RecordFollowUpSummary>,
  val nextCursor: String? = null,
  val followUpAvailable: Boolean,
)

internal fun validRecordParent(
  recordId: String,
  parentRecordId: String?,
  parentQuestion: String?,
): Boolean =
  (parentRecordId == null ||
    (parentRecordId != recordId && mobileOpaqueValue.matches(parentRecordId))) &&
    (parentQuestion == null ||
      (parentRecordId != null &&
        parentQuestion.isNotBlank() &&
        parentQuestion.codePointCount(0, parentQuestion.length) <= 160))

private val recordCursorPattern = Regex("[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+")

internal fun validRecordCursor(value: String): Boolean =
  value.length <= 4096 && recordCursorPattern.matches(value)

internal class RecordsReadClient(
  private val engine: HttpClientEngine = recordsHttpEngine(retryOnFailure = true),
) : Closeable {
  private val wireJson = Json { ignoreUnknownKeys = true }
  private val client =
    HttpClient(engine) {
      expectSuccess = false
      followRedirects = false
      install(HttpTimeout) {
        connectTimeoutMillis = 10_000
        socketTimeoutMillis = 20_000
        requestTimeoutMillis = 20_000
      }
      install(ContentNegotiation) {
        json(wireJson)
      }
    }

  suspend fun firstRecord(accessToken: String, returnTo: String): RecordReadResult {
    if (!mobileOpaqueValue.matches(accessToken))
      throw RecordReadException(RecordReadFailure.AUTH_REQUIRED)
    val requested = returnTo.removePrefix("/records/")
    val recordId =
      if (returnTo == "/") {
        val page: RecordPage = read("/api/v1/records?limit=1&sort=newest", accessToken)
        if (
          page.schemaVersion != 1 ||
            page.items.size > 1 ||
            page.items.any { !mobileOpaqueValue.matches(it.recordId) }
        ) {
          throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
        }
        page.items.firstOrNull()?.recordId ?: return RecordReadResult.Empty
      } else {
        if (!returnTo.startsWith("/records/") || !mobileOpaqueValue.matches(requested)) {
          throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
        }
        requested
      }
    val detail: RecordDetail =
      read(
        "/api/v1/records/$recordId",
        accessToken,
        contract = RECORD_ILLUSTRATION_CONTRACT,
      )
    if (
      detail.schemaVersion != 2 ||
        detail.recordId != recordId ||
        !validRecordParent(recordId, detail.parentRecordId, detail.parentQuestionPreview) ||
        detail.question.isBlank() ||
        detail.finalDecision.decision.isBlank() ||
        detail.result.winner != detail.finalDecision.winner ||
        detail.result.winner !in PARTICIPANTS ||
        detail.participants.size != 3 ||
        detail.participants.map { it.slot }.toSet() != PARTICIPANTS ||
        detail.participants.any { it.displayName.isBlank() } ||
        detail.initialOpinions.map { it.participant }.toSet() != PARTICIPANTS ||
        detail.initialOpinions.size != 3 ||
        detail.finalProposals.map { it.participant }.toSet() != PARTICIPANTS ||
        detail.finalProposals.size != 3 ||
        detail.initialOpinions.any { it.summary.isBlank() || it.proposal.isBlank() } ||
        detail.finalProposals.any { it.title.isBlank() || it.proposal.isBlank() } ||
        detail.finalDecision.victoryMessage?.let {
          it.isBlank() || it.codePointCount(0, it.length) > 500
        } == true ||
        detail.finalDecision.actions.any { it.isBlank() } ||
        detail.finalDecision.caveats.any { it.isBlank() }
    ) {
      throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
    }
    val winner = detail.participants.first { it.slot == detail.result.winner }
    if (winner.displayName.isBlank()) throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
    validateAttachments(detail.attachments)
    // Optional art can fail independently while the validated decision stays readable.
    val art =
      detail.winnerIllustration?.let { source ->
        try {
          wireJson.decodeFromJsonElement<WinnerIllustration>(source).also { image ->
            image.validate(recordId)
            check(
              image.url != null && (image.height > image.width) == (winner.slot == "participant-c"),
            )
          }
        } catch (_: Exception) {
          null
        }
      }
    val voting = mapVoting(detail)
    return RecordReadResult.Found(
      RecordPreview(
        detail.question,
        detail.finalDecision.decision,
        winner.displayName,
        detail.participants.map { participant ->
          val initial = detail.initialOpinions.first { it.participant == participant.slot }
          val final = detail.finalProposals.first { it.participant == participant.slot }
          RecordOpinion(
            participant.displayName,
            initial.summary,
            initial.proposal,
            final.title,
            final.proposal,
            participant.slot,
          )
        },
        voting,
        detail.finalDecision.victoryMessage,
        detail.finalDecision.actions,
        detail.finalDecision.caveats,
        mapAffection(detail),
        winner.slot,
        detail.attachments,
        detail.parentRecordId,
        detail.parentQuestionPreview,
        detail.hasFollowUps,
        art,
      ),
      if (detail.requester != null && detail.completedAt != null) {
        try {
          val question = detail.question.replace(Regex("[\\s\\p{Z}]+"), " ").trim()
          val end =
            question.offsetByCodePoints(0, minOf(160, question.codePointCount(0, question.length)))
          RecordListEntry(
            recordId,
            question.substring(0, end),
            detail.requester.displayName.also { check(it.isNotBlank()) },
            mapAvatar(detail.requester.avatar),
            OffsetDateTime.parse(detail.completedAt).toInstant(),
            winner.displayName,
            winner.slot,
            detail.attachments.size,
            parentRecordId = detail.parentRecordId,
            parentQuestionPreview = detail.parentQuestionPreview,
            hasFollowUps = detail.hasFollowUps,
          )
        } catch (_: Exception) {
          throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
        }
      } else null,
    )
  }

  suspend fun syncIndex(accessToken: String, cursor: String?): RecordSyncIndex {
    if (!mobileOpaqueValue.matches(accessToken))
      throw RecordReadException(RecordReadFailure.AUTH_REQUIRED)
    if (cursor != null && !validRecordCursor(cursor))
      throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
    val index: RecordSyncIndex =
      read("/api/v1/records/sync-index", accessToken, cursor, RECORD_ILLUSTRATION_CONTRACT)
    if (
      index.schemaVersion != 1 ||
        index.items.size > 50 ||
        index.items.map { it.recordId }.distinct().size != index.items.size ||
        index.items.any {
          !mobileOpaqueValue.matches(it.recordId) ||
            !mobileOpaqueValue.matches(it.revision) ||
            !mobileOpaqueValue.matches(it.avatarRevision)
        } ||
        index.nextCursor?.let { !validRecordCursor(it) || it == cursor } == true
    ) {
      throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
    }
    return index
  }

  suspend fun followUps(
    accessToken: String,
    recordId: String,
    cursor: String?,
  ): RecordFollowUpsPage {
    if (!mobileOpaqueValue.matches(accessToken))
      throw RecordReadException(RecordReadFailure.AUTH_REQUIRED)
    if (!mobileOpaqueValue.matches(recordId) || cursor?.let { !validRecordCursor(it) } == true)
      throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
    val page: RecordFollowUpsPage =
      read("/api/v1/records/$recordId/follow-ups", accessToken, cursor)
    try {
      check(
        page.schemaVersion == 1 &&
          page.items.size <= 12 &&
          page.items.map { it.recordId }.distinct().size == page.items.size,
      )
      check(page.nextCursor?.let { validRecordCursor(it) && it != cursor } != false)
      for (item in page.items) {
        check(item.recordId != recordId && mobileOpaqueValue.matches(item.recordId))
        check(
          item.questionPreview.isNotBlank() &&
            item.questionPreview.codePointCount(0, item.questionPreview.length) <= 160,
        )
        OffsetDateTime.parse(item.completedAt)
      }
    } catch (_: Exception) {
      throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
    }
    return page
  }

  private fun mapAvatar(avatar: RecordAvatarRef): RecordAvatar {
    val url =
      when (avatar.kind) {
        "placeholder" ->
          if (avatar.url == null) null
          else throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
        "image" ->
          avatar.url?.takeIf(::validAvatarUrl)
            ?: throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
        else -> throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
      }
    if (avatar.alt.isBlank() || avatar.fallbackVariant !in AVATAR_VARIANTS) {
      throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
    }
    return RecordAvatar(url, avatar.fallbackVariant)
  }

  suspend fun avatar(url: String, allowParticipants: Boolean = false): ByteArray? {
    // S3 is a separate, credential-free transport boundary; never attach Bearer/Cookies.
    if (!validStoredAvatarUrl(url, allowParticipants))
      throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
    return try {
      client
        .prepareGet(url) { header(HttpHeaders.CacheControl, "no-store") }
        .execute { response ->
          when (response.status.value) {
            404 -> null // Persist a fallback until the profile revision changes.
            200 -> {
              if (response.contentType()?.contentType != "image") {
                throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
              }
              // Bounded streaming is intentional: Content-Length alone cannot cap allocation.
              val bytes = response.bodyAsChannel().readBuffer(262_145L).readByteArray()
              if (bytes.size !in 1..262_144)
                throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
              bytes
            }
            in 500..599,
            403,
            429 -> throw RecordReadException(RecordReadFailure.UNAVAILABLE)
            else -> throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
          }
        }
    } catch (error: CancellationException) {
      throw error
    } catch (error: RecordReadException) {
      throw error
    } catch (_: IOException) {
      throw RecordReadException(RecordReadFailure.UNAVAILABLE)
    } catch (_: Exception) {
      throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
    }
  }

  private fun validateAttachments(images: List<RecordAttachment>) {
    try {
      check(
        images.size <= MAX_ATTACHMENT_COUNT &&
          images.map { it.attachmentId }.distinct().size == images.size,
      )
      images.forEach {
        it.validate()
        check(it.url != null)
      }
    } catch (_: Exception) {
      throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
    }
  }

  suspend fun recordImage(recordId: String, image: RecordImageDescriptor): ByteArray {
    val url = image.url ?: throw RecordImageException(RecordImageFailure.INVALID)
    try {
      image.validate(recordId)
      if (image is WinnerIllustration)
        check(Instant.parse(image.urlExpiresAt).isAfter(Instant.now()))
    } catch (_: Exception) {
      throw RecordImageException(RecordImageFailure.INVALID)
    }
    return try {
      client
        .prepareGet(url) { header(HttpHeaders.CacheControl, "no-store") }
        .execute { response ->
          if (response.status.value != 200)
            throw RecordImageException(RecordImageFailure.UNAVAILABLE)
          if (response.contentType()?.withoutParameters()?.toString() != image.contentType)
            throw RecordImageException(RecordImageFailure.INVALID)
          val bytes =
            response.bodyAsChannel().readBuffer((image.sizeBytes + 1).toLong()).readByteArray()
          try {
            validateAttachmentBytes(bytes, image, recordId)
            bytes
          } catch (_: Exception) {
            bytes.fill(0)
            throw RecordImageException(RecordImageFailure.INVALID)
          }
        }
    } catch (error: CancellationException) {
      throw error
    } catch (error: RecordImageException) {
      throw error
    } catch (_: Exception) {
      throw RecordImageException(RecordImageFailure.UNAVAILABLE)
    }
  }

  private fun mapAffection(detail: RecordDetail): RecordAffection? {
    val affection = detail.affection ?: return null
    val status =
      when (affection.status) {
        "applied" -> RecordAffectionStatus.APPLIED
        "unavailable" -> RecordAffectionStatus.UNAVAILABLE
        else -> throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
      }
    if (
      affection.rubricVersion.isBlank() ||
        affection.participants.size != 3 ||
        affection.participants.map { it.participant }.toSet() != PARTICIPANTS ||
        affection.participants.any { change ->
          change.before !in 0..1000 ||
            change.after !in 0..1000 ||
            change.appliedDelta !in -100..100 ||
            (change.questionScore != null && change.questionScore !in -100..100) ||
            change.after - change.before != change.appliedDelta ||
            (change.questionScore == null && change.appliedDelta != 0) ||
            (change.questionScore == null) != (status == RecordAffectionStatus.UNAVAILABLE)
        }
    ) {
      throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
    }
    val names = detail.participants.associate { it.slot to it.displayName }
    return RecordAffection(
      status,
      detail.participants.map { participant ->
        val change = affection.participants.first { it.participant == participant.slot }
        val reasonStatus =
          when (change.reasonStatus) {
            "available" -> RecordAffectionReasonStatus.AVAILABLE
            "unavailable" -> RecordAffectionReasonStatus.UNAVAILABLE
            "not_recorded" -> RecordAffectionReasonStatus.NOT_RECORDED
            null -> null
            else -> throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
          }
        if (reasonStatus == RecordAffectionReasonStatus.AVAILABLE) {
          val reason = change.reason
          if (
            status != RecordAffectionStatus.APPLIED ||
              reason == null ||
              reason.isBlank() ||
              reason.codePointCount(0, reason.length) > 500
          ) {
            throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
          }
        } else if (change.reason != null) {
          throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
        }
        RecordAffectionChange(
          names.getValue(participant.slot),
          change.before,
          change.questionScore,
          change.appliedDelta,
          change.after,
          participant.slot,
          change.reason,
          reasonStatus,
        )
      },
    )
  }

  private fun mapVoting(detail: RecordDetail): RecordVoting {
    val names = detail.participants.associate { it.slot to it.displayName }
    val votes = detail.votes
    val counts = detail.result.voteCounts
    val legacyTieBreakApplied = detail.result.tieBreakApplied
    if (
      votes.size != 3 ||
        votes.map { it.voter }.toSet() != PARTICIPANTS ||
        counts == null ||
        counts.size != 3 ||
        counts.map { it.participant }.toSet() != PARTICIPANTS ||
        legacyTieBreakApplied == null
    ) {
      throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
    }
    val decidedBy =
      when (detail.voting?.decidedBy) {
        null -> null
        "majority" -> VoteDecisionMethod.MAJORITY
        "composite_score" -> VoteDecisionMethod.COMPOSITE_SCORE
        "tie_lottery" -> VoteDecisionMethod.TIE_LOTTERY
        else -> throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
      }
    if (detail.voting != null && detail.voting.rulesVersion != "entertainment-v1") {
      throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
    }
    val tallies = PARTICIPANTS.associateWith { slot -> votes.count { it.candidate == slot } }
    val leaders = tallies.filterValues { it == tallies.values.max() }.keys
    if (
      detail.result.winner !in leaders ||
        legacyTieBreakApplied != (leaders.size > 1) ||
        votes.any {
          it.candidate !in PARTICIPANTS ||
            it.candidate == it.voter ||
            !validVoteReason(it.reason) ||
            (it.assessments != null) != (decidedBy != null)
        } ||
        counts.any { it.count !in 0..3 || tallies[it.participant] != it.count }
    ) {
      throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
    }
    val mappedVotes =
      detail.participants.map { participant ->
        val vote = votes.first { it.voter == participant.slot }
        val assessments =
          vote.assessments
            ?.also { items ->
              if (
                items.size != 2 ||
                  items.map { it.candidate }.toSet() != PARTICIPANTS - vote.voter ||
                  items.any {
                    !validVoteReason(it.reason) ||
                      listOf(
                          it.entertainment,
                          it.character,
                          it.originality,
                          it.responsiveness,
                          it.interaction,
                        )
                        .any { score -> score !in 0..5 }
                  }
              ) {
                throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
              }
              val bestScore = items.maxOf { it.total }
              if (
                items.none {
                  it.candidate == vote.candidate &&
                    it.total == bestScore &&
                    it.reason == vote.reason
                }
              ) {
                throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
              }
            }
            ?.map { assessment ->
              RecordAssessment(
                names.getValue(assessment.candidate),
                assessment.entertainment,
                assessment.character,
                assessment.originality,
                assessment.responsiveness,
                assessment.interaction,
                assessment.reason,
                assessment.total,
                assessment.candidate,
              )
            }
        RecordVote(
          participant.displayName,
          names.getValue(vote.candidate),
          vote.reason,
          assessments,
          participant.slot,
          vote.candidate,
        )
      }
    if (decidedBy != null) {
      var possibleWinners = leaders
      val expectedMethod =
        if (leaders.size == 1) VoteDecisionMethod.MAJORITY
        else {
          val scores = PARTICIPANTS.associateWith { slot ->
            votes.sumOf { vote ->
              vote.assessments.orEmpty().filter { it.candidate == slot }.sumOf { it.total }
            }
          }
          val highestScore = leaders.maxOf { scores.getValue(it) }
          possibleWinners = leaders.filterTo(mutableSetOf()) { scores.getValue(it) == highestScore }
          if (possibleWinners.size == 1) VoteDecisionMethod.COMPOSITE_SCORE
          else VoteDecisionMethod.TIE_LOTTERY
        }
      if (decidedBy != expectedMethod || detail.result.winner !in possibleWinners) {
        throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
      }
    }
    return RecordVoting(
      mappedVotes,
      detail.participants.map { participant ->
        RecordVoteCount(
          participant.displayName,
          counts.first { it.participant == participant.slot }.count,
          participant.slot,
        )
      },
      decidedBy,
      legacyTieBreakApplied,
    )
  }

  private fun validVoteReason(reason: String): Boolean =
    reason.isNotBlank() && reason.codePointCount(0, reason.length) <= 500

  suspend fun recentRecords(accessToken: String, cursor: String? = null): RecordListPage {
    if (!mobileOpaqueValue.matches(accessToken))
      throw RecordReadException(RecordReadFailure.AUTH_REQUIRED)
    if (cursor != null && !validRecordCursor(cursor)) {
      throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
    }
    val page: RecordListResponse =
      read(
        "/api/v1/records?limit=12&sort=newest",
        accessToken,
        cursor,
        contract = RECORD_FOLLOW_UP_CONTRACT,
      )
    if (
      page.schemaVersion != 1 ||
        page.items.size > 12 ||
        page.items.map { it.recordId }.toSet().size != page.items.size ||
        (page.nextCursor != null &&
          (!validRecordCursor(page.nextCursor) || page.nextCursor == cursor))
    ) {
      throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
    }
    return try {
      RecordListPage(
        page.items.map { item ->
          if (
            item.schemaVersion != 1 ||
              !mobileOpaqueValue.matches(item.recordId) ||
              !validRecordParent(item.recordId, item.parentRecordId, item.parentQuestionPreview) ||
              item.questionPreview.isBlank() ||
              item.requester.displayName.isBlank() ||
              (item.attachmentCount != null && item.attachmentCount !in 0..3) ||
              item.participants.size != 3 ||
              item.participants.map { it.slot }.toSet() != PARTICIPANTS ||
              item.result.winner !in PARTICIPANTS
          ) {
            throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
          }
          val winner = item.participants.first { it.slot == item.result.winner }
          if (winner.displayName.isBlank())
            throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
          val avatar = item.requester.avatar
          val avatarUrl =
            when (avatar.kind) {
              "placeholder" ->
                if (avatar.url == null) null
                else throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
              "image" ->
                avatar.url?.takeIf(::validAvatarUrl)
                  ?: throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
              else -> throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
            }
          if (avatar.alt.isBlank() || avatar.fallbackVariant !in AVATAR_VARIANTS) {
            throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
          }
          RecordListEntry(
            item.recordId,
            item.questionPreview,
            item.requester.displayName,
            RecordAvatar(avatarUrl, avatar.fallbackVariant),
            OffsetDateTime.parse(item.completedAt).toInstant(),
            winner.displayName,
            winner.slot,
            attachmentCount = item.attachmentCount ?: 0,
            attachmentCountKnown = item.attachmentCount != null,
            parentRecordId = item.parentRecordId,
            parentQuestionPreview = item.parentQuestionPreview,
            hasFollowUps = item.hasFollowUps,
          )
        },
        page.nextCursor,
      )
    } catch (error: RecordReadException) {
      throw error
    } catch (_: Exception) {
      throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
    }
  }

  private fun validAvatarUrl(raw: String): Boolean =
    try {
      val uri = URI(raw)
      uri.scheme == "https" &&
        !uri.host.isNullOrBlank() &&
        uri.userInfo == null &&
        uri.fragment == null
    } catch (_: Exception) {
      false
    }

  private suspend inline fun <reified T> read(
    path: String,
    accessToken: String,
    cursor: String? = null,
    contract: String? = null,
    insights: Boolean = false,
  ): T {
    try {
      val response =
        client.get("$RECORDS_ORIGIN$path") {
          bearerAuth(accessToken)
          if (cursor != null) parameter("cursor", cursor)
          if (contract != null) parameter("contract", contract)
          header(HttpHeaders.CacheControl, "no-store")
          accept(ContentType.Application.Json)
        }
      when (response.status.value) {
        200 -> Unit
        401 ->
          throw RecordReadException(RecordReadFailure.AUTH_REQUIRED, serverRejectedSession = true)
        404 -> throw RecordReadException(RecordReadFailure.NOT_FOUND)
        400 -> {
          val error: RecordErrorResponse = response.body()
          throw RecordReadException(
            if (error.error.code == "CURSOR_INVALID") RecordReadFailure.CURSOR_INVALID
            else RecordReadFailure.INVALID_RESPONSE,
          )
        }
        503 -> {
          if (insights) {
            val error =
              try {
                response.body<RecordErrorResponse>()
              } catch (cancelled: CancellationException) {
                throw cancelled
              } catch (_: Exception) {
                null
              }
            if (error?.error?.code == "INSIGHTS_UNAVAILABLE")
              throw InsightsException(InsightsFailure.PREPARING)
          }
          throw RecordReadException(RecordReadFailure.UNAVAILABLE)
        }
        429,
        in 500..599 -> throw RecordReadException(RecordReadFailure.UNAVAILABLE)
        else -> throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
      }
      if (response.contentType()?.withoutParameters() != ContentType.Application.Json) {
        throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
      }
      return response.body()
    } catch (error: CancellationException) {
      throw error
    } catch (error: InsightsException) {
      throw error
    } catch (error: RecordReadException) {
      throw error
    } catch (_: IOException) {
      throw RecordReadException(RecordReadFailure.UNAVAILABLE)
    } catch (_: Exception) {
      throw RecordReadException(RecordReadFailure.INVALID_RESPONSE)
    }
  }

  suspend fun insightsRankings(accessToken: String): InsightsRankings =
    insightRead("/api/v1/insights/rankings", accessToken) { it.validate() }

  suspend fun insightsParticipants(
    accessToken: String,
    cursor: String? = null,
  ): InsightsAffectionPage =
    insightRead("/api/v1/insights/affection-rankings?limit=50", accessToken, cursor) {
      it.validate()
      check(it.nextCursor != cursor || cursor == null)
    }

  suspend fun insightsRequesters(
    accessToken: String,
    cursor: String? = null,
  ): InsightsRequesterPage =
    insightRead(
      "/api/v1/insights/affection-rankings?view=requesters&limit=10",
      accessToken,
      cursor,
    ) {
      it.validate()
      check(it.nextCursor != cursor || cursor == null)
    }

  suspend fun insightsCosts(accessToken: String, period: InsightsPeriod): InsightsCosts =
    insightRead(
      "/api/v1/insights/costs?period=${period.wireValue}",
      accessToken,
      contract = "aws-breakdown-v1",
    ) {
      it.validate()
      check(it.period == period)
    }

  suspend fun galleryCollection(
    accessToken: String,
    checkAccess: () -> Unit = {},
  ): StudentCollection = galleryRead {
    if (!mobileOpaqueValue.matches(accessToken))
      throw GalleryReadException(GalleryReadFailure.AUTH_REQUIRED)
    coroutineScope {
      val roster = async {
        checkAccess()
        read<GalleryRosterResponse>("/api/v1/gallery/roster", accessToken).also { it.validate() }
      }
      val seenCursors = mutableSetOf<String>()
      val cards = linkedMapOf<String, GalleryCard>()
      var cursor: String? = null
      do {
        checkAccess()
        val page =
          read<GalleryCardPage>(
              "/api/v1/gallery",
              accessToken,
              cursor,
              contract = GALLERY_COLLECTION_CONTRACT,
            )
            .also { it.validate() }
        page.items.forEach {
          val card = it.toCard()
          check(cards.put(card.cardId, card) == null)
        }
        cursor = page.nextCursor
        check(cursor == null || seenCursors.add(cursor))
      } while (cursor != null)
      StudentCollection(roster.await(), cards.values.toList())
    }
  }

  suspend fun galleryThumbnails(
    accessToken: String,
    ids: List<String>,
  ): List<GalleryThumbnailTicket> = galleryRead {
    if (!mobileOpaqueValue.matches(accessToken))
      throw GalleryReadException(GalleryReadFailure.AUTH_REQUIRED)
    check(
      ids.size in 1..GALLERY_THUMBNAIL_BATCH_SIZE &&
        ids.toSet().size == ids.size &&
        ids.all { galleryDrawId(it) != null },
    )
    val response =
      read<GalleryThumbnailsResponse>(
        "/api/v1/gallery/thumbnails?ids=${ids.joinToString(",")}",
        accessToken,
      )
    check(
      response.schemaVersion == 1 &&
        response.items.size <= ids.size &&
        response.items.map { it.cardId }.toSet().size == response.items.size &&
        response.items.all { it.cardId in ids },
    )
    response.items
  }

  suspend fun galleryOriginal(accessToken: String, cardId: String): GalleryOriginalTicket =
    galleryRead {
      if (!mobileOpaqueValue.matches(accessToken))
        throw GalleryReadException(GalleryReadFailure.AUTH_REQUIRED)
      check(galleryDrawId(cardId) != null)
      read<GalleryOriginalTicket>("/api/v1/gallery/$cardId/original", accessToken).also {
        check(it.schemaVersion == 1)
      }
    }

  suspend fun galleryImage(
    url: String,
    expiresAt: String,
    cardId: String,
    thumbnail: Boolean,
  ): ByteArray = galleryRead {
    val format = galleryImageFormat(url, cardId, thumbnail)
    checkGalleryImageExpiry(expiresAt)
    // Keep presigned media on the no-cookie, no-redirect client without API authorization.
    client
      .prepareGet(url) { header(HttpHeaders.CacheControl, "no-store") }
      .execute { response ->
        if (response.status.value != 200) throw GalleryReadException(GalleryReadFailure.UNAVAILABLE)
        check(response.contentType()?.withoutParameters()?.toString() == format.contentType)
        val bytes =
          response.bodyAsChannel().readBuffer((format.maximum + 1).toLong()).readByteArray()
        try {
          withContext(Dispatchers.Default) { format.validate(bytes) }
          bytes
        } catch (error: Exception) {
          bytes.fill(0)
          throw error
        }
      }
  }

  private suspend inline fun <T> galleryRead(request: () -> T): T {
    try {
      return request()
    } catch (error: CancellationException) {
      throw error
    } catch (error: GalleryReadException) {
      throw error
    } catch (error: RecordReadException) {
      throw GalleryReadException(
        when (error.failure) {
          RecordReadFailure.AUTH_REQUIRED -> GalleryReadFailure.AUTH_REQUIRED
          RecordReadFailure.NOT_FOUND -> GalleryReadFailure.NOT_FOUND
          RecordReadFailure.UNAVAILABLE -> GalleryReadFailure.UNAVAILABLE
          else -> GalleryReadFailure.INVALID_RESPONSE
        },
        serverRejectedSession = error.serverRejectedSession,
      )
    } catch (_: IOException) {
      throw GalleryReadException(GalleryReadFailure.UNAVAILABLE)
    } catch (_: Exception) {
      throw GalleryReadException(GalleryReadFailure.INVALID_RESPONSE)
    }
  }

  suspend fun momotalkWeeks(accessToken: String, cursor: String? = null): MomotalkWeeksPage =
    momotalkRead(
      "/api/v1/momotalk/weeks?limit=20",
      accessToken,
      cursor,
      validCursor = ::validMomotalkWeekId,
    ) { page: MomotalkWeeksPage ->
      page.validate()
      check(cursor == null || (page.nextCursor != cursor && page.weeks.all { it.weekId < cursor }))
      page
    }

  suspend fun momotalkRooms(
    accessToken: String,
    weekId: String,
    cursor: String? = null,
  ): MomotalkRoomsPage {
    if (!validMomotalkWeekId(weekId)) throw MomotalkException(MomotalkFailure.INVALID_RESPONSE)
    return momotalkRead(
      "/api/v1/momotalk/weeks/$weekId/rooms?limit=20",
      accessToken,
      cursor,
      validCursor = ::validMomotalkRoomId,
    ) { page: MomotalkRoomsPage ->
      page.validate()
      check(page.week.weekId == weekId)
      check(cursor == null || (page.nextCursor != cursor && page.rooms.all { it.roomId > cursor }))
      page
    }
  }

  suspend fun momotalkRoom(
    accessToken: String,
    weekId: String,
    roomId: String,
  ): MomotalkRoomDetail {
    if (!validMomotalkWeekId(weekId) || !validMomotalkRoomId(roomId))
      throw MomotalkException(MomotalkFailure.INVALID_RESPONSE)
    return momotalkRead(
      "/api/v1/momotalk/weeks/$weekId/rooms/$roomId",
      accessToken,
      contract = "momotalk-room-v4",
    ) { body: JsonObject ->
      // Only old local snapshots may omit the field. A v4 response must explicitly say null.
      check("affectionLeader" in body)
      wireJson.decodeFromJsonElement<MomotalkRoomDetail>(body).also {
        it.validate(requireUrls = true)
        check(it.week.weekId == weekId && it.room.roomId == roomId)
      }
    }
  }

  private suspend inline fun <reified T, R> momotalkRead(
    path: String,
    token: String,
    cursor: String? = null,
    contract: String? = null,
    validCursor: (String) -> Boolean = { false },
    decode: (T) -> R,
  ): R {
    if (!mobileOpaqueValue.matches(token)) throw MomotalkException(MomotalkFailure.AUTH_REQUIRED)
    if (cursor != null && !validCursor(cursor))
      throw MomotalkException(MomotalkFailure.INVALID_RESPONSE)
    try {
      return decode(read<T>(path, token, cursor, contract))
    } catch (error: CancellationException) {
      throw error
    } catch (error: RecordReadException) {
      throw MomotalkException(
        when (error.failure) {
          RecordReadFailure.AUTH_REQUIRED -> MomotalkFailure.AUTH_REQUIRED
          RecordReadFailure.NOT_FOUND -> MomotalkFailure.NOT_FOUND
          RecordReadFailure.UNAVAILABLE -> MomotalkFailure.UNAVAILABLE
          RecordReadFailure.CURSOR_INVALID -> MomotalkFailure.CURSOR_INVALID
          else -> MomotalkFailure.INVALID_RESPONSE
        },
      )
    } catch (_: Exception) {
      throw MomotalkException(MomotalkFailure.INVALID_RESPONSE)
    }
  }

  suspend fun momotalkImage(
    url: String,
    weekId: String,
    roomId: String,
    animated: Boolean = false,
  ): ByteArray {
    if (!validMomotalkImageUrl(url, weekId, roomId, animated))
      throw MomotalkException(MomotalkFailure.INVALID_RESPONSE)
    val expectedType = if (animated) "image/gif" else "image/webp"
    try {
      // The presigned S3 URL is a separate transport; it never receives the mobile session.
      return client
        .prepareGet(url) { header(HttpHeaders.CacheControl, "no-store") }
        .execute { response ->
          if (response.status.value != 200) throw MomotalkException(MomotalkFailure.UNAVAILABLE)
          if (response.contentType()?.withoutParameters()?.toString() != expectedType)
            throw MomotalkException(MomotalkFailure.INVALID_RESPONSE)
          val bytes =
            response.bodyAsChannel().readBuffer((MAX_ATTACHMENT_BYTES + 1).toLong()).readByteArray()
          try {
            withContext(Dispatchers.Default) {
              if (animated) validateMomotalkGif(bytes) else validateAttachmentBytes(bytes)
            }
            bytes
          } catch (error: CancellationException) {
            bytes.fill(0)
            throw error
          } catch (_: Exception) {
            bytes.fill(0)
            throw MomotalkException(MomotalkFailure.INVALID_RESPONSE)
          }
        }
    } catch (error: CancellationException) {
      throw error
    } catch (error: MomotalkException) {
      throw error
    } catch (_: Exception) {
      throw MomotalkException(MomotalkFailure.UNAVAILABLE)
    }
  }

  private fun validateMomotalkGif(bytes: ByteArray) {
    check(bytes.size in 1..MAX_ATTACHMENT_BYTES && bytes.last() == ';'.code.toByte())
    val bounds = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }
    android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    check(
      bounds.outMimeType == "image/gif" &&
        bounds.outWidth in 1..1024 &&
        bounds.outHeight in 1..1536,
    )
  }

  private suspend inline fun <reified T> insightRead(
    path: String,
    token: String,
    cursor: String? = null,
    contract: String? = null,
    validate: (T) -> Unit,
  ): T {
    if (!mobileOpaqueValue.matches(token)) throw InsightsException(InsightsFailure.AUTH_REQUIRED)
    if (cursor != null && !validInsightCursor(cursor))
      throw InsightsException(InsightsFailure.INVALID_RESPONSE)
    try {
      return read<T>(path, token, cursor, contract, insights = true).also(validate)
    } catch (error: CancellationException) {
      throw error
    } catch (error: InsightsException) {
      throw error
    } catch (error: RecordReadException) {
      throw InsightsException(
        when (error.failure) {
          RecordReadFailure.AUTH_REQUIRED -> InsightsFailure.AUTH_REQUIRED
          RecordReadFailure.UNAVAILABLE -> InsightsFailure.UNAVAILABLE
          RecordReadFailure.CURSOR_INVALID -> InsightsFailure.CURSOR_INVALID
          else -> InsightsFailure.INVALID_RESPONSE
        },
      )
    } catch (_: Exception) {
      throw InsightsException(InsightsFailure.INVALID_RESPONSE)
    }
  }

  override fun close() {
    client.close()
    engine.close()
  }

  @Serializable private class RecordPage(val schemaVersion: Int, val items: List<RecordReference>)

  @Serializable private class RecordErrorResponse(val error: RecordErrorBody)

  @Serializable private class RecordErrorBody(val code: String)

  @Serializable private class RecordReference(val recordId: String)

  @Serializable
  private class RecordListResponse(
    val schemaVersion: Int,
    val items: List<RecordListItem>,
    val nextCursor: String? = null,
  )

  @Serializable
  private class RecordListItem(
    val schemaVersion: Int,
    val recordId: String,
    val questionPreview: String,
    val completedAt: String,
    val requester: RecordRequester,
    val participants: List<RecordParticipant>,
    val result: RecordResult,
    val attachmentCount: Int? = null,
    val parentRecordId: String? = null,
    val parentQuestionPreview: String? = null,
    val hasFollowUps: Boolean = false,
  )

  @Serializable private class RecordRequester(val displayName: String, val avatar: RecordAvatarRef)

  @Serializable
  private class RecordAvatarRef(
    val kind: String,
    val url: String? = null,
    val alt: String,
    val fallbackVariant: String,
  )

  @Serializable
  private class RecordDetail(
    val schemaVersion: Int,
    val recordId: String,
    val question: String,
    val completedAt: String? = null,
    val requester: RecordRequester? = null,
    val participants: List<RecordParticipant>,
    val initialOpinions: List<InitialOpinion>,
    val finalProposals: List<FinalProposal>,
    val votes: List<RecordVoteRef>,
    val result: RecordResult,
    val finalDecision: FinalDecision,
    val affection: AffectionRef?,
    val voting: VotingRef? = null,
    val attachments: List<RecordAttachment> = emptyList(),
    val winnerIllustration: JsonElement? = null,
    val parentRecordId: String? = null,
    val parentQuestionPreview: String? = null,
    val hasFollowUps: Boolean = false,
  )

  @Serializable private class RecordParticipant(val slot: String, val displayName: String)

  @Serializable
  private class InitialOpinion(val participant: String, val summary: String, val proposal: String)

  @Serializable
  private class FinalProposal(val participant: String, val title: String, val proposal: String)

  @Serializable
  private class RecordVoteRef(
    val voter: String,
    val candidate: String,
    val reason: String,
    val assessments: List<RecordAssessmentRef>? = null,
  )

  @Serializable
  private class RecordAssessmentRef(
    val candidate: String,
    val entertainment: Int,
    val character: Int,
    val originality: Int,
    val responsiveness: Int,
    val interaction: Int,
    val reason: String,
  ) {
    val total: Int
      get() =
        entertainment * 5 + character * 5 + originality * 4 + responsiveness * 4 + interaction * 2
  }

  @Serializable private class VoteCountRef(val participant: String, val count: Int)

  @Serializable private class VotingRef(val rulesVersion: String, val decidedBy: String)

  @Serializable
  private class RecordResult(
    val winner: String,
    val voteCounts: List<VoteCountRef>? = null,
    val tieBreakApplied: Boolean? = null,
  )

  @Serializable
  private class FinalDecision(
    val winner: String,
    val decision: String,
    val actions: List<String>,
    val caveats: List<String>,
    val victoryMessage: String? = null,
  )

  @Serializable
  private class AffectionRef(
    val status: String,
    val rubricVersion: String,
    val participants: List<AffectionChangeRef>,
  )

  @Serializable
  private class AffectionChangeRef(
    val participant: String,
    val before: Int,
    val questionScore: Int?,
    val appliedDelta: Int,
    val after: Int,
    val reason: String? = null,
    val reasonStatus: String? = null,
  )

  private companion object {
    val PARTICIPANTS = setOf("participant-a", "participant-b", "participant-c")
    val AVATAR_VARIANTS = setOf("cyan", "pink", "lavender")
  }
}
