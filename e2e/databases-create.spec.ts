/**
 * Managed Database CREATE E2E — `/databases/new`.
 *
 * This is a mutation and a critical journey, so it gets a focused happy path and
 * error flow — not an assertion per label.
 *
 * What is actually worth protecting here, and why each case exists:
 *
 *  1. **The wire payload.** The `configuration` vs dead `configuration_id` key,
 *     the `str_id` flavor ref, and the required `nics` are all invisible in the
 *     UI. If any regress, the create still returns 200 and the user still gets
 *     a success toast — the database is just wrong (or unreachable). Only the
 *     captured POST body can catch that.
 *  2. **The network block.** An unrouted network fails the build minutes AFTER a
 *     200, so the form blocking is the only thing standing between the operator
 *     and a database that dies silently.
 *  3. **The PostgreSQL host rule** — Trove rejects a host for PostgreSQL users.
 *  4. **The password never leaving the form** — it must appear in no summary
 *     row, and must not survive submit.
 */
import { test, expect, type Page } from "@playwright/test";

import {
  installDatabaseCreateMock,
  NET_ROUTED,
  FLAVOR_MEDIUM,
  CONFIG_GROUP,
  type DatabaseCreateMockInit,
} from "./fixtures/mock-databases-create";

test.use({ viewport: { width: 1440, height: 1100 } });

async function gotoCreate(page: Page, init: DatabaseCreateMockInit = {}) {
  const ctx = await installDatabaseCreateMock(page, init);
  await page.goto("/databases/new");
  await expect(page.getByRole("heading", { name: "Create database" })).toBeVisible({ timeout: 20_000 });
  // The engine picker fills from GET /datastores; wait for it before typing.
  await expect(page.locator("#db-version")).toHaveValue("11.8", { timeout: 20_000 });
  return ctx;
}

/** The Combobox trigger is a role="combobox" text input; its rows are ARIA
 *  `option`s inside a portalled `role="listbox"`. */
function networkInput(page: Page) {
  return page.getByPlaceholder("Search networks");
}
function networkOption(page: Page, name: string | RegExp) {
  return page.getByRole("listbox").getByRole("option", { name });
}

async function pickNetwork(page: Page, name: string) {
  await networkInput(page).click();
  await networkOption(page, name).click();
}

/** Fields are addressed by id: a required FormField label renders a trailing
 *  `*`, so `getByLabel(..., { exact: true })` misses. */
async function fillValidForm(page: Page) {
  await page.locator("#db-name").fill("appdb-prod");
  // The flavor is NOT preselected: Trove's `GET /flavors` is Nova's unfiltered
  // list in flavor-id order, so the first entry can be a flavor too small to run
  // the datastore, which returns 200 and then kills the instance. Choosing one
  // is part of a filled form.
  await page.locator("#db-flavor").selectOption(FLAVOR_MEDIUM);
  await pickNetwork(page, "app-net");
  await page.locator("#db-schema").fill("appdb");
  await page.locator("#db-user").fill("appdb_app");
  await page.locator("#db-password").fill("s3cret-value");
}

/* ========================================================================== *
 * A. THE CRITICAL JOURNEY                                                    *
 * ========================================================================== */

test.describe("Databases create — happy path (mock)", () => {
  test("a filled form POSTs the exact Trove body and lands on the list", async ({ page }) => {
    const ctx = await gotoCreate(page);
    await fillValidForm(page);
    await page.getByRole("button", { name: "Create database" }).click();

    await page.waitForURL("**/databases", { timeout: 20_000 });
    expect(ctx.posts).toHaveLength(1);

    const body = ctx.posts[0];
    expect(body).toMatchObject({
      name: "appdb-prod",
      datastore: { type: "MariaDB", version: "11.8" },
      // str_id, never the integer id — which can be null.
      flavorRef: FLAVOR_MEDIUM,
      volume: { size: 20 },
      // Required in practice: without it the instance gets only a management
      // port and nothing can connect.
      nics: [{ network_id: NET_ROUTED }],
      databases: [{ name: "appdb" }],
      availability_zone: "eu1-a",
    });
    // The initial user is granted on the schema created in the SAME request.
    expect(body.users).toEqual([
      { name: "appdb_app", password: "s3cret-value", host: "%", databases: [{ name: "appdb" }] },
    ]);
    // Untouched Advanced ⇒ these keys are absent, not empty.
    expect(body).not.toHaveProperty("access");
    expect(body).not.toHaveProperty("configuration");
  });

  test("an attached configuration group is sent as `configuration`, never `configuration_id`", async ({
    page,
  }) => {
    // The schema advertises configuration_id; the controller reads only
    // `configuration`. Sending the advertised key attaches nothing AND returns
    // 200 — the create looks like it worked.
    const ctx = await gotoCreate(page);
    await fillValidForm(page);
    // The group is registered for MariaDB 11.4, so the form has to BE on 11.4
    // for it to be selectable — see the compatibility test below.
    await page.locator("#db-version").selectOption("11.4");
    await page.locator("#db-group").selectOption(CONFIG_GROUP);
    await page.getByRole("button", { name: "Create database" }).click();
    await page.waitForURL("**/databases", { timeout: 20_000 });

    expect(ctx.posts[0].configuration).toBe(CONFIG_GROUP);
    expect(ctx.posts[0]).not.toHaveProperty("configuration_id");
  });

  test("a configuration group for another version cannot be attached at create", async ({ page }) => {
    // A group is bound to ONE datastore version. Offering it for every version
    // would let a MariaDB 11.8 database be created carrying a MariaDB 11.4 group:
    // Trove accepts the pair, the database builds ACTIVE, and detaching it is a
    // one-way door because re-attaching is then refused for the version
    // mismatch. The Attach dialog on an existing database refuses it too.
    await gotoCreate(page);
    await fillValidForm(page);
    // The form opens on the newest version, 11.8; the mock's group is 11.4.
    await expect(page.locator("#db-version")).toHaveValue("11.8");
    const option = page.locator(`#db-group option[value="${CONFIG_GROUP}"]`);
    await expect(option).toBeDisabled();
    await expect(option).toHaveText(/for another MariaDB version/);

    // And a group chosen while the version matched does not survive a switch
    // away from it — disabling the option alone would leave it in form state.
    await page.locator("#db-version").selectOption("11.4");
    await page.locator("#db-group").selectOption(CONFIG_GROUP);
    await expect(page.locator("#db-group")).toHaveValue(CONFIG_GROUP);
    await page.locator("#db-version").selectOption("11.8");
    await expect(page.locator("#db-group")).toHaveValue("");
  });

  test("allowed source ranges are sent under access, and omitted when none were added", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page);
    await fillValidForm(page);
    await page.getByLabel("Add an allowed source range").fill("10.20.0.0/24");
    await page.getByRole("button", { name: "Add" }).click();
    await page.getByRole("button", { name: "Create database" }).click();
    await page.waitForURL("**/databases", { timeout: 20_000 });

    expect(ctx.posts[0].access).toEqual({ allowed_cidrs: ["10.20.0.0/24"] });
  });
});

/* ========================================================================== *
 * B. THE NETWORK BLOCK                                                       *
 * ========================================================================== */

test.describe("Databases create — network preconditions (mock)", () => {
  test("an unrouted network is offered DISABLED with its reason, never hidden", async ({ page }) => {
    await gotoCreate(page);
    await networkInput(page).click();

    // Both networks are listed — the operator must see WHY one is unusable.
    await expect(networkOption(page, /app-net/)).toBeEnabled();
    const unusable = networkOption(page, /isolated-net/);
    await expect(unusable).toBeVisible();
    await expect(unusable).toContainText("No router attached");
    await expect(unusable).toBeDisabled();
  });

  test("none-routed blocks the form and submits nothing", async ({ page }) => {
    const ctx = await gotoCreate(page, { routedNetworkIds: [] });

    await expect(page.getByText("No network can host a database")).toBeVisible();
    await expect(page.getByRole("link", { name: "Open Routers" })).toBeVisible();

    // A create placed on an unrouted subnet would return 200 and then die, so
    // the CTA is disabled outright and carries the reason.
    const cta = page.getByRole("button", { name: "Create database" });
    await expect(cta).toBeDisabled();
    await expect(cta).toHaveAttribute(
      "title",
      "A network with a router is required before a database can be created.",
    );
    expect(ctx.posts).toHaveLength(0);
  });

  test("a project with no networks gets its own message and destination", async ({ page }) => {
    await gotoCreate(page, { networks: [], routedNetworkIds: [] });
    await expect(page.getByText("This project has no networks")).toBeVisible();
    // Networks are created from a dialog on the list; there is no /networks/new.
    await expect(page.getByRole("link", { name: "Open Networks" })).toHaveAttribute("href", "/networks");
    await expect(page.getByText("No network can host a database")).toHaveCount(0);
  });
});

/* ========================================================================== *
 * C. VALIDATION + THE CREDENTIAL RULES                                       *
 * ========================================================================== */

test.describe("Databases create — validation (mock)", () => {
  test("an empty form reports its fields and submits nothing", async ({ page }) => {
    const ctx = await gotoCreate(page);
    await page.getByRole("button", { name: "Create database" }).click();

    // Each message appears twice by design — once under its field and once as
    // the footer's CTA reason — so these assert the FIELD-level alert.
    await expect(page.locator("#db-name-error")).toHaveText("Name is required");
    // The flavor is unchosen on purpose (no safe default exists on this path),
    // so it is one of the fields an empty form reports.
    await expect(page.locator("#db-flavor-error")).toHaveText("Select a flavor");
    await expect(page.locator("#db-schema-error")).toHaveText("Database is required");
    await expect(page.locator("#db-user-error")).toHaveText("User is required");
    await expect(page.locator("#db-password-error")).toHaveText("Password is required");
    await expect(page.getByText("Select a network").first()).toBeVisible();
    expect(ctx.posts).toHaveLength(0);
  });

  test("volume size outside 1–100 GB is caught client-side — 101 is a 413", async ({ page }) => {
    const ctx = await gotoCreate(page);
    await fillValidForm(page);
    await page.locator("#db-volume").fill("101");
    await page.getByRole("button", { name: "Create database" }).click();

    // The unit lives in the field label ("Volume size (GB)") — the message
    // is the shared numeric rule's own grammar (`field-rules.ts`).
    await expect(page.locator("#db-volume-error")).toHaveText(
      "Volume size must be between 1 and 100",
    );
    expect(ctx.posts).toHaveLength(0);
  });

  test("PostgreSQL hides Host and still submits — Trove rejects a host there", async ({ page }) => {
    const ctx = await gotoCreate(page);
    await expect(page.locator("#db-host")).toBeVisible();

    await page.getByText("PostgreSQL", { exact: true }).click();
    await expect(page.locator("#db-host")).toHaveCount(0);

    await page.locator("#db-name").fill("appdb-pg");
    await page.locator("#db-flavor").selectOption(FLAVOR_MEDIUM);
    await pickNetwork(page, "app-net");
    await page.locator("#db-schema").fill("appdb");
    await page.locator("#db-user").fill("appdb_app");
    await page.locator("#db-password").fill("s3cret-value");
    await page.getByRole("button", { name: "Create database" }).click();
    await page.waitForURL("**/databases", { timeout: 20_000 });

    expect(ctx.posts[0].datastore).toMatchObject({ type: "PostgreSQL" });
    expect((ctx.posts[0].users as { host?: string }[])[0]).not.toHaveProperty("host");
  });
});

/* ========================================================================== *
 * D. THE PASSWORD NEVER LEAVES THE FORM                                      *
 * ========================================================================== */

test.describe("Databases create — password handling (mock)", () => {
  test("the password is masked, revealable, and never echoed in the summary", async ({ page }) => {
    await gotoCreate(page);
    await fillValidForm(page);

    const field = page.locator("#db-password");
    await expect(field).toHaveAttribute("type", "password");
    await page.getByRole("button", { name: "Show password" }).click();
    await expect(field).toHaveAttribute("type", "text");

    // The Summary section shows the user, never the secret.
    await expect(page.getByText("s3cret-value")).toHaveCount(0);
  });
});
