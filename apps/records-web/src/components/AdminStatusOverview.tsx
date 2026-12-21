import { Link } from "react-router-dom";
import type { AdminHealthState, AdminStatusResponse } from "../api/types";
import {
  ALARM_LABELS,
  HEALTH_LABELS,
  HEALTH_ORDER,
  SERVICE_PRESENTATION,
} from "../lib/adminStatusSummary";
import commonStyles from "../styles/common.module.css";
import dashboard from "../styles/statusDashboard.module.css";

export function StateIcon({ state }: { readonly state: Exclude<AdminHealthState, "healthy"> }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {state === "unknown" && (
        <>
          <circle cx="12" cy="12" r="9.5" />
          <path d="M9 9a3 3 0 1 1 4 2.83c-1 .36-1 1-1 1.67M12 17h.01" />
        </>
      )}
      {state === "warning" && (
        <path d="M10.3 4a2 2 0 0 1 3.4 0L22 18a2 2 0 0 1-1.7 3H3.7A2 2 0 0 1 2 18Z M12 9v4.5M12 17h.01" />
      )}
      {state === "critical" && (
        <path
          fill="currentColor"
          fillRule="evenodd"
          stroke="none"
          d="M12 0 24 12 12 24 0 12Z M10.9 6.5h2.2v7h-2.2z M10.9 15.5h2.2v2.2h-2.2z"
        />
      )}
    </svg>
  );
}

function ServiceDistribution({
  sections,
  overall,
}: Pick<AdminStatusResponse, "sections" | "overall">) {
  const total = sections.length;
  const groups = Object.groupBy(sections, ({ state }) => state);
  const attention = total - (groups.healthy?.length ?? 0);
  // Leave the same narrow gap on both sides of the twelve o’clock boundary.
  const gap = 0.13;
  return (
    <>
      <div className={dashboard.plot} aria-hidden="true">
        <svg viewBox="0 0 160 160" fill="none" stroke="currentColor" strokeWidth="16">
          {sections.map(({ service, state }, index) => (
            <circle
              key={service}
              data-state={state}
              cx="80"
              cy="80"
              r="69"
              transform="rotate(-90 80 80)"
              pathLength={total}
              strokeDasharray={`${1 - gap} ${total - 1 + gap}`}
              strokeDashoffset={-index - gap / 2}
            />
          ))}
        </svg>
        <div className={dashboard.plotCore}>
          <span>要確認</span>
          <b>
            {attention}
            <small> / {total}</small>
          </b>
        </div>
      </div>
      <dl className={dashboard.legend}>
        {HEALTH_ORDER.map((state) => {
          const count = groups[state]?.length ?? 0;
          return (
            <div key={state} data-state={state} data-zero={count === 0 || undefined}>
              <dt>{HEALTH_LABELS[state]}</dt>
              <dd>{count}</dd>
            </div>
          );
        })}
      </dl>
      <div className={dashboard.plotMeta}>
        <p className={dashboard.total}>
          全{total}サービス
          <span className={commonStyles.visuallyHidden}>のうち要確認{attention}件</span>
        </p>
        {overall.partial && (
          <p className={dashboard.note}>{partialNotice(groups.unknown ?? [], total)}</p>
        )}
      </div>
    </>
  );
}

function partialNotice(unknown: AdminStatusResponse["sections"], total: number) {
  if (unknown.length === total && unknown.every((s) => !s.metrics.length && !s.details))
    return "情報を取得できませんでした。";
  if (unknown.length === 1) {
    const item = unknown[0];
    const name = SERVICE_PRESENTATION[item.service].name;
    return (
      <>
        <span className={dashboard.specific}>
          {item.metrics.length || item.details
            ? `${name}の一部が未確認です。`
            : `${name}の情報を確認できませんでした。`}
        </span>
        <span className={dashboard.compact}>一部の情報は未確認です。</span>
      </>
    );
  }
  return "一部の情報は未確認です。";
}

export function AdminStatusOverview({ data }: { readonly data: AdminStatusResponse }) {
  const { overall, sections } = data;
  return (
    <section className={dashboard.overview} id="admin-overview" aria-labelledby="overview-title">
      <div className={dashboard.snapshot}>
        <div className={dashboard.verdict}>
          <h2 id="overview-title">システム全体</h2>
          <strong data-state={overall.state}>
            {overall.state !== "healthy" && <StateIcon state={overall.state} />}
            {HEALTH_LABELS[overall.state]}
          </strong>
        </div>
        {sections.length > 0 ? (
          <ServiceDistribution sections={sections} overall={overall} />
        ) : (
          <p className={dashboard.emptyNotice}>
            表示できるサービス情報がありません。時間をおいて状態を更新してください。
          </p>
        )}
      </div>
      <Alarms overall={overall} />
    </section>
  );
}

function Alarms({ overall }: { readonly overall: AdminStatusResponse["overall"] }) {
  const active = (overall.activeAlarms ?? []).toSorted(
    (a, b) => HEALTH_ORDER.indexOf(a.severity) - HEALTH_ORDER.indexOf(b.severity),
  );
  const total = overall.criticalAlarms + overall.warningAlarms;
  return (
    <section className={dashboard.alarmGroup} aria-labelledby="alarms-title">
      <div className={dashboard.alarmLine}>
        <h3 id="alarms-title">複合アラーム</h3>
        <dl className={dashboard.alarmCounts}>
          {(["critical", "warning"] as const).map((severity) => {
            const count = severity === "critical" ? overall.criticalAlarms : overall.warningAlarms;
            return (
              <div key={severity} data-state={count ? severity : undefined}>
                <dt>
                  {severity === "critical" ? "重大" : "警告"}
                  <span className={commonStyles.visuallyHidden}>アラーム</span>
                </dt>
                <dd>{count}件</dd>
              </div>
            );
          })}
        </dl>
      </div>
      {active.length > 0 && (
        <>
          {(active.length > 1 || active.length !== total) && (
            <p className={dashboard.causesTitle}>
              確認できた原因 <strong>{active.length}件</strong>
            </p>
          )}
          <ul className={dashboard.alarms} aria-label="確認できた原因">
            {active.map((alarm) => (
              <li key={alarm.code} data-state={alarm.severity}>
                <Link to={`#admin-service-${alarm.service}`}>
                  <span className={dashboard.level}>
                    <StateIcon state={alarm.severity} />
                    {alarm.severity === "critical" ? "重大" : "警告"}
                  </span>
                  <span className={`${dashboard.cause} ${commonStyles.japaneseText}`}>
                    {ALARM_LABELS[alarm.code]}
                  </span>
                  <span className={commonStyles.visuallyHidden}>
                    {SERVICE_PRESENTATION[alarm.service].name}を確認
                  </span>
                  <svg
                    viewBox="0 0 24 24"
                    aria-hidden="true"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M4 12h16m-6-6 6 6-6 6" />
                  </svg>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
      {total > 0 && !active.length && (
        <p className={dashboard.unknownAlarm}>原因を確認できませんでした。</p>
      )}
    </section>
  );
}
