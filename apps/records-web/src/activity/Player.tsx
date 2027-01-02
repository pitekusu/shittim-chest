import { useEffect, useState } from "react";

import { Icon } from "../arona/Icon";
import intermission from "../assets/activity/intermission.webp";
import closing from "../assets/activity/closing.webp";
import seal from "../assets/shittim-s/seal-navy.svg";
import { type ConnectionStatus, type Connection } from "./connection";
import { edition, formatTime, nextRegularStart, type Timeline } from "./sync";
import { Theater } from "./Theater";

export const channel = "アロプラ安倍ちゃんねる";

export const denialMessages = {
  auth: "Discordの認証が完了しませんでした。もう一度接続し、確認画面が出たら許可してください。",
  voice: "通話から開くには、その通話に参加してください。メインチャットの /tv では通話は不要です。",
  denied: "この視聴に参加できません。指定サーバーで開き直してください。",
};

export function Notice({
  message,
  retry = false,
}: {
  readonly message: string;
  readonly retry?: boolean;
}) {
  return (
    <main className="notice">
      <img src={seal} width="58" height="58" alt="" />
      <h1>{channel}</h1>
      <p role={retry ? "alert" : "status"}>{message}</p>
      {retry && (
        <button type="button" className="primary" onClick={() => location.reload()}>
          もう一度接続
        </button>
      )}
    </main>
  );
}

const dateFormat = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  month: "long",
  day: "numeric",
  weekday: "short",
});
const timeFormat = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const previewWindowMs = 30 * 60_000;

function Studio({
  next,
  startsAt,
  thanks,
  preview,
}: {
  readonly next: Timeline["next"];
  readonly startsAt: number;
  readonly thanks: boolean;
  readonly preview: boolean;
}) {
  const [failedPoster, setFailedPoster] = useState<string>();
  const poster =
    preview && next && next.posterObjectKey !== failedPoster ? next.posterObjectKey : null;
  const start = (
    <>
      {dateFormat.format(startsAt)} <strong>{timeFormat.format(startsAt)}</strong>
    </>
  );
  const when = <time dateTime={new Date(startsAt).toISOString()}>{start}</time>;
  return (
    <section className={poster ? "screen preview" : "screen"} aria-live="polite">
      <div className="studio">
        <img
          src={poster ? "/" + poster : thanks ? closing : intermission}
          alt=""
          width="1920"
          height="1080"
          onError={poster ? () => setFailedPoster(poster) : undefined}
        />
        {!poster && (
          <div className="board">
            {thanks ? (
              <h2 className="farewell">
                ご視聴ありがとう
                <br />
                ございました
              </h2>
            ) : (
              <>
                <p className="eyebrow">{next ? "次回放送" : "次回放送予定"}</p>
                {when}
                {next && (
                  <h2 className="upcoming" title={next.title}>
                    {next.title}
                  </h2>
                )}
              </>
            )}
          </div>
        )}
      </div>
      {!thanks && (
        <div className="listing">
          {next ? (
            <>
              <p>
                {poster ? when : start} 開始　放送時間 {formatTime(next.durationMs)}
              </p>
              <p>{next.title}</p>
              <span>放送時刻に自動で始まります</span>
            </>
          ) : (
            <p>次回放送予定　{start}</p>
          )}
        </div>
      )}
    </section>
  );
}

type View = "station" | "archives" | { readonly key: string };

export function Player({ connection }: { readonly connection: Connection }) {
  const [view, navigate] = useState<View>("station");
  const [state, setState] = useState(connection.current);
  const [status, setStatus] = useState<ConnectionStatus>("online");
  const [now, setNow] = useState(connection.current.serverTime);

  useEffect(() => {
    const pageshow = (event: PageTransitionEvent) => {
      if (event.persisted) location.reload();
    };
    window.addEventListener("pageshow", pageshow);
    const stop = connection.start((next, result) => {
      setState(next);
      setStatus(result);
      setNow(connection.clock.now());
    });
    return () => {
      window.removeEventListener("pageshow", pageshow);
      stop();
    };
  }, [connection]);

  // Do not leave the last frame on screen while the boundary read is in flight.
  const end = state.live && state.live.startsAt + state.live.episode.durationMs;
  const until = end === null ? state.thanksUntil : end + 300_000;
  const live = end !== null && now < end ? state.live : null;
  const thanks = until !== null && now < until;
  const startsAt = state.next?.startsAt ?? nextRegularStart(now);
  const previewAt = state.next && state.next.startsAt - previewWindowMs;
  const boundary = live ? end : thanks ? until : (previewAt ?? startsAt);
  useEffect(() => {
    if (boundary === null || now >= boundary) return;
    const timer = window.setTimeout(
      () => setNow(connection.clock.now()),
      Math.min(2_147_483_647, boundary - connection.clock.now() + 1),
    );
    return () => window.clearTimeout(timer);
  }, [boundary, connection, now]);

  if (status === "denied" || status === "voice" || status === "auth")
    return <Notice message={denialMessages[status]} retry />;
  if (status === "expired")
    return <Notice message="視聴の接続が切れました。もう一度接続してください。" retry />;

  // An explicitly opened archive stays personal, including when a new show starts.
  const archive =
    typeof view === "object"
      ? state.archives.find((item) => edition(item) === view.key)
      : undefined;
  const list = view !== "station" && !archive;
  const episode = view === "station" ? live?.episode : archive;
  const online = status === "online";
  if (episode)
    return (
      <Theater
        key={archive ? edition(archive) : String(live?.startsAt)}
        episode={episode}
        connection={connection}
        broadcast={archive ? null : live}
        clock={connection.clock}
        online={online}
        onAir={!!live}
        toStation={() => navigate("station")}
        toArchives={() => navigate("archives")}
      />
    );

  return (
    <main className="station">
      <header className="bar">
        <img src={seal} width={36} height={36} alt="" />
        <h1>{channel}</h1>
        {!online && <output>再接続中</output>}
        {list ? (
          <button type="button" onClick={() => navigate("station")}>
            <Icon name="back" />
            {live ? "放送中の番組へ" : "放送に戻る"}
          </button>
        ) : (
          <button type="button" onClick={() => navigate("archives")}>
            <Icon name="play" />
            アーカイブ
          </button>
        )}
      </header>
      {list ? (
        <section className="archives">
          <h2>放送アーカイブ</h2>
          {!state.archives.length && <p>過去の放送はまだありません。</p>}
          <ul>
            {state.archives.map((item) => (
              <li key={edition(item)}>
                <button
                  type="button"
                  disabled={!online}
                  onClick={() => navigate({ key: edition(item) })}
                >
                  <span className="thumb">
                    <img src={"/" + item.posterObjectKey} width="480" height="270" alt="" />
                    <span>{formatTime(item.durationMs)}</span>
                  </span>
                  <span>{item.description}</span>
                  <strong>{item.title}</strong>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <Studio
          next={state.next}
          startsAt={startsAt}
          thanks={thanks}
          preview={!thanks && previewAt !== null && now >= previewAt}
        />
      )}
    </main>
  );
}
