import { Tabs } from "@base-ui/react/tabs";
import { useState, useSyncExternalStore } from "react";

import githubMark from "../assets/technology/github-icon.svg?no-inline";
import { systemHistory, type SystemHistoryEntry } from "../data/systemHistory";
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
  ["smallLandscape", "(max-height: 22em) and (max-width: 38em)"],
  ["landscape", "(max-height: 29em)"],
  ["short", "(max-height: 39em)"],
  ["compact", "(max-width: 47em), (max-height: 44.5em)"],
  ["desktop", "(max-height: 49em)"],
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
  overview: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  history: "M3 12a9 9 0 1 1 2.6 6.4M3 6v6h6m3-5v5l3.5 2",
  source: "M3 12h5m8 0h5m-5 0a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z",
  build:
    "M8 5h9a3 3 0 0 1 3 3v8M5 8v8m-3 3a3 3 0 1 0 6 0 3 3 0 1 0-6 0Zm0-14a3 3 0 1 0 6 0 3 3 0 1 0-6 0Zm15 14a3 3 0 1 0 6 0 3 3 0 1 0-6 0Z",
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
              <small>{sourceUrl ? "配信完了" : "変更記録"}</small>
            </div>
            {sourceUrl ? (
              <a
                className={styles.historySummary}
                href={sourceUrl}
                aria-label={`${summary} GitHub Actions で配信記録を見る`}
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

function ModelEmblem({ image }: { readonly image: boolean }) {
  return (
    <svg
      className={styles.modelArt}
      viewBox="0 0 138 96"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <g stroke="currentColor" opacity=".32">
        <circle cx="91" cy="48" r="47" strokeDasharray="1 5" />
        <circle cx="91" cy="48" r="39" />
      </g>
      {image ? (
        <g stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
          <rect
            x="56"
            y="26"
            width="48"
            height="38"
            rx="5"
            transform="rotate(-16 80 45)"
            fill="currentColor"
            fillOpacity=".1"
          />
          <g transform="rotate(9 96 53)">
            <rect x="70" y="32" width="50" height="41" rx="5" fill="var(--model-art-fill)" />
            <path d="m72 61 11-12 9 8 6-6 20 15" />
            <path d="m105 40 4 4-4 4-4-4z" fill="currentColor" />
          </g>
          <path
            d="m117 15 1.5 4.5L123 21l-4.5 1.5L117 27l-1.5-4.5L111 21l4.5-1.5z"
            fill="currentColor"
            stroke="none"
          />
        </g>
      ) : (
        <g stroke="currentColor" strokeWidth="1.7">
          <path d="M73 22 115 42 77 75Z" strokeDasharray="3 3" />
          <path d="m73 22 18 26 24-6M91 48 77 75" />
          <circle cx="91" cy="48" r="16" fill="var(--model-art-fill)" />
          <path d="m91 40 8 8-8 8-8-8z" strokeWidth="3" />
          <circle cx="73" cy="22" r="5" fill="var(--model-art-fill)" />
          <circle cx="115" cy="42" r="5" fill="var(--model-art-fill)" />
          <circle cx="77" cy="75" r="5" fill="var(--model-art-fill)" />
        </g>
      )}
    </svg>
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
        .map(({ name, version, updatedAt, modelKind }) => (
          <div key={name} className={styles.modelCard} data-model={modelKind}>
            <dt>
              {name}
              <ModelEmblem image={modelKind === "image"} />
            </dt>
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
          <div key={name} className={styles.techRow}>
            <dt>
              <span className={styles.logoTile}>
                <TechnologyLogo name={name} />
              </span>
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
              <Icon kind={kind} />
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
          <p>主な更新とその日時（日本時間）</p>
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
      <Tabs.List className={styles.tabList} aria-label="システム構成" activateOnFocus>
        <Tabs.Tab value="overview">
          {!compact && <Icon kind="overview" />}
          {compact ? "モデル" : "概要"}
        </Tabs.Tab>
        {compact && <Tabs.Tab value="environment">実行環境</Tabs.Tab>}
        {compact && <Tabs.Tab value="source">GitHub</Tabs.Tab>}
        <Tabs.Tab value="history">
          {!compact && <Icon kind="history" />}
          更新履歴
        </Tabs.Tab>
      </Tabs.List>
      <Tabs.Panel value="overview" className={styles.panel}>
        <section>
          <SectionTitle title={compact ? "AIモデル" : "主要バージョン"} />
          <Models />
          {!compact && <Environment />}
        </section>
        {!compact && <SourceAndBuild />}
        {layout !== "smallLandscape" && <LatestUpdates count={layout === "roomy" ? 2 : 1} />}
      </Tabs.Panel>
      {compact && (
        <Tabs.Panel value="environment" className={styles.panel}>
          <section>
            <SectionTitle title="主要バージョン" />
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
