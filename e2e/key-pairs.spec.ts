/**
 * Key Pairs (Nova) LIST + 4-DIALOG E2E flows (Playwright) for the key-pairs list screen
 * (`/key-pairs`) and its dialogs (Create two-phase reveal + ack-gate / Import / View details /
 * Delete + bulk partial-result).
 *
 * The create-and-reveal one-time-private-key flow is the load-bearing journey: server-side
 * generation (POST without public_key, MV 2.79 < 2.92) returns the private key ONCE, behind an
 * ack interlock that must block Escape / backdrop / Done until the user confirms they saved it.
 * Import is the distinct no-reveal path. Delete fans out per-name (Nova has no batch endpoint)
 * so bulk partial success is real.
 *
 * Coverage map:
 *   1. List — columns + count + three data states (loading/empty/error+retry) . section F
 *   2. Create + reveal + ack-gate + .pem download + collision ................ sections B-E
 *   3. Import — happy (no reveal) + bad-key 400 inline ....................... section G
 *   4. View details — read-only, no edit, no private key ..................... section H
 *   5. Delete — single simple-confirm + bulk partial success ................. section I
 */
import { test, expect, type Page, type Download } from "@playwright/test";
import { readFileSync } from "node:fs";

import {
  installKeypairsMock,
  defaultKeypairs,
  GENERATED_PRIVATE_KEY,
  KP,
  type KeypairsMockCtx,
  type KeypairsMockInit,
} from "./fixtures/mock-keypairs";
import { sidebarLink } from "./fixtures/sidebar";

const KP_LIST = "/key-pairs";

// A taller viewport keeps the row kebab + dialogs inside the viewport.
test.use({ viewport: { width: 1440, height: 1400 } });

/* --------------------------------- helpers -------------------------------- */

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function gotoKpList(page: Page, init: KeypairsMockInit = {}): Promise<KeypairsMockCtx> {
  const ctx = await installKeypairsMock(page, init);
  await page.goto(KP_LIST);
  return ctx;
}

/** A data row located by its key-pair name. */
function row(page: Page, name: string) {
  return page.getByRole("row", { name: new RegExp(`(^|\\s)${name}(\\s|$)`) });
}

/** The list footer's "Showing X–Y of {filtered}" total — reflects the filtered/matched count, unaffected by page size. */
function toolbarCount(page: Page) {
  // Footer's "Showing X–Y of N" — N is the current filtered/matched
  // total, independent of page size (unlike a raw table row count,
  // which pagination caps at the current page size).
  return page.locator('[class*="showingMono"]').last();
}

function successToast(page: Page, text: string) {
  return page.locator('[data-sonner-toast][data-type="success"]').filter({ hasText: text });
}
function anyToast(page: Page, type: "success" | "error") {
  return page.locator(`[data-sonner-toast][data-type="${type}"]`);
}

/** Open a row's kebab and return the menu. */
async function openKebab(page: Page, name: string) {
  await row(page, name).getByRole("button", { name: "Actions" }).click();
  const menu = page.getByRole("menu", { name: "Actions" });
  await expect(menu).toBeVisible();
  return menu;
}

/** The reveal card — the shared SecretReveal pattern (NOT the shared Dialog). */
function revealCard(page: Page) {
  return page.getByRole("dialog", { name: "Key pair created" });
}

/** Drive the Create form to the reveal phase for a fresh name. */
async function createToReveal(page: Page, name: string, type: "SSH" | "X.509" = "SSH") {
  await page.getByRole("button", { name: "Create key pair" }).first().click();
  const form = page.getByRole("dialog", { name: "Create key pair" });
  await expect(form).toBeVisible();
  await form.getByLabel("Name", { exact: false }).fill(name);
  // The Type control is a SegmentedControl (role="tab"), not a radio group.
  if (type === "X.509") await form.getByRole("tab", { name: "X.509" }).click();
  await form.getByRole("button", { name: "Create", exact: true }).click();
  const card = revealCard(page);
  await expect(card).toBeVisible();
  return card;
}

/* ========================================================================== *
 * A. ENTRY + RENDER — authenticated nav → list render + columns + count       *
 * ========================================================================== */

test.describe("Key Pairs — entry + render (mock)", () => {
  test("authenticated → navigate via the sidebar → rows + count + columns + type badges", async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    await installKeypairsMock(page);
    await page.goto("/");

    const navLink = await sidebarLink(page, "/key-pairs");
    await expect(navLink).toBeVisible();
    await navLink.click();
    await page.waitForURL("**/key-pairs");

    await expect(page.getByRole("heading", { name: "Key Pairs", exact: true })).toBeVisible();
    await expect(toolbarCount(page)).toHaveText("3");

    // Default visible columns: Name (locked) · Fingerprint · Type. (Created is
    // an optional, hidden-by-default column.)
    for (const header of ["Name", "Fingerprint", "Type"]) {
      await expect(page.getByRole("columnheader", { name: new RegExp("^" + header) })).toBeVisible();
    }
    await expect(page.getByRole("columnheader", { name: /^Created/ })).toHaveCount(0);

    // Name is a View link (button, never a navigation; its accessible name IS
    // the key-pair name). Fingerprint is mono + copy. Type badge spans BOTH
    // ssh + x509.
    await expect(row(page, KP.alpha).getByRole("button", { name: KP.alpha, exact: true })).toBeVisible();
    await expect(row(page, KP.alpha).getByRole("button", { name: "Copy fingerprint" })).toBeAttached();
    await expect(row(page, KP.alpha).getByText("SSH")).toBeVisible();
    await expect(row(page, KP.gamma).getByText("X.509")).toBeVisible();

    expect(errors, errors.join("\n")).toHaveLength(0);
  });
});

/* ========================================================================== *
 * B. CREATE — generate body shape + reveal shows the REAL returned key + close *
 *    refetches the new row.                                                    *
 * ========================================================================== */

test.describe("Key Pairs — create + reveal (mock)", () => {
  test("generate POSTs name+type with NO public_key; reveal shows the real private key; close adds the row", async ({
    page,
  }) => {
    const ctx = await gotoKpList(page);

    const card = await createToReveal(page, "deploy-key");

    // The generate POST carried ONLY name + type — never a public_key.
    expect(ctx.calls.createPost).toHaveLength(1);
    expect(ctx.calls.createPost[0].name).toBe("deploy-key");
    expect(ctx.calls.createPost[0].type).toBe("ssh");
    expect("public_key" in ctx.calls.createPost[0]).toBe(false);

    // Phase 2 reveal (the shared SecretReveal pattern) shows the REAL returned
    // private key in the secret block, alongside the name in the meta row.
    await expect(card.getByText("deploy-key", { exact: true })).toBeVisible();
    const pre = card.locator("pre").first();
    await expect(pre).toContainText("BEGIN RSA PRIVATE KEY");
    await expect(pre).toContainText("__E2E_KEYPAIR_REVEAL_MARKER__");

    // Acknowledge + Done → reveal dismisses, success toast, new row appears.
    await card.getByRole("checkbox", { name: /I've saved the private key/ }).click();
    await card.getByRole("button", { name: "Done" }).click();
    await expect(card).toBeHidden();
    await expect(successToast(page, "Created Key Pair deploy-key")).toBeVisible();
    // List-only resource (no per-id key-pair route) → the toast deep-links to the collection.
    await expect(
      successToast(page, "Created Key Pair deploy-key").getByRole("button", { name: "Open key pairs" }),
    ).toBeVisible();
    await expect(row(page, "deploy-key")).toBeVisible({ timeout: 10_000 });
  });
});

/* ========================================================================== *
 * C. REVEAL INTERLOCK — the critical ack-gate: pre-ack has no Close-X, Done is *
 *    disabled, Escape + backdrop DO NOT dismiss; post-ack Close-X appears,     *
 *    Done enables, and Done (via KEYBOARD) dismisses. Plus a backdrop-after-   *
 *    ack dismissal. The checkbox + Done MUST be keyboard-operable.             *
 * ========================================================================== */

test.describe("Key Pairs — reveal ack interlock (mock)", () => {
  test("pre-ack: no Close-X, Done disabled, Escape no-op, backdrop no-op; post-ack (keyboard): Close-X + Done enable, Done dismisses", async ({
    page,
  }) => {
    await gotoKpList(page);
    const card = await createToReveal(page, "locked-key");

    /* -- BEFORE acknowledging -- the interlock is closed ------------------ */
    await expect(card.getByRole("button", { name: "Close" })).toHaveCount(0);
    const done = card.getByRole("button", { name: "Done" });
    await expect(done).toBeDisabled();

    // Escape does NOT dismiss the reveal (no one-time key is silently lost).
    await page.keyboard.press("Escape");
    await expect(card).toBeVisible();

    // A backdrop click (its top-left corner, away from the centered card) does
    // NOT dismiss either while the box is unchecked.
    await page.locator('[class*="backdrop"]').click({ position: { x: 6, y: 6 } });
    await expect(card).toBeVisible();
    await expect(done).toBeDisabled();

    /* -- KEYBOARD-operate the ack checkbox -- focus + Space toggles it ---- */
    const ack = card.getByRole("checkbox", { name: /I've saved the private key/ });
    await ack.focus();
    await expect(ack).toBeFocused();
    await page.keyboard.press("Space");
    await expect(ack).toBeChecked();

    /* -- AFTER acknowledging -- the interlock opens ---------------------- */
    await expect(card.getByRole("button", { name: "Close" })).toBeVisible();
    await expect(done).toBeEnabled();

    // Done is reachable + activatable BY KEYBOARD → dismisses the reveal.
    await done.focus();
    await expect(done).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(card).toBeHidden();
    await expect(successToast(page, "Created Key Pair locked-key")).toBeVisible();
    await expect(row(page, "locked-key")).toBeVisible({ timeout: 10_000 });
  });

  test("backdrop click AFTER ack dismisses the reveal and commits the row", async ({ page }) => {
    await gotoKpList(page);
    const card = await createToReveal(page, "backdrop-key");

    await card.getByRole("checkbox", { name: /I've saved the private key/ }).click();
    // Now the backdrop is a dismiss affordance.
    await page.locator('[class*="backdrop"]').click({ position: { x: 6, y: 6 } });
    await expect(card).toBeHidden();
    await expect(successToast(page, "Created Key Pair backdrop-key")).toBeVisible();
    await expect(row(page, "backdrop-key")).toBeVisible({ timeout: 10_000 });
  });
});

/* ========================================================================== *
 * D. DOWNLOAD .pem — the download event carries the EXACT filename + the EXACT *
 *    returned PEM. (The shared SecretReveal pattern has no post-download        *
 *    confirmation note; the ack checkbox is the sole confirmation gate.)       *
 * ========================================================================== */

test.describe("Key Pairs — reveal .pem download (mock)", () => {
  test("Download .pem → suggestedFilename is {name}.pem and the body equals the returned PEM", async ({
    page,
  }) => {
    await gotoKpList(page);
    const card = await createToReveal(page, "pemfile-key");

    const downloadPromise: Promise<Download> = page.waitForEvent("download");
    await card.getByRole("button", { name: "Download .pem" }).click();
    const download = await downloadPromise;

    expect(download.suggestedFilename()).toBe("pemfile-key.pem");
    const path = await download.path();
    const body = readFileSync(path, "utf8");
    expect(body).toBe(GENERATED_PRIVATE_KEY);
  });
});

/* ========================================================================== *
 * E. CREATE COLLISION — a 409 surfaces the verbatim Nova message inline on the *
 *    Name field and does NOT advance to the reveal.                            *
 * ========================================================================== */

test.describe("Key Pairs — create collision (mock)", () => {
  test("409 conflict → verbatim 'Key pair ... already exists.' inline on Name; no reveal", async ({
    page,
  }) => {
    // The seeded list already holds KP.alpha → a same-named generate collides 409.
    await gotoKpList(page);

    await page.getByRole("button", { name: "Create key pair" }).first().click();
    const form = page.getByRole("dialog", { name: "Create key pair" });
    await form.getByLabel("Name", { exact: false }).fill(KP.alpha);
    await form.getByRole("button", { name: "Create", exact: true }).click();

    // Verbatim Nova message surfaces inline (formatServiceError appends "(HTTP 409)").
    await expect(form.getByText(`Key pair '${KP.alpha}' already exists.`)).toBeVisible();
    // The form does NOT advance — no reveal card, still on the list URL.
    await expect(revealCard(page)).toHaveCount(0);
    await expect(form).toBeVisible();
    await expect(anyToast(page, "success")).toHaveCount(0);
  });

  test("Create button is disabled until a name is entered (required-field gate)", async ({
    page,
  }) => {
    await gotoKpList(page);
    await page.getByRole("button", { name: "Create key pair" }).first().click();
    const form = page.getByRole("dialog", { name: "Create key pair" });
    await expect(form.getByRole("button", { name: "Create", exact: true })).toBeDisabled();
    await form.getByLabel("Name", { exact: false }).fill("ok-name");
    await expect(form.getByRole("button", { name: "Create", exact: true })).toBeEnabled();
  });
});

/* ========================================================================== *
 * F. DATA STATES — loading skeleton · true-empty (+CTAs) · error (+Retry).     *
 * ========================================================================== */

test.describe("Key Pairs — data states (mock)", () => {
  test("loading shows the skeleton before rows resolve", async ({ page }) => {
    await installKeypairsMock(page, { delayMs: 1200 });
    await page.goto(KP_LIST);

    await expect(page.getByRole("heading", { name: "Key Pairs", exact: true })).toBeVisible();
    await expect(page.locator('[class*="skeletonRow"], [class*="skelRow"]').first()).toBeVisible();
    await expect(row(page, KP.alpha)).toHaveCount(0);

    await expect(row(page, KP.alpha)).toBeVisible({ timeout: 5_000 });
  });

  test("empty (zero key pairs) shows the glyph + 'No key pairs yet' + Create/Import CTAs", async ({
    page,
  }) => {
    await gotoKpList(page, { keypairs: [] });
    await expect(page.getByText("No key pairs yet")).toBeVisible();

    // Both CTAs live in the empty state (the header also carries them, so each
    // name matches twice — assert the empty-state CTA via .first()).
    await expect(page.getByRole("button", { name: "Create key pair" }).first()).toBeVisible();
    const importCta = page.getByRole("button", { name: "Import Key Pair" });
    await expect(importCta.first()).toBeVisible();
    await importCta.first().click();
    await expect(page.getByRole("dialog", { name: "Import key pair" })).toBeVisible();
  });

  test("error (Nova 503) shows the danger panel + verbatim message + Retry; Retry re-requests", async ({
    page,
  }) => {
    const ctx = await gotoKpList(page, { fail: { listStatus: 503 } });

    await expect(page.getByText(/Couldn.t load key pairs/)).toBeVisible();
    // The compute-service-unavailable message from the config error state.
    await expect(page.getByText(/The compute service is unavailable/)).toBeVisible();

    const beforeRetry = ctx.calls.list;
    ctx.fail.listStatus = null; // recover the backend
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(row(page, KP.alpha)).toBeVisible();
    expect(ctx.calls.list).toBeGreaterThan(beforeRetry); // Retry genuinely re-requested
  });
});

/* ========================================================================== *
 * G. IMPORT — distinct entry, no reveal phase, success toast + row; then a     *
 *    bad-key 400 surfaces verbatim inline on the public-key field (no advance).*
 * ========================================================================== */

test.describe("Key Pairs — import (mock)", () => {
  const PUB =
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIImportedPublicKeyForE2ETestingOnly0001 imported@cloudfarm";

  test("paste a public key + name → 201 (no private_key), NO reveal, success toast, row appears", async ({
    page,
  }) => {
    const ctx = await gotoKpList(page);

    await page.getByRole("button", { name: "Import Key Pair" }).first().click();
    // The dialog title is generated ("Import Key Pair") and so is the submit label — the verb
    // alone, "Import", with no "Importing…" label swap.
    const dlg = page.getByRole("dialog", { name: "Import key pair" });
    // The private-key reassurance is the footer note.
    await expect(
      dlg.getByText(/The private key stays with you and is never uploaded/),
    ).toBeVisible();
    await dlg.getByLabel("Name", { exact: false }).fill("laptop-2026");
    await dlg.getByLabel("Public key", { exact: false }).fill(PUB);
    await dlg.getByRole("button", { name: "Import", exact: true }).click();

    // The import POST carried the public_key (the distinguishing field).
    await expect(successToast(page, "Imported Key Pair laptop-2026")).toBeVisible();
    // List-only resource (no per-id key-pair route) → the toast deep-links to the collection.
    await expect(
      successToast(page, "Imported Key Pair laptop-2026").getByRole("button", { name: "Open key pairs" }),
    ).toBeVisible();
    expect(ctx.calls.importPost).toHaveLength(1);
    expect(ctx.calls.importPost[0].public_key).toBe(PUB);

    // No reveal phase EVER on import (no private key is generated).
    await expect(revealCard(page)).toHaveCount(0);
    await expect(dlg).toBeHidden();
    await expect(row(page, "laptop-2026")).toBeVisible({ timeout: 10_000 });
  });

  test("bad key → 400 surfaces verbatim inline on the public-key field; no advance", async ({
    page,
  }) => {
    const ctx = await gotoKpList(page, { fail: { badImport: new Set(["bad-key"]) } });

    await page.getByRole("button", { name: "Import Key Pair" }).first().click();
    const dlg = page.getByRole("dialog", { name: "Import key pair" });
    await dlg.getByLabel("Name", { exact: false }).fill("bad-key");
    await dlg.getByLabel("Public key", { exact: false }).fill("not-a-real-key");
    await dlg.getByRole("button", { name: "Import", exact: true }).click();

    // Verbatim Nova message (the import dialog routes a non-409 to the pub field).
    await expect(
      dlg.getByText("Keypair data is invalid: failed to generate fingerprint"),
    ).toBeVisible();
    // No advance: dialog stays open, no success toast, no new row.
    await expect(dlg).toBeVisible();
    await expect(anyToast(page, "success")).toHaveCount(0);
    expect(ctx.keypairs).toHaveLength(defaultKeypairs().length);
  });
});

/* ========================================================================== *
 * H. VIEW DETAILS — read-only surface: generated "View Key Pair" title with the *
 *    name on the subject line / Type badge / Fingerprint copy / public-key      *
 *    command block + Copy; NO edit affordance, NO private key.                  *
 * ========================================================================== */

/** The View dialog's accessible name is the key pair's OWN name (it IS the header title); the
 *  resource type rides along beside it as a small eyebrow. */
const KP_KIND = "Key pair";

test.describe("Key Pairs — view details (mock)", () => {
  test("Name click opens read-only View: subject/type/fingerprint/public-key + Copy; no edit, no private key", async ({
    page,
  }) => {
    await gotoKpList(page);
    const alphaFp = defaultKeypairs()[0].fingerprint;

    await row(page, KP.alpha).getByRole("button", { name: KP.alpha, exact: true }).click();
    const dlg = page.getByRole("dialog", { name: KP.alpha });
    await expect(dlg).toBeVisible();
    // The type is still SHOWN — as the header eyebrow beside the name.
    await expect(dlg.getByText(KP_KIND, { exact: true })).toBeVisible();

    // Type is the key's real algorithm, parsed from its own public_key prefix
    // and rendered as a plain mono value (no badge).
    await expect(dlg.getByText("ssh-ed25519", { exact: true })).toBeVisible();

    // Fingerprint and public key are long machine-facing values, behind the closed Details
    // disclosure with explicit copy labels.
    await dlg.getByRole("button", { name: "Details" }).click();
    await expect(dlg.getByRole("button", { name: "Copy fingerprint" })).toBeAttached();
    await expect(dlg.getByText("Public key")).toBeVisible();
    await expect(dlg.getByRole("button", { name: "Copy public key" })).toBeAttached();
    // The fingerprint is present as a middle-clipped one-liner (full value in
    // `title`), never wrapped across rows.
    await expect(dlg.getByTitle(alphaFp)).toBeAttached();

    // Read-only + secret-safe: no edit/save affordance, and NO private key
    // anywhere (the View surface only ever shows the public key).
    await expect(dlg.getByRole("button", { name: /edit/i })).toHaveCount(0);
    await expect(dlg.getByRole("button", { name: /save/i })).toHaveCount(0);
    await expect(dlg.getByText(/PRIVATE KEY/)).toHaveCount(0);

    // There is no footer Close — the header X is the whole dismiss vocabulary for a read-only
    // dialog.
    await expect(dlg.getByRole("button", { name: "Close" })).toHaveCount(1);
    await dlg.getByRole("button", { name: "Close" }).click();
    await expect(dlg).toBeHidden();
  });

  test("kebab → View details opens the same read-only dialog", async ({ page }) => {
    await gotoKpList(page);
    const menu = await openKebab(page, KP.gamma);
    await menu.getByRole("menuitem", { name: "View details" }).click();
    const dlg = page.getByRole("dialog", { name: KP.gamma });
    await expect(dlg).toBeVisible();
    await expect(dlg.getByText(KP_KIND, { exact: true })).toBeVisible();
    // x509 → the Type row reads "x509"; the long value's label is
    // "Certificate", inside the Details disclosure.
    await expect(dlg.getByText("x509", { exact: true })).toBeVisible();
    await dlg.getByRole("button", { name: "Details" }).click();
    await expect(dlg.getByText("Certificate", { exact: true })).toBeVisible();
  });
});

/* ========================================================================== *
 * I. DELETE — single simple-confirm (NO type-to-confirm) + bulk PARTIAL        *
 *    success (one 404, the rest 204) surfacing per-name outcomes.             *
 * ========================================================================== */

test.describe("Key Pairs — delete (mock)", () => {
  test("single: simple confirm (no type-to-confirm box) + in-use caveat → DELETE 204 → row gone + toast", async ({
    page,
  }) => {
    const ctx = await gotoKpList(page);

    const menu = await openKebab(page, KP.alpha);
    await menu.getByRole("menuitem", { name: "Delete" }).click();
    const dlg = page.getByRole("dialog", { name: "Delete Key Pair" });
    await expect(dlg).toBeVisible();

    // SIMPLE confirm — there is NO type-to-confirm text box.
    await expect(dlg.getByRole("textbox")).toHaveCount(0);
    // The in-use caveat copy is present.
    await expect(dlg.getByText(/Instances already using this key keep their access/)).toBeVisible();

    await dlg.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(successToast(page, `Deleted Key Pair ${KP.alpha}`)).toBeVisible();
    expect(ctx.calls.deletes).toContain(KP.alpha);
    await expect(row(page, KP.alpha)).toHaveCount(0, { timeout: 10_000 });
  });

  test("bulk partial success — one 404, the rest 204 → Sonner partial-success toast (no result dialog); selection clears; list reflects deletions", async ({
    page,
  }) => {
    // beta-key DELETE 404s; alpha-key + gamma-cert succeed.
    const ctx = await gotoKpList(page, { fail: { deleteMiss: new Set([KP.beta]) } });

    // Select the three rows.
    for (const name of [KP.alpha, KP.beta, KP.gamma]) {
      await row(page, name).getByRole("checkbox", { name: "Select row" }).click();
    }
    // The selection bar fans out the bulk delete.
    await page.getByRole("button", { name: "Delete", exact: true }).first().click();
    const confirm = page.getByRole("dialog", { name: "Delete Key Pairs" });
    await expect(confirm).toBeVisible();
    await confirm.getByRole("button", { name: "Delete 3 key pairs", exact: true }).click();

    // Partial success → a Sonner success toast (partial branch in removeKeypairs).
    // There is no "Delete results" modal.
    await expect(
      page.locator('[data-sonner-toast][data-type="success"]'),
    ).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole("dialog", { name: "Delete results" })).toHaveCount(0);

    // One DELETE per name — no batch endpoint (partial success is genuine).
    expect(ctx.calls.deletes).toEqual(
      expect.arrayContaining([KP.alpha, KP.beta, KP.gamma]),
    );

    // List reflects the successful deletions; the failed row remains; selection
    // cleared (no selection bar).
    await expect(row(page, KP.alpha)).toHaveCount(0, { timeout: 10_000 });
    await expect(row(page, KP.gamma)).toHaveCount(0);
    await expect(row(page, KP.beta)).toBeVisible();
    await expect(page.getByText(/\bselected\b/)).toHaveCount(0);
  });
});
