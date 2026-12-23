package dev.pitekusu.shittim.records

import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import coil3.compose.AsyncImage
import coil3.request.CachePolicy
import coil3.request.ImageRequest
import dev.pitekusu.shittim.records.ui.ShittimParticipantAvatar
import dev.pitekusu.shittim.records.ui.ShittimProgress
import dev.pitekusu.shittim.records.ui.shittimParticipantColor
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.abs
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest

private const val THUMBNAIL_MEMORY_LIMIT = 48
internal val galleryDate =
  DateTimeFormatter.ofPattern("yyyy/MM/dd", Locale.JAPAN).withZone(ZoneId.of("Asia/Tokyo"))

@Composable
internal fun StudentCollectionScreen(
  gallery: StudentGallery?,
  isOnline: Boolean,
  onBack: () -> Unit,
) {
  key(gallery) {
    var collection by remember { mutableStateOf<StudentCollection?>(null) }
    var restoring by remember { mutableStateOf(gallery != null) }
    var refreshing by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(isOnline, attempt) {
      if (gallery == null) return@LaunchedEffect
      if (restoring) {
        collection =
          try {
            gallery.cachedCollection()
          } catch (_: GalleryReadException) {
            null
          }
        restoring = false
      }
      if (!isOnline) return@LaunchedEffect
      refreshing = true
      failed = false
      try {
        collection = gallery.loadCollection()
      } catch (error: GalleryReadException) {
        if (error.failure == GalleryReadFailure.AUTH_REQUIRED) collection = null
        failed = true
      } finally {
        refreshing = false
      }
    }
    val data = collection
    Column(
      Modifier.fillMaxSize()
        .background(MaterialTheme.colorScheme.surface)
        .testTag("student-collection-screen"),
    ) {
      GalleryHeading(data, onBack)
      if (data == null || gallery == null) {
        Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
          if (restoring || (isOnline && !failed)) {
            ShittimProgress(
              stringResource(R.string.gallery_loading),
              Modifier.widthIn(max = 360.dp),
            )
          } else {
            GalleryStatus(
              if (isOnline) R.string.gallery_load_failed else R.string.gallery_empty_offline,
              onRetry = if (isOnline) ({ attempt++ }) else null,
            )
          }
        }
      } else {
        GalleryCollectionContent(data, gallery, isOnline, refreshing, failed, attempt) { attempt++ }
      }
    }
  }
}

internal data class GalleryTile(
  val id: String,
  val name: String?,
  val school: String?,
  val rarity: Int?,
  val cover: GalleryCard?,
  val count: Int? = null,
  val first: Boolean = false,
)

private fun GalleryCard.tile(first: Boolean = false) =
  GalleryTile(cardId, studentName, schoolName, rarity, this, first = first)

@Composable
private fun GalleryCollectionContent(
  collection: StudentCollection,
  gallery: StudentGallery,
  isOnline: Boolean,
  refreshing: Boolean,
  failed: Boolean,
  attempt: Int,
  onRefresh: () -> Unit,
) {
  var listView by remember { mutableStateOf(false) }
  var options by remember { mutableStateOf(GalleryFilters()) }
  // Keep the query in this gallery session only, never in SavedState.
  val search = remember { TextFieldState() }
  var groupId by remember { mutableStateOf<String?>(null) }
  var cardId by remember { mutableStateOf<String?>(null) }
  val filters = options.copy(query = search.text.toString())
  val gridState = rememberLazyGridState()
  val entries = remember(collection, filters) { filters.entries(collection) }
  val tiles =
    remember(entries, filters.performer) {
      if (filters.performer != null) {
        entries.flatMap { entry ->
          entry.cards.mapIndexed { index, card ->
            card.tile(first = index == 0 && entry.cards.size > 1)
          }
        }
      } else {
        entries.map { entry ->
          GalleryTile(
            entry.studentId,
            entry.studentName,
            entry.schoolName,
            entry.rarity,
            entry.cards.firstOrNull(),
            entry.cards.size,
          )
        }
      }
    }
  val schools = remember(collection) { gallerySchoolOptions(collection) }
  val focus = LocalFocusManager.current

  val thumbnails = remember { mutableStateMapOf<String, ByteArray?>() }
  GalleryGrid(
    tiles,
    gridState,
    gallery,
    isOnline,
    attempt,
    thumbnails,
    listView,
    Modifier.fillMaxSize().testTag("gallery-grid"),
    onClick = { tile ->
      focus.clearFocus()
      if ((tile.count ?: 0) > 1) groupId = tile.id else cardId = tile.cover?.cardId
    },
    header = {
      Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (refreshing) LinearProgressIndicator(Modifier.fillMaxWidth())
        if (!isOnline || failed)
          Text(
            stringResource(
              if (isOnline) R.string.gallery_refresh_failed else R.string.gallery_offline,
            ),
            color =
              if (failed && isOnline) MaterialTheme.colorScheme.error
              else MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.bodyMedium,
            modifier =
              Modifier.semantics {
                liveRegion = LiveRegionMode.Polite
              },
          )
        GalleryFilterControls(
          options,
          search,
          schools,
          listView,
          onChange = { options = it },
          onViewChange = { listView = it },
          canRefresh = isOnline && !refreshing,
          onRefresh = onRefresh,
        )
        if (filters.hasFilters) {
          FlowRow(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            itemVerticalAlignment = Alignment.CenterVertically,
          ) {
            if (filters.performer != null) {
              Text(
                stringResource(
                  R.string.gallery_performer_collection_count,
                  entries.size,
                  tiles.size,
                ),
                Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                style = MaterialTheme.typography.labelLarge,
              )
            }
            TextButton(
              onClick = {
                focus.clearFocus()
                search.clearText()
                options = options.clearFilters()
              },
              modifier = Modifier.testTag("gallery-clear-filters"),
            ) {
              Text(stringResource(R.string.gallery_clear_filters))
            }
          }
        }
        if (tiles.isEmpty())
          Text(
            stringResource(R.string.gallery_no_students),
            Modifier.padding(vertical = 16.dp).semantics { liveRegion = LiveRegionMode.Polite },
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
      }
    },
  )

  val group = entries.firstOrNull { it.studentId == groupId && it.cards.isNotEmpty() }
  // Covers and the copy picker are entry points into the same filtered sequence.
  val viewerCards = remember(entries) { entries.flatMap { it.cards } }
  val index = cardId?.let { id -> viewerCards.indexOfFirst { it.cardId == id } } ?: -1
  if (group != null || index >= 0) {
    val groupGrid = rememberLazyGridState()
    val groupThumbnails = remember(groupId) { mutableStateMapOf<String, ByteArray?>() }
    var fullscreen by remember(index >= 0) { mutableStateOf(false) }
    val onBack = {
      when {
        fullscreen -> fullscreen = false
        index >= 0 -> cardId = null
        else -> groupId = null
      }
    }
    Dialog(
      onDismissRequest = onBack,
      properties =
        DialogProperties(
          usePlatformDefaultWidth = false,
          decorFitsSystemWindows = false,
          dismissOnClickOutside = false,
        ),
    ) {
      if (fullscreen) GalleryFullscreenEffect()
      Surface(
        Modifier.fillMaxSize(),
        color = if (fullscreen) GalleryImageBackground else MaterialTheme.colorScheme.surface,
      ) {
        val frame = if (fullscreen) Modifier.galleryLandscape() else Modifier.safeDrawingPadding()
        val viewer = if (index >= 0) Modifier.testTag("gallery-viewer") else Modifier
        Column(Modifier.fillMaxSize().then(frame).then(viewer)) {
          if (index >= 0) {
            GalleryCardViewer(
              viewerCards,
              index,
              gallery,
              isOnline,
              fullscreen,
              thumbnailFor = { id -> groupThumbnails[id] ?: thumbnails[id] },
              onFullscreen = { fullscreen = true },
              onBack = onBack,
              onSelect = { cardId = it },
            )
          } else if (group != null) {
            GalleryDialogBar(
              group.studentName ?: stringResource(R.string.gallery_secret),
              stringResource(R.string.gallery_back_to_collection),
              "gallery-group-back",
              onBack,
            )
            val copies =
              remember(group) {
                group.cards.mapIndexed { copyIndex, card -> card.tile(first = copyIndex == 0) }
              }
            GalleryGrid(
              copies,
              groupGrid,
              gallery,
              isOnline,
              attempt,
              groupThumbnails,
              listView,
              Modifier.fillMaxSize().testTag("gallery-group-grid"),
              onClick = { cardId = it.cover?.cardId },
            )
          }
        }
      }
    }
  }
}

@Composable
private fun GalleryGrid(
  tiles: List<GalleryTile>,
  state: LazyGridState,
  gallery: StudentGallery,
  isOnline: Boolean,
  attempt: Int,
  thumbnails: MutableMap<String, ByteArray?>,
  listView: Boolean,
  modifier: Modifier,
  onClick: (GalleryTile) -> Unit,
  header: (@Composable () -> Unit)? = null,
) {
  val covers =
    remember(tiles) {
      tiles
        .mapNotNull { tile ->
          tile.cover?.takeIf { it.thumbnailReady }?.let { tile.id to it.cardId }
        }
        .toMap()
    }
  LaunchedEffect(state, gallery, covers, isOnline, attempt, thumbnails) {
    // Runtime reads the encrypted cache first and skips remote requests when offline.
    thumbnails.filterValues { it == null }.keys.forEach(thumbnails::remove)
    snapshotFlow {
      state.layoutInfo.visibleItemsInfo
        .mapNotNull { (it.key as? String)?.let(covers::get) }
        .distinct()
    }
      .collectLatest { visible ->
        if (state.isScrollInProgress) delay(100)
        for (chunk in
          visible.filterNot(thumbnails::containsKey).chunked(GALLERY_THUMBNAIL_BATCH_SIZE)) {
          val result =
            try {
              gallery.loadThumbnails(chunk, thumbnails::putAll)
            } catch (_: GalleryReadException) {
              emptyMap()
            }
          for (id in chunk) if (id !in thumbnails) thumbnails[id] = result[id]
        }
        // Keep only a small working set of private thumbnails in the current screen.
        thumbnails.keys
          .filterNot(visible::contains)
          .take((thumbnails.size - THUMBNAIL_MEMORY_LIMIT).coerceAtLeast(0))
          .forEach(thumbnails::remove)
      }
  }
  BoxWithConstraints(Modifier.fillMaxSize()) {
    val scale = LocalDensity.current.fontScale
    val minimumWidth =
      when {
        listView -> 380.dp
        maxWidth >= 600.dp -> 182.dp
        else -> 152.dp
      }
    LazyVerticalGrid(
      GridCells.Adaptive(minimumWidth * scale),
      modifier,
      state = state,
      contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 24.dp),
      horizontalArrangement = Arrangement.spacedBy(12.dp),
      verticalArrangement = Arrangement.spacedBy(if (listView) 0.dp else 14.dp),
    ) {
      if (header != null)
        item(key = "gallery-controls", span = { GridItemSpan(maxLineSpan) }) { header() }
      items(tiles, key = { it.id }) { tile ->
        GalleryTileContent(
          tile,
          tile.cover?.let { thumbnails[it.cardId] },
          listView,
          onClick = { onClick(tile) },
        )
      }
    }
  }
}

@Composable
internal fun galleryRarityLabel(rarity: Int?) =
  stringResource(
    when (rarity) {
      null -> R.string.gallery_rarity_unknown
      0 -> R.string.gallery_starless
      else -> R.string.gallery_stars
    },
    rarity ?: 0,
  )

@Composable
internal fun GalleryRarity(rarity: Int?) {
  val label = galleryRarityLabel(rarity)
  Text(
    if (rarity != null && rarity in 1..4) "★".repeat(rarity) else label,
    Modifier.clearAndSetSemantics { contentDescription = label },
    style = MaterialTheme.typography.labelMedium,
    color = MaterialTheme.colorScheme.onSurfaceVariant,
  )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun GalleryDialogBar(
  title: String,
  backLabel: String,
  testTag: String,
  onBack: () -> Unit,
  position: String? = null,
  onFullscreen: (() -> Unit)? = null,
) {
  TopAppBar(
    title = {
      Text(
        title,
        style = MaterialTheme.typography.titleMediumEmphasized,
        maxLines = 2,
        overflow = TextOverflow.Ellipsis,
      )
    },
    expandedHeight = if (LocalDensity.current.fontScale >= 1.5f) 112.dp else 64.dp,
    navigationIcon = {
      IconButton(onClick = onBack, modifier = Modifier.testTag(testTag)) {
        Icon(painterResource(R.drawable.ic_arrow_back), backLabel)
      }
    },
    actions = {
      if (position != null)
        Text(
          position,
          Modifier.padding(end = 6.dp).testTag("gallery-viewer-position").semantics {
            liveRegion = LiveRegionMode.Polite
          },
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          style = MaterialTheme.typography.labelLarge,
        )
      if (onFullscreen != null)
        IconButton(onClick = onFullscreen, modifier = Modifier.testTag("gallery-fullscreen")) {
          Icon(
            painterResource(R.drawable.ic_gallery_fullscreen),
            stringResource(R.string.gallery_fullscreen),
          )
        }
    },
  )
}

@Composable
private fun GalleryCardViewer(
  cards: List<GalleryCard>,
  index: Int,
  gallery: StudentGallery,
  isOnline: Boolean,
  fullscreen: Boolean,
  thumbnailFor: (String) -> ByteArray?,
  onFullscreen: () -> Unit,
  onBack: () -> Unit,
  onSelect: (String) -> Unit,
) {
  val pager = rememberPagerState(initialPage = index) { cards.size }
  val selected = pager.settledPage.coerceIn(cards.indices)
  val card = cards[selected]
  LaunchedEffect(card.cardId) { onSelect(card.cardId) }
  val position =
    if (cards.size > 1) stringResource(R.string.gallery_card_position, selected + 1, cards.size)
    else null
  if (!fullscreen)
    GalleryDialogBar(
      card.studentName,
      stringResource(R.string.gallery_close_card),
      "gallery-viewer-back",
      onBack,
      position,
      onFullscreen,
    )
  BoxWithConstraints(Modifier.fillMaxSize()) {
    val metadataHeight = maxHeight * .42f
    Column(Modifier.fillMaxSize()) {
      HorizontalPager(
        pager,
        Modifier.weight(1f)
          .fillMaxWidth()
          .background(GalleryImageBackground)
          .testTag("gallery-viewer-pager"),
        key = { cards[it].cardId },
        pageSpacing = 8.dp,
        beyondViewportPageCount = 1,
      ) { page ->
        val item = cards[page]
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
          // Follow the finger for previews, but load and play only the settled card.
          val preview =
            if (abs(page - pager.currentPage) <= 1)
              rememberGalleryPreview(item, gallery, thumbnailFor(item.cardId), isOnline)
            else null
          if (preview != null)
            AsyncImage(preview, null, Modifier.fillMaxSize(), contentScale = ContentScale.Fit)
          if (page == selected)
            GalleryOriginal(gallery, item.cardId, isOnline, fullscreen, preview != null)
        }
      }
      if (fullscreen) return@Column
      val name = stringResource(card.performer.label)
      val accent = shittimParticipantColor(name, card.performer.slot)
      Column(
        Modifier.fillMaxWidth()
          .heightIn(max = metadataHeight)
          .verticalScroll(rememberScrollState())
          .padding(horizontal = 20.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        FlowRow(
          horizontalArrangement = Arrangement.spacedBy(12.dp),
          itemVerticalAlignment = Alignment.CenterVertically,
        ) {
          Text(card.schoolName, style = MaterialTheme.typography.titleSmallEmphasized)
          GalleryRarity(card.rarity)
          Text(
            galleryDate.format(card.postedAt),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
        FlowRow(
          horizontalArrangement = Arrangement.spacedBy(16.dp),
          verticalArrangement = Arrangement.spacedBy(4.dp),
          itemVerticalAlignment = Alignment.CenterVertically,
        ) {
          Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
          ) {
            ShittimParticipantAvatar(name, card.performer.slot, size = 28.dp)
            Text(
              stringResource(R.string.gallery_performer, name),
              color = accent,
              style = MaterialTheme.typography.bodyMediumEmphasized,
            )
          }
          Text(
            stringResource(R.string.gallery_collector, card.collectorLabel()),
            style = MaterialTheme.typography.bodyMedium,
          )
        }
      }
    }
    if (fullscreen) GalleryExitFullscreen(onBack)
  }
}

@Composable
private fun rememberGalleryPreview(
  card: GalleryCard,
  gallery: StudentGallery,
  thumbnail: ByteArray?,
  isOnline: Boolean,
): ImageRequest? {
  // The grid only loads visible tiles. Prepare nearby previews within their pager pages,
  // so settling on a page does not cancel its in-flight thumbnail or grow the grid cache.
  val id = card.cardId
  var nearby by remember(gallery, id) { mutableStateOf(thumbnail) }
  if (nearby == null && thumbnail == null && card.thumbnailReady) {
    LaunchedEffect(gallery, id, isOnline) {
      nearby =
        try {
          gallery.loadThumbnails(listOf(id))[id]
        } catch (_: GalleryReadException) {
          null
        }
    }
  }
  return rememberGalleryThumbnail(nearby ?: thumbnail)
}

@Composable
private fun GalleryOriginal(
  gallery: StudentGallery,
  cardId: String,
  isOnline: Boolean,
  fullscreen: Boolean,
  hasPreview: Boolean,
) {
  var bytes by remember(cardId) { mutableStateOf<ByteArray?>(null) }
  var failed by remember(cardId) { mutableStateOf(false) }
  var notFound by remember(cardId) { mutableStateOf(false) }
  var attempt by remember(cardId) { mutableIntStateOf(0) }
  LaunchedEffect(cardId, isOnline, attempt) {
    if (bytes != null) return@LaunchedEffect
    failed = false
    notFound = false
    try {
      bytes = gallery.loadOriginal(cardId)
    } catch (problem: GalleryReadException) {
      failed = true
      notFound = problem.failure == GalleryReadFailure.NOT_FOUND
    }
  }
  if (!failed) {
    GalleryOriginalImage(bytes, onError = { failed = true }, fullscreen = fullscreen)
  } else {
    val message =
      when {
        !isOnline && hasPreview -> R.string.gallery_thumbnail_offline
        !isOnline -> R.string.gallery_image_offline
        notFound -> R.string.gallery_original_missing
        else -> R.string.gallery_original_failed
      }
    Box(
      Modifier.fillMaxSize().padding(12.dp),
      contentAlignment = if (hasPreview) Alignment.BottomCenter else Alignment.Center,
    ) {
      Surface(shape = MaterialTheme.shapes.medium, color = MaterialTheme.colorScheme.surface) {
        Box(Modifier.padding(horizontal = 12.dp, vertical = 6.dp)) {
          GalleryStatus(
            message,
            onRetry =
              if (isOnline && !notFound)
                ({
                  bytes = null
                  attempt++
                })
              else null,
          )
        }
      }
    }
  }
}

@Composable
internal fun rememberGalleryThumbnail(bytes: ByteArray?): ImageRequest? {
  val context = LocalContext.current
  return remember(context, bytes) {
    bytes?.let {
      ImageRequest.Builder(context)
        .data(it)
        .size(768)
        .memoryCachePolicy(CachePolicy.DISABLED)
        .diskCachePolicy(CachePolicy.DISABLED)
        .build()
    }
  }
}

@Composable
private fun GalleryStatus(@StringRes message: Int, onRetry: (() -> Unit)?) {
  Column(
    horizontalAlignment = Alignment.CenterHorizontally,
    verticalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Text(
      stringResource(message),
      style = MaterialTheme.typography.bodyMedium,
      modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
    )
    if (onRetry != null)
      TextButton(onClick = onRetry, modifier = Modifier.testTag("gallery-retry")) {
        Text(stringResource(R.string.session_retry))
      }
  }
}
