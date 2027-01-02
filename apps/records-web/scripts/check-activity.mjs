import { Responses } from "@discord/embedded-app-sdk";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

// Exercise enum defaults and error handling across the SDK's Zod compatibility patch.
const authenticated = {
  access_token: "local",
  user: { username: "viewer", discriminator: "0", id: "1", public_flags: 0 },
  scopes: ["identify", "unknown-scope"],
  expires: "local",
  application: { id: "1", name: "local", description: "" },
};
assert.deepEqual(Responses.AuthenticateResponse.parse(authenticated).scopes, ["identify", -1]);
assert.equal(
  Responses.AuthenticateResponse.safeParse({ ...authenticated, application: null }).success,
  false,
);

const dist = new URL("../dist/", import.meta.url);
const catalog = JSON.parse(
  await readFile(
    new URL("../../../services/records/src/shittim_records/assets/activity.json", import.meta.url),
    "utf8",
  ),
);
const html = await readFile(new URL("activity/index.html", dist), "utf8");
assert.match(html, /<script type="module"[^>]* src="\/assets\/[\w-]+\.js"/);
assert.doesNotMatch(html, /https?:\/\/|__SYSTEM_INFO__|\/api\/v1/);
const [, script] = html.match(/src="\/(assets\/[\w-]+\.js)"/);
const bundle = await readFile(new URL(script, dist), "utf8");
assert.ok(
  !/Failed to parse["']|Missing nonce|console\.(?:error|log|warn)\(/.test(bundle),
  "Activity must not log RPC responses",
);
assert.ok(Array.isArray(catalog.episodes) && catalog.episodes.length);
for (const episode of catalog.episodes) {
  for (const [key, extension] of [
    ["videoObjectKey", "mp4"],
    ["subtitleObjectKey", "vtt"],
    ["posterObjectKey", "webp"],
  ]) {
    assert.match(episode[key], /^assets\/[\w-]+\.(mp4|vtt|webp)$/);
    assert.ok(episode[key].endsWith("." + extension));
    const media = await readFile(new URL(episode[key], dist));
    if (extension === "mp4") {
      assert.equal(createHash("sha256").update(media).digest("hex"), episode.checksum);
    }
    if (extension === "vtt") assert.equal(media.toString("ascii", 0, 6), "WEBVTT");
    if (extension === "webp") assert.equal(media.toString("ascii", 8, 12), "WEBP");
  }
}
console.log("Verified Activity entry and all published episode assets");
