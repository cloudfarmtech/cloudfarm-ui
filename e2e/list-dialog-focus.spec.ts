/**
 * list-dialog-focus.spec.ts — the dialog focus-return contract, in a REAL
 * browser, across every path a dialog can be opened through.
 *
 * Closing a dialog must return focus to the element that opened it. Otherwise focus drops on
 * `<body>` and a keyboard user lands at the top of the document after every confirm. Radix's
 * own restore re-captures its target on each re-render, so by close time it would focus a node
 * the dialog had itself just unmounted (see `useRestoreTriggerFocus` in
 * `src/components/ui/dialog.tsx`).
 *
 * Three cases, deliberately, because a contract that holds on one path can still leave the
 * class open:
 *   1. a row kebab → ConfirmDialog on the Key Manager list;
 *   2. the SAME path on a second list, proving the shared contract reaches every list;
 *   3. a header button → a RAW `DialogContent` consumer that never touches the pattern tier —
 *      the contract has to live on the primitive, not in `DialogShell`.
 *
 * Only a browser exercises Dropdown, DialogContent and Radix's focus scope
 * together, which is why this is not a unit test.
 */
import { test, expect, type Page } from "@playwright/test";

import { installKeyManagerMock, SEC } from "./fixtures/mock-key-manager";
import { installSecurityGroupsMock } from "./fixtures/mock-security-groups";
import { installKeypairsMock } from "./fixtures/mock-keypairs";

test.use({ viewport: { width: 1440, height: 1400 } });

/** Open a row's kebab, pick Delete, close the confirm; return that same kebab. */
async function deleteConfirmRoundTrip(page: Page, rowName: RegExp) {
  const kebab = page
    .getByRole("row", { name: rowName })
    .first()
    .getByRole("button", { name: "Actions" });

  await kebab.click();
  await page
    .getByRole("menu", { name: "Actions" })
    .getByRole("menuitem", { name: "Delete" })
    .click();
  await expect(page.getByRole("dialog")).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  return kebab;
}

test("row kebab → confirm → focus returns to the kebab", async ({ page }) => {
  await installKeyManagerMock(page);
  await page.goto("/key-manager");
  await expect(page.getByRole("row", { name: new RegExp(SEC.tls) })).toBeVisible();

  const kebab = await deleteConfirmRoundTrip(page, new RegExp(SEC.tls));
  await expect(kebab).toBeFocused();
});

test("the same shared contract holds on a second list", async ({ page }) => {
  // `/security-groups` shows the contract is not specific to one screen.
  await installSecurityGroupsMock(page);
  await page.goto("/security-groups");
  await expect(page.getByRole("row", { name: /web-tier/ }).first()).toBeVisible();

  const kebab = await deleteConfirmRoundTrip(page, /web-tier/);
  await expect(kebab).toBeFocused();
});

test("header button → RAW DialogContent → focus returns to the button", async ({ page }) => {
  // CreateKeyPairDialog composes `DialogContent` directly and never reaches `DialogShell`.
  // This case is why the contract lives on the primitive.
  await installKeypairsMock(page);
  await page.goto("/key-pairs");

  const button = page.getByRole("button", { name: "Create key pair" }).first();
  await button.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await expect(button).toBeFocused();
});
