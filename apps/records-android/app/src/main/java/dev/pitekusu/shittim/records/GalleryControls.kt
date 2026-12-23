package dev.pitekusu.shittim.records

import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ProvideTextStyle
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import dev.pitekusu.shittim.records.ui.ShittimParticipantAvatar

@Composable
internal fun GalleryHeading(collection: StudentCollection?, onBack: () -> Unit) {
  val dark = MaterialTheme.colorScheme.surface.luminance() < .5f
  val sky = if (dark) Color(0xFF17344E) else Color(0xFFECFAFF)
  val horizon = if (dark) Color(0xFF544E99) else Color(0xFF70C9F7)
  val acquired = remember(collection) { collection?.entries?.count { it.cards.isNotEmpty() } ?: 0 }
  val total = collection?.entries?.size ?: 0
  BoxWithConstraints(
    Modifier.fillMaxWidth().background(Brush.horizontalGradient(listOf(sky, horizon))),
  ) {
    val stacked = maxWidth < 312.dp * LocalDensity.current.fontScale
    Image(
      painterResource(R.drawable.gallery_prism),
      null,
      Modifier.matchParentSize(),
      contentScale = ContentScale.Crop,
      alpha = if (dark) .55f else 1f,
    )
    Column {
      Row(
        Modifier.fillMaxWidth().heightIn(min = if (stacked) 56.dp else 76.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        IconButton(onClick = onBack, modifier = Modifier.testTag("student-collection-back")) {
          Icon(painterResource(R.drawable.ic_arrow_back), stringResource(R.string.momotalk_back))
        }
        Text(
          stringResource(R.string.menu_student_collection),
          Modifier.semantics { heading() },
          style = MaterialTheme.typography.titleLargeEmphasized,
          fontWeight = FontWeight.Bold,
        )
        Canvas(Modifier.padding(start = 10.dp).size(21.dp, 14.dp)) {
          listOf(Color(0xFF00ACD7), Color(0xFFEE88AB), Color(0xFF9D8ADF)).forEachIndexed {
            index,
            color ->
            val x = index * 6.dp.toPx() + 2.dp.toPx()
            drawLine(
              color,
              Offset(x, size.height),
              Offset(x + 4.dp.toPx(), 0f),
              strokeWidth = 3.dp.toPx(),
            )
          }
        }
        if (!stacked && total > 0) {
          Box(Modifier.weight(1f), contentAlignment = Alignment.CenterEnd) {
            CollectionMeter(acquired, total)
          }
        }
      }
      if (stacked && total > 0) {
        Text(
          stringResource(R.string.gallery_collection_count, acquired, total),
          Modifier.fillMaxWidth()
            .background(Color(0xFF133757))
            .padding(horizontal = 16.dp, vertical = 6.dp),
          color = Color.White,
          style = MaterialTheme.typography.labelLarge,
        )
      }
    }
  }
}

@Composable
private fun CollectionMeter(acquired: Int, total: Int) {
  val label = stringResource(R.string.gallery_collection_count, acquired, total)
  Column(
    Modifier.heightIn(min = 76.dp)
      .clearAndSetSemantics { contentDescription = label }
      .drawBehind {
        drawPath(
          Path().apply {
            moveTo(26.dp.toPx(), 0f)
            lineTo(size.width, 0f)
            lineTo(size.width, size.height)
            lineTo(0f, size.height)
            close()
          },
          Color(0xFF133757),
        )
      }
      .padding(start = 40.dp, end = 18.dp, top = 9.dp, bottom = 10.dp),
    horizontalAlignment = Alignment.End,
    verticalArrangement = Arrangement.Center,
  ) {
    Text(
      stringResource(R.string.gallery_progress),
      color = Color.White,
      style = MaterialTheme.typography.labelMedium,
    )
    Text(
      stringResource(R.string.gallery_progress_value, acquired, total),
      color = Color.White,
      style = MaterialTheme.typography.titleMediumEmphasized,
    )
    Box(Modifier.padding(top = 6.dp).width(88.dp).height(3.dp).background(Color(0xFF496985))) {
      Box(
        Modifier.fillMaxWidth(acquired.toFloat() / total)
          .height(3.dp)
          .background(Color(0xFF68E8FF)),
      )
    }
  }
}

@Composable
internal fun GalleryFilterControls(
  filters: GalleryFilters,
  search: TextFieldState,
  schools: List<String>,
  listView: Boolean,
  onChange: (GalleryFilters) -> Unit,
  onViewChange: (Boolean) -> Unit,
  canRefresh: Boolean,
  onRefresh: () -> Unit,
) {
  val focus = LocalFocusManager.current
  val all = stringResource(R.string.record_filter_all)
  val colors = MaterialTheme.colorScheme
  BoxWithConstraints(Modifier.fillMaxWidth()) {
    val scale = LocalDensity.current.fontScale
    val narrow = maxWidth < 300.dp * scale
    val wide = maxWidth >= 760.dp * scale
    var expanded by rememberSaveable { mutableStateOf(false) }
    val searchField: @Composable (Modifier) -> Unit = { modifier ->
      val name = stringResource(R.string.gallery_student_name)
      TextField(
        state = search,
        modifier = modifier.testTag("gallery-search").semantics { contentDescription = name },
        placeholder = { Text(stringResource(R.string.gallery_search)) },
        lineLimits = TextFieldLineLimits.SingleLine,
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        onKeyboardAction = { focus.clearFocus() },
        colors =
          TextFieldDefaults.colors(
            focusedContainerColor = Color.Transparent,
            unfocusedContainerColor = Color.Transparent,
            unfocusedIndicatorColor = colors.outlineVariant,
          ),
        leadingIcon = { Icon(painterResource(R.drawable.ic_search), null) },
        trailingIcon =
          if (search.text.isEmpty()) null
          else
            ({
              IconButton(onClick = { search.clearText() }) {
                Icon(
                  painterResource(R.drawable.ic_close),
                  stringResource(R.string.record_search_clear_text),
                )
              }
            }),
      )
    }
    val acquired: @Composable () -> Unit = {
      Row(
        Modifier.heightIn(min = 48.dp)
          .testTag("gallery-acquired-only")
          .toggleable(
            filters.acquiredOnly,
            role = Role.Checkbox,
            onValueChange = { onChange(filters.copy(acquiredOnly = it)) },
          ),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Checkbox(
          checked = filters.acquiredOnly,
          onCheckedChange = null,
          modifier = Modifier.padding(end = 8.dp),
        )
        Text(
          stringResource(R.string.gallery_acquired_only),
          style = MaterialTheme.typography.labelLarge,
        )
      }
    }
    val pickers: @Composable (Modifier) -> Unit = { modifier ->
      val contents: @Composable (Modifier) -> Unit = { field ->
        GalleryPicker(
          R.string.gallery_school,
          filters.school,
          listOf(null) + schools,
          current = filters.school ?: all,
          label = { Text(it ?: all) },
          onPick = { onChange(filters.copy(school = it)) },
          modifier = field,
          tag = "gallery-school-filter",
        )
        GalleryPicker(
          R.string.gallery_rarity,
          filters.rarity,
          listOf(null) + GALLERY_RARITIES,
          current = filters.rarity?.let { galleryRarityLabel(it) } ?: all,
          label = { if (it == null) Text(all) else GalleryRarity(it) },
          onPick = { onChange(filters.copy(rarity = it)) },
          modifier = field,
          tag = "gallery-rarity-filter",
        )
        GalleryPicker(
          R.string.gallery_performer_filter,
          filters.performer,
          listOf(null) + GalleryPerformer.entries,
          current = filters.performer?.let { stringResource(it.label) } ?: all,
          label = { choice ->
            if (choice == null) Text(all)
            else {
              val name = stringResource(choice.label)
              Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
              ) {
                ShittimParticipantAvatar(name, choice.slot, size = 24.dp)
                Text(name)
              }
            }
          },
          onPick = { onChange(filters.copy(performer = it)) },
          modifier = field,
          tag = "gallery-performer-filter",
        )
      }
      if (narrow) Column(modifier) { contents(Modifier.fillMaxWidth()) }
      else
        Row(modifier, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
          contents(Modifier.weight(1f))
        }
    }
    Column {
      Row(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(16.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        searchField(Modifier.weight(1f))
        if (wide) pickers(Modifier.weight(1.75f))
        if (!narrow) acquired()
      }
      if (!wide && !narrow) pickers(Modifier.fillMaxWidth())
      val sort: @Composable (Modifier) -> Unit = { modifier ->
        GalleryPicker(
          R.string.gallery_sort,
          filters.sort,
          GallerySort.entries,
          current = stringResource(filters.sort.label),
          label = { Text(stringResource(it.label)) },
          onPick = { onChange(filters.copy(sort = it)) },
          modifier = modifier,
          tag = "gallery-sort",
          showTitle = false,
        )
      }
      Row(
        Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.End,
      ) {
        if (narrow) {
          val action =
            stringResource(
              if (expanded) R.string.record_filter_close else R.string.record_filter_open,
            )
          val state =
            stringResource(
              if (expanded) R.string.gallery_filters_expanded
              else R.string.gallery_filters_collapsed,
            )
          Row(
            Modifier.weight(1f)
              .heightIn(min = 48.dp)
              .testTag("gallery-filter-toggle")
              .semantics { stateDescription = state }
              .clickable(role = Role.Button, onClickLabel = action) {
                focus.clearFocus()
                expanded = !expanded
              },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
          ) {
            Icon(
              painterResource(R.drawable.ic_filter),
              null,
              Modifier.size(20.dp),
              tint = colors.primary,
            )
            Text(
              stringResource(R.string.gallery_filters),
              style = MaterialTheme.typography.labelLarge,
            )
          }
        } else sort(Modifier.weight(1f))
        IconButton(
          onClick = onRefresh,
          enabled = canRefresh,
          modifier = Modifier.testTag("gallery-refresh"),
        ) {
          Icon(painterResource(R.drawable.ic_refresh), stringResource(R.string.gallery_refresh))
        }
        Row(Modifier.selectableGroup()) {
          GalleryViewButton(
            R.drawable.ic_gallery_grid,
            R.string.gallery_view_cards,
            "gallery-view-cards",
            !listView,
          ) {
            focus.clearFocus()
            onViewChange(false)
          }
          GalleryViewButton(
            R.drawable.ic_gallery_list,
            R.string.gallery_view_list,
            "gallery-view-list",
            listView,
          ) {
            focus.clearFocus()
            onViewChange(true)
          }
        }
      }
      if (narrow && expanded) {
        acquired()
        pickers(Modifier.fillMaxWidth())
        sort(Modifier.fillMaxWidth())
      }
    }
  }
}

@Composable
private fun GalleryViewButton(
  @DrawableRes icon: Int,
  @StringRes label: Int,
  tag: String,
  selected: Boolean,
  onClick: () -> Unit,
) {
  val colors = MaterialTheme.colorScheme
  Box(
    Modifier.size(48.dp)
      .testTag(tag)
      .selectable(selected, role = Role.RadioButton, onClick = onClick),
    contentAlignment = Alignment.Center,
  ) {
    if (selected)
      Box(
        Modifier.size(40.dp, 36.dp)
          .background(colors.primaryContainer, MaterialTheme.shapes.extraSmall),
      )
    Icon(
      painterResource(icon),
      stringResource(label),
      Modifier.size(22.dp),
      tint = if (selected) colors.primary else colors.onSurfaceVariant,
    )
  }
}

@get:StringRes
internal val GalleryPerformer.label: Int
  get() =
    when (this) {
      GalleryPerformer.Arona -> R.string.gallery_performer_a
      GalleryPerformer.Plana -> R.string.gallery_performer_b
      GalleryPerformer.Abe -> R.string.gallery_performer_c
    }

@get:StringRes
private val GallerySort.label: Int
  get() =
    when (this) {
      GallerySort.Common -> R.string.gallery_common
      GallerySort.Rare -> R.string.gallery_rare
      GallerySort.Newest -> R.string.gallery_first_newest
      GallerySort.Oldest -> R.string.gallery_first_oldest
    }

@Composable
private fun <T> GalleryPicker(
  @StringRes title: Int,
  value: T,
  choices: List<T>,
  current: String,
  label: @Composable (T) -> Unit,
  onPick: (T) -> Unit,
  modifier: Modifier,
  tag: String,
  showTitle: Boolean = true,
) {
  val focus = LocalFocusManager.current
  val name = stringResource(title)
  var expanded by remember { mutableStateOf(false) }
  val colors = MaterialTheme.colorScheme
  val active = showTitle && value != null
  Box(modifier) {
    Column(
      Modifier.fillMaxWidth()
        .testTag(tag)
        .semantics {
          contentDescription = name
          stateDescription = current
        }
        .clickable(role = Role.Button) {
          focus.clearFocus()
          expanded = true
        },
    ) {
      Row(
        Modifier.fillMaxWidth().heightIn(min = if (showTitle) 64.dp else 48.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Column(Modifier.weight(1f, fill = showTitle).padding(vertical = 4.dp, horizontal = 2.dp)) {
          if (showTitle)
            Text(name, style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
          ProvideTextStyle(
            MaterialTheme.typography.labelLargeEmphasized.copy(
              color = if (active) colors.primary else colors.onSurface,
            ),
          ) {
            label(value)
          }
        }
        Icon(
          painterResource(R.drawable.ic_expand_more),
          null,
          Modifier.size(20.dp),
          tint = colors.primary,
        )
      }
      if (showTitle)
        HorizontalDivider(color = if (active) colors.primary else colors.outlineVariant)
    }
    DropdownMenu(
      expanded = expanded,
      onDismissRequest = { expanded = false },
      modifier = Modifier.heightIn(max = 320.dp).testTag("$tag-menu"),
    ) {
      choices.forEach { choice ->
        DropdownMenuItem(
          text = { label(choice) },
          modifier = Modifier.semantics { selected = value == choice },
          onClick = {
            onPick(choice)
            expanded = false
          },
          trailingIcon =
            if (value == choice) ({ Icon(painterResource(R.drawable.ic_check), null) }) else null,
        )
      }
    }
  }
}
