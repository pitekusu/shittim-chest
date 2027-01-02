export interface Program {
  readonly title: string;
  readonly description: string;
  readonly durationMs: number;
  readonly posterObjectKey: string;
}

export interface Edition {
  readonly episodeId: string;
  readonly version: number;
}

export type Episode = Program &
  Edition &
  (
    | {
        readonly delivery?: never;
        readonly videoObjectKey: string;
        readonly subtitleObjectKey: string;
      }
    | { readonly delivery: "fmp4-v1" }
  );

export interface Broadcast {
  readonly startsAt: number;
  readonly episode: Episode;
}

export interface Timeline {
  readonly serverTime: number;
  readonly processingMs: number;
  readonly next: (Program & { readonly startsAt: number }) | null;
  readonly live: Broadcast | null;
  readonly thanksUntil: number | null;
  readonly archives: readonly Episode[];
}

export function edition(episode: Episode) {
  return episode.episodeId + "/" + episode.version;
}

// Display only. Only the server's timetable can start a broadcast.
const firstRegularStart = Date.parse("2027-01-09T22:30:00+09:00");
const weekMs = 7 * 24 * 60 * 60_000;

export function nextRegularStart(now: number) {
  const elapsedWeeks = Math.floor((now - firstRegularStart) / weekMs);
  return firstRegularStart + Math.max(0, elapsedWeeks + 1) * weekMs;
}

// Use monotonic time on this device. Subtract work at the server before halving the
// remaining round trip. Keep the least congested sample in a small moving window.
export class ServerClock {
  private samples: { offset: number; rtt: number }[] = [];
  private offset = 0;

  observe(state: Timeline, sent: number, received: number) {
    const rtt = Math.max(0, received - sent - state.processingMs);
    this.samples.push({ offset: state.serverTime + rtt / 2 - received, rtt });
    if (this.samples.length > 10) this.samples.shift();
    this.offset = this.samples.reduce((best, sample) =>
      sample.rtt <= best.rtt ? sample : best,
    ).offset;
  }

  now() {
    return performance.now() + this.offset;
  }

  reset() {
    this.samples = [];
  }
}

export function targetMs(live: Broadcast, now: number) {
  return Math.max(0, Math.min(live.episode.durationMs, now - live.startsAt));
}

// Refresh at the programme boundaries. No host commands to propagate between
// viewers, so the other reads only calibrate time and keep admission current.
export function pollDelay(state: Timeline, now: number) {
  const boundary = state.live
    ? state.live.startsAt + state.live.episode.durationMs
    : (state.thanksUntil ?? state.next?.startsAt ?? Infinity);
  return Math.max(100, Math.min(boundary - now, state.live ? 3_000 : 8_000));
}

const driftLimitMs = 360;

export function correction(differenceMs: number, force: boolean, sinceSeekMs = Infinity) {
  const error = Math.abs(differenceMs);
  if (error > (force ? 45 : driftLimitMs)) {
    // A slow decoder can still be behind when seeked fires. Give it time to show
    // frames before another automatic jump. A return from suspension always realigns.
    return { seek: force || sinceSeekMs >= 1500, speed: 1 };
  }
  if (error < 80) return { seek: false, speed: 1 };
  return { seek: false, speed: 1 + Math.max(-0.035, Math.min(0.035, differenceMs / 5000)) };
}

// A seek freezes the media clock while the shared timeline keeps moving. On an
// automatic catch-up, allow for the last decode, bounded so that even an instant
// seek won't force a jump back. Never seek past the last frames of the episode.
export function catchUpMs(target: number, duration: number, previousSeekMs: number) {
  return target + Math.min(previousSeekMs, driftLimitMs, (duration - target) / 2);
}

export function formatTime(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}
