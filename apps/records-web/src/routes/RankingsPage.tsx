import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { getAffectionRankings, mergeAffectionRankingPages } from "../api/affectionRankings";
import { getCosts } from "../api/costs";
import { getRankings } from "../api/rankings";
import type { CostPeriod } from "../api/types";
import { AffectionRankings } from "../components/AffectionRankings";
import { CostDashboard } from "../components/CostDashboard";
import { RankingColumn } from "../components/EditorialRankings";
import { RankingEntrance } from "../components/RankingEntrance";
import { useAuthenticationRecovery } from "../hooks/useAuthenticationRecovery";
import { victoryPortrait } from "../lib/victoryPortrait";
import common from "../styles/common.module.css";
import styles from "../styles/editorialPaper.module.css";
import motion from "../styles/routeMotion.module.css";

// Allow for the read API's 10 s timeout and a cold start, but don't hold
// every counter indefinitely if one connection stalls.
function insightSignal(signal: AbortSignal) {
  return AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
}

export default function RankingsPage() {
  const [period, setPeriod] = useState<CostPeriod>("week");
  const rankings = useQuery({
    queryKey: ["rankings"],
    queryFn: ({ signal }) => getRankings(insightSignal(signal)),
  });
  const affection = useInfiniteQuery({
    queryKey: ["affection-rankings"],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => getAffectionRankings(pageParam, insightSignal(signal)),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    select: (data) => mergeAffectionRankingPages(data.pages, data.pageParams),
  });
  const costs = useQuery({
    queryKey: ["costs", period],
    queryFn: ({ signal }) => getCosts(period, insightSignal(signal)),
  });
  useAuthenticationRecovery(rankings.error);
  useAuthenticationRecovery(affection.error);
  useAuthenticationRecovery(costs.error);
  // All three requests start together. Errors and cached data are ready to render too.
  const ready = !rankings.isPending && !affection.isPending && !costs.isPending;
  const wins = (rankings.data?.wins ?? []).map((entry) => ({
    ...entry,
    ...victoryPortrait(entry.avatar),
  }));
  const slots = wins.map((entry) => entry.participant);
  const order =
    slots.length === 3 && slots.every((slot) => slot !== undefined) && new Set(slots).size === 3
      ? slots
      : undefined;

  return (
    <div className={`${styles.paper} ${common.japaneseText}`} data-loading={!ready || undefined}>
      <header className={`${styles.title} ${motion.routeMotionItem}`} data-route-motion-ready="">
        <h1 className={common.japaneseHeading} tabIndex={-1}>
          いろいろな
          <wbr />
          記録
        </h1>
        <nav aria-label="集計の見出し">
          <a href="#wins">勝利回数</a>
          <a href="#affection">親愛度</a>
          <a href="#requests">依頼回数</a>
          <a href="#cost">概算費用</a>
        </nav>
      </header>
      <RankingEntrance ready={ready}>
        <RankingColumn variant="wins" entries={wins} query={rankings} />
        <AffectionRankings query={affection} order={order} />
        <div className={styles.dual}>
          <RankingColumn
            variant="requests"
            entries={rankings.data?.requests ?? []}
            query={rankings}
          />
          <CostDashboard costs={costs} period={period} onPeriodChange={setPeriod} />
        </div>
      </RankingEntrance>
    </div>
  );
}
