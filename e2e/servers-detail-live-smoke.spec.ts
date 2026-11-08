/**
 * Live, read-only smoke for the instance detail screen (`/servers/[id]`) against a real
 * skyline-apiserver behind the same-origin proxy.
 *
 * Deliberately ISOLATED from the hermetic mock suite (no `page.route`): it only
 * runs when `LIVE_SMOKE=1`, so a plain `playwright test` never contacts a
 * backend. Run it the same way as live-smoke.spec.ts:
 *
 *   PORT=3100 pnpm dev
 *   LIVE_SMOKE=1 E2E_BASE_URL=http://localhost:3100 \
 *     pnpm exec playwright test servers-detail-live-smoke.spec.ts
 *
 * What it proves: with a real authenticated session, opening a real instance's
 * detail page mounts and reaches a non-error READ state (header + Overview)
 * against the live Nova/Neutron/Cinder/Glance reads — with NO console errors.
 *
 * This smoke performs GET reads only. It never triggers a state-changing live action (no
 * start/stop/reboot/pause/delete on a real instance). The destructive live-action flows
 * below are `test.fixme` and gated behind an explicit opt-in env flag; they are left un-run
 * and must only be enabled against a disposable instance.
 */
import { test, expect, type Page } from "@playwright/test";
import { assertLiveCredentials } from "./fixtures/live-env";

const LIVE = process.env.LIVE_SMOKE === "1";
const LIVE_REGION = process.env.LIVE_REGION ?? "";
const LIVE_USERNAME = process.env.LIVE_USERNAME ?? "";
const LIVE_PASSWORD = process.env.LIVE_PASSWORD ?? "";
/** A second, explicit gate required before any destructive live action could run. */
const ALLOW_LIVE_MUTATIONS = process.env.ALLOW_LIVE_MUTATIONS === "1";

async function liveLogin(page: Page) {
  assertLiveCredentials();
  await page.goto("/login");
  const region = page.getByLabel("Region");
  await expect(region).toBeEnabled({ timeout: 15_000 });
  await expect(region).toHaveValue(LIVE_REGION);
  await page.getByLabel("Username").fill(LIVE_USERNAME);
  await page.getByLabel("Password").fill(LIVE_PASSWORD);
  await page.getByRole("button", { name: /^sign in$/i }).click();
  await page.waitForURL((url) => url.pathname === "/", { timeout: 20_000 });
}

/** Open the first real instance's detail page from the list. */
async function openFirstInstance(page: Page) {
  await page.goto("/servers");
  const firstInstance = page
    .locator('a[href^="/servers/"]:not([href="/servers/new"])')
    .first();
  await expect(firstInstance).toBeVisible({ timeout: 20_000 });
  await firstInstance.click();
  await page.waitForURL(/\/servers\/[^/]+$/, { timeout: 20_000 });
  await expect(page.getByText("Couldn’t load this instance")).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible({
    timeout: 20_000,
  });
}

test.describe("Live smoke — Instance detail (read-only)", () => {
  test.skip(
    !LIVE,
    "LIVE_SMOKE!=1 — live backend smoke is opt-in (keeps the mock suite hermetic)",
  );

  test("a real instance's detail page renders read-only with no console errors", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") consoleErrors.push(m.text());
    });

    await liveLogin(page);
    await openFirstInstance(page);

    // Overview reaches a useful state — the page is not stuck in its skeleton.
    await expect(page.getByText("Image", { exact: true })).toBeVisible({
      timeout: 20_000,
    });

    // Read-only: expand Networks and confirm the Subnet column is present whenever the
    // instance has interfaces. A GET-driven assertion — no port/subnet is created, nothing
    // mutated. When the instance has no interfaces the section shows its empty state instead.
    await page.getByRole("button", { name: /^Networks/ }).click();
    const networks = page.locator("#section-networks");
    const subnetHeader = networks.locator('[class*="colHead"]', {
      hasText: "Subnet",
    });
    const noInterfaces = networks.getByText("No network interfaces attached.");
    await expect(subnetHeader.or(noInterfaces).first()).toBeVisible({
      timeout: 20_000,
    });

    expect(consoleErrors, consoleErrors.join("\n")).toHaveLength(0);
  });

  test("opens a read-safe dialog and fetches live console output, submitting nothing", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") consoleErrors.push(m.text());
    });

    await liveLogin(page);
    await openFirstInstance(page);

    // ── Console output (read-only) — os-getConsoleOutput is a safe read. ──
    // Expand the Console Output section and Refresh. Either the live log renders
    // or the read-only error treatment shows — both are non-destructive and must
    // not crash the page.
    await page.getByRole("button", { name: /Console Output/ }).click();
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect(
      page.getByText(
        /web-frontend login:|login:|Could not fetch console output|No console output yet|cloud-init|\$/,
      ).first(),
    ).toBeVisible({ timeout: 20_000 });

    // ── Read-safe parameter dialog — open, then cancel, never submit. ──────────
    // Edit tags is status-independent (only gated by lock). Opening it mutates
    // nothing; submitting would, so we Cancel.
    const modifyTags = page.getByRole("menuitem", {
      name: "Edit tags",
      exact: true,
    });
    await page.getByRole("button", { name: /More/ }).click();
    if (await modifyTags.isVisible()) {
      const disabled = await modifyTags.getAttribute("aria-disabled");
      if (disabled !== "true") {
        await modifyTags.click();
        await expect(
          page.getByRole("heading", { name: "Edit tags" }),
        ).toBeVisible();
        // CANCEL — no PUT /tags is ever issued.
        await page
          .getByRole("dialog")
          .getByRole("button", { name: "Cancel" })
          .click();
        await expect(page.getByRole("dialog")).toHaveCount(0);
      }
    }

    // Still on the same instance — nothing navigated or changed.
    await expect(page).toHaveURL(/\/servers\/[^/]+$/);
    expect(consoleErrors, consoleErrors.join("\n")).toHaveLength(0);
  });

  test("opens the edit and assign-floating-IP dialogs read-only and cancels, mutating nothing", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") consoleErrors.push(m.text());
    });

    await liveLogin(page);
    await openFirstInstance(page);
    await expect(page.getByText("Image", { exact: true })).toBeVisible({ timeout: 20_000 });

    const dlg = page.getByRole("dialog");
    const cancel = () => dlg.getByRole("button", { name: "Cancel" }).click();

    // Overview "Edit description": open, then cancel (no PUT /servers/{id}).
    const editDesc = page.getByRole("button", { name: "Edit description" });
    if ((await editDesc.count()) > 0 && (await editDesc.isEnabled())) {
      await editDesc.click();
      await expect(page.getByRole("heading", { name: "Edit description" })).toBeVisible();
      await cancel();
      await expect(dlg).toHaveCount(0);
    }

    // Overview "Edit metadata": open, then cancel (no PUT /metadata).
    const editMeta = page.getByRole("button", { name: "Edit metadata" });
    if ((await editMeta.count()) > 0 && (await editMeta.isEnabled())) {
      await editMeta.click();
      await expect(page.getByRole("heading", { name: "Edit metadata" })).toBeVisible();
      await cancel();
      await expect(dlg).toHaveCount(0);
    }

    // Assign floating IP: open, then cancel (no Neutron associate/allocate).
    await page.getByRole("button", { name: /More/ }).click();
    const assignFip = page.getByRole("menuitem", { name: "Assign floating IP", exact: true });
    if (
      (await assignFip.isVisible()) &&
      (await assignFip.getAttribute("aria-disabled")) !== "true"
    ) {
      await assignFip.click();
      await expect(page.getByRole("heading", { name: "Assign floating IP" })).toBeVisible();
      await cancel();
      await expect(dlg).toHaveCount(0);
    } else {
      await page.keyboard.press("Escape"); // close the menu without acting
    }

    await expect(page).toHaveURL(/\/servers\/[^/]+$/);
    expect(consoleErrors, consoleErrors.join("\n")).toHaveLength(0);
  });

  // ── Destructive live actions — intentionally un-run ───────────────────────────
  // These exercise real state-changing Nova actions against a real instance.
  // They are `test.fixme` and additionally gated behind ALLOW_LIVE_MUTATIONS so
  // a plain run never executes them. Enabling them needs a disposable target instance.
  test.fixme(
    "live stop/start a disposable instance (needs a disposable target)",
    async () => {
      expect(ALLOW_LIVE_MUTATIONS).toBe(true);
      // Left unimplemented on purpose — no real instance may be stopped/started
      // from CI. Wire only against a throwaway instance.
    },
  );

  test.fixme(
    "live delete a disposable instance (needs a disposable target)",
    async () => {
      expect(ALLOW_LIVE_MUTATIONS).toBe(true);
      // Left unimplemented on purpose — never delete a real instance from CI.
    },
  );

  // ── Destructive parameter actions — also intentionally un-run. ────────────────
  // The parameter-collecting actions mutate real cloud resources (Glance images,
  // flavor/boot-disk, attachments, security groups, tags). They are `test.fixme` and
  // gated behind ALLOW_LIVE_MUTATIONS; enabling any of them requires a disposable target.
  test.fixme(
    "live snapshot / resize / rebuild / rescue (needs a disposable target)",
    async () => {
      expect(ALLOW_LIVE_MUTATIONS).toBe(true);
      // createImage / resize+confirm / rebuild / rescue change real instance
      // state and create real Glance images — never run against a real VM in CI.
    },
  );

  test.fixme(
    "live attach interface·volume·floating-IP / manage SG / edit tags (needs a disposable target)",
    async () => {
      expect(ALLOW_LIVE_MUTATIONS).toBe(true);
      // These attach/detach real Neutron/Cinder resources and rewrite SG
      // membership / tags — throwaway instance only.
    },
  );

  // ── Destructive day-2 actions — also intentionally un-run. ─────────────────────
  // The day-2 mutations destroy or detach real resources: detach a real
  // interface/volume, disassociate a real floating IP, delete a real Glance
  // snapshot, rewrite description/metadata, or drive a real instance through
  // rescue → unrescue. `test.fixme` + ALLOW_LIVE_MUTATIONS gate; the full
  // assertions for every one of these run on the mock (servers-detail-day2.spec.ts).
  test.fixme(
    "live detach interface·volume / disassociate FIP / delete snapshot / edit description·metadata / rescue·unrescue (needs a disposable target)",
    async () => {
      expect(ALLOW_LIVE_MUTATIONS).toBe(true);
      // Each of these issues a real DELETE/PUT against Nova/Neutron/Cinder/Glance
      // (os-interface, os-volume_attachments, floatingips, /v2/images/{id},
      // /servers/{id}[/metadata], rescue/unrescue). Never run against a real VM in
      // CI — wire only against a throwaway instance.
    },
  );
});
