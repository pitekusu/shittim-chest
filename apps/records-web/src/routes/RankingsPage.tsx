import { useQuery } from "@tanstack/react-query";

import { getRankings } from "../api/rankings";
import { AffectionRankings } from "../components/AffectionRankings";
import { CostDashboard } from "../components/CostDashboard";
import { RankingColumn } from "../components/EditorialRankings";
import { RankingEntrance } from "../components/RankingEntrance";
import { useAuthenticationRecovery } from "../hooks/useAuthenticationRecovery";
import { victoryPortrait } from "../lib/victoryPortrait";
import common from "../styles/common.module.css";
import styles from "../styles/editorialPaper.module.css";
import motion from "../styles/routeMotion.module.css";

export default function RankingsPage() {
  const rankings = useQuery({
    queryKey: ["rankings"],
    queryFn: ({ signal }) => getRankings(signal),
  });
  useAuthenticationRecovery(rankings.error);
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
    <div className={`${styles.paper} ${common.japaneseText}`}>
      <header
        className={`${styles.title} ${motion.routeMotionItem}`}
        data-route-motion-ready={rankings.isPending ? undefined : ""}
      >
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
      <RankingEntrance>
        <RankingColumn variant="wins" entries={wins} query={rankings} />
        <AffectionRankings order={order} />
        <div className={styles.dual}>
          <RankingColumn
            variant="requests"
            entries={rankings.data?.requests ?? []}
            query={rankings}
          />
          <CostDashboard />
        </div>
      </RankingEntrance>
    </div>
  );
}
