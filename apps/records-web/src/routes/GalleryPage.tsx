import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
} from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";

import {
  getGalleryRoster,
  getGallerySchoolLogos,
  type GalleryCollectionCard,
} from "../api/gallery";
import { RecordsApiError } from "../api/http";
import type { AvatarSelectOption } from "../components/AvatarSelect";
import { GalleryFilters, performers } from "../components/GalleryFilters";
import { GalleryGrid, type GalleryGridReturn } from "../components/GalleryGrid";
import { useAuthenticationRecovery } from "../hooks/useAuthenticationRecovery";
import {
  filterGallery,
  galleryCollection,
  galleryCollectionName,
  galleryListQuery,
  type GalleryCollectionEntry,
} from "../lib/gallery";
import styles from "../styles/gallery.module.css";

const GalleryViewer = lazy(() => import("../components/GalleryViewer"));
const emptySchoolLogos: Readonly<Record<string, string>> = {};
const emptyEntries: readonly GalleryCollectionEntry[] = [];
const filterKeys = [
  "q",
  "school",
  "rarity",
  "performer",
  "requester",
  "acquired",
  "duplicates",
] as const;

function collectionParams(params: URLSearchParams) {
  const result = new URLSearchParams();
  for (const key of [...filterKeys, "sort", "view"]) {
    const value = params.get(key);
    if (value) result.set(key, value);
  }
  return result;
}

function isPlainClick(event: MouseEvent<HTMLAnchorElement>) {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

export default function GalleryPage({ scope }: { readonly scope: number }) {
  const { cardId } = useParams<{ cardId?: string }>();
  const [instantViewer, setInstantViewer] = useState(true);
  const [viewerRequested, setViewerRequested] = useState(Boolean(cardId));
  if (cardId && !viewerRequested) setViewerRequested(true);
  const navigate = useNavigate();
  const location = useLocation();
  const [filters, setFilters] = useSearchParams();
  const trigger = useRef<HTMLAnchorElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const groupHeading = useRef<HTMLHeadingElement>(null);
  const [collectionReturn, setCollectionReturn] = useState<GalleryGridReturn>();
  const studentId = filters.get("student");
  const hasFilters = filterKeys.some((key) => filters.has(key));
  const collectionSearch = collectionParams(filters);
  const gridParams = new URLSearchParams(collectionSearch);
  if (studentId !== null) gridParams.set("student", studentId);
  const gridSearch = gridParams.toString();
  const openedFromGallery = location.state?.galleryOpened === true;
  const openedFromCollection = location.state?.galleryGroupOpened === true;
  const queryClient = useQueryClient();
  const listOptions = galleryListQuery(scope);
  const query = useInfiniteQuery(listOptions);
  useAuthenticationRecovery(query.error);
  const { fetchNextPage, hasNextPage, isFetching, isFetchNextPageError } = query;
  useEffect(() => {
    if (hasNextPage && !isFetching && !isFetchNextPageError) void fetchNextPage();
  }, [fetchNextPage, hasNextPage, isFetching, isFetchNextPageError]);
  const cards = useMemo(() => {
    const unique = new Map<string, GalleryCollectionCard>();
    for (const page of query.data?.pages ?? []) {
      for (const card of page.items) unique.getOrInsert(card.cardId, card);
    }
    return [...unique.values()];
  }, [query.data]);
  const roster = useQuery({
    queryKey: ["gallery", scope, "roster"],
    queryFn: ({ signal }) => getGalleryRoster(signal),
  });
  useAuthenticationRecovery(roster.error);
  const logoQuery = useQuery({
    queryKey: ["gallery", scope, "school-logos"],
    queryFn: ({ signal }) => getGallerySchoolLogos(signal),
    staleTime: 5 * 60_000,
    enabled: Boolean(roster.data || cardId),
  });
  useAuthenticationRecovery(logoQuery.error);
  const schoolLogos = logoQuery.data?.logos ?? emptySchoolLogos;
  const fullyLoaded = query.data?.pages.at(-1)?.nextCursor === null;
  const collection = useMemo(
    () => (fullyLoaded && roster.data ? galleryCollection(roster.data.items, cards) : undefined),
    [fullyLoaded, roster.data, cards],
  );
  const requesters = useMemo(() => {
    const options = new Map<string, AvatarSelectOption<string>>();
    for (const { collector } of cards) {
      if (!collector || options.has(collector.id)) continue;
      options.set(collector.id, {
        value: collector.id,
        label: collector.displayName,
        avatar: collector.avatar ?? { kind: "placeholder", alt: "", fallbackVariant: "cyan" },
      });
    }
    return [...options.values()].sort((left, right) => left.label.localeCompare(right.label, "ja"));
  }, [cards]);
  const requester = requesters.find((option) => option.value === filters.get("requester"))?.value;
  const performer = performers.find((option) => option.value === filters.get("performer"))?.value;
  const hasCardScope = requester !== undefined || performer !== undefined;
  const duplicatesOnly = filters.get("duplicates") === "1";
  const showAllCards = duplicatesOnly || hasCardScope;
  const scopedCollection = useMemo(() => {
    if (!collection || !roster.data || !hasCardScope) return collection;
    return galleryCollection(
      roster.data.items,
      cards.filter(
        (card) =>
          (requester === undefined || card.collector?.id === requester) &&
          (performer === undefined || card.performer === performer),
      ),
    );
  }, [collection, roster.data, cards, hasCardScope, requester, performer]);
  const selected = scopedCollection?.find(
    (entry) => entry.studentId === studentId && entry.cards.length > 0,
  );
  const groupAvailable = selected !== undefined;
  useLayoutEffect(() => {
    if (!groupAvailable) return;
    window.scrollTo(0, 0);
    groupHeading.current?.focus({ preventScroll: true });
  }, [groupAvailable, studentId]);

  const minimumCards = duplicatesOnly ? 2 : hasCardScope ? 1 : 0;
  const entries = useMemo(() => {
    if (!scopedCollection) return emptyEntries;
    const matches = filterGallery(scopedCollection, filters);
    return minimumCards ? matches.filter((entry) => entry.cards.length >= minimumCards) : matches;
  }, [scopedCollection, filters, minimumCards]);
  const collectionCards = useMemo(
    () => entries.flatMap((entry) => (showAllCards ? entry.cards : entry.cards.slice(0, 1))),
    [entries, showAllCards],
  );
  const viewerCards = selected?.cards ?? collectionCards;
  const acquired = collection?.filter((entry) => entry.cards.length > 0).length ?? 0;
  const list = filters.get("view") === "list";
  const retryCards = () => {
    if (query.error instanceof RecordsApiError && query.error.code === "CURSOR_INVALID") {
      void queryClient.resetQueries({ queryKey: listOptions.queryKey, exact: true });
    } else if (isFetchNextPageError) void fetchNextPage();
    else void query.refetch();
  };
  // BrowserRouter updates history before the transition renders. Keep intervening edits.
  const currentParams = () => collectionParams(new URLSearchParams(window.location.search));
  const setFilter = (key: string, value: string) => {
    const next = currentParams();
    if (!value || (key === "sort" && value === "commonest")) next.delete(key);
    else next.set(key, value);
    setFilters(next, { replace: key === "q" });
  };
  const onOpen = (event: MouseEvent<HTMLAnchorElement>) => {
    if (isPlainClick(event)) {
      trigger.current = event.currentTarget;
      setInstantViewer(event.detail === 0);
    }
  };
  const onOpenGroup = (event: MouseEvent<HTMLAnchorElement>, position: GalleryGridReturn) => {
    if (isPlainClick(event)) setCollectionReturn(position);
  };
  return (
    <section className={styles.page} data-route-motion-ready="">
      <header className={styles.header}>
        <h1 ref={heading} tabIndex={-1}>
          生徒図鑑
        </h1>
        {selected ? (
          <div className={styles.progress}>
            <span>
              <span>獲得カード</span>{" "}
              <span>
                <strong>{selected.cards.length.toLocaleString("ja-JP")}</strong>枚
              </span>
            </span>
          </div>
        ) : (
          <output className={styles.progress}>
            {!collection ? (
              query.isError || roster.isError ? (
                "図鑑の読み込み中断"
              ) : (
                "図鑑を読み込み中…"
              )
            ) : showAllCards ? (
              <span>
                <span>該当する生徒</span>{" "}
                <span>
                  <strong>{entries.length.toLocaleString("ja-JP")}</strong>人
                </span>
                ・カード{" "}
                <span>
                  <strong>{collectionCards.length.toLocaleString("ja-JP")}</strong>枚
                </span>
              </span>
            ) : (
              <>
                <span>
                  <span>獲得済み</span>{" "}
                  <span>
                    <strong>{acquired.toLocaleString("ja-JP")}</strong> /{" "}
                    {collection.length.toLocaleString("ja-JP")}体
                  </span>
                </span>
                <progress aria-hidden="true" value={acquired} max={collection.length || 1} />
              </>
            )}
          </output>
        )}
      </header>
      {studentId !== null ? (
        <div className={styles.groupBar}>
          <button
            className={styles.backButton}
            type="button"
            onClick={() => {
              if (openedFromCollection) void navigate(-1);
              else
                void navigate(
                  { pathname: "/gallery", search: collectionSearch.toString() },
                  { replace: true },
                );
            }}
          >
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
              <path d="M21 12H3m7-7-7 7 7 7" />
            </svg>
            図鑑に戻る
          </button>
          {selected && (
            <h2 className={styles.groupTitle} ref={groupHeading} tabIndex={-1}>
              {galleryCollectionName(selected)}
            </h2>
          )}
        </div>
      ) : (
        <GalleryFilters
          entries={collection ?? emptyEntries}
          requesters={requesters}
          schoolLogos={schoolLogos}
          filters={collectionSearch}
          onChange={setFilter}
          resultCount={collection && !showAllCards ? entries.length : undefined}
          onReset={
            hasFilters
              ? () => {
                  const next = currentParams();
                  for (const key of filterKeys) next.delete(key);
                  setFilters(next);
                }
              : undefined
          }
        />
      )}
      {roster.isError && (
        <div className={styles.empty} role="alert">
          <p>生徒の名簿を読み込めませんでした。</p>
          <button className={styles.secondary} type="button" onClick={() => void roster.refetch()}>
            もう一度試す
          </button>
        </div>
      )}
      {studentId !== null && collection && !selected && (
        <p className={styles.empty}>この生徒の獲得カードは見つかりませんでした。</p>
      )}
      {selected && (
        <GalleryGrid
          list={list}
          key={selected.studentId}
          entries={selected.cards}
          label={`${galleryCollectionName(selected)}の獲得カード`}
          firstCardId={selected.cards[0]?.cardId}
          schoolLogos={schoolLogos}
          scope={scope}
          search={gridSearch}
          viewerOpen={cardId !== undefined}
          onOpen={onOpen}
        />
      )}
      {studentId === null &&
        collection &&
        (entries.length ? (
          <GalleryGrid
            list={list}
            key={
              String(list) + (duplicatesOnly ? "duplicates" : showAllCards ? "cards" : "collection")
            }
            {...(duplicatesOnly
              ? { groups: entries }
              : { entries: showAllCards ? collectionCards : entries })}
            label="生徒図鑑"
            schoolLogos={schoolLogos}
            scope={scope}
            search={gridSearch}
            viewerOpen={cardId !== undefined}
            restoreFocus={collectionReturn}
            onRestoreFocus={() => setCollectionReturn(undefined)}
            onOpen={onOpen}
            onOpenGroup={onOpenGroup}
          />
        ) : (
          <p className={styles.empty}>条件に一致する生徒はいません。</p>
        ))}
      {query.isError && (
        <div className={styles.empty} role="alert">
          <p>カードの一覧を読み込めませんでした。</p>
          <button className={styles.secondary} type="button" onClick={retryCards}>
            もう一度試す
          </button>
        </div>
      )}
      {viewerRequested && (
        <Suspense fallback={<output className={styles.empty}>拡大表示を準備中…</output>}>
          <GalleryViewer
            instant={instantViewer}
            scope={scope}
            cardId={cardId}
            cards={viewerCards}
            schoolLogos={schoolLogos}
            fallbackFocus={groupAvailable ? groupHeading : heading}
            trigger={trigger}
            onSelect={(next) =>
              void navigate(
                { pathname: `/gallery/${next}`, search: gridSearch },
                { replace: true, state: location.state },
              )
            }
            onClose={() => {
              if (openedFromGallery) void navigate(-1);
              else void navigate({ pathname: "/gallery", search: gridSearch }, { replace: true });
            }}
          />
        </Suspense>
      )}
    </section>
  );
}
