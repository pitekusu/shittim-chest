import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { defineConfig } from "vite-plus";

// Build after the Records route and size checks. No shared shell, auth, router or SDK imports.
export default defineConfig({
  plugins: [
    react(),
    {
      name: "verify-discord-validator",
      generateBundle(_, bundle) {
        const ids = Object.values(bundle).flatMap((chunk) =>
          chunk.type === "chunk" ? Object.keys(chunk.modules) : [],
        );
        if (
          !ids.some((id) => id.includes("/zod/v4/")) ||
          ids.some((id) => id.includes("/zod/v3/") || id.includes("/lib/zod/lib/"))
        ) {
          this.error("Activity RPC must use the audited Zod 4 runtime");
        }
      },
    },
  ],
  publicDir: false,
  build: {
    target: "es2022",
    emptyOutDir: false,
    assetsInlineLimit: 0,
    rolldownOptions: {
      input: resolve(import.meta.dirname, "activity/index.html"),
      // The SDK can log raw RPC frames when validation fails.
      output: { minify: { compress: { dropConsole: true } } },
    },
  },
});
