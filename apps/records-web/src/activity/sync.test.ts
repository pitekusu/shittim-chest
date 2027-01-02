import { describe, expect, it, vi } from "vitest";
import {
  catchUpMs,
  correction,
  formatTime,
  nextRegularStart,
  pollDelay,
  ServerClock,
  targetMs,
  type Timeline,
} from "./sync";

const episode = {
  title: "Test",
  description: "Example",
  durationMs: 246_000,
  episodeId: "test",
  version: 1,
  posterObjectKey: "assets/test.webp",
  subtitleObjectKey: "assets/test.vtt",
  videoObjectKey: "assets/test.mp4",
};
const live = { startsAt: 1_000, episode };
const playing: Timeline = {
  serverTime: 4_000,
  processingMs: 340,
  live,
  archives: [],
  next: null,
  thanksUntil: null,
};

describe("Activity broadcast", () => {
  it("shows the next Saturday slot between shows even before the programme is registered", () => {
    const first = Date.parse("2027-01-09T22:30:00+09:00");
    const second = Date.parse("2027-01-16T22:30:00+09:00");
    expect(nextRegularStart(Date.parse("2027-01-03T21:23:58+09:00"))).toBe(first);
    expect(nextRegularStart(first - 1)).toBe(first);
    expect(nextRegularStart(first)).toBe(second);
    expect(nextRegularStart(first + 25 * 60_000)).toBe(second);
  });

  it("derives position from a fixed start time and clamps at each edge", () => {
    expect(targetMs(live, 500)).toBe(0);
    expect(targetMs(live, 6250)).toBe(5250);
    expect(formatTime(targetMs(live, 500_000))).toBe("4:06");
  });

  it("checks the timetable at the nearest boundary even if the API was a little early", () => {
    const idle = { ...playing, live: null };
    expect(pollDelay(idle, 4000)).toBe(8000);
    expect(pollDelay({ ...idle, next: { ...episode, startsAt: 5021 } }, 4000)).toBe(1021);
    expect(pollDelay(playing, 4000)).toBe(3000);
    expect(pollDelay(playing, 246_677)).toBe(323);
    expect(pollDelay(playing, 247_019)).toBe(100);
    expect(pollDelay({ ...idle, thanksUntil: 547_000 }, 546_800)).toBe(200);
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

  it("tolerates jitter and keeps natural-pitch corrections bounded before a hard resync", () => {
    expect(correction(-50, false)).toEqual({ seek: false, speed: 1 });
    expect(correction(100, false)).toEqual({ seek: false, speed: 1.02 });
    expect(correction(-300, false)).toEqual({ seek: false, speed: 0.965 });
    expect(correction(361, false)).toEqual({ seek: true, speed: 1 });
    expect(correction(65, true)).toEqual({ seek: true, speed: 1 });
  });

  it("lets a slow decoder render after a seek and realigns immediately after suspension", () => {
    expect(correction(900, false, 50)).toEqual({ seek: false, speed: 1 });
    expect(correction(900, false, 1500)).toEqual({ seek: true, speed: 1 });
    expect(correction(900, true, 50)).toEqual({ seek: true, speed: 1 });
  });

  it("allows for decoding on automatic catch-up without skipping the end or jumping back", () => {
    expect(catchUpMs(5000, 9000, 0)).toBe(5000);
    expect(catchUpMs(5000, 9000, 150)).toBe(5150);
    const target = catchUpMs(5000, 9000, 900);
    expect(target).toBe(5360);
    expect(correction(5000 - target, false).seek).toBe(false);
    expect(correction(5600 - target, false).seek).toBe(false);
    expect(catchUpMs(8990, 9000, 900)).toBe(8995);
  });
});
