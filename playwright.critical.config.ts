import { defineConfig, devices } from "@playwright/test";
import base from "./playwright.config";

/**
 * Manual/nightly browser-matrix evidence for the five critical journey types.
 * Existing network specs cover create, display-by-ID, edit and delete; login is
 * its own journey.
 */
export default defineConfig({
  ...base,
  testMatch: ["login.spec.ts", "networks-create.spec.ts", "networks-detail.spec.ts"],
  grep: /happy path \(single project\)|happy path network \+ subnet|clicking a network Name|changing name\/admin-state|not-in-use → type-to-confirm/,
  projects: [
    { name: "chromium-critical", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox-critical", use: { ...devices["Desktop Firefox"] } },
    { name: "webkit-critical", use: { ...devices["Desktop Safari"] } },
  ],
  reporter: [["list"]],
});
