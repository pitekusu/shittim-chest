import { noop, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  defaultRangeExtractor,
  useWindowVirtualizer,
  type VirtualItem,
} from "@tanstack/react-virtual";
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { Link } from "react-router-dom";

import {
  galleryThumbnailBatchSize,
  type GalleryCard,
  type GalleryImageTicket,
} from "../api/gallery";
import { RecordsApiError } from "../api/http";
import { useAuthenticationRecovery } from "../hooks/useAuthenticationRecovery";
import {
  galleryCardName,
  galleryCollectionName,
  galleryCollectionSchool,
  galleryDetailQuery,
  galleryImageUrl,
  galleryOriginalQuery,
  galleryPerformers,
  galleryRarityAriaLabel,
  galleryThumbnailsQuery,
  isGalleryAnimation,
  prefersReducedMotion,
  useGalleryReducedMotion,
  type GalleryCollectionEntry,
} from "../lib/gallery";
import common from "../styles/common.module.css";
import styles from "../styles/gallery.module.css";
import { GalleryCollector, GalleryRarity, GallerySchool } from "./GalleryMetadata";

const galleryDate = new Intl.DateTimeFormat("ja-JP", {
  dateStyle: "medium",
  timeZone: "Asia/Tokyo",
});

export function galleryDateText(postedAt: string) {
  return galleryDate.format(new Date(postedAt));
}

interface Thumbnail {
  readonly ticket: GalleryImageTicket;
  readonly refresh: () => Promise<unknown>;
}

const pendingThumbnail = <span className={styles.pendingImage} />;

function GalleryThumbnail({ ticket, refresh }: Thumbnail) {
  const retries = useRef(false);
  const [loadedUrl, setLoadedUrl] = useState<string>();
  const [failedUrl, setFailedUrl] = useState<string>();
  const url = loadedUrl ?? galleryImageUrl(ticket);
  if (!url) return pendingThumbnail;
  return failedUrl === url ? (
    <span className={styles.imagePlaceholder}>サムネイルを表示できません</span>
  ) : (
    <>
      {!loadedUrl && pendingThumbnail}
      <img
        alt=""
        decoding="async"
        loading="lazy"
        referrerPolicy="no-referrer"
        src={url}
        onLoad={() => setLoadedUrl(url)}
        onError={() => {
          setFailedUrl(url);
          setLoadedUrl(undefined);
          if (retries.current) return;
          retries.current = true;
          void refresh();
        }}
      />
    </>
  );
}

function prefersReducedData() {
  const { connection } = navigator as Navigator & { connection?: { saveData?: boolean } };
  return connection?.saveData || window.matchMedia("(prefers-reduced-data: reduce)").matches;
}

function GalleryHoverPreview({
  cardId,
  scope,
}: {
  readonly cardId: string;
  readonly scope: number;
}) {
  const original = useQuery({
    ...galleryOriginalQuery(scope, cardId),
    retry: false,
    refetchOnReconnect: false,
  });
  const [loadedUrl, setLoadedUrl] = useState<string>();
  const [failedUrl, setFailedUrl] = useState<string>();
  const url = galleryImageUrl(original.data);
  if (!url || failedUrl === url || !isGalleryAnimation(url)) return null;
  return (
    <img
      alt=""
      className={styles.hoverPreview}
      data-loaded={loadedUrl === url ? "" : undefined}
      decoding="async"
      referrerPolicy="no-referrer"
      src={url}
      onLoad={() => setLoadedUrl(url)}
      onError={() => setFailedUrl(url)}
    />
  );
}

type GalleryGridEntry = GalleryCard | GalleryCollectionEntry;
const hiddenStudentName = "？？？？？";

function entryId(entry: GalleryGridEntry) {
  return "cards" in entry ? entry.studentId : entry.cardId;
}

function entryCard(entry: GalleryGridEntry) {
  return "cards" in entry ? entry.cards[0] : entry;
}

export interface GalleryGridReturn {
  readonly id: string;
  readonly scrollY: number;
  readonly layout: { readonly width: number; readonly top: number; readonly columns: number };
  readonly measurements: VirtualItem[];
}

const GalleryGridCard = memo(function GalleryGridCard({
  entry,
  index,
  schoolLogos,
  ticket,
  refresh,
  thumbnailSettled,
  scope,
  search,
  first,
  previewEnabled,
  onOpen,
  onOpenGroup,
  onFocus,
  onBlur,
  onTab,
}: {
  readonly entry: GalleryGridEntry;
  readonly index: number;
  readonly schoolLogos: Readonly<Record<string, string>>;
  readonly ticket: GalleryImageTicket | undefined;
  readonly refresh: Thumbnail["refresh"] | undefined;
  readonly thumbnailSettled: boolean;
  readonly scope: number;
  readonly search: string;
  readonly first: boolean;
  readonly previewEnabled: boolean;
  readonly onOpen: (event: MouseEvent<HTMLAnchorElement>) => void;
  readonly onOpenGroup: (event: MouseEvent<HTMLAnchorElement>, id: string) => void;
  readonly onFocus: (id: string) => void;
  readonly onBlur: () => void;
  readonly onTab: (event: KeyboardEvent<HTMLAnchorElement>, index: number) => void;
}) {
  const queryClient = useQueryClient();
  const hoverTimer = useRef<number | undefined>(undefined);
  const [previewCard, setPreviewCard] = useState<string>();
  const collection = "cards" in entry ? entry : undefined;
  const card = entryCard(entry);
  const name =
    "cards" in entry ? (galleryCollectionName(entry) ?? hiddenStudentName) : galleryCardName(entry);
  const variant = Math.max(name.lastIndexOf("（"), name.lastIndexOf("("));
  const school = collection ? galleryCollectionSchool(collection) : card?.schoolName;
  const rarity = entry.rarity;
  const copies = collection?.cards.length ?? 0;
  const opensGroup = copies > 1;
  const descriptionId = useId();
  if (previewCard && (!previewEnabled || previewCard !== card?.cardId)) setPreviewCard(undefined);
  const stopHover = () => {
    window.clearTimeout(hoverTimer.current);
    setPreviewCard(undefined);
  };
  const prefetch = () => {
    if (card && !opensGroup) {
      void queryClient.query(galleryDetailQuery(scope, card.cardId)).catch(noop);
    }
  };
  useEffect(() => () => window.clearTimeout(hoverTimer.current), [card?.cardId, previewEnabled]);

  const contents = (
    <>
      <div className={styles.cardMedia} aria-hidden="true">
        {!card ? (
          <span className={styles.question}>？</span>
        ) : ticket && refresh ? (
          <GalleryThumbnail key={card.cardId} ticket={ticket} refresh={refresh} />
        ) : card.thumbnailReady && !thumbnailSettled ? (
          pendingThumbnail
        ) : (
          <span className={styles.imagePlaceholder}>
            {opensGroup ? "サムネイルを表示できません" : "拡大して画像を見る"}
          </span>
        )}
        {card && previewEnabled && previewCard === card.cardId && (
          <GalleryHoverPreview cardId={card.cardId} scope={scope} />
        )}
      </div>
      <div className={styles.cardBody} aria-hidden={!!card}>
        <div className={styles.cardTitle}>
          <strong title={name}>
            {variant > 0 ? (
              <>
                {name.slice(0, variant)}
                <span>{name.slice(variant)}</span>
              </>
            ) : (
              name
            )}
          </strong>
          <span className={styles.rarity}>
            <GalleryRarity rarity={rarity} />
          </span>
        </div>
        <div className={styles.school}>
          {school && (
            <GallerySchool
              id={`${descriptionId}-school`}
              schoolName={school}
              logo={schoolLogos[school]}
            />
          )}
          {opensGroup && (
            <span className={styles.copyCount}>
              <svg width="17" height="17" viewBox="0 0 20 20" aria-hidden="true">
                <path d="M6 2h12v12H6zM2 6v12h12" />
              </svg>
              {copies.toLocaleString("ja-JP")}枚
            </span>
          )}
          {first && <span className={styles.firstCard}>初回獲得</span>}
        </div>
        {card && (
          <div className={styles.cardFooter} id={descriptionId}>
            {collection && (
              <span className={styles.performer}>
                <span className={common.visuallyHidden}>着用者 </span>
                {galleryPerformers[card.performer]}
              </span>
            )}
            <span className={common.visuallyHidden}>獲得者 </span>
            <GalleryCollector card={card} />
            <time dateTime={card.postedAt}>{galleryDateText(card.postedAt)}</time>
          </div>
        )}
        {!card && <span className={styles.unacquired}>未入手</span>}
      </div>
    </>
  );

  if (!card)
    return (
      <div className={styles.card} data-rarity={rarity} data-unacquired="">
        {contents}
      </div>
    );

  const id = entryId(entry);
  const params = new URLSearchParams(search);
  if (opensGroup) params.set("student", id);
  return (
    <Link
      aria-describedby={school ? `${descriptionId}-school ${descriptionId}` : descriptionId}
      aria-haspopup={opensGroup ? undefined : "dialog"}
      className={styles.card}
      data-rarity={rarity ?? "unrecorded"}
      data-performer={card.performer}
      to={{
        pathname: opensGroup ? "/gallery" : `/gallery/${card.cardId}`,
        search: params.toString(),
      }}
      state={opensGroup ? { galleryGroupOpened: true } : { galleryOpened: true }}
      onClick={(event) => {
        stopHover();
        if (opensGroup) onOpenGroup(event, id);
        else onOpen(event);
      }}
      data-gallery-card={id}
      onFocus={() => {
        onFocus(id);
        prefetch();
      }}
      onBlur={onBlur}
      onKeyDown={(event) => onTab(event, index)}
      onPointerEnter={(event) => {
        if (
          event.pointerType !== "mouse" ||
          !window.matchMedia("(hover: hover) and (pointer: fine)").matches ||
          prefersReducedData()
        ) {
          return;
        }
        stopHover();
        hoverTimer.current = window.setTimeout(() => {
          prefetch();
          if (previewEnabled && !prefersReducedMotion() && !prefersReducedData()) {
            setPreviewCard(card.cardId);
          }
        }, 130);
      }}
      onPointerLeave={stopHover}
    >
      <span className={common.visuallyHidden}>
        {opensGroup
          ? `${name}、${galleryRarityAriaLabel(rarity)}、${copies}枚のカードを見る`
          : `${name}、${galleryRarityAriaLabel(rarity)}を拡大${first ? "、初回獲得" : ""}`}
      </span>
      {contents}
    </Link>
  );
});

function gridColumns(width: number, list: boolean, rem: number) {
  if (list) return width >= 1000 ? 2 : 1;
  // Preserve space for names and dates when the reader enlarges just the text.
  const available = width * Math.min(1, 16 / rem);
  if (available >= 1690) return 5;
  if (available >= 1220) return 4;
  if (available >= 870) return 3;
  if (available >= 550) return 2;
  return 1;
}

interface GalleryGridRow {
  readonly start: number;
  readonly end: number;
  readonly group?: GalleryCollectionEntry;
}

function galleryGridRows(
  count: number,
  columns: number,
  groups: readonly GalleryCollectionEntry[] | undefined,
) {
  const rows: GalleryGridRow[] = [];
  const blocks = groups?.map((group) => ({ count: group.cards.length, group })) ?? [
    { count, group: undefined },
  ];
  let start = 0;
  for (const block of blocks) {
    const end = start + block.count;
    for (let index = start; index < end; index += columns) {
      rows.push({
        start: index,
        end: Math.min(index + columns, end),
        ...(index === start && block.group ? { group: block.group } : {}),
      });
    }
    start = end;
  }
  return rows;
}

type GalleryGridContent =
  | { readonly entries: readonly GalleryGridEntry[]; readonly groups?: never }
  | { readonly entries?: never; readonly groups: readonly GalleryCollectionEntry[] };

export function GalleryGrid({
  list,
  entries: ungroupedEntries,
  groups,
  schoolLogos,
  scope,
  search,
  label,
  firstCardId,
  viewerOpen,
  restoreFocus,
  onRestoreFocus,
  onOpen,
  onOpenGroup,
}: GalleryGridContent & {
  readonly list: boolean;
  readonly schoolLogos: Readonly<Record<string, string>>;
  readonly scope: number;
  readonly search: string;
  readonly label: string;
  readonly firstCardId?: string;
  readonly viewerOpen: boolean;
  readonly restoreFocus?: GalleryGridReturn;
  readonly onRestoreFocus?: () => void;
  readonly onOpen: (event: MouseEvent<HTMLAnchorElement>) => void;
  readonly onOpenGroup?: (
    event: MouseEvent<HTMLAnchorElement>,
    position: GalleryGridReturn,
  ) => void;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const pendingReturn = useRef(restoreFocus);
  const pendingTab = useRef<{ index: number } | undefined>(undefined);
  const [layout, setLayout] = useState(restoreFocus?.layout ?? { width: 0, top: 0, columns: 1 });
  const [focusedCard, setFocusedCard] = useState(restoreFocus?.id);
  const reducedMotion = useGalleryReducedMotion();
  const columns = firstCardId || groups ? Math.min(layout.columns, 3) : layout.columns;
  const entries = useMemo(
    () => ungroupedEntries ?? groups?.flatMap((group) => group.cards) ?? [],
    [ungroupedEntries, groups],
  );
  const layoutRows = useMemo(
    () => galleryGridRows(entries.length, columns, groups),
    [entries.length, columns, groups],
  );
  const focusedIndex = entries.findIndex((entry) => entryId(entry) === focusedCard);
  const focusedRow = layoutRows.findIndex(
    ({ start, end }) => start <= focusedIndex && focusedIndex < end,
  );
  const collection = entries[0] !== undefined && "cards" in entries[0];
  const firstAcquiredRow = collection ? Math.floor(entries.findIndex(entryCard) / columns) : -1;
  const lastAcquiredRow = collection ? Math.floor(entries.findLastIndex(entryCard) / columns) : -1;
  useLayoutEffect(() => {
    const element = grid.current;
    if (!element) return;
    const measure = () => {
      const rect = element.getBoundingClientRect();
      const width = Math.round(rect.width);
      const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
      const next = {
        width,
        top: Math.round(rect.top + window.scrollY),
        columns: gridColumns(width, list, rem),
      };
      setLayout((previous) =>
        previous.width === next.width &&
        previous.top === next.top &&
        previous.columns === next.columns
          ? previous
          : next,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (element.parentElement) observer.observe(element.parentElement);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [list]);
  // oxlint-disable-next-line react/incompatible-library -- The virtualizer stays inside this un-memoized component.
  const virtual = useWindowVirtualizer({
    count: layoutRows.length,
    estimateSize: (index) =>
      (list
        ? Math.max(120, (layout.width / columns) * 0.14 + 32)
        : (layout.width / columns) * 0.462 + 124) +
      (layoutRows[index]?.group ? (index === 0 ? 36 : 52) : 0),
    // The student page starts at the top, even when its cover was far down the catalog.
    ...(firstCardId && { initialOffset: 0 }),
    ...(restoreFocus && {
      initialOffset: restoreFocus.scrollY,
      initialMeasurementsCache: restoreFocus.measurements,
    }),
    scrollMargin: layout.top,
    overscan: 2,
    rangeExtractor: (range) => {
      const rows = defaultRangeExtractor(range);
      // Keep a keyboard entry point when the visible range contains only locked slots.
      for (const row of [focusedRow, firstAcquiredRow, lastAcquiredRow]) {
        if (row >= 0 && !rows.includes(row)) rows.push(row);
      }
      return rows.sort((first, second) => first - second);
    },
  });
  const rows = virtual.getVirtualItems();
  useLayoutEffect(() => {
    const target = pendingReturn.current;
    if (!target) return;
    const link = grid.current?.querySelector<HTMLAnchorElement>(
      `[data-gallery-card="${target.id}"]`,
    );
    if (link) {
      pendingReturn.current = undefined;
      window.scrollTo(0, target.scrollY);
      link.focus({ preventScroll: true });
      onRestoreFocus?.();
    }
  });
  const handleOpenGroup = useCallback(
    (event: MouseEvent<HTMLAnchorElement>, id: string) => {
      onOpenGroup?.(event, {
        id,
        scrollY: window.scrollY,
        layout,
        measurements: virtual.takeSnapshot(),
      });
    },
    [layout, onOpenGroup, virtual],
  );
  const handleBlur = useCallback(() => {
    if (!pendingTab.current) return;
    pendingTab.current = undefined;
    virtual.cancelScroll();
  }, [virtual]);
  const handleTab = useCallback(
    (event: KeyboardEvent<HTMLAnchorElement>, index: number) => {
      if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return;
      const direction = event.shiftKey ? -1 : 1;
      // Keep the focused row mounted. Rapid key presses advance from the last requested card.
      let target = (pendingTab.current?.index ?? index) + direction;
      let entry = entries[target];
      while (entry && !entryCard(entry)) {
        target += direction;
        entry = entries[target];
      }
      if (!entry) {
        if (pendingTab.current) event.preventDefault();
        return;
      }
      const id = entryId(entry);
      const selector = `[data-gallery-card="${id}"]`;
      if (!pendingTab.current && grid.current?.querySelector(selector)) return;
      event.preventDefault();
      const request = { index: target };
      pendingTab.current = request;
      virtual.scrollToIndex(
        layoutRows.findIndex(({ start, end }) => start <= target && target < end),
        {
          align: "center",
          onSettled(reached) {
            if (pendingTab.current !== request) return;
            pendingTab.current = undefined;
            if (reached) {
              grid.current
                ?.querySelector<HTMLAnchorElement>(selector)
                ?.focus({ preventScroll: true });
            }
          },
        },
      );
    },
    [entries, layoutRows, virtual],
  );
  const batches = useMemo(() => {
    const result: string[][] = [];
    for (let index = 0; index < entries.length; index += galleryThumbnailBatchSize) {
      result.push(
        entries
          .slice(index, index + galleryThumbnailBatchSize)
          .values()
          .map(entryCard)
          .filter((card) => card?.thumbnailReady)
          .map((card) => card.cardId)
          .toArray()
          .sort(),
      );
    }
    return result;
  }, [entries]);
  const activeBatches = new Set<number>();
  const { range, options } = virtual;
  for (const row of rows) {
    // Distant Tab stops need a link, but no image ticket until we approach them.
    if (
      range &&
      (row.index < range.startIndex - options.overscan ||
        row.index > range.endIndex + options.overscan)
    )
      continue;
    const cells = layoutRows[row.index];
    if (!cells) continue;
    activeBatches.add(Math.floor(cells.start / galleryThumbnailBatchSize));
    activeBatches.add(Math.floor((cells.end - 1) / galleryThumbnailBatchSize));
  }
  const requestedBatches = activeBatches
    .values()
    .map((batchIndex) => batches[batchIndex] ?? [])
    .filter((batch) => batch.length > 0)
    .toArray();
  const thumbnailQueries = useQueries({
    queries: requestedBatches.map((batch) => galleryThumbnailsQuery(scope, batch)),
  });
  const authenticationError = thumbnailQueries.find(
    ({ error }) => error instanceof RecordsApiError && error.status === 401,
  )?.error;
  useAuthenticationRecovery(authenticationError);
  const thumbnails = new Map<string, Thumbnail>();
  const settled = new Set<string>();
  for (const [index, query] of thumbnailQueries.entries()) {
    if (query.isSuccess || query.isError) {
      for (const id of requestedBatches[index] ?? []) settled.add(id);
    }
    for (const ticket of query.data?.items ?? []) {
      thumbnails.set(ticket.cardId, { ticket, refresh: query.refetch });
    }
  }
  const unavailable = thumbnailQueries.some((query) => query.isError);
  return (
    <>
      {unavailable && (
        <button
          className={styles.secondary}
          type="button"
          onClick={() => {
            for (const query of thumbnailQueries) if (query.isError) void query.refetch();
          }}
        >
          サムネイルを再読み込み
        </button>
      )}
      <div
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- A ul cannot contain the virtualizer's measurement wrappers.
        role="list"
        aria-label={label}
        className={styles.grid}
        data-list={list || undefined}
        ref={grid}
        style={{ height: virtual.getTotalSize() }}
      >
        {rows.map((row) => {
          const cells = layoutRows[row.index];
          if (!cells) return null;
          const { start, end, group } = cells;
          return (
            <div
              className={styles.row}
              data-index={row.index}
              data-group-start={group ? "" : undefined}
              key={row.key}
              ref={virtual.measureElement}
              style={{
                gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                transform: `translateY(${row.start - layout.top}px)`,
              }}
            >
              {entries.slice(start, end).map((entry, offset) => {
                const card = entryCard(entry);
                const id = entryId(entry);
                const thumbnail = card && thumbnails.get(card.cardId);
                return (
                  <div
                    aria-label={
                      "cards" in entry && !card
                        ? `${galleryCollectionName(entry) ?? hiddenStudentName}、${galleryRarityAriaLabel(entry.rarity)}、未入手`
                        : undefined
                    }
                    aria-posinset={start + offset + 1}
                    aria-setsize={entries.length}
                    key={id}
                    // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- A virtual row cannot directly contain native li elements.
                    role="listitem"
                  >
                    {group && offset === 0 && (
                      <h2 className={styles.duplicateHeading}>
                        {galleryCollectionName(group)}
                        <span className={styles.groupCount}>
                          {group.cards.length.toLocaleString("ja-JP")}枚
                        </span>
                      </h2>
                    )}
                    <div className={styles.entry}>
                      <GalleryGridCard
                        entry={entry}
                        schoolLogos={schoolLogos}
                        index={start + offset}
                        ticket={thumbnail?.ticket}
                        refresh={thumbnail?.refresh}
                        thumbnailSettled={card ? settled.has(card.cardId) : false}
                        scope={scope}
                        search={search}
                        first={firstCardId !== undefined && firstCardId === card?.cardId}
                        previewEnabled={!viewerOpen && !reducedMotion}
                        onOpen={onOpen}
                        onOpenGroup={handleOpenGroup}
                        onFocus={setFocusedCard}
                        onBlur={handleBlur}
                        onTab={handleTab}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </>
  );
}
