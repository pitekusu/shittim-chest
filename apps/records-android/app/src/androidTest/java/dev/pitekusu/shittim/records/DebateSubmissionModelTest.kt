package dev.pitekusu.shittim.records

import android.net.Uri
import androidx.lifecycle.ViewModelStore
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class DebateSubmissionModelTest {
  @Test
  fun rechargePreservesTheUnsentQuestionAndDoesNotAutomaticallyResubmitIt() =
    runBlocking<Unit> {
      var saved = DebateWorkspace(draft = "架空の議題")
      var posts = 0
      val model =
        DebateSubmissionModel(
          { true },
          { saved },
          { saved = it },
          { _, _ ->
            posts++
            throw DebateRequestException(DebateFailure.Recharging(9))
          },
          { null },
          {},
        )
      try {
        withContext(Dispatchers.Main) { model.restore() }
        await { model.state.value.workspace != null }
        withContext(Dispatchers.Main) { model.submit() }
        await { model.state.value.confirmedMissing }
        withContext(Dispatchers.Main) { model.refreshStatus(requireNotNull(saved.requestId)) }
        assertEquals(DebateFailure.Recharging(9), model.state.value.failure)
        assertNull(saved.receipt)
        withContext(Dispatchers.Main) { model.discardMissing() }
        await { model.state.value.workspace?.requestId == null && !model.state.value.busy }
        assertEquals("架空の議題", saved.draft)
        assertNull(saved.requestId)
        assertEquals(1, posts)
      } finally {
        withContext(Dispatchers.Main) {
          ViewModelStore().apply {
            put("recharge", model)
            clear()
          }
        }
      }
    }

  private val id = "11111111-2222-4333-8444-abcdefabcdef"

  private fun receipt(id: String, question: String) =
    DebateRequest(
      id,
      question,
      "queued",
      createdAt = "2026-10-04T00:00:00Z",
      updatedAt = "2026-10-04T00:00:00Z",
    )

  private suspend fun await(condition: () -> Boolean) =
    withTimeout(5000) {
      while (!condition()) delay(10)
    }

  @Test
  fun editingQuestionDuringPreviewRestoreKeepsSelectedImagesAndRemovalAvailable() =
    runBlocking<Unit> {
      val image =
        DraftAttachment(
          "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
          "image/png",
          2,
          "a".repeat(64),
          1,
          2,
        )
      var saved = DebateWorkspace(draft = "架空の議題", attachments = listOf(image))
      val reading = CompletableDeferred<Unit>()
      val release = CompletableDeferred<Unit>()
      val model =
        DebateSubmissionModel(
          { true },
          { saved },
          { saved = it },
          { _, _ -> null },
          { null },
          {},
          readImage = {
            reading.complete(Unit)
            release.await()
            byteArrayOf(1, 2)
          },
        )
      try {
        withContext(Dispatchers.Main) { model.restore() }
        reading.await()
        withContext(Dispatchers.Main) { model.edit("架空の編集済み議題") }
        release.complete(Unit)
        await { model.images.value.size == 1 }
        assertEquals("架空の編集済み議題", model.state.value.workspace!!.draft)
        assertEquals(image.attachmentId, model.images.value.single().image.imageId)
        assertArrayEquals(byteArrayOf(1, 2), model.images.value.single().bytes)
        withContext(Dispatchers.Main) { model.removeImage(image.attachmentId) }
        await { model.images.value.isEmpty() && !model.state.value.saving }
        assertTrue(saved.attachments.isEmpty())
      } finally {
        withContext(Dispatchers.Main) {
          ViewModelStore().apply {
            put("preview-edit", model)
            clear()
          }
        }
      }
    }

  @Test
  fun removedSelectionRejectsAndErasesAnOlderPreviewRestore() =
    runBlocking<Unit> {
      val image =
        DraftAttachment(
          "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
          "image/png",
          2,
          "a".repeat(64),
          1,
          2,
        )
      var saved = DebateWorkspace(draft = "架空の議題", attachments = listOf(image))
      val reading = CompletableDeferred<Unit>()
      val release = CompletableDeferred<Unit>()
      val obsoleteBytes = byteArrayOf(1, 2)
      val model =
        DebateSubmissionModel(
          { true },
          { saved },
          { saved = it },
          { _, _ -> null },
          { null },
          {},
          readImage = {
            reading.complete(Unit)
            release.await()
            obsoleteBytes
          },
        )
      try {
        withContext(Dispatchers.Main) { model.restore() }
        reading.await()
        withContext(Dispatchers.Main) { model.removeImage(image.attachmentId) }
        await { saved.attachments.isEmpty() && !model.state.value.saving }
        release.complete(Unit)
        await { obsoleteBytes.all { it == 0.toByte() } }
        assertTrue(model.images.value.isEmpty())
        assertTrue(model.state.value.workspace!!.attachments.isEmpty())
      } finally {
        withContext(Dispatchers.Main) {
          ViewModelStore().apply {
            put("preview-remove", model)
            clear()
          }
        }
      }
    }

  @Test
  fun attachmentIdsRemainFrozenAcrossAmbiguousSubmissionAndTextEdits() =
    runBlocking<Unit> {
      val image =
        DraftAttachment(
          "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
          "image/png",
          2,
          "a".repeat(64),
          1,
          2,
        )
      var saved = DebateWorkspace(draft = "架空の議題", attachments = listOf(image))
      var postedIds: List<String>? = null
      val model =
        DebateSubmissionModel(
          { true },
          { saved },
          { saved = it },
          { _, _ -> error("legacy text sender") },
          { null },
          {},
          sendWithImages = { request, question, attachments ->
            assertEquals(request, saved.requestId)
            assertEquals(question, saved.frozenQuestion)
            postedIds = attachments.map { it.attachmentId }
            throw DebateRequestException(DebateFailure.UNAVAILABLE)
          },
        )
      withContext(Dispatchers.Main) { model.restore() }
      await { model.state.value.workspace != null }
      withContext(Dispatchers.Main) {
        model.edit("架空の編集")
        model.submit()
      }
      await { !model.state.value.busy }
      assertEquals(listOf(image.attachmentId), postedIds)
      assertEquals(listOf(image.attachmentId), saved.attachments.map { it.attachmentId })
      withContext(Dispatchers.Main) {
        model.removeImage(image.attachmentId)
        model.edit("変更不可")
      }
      assertEquals("架空の編集", saved.frozenQuestion)
      assertEquals(1, model.state.value.workspace!!.attachments.size)
      withContext(Dispatchers.Main) {
        ViewModelStore().apply {
          put("images", model)
          clear()
        }
      }
    }

  @Test
  fun followUpDraftPreservesFrozenParentQuestionAndImageAcrossUnknownResponse() =
    runBlocking<Unit> {
      val parent = "p".repeat(43)
      val otherParent = "e".repeat(43)
      val image =
        DraftAttachment(
          "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
          "image/png",
          2,
          "a".repeat(64),
          1,
          2,
        )
      val imageUri = Uri.parse("content://test/follow-up-image")
      var saved = DebateWorkspace(draft = "送信前の別の議題")
      var foundParent = otherParent
      val post = CompletableDeferred<String>()
      val model =
        DebateSubmissionModel(
          { true },
          { saved },
          {
            it.validate()
            saved = it
          },
          { _, _ -> error("ordinary submit called") },
          { requestId ->
            DebateRequest(
              requestId,
              "ビーフとポークならどっち？",
              "queued",
              createdAt = "2026-10-04T00:00:00Z",
              updatedAt = "2026-10-04T00:00:00Z",
              attachmentIds = listOf(image.attachmentId),
              parentRecordId = foundParent,
            )
          },
          {},
          importImage = {
            assertEquals(imageUri, it)
            image
          },
          sendFollowUp = { requestId, question, attachments, parentId ->
            assertEquals(parent, parentId)
            assertEquals(parent, saved.parentRecordId)
            assertEquals(requestId, saved.requestId)
            assertEquals(question, saved.frozenQuestion)
            assertEquals(listOf(image), attachments)
            assertEquals(attachments, saved.attachments)
            post.complete(requestId)
            throw DebateRequestException(DebateFailure.UNAVAILABLE)
          },
        )
      try {
        withContext(Dispatchers.Main) { model.restore() }
        await { model.state.value.workspace != null }
        withContext(Dispatchers.Main) {
          assertEquals(DebateDraftPreparation.Conflict, model.prepareDraft(parent))
          assertEquals("送信前の別の議題", model.state.value.workspace?.draft)
          assertEquals(
            DebateDraftPreparation.Ready,
            model.prepareDraft(parent, replaceDraft = true),
          )
          model.edit("ビーフとポークならどっち？")
          model.addImages(listOf(imageUri))
        }
        await {
          model.state.value.workspace?.attachments == listOf(image) && !model.state.value.busy
        }
        withContext(Dispatchers.Main) { model.submit() }
        val frozenId = withTimeout(5000) { post.await() }
        await { !model.state.value.busy }
        withContext(Dispatchers.Main) {
          assertEquals(
            DebateDraftPreparation.Blocked,
            model.prepareDraft(otherParent, replaceDraft = true),
          )
          assertEquals(
            DebateDraftPreparation.Blocked,
            model.prepareDraft(parentRecordId = null, replaceDraft = true),
          )
          model.reconcile()
        }
        await { model.state.value.failure == DebateFailure.INVALID_RESPONSE }
        assertNull(saved.receipt)
        foundParent = parent
        withContext(Dispatchers.Main) { model.reconcile() }
        await { model.state.value.workspace?.receipt != null }
        assertEquals(parent, saved.receipt?.parentRecordId)
        assertEquals(listOf(image.attachmentId), saved.receipt?.attachmentIds)
        assertEquals(frozenId, saved.receipt?.requestId)
      } finally {
        withContext(Dispatchers.Main) {
          ViewModelStore().apply {
            put("follow-up", model)
            clear()
          }
        }
      }
    }

  @Test
  fun storageFailurePreventsAnyPost() =
    runBlocking<Unit> {
      var calls = 0
      val model =
        DebateSubmissionModel(
          { true },
          { DebateWorkspace(draft = "架空の議題") },
          { throw IllegalStateException("synthetic_storage_failure") },
          { _, _ ->
            calls++
            null
          },
          { null },
          {},
        )
      withContext(Dispatchers.Main) { model.restore() }
      await { model.state.value.workspace != null }
      withContext(Dispatchers.Main) {
        model.edit("架空の編集済み議題")
        model.submit()
        model.submit()
      }
      await { !model.state.value.busy }
      assertEquals(0, calls)
      assertEquals(DebateFailure.STORAGE, model.state.value.failure)
      assertNull(model.state.value.workspace?.requestId)
      var navigated = false
      withContext(Dispatchers.Main) { model.flush { navigated = true } }
      assertFalse(navigated) // A loaded draft still requires a successful durable write.
      withContext(Dispatchers.Main) {
        ViewModelStore().apply {
          put("test", model)
          clear()
        }
      }
    }

  @Test
  fun ambiguousPostSurvivesRestartWithoutAutomaticReplayOrRekey() =
    runBlocking<Unit> {
      var saved = DebateWorkspace(draft = "架空の議題")
      var calls = 0
      val first =
        DebateSubmissionModel(
          { true },
          { saved },
          { saved = it },
          { requestId, question ->
            assertEquals(requestId, saved.requestId)
            assertEquals(question, saved.frozenQuestion)
            calls++
            throw DebateRequestException(DebateFailure.UNAVAILABLE)
          },
          { requestId -> receipt(requestId, "架空の議題") },
          {},
        )
      withContext(Dispatchers.Main) { first.restore() }
      await { first.state.value.workspace != null }
      withContext(Dispatchers.Main) {
        first.submit()
        first.submit()
      }
      await { !first.state.value.busy }
      assertEquals(1, calls)
      assertTrue(validDebateRequestId(requireNotNull(saved.requestId)))
      val sameId = saved.requestId
      withContext(Dispatchers.Main) {
        ViewModelStore().apply {
          put("first", first)
          clear()
        }
      }
      val second =
        DebateSubmissionModel(
          { true },
          { saved },
          { saved = it },
          { _, _ ->
            calls++
            null
          },
          { requestId -> receipt(requestId, "架空の議題") },
          {},
        )
      withContext(Dispatchers.Main) { second.restore() }
      await { second.state.value.workspace != null }
      withContext(Dispatchers.Main) {
        second.submit()
        second.retryConfirmedMissing()
        second.edit("変えられない")
      }
      assertEquals(1, calls)
      assertEquals(sameId, second.state.value.workspace?.requestId)
      withContext(Dispatchers.Main) { second.reconcile() }
      await { second.state.value.workspace?.receipt != null }
      assertEquals(sameId, saved.receipt?.requestId)
      assertEquals(1, calls)
      withContext(Dispatchers.Main) {
        ViewModelStore().apply {
          put("second", second)
          clear()
        }
      }
    }

  @Test
  fun onlyFreshMissingLookupAllowsExplicitSamePayloadResend() =
    runBlocking<Unit> {
      var saved = DebateWorkspace(draft = "架空の議題", requestId = id, frozenQuestion = "架空の議題")
      var calls = 0
      val model =
        DebateSubmissionModel(
          { true },
          { saved },
          { saved = it },
          { requestId, question ->
            calls++
            assertEquals(id, requestId)
            receipt(requestId, question)
          },
          { null },
          {},
        )
      withContext(Dispatchers.Main) { model.restore() }
      await { model.state.value.workspace != null }
      withContext(Dispatchers.Main) { model.retryConfirmedMissing() }
      assertEquals(0, calls)
      withContext(Dispatchers.Main) { model.reconcile() }
      await { model.state.value.confirmedMissing }
      withContext(Dispatchers.Main) {
        model.retryConfirmedMissing()
        model.retryConfirmedMissing()
      }
      await { saved.receipt != null }
      assertEquals(1, calls)
      assertEquals(id, saved.requestId)
      withContext(Dispatchers.Main) {
        ViewModelStore().apply {
          put("model", model)
          clear()
        }
      }
    }

  @Test
  fun backWaitsForFrozenWriteButNotForPostResponse() =
    runBlocking<Unit> {
      val saving = CompletableDeferred<Unit>()
      val saved = CompletableDeferred<Unit>()
      val response = CompletableDeferred<DebateRequest?>()
      var navigated = false
      val model =
        DebateSubmissionModel(
          { true },
          { DebateWorkspace(draft = "架空の議題") },
          {
            saving.complete(Unit)
            saved.await()
          },
          { _, _ -> response.await() },
          { null },
          {},
        )
      withContext(Dispatchers.Main) { model.restore() }
      await { model.state.value.workspace != null }
      withContext(Dispatchers.Main) {
        model.submit()
        model.flush { navigated = true }
      }
      saving.await()
      assertFalse(navigated)
      saved.complete(Unit)
      await { navigated }
      assertTrue(model.state.value.busy)
      assertFalse(response.isCompleted)
      withContext(Dispatchers.Main) {
        ViewModelStore().apply {
          put("model", model)
          clear()
        }
      }
    }

  @Test
  fun failedWorkspaceRestorationDoesNotTrapBackOrWriteAnEmptyReplacement() =
    runBlocking<Unit> {
      var saves = 0
      var navigated = false
      val model =
        DebateSubmissionModel(
          { true },
          { throw IllegalStateException("synthetic_storage_failure") },
          { saves++ },
          { _, _ -> null },
          { null },
          {},
        )
      withContext(Dispatchers.Main) { model.restore() }
      await { model.state.value.failure == DebateFailure.STORAGE }
      withContext(Dispatchers.Main) { model.flush { navigated = true } }
      assertTrue(navigated)
      assertEquals(0, saves)
      withContext(Dispatchers.Main) {
        ViewModelStore().apply {
          put("model", model)
          clear()
        }
      }
    }

  @Test
  fun transientOpenOrReadFailureCanRestoreTheSameFrozenRequestWithoutSending() =
    runBlocking<Unit> {
      for (failOpen in listOf(true, false)) {
        var opens = 0
        var reads = 0
        var saves = 0
        var posts = 0
        var lookups = 0
        val recoveredRead = CompletableDeferred<Unit>()
        val workspace = DebateWorkspace(draft = "架空の議題", requestId = id, frozenQuestion = "架空の議題")
        val store = lazy {
          opens++
          if (failOpen && opens == 1) throw IllegalStateException("synthetic_open_failure")
          workspace
        }
        val model =
          DebateSubmissionModel(
            { true },
            {
              reads++
              val value = store.value
              if (!failOpen && reads == 1) throw IllegalStateException("synthetic_read_failure")
              recoveredRead.await()
              value
            },
            { saves++ },
            { _, _ ->
              posts++
              null
            },
            {
              lookups++
              null
            },
            {},
          )
        withContext(Dispatchers.Main) { model.restore() }
        await { model.state.value.failure == DebateFailure.STORAGE }
        withContext(Dispatchers.Main) {
          model.restore()
          model.restore()
        }
        assertNull(model.state.value.failure) // A retry displays loading, not a stale error.
        assertNull(model.state.value.workspace)
        assertEquals(2, reads) // Re-entry while restoring does not duplicate the read.
        recoveredRead.complete(Unit)
        await { model.state.value.workspace != null }
        assertSame(workspace, model.state.value.workspace)
        assertEquals(id, model.state.value.workspace?.requestId)
        withContext(Dispatchers.Main) { model.restore() }
        assertEquals(2, reads) // Loaded edits are not replaced by another restoration.
        assertEquals(if (failOpen) 2 else 1, opens)
        assertEquals(0, saves)
        assertEquals(0, posts)
        assertEquals(0, lookups)
        withContext(Dispatchers.Main) {
          ViewModelStore().apply {
            put("model", model)
            clear()
          }
        }
      }
    }

  @Test
  fun workspaceRecoveryStillRequiresAuthorizationBeforeAndAfterTheRead() =
    runBlocking<Unit> {
      var permitted = true
      var reads = 0
      val recoveredRead = CompletableDeferred<DebateWorkspace>()
      val restoration = CompletableDeferred<Job>()
      val model =
        DebateSubmissionModel(
          { permitted },
          {
            reads++
            if (reads == 1) throw IllegalStateException("synthetic_read_failure")
            restoration.complete(requireNotNull(currentCoroutineContext()[Job]))
            recoveredRead.await()
          },
          { fail("Restoration must not replace encrypted data") },
          { _, _ ->
            fail("Restoration must not submit")
            null
          },
          {
            fail("Restoration must not poll")
            null
          },
          {},
        )
      withContext(Dispatchers.Main) { model.restore() }
      await { model.state.value.failure == DebateFailure.STORAGE }
      permitted = false
      withContext(Dispatchers.Main) { model.restore() }
      assertEquals(1, reads)
      assertEquals(DebateFailure.STORAGE, model.state.value.failure)
      permitted = true
      withContext(Dispatchers.Main) { model.restore() }
      await { reads == 2 }
      permitted = false
      recoveredRead.complete(DebateWorkspace(draft = "架空の保存済み下書き"))
      restoration.await().join()
      assertNull(model.state.value.workspace)
      withContext(Dispatchers.Main) {
        ViewModelStore().apply {
          put("model", model)
          clear()
        }
      }
    }

  @Test
  fun backDuringWorkspaceRestorationDoesNotWaitForOrOverwriteTheRead() =
    runBlocking<Unit> {
      val loading = CompletableDeferred<Unit>()
      val loaded = CompletableDeferred<DebateWorkspace>()
      var saves = 0
      var navigated = false
      val model =
        DebateSubmissionModel(
          { true },
          {
            loading.complete(Unit)
            loaded.await()
          },
          { saves++ },
          { _, _ -> null },
          { null },
          {},
        )
      withContext(Dispatchers.Main) { model.restore() }
      loading.await()
      withContext(Dispatchers.Main) { model.flush { navigated = true } }
      assertTrue(navigated)
      assertEquals(0, saves)
      loaded.complete(DebateWorkspace(draft = "架空の保存済み下書き"))
      await { model.state.value.workspace != null }
      assertEquals("架空の保存済み下書き", model.state.value.workspace?.draft)
      assertEquals(0, saves)
      withContext(Dispatchers.Main) {
        ViewModelStore().apply {
          put("model", model)
          clear()
        }
      }
    }

  @Test
  fun submissionAndLookupRouteAuthenticationDenialToTheExistingSessionLock() =
    runBlocking<Unit> {
      for (lookup in listOf(false, true)) {
        var permitted = true
        var locked = 0
        var saved =
          if (lookup) DebateWorkspace(draft = "架空の議題", requestId = id, frozenQuestion = "架空の議題")
          else DebateWorkspace(draft = "架空の議題")
        val model =
          DebateSubmissionModel(
            { permitted },
            { saved },
            { saved = it },
            { _, _ -> throw DebateRequestException(DebateFailure.AUTH_REQUIRED) },
            { throw DebateRequestException(DebateFailure.AUTH_REQUIRED) },
            {},
            authenticationRequired = {
              locked++
              permitted = false
            },
          )
        withContext(Dispatchers.Main) { model.restore() }
        await { model.state.value.workspace != null }
        withContext(Dispatchers.Main) { if (lookup) model.reconcile() else model.submit() }
        await { locked == 1 }
        assertFalse(permitted)
        assertEquals(
          "架空の議題",
          saved.frozenQuestion,
        ) // Denial locks reads, without deleting the draft.
        withContext(Dispatchers.Main) {
          ViewModelStore().apply {
            put("model", model)
            clear()
          }
        }
      }
    }

  @Test
  fun channelOrLegacyPermissionFailureKeepsRecordAuthorization() =
    runBlocking<Unit> {
      for (failure in listOf(DebateFailure.FORBIDDEN, DebateFailure.REAUTH_REQUIRED)) {
        var locked = 0
        var saved = DebateWorkspace(draft = "架空の議題")
        val model =
          DebateSubmissionModel(
            { true },
            { saved },
            { saved = it },
            { _, _ -> throw DebateRequestException(failure) },
            { null },
            {},
            authenticationRequired = { locked++ },
          )
        withContext(Dispatchers.Main) { model.restore() }
        await { model.state.value.workspace != null }
        withContext(Dispatchers.Main) { model.submit() }
        await { !model.state.value.busy }
        assertEquals(failure, model.state.value.failure)
        assertEquals(0, locked)
        assertEquals("架空の議題", saved.frozenQuestion)
        withContext(Dispatchers.Main) {
          ViewModelStore().apply {
            put("model", model)
            clear()
          }
        }
      }
    }
}
