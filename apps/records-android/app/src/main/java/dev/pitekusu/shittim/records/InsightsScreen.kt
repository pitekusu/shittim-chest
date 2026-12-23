package dev.pitekusu.shittim.records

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
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.PrimaryScrollableTabRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.pitekusu.shittim.records.ui.ShittimProgress
import dev.pitekusu.shittim.records.ui.ShittimTheme
import java.math.BigDecimal
import java.math.RoundingMode
import java.text.NumberFormat
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.coroutines.flow.filterNotNull

private data class InsightsPage(val tab: InsightsTab, val participant: String? = null)

private fun InsightsUiState.page() =
  InsightsPage(
    tab,
    participant.takeIf {
      tab == InsightsTab.Affection && view == InsightsAffectionView.Participants
    },
  )

/**
 * Only navigation choices and list positions enter saved state; rankings stay in authorized memory.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun InsightsScreen(
  state: InsightsUiState,
  onEvent: (InsightsEvent) -> Unit,
  modifier: Modifier = Modifier,
  showAppBar: Boolean = true,
) {
  MaterialTheme(colorScheme = insightsColors()) {
    InsightsPages(state, onEvent, modifier, showAppBar)
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun InsightsPages(
  state: InsightsUiState,
  onEvent: (InsightsEvent) -> Unit,
  modifier: Modifier,
  showAppBar: Boolean,
) {
  val largeText = LocalDensity.current.fontScale >= 1.5f
  val scrollStates = rememberSaveableStateHolder()
  // A single finite pager lets the final persona lead naturally into the next tab.
  val pages = buildList {
    if (state.view == InsightsAffectionView.Participants) {
      INSIGHTS_PARTICIPANTS.forEach { add(InsightsPage(InsightsTab.Affection, it)) }
    } else add(InsightsPage(InsightsTab.Affection))
    add(InsightsPage(InsightsTab.Rankings))
    add(InsightsPage(InsightsTab.Costs))
  }
  val selection = state.page()
  val currentPages by rememberUpdatedState(pages)
  val pager =
    rememberPagerState(initialPage = pages.indexOf(selection), pageCount = { currentPages.size })
  val currentState by rememberUpdatedState(state)
  val sendEvent by rememberUpdatedState(onEvent)
  var requestedPage by remember { mutableStateOf<InsightsPage?>(null) }
  var appliedSelection by remember {
    mutableStateOf<Pair<InsightsAffectionView, InsightsPage>?>(null)
  }
  fun select(event: InsightsEvent) {
    requestedPage =
      when (event) {
        is InsightsEvent.Tab -> state.copy(tab = event.value).page()
        is InsightsEvent.Participant -> state.copy(participant = event.value).page()
        is InsightsEvent.View -> state.copy(view = event.value).page()
        else -> requestedPage
      }
    sendEvent(event)
  }
  LaunchedEffect(pages, selection, requestedPage) {
    val target = state.view to selection
    if (requestedPage != null && requestedPage != selection && appliedSelection == target)
      return@LaunchedEffect
    // Direct choices skip intermediate tabs and respect disabled animations.
    pager.scrollToPage(pages.indexOf(selection))
    appliedSelection = target
    // A newer model choice also acknowledges mixed controls pressed before the next frame.
    requestedPage = null
  }
  LaunchedEffect(pager) {
    // Only a settled swipe opens content. Prefetch, restoration and cancelled drags do not fetch.
    snapshotFlow {
      currentPages.getOrNull(pager.settledPage).takeIf {
        !pager.isScrollInProgress &&
          requestedPage == null &&
          appliedSelection == (currentState.view to currentState.page())
      }
    }
      .filterNotNull()
      .collect { page ->
        if (page != currentState.page()) {
          requestedPage = page
          page.participant
            ?.takeIf { it != currentState.participant }
            ?.let {
              sendEvent(InsightsEvent.Participant(it))
            }
          if (page.tab != currentState.tab) sendEvent(InsightsEvent.Tab(page.tab))
        }
      }
  }
  Surface(
    modifier.fillMaxSize().testTag("insights-screen"),
    color = MaterialTheme.colorScheme.background,
    contentColor = MaterialTheme.colorScheme.onBackground,
  ) {
    Column(Modifier.fillMaxSize()) {
      if (showAppBar) InsightsAppBar(state, onEvent)
      val tabs = InsightsTab.entries
      if (largeText) {
        PrimaryScrollableTabRow(selectedTabIndex = state.tab.ordinal, edgePadding = 0.dp) {
          tabs.forEach { tab ->
            Tab(
              selected = state.tab == tab,
              onClick = { select(InsightsEvent.Tab(tab)) },
              modifier = Modifier.heightIn(min = 56.dp).testTag("insights-tab-${tab.name}"),
              selectedContentColor = MaterialTheme.colorScheme.onSurface,
              unselectedContentColor = MaterialTheme.colorScheme.onSurfaceVariant,
              text = {
                Text(
                  stringResource(tab.title()),
                  maxLines = 1,
                  softWrap = false,
                  fontWeight = FontWeight.Bold,
                )
              },
            )
          }
        }
      } else {
        InsightsTabs(
          tabs.map { stringResource(it.title()) },
          state.tab.ordinal,
          tag = { "insights-tab-${tabs[it].name}" },
          choose = { select(InsightsEvent.Tab(tabs[it])) },
          modifier = Modifier.fillMaxWidth().padding(horizontal = 18.dp),
          primary = true,
        )
      }
      BoxWithConstraints(Modifier.weight(1f).fillMaxWidth()) {
        val wide = maxWidth >= 840.dp && !largeText
        HorizontalPager(
          pager,
          Modifier.fillMaxSize().testTag("insights-pager"),
          // A 5-to-3 page change can briefly retain requests for old lazy-layout indices.
          key = { index ->
            pages.getOrNull(index)?.let { "${it.tab}:${it.participant}" } ?: "removed-$index"
          },
        ) { page ->
          val entry = pages.getOrNull(page) ?: return@HorizontalPager
          val pageState =
            state.copy(tab = entry.tab, participant = entry.participant ?: state.participant)
          val active = pageState.activeResource()
          val selectedPage = pager.settledPage == page
          // Keys contain finite UI choices, never names, API cursors or decrypted response text.
          val scrollKey =
            when (pageState.tab) {
              InsightsTab.Affection ->
                if (pageState.view == InsightsAffectionView.Participants)
                  "affection-person-${pageState.participant}"
                else "affection-requester-${pageState.requesterPage}"
              InsightsTab.Rankings -> "rankings"
              InsightsTab.Costs -> "costs-${pageState.period.name}"
            }
          scrollStates.SaveableStateProvider(scrollKey) {
            // Wait for decrypted cache restoration before consuming the saved list position.
            val savedListState = rememberLazyListState()
            val listState =
              if (active.data != null) savedListState else remember { LazyListState() }
            val generation = pageState.generation()?.let { "$it|${active.revision}" }
            var displayedGeneration by remember { mutableStateOf(generation) }
            LaunchedEffect(generation) {
              if (
                generation != null &&
                  displayedGeneration != null &&
                  generation != displayedGeneration
              ) {
                listState.scrollToItem(0)
              }
              displayedGeneration = generation
            }
            LazyColumn(
              state = listState,
              modifier =
                Modifier.fillMaxSize()
                  .testTag(if (selectedPage) "insights-content" else "insights-inactive-$page")
                  .then(if (selectedPage) Modifier else Modifier.clearAndSetSemantics {}),
              contentPadding =
                PaddingValues(start = 18.dp, end = 18.dp, top = 12.dp, bottom = 32.dp),
            ) {
              when (pageState.tab) {
                InsightsTab.Affection -> affectionContent(pageState, wide, ::select)
                InsightsTab.Rankings -> rankingsContent(pageState, wide, ::select)
                InsightsTab.Costs -> costsContent(pageState, wide, ::select)
              }
            }
          }
        }
      }
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun InsightsAppBar(state: InsightsUiState, onEvent: (InsightsEvent) -> Unit) {
  val largeText = LocalDensity.current.fontScale >= 1.5f
  val active = state.activeResource()
  val colors = insightsColors()
  TopAppBar(
    title = {
      Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        Text(
          stringResource(R.string.insights_title),
          fontSize = if (largeText) 17.sp else 22.sp,
          fontWeight = FontWeight.Bold,
          letterSpacing = (-0.6).sp,
        )
        if (!largeText) InsightsMark()
      }
    },
    colors =
      TopAppBarDefaults.topAppBarColors(
        containerColor = colors.background,
        titleContentColor = colors.onSurface,
        navigationIconContentColor = colors.onSurface,
        actionIconContentColor = colors.onSurface,
      ),
    expandedHeight = if (largeText) 84.dp else 64.dp,
    navigationIcon = {
      IconButton(onClick = { onEvent(InsightsEvent.Back) }, Modifier.testTag("insights-back")) {
        Icon(painterResource(R.drawable.ic_arrow_back), stringResource(R.string.insights_back))
      }
    },
    actions = {
      IconButton(
        onClick = { onEvent(InsightsEvent.Refresh) },
        enabled = !active.loading,
        modifier = Modifier.testTag("insights-refresh"),
      ) {
        Icon(painterResource(R.drawable.ic_refresh), stringResource(R.string.insights_refresh))
      }
    },
  )
}

private fun InsightsTab.title(): Int =
  when (this) {
    InsightsTab.Affection -> R.string.insights_affection
    InsightsTab.Rankings -> R.string.insights_rankings
    InsightsTab.Costs -> R.string.insights_costs
  }

private fun InsightsUiState.activeResource(): InsightsResource<*> =
  when (tab) {
    InsightsTab.Affection ->
      if (view == InsightsAffectionView.Participants) participants else requesters
    InsightsTab.Rankings -> rankings
    InsightsTab.Costs -> costs[period] ?: InsightsResource<InsightsCosts>()
  }

private fun InsightsUiState.generation(): String? =
  when (tab) {
    InsightsTab.Affection ->
      if (view == InsightsAffectionView.Participants) participants.data?.firstOrNull()?.generatedAt
      else requesters.data?.firstOrNull()?.generatedAt
    InsightsTab.Rankings -> rankings.data?.generatedAt
    InsightsTab.Costs -> costs[period]?.data?.updatedAt
  }

private fun LazyListScope.affectionContent(
  state: InsightsUiState,
  wide: Boolean,
  onEvent: (InsightsEvent) -> Unit,
) {
  val resource = state.activeResource()
  item(key = "affection-controls") {
    val views = InsightsAffectionView.entries
    val labels =
      listOf(
        stringResource(R.string.insights_participants),
        stringResource(R.string.insights_requesters),
      )
    Column {
      FlowRow(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        state.generation()?.let { InsightsTime(it, Modifier.align(Alignment.CenterVertically)) }
        InsightsTabs(
          labels,
          state.view.ordinal,
          tag = { "insights-view-${views[it].name}" },
          choose = { onEvent(InsightsEvent.View(views[it])) },
          modifier =
            Modifier.widthIn(max = if (LocalDensity.current.fontScale >= 1.3f) 280.dp else 152.dp),
        )
      }
      InsightsStatus(resource, state.online, onEvent)
      if (state.view == InsightsAffectionView.Participants) ParticipantSelector(state, onEvent)
      else InsightsNote(R.string.insights_requester_guide)
    }
  }
  if (state.view == InsightsAffectionView.Participants) {
    val pages = state.participants.data
    val entries =
      pages.orEmpty().flatMap { page ->
        page.rankings.firstOrNull { it.participant == state.participant }?.entries.orEmpty()
      }
    if (pages != null && entries.isEmpty()) item(key = "empty") { EmptyInsights() }
    items(entries.size, key = { "person-row-$it" }) { index ->
      val entry = entries[index]
      if (index != 0) HorizontalDivider(thickness = Dp.Hairline)
      AffectionRow(
        entry.rank,
        entry.displayName,
        entry.score,
        entry.resetCount,
        state.participant,
        Modifier.testTag("insights-affection-row"),
        entry.avatar,
      )
    }
    if (pages?.lastOrNull()?.nextCursor != null)
      item(key = "more") {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
          OutlinedButton(
            onClick = { onEvent(InsightsEvent.MoreParticipants) },
            enabled =
              state.online && !resource.loading && resource.error != InsightsFailure.CURSOR_INVALID,
            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("insights-more"),
          ) {
            Text(stringResource(R.string.insights_more))
          }
          if (!state.online)
            Text(
              stringResource(R.string.insights_offline_more),
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
      }
    if (pages != null)
      item(key = "affection-guide") { InsightsNote(R.string.insights_affection_guide) }
  } else {
    val pages = state.requesters.data
    val page = pages?.getOrNull(state.requesterPage)
    if (page != null && page.requesters.isEmpty()) item(key = "empty") { EmptyInsights() }
    val rows = page?.requesters.orEmpty().chunked(if (wide) 2 else 1)
    items(rows.size, key = { "requester-row-$it" }) { index ->
      Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
        rows[index].forEach { requester -> RequesterAffection(requester, Modifier.weight(1f)) }
        if (wide && rows[index].size == 1) Box(Modifier.weight(1f))
      }
    }
    if (page != null)
      item(key = "requester-paging") {
        RequesterPaging(state, onEvent)
      }
  }
  if (resource.data != null) item(key = "schedule") { InsightsNote(R.string.insights_scheduled) }
}

private data class ParticipantChoice(val slot: String, val name: String)

private val fallbackParticipants =
  listOf(
    ParticipantChoice("participant-a", "アロナ"),
    ParticipantChoice("participant-b", "プラナ"),
    ParticipantChoice("participant-c", "安倍晋三AI"),
  )

@Composable
private fun ParticipantSelector(state: InsightsUiState, onEvent: (InsightsEvent) -> Unit) {
  val choices =
    state.participants.data
      ?.firstOrNull()
      ?.rankings
      ?.map {
        ParticipantChoice(it.participant, it.displayName)
      }
      ?.takeIf { it.isNotEmpty() } ?: fallbackParticipants
  if (LocalDensity.current.fontScale >= 1.5f) {
    var expanded by remember { mutableStateOf(false) }
    val selected = choices.firstOrNull { it.slot == state.participant } ?: choices.first()
    val selectionDescription = stringResource(R.string.insights_participant_selected, selected.name)
    Box(Modifier.padding(vertical = 12.dp)) {
      OutlinedButton(
        onClick = { expanded = true },
        modifier =
          Modifier.fillMaxWidth()
            .heightIn(min = 56.dp)
            .testTag("insights-persona-picker")
            .semantics { stateDescription = selectionDescription },
      ) {
        InsightsPortrait(selected.name, selected.slot, 32.dp)
        Text(selected.name, Modifier.weight(1f).padding(horizontal = 12.dp))
        Icon(
          painterResource(R.drawable.ic_expand_more),
          stringResource(R.string.insights_choose_participant),
        )
      }
      DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
        choices.forEach { choice ->
          DropdownMenuItem(
            text = { Text(choice.name) },
            onClick = {
              expanded = false
              onEvent(InsightsEvent.Participant(choice.slot))
            },
            modifier = Modifier.heightIn(min = 48.dp).testTag("insights-persona-${choice.slot}"),
            leadingIcon = { InsightsPortrait(choice.name, choice.slot, 28.dp) },
            trailingIcon =
              if (state.participant == choice.slot) {
                {
                  Icon(
                    painterResource(R.drawable.ic_check),
                    stringResource(R.string.insights_participant_selected, choice.name),
                  )
                }
              } else null,
          )
        }
      }
    }
  } else {
    Row(Modifier.fillMaxWidth().padding(top = 12.dp).selectableGroup()) {
      choices.forEach { choice ->
        val selected = state.participant == choice.slot
        val ink = personaInk(choice.slot)
        Column(
          Modifier.weight(1f)
            .selectable(
              selected,
              role = Role.Tab,
              onClick = { onEvent(InsightsEvent.Participant(choice.slot)) },
            )
            .testTag("insights-persona-${choice.slot}"),
          horizontalAlignment = Alignment.CenterHorizontally,
        ) {
          Box(
            Modifier.fillMaxWidth()
              .height(86.dp)
              .then(if (selected) Modifier.portraitDots(ink) else Modifier),
            contentAlignment = Alignment.BottomCenter,
          ) {
            InsightsPortrait(
              choice.name,
              choice.slot,
              if (selected) 86.dp else 62.dp,
              Modifier.alpha(if (selected) 1f else 0.72f),
            )
          }
          Box(Modifier.fillMaxWidth().height(3.dp), contentAlignment = Alignment.TopCenter) {
            HorizontalDivider(
              thickness = if (selected) 3.dp else Dp.Hairline,
              color = if (selected) ink else MaterialTheme.colorScheme.outline,
            )
          }
          Text(
            choice.name,
            Modifier.padding(vertical = 9.dp),
            textAlign = TextAlign.Center,
            color =
              if (selected) MaterialTheme.colorScheme.onSurface
              else MaterialTheme.colorScheme.onSurfaceVariant,
            fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal,
            fontSize = 14.sp,
          )
        }
      }
    }
    HorizontalDivider(color = MaterialTheme.colorScheme.outline, thickness = Dp.Hairline)
  }
}

@Composable
private fun RequesterPaging(state: InsightsUiState, onEvent: (InsightsEvent) -> Unit) {
  val pages = state.requesters.data.orEmpty()
  val nextCached = state.requesterPage + 1 < pages.size
  val hasNext = nextCached || pages.getOrNull(state.requesterPage)?.nextCursor != null
  Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
    Text(
      stringResource(R.string.insights_requester_page, state.requesterPage + 1),
      style = MaterialTheme.typography.labelLarge,
    )
    FlowRow(
      horizontalArrangement = Arrangement.spacedBy(12.dp),
      verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      OutlinedButton(
        onClick = { onEvent(InsightsEvent.PreviousRequester) },
        enabled = state.requesterPage > 0 && !state.requesters.loading,
        modifier = Modifier.heightIn(min = 48.dp).testTag("insights-requester-previous"),
      ) {
        Text(stringResource(R.string.insights_previous))
      }
      Button(
        onClick = { onEvent(InsightsEvent.NextRequester) },
        enabled =
          hasNext &&
            !state.requesters.loading &&
            (nextCached ||
              (state.online && state.requesters.error != InsightsFailure.CURSOR_INVALID)),
        modifier = Modifier.heightIn(min = 48.dp).testTag("insights-requester-next"),
      ) {
        Text(stringResource(R.string.insights_next))
      }
    }
    if (!state.online && hasNext && !nextCached)
      Text(
        stringResource(R.string.insights_offline_more),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
  }
}

@Composable
private fun RequesterAffection(requester: InsightsRequester, modifier: Modifier) {
  Column(modifier.padding(top = 16.dp, bottom = 12.dp).testTag("insights-requester-card")) {
    Row(
      Modifier.padding(bottom = 12.dp),
      horizontalArrangement = Arrangement.spacedBy(10.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      RequesterAvatar(requester.displayName, requester.avatar, size = 32.dp)
      Text(
        requester.displayName,
        Modifier.weight(1f).semantics { heading() },
        style = MaterialTheme.typography.titleMediumEmphasized,
        fontWeight = FontWeight.Bold,
      )
    }
    val participants = requester.participants.sortedByDescending { it.score }
    participants.forEachIndexed { index, person ->
      HorizontalDivider(
        thickness = if (index == 0) 1.dp else Dp.Hairline,
        color =
          if (index == 0) MaterialTheme.colorScheme.outline
          else MaterialTheme.colorScheme.outlineVariant,
      )
      val rank = participants.indexOfFirst { it.score == person.score } + 1
      val summary =
        stringResource(
          R.string.insights_requester_person_summary,
          person.displayName,
          rank,
          person.score,
          person.score / 100,
          person.resetCount,
        )
      AffectionRow(
        rank,
        person.displayName,
        person.score,
        person.resetCount,
        person.participant,
        modifier =
          Modifier.testTag("insights-requester-person-${person.participant}").clearAndSetSemantics {
            contentDescription = summary
          },
      )
    }
  }
}

@Composable
private fun AffectionRow(
  rank: Int,
  name: String,
  score: Int,
  resets: Int,
  participant: String,
  modifier: Modifier = Modifier,
  avatar: RecordAvatar? = null,
) {
  BoxWithConstraints(modifier.fillMaxWidth().padding(vertical = 12.dp)) {
    val separate = maxWidth < 304.dp || LocalDensity.current.fontScale >= 1.3f
    val scoreText = stringResource(R.string.insights_score, score)
    val points = buildAnnotatedString {
      append(stringResource(R.string.insights_points, score))
      addStyle(
        SpanStyle(
          fontFamily = MaterialTheme.typography.bodySmall.fontFamily,
          fontStyle = FontStyle.Normal,
          fontWeight = FontWeight.Normal,
          fontSize = 11.sp,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          letterSpacing = 0.sp,
        ),
        score.toString().length,
        length,
      )
    }
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
      Row(
        Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        InsightsRank(rank, Modifier.widthIn(min = 26.dp))
        if (avatar != null) RequesterAvatar(name, avatar, size = 30.dp)
        else InsightsPortrait(name, participant, 38.dp)
        if (!separate) {
          Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(name, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
            AffectionMeter(score, resets, participant)
          }
        }
        Text(
          points,
          Modifier.then(if (separate) Modifier.weight(1f) else Modifier).semantics {
            contentDescription = scoreText
          },
          textAlign = TextAlign.End,
          style = insightsNumberStyle(rank == 1),
        )
      }
      if (separate) {
        Text(name, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
        AffectionMeter(score, resets, participant)
      }
    }
  }
}

@Composable
private fun AffectionMeter(score: Int, resets: Int, participant: String) {
  val ink = personaInk(participant)
  val hearts = score / 100
  val description = stringResource(R.string.insights_hearts, hearts)
  FlowRow(
    horizontalArrangement = Arrangement.spacedBy(8.dp),
    verticalArrangement = Arrangement.spacedBy(2.dp),
  ) {
    Row(
      Modifier.align(Alignment.CenterVertically).heightIn(min = 16.dp).clearAndSetSemantics {
        contentDescription = description
      },
      horizontalArrangement = Arrangement.spacedBy(2.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      repeat(10) { index ->
        Icon(
          painterResource(R.drawable.ic_detail_heart),
          null,
          Modifier.size(11.dp),
          tint = if (index < hearts) ink else MaterialTheme.colorScheme.outlineVariant,
        )
      }
    }
    if (resets > 0) {
      val crowns = stringResource(R.string.insights_crowns, resets)
      Row(
        Modifier.clearAndSetSemantics { contentDescription = crowns },
        horizontalArrangement = Arrangement.spacedBy(3.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Icon(
          painterResource(R.drawable.ic_crown),
          null,
          Modifier.size(14.dp),
          tint = MaterialTheme.colorScheme.primary,
        )
        Text(
          "×$resets",
          style = MaterialTheme.typography.labelSmall,
          color = MaterialTheme.colorScheme.primary,
        )
      }
    }
  }
}

@Composable
internal fun InsightsTime(timestamp: String, modifier: Modifier = Modifier, cost: Boolean = false) {
  Text(
    stringResource(
      if (cost) R.string.insights_updated_at else R.string.insights_generated_at,
      formatInsightsTimestamp(timestamp),
    ),
    modifier,
    style = MaterialTheme.typography.bodySmall,
    color = MaterialTheme.colorScheme.onSurfaceVariant,
  )
}

@Composable
internal fun InsightsNote(label: Int) {
  Text(
    stringResource(label),
    Modifier.padding(top = 12.dp),
    style = MaterialTheme.typography.bodySmall,
    color = MaterialTheme.colorScheme.onSurfaceVariant,
  )
}

@Composable
internal fun InsightsStatus(
  resource: InsightsResource<*>,
  online: Boolean,
  onEvent: (InsightsEvent) -> Unit,
) {
  Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
    if (resource.data != null) {
      if (resource.saved || !online) {
        Text(
          stringResource(R.string.insights_saved),
          style = MaterialTheme.typography.labelLarge,
          color = MaterialTheme.colorScheme.primary,
          modifier = Modifier.testTag("insights-saved"),
        )
      }
      if (!online)
        Text(stringResource(R.string.insights_offline), style = MaterialTheme.typography.labelLarge)
    }
    if (resource.loading)
      ShittimProgress(
        stringResource(
          if (resource.data == null) R.string.insights_loading else R.string.insights_updating,
        ),
      )
    val errorMessage =
      when (resource.error) {
        InsightsFailure.PREPARING -> R.string.insights_preparing
        InsightsFailure.CURSOR_INVALID -> R.string.insights_cursor_expired
        InsightsFailure.AUTH_REQUIRED -> R.string.insights_auth_required
        InsightsFailure.INVALID_RESPONSE -> R.string.insights_invalid_response
        InsightsFailure.STORAGE_UNAVAILABLE -> R.string.insights_storage_failed
        InsightsFailure.UNAVAILABLE ->
          if (resource.data == null) R.string.insights_error else R.string.insights_refresh_failed
        null ->
          if (resource.data == null && !resource.loading && !online)
            R.string.insights_offline_missing
          else null
      }
    if (errorMessage != null) {
      Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
      ) {
        Column(
          Modifier.fillMaxWidth().padding(16.dp),
          verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          Text(
            stringResource(errorMessage),
            modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            style = MaterialTheme.typography.bodyMedium,
          )
          if (resource.error != InsightsFailure.AUTH_REQUIRED && !resource.loading) {
            TextButton(
              onClick = { onEvent(InsightsEvent.Refresh) },
              modifier = Modifier.heightIn(min = 48.dp),
            ) {
              Text(
                stringResource(
                  if (resource.error == InsightsFailure.CURSOR_INVALID) R.string.insights_reload
                  else R.string.insights_retry,
                ),
              )
            }
          }
        }
      }
    }
  }
}

@Composable
internal fun EmptyInsights() {
  Text(
    stringResource(R.string.insights_empty),
    style = MaterialTheme.typography.bodyMedium,
    color = MaterialTheme.colorScheme.onSurfaceVariant,
  )
}

internal fun formatInsightsYen(value: BigDecimal): String =
  NumberFormat.getIntegerInstance(Locale.JAPAN).format(value.setScale(0, RoundingMode.CEILING))

private fun formatInsightsTimestamp(value: String): String = runCatching {
  DateTimeFormatter.ofPattern("yyyy/MM/dd HH:mm", Locale.JAPAN)
    .withZone(ZoneId.of("Asia/Tokyo"))
    .format(Instant.parse(value))
}
  .getOrDefault("—")

internal fun formatInsightsDate(value: String): String = runCatching {
  LocalDate.parse(value).format(DateTimeFormatter.ofPattern("yyyy/MM/dd", Locale.JAPAN))
}
  .getOrElse { formatInsightsTimestamp(value) }

@Preview(name = "Insights", widthDp = 360, heightDp = 800)
@Preview(name = "Insights large text", widthDp = 320, heightDp = 900, fontScale = 2f)
@Composable
private fun InsightsPreview() {
  ShittimTheme { InsightsScreen(insightsSampleState(), {}) }
}
