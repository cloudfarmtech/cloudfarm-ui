/**
 * Images (Glance v2) detail **recovery** E2E flows (Playwright): the killed-image
 * recovery deep-link and the primary-read failure page, plus the pre-seeded
 * /images/new they land on (use-image-detail.ts, image-seed-params.ts).
 *
 * This companion to images-detail.spec.ts proves two behaviors end to end on
 * the Glance route-mock (fixtures/mock-images.ts):
 *
 *  FLOW 1 — killed-image recovery deep-link
 *    A killed image's fault panel offers an ENABLED "Create replacement image"
 *    (Glance has no in-place re-import) that deep-links into a PRE-SEEDED
 *    /images/new. The seed is built from the REAL image: seed_name · disk_format ·
 *    container_format always; source_url ONLY when a web-download import task
 *    still carries it (a killed image by default has none → the URL field
 *    lands empty + editable, never an error dead-end). Both variants covered.
 *
 *  FLOW 2 — primary-read failure → full-page error
 *    A failed GET /v2/images/{id} renders a FULL-PAGE error — "Couldn’t load this
 *    image", a curated NON-leaky fault line (no /api/openstack, no /v2/, no raw
 *    HTTP status / stack), Retry (primary) + Back to Images (outline) — with NO
 *    identity chrome over a non-existent object (no name <h1>, no status chip, no
 *    Edit/Protect/Download via CLI/Delete action bar). Retry re-fires the read;
 *    Back to Images returns to the list.
 *
 *  + seed-prefill direct: /images/new?seed_name&disk_format&container_format&
 *    source_url lands fully pre-filled with the From-URL tab active; a malformed
 *    query (?disk_format=bogus&source_url=notaurl) degrades to defaults/empty
 *    with no crash.
 */
import { test, expect, type Page } from "@playwright/test";

import {
  installImagesMock,
  detailImages,
  seedWebDownloadTask,
  IMG_IDS,
  type ImageMockCtx,
} from "./fixtures/mock-images";

// A taller viewport keeps the fault panel + footer + form in view.
test.use({ viewport: { width: 1440, height: 1500 } });

const KILLED_URL = "https://cloud-images.example.com/broken-source.qcow2";

/* --------------------------------- helpers -------------------------------- */

/** Wait for the killed-state best-effort GET /tasks read to land + flush, so the
 *  source-URI enrichment is reflected in the view before the deep-link is built. */
async function settleTasks(page: Page, ctx: ImageMockCtx) {
  await expect.poll(() => ctx.calls.getTasks.length).toBeGreaterThan(0);
  // One extra tick for react-query to re-render the enriched view.
  await page.waitForTimeout(150);
}

function query(url: string): URLSearchParams {
  return new URL(url).searchParams;
}

/* ========================================================================== *
 * FLOW 1 — killed-image recovery deep-link
 * ========================================================================== */

test.describe("Images detail recovery — killed deep-link (FLOW 1, mock)", () => {
  test("killed (no source URL) → ENABLED 'Create replacement image' next to Delete, with tooltip", async ({
    page,
  }) => {
    await installImagesMock(page, { images: detailImages() }); // no tasks seeded
    await page.goto(`/images/${IMG_IDS.brokenKilled}`);

    await expect(page.getByRole("heading", { name: "broken-import-test" })).toBeVisible();
    await expect(page.getByText("Import failed")).toBeVisible();
    await expect(
      page.getByText("web-download failed: 404 fetching source URI."),
    ).toBeVisible();

    // The recovery control is ENABLED (it only navigates) — NOT a disabled
    // "Retry import" — and sits next to "Delete image" in the fault panel.
    const replace = page.getByRole("button", { name: "Create replacement image" });
    await expect(replace).toBeVisible();
    await expect(replace).toBeEnabled();
    await expect(page.getByRole("button", { name: "Retry import" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Delete image" }).first()).toBeVisible();

    // The control carries a tooltip naming the destination, in sentence case
    // ("Create image").
    await expect(page.locator('[title*="opens Create image pre-filled"]')).toBeVisible();
  });

  test("killed (no source URL) → deep-link seeds name/formats but OMITS source_url; landing pre-filled + URL editable", async ({
    page,
  }) => {
    const ctx = await installImagesMock(page, { images: detailImages() });
    await page.goto(`/images/${IMG_IDS.brokenKilled}`);
    await expect(page.getByRole("heading", { name: "broken-import-test" })).toBeVisible();
    await settleTasks(page, ctx); // the empty /tasks result resolves → still no URL

    await page.getByRole("button", { name: "Create replacement image" }).click();
    await page.waitForURL("**/images/new?*");

    // Seed params built from the REAL killed image; source_url OMITTED (no task).
    const q = query(page.url());
    expect(q.get("seed_name")).toBe("broken-import-test");
    expect(q.get("disk_format")).toBe("qcow2");
    expect(q.get("container_format")).toBe("bare");
    expect(q.has("source_url")).toBe(false);

    // Landing form is PRE-FILLED from the seed.
    await expect(page.getByRole("heading", { name: "Create Image" })).toBeVisible();
    await expect(page.locator("#ic-name")).toHaveValue("broken-import-test");
    await expect(page.locator("#ic-disk")).toHaveValue("qcow2");
    await expect(page.locator("#ic-container")).toHaveValue("bare");

    // From-URL tab active; URL field empty + EDITABLE (no error dead-end — the
    // operator simply types a fresh URL).
    await expect(page.getByRole("tab", { name: "From URL" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const url = page.locator("#ic-url");
    await expect(url).toHaveValue("");
    await expect(url).toBeEditable();
    await url.fill("https://mirror.example.com/fixed.qcow2");
    await expect(url).toHaveValue("https://mirror.example.com/fixed.qcow2");
  });

  test("killed (WITH recovered source URL) → deep-link carries source_url; landing URL pre-filled, From-URL active", async ({
    page,
  }) => {
    const ctx = await installImagesMock(page, {
      images: detailImages(),
      imageTasks: { [IMG_IDS.brokenKilled]: seedWebDownloadTask(IMG_IDS.brokenKilled, KILLED_URL) },
    });
    await page.goto(`/images/${IMG_IDS.brokenKilled}`);
    await expect(page.getByRole("heading", { name: "broken-import-test" })).toBeVisible();
    await settleTasks(page, ctx); // web-download task resolves → source URI attached

    await page.getByRole("button", { name: "Create replacement image" }).click();
    await page.waitForURL("**/images/new?*");

    const q = query(page.url());
    expect(q.get("seed_name")).toBe("broken-import-test");
    expect(q.get("disk_format")).toBe("qcow2");
    expect(q.get("container_format")).toBe("bare");
    expect(q.get("source_url")).toBe(KILLED_URL);

    await expect(page.getByRole("heading", { name: "Create Image" })).toBeVisible();
    await expect(page.locator("#ic-name")).toHaveValue("broken-import-test");
    await expect(page.locator("#ic-disk")).toHaveValue("qcow2");
    await expect(page.locator("#ic-container")).toHaveValue("bare");
    await expect(page.getByRole("tab", { name: "From URL" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.locator("#ic-url")).toHaveValue(KILLED_URL);
  });
});

/* ========================================================================== *
 * FLOW 2 — primary-read failure → full-page error
 * ========================================================================== */

test.describe("Images detail recovery — full-page read error (FLOW 2, mock)", () => {
  test("503 on GET /images/{id} → full-page error with curated NON-leaky detail + Retry/Back", async ({
    page,
  }) => {
    await installImagesMock(page, {
      images: detailImages(),
      fail: { getOne: new Set([IMG_IDS.webGolden]) },
    });
    await page.goto(`/images/${IMG_IDS.webGolden}`);

    await expect(
      page.getByRole("heading", { name: /Couldn.t load this image/ }),
    ).toBeVisible({ timeout: 10_000 });

    // Curated, calm fault line — keyed off the error KIND, NOT the raw transport.
    const faultBox = page.getByText("The image service returned an error while loading this image.");
    await expect(faultBox).toBeVisible();
    const faultText = await faultBox.innerText();
    expect(faultText).not.toContain("/api/openstack");
    expect(faultText).not.toContain("/v2/");
    expect(faultText).not.toMatch(/\b5\d{2}\b/); // no raw 5xx HTTP status code
    expect(faultText.toLowerCase()).not.toContain("apierror");
    expect(faultText).not.toContain("    at "); // no stack frame

    // Recovery controls present.
    await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Back to Images" }).last()).toBeVisible();
  });

  test("503 full-page error shows NO identity chrome over a non-existent object", async ({ page }) => {
    await installImagesMock(page, {
      images: detailImages(),
      fail: { getOne: new Set([IMG_IDS.webGolden]) },
    });
    await page.goto(`/images/${IMG_IDS.webGolden}`);
    await expect(
      page.getByRole("heading", { name: /Couldn.t load this image/ }),
    ).toBeVisible({ timeout: 10_000 });

    // No image-name <h1> and no status chip.
    await expect(page.getByRole("heading", { name: "web-golden-2026-06" })).toHaveCount(0);
    await expect(page.getByText("Active", { exact: true })).toHaveCount(0);

    // No action bar — none of the state-changing identity actions render.
    for (const name of ["Edit metadata", "Protect", "Unprotect", "Download via CLI", "Delete"]) {
      await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
    }
  });

  test("Retry re-fires the read → detail renders normally", async ({ page }) => {
    const ctx = await installImagesMock(page, {
      images: detailImages(),
      fail: { getOne: new Set([IMG_IDS.webGolden]) },
    });
    await page.goto(`/images/${IMG_IDS.webGolden}`);
    await expect(
      page.getByRole("heading", { name: /Couldn.t load this image/ }),
    ).toBeVisible({ timeout: 10_000 });

    const before = ctx.calls.getOne.length;
    ctx.fail.getOne = new Set(); // the read now succeeds
    await page.getByRole("button", { name: "Retry", exact: true }).click();

    await expect(page.getByRole("heading", { name: "web-golden-2026-06" })).toBeVisible({
      timeout: 10_000,
    });
    // Retry re-fired the primary read (one or more fresh GET /images/{id}).
    expect(ctx.calls.getOne.length).toBeGreaterThan(before);
    // The error surface is gone; the action bar is back.
    await expect(page.getByRole("heading", { name: /Couldn.t load this image/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Edit metadata", exact: true }).first()).toBeVisible();
  });

  test("Back to Images from the error surface lands on /images", async ({ page }) => {
    await installImagesMock(page, {
      images: detailImages(),
      fail: { getOne: new Set([IMG_IDS.webGolden]) },
    });
    await page.goto(`/images/${IMG_IDS.webGolden}`);
    await expect(
      page.getByRole("heading", { name: /Couldn.t load this image/ }),
    ).toBeVisible({ timeout: 10_000 });

    await page.getByRole("button", { name: "Back to Images" }).last().click();
    await page.waitForURL("**/images");
    // The list surface renders (not the error surface).
    await expect(page.getByRole("heading", { name: /Couldn.t load this image/ })).toHaveCount(0);
  });
});

/* ========================================================================== *
 * SEED-PREFILL DIRECT — /images/new?…  (the landing half, independent of detail)
 * ========================================================================== */

test.describe("Images create — seed-prefill deep-link (direct, mock)", () => {
  test("all four params present → fully pre-filled, From-URL tab active", async ({ page }) => {
    await installImagesMock(page, { images: detailImages() });
    await page.goto(
      "/images/new?seed_name=foo&disk_format=qcow2&container_format=bare&source_url=" +
        encodeURIComponent("https://x/y.qcow2"),
    );

    await expect(page.getByRole("heading", { name: "Create Image" })).toBeVisible();
    await expect(page.locator("#ic-name")).toHaveValue("foo");
    await expect(page.locator("#ic-disk")).toHaveValue("qcow2");
    await expect(page.locator("#ic-container")).toHaveValue("bare");
    await expect(page.locator("#ic-url")).toHaveValue("https://x/y.qcow2");
    await expect(page.getByRole("tab", { name: "From URL" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  test("malformed params → fall back to defaults/empty, no crash", async ({ page }) => {
    await installImagesMock(page, { images: detailImages() });
    await page.goto("/images/new?disk_format=bogus&source_url=notaurl");

    // The form still mounts (no crash) …
    await expect(page.getByRole("heading", { name: "Create Image" })).toBeVisible();
    // … bogus disk format is dropped → the placeholder selection (empty value) …
    await expect(page.locator("#ic-disk")).toHaveValue("");
    // … a non-URL source is dropped → the URL field is empty + editable …
    const url = page.locator("#ic-url");
    await expect(url).toHaveValue("");
    await expect(url).toBeEditable();
    // … name was not supplied → empty; container falls back to the "bare" default.
    await expect(page.locator("#ic-name")).toHaveValue("");
    await expect(page.locator("#ic-container")).toHaveValue("bare");
    await expect(page.getByRole("tab", { name: "From URL" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });
});
