import { writeFileSync } from "node:fs";
import { readSharedSystemInfo } from "../../records-web/scripts/system-info.ts";
import { systemHistory } from "../../records-web/src/data/systemHistory.ts";

const { readPin, models, sourceSha, buildRunId } = readSharedSystemInfo();
const catalog = "apps/records-android/gradle/libs.versions.toml";
const technologies = [
  ["kotlin", "Kotlin", "開発言語"],
  ["compose-bom", "Jetpack Compose", "画面の構築"],
  ["material3", "Material 3", "UIコンポーネント"],
  ["navigation3", "Navigation 3", "画面遷移"],
  ["circuit", "Circuit", "画面の状態管理"],
  ["ktor", "Ktor Client", "API通信"],
  ["room3", "Room", "端末内のデータ保存"],
  ["coil", "Coil", "画像の読み込み"],
  ["work", "WorkManager", "バックグラウンド同期"],
].map(([key, name, purpose]) => {
  const pin = readPin(name, catalog, new RegExp(`^${key}[ \\t]*=[ \\t]*"([^"]+)"`, "m"));
  // The catalog pins the alpha BOM, not an individual Compose UI artifact.
  const version = key === "compose-bom" ? `BOM α ${pin.version}` : pin.version;
  return { ...pin, purpose, version };
});

const history = systemHistory.map(({ updatedAt, summary, sourceUrl }) => {
  const run = sourceUrl?.match(/^https:\/\/github\.com\/pitekusu\/shittim-chest\/actions\/runs\/(\d+)$/);
  if (sourceUrl && !run) throw new Error("Unexpected release link");
  return { updatedAt, summary, runId: run?.[1] };
});
writeFileSync(process.argv[2], JSON.stringify({
  models: models.map(({ name, version, updatedAt }) => ({ name, version, updatedAt })),
  technologies, sourceSha, buildRunId, history,
}));
