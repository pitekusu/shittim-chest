package dev.pitekusu.shittim.records.auth

import android.os.Looper
import androidx.lifecycle.ViewModelStore
import androidx.test.ext.junit.runners.AndroidJUnit4
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class MobileSessionModelTest {
  @Test
  fun permissionUpgradePreservesEncryptedDataAndCancellationDoesNotInvokeLogout() = runBlocking {
    withContext(Dispatchers.Main) {
      Fixture().use { fixture ->
        fixture.stored = fixture.validToken
        val model = fixture.start()
        model.await<SessionState.SignedIn>()
        yield()
        var ready = false
        model.reauthenticate { ready = true }
        assertNull(model.cachePermit.value)
        assertEquals(SessionNotice.REAUTH_REQUIRED, model.await<SessionState.SignedOut>().notice)
        assertTrue(ready)
        assertNull(fixture.stored)
        assertEquals(0, fixture.cacheClears)
        assertEquals(0, fixture.posts)
        assertTrue(model.beginLogin())
        model.loginResult(MobileLoginStep.Finished(MobileLoginStatus.CANCELLED))
        assertEquals(SessionNotice.CANCELLED, (model.state.value as SessionState.SignedOut).notice)
        assertEquals(0, fixture.cacheClears)
      }
    }
  }

  @Test
  fun notificationsAreRevokedBeforeOfflineLogoutWaitsForNetwork(): Unit = runBlocking {
    withContext(Dispatchers.Main) {
      Fixture().use { fixture ->
        fixture.stored = fixture.validToken
        val model = fixture.start()
        model.await<SessionState.SignedIn>()
        yield()
        fixture.logoutGate = CompletableDeferred()
        val before = fixture.notificationRevocations
        model.logout()
        assertTrue(fixture.notificationRevocations > before)
        assertEquals(SessionState.SigningOut, model.state.value)
        withTimeout(5_000) { fixture.postStarted.await() }
        assertNull(fixture.stored)
        fixture.logoutGate!!.complete(Unit)
        model.await<SessionState.SignedOut>()
        Unit
      }
    }
  }

  @Test
  fun knownDenialStaysLockedAfterNetworkFailureAndOfflineRestart() = runBlocking {
    withContext(Dispatchers.Main) {
      Fixture().use { fixture ->
        fixture.stored = fixture.validToken
        val model = fixture.start()
        model.await<SessionState.SignedIn>()
        yield()
        fixture.status = HttpStatusCode.ServiceUnavailable
        model.onAuthenticationRequired()
        assertNull(model.cachePermit.value)
        model.await<SessionState.Unavailable>()
        assertNull(fixture.stored?.cacheAuthorization)
        val saved = fixture.stored
        fixture.owner.clear()
        Fixture().use { afterRestart ->
          afterRestart.stored = saved
          afterRestart.status = HttpStatusCode.ServiceUnavailable
          val restarted = afterRestart.start()
          restarted.await<SessionState.Unavailable>()
          assertNull(restarted.offlineCacheAccountId)
          assertNull(restarted.cachePermit.value)
        }
      }
    }
  }

  @Test
  fun denialAfterSessionResponseCannotPublishItsOlderPermit() = runBlocking {
    withContext(Dispatchers.Main) {
      Fixture().use { fixture ->
        fixture.stored = fixture.validToken
        val model = fixture.start()
        suspend fun awaitStage(stage: String, action: suspend () -> Unit) {
          try {
            withTimeout(5_000) { action() }
          } catch (error: TimeoutCancellationException) {
            // Fixed state names and booleans only; never print a profile, token, or account
            // identifier.
            throw AssertionError(
              "session_test_wait:$stage,state=${model.state.value::class.simpleName}," +
                "gets=${fixture.gets},activationCompleted=${fixture.activationJob?.isCompleted}," +
                "activationCancelled=${fixture.activationJob?.isCancelled},permit=${model.cachePermit.value != null}," +
                "stored=${fixture.stored != null},storedPermit=${fixture.stored?.cacheAuthorization != null}",
              error,
            )
          }
        }
        awaitStage("signed_in") { model.await<SessionState.SignedIn>() }
        // SignedIn is emitted before the refresh Job completes; one yield is not a completion
        // barrier.
        awaitStage("initial_refresh_finished") { checkNotNull(fixture.activationJob).join() }
        fixture.activationGate = CompletableDeferred()
        fixture.activationStarted = CompletableDeferred()
        model.onForeground()
        awaitStage("cache_activation") { fixture.activationStarted.await() }
        // The old 200 response is already decoded; only the next server check must reject access.
        fixture.status = HttpStatusCode.Forbidden
        model.onAuthenticationRequired()
        assertNull(model.cachePermit.value)
        fixture.activationGate!!.complete(Unit)
        awaitStage("signed_out") { model.await<SessionState.SignedOut>() }
        assertNull(model.cachePermit.value)
        assertNull(fixture.stored)
        assertEquals(3, fixture.gets) // The final check starts after the denial.
      }
    }
  }

  @Test
  fun logoutDuringRestoredAccessCancelsVerificationAndCompletesLocalDeletion() = runBlocking {
    withContext(Dispatchers.Main) {
      Fixture().use { fixture ->
        fixture.stored =
          StoredToken(
            fixture.validToken.accessToken,
            fixture.validToken.expiresAt,
            CacheAuthorization("u".repeat(43), fixture.now, fixture.validToken.expiresAt),
          )
        fixture.sessionGate = CompletableDeferred()
        fixture.logoutGate = CompletableDeferred()
        val model = fixture.start()
        withTimeout(5_000) { fixture.sessionStarted.await() }
        model.logout()
        model.logout()
        assertEquals(SessionState.SigningOut, model.state.value)
        assertNull(model.offlineCacheAccountId)
        fixture.logoutGate!!.complete(Unit)
        model.await<SessionState.SignedOut>()
        fixture.sessionGate!!.complete(Unit)
        yield()
        assertNull(fixture.stored)
        assertFalse(fixture.logoutPending)
        assertEquals(1, fixture.cacheClears)
        assertEquals(1, fixture.posts)
        assertTrue(fixture.activatedAccounts.isEmpty())
      }
    }
  }

  @Test
  fun savedPermitAllowsReadsBeforeSessionResponseButNeverAuthorizesNetworkRequests() = runBlocking {
    withContext(Dispatchers.Main) {
      for (hasPermit in listOf(true, false)) {
        Fixture().use { fixture ->
          val permit = CacheAuthorization("u".repeat(43), fixture.now, fixture.validToken.expiresAt)
          fixture.stored =
            StoredToken(
              fixture.validToken.accessToken,
              fixture.validToken.expiresAt,
              permit.takeIf { hasPermit },
            )
          fixture.sessionGate = CompletableDeferred()
          fixture.status = HttpStatusCode.Unauthorized
          val model = fixture.start()
          withTimeout(5_000) { fixture.sessionStarted.await() }
          assertEquals(SessionState.Checking, model.state.value)
          assertEquals(hasPermit, model.isCacheAuthorized(permit.accountId))
          assertNull(
            model.withAuthorizedToken { fail("checking must not authorize a record request") },
          )
          assertEquals(0, fixture.activatedAccounts.size)
          fixture.sessionGate!!.complete(Unit)
          model.await<SessionState.SignedOut>()
          assertNull(model.cachePermit.value)
          assertNull(model.offlineCacheAccountId)
        }
      }
    }
  }

  @Test
  fun rejectionDuringForegroundCheckImmediatelyLocksCacheAndNetworkFailureCannotRestoreIt() =
    runBlocking {
      withContext(Dispatchers.Main) {
        Fixture().use { fixture ->
          fixture.stored = fixture.validToken
          val model = fixture.start()
          model.await<SessionState.SignedIn>()
          yield()
          fixture.sessionStarted = CompletableDeferred()
          fixture.sessionGate = CompletableDeferred()
          fixture.status = HttpStatusCode.ServiceUnavailable
          model.onForeground()
          assertTrue(model.isCacheAuthorized("u".repeat(43)))
          withTimeout(5_000) { fixture.sessionStarted.await() }
          model.onAuthenticationRequired()
          assertNull(model.cachePermit.value)
          fixture.sessionGate!!.complete(Unit)
          model.await<SessionState.Unavailable>()
          assertNull(model.offlineCacheAccountId)
          fixture.sessionGate = null
          fixture.status = HttpStatusCode.OK
          yield()
          model.retry()
          model.await<SessionState.SignedIn>()
          assertTrue(model.isCacheAuthorized("u".repeat(43)))
        }
      }
    }

  @Test
  fun savedDeadlineExpiresEvenWhileSessionVerificationIsPending() = runBlocking {
    withContext(Dispatchers.Main) {
      Fixture().use { fixture ->
        val deadline = fixture.now.plusSeconds(1)
        fixture.stored =
          StoredToken(
            "t".repeat(43),
            deadline,
            CacheAuthorization("u".repeat(43), fixture.now, deadline),
          )
        fixture.sessionGate = CompletableDeferred()
        val model = fixture.start()
        withTimeout(5_000) { fixture.sessionStarted.await() }
        assertTrue(model.isCacheAuthorized("u".repeat(43)))
        model.await<SessionState.SignedOut>()
        fixture.sessionGate!!.complete(Unit)
        yield()
        assertNull(model.cachePermit.value)
        assertNull(fixture.stored)
        assertEquals(0, fixture.activatedAccounts.size)
      }
    }
  }

  @Test
  fun syncFailureOnlyLocksThePermitThatTheWorkerActuallyInvalidated() = runBlocking {
    withContext(Dispatchers.Main) {
      for (invalidated in listOf(false, true)) {
        Fixture().use { fixture ->
          fixture.stored = fixture.validToken
          val model = fixture.start()
          model.await<SessionState.SignedIn>()
          yield()
          fixture.status = HttpStatusCode.ServiceUnavailable
          if (invalidated) {
            fixture.sessionStarted = CompletableDeferred()
            fixture.sessionGate = CompletableDeferred()
            model.onForeground()
            withTimeout(5_000) { fixture.sessionStarted.await() }
            fixture.stored = fixture.validToken // Worker strips only its matching permit.
          }
          model.onSyncAuthenticationRequired()
          if (invalidated) {
            withTimeout(5_000) { model.cachePermit.first { it == null } }
            fixture.sessionGate!!.complete(Unit)
          }
          model.await<SessionState.Unavailable>()
          assertEquals(!invalidated, model.isCacheAuthorized("u".repeat(43)))
        }
      }
    }
  }

  @Test
  fun recordLinkIsConsumedOnceAndCannotChangeAnInflightLoginDestination() = runBlocking {
    withContext(Dispatchers.Main) {
      Fixture().use { fixture ->
        val model = fixture.start()
        model.await<SessionState.SignedOut>()
        assertFalse(model.beginLogin("/admin"))
        val first = "/records/${"a".repeat(43)}"
        val second = "/records/${"b".repeat(43)}"
        model.openDestination(first)
        assertEquals(first, model.loginDestination)
        assertTrue(model.beginLogin())
        model.openDestination(second) // A link cannot change an in-flight authorization request.
        assertEquals(first, model.loginDestination)
        fixture.stored = fixture.validToken
        model.loginResult(MobileLoginStep.Finished(MobileLoginStatus.SIGNED_IN, first))
        val accountId = model.await<SessionState.SignedIn>().cacheAccountId
        val firstRequest = checkNotNull(model.pendingDestination.value)
        assertEquals(first, firstRequest.returnTo)
        assertTrue(model.consumeDestination(firstRequest, accountId))
        assertNull(model.pendingDestination.value)
        assertFalse(model.consumeDestination(firstRequest, accountId))
        model.openDestination(second)
        val secondRequest = checkNotNull(model.pendingDestination.value)
        assertEquals(second, secondRequest.returnTo)
        model.openDestination("/admin")
        assertEquals(second, model.loginDestination)
        yield()
        model.onForeground()
        model.await<SessionState.SignedIn>()
        assertSame(secondRequest, model.pendingDestination.value)
        assertTrue(model.consumeDestination(secondRequest, accountId))
        assertEquals("/", model.loginDestination)
        yield()
        model.onForeground()
        model.await<SessionState.SignedIn>()
        assertNull(
          model.pendingDestination.value,
        ) // Foreground verification cannot replay a consumed link.
      }
    }
  }

  @Test
  fun galleryLinkWaitsForVerifiedLoginWhileOAuthReturnsHome() = runBlocking {
    withContext(Dispatchers.Main) {
      Fixture().use { fixture ->
        val model = fixture.start()
        model.await<SessionState.SignedOut>()
        model.openDestination("/gallery")
        val request = checkNotNull(model.pendingDestination.value)
        assertEquals("/gallery", request.returnTo)
        assertTrue(model.beginLogin())
        assertEquals("/", model.loginDestination)
        fixture.stored = fixture.validToken
        fixture.sessionGate = CompletableDeferred()
        model.loginResult(MobileLoginStep.Finished(MobileLoginStatus.SIGNED_IN, "/"))
        withTimeout(5_000) { fixture.sessionStarted.await() }
        assertFalse(model.consumeDestination(request, "u".repeat(43)))
        fixture.sessionGate!!.complete(Unit)
        val accountId = model.await<SessionState.SignedIn>().cacheAccountId
        assertSame(request, model.pendingDestination.value)
        assertTrue(model.consumeDestination(request, accountId))
        assertNull(model.pendingDestination.value)
      }
    }
  }

  @Test
  fun onlyTheCurrentRequestAndAuthorizedAccountCanConsumeAnExternalDestination() = runBlocking {
    withContext(Dispatchers.Main) {
      Fixture().use { fixture ->
        fixture.stored = fixture.validToken
        val model = fixture.start()
        val accountId = model.await<SessionState.SignedIn>().cacheAccountId
        model.openDestination("/records/${"a".repeat(43)}")
        val older = checkNotNull(model.pendingDestination.value)
        model.openDestination("/records/${"b".repeat(43)}")
        model.openDestination(
          older.returnTo,
        ) // Same path again is a new external request, not the old event.
        val current = checkNotNull(model.pendingDestination.value)
        assertEquals(older.returnTo, current.returnTo)
        assertNotSame(older, current)
        assertFalse(model.consumeDestination(older, accountId))
        assertFalse(model.consumeDestination(PendingDestination(current.returnTo), accountId))
        assertFalse(model.consumeDestination(current, "v".repeat(43)))
        assertSame(current, model.pendingDestination.value)
        assertTrue(model.consumeDestination(current, accountId))
        assertNull(model.pendingDestination.value)
        model.openDestination(current.returnTo)
        val discarded = checkNotNull(model.pendingDestination.value)
        model.discardDestination()
        assertNull(model.pendingDestination.value)
        assertFalse(model.consumeDestination(discarded, accountId))
      }
    }
  }

  @Test
  fun expiredStoredSessionKeepsARecordLinkForTheNextLogin() = runBlocking {
    withContext(Dispatchers.Main) {
      for (serverRejects in listOf(false, true)) {
        Fixture().use { fixture ->
          fixture.stored =
            if (serverRejects) fixture.validToken else StoredToken("t".repeat(43), fixture.now)
          if (serverRejects) fixture.status = HttpStatusCode.Unauthorized
          val model = fixture.start()
          val destination = "/records/${"c".repeat(43)}"
          model.openDestination(destination)
          val pending = checkNotNull(model.pendingDestination.value)
          assertEquals(SessionNotice.EXPIRED, model.await<SessionState.SignedOut>().notice)
          assertEquals(destination, model.loginDestination)
          assertFalse(model.consumeDestination(pending, "u".repeat(43)))
          assertSame(pending, model.pendingDestination.value)
        }
      }
    }
  }

  @Test
  fun loginIsSingleFlightAndReadsSavedCredentialsInsteadOfTrustingResult() = runBlocking {
    withContext(Dispatchers.Main) {
      Fixture().use { fixture ->
        val model = fixture.start()
        model.await<SessionState.SignedOut>()
        assertTrue(model.beginLogin())
        assertFalse(model.beginLogin())
        model.loginResult(MobileLoginStep.Finished(MobileLoginStatus.CANCELLED))
        assertEquals(SessionNotice.CANCELLED, model.await<SessionState.SignedOut>().notice)
        assertEquals(0, model.loginCompletion.value)
        val destination = "/records/${"r".repeat(43)}"
        assertTrue(model.beginLogin(destination))
        fixture.stored = fixture.validToken
        fixture.sessionGate = CompletableDeferred()
        val result = MobileLoginStep.Finished(MobileLoginStatus.SIGNED_IN, destination)
        model.loginResult(result)
        model.loginResult(result)
        withTimeout(5_000) { fixture.sessionStarted.await() }
        assertEquals(
          0,
          model.loginCompletion.value,
        ) // Activity success alone is not authentication.
        assertNull(model.pendingDestination.value)
        fixture.sessionGate!!.complete(Unit)
        val state = model.await<SessionState.SignedIn>()
        assertEquals(destination, model.pendingDestination.value?.returnTo)
        assertEquals("利用者A", state.user.displayName)
        assertEquals(1, fixture.gets)
        assertEquals(1, model.loginCompletion.value)
        assertFalse(state.toString().contains(fixture.validToken.accessToken))
        yield()
        model.onForeground()
        model.await<SessionState.SignedIn>()
        assertEquals(1, model.loginCompletion.value) // Ordinary foreground verification is silent.
      }
    }
  }

  @Test
  fun restoredAndRejectedSessionsDoNotAnnounceLoginSuccess() = runBlocking {
    withContext(Dispatchers.Main) {
      Fixture().use { restored ->
        restored.stored = restored.validToken
        val model = restored.start()
        model.await<SessionState.SignedIn>()
        assertEquals(0, model.loginCompletion.value)
      }
      Fixture().use { rejected ->
        val model = rejected.start()
        model.await<SessionState.SignedOut>()
        assertTrue(model.beginLogin())
        rejected.stored = rejected.validToken
        rejected.status = HttpStatusCode.Unauthorized
        model.loginResult(MobileLoginStep.Finished(MobileLoginStatus.SIGNED_IN))
        model.await<SessionState.SignedOut>()
        assertEquals(0, model.loginCompletion.value)
      }
    }
  }

  @Test
  fun expiredStorageAndServerRevocationClearAccessWithoutTreatingNetworkFailureAsExpiry() =
    runBlocking {
      withContext(Dispatchers.Main) {
        for (localExpired in listOf(true, false)) {
          Fixture().use { fixture ->
            fixture.stored =
              if (localExpired) StoredToken("t".repeat(43), fixture.now) else fixture.validToken
            fixture.status = HttpStatusCode.Unauthorized
            val model = fixture.start()
            assertEquals(SessionNotice.EXPIRED, model.await<SessionState.SignedOut>().notice)
            assertNull(fixture.stored)
            assertEquals(if (localExpired) 0 else 1, fixture.gets)
          }
        }
      }
    }

  @Test
  fun failedSessionCheckHidesIdentityButKeepsCredentialsForExplicitRetry() = runBlocking {
    withContext(Dispatchers.Main) {
      Fixture().use { fixture ->
        fixture.stored = fixture.validToken
        val model = fixture.start()
        model.await<SessionState.SignedIn>()
        fixture.status = HttpStatusCode.ServiceUnavailable
        fixture.sessionGate = CompletableDeferred()
        model.onForeground()
        assertEquals(SessionState.Checking, model.state.value)
        assertTrue(model.isCacheAuthorized("u".repeat(43)))
        fixture.sessionGate?.complete(Unit)
        model.await<SessionState.Unavailable>()
        assertNotNull(fixture.stored)
        val destination = "/records/${"r".repeat(43)}"
        model.openDestination(destination)
        val pending = checkNotNull(model.pendingDestination.value)
        assertEquals(destination, pending.returnTo)
        assertNotNull(model.offlineCacheAccountId)
        assertTrue(model.consumeDestination(pending, "u".repeat(43)))
        assertNull(model.pendingDestination.value)
        fixture.status = HttpStatusCode.OK
        fixture.sessionGate = null
        model.retry()
        assertEquals("利用者A", model.await<SessionState.SignedIn>().user.displayName)
        assertNull(model.pendingDestination.value)
      }
    }
  }

  @Test
  fun logoutImmediatelyHidesUserAndNeverRetriesAnUncertainPost() = runBlocking {
    withContext(Dispatchers.Main) {
      Fixture().use { fixture ->
        fixture.stored = fixture.validToken
        val model = fixture.start()
        model.await<SessionState.SignedIn>()
        model.openDestination("/records/${"r".repeat(43)}")
        val oldRequest = checkNotNull(model.pendingDestination.value)
        fixture.logoutGate = CompletableDeferred()
        fixture.status = HttpStatusCode.ServiceUnavailable
        model.logout()
        model.logout()
        assertEquals(SessionState.SigningOut, model.state.value)
        assertNull(model.pendingDestination.value)
        assertFalse(model.consumeDestination(oldRequest, "u".repeat(43)))
        fixture.postStarted.await()
        assertNull(fixture.stored)
        assertEquals(1, fixture.cacheClears)
        fixture.logoutGate!!.complete(Unit)
        assertEquals(SessionNotice.LOCAL_LOGOUT, model.await<SessionState.SignedOut>().notice)
        assertEquals(1, fixture.posts)
        // Account switching shows only the newly verified profile.
        assertTrue(model.beginLogin())
        fixture.stored = fixture.validToken
        fixture.name = "利用者B"
        fixture.status = HttpStatusCode.OK
        model.loginResult(MobileLoginStep.Finished(MobileLoginStatus.SIGNED_IN))
        assertEquals("利用者B", model.await<SessionState.SignedIn>().user.displayName)
        assertFalse(model.consumeDestination(oldRequest, "u".repeat(43)))
      }
    }
  }

  @Test
  fun storageFailureIsClosedUntilExplicitDeletionSucceeds() = runBlocking {
    withContext(Dispatchers.Main) {
      Fixture().use { fixture ->
        fixture.readFails = true
        fixture.clearFails = true
        val model = fixture.start()
        model.await<SessionState.StorageError>()
        assertFalse(model.beginLogin())
        model.logout()
        model.await<SessionState.StorageError>()
        fixture.clearFails = false
        model.logout()
        model.await<SessionState.SignedOut>()
        assertEquals(0, fixture.gets + fixture.posts)
      }
    }
  }

  @Test
  fun serverDeadlineLocksVisibleScreenWithoutAnotherNetworkRequest() = runBlocking {
    withContext(Dispatchers.Main) {
      Fixture().use { fixture ->
        fixture.stored = fixture.validToken
        fixture.serverExpiry = fixture.now.plusSeconds(1)
        val model = fixture.start()
        assertEquals(fixture.serverExpiry, model.await<SessionState.SignedIn>().expiresAt)
        assertEquals(SessionNotice.EXPIRED, model.await<SessionState.SignedOut>().notice)
        assertNull(fixture.stored)
        assertEquals(1, fixture.gets)
      }
    }
  }

  @Test
  fun responseFinishingAfterLogoutCannotBeUsedForTheOldAccount() = runBlocking {
    withContext(Dispatchers.Main) {
      for (rejected in listOf(false, true)) {
        Fixture().use { fixture ->
          fixture.stored = fixture.validToken
          val model = fixture.start()
          model.await<SessionState.SignedIn>()
          val entered = CompletableDeferred<Unit>()
          val finish = CompletableDeferred<String>()
          val pending = async {
            model.withAuthorizedToken {
              entered.complete(Unit)
              val result = finish.await()
              if (rejected) throw MobileAuthException(MobileAuthFailure.AUTHENTICATION_REQUIRED)
              result
            }
          }
          entered.await()
          model.logout()
          model.await<SessionState.SignedOut>()
          yield()
          assertTrue(model.beginLogin())
          fixture.stored = StoredToken("x".repeat(43), fixture.validToken.expiresAt)
          model.loginResult(MobileLoginStep.Finished(MobileLoginStatus.SIGNED_IN))
          model.await<SessionState.SignedIn>()
          finish.complete("古い利用者の記録")
          assertNull(pending.await())
          assertTrue(model.isCacheAuthorized("u".repeat(43)))
        }
      }
    }
  }

  @Test
  fun offlinePermitSurvivesRestartButNotAnUnverifiedTokenOrExplicitDenial() = runBlocking {
    withContext(Dispatchers.Main) {
      val permit =
        CacheAuthorization(
          "u".repeat(43),
          Instant.parse("2030-01-01T00:00:00Z"),
          Instant.parse("2030-01-01T00:10:00Z"),
        )
      for (status in
        listOf(
          HttpStatusCode.ServiceUnavailable,
          HttpStatusCode.Forbidden,
          HttpStatusCode.Unauthorized,
          HttpStatusCode.Found,
        )) {
        Fixture().use { fixture ->
          fixture.stored =
            StoredToken(fixture.validToken.accessToken, fixture.validToken.expiresAt, permit)
          fixture.status = status
          val model = fixture.start()
          if (status in listOf(HttpStatusCode.Unauthorized, HttpStatusCode.Forbidden)) {
            model.await<SessionState.SignedOut>()
          } else model.await<SessionState.Unavailable>()
          assertEquals(
            status == HttpStatusCode.ServiceUnavailable,
            model.isCacheAuthorized(permit.accountId),
          )
          assertFalse(model.isCacheAuthorized("v".repeat(43)))
          assertEquals(0, fixture.cacheClears)
        }
      }
      Fixture().use { fixture ->
        fixture.stored = fixture.validToken // Deployed v1 token has no verified account permit.
        fixture.status = HttpStatusCode.ServiceUnavailable
        val model = fixture.start()
        model.await<SessionState.Unavailable>()
        assertNull(model.offlineCacheAccountId)
      }
    }
  }

  @Test
  fun absoluteDeadlineCannotBeExtendedAndExpiryPreservesRecordsForReauthentication() = runBlocking {
    withContext(Dispatchers.Main) {
      Fixture().use { fixture ->
        fixture.stored = fixture.validToken
        fixture.serverExpiry = fixture.now.plusSeconds(90L * 86_400 + 600)
        val model = fixture.start()
        assertEquals(fixture.validToken.expiresAt, model.await<SessionState.SignedIn>().expiresAt)
        val saved = fixture.stored!!
        assertEquals(saved.expiresAt, saved.cacheAuthorization!!.expiresAt)
        assertEquals(listOf("u".repeat(43)), fixture.activatedAccounts)
      }
      Fixture().use { fixture ->
        val past = fixture.now.minusSeconds(90L * 86_400)
        fixture.stored =
          StoredToken(
            "t".repeat(43),
            fixture.now,
            CacheAuthorization("u".repeat(43), past, fixture.now),
          )
        val model = fixture.start()
        model.await<SessionState.SignedOut>()
        assertNull(model.offlineCacheAccountId)
        assertEquals(0, fixture.cacheClears)
        yield()
        assertTrue(model.beginLogin())
        fixture.stored = fixture.validToken
        model.loginResult(MobileLoginStep.Finished(MobileLoginStatus.SIGNED_IN))
        model.await<SessionState.SignedIn>()
        assertTrue(model.isCacheAuthorized("u".repeat(43)))
        assertEquals(0, fixture.cacheClears)
      }
    }
  }

  @Test
  fun failedCacheDeletionStillClearsCredentialsAndPreventsLoginUntilRetried() = runBlocking {
    withContext(Dispatchers.Main) {
      Fixture().use { fixture ->
        fixture.stored = fixture.validToken
        val model = fixture.start()
        model.await<SessionState.SignedIn>()
        fixture.cacheClearFails = true
        model.logout()
        model.await<SessionState.StorageError>()
        assertNull(fixture.stored)
        assertTrue(fixture.logoutPending)
        assertNull(model.offlineCacheAccountId)
        assertFalse(model.beginLogin())
        fixture.cacheClearFails = false
        yield()
        model.logout()
        model.await<SessionState.SignedOut>()
        assertEquals(2, fixture.cacheClears)
        assertEquals(1, fixture.posts)
        assertFalse(fixture.logoutPending)
      }
    }
  }

  @Test
  fun pendingLogoutAfterRestartNeverRestoresTheSessionAndCompletesCleanup() = runBlocking {
    withContext(Dispatchers.Main) {
      Fixture().use { fixture ->
        fixture.stored = fixture.validToken
        fixture.logoutPending = true
        val model = fixture.start()
        model.await<SessionState.SignedOut>()
        assertEquals(0, fixture.gets)
        assertEquals(1, fixture.cacheClears)
        assertEquals(1, fixture.posts)
        assertNull(fixture.stored)
        assertFalse(fixture.logoutPending)
        assertNull(model.offlineCacheAccountId)
      }
    }
  }

  @Test
  fun pendingLogoutWithoutReadableCredentialsResumesRecordDeletionBeforeAllowingLogin() =
    runBlocking {
      withContext(Dispatchers.Main) {
        for (readFails in listOf(false, true)) {
          Fixture().use { fixture ->
            // A prior logout erased credentials, but failed before the record deletion marker.
            fixture.logoutPending = true
            fixture.readFails = readFails
            fixture.cacheClearFails = true
            val model = fixture.start()
            model.await<SessionState.StorageError>()
            assertTrue(fixture.logoutPending)
            assertFalse(model.beginLogin())
            assertEquals(0, fixture.gets + fixture.posts)
            fixture.cacheClearFails = false
            yield()
            model.logout()
            model.await<SessionState.SignedOut>()
            assertFalse(fixture.logoutPending)
            assertEquals(2, fixture.cacheClears)
            assertTrue(model.beginLogin())
          }
        }
      }
    }

  private suspend inline fun <reified T : SessionState> MobileSessionModel.await(): T =
    withTimeout(5_000) { state.first { it is T } as T }

  private class Fixture : AutoCloseable {
    val now = Instant.parse("2030-01-01T00:00:00Z")
    val validToken = StoredToken("t".repeat(43), now.plusSeconds(600))
    var stored: StoredToken? = null
    var serverExpiry = validToken.expiresAt
    var name = "利用者A"
    var readFails = false
    var clearFails = false
    var cacheClearFails = false
    var logoutPending = false
    var cacheClears = 0
    var notificationRevocations = 0
    val activatedAccounts = mutableListOf<String>()
    var gets = 0
    var posts = 0
    var status = HttpStatusCode.OK
    var sessionGate: CompletableDeferred<Unit>? = null
    var sessionStarted = CompletableDeferred<Unit>()
    var activationGate: CompletableDeferred<Unit>? = null
    var activationStarted = CompletableDeferred<Unit>()
    var activationJob: Job? = null
    var logoutGate: CompletableDeferred<Unit>? = null
    val postStarted = CompletableDeferred<Unit>()
    val owner = ViewModelStore()
    val client =
      MobileAuthClient(
        MockEngine { request ->
          when (request.url.encodedPath.substringAfterLast('/')) {
            "session" -> {
              gets++
              sessionStarted.complete(Unit)
              sessionGate?.await()
              respond(
                """{"schemaVersion":1,"isAdmin":false,"cacheAccountId":"${"u".repeat(43)}","expiresAt":"$serverExpiry",
            "user":{"displayName":"$name","avatar":{"kind":"placeholder","alt":"架空","fallbackVariant":"cyan"}}}""",
                status,
                headersOf(HttpHeaders.ContentType, "application/json"),
              )
            }
            "logout" -> {
              posts++
              postStarted.complete(Unit)
              logoutGate?.await()
              respond("", if (status == HttpStatusCode.OK) HttpStatusCode.NoContent else status)
            }
            else -> error("unexpected_test_request")
          }
        },
      )

    fun start(): MobileSessionModel =
      MobileSessionModel(
          client,
          {
            assertNotEquals(Looper.getMainLooper(), Looper.myLooper())
            if (readFails) throw TokenStorageException()
            stored
          },
          {
            assertFalse(logoutPending)
            stored = it
          },
          {
            assertNotEquals(Looper.getMainLooper(), Looper.myLooper())
            if (clearFails) throw TokenStorageException()
            stored = null
          },
          { expected ->
            assertNotEquals(Looper.getMainLooper(), Looper.myLooper())
            stored
              ?.takeIf { it.accessToken == expected }
              ?.let { stored = StoredToken(it.accessToken, it.expiresAt) }
          },
          {
            logoutPending = true
          },
          { logoutPending },
          {
            assertNull(stored)
            assertFalse(cacheClearFails)
            logoutPending = false
          },
          {
            activationJob = currentCoroutineContext()[Job]
            activationStarted.complete(Unit)
            activationGate?.await()
            activatedAccounts.add(it)
          },
          {
            cacheClears++
            if (cacheClearFails) throw dev.pitekusu.shittim.records.storage.RecordCacheException()
          },
          Clock.fixed(now, ZoneOffset.UTC),
          revokeSessionWork = { notificationRevocations++ },
        )
        .also { owner.put("session", it) }

    override fun close() {
      owner.clear()
      client.close()
    }
  }
}
