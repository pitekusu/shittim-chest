package dev.pitekusu.shittim.records

import android.content.Context
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.await
import androidx.work.workDataOf
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update

internal object RecordSyncScheduler {
  private const val PERIODIC = "records-periodic-sync-v1"
  private const val IMMEDIATE = "records-immediate-sync-v1"
  private const val GALLERY = "gallery-images-v1"
  const val GALLERY_OPENED_AT = "galleryOpenedAt"
  private val network = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
  private val mutableCacheChanges = MutableStateFlow(0L)
  // Workers and the Activity share one process. A sticky generation cannot lose the last save
  // when periodic WorkManager clears its progress/output; process restart reads the cache first.
  val cacheChanges = mutableCacheChanges.asStateFlow()

  fun cacheChanged() {
    mutableCacheChanges.update { it + 1 }
  }

  fun schedule(context: Context) {
    synchronized(RecordNotifications.lock) {
      if (!ReviewDemoModeStore.productionAllowed(context)) return
      val manager = WorkManager.getInstance(context)
      manager.enqueueUniquePeriodicWork(
        PERIODIC,
        ExistingPeriodicWorkPolicy.KEEP,
        PeriodicWorkRequestBuilder<RecordSyncWorker>(15, TimeUnit.MINUTES)
          .setInitialDelay(15, TimeUnit.MINUTES)
          .setConstraints(network)
          .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
          .build(),
      )
      syncNow(context)
    }
  }

  fun syncNow(context: Context) {
    synchronized(RecordNotifications.lock) {
      if (!ReviewDemoModeStore.productionAllowed(context)) return
      WorkManager.getInstance(context)
        .enqueueUniqueWork(
          IMMEDIATE,
          ExistingWorkPolicy.KEEP,
          OneTimeWorkRequestBuilder<RecordSyncWorker>()
            .setConstraints(network)
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .build(),
        )
    }
  }

  fun downloadGallery(context: Context, connection: RecordsConnection) {
    if (connection != RecordsConnection.Wifi) return
    synchronized(RecordNotifications.lock) {
      if (!ReviewDemoModeStore.productionAllowed(context)) return
      WorkManager.getInstance(context)
        .enqueueUniqueWork(
          GALLERY,
          ExistingWorkPolicy.KEEP,
          galleryRequest(System.currentTimeMillis()),
        )
    }
  }

  private fun galleryRequest(openedAt: Long) =
    OneTimeWorkRequestBuilder<RecordSyncWorker>()
      .setInputData(workDataOf(GALLERY_OPENED_AT to openedAt))
      .setConstraints(
        Constraints.Builder()
          .setRequiredNetworkRequest(
            NetworkRequest.Builder()
              .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
              .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
              .build(),
            NetworkType.CONNECTED,
          )
          .setRequiresStorageNotLow(true)
          .build(),
      )
      // Give the foreground request a head start. Its saved index can replace a second API read.
      .setInitialDelay(2, TimeUnit.SECONDS)
      .setBackoffCriteria(BackoffPolicy.LINEAR, 30, TimeUnit.SECONDS)
      .build()

  fun cancelGallery(context: Context) {
    WorkManager.getInstance(context).cancelUniqueWork(GALLERY)
  }

  fun cancel(context: Context) {
    val manager = WorkManager.getInstance(context)
    manager.cancelUniqueWork(GALLERY)
    manager.cancelUniqueWork(IMMEDIATE)
    manager.cancelUniqueWork(PERIODIC)
  }

  suspend fun cancelAndAwait(context: Context) {
    val manager = WorkManager.getInstance(context)
    manager.cancelUniqueWork(GALLERY).await()
    manager.cancelUniqueWork(IMMEDIATE).await()
    manager.cancelUniqueWork(PERIODIC).await()
    manager.getWorkInfosForUniqueWorkFlow(GALLERY).first { work ->
      work.all { it.state.isFinished }
    }
    manager.getWorkInfosForUniqueWorkFlow(IMMEDIATE).first { work ->
      work.all { it.state.isFinished }
    }
    manager.getWorkInfosForUniqueWorkFlow(PERIODIC).first { work ->
      work.all { it.state.isFinished }
    }
  }

  fun states(context: Context): Flow<RecordSyncState> {
    val manager = WorkManager.getInstance(context)
    return combine(
      manager.getWorkInfosForUniqueWorkFlow(PERIODIC),
      manager.getWorkInfosForUniqueWorkFlow(IMMEDIATE),
      manager.getWorkInfosForUniqueWorkFlow(GALLERY),
    ) { periodic, immediate, gallery ->
      // The gallery has its own work lifecycle. Only a revoked shared session affects records.
      state(
        periodic +
          gallery.filter {
            it.outputData.getString("failure") == RecordReadFailure.AUTH_REQUIRED.name
          },
        immediate,
      )
    }
  }

  internal fun state(periodic: List<WorkInfo>, immediate: List<WorkInfo>): RecordSyncState {
    val all = periodic + immediate
    return when {
      all.any { it.state == WorkInfo.State.RUNNING } -> RecordSyncState.Running
      // A request waiting for connectivity/backoff is queued, not an active refresh.
      immediate.any { it.state == WorkInfo.State.ENQUEUED || it.state == WorkInfo.State.BLOCKED } ->
        RecordSyncState.Idle
      else -> {
        val finished = all.maxByOrNull { it.outputData.getLong("finishedAt", 0) }
        val failure =
          finished?.outputData?.getString("failure")?.let { name ->
            RecordReadFailure.entries.firstOrNull { it.name == name }
          }
        when {
          failure != null -> RecordSyncState.Failed(failure)
          (finished?.outputData?.getLong("finishedAt", 0) ?: 0) > 0 -> RecordSyncState.Completed
          else -> RecordSyncState.Idle
        }
      }
    }
  }
}
