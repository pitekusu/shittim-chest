package dev.pitekusu.shittim.records

import android.graphics.Bitmap
import androidx.test.ext.junit.runners.AndroidJUnit4
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import java.io.ByteArrayOutputStream
import java.time.Instant
import java.util.Base64
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class DebateAttachmentsClientTest {
  private val request = "11111111-2222-4333-8444-abcdefabcdef"
  private val imageId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
  private val token = "t".repeat(43)
  private val headers = headersOf(HttpHeaders.ContentType, "application/json")
  private val uploads = "https://shittim.pitekusu.dev/api/v1/debate-attachments/uploads"
  private val s3Upload =
    "https://shittim-chest-production-records-memorial-upload-000000000000.s3.ap-northeast-1.amazonaws.com/"
  private val missingAttachment = """{"error":{"code":"ATTACHMENT_NOT_FOUND"}}"""

  private fun source(): ByteArray {
    val bitmap = Bitmap.createBitmap(8, 4, Bitmap.Config.ARGB_8888)
    return try {
      ByteArrayOutputStream().use {
        bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)
        it.toByteArray()
      }
    } finally {
      bitmap.recycle()
    }
  }

  private fun image(bytes: ByteArray) =
    DraftAttachment(imageId, "image/png", bytes.size, attachmentDigest(bytes), 8, 4)

  private fun status(draft: DraftAttachment, state: String = "ready") =
    """{
    "schemaVersion":1,"attachmentId":"$imageId","requestId":"$request","status":"$state",
    "image":{"attachmentId":"$imageId","contentType":"image/png","sizeBytes":${draft.sizeBytes},
      "sha256":"${draft.sha256}","width":8,"height":4}}
    """
      .trimIndent()

  private fun uploadTicket(draft: DraftAttachment, uploadUrl: String = s3Upload): String {
    val checksum =
      Base64.getEncoder()
        .encodeToString(
          draft.sha256.chunked(2).map { it.toInt(16).toByte() }.toByteArray(),
        )
    return """{"schemaVersion":1,"attachmentId":"$imageId","method":"POST","uploadUrl":"$uploadUrl",
      "expiresAt":"${Instant.now().plusSeconds(600)}","fields":{"key":"debate-uploads/synthetic.bin",
      "Content-Type":"image/png","x-amz-checksum-sha256":"$checksum","x-amz-algorithm":"AWS4-HMAC-SHA256",
      "x-amz-credential":"synthetic","x-amz-date":"synthetic","policy":"synthetic","x-amz-signature":"synthetic"}}"""
  }

  @Test
  fun readyOriginalIsNeverUploadedAgain() = runBlocking {
    val draft = image(source())
    var calls = 0
    DebateAttachmentsClient(
        MockEngine { network ->
          calls++
          assertEquals(HttpMethod.Get, network.method)
          assertEquals("$uploads/$imageId", network.url.toString())
          assertEquals("Bearer $token", network.headers[HttpHeaders.Authorization])
          respond(status(draft), HttpStatusCode.OK, headers)
        },
      )
      .use {
        it.prepare(token, request, listOf(draft)) { error("ready image must not read draft bytes") }
      }
    assertEquals(1, calls)
  }

  @Test
  fun ambiguousS3UploadIsCompletedBeforeAnotherUploadAttempt() = runBlocking {
    val draft = image(source())
    val methods = mutableListOf<String>()
    DebateAttachmentsClient(
        MockEngine { network ->
          methods += network.method.value
          if (network.method.value == "GET")
            respond(
              """{"schemaVersion":1,"attachmentId":"$imageId",
        "requestId":"$request","status":"reserved","image":null}""",
              HttpStatusCode.OK,
              headers,
            )
          else {
            assertEquals("$uploads/$imageId/complete", network.url.toString())
            respond(status(draft), HttpStatusCode.OK, headers)
          }
        },
      )
      .use {
        it.prepare(token, request, listOf(draft)) {
          error("completed prior upload must not be replayed")
        }
      }
    assertEquals(listOf("GET", "POST"), methods)
  }

  @Test
  fun followUpUsesParentOnRecordsCallsAndS3GetsNoAppCredentials() = runBlocking {
    val bytes = source()
    val draft = image(bytes)
    val parent = "p".repeat(41) + "-_"
    val expected =
      listOf(
        HttpMethod.Get to "$uploads/$imageId?parentRecordId=$parent",
        HttpMethod.Post to "$uploads?parentRecordId=$parent",
        HttpMethod.Post to s3Upload,
        HttpMethod.Post to "$uploads/$imageId/complete?parentRecordId=$parent",
      )
    var calls = 0
    DebateAttachmentsClient(
        MockEngine { network ->
          assertEquals(expected.getOrNull(calls), network.method to network.url.toString())
          assertEquals(
            if (calls == 2) null else "Bearer $token",
            network.headers[HttpHeaders.Authorization],
          )
          when (++calls) {
            1 -> respond(missingAttachment, HttpStatusCode.NotFound, headers)
            2 -> respond(uploadTicket(draft), HttpStatusCode.OK, headers)
            3 -> {
              assertNull(network.headers[HttpHeaders.Cookie])
              respond("", HttpStatusCode.NoContent)
            }
            4 -> respond(status(draft), HttpStatusCode.OK, headers)
            else -> error("unexpected automatic replay")
          }
        },
      )
      .use { it.prepare(token, request, listOf(draft), parent) { bytes.copyOf() } }
    assertEquals(4, calls)
  }

  @Test
  fun uploadTicketWithEncodedSlashDoesNotReadOrSendTheImage() = runBlocking {
    val draft = image(source())
    val engine = MockEngine { network ->
      when (network.url.toString()) {
        "$uploads/$imageId" -> respond(missingAttachment, HttpStatusCode.NotFound, headers)
        uploads -> respond(uploadTicket(draft, "$s3Upload%2F"), HttpStatusCode.OK, headers)
        else -> throw AssertionError("unexpected request after rejecting the ticket")
      }
    }
    DebateAttachmentsClient(engine).use {
      try {
        it.prepare(token, request, listOf(draft)) {
          throw AssertionError("invalid upload ticket must not read draft bytes")
        }
        fail("expected invalid upload ticket")
      } catch (error: DebateRequestException) {
        assertEquals(DebateFailure.INVALID_RESPONSE, error.failure)
      }
    }
    assertEquals(2, engine.requestHistory.size)
  }

  @Test
  fun expiredReservationDoesNotReadOrSendTheImage() = runBlocking {
    val draft = image(source())
    DebateAttachmentsClient(
        MockEngine {
          respond(
            """{"schemaVersion":1,"attachmentId":"$imageId",
      "requestId":"$request","status":"expired","image":null}""",
            HttpStatusCode.OK,
            headers,
          )
        },
      )
      .use {
        try {
          it.prepare(token, request, listOf(draft)) { error("expired image must not be sent") }
          fail("expired reservation")
        } catch (error: DebateRequestException) {
          assertEquals(DebateFailure.ATTACHMENT_EXPIRED, error.failure)
        }
      }
  }
}
