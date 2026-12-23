package dev.pitekusu.shittim.records

import androidx.test.ext.junit.runners.AndroidJUnit4
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.OutgoingContent
import io.ktor.http.headersOf
import io.ktor.utils.io.readBuffer
import java.io.IOException
import kotlinx.coroutines.runBlocking
import kotlinx.io.readByteArray
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class DebateRequestsClientTest {
  private val id = "11111111-2222-4333-8444-abcdefabcdef"
  private val token = "t".repeat(43)
  private val operation = "99999999-2222-4333-8444-abcdefabcdef"
  private val attempt = "a".repeat(64)
  private val headers = headersOf(HttpHeaders.ContentType, "application/json")

  private fun receipt(status: String = "queued") =
    """{"requestId":"$id","question":"架空の相談","status":"$status","phase":null,"createdAt":"2026-10-04T00:00:00Z","updatedAt":"2026-10-04T00:00:00Z","recordId":null,"errorCode":null}"""

  @Test
  fun onlyRechargeRejectionsUseTheServersBoundedRetryAfter() =
    runBlocking<Unit> {
      for ((seconds, expected) in
        listOf(
          "1" to DebateFailure.Recharging(1),
          "86400" to DebateFailure.Recharging(86400),
          "86401" to DebateFailure.Recharging(86401),
          "2678400" to DebateFailure.Recharging(2678400),
          "0" to DebateFailure.INVALID_RESPONSE,
          "2678401" to DebateFailure.INVALID_RESPONSE,
          "bogus" to DebateFailure.INVALID_RESPONSE,
          null to DebateFailure.INVALID_RESPONSE,
        )) {
        var posts = 0
        DebateRequestsClient(
            MockEngine {
              posts++
              respond(
                """{"error":{"code":"DEBATE_RECHARGING"}}""",
                HttpStatusCode.TooManyRequests,
                if (seconds == null) headers
                else
                  headersOf(
                    HttpHeaders.ContentType to listOf("application/json"),
                    HttpHeaders.RetryAfter to listOf(seconds),
                  ),
              )
            },
          )
          .use { client ->
            try {
              client.submit(token, id, "架空の相談")
              fail("accepted")
            } catch (error: DebateRequestException) {
              assertEquals(expected, error.failure)
            }
          }
        assertEquals(1, posts)
      }
    }

  @Test
  fun rechargeCountdownReleasesOnlyWhenTheServerIntervalHasElapsed() {
    assertEquals(31, rechargeDaysLeft(31 * 86_400_000L))
    assertEquals(2, rechargeDaysLeft(86_400_001L))
    assertEquals(1, rechargeDaysLeft(86_400_000L))
    assertEquals(1, rechargeDaysLeft(1L))
    assertNull(rechargeDaysLeft(0L))
    assertNull(rechargeDaysLeft(-1L))
  }

  @Test
  fun nativePostHasOneShotJsonAndOnlySameOriginBearer() = runBlocking {
    var calls = 0
    DebateRequestsClient(
        MockEngine { request ->
          calls++
          assertEquals(
            "https://shittim.pitekusu.dev/api/v1/debate-requests",
            request.url.toString(),
          )
          assertEquals("Bearer $token", request.headers[HttpHeaders.Authorization])
          assertFalse(request.headers.contains(HttpHeaders.Cookie))
          assertEquals("no-store", request.headers[HttpHeaders.CacheControl])
          assertEquals("debate-follow-up-images-v1", request.headers["X-Records-Contract"])
          val content = request.body as OutgoingContent.ReadChannelContent
          val body = content.readFrom().readBuffer().readByteArray().decodeToString()
          assertTrue(body.contains(id))
          assertTrue(body.contains("架空の相談"))
          assertFalse(body.contains("parentRecordId"))
          respond(receipt(), HttpStatusCode.Accepted, headers)
        },
      )
      .use { client -> assertEquals("queued", client.submit(token, id, "架空の相談").status) }
    assertEquals(1, calls)
  }

  @Test
  fun followUpPostBindsParentAndOrderedImagesAndRejectsMismatchedReceipt() =
    runBlocking<Unit> {
      val parent = "p".repeat(43)
      val first = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
      val second = "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee"
      val attachments = listOf(first, second)
      var calls = 0
      DebateRequestsClient(
          MockEngine { request ->
            val content = request.body as OutgoingContent.ReadChannelContent
            val body = content.readFrom().readBuffer().readByteArray().decodeToString()
            assertEquals(
              """{"requestId":"$id","question":"架空の相談","attachmentIds":["$first","$second"],"parentRecordId":"$parent"}""",
              body,
            )
            val receivedParent = if (++calls == 2) "v".repeat(43) else parent
            val receivedImages =
              if (calls == 3) """["$second","$first"]""" else """["$first","$second"]"""
            respond(
              receipt().dropLast(1) +
                ""","attachmentIds":$receivedImages,"parentRecordId":"$receivedParent"}""",
              HttpStatusCode.Accepted,
              headers,
            )
          },
        )
        .use { client ->
          val accepted = client.submit(token, id, "架空の相談", attachments, parent)
          assertEquals(parent, accepted.parentRecordId)
          assertEquals(attachments, accepted.attachmentIds)
          repeat(2) {
            try {
              client.submit(token, id, "架空の相談", attachments, parent)
              fail("mismatched receipt accepted")
            } catch (error: DebateRequestException) {
              assertEquals(DebateFailure.INVALID_RESPONSE, error.failure)
            }
          }
        }
    }

  @Test
  fun submissionFailuresRemainDifferentFromMissingRequest() = runBlocking {
    val responses =
      listOf(
        HttpStatusCode.Forbidden to "DEBATE_START_REAUTH_REQUIRED",
        HttpStatusCode.TooManyRequests to "DEBATE_QUEUE_FULL",
        HttpStatusCode.Conflict to "ATTACHMENT_NOT_READY",
        HttpStatusCode.NotFound to "DEBATE_REQUEST_NOT_FOUND",
      )
    var calls = 0
    DebateRequestsClient(
        MockEngine {
          val (status, code) = responses[calls++]
          respond(
            """{"schemaVersion":1,"error":{"code":"$code","requestId":"synthetic"}}""",
            status,
            headers,
          )
        },
      )
      .use { client ->
        try {
          client.submit(token, id, "架空の相談")
          fail("legacy token accepted")
        } catch (error: DebateRequestException) {
          assertEquals(DebateFailure.REAUTH_REQUIRED, error.failure)
        }
        try {
          client.submit(token, id, "架空の相談")
          fail("queue ignored")
        } catch (error: DebateRequestException) {
          assertEquals(DebateFailure.QUEUE_FULL, error.failure)
        }
        try {
          client.submit(token, id, "架空の相談")
          fail("unready attachment accepted")
        } catch (error: DebateRequestException) {
          assertEquals(DebateFailure.ATTACHMENT_NOT_READY, error.failure)
        }
        assertNull(client.find(token, id))
      }
    assertEquals(4, calls)
  }

  @Test
  fun malformedOrMismatchedResponsesAreNotTrustedAndUnicodeLimitCountsCodepoints() = runBlocking {
    assertTrue(validDebateQuestion("😀".repeat(1000)))
    assertFalse(validDebateQuestion("😀".repeat(1001)))
    assertFalse(validDebateQuestion(" \n "))
    assertFalse(validDebateQuestion("\uD800"))
    var calls = 0
    DebateRequestsClient(
        MockEngine {
          calls++
          respond(receipt().replace(id, "99999999-2222-4333-8444-abcdefabcdef"), headers = headers)
        },
      )
      .use { client ->
        try {
          client.submit(token, id, "架空の相談")
          fail("mismatched receipt")
        } catch (error: DebateRequestException) {
          assertEquals(DebateFailure.INVALID_RESPONSE, error.failure)
        }
      }
    assertEquals(1, calls)
  }

  @Test
  fun onlyDefinitiveAuthenticationOrGuildDenialInvalidatesTheSession() =
    runBlocking<Unit> {
      for ((status, code, expected) in
        listOf(
          Triple(
            HttpStatusCode.Unauthorized,
            "AUTHENTICATION_REQUIRED",
            DebateFailure.AUTH_REQUIRED,
          ),
          Triple(
            HttpStatusCode.Forbidden,
            "GUILD_MEMBERSHIP_REQUIRED",
            DebateFailure.AUTH_REQUIRED,
          ),
          Triple(HttpStatusCode.Forbidden, "CHANNEL_PERMISSION_REQUIRED", DebateFailure.FORBIDDEN),
          Triple(
            HttpStatusCode.Forbidden,
            "DEBATE_START_REAUTH_REQUIRED",
            DebateFailure.REAUTH_REQUIRED,
          ),
        )) {
        DebateRequestsClient(
            MockEngine {
              respond(
                """{"schemaVersion":1,"error":{"code":"$code","requestId":"synthetic"}}""",
                status,
                headers,
              )
            },
          )
          .use { client ->
            try {
              client.submit(token, id, "架空の相談")
              fail("denial accepted")
            } catch (error: DebateRequestException) {
              assertEquals(expected, error.failure)
            }
          }
      }
    }

  @Test
  fun controlPostAndOperationLookupUseTheBoundAttemptAndOneShotBody() = runBlocking {
    var calls = 0
    DebateRequestsClient(
        MockEngine { request ->
          calls++
          assertEquals("Bearer $token", request.headers[HttpHeaders.Authorization])
          assertFalse(request.headers.contains(HttpHeaders.Cookie))
          assertEquals("no-store", request.headers[HttpHeaders.CacheControl])
          if (calls == 1) {
            assertEquals("POST", request.method.value)
            assertEquals("/api/v1/debate-requests/$id/cancel", request.url.encodedPath)
            val body =
              (request.body as OutgoingContent.ReadChannelContent)
                .readFrom()
                .readBuffer()
                .readByteArray()
                .decodeToString()
            assertEquals("""{"operationId":"$operation","attemptToken":"$attempt"}""", body)
          } else {
            assertEquals("GET", request.method.value)
            assertEquals(
              "/api/v1/debate-requests/$id/operations/$operation",
              request.url.encodedPath,
            )
          }
          respond(
            """{"operationId":"$operation","action":"cancel","status":"accepted","errorCode":null,"request":${receipt()}}""",
            HttpStatusCode.Accepted,
            headers,
          )
        },
      )
      .use { client ->
        assertEquals("accepted", client.control(token, id, "cancel", operation, attempt).status)
        assertEquals(operation, client.findControl(token, id, operation)?.operationId)
      }
    assertEquals(2, calls)
  }

  @Test
  fun controlTransportFailureDoesNotReplayAndMismatchedOperationIsRejected() =
    runBlocking<Unit> {
      var calls = 0
      DebateRequestsClient(
          MockEngine {
            calls++
            throw IOException("synthetic_connection_failure")
          },
        )
        .use { client ->
          try {
            client.control(token, id, "cancel", operation, attempt)
            fail("transport accepted")
          } catch (error: DebateRequestException) {
            assertEquals(DebateFailure.UNAVAILABLE, error.failure)
          }
        }
      assertEquals(1, calls)
      DebateRequestsClient(
          MockEngine {
            respond(
              """{"operationId":"$id","action":"retry","status":"completed","request":${receipt()}}""",
              headers = headers,
            )
          },
        )
        .use { client ->
          try {
            client.control(token, id, "cancel", operation, attempt)
            fail("mismatched operation accepted")
          } catch (error: DebateRequestException) {
            assertEquals(DebateFailure.INVALID_RESPONSE, error.failure)
          }
        }
    }

  @Test
  fun pendingOperationLookupDistinguishesMissingFromPermissionDenial() =
    runBlocking<Unit> {
      var calls = 0
      DebateRequestsClient(
          MockEngine {
            val missing = calls++ == 0
            respond(
              """{"error":{"code":"${if (missing) "DEBATE_OPERATION_NOT_FOUND" else "DEBATE_CONTROL_REAUTH_REQUIRED"}"}}""",
              if (missing) HttpStatusCode.NotFound else HttpStatusCode.Forbidden,
              headers,
            )
          },
        )
        .use { client ->
          assertNull(client.findControl(token, id, operation))
          try {
            client.control(token, id, "retry", operation, attempt)
            fail("permission denial accepted")
          } catch (error: DebateRequestException) {
            assertEquals(DebateFailure.REAUTH_REQUIRED, error.failure)
          }
        }
    }
}
