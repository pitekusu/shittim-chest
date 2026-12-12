import { Tabs } from "@base-ui/react/tabs";
import { useState, useSyncExternalStore } from "react";

import githubMark from "../assets/technology/github-icon.svg?no-inline";
import { systemHistory, type SystemHistoryEntry } from "../data/systemHistory";
import { participantPortraits } from "../lib/victoryPortrait";
import styles from "../styles/systemInfo.module.css";
import { systemInfo } from "../systemInfo";
import { TechnologyLogo } from "./TechnologyLogo";

const DATE = new Intl.DateTimeFormat("ja-JP", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  timeZone: "Asia/Tokyo",
});
const TIME = new Intl.DateTimeFormat("ja-JP", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "Asia/Tokyo",
});
// Keep these media queries in sync with the dialog's compact CSS.
const layoutQueries = [
  ["smallLandscape", "(max-height: 22em)"],
  ["landscape", "(max-height: 33em)"],
  ["short", "(max-height: 39em)"],
  ["narrow", "(max-width: 35em)"],
  ["compact", "(max-width: 47em), (max-height: 44.5em)"],
  ["desktop", "(max-height: 50em)"],
] as const;
type Layout = (typeof layoutQueries)[number][0] | "roomy";

function getLayout(): Layout {
  return layoutQueries.find(([, query]) => window.matchMedia(query).matches)?.[0] ?? "roomy";
}

function subscribeLayout(onChange: () => void) {
  const queries = layoutQueries.map(([, query]) => window.matchMedia(query));
  for (const query of queries) query.addEventListener("change", onChange);
  return () => {
    for (const query of queries) query.removeEventListener("change", onChange);
  };
}

// History timestamps are stored with the Japan time offset.
const months = [...new Set(systemHistory.map(({ updatedAt }) => updatedAt.slice(0, 7)))];

const paths = {
  external: "M6 18 18 6M7 6h11v11",
  previous: "m14 6-6 6 6 6",
  next: "m10 6 6 6-6 6",
};

function Icon({ kind }: { readonly kind: keyof typeof paths }) {
  return (
    <svg className={styles.icon} viewBox="0 0 24 24" aria-hidden="true">
      <path d={paths[kind]} />
    </svg>
  );
}

function HistoryList({ entries }: { readonly entries: readonly SystemHistoryEntry[] }) {
  return (
    <ol className={styles.historyList}>
      {entries.map(({ updatedAt, summary, sourceUrl }) => {
        const date = new Date(updatedAt);
        return (
          <li key={`${updatedAt}:${summary}`}>
            <div className={styles.historyDate}>
              <time dateTime={updatedAt}>
                {DATE.format(date)} <span>{TIME.format(date)}</span>
              </time>
              <small data-released={sourceUrl ? "" : undefined}>
                {sourceUrl ? "配信完了" : "変更記録"}
              </small>
            </div>
            {sourceUrl ? (
              <a
                className={styles.historySummary}
                href={sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`${summary} GitHub Actions で配信記録を見る（新しいタブで開く）`}
              >
                <span>{summary}</span>
                <Icon kind="external" />
              </a>
            ) : (
              <span className={styles.historySummary}>{summary}</span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function AdoptionDate({ value }: { readonly value: string | null }) {
  return value ? (
    <time dateTime={value}>{DATE.format(new Date(value))}</time>
  ) : (
    <span>採用日不明</span>
  );
}

function VersionDetail({
  label,
  version,
  updatedAt,
}: {
  readonly label?: string;
  readonly version: string;
  readonly updatedAt: string | null;
}) {
  return (
    <dd>
      {label && <small>{label}</small>}
      <strong>{version}</strong>
      <AdoptionDate value={updatedAt} />
    </dd>
  );
}

function SectionTitle({ title }: { readonly title: string }) {
  return (
    <div className={styles.sectionTitle}>
      <h3>{title}</h3>
      <span>採用日（日本時間）</span>
    </div>
  );
}

function Models() {
  return (
    <dl className={styles.models} aria-label="AIモデル">
      {systemInfo.components
        .filter((component) => component.modelKind)
        .map(({ name, version, updatedAt }) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>
              <strong>{version}</strong>
              <AdoptionDate value={updatedAt} />
            </dd>
          </div>
        ))}
    </dl>
  );
}

const environment = systemInfo.components.filter((component) => !component.modelKind);

function Environment({ pageSize = environment.length }: { readonly pageSize?: number }) {
  const [first, setFirst] = useState(0);
  const offset = Math.floor(first / pageSize) * pageSize;
  const items = environment.slice(offset, offset + pageSize);
  return (
    <>
      <dl className={styles.versions} aria-label="開発・実行環境">
        {items.map(({ name, version, updatedAt, primaryLabel, supplement }) => (
          <div key={name} className={styles.techRow} data-technology={name}>
            <dt>
              <TechnologyLogo name={name} />
              {name}
            </dt>
            <VersionDetail label={primaryLabel} version={version} updatedAt={updatedAt} />
            {supplement && (
              <VersionDetail
                label={supplement.name}
                version={supplement.version}
                updatedAt={supplement.updatedAt}
              />
            )}
          </div>
        ))}
      </dl>
      {environment.length > pageSize && (
        <Pagination
          offset={offset}
          size={pageSize}
          total={environment.length}
          setFirst={setFirst}
        />
      )}
    </>
  );
}

function SourceAndBuild() {
  const { repositoryUrl, sourceSha, buildRunId } = systemInfo;
  const [, owner, repository] = new URL(repositoryUrl).pathname.split("/");
  const references = [
    {
      kind: "source",
      title: "ソース",
      value: sourceSha?.slice(0, 8) ?? "main",
      href: sourceSha ? `${repositoryUrl}/commit/${sourceSha}` : `${repositoryUrl}/tree/main`,
    },
    {
      kind: "build",
      title: "ビルド",
      value: buildRunId ? `#${buildRunId}` : "Records Release",
      href: buildRunId
        ? `${repositoryUrl}/actions/runs/${buildRunId}`
        : `${repositoryUrl}/actions/workflows/records-release.yml`,
    },
  ] as const;
  return (
    <section aria-labelledby="source-build-title">
      <div className={styles.sectionTitle}>
        <h3 id="source-build-title">ソースとビルド</h3>
        <span id="source-build-link-hint">新しいタブで開く</span>
      </div>
      <div className={styles.repositoryPanel}>
        <a
          className={styles.repositoryLink}
          href={repositoryUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-describedby="source-build-link-hint"
        >
          <img className={styles.githubMark} src={githubMark} alt="" width={36} height={36} />
          <span className={styles.repositoryText}>
            <span className={styles.repositoryCaption}>GitHub リポジトリ</span>
            <span className={styles.repositoryName}>
              <span>{owner}</span>
              <span>/</span>
              <strong>{repository}</strong>
            </span>
          </span>
          <Icon kind="external" />
        </a>
        <div className={styles.repositoryRefs}>
          {references.map(({ kind, title, value, href }) => (
            <a
              key={kind}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              aria-describedby="source-build-link-hint"
            >
              <span>{title}</span>
              <code>{value}</code>
              <Icon kind="external" />
            </a>
          ))}
        </div>
      </div>
    </section>
  );
}

function LatestUpdates({ count }: { readonly count: number }) {
  return (
    <section>
      <div className={styles.sectionTitle}>
        <h3>最新の更新</h3>
        <span>更新日時（日本時間）</span>
      </div>
      <HistoryList entries={systemHistory.slice(0, count)} />
    </section>
  );
}

function Pagination({
  offset,
  size,
  total,
  setFirst,
}: {
  readonly offset: number;
  readonly size: number;
  readonly total: number;
  readonly setFirst: (first: number) => void;
}) {
  return (
    <div className={styles.pagination}>
      <output>
        {offset + 1}–{Math.min(offset + size, total)} / {total} 件
      </output>
      <button type="button" disabled={offset === 0} onClick={() => setFirst(offset - size)}>
        <Icon kind="previous" />
        前へ
      </button>
      <button
        type="button"
        disabled={offset + size >= total}
        onClick={() => setFirst(offset + size)}
      >
        次へ
        <Icon kind="next" />
      </button>
    </div>
  );
}

function History({ pageSize }: { readonly pageSize: number }) {
  const [month, setMonth] = useState("");
  const [first, setFirst] = useState(0);
  const entries = month
    ? systemHistory.filter(({ updatedAt }) => updatedAt.startsWith(month))
    : systemHistory;
  const offset = Math.floor(first / pageSize) * pageSize;
  return (
    <section className={styles.historyPage}>
      <div className={styles.historyHeader}>
        <div>
          <h3>バージョン履歴</h3>
          <p>更新日時（日本時間）</p>
        </div>
        <label className={styles.filter}>
          表示月
          <select
            value={month}
            onChange={(event) => {
              setMonth(event.target.value);
              setFirst(0);
            }}
          >
            <option value="">すべての月</option>
            {months.map((value) => (
              <option key={value} value={value}>
                {value.slice(0, 4)}年{Number(value.slice(5))}月
              </option>
            ))}
          </select>
        </label>
      </div>
      <HistoryList entries={entries.slice(offset, offset + pageSize)} />
      <Pagination offset={offset} size={pageSize} total={entries.length} setFirst={setFirst} />
    </section>
  );
}

const historyPageSize: Record<Layout, number> = {
  smallLandscape: 1,
  landscape: 1,
  short: 2,
  narrow: 2,
  compact: 3,
  desktop: 5,
  roomy: 5,
};

const environmentPageSize: Partial<Record<Layout, number>> = {
  smallLandscape: 2,
  landscape: 4,
  short: 4,
};

export default function SystemInfoContent() {
  const layout = useSyncExternalStore(subscribeLayout, getLayout);
  const compact = layout !== "desktop" && layout !== "roomy";
  const [selected, setSelected] = useState("overview");
  const tab = compact || selected === "history" ? selected : "overview";
  return (
    <Tabs.Root className={styles.tabs} value={tab} onValueChange={setSelected}>
      <div className={styles.portraits} aria-hidden="true">
        {Object.entries(participantPortraits).map(([key, portrait]) => (
          <img key={key} alt="" src={portrait.url ?? undefined} />
        ))}
      </div>
      <Tabs.List className={styles.tabList} aria-label="システム構成" activateOnFocus>
        <Tabs.Tab value="overview">{compact ? "モデル" : "概要"}</Tabs.Tab>
        {compact && <Tabs.Tab value="environment">実行環境</Tabs.Tab>}
        {compact && <Tabs.Tab value="source">GitHub</Tabs.Tab>}
        <Tabs.Tab value="history">更新履歴</Tabs.Tab>
        <Tabs.Indicator className={styles.indicator} />
      </Tabs.List>
      <Tabs.Panel value="overview" className={styles.panel}>
        <div className={styles.spread}>
          <div className={styles.primary}>
            <section>
              <SectionTitle title="AIモデル" />
              <Models />
            </section>
            {!compact && <SourceAndBuild />}
          </div>
          {!compact && (
            <section>
              <SectionTitle title="実行環境" />
              <Environment />
            </section>
          )}
        </div>
        {layout !== "smallLandscape" && <LatestUpdates count={layout === "roomy" ? 2 : 1} />}
      </Tabs.Panel>
      {compact && (
        <Tabs.Panel value="environment" className={styles.panel}>
          <section>
            <SectionTitle title="実行環境" />
            <Environment pageSize={environmentPageSize[layout]} />
          </section>
        </Tabs.Panel>
      )}
      {compact && (
        <Tabs.Panel value="source" className={styles.panel}>
          <SourceAndBuild />
        </Tabs.Panel>
      )}
      <Tabs.Panel value="history" className={styles.panel}>
        <History pageSize={historyPageSize[layout]} />
      </Tabs.Panel>
    </Tabs.Root>
  );
}
