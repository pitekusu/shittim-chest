package dev.pitekusu.shittim.records.storage

import android.content.Context
import android.util.AtomicFile
import dev.pitekusu.shittim.records.GalleryImageFormat
import dev.pitekusu.shittim.records.RecordImageDescriptor
import dev.pitekusu.shittim.records.RecordImageException
import dev.pitekusu.shittim.records.RecordImageFailure
import dev.pitekusu.shittim.records.StudentCollection
import dev.pitekusu.shittim.records.attachmentDigest
import dev.pitekusu.shittim.records.auth.mobileOpaqueValue
import java.io.DataInputStream
import java.io.File
import java.io.FileNotFoundException
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json

/**
 * Original image bytes exceed Room's 1 MiB CursorWindow boundary. Callers hold the account lock.
 */
internal class EncryptedRecordImageStore(
  context: Context,
  protector: RecordDataKeyProtector? = null,
  private val availableBytes: () -> Long = { context.noBackupFilesDir.usableSpace },
  namespace: StorageNamespace = StorageNamespace.PRODUCTION,
) {
  private val protector =
    protector ?: RecordDataKeyProtector(KeystorePrivateKeyStore(context, namespace))
  private val root = File(context.noBackupFilesDir, namespace.name(DIRECTORY))

  init {
    check(!context.isDeviceProtectedStorage)
  }

  suspend fun save(
    accountId: String,
    binding: String,
    image: RecordImageDescriptor,
    bytes: ByteArray,
  ): Unit = guarded {
    image.validate(binding)
    check(bytes.size == image.sizeBytes && attachmentDigest(bytes) == image.sha256)
    writeBytes(accountId, attachmentLocation(accountId, binding, image), bytes)
  }

  suspend fun read(accountId: String, binding: String, image: RecordImageDescriptor): ByteArray? =
    guarded {
      image.validate(binding)
      val bytes =
        readBytes(accountId, attachmentLocation(accountId, binding, image)) ?: return@guarded null
      if (bytes.size != image.sizeBytes || attachmentDigest(bytes) != image.sha256) {
        bytes.fill(0)
        throw RecordImageException(RecordImageFailure.INVALID)
      }
      bytes
    }

  suspend fun saveGallery(
    accountId: String,
    cardId: String,
    thumbnail: Boolean,
    bytes: ByteArray,
  ): Unit = guarded {
    writeBytes(accountId, galleryLocation(accountId, cardId, thumbnail), bytes)
  }

  suspend fun readGallery(accountId: String, cardId: String, thumbnail: Boolean): ByteArray? =
    guarded {
      readBytes(accountId, galleryLocation(accountId, cardId, thumbnail))
    }

  // Files are committed atomically after validation. Scan their sizes, not the potentially
  // multi-GiB contents, when checking for gaps. Display still authenticates every read.
  suspend fun missingGalleryImages(
    accountId: String,
    ids: List<String>,
    thumbnail: Boolean,
  ): List<String> = guarded {
    val missing = ids.filter { id ->
      val location = galleryLocation(accountId, id, thumbnail)
      location.file.baseFile.length() !in
        (HEADER_BYTES + 17L)..(location.maximumBytes + HEADER_BYTES + 16L)
    }
    if (missing.isNotEmpty() && availableBytes() <= FREE_RESERVE_BYTES) {
      throw RecordImageException(RecordImageFailure.STORAGE)
    }
    missing
  }

  // All pages can exceed one Room row. Replace the complete index atomically alongside
  // the images so a failed refresh leaves the previous gallery usable after restart.
  suspend fun saveGalleryIndex(accountId: String, collection: StudentCollection): Unit = guarded {
    val bytes = Json.encodeToString(collection).encodeToByteArray()
    try {
      writeBytes(accountId, galleryIndexLocation(accountId), bytes)
    } finally {
      bytes.fill(0)
    }
  }

  suspend fun readGalleryIndex(accountId: String, savedSince: Long = 0): StudentCollection? =
    guarded {
      val location = galleryIndexLocation(accountId)
      if (location.file.baseFile.lastModified() < savedSince) return@guarded null
      val bytes = readBytes(accountId, location) ?: return@guarded null
      try {
        Json.decodeFromString<StudentCollection>(
            bytes.decodeToString(throwOnInvalidSequence = true),
          )
          .also { it.validate() }
      } finally {
        bytes.fill(0)
      }
    }

  private fun writeBytes(accountId: String, location: ImageLocation, bytes: ByteArray) {
    check(bytes.size in 1..location.maximumBytes)
    val target = location.file
    val parent = checkNotNull(target.baseFile.parentFile)
    check(parent.mkdirs() || parent.isDirectory)
    if (availableBytes() - bytes.size - HEADER_BYTES - 16 < FREE_RESERVE_BYTES)
      throw RecordImageException(RecordImageFailure.STORAGE)
    val key = ByteArray(32).also(SecureRandom()::nextBytes)
    try {
      val wrapped = protector.wrap(accountId, location.identity, key)
      check(wrapped.size == WRAPPED_BYTES)
      val iv = ByteArray(12).also(SecureRandom()::nextBytes)
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
      cipher.updateAAD(location.aad)
      val envelope = byteArrayOf(1) + wrapped + iv + cipher.doFinal(bytes)
      val output = target.startWrite()
      try {
        output.write(envelope)
        target.finishWrite(output)
        check(readEnvelope(location).contentEquals(envelope))
      } catch (error: Exception) {
        target.failWrite(output)
        throw error
      }
    } finally {
      key.fill(0)
    }
  }

  private fun readBytes(accountId: String, location: ImageLocation): ByteArray? {
    val envelope =
      try {
        readEnvelope(location)
      } catch (_: FileNotFoundException) {
        return null
      }
    check(envelope[0] == 1.toByte())
    val key =
      protector.unwrap(accountId, location.identity, envelope.copyOfRange(1, 1 + WRAPPED_BYTES))
    return try {
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(
        Cipher.DECRYPT_MODE,
        SecretKeySpec(key, "AES"),
        GCMParameterSpec(128, envelope, 1 + WRAPPED_BYTES, 12),
      )
      cipher.updateAAD(location.aad)
      cipher.doFinal(envelope, HEADER_BYTES, envelope.size - HEADER_BYTES)
    } finally {
      key.fill(0)
    }
  }

  suspend fun retain(
    accountId: String,
    binding: String,
    images: List<RecordImageDescriptor>,
  ): Unit = guarded {
    val group = group(accountId, binding)
    val wanted = images.map { identity(accountId, binding, it) }.toSet()
    group.listFiles().orEmpty().forEach { entry ->
      val name = entry.name.substringBefore('.')
      check(entry.isFile && name.matches(Regex("[A-Za-z0-9_-]{43}")))
      if (name !in wanted) AtomicFile(File(group, "$name.image")).delete()
    }
    check(group.listFiles().orEmpty().all { it.name.substringBefore('.') in wanted })
  }

  private class ImageLocation(
    val file: AtomicFile,
    val identity: String,
    val aad: ByteArray,
    val maximumBytes: Int,
  )

  private fun attachmentLocation(
    account: String,
    binding: String,
    image: RecordImageDescriptor,
  ): ImageLocation {
    val id = identity(account, binding, image)
    val aad = "shittim-records|image|v1|$account|$binding|${image.imageId}|${image.sha256}"
    return ImageLocation(
      AtomicFile(File(group(account, binding), "$id.image")),
      id,
      aad.toByteArray(Charsets.US_ASCII),
      image.maximumBytes,
    )
  }

  private fun galleryLocation(account: String, cardId: String, thumbnail: Boolean): ImageLocation {
    check(mobileOpaqueValue.matches(account) && GALLERY_CARD_ID.matches(cardId))
    val variant = if (thumbnail) "thumbnail" else "original"
    val aad = "shittim-records|gallery-image|v1|$account|$cardId|$variant"
    val format = if (thumbnail) GalleryImageFormat.WEBP else GalleryImageFormat.PNG
    return galleryFile(account, aad, format.maximum)
  }

  private fun galleryIndexLocation(account: String): ImageLocation {
    check(mobileOpaqueValue.matches(account))
    return galleryFile(account, "shittim-records|gallery-index|v1|$account", 8 * 1024 * 1024)
  }

  private fun galleryFile(account: String, aad: String, maximum: Int): ImageLocation {
    val id = hash(aad)
    val group = File(root, hash("gallery-group|$account"))
    return ImageLocation(
      AtomicFile(File(group, "$id.image")),
      id,
      aad.toByteArray(Charsets.US_ASCII),
      maximum,
    )
  }

  private fun group(account: String, binding: String): File {
    check(
      account.matches(Regex("[A-Za-z0-9_-]{1,128}")) &&
        binding.matches(Regex("[A-Za-z0-9_-]{1,128}")),
    )
    return File(root, hash("group|$account|$binding"))
  }

  private fun identity(account: String, binding: String, image: RecordImageDescriptor): String =
    hash("image|$account|$binding|${image.imageId}|${image.sha256}")

  private fun hash(value: String) =
    Base64.getUrlEncoder()
      .withoutPadding()
      .encodeToString(
        MessageDigest.getInstance("SHA-256").digest(value.toByteArray(Charsets.US_ASCII)),
      )

  private fun readEnvelope(location: ImageLocation): ByteArray =
    location.file.openRead().use { input ->
      // Allocate only the actual ciphertext, even for a short index or a grid of thumbnails.
      val size = input.channel.size()
      check(size in (HEADER_BYTES + 17L)..(location.maximumBytes + HEADER_BYTES + 16L))
      ByteArray(size.toInt()).also {
        DataInputStream(input).readFully(it)
        check(input.read() == -1)
      }
    }

  private suspend fun <T> guarded(block: () -> T): T =
    try {
      withContext(Dispatchers.IO) { block() }
    } catch (error: CancellationException) {
      throw error
    } catch (error: RecordImageException) {
      throw error
    } catch (_: Exception) {
      throw RecordImageException(RecordImageFailure.STORAGE)
    }

  companion object {
    private const val DIRECTORY = "record-images-v1"
    private val GALLERY_CARD_ID = Regex("[A-Za-z0-9_-]{80}")
    private const val WRAPPED_BYTES = 1 + 1088 + 48
    private const val HEADER_BYTES = 1 + WRAPPED_BYTES + 12
    private const val FREE_RESERVE_BYTES = 64L * 1024 * 1024

    suspend fun clear(context: Context, namespace: StorageNamespace = StorageNamespace.PRODUCTION) =
      withContext(Dispatchers.IO) {
        val root = File(context.noBackupFilesDir, namespace.name(DIRECTORY))
        root.listFiles().orEmpty().forEach { group ->
          check(group.isDirectory && group.name.matches(Regex("[A-Za-z0-9_-]{43}")))
          group.listFiles().orEmpty().forEach { file ->
            check(
              file.isFile && file.name.matches(Regex("[A-Za-z0-9_-]{43}\\.image(\\.new|\\.bak)?")),
            )
            check(file.delete() || !file.exists())
          }
          check(group.delete() || !group.exists())
        }
        check(!root.exists() || root.delete())
      }
  }
}
