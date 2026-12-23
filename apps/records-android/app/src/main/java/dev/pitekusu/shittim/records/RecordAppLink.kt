package dev.pitekusu.shittim.records

import dev.pitekusu.shittim.records.auth.isMobileReturnTo
import java.net.URI
import java.net.URISyntaxException

internal const val STUDENT_GALLERY_PATH = "/gallery"

internal fun isRecordsAppLinkPath(path: String): Boolean =
  path == STUDENT_GALLERY_PATH || (path.startsWith("/records/") && isMobileReturnTo(path))

/** Only canonical Records App Links may become post-login destinations. */
internal fun recordsAppLinkDestination(url: String?): String? {
  val uri =
    try {
      URI(url ?: return null)
    } catch (_: URISyntaxException) {
      return null
    }
  val path = uri.rawPath ?: return null
  return path.takeIf {
    uri.scheme == "https" &&
      uri.rawAuthority == "shittim.pitekusu.dev" &&
      uri.rawQuery == null &&
      uri.rawFragment == null &&
      isRecordsAppLinkPath(path)
  }
}
