// @vitest-environment node

import { expect, test } from "vite-plus/test";
import vite from "vite/package.json";
import vitePlus from "vite-plus/package.json";
import vitest from "vitest/package.json";
import ui from "@vitest/ui/package.json";

// pnpm overrides can otherwise mask a new core requirement in a Vite+ update.
test("the Vite alias resolves to the core requested by Vite+", () => {
  expect(`npm:${vite.name}@${vite.version}`).toBe(vitePlus.dependencies.vite);
});

test("Vitest and its report UI use the same version", () => {
  expect(ui.version).toBe(vitest.version);
});
