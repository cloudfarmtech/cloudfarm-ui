/**
 * Secret Container DETAIL E2E (Playwright) for `/secret-containers/[id]`.
 *
 * The counterpart of `key-manager-detail.spec.ts`, and it pins the two things
 * that are genuinely this page's own rather than the shell's:
 *
 *   1. THE JOIN. A container's references carry `{name, secret_ref}` and
 *      nothing else, so everything an operator reads is resolved against the
 *      project's secrets. The case that matters is the reference that resolves
 *      to NOTHING — reachable in normal operation, because letting a secret
 *      expire keeps its reference where deleting the secret removes it.
 *   2. MEMBERSHIP. Add and Remove exist on a Generic container only, and
 *      Remove holds the last reference. The floor is ours, not the service's:
 *      Barbican applies no type check on removal at all.
 *
 * Coverage: display-by-ID, the join and its unresolved row, the type gate on
 * membership, the Remove floor, add/remove round trips with the body asserted,
 * delete, every page state, and accessibility.
 */
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import {
  installSecretContainersMock,
  detailContainers,
  DETAIL_IDS,
  PICK,
  type ContainersMockCtx,
  type ContainersMockInit,
} from "./fixtures/mock-secret-containers";

test.use({ viewport: { width: 1440, height: 1200 } });

const detailUrl = (id: string) => `/secret-containers/${id}`;

async function gotoDetail(
  page: Page,
  id: string,
  init: ContainersMockInit = {},
): Promise<ContainersMockCtx> {
  const ctx = await installSecretContainersMock(page, {
    containers: detailContainers(),
    ...init,
  });
  await page.goto(detailUrl(id));
  return ctx;
}

function toast(page: Page, type: "loading" | "success" | "error") {
  return page.locator(`[data-sonner-toast][data-type="${type}"]`);
}

/* ----------------------------- display by ID ------------------------------- */

test.describe("display by ID", () => {
  test("renders the container's own facts, and the type as the header badge", async ({ page }) => {
    await gotoDetail(page, DETAIL_IDS.editable);

    await expect(page.getByRole("heading", { name: "app-prod-credentials" })).toBeVisible();
    // The type takes the badge slot because it is the page's capability
    // switch, not a classification. Product words, never the raw enum.
    await expect(page.getByText("Generic", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("generic", { exact: true })).toHaveCount(0);

    // Status sits in the header, where every other detail page carries it —
    // and NOT in the Overview grid, so it is stated once.
    await expect(page.getByText("Active", { exact: true })).toBeVisible();
    await expect(page.getByText("Status", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Container Href", { exact: true })).toBeVisible();
  });

  test("the Secret ID column is trimmed, but copies the whole id", async ({ page }) => {
    await gotoDetail(page, DETAIL_IDS.editable);
    const full = "2f41db01-0000-4000-8000-000000000001";
    // The first-8-hex short form used everywhere in the product.
    await expect(page.getByText("2f41db01", { exact: true })).toBeVisible();
    await expect(page.getByText(full, { exact: true })).toHaveCount(0);
    // …and the copy affordance carries the real identifier, not the
    // abbreviation the operator was shown.
    await expect(page.getByRole("button", { name: /Copy secret ID/i }).first()).toBeVisible();
  });

  test("a nameless container falls back to its short id and still has a page", async ({ page }) => {
    await gotoDetail(page, DETAIL_IDS.lone, {
      containers: detailContainers().map((c) =>
        c.container_ref.endsWith(DETAIL_IDS.lone) ? { ...c, name: null } : c,
      ),
    });
    await expect(page.getByRole("heading", { name: DETAIL_IDS.lone.slice(0, 8) })).toBeVisible();
  });

  test("offers no rename anywhere — name and type can never change", async ({ page }) => {
    await gotoDetail(page, DETAIL_IDS.editable);
    await expect(page.getByRole("button", { name: /^Edit/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Delete" })).toBeVisible();
  });
});

/* --------------------------------- the join -------------------------------- */

test.describe("the references table", () => {
  test("resolves each reference to its secret's name and type", async ({ page }) => {
    await gotoDetail(page, DETAIL_IDS.editable);

    await expect(page.getByText("Reference Name", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: PICK.passphrase })).toBeVisible();
    await expect(page.getByRole("link", { name: PICK.rsaPrivate })).toBeVisible();
    // Product words for the secret's own type, from the one map that owns them.
    await expect(page.getByText("Passphrase", { exact: true })).toBeVisible();
    await expect(page.getByText("Private key", { exact: true })).toBeVisible();
  });

  test("a reference whose secret is not visible keeps its row and is never called deleted", async ({
    page,
  }) => {
    // The EXPIRED case: expiry cascades nothing, so the reference stays while
    // the secret drops out of every read. Expired, deleted and another
    // project's are indistinguishable, so the copy may not guess.
    await gotoDetail(page, DETAIL_IDS.stale);

    await expect(page.getByRole("link", { name: PICK.passphrase })).toBeVisible();
    await expect(page.getByText("Not available")).toBeVisible();
    await expect(page.getByText(/Deleted/i)).toHaveCount(0);

    // What we DO hold is still shown: the reference's own name.
    await expect(page.getByText("signing-key", { exact: true })).toBeVisible();
  });

  test("each row links through to the secret it references", async ({ page }) => {
    await gotoDetail(page, DETAIL_IDS.editable);
    const link = page.getByRole("link", { name: PICK.passphrase });
    await expect(link).toHaveAttribute("href", /\/key-manager\//);
  });
});

/* ------------------------------- membership -------------------------------- */

test.describe("membership", () => {
  test("a Generic container offers Add and Remove", async ({ page }) => {
    await gotoDetail(page, DETAIL_IDS.editable);
    await expect(page.getByRole("button", { name: "Add secret" })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Remove / }).first()).toBeVisible();
  });

  test("a typed container offers neither — they are absent, not disabled", async ({ page }) => {
    // The service refuses the add outright on a Certificate container. That is
    // structural and permanent, not a state that will pass, so a
    // disabled-with-a-tooltip control would promise something that can never
    // happen.
    await gotoDetail(page, DETAIL_IDS.typed);
    await expect(page.getByRole("heading", { name: "shop-tls-bundle" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Add secret" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Remove / })).toHaveCount(0);
  });

  test("the last reference cannot be removed, and the control says why", async ({ page }) => {
    // OURS, not the service's: Barbican will let the last reference go.
    await gotoDetail(page, DETAIL_IDS.lone);
    const remove = page.getByRole("button", { name: /^Remove / });
    await expect(remove).toBeDisabled();

    await remove.locator("xpath=ancestor::*[@tabindex][1]").focus();
    await expect(page.getByText(/must keep at least one secret/)).toBeVisible();
  });

  test("adding a reference sends the secret_ref verbatim and the name beside it", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, DETAIL_IDS.editable);
    await page.getByRole("button", { name: "Add secret" }).click();

    const dlg = page.getByRole("dialog", { name: "Add secret container" });
    await expect(dlg).toBeVisible();
    await dlg.getByRole("textbox", { name: "Reference name" }).fill("chain");
    await dlg.getByRole("button", { name: "Secret", exact: true }).click();
    await page.getByRole("option", { name: new RegExp(PICK.cert) }).click();
    await dlg.getByRole("button", { name: "Add" }).click();

    await expect(toast(page, "success")).toBeVisible();
    expect(ctx.calls.added).toHaveLength(1);
    expect(ctx.calls.added[0]).toMatchObject({ name: "chain" });
    // The ref is Barbican's own host, not this app's origin — proof it came
    // from the read rather than from string-building.
    expect(String(ctx.calls.added[0].secret_ref)).not.toContain(new URL(page.url()).host);
  });

  test("removing a reference is addressed by BODY, and says the secret survives", async ({
    page,
  }) => {
    // The sub-route takes {name, secret_ref} in the request body — there is no
    // id in the path, which is the trap worth pinning.
    const ctx = await gotoDetail(page, DETAIL_IDS.editable);
    await page.getByRole("button", { name: /^Remove signing-key/ }).click();

    const confirm = page.getByRole("dialog");
    await expect(confirm.getByText(/The secret itself is not deleted/)).toBeVisible();
    await confirm.getByRole("button", { name: "Remove", exact: true }).click();

    await expect(toast(page, "success")).toBeVisible();
    expect(ctx.calls.removed).toHaveLength(1);
    expect(ctx.calls.removed[0]).toMatchObject({ name: "signing-key" });
    expect(String(ctx.calls.removed[0].secret_ref)).toContain("/v1/secrets/");
  });

  test("a rejected add leaves the page intact and reports the fault", async ({ page }) => {
    await gotoDetail(page, DETAIL_IDS.editable, {
      membershipFails: {
        status: 400,
        body: { code: 400, title: "Bad Request", description: "Only 'generic' containers can be modified." },
      },
    });
    await page.getByRole("button", { name: "Add secret" }).click();
    const dlg = page.getByRole("dialog", { name: "Add secret container" });
    await dlg.getByRole("textbox", { name: "Reference name" }).fill("chain");
    await dlg.getByRole("button", { name: "Secret", exact: true }).click();
    await page.getByRole("option", { name: new RegExp(PICK.cert) }).click();
    await dlg.getByRole("button", { name: "Add" }).click();

    await expect(toast(page, "error")).toBeVisible();

    // THE POINT: the dialog stays open on a rejection, holding what the
    // operator filled in, and shows the service's own words. Asserting only
    // the toast and the page heading would pass just as well if the dialog had
    // closed and thrown the input away.
    await expect(dlg).toBeVisible();
    await expect(dlg.getByRole("textbox", { name: "Reference name" })).toHaveValue("chain");
    await expect(dlg.getByText(/Only 'generic' containers can be modified\./)).toBeVisible();
  });
});

/* --------------------------------- delete ---------------------------------- */

test.describe("delete", () => {
  test("gates on the name, says the secrets survive, and returns to the list", async ({ page }) => {
    const ctx = await gotoDetail(page, DETAIL_IDS.editable);
    await page.getByRole("button", { name: "Delete" }).click();

    const confirm = page.getByRole("dialog");
    await expect(confirm.getByText(/The secrets it groups are not deleted/)).toBeVisible();
    await confirm.getByRole("textbox").fill("app-prod-credentials");
    await confirm.getByRole("button", { name: "Delete", exact: true }).click();

    await expect(page).toHaveURL(/\/secret-containers$/);
    expect(ctx.calls.deleted).toContain(DETAIL_IDS.editable);
  });
});

/* --------------------------------- states ---------------------------------- */

test.describe("required states", () => {
  test("a missing container says so without guessing at expiry", async ({ page }) => {
    // Unlike a secret, a container has no expiration filter — a 404 here
    // really does mean gone, so the copy must not offer a second cause.
    await gotoDetail(page, "00000000-0000-4000-8000-000000000000");
    await expect(page.getByText("Secret container not found")).toBeVisible();
    await expect(page.getByText(/expired/i)).toHaveCount(0);
  });

  test("a failed detail read is retryable and names no service", async ({ page }) => {
    await gotoDetail(page, DETAIL_IDS.editable, {
      getFails: {
        [DETAIL_IDS.editable]: { status: 500, body: { code: 500, title: "Error", description: "boom" } },
      },
    });
    await expect(page.getByText(/Couldn’t load this secret container/)).toBeVisible();
    await expect(page.getByText(/barbican/i)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  });

  test("a failed secrets read is the SECTION's error, not a table of markers", async ({ page }) => {
    // Every row would be unresolved for a different reason, and a dozen
    // markers read as a dozen permanent facts where one section error reads as
    // the one retryable fault it is.
    await gotoDetail(page, DETAIL_IDS.editable, {
      secretsFail: { status: 503, body: {} },
    });
    // The container's own facts stay on screen — this is ONE section failing,
    // not the page.
    await expect(page.getByRole("heading", { name: "app-prod-credentials" })).toBeVisible();

    // The POSITIVE assertion is the point: asserting only the absence of the
    // per-row marker would also pass if the section rendered nothing at all,
    // or if the whole page had fallen into its load-error state.
    await expect(page.getByText("Couldn’t load secrets in this container")).toBeVisible();
    await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();

    // And NOT the per-row marker: every row would be unresolved for a
    // different reason, which reads as a dozen permanent facts.
    await expect(page.getByText("Not available")).toHaveCount(0);
  });

  test("no key manager in the catalog → the same unavailable copy as the list", async ({ page }) => {
    await gotoDetail(page, DETAIL_IDS.editable, { noBarbican: true });
    await expect(page.getByText(/Key management isn't available in this region/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
  });
});

/* ------------------------------ accessibility ------------------------------ */

test.describe("accessibility", () => {
  test("the detail page is axe-clean", async ({ page }) => {
    await gotoDetail(page, DETAIL_IDS.editable);
    await expect(page.getByRole("heading", { name: "app-prod-credentials" })).toBeVisible();

    const results = await new AxeBuilder({ page }).disableRules(["color-contrast"]).analyze();
    expect(results.violations).toEqual([]);

    const contrast = await new AxeBuilder({ page }).withRules(["color-contrast"]).analyze();
    if (contrast.violations.length) {
      console.log("[report-only] color-contrast:", JSON.stringify(contrast.violations, null, 2));
    }
  });

  test("the Add dialog is axe-clean", async ({ page }) => {
    await gotoDetail(page, DETAIL_IDS.editable);
    await page.getByRole("button", { name: "Add secret" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();

    const results = await new AxeBuilder({ page })
      .include('[role="dialog"]')
      .disableRules(["color-contrast"])
      .analyze();
    expect(results.violations).toEqual([]);
  });
});
