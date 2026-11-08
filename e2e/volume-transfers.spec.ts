/**
 * Volume detail — Pending transfer section + Cancel transfer, Playwright E2E
 * against the intercepted OpenStack-proxy mock (`fixtures/mock-volumes.ts`'s
 * `volume-transfers` routes).
 *
 * Source under test: VolumesDetailClient.tsx ("Pending transfer" section +
 * `useVolumeTransfer` / cancel-transfer action) + `src/lib/openstack/cinder.ts`
 * (`listVolumeTransfers` / `deleteVolumeTransfer`, mv 3.55+ `volume-transfers`).
 *
 * Coverage:
 *   1. Section presence is gated strictly on `awaiting-transfer` — present with
 *      the transfer's name / copyable id / created date, absent on every other
 *      status (negative test on a normal `available` volume).
 *   2. Cancel transfer is the sole enabled action while pending (unit-tested
 *      elsewhere — `volume-action-gating.test.tsx`); here the round trip runs:
 *      confirm → DELETE /volume-transfers/{id} → the volume settles back to
 *      `available` → the section disappears + a success toast.
 *   3. Load and mutation error paths are different surfaces
 *      (CONTRIBUTING.md, "Required states"): a `GET /volume-transfers/detail`
 *      failure shows the section's own friendly "Couldn't load pending transfer"
 *      + Retry (never a raw service+code); a Cancel DELETE failure (404 —
 *      already accepted elsewhere) surfaces its Cinder fault verbatim on the
 *      tracked toast.
 *
 * Every mutating flow runs against the mock, as in volumes.spec.ts — no live
 * cloud is touched here.
 */
import { test, expect, type Page } from "@playwright/test";

import {
  installVolumesMock,
  makeVolumes,
  VOL_IDS,
  PENDING_TRANSFER_ID,
  type MockVolume,
  type VolumesMockCtx,
  type VolumesMockInit,
} from "./fixtures/mock-volumes";

/** makeVolumes() with the transitioning row settled — mirrors volumes.spec.ts
 *  so the background transition poll never re-renders mid-assertion. */
function stableVolumes(): MockVolume[] {
  return makeVolumes().map((v) =>
    v.status === "creating" ? { ...v, status: "available" } : { ...v },
  );
}

function toast(page: Page, type: "loading" | "success" | "error") {
  return page.locator(`[data-sonner-toast][data-type="${type}"]`);
}
function toastTitle(page: Page, type: "loading" | "success" | "error") {
  return toast(page, type).locator("[data-title]");
}
function dialog(page: Page, name?: string | RegExp) {
  return name ? page.getByRole("dialog", { name }) : page.getByRole("dialog");
}

async function gotoDetail(
  page: Page,
  name: string,
  init: VolumesMockInit = {},
): Promise<VolumesMockCtx> {
  const ctx = await installVolumesMock(page, { volumes: stableVolumes(), ...init });
  await page.goto(`/volumes/${VOL_IDS[name]}`);
  return ctx;
}

test.describe("Volume detail — Pending transfer section presence (mock)", () => {
  test("an awaiting-transfer volume shows the Pending transfer section with name, copyable ID, and created date; Cancel transfer is visible without a manual expand", async ({
    page,
  }) => {
    await gotoDetail(page, "pending-transfer-vol");

    await expect(page.getByRole("heading", { name: "pending-transfer-vol" })).toBeVisible();
    await expect(page.getByText("Awaiting transfer").first()).toBeVisible();

    // Auto-expanded — the Cancel action is in the DOM without a manual click.
    await expect(page.getByText("Pending Transfer")).toBeVisible();
    await expect(page.getByText("Transfer name")).toBeVisible();
    await expect(page.getByText("handoff-to-ops")).toBeVisible();
    await expect(page.getByText("Transfer ID")).toBeVisible();
    await expect(page.getByText(PENDING_TRANSFER_ID)).toBeVisible();
    await expect(page.getByRole("button", { name: /copy transfer id/i })).toBeVisible();
    await expect(page.getByRole("button", { name: "Cancel transfer", exact: true })).toBeVisible();
  });

  test("a normal (available) volume shows NO Pending transfer section", async ({ page }) => {
    await gotoDetail(page, "backup-scratch"); // available, no transfer

    await expect(page.getByRole("heading", { name: "backup-scratch" })).toBeVisible();
    await expect(page.getByText("Pending Transfer")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Cancel transfer", exact: true })).toHaveCount(0);
  });
});

test.describe("Volume detail — Cancel transfer happy path (mock)", () => {
  test("confirm → DELETE /volume-transfers/{id} → success toast → volume settles to Available → section disappears", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, "pending-transfer-vol");

    await page.getByRole("button", { name: "Cancel transfer", exact: true }).click();
    // Title is Title Case (`confirmTitle(cancel, volume-transfers)`); the commit
    // button is "Cancel transfer" — a dismiss word carries its resource, so the
    // confirm can never read "Cancel" beside the dismiss.
    const dlg = dialog(page, "Cancel transfer");
    await expect(dlg).toBeVisible();
    // Plain (non-destructive) confirm — the copy names the volume returning to
    // Available and staying in the project.
    await expect(dlg.getByText(/returns to Available/)).toBeVisible();
    await dlg.getByRole("button", { name: "Cancel transfer", exact: true }).click();

    await expect(toastTitle(page, "success")).toHaveText(
      "Cancelled Transfer of Volume pending-transfer-vol",
    );
    expect(ctx.calls.transferCancel).toEqual([PENDING_TRANSFER_ID]);

    // The volume settles to Available and the section drops off the page.
    await expect(page.getByText("Available", { exact: true }).first()).toBeVisible({
      timeout: 8_000,
    });
    await expect(page.getByText("Pending Transfer")).toHaveCount(0, { timeout: 8_000 });
  });
});

test.describe("Volume detail — Cancel transfer failure surfaces verbatim (mock)", () => {
  test("a 404 cancel (already accepted elsewhere) surfaces the Cinder fault VERBATIM on the error toast", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, "pending-transfer-vol", {
      transferCancel404Ids: [PENDING_TRANSFER_ID],
    });

    await page.getByRole("button", { name: "Cancel transfer", exact: true }).click();
    const dlg = dialog(page, "Cancel transfer");
    await dlg.getByRole("button", { name: "Cancel transfer", exact: true }).click();

    await expect(toastTitle(page, "error")).toHaveText(
      "Failed to cancel Transfer of Volume pending-transfer-vol",
    );
    await expect(
      page.getByText(new RegExp(`Transfer ${PENDING_TRANSFER_ID} could not be found`)),
    ).toBeVisible();

    // The failed cancel never touched the volume — it's still awaiting-transfer,
    // and the section persists (nothing was silently dropped).
    expect(ctx.calls.transferCancel).toEqual([PENDING_TRANSFER_ID]);
    await expect(page.getByText("Pending Transfer")).toBeVisible();
    await expect(page.getByText("Awaiting transfer").first()).toBeVisible();
  });
});

test.describe("Volume detail — Pending-transfer READ failure is the friendly retry slot (mock)", () => {
  test("GET /volume-transfers/detail failing shows the section's own 'Couldn’t load pending transfer' + Retry — never a raw service+code", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, "pending-transfer-vol", {
      fail: { volumeTransfers: true },
    });

    await expect(page.getByRole("heading", { name: "pending-transfer-vol" })).toBeVisible();
    await expect(page.getByText(/Couldn.t load pending transfer/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
    // The friendly slot never leaks a raw HTTP code or service name.
    await expect(page.getByText(/HTTP 500/)).toHaveCount(0);
    await expect(page.getByText(/\bcinder\b/i)).toHaveCount(0);

    // Retry re-fires the transfer read; this time it succeeds.
    ctx.fail.volumeTransfers = false;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(page.getByText("Transfer name")).toBeVisible({ timeout: 8_000 });
    await expect(page.getByText("handoff-to-ops")).toBeVisible();
  });
});
