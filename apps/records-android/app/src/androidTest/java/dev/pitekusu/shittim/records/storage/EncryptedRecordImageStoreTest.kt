package dev.pitekusu.shittim.records.storage

import android.content.Context
import android.content.ContextWrapper
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.pitekusu.shittim.records.GalleryCard
import dev.pitekusu.shittim.records.GalleryPerformer
import dev.pitekusu.shittim.records.GalleryRosterEntry
import dev.pitekusu.shittim.records.GalleryRosterResponse
import dev.pitekusu.shittim.records.RecordAttachment
import dev.pitekusu.shittim.records.RecordImageException
import dev.pitekusu.shittim.records.StudentCollection
import dev.pitekusu.shittim.records.attachmentDigest
import java.io.File
import java.nio.file.Files
import java.time.Instant
import java.util.Base64
import java.util.UUID
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class EncryptedRecordImageStoreTest {
  private lateinit var directory: File
  private lateinit var context: Context
  private lateinit var keys: KeystorePrivateKeyStore
  private val account = "a".repeat(43)
  private val imageId = "11111111-2222-4333-8444-abcdefabcdef"

  @Before
  fun setup() {
    val app = InstrumentationRegistry.getInstrumentation().targetContext
    directory =
      Files.createTempDirectory(app.noBackupFilesDir.toPath(), "encrypted-image-test-").toFile()
    val testPackage = "${app.packageName}.image.${UUID.randomUUID()}"
    context =
      object : ContextWrapper(app) {
        override fun getNoBackupFilesDir() = directory

        override fun getPackageName() = testPackage
      }
    keys = KeystorePrivateKeyStore(context)
  }

  @After
  fun cleanup() {
    keys.clear()
    directory.deleteRecursively()
  }

  @Test
  fun originalsLargerThanRoomLimitSurviveReopenAndNeverBecomePlaintextFiles() = runBlocking {
    val bytes = ByteArray(2 * 1024 * 1024) { (it % 251).toByte() }
    val image =
      RecordAttachment(imageId, "image/png", bytes.size, attachmentDigest(bytes), 1024, 1024)
    EncryptedRecordImageStore(context).save(account, "synthetic_record", image, bytes)
    val reopened = EncryptedRecordImageStore(context)
    assertArrayEquals(bytes, reopened.read(account, "synthetic_record", image))
    val file = File(directory, "record-images-v1").walkTopDown().first { it.isFile }
    assertFalse(file.readBytes().contentEquals(bytes))
    assertFalse(file.name.contains(account))
    assertNull(reopened.read("different_account", "synthetic_record", image))
    assertNull(reopened.read(account, "different_record", image))
    reopened.retain(account, "synthetic_record", emptyList())
    assertNull(reopened.read(account, "synthetic_record", image))
  }

  @Test
  fun tamperingAndKeyLossNeverReturnUnverifiedBytes() = runBlocking {
    val bytes = ByteArray(1024) { 42 }
    val image = RecordAttachment(imageId, "image/png", bytes.size, attachmentDigest(bytes), 32, 32)
    val store = EncryptedRecordImageStore(context)
    store.save(account, "debate-draft", image, bytes)
    val file = File(directory, "record-images-v1").walkTopDown().first { it.isFile }
    file.writeBytes(file.readBytes().also { it[it.lastIndex] = (it.last().toInt() xor 1).toByte() })
    failure { store.read(account, "debate-draft", image) }
    store.save(account, "debate-draft", image, bytes)
    keys.clear()
    failure { store.read(account, "debate-draft", image) }
  }

  @Test
  fun lowStorageDoesNotReplaceAnExistingOriginalAndClearPreservesUnrelatedFiles() = runBlocking {
    val bytes = ByteArray(128) { 7 }
    val image = RecordAttachment(imageId, "image/png", bytes.size, attachmentDigest(bytes), 16, 8)
    val store = EncryptedRecordImageStore(context)
    store.save(account, "debate-draft", image, bytes)
    failure {
      EncryptedRecordImageStore(context, availableBytes = { 64L * 1024 * 1024 })
        .save(account, "debate-draft", image, bytes)
    }
    assertArrayEquals(bytes, store.read(account, "debate-draft", image))
    store.saveGallery(account, "b".repeat(80), thumbnail = false, bytes = bytes)
    val unrelated = File(directory, "unrelated").apply { writeText("keep") }
    EncryptedRecordImageStore.clear(context)
    assertFalse(File(directory, "record-images-v1").exists())
    assertEquals("keep", unrelated.readText())
  }

  @Test
  fun galleryVariantsSurviveReopenAndCannotBeReadAsAnotherCardOrAccount() = runBlocking {
    val galleryAccount = "a".repeat(43)
    val card = "b".repeat(80)
    val thumbnail = ByteArray(128) { 7 }
    val original = ByteArray(2 * 1024 * 1024) { 42 }
    val store = EncryptedRecordImageStore(context)
    store.saveGallery(galleryAccount, card, thumbnail = true, bytes = thumbnail)
    val images = File(directory, "record-images-v1")
    val thumbnailFile = images.walkTopDown().single { it.isFile }
    store.saveGallery(galleryAccount, card, thumbnail = false, bytes = original)
    val originalFile = images.walkTopDown().single { it.isFile && it != thumbnailFile }
    assertFalse(originalFile.readBytes().contentEquals(original))
    assertFalse(thumbnailFile.readBytes().contentEquals(thumbnail))
    assertFalse(originalFile.path.contains(card))
    assertFalse(originalFile.path.contains(galleryAccount))

    val reopened = EncryptedRecordImageStore(context)
    assertArrayEquals(thumbnail, reopened.readGallery(galleryAccount, card, thumbnail = true))
    assertArrayEquals(original, reopened.readGallery(galleryAccount, card, thumbnail = false))
    assertNull(reopened.readGallery("c".repeat(43), card, thumbnail = false))
    assertNull(reopened.readGallery(galleryAccount, "c".repeat(80), thumbnail = false))
    thumbnailFile.copyTo(originalFile, overwrite = true)
    failure { reopened.readGallery(galleryAccount, card, thumbnail = false) }
  }

  @Test
  fun galleryIndexReopensWithAllCopiesAndSecretsAndSurvivesFailedReplacement() = runBlocking {
    val student = "s".repeat(43)
    val roster =
      GalleryRosterResponse(
        1,
        listOf(
          GalleryRosterEntry(student, null, null, 4),
          GalleryRosterEntry("h".repeat(43), null, null, 0),
        ),
      )
    val stamp = "2026-10-18T09:00:00.000001Z"
    // More than one Room row, with intentionally tied timestamps and unique storage positions.
    val cards =
      List(3_500) { index ->
        val id =
          Base64.getUrlEncoder()
            .withoutPadding()
            .encodeToString(
              "$stamp#${index.toString(16).padStart(32, '0')}".toByteArray(),
            )
        GalleryCard(
          id,
          student,
          "架空の生徒",
          "架空学園",
          4,
          Instant.parse(stamp),
          GalleryPerformer.Plana,
          "架空の獲得者",
          index == 0,
          thumbnailReady = true,
        )
      }
    val store = EncryptedRecordImageStore(context)
    assertNull(store.readGalleryIndex(account))
    store.saveGalleryIndex(account, StudentCollection(roster, cards))
    val file = File(directory, "record-images-v1").walkTopDown().single { it.isFile }
    assertTrue(file.length() > 1024 * 1024)
    assertFalse(file.readBytes().decodeToString().contains("架空の生徒"))
    assertFalse(file.path.contains(account))
    val empty = StudentCollection(roster, emptyList())
    failure {
      EncryptedRecordImageStore(context, availableBytes = { 0 }).saveGalleryIndex(account, empty)
    }
    val reopened = EncryptedRecordImageStore(context)
    assertNull(reopened.readGalleryIndex("b".repeat(43)))
    val saved = requireNotNull(reopened.readGalleryIndex(account))
    assertEquals(cards, saved.cards)
    assertEquals(cards.asReversed(), saved.entries.first().cards)
    assertEquals("架空の生徒", saved.entries.first().studentName)
    assertNull(saved.entries.last().studentName)
    reopened.saveGalleryIndex(account, empty)
    assertTrue(
      requireNotNull(reopened.readGalleryIndex(account)).entries.all { it.studentName == null },
    )
    file.writeBytes(file.readBytes().dropLast(1).toByteArray())
    failure { reopened.readGalleryIndex(account) }
    EncryptedRecordImageStore.clear(context)
    assertNull(reopened.readGalleryIndex(account))
  }

  private suspend fun failure(block: suspend () -> Any?) {
    try {
      block()
      fail("expected encrypted image failure")
    } catch (error: RecordImageException) {
      assertNull(error.cause)
      assertTrue(error.message!!.startsWith("record_image_"))
    }
  }
}
