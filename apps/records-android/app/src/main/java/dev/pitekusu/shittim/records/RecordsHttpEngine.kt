package dev.pitekusu.shittim.records

import android.net.Network
import io.ktor.client.engine.okhttp.OkHttp
import java.net.InetAddress
import okhttp3.CookieJar
import okhttp3.Dns

internal fun recordsHttpEngine(retryOnFailure: Boolean, network: Network? = null) = OkHttp.create {
  config {
    addNetworkInterceptor(CompromisedCaKeys)
    followRedirects(false)
    followSslRedirects(false)
    retryOnConnectionFailure(retryOnFailure)
    cookieJar(CookieJar.NO_COOKIES)
    cache(null)
    if (network != null) {
      // Bind just this worker's DNS and sockets. Losing Wi-Fi must not redirect a large
      // in-flight download or OkHttp's connection recovery to the new default network.
      socketFactory(network.socketFactory)
      dns(
        object : Dns {
          override fun lookup(hostname: String): List<InetAddress> =
            network.getAllByName(hostname).toList()
        },
      )
    }
  }
}
