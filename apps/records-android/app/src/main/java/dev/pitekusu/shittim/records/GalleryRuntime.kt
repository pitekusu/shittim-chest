package dev.pitekusu.shittim.records

import dev.pitekusu.shittim.records.auth.CacheAuthorization
import dev.pitekusu.shittim.records.storage.EncryptedRecordImageStore
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

// The viewer and worker have different clients and lifetimes. Coordinate only the same
// original, then recheck our own authorized cache without sharing decrypted bytes or tokens.
private val pendingOriginals = ConcurrentHashMap<String, CompletableDeferred<Unit>>()

internal suspend fun <T> withGalleryOriginal(id: String, load: suspend () -> T): T {
  val done = CompletableDeferred<Unit>()
  while (true) {
    val pending = pendingOriginals.putIfAbsent(id, done) ?: break
    pending.await()
  }
  return try {
    load()
  } finally {
    pendingOriginals.remove(id, done)
    done.complete(Unit)
  }
}

internal fun createStudentGallery(
  runtime: RecordsRuntime,
  owner: String,
  permit: CacheAuthorization?,
  records: RecordsRepository?,
  networkAvailable: () -> Boolean,
  openClient: () -> RecordsReadClient = { RecordsReadClient() },
): StudentGallery? {
  val session = runtime.session ?: return null
  if (runtime.demo != null || permit == null) return null
  return object : StudentGallery {
    private val client = lazy(openClient)
    // The collection and duplicate grids can ask for the same image concurrently.
    private val thumbnailLoads = Mutex()
    @Volatile private var closed = false

    private fun active(): Boolean =
      !closed && runtime.isActive(owner) && session.cachePermit.value === permit

    private fun requireActive() {
      if (!active()) throw GalleryReadException(GalleryReadFailure.AUTH_REQUIRED)
    }

    private suspend fun <T> authorized(read: suspend (RecordsReadClient, String) -> T): T {
      requireActive()
      if (!networkAvailable()) throw GalleryReadException(GalleryReadFailure.UNAVAILABLE)
      val result =
        try {
          session.withAuthorizedToken { token ->
            requireActive()
            read(client.value, token)
          }
        } catch (error: GalleryReadException) {
          if (error.serverRejectedSession && active()) session.onAuthenticationRequired()
          throw error
        }
      requireActive()
      return result ?: throw GalleryReadException(GalleryReadFailure.UNAVAILABLE)
    }

    private suspend fun <T> withStore(block: suspend (EncryptedRecordImageStore) -> T): T? {
      requireActive()
      val result =
        try {
          records?.withGalleryStore(owner) { store ->
            requireActive()
            block(store)
          }
        } catch (error: RecordReadException) {
          if (error.failure == RecordReadFailure.AUTH_REQUIRED)
            throw GalleryReadException(GalleryReadFailure.AUTH_REQUIRED)
          null
        } catch (_: RecordImageException) {
          // A missing or unreadable cache must not suppress a valid online response.
          null
        }
      requireActive()
      return result
    }

    override suspend fun cachedCollection(): StudentCollection? = withStore {
      it.readGalleryIndex(owner)
    }

    override suspend fun loadCollection(): StudentCollection {
      val collection = authorized { api, token -> api.galleryCollection(token, ::requireActive) }
      withStore { it.saveGalleryIndex(owner, collection) }
      return collection
    }

    override suspend fun loadThumbnails(
      ids: List<String>,
      onCached: (Map<String, ByteArray>) -> Unit,
    ): Map<String, ByteArray> = thumbnailLoads.withLock {
      if (
        ids.size !in 1..GALLERY_THUMBNAIL_BATCH_SIZE ||
          ids.toSet().size != ids.size ||
          ids.any { galleryDrawId(it) == null }
      ) {
        throw GalleryReadException(GalleryReadFailure.INVALID_RESPONSE)
      }
      val cached = cachedImages(ids, thumbnail = true)
      val missing = ids.filterNot(cached::containsKey)
      if (missing.isEmpty() || !networkAvailable()) return@withLock cached
      if (cached.isNotEmpty()) onCached(cached)
      val result = cached.toMutableMap()
      try {
        authorized { api, token ->
          // Commit successful downloads before a scroll can cancel the next batch.
          for (batch in api.galleryThumbnails(token, missing).chunked(4)) {
            val downloaded = coroutineScope {
              batch
                .map { ticket ->
                  async {
                    requireActive()
                    try {
                      ticket.cardId to
                        api.galleryImage(
                          ticket.url,
                          ticket.expiresAt,
                          ticket.cardId,
                          thumbnail = true,
                        )
                    } catch (_: GalleryReadException) {
                      null
                    }
                  }
                }
                .awaitAll()
                .filterNotNull()
                .toMap()
            }
            saveImages(downloaded, thumbnail = true)
            result.putAll(downloaded)
          }
        }
      } catch (error: GalleryReadException) {
        if (error.failure != GalleryReadFailure.UNAVAILABLE || cached.isEmpty()) throw error
        requireActive()
        return@withLock cached
      }
      result
    }

    override suspend fun loadOriginal(id: String): ByteArray =
      withGalleryOriginal(id) {
        if (galleryDrawId(id) == null)
          throw GalleryReadException(GalleryReadFailure.INVALID_RESPONSE)
        cachedImages(listOf(id), thumbnail = false)[id]?.let {
          return@withGalleryOriginal it
        }
        val bytes = authorized { api, token ->
          val ticket = api.galleryOriginal(token, id)
          requireActive()
          api.galleryImage(ticket.url, ticket.expiresAt, id, thumbnail = false)
        }
        saveImages(mapOf(id to bytes), thumbnail = false)
        bytes
      }

    private suspend fun cachedImages(
      ids: List<String>,
      thumbnail: Boolean,
    ): Map<String, ByteArray> {
      val cached = mutableMapOf<String, ByteArray>()
      try {
        withStore { images ->
          ids.forEach { id ->
            requireActive()
            val bytes =
              try {
                images.readGallery(owner, id, thumbnail)
              } catch (_: RecordImageException) {
                null
              }
            if (bytes != null) cached[id] = bytes
          }
        }
        return cached
      } catch (error: Exception) {
        cached.values.forEach { it.fill(0) }
        throw error
      }
    }

    private suspend fun saveImages(downloaded: Map<String, ByteArray>, thumbnail: Boolean) {
      try {
        if (downloaded.isNotEmpty())
          withStore { images ->
            downloaded.forEach { (id, bytes) ->
              requireActive()
              try {
                images.saveGallery(owner, id, thumbnail, bytes)
              } catch (_: RecordImageException) {
                /* An image can still be displayed when storage is unavailable. */
              }
            }
          }
        requireActive()
      } catch (error: Exception) {
        downloaded.values.forEach { it.fill(0) }
        throw error
      }
    }

    override fun close() {
      closed = true
      if (client.isInitialized()) client.value.close()
    }
  }
}
