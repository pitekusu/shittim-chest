import { Tabs } from "@base-ui/react/tabs";
import { useLayoutEffect, useRef, useState } from "react";

import githubMark from "../assets/technology/github-icon.svg?no-inline";
import { systemHistory, type SystemHistoryEntry } from "../data/systemHistory";
import common from "../styles/common.module.css";
import styles from "../styles/systemInfoContent.module.css";
import { systemInfo, type SystemComponent } from "../systemInfo";
import type { SystemInfoLayout } from "./SystemInfoDialog";
import { TechnologyLogo } from "./TechnologyLogo";

const DATE = new Intl.DateTimeFormat("ja-JP", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  timeZone: "Asia/Tokyo",
});
const LONG_DATE = new Intl.DateTimeFormat("ja-JP", {
  dateStyle: "long",
  timeZone: "Asia/Tokyo",
});
const TIME = new Intl.DateTimeFormat("ja-JP", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "Asia/Tokyo",
});

const models = systemInfo.components.filter((component) => component.modelKind);
const environment = systemInfo.components.filter((component) => !component.modelKind);
// History timestamps are stored with the Japan time offset.
const months = [...new Set(systemHistory.map(({ updatedAt }) => updatedAt.slice(0, 7)))];
const external = { target: "_blank", rel: "noopener noreferrer" } as const;
const paths = {
  external: "M5 19 19 5 M6 5h13v13",
  previous: "m15 5-7 7 7 7",
  next: "m9 5 7 7-7 7",
};

function Icon({ kind }: { readonly kind: keyof typeof paths }) {
  return (
    <svg className={styles.icon} viewBox="0 0 24 24" aria-hidden="true">
      <path d={paths[kind]} />
    </svg>
  );
}

function SectionTitle({
  title,
  note = "採用日（日本時間）",
}: {
  readonly title: string;
  readonly note?: string;
}) {
  return (
    <div className={styles.sectionTitle}>
      <h3>{title}</h3>
      <span>{note}</span>
    </div>
  );
}

function AdoptionDate({
  value,
  long = false,
}: {
  readonly value: string | null;
  readonly long?: boolean;
}) {
  if (!value) return <span className={styles.adoption}>採用日不明</span>;
  const date = new Date(value);
  return (
    <time className={styles.adoption} dateTime={value}>
      {long
        ? LONG_DATE.format(date)
        : DATE.formatToParts(date).map(({ type, value }, index) => (
            <span key={index} data-part={type}>
              {value}
            </span>
          ))}
    </time>
  );
}

function Models({ compact }: { readonly compact: boolean }) {
  return (
    <section className={styles.models} aria-label="AIモデル">
      {compact && <SectionTitle title="AIモデル" />}
      <dl>
        {models.map(({ name, version, updatedAt }) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>
              <strong>{version}</strong>
              {compact ? (
                <AdoptionDate value={updatedAt} />
              ) : (
                <span className={styles.credit}>
                  {updatedAt && <span>採用日（日本時間）</span>}
                  <AdoptionDate value={updatedAt} long />
                </span>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Technology({ name }: { readonly name: string }) {
  return (
    <span className={styles.tech} data-technology={name}>
      <TechnologyLogo name={name} />
      {name}
    </span>
  );
}

function EnvironmentTable() {
  return (
    <table className={styles.versions} aria-label="実行環境の版と採用日">
      <thead>
        <tr>
          {["名称", "用途", "バージョン", "採用日"].map((title) => (
            <th key={title} scope="col">
              <span className={common.visuallyHidden}>{title}</span>
            </th>
          ))}
        </tr>
      </thead>
      {environment.map(({ name, primaryLabel, version, updatedAt, supplement }) => (
        <tbody key={name}>
          <tr>
            <th
              scope={supplement ? "rowgroup" : "row"}
              colSpan={supplement ? 1 : 2}
              rowSpan={supplement ? 2 : 1}
            >
              <Technology name={name} />
            </th>
            {supplement && <td className={styles.use}>{primaryLabel}</td>}
            <td className={styles.version}>
              <code>{version}</code>
            </td>
            <td>
              <AdoptionDate value={updatedAt} />
            </td>
          </tr>
          {supplement && (
            <tr>
              <td className={styles.use}>{supplement.name}</td>
              <td className={styles.version}>
                <code>{supplement.version}</code>
              </td>
              <td>
                <AdoptionDate value={supplement.updatedAt} />
              </td>
            </tr>
          )}
        </tbody>
      ))}
    </table>
  );
}

function VersionDetail({
  label,
  item,
}: {
  readonly label?: string;
  readonly item: SystemComponent;
}) {
  return (
    <dd>
      {label && <small>{label}</small>}
      <code>{item.version}</code>
      <AdoptionDate value={item.updatedAt} />
    </dd>
  );
}

function CompactEnvironment({ size }: { readonly size: number }) {
  const [first, setFirst] = useState(0);
  const offset = Math.floor(first / size) * size;
  return (
    <>
      <dl className={styles.compactVersions}>
        {environment.slice(offset, offset + size).map((item) => (
          <div key={item.name}>
            <dt>
              <Technology name={item.name} />
            </dt>
            <VersionDetail item={item} label={item.primaryLabel} />
            {item.supplement && (
              <VersionDetail item={item.supplement} label={item.supplement.name} />
            )}
          </div>
        ))}
      </dl>
      {size < environment.length && (
        <Pagination offset={offset} size={size} total={environment.length} setFirst={setFirst} />
      )}
    </>
  );
}

function Environment({ pageSize }: { readonly pageSize?: number }) {
  return (
    <section className={styles.environment} aria-label="実行環境">
      <SectionTitle title="実行環境" />
      {pageSize ? <CompactEnvironment size={pageSize} /> : <EnvironmentTable />}
    </section>
  );
}

function SourceAndBuild({ onFocus }: { readonly onFocus?: () => void }) {
  const { repositoryUrl, sourceSha, buildRunId } = systemInfo;
  const [, owner, repository] = new URL(repositoryUrl).pathname.split("/");
  const references = [
    {
      title: "ソース",
      value: sourceSha?.slice(0, 8) ?? "main",
      href: sourceSha ? `${repositoryUrl}/commit/${sourceSha}` : `${repositoryUrl}/tree/main`,
    },
    {
      title: "ビルド",
      value: buildRunId ? `#${buildRunId}` : "Records Release",
      href: buildRunId
        ? `${repositoryUrl}/actions/runs/${buildRunId}`
        : `${repositoryUrl}/actions/workflows/records-release.yml`,
    },
  ];
  return (
    <section aria-labelledby="source-build-title">
      <div className={styles.sectionTitle}>
        <h3 id="source-build-title">ソースとビルド</h3>
        <span id="source-build-link-hint" className={common.visuallyHidden}>
          新しいタブで開く
        </span>
        <a
          className={styles.designLink}
          href="/design-system"
          {...external}
          aria-describedby="source-build-link-hint"
        >
          デザインシステム <Icon kind="external" />
        </a>
      </div>
      <div className={styles.references}>
        <a
          className={styles.repository}
          href={repositoryUrl}
          onFocus={onFocus}
          {...external}
          aria-describedby="source-build-link-hint"
        >
          <img src={githubMark} alt="" width={24} height={24} />
          <span className={common.visuallyHidden}>GitHub リポジトリ </span>
          <span>
            {owner}
            <wbr />/<strong>{repository}</strong>
          </span>
          <Icon kind="external" />
        </a>
        {references.map(({ title, value, href }) => (
          <a
            key={title}
            href={href}
            {...external}
            onFocus={onFocus}
            aria-describedby="source-build-link-hint"
          >
            <span>{title}</span>
            <code>{value}</code>
            <Icon kind="external" />
          </a>
        ))}
      </div>
    </section>
  );
}

function HistoryList({
  entries,
  start,
}: {
  readonly entries: readonly SystemHistoryEntry[];
  readonly start?: number;
}) {
  return (
    <ol className={styles.events} start={start}>
      {entries.map(({ updatedAt, summary, sourceUrl }) => {
        const date = new Date(updatedAt);
        const content = (
          <>
            <div className={styles.meta}>
              <time dateTime={updatedAt}>
                <strong>{LONG_DATE.format(date)}</strong> <span>{TIME.format(date)}</span>
              </time>
              {sourceUrl ? (
                <span className={styles.released}>
                  配信完了
                  <Icon kind="external" />
                </span>
              ) : (
                <span>変更記録</span>
              )}
            </div>
            <p className={`${common.japaneseText} ${common.japaneseProse}`}>{summary}</p>
          </>
        );
        return (
          <li key={`${updatedAt}:${summary}`}>
            {sourceUrl ? (
              <a href={sourceUrl} {...external}>
                {content}
                <span className={common.visuallyHidden}>
                  {" "}
                  GitHub Actions で配信記録を見る（新しいタブで開く）
                </span>
              </a>
            ) : (
              <div>{content}</div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function LatestUpdates({ count }: { readonly count: number }) {
  return (
    <section className={styles.latest} aria-label="最近の変更">
      <SectionTitle title="最近の変更" note="日本時間" />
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
  const atFirst = offset === 0;
  const atLast = offset + size >= total;
  const end = Math.min(offset + size, total);
  const range = offset + 1 === end ? end : `${offset + 1}–${end}`;
  // Keep focus on the button that just reached the end of the list.
  return (
    <div className={styles.pagination}>
      <output aria-label="表示範囲">{total <= 1 ? `${total}件` : `${range} ／ ${total}件`}</output>
      <button
        type="button"
        aria-disabled={atFirst}
        tabIndex={atFirst ? -1 : 0}
        onClick={atFirst ? undefined : () => setFirst(offset - size)}
      >
        <Icon kind="previous" />
        前へ
      </button>
      <button
        type="button"
        aria-disabled={atLast}
        tabIndex={atLast ? -1 : 0}
        onClick={atLast ? undefined : () => setFirst(offset + size)}
      >
        次へ
        <Icon kind="next" />
      </button>
    </div>
  );
}

const historyPageSize: Record<SystemInfoLayout, number> = {
  landscape: 1,
  short: 1,
  narrow: 2,
  tablet: 3,
  low: 4,
  spread: 5,
};

function History({
  layout,
  compact,
}: {
  readonly layout: SystemInfoLayout;
  readonly compact: boolean;
}) {
  const [month, setMonth] = useState("");
  const [first, setFirst] = useState(0);
  const entries = month
    ? systemHistory.filter(({ updatedAt }) => updatedAt.startsWith(month))
    : systemHistory;
  const pageSize = historyPageSize[layout];
  const offset = Math.floor(first / pageSize) * pageSize;
  const shown = entries.slice(offset, offset + pageSize);
  const split = compact ? shown.length : Math.max(1, Math.floor(shown.length / 2));
  return (
    <section className={styles.history} aria-label="更新履歴">
      <div className={styles.historyHeader}>
        <div className={styles.historyTitle}>
          <h3>更新履歴</h3>
          <span>日本時間</span>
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
      <HistoryList entries={shown.slice(0, split)} start={offset + 1} />
      {split < shown.length && (
        <HistoryList entries={shown.slice(split)} start={offset + split + 1} />
      )}
      <Pagination offset={offset} size={pageSize} total={entries.length} setFirst={setFirst} />
    </section>
  );
}

export default function SystemInfoContent({
  layout,
  compact,
}: {
  readonly layout: SystemInfoLayout;
  readonly compact: boolean;
}) {
  const [selected, setSelected] = useState("overview");
  const tab = compact || selected === "history" ? selected : "overview";
  const tabs = useRef<HTMLDivElement>(null);

  // Resizing may replace a focused tab or link with its equivalent in the other layout.
  useLayoutEffect(() => {
    const root = tabs.current;
    const active = document.activeElement;
    if (root && (!root.closest("dialog")?.contains(active) || active?.matches('[role="tab"]'))) {
      root.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
    }
  }, [layout]);

  return (
    <Tabs.Root ref={tabs} className={styles.tabs} value={tab} onValueChange={setSelected}>
      <Tabs.List className={styles.tabList} aria-label="システム構成" activateOnFocus>
        <Tabs.Tab value="overview">{compact ? "モデル" : "概要"}</Tabs.Tab>
        {compact && <Tabs.Tab value="environment">実行環境</Tabs.Tab>}
        {compact && <Tabs.Tab value="source">GitHub</Tabs.Tab>}
        <Tabs.Tab value="history">更新履歴</Tabs.Tab>
      </Tabs.List>
      <Tabs.Panel value="overview" className={styles.panel}>
        <div className={styles.overview}>
          <div>
            <Models compact={compact} />
            {!compact && <SourceAndBuild onFocus={() => setSelected("source")} />}
          </div>
          <div>
            {!compact && <Environment />}
            {layout !== "landscape" && <LatestUpdates count={layout === "spread" ? 2 : 1} />}
          </div>
        </div>
      </Tabs.Panel>
      {compact && (
        <Tabs.Panel value="environment" className={styles.panel}>
          <Environment
            pageSize={layout === "landscape" ? 2 : layout === "short" ? 4 : environment.length}
          />
        </Tabs.Panel>
      )}
      {compact && (
        <Tabs.Panel value="source" className={styles.panel}>
          <SourceAndBuild />
        </Tabs.Panel>
      )}
      <Tabs.Panel value="history" className={styles.panel} keepMounted>
        <History layout={layout} compact={compact} />
      </Tabs.Panel>
    </Tabs.Root>
  );
}
