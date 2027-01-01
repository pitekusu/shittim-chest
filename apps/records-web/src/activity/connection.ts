import { DiscordSDK } from "@discord/embedded-app-sdk";
import { type Action, type Episode, type Timeline, newer, ServerClock } from "./sync";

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

async function post(path: string, data: object, timeout = 6_000) {
  const response = await fetch("./api/" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(timeout),
    body: JSON.stringify(data),
  });
  if (!response.ok) {
    const seconds = Number(response.headers.get("retry-after"));
    // Older token endpoints return an empty denial before any voice check.
    if (path === "token" && [400, 401, 403].includes(response.status))
      throw new RequestFailure(403, 0, "auth");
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

async function authenticate(sdk: DiscordSDK) {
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
  // The first exchange can include a cold Lambda start. Keep normal state polls short.
  const { accessToken } = await post("token", { code, verifier }, 12_000);
  if (typeof accessToken !== "string" || !accessToken) return authorizationFailed();
  const auth = await sdk.commands
    .authenticate({ access_token: accessToken })
    .catch(authorizationFailed);
  if (auth.application.id !== sdk.clientId) return authorizationFailed();
  return accessToken;
}

function timeline(value: Record<string, unknown>): Timeline {
  const fields = [
    "anchorPosition",
    "anchorServerTime",
    "revision",
    "serverTime",
    "processingMs",
    "viewerCount",
    "seat",
    "hostSeat",
  ];
  if (
    !fields.every((key) => Number.isSafeInteger(value[key]) && Number(value[key]) >= 0) ||
    !["waiting", "playing", "paused", "ended"].includes(String(value.playbackState))
  ) {
    throw new Error("Invalid timeline");
  }
  return value as unknown as Timeline;
}

function episode(value: unknown): Episode {
  if (!value || typeof value !== "object") throw new Error("Missing episode");
  const item = value as Episode;
  if (
    typeof item.title !== "string" ||
    typeof item.description !== "string" ||
    !Number.isSafeInteger(item.durationMs) ||
    item.durationMs < 1 ||
    item.durationMs > 1_200_000 ||
    !/^assets\/[\w-]+\.mp4$/.test(item.videoObjectKey) ||
    !/^assets\/[\w-]+\.vtt$/.test(item.subtitleObjectKey) ||
    !/^assets\/[\w-]+\.webp$/.test(item.posterObjectKey)
  )
    throw new Error("Invalid episode");
  return item;
}

async function join(sdk: DiscordSDK) {
  const instanceId = sdk.instanceId;
  const accessToken = await Promise.race([
    authenticate(sdk),
    new Promise<never>((_, reject) => setTimeout(() => reject(new RequestFailure(408)), 120_000)),
  ]);
  const sent = performance.now();
  const result = await post("join", { instanceId, accessToken }, 10_000);
  if (typeof result.token !== "string") throw new RequestFailure(403);
  return {
    session: { instanceId, token: result.token },
    episode: episode(result.episode),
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
  const { session, episode, state, sent } = await join(sdk);
  const clock = new ServerClock();
  clock.observe(state, sent, performance.now());
  return new Party(sdk, session, episode, clock, state);
}

export type ConnectionStatus = "online" | "reconnecting" | Denial | "expired";

// Poll and control responses may cross in flight. Never optimistically advance
// a revision and never replay a command after an ambiguous network failure.
export class Party {
  private timer = 0;
  private stopped = false;
  private failures = 0;
  private retryAfter = 0;
  private renewing = false;
  private lastRenewal = -Infinity;
  // Wall time includes suspension on mobile. Playback timing stays monotonic.
  private lastSuccess = Date.now();
  private polling = false;
  private report: (state: Timeline, status: ConnectionStatus) => void = () => {};

  constructor(
    private readonly sdk: DiscordSDK,
    private session: { instanceId: string; token: string },
    readonly episode: Episode,
    readonly clock: ServerClock,
    private state: Timeline,
  ) {}

  get current() {
    return this.state;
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

  async control(action: Action, positionMs?: number) {
    if (
      !this.stopped &&
      performance.now() >= this.retryAfter &&
      this.state.seat === this.state.hostSeat
    ) {
      return this.send("control", { action, revision: this.state.revision, positionMs });
    }
    return false;
  }

  refresh = () => {
    if (!document.hidden && !this.stopped) {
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
    const sent = performance.now();
    await this.send("state", {});
    this.polling = false;
    if (this.stopped) return;
    // Leave headroom for control and join requests as the room grows.
    const interval = document.hidden ? 4000 : Math.max(420, this.state.viewerCount * 16);
    this.schedule(
      this.failures
        ? Math.min(8000, 500 * 2 ** Math.min(4, this.failures - 1))
        : Math.max(80, interval - (performance.now() - sent)),
    );
  }

  private async renew() {
    this.renewing = true;
    this.lastRenewal = Date.now();
    this.report(this.state, "reconnecting");
    try {
      // The old credential is never replayed after expiry. Discord must prove both
      // identity and current participation again, even after a suspended WebView.
      const next = await join(this.sdk);
      if (this.stopped) return;
      if (next.episode.videoObjectKey !== this.episode.videoObjectKey)
        throw new RequestFailure(410);
      this.session = next.session;
      this.state = next.state;
      this.clock.reset();
      this.lastSuccess = Date.now();
      this.clock.observe(next.state, next.sent, performance.now());
      this.failures = 0;
      this.report(next.state, "online");
      this.schedule(420);
    } catch (error) {
      if (this.stopped) return;
      this.stop();
      this.report(this.state, denial(error) ?? "expired");
    } finally {
      this.renewing = false;
    }
  }

  private async send(path: "control" | "state", data: object) {
    if (this.renewing) return false;
    const sent = performance.now();
    const session = this.session;
    try {
      const next = timeline(await post(path, { ...session, ...data }));
      if (this.stopped || session !== this.session || this.renewing || !newer(this.state, next))
        return false;
      this.lastSuccess = Date.now();
      this.clock.observe(next, sent, performance.now());
      this.state = next;
      this.failures = 0;
      this.report(next, "online");
      return true;
    } catch (error) {
      if (this.stopped || session !== this.session || this.renewing) return false;
      const code = error instanceof RequestFailure ? error.status : 0;
      if (error instanceof RequestFailure && error.retryMs) {
        this.retryAfter = performance.now() + error.retryMs;
        this.report(this.state, "reconnecting");
        this.schedule(error.retryMs);
        return false;
      }
      const stale = Date.now() - this.lastSuccess >= 30_000;
      if ((code === 401 || (code === 403 && stale)) && Date.now() - this.lastRenewal > 30_000) {
        await this.renew();
      } else if (code === 401 || code === 403 || code === 410) {
        this.stop();
        this.report(this.state, denial(error) ?? "expired");
      } else if (code === 409 || (path === "control" && code === 429)) {
        this.schedule(0);
      } else {
        this.failures++;
        this.report(this.state, "reconnecting");
      }
      return false;
    }
  }
}
