package dev.pitekusu.shittim.records

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.PlainTooltip
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TooltipAnchorPosition
import androidx.compose.material3.TooltipBox
import androidx.compose.material3.TooltipDefaults
import androidx.compose.material3.rememberTooltipState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.PI
import kotlin.math.ceil
import kotlin.math.sin
import kotlinx.coroutines.launch

@Composable
internal fun MomotalkConversation(
  state: MomotalkUiState,
  onEvent: (MomotalkEvent) -> Unit,
  playback: MomotalkPlayback?,
  active: Boolean,
  onReplay: () -> Unit,
  list: LazyListState,
  loadAnimation: suspend (String) -> ByteArray?,
  short: Boolean,
  modifier: Modifier,
) {
  val scope = rememberCoroutineScope()
  val following = playback?.state?.following ?: false
  var scrollingToTail by remember { mutableStateOf(false) }
  var touching by remember(list) { mutableStateOf(false) }
  val detail = state.detail.data
  // User scrolling interrupts following; automatic scrolling never claims the reader's intent.
  LaunchedEffect(list, playback?.state) {
    snapshotFlow { list.isScrollInProgress && !scrollingToTail }
      .collect { scrolling ->
        if (scrolling) playback?.state?.following = false
      }
  }
  suspend fun followTail() {
    scrollingToTail = true
    try {
      val last = list.layoutInfo.totalItemsCount - 1
      if (last >= 0 && list.canScrollForward) {
        if (list.layoutInfo.visibleItemsInfo.lastOrNull()?.index != last) list.scrollToItem(last)
        // A large-text bubble can be taller than the viewport. Keep its latest line visible.
        list.layoutInfo.visibleItemsInfo.lastOrNull()?.let { item ->
          val overflow =
            item.offset + item.size + list.layoutInfo.afterContentPadding -
              list.layoutInfo.viewportEndOffset
          if (overflow > 0) list.scrollBy(overflow.toFloat())
        }
      }
    } finally {
      scrollingToTail = false
    }
  }
  LaunchedEffect(list, playback?.state, playback?.motionAllowed, following, active, touching) {
    if (playback != null && playback.motionAllowed && following && active && !touching) {
      // Follow measured line/row changes, not a character update before its new layout exists.
      snapshotFlow {
        val info = list.layoutInfo
        val last = info.visibleItemsInfo.lastOrNull()
        Triple(
          info.totalItemsCount,
          last?.index,
          last?.let { it.offset + it.size + info.afterContentPadding - info.viewportEndOffset },
        )
      }
        .collect {
          // A drag can start before Compose cancels the follow effect. Never race that gesture.
          if (playback.state.following && !touching && !list.isScrollInProgress) followTail()
        }
    }
  }

  val colors = momotalkColors()
  val room =
    detail?.room
      ?: state.rooms.data.orEmpty().flatMap { it.rooms }.find { it.roomId == state.selectedRoom }
  // A tall header in a short landscape window must scroll away with the transcript.
  val nameLength = room?.requester?.displayName?.length ?: 0
  val scrollHeading = short || nameLength * LocalDensity.current.fontScale > 24
  Column(modifier.fillMaxSize().background(colors.sky)) {
    if (!scrollHeading) ConversationHeading(room)
    LazyColumn(
      Modifier.weight(1f).fillMaxWidth().testTag("momotalk-content").pointerInput(list) {
        // Stop following on initial contact, before a drag crosses touch slop. Leave selection,
        // taps and scrolling to Compose. A tap alone never switches off the reader's preference.
        awaitEachGesture {
          awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
          touching = true
          try {
            do {
              val event = awaitPointerEvent(PointerEventPass.Initial)
            } while (event.changes.any { it.pressed })
          } finally {
            touching = false
          }
        }
      },
      state = list,
      contentPadding = PaddingValues(bottom = 22.dp),
      horizontalAlignment = Alignment.CenterHorizontally,
    ) {
      if (scrollHeading) item { ConversationHeading(room) }
      momotalkStatus(state.detail, state.online, onEvent)
      if (detail != null)
        conversationContent(
          detail,
          state.online,
          state.detail.loading,
          playback,
          active,
          onRetry = { onEvent(MomotalkEvent.Refresh) },
          loadAnimation = loadAnimation,
        )
    }
    if (playback != null && detail != null && detail.messages.isNotEmpty()) {
      PlaybackBar(
        detail,
        playback,
        list,
        onFollow = {
          if (playback.done) scope.launch { followTail() } else playback.state.following = true
        },
        onReplay = {
          onReplay()
          scope.launch { list.scrollToItem(0) }
        },
      )
    }
  }
}

@Composable
private fun ConversationHeading(room: MomotalkRoomSummary?) {
  Surface(color = momotalkColors().bar, contentColor = Color.White) {
    FlowRow(
      Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp).semantics(
        mergeDescendants = true,
      ) {
        heading()
      },
      horizontalArrangement = Arrangement.SpaceBetween,
      itemVerticalAlignment = Alignment.CenterVertically,
    ) {
      Text(
        room?.requester?.displayName ?: stringResource(R.string.momotalk_messages_title),
        Modifier.padding(end = 12.dp),
        style = MaterialTheme.typography.titleMedium,
        fontWeight = FontWeight.Bold,
        fontSize = 18.sp,
        letterSpacing = 0.sp,
      )
      if (room != null)
        Text(
          stringResource(R.string.momotalk_question_count, room.questionCount),
          style = MaterialTheme.typography.bodyMedium,
          color = Color(0xFFC9EAFC),
        )
    }
  }
}

@Composable
private fun PlaybackBar(
  detail: MomotalkRoomDetail,
  playback: MomotalkPlayback,
  list: LazyListState,
  onFollow: () -> Unit,
  onReplay: () -> Unit,
) {
  val scope = rememberCoroutineScope()
  val paused = playback.state.paused
  val leader = detail.participants.firstOrNull { it.slot == detail.affectionLeader }
  val total = detail.messages.size
  val done = playback.done
  val forward = if (done) list.canScrollForward else !playback.state.following
  val top = done && !forward && list.canScrollBackward
  val status =
    stringResource(
      when {
        done -> R.string.momotalk_playback_done
        paused -> R.string.momotalk_playback_paused
        else -> R.string.momotalk_playback_playing
      },
      total,
    )
  val progress = stringResource(R.string.momotalk_playback_progress, playback.shown, total)
  Surface(color = momotalkColors().bar, contentColor = Color.White) {
    BoxWithConstraints(Modifier.fillMaxWidth()) {
      val compact = maxWidth / LocalDensity.current.fontScale < 340.dp
      val face = if (compact) 48.dp else 64.dp
      Row(
        Modifier.fillMaxWidth()
          .heightIn(min = if (compact) 56.dp else 64.dp)
          .padding(start = 14.dp, end = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Column(Modifier.weight(1f).padding(vertical = 4.dp).semantics(mergeDescendants = true) {}) {
          if (!compact || done) {
            Text(status, style = MaterialTheme.typography.labelLarge, color = Color(0xFFD2EAFC))
          }
          if (!done)
            Text(
              if (compact) progress.replace(" ", "") else progress,
              style = MaterialTheme.typography.titleMedium,
              fontWeight = FontWeight.Bold,
              modifier = Modifier.semantics { stateDescription = status },
            )
        }
        if (forward || top) {
          val label =
            stringResource(
              if (top) R.string.momotalk_playback_top else R.string.momotalk_playback_follow,
            )
          val tag = if (top) "momotalk-playback-top" else "momotalk-playback-follow"
          val action: () -> Unit =
            if (top)
              ({
                playback.state.following = false
                scope.launch { list.scrollToItem(0) }
              })
            else onFollow
          val arrow = painterResource(R.drawable.ic_momotalk_down)
          val rotation = Modifier.rotate(if (top) 180f else 0f)
          if (!playback.motionAllowed && !compact) {
            TextButton(
              onClick = action,
              modifier = Modifier.testTag(tag),
              colors = ButtonDefaults.textButtonColors(contentColor = Color.White),
            ) {
              Icon(arrow, null, rotation)
              Text(
                stringResource(
                  if (top) R.string.momotalk_playback_top_label
                  else R.string.momotalk_playback_forward_label,
                ),
                fontWeight = FontWeight.Bold,
              )
            }
          } else
            IconButton(onClick = action, modifier = Modifier.testTag(tag)) {
              Icon(arrow, label, rotation)
            }
        }
        if (!done) {
          IconButton(
            onClick = { playback.state.paused = !paused },
            modifier = Modifier.testTag("momotalk-playback-pause"),
          ) {
            Icon(
              painterResource(
                if (paused) R.drawable.ic_momotalk_play else R.drawable.ic_momotalk_pause,
              ),
              stringResource(
                if (paused) R.string.momotalk_playback_resume else R.string.momotalk_playback_pause,
              ),
            )
          }
        }
        if (playback.motionAllowed) {
          val action = if (done) onReplay else playback::skip
          val label =
            stringResource(
              if (done) R.string.momotalk_playback_replay else R.string.momotalk_playback_skip,
            )
          val icon =
            painterResource(
              if (done) R.drawable.ic_momotalk_replay else R.drawable.ic_momotalk_skip,
            )
          val tag = if (done) "momotalk-playback-replay" else "momotalk-playback-skip"
          if (compact)
            IconButton(onClick = action, modifier = Modifier.testTag(tag)) {
              Icon(icon, label)
            }
          else
            TextButton(
              onClick = action,
              modifier = Modifier.testTag(tag),
              colors = ButtonDefaults.textButtonColors(contentColor = Color.White),
            ) {
              Icon(icon, null, Modifier.size(21.dp))
              Text(label, Modifier.padding(start = 4.dp), fontWeight = FontWeight.Bold)
            }
        }
        if (leader != null) WeeklyLeader(leader, face, Modifier.align(Alignment.Bottom))
      }
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun WeeklyLeader(leader: MomotalkParticipant, size: Dp, modifier: Modifier) {
  val reason = stringResource(R.string.momotalk_leader, leader.displayName)
  val tooltip = rememberTooltipState()
  val scope = rememberCoroutineScope()
  TooltipBox(
    positionProvider = TooltipDefaults.rememberTooltipPositionProvider(TooltipAnchorPosition.Above),
    tooltip = { PlainTooltip { Text(reason) } },
    state = tooltip,
    modifier = modifier,
  ) {
    InsightsPortrait(
      leader.displayName,
      leader.slot,
      size,
      Modifier.testTag("momotalk-leader")
        .semantics { contentDescription = reason }
        .clickable(role = Role.Button) { scope.launch { tooltip.show() } },
    )
  }
}

private fun LazyListScope.conversationContent(
  detail: MomotalkRoomDetail,
  online: Boolean,
  loading: Boolean,
  playback: MomotalkPlayback?,
  active: Boolean,
  onRetry: () -> Unit,
  loadAnimation: suspend (String) -> ByteArray?,
) {
  if (detail.room.state != "ready")
    item { Text(stringResource(detail.room.stateTitle()), Modifier.padding(16.dp)) }
  else if (detail.messages.isEmpty())
    item { Text(stringResource(R.string.momotalk_empty_messages), Modifier.padding(16.dp)) }
  items(
    detail.messages.take(playback?.shown ?: detail.messages.size),
    key = { "message-${it.id}" },
  ) { message ->
    val speaker = detail.participants.firstOrNull { it.slot == message.participant }
    val current = playback?.takeIf { !it.done && message.id == it.shown }
    if (speaker != null) MomotalkBubble(message, speaker, current, active)
  }
  if (detail.images.isNotEmpty() && playback?.done != false) {
    items(detail.images, key = { "image-${it.key}" }) { image ->
      MomotalkSelfieCard(
        image,
        detail,
        online,
        loading,
        onRetry,
        autoPlay = playback?.motionAllowed == true,
        loadAnimation = loadAnimation,
      )
    }
  }
}

@Composable
private fun MomotalkBubble(
  message: MomotalkMessage,
  participant: MomotalkParticipant,
  current: MomotalkPlayback?,
  active: Boolean,
) {
  val colors = momotalkColors()
  val enlarged = LocalDensity.current.fontScale >= 1.5f
  Row(
    Modifier.widthIn(max = 598.dp)
      .fillMaxWidth()
      .padding(start = 12.dp, end = 14.dp, top = 18.dp)
      .testTag("momotalk-message-${message.id}")
      .then(
        if (current == null) Modifier.semantics(mergeDescendants = true) {}
        else Modifier.clearAndSetSemantics {},
      ),
    horizontalArrangement = Arrangement.spacedBy(9.dp),
  ) {
    if (!enlarged) MomotalkAvatar(participant.slot, 44.dp)
    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
      Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        if (enlarged) MomotalkAvatar(participant.slot, 36.dp)
        Text(
          participant.displayName,
          style = MaterialTheme.typography.titleSmall,
          fontWeight = FontWeight.Bold,
          letterSpacing = 0.sp,
          color = colors.speaker(participant.slot),
        )
      }
      Box(
        Modifier.background(colors.bubble, RoundedCornerShape(3.dp, 16.dp, 16.dp, 16.dp))
          .padding(horizontal = 13.dp, vertical = 10.dp),
      ) {
        val end = current?.visibleEnd?.value ?: message.text.length
        val style =
          MaterialTheme.typography.bodyLarge.copy(
            color = MaterialTheme.colorScheme.onSurface,
            fontSize = 16.sp,
            lineHeight = 27.sp,
            letterSpacing = 0.sp,
            lineBreak = LineBreak.Paragraph.copy(strictness = LineBreak.Strictness.Strict),
          )
        when {
          current == null -> SelectionContainer { Text(message.text, style = style) }
          end == 0 -> MomotalkTyping(active && !current.state.paused)
          else -> RevealedMessage(message.text, end, style)
        }
      }
    }
  }
}

/**
 * Keep one full Japanese paragraph, including trailing punctuation, throughout playback. The
 * selection path respects bidi runs and UTF-16 grapheme offsets. Only the lines revealed so far
 * contribute to the scroll extent, even if the final paragraph is taller than the viewport.
 */
@Composable
internal fun RevealedMessage(text: String, end: Int, style: TextStyle) {
  var paragraph by remember(text, style) { mutableStateOf<TextLayoutResult?>(null) }
  Text(
    text,
    style = style,
    onTextLayout = { paragraph = it },
    modifier =
      Modifier.testTag("momotalk-partial-text")
        .clipToBounds()
        .layout { measurable, constraints ->
          val placeable = measurable.measure(constraints)
          val height =
            paragraph?.let {
              ceil(it.getLineBottom(it.getLineForOffset(end - 1))).toInt()
            } ?: 0
          layout(placeable.width, height.coerceAtMost(placeable.height)) { placeable.place(0, 0) }
        }
        .drawWithContent {
          val result = paragraph ?: return@drawWithContent
          val content = this
          clipPath(result.getPathForRange(0, end)) { content.drawContent() }
        },
  )
}

@Composable
private fun MomotalkTyping(active: Boolean) {
  val cycle =
    if (active)
      rememberInfiniteTransition(label = "momotalk typing")
        .animateFloat(
          0f,
          1f,
          infiniteRepeatable(tween(1_200, easing = LinearEasing)),
          label = "momotalk typing dots",
        )
    else rememberUpdatedState(0f)
  Row(
    Modifier.height(27.dp).testTag("momotalk-typing"),
    horizontalArrangement = Arrangement.spacedBy(5.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    repeat(3) { dot ->
      Surface(
        Modifier.size(6.dp).graphicsLayer {
          val wave = sin((cycle.value - dot * .125f) * 2 * PI).toFloat()
          translationY = if (active) -3.dp.toPx() * wave else 0f
          alpha = .65f + .35f * wave
        },
        shape = CircleShape,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      ) {}
    }
  }
}
