package dev.pitekusu.shittim.records

import android.content.Context
import android.util.Log
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.ListenableWorker
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.await
import com.google.firebase.installations.FirebaseInstallations
import com.google.firebase.messaging.FirebaseMessaging
import dev.pitekusu.shittim.records.auth.KeystoreTokenStore
import dev.pitekusu.shittim.records.auth.MobileAuthClient
import dev.pitekusu.shittim.records.auth.MobileAuthException
import dev.pitekusu.shittim.records.auth.MobileAuthFailure
import dev.pitekusu.shittim.records.auth.StoredToken
import java.io.IOException
import java.time.Instant
import java.util.concurrent.TimeUnit
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

internal object RecordNotificationRegistration {
  private const val WORK = "records-notification-registration-v1"
  internal const val RECOVERY_WORK = "records-notification-recovery-v1"

  fun onRegistered(context: Context, installationId: String) {
    val afterCurrent =
      synchronized(RecordNotifications.lock) {
        try {
          if (!ReviewDemoModeStore.productionAllowed(context)) return@synchronized null
          val settings = RecordNotificationSettings(context)
          val store = KeystoreTokenStore(context)
          val token = if (store.isLogoutPending()) null else store.read()
          val now = Instant.now()
          if (
            RecordNotifications.locallyRevoked ||
              !settings.optedIn ||
              !RecordNotifications.permitted(context) ||
              token == null ||
              token.expiresAt <= now ||
              token.cacheAuthorization?.permits(now) != true ||
              (settings.binding != null &&
                settings.sessionFingerprint != notificationSessionFingerprint(token.accessToken))
          ) {
            null
          } else {
            // Cancelling an await does not cancel the Google Task. Its late success must
            // reconcile a first/timed-out registration, even if the last work failed.
            val reconcile =
              settings.binding == null ||
                settings.failureStage == NotificationRegistrationStage.FIREBASE
            if (
              reconcile ||
                settings.deliveryFingerprint != notificationSessionFingerprint(installationId)
            )
              reconcile
            else null
          }
        } catch (_: Exception) {
          null
        }
      }
    synchronized(RecordNotifications.lock) {
      if (!ReviewDemoModeStore.productionAllowed(context)) return
      if (afterCurrent == true) {
        // APPEND would inherit an imminent failure. This independent, durable work
        // observes the existing chain's terminal state before enqueuing reconciliation.
        WorkManager.getInstance(context)
          .enqueueUniqueWork(
            RECOVERY_WORK,
            ExistingWorkPolicy.KEEP,
            OneTimeWorkRequestBuilder<RecordNotificationRecoveryWorker>().build(),
          )
      } else if (afterCurrent == false) schedule(context)
    }
  }

  fun schedule(context: Context, replace: Boolean = false, afterCurrent: Boolean = false) {
    synchronized(RecordNotifications.lock) {
      if (!RecordNotifications.configured(context)) return
      WorkManager.getInstance(context)
        .enqueueUniqueWork(
          WORK,
          when {
            replace -> ExistingWorkPolicy.REPLACE
            afterCurrent -> ExistingWorkPolicy.APPEND_OR_REPLACE
            else -> ExistingWorkPolicy.KEEP
          },
          OneTimeWorkRequestBuilder<RecordNotificationWorker>()
            .setConstraints(
              Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build(),
            )
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .build(),
        )
    }
  }

  fun cancel(context: Context) {
    WorkManager.getInstance(context).also {
      it.cancelUniqueWork(WORK)
      it.cancelUniqueWork(RECOVERY_WORK)
    }
  }

  suspend fun cancelAndAwait(context: Context) {
    val manager = WorkManager.getInstance(context)
    manager.cancelUniqueWork(WORK).await()
    manager.cancelUniqueWork(RECOVERY_WORK).await()
    manager.getWorkInfosForUniqueWorkFlow(WORK).first { work -> work.all { it.state.isFinished } }
    manager.getWorkInfosForUniqueWorkFlow(RECOVERY_WORK).first { work ->
      work.all { it.state.isFinished }
    }
  }

  internal suspend fun recover(context: Context) {
    if (!ReviewDemoModeStore.productionAllowed(context)) return
    WorkManager.getInstance(context).getWorkInfosForUniqueWorkFlow(WORK).first { work ->
      work.all { it.state.isFinished }
    }
    val needed =
      synchronized(RecordNotifications.lock) {
        val settings = RecordNotificationSettings(context)
        val store = KeystoreTokenStore(context)
        val token = if (store.isLogoutPending()) null else store.read()
        val now = Instant.now()
        ReviewDemoModeStore.productionAllowed(context) &&
          !RecordNotifications.locallyRevoked &&
          settings.optedIn &&
          RecordNotifications.permitted(context) &&
          token != null &&
          token.expiresAt > now &&
          token.cacheAuthorization?.permits(now) == true &&
          ((settings.binding == null && settings.failureStage == null) ||
            settings.failureStage == NotificationRegistrationStage.FIREBASE)
      }
    if (needed) schedule(context)
  }
}

/** WorkManager owns persistence and observation; no token or FID is stored in WorkData. */
internal class RecordNotificationRecoveryWorker(context: Context, parameters: WorkerParameters) :
  CoroutineWorker(context, parameters) {
  override suspend fun doWork(): Result =
    withContext(Dispatchers.IO) {
      try {
        RecordNotificationRegistration.recover(applicationContext)
        Result.success()
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        Result.failure()
      }
    }
}

/**
 * Reads credentials only while running; WorkData never contains tokens, bindings or record text.
 */
internal class RecordNotificationWorker(context: Context, parameters: WorkerParameters) :
  CoroutineWorker(context, parameters) {
  override suspend fun doWork(): Result =
    withContext(Dispatchers.IO) {
      if (!RecordNotifications.configured(applicationContext)) Result.success()
      else registerRecordNotifications(applicationContext, runAttemptCount)
    }
}

/** The production SDK/API boundary is callable with synthetic inputs, without another DI layer. */
internal suspend fun registerRecordNotifications(
  context: Context,
  attempt: Int,
  client: () -> MobileAuthClient = { MobileAuthClient() },
  installation: suspend (Boolean) -> String = { register ->
    FirebaseMessaging.getInstance().also { messaging ->
      messaging.isAutoInitEnabled = false
      if (register) messaging.register().await()
    }
    FirebaseInstallations.getInstance().id.await()
  },
  clock: () -> Instant = Instant::now,
  firebaseTimeoutMillis: Long = 30_000,
): ListenableWorker.Result {
  val productionEpoch =
    ReviewDemoModeStore.productionEpoch(context) ?: return ListenableWorker.Result.success()
  fun productionCurrent() = ReviewDemoModeStore.productionEpoch(context) == productionEpoch
  val store = KeystoreTokenStore(context)
  var active: StoredToken? = null
  var stage = NotificationRegistrationStage.SESSION
  var expectedBinding = RecordNotificationSettings(context).binding
  var expectedSession = RecordNotificationSettings(context).sessionFingerprint
  try {
    val stored = if (store.isLogoutPending()) null else store.read()
    active = stored
    val permit = stored?.cacheAuthorization
    if (!productionCurrent()) return ListenableWorker.Result.success()
    if (stored == null || stored.expiresAt <= clock() || permit?.permits(clock()) != true) {
      RecordNotifications.revoke(context)
      return ListenableWorker.Result.success()
    }
    val enabled =
      synchronized(RecordNotifications.lock) {
        productionCurrent() &&
          !RecordNotifications.locallyRevoked &&
          RecordNotificationSettings(context).optedIn &&
          RecordNotifications.permitted(context)
      }
    if (!productionCurrent()) return ListenableWorker.Result.success()
    if (!enabled) {
      // OS denial suppresses delivery and unregisters without changing the app's ON/OFF choice.
      val binding =
        synchronized(RecordNotifications.lock) {
          val settings = RecordNotificationSettings(context)
          // An older worker must not disable a generation explicitly enabled meanwhile.
          if (
            !productionCurrent() ||
              !currentNotificationSession(store, stored, clock()) ||
              (settings.optedIn && RecordNotifications.permitted(context))
          ) {
            return@synchronized null
          }
          settings.clearRegistration()
          settings.binding.takeIf {
            settings.sessionFingerprint == notificationSessionFingerprint(stored.accessToken)
          }
        } ?: return ListenableWorker.Result.success()
      stage = NotificationRegistrationStage.FIREBASE
      if (!productionCurrent()) return ListenableWorker.Result.success()
      val fcm =
        withTimeoutOrNull(firebaseTimeoutMillis) { installation(false) }
          ?: throw IOException("notification_firebase_timeout")
      stage = NotificationRegistrationStage.UNREGISTER
      if (productionCurrent() && currentNotificationSession(store, stored, clock()))
        client().use {
          it.unregisterNotifications(stored.accessToken, fcm, binding)
        }
      // Local gating and server DELETE suffice; an asynchronous SDK unregister could finish
      // after a newer opt-in/account registration and disable that newer generation.
      return ListenableWorker.Result.success()
    }
    stage = NotificationRegistrationStage.FIREBASE
    if (!productionCurrent()) return ListenableWorker.Result.success()
    val fcm =
      withTimeoutOrNull(firebaseTimeoutMillis) { installation(true) }
        ?: throw IOException("notification_firebase_timeout")
    stage = NotificationRegistrationStage.SAVE
    val binding =
      synchronized(RecordNotifications.lock) {
        val settings = RecordNotificationSettings(context)
        if (
          !productionCurrent() ||
            RecordNotifications.locallyRevoked ||
            !currentNotificationSession(store, stored, clock()) ||
            !settings.optedIn ||
            !RecordNotifications.permitted(context)
        )
          null
        else settings.bindingFor(stored.accessToken, fcm)
      } ?: return ListenableWorker.Result.success()
    expectedBinding = binding
    expectedSession = notificationSessionFingerprint(stored.accessToken)
    val started = clock()
    stage = NotificationRegistrationStage.REGISTER
    if (!productionCurrent()) return ListenableWorker.Result.success()
    val serverExpiry = client().use { it.registerNotifications(stored.accessToken, fcm, binding) }
    stage = NotificationRegistrationStage.EXPIRY
    // Local verification may conservatively shorten the server's absolute deadline.
    // Cap local delivery instead of rejecting a valid registration or extending a permit.
    val expires = minOf(serverExpiry, stored.expiresAt, checkNotNull(permit).expiresAt)
    check(expires > clock())
    stage = NotificationRegistrationStage.SAVE
    synchronized(RecordNotifications.lock) {
      if (
        productionCurrent() &&
          currentNotificationSession(store, stored, clock()) &&
          RecordNotifications.permitted(context)
      ) {
        RecordNotificationSettings(context).registered(binding, started, expires)
      }
    }
    return ListenableWorker.Result.success()
  } catch (error: CancellationException) {
    throw error
  } catch (error: Exception) {
    if (!productionCurrent()) return ListenableWorker.Result.success()
    val category = notificationRegistrationFailure(stage, error)
    val retry = category.retryable && attempt < 3
    // Enums and a bounded counter are the entire diagnostic payload, including release builds.
    Log.w(
      "RecordNotifications",
      "registration_failed stage=${stage.name} category=${category.name} attempt=${(attempt + 1).coerceIn(1, 4)} retry=$retry",
    )
    if (
      error is MobileAuthException &&
        error.failure in
          setOf(MobileAuthFailure.AUTHENTICATION_REQUIRED, MobileAuthFailure.FORBIDDEN)
    ) {
      synchronized(RecordNotifications.lock) {
        if (
          productionCurrent() &&
            active?.let { currentNotificationSession(store, it, clock()) } == true
        ) {
          store.invalidateCacheAuthorization(active.accessToken)
          RecordNotifications.revoke(context)
        }
      }
      return ListenableWorker.Result.failure()
    }
    synchronized(RecordNotifications.lock) {
      val settings = RecordNotificationSettings(context)
      // A cancelled/replaced registration must not mark a newer binding or OFF setting failed.
      if (
        productionCurrent() &&
          !RecordNotifications.locallyRevoked &&
          settings.optedIn &&
          RecordNotifications.permitted(context) &&
          settings.binding == expectedBinding &&
          settings.sessionFingerprint == expectedSession
      ) {
        settings.failure(stage, category, attempt + 1, terminal = !retry)
      }
    }
    return if (retry) ListenableWorker.Result.retry() else ListenableWorker.Result.failure()
  }
}

private fun currentNotificationSession(
  store: KeystoreTokenStore,
  expected: StoredToken,
  now: Instant,
): Boolean =
  try {
    val token = if (store.isLogoutPending()) null else store.read()
    token?.accessToken == expected.accessToken &&
      token.expiresAt > now &&
      token.cacheAuthorization?.accountId == expected.cacheAuthorization?.accountId &&
      token.cacheAuthorization?.permits(now) == true
  } catch (_: Exception) {
    false
  }
