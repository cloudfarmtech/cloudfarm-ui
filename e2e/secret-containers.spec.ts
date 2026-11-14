/**
 * Secret Containers (Barbican) LIST + DELETE E2E for `/secret-containers`.
 *
 * The sibling of `key-manager.spec.ts`, and scoped the same way: create lives in
 * `secret-containers-create.spec.ts`, and EDIT has no API — `PATCH` and `PUT` are
 * both 405, so a container can never be renamed or re-typed. The row menu is
 * asserted to carry Delete and nothing else.
 *
 * What is unique to this screen, and the reason several of these tests exist:
 * a container silently loses a secret when that secret is deleted, and stays
 * ACTIVE. The Secrets count is the only field that reports it, which is why
 * Status is NOT a default column here and the count is.
 */
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import {
  installSecretContainersMock,
  CONT,
  CONTAINER_IDS,
  type ContainersMockCtx,
  type ContainersMockInit,
} from "./fixtures/mock-secret-containers";
import { sidebarLink } from "./fixtures/sidebar";

test.use({ viewport: { width: 1440, height: 1400 } });

/* --------------------------------- helpers -------------------------------- */

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function gotoList(page: Page, init: ContainersMockInit = {}): Promise<ContainersMockCtx> {
  const ctx = await installSecretContainersMock(page, init);
  await page.goto("/secret-containers");
  return ctx;
}

function row(page: Page, name: string) {
  return page.getByRole("row", { name: new RegExp(`(^|\\s)${name}(\\s|$)`) });
}
function successToast(page: Page, text: string) {
  return page.locator('[data-sonner-toast][data-type="success"]').filter({ hasText: text });
}

async function openKebab(page: Page, name: string) {
  await row(page, name).getByRole("button", { name: "Actions" }).click();
  const menu = page.getByRole("menu", { name: "Actions" });
  await expect(menu).toBeVisible();
  return menu;
}

/* ================================ 1. RENDER =============================== */

test.describe("Secret Containers — entry + render", () => {
  test("navigate via the sidebar → heading, default columns, rows", async ({ page }) => {
    const errors = trackConsoleErrors(page);
    await installSecretContainersMock(page);
    await page.goto("/");

    const navLink = await sidebarLink(page, "/secret-containers");
    await expect(navLink).toBeVisible();
    await navLink.click();
    await page.waitForURL("**/secret-containers");

    await expect(
      page.getByRole("heading", { name: "Secret Containers", exact: true }),
    ).toBeVisible();

    for (const header of ["Name", "Type", "Secrets", "Created"]) {
      await expect(page.getByRole("columnheader", { name: new RegExp("^" + header) })).toBeVisible();
    }
    // Status is optional here — see the file header.
    await expect(page.getByRole("columnheader", { name: /^Status/ })).toHaveCount(0);

    await expect(row(page, CONT.tls).getByText("Certificate", { exact: true })).toBeVisible();
    await expect(row(page, CONT.rsa).getByText("RSA", { exact: true })).toBeVisible();

    expect(errors).toEqual([]);
  });

  test("the Secrets count reports a container GUTTED by a deleted secret", async ({ page }) => {
    // A certificate container is created with two secrets. This one has one,
    // and Barbican still calls it ACTIVE. The count is the only honest signal.
    await gotoList(page);
    await expect(row(page, CONT.gutted).getByText("1", { exact: true })).toBeVisible();
    await expect(row(page, CONT.tls).getByText("2", { exact: true })).toBeVisible();
  });

  test("an empty container shows 0, not a blank cell", async ({ page }) => {
    // Zero is a count, not an absence — the badge stays.
    await gotoList(page);
    await expect(row(page, CONT.namelessShort).getByText("0", { exact: true })).toBeVisible();
  });

  test("a nameless container renders its short id", async ({ page }) => {
    await gotoList(page);
    await expect(row(page, CONT.namelessShort)).toBeVisible();
  });

  test("the collection read asks for a real page size and sends NO sort", async ({ page }) => {
    // Barbican IGNORES sort on this collection (unlike secrets; see
    // `listContainers` in src/lib/openstack/barbican.ts), so sending it would
    // imply an ordering guarantee that does not exist.
    const ctx = await gotoList(page);
    await expect(row(page, CONT.tls)).toBeVisible();
    expect(ctx.listQueries[0]).toContain("limit=100");
    expect(ctx.listQueries[0]).not.toContain("sort=");
  });
});

/* ============================== 2. DATA STATES ============================ */

test.describe("Secret Containers — data states", () => {
  test("empty → headline, supporting line, and the create CTA", async ({ page }) => {
    // The empty state carries the same create label as the header button — one
    // config field feeds both, so they cannot drift. The journey itself lives in
    // `secret-containers-create.spec.ts`.
    await gotoList(page, { containers: [] });
    await expect(page.getByText("No secret containers yet")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Create Secret Container" }),
    ).toHaveCount(2);
  });

  test("load failure → friendly retry heading, no service name, Retry refetches", async ({
    page,
  }) => {
    const ctx = await gotoList(page, {
      fail: { status: 500, body: { code: 500, title: "Internal Server Error", description: "boom" } },
    });

    await expect(page.getByText(/Couldn’t load secret containers/)).toBeVisible();
    await expect(page.getByText(/barbican/i)).toHaveCount(0);

    const before = ctx.calls.list;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect.poll(() => ctx.calls.list).toBeGreaterThan(before);
  });

  test("no key manager in the catalog → the SAME unavailable copy as /key-manager", async ({
    page,
  }) => {
    // One missing service must not be described two different ways.
    await gotoList(page, { noBarbican: true });
    await expect(page.getByText("Key management isn't available in this region")).toBeVisible();
    await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
  });
});

/* ================================ 3. DELETE =============================== */

test.describe("Secret Containers — delete", () => {
  test("the row menu offers Delete and NOTHING else — a container is immutable", async ({
    page,
  }) => {
    await gotoList(page);
    const menu = await openKebab(page, CONT.tls);
    await expect(menu.getByRole("menuitem", { name: "Delete" })).toBeVisible();
    await expect(menu.getByRole("menuitem")).toHaveCount(1);
  });

  test("single delete → gate → DELETE by id → row gone + past-tense toast", async ({ page }) => {
    const ctx = await gotoList(page);
    const menu = await openKebab(page, CONT.tls);
    await menu.getByRole("menuitem", { name: "Delete" }).click();

    const dlg = page.getByRole("dialog", { name: "Delete Secret Container" });
    await expect(dlg).toBeVisible();

    // The clause that prevents a wrong mental model: deleting the group does
    // NOT delete the key material inside it.
    await expect(dlg.getByText(/secrets it groups are not deleted/)).toBeVisible();
    await expect(dlg.getByText("This action cannot be undone.")).toBeVisible();

    await dlg.getByLabel(`Type ${CONT.tls} to confirm`).fill(CONT.tls);
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();

    await expect(successToast(page, `Deleted Secret Container ${CONT.tls}`)).toBeVisible();
    await expect(row(page, CONT.tls)).toHaveCount(0);
    expect(ctx.calls.deleted).toEqual([CONTAINER_IDS.tls]);
  });

  test("a delete failure surfaces Barbican's verbatim fault", async ({ page }) => {
    await gotoList(page, {
      deleteFails: {
        [CONTAINER_IDS.tls]: {
          status: 404,
          body: { code: 404, title: "Not Found", description: "Secrets container not found." },
        },
      },
    });

    const menu = await openKebab(page, CONT.tls);
    await menu.getByRole("menuitem", { name: "Delete" }).click();
    const dlg = page.getByRole("dialog", { name: "Delete Secret Container" });
    await dlg.getByLabel(`Type ${CONT.tls} to confirm`).fill(CONT.tls);
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();

    await expect(
      page
        .locator('[data-sonner-toast][data-type="error"]')
        .filter({ hasText: "Secrets container not found. (HTTP 404)" }),
    ).toBeVisible();
  });

  test("bulk delete → DELETE typed once → both rows gone, fanned out per id", async ({ page }) => {
    const ctx = await gotoList(page);

    await row(page, CONT.tls).getByRole("checkbox").click();
    await row(page, CONT.rsa).getByRole("checkbox").click();
    await expect(page.getByText("2 selected")).toBeVisible();

    await page.getByRole("button", { name: "Delete", exact: true }).first().click();
    const dlg = page.getByRole("dialog", { name: "Delete Secret Containers" });
    await dlg.getByLabel("Type DELETE to confirm").fill("DELETE");
    await dlg.getByRole("button", { name: /^Delete 2/ }).click();

    await expect(row(page, CONT.tls)).toHaveCount(0);
    await expect(row(page, CONT.rsa)).toHaveCount(0);
    expect(ctx.calls.deleted.sort()).toEqual([CONTAINER_IDS.tls, CONTAINER_IDS.rsa].sort());
  });
});

/* ============================ 4. ACCESSIBILITY ============================ */

test("the list is axe-clean", async ({ page }) => {
  await gotoList(page);
  await expect(row(page, CONT.tls)).toBeVisible();
  const results = await new AxeBuilder({ page }).disableRules(["color-contrast"]).analyze();
  const serious = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(serious, serious.map((v) => `${v.id} (${v.impact}): ${v.help}`).join("\n")).toEqual([]);
});
