import { type Connection, RequestFailure } from "./connection";
import type { Edition } from "./sync";

// fmp4-v1 has a closed GOP every 120 frames at 60 fps and multiplexed AAC-LC.
// Only the authenticated API knows the object paths and byte ranges.
const codec = 'video/mp4; codecs="avc1.64002a,mp4a.40.2"';
const seconds = 2;
// Multiplexed AAC can begin just before its GOP's first video frame.
const lead = 0.08;

function sourceClass() {
  const client = window as Window & { ManagedMediaSource?: typeof MediaSource };
  return [globalThis.MediaSource, client.ManagedMediaSource].find((ctor) =>
    ctor?.isTypeSupported(codec),
  );
}

export function supportsStream() {
  return Boolean(sourceClass());
}

type Part = number | "init" | "captions";

async function read(
  connection: Connection,
  edition: Edition,
  part: Part,
  signal: AbortSignal,
): Promise<ArrayBuffer> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await connection.media(edition, part, signal);
    } catch (error) {
      signal.throwIfAborted();
      // A fetch can detect an outage before the next state poll. Let the
      // connection own reconnection, including rechecking Discord membership.
      if (
        (attempt === 0 && error instanceof TypeError) ||
        (error instanceof RequestFailure && (error.status === 401 || error.status === 403))
      )
        connection.refresh();
      if (
        attempt >= 3 ||
        (error instanceof RequestFailure && [400, 403, 404].includes(error.status))
      )
        throw error;
      const retry = error instanceof RequestFailure ? error.retryMs : 0;
      await new Promise((resolve) => setTimeout(resolve, Math.max(400 * 2 ** attempt, retry)));
    }
  }
}

function update(buffer: SourceBuffer, signal: AbortSignal, run: () => void) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    function finish(event: Event) {
      buffer.removeEventListener("updateend", finish);
      buffer.removeEventListener("error", finish);
      signal.removeEventListener("abort", finish);
      if (event.type === "updateend") resolve();
      else reject(new Error("TV buffer interrupted"));
    }
    run();
    buffer.addEventListener("updateend", finish);
    buffer.addEventListener("error", finish);
    signal.addEventListener("abort", finish);
  });
}

export function bufferedAt(ranges: TimeRanges, instant: number) {
  for (let i = 0; i < ranges.length; i++) {
    if (ranges.start(i) <= instant && instant < ranges.end(i)) return true;
  }
  return false;
}

export function openStream(
  video: HTMLVideoElement,
  connection: Connection,
  edition: Edition,
  durationMs: number,
  startsAt: number | undefined,
  failed: () => void,
) {
  const Source = sourceClass();
  if (!Source) return;
  const source = new Source();
  const url = URL.createObjectURL(source);
  const controller = new AbortController();
  const { signal } = controller;
  window.addEventListener("pagehide", () => controller.abort(), { signal });
  const duration = durationMs / 1000;
  const count = Math.ceil(duration / seconds);
  let buffer: SourceBuffer | undefined;
  let busy = false;
  let streaming = true;
  const cursor = () => {
    const time =
      startsAt === undefined ? video.currentTime : (connection.clock.now() - startsAt) / 1000;
    return Math.min(duration, Math.max(0, time));
  };

  async function fill() {
    if (busy || !streaming || signal.aborted || source.readyState === "closed") return;
    busy = true;
    try {
      // A seek back from the end can reopen a MediaSource. Reuse the init segment.
      if (!buffer) {
        const init = await read(connection, edition, "init", signal);
        signal.throwIfAborted();
        const first = source.addSourceBuffer(codec);
        await update(first, signal, () => first.appendBuffer(init));
        source.duration = duration;
        buffer = first;
      }
      const active = buffer;
      let previous = -1;
      let evictions = 0;
      while (!signal.aborted && streaming) {
        const now = cursor();
        const ranges = active.buffered;
        // Keep complete GOPs on both sides. Cutting inside a fragment can leave
        // its first half buffered while seeking into its second half stalls.
        if (ranges.length && ranges.start(0) < now - 20) {
          if (++evictions > 3) throw new Error("TV buffer could not evict old samples");
          const end = Math.floor((now - 14) / seconds) * seconds - lead;
          await update(active, signal, () => active.remove(0, end));
          continue;
        }
        if (ranges.length && ranges.end(ranges.length - 1) > now + 22) {
          if (++evictions > 3) throw new Error("TV buffer could not evict future samples");
          const start = Math.ceil((now + 16) / seconds) * seconds;
          await update(active, signal, () => active.remove(start, duration + 1));
          continue;
        }
        evictions = 0;
        // Include the previous GOP on an exact boundary: AAC frames need not
        // finish on a video frame. Check real ranges (mobile can evict data).
        let next = Math.max(0, Math.floor((now - lead) / seconds));
        const last = Math.min(count, Math.ceil((now + 12) / seconds));
        while (next < last && bufferedAt(ranges, Math.min(duration - 0.001, next * seconds + 0.5)))
          next++;
        if (next === last) {
          if (last === count && source.readyState === "open") source.endOfStream();
          break;
        }
        if (next === previous) throw new Error("TV fragment has no playable samples");
        const data = await read(connection, edition, next, signal);
        // A seek or live resync can move the window while a request is in flight.
        const delta = next * seconds - cursor();
        if (delta < -seconds - 0.1 || delta > 12) continue;
        await update(active, signal, () => active.appendBuffer(data));
        previous = next;
      }
    } catch {
      if (!signal.aborted) {
        controller.abort();
        failed();
      }
    } finally {
      busy = false;
    }
  }

  const pump = () => void fill();
  source.addEventListener("sourceopen", pump, { signal });
  source.addEventListener(
    "startstreaming",
    () => {
      streaming = true;
      pump();
    },
    { signal },
  );
  source.addEventListener(
    "endstreaming",
    () => {
      streaming = false;
    },
    { signal },
  );
  for (const event of ["timeupdate", "seeking", "waiting", "playing"]) {
    video.addEventListener(event, pump, { signal });
  }
  video.src = url;
  return () => {
    controller.abort();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  };
}

// WebKit rejects blob: URLs as <track> sources even with media-src blob:.
// Our private profile contains only ordered, plain-text WebVTT cues. Keep
// native cue timing and seeking, without making another network request.
export function captionCues(data: ArrayBuffer) {
  const time = (value: string) => {
    const match = /^(?:(\d{2}):)?([0-5]\d):([0-5]\d\.\d{3})$/.exec(value);
    if (!match) throw new Error("Invalid TV caption time");
    return Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  };
  const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
  const [header, ...blocks] = text.replaceAll("\r\n", "\n").trimEnd().split("\n\n");
  if (header !== "WEBVTT" || !blocks.length) throw new Error("Invalid TV caption header");
  let previous = 0;
  return blocks.map((block) => {
    const [interval, ...lines] = block.split("\n");
    const [start, end, extra] = interval.split(" --> ").map(time);
    if (!(previous <= start && start < end) || extra !== undefined || !lines.length)
      throw new Error("Invalid TV caption");
    previous = end;
    const value = lines
      .join("\n")
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&amp;", "&");
    return { start, end, value };
  });
}

export function loadCaptions(
  track: TextTrack,
  connection: Connection,
  edition: Edition,
  failed: () => void,
) {
  const controller = new AbortController();
  window.addEventListener("pagehide", () => controller.abort(), { signal: controller.signal });
  const added: VTTCue[] = [];
  void read(connection, edition, "captions", controller.signal)
    .then((data) => {
      if (controller.signal.aborted) return;
      for (const { start, end, value } of captionCues(data)) {
        const cue = new VTTCue(start, end, value);
        track.addCue(cue);
        added.push(cue);
      }
    })
    .catch(() => {
      if (!controller.signal.aborted) failed();
    });
  return () => {
    controller.abort();
    for (const cue of added) if (cue.track === track) track.removeCue(cue);
  };
}
