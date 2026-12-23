package dev.pitekusu.shittim.records

import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SheetValue
import androidx.compose.material3.ShortNavigationBar
import androidx.compose.material3.ShortNavigationBarItem
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.TestMode
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.mikepenz.markdown.model.State
import com.mikepenz.markdown.model.rememberMarkdownState
import dev.pitekusu.shittim.records.ui.ShittimSpacing
import dev.pitekusu.shittim.records.ui.participantVisualSlot
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.launch

internal enum class RecordDetailSection(@StringRes val title: Int, @DrawableRes val icon: Int) {
  Opinions(R.string.detail_opinions, R.drawable.ic_person),
  Voting(R.string.detail_voting, R.drawable.ic_detail_vote),
  Result(R.string.detail_result, R.drawable.ic_crown),
  Affection(R.string.detail_affection, R.drawable.ic_detail_heart),
}

internal class RecordRelatedState(
  val items: List<RecordFollowUpSummary> = emptyList(),
  val nextCursor: String? = null,
  val canStart: Boolean = false,
  val loading: Boolean = false,
  val failed: Boolean = false,
  val offline: Boolean = false,
)

private data class DetailPage(
  val section: RecordDetailSection,
  val person: Int = 0,
  val finalOpinion: Boolean = false,
)

private fun personaOrder(name: String, slot: String?): Int =
  when (participantVisualSlot(name, slot)) {
    "participant-a" -> 0
    "participant-b" -> 1
    "participant-c" -> 2
    else -> 3
  }

// Only still previews opt in. Explicit lifecycle and playback controls always take precedence.
internal object StaticRecordDetail : TestMode.Element, CoroutineContext.Key<StaticRecordDetail> {
  override val key
    get() = this
}

/** Page state belongs to one open record, never to its refreshed response instance. */
@Composable
@OptIn(ExperimentalMaterial3Api::class)
internal fun RecordDetailScreen(
  state: RecordPreviewState,
  recordId: String,
  onEvent: (BootstrapScreen.Event) -> Unit,
  modifier: Modifier = Modifier,
  resultScrollState: LazyListState = rememberLazyListState(),
  scrollTag: String = "record-detail-content",
  motionAllowed: Boolean = TestMode.current(StaticRecordDetail) == null,
  playedSections: Set<String> = emptySet(),
  onSectionSeen: (String) -> Unit = {},
  related: RecordRelatedState = RecordRelatedState(),
  showFollowUps: Boolean = false,
) {
  key(recordId) {
    // The presenter reloads decrypted text after recreation. Attaching a smaller placeholder
    // pager would clamp its saved page (or ask for a now-missing page key) before Ready arrives.
    // Leave the saved reader states unconsumed until the actual finite sequence is available.
    if (state !is RecordPreviewState.Ready) {
      LazyColumn(
        modifier.fillMaxSize().testTag(scrollTag),
        contentPadding = PaddingValues(ShittimSpacing.Medium),
      ) {
        item(key = "status") { RecordPreviewPanel(state, onEvent, recordId) }
      }
    } else {
      val scope = rememberCoroutineScope()
      var questionOpen by rememberSaveable { mutableStateOf(false) }
      var imageIndex by rememberSaveable { mutableIntStateOf(-1) }
      val imageOpen = imageIndex >= 0
      // Preserve attachment order and make unavailable images reachable without dropping a page.
      val recordImages =
        state.preview.attachments.map { attachment ->
          state.images.firstOrNull { it.image.imageId == attachment.attachmentId }
            ?: RecordImagePresentation(attachment, loading = true)
        }
      LaunchedEffect(state.preview.attachments.isEmpty()) {
        if (state.preview.attachments.isEmpty()) imageIndex = -1
      }
      var opinionChoice by rememberSaveable { mutableIntStateOf(0) }
      var affectionChoice by rememberSaveable { mutableIntStateOf(-1) }
      // Playback belongs to this visit, not Bootstrap's lifetime-wide winner animation history.
      var affectionPlayed by rememberSaveable { mutableStateOf(arrayListOf<String>()) }
      val preview = state.preview
      val decisionMarkdown = rememberMarkdownState(preview.decision)
      // Live responses need not arrive in persona order; old caches can lack slots.
      val opinions =
        preview.opinions.sortedBy {
          personaOrder(it.participantName, it.participantSlot)
        }
      val affectionChanges = preview.affection?.changes.orEmpty()
      val affectionOrder =
        affectionChanges.indices.sortedBy {
          personaOrder(affectionChanges[it].participantName, affectionChanges[it].participantSlot)
        }
      val defaultAffection =
        affectionChanges
          .indexOfFirst {
            voteParticipantMatches(
              it.participantName,
              it.participantSlot,
              preview.winnerName,
              preview.winnerSlot,
            )
          }
          .coerceAtLeast(0)
      val affectionIndex =
        affectionChoice.takeIf { it in affectionChanges.indices } ?: defaultAffection
      // One standard pager owns all horizontal gestures, including the opinion/voting boundary.
      // Its finite endpoints provide normal overscroll without loops or custom gesture handling.
      val pages = buildList {
        repeat((opinions.size * 2).coerceAtLeast(1)) { step ->
          add(DetailPage(RecordDetailSection.Opinions, step / 2, step % 2 == 1))
        }
        add(DetailPage(RecordDetailSection.Voting))
        add(DetailPage(RecordDetailSection.Result))
        if (affectionOrder.isEmpty()) add(DetailPage(RecordDetailSection.Affection))
        else affectionOrder.forEach { add(DetailPage(RecordDetailSection.Affection, it)) }
      }
      val resultPage = pages.indexOf(DetailPage(RecordDetailSection.Result))
      val pager =
        rememberPagerState(
          initialPage = if (showFollowUps) resultPage else 0,
          pageCount = { pages.size },
        )
      var followUpsFocused by rememberSaveable { mutableStateOf(false) }
      LaunchedEffect(showFollowUps) {
        if (!showFollowUps) followUpsFocused = false
        else if (!followUpsFocused) {
          pager.scrollToPage(resultPage)
          resultScrollState.requestScrollToItem(1)
          followUpsFocused = true
        }
      }
      val selected = pages[pager.currentPage.coerceIn(pages.indices)]
      var previousPage by rememberSaveable { mutableIntStateOf(pager.settledPage) }
      // Keep parsed answers in memory outside lazy pages. Re-parsing an empty placeholder on return
      // would temporarily shrink the list and clamp a saved reading position back to the top.
      val opinionMarkdown = opinions.mapIndexed { index, value ->
        key(index) {
          listOf(
            rememberMarkdownState(value.initialProposal),
            rememberMarkdownState(value.finalProposal),
          )
        }
      }
      val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateFlow.collectAsState()
      // Result/voting positions survive tab changes; opinions restart on a deliberate answer
      // change.
      val scrollStates = List(RecordDetailSection.entries.size) { rememberLazyListState() }
      // The API has three personas; each initial/final answer has its own small saved scroll state.
      val opinionScrollStates = opinions.map { value ->
        key(
          participantVisualSlot(value.participantName, value.participantSlot)
            ?: value.participantName,
        ) {
          listOf(rememberLazyListState(), rememberLazyListState())
        }
      }
      val affectionScrollStates = affectionChanges.map { value ->
        key(
          participantVisualSlot(value.participantName, value.participantSlot)
            ?: value.participantName,
        ) {
          rememberLazyListState()
        }
      }
      fun resetOpinion(page: DetailPage) {
        if (page.section == RecordDetailSection.Opinions) {
          // Incoming lazy pages may not have a first layout yet. Request the next layout's
          // position without suspending navigation until that offscreen list is attached.
          opinionScrollStates
            .getOrNull(page.person)
            ?.get(if (page.finalOpinion) 1 else 0)
            ?.requestScrollToItem(0)
        }
      }
      suspend fun openPage(index: Int, animate: Boolean = false) {
        resetOpinion(pages[index])
        if (animate) pager.animateScrollToPage(index) else pager.scrollToPage(index)
      }
      // Reset the incoming answer during the swipe, before its old offset can become visible.
      // A cancelled swipe leaves the outgoing answer untouched. Rotation/sync are not navigation.
      LaunchedEffect(pager.targetPage) {
        if (pager.targetPage != pager.settledPage)
          resetOpinion(pages[pager.targetPage.coerceIn(pages.indices)])
      }
      LaunchedEffect(pager.settledPage) {
        val settled = pages[pager.settledPage.coerceIn(pages.indices)]
        if (previousPage != pager.settledPage) resetOpinion(settled)
        previousPage = pager.settledPage
        if (settled.section == RecordDetailSection.Opinions) {
          opinionChoice = settled.person * 2 + if (settled.finalOpinion) 1 else 0
        }
        if (settled.section != RecordDetailSection.Affection || affectionChoice != settled.person) {
          affectionPlayed = arrayListOf()
        }
        if (settled.section == RecordDetailSection.Affection) affectionChoice = settled.person
      }
      var affectionControlsBottom by remember { mutableFloatStateOf(Float.NEGATIVE_INFINITY) }
      BoxWithConstraints(modifier.fillMaxSize()) {
        // Five lines at normal sizes; retain a height cap for landscape and large text so
        // the answer remains reachable. The reading sheet always contains the full question.
        val questionMaximumHeight = maxHeight * 0.35f
        // Short windows keep the image shortcut in the existing header rather than
        // measuring a second 48dp row into a few remaining pixels below it.
        val inlineImages = recordImages.isNotEmpty() && questionMaximumHeight < 160.dp
        val previewLineHeight =
          with(LocalDensity.current) { MaterialTheme.typography.bodyLarge.lineHeight.toDp() }
        Column(Modifier.fillMaxSize()) {
          Surface(
            onClick = { questionOpen = true },
            color = MaterialTheme.colorScheme.surfaceContainer,
            shape = MaterialTheme.shapes.large,
            modifier =
              Modifier.fillMaxWidth()
                .heightIn(max = questionMaximumHeight)
                .padding(horizontal = ShittimSpacing.Medium, vertical = ShittimSpacing.Small)
                .testTag("detail-question-open"),
          ) {
            Column(Modifier.padding(ShittimSpacing.Medium)) {
              // The full-text action stays visible even when the preview is height constrained.
              Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(
                  stringResource(R.string.record_question),
                  style = MaterialTheme.typography.labelLarge,
                  color = MaterialTheme.colorScheme.primary,
                  modifier = Modifier.weight(1f).testTag("detail-question-label"),
                )
                if (inlineImages && recordImages.isNotEmpty())
                  AttachmentThumbnails(
                    recordImages.take(1),
                    onOpen = { imageIndex = it },
                    compact = true,
                    totalCount = recordImages.size,
                    modifier = Modifier.width(48.dp).testTag("detail-images-open"),
                  )
                TextButton(
                  onClick = { questionOpen = true },
                  modifier = Modifier.testTag("detail-question-full"),
                ) {
                  Text(stringResource(R.string.record_question_full))
                  Icon(painterResource(R.drawable.ic_expand_more), null, Modifier.size(18.dp))
                }
              }
              if (!inlineImages || questionMaximumHeight >= 112.dp + previewLineHeight)
                Text(
                  state.preview.question,
                  style = MaterialTheme.typography.bodyLarge,
                  maxLines = if (inlineImages) 1 else 5,
                  overflow = TextOverflow.Ellipsis,
                  modifier =
                    Modifier.weight(1f, fill = false)
                      .fillMaxWidth()
                      .clipToBounds()
                      .testTag("detail-question-text"),
                )
              if (!inlineImages && recordImages.isNotEmpty())
                AttachmentThumbnails(
                  recordImages,
                  onOpen = { imageIndex = it },
                  compact = true,
                  modifier =
                    Modifier.padding(top = ShittimSpacing.Small).testTag("detail-images-open"),
                )
            }
          }
          if (selected.section == RecordDetailSection.Opinions && opinions.isNotEmpty()) {
            RecordOpinionControls(
              opinions,
              selected.person,
              selected.finalOpinion,
              onPerson = { index ->
                scope.launch {
                  val final = index == selected.person && !selected.finalOpinion
                  openPage(index * 2 + if (final) 1 else 0)
                }
              },
            )
          }
          if (selected.section == RecordDetailSection.Affection && affectionChanges.isNotEmpty()) {
            RecordAffectionControls(
              affectionOrder.map { affectionChanges[it] },
              affectionOrder.indexOf(selected.person),
              Modifier.onGloballyPositioned {
                affectionControlsBottom = it.boundsInWindow().bottom
              },
            ) { index ->
              scope.launch {
                openPage(
                  pages.indexOf(DetailPage(RecordDetailSection.Affection, affectionOrder[index])),
                )
              }
            }
          }
          Box(
            Modifier.weight(1f)
              .fillMaxWidth()
              .then(
                when (selected.section) {
                  RecordDetailSection.Opinions -> Modifier.testTag("opinion-pager")
                  RecordDetailSection.Affection -> Modifier.testTag("affection-pager")
                  else -> Modifier
                },
              ),
          ) {
            HorizontalPager(
              pager,
              Modifier.fillMaxSize().testTag("detail-pager"),
              key = {
                pages[it].let { entry -> "${entry.section}:${entry.person}:${entry.finalOpinion}" }
              },
              userScrollEnabled = !questionOpen && !imageOpen,
            ) { page ->
              val entry = pages[page]
              val section = entry.section
              val selectedPage = pager.settledPage == page
              val active =
                motionAllowed &&
                  !questionOpen &&
                  !pager.isScrollInProgress &&
                  selectedPage &&
                  lifecycle.isAtLeast(Lifecycle.State.STARTED)
              if (section == RecordDetailSection.Opinions && opinions.isNotEmpty()) {
                val markdown = opinionMarkdown[entry.person][if (entry.finalOpinion) 1 else 0]
                val parsed by markdown.state.collectAsState()
                // On restoration, an empty Markdown placeholder would clamp the saved list
                // offset to zero. Attach the real list only after local asynchronous parsing.
                if (parsed is State.Loading) {
                  Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator()
                  }
                } else {
                  LazyColumn(
                    Modifier.fillMaxSize()
                      .testTag(if (selectedPage) scrollTag else "detail-inactive-$page")
                      .then(if (selectedPage) Modifier else Modifier.clearAndSetSemantics {}),
                    state = opinionScrollStates[entry.person][if (entry.finalOpinion) 1 else 0],
                    contentPadding = PaddingValues(ShittimSpacing.Medium),
                  ) {
                    item(key = "answer") {
                      RecordPreviewPanel(
                        state,
                        onEvent,
                        recordId,
                        playedSections,
                        onSectionSeen,
                        section = section,
                        motionActive = active,
                        opinion = opinions[entry.person],
                        finalOpinion = entry.finalOpinion,
                        opinionMarkdown = markdown,
                      )
                    }
                  }
                }
              } else {
                val scrollState =
                  if (section == RecordDetailSection.Affection && affectionChanges.isNotEmpty())
                    affectionScrollStates[entry.person]
                  else if (section == RecordDetailSection.Result) resultScrollState
                  else scrollStates[section.ordinal]
                LazyColumn(
                  Modifier.fillMaxSize()
                    .testTag(
                      if (selectedPage) scrollTag else "detail-inactive-$page",
                    )
                    .then(if (selectedPage) Modifier else Modifier.clearAndSetSemantics {}),
                  state = scrollState,
                  contentPadding = PaddingValues(ShittimSpacing.Medium),
                ) {
                  item(key = section) {
                    RecordPreviewPanel(
                      state,
                      onEvent,
                      recordId,
                      if (section == RecordDetailSection.Affection) affectionPlayed.toSet()
                      else playedSections,
                      onSectionSeen = { seen ->
                        if (section == RecordDetailSection.Affection && seen !in affectionPlayed) {
                          affectionPlayed = ArrayList(affectionPlayed).apply { add(seen) }
                        }
                        onSectionSeen(seen)
                      },
                      section = section,
                      motionActive = active,
                      affectionIndex = entry.person,
                      minimumVisibleTop = { affectionControlsBottom },
                      decisionMarkdown = decisionMarkdown,
                    )
                  }
                  if (section == RecordDetailSection.Result) {
                    preview.parentRecordId?.let { parentId ->
                      item(key = "record-parent") {
                        TextButton(
                          onClick = {
                            onEvent(BootstrapScreen.Event.OpenRelatedRecord(recordId, parentId))
                          },
                          shape = RectangleShape,
                          modifier = Modifier.heightIn(min = 48.dp).testTag("detail-parent-record"),
                        ) {
                          Text(
                            preview.parentQuestionPreview?.let {
                              stringResource(R.string.record_followup_parent_question, it)
                            } ?: stringResource(R.string.record_followup_parent),
                          )
                        }
                      }
                    }
                    if (related.canStart)
                      item(key = "record-start-follow-up") {
                        Button(
                          onClick = { onEvent(BootstrapScreen.Event.ComposeFollowUp(recordId)) },
                          modifier =
                            Modifier.fillMaxWidth()
                              .heightIn(min = 48.dp)
                              .testTag("detail-start-follow-up"),
                        ) {
                          Text(stringResource(R.string.record_followup_start))
                        }
                      }
                    if (preview.hasFollowUps || related.items.isNotEmpty())
                      item(key = "record-follow-up-heading") {
                        Text(
                          stringResource(R.string.record_followup_children),
                          modifier =
                            Modifier.padding(top = ShittimSpacing.Small).semantics { heading() },
                          style = MaterialTheme.typography.titleMediumEmphasized,
                        )
                      }
                    items(related.items, key = { "related-${it.recordId}" }) { child ->
                      TextButton(
                        onClick = {
                          onEvent(BootstrapScreen.Event.OpenRelatedRecord(recordId, child.recordId))
                        },
                        shape = RectangleShape,
                        modifier =
                          Modifier.fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .testTag("detail-child-${child.recordId}"),
                      ) {
                        Text(child.questionPreview, modifier = Modifier.fillMaxWidth())
                      }
                    }
                    if (related.offline && preview.hasFollowUps)
                      item(key = "record-follow-up-offline") {
                        Text(
                          stringResource(R.string.record_followup_saved_only),
                          style = MaterialTheme.typography.bodySmall,
                        )
                      }
                    if (related.loading)
                      item(key = "record-follow-up-loading") {
                        Text(
                          stringResource(R.string.record_followup_loading),
                          style = MaterialTheme.typography.bodySmall,
                        )
                      }
                    if (related.failed || related.nextCursor != null)
                      item(key = "record-follow-up-more") {
                        TextButton(
                          enabled = !related.loading,
                          onClick = {
                            onEvent(
                              BootstrapScreen.Event.LoadRecordFollowUps(
                                recordId,
                                more = !related.failed,
                              ),
                            )
                          },
                        ) {
                          Text(
                            stringResource(
                              if (related.failed) R.string.record_followup_retry
                              else R.string.record_followup_more,
                            ),
                          )
                        }
                      }
                  }
                }
              }
            }
          }
          // The parent already owns safe-drawing insets; don't reserve navigation-bar space twice.
          ShortNavigationBar(windowInsets = WindowInsets(0, 0, 0, 0)) {
            RecordDetailSection.entries.forEach { section ->
              ShortNavigationBarItem(
                selected = selected.section == section,
                onClick = {
                  scope.launch {
                    val target =
                      when (section) {
                        RecordDetailSection.Opinions ->
                          opinionChoice.coerceIn(0, (opinions.size * 2 - 1).coerceAtLeast(0))
                        RecordDetailSection.Affection ->
                          pages.indexOf(DetailPage(section, affectionIndex))
                        else -> pages.indexOf(DetailPage(section))
                      }
                    openPage(target.coerceAtLeast(0), animate = true)
                  }
                },
                icon = { Icon(painterResource(section.icon), null, Modifier.size(24.dp)) },
                label = { Text(stringResource(section.title)) },
                modifier = Modifier.testTag("detail-section-${section.name}"),
              )
            }
          }
        }
      }
      if (questionOpen) {
        val questionSheetState =
          rememberBottomSheetState(
            initialValue = SheetValue.Hidden,
            enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded),
          )
        ModalBottomSheet(
          onDismissRequest = { questionOpen = false },
          sheetState = questionSheetState,
          modifier = Modifier.fillMaxHeight(.92f).testTag("detail-question-sheet"),
        ) {
          Row(
            Modifier.fillMaxWidth().padding(horizontal = ShittimSpacing.Large),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Text(
              stringResource(R.string.record_question_full_title),
              style = MaterialTheme.typography.titleLargeEmphasized,
              modifier = Modifier.weight(1f).semantics { heading() },
            )
            TextButton(
              onClick = {
                scope.launch {
                  // Use Material's exit animation before removing the sheet from composition.
                  questionSheetState.hide()
                  questionOpen = false
                }
              },
              modifier = Modifier.testTag("detail-question-close"),
            ) {
              Text(stringResource(R.string.detail_close))
            }
          }
          HorizontalDivider()
          LazyColumn(
            Modifier.weight(1f).fillMaxWidth().testTag("detail-question-reader"),
            contentPadding = PaddingValues(ShittimSpacing.Large),
          ) {
            if (preview.attachments.isNotEmpty())
              item(key = "attachments") {
                Column(Modifier.padding(bottom = ShittimSpacing.Large)) {
                  Text(
                    stringResource(R.string.attachment_count, preview.attachments.size),
                    style = MaterialTheme.typography.titleMedium,
                    modifier =
                      Modifier.padding(bottom = ShittimSpacing.Small).semantics { heading() },
                  )
                  AttachmentThumbnails(recordImages, onOpen = { imageIndex = it })
                }
              }
            item { SelectionContainer { RecordMarkdown(state.preview.question) } }
          }
        }
      }
      // Compose the viewer last so it stays above the reading sheet after recreation as well.
      if (imageOpen && recordImages.isNotEmpty())
        AttachmentViewer(
          recordImages,
          imageIndex,
          { imageIndex = -1 },
          { onEvent(BootstrapScreen.Event.RetryRecordImages) },
        )
    }
  }
}
