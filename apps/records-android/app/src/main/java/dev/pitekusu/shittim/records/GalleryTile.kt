package dev.pitekusu.shittim.records

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import dev.pitekusu.shittim.records.ui.ShittimParticipantAvatar
import dev.pitekusu.shittim.records.ui.shittimParticipantColor

@Composable
internal fun GalleryTileContent(
  tile: GalleryTile,
  bytes: ByteArray?,
  listView: Boolean,
  onClick: () -> Unit,
) {
  val tag = if (tile.count == null) "gallery-card" else "gallery-entry"
  val action =
    if (tile.cover == null) Modifier.semantics(mergeDescendants = true) {}
    else Modifier.clickable(role = Role.Button, onClick = onClick)
  val modifier = Modifier.fillMaxWidth().testTag("$tag-${tile.id}").then(action)
  if (listView) {
    Column(modifier) {
      HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
      BoxWithConstraints(Modifier.fillMaxWidth().padding(vertical = 12.dp)) {
        if (maxWidth < 255.dp * LocalDensity.current.fontScale) {
          Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            GalleryThumbnail(tile, bytes, Modifier.fillMaxWidth())
            TileDescription(tile, showCollector = true)
          }
        } else {
          Row(
            horizontalArrangement = Arrangement.spacedBy(14.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            GalleryThumbnail(tile, bytes, Modifier.weight(.39f))
            TileDescription(tile, showCollector = true, Modifier.weight(.61f))
          }
        }
      }
    }
  } else {
    val colors = MaterialTheme.colorScheme
    val edge =
      tile.cover?.performer?.let { shittimParticipantColor(stringResource(it.label), it.slot) }
    Column(modifier.background(colors.surfaceContainer)) {
      GalleryThumbnail(tile, bytes, Modifier.fillMaxWidth())
      TileDescription(
        tile,
        showCollector = false,
        Modifier.drawBehind {
            if (edge != null) drawRect(edge, size = size.copy(width = 3.dp.toPx()))
          }
          .padding(horizontal = 10.dp, vertical = 9.dp),
      )
    }
  }
}

@Composable
private fun GalleryThumbnail(tile: GalleryTile, bytes: ByteArray?, modifier: Modifier) {
  val colors = MaterialTheme.colorScheme
  val frame = modifier.aspectRatio(768f / 355f)
  if (tile.cover != null) {
    val image = rememberGalleryThumbnail(bytes)
    Box(frame.background(colors.surfaceContainerHigh), contentAlignment = Alignment.Center) {
      Icon(
        painterResource(R.drawable.ic_image),
        null,
        Modifier.size(24.dp),
        tint = colors.onSurfaceVariant,
      )
      if (image != null)
        AsyncImage(image, null, Modifier.matchParentSize(), contentScale = ContentScale.Fit)
    }
  } else {
    val secret = tile.name == null
    val ink = if (secret) colors.tertiary else colors.onSurfaceVariant
    Box(
      frame
        .clipToBounds()
        .background(if (secret) colors.tertiaryContainer else colors.surfaceContainerHigh)
        .drawBehind {
          val step = 12.dp.toPx()
          var x = -size.height
          while (x < size.width) {
            drawLine(
              ink.copy(alpha = .07f),
              Offset(x, size.height),
              Offset(x + size.height, 0f),
              strokeWidth = 1.dp.toPx(),
            )
            x += step
          }
        },
      contentAlignment = Alignment.Center,
    ) {
      Box(
        Modifier.size(26.dp * LocalDensity.current.fontScale.coerceIn(1f, 2f)).drawBehind {
          rotate(45f) { drawRect(ink.copy(alpha = .4f), style = Stroke(1.dp.toPx())) }
        },
        contentAlignment = Alignment.Center,
      ) {
        Text(
          "?",
          Modifier.clearAndSetSemantics {},
          style = MaterialTheme.typography.titleMediumEmphasized,
          color = ink,
        )
      }
    }
  }
}

@Composable
private fun TileDescription(
  tile: GalleryTile,
  showCollector: Boolean,
  modifier: Modifier = Modifier,
) {
  val colors = MaterialTheme.colorScheme
  val type = MaterialTheme.typography
  val cover = tile.cover
  Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(3.dp)) {
    Text(tile.name ?: stringResource(R.string.gallery_secret), style = type.titleMediumEmphasized)
    tile.school?.let { Text(it, style = type.bodySmall, color = colors.onSurfaceVariant) }
    FlowRow(
      Modifier.fillMaxWidth(),
      horizontalArrangement = Arrangement.spacedBy(10.dp),
      itemVerticalAlignment = Alignment.CenterVertically,
    ) {
      GalleryRarity(tile.rarity)
      val count =
        when {
          cover == null -> stringResource(R.string.gallery_not_acquired)
          tile.first -> stringResource(R.string.gallery_first_card)
          tile.count != null -> stringResource(R.string.gallery_copy_count, tile.count)
          else -> null
        }
      if (count != null)
        Text(
          count,
          style = type.labelMedium,
          color = if (cover == null) colors.onSurfaceVariant else colors.primary,
        )
    }
    if (cover != null) {
      val name = stringResource(cover.performer.label)
      FlowRow(
        Modifier.fillMaxWidth().padding(top = 3.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        itemVerticalAlignment = Alignment.CenterVertically,
      ) {
        Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
          ShittimParticipantAvatar(name, cover.performer.slot, size = 20.dp)
          Text(
            name,
            style = type.labelMedium,
            color = shittimParticipantColor(name, cover.performer.slot),
          )
        }
        Text(
          galleryDate.format(cover.postedAt),
          style = type.bodySmall,
          color = colors.onSurfaceVariant,
        )
      }
      if (showCollector)
        Text(
          stringResource(R.string.gallery_collector, cover.collectorLabel()),
          style = type.bodySmall,
          color = colors.onSurfaceVariant,
        )
    }
  }
}

@Composable
internal fun GalleryCard.collectorLabel(): String =
  collectorName ?: stringResource(if (isMine) R.string.gallery_mine else R.string.gallery_unknown)
