import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { defineConfig } from "vite-plus";
import { configDefaults } from "vitest/config";

import { assertGeneratedValidatorCurrent } from "./scripts/generate-contract-validator.mjs";
import { codeSplittingModuleOwnershipGuard } from "./scripts/code-splitting-guard";
import { readSystemInfo } from "./scripts/system-info";

assertGeneratedValidatorCurrent();

export default defineConfig({
  define: { __SYSTEM_INFO__: JSON.stringify(readSystemInfo()) },
  plugins: [react(), codeSplittingModuleOwnershipGuard()],
  build: {
    // The gallery uses native Map upsert methods.
    target: ["chrome145", "edge145", "firefox144", "safari26.2", "ios26.2"],
    rolldownOptions: {
      // All HTML entries share a shell. Keep lazy routes out of the initial bundle.
      output: {
        codeSplitting: {
          groups: [
            { name: "shell", tags: ["$initial"] },
            // Keep the viewer's math and geometry cacheable across UI edits.
            { name: "three-core", test: /\/three\/build\/three\.core\.js$/ },
            { name: "three-renderer", test: /\/three\/build\/three\.module\.js$/ },
          ],
        },
      },
      input: {
        main: resolve(import.meta.dirname, "index.html"),
        terms: resolve(import.meta.dirname, "terms/index.html"),
        privacy: resolve(import.meta.dirname, "privacy-policy/index.html"),
        deletion: resolve(import.meta.dirname, "data-deletion/index.html"),
        design: resolve(import.meta.dirname, "design-system/index.html"),
      },
    },
  },
  fmt: {
    ignorePatterns: [
      "dist/**",
      "node_modules/**",
      "src/generated/**",
      "src/styles/fonts.generated.css",
      "src/styles/memorialFonts.generated.css",
    ],
    semi: true,
    singleQuote: false,
  },
  lint: {
    ignorePatterns: [
      "dist/**",
      "node_modules/**",
      "src/generated/**",
      "src/styles/fonts.generated.css",
      "src/styles/memorialFonts.generated.css",
    ],
    plugins: ["eslint", "typescript", "unicorn", "oxc", "react", "import", "jsx-a11y", "vitest"],
    // React Compiler is not enabled. Preserve these existing DOM/query synchronization
    // paths during the toolchain upgrade; new files keep the compiler-readiness rules.
    overrides: [
      {
        files: ["src/theme.ts", "src/RouteMotion.tsx", "src/routes/RecordsHome.tsx"],
        rules: { "react/refs": "off" },
      },
      {
        files: ["src/RouteMotion.tsx", "src/routes/RecordsHome.tsx", "src/routes/MemorialPage.tsx"],
        rules: { "react/set-state-in-effect": "off" },
      },
    ],
    options: {
      typeAware: true,
      typeCheck: true,
      maxWarnings: 0,
    },
  },
  test: {
    // Vitest v4 compatibility: preserve mock call history.
    // Remove after tests no longer rely on calls from setup or earlier tests.
    // https://viteplus.dev/guide/vitest-v5#remove-unneeded-compatibility-settings
    // https://vitest.dev/guide/migration/#clearmocks-is-enabled-by-default
    clearMocks: false,
    environment: "jsdom",
    reporters:
      process.env.VITEST_HTML_REPORT === "1"
        ? [...configDefaults.reporters, ["html", { singleFile: true, outputDir: ".vitest" }]]
        : configDefaults.reporters,
    exclude: ["e2e/**", "node_modules/**", "dist/**"],
    setupFiles: ["./src/test/setup.ts"],
  },
});
