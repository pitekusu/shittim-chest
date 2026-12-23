package dev.pitekusu.shittim.records

import androidx.navigation3.runtime.NavBackStack
import androidx.navigation3.runtime.NavKey
import dev.pitekusu.shittim.records.auth.mobileOpaqueValue
import kotlinx.serialization.Serializable

// Route hints never grant access. Do not add account identity, text, or credentials here.
@Serializable internal data object RecordsList : NavKey

@Serializable internal data object Insights : NavKey

@Serializable internal data object RecordsAbout : NavKey

@Serializable internal data object StudentGalleryRoute : NavKey

@Serializable internal data object Momotalk : NavKey

@Serializable
internal data class MomotalkRoom(val weekId: String, val roomId: String) : NavKey {
  init {
    require(validMomotalkWeekId(weekId) && validMomotalkRoomId(roomId)) {
      "invalid_momotalk_route"
    }
  }
}

@Serializable internal data object DebateCompose : NavKey

@Serializable internal data object DebateRequests : NavKey

@Serializable
internal data class DebateRequestStatus(val requestId: String) : NavKey {
  init {
    require(validDebateRequestId(requestId)) { "invalid_debate_route" }
  }
}

@Serializable
internal data class RecordDetail(val recordId: String) : NavKey {
  init {
    require(mobileOpaqueValue.matches(recordId)) { "invalid_record_route" }
  }
}

// Preserve the existing list + one detail behavior, including links received in two-pane mode.
internal fun NavBackStack<NavKey>.openRecord(recordId: String) {
  val detail = RecordDetail(recordId)
  while (
    lastOrNull() == Insights ||
      lastOrNull() == RecordsAbout ||
      lastOrNull() == StudentGalleryRoute ||
      lastOrNull() == Momotalk ||
      lastOrNull() is MomotalkRoom
  ) removeLastOrNull()
  if (lastOrNull() == detail) return
  while (
    lastOrNull() is RecordDetail && getOrNull(lastIndex - 1) is RecordDetail
  ) removeLastOrNull()
  if (size > 1) this[lastIndex] = detail else add(detail)
}

// A link inside a record is a forward destination, so Back returns to that reader.
internal fun NavBackStack<NavKey>.openRelatedRecord(recordId: String) {
  val detail = RecordDetail(recordId)
  val existing = indexOf(detail)
  if (existing < 0) add(detail) else while (lastIndex > existing) removeLastOrNull()
}

internal fun NavBackStack<NavKey>.openStudentGallery() {
  if (lastOrNull() != StudentGalleryRoute) add(StudentGalleryRoute)
}

internal fun NavBackStack<NavKey>.closeRecord() {
  while (size > 1) removeLastOrNull()
}
