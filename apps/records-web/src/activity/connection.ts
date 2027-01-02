import { DiscordSDK } from "@discord/embedded-app-sdk";
import {
  type Edition,
  type Episode,
  type Program,
  type Timeline,
  pollDelay,
  ServerClock,
} from "./sync";

type Denial = "auth" | "voice" | "denied";

export class RequestFailure extends Error {
  constructor(
    readonly status: number,
    readonly retryMs = 0,
    readonly reason: Denial = "denied",
  ) {
    super("Activity unavailable");
  }
}

export function denial(error: unknown) {
  return error instanceof RequestFailure && error.status === 403 ? error.reason : undefined;
}

async function request(path: string, data: object, signal: AbortSignal) {
  const response = await fetch("./api/" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    signal,
    body: JSON.stringify(data),
  });
  if (!response.ok) {
    const seconds = Number(response.headers.get("retry-after"));
    if (response.status === 403) {
      const body: unknown = await response.json().catch(() => null);
      if (
        body &&
        typeof body === "object" &&
        "reason" in body &&
        (body.reason === "auth" || body.reason === "voice")
      )
        throw new RequestFailure(403, 0, body.reason);
    }
    throw new RequestFailure(
      response.status,
      Number.isSafeInteger(seconds) && seconds > 0 ? seconds * 1000 : 0,
    );
  }
  return response;
}

async function post(path: string, data: object, timeout = 6_000) {
  const response = await request(path, data, AbortSignal.timeout(timeout));
  const value: unknown = await response.json();
  if (!value || typeof value !== "object") throw new Error("Invalid response");
  return value as Record<string, unknown>;
}

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function authorizationFailed(): never {
  throw new RequestFailure(403, 0, "auth");
}

async function authorize(sdk: DiscordSDK) {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const { code } = await sdk.commands
    .authorize({
      client_id: sdk.clientId,
      response_type: "code",
      prompt: "none",
      scope: ["identify"],
      code_challenge_method: "S256",
      code_challenge: base64url(new Uint8Array(hash)),
    })
    .catch(authorizationFailed);
  if (!code) return authorizationFailed();
  return { code, verifier };
}

function validProgram(value: unknown): value is Program {
  if (!value || typeof value !== "object") return false;
  const item = value as Program;
  return (
    typeof item.title === "string" &&
    item.title.length > 0 &&
    item.title.length <= 80 &&
    typeof item.description === "string" &&
    item.description.length > 0 &&
    item.description.length <= 160 &&
    Number.isSafeInteger(item.durationMs) &&
    item.durationMs > 0 &&
    item.durationMs <= 1_200_000 &&
    typeof item.posterObjectKey === "string" &&
    /^assets\/[\w-]+\.webp$/.test(item.posterObjectKey)
  );
}

function validEpisode(value: unknown): value is Episode {
  if (!validProgram(value)) return false;
  const item = value as Episode;
  if (
    typeof item.episodeId !== "string" ||
    !/^[a-z0-9-]{1,64}$/.test(item.episodeId) ||
    !Number.isSafeInteger(item.version) ||
    item.version < 1
  )
    return false;
  if (item.delivery === "fmp4-v1")
    return !("videoObjectKey" in item) && !("subtitleObjectKey" in item);
  return (
    item.delivery === undefined &&
    typeof item.videoObjectKey === "string" &&
    /^assets\/[\w-]+\.mp4$/.test(item.videoObjectKey) &&
    typeof item.subtitleObjectKey === "string" &&
    /^assets\/[\w-]+\.vtt$/.test(item.subtitleObjectKey)
  );
}

export function timeline(response: Record<string, unknown>) {
  const state = response as unknown as Timeline;
  const { live, next, thanksUntil, archives, serverTime, processingMs } = state;
  if (
    !Number.isSafeInteger(serverTime) ||
    serverTime <= 0 ||
    !Number.isSafeInteger(processingMs) ||
    processingMs < 0 ||
    (live !== null &&
      (!live ||
        !Number.isSafeInteger(live.startsAt) ||
        !validEpisode(live.episode) ||
        // A live private programme can open with a short, timed poster.
        live.startsAt - serverTime > (live.episode.delivery ? 4_000 : 0) ||
        serverTime >= live.startsAt + live.episode.durationMs)) ||
    (next !== null &&
      (!validProgram(next) ||
        !Number.isSafeInteger(next.startsAt) ||
        next.startsAt <= serverTime)) ||
    (thanksUntil !== null &&
      (live || !Number.isSafeInteger(thanksUntil) || thanksUntil <= serverTime)) ||
    !Array.isArray(archives) ||
    !archives.every(validEpisode)
  )
    throw new Error("Invalid programme");
  return state;
}

async function join(sdk: DiscordSDK) {
  const instanceId = sdk.instanceId;
  const grant = await Promise.race([
    authorize(sdk),
    new Promise<never>((_, reject) => setTimeout(() => reject(new RequestFailure(408)), 120_000)),
  ]);
  const sent = performance.now();
  // We use no privileged SDK commands. The server verifies the user, instance and
  // launch channel in one request, keeping Discord tokens out of the iframe.
  const result = await post("join", { instanceId, ...grant }, 15_000);
  if (typeof result.token !== "string") throw new RequestFailure(403);
  return {
    session: { instanceId, token: result.token },
    state: timeline(result),
    sent,
  };
}

export function directVisit() {
  return window.parent === window && !window.opener;
}

export async function connect() {
  // Discord hosts each embedded app on <client ID>.discordsays.com. The hostname
  // routes RPC only. The API verifies the application and member independently.
  const [clientId] = location.hostname.split(".");
  if (directVisit()) throw new RequestFailure(403);
  const sdk = new DiscordSDK(clientId, { disableConsoleLogOverride: true });
  await Promise.race([
    sdk.ready(),
    new Promise<never>((_, reject) => setTimeout(() => reject(new RequestFailure(408)), 12_000)),
  ]);
  const { session, state, sent } = await join(sdk);
  const clock = new ServerClock();
  clock.observe(state, sent, performance.now());
  return new Connection(sdk, session, clock, state);
}

export type ConnectionStatus = "online" | "reconnecting" | Denial | "expired";

// Only one clock read in flight. A media read cannot change the broadcast clock.
export class Connection {
  private timer = 0;
  private stopped = false;
  private failures = 0;
  private retryAfter = 0;
  private lastRenewal = -Infinity;
  // Wall time includes suspension on mobile. Playback timing stays monotonic.
  private lastSuccess = Date.now();
  private polling = false;
  private refreshPending = false;
  private report: (state: Timeline, status: ConnectionStatus) => void = () => {};

  constructor(
    private readonly sdk: DiscordSDK,
    private session: { instanceId: string; token: string },
    readonly clock: ServerClock,
    private state: Timeline,
  ) {}

  get current() {
    return this.state;
  }

  async media(edition: Edition, part: number | "init" | "captions", signal: AbortSignal) {
    const response = await request(
      "media",
      { ...this.session, edition, part },
      AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    );
    const type = part === "captions" ? "text/vtt" : "video/mp4";
    if (response.headers.get("content-type")?.split(";")[0] !== type)
      throw new Error("Unexpected TV media");
    return response.arrayBuffer();
  }

  start(report: typeof this.report) {
    this.report = report;
    this.stopped = false;
    this.schedule(0);
    window.addEventListener("pagehide", this.leave);
    window.addEventListener("online", this.refresh);
    document.addEventListener("visibilitychange", this.refresh);
    return () => {
      this.stop();
      window.removeEventListener("pagehide", this.leave);
      window.removeEventListener("online", this.refresh);
      document.removeEventListener("visibilitychange", this.refresh);
    };
  }

  refresh = () => {
    if (!document.hidden && !this.stopped) {
      if (this.polling) {
        this.refreshPending = true;
        return;
      }
      this.clock.reset();
      this.schedule(0);
    }
  };

  private leave = () => {
    if (this.stopped) return;
    this.stop();
    void fetch("./api/leave", {
      method: "POST",
      keepalive: true,
      credentials: "omit",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(this.session),
    }).catch(() => {});
  };

  private stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private schedule(ms: number) {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(
      () => void this.poll(),
      Math.max(ms, this.retryAfter - performance.now()),
    );
  }

  private async poll() {
    if (this.stopped || this.polling) return;
    this.polling = true;
    try {
      const sent = performance.now();
      const next = timeline(await post("state", this.session));
      if (this.stopped) return;
      this.accept(next, sent);
    } catch (error) {
      if (this.stopped) return;
      const code = error instanceof RequestFailure ? error.status : 0;
      const stale = Date.now() - this.lastSuccess >= 30_000;
      if ((code === 401 || (code === 403 && stale)) && Date.now() - this.lastRenewal > 30_000) {
        await this.renew();
      } else if (code === 401 || code === 403 || code === 410 || stale) {
        this.stop();
        this.report(this.state, denial(error) ?? "expired");
      } else {
        this.failures++;
        if (error instanceof RequestFailure && error.retryMs)
          this.retryAfter = performance.now() + error.retryMs;
        this.report(this.state, "reconnecting");
      }
    } finally {
      this.polling = false;
      if (!this.stopped && this.refreshPending) {
        this.refreshPending = false;
        this.clock.reset();
        this.schedule(0);
      } else if (!this.stopped)
        this.schedule(
          this.failures
            ? Math.min(8000, 500 * 2 ** Math.min(4, this.failures - 1))
            : pollDelay(this.state, this.clock.now()),
        );
    }
  }

  private accept(next: Timeline, sent: number) {
    this.lastSuccess = Date.now();
    this.clock.observe(next, sent, performance.now());
    this.state = next;
    this.failures = 0;
    this.report(next, "online");
  }

  private async renew() {
    this.lastRenewal = Date.now();
    this.report(this.state, "reconnecting");
    try {
      // Renewal verifies the same Discord user and launch again after suspension.
      const next = await join(this.sdk);
      if (this.stopped) return;
      this.session = next.session;
      this.clock.reset();
      this.accept(next.state, next.sent);
    } catch (error) {
      this.stop();
      this.report(this.state, denial(error) ?? "expired");
    }
  }
}
