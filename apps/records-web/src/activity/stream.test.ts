import { expect, it } from "vitest";
import { captionCues } from "./stream";

function read(track: string) {
  return captionCues(new TextEncoder().encode(track).buffer);
}

it("reads the private WebVTT profile, preserving the text of short and long cues", () => {
  const track =
    "WEBVTT\n\n00:09.004 --> 01:00.020\nこんにちは\n２行目\n\n00:01:00.020 --> 00:18:53.991\n&lt; &amp; &gt;\n";
  expect(read(track.replaceAll("\n", "\r\n"))).toEqual([
    { start: 9.004, end: 60.02, value: "こんにちは\n２行目" },
    { start: 60.02, end: 1133.991, value: "< & >" },
  ]);
});

it("rejects incomplete, overlapping or unsupported caption records", () => {
  for (const track of [
    "subtitle",
    "WEBVTT\n\n00:00.000 --> 01:00.000\n",
    "WEBVTT\n\n01:60.000 --> 02:00.000\ntext",
    "WEBVTT\n\n00:00.000 --> 00:03.000\n1\n\n00:02.000 --> 00:04.000\n2",
    "WEBVTT\n\n00:00.000 --> 00:01.000 line:10%\ntext",
  ])
    expect(() => read(track)).toThrow(/Invalid TV caption/);
});
