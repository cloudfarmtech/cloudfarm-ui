/**
 * Key Manager (Barbican) DETAIL E2E (Playwright) for `/key-manager/[id]`.
 *
 * The sibling of `key-manager.spec.ts`, scoped to what only exists on the
 * detail page: display by ID, delete from the detail page (reusing the
 * list's exact confirm consequence), the two-cause not-found state, the load
 * error, and the catalog-missing gate. List rendering, filtering and the
 * list's own delete flows are covered there and not repeated here.
 *
 * No Edit journey: a Barbican secret is immutable — see `key-manager.spec.ts`
 * for why, and `KeyManagerDetailClient.tsx` for the same reasoning applied to
 * this page's action bar (Delete is the only button, no "More" menu).
 */
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import {
  defaultSecrets,
  installKeyManagerMock,
  SEC,
  SECRET_IDS,
  type MockKmContainer,
} from "./fixtures/mock-key-manager";

const REF_HOST = "https://kms-internal.example.net:9311";
const cref = (id: string) => `${REF_HOST}/v1/containers/${id}`;

test.use({ viewport: { width: 1440, height: 1400 } });

function detailUrl(id: string): string {
  return `/key-manager/${id}`;
}

function successToast(page: Page, text: string) {
  return page.locator('[data-sonner-toast][data-type="success"]').filter({ hasText: text });
}

/* ========================================================================== *
 * 1. DISPLAY BY ID                                                           *
 * ========================================================================== */

test.describe("Key Manager detail — display by ID", () => {
  test("the list's Name cell links to the detail page", async ({ page }) => {
    await installKeyManagerMock(page);
    await page.goto("/key-manager");
    // The link's accessible name is its visible text (the secret's name);
    // `title="Open secret …"` is the tooltip, not the accname.
    await page.getByRole("link", { name: SEC.tls, exact: true }).click();
    await page.waitForURL(`**/key-manager/${SECRET_IDS.tls}`);
    await expect(page.getByRole("heading", { name: SEC.tls })).toBeVisible();
  });

  test("navigating directly by URL renders the header, overview fields and back link", async ({
    page,
  }) => {
    await installKeyManagerMock(page);
    await page.goto(detailUrl(SECRET_IDS.passphrase));

    await expect(page.getByRole("heading", { name: SEC.passphrase })).toBeVisible();
    // `.first()`: the id also appears inside the Secret Reference field's
    // clipped-display title attribute further down the page.
    await expect(page.getByText(SECRET_IDS.passphrase).first()).toBeVisible();

    // algorithm/bit_length/mode belong to this fixture row (aes/256/cbc).
    // The header carries NO algorithm badge (the badge slot is expiry-only), so this appears
    // exactly once, in the Overview grid.
    await expect(page.getByText("aes", { exact: true })).toBeVisible();
    await expect(page.getByText("256", { exact: true })).toBeVisible();
    await expect(page.getByText("cbc", { exact: true })).toBeVisible();

    // Never expires on this row — and no expiry badge in the header, since
    // there is nothing to warn about.
    await expect(page.getByText("Never")).toBeVisible();
    await expect(page.getByText("Expires soon")).toHaveCount(0);
    await expect(page.getByText("Expired", { exact: true })).toHaveCount(0);

    await expect(page.getByRole("button", { name: /Secret Containers/ })).toBeVisible();

    await page.getByRole("button", { name: "Back to Secrets" }).click();
    await page.waitForURL("**/key-manager");
  });

  test("a nameless secret's header falls back to the short id, exactly like its list row", async ({
    page,
  }) => {
    await installKeyManagerMock(page);
    await page.goto(detailUrl(SECRET_IDS.nameless));
    await expect(page.getByRole("heading", { name: SEC.namelessShort })).toBeVisible();
  });

  test("Used in containers cross-references the containers collection by id, not by string equality on the ref", async ({
    page,
  }) => {
    // A DIFFERENT host/port than the secret's own ref host — the id match
    // must survive that, exactly as `key-manager-detail-view.test.ts` pins.
    const container: MockKmContainer = {
      container_ref: cref("cont-1"),
      name: "edge-tls",
      status: "ACTIVE",
      type: "certificate",
      created: "2025-01-15T09:30:00",
      updated: "2025-01-15T09:30:00",
      creator_id: null,
      secret_refs: [
        { name: "certificate", secret_ref: `https://a-different-host:1234/v1/secrets/${SECRET_IDS.tls}` },
      ],
      consumers: [],
    };
    await installKeyManagerMock(page, { containers: [container] });
    await page.goto(detailUrl(SECRET_IDS.tls));

    await expect(page.getByText("edge-tls")).toBeVisible();
    // Title Case, from `CONTAINER_TYPE_LABEL`. Reading a container's type through
    // `SECRET_TYPE_LABEL` would pass a lowercase check here, because `certificate` is the only
    // key the two maps share. See the generic case below.
    await expect(page.getByText("Certificate", { exact: true }).first()).toBeVisible();
  });

  test("a container's type is named in product words, not its raw enum", async ({ page }) => {
    // `generic` and `rsa` exist in CONTAINER_TYPE_LABEL and in no secret-type map, so the wrong
    // map would render them as raw lowercase enums — the one thing user-facing copy may never
    // show.
    const container: MockKmContainer = {
      container_ref: cref("cont-2"),
      name: "app-bundle",
      status: "ACTIVE",
      type: "generic",
      created: "2025-01-15T09:30:00",
      updated: "2025-01-15T09:30:00",
      creator_id: null,
      secret_refs: [{ name: "passphrase", secret_ref: `${REF_HOST}/v1/secrets/${SECRET_IDS.tls}` }],
      consumers: [],
    };
    await installKeyManagerMock(page, { containers: [container] });
    await page.goto(detailUrl(SECRET_IDS.tls));

    await expect(page.getByText("app-bundle")).toBeVisible();
    await expect(page.getByText("Generic", { exact: true })).toBeVisible();
    await expect(page.getByText("generic", { exact: true })).toHaveCount(0);
  });

  test("a secret referenced by no container shows the empty message, not a blank table", async ({
    page,
  }) => {
    await installKeyManagerMock(page, { containers: [] });
    await page.goto(detailUrl(SECRET_IDS.tls));
    await expect(page.getByText("Not referenced by any container in this project.")).toBeVisible();
  });

  test("Consumers section is hidden entirely when empty — never a zero count or an empty table", async ({
    page,
  }) => {
    await installKeyManagerMock(page, { consumersById: {} });
    await page.goto(detailUrl(SECRET_IDS.tls));
    await expect(page.getByRole("button", { name: /Consumers/ })).toHaveCount(0);
  });

  test("Consumers section appears with rows when the sub-route returns some", async ({ page }) => {
    await installKeyManagerMock(page, {
      consumersById: {
        [SECRET_IDS.tls]: [
          {
            service: "cinder",
            resource_type: "volume",
            resource_id: "vol-app-data",
            status: "ACTIVE",
            created: "2025-01-15T09:30:00",
            updated: "2025-01-15T09:30:00",
          },
        ],
      },
    });
    await page.goto(detailUrl(SECRET_IDS.tls));
    await expect(page.getByRole("button", { name: /Consumers/ })).toBeVisible();
    await expect(page.getByText("cinder")).toBeVisible();
    await expect(page.getByText("vol-app-data")).toBeVisible();
  });
});

/* ========================================================================== *
 * 2. DELETE FROM THE DETAIL PAGE                                             *
 * ========================================================================== */

test.describe("Key Manager detail — delete", () => {
  test("delete → same type-to-confirm gate and consequence as the list → navigates back to /key-manager", async ({
    page,
  }) => {
    const ctx = await installKeyManagerMock(page);
    await page.goto(detailUrl(SECRET_IDS.tls));

    await page.getByRole("button", { name: "Delete", exact: true }).click();
    const dlg = page.getByRole("dialog", { name: "Delete Secret" });
    await expect(dlg).toBeVisible();
    await expect(dlg.getByText(/load balancer listener/)).toBeVisible();
    await expect(dlg.getByText("This action cannot be undone.")).toBeVisible();

    const confirmBtn = dlg.getByRole("button", { name: "Delete", exact: true });
    await expect(confirmBtn).toBeDisabled();
    await dlg.getByLabel(`Type ${SEC.tls} to confirm`).fill(SEC.tls);
    await confirmBtn.click();

    await expect(successToast(page, `Deleted Secret ${SEC.tls}`)).toBeVisible();
    await page.waitForURL("**/key-manager");
    expect(ctx.calls.deleted).toEqual([SECRET_IDS.tls]);
  });
});

/* ========================================================================== *
 * 3. NOT FOUND / LOAD ERROR / UNAVAILABLE                                    *
 * ========================================================================== */

test.describe("Key Manager detail — required states", () => {
  test("an id with no matching secret → not-found naming BOTH deletion and expiration", async ({
    page,
  }) => {
    // Barbican 404s a get-one for a deleted secret AND for one that has simply expired — the
    // fixture cannot distinguish the two causes any more than the API's response does, so the
    // copy must name both.
    await installKeyManagerMock(page, { secrets: [] });
    await page.goto(detailUrl(SECRET_IDS.tls));

    await expect(page.getByText("Secret not found")).toBeVisible();
    await expect(page.getByText(/deleted/)).toBeVisible();
    await expect(page.getByText(/expired/)).toBeVisible();
    // `.first()`: both the standing back link above the state card and the state card's own
    // primary button share this label, as on every not-found detail screen.
    await expect(page.getByRole("button", { name: "Back to Secrets" }).first()).toBeVisible();
  });

  test("the get-one read failing renders the load-error state with retry", async ({ page }) => {
    await installKeyManagerMock(page, {
      getSecretFails: { status: 500, body: "internal error" },
    });
    await page.goto(detailUrl(SECRET_IDS.tls));

    await expect(page.getByText(/Couldn.t load this secret/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  });

  test("no key manager in the catalog → the same unavailable copy as the list, no retry", async ({
    page,
  }) => {
    await installKeyManagerMock(page, { noBarbican: true });
    await page.goto(detailUrl(SECRET_IDS.tls));

    await expect(page.getByText("Key management isn't available in this region")).toBeVisible();
    await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
  });
});

/* ========================================================================== *
 * 4. EXPIRY TIER                                                           *
 * ========================================================================== */

/** A naive ISO string N days from "now" — matches the naive shape Barbican
 *  actually emits (no `Z`), which `secretExpiryTier`'s `toUtcDate` expects. */
function naiveIsoInDays(days: number): string {
  const at = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  return at.toISOString().replace(/\.\d{3}Z$/, "");
}

test.describe("Key Manager detail — expiry tier", () => {
  test("within the lead time → warning badge in the header, warning ink on the date", async ({
    page,
  }) => {
    const secrets = defaultSecrets();
    const row = secrets.find((s) => s.name === SEC.tls)!;
    row.expiration = naiveIsoInDays(3);
    await installKeyManagerMock(page, { secrets });
    await page.goto(detailUrl(SECRET_IDS.tls));

    await expect(page.getByText("Expires soon")).toBeVisible();
    await expect(page.getByText("Expired", { exact: true })).toHaveCount(0);
  });

  test("past expiration → danger badge reading Expired", async ({ page }) => {
    // Unreachable on a FRESH load (Barbican 404s an expired secret's own
    // get-one route), but reachable on a tab left open since before the
    // deadline — this page does not poll. Simulated here by simply serving a
    // past date; the tier is derived from the browser's clock at render time.
    const secrets = defaultSecrets();
    const row = secrets.find((s) => s.name === SEC.tls)!;
    row.expiration = naiveIsoInDays(-1);
    await installKeyManagerMock(page, { secrets });
    await page.goto(detailUrl(SECRET_IDS.tls));

    await expect(page.getByText("Expired", { exact: true })).toBeVisible();
    await expect(page.getByText("Expires soon")).toHaveCount(0);
  });

  test("well beyond the lead time → no badge at all", async ({ page }) => {
    const secrets = defaultSecrets();
    const row = secrets.find((s) => s.name === SEC.tls)!;
    row.expiration = naiveIsoInDays(90);
    await installKeyManagerMock(page, { secrets });
    await page.goto(detailUrl(SECRET_IDS.tls));

    await expect(page.getByRole("heading", { name: SEC.tls })).toBeVisible();
    await expect(page.getByText("Expires soon")).toHaveCount(0);
    await expect(page.getByText("Expired", { exact: true })).toHaveCount(0);
  });
});

/* ========================================================================== *
 * 5. ACCESSIBILITY                                                          *
 * ========================================================================== */

/** Mirrors `expectNoSeriousAxe` in `key-manager.spec.ts` — color-contrast is disabled; any
 *  other serious/critical violation fails. */
async function expectNoSeriousAxe(page: Page) {
  const results = await new AxeBuilder({ page }).disableRules(["color-contrast"]).analyze();
  const serious = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(serious, serious.map((v) => `${v.id} (${v.impact}): ${v.help}`).join("\n")).toEqual([]);
}

test.describe("Key Manager detail — accessibility", () => {
  test("the detail page is axe-clean", async ({ page }) => {
    await installKeyManagerMock(page);
    await page.goto(detailUrl(SECRET_IDS.tls));
    await expect(page.getByRole("heading", { name: SEC.tls })).toBeVisible();
    await expectNoSeriousAxe(page);
  });

  test("the delete confirm from the detail page is axe-clean", async ({ page }) => {
    await installKeyManagerMock(page);
    await page.goto(detailUrl(SECRET_IDS.tls));
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Delete Secret" })).toBeVisible();
    await expectNoSeriousAxe(page);
  });
});
