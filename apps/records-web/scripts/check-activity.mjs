import { Responses } from "@discord/embedded-app-sdk";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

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
// A private movie or caption file can be renamed to any extension. Check
// the entire distribution once, without holding a full movie in memory.
await assert.rejects(access(new URL("activity-media/", dist)), { code: "ENOENT" });
const hashes = new Map();
for (const entry of await readdir(dist, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const path = join(entry.parentPath, entry.name);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  hashes.set(path, hash.digest("hex"));
}
const published = new Set(hashes.values());
for (const episode of catalog.episodes) {
  const sizes = episode.fragmentSizes;
  if (sizes) {
    assert.ok(Array.isArray(sizes) && sizes.length === 1 + Math.ceil(episode.durationMs / 2000));
    assert.ok(sizes.every((n) => Number.isSafeInteger(n) && n > 0 && n <= 3_500_000));
    assert.equal(episode.videoObjectKey, "activity-media/" + episode.checksum + ".mp4");
  }
  for (const [key, extension] of [
    ["videoObjectKey", "mp4"],
    ["subtitleObjectKey", "vtt"],
    ["posterObjectKey", "webp"],
  ]) {
    assert.ok(episode[key].endsWith("." + extension));
    if (sizes && extension !== "webp") {
      assert.match(episode[key], /^activity-media\/[a-f0-9]{64}\.(mp4|vtt)$/);
      const hash = episode[key].split("/")[1].split(".")[0];
      assert.ok(!published.has(hash), "Private Activity media in Web distribution");
      assert.ok(!bundle.includes(hash));
      continue;
    }
    assert.match(episode[key], /^assets\/[\w-]+\.(mp4|vtt|webp)$/);
    const url = new URL(episode[key], dist);
    if (extension === "mp4") {
      assert.match(episode.checksum, /^[a-f0-9]{64}$/);
      assert.equal(hashes.get(fileURLToPath(url)), episode.checksum);
      continue;
    }
    const media = await readFile(url);
    if (extension === "vtt") assert.equal(media.toString("ascii", 0, 6), "WEBVTT");
    if (extension === "webp") assert.equal(media.toString("ascii", 8, 12), "WEBP");
  }
}
console.log("Verified Activity entry, public assets and private media boundary");
