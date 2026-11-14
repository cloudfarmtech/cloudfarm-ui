/**
 * Instance Snapshots — the compound surface E2E flows (Playwright), route
 * /instance-snapshots.
 *
 * Source of truth: instance-snapshot-config.tsx + instance-snapshot-list-controller.tsx
 * + src/lib/openstack/instance-snapshot.ts + use-images.ts's
 * `useInstanceSnapshotList`. A row = a Glance image with `image_type==="snapshot"`
 * OR a `block_device_mapping` (boot-from-volume). Data comes directly from Glance +
 * Cinder via the OpenStack proxy — the list joins Cinder `GET /snapshots/detail` to
 * resolve each BFV image's backing volume-snapshot id(s) into the compound row.
 *
 * Coverage:
 *   1. Join precondition — both Glance images and Cinder snapshots must resolve
 *      or the whole table is replaced by the error slot.
 *   2. The three Backing shapes: image-backed ("Image"), BFV resolvable
 *      ("Volume snapshot" / "N volume snapshots", size = summed Cinder GiB),
 *      BFV backing-missing ("… · missing", chip "Backing missing").
 *   3. Exclusion — a BFV image (bdm, no image_type) is on Instance Snapshots
 *      and absent from /images, exactly like an image_type=snapshot row.
 *   4. Compound delete: happy (backing snapshot DELETE before the image DELETE,
 *      in order), abort (a backing snapshot that reverts to `available` / goes
 *      `error_deleting` stops the image delete before it's ever attempted), and
 *      bulk (a protected compound is skipped, never included in the delete set).
 *   5. Row actions: View / Launch (available-only) / Edit / Delete.
 *
 * Mirrors `images.spec.ts`'s mock-fixture setup — this suite seeds its own
 * image + Cinder-snapshot set via `installImagesMock`'s `cinderSnapshots` /
 * `abortRevert` / `abortError` extensions to the shared images fixture.
 */
import { test, expect, type Page } from "@playwright/test";

import {
  installImagesMock,
  IMG_IDS,
  type MockImage,
  type MockCinderSnapshot,
} from "./fixtures/mock-images";

const LIST = "/instance-snapshots";
const IMAGES_LIST = "/images";

const BASE = "2026-06-01T08:00:00Z";
const SOURCE_SERVER_ID = "9d80f3c8-2f7f-4e0f-8b21-7f9c1e6a3b02";
/** Name the source-instance name-join resolves SOURCE_SERVER_ID to. */
const SOURCE_SERVER_NAME = "web-01";

const SNAP_LIVE_SOURCE_ID = "cafe1234-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const SNAP_ORPHAN_ID = "beef2345-6f7a-4b8c-9d0e-1f2a3b4c5d6e";

const BFV_OK_ID = "b0f0aaaa-1111-4c8a-9f2e-0b7a1c3d5e01";
const BFV_MULTI_ID = "b0f0bbbb-2222-4c8a-9f2e-0b7a1c3d5e02";
const BFV_MISSING_ID = "b0f0cccc-3333-4c8a-9f2e-0b7a1c3d5e03";
const BFV_PROTECTED_ID = "b0f0dddd-4444-4c8a-9f2e-0b7a1c3d5e04";
const BFV_ABORT_REVERT_ID = "b0f0eeee-5555-4c8a-9f2e-0b7a1c3d5e05";
const BFV_ABORT_ERROR_ID = "b0f0ffff-6666-4c8a-9f2e-0b7a1c3d5e06";

const SNAP_OK_ID = "c1d1aaaa-1111-4c8a-9f2e-0b7a1c3d5f01";
const SNAP_MULTI_A_ID = "c1d1bbbb-2222-4c8a-9f2e-0b7a1c3d5f02";
const SNAP_MULTI_B_ID = "c1d1bbbb-3333-4c8a-9f2e-0b7a1c3d5f03";
const SNAP_MISSING_REF_ID = "c1d1cccc-9999-4c8a-9f2e-0b7a1c3d5f04";
const SNAP_PROTECTED_ID = "c1d1dddd-4444-4c8a-9f2e-0b7a1c3d5f05";
const SNAP_ABORT_REVERT_ID = "c1d1eeee-5555-4c8a-9f2e-0b7a1c3d5f06";
const SNAP_ABORT_ERROR_ID = "c1d1ffff-6666-4c8a-9f2e-0b7a1c3d5f07";

/** A plain boot image (no image_type, no bdm) — proves the exclusion filter
 *  works when instance snapshots are seeded alongside regular images. */
function plainImage(): MockImage {
  return {
    id: IMG_IDS.ubuntu22,
    name: "ubuntu-22.04-server",
    status: "active",
    visibility: "public",
    disk_format: "qcow2",
    container_format: "bare",
    size: 2576980378,
    protected: false,
    min_disk: 8,
    min_ram: 1024,
    owner: "cloud-images",
    created_at: BASE,
    updated_at: BASE,
  };
}

/** An IMAGE-BACKED instance snapshot (image_type=snapshot, no bdm) whose source
 *  instance is still live — drives Backing="Image" + the working Source
 *  Instance link + the non-BFV (image-only) delete path. */
function snapshotWithSource(): MockImage {
  return {
    id: SNAP_LIVE_SOURCE_ID,
    name: "web-01-pre-upgrade",
    status: "active",
    visibility: "private",
    disk_format: "qcow2",
    container_format: "bare",
    size: 3221225472,
    protected: false,
    min_disk: 20,
    min_ram: 2048,
    owner: "proj-a-0001",
    created_at: BASE,
    updated_at: BASE,
    image_type: "snapshot",
    instance_uuid: SOURCE_SERVER_ID,
  };
}

/** An IMAGE-BACKED instance snapshot whose source instance was deleted —
 *  drives the plain-dash cell (no broken link). */
function orphanSnapshot(): MockImage {
  return {
    id: SNAP_ORPHAN_ID,
    name: "orphan-snap",
    status: "active",
    visibility: "private",
    disk_format: "qcow2",
    container_format: "bare",
    size: 1073741824,
    protected: false,
    min_disk: 10,
    min_ram: 1024,
    owner: "proj-a-0001",
    created_at: BASE,
    updated_at: BASE,
    image_type: "snapshot",
    instance_uuid: null,
  };
}

/** A BFV instance-snapshot image — no `image_type` (Nova never sets it for a
 *  boot-from-volume snapshot); the selection predicate must key on
 *  `block_device_mapping` alone. `size` is 0 (metadata-only Glance record —
 *  the real size lives on the backing Cinder snapshot(s)). */
function bfvImage(over: {
  id: string;
  name: string;
  snapshotIds: string[];
  protected?: boolean;
}): MockImage {
  const bdm = JSON.stringify(
    over.snapshotIds.map((snapshot_id, i) => ({
      boot_index: i === 0 ? 0 : -1,
      source_type: "snapshot",
      destination_type: "volume",
      snapshot_id,
    })),
  );
  return {
    id: over.id,
    name: over.name,
    status: "active",
    visibility: "private",
    disk_format: "qcow2",
    container_format: "bare",
    size: 0,
    protected: over.protected ?? false,
    min_disk: 0,
    min_ram: 0,
    owner: "proj-a-0001",
    created_at: BASE,
    updated_at: BASE,
    instance_uuid: null,
    block_device_mapping: bdm,
  };
}

function cinderSnap(over: {
  id: string;
  name: string;
  size: number;
  status?: string;
  volume_id?: string;
}): MockCinderSnapshot {
  return {
    id: over.id,
    name: over.name,
    status: over.status ?? "available",
    size: over.size,
    volume_id: over.volume_id ?? `vol-${over.id.slice(0, 8)}`,
    created_at: BASE,
  };
}

/** The full compound catalogue: every Backing shape + the delete-eligibility
 *  matrix (plain/BFV-ok/BFV-multi/BFV-missing/BFV-protected/BFV-abort×2), plus
 *  the two legacy image-backed rows and one plain non-snapshot image. */
function allImages(): MockImage[] {
  return [
    plainImage(),
    snapshotWithSource(),
    orphanSnapshot(),
    bfvImage({ id: BFV_OK_ID, name: "app-bfv-nightly", snapshotIds: [SNAP_OK_ID] }),
    bfvImage({
      id: BFV_MULTI_ID,
      name: "multi-disk-bfv",
      snapshotIds: [SNAP_MULTI_A_ID, SNAP_MULTI_B_ID],
    }),
    bfvImage({
      id: BFV_MISSING_ID,
      name: "orphaned-bfv-snap",
      snapshotIds: [SNAP_MISSING_REF_ID],
    }),
    bfvImage({
      id: BFV_PROTECTED_ID,
      name: "protected-bfv-snap",
      snapshotIds: [SNAP_PROTECTED_ID],
      protected: true,
    }),
    bfvImage({
      id: BFV_ABORT_REVERT_ID,
      name: "bfv-busy-snapshot",
      snapshotIds: [SNAP_ABORT_REVERT_ID],
    }),
    bfvImage({
      id: BFV_ABORT_ERROR_ID,
      name: "bfv-error-deleting-snapshot",
      snapshotIds: [SNAP_ABORT_ERROR_ID],
    }),
  ];
}

function allCinderSnapshots(): MockCinderSnapshot[] {
  return [
    cinderSnap({ id: SNAP_OK_ID, name: "snap-for-app-bfv-nightly", size: 20 }),
    cinderSnap({ id: SNAP_MULTI_A_ID, name: "multi-disk-root", size: 15 }),
    cinderSnap({ id: SNAP_MULTI_B_ID, name: "multi-disk-data", size: 40 }),
    // SNAP_MISSING_REF_ID deliberately ABSENT — drives "Backing missing".
    cinderSnap({ id: SNAP_PROTECTED_ID, name: "snap-for-protected-bfv", size: 30 }),
    cinderSnap({ id: SNAP_ABORT_REVERT_ID, name: "snap-busy", size: 10 }),
    cinderSnap({ id: SNAP_ABORT_ERROR_ID, name: "snap-error-deleting", size: 12 }),
  ];
}

async function gotoInstanceSnapshots(
  page: Page,
  overrides: Partial<{
    images: MockImage[];
    cinderSnapshots: MockCinderSnapshot[];
    servers: Array<{ id: string; name: string }>;
    abortRevert: string[];
    abortError: string[];
  }> = {},
) {
  const ctx = await installImagesMock(page, {
    images: overrides.images ?? allImages(),
    cinderSnapshots: overrides.cinderSnapshots ?? allCinderSnapshots(),
    // The source-instance name-join directory — resolves the image-backed
    // snapshot's instance_uuid to a name (the row links the NAME, not the uuid).
    servers: overrides.servers ?? [{ id: SOURCE_SERVER_ID, name: SOURCE_SERVER_NAME }],
    abortRevert: overrides.abortRevert ?? [SNAP_ABORT_REVERT_ID],
    abortError: overrides.abortError ?? [SNAP_ABORT_ERROR_ID],
  });
  await page.goto(LIST);
  return ctx;
}

function row(page: Page, name: string) {
  return page.getByRole("row", { name: new RegExp(`(^|\\s)${name}(\\s|$)`) });
}

function toast(page: Page, type: "loading" | "success" | "error") {
  return page.locator(`[data-sonner-toast][data-type="${type}"]`);
}
function toastTitle(page: Page, type: "loading" | "success" | "error") {
  return toast(page, type).locator("[data-title]");
}

async function openRowMenu(page: Page, name: string) {
  const trigger = row(page, name).getByRole("button", { name: "Actions" });
  await trigger.hover();
  await trigger.click();
}
function menu(page: Page) {
  return page.getByRole("menu", { name: "Actions" });
}
function menuItem(page: Page, name: string | RegExp) {
  return menu(page).getByRole("menuitem", { name });
}
async function selectRow(page: Page, name: string) {
  const cb = row(page, name).getByRole("checkbox", { name: "Select row" });
  await cb.hover();
  await cb.click();
}
function dialog(page: Page, name?: string | RegExp) {
  return name ? page.getByRole("dialog", { name }) : page.getByRole("dialog");
}

/* ========================================================================== *
 * A. LIST — render, columns, the three Backing shapes, exclusion
 * ========================================================================== */

test.describe("Instance Snapshots list — render + compound columns (mock)", () => {
  test("renders the expected default columns and every seeded row", async ({ page }) => {
    const ctx = await gotoInstanceSnapshots(page);

    await expect(page.getByRole("heading", { name: "Instance Snapshots" })).toBeVisible();

    for (const col of ["Name", "Status", "Backing", "Size", "Source Instance"]) {
      await expect(page.getByRole("columnheader", { name: new RegExp("^" + col) })).toBeVisible();
    }

    await expect(row(page, "web-01-pre-upgrade")).toBeVisible();
    await expect(row(page, "orphan-snap")).toBeVisible();
    await expect(row(page, "app-bfv-nightly")).toBeVisible();
    // The plain boot image is never listed here (it isn't a snapshot at all).
    await expect(row(page, "ubuntu-22.04-server")).toHaveCount(0);

    expect(ctx.calls.snapshotList).toBeGreaterThan(0);
  });

  test("an image-backed row shows Backing='Image' and Size from Glance bytes", async ({
    page,
  }) => {
    await gotoInstanceSnapshots(page);
    const r = row(page, "web-01-pre-upgrade");
    await expect(r.getByText("Image", { exact: true })).toBeVisible();
    // 3221225472 bytes == 3 GiB — the one shared formatSize (binary math,
    // binary labels) formats image bytes and backing GiB alike.
    await expect(r.getByText("3 GiB", { exact: true })).toBeVisible();
  });

  test("a resolvable BFV row shows Backing='Volume snapshot' and Size = the backing Cinder snapshot's GiB", async ({
    page,
  }) => {
    await gotoInstanceSnapshots(page);
    const r = row(page, "app-bfv-nightly");
    await expect(r.getByText("Volume snapshot", { exact: true })).toBeVisible();
    // Size cell — the backing Cinder snapshot's GiB (match the unit so the
    // default-visible Created column's "2026" can't satisfy a bare "20").
    await expect(r.getByText(/20\s*GiB/)).toBeVisible();
    await expect(r.getByText("Available", { exact: true })).toBeVisible();
  });

  test("a multi-disk BFV row shows 'N volume snapshots' and the SUMMED GiB", async ({ page }) => {
    await gotoInstanceSnapshots(page);
    const r = row(page, "multi-disk-bfv");
    await expect(r.getByText("2 volume snapshots", { exact: true })).toBeVisible();
    // 15 + 40 = 55 GiB.
    await expect(r.getByText(/55/)).toBeVisible();
  });

  test("a BFV row whose backing snapshot 404s shows 'Volume snapshot · missing' and the 'Backing missing' status chip", async ({
    page,
  }) => {
    await gotoInstanceSnapshots(page);
    const r = row(page, "orphaned-bfv-snap");
    await expect(r.getByText(/Volume snapshot\s*·\s*missing/)).toBeVisible();
    await expect(r.getByText("Backing missing", { exact: true })).toBeVisible();
  });

  test("a row with a live instance_uuid renders a working link (instance NAME) to /servers/{id}", async ({
    page,
  }) => {
    await gotoInstanceSnapshots(page);

    // The name-join resolves the uuid to the instance name — the link TEXT is
    // the name, the href stays the uuid route.
    const link = row(page, "web-01-pre-upgrade").getByRole("link", {
      name: SOURCE_SERVER_NAME,
    });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", `/servers/${SOURCE_SERVER_ID}`);
  });

  test("a row whose source instance can't be resolved (Nova miss) falls back to a muted raw uuid, not a link", async ({
    page,
  }) => {
    // Empty server directory → the image-backed row's instance_uuid resolves to
    // nothing (deleted / Nova unreachable) → em-dash + raw uuid, no link.
    await gotoInstanceSnapshots(page, { servers: [] });

    const r = row(page, "web-01-pre-upgrade");
    await expect(r.getByText(SOURCE_SERVER_ID, { exact: false })).toBeVisible();
    await expect(r.getByRole("link", { name: SOURCE_SERVER_ID })).toHaveCount(0);
  });

  test("a row with no instance_uuid renders a plain dash, not a broken link", async ({ page }) => {
    await gotoInstanceSnapshots(page);

    const orphanRow = row(page, "orphan-snap");
    await expect(orphanRow.getByText("—", { exact: true })).toBeVisible();
    await expect(orphanRow.getByRole("link")).toHaveCount(0);
  });

  test("a failed join read (either arm) replaces the WHOLE table with the error slot — never a half-empty page", async ({
    page,
  }) => {
    // The list is `Promise.all([fetchPartitionedImages(), cinder.listSnapshots()])`
    // — a rejection from EITHER arm fails the whole read. This exercises the
    // Glance arm (the images-list failure switch); installImagesMock's cinder
    // branch has no failure switch of its own (only a structural 404 for an
    // unmatched path), so the Cinder arm isn't independently exercised here —
    // the assertion is about the shared Promise.all fate, not which arm failed.
    await installImagesMock(page, {
      images: allImages(),
      cinderSnapshots: allCinderSnapshots(),
      fail: { list: true },
    });
    await page.goto(LIST);

    await expect(page.getByText("Couldn’t load instance snapshots")).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Name" })).toHaveCount(0);
  });
});

test.describe("Instance Snapshots — exclusion from /images (mock)", () => {
  test("/images excludes BOTH image_type=snapshot rows AND boot-from-volume (bdm-only) rows", async ({
    page,
  }) => {
    await installImagesMock(page, {
      images: allImages(),
      cinderSnapshots: allCinderSnapshots(),
    });
    await page.goto(IMAGES_LIST);

    await expect(page.getByRole("heading", { name: "Images" })).toBeVisible();
    await expect(row(page, "ubuntu-22.04-server")).toBeVisible();
    // image_type=snapshot rows (legacy image-backed shape).
    await expect(row(page, "web-01-pre-upgrade")).toHaveCount(0);
    await expect(row(page, "orphan-snap")).toHaveCount(0);
    // BFV rows (bdm-only, no image_type).
    await expect(row(page, "app-bfv-nightly")).toHaveCount(0);
    await expect(row(page, "multi-disk-bfv")).toHaveCount(0);
    await expect(row(page, "orphaned-bfv-snap")).toHaveCount(0);
  });
});

/* ========================================================================== *
 * B. ROW ACTIONS — View / Launch / Edit
 * ========================================================================== */

test.describe("Instance Snapshots — View / Launch / Edit (mock)", () => {
  test("View states the compound in zone 2 and its parts behind Details", async ({
    page,
  }) => {
    await gotoInstanceSnapshots(page);
    await row(page, "app-bfv-nightly").click();

    // The dialog's accessible name is the snapshot's own name (it is the header
    // title); the generated type rides along as the small eyebrow.
    const dlg = dialog(page, "app-bfv-nightly");
    await expect(dlg).toBeVisible();
    await expect(dlg.getByText("Instance snapshot", { exact: true })).toBeVisible();

    // Zone 2 — what an operator came to read. "Backing" names which of Nova's
    // two snapshot paths this is, which is what makes the size beneath it
    // readable: a BFV compound's size is the SUM of its backing snapshots, not
    // Glance's 0 B.
    await expect(dlg.getByText("Available", { exact: true })).toBeVisible();
    await expect(dlg.getByText("Volume snapshot", { exact: true })).toBeVisible();
    await expect(dlg.getByText("20 GiB", { exact: true })).toBeVisible();

    // Zone 3 is closed on open — the identifier is not in the body yet.
    await expect(dlg.getByText(BFV_OK_ID, { exact: false })).toHaveCount(0);

    // Opening Details reveals the backing snapshot as an ordinary Label/Value
    // row labelled by the role its bdm entry gives it (boot_index 0 = root),
    // shown BY NAME and never by its raw id.
    await dlg.getByRole("button", { name: "Details" }).click();
    await expect(dlg.getByText("Root Disk", { exact: true })).toBeVisible();
    await expect(
      dlg.getByRole("link", { name: "snap-for-app-bfv-nightly" }),
    ).toBeVisible();
    await expect(dlg.getByText(SNAP_OK_ID, { exact: false })).toHaveCount(0);
    await expect(dlg.getByText(BFV_OK_ID, { exact: false })).toBeVisible();
  });

  test("a multi-volume compound names the boot disk apart from its data disk", async ({
    page,
  }) => {
    await gotoInstanceSnapshots(page);
    await row(page, "multi-disk-bfv").click();
    const dlg = dialog(page, "multi-disk-bfv");
    await dlg.getByRole("button", { name: "Details" }).click();
    // boot_index 0 vs -1 — array order alone never says which one boots.
    await expect(dlg.getByText("Root Disk", { exact: true })).toBeVisible();
    await expect(dlg.getByText("Data Disk 1", { exact: true })).toBeVisible();
  });

  test("the View's Launch is the footer primary, and says why when withdrawn", async ({
    page,
  }) => {
    await gotoInstanceSnapshots(page);

    // Available compound: an actions cluster — an outline Close plus the one
    // primary act.
    await row(page, "app-bfv-nightly").click();
    let dlg = dialog(page, "app-bfv-nightly");
    await expect(dlg.getByRole("button", { name: "Launch instance" })).toBeVisible();
    // By TEXT, not by role+name: the header's × also announces "Close", so the
    // footer's labelled button is the one with a text node.
    await expect(dlg.getByText("Close", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");

    // Missing-backing compound: the act is withdrawn, and an explanatory note takes
    // its place rather than leaving an unexplained gap.
    await row(page, "orphaned-bfv-snap").click();
    dlg = dialog(page, "orphaned-bfv-snap");
    await expect(dlg.getByRole("button", { name: "Launch instance" })).toHaveCount(0);
    await expect(
      dlg.getByText("Launch is unavailable while the snapshot is backing missing."),
    ).toBeVisible();
  });

  test("Launch instance is available only when the compound is 'Available'; navigates with the image id", async ({
    page,
  }) => {
    await gotoInstanceSnapshots(page);

    // Missing-backing compound: Launch is disabled.
    await openRowMenu(page, "orphaned-bfv-snap");
    await expect(menuItem(page, "Launch instance")).toBeDisabled();
    await page.keyboard.press("Escape");

    // Available compound: Launch navigates to the create form with the source.
    await openRowMenu(page, "app-bfv-nightly");
    await menuItem(page, "Launch instance").click();
    await expect(page).toHaveURL(
      // An instance snapshot is a Glance image — Nova reads its own
      // block_device_mapping at boot — so Launch lands on the create form's
      // image boot source with that image seeded (`_lib/boot-image-seed-params`).
      `/servers/new?image=${encodeURIComponent(BFV_OK_ID)}`,
    );
  });

  test("Edit renames the compound via PATCH /v2/images/{id}", async ({ page }) => {
    const ctx = await gotoInstanceSnapshots(page);
    await openRowMenu(page, "app-bfv-nightly");
    await menuItem(page, "Edit").click();

    await expect(page.getByRole("heading", { name: "Edit instance snapshot" })).toBeVisible();
    const dlg = dialog(page, "Edit instance snapshot");
    await dlg.getByLabel("Name").fill("app-bfv-nightly-renamed");
    await dlg.getByRole("button", { name: "Save", exact: true }).click();

    await expect(toastTitle(page, "success")).toHaveText(
      "Edited Instance Snapshot app-bfv-nightly-renamed",
    );
    expect(ctx.calls.patch.some((p) => p.id === BFV_OK_ID)).toBe(true);
  });
});

/* ========================================================================== *
 * C. COMPOUND DELETE — happy / abort / bulk-skip
 * ========================================================================== */

test.describe("Instance Snapshots — compound delete: happy path (mock)", () => {
  test("BFV delete removes the backing Cinder snapshot FIRST, then the Glance image, in that order", async ({
    page,
  }) => {
    const ctx = await gotoInstanceSnapshots(page);

    await openRowMenu(page, "app-bfv-nightly");
    await menuItem(page, "Delete").click();

    const dlg = dialog(page, "Delete Instance Snapshot");
    await expect(dlg).toBeVisible();
    // The compound delete caveat names the backing-first safety contract.
    await expect(dlg.getByText(/backing volume snapshot is removed first/)).toBeVisible();
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();

    await expect(toastTitle(page, "success")).toHaveText(
      "Deleted Instance Snapshot app-bfv-nightly",
    );

    // Ordering: the backing snapshot DELETE happened before the image DELETE.
    expect(ctx.calls.deleteOrder).toEqual([`snapshot:${SNAP_OK_ID}`, `image:${BFV_OK_ID}`]);

    await expect(row(page, "app-bfv-nightly")).toHaveCount(0, { timeout: 8_000 });
  });

  test("a non-BFV (image-backed) delete only DELETEs the image — no Cinder snapshot call", async ({
    page,
  }) => {
    const ctx = await gotoInstanceSnapshots(page);

    await openRowMenu(page, "web-01-pre-upgrade");
    await menuItem(page, "Delete").click();
    const dlg = dialog(page, "Delete Instance Snapshot");
    // The non-BFV caveat is the plain "doesn't affect its source instance" line.
    await expect(dlg.getByText(/doesn.t affect its source instance/)).toBeVisible();
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();

    await expect(toastTitle(page, "success")).toHaveText(
      "Deleted Instance Snapshot web-01-pre-upgrade",
    );
    expect(ctx.calls.deleteOrder).toEqual([`image:${SNAP_LIVE_SOURCE_ID}`]);
    expect(ctx.calls.snapshotDelete).toHaveLength(0);
  });
});

test.describe("Instance Snapshots — compound delete: ABORT before the image (mock)", () => {
  test("a backing snapshot that reverts to 'available' (busy) ABORTS — the image DELETE never fires", async ({
    page,
  }) => {
    const ctx = await gotoInstanceSnapshots(page);

    await openRowMenu(page, "bfv-busy-snapshot");
    await menuItem(page, "Delete").click();
    const dlg = dialog(page, "Delete Instance Snapshot");
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();

    // The revert is seen on the second poll, one shared-poll interval (3 s)
    // after the first, so the toast needs more than the default 5 s budget.
    await expect(toastTitle(page, "error")).toHaveText(
      "Failed to delete Instance Snapshot bfv-busy-snapshot",
      { timeout: 8_000 },
    );
    await expect(
      page.getByText(/delete those volumes first/),
    ).toBeVisible();

    // The backing snapshot's DELETE was attempted, but the image was NEVER
    // touched — the compound-delete abort contract.
    expect(ctx.calls.snapshotDelete).toContain(SNAP_ABORT_REVERT_ID);
    expect(ctx.calls.deleteAttempt).not.toContain(BFV_ABORT_REVERT_ID);
    expect(ctx.calls.deleteOrder).toEqual([`snapshot:${SNAP_ABORT_REVERT_ID}`]);

    // The row survives (nothing was removed).
    await expect(row(page, "bfv-busy-snapshot")).toBeVisible();
  });

  test("a backing snapshot that goes 'error_deleting' ABORTS — the image DELETE never fires", async ({
    page,
  }) => {
    const ctx = await gotoInstanceSnapshots(page);

    await openRowMenu(page, "bfv-error-deleting-snapshot");
    await menuItem(page, "Delete").click();
    const dlg = dialog(page, "Delete Instance Snapshot");
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();

    await expect(toastTitle(page, "error")).toHaveText(
      "Failed to delete Instance Snapshot bfv-error-deleting-snapshot",
    );
    await expect(page.getByText(/could not be deleted/)).toBeVisible();

    expect(ctx.calls.snapshotDelete).toContain(SNAP_ABORT_ERROR_ID);
    expect(ctx.calls.deleteAttempt).not.toContain(BFV_ABORT_ERROR_ID);
    expect(ctx.calls.deleteOrder).toEqual([`snapshot:${SNAP_ABORT_ERROR_ID}`]);
  });
});

test.describe("Instance Snapshots — bulk delete skips protected compounds (mock)", () => {
  test("selecting 2 eligible + 1 protected compound: the confirm's own titled box names the skipped compound; only the 2 eligible are deleted", async ({
    page,
  }) => {
    const ctx = await gotoInstanceSnapshots(page);

    await selectRow(page, "app-bfv-nightly"); // eligible (BFV)
    await selectRow(page, "web-01-pre-upgrade"); // eligible (image-backed)
    await selectRow(page, "protected-bfv-snap"); // protected → skipped

    await expect(page.getByText("3 selected")).toBeVisible();
    // The selection bar carries no skip caption; the one disclosure lives in the
    // confirm dialog's titled box, opened next.

    await page.getByRole("button", { name: /^Delete/, exact: false }).last().click();

    const dlg = dialog(page, "Delete Instance Snapshots");
    await expect(dlg).toBeVisible();
    // Bulk caveat names both the image + backing-snapshot counts removed.
    await expect(dlg.getByText(/backing volume snapshot/)).toBeVisible();
    // The skipped box names the protected compound and why it's held back (scoped
    // to the skipped row itself — the name also appears in the full comma-joined
    // target list above it).
    await expect(dlg.getByText("1 instance snapshot will be skipped")).toBeVisible();
    const skippedRow = dlg.locator('[class*="skippedRow"]');
    await expect(skippedRow.getByText("protected-bfv-snap")).toBeVisible();
    await expect(skippedRow.getByText("protected, unprotect it first")).toBeVisible();
    await dlg.getByRole("button", { name: /^Delete/, exact: false }).click();

    await expect(toastTitle(page, "success")).toHaveText("Deleted 2 Instance Snapshots");

    // Only the 2 eligible compounds' image/snapshot were ever deleted. The two
    // compounds delete CONCURRENTLY (runPool), so their calls can interleave —
    // but WITHIN the BFV compound, its backing snapshot must precede its own
    // image (the per-compound ordering guarantee).
    expect(ctx.calls.deleteOrder).toHaveLength(3);
    const snapIdx = ctx.calls.deleteOrder.indexOf(`snapshot:${SNAP_OK_ID}`);
    const imgIdx = ctx.calls.deleteOrder.indexOf(`image:${BFV_OK_ID}`);
    expect(snapIdx).toBeGreaterThanOrEqual(0);
    expect(imgIdx).toBeGreaterThan(snapIdx);
    expect(ctx.calls.deleteOrder).toContain(`image:${SNAP_LIVE_SOURCE_ID}`);
    expect(ctx.calls.deleteAttempt).not.toContain(BFV_PROTECTED_ID);
    expect(ctx.calls.snapshotDelete).not.toContain(SNAP_PROTECTED_ID);

    // The protected row survives.
    await expect(row(page, "protected-bfv-snap")).toBeVisible();
  });
});
