/**
 * Images (Glance v2) CREATE E2E flows (Playwright) for the ImagesCreateClient
 * screen (route /images/new — the static `new` segment under [type]). The create
 * surface reads + writes DIRECT to Glance via the OpenStack proxy
 * (`/api/openstack/<region>/glance/...` + X-Auth-Token) — there is NO skyline
 * image-write path. This suite drives the async import/upload crux on the Glance
 * route-mock (the LIST harness in `fixtures/mock-images.ts`, extended for
 * info/import · create · import · stage · file).
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * E2E FLOW MODEL
 *
 * Grounded in the Glance v2 image-create + interop-import API
 * (`POST /v2/images` → `POST /import` web-download | `PUT /stage` + `POST /import`
 * glance-direct | legacy `PUT /file`; `GET /v2/info/import` discovery) and the
 * implementation (use-image-create.ts, image-create-validate.ts,
 * ImagesCreateClient.tsx, glance.ts). The collapse-pill note copy is exercised by
 * gating/visibility only, not by its exact wording; a killed import offers
 * "Create replacement image" (Glance has no in-place re-import), proven on the
 * detail page.
 *
 * Flow: "Import a boot image into the project catalogue"
 *  | #  | User action                          | System response                                  |
 *  |----|--------------------------------------|--------------------------------------------------|
 *  | 1  | Open /images/new                     | title; source tabs GATED on GET /v2/info/import  |
 *  | 2  | (both) From URL + Upload file tabs   | tablist; (web only) URL pill; (direct) upload    |
 *  |    |                                      | pill; (none) legacy-file pill — assert VISIBILITY |
 *  | 3  | Create via URL (web-download)        | POST /images (flat, queued) → POST /import        |
 *  |    |                                      | {method:{name:web-download,uri}} → redirect to    |
 *  |    |                                      | /images/{id}; poll importing → settles active     |
 *  | 4  | Create via Upload (glance-direct)    | POST /images → PUT /stage (octet-stream, raw      |
 *  |    |                                      | body) → POST /import {glance-direct} → redirect+   |
 *  |    |                                      | poll; no-resume warning; indeterminate progress   |
 *  | 5  | Killed import                        | detail fault panel + reason; Create replacement   |
 *  |    |                                      | image offered; Delete works                       |
 *  | 6  | Validation                           | empty → inline errors; CTA enabled-with-reason     |
 *  |    |                                      | (title), never disabled; malformed URL rejected    |
 *  | 7  | Advanced group                       | collapsed default; Protected · Tags · os_distro/   |
 *  |    |                                      | os_version · k/v props fold into the flat body     |
 *  | 8  | public = admin-only                  | admin sees Public radio; non-admin does not        |
 *  | 9  | States                               | submit failure (create 4xx/quota) keeps the form   |
 *  |    |                                      | with the VERBATIM Glance fault                     |
 * ─────────────────────────────────────────────────────────────────────────────
 */
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import {
  installImagesMock,
  emptyImages,
  NEW_IMAGE_ID,
  type ImageMockCtx,
  type ImageMockInit,
} from "./fixtures/mock-images";

// A tall viewport keeps the source card, details, advanced group + footer in view.
test.use({ viewport: { width: 1440, height: 1600 } });

const OCTET_STREAM = "application/octet-stream";

/* --------------------------------- helpers -------------------------------- */

async function gotoCreate(page: Page, init: ImageMockInit = {}): Promise<ImageMockCtx> {
  // Start from an empty catalogue — the create flow never depends on existing
  // rows, and an empty list keeps the redirect-target detail deterministic.
  const ctx = await installImagesMock(page, { images: emptyImages(), ...init });
  await page.goto("/images/new");
  await expect(page.getByRole("heading", { name: "Create Image" })).toBeVisible();
  return ctx;
}

function toast(page: Page, type: "loading" | "success" | "error") {
  return page.locator(`[data-sonner-toast][data-type="${type}"]`);
}
function toastTitle(page: Page, type: "loading" | "success" | "error") {
  return toast(page, type).locator("[data-title]");
}

/** The Advanced collapsible toggle (scoped to the section — the rail also has an
 *  "Advanced" step). The shared CreateShell chevron button has no
 *  `aria-expanded` attribute — open/closed state is conveyed by its accessible
 *  name alone ("Expand section" / "Collapse section"; see CreateShell.tsx). */
function advToggle(page: Page) {
  return page.locator("#grp-advanced").getByRole("button", { name: /Expand section|Collapse section/ }).first();
}
async function openAdvanced(page: Page) {
  const t = advToggle(page);
  if ((await t.getAttribute("aria-label")) === "Expand section") await t.click();
}

/** Fill the always-required Name + Disk format (the shared spine of every create). */
async function fillRequired(page: Page, name: string, disk = "qcow2") {
  await page.locator("#ic-name").fill(name);
  await page.locator("#ic-disk").selectOption(disk);
}

/** The shared CreateShell keeps every collapsible section's body MOUNTED and
 *  clips it via a CSS grid-rows transition (`.bodyWrap` collapses to 0 height)
 *  rather than unmounting it. Playwright's `toBeVisible()`/`toHaveCount()` on
 *  inner content ignores ancestor overflow-clipping, so assert the collapsed
 *  wrapper's own bounding box is zero-height instead. */
async function collapsedWrapHeight(page: Page, text: string): Promise<number> {
  return page.getByText(text).evaluate((n) => {
    const wrap = n.closest('[class*="bodyWrap"]') as HTMLElement | null;
    return wrap ? wrap.getBoundingClientRect().height : -1;
  });
}

/* ========================================================================== *
 * A. PAGE LOAD + IMPORT-METHOD GATING (GET /v2/info/import drives the tabs)
 * ========================================================================== */

test.describe("Images create — source gating (mock)", () => {
  test("both methods → From URL + Upload file tabs; URL field is the default", async ({ page }) => {
    const ctx = await gotoCreate(page, { importMethods: ["web-download", "glance-direct", "copy-image"] });

    // Tablist with both source tabs.
    await expect(page.getByRole("tab", { name: "From URL" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Upload file" })).toBeVisible();
    // Default source is From URL → the URL field shows, the dropzone does not.
    await expect(page.locator("#ic-url")).toBeVisible();
    await expect(page.locator("#ic-file")).toHaveCount(0);
    // The gating read was issued.
    expect(ctx.calls.importInfo).toBeGreaterThan(0);
  });

  test("web-download only → URL-only collapse (no Upload tab, URL field shown)", async ({ page }) => {
    await gotoCreate(page, { importMethods: ["web-download"] });
    // Collapsed to a single pill — no tablist.
    await expect(page.getByRole("tab", { name: "Upload file" })).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "From URL" })).toHaveCount(0);
    // Visibility is what we assert (not the note copy): the URL input is present and the file
    // dropzone is absent.
    await expect(page.locator("#ic-url")).toBeVisible();
    await expect(page.locator("#ic-file")).toHaveCount(0);
  });

  test("glance-direct only → upload-only collapse (dropzone shown, no URL field)", async ({ page }) => {
    await gotoCreate(page, { importMethods: ["glance-direct"] });
    await expect(page.getByRole("tab", { name: "From URL" })).toHaveCount(0);
    await expect(page.locator("#ic-file")).toHaveCount(1);
    await expect(page.locator("#ic-url")).toHaveCount(0);
    // No-resume honesty is shown for any upload source.
    await expect(page.getByText(/Uploads can.t resume/)).toBeVisible();
  });

  test("no method enabled → legacy upload-only collapse (dropzone shown)", async ({ page }) => {
    await gotoCreate(page, { importMethods: [] });
    await expect(page.getByRole("tab", { name: "From URL" })).toHaveCount(0);
    await expect(page.locator("#ic-file")).toHaveCount(1);
    await expect(page.locator("#ic-url")).toHaveCount(0);
    await expect(page.getByText(/Uploads can.t resume/)).toBeVisible();
  });

  test("import-info failure → optimistic 'both' fallback (form stays fully usable)", async ({ page }) => {
    await gotoCreate(page, { importInfoFail: true });
    // The gating read failed, but the form falls back to both tabs (the hint is
    // not a primary data surface; a genuinely-unavailable method surfaces a
    // verbatim Glance fault on submit instead).
    await expect(page.getByRole("tab", { name: "From URL" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Upload file" })).toBeVisible();
  });
});

/* ========================================================================== *
 * B. CREATE VIA URL IMPORT (web-download) — POST /images → POST /import → poll
 * ========================================================================== */

test.describe("Images create — URL import (web-download) (mock)", () => {
  test("fill URL → POST /images (flat, queued) THEN POST /import {web-download,uri} → redirect to detail → accepted toast → detail settles active", async ({
    page,
  }) => {
    const URI = "https://cloud-images.example.com/ubuntu-22.04.qcow2";
    const ctx = await gotoCreate(page, {
      importMethods: ["web-download", "glance-direct"],
      // Manual gating: the image stays transient on the detail until we open the
      // gate, so the importing chip is deterministically observable (no race).
      createSettle: { settleTo: "active", settle: "manual" },
    });

    await fillRequired(page, "ubuntu-web-import", "qcow2");
    await page.locator("#ic-url").fill(URI);
    await page.getByRole("button", { name: "Create image" }).click();

    // 1) The create record POST — FLAT body (no { image: ... } wrapper), queued.
    await expect.poll(() => ctx.calls.create.length).toBe(1);
    const body = ctx.calls.create[0].body;
    expect(body).toMatchObject({
      name: "ubuntu-web-import",
      disk_format: "qcow2",
      container_format: "bare",
      visibility: "private",
      protected: false,
    });
    // No nested wrapper, no disk/container format mutation surprises.
    expect(body).not.toHaveProperty("image");

    // 2) THEN the interop-import handoff — web-download with the source URI.
    await expect.poll(() => ctx.calls.import.length).toBe(1);
    expect(ctx.calls.import[0]).toEqual({
      id: NEW_IMAGE_ID,
      method: { name: "web-download", uri: URI },
    });
    // Legacy stage/file legs are NOT used for a web-download import.
    expect(ctx.calls.stage).toHaveLength(0);
    expect(ctx.calls.fileUpload).toHaveLength(0);

    // 3) Redirect to the new image's DETAIL the moment the record exists.
    await page.waitForURL(`**/images/${NEW_IMAGE_ID}`, { timeout: 15_000 });
    await expect(page.getByRole("heading", { name: "ubuntu-web-import" })).toBeVisible({ timeout: 15_000 });

    // The detached tracked toast ends at ACCEPTANCE — Glance has the data and
    // the op stops there, so this is asserted here rather than after the settle
    // below: a self-dismissing toast is long gone by then.
    await expect(toastTitle(page, "success")).toContainText("Image “ubuntu-web-import” is being imported", {
      timeout: 15_000,
    });
    // The create-success toast carries an "Open image" deep-link action.
    await expect(toast(page, "success").getByRole("button", { name: "Open image" })).toBeVisible();

    // 4) The transient poll shows importing (gate closed → stays transient). The
    // header chip renders the transient label with a trailing ellipsis
    // ("Importing…"); scope to main so the toast description is not matched.
    await expect(page.getByRole("main").getByText(/^(Importing|Queued|Saving)/).first()).toBeVisible({
      timeout: 10_000,
    });

    // Open the settle gate → the next poll settles the image ACTIVE.
    ctx.created.settleGate = true;
    // The DETAIL page, not the toast, is where the import's outcome shows.
    await expect(page.getByText("Active", { exact: true }).first()).toBeVisible({ timeout: 15_000 });
  });

  test("collapsed web-download deployment still creates via URL import", async ({ page }) => {
    const URI = "https://mirror.example.com/debian-12.qcow2";
    const ctx = await gotoCreate(page, { importMethods: ["web-download"] });
    await fillRequired(page, "debian-url", "qcow2");
    await page.locator("#ic-url").fill(URI);
    await page.getByRole("button", { name: "Create image" }).click();

    await expect.poll(() => ctx.calls.import.length).toBe(1);
    expect(ctx.calls.import[0].method).toEqual({ name: "web-download", uri: URI });
    await page.waitForURL(`**/images/${NEW_IMAGE_ID}`, { timeout: 15_000 });
    // Auto-settle → the detail reaches active.
    await expect(page.getByText("Active", { exact: true }).first()).toBeVisible({ timeout: 15_000 });
  });
});

/* ========================================================================== *
 * C. CREATE VIA UPLOAD FILE (glance-direct) — stage (octet-stream) + import
 * ========================================================================== */

test.describe("Images create — upload file (glance-direct) (mock)", () => {
  test("select a file → POST /images → PUT /stage (octet-stream raw body) → POST /import {glance-direct} → redirect + poll", async ({
    page,
  }) => {
    const FILE_BYTES = "MOCK-QCOW2-IMAGE-CONTENT-PAYLOAD"; // 31 bytes
    const ctx = await gotoCreate(page, {
      importMethods: ["web-download", "glance-direct"],
      createSettle: { settleTo: "active", settle: "manual" },
    });

    // Switch to the Upload file source and select a (mock) file.
    await page.getByRole("tab", { name: "Upload file" }).click();
    await page.locator("#ic-file").setInputFiles({
      name: "app-base.qcow2",
      mimeType: OCTET_STREAM,
      buffer: Buffer.from(FILE_BYTES),
    });
    // The selected-file card shows the name. No progress bar yet — it animates
    // only once a submit is in flight (not on mere file-select); no byte %.
    // CreateShell echoes the section's own subtitle (also "app-base.qcow2") in the
    // section header, so scope to the selected-file card's own name element.
    await expect(page.locator('[class*="fileName"]', { hasText: "app-base.qcow2" })).toBeVisible();
    await expect(page.getByText(/Uploads can.t resume/)).toBeVisible();
    await expect(page.locator("#grp-source").getByText(/\d+\s*%/)).toHaveCount(0);

    await fillRequired(page, "app-base-upload", "qcow2");
    await page.getByRole("button", { name: "Create image" }).click();

    // 1) Create record first.
    await expect.poll(() => ctx.calls.create.length).toBe(1);
    expect(ctx.calls.create[0].body).toMatchObject({ name: "app-base-upload", disk_format: "qcow2" });

    // 2) THEN the streamed staging PUT — octet-stream content-type, RAW file body.
    await expect.poll(() => ctx.calls.stage.length).toBe(1);
    const staged = ctx.calls.stage[0];
    expect(staged.id).toBe(NEW_IMAGE_ID);
    expect(staged.contentType).toBe(OCTET_STREAM);
    expect(staged.byteLength).toBe(FILE_BYTES.length); // raw file streamed, not JSON
    expect(staged.bodyText).toBe(FILE_BYTES);

    // 3) THEN the glance-direct import commit (no uri).
    await expect.poll(() => ctx.calls.import.length).toBe(1);
    expect(ctx.calls.import[0]).toEqual({ id: NEW_IMAGE_ID, method: { name: "glance-direct" } });
    expect(ctx.calls.fileUpload).toHaveLength(0); // legacy PUT /file NOT used when staging

    // 4) Redirect + poll: saving (gate closed) → open gate → active.
    await page.waitForURL(`**/images/${NEW_IMAGE_ID}`, { timeout: 15_000 });
    await expect(page.getByRole("main").getByText(/^(Saving|Queued|Importing)/).first()).toBeVisible({
      timeout: 10_000,
    });
    ctx.created.settleGate = true;
    await expect(page.getByText("Active", { exact: true }).first()).toBeVisible({ timeout: 15_000 });
  });

  test("no import method enabled → legacy PUT /file (octet-stream) instead of stage+import", async ({
    page,
  }) => {
    const FILE_BYTES = "LEGACY-RAW-IMAGE-BYTES";
    const ctx = await gotoCreate(page, { importMethods: [] });
    // upload-only collapse — the dropzone is the source.
    await page.locator("#ic-file").setInputFiles({
      name: "legacy.raw",
      mimeType: OCTET_STREAM,
      buffer: Buffer.from(FILE_BYTES),
    });
    await fillRequired(page, "legacy-upload", "raw");
    await page.getByRole("button", { name: "Create image" }).click();

    await expect.poll(() => ctx.calls.create.length).toBe(1);
    // Legacy direct upload: PUT /file with the raw octet-stream body; NO stage, NO import.
    await expect.poll(() => ctx.calls.fileUpload.length).toBe(1);
    const up = ctx.calls.fileUpload[0];
    expect(up.id).toBe(NEW_IMAGE_ID);
    expect(up.contentType).toBe(OCTET_STREAM);
    expect(up.byteLength).toBe(FILE_BYTES.length);
    expect(ctx.calls.stage).toHaveLength(0);
    expect(ctx.calls.import).toHaveLength(0);

    await page.waitForURL(`**/images/${NEW_IMAGE_ID}`, { timeout: 15_000 });
    await expect(page.getByText("Active", { exact: true }).first()).toBeVisible({ timeout: 15_000 });
  });
});

/* ========================================================================== *
 * D. KILLED PATH — fault panel + reason · Retry import DISABLED · Delete works
 * ========================================================================== */

test.describe("Images create — killed import (mock)", () => {
  test("import settles killed → detail fault panel + reason; 'Create replacement image' offered", async ({ page }) => {
    const REASON = "web-download failed: 403 forbidden fetching source URI.";
    const ctx = await gotoCreate(page, {
      importMethods: ["web-download", "glance-direct"],
      createSettle: { settleTo: "killed", settle: "manual", killedReason: REASON },
    });

    await fillRequired(page, "doomed-import", "qcow2");
    await page.locator("#ic-url").fill("https://broken.example.com/missing.qcow2");
    await page.getByRole("button", { name: "Create image" }).click();

    await page.waitForURL(`**/images/${NEW_IMAGE_ID}`, { timeout: 15_000 });
    await expect(page.getByRole("heading", { name: "doomed-import" })).toBeVisible({ timeout: 15_000 });

    // Importing first (gate closed) → open the gate → the import settles KILLED.
    await expect(page.getByRole("main").getByText(/^(Importing|Queued)/).first()).toBeVisible({
      timeout: 10_000,
    });
    ctx.created.settleGate = true;

    // The detail fault panel surfaces the failure reason verbatim (scope to the
    // page body — the reason also rides the error toast).
    await expect(page.getByText("Import failed")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("main").getByText(REASON)).toBeVisible();

    // Recovery is an ENABLED "Create replacement image" deep-link (Glance has
    // no in-place re-import) — there is no "Retry import". It never fakes a
    // re-import; it pre-seeds the create form.
    const replace = page.getByRole("button", { name: "Create replacement image" });
    await expect(replace).toBeVisible();
    await expect(replace).toBeEnabled();
    await expect(page.getByRole("button", { name: "Retry import" })).toHaveCount(0);

    // The detached toast ends at ACCEPTANCE (use-image-create.ts: "that page, not
    // the toast, is where the import's outcome shows") — the killed outcome is
    // reported only by the detail page's fault panel, asserted above.

    // It is still deletable from the detail (clean-up the failed record).
    await page.getByRole("button", { name: "Delete image" }).first().click();
    const dlg = page.getByRole("dialog");
    await expect(dlg.getByRole("heading", { name: "Delete Image" })).toBeVisible();
    await dlg.getByLabel("Type doomed-import to confirm").fill("doomed-import");
    // ConfirmDialog's confirm button is the bare verb ("Delete"), not "Delete
    // image" (the rule images-detail.spec.ts's sibling delete tests assert too).
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(toastTitle(page, "success")).toContainText("Deleted Image doomed-import", { timeout: 10_000 });
    expect(ctx.calls.deleteOk).toContain(NEW_IMAGE_ID);
    await page.waitForURL("**/images", { timeout: 10_000 });
  });
});

/* ========================================================================== *
 * E. VALIDATION — inline errors · CTA enabled-with-reason · malformed URL
 * ========================================================================== */

test.describe("Images create — validation (mock)", () => {
  test("empty submit → inline errors; CTA is enabled-with-reason (never disabled); no POST", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page, { importMethods: ["web-download", "glance-direct"] });

    const cta = page.getByRole("button", { name: "Create image" });
    // ImagesCreateClient's own `ctaReason` is deliberately NOT touched-gated
    // (unlike the shell's per-section `error`s): the reason has to be readable
    // before the click that would explain it, since a hover-only title is
    // unreachable by keyboard/touch. So the CTA stays ENABLED but already
    // carries the field-count reason as its `title` before any interaction;
    // only the inline field errors and the footer/disabled state are
    // click-to-reveal.
    await expect(cta).toBeEnabled();
    await expect(cta).toHaveAttribute("title", "3 fields need attention");

    await cta.click();

    // Inline field errors are revealed (touched), and nothing was submitted.
    await expect(page.getByText("Name is required").first()).toBeVisible();
    await expect(page.getByText("Source URL is required").first()).toBeVisible();
    await expect(page.getByText("Disk format is required").first()).toBeVisible();
    expect(ctx.calls.create).toHaveLength(0);
    expect(ctx.calls.import).toHaveLength(0);
    // Still on the create form.
    await expect(page.getByRole("heading", { name: "Create Image" })).toBeVisible();

    // After the touch the CTA visually disables and the footer shows a VISIBLE
    // ctaReason line (not only the title tooltip).
    await expect(cta).toBeDisabled();
    await expect(page.getByText("Name is required").last()).toBeVisible();
  });

  test("malformed URL is rejected inline; valid URL clears it", async ({ page }) => {
    const ctx = await gotoCreate(page, { importMethods: ["web-download", "glance-direct"] });
    await fillRequired(page, "bad-url-image", "qcow2");
    await page.locator("#ic-url").fill("not-a-real-url");
    // Blurring an invalid field sets `touched`, which also disables the CTA —
    // blur explicitly (Tab away) rather than clicking a CTA the blur itself would
    // disable mid-gesture (a real mousedown-then-click on the button blurs the
    // URL field first, same as here).
    await page.keyboard.press("Tab");

    await expect(page.getByText("Source URL must be an http or https URL").first()).toBeVisible();
    expect(ctx.calls.create).toHaveLength(0);
    await expect(page.getByRole("button", { name: "Create image" })).toBeDisabled();

    // Correcting the URL clears the error and re-enables the CTA.
    await page.locator("#ic-url").fill("https://images.example.com/ok.qcow2");
    await expect(page.getByText("Source URL must be an http or https URL")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Create image" })).toBeEnabled();
  });

  test("missing file on the upload source → inline file error; no POST", async ({ page }) => {
    const ctx = await gotoCreate(page, { importMethods: ["glance-direct"] });
    await fillRequired(page, "no-file-image", "qcow2"); // upload-only collapse, no file selected
    await page.getByRole("button", { name: "Create image" }).click();
    await expect(page.getByText("Select a file to upload").first()).toBeVisible();
    expect(ctx.calls.create).toHaveLength(0);
  });
});

/* ========================================================================== *
 * F. ADVANCED GROUP — collapsed default · protected · tags · props fold flat
 * ========================================================================== */

test.describe("Images create — advanced group (mock)", () => {
  test("Advanced is collapsed by default", async ({ page }) => {
    await gotoCreate(page, { importMethods: ["web-download", "glance-direct"] });
    await expect(advToggle(page)).toHaveAttribute("aria-label", "Expand section");
    // The Protected checkbox is mounted (CreateShell keeps collapsed bodies in
    // the DOM) but clipped to zero height by the collapsed wrapper.
    expect(await collapsedWrapHeight(page, "Protected: block deletion until unprotected")).toBe(0);
  });

  test("expand → Protected · Tags add/remove · os_distro/os_version · custom props all fold into the flat POST body", async ({
    page,
  }) => {
    const URI = "https://images.example.com/golden.qcow2";
    const ctx = await gotoCreate(page, { importMethods: ["web-download", "glance-direct"] });
    await fillRequired(page, "golden-advanced", "qcow2");
    await page.locator("#ic-url").fill(URI);

    await openAdvanced(page);
    await expect(advToggle(page)).toHaveAttribute("aria-label", "Collapse section");

    // Protected.
    await page.getByRole("checkbox", { name: /Protected/ }).click();

    // Tags — add two, remove one (so only the kept tag is submitted). There is
    // no "Add" button: a comma commits both in one draft, and the chip's own ✕
    // removes.
    const tagInput = page.getByLabel("Tags");
    await tagInput.fill("gold,scratch");
    await tagInput.press("Enter");
    await expect(page.getByRole("button", { name: "Remove gold" })).toBeVisible();
    await page.getByRole("button", { name: "Remove scratch" }).click();
    await expect(page.getByRole("button", { name: "Remove scratch" })).toHaveCount(0);

    // os_distro / os_version.
    await page.locator("#ic-osdistro").fill("ubuntu");
    await page.locator("#ic-osversion").fill("22.04");

    // Free-form custom property.
    await page.getByRole("button", { name: "Add property" }).click();
    await page.getByLabel("Property key 1").fill("hw_disk_bus");
    await page.getByLabel("Property value 1").fill("virtio");

    await page.getByRole("button", { name: "Create image" }).click();

    await expect.poll(() => ctx.calls.create.length).toBe(1);
    const body = ctx.calls.create[0].body;
    expect(body).toMatchObject({
      name: "golden-advanced",
      disk_format: "qcow2",
      protected: true,
      os_distro: "ubuntu",
      os_version: "22.04",
      hw_disk_bus: "virtio", // custom prop folded as a TOP-LEVEL flat member
    });
    expect(body.tags).toEqual(["gold"]); // the removed tag is gone
  });
});

/* ========================================================================== *
 * G. PUBLIC = ADMIN-ONLY — visibility radio gating
 * ========================================================================== */

test.describe("Images create — public visibility gating (mock)", () => {
  test("non-admin does NOT see the Public visibility radio", async ({ page }) => {
    await gotoCreate(page, { admin: false });
    await expect(page.getByRole("radio", { name: "Private" })).toBeVisible();
    await expect(page.getByRole("radio", { name: "Shared" })).toBeVisible();
    await expect(page.getByRole("radio", { name: "Community" })).toBeVisible();
    await expect(page.getByRole("radio", { name: "Public" })).toHaveCount(0);
  });

  test("admin sees the Public visibility radio", async ({ page }) => {
    await gotoCreate(page, { admin: true });
    await expect(page.getByRole("radio", { name: "Public" })).toBeVisible();
  });
});

/* ========================================================================== *
 * H. STATES — create POST failure keeps the user on the form (verbatim fault)
 * ========================================================================== */

test.describe("Images create — submit failure (mock)", () => {
  test("create POST quota 413 → verbatim Glance fault on the error toast; stays on the form; no import", async ({
    page,
  }) => {
    const FAULT = "Denied by policy: image size quota exceeded for this project (413).";
    const ctx = await gotoCreate(page, {
      importMethods: ["web-download", "glance-direct"],
      fail: { create: { status: 413, message: FAULT } },
    });

    await fillRequired(page, "over-quota", "qcow2");
    await page.locator("#ic-url").fill("https://images.example.com/big.qcow2");
    await page.getByRole("button", { name: "Create image" }).click();

    // The create POST was attempted and rejected verbatim.
    await expect.poll(() => ctx.calls.create.length).toBe(1);
    await expect(toast(page, "error")).toBeVisible({ timeout: 10_000 });
    await expect(toast(page, "error")).toContainText(FAULT);

    // The record never existed → no import handoff, no redirect; the form stays.
    expect(ctx.calls.import).toHaveLength(0);
    await expect(page).toHaveURL(/\/images\/new$/);
    await expect(page.getByRole("heading", { name: "Create Image" })).toBeVisible();
  });

  test("Cancel returns to the Images list without creating anything", async ({ page }) => {
    const ctx = await gotoCreate(page, { importMethods: ["web-download", "glance-direct"] });
    // Cancel is a plain nav link in the shared CreateShell footer — its
    // accessible role is "link", not "button".
    await page.getByRole("link", { name: "Cancel" }).click();
    await page.waitForURL("**/images", { timeout: 10_000 });
    expect(ctx.calls.create).toHaveLength(0);
  });
});

/* ========================================================================== *
 * ACCESSIBILITY
 * ========================================================================== */

test.describe("Images create — accessibility", () => {
  // CONTRIBUTING.md, "Accessibility baseline": zero axe violations at any
  // impact level, color-contrast excepted (report-only) — same pattern as
  // e2e/ports-detail.spec.ts's own sweep. Advanced expanded with a draft
  // property row so the shared KeyValueSection draft editor is in the DOM.
  test("axe sweep — advanced group with a draft property row (color-contrast excepted)", async ({
    page,
  }) => {
    await gotoCreate(page, { importMethods: ["web-download", "glance-direct"] });
    await openAdvanced(page);
    await page.getByRole("button", { name: "Add property" }).click();
    await expect(page.getByLabel("Property key 1")).toBeVisible();

    const results = await new AxeBuilder({ page }).disableRules(["color-contrast"]).analyze();
    expect(
      results.violations,
      results.violations.map((v) => `${v.id} (${v.impact}): ${v.help}`).join("\n"),
    ).toEqual([]);

    // CONTRIBUTING.md, "Accessibility baseline": contrast is report-only, but
    // findings are never silently discarded — a second, undisabled pass logs any
    // color-contrast violations without asserting on them.
    const withContrast = await new AxeBuilder({ page }).analyze();
    for (const v of withContrast.violations.filter((v) => v.id === "color-contrast")) {
      for (const node of v.nodes) {
        console.log(`color-contrast (${v.impact}): ${v.help} — ${node.target.join(" ")}`);
      }
    }
  });
});
