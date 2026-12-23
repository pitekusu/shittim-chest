package dev.pitekusu.shittim.records

import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class GalleryFiltersTest {
  private val first = card("first", "initial", "ABC（冬）", "ア学園", 1)
  private val recent = card("recent", "latest", "あかね", "イ学園", 1)
  private val legacy = card("legacy", "retired", "旧名簿", "ウ学園", null)
  private val hidden = StudentCollectionEntry("hidden", null, null, 0, emptyList(), null)
  private val unacquired = StudentCollectionEntry("other", "いろは", "イ学園", 4, emptyList(), null)
  private val initial = entry(first, acquisitionOrder = 0)
  private val latest = entry(recent, acquisitionOrder = 2)
  private val collection =
    StudentCollection(
      GalleryRosterResponse(
        1,
        listOf(latest, hidden, unacquired, initial).map {
          GalleryRosterEntry(it.studentId, it.studentName, it.schoolName, it.rarity)
        },
      ),
      listOf(recent, legacy, first),
    )

  @Test
  fun normalizesNameSearchAndCombinesFiltersWithoutRevealingLockedEntries() {
    val filters =
      GalleryFilters(query = "　（冬）　ＡＢＣ ", rarity = 1, school = "ア学園", acquiredOnly = true)
    assertEquals(listOf(initial), filters.entries(collection))
    assertEquals(listOf(first), filters.entries(collection).single().cards)
    assertEquals(
      emptyList<StudentCollectionEntry>(),
      filters.copy(school = "イ学園").entries(collection),
    )
    assertEquals(listOf(hidden), GalleryFilters(rarity = 0).entries(collection))
    assertEquals(
      emptyList<StudentCollectionEntry>(),
      GalleryFilters(query = "隠し", rarity = 0).entries(collection),
    )
  }

  @Test
  fun stableRarityAndAcquisitionOrdersOnlyIncludeCurrentRosterEntries() {
    assertEquals(listOf(latest, initial, unacquired, hidden), GalleryFilters().entries(collection))
    assertEquals(
      listOf(unacquired, latest, initial, hidden),
      GalleryFilters(sort = GallerySort.Rare).entries(collection),
    )
    assertEquals(
      listOf(initial, latest, hidden, unacquired),
      GalleryFilters(sort = GallerySort.Oldest).entries(collection),
    )
    assertEquals(
      listOf(latest, initial, hidden, unacquired),
      GalleryFilters(sort = GallerySort.Newest).entries(collection),
    )
    assertEquals(listOf("ア学園", "イ学園"), gallerySchoolOptions(collection))
    assertTrue(GalleryFilters(query = legacy.studentName).entries(collection).isEmpty())
  }

  @Test
  fun performerFiltersCoversCopiesAndAcquisitionOrder() {
    val firstPlana = first.copy(cardId = "first-plana", performer = GalleryPerformer.Plana)
    val newerPlana = firstPlana.copy(cardId = "newer-plana")
    val recentPlana = recent.copy(performer = GalleryPerformer.Plana)
    val legacyAbe = legacy.copy(performer = GalleryPerformer.Abe)
    val mixed =
      StudentCollection(
        GalleryRosterResponse(
          1,
          listOf(
            GalleryRosterEntry(first.studentId, first.studentName, first.schoolName, 1),
            GalleryRosterEntry(recent.studentId, recent.studentName, recent.schoolName, 1),
            GalleryRosterEntry(hidden.studentId, null, null, 0),
          ),
        ),
        listOf(newerPlana, firstPlana, recentPlana, first, legacyAbe),
      )
    val filters = GalleryFilters(performer = GalleryPerformer.Plana, sort = GallerySort.Oldest)
    val entries = filters.entries(mixed)
    assertEquals(listOf(recent.studentId, first.studentId), entries.map { it.studentId })
    assertEquals(listOf(firstPlana, newerPlana), entries.last().cards)
    assertEquals(
      listOf(firstPlana, newerPlana),
      filters.copy(school = first.schoolName).entries(mixed).single().cards,
    )
    assertTrue(filters.copy(performer = GalleryPerformer.Abe).entries(mixed).isEmpty())
    assertEquals(listOf(newerPlana, firstPlana, recentPlana, first, legacyAbe), mixed.cards)
  }

  @Test
  fun clearingConditionsPreservesTheSelectedSort() {
    val filters = GalleryFilters(sort = GallerySort.Oldest, performer = GalleryPerformer.Plana)
    assertTrue(filters.hasFilters)
    val cleared = filters.clearFilters()
    assertFalse(cleared.hasFilters)
    assertEquals(GallerySort.Oldest, cleared.sort)
  }

  private fun card(cardId: String, studentId: String, name: String, school: String, rarity: Int?) =
    GalleryCard(
      cardId,
      studentId,
      name,
      school,
      rarity,
      Instant.EPOCH,
      GalleryPerformer.Arona,
      null,
      false,
      true,
    )

  private fun entry(card: GalleryCard, acquisitionOrder: Int) =
    StudentCollectionEntry(
      card.studentId,
      card.studentName,
      card.schoolName,
      requireNotNull(card.rarity),
      listOf(card),
      acquisitionOrder,
    )
}
