/**
 * Instance detail (`/servers/[id]`) day-2 action surfaces, against the intercepted
 * OpenStack-proxy + skyline mock (fixtures/mock-server-detail.ts):
 *
 *   Rescue / Unrescue — rescue is state-gated; entering RESCUE raises the
 *       "Instance in rescue mode" bar with the single Unrescue exit.
 *   Overview inline edit — Edit description (PUT /servers/{id}). Metadata is its
 *       own accordion section with per-row Add / Edit / Remove, each ONE key:
 *       POST /metadata · PUT /metadata/{key} · DELETE /metadata/{key}.
 *   Sub-resource detach / delete — detach interface (DELETE os-interface,
 *       202 async, FIP auto-returns to pool), disassociate FIP (PUT port_id:null,
 *       sync, FIP persists), detach volume (DELETE os-volume_attachments, boot
 *       volume control DISABLED), delete snapshot (DELETE /v2/images/{id},
 *       protected control DISABLED).
 *   + Edit tags — a chips field (add / dedup / remove → PUT /tags).
 *   + Assign floating IP — associate-only picker (port_id==null candidates).
 *
 * The screen reads via skyline `/extension/*` + the OpenStack proxy GETs and
 * writes direct to Nova/Neutron/Cinder/Glance. Each assertion verifies both the
 * UI treatment and the exact request the app issues (captured in `ctx.calls`).
 *
 * Selectors prefer accessible roles / labels / text and the stable `dlg-<key>`
 * field ids the app ships.
 *
 * Destructive flows run in full only on the mock. The live smoke
 * (servers-detail-live-smoke.spec.ts) stays read-only — any real detach /
 * disassociate / delete against the cloud is an opt-in `test.fixme` there, never
 * executed in CI.
 */
import { test, expect, type Page, type Locator } from "@playwright/test";

import { seedSession, singleProjectSession } from "./fixtures/mock-overview";
import {
  installServerDetailMock,
  makeNovaServer,
  detailFloatingIpsPortFree,
  DETAIL_SERVER_ID,
  DETAIL_VOLUME_ID,
  DETAIL_SERVER_NAME,
  type ServerDetailMockCtx,
  type ServerDetailMockInit,
  type GlanceImage,
  type NovaVolumeAttachment,
  type CinderVolume,
  type NeutronFloatingIp,
} from "./fixtures/mock-server-detail";

/* --------------------------------- helpers -------------------------------- */

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function gotoDetail(
  page: Page,
  init: ServerDetailMockInit = {},
): Promise<ServerDetailMockCtx> {
  await seedSession(page, singleProjectSession);
  const ctx = await installServerDetailMock(page, init);
  await page.goto(`/servers/${DETAIL_SERVER_ID}`);
  return ctx;
}

const heading = (page: Page) =>
  page.getByRole("heading", { level: 1, name: DETAIL_SERVER_NAME });

const dialog = (page: Page): Locator => page.getByRole("dialog");

/** A button scoped INSIDE the open dialog (avoids action-bar / section clashes). */
const dlgBtn = (page: Page, name: string): Locator =>
  dialog(page).getByRole("button", { name, exact: true });

const primaryBtn = (page: Page, name: string): Locator =>
  page.getByRole("button", { name, exact: true });

async function openMore(page: Page) {
  await page.getByRole("button", { name: /More/ }).click();
}

async function clickMenuItem(page: Page, name: string) {
  await openMore(page);
  await page.getByRole("menuitem", { name, exact: true }).click();
}

const actionKeys = (ctx: ServerDetailMockCtx) => ctx.calls.actions.map((a) => a.key);

/** Expand a collapsible section by its header button, if not already open. */
async function openSection(page: Page, name: RegExp) {
  const header = page.getByRole("button", { name }).first();
  if ((await header.getAttribute("aria-expanded")) === "false") await header.click();
}

/* ============================== edit description ========================== */

test.describe("Instance detail — edit description (mock)", () => {
  test("saving new text PUTs {server:{description}} and toasts", async ({ page }) => {
    const consoleErrors = trackConsoleErrors(page);
    const ctx = await gotoDetail(page);
    await expect(heading(page)).toBeVisible();

    // The Description field has an Edit button.
    await page.getByRole("button", { name: "Edit description" }).click();
    await expect(page.getByRole("heading", { name: "Edit description" })).toBeVisible();

    const desc = page.locator("#dlg-desc");
    await expect(desc).toHaveValue("Primary production web node.");
    await desc.fill("Frontend node — rebuilt 2026-06");
    await dlgBtn(page, "Save").click();

    await expect(page.getByText(/Edited Description on Instance/i)).toBeVisible();
    expect(ctx.calls.descUpdate).toEqual(["Frontend node — rebuilt 2026-06"]);
    expect(consoleErrors, consoleErrors.join("\n")).toHaveLength(0);
  });

  test("an empty value CLEARS the description (PUT description:'')", async ({ page }) => {
    const ctx = await gotoDetail(page);
    await expect(heading(page)).toBeVisible();

    await page.getByRole("button", { name: "Edit description" }).click();
    await page.locator("#dlg-desc").fill("");
    await dlgBtn(page, "Save").click();

    await expect(page.getByText(/Edited Description on Instance/i)).toBeVisible();
    expect(ctx.calls.descUpdate).toEqual([""]);
  });

  test("over 255 chars shows the error and does NOT submit", async ({ page }) => {
    const ctx = await gotoDetail(page);
    await expect(heading(page)).toBeVisible();

    await page.getByRole("button", { name: "Edit description" }).click();
    await page.locator("#dlg-desc").fill("a".repeat(256));
    await dlgBtn(page, "Save").click();

    await expect(
      page.getByText("Description must be 255 characters or fewer"),
    ).toBeVisible();
    expect(ctx.calls.descUpdate).toHaveLength(0);
  });
});

/* ============================ Metadata section ============================ */

// Metadata is its own accordion section, a per-row table like volumes-detail /
// images-detail. Every write is ONE key — the replace-all PUT
// /servers/{id}/metadata is never issued, which is what keeps a single-row edit
// from wiping a concurrent writer's pairs.
test.describe("Instance detail — Metadata section (mock)", () => {
  test("Metadata is a section of its own, not an Overview field", async ({ page }) => {
    await gotoDetail(page);
    await expect(heading(page)).toBeVisible();

    // The section trigger exists…
    await expect(page.getByRole("button", { name: /^Metadata/ })).toBeVisible();
    // …and the Overview grid carries no Metadata edit affordance.
    await expect(page.getByRole("button", { name: "Edit metadata", exact: true })).toHaveCount(0);
  });

  test("adds a pair from the in-list '+' row — no dialog, POSTs the ONE pair (merge)", async ({ page }) => {
    const consoleErrors = trackConsoleErrors(page);
    const ctx = await gotoDetail(page);
    await expect(heading(page)).toBeVisible();
    await openSection(page, /^Metadata/);

    await page.getByRole("button", { name: "Add metadata" }).click();
    // Adding metadata opens no dialog.
    await expect(page.getByRole("heading", { name: "Add metadata" })).toHaveCount(0);
    await page.getByLabel("New metadata key").fill("team");
    await page.getByLabel("New metadata value").fill("payments");
    await page.getByRole("button", { name: "Add", exact: true }).click();

    await expect(page.getByText(/Updated team on Instance/i)).toBeVisible();
    // MERGE: only the new pair is sent — `environment` is never restated, and
    // never dropped either.
    expect(ctx.calls.metadataAdd).toEqual([{ team: "payments" }]);
    expect(ctx.calls.metadataDelete).toHaveLength(0);
    expect(consoleErrors, consoleErrors.join("\n")).toHaveLength(0);
  });

  test("edits a value in the row, key immutable — PUTs /metadata/{key} with a matching body key", async ({ page }) => {
    const ctx = await gotoDetail(page);
    await expect(heading(page)).toBeVisible();
    await openSection(page, /^Metadata/);

    await page.getByRole("button", { name: "Edit metadata environment" }).click();
    await expect(page.getByRole("heading", { name: "Edit metadata" })).toHaveCount(0);

    const value = page.getByLabel("Value for environment");
    await value.fill("staging");
    await page.getByRole("button", { name: "Save", exact: true }).click();

    await expect(page.getByText(/Edited environment on Instance/i)).toBeVisible();
    expect(ctx.calls.metadataSet).toEqual([["environment", { environment: "staging" }]]);
  });

  test("Remove confirms, then DELETEs just that key and the row leaves", async ({ page }) => {
    const ctx = await gotoDetail(page);
    await expect(heading(page)).toBeVisible();
    await openSection(page, /^Metadata/);

    await page.getByRole("button", { name: "Remove metadata environment" }).click();
    const dlg = dialog(page);
    await expect(dlg.getByText(/environment = production/)).toBeVisible();
    await dlgBtn(page, "Remove").click();

    await expect(page.getByText(/Removed environment on Instance/i)).toBeVisible();
    expect(ctx.calls.metadataDelete).toEqual(["environment"]);
    await expect(page.getByText("No metadata added yet.")).toBeVisible();
  });
});

/* ==================== Volumes section — Resize (os-extend) =============== */

// Resize is Cinder's grow-only `os-extend`, reached from the row it acts on
// through the same shared dialog the Volumes screens open.
test.describe("Instance detail — Volumes Resize (mock)", () => {
  test("Resize opens the shared extend dialog and POSTs os-extend with the new size", async ({
    page,
  }) => {
    const consoleErrors = trackConsoleErrors(page);
    const ctx = await gotoDetail(page);
    await expect(heading(page)).toBeVisible();
    await openSection(page, /^Volumes/);

    const btn = page.getByRole("button", { name: "Resize volume root-disk" });
    await expect(btn).toBeEnabled();
    await btn.click();

    const dlg = dialog(page);
    // The shared volume Extend form — its grow-only note is the tell that this
    // is the Volumes dialog and not a local copy.
    await expect(dlg.getByText(/Grow only/i)).toBeVisible();

    // Submit is gated until the size actually grows past the current 80 GiB.
    const submit = dlg.getByRole("button", { name: "Extend", exact: true });
    await expect(submit).toBeDisabled();

    await dlg.getByRole("spinbutton").fill("120");
    await dlg.getByRole("spinbutton").blur();
    await expect(submit).toBeEnabled();
    await submit.click();

    await expect
      .poll(() => ctx.calls.volumeExtend)
      .toEqual([{ volumeId: DETAIL_VOLUME_ID, newSize: 120 }]);
    expect(consoleErrors, consoleErrors.join("\n")).toHaveLength(0);
  });
});

/* ======================= Action bar — one row, one height ================ */

// Geometry only a browser can answer: the visible cluster and the More trigger
// are one row of actions, so they are one height. The More glyph is drawn at a
// different size from the action glyphs, and at 18 it outgrew `size="sm"`'s
// 28px min-height and stood the button 2px proud of its neighbours.
test.describe("Instance detail — action bar geometry (mock)", () => {
  test("Console, Soft reboot and More render at the same height", async ({ page }) => {
    await gotoDetail(page);
    await expect(heading(page)).toBeVisible();

    const heights: Record<string, number> = {};
    for (const name of ["Console", "Soft reboot", "More"]) {
      const box = await page.getByRole("button", { name }).first().boundingBox();
      expect(box, `${name} has no box`).not.toBeNull();
      heights[name] = box!.height;
    }
    expect(heights["Soft reboot"]).toBe(heights["Console"]);
    expect(heights["More"]).toBe(heights["Console"]);
  });
});

/* ================= Overview → Flavor / Key Pair View details ============= */

// Neither flavor nor key pair has a detail ROUTE in this UI — their detail
// surface is the shared View dialog the Flavors / Key Pairs lists open. Overview
// reaches that same dialog instead of dead-ending on a name.
test.describe("Instance detail — Flavor / Key Pair View details (mock)", () => {
  test("clicking the flavor opens the shared ViewFlavorDialog with the real flavor", async ({
    page,
  }) => {
    const consoleErrors = trackConsoleErrors(page);
    await gotoDetail(page);
    await expect(heading(page)).toBeVisible();

    await page.getByRole("button", { name: "m1.large", exact: true }).click();
    const dlg = dialog(page);
    await expect(dlg.getByText("m1.large")).toBeVisible();
    // The dialog's own rows — resolved from the flavor catalogue, not from the
    // instance's embedded subset (which carries no id at our microversion).
    await expect(dlg.getByText("4", { exact: true }).first()).toBeVisible();
    // The footer dismiss, not the header's icon-only Close (both are named "Close").
    await dlg.locator("[data-dialog-dismiss]").click();
    await expect(dlg).toBeHidden();
    expect(consoleErrors, consoleErrors.join("\n")).toHaveLength(0);
  });

  test("clicking the key pair opens the shared ViewKeyPairDialog, fed by GET /os-keypairs/{name}", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page);
    await expect(heading(page)).toBeVisible();

    await page.getByRole("button", { name: "deploy@example.test", exact: true }).click();
    const dlg = dialog(page);
    await expect(dlg.getByText("deploy@example.test").first()).toBeVisible();
    // `created_at` rides ONLY the per-name read — its presence proves the right
    // endpoint was used, not a filter over the list.
    await expect(dlg.getByText("04 May 2026")).toBeVisible();
    expect(ctx.calls.keypairGet).toEqual(["deploy@example.test"]);
  });

  test("a key pair deleted after launch stays plain text — no affordance to an empty dialog", async ({
    page,
  }) => {
    await gotoDetail(page, { keypairMissing: true });
    await expect(heading(page)).toBeVisible();

    await expect(page.getByText("deploy@example.test")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "deploy@example.test", exact: true }),
    ).toHaveCount(0);
  });
});

/* =============================== Edit tags (chips) ======================= */

test.describe("Instance detail — edit tags chips (mock)", () => {
  test("add a tag, ignore a duplicate, remove one via × → PUT the resulting set", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page);
    await expect(heading(page)).toBeVisible();

    await clickMenuItem(page, "Edit tags");
    await expect(page.getByRole("heading", { name: "Edit tags" })).toBeVisible();

    const dlg = dialog(page);
    const draft = dlg.getByPlaceholder("Add a tag…");

    // Seed chips are the instance's tags: web, prod.
    // Add "staging" (Enter).
    await draft.fill("staging");
    await draft.press("Enter");
    // Add a DUPLICATE "web" — ignored (no second chip).
    await draft.fill("web");
    await draft.press("Enter");
    // Remove "prod" via its × control (aria-label `Remove <tag>`).
    await dlg.getByRole("button", { name: "Remove prod", exact: true }).click();

    await dlgBtn(page, "Save").click();
    await expect(page.getByText(/Edited Tags on Instance/i)).toBeVisible();
    // web (kept) + staging (added); prod removed; duplicate web ignored.
    expect(ctx.calls.tags).toEqual([["web", "staging"]]);
  });
});

/* ============================== detach interface ========================== */

test.describe("Instance detail — detach interface (mock)", () => {
  test("confirm (FIP clause) → DELETE os-interface/{port}; row leaves; FIP returns to pool (not deleted)", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, { actionDelayMs: 300 });
    await expect(heading(page)).toBeVisible();
    await openSection(page, /Networks/);

    // The eth0 row carries the associated FIP 203.0.113.21.
    await page.getByRole("button", { name: "Detach interface eth0" }).click();

    const dlg = dialog(page);
    await expect(dlg.getByRole("heading", { name: "Detach interface" })).toBeVisible();
    // Body warns the associated FIP is disassociated + returned to the pool.
    await expect(dlg.getByText(/floating IP 203\.0\.113\.21 is disassociated/)).toBeVisible();
    await dlgBtn(page, "Detach").click();

    await expect(page.getByText(/Removed Interface from Instance/)).toBeVisible({ timeout: 8_000 });
    expect(ctx.calls.interfaceDetach).toEqual(["port-eth0-1111"]);

    // The interface row leaves after poll-until-gone settles.
    await expect(
      page.getByRole("button", { name: "Detach interface eth0" }),
    ).toHaveCount(0, { timeout: 8_000 });

    // The associated FIP is KEPT (auto-returned to the pool), now port_id==null —
    // never deleted.
    const fip = ctx.floatingIps.find((f) => f.id === "fip-1");
    expect(fip, "fip-1 must still exist (returned to pool, not deleted)").toBeTruthy();
    expect(fip?.port_id).toBeNull();
  });
});

/* ============================== disassociate FIP ========================== */

test.describe("Instance detail — disassociate floating IP (mock)", () => {
  test("inline confirm → PUT floatingips/{id} port_id:null; FIP persists + reappears in the Assign picker", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page);
    await expect(heading(page)).toBeVisible();
    await openSection(page, /Networks/);

    await page
      .getByRole("button", { name: "Disassociate floating IP 203.0.113.21" })
      .click();

    const dlg = dialog(page);
    await expect(dlg.getByRole("heading", { name: "Disassociate Floating IP" })).toBeVisible();
    await dlgBtn(page, "Disassociate").click();

    await expect(page.getByText(/Disassociated Floating IP from Instance/)).toBeVisible();
    // The exact Neutron request: PUT floatingips/fip-1 {floatingip:{port_id:null}}.
    expect(ctx.calls.fipDisassociate).toEqual(["fip-1"]);

    // The FIP is NOT deleted — it persists with port_id cleared …
    const fip = ctx.floatingIps.find((f) => f.id === "fip-1");
    expect(fip).toBeTruthy();
    expect(fip?.port_id).toBeNull();

    // … and now REAPPEARS as an associate candidate in the Assign-FIP picker.
    await clickMenuItem(page, "Assign floating IP");
    await expect(page.getByRole("heading", { name: "Assign floating IP" })).toBeVisible();
    await expect(page.locator("#dlg-fip")).toContainText("203.0.113.21");
  });
});

/* ============================== detach volume ============================= */

test.describe("Instance detail — detach volume (mock)", () => {
  const BOOT = "vol-boot-0000";
  const DATA = "vol-data-9999";

  const twoVolumes: NovaVolumeAttachment[] = [
    { id: BOOT, volumeId: BOOT, serverId: DETAIL_SERVER_ID, device: "/dev/vda", delete_on_termination: true },
    { id: DATA, volumeId: DATA, serverId: DETAIL_SERVER_ID, device: "/dev/vdb", delete_on_termination: false },
  ];
  const cinder: Record<string, CinderVolume> = {
    [BOOT]: { id: BOOT, name: "root-disk", status: "in-use", size: 80, volume_type: "ssd", bootable: "true" },
    [DATA]: { id: DATA, name: "data-disk", status: "in-use", size: 200, volume_type: "ssd", bootable: "false" },
  };

  test("boot-volume control is DISABLED; detaching the data volume DELETEs the attachment", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, {
      actionDelayMs: 300,
      volumeAttachments: twoVolumes,
      cinderVolumes: cinder,
    });
    await expect(heading(page)).toBeVisible();
    await openSection(page, /Volumes/);

    // The BOOT volume's detach control exists but is disabled (no request possible).
    const bootCtl = page.getByRole("button", { name: "The boot volume can’t be detached" });
    await expect(bootCtl).toBeVisible();
    await expect(bootCtl).toBeDisabled();

    // The DATA volume detaches.
    await page.getByRole("button", { name: "Detach data-disk" }).click();
    const dlg = dialog(page);
    // This row is a sub-resource slot (the volume as attached to this instance),
    // so the confirm title is sentence case here.
    await expect(dlg.getByRole("heading", { name: "Detach volume" })).toBeVisible();
    await dlgBtn(page, "Detach").click();

    await expect(page.getByText(/Detached Volume from Instance/)).toBeVisible({ timeout: 8_000 });
    expect(ctx.calls.volumeDetach).toEqual([DATA]);
    // The boot volume was never touched.
    expect(ctx.calls.volumeDetach).not.toContain(BOOT);

    // The data row leaves after poll-until-gone; the boot row stays.
    await expect(page.getByRole("button", { name: "Detach data-disk" })).toHaveCount(0, {
      timeout: 8_000,
    });
    await expect(bootCtl).toBeVisible();
  });
});

/* ============================== delete snapshot =========================== */

test.describe("Instance detail — delete snapshot (mock)", () => {
  const GB = 1024 * 1024 * 1024;
  const snapshots: GlanceImage[] = [
    {
      id: "img-snap-del",
      name: "nightly-backup",
      status: "active",
      size: 80 * GB,
      created_at: "2026-06-17T02:00:00Z",
      image_type: "snapshot",
      instance_uuid: DETAIL_SERVER_ID,
      protected: false,
    },
    {
      id: "img-snap-prot",
      name: "golden-image",
      status: "active",
      size: 80 * GB,
      created_at: "2026-06-10T02:00:00Z",
      image_type: "snapshot",
      instance_uuid: DETAIL_SERVER_ID,
      protected: true,
    },
  ];

  test("protected snapshot control is DISABLED; a deletable snapshot DELETEs /v2/images/{id}", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, { actionDelayMs: 200, images: snapshots });
    await expect(heading(page)).toBeVisible();
    await openSection(page, /Snapshots/);

    // The protected snapshot shows a disabled control with the protected reason.
    // The copy uses a curly apostrophe.
    const protCtl = page.getByRole("button", {
      name: "This snapshot is protected and can’t be deleted",
    });
    await expect(protCtl).toBeVisible();
    await expect(protCtl).toBeDisabled();

    // The deletable snapshot deletes via Glance.
    await page.getByRole("button", { name: "Delete snapshot nightly-backup" }).click();
    const dlg = dialog(page);
    // This row is a sub-resource slot (the instance's own Snapshots section), so
    // the confirm title is sentence case here — unlike the top-level /images
    // "Instance Snapshots" list confirm, which stays Title Case.
    await expect(dlg.getByRole("heading", { name: "Delete instance snapshot" })).toBeVisible();
    await dlgBtn(page, "Delete").click();

    await expect(page.getByText(/Deleted Instance Snapshot/)).toBeVisible({ timeout: 8_000 });
    expect(ctx.calls.imageDelete).toEqual(["img-snap-del"]);
    // The protected image was never deleted.
    expect(ctx.calls.imageDelete).not.toContain("img-snap-prot");
  });

  // A boot-from-volume snapshot is the Glance image plus its backing Cinder
  // volume snapshot(s) (parsed from `block_device_mapping`, a JSON-encoded
  // string). Deleting only the image would orphan the backing snapshot, so
  // `deleteSnapshot` routes through the same compound helper the Instance-Snapshots
  // surface uses: GET the image (to read the bdm) → DELETE the backing snapshot(s)
  // first → poll to a terminal state → only then DELETE the image.
  //
  // The Snapshots section selects rows with the shared `isInstanceSnapshotImage`
  // predicate (`image_type === "snapshot"` OR a `block_device_mapping`), so a BFV
  // snapshot — which never sets `image_type` — renders here too, and its
  // BFV-aware compound delete (`deleteSnapshot` → the shared
  // `deleteInstanceSnapshotCompound` helper) is reachable from this surface.
  const BFV_SNAP_ID = "img-bfv-snap-del";
  const BACKING_SNAP_ID = "cinder-snap-backing-01";
  // No `instance_uuid`: Nova's boot-from-volume snapshot path never sets it
  // — a BFV image carrying one is a shape Nova never
  // produces, and it would short-circuit `snapshotsForServer`'s instance_uuid
  // branch before the backing-volume chain this fixture exists to exercise is
  // ever reached. The row surfaces in the Snapshots section (and resolves as
  // this server's own) purely through image → backing Cinder snapshot →
  // source volume (`DETAIL_VOLUME_ID`, already attached to `DETAIL_SERVER_ID`
  // in `detailVolumeAttachments`/`detailCinderVolumes`, unmodified below) →
  // attached server — the real join `_lib/snapshot-join.ts` performs.
  const bfvSnapshot: GlanceImage = {
    id: BFV_SNAP_ID,
    name: "bfv-nightly-backup",
    status: "active",
    size: 0,
    created_at: "2026-06-18T02:00:00Z",
    protected: false,
    // Nova never sets `image_type` for a BFV snapshot — the compound helper
    // keys on `block_device_mapping` alone.
    block_device_mapping: JSON.stringify([
      { boot_index: 0, source_type: "snapshot", destination_type: "volume", snapshot_id: BACKING_SNAP_ID },
    ]),
  };

  test(
    "a BFV snapshot's delete removes the backing Cinder snapshot FIRST, then the Glance image, in that order",
    async ({ page }) => {
    const ctx = await gotoDetail(page, {
      actionDelayMs: 200,
      images: [...snapshots, bfvSnapshot],
      cinderSnapshots: [
        // `volume_id: DETAIL_VOLUME_ID` — the volume this server's default
        // fixture already holds, attached well before `created_at` here — is
        // what makes the source-instance time gate resolve this row to
        // DETAIL_SERVER_ID (`_lib/snapshot-join.ts`), not an `instance_uuid`.
        { id: BACKING_SNAP_ID, name: "snap-for-bfv-nightly-backup", status: "available", size: 20, volume_id: DETAIL_VOLUME_ID, created_at: "2026-06-18T02:00:00Z" },
      ],
    });
    await expect(heading(page)).toBeVisible();
    await openSection(page, /Snapshots/);

    await page.getByRole("button", { name: "Delete snapshot bfv-nightly-backup" }).click();
    const dlg = dialog(page);
    // Sub-resource slot, sentence case (see the note above).
    await expect(dlg.getByRole("heading", { name: "Delete instance snapshot" })).toBeVisible();
    await dlgBtn(page, "Delete").click();

    await expect(page.getByText(/Deleted Instance Snapshot/)).toBeVisible({ timeout: 8_000 });

    // The image's block_device_mapping was read BEFORE the delete, and the
    // backing Cinder snapshot was removed before the Glance image.
    expect(ctx.calls.imageGetOne).toContain(BFV_SNAP_ID);
    expect(ctx.calls.deleteOrder).toEqual([`snapshot:${BACKING_SNAP_ID}`, `image:${BFV_SNAP_ID}`]);
    expect(ctx.calls.snapshotDelete).toEqual([BACKING_SNAP_ID]);
    expect(ctx.calls.imageDelete).toContain(BFV_SNAP_ID);
  });

  test(
    "a BFV snapshot whose backing Cinder snapshot reverts to 'available' (busy) ABORTS — the image DELETE never fires",
    async ({ page }) => {
    const ctx = await gotoDetail(page, {
      actionDelayMs: 200,
      images: [...snapshots, bfvSnapshot],
      cinderSnapshots: [
        { id: BACKING_SNAP_ID, name: "snap-for-bfv-nightly-backup", status: "available", size: 20, volume_id: DETAIL_VOLUME_ID, created_at: "2026-06-18T02:00:00Z" },
      ],
      abortRevert: [BACKING_SNAP_ID],
    });
    await expect(heading(page)).toBeVisible();
    await openSection(page, /Snapshots/);

    await page.getByRole("button", { name: "Delete snapshot bfv-nightly-backup" }).click();
    await dlgBtn(page, "Delete").click();

    await expect(page.getByText(/Failed to delete Instance Snapshot/)).toBeVisible({ timeout: 8_000 });
    await expect(page.getByText(/delete those volumes first/)).toBeVisible();

    // The backing snapshot's DELETE was attempted, but the image was NEVER
    // touched — the compound-delete abort contract.
    expect(ctx.calls.snapshotDelete).toContain(BACKING_SNAP_ID);
    expect(ctx.calls.imageDelete).not.toContain(BFV_SNAP_ID);
    expect(ctx.calls.deleteOrder).toEqual([`snapshot:${BACKING_SNAP_ID}`]);
  });
});

/* ============================== Assign floating IP ======================== */

test.describe("Instance detail — assign floating IP (mock)", () => {
  test("picker lists ONLY unassociated FIPs; select + Attach → associate PUT {fipId, port}", async ({
    page,
  }) => {
    // The default fixture's only port already carries a floating IP on its only
    // fixed IP, so the target-port picker correctly excludes it — this variant
    // leaves the port free so this test can associate a NEW floating IP onto it.
    const ctx = await gotoDetail(page, { floatingIps: detailFloatingIpsPortFree });
    await expect(heading(page)).toBeVisible();

    await clickMenuItem(page, "Assign floating IP");
    await expect(page.getByRole("heading", { name: "Assign floating IP" })).toBeVisible();

    // Only the unassociated FIP (fip-free-2 / 203.0.113.88) is offered; the
    // already-associated 203.0.113.21 is NOT a candidate.
    const fip = page.locator("#dlg-fip");
    await expect(fip.locator("option")).toHaveCount(1);
    await expect(fip).toContainText("203.0.113.88");
    await expect(fip).not.toContainText("203.0.113.21");

    await dlgBtn(page, "Assign").click();

    await expect(page.getByText(/Assigned Floating IP to Instance/)).toBeVisible();
    // Associate-only: a Neutron PUT with the chosen fip + the instance's port —
    // no allocate-new createFloatingIp.
    expect(ctx.calls.fipAssociate).toEqual([
      { id: "fip-free-2", port_id: "port-eth0-1111" },
    ]);
    expect(ctx.calls.fipCreate).toHaveLength(0);
  });

  test("no unassociated FIPs → picker is empty ('Nothing available') and Attach is blocked", async ({
    page,
  }) => {
    // Only the already-associated FIP exists ⇒ no associate candidates.
    const associatedOnly: NeutronFloatingIp[] = [
      {
        id: "fip-1",
        floating_ip_address: "203.0.113.21",
        floating_network_id: "net-ext",
        port_id: "port-eth0-1111",
        fixed_ip_address: "10.0.4.21",
        status: "ACTIVE",
      },
    ];
    const ctx = await gotoDetail(page, { floatingIps: associatedOnly });
    await expect(heading(page)).toBeVisible();

    await clickMenuItem(page, "Assign floating IP");
    // `associatedOnly`'s one FIP is also bound to the instance's only port's
    // only fixed IP, so the "Target port" field is independently empty too (its
    // own picker, its own reason). Scope the assertion to the "Floating IP"
    // field specifically (this test's actual subject) rather than the bare
    // dialog-wide text, which would match twice and fail Playwright's
    // strict-mode uniqueness.
    const fipField = dialog(page).getByText(/^Floating IP\*?$/).locator("..");
    await expect(fipField.getByText("Nothing available to select.")).toBeVisible({
      timeout: 6_000,
    });
    await expect(dlgBtn(page, "Assign")).toBeDisabled();
    expect(ctx.calls.fipAssociate).toHaveLength(0);
  });
});

/* ============================== rescue / unrescue ========================= */

test.describe("Instance detail — rescue + unrescue (mock)", () => {
  test("Rescue is enabled, enters RESCUE → 'Instance in rescue mode' bar → Unrescue exits", async ({
    page,
  }) => {
    const consoleErrors = trackConsoleErrors(page);
    const ctx = await gotoDetail(page, { actionDelayMs: 500 });
    await expect(heading(page)).toBeVisible();

    // Rescue is state-gated: enabled on a Running instance.
    await openMore(page);
    const rescue = page.getByRole("menuitem", { name: "Rescue", exact: true });
    await expect(rescue).not.toHaveAttribute("aria-disabled", "true");
    await rescue.click();
    await expect(page.getByRole("heading", { name: "Rescue instance" })).toBeVisible();

    // Rescue image is required with no default: Nova falls back to the cloud
    // default when none is sent, and refuses that on a boot-from-volume server —
    // which the mock instance is. So the submit stays disabled until the operator
    // picks one, and the dialog cannot be driven without this step.
    await expect(dlgBtn(page, "Rescue")).toBeDisabled();
    await page.locator("#dlg-image").selectOption({ value: "img-ubuntu-2404" });
    await expect(dlgBtn(page, "Rescue")).toBeEnabled();

    // The instance settles into RESCUE after the action POST.
    ctx.nova = makeNovaServer({ status: "RESCUE" });
    await dlgBtn(page, "Rescue").click();

    // Optimistic transitioning badge → settles to the rescue action-required bar.
    await expect(page.getByText(/Rescuing/).first()).toBeVisible();
    await expect(page.getByText("Instance in rescue mode")).toBeVisible({ timeout: 8_000 });
    const unrescue = primaryBtn(page, "Unrescue");
    await expect(unrescue).toBeVisible();
    expect(actionKeys(ctx)).toContain("rescue");
    // The operator's choice is what Nova was actually asked to boot — not an
    // empty body.
    const rescueCall = ctx.calls.actions.find((a) => a.key === "rescue");
    expect(rescueCall?.body).toMatchObject({ rescue_image_ref: "img-ubuntu-2404" });

    // Unrescue exits → back to a stable Running.
    ctx.nova = makeNovaServer({ status: "ACTIVE" });
    await unrescue.click();
    await expect(page.getByText("Running", { exact: true })).toBeVisible({ timeout: 8_000 });
    await expect(page.getByText("Instance in rescue mode")).toHaveCount(0);
    expect(actionKeys(ctx)).toContain("unrescue");

    expect(consoleErrors, consoleErrors.join("\n")).toHaveLength(0);
  });

  // The dialog never asks for a password: Nova generates it, returns it once at
  // the 200, and keeps no copy — so it gets the one-time reveal with the
  // acknowledgement interlock, not a toast that scrolls away.
  test("a rescue reveals the GENERATED password behind the acknowledgement interlock", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, { rescueAdminPass: "gen-rescue-pw" });
    await expect(heading(page)).toBeVisible();

    await openMore(page);
    await page.getByRole("menuitem", { name: "Rescue", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Rescue instance" })).toBeVisible();
    // The rescue password is Nova's to generate — the dialog offers no field.
    await expect(page.getByLabel(/Rescue password/)).toHaveCount(0);

    await page.locator("#dlg-image").selectOption({ value: "img-ubuntu-2404" });

    ctx.nova = makeNovaServer({ status: "RESCUE" });
    await dlgBtn(page, "Rescue").click();

    const reveal = page.getByRole("dialog");
    await expect(reveal.getByText("Rescue password generated")).toBeVisible({ timeout: 8_000 });
    await expect(reveal.getByText("gen-rescue-pw")).toBeVisible();

    // The interlock is the point: Done stays inert until the operator confirms
    // they saved it, so the one copy cannot be dismissed by a stray click.
    const done = reveal.getByRole("button", { name: "Done" });
    await expect(done).toBeDisabled();
    await reveal.getByRole("checkbox").check();
    await expect(done).toBeEnabled();
    await done.click();
    await expect(page.getByText("Rescue password generated")).toHaveCount(0);
  });

  test("an instance already in RESCUE shows the bar + Unrescue on load", async ({ page }) => {
    const ctx = await gotoDetail(page, {
      nova: makeNovaServer({ status: "RESCUE" }),
      actionDelayMs: 300,
    });
    await expect(heading(page)).toBeVisible();
    await expect(page.getByText("Instance in rescue mode")).toBeVisible();
    // The header reads the rescue state, never the resize note of the shared
    // `action-required` bucket.
    await expect(page.getByText("Unrescue to exit")).toBeVisible();
    await expect(page.getByText(/Verify or revert the resize/)).toHaveCount(0);
    await expect(page.getByText("Confirm resize")).toHaveCount(0);

    ctx.nova = makeNovaServer({ status: "ACTIVE" });
    await primaryBtn(page, "Unrescue").click();
    await expect(page.getByText("Running", { exact: true })).toBeVisible({ timeout: 8_000 });
    expect(actionKeys(ctx)).toContain("unrescue");
  });
});
