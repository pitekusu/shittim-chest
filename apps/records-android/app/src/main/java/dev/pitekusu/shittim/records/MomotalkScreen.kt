package dev.pitekusu.shittim.records

import android.animation.ValueAnimator
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import dev.pitekusu.shittim.records.ui.ShittimProgress
import dev.pitekusu.shittim.records.ui.ShittimTheme
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

private val momotalkDate = DateTimeFormatter.ofPattern("M月d日", Locale.JAPAN)
private val momotalkFullDate = DateTimeFormatter.ofPattern("yyyy年M月d日", Locale.JAPAN)
private val momotalkZone = ZoneId.of("Asia/Tokyo")

@Composable
internal fun MomotalkScreen(
  state: MomotalkUiState,
  onEvent: (MomotalkEvent) -> Unit,
  modifier: Modifier = Modifier,
  showAppBar: Boolean = true,
  animationsEnabled: Boolean = ValueAnimator.areAnimatorsEnabled(),
  loadAnimation: suspend (String) -> ByteArray? = { null },
) {
  val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateFlow.collectAsState()
  val active =
    lifecycle.isAtLeast(Lifecycle.State.RESUMED) && LocalWindowInfo.current.isWindowFocused
  val scale = rememberCoroutineScope().coroutineContext[MotionDurationScale]?.scaleFactor ?: 1f
  val touchExploration = rememberMomotalkTouchExploration()
  var replay by rememberSaveable(state.selectedWeek, state.selectedRoom) { mutableIntStateOf(0) }
  // Playback lives above the adaptive layout, so resizing never starts this room over.
  val playback =
    androidx.compose.runtime.key(state.selectedWeek, state.selectedRoom) {
      state.detail.data
        .takeIf { state.selectedRoom != null }
        ?.let {
          rememberMomotalkPlayback(
            it.messages,
            active,
            animationsEnabled && scale > 0f && !touchExploration,
            replay,
          )
        }
    }
  val conversationList =
    androidx.compose.runtime.key(state.selectedWeek, state.selectedRoom) { rememberLazyListState() }
  val directory = androidx.compose.runtime.key(state.selectedWeek) { rememberLazyListState() }
  val colors = momotalkColors()
  Surface(
    modifier.fillMaxSize().testTag("momotalk-screen"),
    color = colors.paper,
    contentColor = MaterialTheme.colorScheme.onSurface,
  ) {
    Column {
      if (showAppBar) MomotalkAppBar(state, onEvent)
      BoxWithConstraints(Modifier.weight(1f).fillMaxWidth()) {
        val wide = maxWidth >= 840.dp && LocalDensity.current.fontScale < 1.5f
        val reading = state.selectedRoom != null
        val short = maxHeight < 400.dp
        val listWidth = (maxWidth * .32f).coerceIn(300.dp, 400.dp)
        Row(Modifier.fillMaxSize(), horizontalArrangement = Arrangement.Center) {
          if (!reading || wide) {
            MomotalkDirectory(
              state,
              onEvent,
              directory,
              showCover = !wide && !short,
              modifier =
                if (wide) Modifier.width(listWidth)
                else Modifier.widthIn(max = 720.dp).fillMaxWidth(),
            )
          }
          if (wide) VerticalDivider(color = colors.rule)
          if (reading) {
            MomotalkConversation(
              state,
              onEvent,
              playback,
              active,
              { replay++ },
              conversationList,
              loadAnimation,
              short,
              Modifier.weight(1f),
            )
          } else if (wide) {
            MomotalkWelcome(Modifier.weight(1f))
          }
        }
      }
    }
  }
}

// The app shell already consumes system insets. The same bar stays in place across Navigation 3
// entries.
@Composable
internal fun MomotalkAppBar(state: MomotalkUiState, onEvent: (MomotalkEvent) -> Unit) {
  Surface(color = momotalkColors().masthead, contentColor = Color.White) {
    BoxWithConstraints(Modifier.fillMaxWidth()) {
      val space = (maxWidth - 96.dp) / LocalDensity.current.fontScale
      val compact = space < 240.dp
      Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        IconButton(onClick = { onEvent(MomotalkEvent.Back) }, Modifier.testTag("momotalk-back")) {
          Icon(painterResource(R.drawable.ic_arrow_back), stringResource(R.string.momotalk_back))
        }
        Text(
          stringResource(R.string.momotalk_title),
          Modifier.weight(1f).padding(vertical = 6.dp).semantics { heading() },
          style = MaterialTheme.typography.titleLargeEmphasized,
          fontWeight = FontWeight.Bold,
          fontSize = if (compact) 17.sp else 20.sp,
          letterSpacing = 0.sp,
        )
        if (state.selectedWeek != null)
          MomotalkWeekPicker(state, onEvent, compact, shortDate = space < 286.dp)
        IconButton(
          onClick = { onEvent(MomotalkEvent.Refresh) },
          enabled = state.online && !state.activeResource().loading,
          modifier = Modifier.testTag("momotalk-refresh"),
        ) {
          Icon(painterResource(R.drawable.ic_refresh), stringResource(R.string.momotalk_refresh))
        }
      }
    }
  }
}

private fun MomotalkUiState.activeResource(): MomotalkResource<*> =
  when {
    selectedRoom != null -> detail
    selectedWeek != null -> rooms
    else -> weeks
  }

@Composable
private fun MomotalkWeekPicker(
  state: MomotalkUiState,
  onEvent: (MomotalkEvent) -> Unit,
  compact: Boolean,
  shortDate: Boolean,
) {
  var expanded by remember { mutableStateOf(false) }
  val weeks = state.weeks.data.orEmpty().flatMap { it.weeks }.distinctBy { it.weekId }
  val full = formatMomotalkWeek(state.selectedWeek.orEmpty())
  val date = stringResource(R.string.momotalk_week_title, full)
  val description = stringResource(R.string.momotalk_change_week)
  Box {
    if (compact) {
      IconButton(
        onClick = { expanded = true },
        modifier = Modifier.testTag("momotalk-week-picker"),
      ) {
        Icon(painterResource(R.drawable.ic_momotalk_calendar), "$date、$description")
      }
    } else {
      Box(
        Modifier.heightIn(min = 48.dp)
          .testTag("momotalk-week-picker")
          .semantics { contentDescription = date }
          .clickable(role = Role.Button, onClickLabel = description) { expanded = true },
        contentAlignment = Alignment.Center,
      ) {
        Row(
          Modifier.background(momotalkColors().paper, RoundedCornerShape(6.dp))
            .padding(start = 10.dp, end = 4.dp, top = 8.dp, bottom = 8.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Text(
            if (shortDate) stringResource(R.string.momotalk_week_title, full.substringAfter('年'))
            else date,
            style = MaterialTheme.typography.labelLarge,
            fontWeight = FontWeight.Bold,
            modifier = Modifier.clearAndSetSemantics {},
            color = MaterialTheme.colorScheme.onSurface,
            letterSpacing = 0.sp,
          )
          Icon(
            painterResource(R.drawable.ic_expand_more),
            null,
            Modifier.size(20.dp),
            tint = momotalkColors().accent,
          )
        }
      }
    }
    DropdownMenu(
      expanded = expanded,
      onDismissRequest = { expanded = false },
      containerColor = momotalkColors().paper,
    ) {
      weeks.forEach { week ->
        DropdownMenuItem(
          text = {
            Text(stringResource(R.string.momotalk_week_title, formatMomotalkWeek(week.weekId)))
          },
          trailingIcon = {
            if (week.weekId == state.selectedWeek) Icon(painterResource(R.drawable.ic_check), null)
          },
          onClick = {
            expanded = false
            onEvent(MomotalkEvent.SelectWeek(week.weekId))
          },
          modifier =
            Modifier.testTag("momotalk-week-choice-${week.weekId}").semantics {
              selected = week.weekId == state.selectedWeek
            },
        )
      }
      if (state.weeks.data?.lastOrNull()?.nextCursor != null)
        DropdownMenuItem(
          text = { Text(stringResource(R.string.momotalk_more_weeks)) },
          onClick = { onEvent(MomotalkEvent.MoreWeeks) },
          enabled =
            state.online &&
              !state.weeks.loading &&
              state.weeks.error != MomotalkFailure.CURSOR_INVALID,
          modifier = Modifier.testTag("momotalk-more-weeks"),
        )
      if (state.weeks.loading)
        DropdownMenuItem(
          text = { Text(stringResource(R.string.momotalk_loading)) },
          onClick = {},
          enabled = false,
        )
    }
  }
}

@Composable
private fun MomotalkDirectory(
  state: MomotalkUiState,
  onEvent: (MomotalkEvent) -> Unit,
  list: LazyListState,
  showCover: Boolean,
  modifier: Modifier,
) {
  val reading = state.selectedRoom != null
  val pages = state.rooms.data
  val rooms = remember(pages) { pages.orEmpty().flatMap { it.rooms }.distinctBy { it.roomId } }
  val week =
    pages?.firstOrNull()?.week
      ?: state.weeks.data
        .orEmpty()
        .flatMap { it.weeks }
        .firstOrNull { it.weekId == state.selectedWeek }
  LazyColumn(
    modifier.fillMaxHeight().testTag(if (reading) "momotalk-rooms-pane" else "momotalk-content"),
    state = list,
    contentPadding = PaddingValues(bottom = 16.dp),
  ) {
    if (showCover) item { MomotalkCover() }
    if (state.selectedWeek == null) {
      weeksContent(state, onEvent)
    } else {
      item {
        FlowRow(
          Modifier.fillMaxWidth().padding(start = 18.dp, end = 16.dp, top = 16.dp, bottom = 9.dp),
          horizontalArrangement = Arrangement.SpaceBetween,
          itemVerticalAlignment = Alignment.CenterVertically,
        ) {
          Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            Text(
              stringResource(R.string.momotalk_rooms_title),
              Modifier.semantics { heading() },
              style = MaterialTheme.typography.titleMedium,
              fontWeight = FontWeight.Bold,
            )
            if (pages != null && pages.lastOrNull()?.nextCursor == null) {
              Text(
                stringResource(R.string.momotalk_people_count, rooms.size),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
            }
          }
          if (week != null)
            Text(
              formatMomotalkPeriod(week),
              style = MaterialTheme.typography.bodyMedium,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
      }
      momotalkStatus(state.rooms, state.online, onEvent, allowRefresh = !reading)
      if (pages != null && rooms.isEmpty() && !state.rooms.loading)
        item {
          Text(stringResource(R.string.momotalk_empty_rooms), Modifier.padding(16.dp))
        }
      items(rooms, key = { it.roomId }) { room ->
        MomotalkRoomRow(room, selected = room.roomId == state.selectedRoom) {
          onEvent(MomotalkEvent.SelectRoom(room.roomId))
        }
      }
      if (pages?.lastOrNull()?.nextCursor != null)
        item {
          TextButton(
            onClick = { onEvent(MomotalkEvent.MoreRooms) },
            enabled =
              state.online &&
                !state.rooms.loading &&
                state.rooms.error != MomotalkFailure.CURSOR_INVALID,
            modifier = Modifier.fillMaxWidth().testTag("momotalk-more-rooms"),
          ) {
            Text(stringResource(R.string.momotalk_more_rooms))
          }
        }
    }
  }
}

@Composable
private fun MomotalkRoomRow(room: MomotalkRoomSummary, selected: Boolean, onClick: () -> Unit) {
  val colors = momotalkColors()
  val ready = room.state == "ready"
  val action = stringResource(R.string.momotalk_ready)
  val avatar = room.requester.avatar
  val name = room.requester.displayName
  val count = stringResource(R.string.momotalk_question_count, room.questionCount)
  Box(
    Modifier.fillMaxWidth()
      .background(if (selected) colors.selected else colors.paper)
      .testTag("momotalk-room-${room.roomId}")
      .semantics { this.selected = selected }
      .clickable(
        enabled = ready,
        onClickLabel = if (ready) action else null,
        role = Role.Button,
        onClick = onClick,
      ),
  ) {
    Row(
      Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 13.dp),
      horizontalArrangement = Arrangement.spacedBy(12.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      // Only bytes restored by the authorized repository may reach Coil.
      RequesterAvatar(name, RecordAvatar(null, avatar.fallbackVariant, avatar.bytes), size = 48.dp)
      Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Text(name, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
        Text(
          if (ready) count else stringResource(room.stateTitle()),
          style = MaterialTheme.typography.bodyMedium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
      if (ready)
        Icon(
          painterResource(R.drawable.ic_expand_more),
          null,
          Modifier.rotate(-90f).size(20.dp),
          tint = if (selected) colors.accent else MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
    if (selected)
      Box(
        Modifier.matchParentSize().drawBehind {
          drawRect(colors.accent, size = Size(4.dp.toPx(), size.height))
        },
      )
    HorizontalDivider(
      Modifier.align(Alignment.BottomCenter).padding(start = 76.dp),
      color = colors.rule,
    )
  }
}

internal fun MomotalkRoomSummary.stateTitle(): Int =
  when (state) {
    "ready" -> R.string.momotalk_ready
    "preparing" -> R.string.momotalk_preparing
    else -> R.string.momotalk_failed
  }

private fun LazyListScope.weeksContent(state: MomotalkUiState, onEvent: (MomotalkEvent) -> Unit) {
  val pages = state.weeks.data
  val weeks = pages.orEmpty().flatMap { it.weeks }.distinctBy { it.weekId }
  momotalkStatus(state.weeks, state.online, onEvent)
  if (pages != null && weeks.isEmpty() && !state.weeks.loading)
    item {
      Text(stringResource(R.string.momotalk_empty_weeks), Modifier.padding(16.dp))
    }
  if (weeks.isNotEmpty())
    item {
      Text(
        stringResource(R.string.momotalk_weeks_title),
        Modifier.padding(16.dp).semantics { heading() },
        style = MaterialTheme.typography.titleMediumEmphasized,
      )
    }
  items(weeks, key = { it.weekId }) { week ->
    Column(
      Modifier.fillMaxWidth()
        .testTag("momotalk-week-${week.weekId}")
        .clickable(role = Role.Button) { onEvent(MomotalkEvent.SelectWeek(week.weekId)) }
        .padding(16.dp),
      verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
      Text(
        stringResource(R.string.momotalk_week_title, formatMomotalkWeek(week.weekId)),
        style = MaterialTheme.typography.titleMediumEmphasized,
      )
      Text(formatMomotalkPeriod(week), style = MaterialTheme.typography.bodyMedium)
      Text(
        stringResource(R.string.momotalk_week_publish, formatMomotalkTimestamp(week.publishAt)),
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
  }
  if (pages?.lastOrNull()?.nextCursor != null)
    item {
      TextButton(
        onClick = { onEvent(MomotalkEvent.MoreWeeks) },
        enabled =
          state.online &&
            !state.weeks.loading &&
            state.weeks.error != MomotalkFailure.CURSOR_INVALID,
        modifier = Modifier.fillMaxWidth().testTag("momotalk-more-weeks"),
      ) {
        Text(stringResource(R.string.momotalk_more_weeks))
      }
    }
}

internal fun LazyListScope.momotalkStatus(
  resource: MomotalkResource<*>,
  online: Boolean,
  onEvent: (MomotalkEvent) -> Unit,
  allowRefresh: Boolean = true,
) {
  if (!online)
    item {
      MomotalkNotice(
        stringResource(
          if (resource.data == null) R.string.momotalk_offline_missing
          else R.string.momotalk_offline,
        ),
        "momotalk-offline",
      )
    }
  if (resource.saved)
    item { MomotalkNotice(stringResource(R.string.momotalk_saved), "momotalk-saved") }
  if (resource.loading)
    item {
      ShittimProgress(
        stringResource(R.string.momotalk_loading),
        Modifier.padding(16.dp).testTag("momotalk-loading"),
      )
    }
  if (resource.error != null)
    item {
      Column(
        verticalArrangement = Arrangement.spacedBy(12.dp),
        modifier = Modifier.padding(16.dp).semantics { liveRegion = LiveRegionMode.Polite },
      ) {
        Text(
          stringResource(
            when (resource.error) {
              MomotalkFailure.AUTH_REQUIRED -> R.string.momotalk_auth_required
              MomotalkFailure.NOT_FOUND -> R.string.momotalk_not_found
              MomotalkFailure.STORAGE_UNAVAILABLE -> R.string.momotalk_storage_unavailable
              MomotalkFailure.CURSOR_INVALID -> R.string.momotalk_cursor_invalid
              else -> R.string.momotalk_unavailable
            },
          ),
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        if (
          online &&
            allowRefresh &&
            resource.error != MomotalkFailure.AUTH_REQUIRED &&
            resource.error != MomotalkFailure.NOT_FOUND
        ) {
          Button(
            onClick = { onEvent(MomotalkEvent.Refresh) },
            enabled = !resource.loading,
            modifier = Modifier.testTag("momotalk-retry"),
          ) {
            Text(stringResource(R.string.momotalk_reload))
          }
        }
      }
    }
}

@Composable
private fun MomotalkNotice(text: String, tag: String) {
  Surface(
    color = MaterialTheme.colorScheme.surfaceContainerHigh,
    modifier = Modifier.fillMaxWidth().testTag(tag),
  ) {
    Text(
      text,
      Modifier.padding(12.dp).semantics { liveRegion = LiveRegionMode.Polite },
      style = MaterialTheme.typography.bodyMedium,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
  }
}

internal fun formatMomotalkWeek(value: String): String = runCatching {
  momotalkFullDate.format(LocalDate.parse(value))
}
  .getOrDefault(value)

private fun formatMomotalkTimestamp(value: String): String = runCatching {
  momotalkFullDate.format(Instant.parse(value).atZone(momotalkZone))
}
  .getOrDefault(value)

@Composable
internal fun formatMomotalkPeriod(week: MomotalkWeek): String =
  stringResource(
    R.string.momotalk_week_period,
    runCatching { momotalkDate.format(Instant.parse(week.periodStart).atZone(momotalkZone)) }
      .getOrDefault(week.periodStart),
    // API periods are half-open; the final date belongs to the day before periodEnd.
    runCatching {
        momotalkDate.format(Instant.parse(week.periodEnd).minusNanos(1).atZone(momotalkZone))
      }
      .getOrDefault(week.periodEnd),
  )

@Preview(name = "Momotalk weeks", widthDp = 360)
@Composable
private fun MomotalkWeeksPreview() {
  ShittimTheme { MomotalkScreen(momotalkSampleState(), {}) }
}

@Preview(name = "Momotalk conversation", widthDp = 360)
@Composable
private fun MomotalkConversationPreview() {
  ShittimTheme { MomotalkScreen(momotalkSampleState(openRoom = true), {}) }
}

@Preview(name = "Momotalk large text", widthDp = 320, fontScale = 2f)
@Composable
private fun MomotalkLargeTextPreview() {
  ShittimTheme(true) { MomotalkScreen(momotalkSampleState(openRoom = true), {}) }
}

@Preview(name = "Momotalk tablet", widthDp = 1000)
@Composable
private fun MomotalkTabletPreview() {
  ShittimTheme { MomotalkScreen(momotalkSampleState(openRoom = true), {}) }
}
