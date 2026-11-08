import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    globals: true,
    // Form tests drive userEvent through large components; on a shared CI runner, running next to
    // other jobs, they take several times as long as on a workstation.
    testTimeout: process.env.CI ? 20_000 : 5_000,
    hookTimeout: process.env.CI ? 30_000 : 10_000,
    setupFiles: ["./src/test/setup.ts"],
    include: [
      "src/**/*.{test,spec}.{ts,tsx}",
      "scripts/lint-tokens-css.test.mjs",
      "scripts/lint-dead-css.test.mjs",
      "scripts/lint-public-assets.test.mjs",
      // The live-run environment helper is plain logic with no browser in it.
      // Everything else under e2e/ stays excluded — those are Playwright specs.
      "e2e/fixtures/live-env.test.ts",
    ],
    exclude: ["e2e/**/*.spec.ts", "node_modules/**"],
  },
  resolve: {
    alias: {
      "@": resolve(__dirname, "./src"),
      // `server-only` is a build-time guard: importing it from a client bundle
      // is meant to fail. It has no resolvable entry point outside Next's
      // bundler, so unit tests stub it out rather than dropping the guard from
      // the modules that carry it.
      "server-only": resolve(__dirname, "./src/test/server-only-stub.ts"),
    },
  },
});
