export interface Timeline {
  readonly playbackState: "waiting" | "playing" | "paused" | "ended";
  readonly anchorPosition: number;
  readonly anchorServerTime: number;
  readonly revision: number;
  readonly serverTime: number;
  readonly processingMs: number;
  readonly viewerCount: number;
  readonly hostSeat: number;
  readonly seat: number;
}

export interface Episode {
  readonly title: string;
  readonly description: string;
  readonly durationMs: number;
  readonly videoObjectKey: string;
  readonly subtitleObjectKey: string;
  readonly posterObjectKey: string;
}

export type Action = "play" | "pause" | "restart" | "seek";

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

export function newer(state: Timeline, next: Timeline) {
  return (
    next.revision > state.revision ||
    (next.revision === state.revision && next.serverTime > state.serverTime)
  );
}

export function targetMs(state: Timeline, now: number, duration: number) {
  const elapsed = state.playbackState === "playing" ? Math.max(0, now - state.anchorServerTime) : 0;
  return Math.min(duration, state.anchorPosition + elapsed);
}

const driftLimitMs = 360;

export function correction(
  differenceMs: number,
  playing: boolean,
  force: boolean,
  sinceSeekMs = Infinity,
) {
  const error = Math.abs(differenceMs);
  if (error > (force || !playing ? 45 : driftLimitMs)) {
    // A slow decoder can still be behind when seeked fires. Give it time to show
    // frames before another automatic jump. Explicit commands always take priority.
    return { seek: force || !playing || sinceSeekMs >= 1500, speed: 1 };
  }
  if (!playing || error < 80) return { seek: false, speed: 1 };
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
