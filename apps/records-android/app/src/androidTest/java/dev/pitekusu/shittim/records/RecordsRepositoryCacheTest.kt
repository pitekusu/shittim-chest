package dev.pitekusu.shittim.records

import android.content.Context
import android.content.ContextWrapper
import android.graphics.Bitmap
import androidx.lifecycle.ViewModelStore
import androidx.room3.Room
import androidx.sqlite.driver.AndroidSQLiteDriver
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.pitekusu.shittim.records.auth.MobileAuthClient
import dev.pitekusu.shittim.records.auth.MobileSessionModel
import dev.pitekusu.shittim.records.auth.SessionState
import dev.pitekusu.shittim.records.auth.StoredToken
import dev.pitekusu.shittim.records.storage.CachedRecordPart
import dev.pitekusu.shittim.records.storage.EncryptedRecordImageStore
import dev.pitekusu.shittim.records.storage.EncryptedRecordRow
import dev.pitekusu.shittim.records.storage.EncryptedRecordStore
import dev.pitekusu.shittim.records.storage.EncryptedRecordsDatabase
import dev.pitekusu.shittim.records.storage.KeystorePrivateKeyStore
import dev.pitekusu.shittim.records.storage.RecordCacheAccount
import dev.pitekusu.shittim.records.storage.RecordDataKeyProtector
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.time.Instant
import java.util.Base64
import java.util.UUID
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class RecordsRepositoryCacheTest {
  private val accountId = "u".repeat(43)
  private val firstId = "a".repeat(43)
  private val secondId = "b".repeat(43)
  private lateinit var app: Context
  private lateinit var privateContext: Context
  private lateinit var directory: File
  private lateinit var databaseName: String
  private lateinit var database: EncryptedRecordsDatabase
  private lateinit var privateKeys: KeystorePrivateKeyStore
  private lateinit var store: EncryptedRecordStore
  private var activeAccountId = accountId

  @Before
  fun setUp() = runBlocking {
    app = InstrumentationRegistry.getInstrumentation().targetContext
    directory =
      Files.createTempDirectory(app.noBackupFilesDir.toPath(), "repo-cache-test-").toFile()
    privateContext =
      object : ContextWrapper(app) {
        override fun getNoBackupFilesDir(): File = directory

        override fun getPackageName(): String = "${app.packageName}.test.${UUID.randomUUID()}"
      }
    privateKeys = KeystorePrivateKeyStore(privateContext)
    databaseName = "repo-cache-test-${UUID.randomUUID()}.db"
    database = openDatabase()
    store = EncryptedRecordStore(database, RecordDataKeyProtector(privateKeys))
    activeAccountId = accountId
    RecordCacheAccount.lock.withLock {
      RecordCacheAccount(privateContext, privateKeys, database).activate(accountId)
    }
  }

  @After
  fun tearDown() {
    database.close()
    privateKeys.clear()
    app.deleteDatabase(databaseName)
    directory.deleteRecursively()
  }

  private fun image(width: Int, height: Int, format: Bitmap.CompressFormat): ByteArray {
    val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
    return try {
      ByteArrayOutputStream().use {
        check(bitmap.compress(format, 100, it))
        it.toByteArray()
      }
    } finally {
      bitmap.recycle()
    }
  }

  @Test
  fun wifiFetchesEveryPageAndCopyAndResumesAfterDisconnectWithoutDownloadingSavedImages() =
    runBlocking {
      val stamp = "2026-10-18T09:00:00.000001Z"
      val expiry = Instant.now().plusSeconds(600)
      val host =
        "https://shittim-chest-production-records-media-${"123456" + "789012"}.s3.ap-northeast-1.amazonaws.com"
      val ids =
        List(27) { i ->
          Base64.getUrlEncoder()
            .withoutPadding()
            .encodeToString(
              "$stamp#${i.toString(16).padStart(32, '0')}".toByteArray(),
            )
        }
      val thumb = image(768, 355, Bitmap.CompressFormat.WEBP_LOSSLESS)
      val original = image(1792, 828, Bitmap.CompressFormat.PNG)
      val images = EncryptedRecordImageStore(privateContext, RecordDataKeyProtector(privateKeys))
      images.saveGallery(accountId, ids[0], true, thumb)
      images.saveGallery(accountId, ids[1], false, original)
      val headers = headersOf(HttpHeaders.ContentType, "application/json")
      val token = "t".repeat(43)
      val batches = mutableListOf<List<String>>()
      val originals = mutableListOf<String>()
      var wifi = true
      var pages = 0
      var saves = 0
      fun page(cards: List<String>, next: String) =
        """{"schemaVersion":1,"contract":"gallery-collection-v1",
      "items":[${cards.joinToString(",") { id ->
        val student = if (id == ids.last()) secondId else firstId
        """{"cardId":"$id","studentId":"$student","studentName":"架空","schoolName":"架空学園","rarity":4,
          "postedAt":"$stamp","performer":"participant-a","collector":null,"isMine":false,
          "thumbnailReady":${id != ids.last()}}"""
      }}],"nextCursor":$next}"""
      suspend fun pass() {
        val api = MockEngine { request ->
          assertTrue("no further request on mobile", wifi)
          val path = request.url.encodedPath
          if (path.startsWith("/api/"))
            assertEquals("Bearer $token", request.headers[HttpHeaders.Authorization])
          else assertNull(request.headers[HttpHeaders.Authorization])
          when {
            path == "/api/v1/gallery/roster" ->
              respond(
                """{"schemaVersion":1,"items":[
            {"studentId":"$firstId","studentName":null,"schoolName":null,"rarity":4},
            {"studentId":"$secondId","studentName":null,"schoolName":null,"rarity":4}]}""",
                headers = headers,
              )
            path == "/api/v1/gallery" -> {
              pages++
              val json =
                if (request.url.parameters["cursor"] == null)
                  page(ids.take(25), """"cursor.signature"""")
                else page(ids.drop(25), "null")
              respond(json, headers = headers)
            }
            path == "/api/v1/gallery/thumbnails" -> {
              val batch = request.url.parameters["ids"]!!.split(",")
              batches.add(batch)
              val items =
                batch.joinToString(",") { id ->
                  val url =
                    "$host/student-gacha/thumbnails/v1/${galleryDrawId(id)}/${"a".repeat(64)}.webp"
                  """{"cardId":"$id","url":"$url","expiresAt":"$expiry"}"""
                }
              respond("""{"schemaVersion":1,"items":[$items]}""", headers = headers)
            }
            path.endsWith("/original") -> {
              val id = path.removeSuffix("/original").substringAfterLast('/')
              originals.add(id)
              val url = "$host/student-gacha/results/${galleryDrawId(id)}.png"
              if (id == ids[2] && originals.count { it == id } == 1)
                respond("", HttpStatusCode.ServiceUnavailable)
              else
                respond(
                  """{"schemaVersion":1,"url":"$url","expiresAt":"$expiry"}""",
                  headers = headers,
                )
            }
            path.endsWith(".webp") ->
              respond(thumb, headers = headersOf(HttpHeaders.ContentType, "image/webp"))
            path.endsWith(".png") ->
              respond(original, headers = headersOf(HttpHeaders.ContentType, "image/png"))
            else -> error("unexpected_gallery_request")
          }
        }
        repository(api).use { records ->
          records.downloadGallery(
            token,
            accountId,
            openedAt = 1L,
            checkWifi = { if (!wifi) throw RecordReadException(RecordReadFailure.UNAVAILABLE) },
            onSaved = { if (++saves == 26) wifi = false },
          )
        }
      }
      // No foreground request completed. The worker builds the whole index before loading images.
      assertReadFailure(RecordReadFailure.UNAVAILABLE) { pass() }
      assertEquals(listOf(24, 1), batches.map { it.size })
      assertEquals(ids.drop(1).dropLast(1), batches.flatten())
      assertEquals(listOf(ids.first()), originals)
      assertEquals(ids, images.readGalleryIndex(accountId)!!.cards.map { it.cardId })
      wifi = true
      assertReadFailure(RecordReadFailure.UNAVAILABLE) { pass() }
      assertArrayEquals(original, images.readGallery(accountId, ids.last(), false))
      assertNull(images.readGallery(accountId, ids.last(), true))
      assertNull(images.readGallery(accountId, ids[2], false))
      pass()
      // Reopening an already saved gallery needs no image, ticket or extra index requests.
      repository().use { it.downloadGallery(token, accountId, 1L, {}, { fail("unexpected_save") }) }
      assertEquals(2, pages)
      assertEquals(2, batches.size)
      assertEquals(ids.filterNot { it == ids[1] } + ids[2], originals)
      assertEquals(51, saves)
      assertEquals(emptyList<String>(), images.missingGalleryImages(accountId, ids, false))
      assertArrayEquals(thumb, images.readGallery(accountId, ids[25], true))
      assertArrayEquals(original, images.readGallery(accountId, ids[2], false))
    }

  @Test
  fun wifiJobSeesNewCardsAndRechecksWifiBetweenTicketAndImage() = runBlocking {
    val stamp = "2026-10-18T09:00:00.000001Z"
    val roster = GalleryRosterResponse(1, listOf(GalleryRosterEntry(firstId, null, null, 4)))
    val cards =
      listOf("a", "b").map { draw ->
        val id =
          Base64.getUrlEncoder()
            .withoutPadding()
            .encodeToString("$stamp#${draw.repeat(32)}".toByteArray())
        GalleryCard(
          id,
          firstId,
          "架空",
          "架空学園",
          4,
          Instant.parse(stamp),
          GalleryPerformer.Plana,
          null,
          isMine = false,
          thumbnailReady = false,
        )
      }
    val images = EncryptedRecordImageStore(privateContext, RecordDataKeyProtector(privateKeys))
    images.saveGalleryIndex(accountId, StudentCollection(roster, cards.take(1)))
    var wifi = true
    val tickets = mutableListOf<String>()
    val host =
      "https://shittim-chest-production-records-media-${"123456" + "789012"}.s3.ap-northeast-1.amazonaws.com"
    val bytes = image(1792, 828, Bitmap.CompressFormat.PNG)
    val firstRequest = CompletableDeferred<Unit>()
    val release = CompletableDeferred<Unit>()
    val api = MockEngine { request ->
      assertTrue(wifi)
      val path = request.url.encodedPath
      if (path.endsWith("/original")) {
        val id = path.removeSuffix("/original").substringAfterLast('/')
        tickets.add(id)
        if (id == cards.last().cardId) wifi = false
        val url = "$host/student-gacha/results/${galleryDrawId(id)}.png"
        respond(
          """{"schemaVersion":1,"url":"$url","expiresAt":"${Instant.now().plusSeconds(600)}"}""",
          headers = headersOf(HttpHeaders.ContentType, "application/json"),
        )
      } else {
        firstRequest.complete(Unit)
        release.await()
        respond(bytes, headers = headersOf(HttpHeaders.ContentType, "image/png"))
      }
    }
    withTimeout(10_000) {
      val download = async {
        repository(api).use { records ->
          assertReadFailure(RecordReadFailure.UNAVAILABLE) {
            records.downloadGallery(
              "t".repeat(43),
              accountId,
              1L,
              { if (!wifi) throw RecordReadException(RecordReadFailure.UNAVAILABLE) },
              {},
            )
          }
        }
      }
      firstRequest.await()
      val viewer =
        async(start = CoroutineStart.UNDISPATCHED) {
          withGalleryOriginal(cards.first().cardId) {
            images.readGallery(accountId, cards.first().cardId, false)
          }
        }
      assertTrue(viewer.isActive)
      repository().use { foreground ->
        foreground.withGalleryStore(accountId) {
          it.saveGalleryIndex(accountId, StudentCollection(roster, cards))
        }
      }
      release.complete(Unit)
      download.await()
      assertArrayEquals(bytes, viewer.await())
    }
    assertEquals(cards.map { it.cardId }, tickets)
    assertNull(images.readGallery(accountId, cards.last().cardId, false))
  }

  @Test
  fun galleryDownloadsSurviveReopenWithoutHttpAndRequireTheCurrentOwnerAndPermit() = runBlocking {
    val expiry = Instant.ofEpochSecond(Instant.now().epochSecond + 600)
    var stored = StoredToken("t".repeat(43), expiry)
    val headers = headersOf(HttpHeaders.ContentType, "application/json")
    val auth =
      MobileAuthClient(
        MockEngine {
          respond(
            """{"schemaVersion":1,"isAdmin":false,"cacheAccountId":"$accountId","expiresAt":"$expiry",
        "user":{"displayName":"架空の利用者","avatar":{"kind":"placeholder","alt":"架空","fallbackVariant":"cyan"}}}""",
            headers = headers,
          )
        },
      )
    val offlineAuth = MobileAuthClient(MockEngine { throw IOException("offline") })
    val models = ViewModelStore()
    val stamp = "2026-10-18T09:00:00.000001Z"
    val draw = "a".repeat(32)
    fun cardId(drawId: String) =
      Base64.getUrlEncoder().withoutPadding().encodeToString("$stamp#$drawId".toByteArray())
    val id = cardId(draw)
    val other = cardId("b".repeat(32))
    val host =
      "shittim-chest-production-records-media-${"123456" + "789012"}.s3.ap-northeast-1.amazonaws.com"
    val thumb = "https://$host/student-gacha/thumbnails/v1/$draw/${"a".repeat(64)}.webp"
    val original = "https://$host/student-gacha/results/$draw.png"
    val webp = image(768, 355, Bitmap.CompressFormat.WEBP_LOSSLESS)
    val png = image(1792, 828, Bitmap.CompressFormat.PNG)
    var failRefresh = false
    var partialShown = false
    val api = MockEngine { request ->
      when (request.url.encodedPath) {
        "/api/v1/gallery/roster" ->
          respond(
            """{"schemaVersion":1,"items":[
          {"studentId":"$firstId","studentName":null,"schoolName":null,"rarity":4}]}""",
            headers = headers,
          )
        "/api/v1/gallery" ->
          if (request.url.parameters["cursor"] != null) {
            respond("", HttpStatusCode.ServiceUnavailable)
          } else {
            val cursor = if (failRefresh) """"cursor.signature"""" else "null"
            val item =
              if (failRefresh) ""
              else
                """{"cardId":"$id","studentId":"$firstId","studentName":"架空の生徒",
            "schoolName":"架空学園","rarity":4,"postedAt":"$stamp","performer":"participant-a",
            "collector":null,"isMine":false,"thumbnailReady":true}"""
            respond(
              """{"schemaVersion":1,"contract":"gallery-collection-v1","items":[$item],"nextCursor":$cursor}""",
              headers = headers,
            )
          }
        "/api/v1/gallery/thumbnails" ->
          if (request.url.parameters["ids"] == other) {
            check(partialShown)
            respond("", HttpStatusCode.ServiceUnavailable)
          } else {
            assertEquals(id, request.url.parameters["ids"])
            respond(
              """{"schemaVersion":1,"items":[{"cardId":"$id","url":"$thumb","expiresAt":"$expiry"}]}""",
              headers = headers,
            )
          }
        "/api/v1/gallery/$id/original" ->
          respond(
            """{"schemaVersion":1,"url":"$original","expiresAt":"$expiry"}""",
            headers = headers,
          )
        else ->
          when (request.url.toString()) {
            thumb -> respond(webp, headers = headersOf(HttpHeaders.ContentType, "image/webp"))
            original -> respond(png, headers = headersOf(HttpHeaders.ContentType, "image/png"))
            else -> error("unexpected_gallery_request")
          }
      }
    }
    try {
      withContext(Dispatchers.Main) {
        val session =
          MobileSessionModel(
            auth,
            { stored },
            { stored = it },
            {},
            {},
            {},
            { false },
            {},
            {},
            {},
          )
        models.put("session", session)
        withTimeout(5_000) { session.state.first { it is SessionState.SignedIn } }
        val runtime = RecordsRuntime(session = session)
        val permit = requireNotNull(session.cachePermit.value)
        repository().use { records ->
          requireNotNull(
              createStudentGallery(runtime, accountId, permit, records, { true }) {
                RecordsReadClient(api)
              },
            )
            .use { gallery ->
              assertNull(gallery.cachedCollection())
              assertEquals(id, gallery.loadCollection().cards.single().cardId)
              assertArrayEquals(webp, gallery.loadThumbnails(listOf(id))[id])
              assertArrayEquals(png, gallery.loadOriginal(id))
              val mixed =
                gallery.loadThumbnails(listOf(id, other)) { cached ->
                  assertArrayEquals(webp, cached[id])
                  partialShown = true
                }
              assertTrue(partialShown)
              assertArrayEquals(webp, mixed[id])
              failRefresh = true
              try {
                gallery.loadCollection()
                fail("expected incomplete refresh")
              } catch (error: GalleryReadException) {
                assertEquals(GalleryReadFailure.UNAVAILABLE, error.failure)
              }
            }
        }
        runtime.deactivate()
        models.clear()
        val offline =
          MobileSessionModel(offlineAuth, { stored }, {}, {}, {}, {}, { false }, {}, {}, {})
        models.put("offline", offline)
        withTimeout(5_000) { offline.state.first { it == SessionState.Unavailable } }
        val reopened = RecordsRuntime(session = offline)
        repository().use { records ->
          requireNotNull(
              createStudentGallery(
                reopened,
                accountId,
                offline.cachePermit.value,
                records,
                { false },
              ) {
                error("offline_must_not_open_http_client")
              },
            )
            .use { gallery ->
              assertEquals("架空の生徒", gallery.cachedCollection()!!.entries.single().studentName)
              assertArrayEquals(webp, gallery.loadThumbnails(listOf(id, other))[id])
              assertArrayEquals(png, gallery.loadOriginal(id))
              RecordCacheAccount.lock.withLock {
                RecordCacheAccount(privateContext, privateKeys, database).activate(secondId)
              }
              assertNull(gallery.cachedCollection())
              assertEquals(emptyMap<String, ByteArray>(), gallery.loadThumbnails(listOf(id)))
              reopened.deactivate()
              try {
                gallery.cachedCollection()
                fail("expected revoked permit")
              } catch (error: GalleryReadException) {
                assertEquals(GalleryReadFailure.AUTH_REQUIRED, error.failure)
              }
            }
        }
      }
    } finally {
      withContext(Dispatchers.Main) { models.clear() }
      auth.close()
      offlineAuth.close()
    }
  }

  @Test
  fun discordUuid5OriginalAndMetadataRemainReadableAfterOfflineReopen() = runBlocking {
    val discordId = "11111111-2222-5333-8444-abcdefabcdef"
    val bitmap = Bitmap.createBitmap(24, 16, Bitmap.Config.ARGB_8888)
    val bytes =
      try {
        ByteArrayOutputStream().use {
          bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)
          it.toByteArray()
        }
      } finally {
        bitmap.recycle()
      }
    val image =
      RecordAttachment(discordId, "image/png", bytes.size, attachmentDigest(bytes), 24, 16)
    saveDetail(
      firstId,
      RecordPreview("架空のDiscord画像付き議題", "架空の結論", "架空の参加者", attachments = listOf(image)),
    )
    RecordCacheAccount.lock.withLock {
      EncryptedRecordImageStore(privateContext, RecordDataKeyProtector(privateKeys))
        .save(accountId, firstId, image, bytes)
    }
    repeat(2) {
      // The reader's MockEngine rejects every HTTP call: reopening must use authenticated local
      // data only.
      repository().use { records ->
        val cached = records.cachedRecord(accountId, firstId)!!.attachments.single()
        assertEquals(discordId, cached.attachmentId)
        assertNull(cached.url)
        assertArrayEquals(bytes, records.cachedAttachment(accountId, firstId, cached))
      }
    }
  }

  @Test
  fun completeIdsRequireBothPartsWithoutReadingTheirPlaintextAndHonorAuthorization() = runBlocking {
    saveList(entry(firstId))
    RecordCacheAccount.lock.withLock {
      store.save(accountId, secondId, CachedRecordPart.DETAIL, byteArrayOf(1))
    }
    repository().use { records ->
      assertEquals(emptySet<String>(), records.cachedCompleteRecordIds(accountId))
      RecordCacheAccount.lock.withLock {
        // A presence check must not parse or unwrap the body at all.
        store.save(accountId, firstId, CachedRecordPart.DETAIL, byteArrayOf(1))
      }
      assertEquals(setOf(firstId), records.cachedCompleteRecordIds(accountId))
      activeAccountId = ""
      assertReadFailure(RecordReadFailure.AUTH_REQUIRED) {
        records.cachedCompleteRecordIds(accountId)
      }
    }
  }

  @Test
  fun recentStageSortsSavedSummariesAndPublishesBeforeAvatarDecryption() = runBlocking {
    val source = avatarSource("https://media.example.invalid/avatar")
    val newest = Instant.parse("2026-09-24T00:00:00Z")
    val entries =
      (1..14).map { index ->
        entry(
          index.toString().padStart(43, 'a'),
          avatar = RecordAvatar("https://media.example.invalid/avatar", "cyan"),
          completedAt = newest.plusSeconds(index.toLong()),
        )
      }
    entries.forEach { saveList(it) }
    RecordCacheAccount.lock.withLock {
      // An undecodable saved icon proves the initial summaries do not wait for icon decryption.
      store.save(accountId, "avatar-$source-legacy", CachedRecordPart.AVATAR, byteArrayOf(1))
    }
    repository().use { records ->
      val snapshots = mutableListOf<List<RecordListEntry>>()
      assertReadFailure(RecordReadFailure.STORAGE_UNAVAILABLE) {
        records.cachedRecords(accountId) { recent, total ->
          assertEquals(14, total)
          snapshots += recent
        }
      }
      val initial = snapshots.single()
      assertEquals(
        entries.takeLast(12).asReversed().map { it.recordId },
        initial.map { it.recordId },
      )
      initial.forEach {
        assertNull(it.requesterAvatar.url)
        assertNull(it.requesterAvatar.bytes)
      }
      activeAccountId = ""
      assertReadFailure(RecordReadFailure.AUTH_REQUIRED) {
        records.cachedRecords(accountId) { _, _ -> fail("unauthorized recent summaries") }
      }
    }
  }

  @Test
  fun legacyOfflineListsDeriveImageCountsOncePerMemoWithoutAnyNetworkRequest() = runBlocking {
    saveList(entry(firstId), schemaVersion = 1)
    saveList(entry(secondId), schemaVersion = 1)
    saveDetail(
      firstId,
      RecordPreview(
        "架空の画像付き議題",
        "架空の結論",
        "アロナ",
        attachments = DemoFixtures.sampleImages,
      ),
    )
    repeat(2) { visit ->
      repository().use { records ->
        assertEquals(3, records.cachedListEntry(accountId, firstId)?.attachmentCount)
        val saved = records.cachedRecords(accountId).associateBy { it.recordId }
        assertEquals(3, saved[firstId]?.attachmentCount)
        assertEquals(0, saved[secondId]?.attachmentCount)
        if (visit == 1) {
          RecordCacheAccount.lock.withLock {
            // The resolved list memo must not parse the body again on later reloads.
            store.save(accountId, firstId, CachedRecordPart.DETAIL, byteArrayOf(1))
          }
          assertEquals(
            3,
            records.cachedRecords(accountId).first { it.recordId == firstId }.attachmentCount,
          )
        }
      }
    }
  }

  @Test
  fun currentOfflineListsKeepImageCountsWithoutDecryptingSavedBodies() = runBlocking {
    saveList(entry(firstId, attachmentCount = 3))
    RecordCacheAccount.lock.withLock {
      store.save(accountId, firstId, CachedRecordPart.DETAIL, byteArrayOf(1))
    }
    repository().use { records ->
      assertEquals(3, records.cachedListEntry(accountId, firstId)?.attachmentCount)
      assertEquals(3, records.cachedRecords(accountId).single().attachmentCount)
    }
  }

  @Test
  fun aSeparateWriterUpdatesAndDeletesRowsWhileAnOfflineReaderKeepsItsMemo() = runBlocking {
    saveList(entry(firstId))
    saveList(entry(secondId, "変更しない架空の議題"))
    repository().use { records ->
      assertEquals(2, records.cachedRecords(accountId).size)
      assertEquals(2, records.cachedRecords(accountId).size)
      saveList(entry(firstId, "更新した架空の議題"))
      val refreshed = records.cachedRecords(accountId).associateBy { it.recordId }
      assertEquals("更新した架空の議題", refreshed[firstId]?.questionPreview)
      assertEquals("変更しない架空の議題", refreshed[secondId]?.questionPreview)
      assertNull(refreshed[firstId]?.requesterAvatar?.url)
      RecordCacheAccount.lock.withLock { store.deleteRecords(accountId, setOf(firstId)) }
      assertEquals(listOf(secondId), records.cachedRecords(accountId).map { it.recordId })
    }
  }

  @Test
  fun memoizedIconsHaveIndependentUiOwnershipAndLogoutCannotReuseTheOldList() = runBlocking {
    val url =
      "https://fixture.s3.ap-northeast-1.amazonaws.com/requesters/fake/avatar.png?signature=synthetic"
    val revision = "i".repeat(43)
    val avatarEntry = entry(firstId, avatar = RecordAvatar(url, "cyan", revision = revision))
    val source = "avatar-${avatarSource(url)}-$revision"
    val original = byteArrayOf(1, 2, 3, 4)
    saveList(avatarEntry)
    RecordCacheAccount.lock.withLock {
      val encoded = Base64.getEncoder().encodeToString(original)
      store.save(
        accountId,
        source,
        CachedRecordPart.AVATAR,
        """{"source":"$source","data":"$encoded"}""".toByteArray(),
      )
    }
    lateinit var returned: ByteArray
    repository().use { records ->
      val first = records.cachedRecords(accountId).single().requesterAvatar.bytes!!
      first[0] = 99
      val second = records.cachedRecords(accountId).single().requesterAvatar.bytes!!
      assertArrayEquals(original, second)
      RecordCacheAccount.lock.withLock {
        RecordCacheAccount(privateContext, privateKeys, database).clear()
      }
      assertReadFailure(RecordReadFailure.STORAGE_UNAVAILABLE) { records.cachedRecords(accountId) }
      assertArrayEquals(original, second)
      RecordCacheAccount.lock.withLock {
        RecordCacheAccount(privateContext, privateKeys, database).activate(accountId)
      }
      assertEquals(emptyList<RecordListEntry>(), records.cachedRecords(accountId))
      saveList(entry(secondId, "再ログイン後の架空の議題"))
      assertEquals(secondId, records.cachedRecords(accountId).single().recordId)
      returned = second
    }
    assertArrayEquals(original, returned)
  }

  @Test
  fun changedCiphertextAndChangedWrappedKeyNeverReturnMemoizedPlaintext() = runBlocking {
    saveList(entry(firstId))
    repository().use { records ->
      assertEquals(firstId, records.cachedRecords(accountId).single().recordId)
      for (changePayload in listOf(true, false)) {
        val row = store.rows(accountId, CachedRecordPart.LIST).single()
        val wrapped = row.wrappedKey.copyOf()
        val payload = row.encryptedPayload.copyOf()
        val changed = if (changePayload) payload else wrapped
        changed[changed.lastIndex] = (changed.last().toInt() xor 1).toByte()
        RecordCacheAccount.lock.withLock {
          database
            .records()
            .put(EncryptedRecordRow(row.accountKey, row.recordId, row.part, wrapped, payload))
        }
        assertReadFailure(RecordReadFailure.STORAGE_UNAVAILABLE) {
          records.cachedRecords(accountId)
        }
        saveList(entry(firstId))
        assertEquals(firstId, records.cachedRecords(accountId).single().recordId)
      }
    }
  }

  @Test
  fun offlineRequesterWinnerAndTextFiltersSkipExcludedBodiesAndKeepAuthorizationChecks() =
    runBlocking {
      val requester = "架空の依頼者A"
      val otherRequesterId = "c".repeat(43)
      val otherWinnerId = "d".repeat(43)
      val similarNameId = "e".repeat(43)
      val otherTextId = "f".repeat(43)
      val entries =
        listOf(
          entry(firstId, "架空料理を含む見出し", requesterName = requester),
          entry(secondId, "本文だけで一致する見出し", requesterName = requester),
          entry(otherRequesterId, "別の依頼者の見出し", requesterName = "架空の依頼者B"),
          entry(
            otherWinnerId,
            "別の勝者の見出し",
            requesterName = requester,
            winnerName = "プラナ",
            winnerSlot = "participant-b",
          ),
          entry(similarNameId, "似た名前の依頼者の見出し", requesterName = "${requester}追加"),
          entry(otherTextId, "検索語を含まない見出し", requesterName = requester),
        )
      entries.forEach { saveList(it) }
      saveDetail(secondId, RecordPreview("架空の議題", "本文にだけある架空料理", "アロナ"))
      saveDetail(otherTextId, RecordPreview("架空の議題", "別の本文", "アロナ"))
      RecordCacheAccount.lock.withLock {
        // Decrypting/parsing any of these excluded bodies would fail the query.
        for (id in listOf(firstId, otherRequesterId, otherWinnerId, similarNameId)) {
          store.save(accountId, id, CachedRecordPart.DETAIL, byteArrayOf(1))
        }
      }
      repository().use { records ->
        val saved = records.cachedRecords(accountId)
        val query =
          RecordListQuery(text = "架空料理", winner = RecordWinner.Arona, requesterName = requester)
        assertEquals(
          listOf(firstId, secondId),
          records.queryCachedRecords(accountId, saved, query).map { it.recordId },
        )
        assertEquals(
          setOf(firstId, secondId, otherWinnerId, otherTextId),
          records
            .queryCachedRecords(accountId, saved, RecordListQuery(requesterName = requester))
            .map { it.recordId }
            .toSet(),
        )
        assertEquals(
          entries.map { it.recordId }.toSet(),
          records
            .queryCachedRecords(accountId, saved, RecordListQuery())
            .map { it.recordId }
            .toSet(),
        )
        assertReadFailure(RecordReadFailure.STORAGE_UNAVAILABLE) {
          records.queryCachedRecords(accountId, saved, query.copy(requesterName = "架空の依頼者B"))
        }
        activeAccountId = ""
        assertReadFailure(RecordReadFailure.AUTH_REQUIRED) {
          records.queryCachedRecords(accountId, saved, query)
        }
        assertReadFailure(RecordReadFailure.AUTH_REQUIRED) {
          records.queryCachedRecords(accountId, emptyList(), RecordListQuery())
        }
      }
    }

  private fun entry(
    id: String,
    question: String = "架空の議題",
    avatar: RecordAvatar = RecordAvatar(null, "cyan"),
    requesterName: String = "架空の依頼者",
    winnerName: String = "アロナ",
    winnerSlot: String? = "participant-a",
    attachmentCount: Int = 0,
    completedAt: Instant = Instant.parse("2026-09-24T00:00:00Z"),
  ): RecordListEntry =
    RecordListEntry(
      id,
      question,
      requesterName,
      avatar,
      completedAt,
      winnerName,
      winnerSlot,
      attachmentCount,
    )

  private suspend fun saveList(entry: RecordListEntry, schemaVersion: Int = 2) =
    RecordCacheAccount.lock.withLock {
      val encoded = Json.encodeToString(entry)
      store.save(
        accountId,
        entry.recordId,
        CachedRecordPart.LIST,
        """{"schemaVersion":$schemaVersion,"entry":$encoded}""".toByteArray(),
      )
    }

  private suspend fun saveDetail(id: String, preview: RecordPreview) =
    RecordCacheAccount.lock.withLock {
      val payload =
        """{"schemaVersion":1,"preview":${Json.encodeToString(preview)}}""".toByteArray()
      try {
        store.save(accountId, id, CachedRecordPart.DETAIL, payload)
      } finally {
        payload.fill(0)
      }
    }

  private fun openDatabase(): EncryptedRecordsDatabase =
    Room.databaseBuilder<EncryptedRecordsDatabase>(app, databaseName)
      .setDriver(AndroidSQLiteDriver())
      .build()

  private fun repository(
    engine: MockEngine = MockEngine { error("offline_must_not_request_network") },
  ): RecordsRepository {
    val readerDatabase = openDatabase()
    return RecordsRepository(
      RecordsReadClient(engine),
      EncryptedRecordStore(readerDatabase, RecordDataKeyProtector(privateKeys)),
      readerDatabase,
      RecordCacheAccount(privateContext, privateKeys, readerDatabase),
      { it == activeAccountId },
      activateOwner = false,
      imageStore = EncryptedRecordImageStore(privateContext, RecordDataKeyProtector(privateKeys)),
    )
  }

  private suspend fun assertReadFailure(
    expected: RecordReadFailure,
    operation: suspend () -> Any?,
  ) {
    try {
      operation()
      fail("expected record read failure")
    } catch (error: RecordReadException) {
      assertEquals(expected, error.failure)
    }
  }
}
