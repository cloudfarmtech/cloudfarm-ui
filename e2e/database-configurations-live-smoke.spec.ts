/**
 * Live, writing smoke for Trove configuration groups against the real
 * OpenStack proxy behind the same-origin dev server.
 *
 * Isolated from the hermetic mock suite (no `page.route`): runs only when
 * `LIVE_SMOKE=1`, so a plain `pnpm e2e` never contacts a backend.
 *
 *   PORT=3110 pnpm dev
 *   LIVE_SMOKE=1 E2E_BASE_URL=http://localhost:3110 \
 *     pnpm exec playwright test database-configurations-live-smoke.spec.ts
 *
 * This one writes, unlike the other live smokes, because every write claim
 * behind this surface — the create body, the PATCH-vs-PUT split, the empty
 * response body of `PUT` — is a claim about the real service that a mock cannot
 * falsify. Several are exactly the kind a mock never catches:
 *
 *   - a `boolean` parameter takes real `true`, and Trove REJECTS `1`;
 *   - a `float` parameter rejects an integer literal, and `JSON.stringify(1.0)`
 *     is `"1"` — so integral floats are serialized with a forced decimal point;
 *   - a blank description must be OMITTED, because `""` and `null` are both 400;
 *   - `PUT` answers 202 with an EMPTY body, so a transport calling `res.json()`
 *     blindly would fail every successful write.
 *
 * Blast radius is deliberately bounded. The group is created by this test, is
 * attached to NO database for its whole life, and is deleted at the end. Because
 * it is unattached, `_refresh_on_all_instances` has nothing to iterate: no live
 * database is re-applied to and nothing restarts. The test never touches a
 * pre-existing group.
 *
 * Cleanup is in `afterAll` and runs even when an assertion fails, so a red run
 * does not leave an artifact behind on the cloud.
 */
import { test, expect, type Page } from "@playwright/test";
import { assertLiveCredentials } from "./fixtures/live-env";

const LIVE = process.env.LIVE_SMOKE === "1";
const LIVE_REGION = process.env.LIVE_REGION ?? "";
const LIVE_USERNAME = process.env.LIVE_USERNAME ?? "";
const LIVE_PASSWORD = process.env.LIVE_PASSWORD ?? "";

/** Unique per run so a leaked artifact from an earlier run is never reused, and
 *  so a parallel run cannot collide. Trove does NOT enforce name uniqueness, so
 *  this is for the human reading the group list, not for the API. */
const RUN = Date.now().toString(36);
const GROUP_NAME = `cf-smoke-${RUN}`;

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

/** Talk to Trove directly from the page, reusing the session the UI just built.
 *  Used for setup checks and for teardown — never to stand in for the UI path
 *  under test.
 *
 *  The browser holds no readable Keystone token — it lives in an
 *  HttpOnly `cloudfarm.token` cookie (`Path=/api`) that page script cannot see
 *  or attach by hand. `catalog.trove` is already the SAME-ORIGIN proxied base
 *  (`/api/openstack/<region>/trove`, see `persistSession` in `src/lib/auth.ts`),
 *  so a same-origin `fetch` from inside the page sends that cookie
 *  automatically (default `credentials: "same-origin"`) and the proxy mints
 *  `X-Auth-Token` server-side from it — no header to build here. */
async function trove(page: Page, path: string, init?: { method: string; body?: string }) {
  return page.evaluate(
    async ([p, method, body]) => {
      const catalog = JSON.parse(window.localStorage.getItem("cloudfarm.catalog") ?? "{}");
      const session = JSON.parse(window.sessionStorage.getItem("cloudfarm.session") ?? "{}");
      const base = `${catalog.trove}/v1.0/${session?.project?.id}`;
      const res = await fetch(`${base}${p}`, {
        method: method || "GET",
        headers: { "Content-Type": "application/json" },
        ...(body ? { body } : {}),
      });
      const text = await res.text();
      return { status: res.status, body: text };
    },
    [path, init?.method ?? "GET", init?.body ?? ""] as const,
  );
}

test.describe("Live smoke — database configuration groups (writes)", () => {
  test.skip(!LIVE, "LIVE_SMOKE!=1 — live backend smoke is opt-in (keeps the mock suite hermetic)");
  test.describe.configure({ mode: "serial" });

  let groupId = "";

  test("create → the real POST is accepted and the group opens", async ({ page }) => {
    await liveLogin(page);
    await page.goto("/database-configurations");

    await page.getByRole("button", { name: "Create Configuration Group" }).first().click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Name").fill(GROUP_NAME);
    await dialog.getByLabel("Datastore").selectOption("MariaDB");
    await dialog.getByRole("button", { name: /^Create/ }).click();

    // Success toast, not the verbatim-fault error toast: proves live Trove
    // accepted the body — datastore by name, version by UUID, `values: {}`, and
    // description OMITTED rather than sent as "".
    await expect(page.locator('[data-sonner-toast][data-type="success"]')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-sonner-toast][data-type="error"]')).toHaveCount(0);

    const listed = await trove(page, "/configurations");
    const found = JSON.parse(listed.body).configurations.find(
      (c: { name: string }) => c.name === GROUP_NAME,
    );
    expect(found, "the created group is in the live collection").toBeTruthy();
    groupId = found.id;

    // It must be created BARE — the dialog sends no parameters.
    const one = await trove(page, `/configurations/${groupId}`);
    expect(JSON.parse(one.body).configuration.values).toEqual({});
  });

  // The write each test proves is real Trove behaviour, not the app's own —
  // so each ACCEPTED write below goes through the real Set-parameter dialog
  // (Combobox picker included). The REJECTED bodies (a raw `1` for a boolean, a
  // blank description) are direct API probes deliberately: the dialog
  // normalises a boolean's Value field to a real `true`/`false` regardless of
  // what is typed (`coerceParameterValue`) and never sends a blank
  // description, so the UI has no way to produce the malformed body Trove's
  // own validation is being asked to reject.
  async function setParameterViaUI(page: Page, name: string, value: string) {
    await page.goto(`/database-configurations/${groupId}`);
    await expect(page.getByRole("heading", { name: GROUP_NAME })).toBeVisible({ timeout: 20_000 });
    await page.getByRole("button", { name: "Set parameter" }).first().click();

    const picker = page.locator("#cf-dbconfig-param");
    await picker.click();
    await picker.fill(name);
    await page.getByRole("button", { name, exact: false }).first().click();
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await expect(picker).toHaveValue(name);

    await page.getByLabel("Value").fill(value);
    await page.getByRole("button", { name: "Set", exact: true }).click();
    await expect(page.locator('[data-sonner-toast][data-type="success"]')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-sonner-toast][data-type="error"]')).toHaveCount(0);
  }

  test("PATCH sets an integer, and the value round-trips as a number", async ({ page }) => {
    await liveLogin(page);
    await setParameterViaUI(page, "max_connections", "456");

    const one = await trove(page, `/configurations/${groupId}`);
    // A NUMBER, not "456": the coercion is real on the wire.
    expect(JSON.parse(one.body).configuration.values.max_connections).toBe(456);
  });

  test("a boolean parameter takes real true, and 1 is REJECTED", async ({ page }) => {
    // A mock cannot falsify this claim: Trove rejects 1/0 for a boolean, so the
    // app must emit true/false.
    await liveLogin(page);
    await setParameterViaUI(page, "slow_query_log", "true");

    const asInt = await trove(page, `/configurations/${groupId}`, {
      method: "PATCH",
      body: '{"configuration":{"values":{"slow_query_log":1}}}',
    });
    expect(
      asInt.status,
      "an integer is rejected for a boolean — this is why coerceParameterValue emits true/false",
    ).toBeGreaterThanOrEqual(400);

    const one = await trove(page, `/configurations/${groupId}`);
    expect(JSON.parse(one.body).configuration.values.slow_query_log).toBe(true);
  });

  test("PUT is a full replace, and a blank description must be OMITTED", async ({ page }) => {
    await liveLogin(page);

    const withEmptyDesc = await trove(page, `/configurations/${groupId}`, {
      method: "PUT",
      body: `{"configuration":{"name":"${GROUP_NAME}","description":"","values":{"max_connections":456}}}`,
    });
    expect(
      withEmptyDesc.status,
      "an empty description is rejected — this is why replaceConfiguration omits the key",
    ).toBeGreaterThanOrEqual(400);

    // The real remove path: PUT carrying every REMAINING parameter, no description.
    const res = await trove(page, `/configurations/${groupId}`, {
      method: "PUT",
      body: `{"configuration":{"name":"${GROUP_NAME}","values":{"slow_query_log":true}}}`,
    });
    expect(res.status, "live Trove accepts the full-replace body").toBeLessThan(300);

    const one = await trove(page, `/configurations/${groupId}`);
    const values = JSON.parse(one.body).configuration.values;
    expect(values.max_connections, "the omitted parameter is gone — PUT really is a full replace").toBeUndefined();
    expect(values.slow_query_log, "the parameter kept in the body survived").toBe(true);
  });

  test("delete → the group is gone from the live collection", async ({ page }) => {
    await liveLogin(page);
    await page.goto(`/database-configurations/${groupId}`);
    await expect(page.getByRole("heading", { name: GROUP_NAME })).toBeVisible({ timeout: 20_000 });

    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByText("Delete", { exact: true }).click();
    const confirm = page.getByRole("dialog");
    await confirm.getByRole("textbox").fill(GROUP_NAME);
    await confirm.getByRole("button", { name: /^Delete/ }).click();

    await expect(page.locator('[data-sonner-toast][data-type="success"]')).toBeVisible({ timeout: 60_000 });

    const listed = await trove(page, "/configurations");
    const still = JSON.parse(listed.body).configurations.find(
      (c: { name: string }) => c.name === GROUP_NAME,
    );
    expect(still, "the group is deleted from the live collection").toBeFalsy();
    groupId = "";
  });

  test.afterAll(async ({ browser }) => {
    // Runs even when an assertion above failed — a red run must not leave an
    // artifact on the cloud.
    if (!LIVE || !groupId) return;
    const page = await browser.newPage();
    try {
      await liveLogin(page);
      await trove(page, `/configurations/${groupId}`, { method: "DELETE" });
    } finally {
      await page.close();
    }
  });
});
