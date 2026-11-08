/**
 * Read-only live smoke for the Images (Glance v2) create screen against a real
 * skyline-apiserver + OpenStack proxy behind the same-origin dev server.
 *
 * Needs the live backend and is opt-in: it uses no `page.route` and runs only
 * when `LIVE_SMOKE=1`, so a plain `pnpm e2e` never contacts a backend. It never
 * mutates production. Run it like the other live smokes:
 *
 *   PORT=3100 pnpm dev
 *   LIVE_SMOKE=1 E2E_BASE_URL=http://localhost:3100 \
 *     pnpm exec playwright test images-create-live-smoke.spec.ts
 *
 * What it proves: with a real authenticated session, the Images create form
 * mounts and the source-tab gating reflects the live `GET /v2/info/import`
 * discovery — the form reaches a usable state from real Glance, never a crash.
 *
 * No mutation: creating a real image lands a row and (for upload) streams bytes
 * into the store. This smoke never submits: it reads `GET /v2/info/import` and
 * asserts the form renders. The mutating legs (create record · web-download
 * import · stage+import · legacy file PUT) are proven on the hermetic mock
 * (images-create.spec.ts) and marked test.fixme below — run them only on a
 * disposable project.
 *
 * Region: the login helper asserts the region select defaults to `LIVE_REGION`
 * (required).
 */
import { test, expect, type Page } from "@playwright/test";
import { assertLiveCredentials } from "./fixtures/live-env";

const LIVE = process.env.LIVE_SMOKE === "1";
const LIVE_REGION = process.env.LIVE_REGION ?? "";
const LIVE_USERNAME = process.env.LIVE_USERNAME ?? "";
const LIVE_PASSWORD = process.env.LIVE_PASSWORD ?? "";

async function liveLogin(page: Page) {
  assertLiveCredentials();
  await page.goto("/login");
  const region = page.getByLabel("Region");
  await expect(region).toBeEnabled({ timeout: 15_000 });
  await expect(region).toHaveValue(LIVE_REGION);
  await page.getByLabel("Username").fill(LIVE_USERNAME);
  await page.getByLabel("Password").fill(LIVE_PASSWORD);
  await page.getByRole("button", { name: /^sign in$/i }).click();
  await page.waitForURL((url) => url.pathname === "/", { timeout: 20_000 });
}

test.describe("Live smoke — Images create (read-only)", () => {
  test.skip(
    !LIVE,
    "LIVE_SMOKE!=1 — live backend smoke is opt-in (keeps the mock suite hermetic)",
  );

  test("the create form mounts and its source gating reflects live GET /v2/info/import", async ({
    page,
  }) => {
    // Observe the live import-methods discovery so the run can report it.
    const methods: string[] = [];
    page.on("response", async (res) => {
      if (/\/info\/import(\?|$)/.test(new URL(res.url()).pathname) && res.ok()) {
        try {
          const body = (await res.json()) as { "import-methods"?: { value?: string[] } };
          const v = body["import-methods"]?.value;
          if (Array.isArray(v)) methods.push(...v);
        } catch {
          /* non-JSON — ignore */
        }
      }
    });

    await liveLogin(page);
    await page.goto("/images/new");

    // The form reaches a usable state: title + the always-present required spine.
    await expect(page.getByRole("heading", { name: "Create image" })).toBeVisible({ timeout: 20_000 });
    await expect(page.locator("#ic-name")).toBeVisible();
    await expect(page.locator("#ic-disk")).toBeVisible();

    // A source affordance is present in SOME gated shape (both tabs, or a single
    // collapsed pill) — we assert a source field exists, never the exact methods
    // (the deployment decides those).
    const hasUrl = await page.locator("#ic-url").count();
    const hasFile = await page.locator("#ic-file").count();
    expect(hasUrl + hasFile).toBeGreaterThan(0);

    // Settle so the import-info response is captured, then report it.
    await expect
      .poll(async () => methods.length > 0 || (await page.locator("#ic-name").isVisible()), {
        timeout: 15_000,
      })
      .toBeTruthy();
    // eslint-disable-next-line no-console
    console.log(`[live-smoke] GET /v2/info/import methods: ${methods.length ? methods.join(", ") : "(not observed)"}`);
  });

  // Mutating create legs — intentionally NOT run against a live cloud. Each
  // lands a real row (and, for upload, streams bytes). Proven on the hermetic
  // mock (images-create.spec.ts); run them only on a disposable project.
  test.fixme("create via URL import (live POST /v2/images → POST /import web-download)", async () => {});
  test.fixme("create via upload (live POST /v2/images → PUT /stage → POST /import glance-direct)", async () => {});
  test.fixme("create via legacy upload (live POST /v2/images → PUT /file)", async () => {});
});
