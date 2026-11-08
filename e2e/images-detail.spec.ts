/**
 * Images (Glance v2) detail E2E flows (Playwright) for the ImagesDetailClient →
 * ImagesDetailScreen screen (route /images/[id]).
 *
 * The detail surface reads and writes directly to Glance through the OpenStack proxy
 * (`/api/openstack/<region>/glance/...` + X-Auth-Token); there is no skyline image path.
 * This suite covers the full operator detail journey on the Glance route-mock (the list
 * harness in `fixtures/mock-images.ts`, extended here for {id} / file).
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * E2E FLOW MODEL
 *
 * Grounded in the Glance v2 image API (image / json-patch / actions / file) and the
 * implementation (use-image-detail.ts, use-image-detail-actions.ts, use-image-actions.ts,
 * ImagesDetailClient.tsx). The detail page has no Members section. The killed-state
 * recovery is an enabled "Create replacement image" deep-link into a pre-seeded
 * /images/new (Glance has no in-place re-import), and a primary-read failure renders a
 * full-page error (no identity chrome over a non-existent object). The deep coverage of
 * both lives in the companion images-detail-recovery.spec.ts; the killed and data-state
 * cases here assert the controls' presence and recovery.
 *
 * Flow: "Inspect & administer a boot image"
 *  | #  | User action                          | System response                                 |
 *  |----|--------------------------------------|-------------------------------------------------|
 *  | 1  | List → row kebab → View details      | navigate to /images/{id}; identity header       |
 *  | 2  | Read header                          | editable Name · copyable full UUID · status chip|
 *  | 3  | Read Overview grid                   | fixed field order; disk/container format R/O    |
 *  | 4  | Expand Properties                    | os_/hw_ k/v list (KeyValueSection); empty → "No custom properties yet."|
 *  | 5  | Edit metadata                        | PATCH json-patch media type; ONLY changed fields;|
 *  |    |                                      | disk/container_format NEVER patched, shown R/O   |
 *  | 6  | Add / edit / remove property         | PATCH add | replace | remove /<key>             |
 *  | 7  | Admin Deactivate / Reactivate        | POST /actions/*; status flips; Download disables |
 *  | 8  | Protect / Unprotect · Download via CLI| PATCH /protected; CLI dialog (active only), no GET|
 *  | 9  | Delete                               | protected → unprotect-first blocker; 409 verbatim;|
 *  |    |                                      | clean → type-name → 204 → back to /images        |
 *  | 10 | Killed image                         | fault panel + reason; Create replacement (deep-link); Delete|
 *  | 11 | Data states                          | loading / full-page error+retry / not-found(404)  |
 * ─────────────────────────────────────────────────────────────────────────────
 */
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import {
  installImagesMock,
  detailImages,
  detailKilled,
  IMG_IDS,
  type ImageMockCtx,
  type ImageMockInit,
} from "./fixtures/mock-images";

// A taller viewport keeps the action bar + accordion + dialogs in view.
test.use({ viewport: { width: 1440, height: 1500 } });

const JSON_PATCH_CT = "application/openstack-images-v2.1-json-patch";

/* --------------------------------- helpers -------------------------------- */

async function gotoDetail(
  page: Page,
  id: string,
  init: ImageMockInit = {},
): Promise<ImageMockCtx> {
  const ctx = await installImagesMock(page, { images: detailImages(), ...init });
  await page.goto(`/images/${id}`);
  return ctx;
}

function dialog(page: Page) {
  return page.getByRole("dialog");
}

/** Open the header's "More" dropdown (Add property / Protect / Delete last). */
async function openMore(page: Page) {
  await page.getByRole("button", { name: "More", exact: true }).click();
}

/** Open More then click a menuitem by its accessible name. */
async function clickMenuItem(page: Page, name: string) {
  await openMore(page);
  await page.getByRole("menuitem", { name, exact: true }).click();
}
function toast(page: Page, type: "loading" | "success" | "error") {
  return page.locator(`[data-sonner-toast][data-type="${type}"]`);
}
function toastTitle(page: Page, type: "loading" | "success" | "error") {
  return toast(page, type).locator("[data-title]");
}

/** Expand an Accordion section by its trigger label (no-op if already open). */
async function openSection(page: Page, label: string) {
  const trigger = page.getByRole("button", { name: new RegExp(`^${label}`) });
  await expect(trigger).toBeVisible();
  if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
}

/** Assert the Overview labels appear in the fixed field order. */
async function expectOverviewOrder(page: Page) {
  // textContent (not innerText) — innerText applies CSS text-transform:uppercase
  // that the label styling uses, which would break the case-sensitive indexOf.
  const text = (await page.locator("#section-overview").textContent()) ?? "";
  // Virtual Size is not part of the Overview.
  const labels = [
    "Checksum",
    "Size",
    "Min Disk / Min RAM",
    "Disk Format",
    "Container Format",
    "Visibility",
    "Created",
    "Updated",
    "Protected",
    "Project",
    "Tags",
  ];
  let last = -1;
  for (const l of labels) {
    const idx = text.indexOf(l);
    expect(idx, `overview label "${l}" present & in order`).toBeGreaterThan(last);
    last = idx;
  }
}

/** Every json-patch op path observed across the whole run (for the read-only
 *  immutable-format guarantee). */
function allPatchPaths(ctx: ImageMockCtx): string[] {
  const paths: string[] = [];
  for (const p of ctx.calls.patch) {
    if (Array.isArray(p.ops)) {
      for (const op of p.ops as Array<{ path?: string }>) {
        if (op.path) paths.push(op.path);
      }
    }
  }
  return paths;
}

/* ========================================================================== *
 * A. DETAIL READ — entry point · identity header · overview · action bar
 * ========================================================================== */

test.describe("Images detail — read & header (mock)", () => {
  test("List row kebab → View details → navigate to /images/{id}", async ({ page }) => {
    await installImagesMock(page, {
      images: detailImages(),
    });
    await page.goto("/images");

    const row = page.getByRole("row", { name: /web-golden-2026-06/ });
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "Actions" }).click();
    await page.getByRole("menu", { name: "Actions" }).getByRole("menuitem", { name: "View details" }).click();

    await page.waitForURL(`**/images/${IMG_IDS.webGolden}`);
    await expect(page.getByRole("heading", { name: "web-golden-2026-06" })).toBeVisible();
  });

  test("identity header — name heading · copyable full UUID · status chip", async ({ page }) => {
    await gotoDetail(page, IMG_IDS.webGolden);

    await expect(page.getByRole("heading", { name: "web-golden-2026-06" })).toBeVisible();
    // The full UUID (not truncated) + a copy control.
    await expect(page.getByText(IMG_IDS.webGolden, { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Copy image ID" })).toBeVisible();
    // Status chip reuses the list taxonomy: active → "Active".
    await expect(page.getByText("Active", { exact: true }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Back to Images" })).toBeVisible();
  });

  test("overview grid renders in field order; disk/container format are read-only", async ({
    page,
  }) => {
    // admin: true — the Project field is admin-only (withheld entirely from a
    // non-admin, never rendered with a degraded value), so verifying its position in
    // the field order needs an admin session.
    await gotoDetail(page, IMG_IDS.webGolden, {
      admin: true,
    });
    await expect(page.getByRole("heading", { name: "web-golden-2026-06" })).toBeVisible();

    await expectOverviewOrder(page);

    const overview = page.locator("#section-overview");
    // Binary math with binary labels (one shared formatSize). Min Disk / Min RAM is
    // two `size` cells (GiB from Glance's min_disk, MiB from min_ram) inside one
    // field, so assert on the field container.
    await expect(overview.getByText("3.4 GiB")).toBeVisible(); // size
    const minSpec = overview.getByText("Min Disk / Min RAM").locator("..");
    await expect(minSpec).toContainText("20 GiB");
    await expect(minSpec).toContainText("2 GiB");
    await expect(overview.getByText("sha512:", { exact: false })).toBeVisible(); // checksum (multihash)

    // disk_format / container_format are immutable post-data → shown read-only
    // with the "Immutable once image data exists" affordance.
    const diskRo = overview.locator('[title="Immutable once image data exists"]', { hasText: "qcow2" });
    const ctrRo = overview.locator('[title="Immutable once image data exists"]', { hasText: "bare" });
    await expect(diskRo).toBeVisible();
    await expect(ctrRo).toBeVisible();
  });

  test("action bar exposes the state-gated controls", async ({ page }) => {
    await gotoDetail(page, IMG_IDS.webGolden);
    await expect(page.getByRole("heading", { name: "web-golden-2026-06" })).toBeVisible();
    // Visible: Edit metadata (primary) + Download via CLI. Protect / Delete (last)
    // live in the "More" dropdown. "Add property" is not in the menu — the section's
    // own "+" row is the only Add, so the menu must not carry a duplicate.
    for (const name of ["Edit metadata", "Download via CLI"]) {
      await expect(page.getByRole("button", { name, exact: true }).first()).toBeEnabled();
    }
    await openMore(page);
    for (const name of ["Protect", "Delete"]) {
      await expect(page.getByRole("menuitem", { name, exact: true })).not.toHaveAttribute(
        "aria-disabled",
        "true",
      );
    }
    await expect(page.getByRole("menuitem", { name: "Add property", exact: true })).toHaveCount(0);
  });

  test("Properties lists the os_/hw_ custom metadata (sorted) — a key/value list, not a table", async ({ page }) => {
    // Properties render as a KeyValueSection — asserted on text content, never on
    // row/cell/table structure.
    await gotoDetail(page, IMG_IDS.webGolden);
    await openSection(page, "Properties");
    const props = page.locator("#section-properties");
    await expect(page.getByRole("table")).toHaveCount(0);
    for (const key of ["architecture", "hw_disk_bus", "kernel_id", "os_distro", "os_version"]) {
      await expect(props.getByText(key, { exact: true })).toBeVisible();
    }
    await expect(props.getByText("virtio", { exact: true })).toBeVisible();
  });
});

/* ========================================================================== *
 * B. EDIT METADATA — JSON-Patch media type · ONLY changed fields · R/O formats
 * ========================================================================== */

test.describe("Images detail — edit metadata (json-patch) (mock)", () => {
  test("Save with several changes → PATCH json-patch media type, ONLY changed fields, formats absent", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, IMG_IDS.webGolden);
    await page.getByRole("button", { name: "Edit metadata", exact: true }).first().click();

    const dlg = dialog(page);
    // FormDialog title is the bare verb+type, not a "…metadata" suffix: "Edit image".
    await expect(dlg.getByRole("heading", { name: "Edit image" })).toBeVisible();

    // The immutable formats are shown READ-ONLY inside the dialog (never editable).
    // The group's rendered heading is its bare `title` — "readonly" is a
    // FormDialog `variant` controlling layout/behaviour, not prefixed text.
    await expect(dlg.getByText("Immutable post-data")).toBeVisible();
    await expect(dlg.getByText("Disk format")).toBeVisible();
    await expect(dlg.getByText("Container format")).toBeVisible();

    // Change name, min disk, visibility (shared→community), and protected.
    await dlg.locator("#cf-img-name").fill("web-golden-renamed");
    await dlg.locator("#cf-img-mindisk").fill("16");
    await dlg.getByRole("tab", { name: "Community" }).click();
    await dlg.getByRole("switch").click(); // protected false → true
    await dlg.getByRole("button", { name: "Save" }).click();

    await expect(toastTitle(page, "success")).toContainText("Edited Metadata on Image");
    expect(ctx.calls.patch).toHaveLength(1);
    const { ops, contentType } = ctx.calls.patch[0];

    // Glance's REQUIRED json-patch media type — not application/json.
    expect(contentType).toBe(JSON_PATCH_CT);

    // ONLY the changed fields, as `replace` ops.
    expect(ops).toEqual(
      expect.arrayContaining([
        { op: "replace", path: "/name", value: "web-golden-renamed" },
        { op: "replace", path: "/min_disk", value: 16 },
        { op: "replace", path: "/visibility", value: "community" },
        { op: "replace", path: "/protected", value: true },
      ]),
    );
    expect(ops).toHaveLength(4); // min_ram untouched → absent

    // disk_format / container_format are NEVER in the patch.
    const paths = (ops as Array<{ path: string }>).map((o) => o.path);
    expect(paths).not.toContain("/disk_format");
    expect(paths).not.toContain("/container_format");
    expect(allPatchPaths(ctx)).not.toContain("/disk_format");
    expect(allPatchPaths(ctx)).not.toContain("/container_format");
  });

  test("changing ONLY the name emits a single /name replace op", async ({ page }) => {
    const ctx = await gotoDetail(page, IMG_IDS.webGolden);
    await page.getByRole("button", { name: "Edit metadata", exact: true }).first().click();
    const dlg = dialog(page);
    await dlg.locator("#cf-img-name").fill("just-a-rename");
    await dlg.getByRole("button", { name: "Save" }).click();

    await expect(toastTitle(page, "success")).toContainText("Edited Metadata on Image");
    expect(ctx.calls.patch).toHaveLength(1);
    expect(ctx.calls.patch[0].ops).toEqual([{ op: "replace", path: "/name", value: "just-a-rename" }]);
    expect(ctx.calls.patch[0].contentType).toBe(JSON_PATCH_CT);
  });

  test("admin Edit dialog exposes the Public visibility option", async ({ page }) => {
    await gotoDetail(page, IMG_IDS.webGolden, {
      admin: true,
    });
    await page.getByRole("button", { name: "Edit metadata", exact: true }).first().click();
    await expect(dialog(page).getByRole("tab", { name: "Public" })).toBeVisible();
  });

  test("non-admin Edit dialog omits the Public visibility option", async ({ page }) => {
    await gotoDetail(page, IMG_IDS.webGolden);
    await page.getByRole("button", { name: "Edit metadata", exact: true }).first().click();
    const dlg = dialog(page);
    await expect(dlg.getByRole("tab", { name: "Private" })).toBeVisible();
    await expect(dlg.getByRole("tab", { name: "Public" })).toHaveCount(0);
  });
});

/* ========================================================================== *
 * C. PROPERTIES — add (add) · edit (replace) · remove (remove) · empty
 * ========================================================================== */

test.describe("Images detail — properties (mock)", () => {
  test("Add property from the section's '+' row → PATCH add /<key> (json-patch media type)", async ({ page }) => {
    // Add is reached only through the section's own "+" row; the action bar has no
    // duplicate. No dialog anywhere in this flow.
    const ctx = await gotoDetail(page, IMG_IDS.webGolden);
    await openSection(page, "Properties");

    const dlg = dialog(page);
    const props = page.locator("#section-properties");
    // The "+" row's accessible name is the section's addLabel; the editor's
    // commit button is the exact "Add", so the two never collide.
    await props.getByRole("button", { name: "Add property", exact: true }).click();
    await expect(dlg).toHaveCount(0);
    await props.getByRole("textbox", { name: "New property key" }).fill("hw_vif_model");
    await props.getByRole("textbox", { name: "New property value" }).fill("e1000");
    await props.getByRole("button", { name: "Add", exact: true }).click();

    await expect(toastTitle(page, "success")).toContainText("hw_vif_model");
    expect(ctx.calls.patch).toHaveLength(1);
    expect(ctx.calls.patch[0].ops).toEqual([{ op: "add", path: "/hw_vif_model", value: "e1000" }]);
    expect(ctx.calls.patch[0].contentType).toBe(JSON_PATCH_CT);
    await expect(dlg).toHaveCount(0);

    // After the refetch the new property is in the list.
    await expect(page.locator("#section-properties").getByText("hw_vif_model", { exact: true })).toBeVisible();
  });

  test("Edit a property → PATCH replace /<key>, in the row — no dialog", async ({ page }) => {
    const ctx = await gotoDetail(page, IMG_IDS.webGolden);
    await openSection(page, "Properties");
    const props = page.locator("#section-properties");
    await props.getByRole("button", { name: "Edit property hw_disk_bus" }).click();

    await expect(dialog(page)).toHaveCount(0);
    const value = props.getByRole("textbox", { name: "Value for hw_disk_bus" });
    await expect(value).toBeVisible();
    await value.fill("scsi");
    await props.getByRole("button", { name: "Save" }).click();

    await expect(toastTitle(page, "success")).toContainText("hw_disk_bus");
    expect(ctx.calls.patch[0].ops).toEqual([{ op: "replace", path: "/hw_disk_bus", value: "scsi" }]);
    expect(ctx.calls.patch[0].contentType).toBe(JSON_PATCH_CT);
  });

  test("Remove a property → confirm → PATCH remove /<key>", async ({ page }) => {
    const ctx = await gotoDetail(page, IMG_IDS.webGolden);
    await openSection(page, "Properties");
    await page.locator("#section-properties").getByRole("button", { name: "Remove property architecture" }).click();

    const dlg = dialog(page);
    await expect(dlg.getByRole("heading", { name: "Remove property" })).toBeVisible();
    // ConfirmDialog's confirm button is the bare verb: "Remove".
    await dlg.getByRole("button", { name: "Remove", exact: true }).click();

    await expect(toastTitle(page, "success")).toContainText("architecture");
    expect(ctx.calls.patch[0].ops).toEqual([{ op: "remove", path: "/architecture" }]);
    expect(ctx.calls.patch[0].contentType).toBe(JSON_PATCH_CT);

    await expect(page.locator("#section-properties").getByText("architecture", { exact: true })).toHaveCount(0, {
      timeout: 10_000,
    });
  });

  // The copy affordance is opt-in per row (a UUID-shaped value only —
  // `extractImageProperties`), so `kernel_id` on the shared happy-path fixture is
  // what proves the contract; `os_distro` (`ubuntu`) never carries it.
  test("copies a UUID-shaped property's value (kernel_id) from its row", async ({ page }) => {
    // CopyButton (ValueCell.tsx) only raises the toast once the clipboard
    // write resolves; headless Chromium rejects it without this grant, and
    // the rejection is swallowed by design (load-balancers.spec.ts grants the same
    // permissions).
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await gotoDetail(page, IMG_IDS.webGolden);
    await openSection(page, "Properties");
    const props = page.locator("#section-properties");
    const row = props.getByText("kernel_id", { exact: true }).locator("..");
    await expect(props.getByText("os_distro", { exact: true }).locator("..").getByRole("button", { name: "Copy os_distro" })).toHaveCount(0);
    await row.hover();
    await row.getByRole("button", { name: "Copy kernel_id" }).click();
    await expect(toastTitle(page, "success")).toContainText("Copied kernel_id");
    // Proves the CORRECT value reached the clipboard, not just that a toast
    // with the right label appeared — a toast-only assertion would still pass
    // if the wrong row's value were copied.
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    expect(clip).toBe("8f14e45f-ceea-467a-9c1b-6f1a4dc0f2e3");
  });

  test("empty Properties → 'No custom properties yet.' (killed image carries none)", async ({ page }) => {
    await gotoDetail(page, IMG_IDS.brokenKilled);
    await openSection(page, "Properties");
    await expect(page.locator("#section-properties").getByText("No custom properties yet.")).toBeVisible();
  });

  // Add/Edit/Remove all ride the same edit gate (`editG`) — a killed image already
  // blocks Edit metadata ("Editing is unavailable while the import is in error"), so
  // it doubles as the natural fixture for "Properties controls are gated in the UI,
  // not just rejected server-side with a 403".
  test("Properties controls are disabled when the image can't be edited (killed)", async ({ page }) => {
    await gotoDetail(page, IMG_IDS.brokenKilled, {
      images: [{ ...detailKilled(), os_distro: "ubuntu" }],
    });
    await openSection(page, "Properties");
    const props = page.locator("#section-properties");
    await expect(props.getByText("os_distro", { exact: true })).toBeVisible();

    const reason = "Editing is unavailable while the import is in error";
    const editBtn = props.getByRole("button", { name: "Edit property os_distro" });
    const removeBtn = props.getByRole("button", { name: "Remove property os_distro" });
    await expect(editBtn).toBeDisabled();
    await editBtn.hover();
    await expect(page.getByRole("tooltip")).toHaveText(reason);
    await expect(removeBtn).toBeDisabled();
    await removeBtn.hover();
    await expect(page.getByRole("tooltip")).toHaveText(reason);
  });

  test("empty-state 'Add property' is disabled when the image can't be edited (killed)", async ({ page }) => {
    await gotoDetail(page, IMG_IDS.brokenKilled);
    await openSection(page, "Properties");
    const addBtn = page.locator("#section-properties").getByRole("button", { name: "Add property" });
    await expect(addBtn).toBeDisabled();
    await addBtn.hover();
    await expect(page.getByRole("tooltip")).toHaveText("Editing is unavailable while the import is in error");
  });
});

/* ========================================================================== *
 * D. ADMIN DEACTIVATE / REACTIVATE — section gating + download interlock
 * ========================================================================== */

test.describe("Images detail — admin deactivation (mock)", () => {
  test("admin: Deactivate an active image → POST /actions/deactivate → status flips, Download via CLI disables", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, IMG_IDS.webGolden, {
      admin: true,
    });
    await expect(page.getByRole("button", { name: "Download via CLI", exact: true }).first()).toBeEnabled();

    await openSection(page, "Deactivation");
    await page.locator("#section-deactivation").getByRole("button", { name: "Deactivate image" }).click();

    await expect(toastTitle(page, "success")).toContainText("Deactivated Image web-golden-2026-06");
    expect(ctx.calls.deactivate).toContain(IMG_IDS.webGolden);
    // Status chip flips and Download via CLI becomes disabled (only active images download).
    await expect(page.getByText("Deactivated", { exact: true }).first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole("button", { name: "Download via CLI", exact: true }).first()).toBeDisabled();
  });

  test("admin: Reactivate a deactivated image → POST /actions/reactivate → status flips", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, IMG_IDS.legacyDeactivated, { admin: true });
    await openSection(page, "Deactivation");
    await page.locator("#section-deactivation").getByRole("button", { name: "Reactivate image" }).click();

    await expect(toastTitle(page, "success")).toContainText("Reactivated Image legacy-appliance-v3");
    expect(ctx.calls.reactivate).toContain(IMG_IDS.legacyDeactivated);
    await expect(page.getByText("Active", { exact: true }).first()).toBeVisible({ timeout: 10_000 });
  });

  test("non-admin does NOT see the Deactivation section", async ({ page }) => {
    await gotoDetail(page, IMG_IDS.webGolden);
    await expect(page.getByRole("heading", { name: "web-golden-2026-06" })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Deactivation/ })).toHaveCount(0);
  });

  test("Download via CLI is disabled on a deactivated image with an explanatory reason", async ({ page }) => {
    await gotoDetail(page, IMG_IDS.legacyDeactivated);
    const dl = page.getByRole("button", { name: "Download via CLI", exact: true }).first();
    await expect(dl).toBeDisabled();
    await dl.hover();
    await expect(page.getByRole("tooltip")).toHaveText(/Reactivate the image to download it/);
  });
});

/* ========================================================================== *
 * E. PROTECT / DOWNLOAD / DELETE
 * ========================================================================== */

test.describe("Images detail — protect / download / delete (mock)", () => {
  test("Protect an unprotected image → PATCH /protected:true (json-patch) → label flips to Unprotect", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, IMG_IDS.webGolden);
    await clickMenuItem(page, "Protect");

    await expect(toastTitle(page, "success")).toContainText("Protected Image web-golden-2026-06");
    expect(ctx.calls.patch).toHaveLength(1);
    expect(ctx.calls.patch[0].ops).toEqual([{ op: "replace", path: "/protected", value: true }]);
    expect(ctx.calls.patch[0].contentType).toBe(JSON_PATCH_CT);
    // The control flips to Unprotect (in More) after the detail refetch.
    await openMore(page);
    await expect(page.getByRole("menuitem", { name: "Unprotect", exact: true })).toBeVisible({
      timeout: 10_000,
    });
  });

  test("Download via CLI on an active image → dialog shows the openstack image save command", async ({ page }) => {
    await gotoDetail(page, IMG_IDS.webGolden);
    await page.getByRole("button", { name: "Download via CLI", exact: true }).first().click();

    const dlg = dialog(page);
    // ViewDialog: with a `subject` passed, the title is the resource's own name (not a
    // generated verb+type) — "Download via CLI" is only the trigger's label.
    await expect(dlg.getByRole("heading", { name: "web-golden-2026-06" })).toBeVisible();
    await expect(dlg.getByText(
      `openstack image save --file web-golden-2026-06.qcow2 ${IMG_IDS.webGolden}`,
    )).toBeVisible();
  });

  test("Delete a PROTECTED image → unprotect-first blocker (no DELETE sent)", async ({ page }) => {
    const ctx = await gotoDetail(page, IMG_IDS.windows22); // protected, private
    await clickMenuItem(page, "Delete");

    const dlg = dialog(page);
    // Blocker shape: the dialog stays a Delete confirm — title "Delete Image" — that
    // pre-flights to a blocked "Protection" section; the footer secondary is
    // "Unprotect image", and no primary confirm button renders while a blocker carries
    // a secondary.
    await expect(dlg.getByRole("heading", { name: "Delete Image" })).toBeVisible();
    await expect(dlg.getByText("protected = true")).toBeVisible();
    await expect(dlg.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0);
    // No DELETE was issued — the blocker intercepts before any network call.
    expect(ctx.calls.deleteAttempt).toHaveLength(0);

    // Unprotect from the blocker → PATCH /protected:false.
    await dlg.getByRole("button", { name: "Unprotect image", exact: true }).click();
    await expect(toastTitle(page, "success")).toContainText("Unprotected Image windows-server-2022");
    expect(ctx.calls.patch[0].ops).toEqual([{ op: "replace", path: "/protected", value: false }]);
  });

  test("Delete a clean image → type the NAME → 204 → back to /images", async ({ page }) => {
    const ctx = await gotoDetail(page, IMG_IDS.webGolden);
    await clickMenuItem(page, "Delete");

    const dlg = dialog(page);
    await expect(dlg.getByRole("heading", { name: "Delete Image" })).toBeVisible();
    // ConfirmDialog's confirm button is the bare verb: "Delete".
    const confirm = dlg.getByRole("button", { name: "Delete", exact: true });
    await expect(confirm).toBeDisabled();
    await dlg.getByLabel("Type web-golden-2026-06 to confirm").fill("web-golden-2026-06");
    await expect(confirm).toBeEnabled();
    await confirm.click();

    await expect(toastTitle(page, "success")).toContainText("Deleted Image web-golden-2026-06");
    expect(ctx.calls.deleteOk).toContain(IMG_IDS.webGolden);
    await page.waitForURL("**/images", { timeout: 10_000 });
    await expect(page.getByRole("heading", { name: "Images" })).toBeVisible();
  });

  test("Delete an IN-USE image → 409 ImageInUse surfaced VERBATIM, stays on page", async ({ page }) => {
    const ctx = await gotoDetail(page, IMG_IDS.webGolden, {
      fail: { deleteInUse: new Set([IMG_IDS.webGolden]) },
    });
    await clickMenuItem(page, "Delete");

    const dlg = dialog(page);
    await dlg.getByLabel("Type web-golden-2026-06 to confirm").fill("web-golden-2026-06");
    // ConfirmDialog's confirm button is the bare verb: "Delete".
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();

    await expect(toast(page, "error")).toBeVisible({ timeout: 10_000 });
    await expect(toast(page, "error")).toContainText("is in use by one or more instances (ImageInUse)");
    expect(ctx.calls.deleteAttempt).toContain(IMG_IDS.webGolden);
    // Still on the detail page (delete rejected).
    await expect(page.getByRole("heading", { name: "web-golden-2026-06" })).toBeVisible();
  });
});

/* ========================================================================== *
 * F. KILLED PATH — fault panel + reason · Create replacement (deep-link) · Delete
 * ========================================================================== */
// Glance has no in-place re-import for a killed record, so the fault panel offers an
// enabled "Create replacement image" deep-link into a pre-seeded /images/new (not a
// disabled "Retry import"). The deep coverage (seed-param fidelity, with/without
// source_url, landing pre-fill) lives in images-detail-recovery.spec.ts; this asserts
// the control's presence + tooltip alongside Delete.

test.describe("Images detail — killed image (mock)", () => {
  test("fault panel shows the failure reason; 'Create replacement image' is ENABLED with the tooltip", async ({ page }) => {
    await gotoDetail(page, IMG_IDS.brokenKilled);
    await expect(page.getByRole("heading", { name: "broken-import-test" })).toBeVisible();
    await expect(page.getByText("Import failed")).toBeVisible();
    await expect(page.getByText("web-download failed: 404 fetching source URI.")).toBeVisible();

    // "Create replacement image" is the recovery control — enabled (it only navigates
    // to a pre-seeded create form; it never fakes a re-import) and next to
    // "Delete image" in the fault panel, carrying a tooltip.
    const replace = page.getByRole("button", { name: "Create replacement image" });
    await expect(replace).toBeVisible();
    await expect(replace).toBeEnabled();
    await expect(page.getByRole("button", { name: "Retry import" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Delete image" }).first()).toBeVisible();
    // The tooltip is the wrapping anchor/button title attribute.
    await expect(
      page.locator('[title*="opens Create image pre-filled"]'),
    ).toBeVisible();
  });

  test("killed image is still deletable from the fault panel → back to /images", async ({ page }) => {
    const ctx = await gotoDetail(page, IMG_IDS.brokenKilled);
    await expect(page.getByRole("heading", { name: "broken-import-test" })).toBeVisible();
    // The fault panel's "Delete image" opens the type-confirm dialog.
    await page.getByRole("button", { name: "Delete image" }).first().click();

    const dlg = dialog(page);
    await expect(dlg.getByRole("heading", { name: "Delete Image" })).toBeVisible();
    await dlg.getByLabel("Type broken-import-test to confirm").fill("broken-import-test");
    // ConfirmDialog's confirm button is the bare verb: "Delete".
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();

    await expect(toastTitle(page, "success")).toContainText("Deleted Image broken-import-test");
    expect(ctx.calls.deleteOk).toContain(IMG_IDS.brokenKilled);
    await page.waitForURL("**/images", { timeout: 10_000 });
  });
});

/* ========================================================================== *
 * G. DATA STATES — loading · page error+retry · not-found(404)
 * ========================================================================== */

test.describe("Images detail — data states (mock)", () => {
  test("page loading skeleton resolves to the detail", async ({ page }) => {
    await installImagesMock(page, { images: detailImages(), delayMs: 1000 });
    await page.goto(`/images/${IMG_IDS.webGolden}`);
    // Back button is always present; the title is absent until the read resolves.
    await expect(page.getByRole("button", { name: "Back to Images" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "web-golden-2026-06" })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "web-golden-2026-06" })).toBeVisible({ timeout: 6_000 });
  });

  test("primary-read failure → full-page error → Retry recovers", async ({ page }) => {
    // A primary-read failure renders a full-page error (no identity chrome over a
    // non-existent object), not an inline banner. Deeper coverage (non-leaky detail,
    // no action bar, Back to Images) lives in images-detail-recovery.spec.ts; this
    // asserts the recovery.
    const ctx = await installImagesMock(page, {
      images: detailImages(),
      fail: { getOne: new Set([IMG_IDS.webGolden]) },
    });
    await page.goto(`/images/${IMG_IDS.webGolden}`);
    await expect(page.getByRole("heading", { name: /Couldn.t load this image/ })).toBeVisible({ timeout: 10_000 });

    ctx.fail.getOne = new Set();
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(page.getByRole("heading", { name: "web-golden-2026-06" })).toBeVisible({ timeout: 10_000 });
  });

  test("not-found (404) → friendly 'Image not found' + Back to Images", async ({ page }) => {
    await installImagesMock(page, { images: detailImages() });
    await page.goto("/images/00000000-0000-4000-8000-000000000000");
    await expect(page.getByRole("heading", { name: "Image not found" })).toBeVisible({ timeout: 10_000 });
    // Two "Back to Images" affordances on this surface: the top back link + the
    // not-found CTA. Assert the recovery CTA is present.
    await expect(page.getByRole("button", { name: "Back to Images" }).last()).toBeVisible();
  });
});

/* ========================================================================== *
 * H. ACCESSIBILITY
 * ========================================================================== */

test.describe("Images detail — accessibility", () => {
  // Zero axe violations at any impact level, color-contrast excepted (report-only;
  // CONTRIBUTING.md, "Accessibility baseline") — same pattern as e2e/ports-detail.spec.ts's
  // own sweep. Properties expanded so the shared KeyValueSection rows are actually in
  // the DOM.
  test("axe sweep — Properties expanded (color-contrast excepted)", async ({ page }) => {
    await gotoDetail(page, IMG_IDS.webGolden);
    await openSection(page, "Properties");
    await expect(page.locator("#section-properties").getByText("os_distro", { exact: true })).toBeVisible();

    const results = await new AxeBuilder({ page }).disableRules(["color-contrast"]).analyze();
    expect(
      results.violations,
      results.violations.map((v) => `${v.id} (${v.impact}): ${v.help}`).join("\n"),
    ).toEqual([]);

    // Contrast is report-only, but findings are never silently discarded — a second,
    // undisabled pass logs any color-contrast violations without asserting on them.
    const withContrast = await new AxeBuilder({ page }).analyze();
    for (const v of withContrast.violations.filter((v) => v.id === "color-contrast")) {
      for (const node of v.nodes) {
        console.log(`color-contrast (${v.impact}): ${v.help} — ${node.target.join(" ")}`);
      }
    }
  });
});
