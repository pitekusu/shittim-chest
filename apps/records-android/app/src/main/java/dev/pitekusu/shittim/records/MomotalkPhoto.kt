package dev.pitekusu.shittim.records

import android.graphics.BitmapFactory
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import coil3.compose.AsyncImage
import coil3.request.CachePolicy
import coil3.request.ImageRequest
import dev.pitekusu.shittim.records.ui.ShittimDarkColors
import kotlinx.coroutines.launch
import me.saket.telephoto.zoomable.ZoomableContentLocation
import me.saket.telephoto.zoomable.rememberZoomableState
import me.saket.telephoto.zoomable.zoomable

@Composable
internal fun MomotalkSelfieCard(
  image: MomotalkImage,
  detail: MomotalkRoomDetail,
  online: Boolean,
  loading: Boolean,
  onRetry: () -> Unit,
  autoPlay: Boolean,
  loadAnimation: suspend (String) -> ByteArray?,
) {
  var open by
    remember(detail.week.weekId, detail.room.roomId, image.participant, image.mood) {
      mutableStateOf(false)
    }
  val index = detail.images.indexOf(image)
  // Reserve the actual frame before Coil paints it, so jumping to the last caption lands
  // at the bottom for both older landscape photos and the current 2:3 posters.
  val aspect =
    remember(image.bytes) {
      image.bytes?.let { bytes ->
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth > 0 && bounds.outHeight > 0)
          bounds.outWidth.toFloat() / bounds.outHeight
        else null
      }
    }
  val people =
    image.subjects.ifEmpty { listOf(MomotalkImageSubject(image.participant, image.mood)) }
  val names =
    people
      .mapNotNull { subject ->
        detail.participants.firstOrNull { it.slot == subject.participant }?.displayName
      }
      .joinToString("・")
  Column(
    Modifier.widthIn(max = 516.dp).fillMaxWidth().padding(horizontal = 16.dp).padding(top = 26.dp),
    verticalArrangement = Arrangement.spacedBy(10.dp),
  ) {
    Row(
      Modifier.fillMaxWidth(),
      horizontalArrangement = Arrangement.spacedBy(12.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      HorizontalDivider(Modifier.weight(1f), color = MaterialTheme.colorScheme.outlineVariant)
      Text(
        stringResource(R.string.momotalk_selfies_title),
        Modifier.semantics { heading() },
        style = MaterialTheme.typography.titleMedium,
        fontWeight = FontWeight.Bold,
      )
      HorizontalDivider(Modifier.weight(1f), color = MaterialTheme.colorScheme.outlineVariant)
    }
    val openDescription = stringResource(R.string.momotalk_selfie_open, index + 1)
    Surface(
      onClick = { open = true },
      enabled = image.state == "ready",
      shape = MaterialTheme.shapes.small,
      color = momotalkColors().bubble,
      modifier =
        Modifier.align(Alignment.CenterHorizontally)
          .widthIn(max = if (aspect == null) 516.dp else (444.dp * aspect).coerceAtLeast(160.dp))
          .fillMaxWidth()
          .testTag("momotalk-selfie-$index")
          .semantics { contentDescription = openDescription },
    ) {
      Box(
        Modifier.fillMaxWidth()
          .then(
            if (aspect == null) Modifier.heightIn(min = 144.dp)
            else Modifier.heightIn(min = 48.dp, max = 444.dp).aspectRatio(aspect),
          ),
        contentAlignment = Alignment.Center,
      ) {
        MomotalkSelfieContent(image, names, online, loading, onRetry, zoomable = false)
        if (image.bytes != null)
          Icon(
            painterResource(R.drawable.ic_gallery_fullscreen),
            null,
            Modifier.align(Alignment.BottomEnd)
              .padding(10.dp)
              .background(Color(0xC018334C), CircleShape)
              .padding(6.dp)
              .size(20.dp),
            tint = Color.White,
          )
      }
    }
    FlowRow(
      horizontalArrangement = Arrangement.spacedBy(16.dp),
      verticalArrangement = Arrangement.spacedBy(5.dp),
    ) {
      people.forEach { subject ->
        val name =
          detail.participants.firstOrNull { it.slot == subject.participant }?.displayName ?: ""
        val mood =
          stringResource(
            when (subject.mood) {
              "happy" -> R.string.momotalk_mood_happy
              "neutral" -> R.string.momotalk_mood_neutral
              else -> R.string.momotalk_mood_unhappy
            },
          )
        Row(horizontalArrangement = Arrangement.spacedBy(5.dp)) {
          Text(
            name,
            Modifier.alignByBaseline(),
            style = MaterialTheme.typography.labelLarge,
            fontWeight = FontWeight.Bold,
            color = momotalkColors().speaker(subject.participant),
          )
          Text(
            mood,
            Modifier.alignByBaseline(),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurface,
          )
        }
      }
    }
  }
  if (open)
    MomotalkSelfieViewer(
      detail,
      index,
      online,
      loading,
      onClose = { open = false },
      onRetry = onRetry,
      autoPlay = autoPlay,
      loadAnimation = loadAnimation,
    )
}

@Composable
private fun MomotalkSelfieViewer(
  detail: MomotalkRoomDetail,
  initial: Int,
  online: Boolean,
  loading: Boolean,
  onClose: () -> Unit,
  onRetry: () -> Unit,
  autoPlay: Boolean,
  loadAnimation: suspend (String) -> ByteArray?,
) {
  val images = detail.images
  if (images.isEmpty()) return
  val pager =
    rememberPagerState(initialPage = initial.coerceIn(images.indices), pageCount = { images.size })
  val selected = pager.currentPage.coerceIn(images.indices)
  val scope = rememberCoroutineScope()
  Dialog(
    onDismissRequest = onClose,
    properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
  ) {
    MaterialTheme(colorScheme = ShittimDarkColors) {
      Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(Modifier.fillMaxSize().safeDrawingPadding()) {
          Row(
            Modifier.fillMaxWidth()
              .background(momotalkColors().bar)
              .padding(start = 16.dp, end = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Text(
              if (images.size == 1) stringResource(R.string.momotalk_selfies_title)
              else stringResource(R.string.momotalk_selfie_position, selected + 1, images.size),
              Modifier.weight(1f),
              style = MaterialTheme.typography.titleMediumEmphasized,
              color = Color.White,
            )
            IconButton(onClick = onClose, modifier = Modifier.testTag("momotalk-selfie-close")) {
              Icon(
                painterResource(R.drawable.ic_close),
                stringResource(R.string.momotalk_selfie_close),
                tint = Color.White,
              )
            }
          }
          HorizontalPager(
            pager,
            Modifier.weight(1f).fillMaxWidth().testTag("momotalk-selfie-viewer"),
            key = { "${images[it].participant}-${images[it].mood}" },
          ) { page ->
            val image = images[page]
            val people =
              image.subjects.ifEmpty { listOf(MomotalkImageSubject(image.participant, image.mood)) }
            val names =
              people
                .mapNotNull { subject ->
                  detail.participants.firstOrNull { it.slot == subject.participant }?.displayName
                }
                .joinToString("・")
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
              if (image.animated == true && image.state == "ready") {
                MomotalkAnimatedSelfie(
                  image.key,
                  names,
                  online && page == selected,
                  autoPlay,
                  loadAnimation,
                ) {
                  MomotalkSelfieContent(image, names, online, loading, onRetry, zoomable = true)
                }
              } else {
                MomotalkSelfieContent(image, names, online, loading, onRetry, zoomable = true)
              }
            }
          }
          if (images.size > 1)
            FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
              TextButton(
                onClick = { scope.launch { pager.animateScrollToPage(selected - 1) } },
                enabled = selected > 0,
                modifier = Modifier.testTag("momotalk-selfie-previous"),
              ) {
                Text(stringResource(R.string.momotalk_selfie_previous))
              }
              TextButton(
                onClick = { scope.launch { pager.animateScrollToPage(selected + 1) } },
                enabled = selected < images.lastIndex,
                modifier = Modifier.testTag("momotalk-selfie-next"),
              ) {
                Text(stringResource(R.string.momotalk_selfie_next))
              }
            }
        }
      }
    }
  }
}

@Composable
private fun MomotalkSelfieContent(
  image: MomotalkImage,
  names: String,
  online: Boolean,
  loading: Boolean,
  onRetry: () -> Unit,
  zoomable: Boolean,
) {
  val bytes = image.bytes
  var failed by remember(bytes) { mutableStateOf(false) }
  var attempt by remember(bytes) { mutableIntStateOf(0) }
  if (bytes != null && !failed) {
    val context = LocalContext.current
    val request =
      remember(bytes, zoomable, attempt) {
        ImageRequest.Builder(context)
          .data(bytes)
          .size(if (zoomable) 4096 else 640)
          .memoryCachePolicy(CachePolicy.DISABLED)
          .diskCachePolicy(CachePolicy.DISABLED)
          .build()
      }
    val description = stringResource(R.string.momotalk_selfie_description, names)
    if (zoomable) {
      var contentSize by remember(bytes) { mutableStateOf(Size(1f, 1f)) }
      val zoom =
        rememberZoomableState().apply {
          setContentLocation(ZoomableContentLocation.scaledInsideAndCenterAligned(contentSize))
        }
      AsyncImage(
        request,
        contentDescription = description,
        modifier = Modifier.fillMaxSize().zoomable(zoom),
        contentScale = ContentScale.Inside,
        onSuccess = { success ->
          contentSize =
            Size(success.result.image.width.toFloat(), success.result.image.height.toFloat())
        },
        onError = { failed = true },
      )
    } else {
      AsyncImage(
        request,
        contentDescription = description,
        modifier = Modifier.fillMaxWidth().heightIn(max = 444.dp),
        contentScale = ContentScale.Fit,
        onError = { failed = true },
      )
    }
  } else if (loading && image.state == "ready") {
    CircularProgressIndicator(Modifier.size(32.dp))
  } else {
    Column(
      Modifier.padding(16.dp),
      horizontalAlignment = Alignment.CenterHorizontally,
      verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      Icon(
        painterResource(R.drawable.ic_image),
        contentDescription = null,
        Modifier.size(32.dp),
        tint = MaterialTheme.colorScheme.onSurfaceVariant,
      )
      Text(
        stringResource(
          when {
            image.state == "pending" -> R.string.momotalk_selfie_pending
            image.state == "failed" -> R.string.momotalk_selfie_failed
            !online -> R.string.momotalk_selfie_offline
            else -> R.string.momotalk_selfie_unavailable
          },
        ),
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
      if (online && image.state == "ready")
        TextButton(
          onClick = {
            if (failed) {
              failed = false
              attempt++
            } else onRetry()
          },
        ) {
          Text(stringResource(R.string.momotalk_selfie_retry))
        }
    }
  }
}
