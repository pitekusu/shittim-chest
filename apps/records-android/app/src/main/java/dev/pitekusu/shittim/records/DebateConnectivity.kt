package dev.pitekusu.shittim.records

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.distinctUntilChanged

internal enum class RecordsConnection {
  Offline,
  Wifi,
  Other,
}

internal fun hasValidatedDebateNetwork(context: Context): Boolean =
  connection(context) != RecordsConnection.Offline

internal fun galleryWifi(context: Context): Network? =
  try {
    val manager = context.getSystemService(ConnectivityManager::class.java)
    manager?.activeNetwork?.takeIf { network ->
      manager.getNetworkCapabilities(network).connection() == RecordsConnection.Wifi
    }
  } catch (_: SecurityException) {
    null
  }

private fun NetworkCapabilities?.connection() =
  when {
    this == null ||
      !hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) ||
      !hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) -> RecordsConnection.Offline
    hasTransport(NetworkCapabilities.TRANSPORT_WIFI) &&
      !hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> RecordsConnection.Wifi
    else -> RecordsConnection.Other
  }

private fun connection(context: Context): RecordsConnection =
  try {
    val manager = context.getSystemService(ConnectivityManager::class.java)
    (manager?.getNetworkCapabilities(manager.activeNetwork)).connection()
  } catch (_: SecurityException) {
    RecordsConnection.Offline
  }

/** Standard network callbacks are collected only while this activity is in the foreground. */
@Composable
internal fun rememberRecordsConnection(): RecordsConnection {
  val context = LocalContext.current.applicationContext
  val changes =
    remember(context) {
      callbackFlow {
        val manager = context.getSystemService(ConnectivityManager::class.java)
        if (manager == null) {
          trySend(RecordsConnection.Offline)
          close()
          return@callbackFlow
        }
        val callback =
          object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
              trySend(connection(context))
            }

            override fun onCapabilitiesChanged(
              network: Network,
              capabilities: NetworkCapabilities,
            ) {
              trySend(connection(context))
            }

            override fun onLost(network: Network) {
              trySend(connection(context))
            }
          }
        try {
          manager.registerDefaultNetworkCallback(callback)
          trySend(connection(context))
        } catch (_: SecurityException) {
          trySend(RecordsConnection.Offline)
          close()
          return@callbackFlow
        }
        awaitClose { manager.unregisterNetworkCallback(callback) }
      }
        .distinctUntilChanged()
    }
  val validated by
    changes.collectAsStateWithLifecycle(
      initialValue = connection(context),
      minActiveState = Lifecycle.State.RESUMED,
    )
  return validated
}
