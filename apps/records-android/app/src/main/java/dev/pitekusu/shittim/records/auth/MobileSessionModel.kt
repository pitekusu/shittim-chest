package dev.pitekusu.shittim.records.auth

import androidx.annotation.MainThread
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dev.pitekusu.shittim.records.STUDENT_GALLERY_PATH
import dev.pitekusu.shittim.records.isRecordsAppLinkPath
import dev.pitekusu.shittim.records.storage.RecordCacheException
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.time.temporal.ChronoUnit
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal enum class SessionNotice {
  EXPIRED,
  CANCELLED,
  LOGIN_FAILED,
  BROWSER_UNAVAILABLE,
  LOCAL_LOGOUT,
  REAUTH_REQUIRED,
}

// No credentials or saved UI state. Leaving SignedIn drops the previous user's profile.
internal sealed interface SessionState {
  data object Checking : SessionState

  class SignedOut(val notice: SessionNotice? = null) : SessionState

  data object Browser : SessionState

  class SignedIn(
    val user: MobileSessionUser,
    val cacheAccountId: String,
    val expiresAt: Instant,
  ) : SessionState

  data object SigningOut : SessionState

  data object Unavailable : SessionState

  data object StorageError : SessionState
}

// Identity matters: a late consumer must not discard a newer request for the same destination.
internal class PendingDestination(val returnTo: String)

/** Activity-retained authentication lifetime; Nav3 owns the visible destination. */
@MainThread
internal class MobileSessionModel(
  private val client: MobileAuthClient,
  private val readToken: () -> StoredToken?,
  private val saveToken: (StoredToken) -> Unit,
  private val clearToken: () -> Unit,
  private val invalidateCacheAuthorization: (String) -> Unit,
  private val beginLocalLogout: () -> Unit,
  private val isLocalLogoutPending: () -> Boolean,
  private val completeLocalLogout: () -> Unit,
  private val activateCacheAccount: suspend (String) -> Unit,
  private val clearRecords: suspend () -> Unit,
  private val clock: Clock = Clock.systemUTC(),
  private val revokeSessionWork: () -> Unit = {},
) : ViewModel() {
  private val mutableState = MutableStateFlow<SessionState>(SessionState.Checking)
  val state = mutableState.asStateFlow()
  // Presentation-only event count. Restored/foreground sessions never trigger a login effect.
  private val mutableLoginCompletion = MutableStateFlow(0)
  val loginCompletion = mutableLoginCompletion.asStateFlow()
  private val mutableCachePermit = MutableStateFlow<CacheAuthorization?>(null)
  val cachePermit = mutableCachePermit.asStateFlow()
  private var token: StoredToken? = null
  private var pendingLogoutToken: StoredToken? = null
  private var operation: Job? = null
  private var expiry: Job? = null
  private val mutablePendingDestination = MutableStateFlow<PendingDestination?>(null)
  val pendingDestination = mutablePendingDestination.asStateFlow()
  private var loginReturnTo = "/"
  private var offlineAllowed = false
  private var cacheAccessBlocked = false

  val loginDestination: String
    get() =
      if (state.value == SessionState.Browser) loginReturnTo
      else mutablePendingDestination.value?.returnTo ?: "/"

  // Offline readers receive neither credentials nor a persisted profile.
  val offlineCacheAccountId: String?
    get() {
      val currentState = state.value
      val active = token ?: return null
      val authorization = active.cacheAuthorization ?: return null
      if (mutableCachePermit.value !== authorization) return null
      val readable =
        (currentState is SessionState.SignedIn &&
          currentState.cacheAccountId == authorization.accountId) ||
          currentState == SessionState.Checking ||
          (currentState == SessionState.Unavailable && offlineAllowed)
      return authorization.accountId.takeIf {
        readable &&
          authorization.permits(clock.instant()) &&
          state.value === currentState &&
          token === active
      }
    }

  fun isCacheAuthorized(accountId: String): Boolean = offlineCacheAccountId == accountId

  init {
    refresh()
  }

  fun onForeground() {
    if (state.value is SessionState.SignedIn || state.value == SessionState.Unavailable) refresh()
  }

  fun onAuthenticationRequired() {
    val rejected = token ?: return
    // A rejected request blocks saved reads immediately, even during an ongoing check.
    // Only a successful server check may issue a new permit; connectivity failure cannot.
    cacheAccessBlocked = true
    revokeSessionWork()
    mutableCachePermit.value = null
    offlineAllowed = false
    mutableState.value = SessionState.Checking
    val verification = operation
    verification?.cancel()
    operation = viewModelScope.launch {
      try {
        // Join any older token write before stripping the matching persisted permit.
        // Activity cancellation cannot interrupt this known-denial persistence.
        withContext(NonCancellable) {
          verification?.join()
          withContext(Dispatchers.IO) { invalidateCacheAuthorization(rejected.accessToken) }
        }
        if (token === rejected && state.value == SessionState.Checking) {
          operation = null
          refresh() // Only a check started after the durable lock may reopen records.
        }
      } catch (error: CancellationException) {
        throw error
      } catch (_: TokenStorageException) {
        if (token === rejected) mutableState.value = SessionState.StorageError
      }
    }
  }

  fun onSyncAuthenticationRequired() {
    // WorkData deliberately contains no credential/session identity. The worker
    // invalidates its own stored permit with a token comparison; inspect that result.
    viewModelScope.launch {
      val active = token ?: return@launch
      val stored =
        try {
          withContext(Dispatchers.IO) { readToken() }
        } catch (_: TokenStorageException) {
          if (token === active) {
            mutableCachePermit.value = null
            mutableState.value = SessionState.StorageError
          }
          return@launch
        }
      if (token !== active) return@launch
      if (
        stored?.accessToken == active.accessToken &&
          stored.cacheAuthorization?.accountId == active.cacheAuthorization?.accountId &&
          stored.cacheAuthorization?.permits(clock.instant()) == true
      )
        onForeground()
      else onAuthenticationRequired()
    }
  }

  fun retry() {
    if (state.value == SessionState.Unavailable) refresh()
  }

  /**
   * Permission upgrade is not logout: keep encrypted drafts and record keys for the same account.
   */
  fun reauthenticate(onReady: () -> Unit) {
    if (state.value !is SessionState.SignedIn || operation?.isActive == true) return
    val verification = operation
    verification?.cancel()
    expiry?.cancel()
    revokeSessionWork()
    token = null
    mutableCachePermit.value = null
    offlineAllowed = false
    mutableState.value = SessionState.Checking
    operation = viewModelScope.launch {
      try {
        withContext(NonCancellable) {
          verification?.join()
          withContext(Dispatchers.IO) { clearToken() }
        }
        mutableState.value = SessionState.SignedOut(SessionNotice.REAUTH_REQUIRED)
        operation = null
        onReady()
      } catch (error: CancellationException) {
        throw error
      } catch (_: TokenStorageException) {
        mutableState.value = SessionState.StorageError
      }
    }
  }

  fun openDestination(destination: String) {
    if (
      !isRecordsAppLinkPath(destination) ||
        (state.value == SessionState.Browser && destination != STUDENT_GALLERY_PATH) ||
        state.value == SessionState.SigningOut
    )
      return
    mutablePendingDestination.value = PendingDestination(destination)
  }

  fun consumeDestination(request: PendingDestination, accountId: String): Boolean {
    if (!isCacheAuthorized(accountId) || mutablePendingDestination.value !== request) return false
    mutablePendingDestination.value = null
    return true
  }

  fun discardDestination() {
    mutablePendingDestination.value = null
  }

  // The token is available only inside the request callback, never in a UI state or saved value.
  // A response that finishes after logout, expiry, or a new session cannot be displayed.
  suspend fun <T> withAuthorizedToken(request: suspend (String) -> T): T? {
    val signedIn = state.value as? SessionState.SignedIn ?: return null
    val active = token ?: return null
    if (!active.expiresAt.isAfter(clock.instant()) || !isCacheAuthorized(signedIn.cacheAccountId))
      return null
    val result =
      try {
        request(active.accessToken)
      } catch (error: CancellationException) {
        throw error
      } catch (error: Exception) {
        // An old credential's failure cannot lock a newly authenticated session.
        // The same credential's rejection still matters during a foreground check.
        if (token?.accessToken != active.accessToken) return null
        throw error
      }
    return result.takeIf {
      state.value === signedIn &&
        token === active &&
        active.expiresAt.isAfter(clock.instant()) &&
        isCacheAuthorized(signedIn.cacheAccountId)
    }
  }

  // Claim synchronously, before launching the Activity, to ignore double taps.
  fun beginLogin(destination: String = loginDestination): Boolean {
    // The gallery remains queued in this model. The OAuth API only needs the home return path.
    val returnTo = if (destination == STUDENT_GALLERY_PATH) "/" else destination
    if (
      !isMobileReturnTo(returnTo) ||
        state.value !is SessionState.SignedOut ||
        operation?.isActive == true
    )
      return false
    loginReturnTo = returnTo
    mutableState.value = SessionState.Browser
    return true
  }

  fun loginResult(result: MobileLoginStep.Finished) {
    if (state.value != SessionState.Browser) return
    if (result.status == MobileLoginStatus.SIGNED_IN) {
      loginReturnTo = result.returnTo?.takeIf(::isMobileReturnTo) ?: "/"
      refresh(afterLogin = true) // Re-read and validate the saved token, not the Activity result.
    } else {
      mutableState.value =
        when (result.status) {
          MobileLoginStatus.STORAGE_UNAVAILABLE -> SessionState.StorageError
          MobileLoginStatus.CANCELLED -> SessionState.SignedOut(SessionNotice.CANCELLED)
          MobileLoginStatus.EXPIRED -> SessionState.SignedOut(SessionNotice.EXPIRED)
          MobileLoginStatus.BROWSER_UNAVAILABLE ->
            SessionState.SignedOut(SessionNotice.BROWSER_UNAVAILABLE)
          else -> SessionState.SignedOut(SessionNotice.LOGIN_FAILED)
        }
    }
  }

  fun logout() {
    val restoredCheck = state.value == SessionState.Checking && offlineCacheAccountId != null
    if (
      ((operation?.isActive == true || state.value == SessionState.Checking) && !restoredCheck) ||
        state.value == SessionState.Browser ||
        state.value is SessionState.SignedOut
    )
      return
    val verification = operation.takeIf { restoredCheck }
    verification?.cancel()
    expiry?.cancel()
    val previous = pendingLogoutToken ?: token
    pendingLogoutToken = previous
    revokeSessionWork()
    token = null
    mutableCachePermit.value = null
    offlineAllowed = false
    mutableState.value = SessionState.SigningOut
    mutablePendingDestination.value = null
    loginReturnTo = "/"
    operation = viewModelScope.launch {
      try {
        finishLogout(previous, verification)
      } catch (error: CancellationException) {
        throw error
      } catch (_: TokenStorageException) {
        mutableState.value = SessionState.StorageError
      } catch (_: RecordCacheException) {
        mutableState.value = SessionState.StorageError
      }
    }
  }

  /** A demo transition also erases cache left by expiry or cancelled reauthentication. */
  suspend fun logoutForDemo() {
    val verification = operation
    verification?.cancel()
    expiry?.cancel()
    val previous = pendingLogoutToken ?: token
    revokeSessionWork()
    token = null
    mutableCachePermit.value = null
    offlineAllowed = false
    mutableState.value = SessionState.SigningOut
    verification?.join()
    // A cancelled startup read may not have populated the in-memory token yet.
    val stored =
      previous
        ?: try {
          withContext(Dispatchers.IO) { readToken() }
        } catch (_: TokenStorageException) {
          null
        } // An unreadable token can still be erased safely.
    finishLogout(stored)
    operation = null
  }

  private suspend fun finishLogout(previous: StoredToken?, verification: Job? = null) {
    revokeSessionWork()
    pendingLogoutToken = previous // A failed local deletion can retry without losing revocation.
    token = null
    mutableCachePermit.value = null
    offlineAllowed = false
    mutablePendingDestination.value = null
    loginReturnTo = "/"
    mutableState.value = SessionState.SigningOut
    withContext(NonCancellable) {
      withContext(Dispatchers.IO) { beginLocalLogout() }
      // Persist deletion intent before waiting; an Activity exit cannot resume the old check.
      verification?.join()
      try {
        clearRecords()
      } finally {
        withContext(Dispatchers.IO) { clearToken() }
      }
      // Do not acknowledge intent if record deletion failed before its own marker was written.
      withContext(Dispatchers.IO) { completeLocalLogout() }
    }
    pendingLogoutToken = null // Claim before the one POST; never replay an uncertain request.
    var notice: SessionNotice? = null
    if (previous != null) {
      try {
        client.logout(previous.accessToken)
      } catch (error: MobileAuthException) {
        if (error.failure != MobileAuthFailure.AUTHENTICATION_REQUIRED)
          notice = SessionNotice.LOCAL_LOGOUT
      }
    }
    mutableState.value = SessionState.SignedOut(notice)
  }

  private fun refresh(afterLogin: Boolean = false) {
    if (operation?.isActive == true) return
    offlineAllowed = false
    mutableState.value = SessionState.Checking
    operation = viewModelScope.launch {
      try {
        if (withContext(Dispatchers.IO) { isLocalLogoutPending() }) {
          val previous =
            withContext(Dispatchers.IO) {
              // Credential loss must not block the independent, durable record cleanup request.
              try {
                readToken()
              } catch (_: TokenStorageException) {
                null
              }
            }
          finishLogout(previous)
          return@launch
        }
        val stored = withContext(Dispatchers.IO) { readToken() }
        token = stored
        if (stored == null) {
          mutableCachePermit.value = null
          mutableState.value = SessionState.SignedOut()
        } else if (!stored.expiresAt.isAfter(clock.instant())) {
          expire()
        } else {
          // Restore only an already-verified, unexpired local permit, never a profile.
          // Repository reads still require the matching existing cache owner on disk.
          mutableCachePermit.value =
            stored.cacheAuthorization?.takeIf {
              !cacheAccessBlocked && it.permits(clock.instant())
            }
          scheduleExpiry(
            minOf(stored.expiresAt, stored.cacheAuthorization?.expiresAt ?: stored.expiresAt),
          )
          val response = client.session(stored.accessToken)
          // Neither a stale response nor a longer server value can extend the saved deadline.
          val verifiedAt = clock.instant().truncatedTo(ChronoUnit.SECONDS)
          val deadline =
            minOf(stored.expiresAt, response.expiresAt, verifiedAt.plus(Duration.ofDays(90)))
          if (!deadline.isAfter(clock.instant())) expire()
          else {
            // Switch/erase before issuing a new permit, even when no record is fetched afterward.
            if (stored.cacheAuthorization?.accountId != response.cacheAccountId) {
              revokeSessionWork()
            }
            if (mutableCachePermit.value?.accountId != response.cacheAccountId)
              mutableCachePermit.value = null
            activateCacheAccount(response.cacheAccountId)
            val authorized =
              StoredToken(
                stored.accessToken,
                deadline,
                CacheAuthorization(response.cacheAccountId, verifiedAt, deadline),
              )
            withContext(Dispatchers.IO) { saveToken(authorized) }
            token = authorized
            if (!deadline.isAfter(clock.instant())) expire()
            else {
              cacheAccessBlocked = false
              mutableCachePermit.value = authorized.cacheAuthorization
              mutableState.value =
                SessionState.SignedIn(response.user, response.cacheAccountId, deadline)
              if (afterLogin) {
                if (mutablePendingDestination.value == null && loginReturnTo != "/") {
                  mutablePendingDestination.value = PendingDestination(loginReturnTo)
                }
                mutableLoginCompletion.value++
              }
              scheduleExpiry(deadline)
            }
          }
        }
      } catch (error: CancellationException) {
        throw error
      } catch (_: TokenStorageException) {
        revokeSessionWork()
        mutableCachePermit.value = null
        mutableState.value = SessionState.StorageError
      } catch (_: RecordCacheException) {
        revokeSessionWork()
        mutableCachePermit.value = null
        mutableState.value = SessionState.StorageError
      } catch (error: MobileAuthException) {
        if (
          error.failure in
            setOf(MobileAuthFailure.AUTHENTICATION_REQUIRED, MobileAuthFailure.FORBIDDEN)
        ) {
          try {
            expire()
          } catch (_: TokenStorageException) {
            mutableState.value = SessionState.StorageError
          }
        } else {
          // Only connectivity/service failures allow the already-verified offline permit.
          offlineAllowed =
            !cacheAccessBlocked &&
              error.failure in setOf(MobileAuthFailure.NETWORK, MobileAuthFailure.UNAVAILABLE)
          if (!offlineAllowed) mutableCachePermit.value = null
          mutableState.value = SessionState.Unavailable
          token?.let { stored ->
            scheduleExpiry(
              minOf(stored.expiresAt, stored.cacheAuthorization?.expiresAt ?: stored.expiresAt),
            )
          }
        }
      }
    }
  }

  private fun scheduleExpiry(deadline: Instant) {
    expiry?.cancel()
    expiry = viewModelScope.launch {
      delay(Duration.between(clock.instant(), deadline).toMillis().coerceAtLeast(1))
      // The monotonic delay cannot be prolonged by moving the wall clock backward in this process.
      mutableCachePermit.value = null
      mutableState.value = SessionState.Checking
      // Join any token-storage write before deletion; a late check cannot restore access.
      operation?.cancelAndJoin()
      try {
        expire()
      } catch (_: TokenStorageException) {
        mutableState.value = SessionState.StorageError
      }
    }
  }

  private suspend fun expire() {
    revokeSessionWork()
    offlineAllowed = false
    token = null
    mutableCachePermit.value = null
    withContext(Dispatchers.IO) { clearToken() }
    // Preserve record keys/ciphertext. Same-account reauthentication can unlock them again.
    // Keep unconsumed external links. The caller supplies Nav3's current route at the next login.
    // Explicit logout still clears pending requests when switching accounts.
    mutableState.value = SessionState.SignedOut(SessionNotice.EXPIRED)
  }

  override fun onCleared() {
    expiry?.cancel()
    token = null
    mutableCachePermit.value = null
    pendingLogoutToken = null
    client.close()
  }
}
