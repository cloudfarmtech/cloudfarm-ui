/**
 * Instance create (`/servers/new`) E2E flows (Playwright).
 *
 * All tests run against the intercepted mock (installCreateMock). The page
 * calls OpenStack APIs via `/api/openstack/<region>/<svc>/` rewrites; all those
 * calls are intercepted here so no real backend is needed. The boot-source
 * pickers (volume / snapshot) go through `/api/v1/extension/...` — those are
 * also intercepted.
 *
 * Coverage map:
 *
 *   ACTIVE:
 *     A. Pickers — each loads (loading / ready / empty / error+retry) independently
 *     B. Boot source tab swaps: Image / Volume / Snapshot
 *     B2. Boot volume size defaults to the selected image's min_disk
 *     C. Network attach modes: Network / Port (SG hidden) / None
 *     D. Authentication: key pair only (single-select RadioGroup); empty state
 *        points at key-pair creation and the CTA blocks with a reason
 *     E. Accordion expand/collapse + scroll-spy rail
 *     F. Footprint reflects the default flavor + count
 *     G. delete_on_termination: interactive
 *     H. Validation: CTA disabled with reason when form is invalid
 *     I. Happy path: select network → submit → poll ACTIVE → "Instance created"
 *     J. BUILD → ERROR: fault.message surfaced in footer (form reappears)
 *     K. FIP failure: instance kept, persisting error toast, no Retry / Skip
 *     L. Batch: max_count > 1 → CTA label + reservation_id landing
 *     M. Quota 403 on submit → error in footer
 *     N. Port mode hides the Security Groups section
 *     O. ISO images filtered out of the distribution-image picker
 *     P. Cancel / back navigation returns to /servers
 *
 *   FIXME (live backend, opt-in):
 *     Q. One real smoke create against a live cloud (env-gated, creates + deletes a
 *        real VM)
 *
 * Selectors prefer accessible roles / labels / visible copy.
 */

import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import { seedSession, singleProjectSession } from "./fixtures/mock-overview";
import {
  installCreateMock,
  MOCK_RESERVATION_ID,
  MOCK_FIP_ADDRESS,
  READY_IMAGES,
  IN_USE_VOLUME,
  type MockImage,
  type CreateMockCtx,
  type CreateMockInit,
} from "./fixtures/mock-create";

/* ─────────────────────────────────── helpers ───────────────────────────────── */


/* Submit navigates away immediately and a background tracked sonner toast
 * (single: "Creating instance N" → ACTIVE; FIP: a chained second toast; batch: a
 * light info toast) reports readiness. Full lifecycle coverage lives in
 * operation-notifications.spec.ts. */
function toast(page: Page, type: "loading" | "success" | "error") {
  return page.locator(`[data-sonner-toast][data-type="${type}"]`);
}
function toastTitle(page: Page, type: "loading" | "success" | "error") {
  return toast(page, type).locator("[data-title]");
}

/**
 * Height of the nearest `CreateShell` collapsed-section wrapper (`.bodyWrap`)
 * ancestor of the element carrying `text`. 0 means the section is visually
 * collapsed even though the (still-mounted) text node itself reports a
 * non-zero own bounding box — see the accordion-collapse tests below.
 */
async function collapsedWrapHeight(page: Page, text: string): Promise<number> {
  const box = await page.getByText(text).evaluate((n) => {
    const wrap = n.closest('[class*="bodyWrap"]') as HTMLElement | null;
    return wrap ? wrap.getBoundingClientRect().height : -1;
  });
  return box;
}

/** Seed the session, install all mocks, navigate to /servers/new, wait for mount. */
async function gotoCreate(
  page: Page,
  init: CreateMockInit = {},
): Promise<CreateMockCtx> {
  await seedSession(page, singleProjectSession);
  const ctx = await installCreateMock(page, init);
  await page.goto("/servers/new");
  await expect(
    page.getByRole("heading", { level: 1, name: "Create Instance" }),
  ).toBeVisible();
  return ctx;
}

/**
 * Wait for all critical pickers to resolve (flavors + images + networks).
 * Returns once the flavor combobox shows real options and the "private"
 * network card from the mock is rendered. Used by tests that need a fully
 * ready form before interacting.
 */
/** The Flavor combobox — its value is the selected flavor's name and specs. */
function flavorField(page: Page) {
  return page.getByRole("combobox", { name: "Flavor" });
}

async function waitForPickersReady(page: Page) {
  // The Flavor combobox itself carries the selected flavor and its specs — the
  // field's own value, so it names one element without competing with the
  // accordion subtitle or the Summary ReviewRow that repeat the same name.
  await expect(flavorField(page)).toHaveValue(/m1\.large/, { timeout: 8000 });

  // Network picker shows the project network from the mock.
  // SelectableCard renders role="checkbox" on both the outer div AND the inner
  // Checkbox button (each has aria-label="private"). Use .first() to target the
  // outer div (the correct click element, first in DOM order).
  await expect(
    page.getByRole("checkbox", { name: "private" }).first(),
  ).toBeVisible({ timeout: 8000 });
}

/**
 * Select the "private" project network so the form passes the
 * "≥ 1 network required" validation and the CTA becomes enabled.
 */
async function selectPrivateNetwork(page: Page) {
  // .first() → outer SelectableCard div (click target); inner Checkbox also has
  // role="checkbox" + aria-label="private" but sits inside pointerEvents:none span.
  await page.getByRole("checkbox", { name: "private" }).first().click();
}

/* ═══════════════════════════════════════════════════════════════════════════
 * A — Boot-source pickers (skyline extension + data states)
 * ═══════════════════════════════════════════════════════════════════════════ */

test.describe("Instance create — boot-source pickers", () => {
  test("boot-from-volume: loading skeleton → ready options", async ({ page }) => {
    // A brief delay makes the loading skeleton observable before the picker resolves.
    await gotoCreate(page, { delayMs: 2000 });
    await page.getByRole("tab", { name: "Volume" }).click();

    // Loading skeleton visible while the query is pending.
    await expect(page.locator('[aria-busy="true"]').first()).toBeVisible();
    await expect(
      page.locator("option").filter({ hasText: "vol-web-base" }),
    ).toHaveCount(0);

    // Resolves to the two bootable+available volumes.
    await expect(
      page.locator("option").filter({ hasText: "vol-web-base · 80 GB · bootable" }),
    ).toHaveCount(1, { timeout: 6000 });
    await expect(
      page.locator("option").filter({ hasText: "vol-golden-img · 120 GB · bootable" }),
    ).toHaveCount(1, { timeout: 6000 });
  });

  test("boot-from-volume: empty state when no bootable+available volume exists", async ({
    page,
  }) => {
    // A bootable but in-use volume must be filtered by the hook.
    await gotoCreate(page, { volumes: IN_USE_VOLUME });
    await page.getByRole("tab", { name: "Volume" }).click();
    await expect(page.getByText("Nothing to choose from yet.")).toBeVisible();
    await expect(
      page.locator("option").filter({ hasText: "vol-busy" }),
    ).toHaveCount(0);
  });

  test("boot-from-volume: error → Retry re-fires the query and recovers", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page, { fail: { volumes: true } });
    await page.getByRole("tab", { name: "Volume" }).click();

    await expect(page.getByText("Couldn’t load these options")).toBeVisible();
    const retry = page.getByRole("button", { name: "Retry" });
    await expect(retry).toBeVisible();

    // Recover the backend, click Retry.
    const callsBefore = ctx.calls.volumes.length;
    ctx.fail.volumes = false;
    await retry.click();

    await expect(
      page.locator("option").filter({ hasText: "vol-web-base · 80 GB · bootable" }),
    ).toHaveCount(1, { timeout: 6000 });
    expect(ctx.calls.volumes.length).toBeGreaterThan(callsBefore);
    await expect(page.getByText("Couldn’t load these options")).toHaveCount(0);
  });

  test("boot-from-snapshot: ready options render from the API data", async ({ page }) => {
    await gotoCreate(page);
    await page.getByRole("tab", { name: "Snapshot" }).click();
    // The snapshot picker is the "Volume snapshot" select.
    await expect(page.getByText("Volume snapshot", { exact: false }).first()).toBeVisible();
    await expect(
      page.locator("option").filter({ hasText: "snap-web-prod-daily · 40 GB" }),
    ).toHaveCount(1);
    await expect(
      page.locator("option").filter({ hasText: "snap-golden-2026-06 · 60 GB" }),
    ).toHaveCount(1);
  });

  test("boot-from-snapshot: empty state when the list is empty", async ({ page }) => {
    await gotoCreate(page, { snapshots: [] });
    await page.getByRole("tab", { name: "Snapshot" }).click();
    await expect(page.getByText("Nothing to choose from yet.")).toBeVisible();
  });

  test("flavor picker: loads from Nova data", async ({ page }) => {
    await gotoCreate(page);
    // The Flavor field's value is the first flavor's name and its specs.
    await expect(flavorField(page)).toHaveValue(/m1\.large/, { timeout: 8000 });
    await expect(flavorField(page)).toHaveValue(/4 vCPU/, { timeout: 8000 });
  });

  test("image picker: ISO images are filtered out of the distribution-image picker", async ({
    page,
  }) => {
    await gotoCreate(page);
    // READY_IMAGES includes "WinPE Recovery ISO" with disk_format="iso".
    // The selectBootableImages filter must exclude it — it must NOT appear as an option.
    // Wait for images to load first (Ubuntu option visible).
    await expect(
      page.locator("option").filter({ hasText: "Ubuntu 22.04 LTS" }),
    ).toHaveCount(1, { timeout: 8000 });
    await expect(
      page.locator("option").filter({ hasText: "WinPE Recovery ISO" }),
    ).toHaveCount(0);
  });

  test("volume type picker: loads from Cinder data and shows first type selected", async ({
    page,
  }) => {
    await gotoCreate(page);
    // "Boot volume type" field must appear in the Image boot path (default).
    await expect(page.getByText("Boot volume type")).toBeVisible({ timeout: 8000 });
    // The first READY_VOLUME_TYPE ("Max") must appear as the selected option.
    await expect(
      page.locator("option").filter({ hasText: "Max" }),
    ).toHaveCount(1, { timeout: 8000 });
    await expect(
      page.locator("option").filter({ hasText: "Boost" }),
    ).toHaveCount(1, { timeout: 8000 });
    await expect(
      page.locator("option").filter({ hasText: "General" }),
    ).toHaveCount(1, { timeout: 8000 });
    // Hardcoded labels that Cinder does not serve must not appear.
    await expect(
      page.locator("option").filter({ hasText: "SSD · general purpose" }),
    ).toHaveCount(0);
  });

  test("volume type picker: error → Retry re-fires the query and recovers", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page, { fail: { volumeTypes: true } });
    // PickerSurface in error state.
    await expect(page.getByText("Couldn’t load these options").first()).toBeVisible({ timeout: 8000 });
    const retry = page.getByRole("button", { name: "Retry" }).first();
    await expect(retry).toBeVisible();

    ctx.fail.volumeTypes = false;
    await retry.click();

    await expect(
      page.locator("option").filter({ hasText: "Max" }),
    ).toHaveCount(1, { timeout: 6000 });
  });

  test("AZ picker: no 'Any' option, defaults to first available zone", async ({
    page,
  }) => {
    await gotoCreate(page);
    await waitForPickersReady(page);
    // "Any (let scheduler choose)" must not be present anywhere.
    await expect(
      page.getByText("Any (let scheduler choose)", { exact: false }),
    ).toHaveCount(0);
    // The first READY_AZS zone ("nova") must appear as an option in the AZ select.
    await expect(
      page.locator("option").filter({ hasText: "nova" }),
    ).toHaveCount(1, { timeout: 8000 });
  });

  test("flavor 0-disk: disk segment hidden in the combobox options and in the field value", async ({
    page,
  }) => {
    await gotoCreate(page);
    await waitForPickersReady(page);

    // Open the flavor combobox by clicking the input (it renders as a textbox with
    // the "Flavor *" label; combobox search is an <input type="text">).
    const flavorInput = page.getByPlaceholder("Search flavors by name…");
    await flavorInput.click();
    await flavorInput.fill("c1.bfv");

    // Wait for the 0-disk flavor option to appear in the dropdown (a <button>
    // inside role="listbox"). The description is "8 vCPU · 16 GB" — no disk part.
    await expect(
      page.getByRole("listbox").getByText(/c1\.bfv/i),
    ).toBeVisible({ timeout: 5000 });

    // The "0 GB" text must NOT appear in the option description.
    await expect(
      page.getByRole("listbox").getByText(/0 GB/i),
    ).toHaveCount(0);

    // Select the 0-disk flavor by clicking the option button.
    await page.getByRole("listbox").getByText(/c1\.bfv/i).first().click();

    // The field's own value must not carry a disk segment either.
    // Confirm that the flavor IS selected...
    await expect(flavorField(page)).toHaveValue(/c1\.bfv/, { timeout: 3000 });
    // ...and that neither the field nor the page states a disk size for it.
    await expect(flavorField(page)).not.toHaveValue(/GB SSD|· 0 GB/);
    await expect(
      page.getByText(/GB SSD/, { exact: false }),
    ).toHaveCount(0);
  });

  test("picker partial failure: one picker errors while others remain ready", async ({
    page,
  }) => {
    // Network picker fails; flavors + images remain available.
    await gotoCreate(page, { fail: { networks: true } });

    // Flavor combobox still resolved its options and holds a selection.
    await expect(flavorField(page)).toHaveValue(/m1\.large/, { timeout: 8000 });

    // The network picker surface shows its error state (independent failure).
    // Two PickerSurfaces share networksQ: project-networks + FIP external-network.
    // Both show "Couldn’t load these options" when the networks query fails.
    // .first() asserts that at least one is visible (the project-networks picker).
    await expect(page.getByText("Couldn’t load these options").first()).toBeVisible({
      timeout: 8000,
    });

    // Other pickers are not blocked — "Distribution image" label is visible.
    await expect(page.getByText("Distribution image")).toBeVisible();
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * B — Boot source tab swaps
 * ═══════════════════════════════════════════════════════════════════════════ */

test.describe("Instance create — boot source tab swaps", () => {
  test("Image / Volume / Snapshot tabs swap the correct field sets", async ({ page }) => {
    await gotoCreate(page);

    // Image (default): distribution picker + volume sizing fields.
    await expect(page.getByText("Distribution image")).toBeVisible();
    await expect(page.getByText("Boot volume type")).toBeVisible();
    await expect(page.getByText("Boot volume size (GB)")).toBeVisible();

    // Volume: the existing-volume picker (the "Boot volume" select); assert via
    // the unambiguous bootable-volume option.
    await page.getByRole("tab", { name: "Volume" }).click();
    await expect(
      page.locator("option").filter({ hasText: "vol-web-base · 80 GB · bootable" }),
    ).toHaveCount(1, { timeout: 8000 });
    await expect(page.getByText("Distribution image")).toHaveCount(0);

    // Snapshot: the "Volume snapshot" select.
    await page.getByRole("tab", { name: "Snapshot" }).click();
    await expect(page.getByText("Volume snapshot", { exact: false }).first()).toBeVisible();
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * B2 — Boot volume size defaults to the selected image's min_disk
 * ═══════════════════════════════════════════════════════════════════════════ */

/** Two bootable images with different Glance minimums (the shared READY_IMAGES
 *  all carry `min_disk: 0`, which exercises only the fallback). */
const MIN_DISK_IMAGES: MockImage[] = [
  { ...READY_IMAGES[0], id: "img-min-disk-120", name: "Big Root Image", min_disk: 120 },
  { ...READY_IMAGES[1], id: "img-min-disk-0", name: "No Minimum Image", min_disk: 0 },
];

test.describe("Instance create — boot volume size default", () => {
  const sizeField = (page: Page) => page.getByLabel("Boot volume size (GB)");

  test("the field defaults to the selected image's min_disk and re-defaults on image change", async ({
    page,
  }) => {
    await gotoCreate(page, { images: MIN_DISK_IMAGES });

    // First image auto-selects; its min_disk (120) becomes the size.
    await expect(sizeField(page)).toHaveValue("120", { timeout: 8000 });

    // min_disk 0 means "no minimum" → the flat 80 GB default.
    await page.getByLabel("Distribution image").selectOption("No Minimum Image");
    await expect(sizeField(page)).toHaveValue("80");

    // Back again — the derivation is not one-way.
    await page.getByLabel("Distribution image").selectOption("Big Root Image");
    await expect(sizeField(page)).toHaveValue("120");
  });

  test("a hand-typed size sticks across a subsequent image change", async ({ page }) => {
    await gotoCreate(page, { images: MIN_DISK_IMAGES });
    await expect(sizeField(page)).toHaveValue("120", { timeout: 8000 });

    await sizeField(page).fill("250");
    await page.getByLabel("Distribution image").selectOption("No Minimum Image");
    await expect(sizeField(page)).toHaveValue("250");
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * C + N — Network attach modes + port-mode SG hide
 * ═══════════════════════════════════════════════════════════════════════════ */

test.describe("Instance create — network attach modes", () => {
  test("Network / Port / None tabs swap the correct content", async ({ page }) => {
    await gotoCreate(page);

    // Network (default): project network card from the API data.
    // .first() → outer SelectableCard div (inner Checkbox also has same role+name).
    await expect(
      page.getByRole("checkbox", { name: "private" }).first(),
    ).toBeVisible({ timeout: 8000 });

    // Port: the attach-via-port panel (hint + port radiogroup).
    await page.getByRole("tab", { name: "Port", exact: true }).click();
    await expect(
      page.getByText("Attach an existing Neutron port", { exact: false }),
    ).toBeVisible();
    await expect(page.getByRole("radiogroup", { name: "Port" })).toBeVisible();
    // "private" network card must not be shown in Port mode.
    await expect(page.getByRole("checkbox", { name: "private" })).toHaveCount(0);

    // None: the no-connectivity note.
    await page.getByRole("tab", { name: "None", exact: true }).click();
    await expect(page.getByText(/No NIC is attached/)).toBeVisible();
  });

  test("Port mode hides the Security Groups picker", async ({
    page,
  }) => {
    await gotoCreate(page);

    // In Network mode the SG TransferList helper is visible.
    await expect(
      page.getByText("Click a group to move it between columns", { exact: false }),
    ).toBeVisible({ timeout: 8000 });

    // Switch to Port mode → SG picker is replaced by the "from port" info note.
    await page.getByRole("tab", { name: "Port", exact: true }).click();

    // The TransferList helper should be gone.
    await expect(
      page.getByText("Click a group to move it between columns", { exact: false }),
    ).toHaveCount(0);
    // A note about the port owning the SGs appears instead.
    await expect(
      page.getByText("Security groups come from the selected port", { exact: false }),
    ).toBeVisible();
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * D — Authentication: key pair only
 * ═══════════════════════════════════════════════════════════════════════════ */

test.describe("Instance create — authentication modes", () => {
  test("Key pair shows the single-select RadioGroup (no No-key-pair sentinel)", async ({ page }) => {
    await gotoCreate(page);

    // There is no "No key pair" sentinel. The screen lists only real key pairs
    // and auto-selects the first one.
    await expect(page.getByRole("radio", { name: "No key pair" })).toHaveCount(0);

    // Key pairs appear as radio options.
    await expect(
      page.getByRole("radio", { name: "my-ssh-key" }),
    ).toBeVisible({ timeout: 8000 });
    await expect(
      page.getByRole("radio", { name: "work-laptop" }),
    ).toBeVisible({ timeout: 8000 });

    // Key pairs are single-select: first key is auto-selected on load.
    await expect(page.getByRole("radio", { name: "my-ssh-key" })).toBeChecked({ timeout: 5000 });
    await page.getByRole("radio", { name: "work-laptop" }).click();
    await expect(page.getByRole("radio", { name: "work-laptop" })).toBeChecked();
    await expect(page.getByRole("radio", { name: "my-ssh-key" })).not.toBeChecked();
  });

  test("empty key list points at key-pair creation", async ({ page }) => {
    // No key pairs available — the PickerSurface should show the custom empty message.
    await gotoCreate(page, { keyPairs: [] });

    // The custom emptyMessage prop must appear.
    await expect(
      page.getByText("No key pairs yet. Create one to authenticate into this instance."),
    ).toBeVisible({ timeout: 8000 });
    // No radio options should be visible.
    await expect(page.getByRole("radio")).toHaveCount(0);
    // A route forward: a link to Key pairs, where one can be created.
    await expect(page.getByRole("link", { name: "Go to Key Pairs" })).toBeVisible();
  });

  test("key pair is required: the segment control is gone and a blocked submit disables the CTA with a reason", async ({
    page,
  }) => {
    await gotoCreate(page, { keyPairs: [] });
    await waitForPickersReady(page);

    // Key pair is the only auth mode, so there is no segment control — and no
    // Root password option.
    await expect(page.getByRole("tab", { name: "Root password" })).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "SSH keys" })).toHaveCount(0);

    const cta = page.getByRole("button", { name: /^Create (Instance|\d+ instances)$/ });
    // Fresh page: nothing lights up until a blocked submit (click-to-reveal,
    // same sequence every field on this screen follows).
    await expect(cta).toBeEnabled();
    await expect(page.getByText(/Select an SSH key pair/i)).toHaveCount(0);

    // A blocked submit reveals the reason and disables the CTA.
    await cta.click();
    await expect(cta).toBeDisabled();
    await expect(page.getByText(/Select an SSH key pair/i).first()).toBeVisible();
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * E — Accordion expand/collapse + scroll-spy rail
 * ═══════════════════════════════════════════════════════════════════════════ */

test.describe("Instance create — accordion + scroll-spy rail", () => {
  test("Advanced group is collapsed by default and expands on trigger click", async ({
    page,
  }) => {
    await gotoCreate(page);

    // Advanced content (Server group) is not in the default-open set. The
    // shared CreateShell keeps every section's body mounted and clips it via a
    // CSS grid-rows transition (`.bodyWrap` collapses to 0 height, `.bodyClip`
    // clips overflow) rather than unmounting it. Playwright's `toBeVisible()` on
    // the inner text ignores ancestor overflow-clipping (it only checks the
    // element's own box), so assert the collapsed wrapper's own bounding box is
    // zero-height instead.
    await expect(await collapsedWrapHeight(page, "Server group (affinity)")).toBe(0);
    await page.getByRole("button", { name: /Advanced/ }).first().click();
    await expect(page.getByText("Server group (affinity)")).toBeVisible();
  });

  test("scroll-spy rail expands and jumps to Advanced on click", async ({ page }) => {
    await gotoCreate(page);
    const rail = page.locator('nav[aria-label="Form sections"]');
    await expect(rail).toBeVisible();

    // See the note above — CreateShell clips collapsed sections via CSS
    // rather than unmounting them.
    await expect(await collapsedWrapHeight(page, "Cloud-init user data")).toBe(0);
    await rail.getByRole("button", { name: "Advanced" }).click();
    await expect(page.getByText("Cloud-init user data")).toBeVisible();
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * F — Footprint reflects the default selection
 * ═══════════════════════════════════════════════════════════════════════════ */

test.describe("Instance create — footprint", () => {
  test("the footer shows the default flavor footprint (m1.large × 1)", async ({ page }) => {
    await gotoCreate(page);
    // waitForPickersReady waits for the flavor to load (the field holds m1.large).
    await waitForPickersReady(page);
    // The Flavor field reflects the loaded default flavor, memory and disk
    // included — the sticky footer's footprint is derived from that same pick.
    await expect(flavorField(page)).toHaveValue(/8 GB/);
    await expect(flavorField(page)).toHaveValue(/80 GB/);
    await expect(flavorField(page)).toHaveValue(/4 vCPU/);
    // The footprint lives only in the sticky footer (the Summary section has no
    // CPU/Memory/Disk card grid), so it is readable without scrolling to Summary.
    const metrics = page.locator('[class*="footprintMetric"]');
    await expect(metrics.nth(0)).toHaveText("1 instance");
    await expect(metrics.nth(1)).toHaveText("4 vCPU");
    await expect(metrics.nth(2)).toHaveText("8 GB RAM");
    await expect(page.locator("#grp-summary").getByText("CPU", { exact: true })).toHaveCount(0);
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * G — delete_on_termination: interactive
 * ═══════════════════════════════════════════════════════════════════════════ */

test.describe("Instance create — delete_on_termination", () => {
  test("destructive option is visible, defaults OFF, and is interactive", async ({
    page,
  }) => {
    await gotoCreate(page);

    // The option is in the Source group (image boot path), which is open by default.
    await expect(
      page.getByText("Delete this boot volume when the instance is terminated"),
    ).toBeVisible();

    // Default is OFF. The destructive row renders label + warning glyph only while
    // off — the "Data loss…" sub-copy is gated behind the ON state, so its absence
    // is the safe default.
    await expect(page.getByText(/Data loss: the volume and everything on it/)).toHaveCount(0);

    // The wrapper div is clickable — clicking toggles the state.
    // Use the label text click which propagates to the div's onClick handler.
    await page
      .getByText("Delete this boot volume when the instance is terminated")
      .click();

    // After toggle: the destructive ON copy appears.
    await expect(page.getByText(/Data loss: the volume and everything on it/)).toBeVisible();

    // Clicking again reverts to the safe default — the destructive copy leaves.
    await page
      .getByText("Delete this boot volume when the instance is terminated")
      .click();
    await expect(page.getByText(/Data loss: the volume and everything on it/)).toHaveCount(0);
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * H — Validation: CTA disabled with reason when form is invalid
 * ═══════════════════════════════════════════════════════════════════════════ */

test.describe("Instance create — validation", () => {
  test("a blocked submit reveals the network error and disables the CTA", async ({ page }) => {
    await gotoCreate(page);
    await waitForPickersReady(page);

    // Fresh page: no network selected, but nothing lights up — CTA enabled,
    // no footer reason — until the user makes a blocked submit attempt.
    const cta = page.getByRole("button", { name: /Create Instance/ });
    await expect(cta).toBeEnabled();
    await expect(
      page.getByText("At least one network or port is required"),
    ).toHaveCount(0);

    // Blocked submit → the message appears twice, and deliberately so: once
    // under the Networks field it belongs to (which is what carries
    // `role="alert"` and the control's `aria-invalid`) and once as the footer's
    // CTA reason. One rule, one string, two renderings that cannot drift —
    // hence `.first()`, not a single match.
    await cta.click();
    await expect(cta).toBeDisabled();
    await expect(
      page.getByText("At least one network or port is required").first(),
    ).toBeVisible();
    await expect(page.getByText("At least one network or port is required")).toHaveCount(2);
  });

  test("selecting a network clears the revealed error and enables the CTA", async ({ page }) => {
    await gotoCreate(page);
    await waitForPickersReady(page);

    const cta = page.getByRole("button", { name: /Create Instance/ });
    // Reveal the error via a blocked submit first.
    await cta.click();
    await expect(cta).toBeDisabled();

    // Select a project network → the error clears.
    await selectPrivateNetwork(page);

    await expect(cta).toBeEnabled({ timeout: 5000 });
  });

  test("clearing the instance name, then a blocked submit, disables the CTA with the name error", async ({
    page,
  }) => {
    await gotoCreate(page);
    await waitForPickersReady(page);
    await selectPrivateNetwork(page);

    // Name starts as "web-prod-08" — clear it.
    const nameInput = page.getByPlaceholder("web-prod-08");
    await nameInput.fill("");

    const cta = page.getByRole("button", { name: /Create Instance/ });
    // Nothing lights up on edit alone — a blocked submit reveals the error.
    await cta.click();
    await expect(cta).toBeDisabled();
    // At the field AND at the CTA — the same string in both places.
    await expect(page.getByText("Instance name is required").first()).toBeVisible();
  });

  test("batch + fixed IP: max_count > 1 with a manual IP shows a conflict error on a blocked submit", async ({
    page,
  }) => {
    await gotoCreate(page);
    await waitForPickersReady(page);

    // Set max count to 3.
    const countInput = page.getByLabel("Count");
    await countInput.fill("3");

    // Select the private network and switch to manual IP mode.
    await selectPrivateNetwork(page);
    // Wait for the IP-mode controls to appear.
    await expect(page.getByText("IP address")).toBeVisible();
    await page.getByRole("tab", { name: "Manual" }).click();

    // Enter a fixed IP.
    await page.getByPlaceholder("10.0.4.50").fill("10.0.0.99");

    // A blocked submit reveals the batch+fixed_ip conflict reason and disables.
    const cta = page.getByRole("button", { name: /Create/ });
    await cta.click();
    await expect(
      page.getByText("You can’t assign a fixed IP when creating more than one instance").first(),
    ).toBeVisible();
    await expect(cta).toBeDisabled();
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * I — Happy path: form valid → submit → poll ACTIVE → "Instance created"
 * ═══════════════════════════════════════════════════════════════════════════ */

test.describe("Instance create — happy-path submit", () => {
  test("select network → uncheck FIP → submit → navigate to /servers → background toast → success", async ({
    page,
  }) => {
    await gotoCreate(page, { pollScenario: "active" });
    await waitForPickersReady(page);

    // Select the project network → form becomes valid AND enables the FIP gate.
    // FIP is opt-in: it stays unchecked, so this baseline test needs no extra FIP
    // mocking.
    await selectPrivateNetwork(page);
    await expect(page.getByRole("checkbox", { name: "Assign a floating IP" })).not.toBeChecked();

    const cta = page.getByRole("button", { name: "Create Instance" });
    await expect(cta).toBeEnabled({ timeout: 5000 });
    await cta.click();

    // Navigates away immediately — no provisioning view / stepper / "Go to instance".
    await page.waitForURL("**/servers");
    await expect(page.getByRole("button", { name: "Go to instance" })).toHaveCount(0);

    // The mock returns ACTIVE on first poll → the background tracked toast settles.
    // Filter on the create-leg copy: with FIP opted out this is the only success
    // toast, but scoping it keeps the assertion from strict-mode-violating if a
    // second success toast is ever added to this flow.
    const created = page.locator('[data-sonner-toast][data-type="success"]', {
      // No `$` anchor: the toast node's own concatenated text runs the title
      // straight into its "Open instance" action link with no separator
      // ("...is being createdOpen instance"), so an end-anchored match on
      // the whole container never matches. The precise `[data-title]` text
      // is still checked exactly, further down.
      hasText: /is being created/,
    });
    await expect(created).toBeVisible({ timeout: 20000 });
    await expect(created.locator("[data-title]")).toHaveText(/^Instance .* is being created$/);
  });

  test("happy path with FIP: create toast settles, then a CHAINED 'Assigning floating IP' toast shows the IP", async ({
    page,
  }) => {
    await gotoCreate(page, { pollScenario: "active", fail: { fip: false } });
    await waitForPickersReady(page);

    // FIP is opt-in: select a network to enable the checkbox, then explicitly
    // check it.
    await selectPrivateNetwork(page);
    const fip = page.getByRole("checkbox", { name: "Assign a floating IP" });
    await expect(fip).toBeEnabled({ timeout: 5000 });
    await fip.click();

    const cta = page.getByRole("button", { name: "Create Instance" });
    await expect(cta).toBeEnabled({ timeout: 5000 });
    await cta.click();

    await page.waitForURL("**/servers");

    // Two toasts: the instance create is accepted ("Instance … is being created"), THEN the
    // CHAINED FIP op resolves to "Assigned Floating IP {ip} to Instance …" — both
    // success.
    await expect(
      page.locator('[data-sonner-toast][data-type="success"]', {
        hasText: `Assigned Floating IP ${MOCK_FIP_ADDRESS}`,
      }),
    ).toBeVisible({ timeout: 20000 });
    await expect(
      page.locator('[data-sonner-toast][data-type="success"]', {
        // No `$` anchor: the toast node's own concatenated text runs the title
      // straight into its "Open instance" action link with no separator
      // ("...is being createdOpen instance"), so an end-anchored match on
      // the whole container never matches. The precise `[data-title]` text
      // is still checked exactly, further down.
      hasText: /is being created/,
      }),
    ).toBeVisible();
  });

  test("after submit the page navigates away — no in-page provisioning controls remain", async ({ page }) => {
    await gotoCreate(page, { pollScenario: "active" });
    await waitForPickersReady(page);

    await selectPrivateNetwork(page);
    await page
      .getByRole("checkbox", { name: "Assign a floating IP" })
      .click();
    await page.getByRole("button", { name: "Create Instance" }).click();

    // There is no full-page provisioning view (no "Create another" / "Go to
    // instance" controls) — submit simply navigates to the Instances list.
    await page.waitForURL("**/servers");
    await expect(page.getByRole("button", { name: "Create another" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Go to instance" })).toHaveCount(0);
    await expect(
      page.getByRole("heading", { level: 1, name: "Create Instance" }),
    ).toHaveCount(0);
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * J — BUILD → ERROR after acceptance: the create does not reopen as an error
 * ═══════════════════════════════════════════════════════════════════════════ */

test.describe("Instance create — BUILD→ERROR flow", () => {
  test("an instance that builds into ERROR after Nova accepted it raises no late toast", async ({
    page,
  }) => {
    await gotoCreate(page, { pollScenario: "error" });
    await waitForPickersReady(page);

    // Select the network first (enables the FIP gate), then uncheck FIP.
    await selectPrivateNetwork(page);
    await page
      .getByRole("checkbox", { name: "Assign a floating IP" })
      .click();

    await page.getByRole("button", { name: "Create Instance" }).click();

    // Submit navigates away and the create ends when Nova accepts the POST. A
    // build that later lands ERROR is the row's own status — nothing reopens the
    // finished create as an error.
    await page.waitForURL("**/servers");
    await expect(toastTitle(page, "success")).toHaveText(/ is being created$/, {
      timeout: 20000,
    });
    await expect(page.getByText(/^Failed to create Instance/)).toHaveCount(0);
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * K — FIP failure: instance kept; chained FIP op resolves to a persisting error
 *     toast carrying the partial-failure framing. There is no in-card Retry/Skip
 *     affordance: the floating IP is re-assigned from the instance detail page.
 * ═══════════════════════════════════════════════════════════════════════════ */

test.describe("Instance create — FIP failure flow", () => {
  test("FIP step fails: the chained FIP op fails to a persisting error toast (instance kept); no Retry/Skip card", async ({
    page,
  }) => {
    // pollScenario "fip-fail": poll returns ACTIVE; POST /floatingips returns 500.
    await gotoCreate(page, { pollScenario: "fip-fail", fail: { fip: true } });
    await waitForPickersReady(page);

    // FIP is opt-in: explicitly check it so the chained FIP step runs and can
    // fail.
    await selectPrivateNetwork(page);
    const fip = page.getByRole("checkbox", { name: "Assign a floating IP" });
    await expect(fip).toBeEnabled({ timeout: 5000 });
    await fip.click();

    await page.getByRole("button", { name: "Create Instance" }).click();
    await page.waitForURL("**/servers");

    // The chained FIP op lands on an ERROR toast that PRESERVES the partial-
    // failure copy: the instance was created; only the public-IP step failed.
    await expect(toast(page, "error")).toBeVisible({ timeout: 20000 });
    await expect(toast(page, "error").locator("[data-description]")).toContainText(
      /created, but floating IP assignment failed/i,
    );

    // No in-card Retry/Skip affordance renders.
    await expect(page.getByRole("button", { name: "Retry floating IP" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Skip" })).toHaveCount(0);
    await expect(page.getByText("Floating IP could not be assigned")).toHaveCount(0);
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * L — Batch: max_count > 1 → CTA label + reservation_id landing
 * ═══════════════════════════════════════════════════════════════════════════ */

test.describe("Instance create — batch create", () => {
  test("max_count > 1 changes the CTA label to reflect the count", async ({ page }) => {
    await gotoCreate(page);
    await waitForPickersReady(page);
    await selectPrivateNetwork(page);

    // Set max count to 3.
    const countInput = page.getByLabel("Count");
    await countInput.fill("3");

    // CTA label must reflect the batch count.
    await expect(
      page.getByRole("button", { name: /Create 1.3 instances|Create 3 instances/i }),
    ).toBeVisible({ timeout: 5000 });
  });

  test("checking FIP then raising Count > 1 disables + unchecks it — batch submit never chains a floating-IP op", async ({
    page,
  }) => {
    // The batch launcher cannot honour a floating-IP request, so the option is
    // hard-disabled (and unchecked) once Count > 1 rather than silently dropped.
    await gotoCreate(page, { delayMs: 200 });
    await waitForPickersReady(page);

    await selectPrivateNetwork(page);
    await page
      .getByRole("checkbox", { name: "Assign a floating IP" })
      .click();
    await expect(
      page.getByRole("checkbox", { name: "Assign a floating IP" }),
    ).toHaveAttribute("aria-checked", "true");

    await page.getByLabel("Count").fill("3");

    const fip = page.getByRole("checkbox", { name: "Assign a floating IP" });
    await expect(fip).toBeDisabled();
    await expect(fip).toHaveAttribute("aria-checked", "false");

    const cta = page.getByRole("button", { name: /Create.*instances/i });
    await expect(cta).toBeEnabled({ timeout: 5000 });
    await cta.click();

    await page.waitForURL(`**reservation_id=${MOCK_RESERVATION_ID}**`, {
      timeout: 15000,
    });

    // No "Assigning floating IP" / "Assigned Floating IP" toast ever fires.
    await expect(
      page.locator('[data-sonner-toast]', { hasText: /floating ip/i }),
    ).toHaveCount(0);
  });

  test("batch submit → reservation_id → navigates to filtered Instances list", async ({
    page,
  }) => {
    // delayMs: 200 keeps the "Creating 3 instances" toast observable before the
    // mock POST returns. With 0ms delay React batches the submitting→active state
    // transitions and the intermediate title never renders.
    await gotoCreate(page, { delayMs: 200 });
    await waitForPickersReady(page);

    // Select the network first (enables the FIP gate), then toggle the FIP
    // checkbox (batch skips FIP — no individual IDs).
    await selectPrivateNetwork(page);
    await page
      .getByRole("checkbox", { name: "Assign a floating IP" })
      .click();

    // Set count to 3.
    await page.getByLabel("Count").fill("3");

    const cta = page.getByRole("button", { name: /Create.*instances/i });
    await expect(cta).toBeEnabled({ timeout: 5000 });
    await cta.click();

    // A light info toast ("Creating 3 instances" → "3 instances requested")
    // tracks the batch.
    await expect(
      toastTitle(page, "loading").or(toastTitle(page, "success")).filter({
        hasText: /3 instances/i,
      }),
    ).toBeVisible({ timeout: 10000 });

    // After the batch call resolves (reservation_id returned) the page
    // automatically navigates to /servers?reservation_id=...
    await page.waitForURL(`**reservation_id=${MOCK_RESERVATION_ID}**`, {
      timeout: 15000,
    });
    expect(new URL(page.url()).searchParams.get("reservation_id")).toBe(
      MOCK_RESERVATION_ID,
    );
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * M — Quota 403 on submit → error in footer
 * ═══════════════════════════════════════════════════════════════════════════ */

test.describe("Instance create — quota / submit error", () => {
  test("POST /servers returns 403 → generic error shown in footer", async ({
    page,
  }) => {
    // fail.create = true → mock returns 403 on POST /servers.
    await gotoCreate(page, { fail: { create: true } });
    await waitForPickersReady(page);

    await selectPrivateNetwork(page);
    await page
      .getByRole("checkbox", { name: "Assign a floating IP" })
      .click();

    await page.getByRole("button", { name: "Create Instance" }).click();

    // Submit navigates away; the POST 403 lands on a background ERROR toast
    // (apiFetch surfaces "Request failed (<status>)").
    await page.waitForURL("**/servers");
    await expect(toast(page, "error")).toBeVisible({ timeout: 15000 });
    await expect(toast(page, "error").locator("[data-description]")).toContainText(
      "Request failed",
    );
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * O — ISO image filter (covered in picker tests above, also asserting here
 *     directly on the Summary to confirm the non-ISO image is selected)
 * ═══════════════════════════════════════════════════════════════════════════ */

test.describe("Instance create — source group review", () => {
  test("Summary shows the auto-selected non-ISO image name", async ({ page }) => {
    await gotoCreate(page);
    // The Summary group's Source ReviewRow shows the auto-selected image name.
    // "Ubuntu 22.04 LTS" is the first non-ISO image; srcLabel =
    // "Image · Ubuntu 22.04 LTS → 80 GB SSD · boot volume".
    // Scope to #grp-summary to get exactly one element (the reviewVal span).
    // Note: the <option> element is hidden when the select is closed — checking the
    // Summary is semantically correct (the test title says "Summary shows…").
    await expect(
      page.locator("#grp-summary").getByText("Ubuntu 22.04 LTS", { exact: false }),
    ).toBeVisible({ timeout: 8000 });
    // The ISO image name must not appear at all in the Summary.
    await expect(
      page.getByText("WinPE Recovery ISO", { exact: false }),
    ).toHaveCount(0);
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * P — Navigation: Cancel / back link return to /servers
 * ═══════════════════════════════════════════════════════════════════════════ */

test.describe("Instance create — navigation", () => {
  test("Cancel returns to the Instances list", async ({ page }) => {
    await gotoCreate(page);
    // Cancel is a plain nav link in the shared CreateShell footer — its accessible
    // role is "link", not "button".
    await page.getByRole("link", { name: "Cancel" }).click();
    await page.waitForURL("**/servers");
    expect(new URL(page.url()).pathname).toBe("/servers");
  });

  test("the back link (Instances) returns to the Instances list", async ({ page }) => {
    await gotoCreate(page);
    // The header back link is also a `<Link>` in CreateShell — role "link".
    await page.locator("main").getByRole("link", { name: "Instances" }).click();
    await page.waitForURL("**/servers");
    expect(new URL(page.url()).pathname).toBe("/servers");
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * Q — Live smoke (FIXME / env-gated)
 *
 * This test must remain test.fixme. It creates a real Nova instance on a live
 * OpenStack and immediately deletes it. Only activate it deliberately, with a
 * SKYLINE_URL env var set.
 * ═══════════════════════════════════════════════════════════════════════════ */

test.fixme(
  "LIVE SMOKE: create instance on a live cloud → poll ACTIVE → delete (env-gated)",
  async () => {
    // Gated on SKYLINE_URL being set to prevent accidental real-resource creation.
    // When enabled: image boot, smallest flavor, one shared net, auto IP,
    // default SG, no key pair, count 1, delete_on_termination=true.
    // Full cleanup: DELETE /nova/v2.1/servers/{id} 204 → assert gone.
    // Use the live smoke file: e2e/servers-create-live-smoke.spec.ts.
  },
);

/* ═══════════════════════════════════════════════════════════════════════════
 * R — Accessibility
 * ═══════════════════════════════════════════════════════════════════════════ */

test.describe("Instance create — accessibility", () => {
  // CONTRIBUTING.md, "Accessibility baseline": zero axe violations at any impact
  // level, color-contrast excepted (report-only) — same pattern as
  // e2e/ports-detail.spec.ts's own sweep. Advanced expanded with a draft
  // metadata row so the shared KeyValueSection draft editor is in the DOM.
  test("axe sweep — Advanced expanded with a draft metadata row (color-contrast excepted)", async ({
    page,
  }) => {
    await gotoCreate(page);
    await page.getByRole("button", { name: /Advanced/ }).first().click();
    await page.getByRole("button", { name: "Add metadata" }).click();
    await expect(page.getByRole("textbox", { name: "Metadata key 1" })).toBeVisible();
    // The tag editor in the same section, carrying chips: its input takes the
    // field's id so the FormField's <label htmlFor> reaches it, and every
    // chip's ✕ carries an accessible name.
    const tags = page.getByLabel("Tags");
    await tags.fill("web, prod");
    await tags.press("Enter");
    await expect(page.getByRole("button", { name: "Remove prod" })).toBeVisible();

    const results = await new AxeBuilder({ page }).disableRules(["color-contrast"]).analyze();
    expect(
      results.violations,
      results.violations.map((v) => `${v.id} (${v.impact}): ${v.help}`).join("\n"),
    ).toEqual([]);

    // CONTRIBUTING.md, "Accessibility baseline": contrast is report-only, but
    // findings are never silently discarded — a second, undisabled pass reports
    // any color-contrast violations without asserting on them.
    const withContrast = await new AxeBuilder({ page }).analyze();
    for (const v of withContrast.violations.filter((v) => v.id === "color-contrast")) {
      for (const node of v.nodes) {
        console.log(`color-contrast (${v.impact}): ${v.help} — ${node.target.join(" ")}`);
      }
    }
  });
});
