import { describe, expect, it, vi } from "vitest";

import {
  catchUpMs,
  correction,
  formatTime,
  newer,
  ServerClock,
  targetMs,
  type Timeline,
} from "./sync";

const playing: Timeline = {
  playbackState: "playing",
  anchorPosition: 8_000,
  anchorServerTime: 1_000,
  serverTime: 4_000,
  processingMs: 340,
  revision: 5,
  hostSeat: 1,
  seat: 2,
  viewerCount: 2,
};

describe("Activity playback", () => {
  it("clamps to the anchor and the real end, with no drift during a pause", () => {
    expect(targetMs(playing, 500, 246000)).toBe(8_000);
    expect(targetMs(playing, 6_250, 246000)).toBe(13_250);
    expect(targetMs({ ...playing, playbackState: "paused" }, 6_250, 246000)).toBe(8_000);
    expect(formatTime(targetMs(playing, 500_000, 246000))).toBe("4:06");
  });

  it("estimates network time independently of device epoch and request processing", () => {
    const clock = new ServerClock();
    using _timer = vi.spyOn(performance, "now").mockReturnValue(10_900);
    clock.observe(playing, 10000, 10420);
    expect(clock.now()).toBe(4520);
    clock.observe({ ...playing, serverTime: 4350 }, 10100, 10900);
    expect(clock.now()).toBe(4520);
    clock.reset();
    clock.observe({ ...playing, serverTime: 5000 }, 10460, 10900);
    expect(clock.now()).toBe(5050);
  });

  it("prefers a new revision to timestamps, and ignores reordered replies and duplicates", () => {
    expect(newer(playing, { ...playing, revision: 6, serverTime: 3990 })).toBe(true);
    expect(newer(playing, { ...playing, revision: 4, serverTime: 4010 })).toBe(false);
    expect(newer(playing, playing)).toBe(false);
    expect(newer(playing, { ...playing, serverTime: 3999 })).toBe(false);
    expect(newer(playing, { ...playing, serverTime: 4100 })).toBe(true);
  });

  it("tolerates jitter and keeps natural-pitch corrections bounded before a hard resync", () => {
    expect(correction(-50, true, false)).toEqual({ seek: false, speed: 1 });
    expect(correction(100, true, false)).toEqual({ seek: false, speed: 1.02 });
    expect(correction(-300, true, false)).toEqual({ seek: false, speed: 0.965 });
    expect(correction(361, true, false)).toEqual({ seek: true, speed: 1 });
    expect(correction(65, false, false)).toEqual({ seek: true, speed: 1 });
    expect(correction(65, true, true)).toEqual({ seek: true, speed: 1 });
  });

  it("lets a slow decoder render after a seek while accepting new user commands", () => {
    expect(correction(900, true, false, 50)).toEqual({ seek: false, speed: 1 });
    expect(correction(900, true, false, 1500)).toEqual({ seek: true, speed: 1 });
    expect(correction(900, true, true, 50)).toEqual({ seek: true, speed: 1 });
    expect(correction(-900, false, false, 50)).toEqual({ seek: true, speed: 1 });
  });

  it("allows for decoding on automatic catch-up without skipping the end or jumping back", () => {
    expect(catchUpMs(5000, 9000, 0)).toBe(5000);
    expect(catchUpMs(5000, 9000, 150)).toBe(5150);
    const target = catchUpMs(5000, 9000, 900);
    expect(target).toBe(5360);
    expect(correction(5000 - target, true, false).seek).toBe(false);
    expect(correction(5600 - target, true, false).seek).toBe(false);
    expect(catchUpMs(8990, 9000, 900)).toBe(8995);
  });
});
