package dev.pitekusu.shittim.records

import dev.pitekusu.shittim.records.storage.EncryptedRecordImageStore

/** One Wi-Fi worker for the whole gallery. Hold the account lock only for local IO. */
internal class GalleryDownload(
  private val records: RecordsRepository,
  private val api: RecordsReadClient,
  private val account: String,
  private val token: String,
  private val checkAccess: () -> Unit,
  private val onSaved: () -> Unit,
) {
  private var failed: RecordReadFailure? = null

  suspend fun run(openedAt: Long) {
    try {
      var since = System.currentTimeMillis()
      var cards = collection(openedAt).cards
      while (true) {
        download(cards)
        // KEEP coalesces new openings during a long run. Pick up any newly acquired cards.
        val beforeRead = System.currentTimeMillis()
        val latest = local { it.readGalleryIndex(account, since) } ?: break
        if (latest.cards == cards) break
        since = beforeRead
        cards = latest.cards
      }
    } catch (error: GalleryReadException) {
      throw error.asRecordFailure()
    }
    failed?.let { throw RecordReadException(it) }
  }

  private suspend fun download(cards: List<GalleryCard>) {
    // Scan in short batches under the account lock, then pack only gaps into each ticket request.
    val thumbnails =
      cards
        .filter { it.thumbnailReady }
        .map { it.cardId }
        .chunked(GALLERY_THUMBNAIL_BATCH_SIZE)
        .flatMap { missing(it, thumbnail = true) }
    for (ids in thumbnails.chunked(GALLERY_THUMBNAIL_BATCH_SIZE)) attempt {
      checkAccess()
      val tickets = api.galleryThumbnails(token, ids)
      if (tickets.size != ids.size) failed = RecordReadFailure.UNAVAILABLE
      for (ticket in tickets) attempt {
        save(ticket.cardId, ticket.url, ticket.expiresAt, thumbnail = true)
      }
    }
    // Include every copy even when the thumbnail is unavailable. Only one original is in flight.
    for (batch in cards.map { it.cardId }.chunked(GALLERY_THUMBNAIL_BATCH_SIZE)) {
      for (id in missing(batch, thumbnail = false)) withGalleryOriginal(id) {
        if (missing(listOf(id), thumbnail = false).isEmpty()) return@withGalleryOriginal
        attempt {
          checkAccess()
          val ticket = api.galleryOriginal(token, id)
          save(id, ticket.url, ticket.expiresAt, thumbnail = false)
        }
      }
    }
  }

  private suspend fun collection(openedAt: Long): StudentCollection {
    // Closing the screen may cancel its refresh before it writes a complete index.
    local { it.readGalleryIndex(account, openedAt) }
      ?.let {
        return it
      }
    val fetched = api.galleryCollection(token, checkAccess)
    return local { store ->
      store.readGalleryIndex(account, openedAt)
        ?: fetched.also { store.saveGalleryIndex(account, it) }
    }
  }

  private suspend fun missing(ids: List<String>, thumbnail: Boolean): List<String> = local {
    it.missingGalleryImages(account, ids, thumbnail)
  }

  private suspend fun save(id: String, url: String, expiresAt: String, thumbnail: Boolean) {
    checkAccess()
    val bytes = api.galleryImage(url, expiresAt, id, thumbnail)
    try {
      local { it.saveGallery(account, id, thumbnail, bytes) }
      onSaved()
    } finally {
      bytes.fill(0)
    }
  }

  private suspend fun <T> local(block: suspend (EncryptedRecordImageStore) -> T): T =
    records.withGalleryStore(account, block)

  private suspend fun attempt(block: suspend () -> Unit) {
    try {
      block()
    } catch (error: GalleryReadException) {
      // A removed card must not strand the remainder. Retry only transient gaps via WorkManager.
      when (error.failure) {
        GalleryReadFailure.AUTH_REQUIRED -> throw error
        GalleryReadFailure.NOT_FOUND -> Unit
        GalleryReadFailure.UNAVAILABLE -> failed = RecordReadFailure.UNAVAILABLE
        GalleryReadFailure.INVALID_RESPONSE ->
          if (failed == null) failed = RecordReadFailure.INVALID_RESPONSE
      }
    }
  }

  private fun GalleryReadException.asRecordFailure() =
    RecordReadException(
      when (failure) {
        GalleryReadFailure.AUTH_REQUIRED -> RecordReadFailure.AUTH_REQUIRED
        GalleryReadFailure.UNAVAILABLE -> RecordReadFailure.UNAVAILABLE
        GalleryReadFailure.NOT_FOUND -> RecordReadFailure.NOT_FOUND
        GalleryReadFailure.INVALID_RESPONSE -> RecordReadFailure.INVALID_RESPONSE
      },
      serverRejectedSession,
    )
}
