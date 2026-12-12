import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { SystemInfo } from "../src/systemInfo";

const repo = "pitekusu/shittim-chest";
const root = resolve(import.meta.dirname, "../../..");
const webPackage = "apps/records-web/package.json";
const policyPath = "src/shittim_chest/application/generation_policy.py";

function git(...args: string[]): string | null {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : null;
}

// Each expression ends on the pin itself so unrelated edits to the same file
// do not change its displayed update date.
const packagePins: [name: string, path: string, pattern: RegExp][] = [
  ["React", webPackage, /^\s*"react": "([^"]+)"/m],
  ["TypeScript", webPackage, /^\s*"typescript": "([^"]+)"/m],
  ["Vite+", webPackage, /^\s*"vite-plus": "([^"]+)"/m],
  ["OpenAI SDK", "uv.lock", /^name = "openai"\r?\nversion = "([^"]+)"/m],
  ["discord.py", "uv.lock", /^name = "discord-py"\r?\nversion = "([^"]+)"/m],
  ["AWS CDK", "package.json", /^\s*"aws-cdk-lib": "([^"]+)"/m],
];

function pinDate(path: string, line: number, shallow: boolean): string | null {
  const blame = git("blame", "-w", "--line-porcelain", "-L", `${line},${line}`, "--", path);
  // A shallow boundary and a locally edited line have no known adoption date.
  if (!blame || /^0{40} /.test(blame) || (shallow && /^boundary$/m.test(blame))) return null;
  const timestamp = /^committer-time (\d+)$/m.exec(blame)?.[1];
  return timestamp ? new Date(Number(timestamp) * 1000).toISOString() : null;
}

// Both clients use the same service models and release metadata. Each reads its own dependencies.
export function readSharedSystemInfo() {
  const sourceSha = git("rev-parse", "--verify", "HEAD");
  const shallow = git("rev-parse", "--is-shallow-repository") === "true";
  function readPin(name: string, path: string, pattern: RegExp) {
    const file = readFileSync(resolve(root, path), "utf8");
    const match = pattern.exec(file);
    if (!match) throw new Error(`Missing ${name} version in ${path}`);
    const line = file.slice(0, match.index + match[0].length).split("\n").length;
    return { name, version: match[1], updatedAt: sourceSha ? pinDate(path, line, shallow) : null };
  }
  const policy = readPin(
    "PRODUCTION_POLICY",
    policyPath,
    /^PRODUCTION_POLICY: Final = ([A-Z][A-Z0-9_]*)$/m,
  );
  const model = readPin(
    "討論モデル",
    policyPath,
    new RegExp(
      `^${policy.version}: Final = _policy\\(\\s*GenerationPolicyId\\.\\w+,\\s*"([^"]+)"`,
      "m",
    ),
  );
  // Switching to an existing policy also changes the active model's adoption date.
  const modelUpdatedAt =
    model.updatedAt && policy.updatedAt ? [model.updatedAt, policy.updatedAt].sort()[1] : null;
  const runId = process.env.GITHUB_RUN_ID ?? "";
  return {
    readPin,
    models: [
      { ...model, updatedAt: modelUpdatedAt, modelKind: "debate" },
      {
        ...readPin(
          "画像生成モデル",
          "src/shittim_chest/adapters/openai/student_gacha.py",
          /^IMAGE_MODEL: Final = "([^"]+)"$/m,
        ),
        modelKind: "image",
      },
    ] satisfies SystemInfo["components"],
    repositoryUrl: `https://github.com/${repo}`,
    sourceSha,
    buildRunId:
      process.env.GITHUB_REPOSITORY === repo &&
      process.env.GITHUB_SHA === sourceSha &&
      /^\d+$/.test(runId)
        ? runId
        : null,
  };
}

export function readSystemInfo(): SystemInfo {
  const { readPin, models, ...release } = readSharedSystemInfo();
  return {
    components: [
      readPin("Node.js", ".node-version", /^(\S+)/),
      {
        ...readPin(
          "Python",
          "container-policy.json",
          /^\s*"runtime_tag": "(\d+\.\d+\.\d+)-[^"]+"/m,
        ),
        primaryLabel: "討論用",
        supplement: readPin("ビルド用", ".python-version", /^(\S+)/),
      },
      ...packagePins.map((pin) => readPin(...pin)),
      ...models,
    ],
    ...release,
  };
}
