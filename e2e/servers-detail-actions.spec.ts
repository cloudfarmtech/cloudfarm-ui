/**
 * Instance detail (`/servers/[id]`) parameter-collecting actions and the console
 * panel, against the intercepted OpenStack-proxy + skyline mock
 * (fixtures/mock-server-detail.ts).
 *
 * The parameter-less lifecycle subset (start/stop/reboot/pause/…/delete), the 8
 * status buckets, the section isolation/states, and the error-during-poll flow are
 * covered in `servers-detail.spec.ts`.
 *
 * The screen reads via skyline `/extension/*` + the OpenStack proxy GETs and
 * writes direct to Nova/Neutron/Cinder/Glance via `/api/openstack/<r>/<svc>/…`.
 * Each parameter dialog issues its picker GET only when opened (gated), validates
 * locally, submits to the client, and surfaces a toast. Transition-class
 * actions (resize/rescue/rebuild + confirm/revert-resize) additionally run the
 * optimistic → poll → settle badge cycle.
 *
 * Coverage:
 *   1. Console output — the Console Output section fetches the text log the
 *      moment it opens, Refresh re-reads it, and the header's primary Console
 *      button mints the graphical (noVNC) console directly, with no confirm step
 *      from either entry point (opening a console destroys nothing). Error +
 *      empty + Off-disabled treatments.
 *   2. Snapshot — dialog opens (name prefilled), required-name validation,
 *      submit → Nova createImage.
 *   3. Resize → VERIFY_RESIZE → Confirm/Revert — flavor picker, optimistic
 *      Resizing badge → settles "Confirm resize" + resize bar → Confirm/Revert
 *      settles back. (action-required = the VERIFY_RESIZE case.)
 *   4. Rescue — covered in servers-detail-day2.spec.ts (state-gated + RESCUE bar).
 *   5. Rebuild — destructive form with an image ChoiceList + the type-to-confirm
 *      gate → Nova rebuild(imageRef); optimistic Rebuilding → settles Running.
 *   6. Attach interface — Network vs Existing-port segment → Nova os-interface.
 *   7. Attach volume — available-volume picker → Nova os-volume_attachments.
 *   8. Assign floating IP — covered in servers-detail-day2.spec.ts (associate-only).
 *   9. Manage security groups — transfer-list add / remove diff → Nova
 *      add/removeSecurityGroup; no-op short-circuits.
 *  10. Edit tags — covered in servers-detail-day2.spec.ts (chips field).
 *  11. Locked gating — mutating actions disabled with "Unlock first"; only
 *      Unlock / Manage SG / Edit tags stay enabled.
 *  12. Overview edit — covered in servers-detail-day2.spec.ts.
 *  13. Picker inline states — loading / error / empty inside the dialog.
 *
 * Selectors prefer accessible roles/labels/text; the dialog field `<Select>`/
 * `<Input>` carry stable `dlg-<key>` / `rebuild-image` ids the app ships. The
 * shared dialogs' gate input carries a shipped id too — `cf-form-gate`
 * (FormDialog) / `cf-dialog-gate` (ConfirmDialog).
 */
import { test, expect, type Page, type Locator } from "@playwright/test";

import { seedSession, singleProjectSession } from "./fixtures/mock-overview";
import { hoverLikeAPointer } from "./fixtures/pointer";
import {
  installServerDetailMock,
  makeNovaServer,
  detailSecurityGroups,
  DETAIL_SERVER_ID,
  DETAIL_SERVER_NAME,
  type ServerDetailMockCtx,
  type ServerDetailMockInit,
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
  id: string = DETAIL_SERVER_ID,
): Promise<ServerDetailMockCtx> {
  await seedSession(page, singleProjectSession);
  const ctx = await installServerDetailMock(page, init);
  await page.goto(`/servers/${id}`);
  return ctx;
}

const heading = (page: Page) =>
  page.getByRole("heading", { level: 1, name: DETAIL_SERVER_NAME });

const dialog = (page: Page): Locator => page.getByRole("dialog");

/** A submit/cancel button scoped INSIDE the open dialog (avoids action-bar clashes). */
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

test("More menu fits the viewport: its last row is reachable without scrolling the page", async ({
  page,
}) => {
  await gotoDetail(page);
  await openMore(page);
  const menu = page.getByRole("menu");
  const last = menu.getByRole("menuitem").last();
  await expect(last).toBeVisible();
  const scrollBefore = await page.evaluate(() => window.scrollY);

  // The menu box itself ends inside the window; a taller menu scrolls inside
  // itself, and the last row then lands inside the menu's own box.
  const viewport = page.viewportSize()!;
  const menuBox = (await menu.boundingBox())!;
  expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(viewport.height);
  // Focus is the keyboard path (Tab, arrows): the browser scrolls the focused
  // row into view inside the menu, the nearest scroll container.
  await last.focus();
  const box = (await last.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(menuBox.y + menuBox.height);
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);
});

/** Action keys recorded against POST /servers/{id}/action. */
const actionKeys = (ctx: ServerDetailMockCtx) =>
  ctx.calls.actions.map((a) => a.key);

/** Find the first recorded action body for a given key. */
function actionBody<T = Record<string, unknown>>(
  ctx: ServerDetailMockCtx,
  key: string,
): T | undefined {
  return ctx.calls.actions.find((a) => a.key === key)?.body as T | undefined;
}

/* ============================== 1. console =============================== */

test.describe("Instance detail — console output (mock)", () => {
  test("expanding Console Output fetches the text log immediately; Refresh re-reads it; noVNC is enabled", async ({
    page,
  }) => {
    // Expanding the section is itself the request — no placeholder-then-Refresh
    // two-step. The accordion trigger (not the header's primary Console button,
    // which mints the graphical console directly — see the "primary Console
    // button" tests below) is what opens this section.
    const consoleErrors = trackConsoleErrors(page);
    const ctx = await gotoDetail(page);
    await expect(heading(page)).toBeVisible();

    await page.getByRole("button", { name: /^Console Output/ }).click();

    // The log renders WITHOUT a Refresh click — the open itself fetched it.
    await expect(page.getByText(/cloud-init/)).toBeVisible({ timeout: 6_000 });
    await expect(page.getByText(/web-frontend login:/)).toBeVisible();
    await expect(page.getByText(/No console output to show/)).toHaveCount(0);
    expect(ctx.calls.console.length).toBe(1);
    expect(ctx.calls.console[0]).toBe(50); // default tail length

    // noVNC is enabled while Running (the novncproxy is browser-reachable via
    // POST /servers/{id}/remote-consoles).
    const novnc = primaryBtn(page, "Open graphical (noVNC)");
    await expect(novnc).toBeEnabled();

    // Refresh still works, and re-reads (not the same one-time fetch). Poll
    // the call count directly — waiting on the button's enabled state is a
    // race: it starts enabled, so a pre-disable frame can satisfy that wait
    // before the second request has actually landed.
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect.poll(() => ctx.calls.console.length, { timeout: 6_000 }).toBe(2);

    expect(consoleErrors, consoleErrors.join("\n")).toHaveLength(0);
  });

  test("console fetch error shows the retry treatment", async ({ page }) => {
    await gotoDetail(page, { failConsole: true });
    await expect(heading(page)).toBeVisible();
    // The auto-fetch on open already fails against this mock — the error
    // treatment shows without needing an extra Refresh click.
    await page.getByRole("button", { name: /^Console Output/ }).click();
    await expect(
      page.getByText(/Couldn.t fetch console output/),
    ).toBeVisible({ timeout: 6_000 });
  });

  test("the primary Console button mints a noVNC session directly, with no confirm step", async ({
    page,
  }) => {
    // The header's primary Console button opens the graphical console itself,
    // with no confirm in between: opening a console destroys nothing.
    const ctx = await gotoDetail(page);
    await expect(heading(page)).toBeVisible();

    const popupPromise = page.waitForEvent("popup");
    await primaryBtn(page, "Console").click();
    // Asserted before awaiting the popup: the discriminating proof that no
    // confirm interposed is the popup promise itself (a Console click that fired
    // no `window.open` would let `popupPromise` time out) — but checking the
    // confirm's absence only makes sense at the instant right after the click,
    // before any dialog could still be open or already closed again.
    await expect(dialog(page)).toHaveCount(0);
    const popup = await popupPromise;

    // The tab opens blank synchronously (inside the click gesture, so popup
    // blockers don't cancel it), then redirects once the session URL mints — so
    // the popup starts at "about:blank" and navigates afterward.
    await popup.waitForURL(ctx.remoteConsoleUrl);
    expect(popup.url()).toBe(ctx.remoteConsoleUrl);
    expect(ctx.calls.remoteConsole).toHaveLength(1);
    expect(ctx.calls.remoteConsole[0]).toEqual({ protocol: "vnc", type: "novnc" });

    await popup.close();
  });

  test("the section's own Open graphical (noVNC) button also mints directly, with no confirm step", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page);
    await expect(heading(page)).toBeVisible();
    await page.getByRole("button", { name: /^Console Output/ }).click();

    const popupPromise = page.waitForEvent("popup");
    await primaryBtn(page, "Open graphical (noVNC)").click();
    const popup = await popupPromise;

    await popup.waitForURL(ctx.remoteConsoleUrl);
    expect(popup.url()).toBe(ctx.remoteConsoleUrl);
    expect(ctx.calls.remoteConsole).toHaveLength(1);

    await popup.close();
  });

  test("noVNC mint failure surfaces the backend fault verbatim (primary Console button)", async ({
    page,
  }) => {
    await gotoDetail(page, { failRemoteConsole: true });
    await expect(heading(page)).toBeVisible();

    await primaryBtn(page, "Console").click();

    await expect(
      page.getByText(/Instance is not ready to jump to console\. \(HTTP 400\)/),
    ).toBeVisible({ timeout: 6_000 });
  });

  test("Open graphical (noVNC) is disabled while Off, with an honest reason", async ({
    page,
  }) => {
    await gotoDetail(page, { nova: makeNovaServer({ status: "SHUTOFF" }) });
    await expect(heading(page)).toBeVisible();
    // The header Console button is itself disabled while Off (the base
    // "console" action gate — Running only) — open the Console Output accordion
    // section directly via its own trigger instead.
    await page.getByRole("button", { name: /Console Output/ }).click();

    const novnc = primaryBtn(page, "Open graphical (noVNC)");
    await expect(novnc).toBeDisabled();
    await expect(novnc).not.toHaveAttribute("title");
    await novnc.hover();
    await expect(page.getByRole("tooltip")).toHaveText(
      "The graphical console is available only when the instance is Running or in rescue mode",
    );
  });
});

/* ============================== 2. snapshot ============================== */

test.describe("Instance detail — snapshot (mock)", () => {
  test("opens with a prefilled name and creates a Glance image", async ({ page }) => {
    const ctx = await gotoDetail(page);
    await expect(heading(page)).toBeVisible();

    await clickMenuItem(page, "Create snapshot");
    // This dialog creates an INSTANCE snapshot (nova.createImage → Glance), so
    // its generated title must read the same noun as the toast this action
    // pushes (PARAM_TRACK.snapshot, "instance-snapshots").
    await expect(
      page.getByRole("heading", { name: "Create instance snapshot" }),
    ).toBeVisible();

    // Name is prefilled `<instance>-<today>`.
    const name = page.locator("#dlg-name");
    await expect(name).toHaveValue(new RegExp(`^${DETAIL_SERVER_NAME}-\\d{4}-\\d{2}-\\d{2}$`));

    await name.fill("web-frontend-manual");
    await dlgBtn(page, "Create").click();

    await expect(page.getByText(/Snapshot is being created of Instance/i)).toBeVisible();
    expect(actionKeys(ctx)).toContain("createImage");
    expect(actionBody<{ name: string }>(ctx, "createImage")?.name).toBe(
      "web-frontend-manual",
    );
  });

  test("empty name blocks Create with a reason — no createImage call", async ({ page }) => {
    const ctx = await gotoDetail(page);
    await expect(heading(page)).toBeVisible();

    await clickMenuItem(page, "Create snapshot");
    await page.locator("#dlg-name").fill("");

    // A blank required name disables Create itself — there is no submit to
    // click, so this proves "cannot create a snapshot" by the button never
    // becoming clickable, not by a rejected submit.
    const create = dlgBtn(page, "Create");
    await expect(create).toBeDisabled();
    await expect(create).toHaveAttribute("title", "Image name is required");
    await expect(page.getByText("Image name is required")).toBeVisible();

    expect(actionKeys(ctx)).not.toContain("createImage");
  });
});

/* =================== 3. resize → VERIFY_RESIZE → confirm/revert =========== */

test.describe("Instance detail — resize + action-required (mock)", () => {
  test("resize → optimistic Resizing → settles Confirm resize → Confirm settles Running", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, { actionDelayMs: 700 });
    await expect(heading(page)).toBeVisible();

    await clickMenuItem(page, "Resize");
    await expect(page.getByRole("heading", { name: "Resize instance" })).toBeVisible();

    // The flavor picker is a ChoiceList (a disabled option stays listed with its
    // reason, never filtered out). The current flavor (m1.large) is excluded, so
    // the choices are m1.small (undersized disk → disabled) and m1.xlarge. Pick
    // m1.xlarge — the only valid target.
    const flavor = page.locator("#dlg-flavor");
    // No preselect: Resize is disabled until a target is chosen.
    await expect(dlgBtn(page, "Resize")).toBeDisabled();
    await flavor.click();
    await expect(page.getByRole("option", { name: /m1\.small/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await page.getByRole("option", { name: /m1\.xlarge/ }).click();
    await expect(flavor).toHaveValue(/m1\.xlarge/);

    // The instance lands in VERIFY_RESIZE after the resize POST settles.
    ctx.nova = makeNovaServer({ status: "VERIFY_RESIZE" });
    await expect(dlgBtn(page, "Resize")).toBeEnabled();
    await dlgBtn(page, "Resize").click();

    // Optimistic transitioning badge.
    await expect(page.getByText(/Resizing/).first()).toBeVisible();

    // Settles to the action-required bucket + the resize decision bar.
    await expect(page.getByText("Confirm resize").first()).toBeVisible({
      timeout: 8_000,
    });
    await expect(page.getByText(/Resize awaiting your decision/)).toBeVisible();

    expect(actionKeys(ctx)).toContain("resize");
    expect(actionBody<{ flavorRef: string }>(ctx, "resize")?.flavorRef).toBe(
      "flv-xlarge",
    );

    // Confirm the resize → back to a stable Running.
    ctx.nova = makeNovaServer({ status: "ACTIVE" });
    await page.getByRole("button", { name: "Confirm resize" }).click();
    await expect(page.getByText("Running", { exact: true })).toBeVisible({
      timeout: 8_000,
    });
    expect(actionKeys(ctx)).toContain("confirmResize");
  });

  test("Revert resize → settles Running and posts revertResize", async ({ page }) => {
    const ctx = await gotoDetail(page, {
      nova: makeNovaServer({ status: "VERIFY_RESIZE" }),
      actionDelayMs: 500,
    });
    await expect(heading(page)).toBeVisible();
    await expect(page.getByText("Confirm resize").first()).toBeVisible();
    await expect(page.getByText(/Resize awaiting your decision/)).toBeVisible();

    ctx.nova = makeNovaServer({ status: "ACTIVE" });
    await page.getByRole("button", { name: "Revert resize" }).click();
    await expect(page.getByText("Running", { exact: true })).toBeVisible({
      timeout: 8_000,
    });
    expect(actionKeys(ctx)).toContain("revertResize");
  });
});

/* =============================== 4. rescue =============================== */
// Covered in servers-detail-day2.spec.ts: Rescue is state-gated, and entering
// RESCUE shows the "Instance in rescue mode" bar + Unrescue exit.

/* ============================== 5. rebuild ============================== */

test.describe("Instance detail — rebuild (mock)", () => {
  // Rebuild carries a value the operator chose (the image), so it is a
  // destructive FormDialog with a ChoiceList field and the gate, not a confirm.
  // Every string here is generated: title "Rebuild Instance", submit "Rebuild",
  // gate = the instance's own name.
  test("destructive form: image ChoiceList + type-to-confirm → Nova rebuild(imageRef)", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, { actionDelayMs: 600 });
    await expect(heading(page)).toBeVisible();

    await clickMenuItem(page, "Rebuild…");
    await expect(page.getByRole("heading", { name: "Rebuild Instance" })).toBeVisible();

    // Image picker present (enabled once the images GET resolves). The Combobox
    // is a filterable text trigger over a listbox — the dialog focuses it on
    // open, which pops the list; the rows are portaled outside the dialog.
    const image = page.locator("#rebuild-image");
    await expect(image).toBeEnabled({ timeout: 6_000 });
    await image.click();
    await page.getByRole("option", { name: /Rocky Linux 9\.4/ }).click();
    await expect(image).toHaveValue("Rocky Linux 9.4");

    // Type-to-confirm gates the destructive submit.
    const confirm = dlgBtn(page, "Rebuild");
    await expect(confirm).toBeDisabled();
    await page.locator("#cf-form-gate").fill(DETAIL_SERVER_NAME);
    await expect(confirm).toBeEnabled();

    ctx.nova = makeNovaServer({ status: "ACTIVE" });
    await confirm.click();

    await expect(page.getByText(/Rebuilding/).first()).toBeVisible();
    await expect(page.getByText("Running", { exact: true })).toBeVisible({
      timeout: 8_000,
    });
    expect(actionKeys(ctx)).toContain("rebuild");
    expect(actionBody<{ imageRef: string }>(ctx, "rebuild")?.imageRef).toBe(
      "img-rocky-94",
    );
  });
});

/* ========================= 6. attach interface ========================= */

test.describe("Instance detail — attach interface (mock)", () => {
  test("Network mode attaches by net_id", async ({ page }) => {
    const ctx = await gotoDetail(page);
    await expect(heading(page)).toBeVisible();

    await clickMenuItem(page, "Attach interface");
    await expect(page.getByRole("heading", { name: "Attach interface" })).toBeVisible();

    // Default segment is Network; the network picker is present.
    await expect(page.getByRole("tab", { name: "Network" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.locator("#dlg-net").selectOption({ value: "net-eu-1" });
    // The optional Fixed IP must reach Nova as interfaceAttachment.fixed_ips.
    await page.locator("#dlg-fixedIp").fill("10.0.4.50");
    await dlgBtn(page, "Attach").click();

    await expect(page.getByText(/Attached Interface to Instance/)).toBeVisible();
    expect(ctx.calls.interfaceAttach.length).toBe(1);
    expect(ctx.calls.interfaceAttach[0]).toEqual({
      net_id: "net-eu-1",
      fixed_ips: [{ ip_address: "10.0.4.50" }],
    });
  });

  test("Existing-port mode attaches by port_id", async ({ page }) => {
    const ctx = await gotoDetail(page);
    await expect(heading(page)).toBeVisible();

    await clickMenuItem(page, "Attach interface");
    await page.getByRole("tab", { name: "Existing port" }).click();
    // The unbound-port picker lists device_id-free ports only.
    await page.locator("#dlg-port").selectOption({ value: "port-free-aaaa" });
    await dlgBtn(page, "Attach").click();

    expect(ctx.calls.interfaceAttach.length).toBe(1);
    expect(ctx.calls.interfaceAttach[0]).toEqual({ port_id: "port-free-aaaa" });
  });
});

/* =========================== 7. attach volume =========================== */

test.describe("Instance detail — attach volume (mock)", () => {
  test("available-volume picker → Nova os-volume_attachments (no device)", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page);
    await expect(heading(page)).toBeVisible();

    await clickMenuItem(page, "Attach volume");
    await expect(page.getByRole("heading", { name: "Attach volume" })).toBeVisible();

    const vol = page.locator("#dlg-vol");
    await expect(vol.locator("option")).toHaveCount(2);
    await vol.selectOption({ value: "vol-scratch" });

    // There is no Device field — the dialog does not collect a device.
    await expect(page.locator("#dlg-device")).toHaveCount(0);
    await expect(page.getByText(/auto-assign/i)).toHaveCount(0);

    await dlgBtn(page, "Attach").click();

    await expect(page.getByText(/Attached Volume to Instance/)).toBeVisible();
    expect(ctx.calls.volumeAttach).toContain("vol-scratch");
    // The attach body carries only the volume id — no device key (Nova auto-assigns).
    expect(ctx.calls.volumeAttachBodies[0]).toEqual({ volumeId: "vol-scratch" });
    expect(ctx.calls.volumeAttachBodies[0]).not.toHaveProperty("device");
  });
});

/* ======================== 8. assign floating IP ======================== */
// Covered in servers-detail-day2.spec.ts: the "Assign floating IP" dialog is
// associate-only, the picker lists only port_id==null FIPs and the submit passes
// only { fipId, port } (no allocate-new branch).

/* ====================== 9. manage security groups ======================= */

test.describe("Instance detail — manage security groups (mock)", () => {
  test("adding a group posts addSecurityGroup", async ({ page }) => {
    const ctx = await gotoDetail(page);
    await expect(heading(page)).toBeVisible();

    await clickMenuItem(page, "Manage security groups");
    // The title is generated from the verb the toast already uses.
    await expect(
      page.getByRole("heading", { name: "Update security groups" }),
    ).toBeVisible();

    // Wait for the group list, then move db-access into the attached column.
    const dlg = dialog(page);
    await expect(dlg.getByRole("button", { name: /db-access/ })).toBeVisible();
    await dlg.getByRole("button", { name: /db-access/ }).click();
    await dlgBtn(page, "Save").click();

    await expect(page.getByText(/Updated Security Groups on Instance/i)).toBeVisible();
    expect(actionKeys(ctx)).toContain("addSecurityGroup");
    expect(actionBody<{ name: string }>(ctx, "addSecurityGroup")?.name).toBe(
      "db-access",
    );
    expect(actionKeys(ctx)).not.toContain("removeSecurityGroup");
  });

  test("removing a group posts removeSecurityGroup", async ({ page }) => {
    const ctx = await gotoDetail(page);
    await expect(heading(page)).toBeVisible();

    await clickMenuItem(page, "Manage security groups");
    const dlg = dialog(page);
    // web-tier starts attached; click it to move it to Available.
    await expect(dlg.getByRole("button", { name: /web-tier/ })).toBeVisible();
    await dlg.getByRole("button", { name: /web-tier/ }).click();
    await dlgBtn(page, "Save").click();

    expect(actionKeys(ctx)).toContain("removeSecurityGroup");
    expect(actionBody<{ name: string }>(ctx, "removeSecurityGroup")?.name).toBe(
      "web-tier",
    );
  });

  test("no-op apply short-circuits with no Nova call", async ({ page }) => {
    const ctx = await gotoDetail(page);
    await expect(heading(page)).toBeVisible();

    await clickMenuItem(page, "Manage security groups");
    await expect(dialog(page).getByRole("button", { name: /web-tier/ })).toBeVisible();
    await dlgBtn(page, "Save").click();

    await expect(page.getByText("No changes")).toBeVisible();
    expect(actionKeys(ctx)).not.toContain("addSecurityGroup");
    expect(actionKeys(ctx)).not.toContain("removeSecurityGroup");
  });

  /**
   * A security group's name is operator-chosen and routinely long — Magnum
   * names its cluster groups after the cluster UUID. The transfer card must
   * wrap such a name inside its column rather than run past the card and spill
   * out of the dialog.
   *
   * jsdom cannot see this (no layout), so the assertion is a real measurement:
   * the label's own text must not be wider than the box it sits in.
   */
  test("a long group name wraps inside its card instead of running past it", async ({
    page,
  }) => {
    const LONG = "k8s-clusterapi-cluster-magnum-0123456789abcdef0123456789abcdef-stem-lx3ikfg3j6ei";
    await gotoDetail(page, {
      securityGroups: [
        ...detailSecurityGroups,
        { id: "sg-long", name: LONG, description: "cluster group", security_group_rules: [] },
      ],
    });
    await expect(heading(page)).toBeVisible();

    await clickMenuItem(page, "Manage security groups");
    const dlg = dialog(page);
    const card = dlg.getByRole("button", { name: new RegExp(LONG.slice(0, 24)) }).first();
    await expect(card).toBeVisible();

    const fit = await card.evaluate((btn) => {
      const label = [...btn.querySelectorAll("span")].find(
        (s) => (s.textContent ?? "").trim().startsWith("k8s-clusterapi"),
      );
      const dialogNode = btn.closest('[role="dialog"]');
      if (!label || !dialogNode) throw new Error("label or dialog not found");
      const range = document.createRange();
      range.selectNodeContents(label);
      const text = range.getBoundingClientRect();
      const box = label.getBoundingClientRect();
      const dialogEl = dialogNode.getBoundingClientRect();
      return {
        textWidth: Math.round(text.width),
        labelWidth: Math.round(box.width),
        // One client rect per line box — `lineHeight` computes to "normal"
        // here, so dividing by it yields NaN rather than a line count.
        lines: range.getClientRects().length,
        cardRight: Math.round(btn.getBoundingClientRect().right),
        dialogRight: Math.round(dialogEl.right),
      };
    });

    // Wrapped, not overflowing: the painted text stays within its label box...
    expect(fit.textWidth).toBeLessThanOrEqual(fit.labelWidth + 1);
    // ...it actually took more than one line to do so...
    expect(fit.lines).toBeGreaterThan(1);
    // ...and the card itself never escapes the dialog.
    expect(fit.cardRight).toBeLessThanOrEqual(fit.dialogRight);
  });
});

/* ============================== 10. edit tags ============================ */
// Covered in servers-detail-day2.spec.ts: Edit tags is a chips field — type +
// Enter/＋ to add (duplicates ignored), × to remove.

/* ============================= 11. locked gating ========================= */

test.describe("Instance detail — locked gating (mock)", () => {
  test("locked freezes mutating actions except Unlock / Manage SG / Edit tags", async ({
    page,
  }) => {
    await gotoDetail(page, { nova: makeNovaServer({ locked: true }) });
    await expect(heading(page)).toBeVisible();
    await expect(page.getByText("Locked", { exact: true })).toBeVisible();

    const LOCK_REASON = "Unlock the instance before continuing";

    // Visible primary cluster (Console + Soft reboot, running): disabled with
    // the unlock-first reason, carried in an accessible tooltip rather than a
    // native title.
    for (const name of ["Soft reboot", "Console"]) {
      const b = primaryBtn(page, name);
      await expect(b).toHaveAttribute("aria-disabled", "true");
      await expect(b).not.toHaveAttribute("title");
      await hoverLikeAPointer(page, b);
      await expect(page.getByRole("tooltip")).toHaveText(LOCK_REASON);
    }

    // Stop / Create snapshot / Resize / Delete live in "More" — disabled, with
    // the same lock reason exposed through the row's own tooltip (no native
    // title). The row is the tooltip trigger and the single focus target.
    await openMore(page);
    for (const name of ["Stop", "Create snapshot", "Resize", "Delete"]) {
      const item = page.getByRole("menuitem", { name, exact: true });
      await expect(item).toHaveAttribute("aria-disabled", "true");
      await hoverLikeAPointer(page, item);
      await expect(page.getByRole("tooltip")).toHaveText(LOCK_REASON);
    }

    // More menu: Unlock + the two always-allowed items stay enabled; the rest freeze.
    const live = ["Unlock", "Manage security groups", "Edit tags"];
    for (const name of live) {
      await expect(
        page.getByRole("menuitem", { name, exact: true }),
      ).not.toHaveAttribute("aria-disabled", "true");
    }
    for (const name of [
      "Rescue",
      "Rebuild…",
      "Attach interface",
      "Attach volume",
      "Assign floating IP",
    ]) {
      await expect(
        page.getByRole("menuitem", { name, exact: true }),
      ).toHaveAttribute("aria-disabled", "true");
    }
  });

  test("a still-allowed action on a locked instance works (Edit tags)", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, { nova: makeNovaServer({ locked: true }) });
    await expect(heading(page)).toBeVisible();

    await clickMenuItem(page, "Edit tags");
    // Chips field: seed the draft and add via Enter, then save.
    const draft = dialog(page).getByPlaceholder("Add a tag…");
    await draft.fill("locked-ok");
    await draft.press("Enter");
    await dlgBtn(page, "Save").click();
    await expect(page.getByText(/Edited Tags on Instance/i)).toBeVisible();
    // The instance's seed tags (web, prod) plus the added chip are submitted.
    expect(ctx.calls.tags).toEqual([["web", "prod", "locked-ok"]]);
  });
});

/* =================== 12. overview edit ================================== */
// Covered in servers-detail-day2.spec.ts: the Overview Description edit opens its
// dialog and PUTs /servers/{id}; Metadata is its own section.

/* ====================== 13. dialog picker inline states =================== */

test.describe("Instance detail — dialog picker states (mock)", () => {
  test("flavor picker LOADING blocks submit, then resolves", async ({ page }) => {
    await gotoDetail(page, { pickerDelayMs: 1_200 });
    await expect(heading(page)).toBeVisible();

    await clickMenuItem(page, "Resize");
    // While the flavor GET is in flight: the field swaps its control for the
    // shared `PickerState` instead of a disabled control + submit blocked.
    await expect(dialog(page).getByText("Loading options…")).toBeVisible();
    await expect(dlgBtn(page, "Resize")).toBeDisabled();

    // Then it resolves: the ChoiceList becomes interactive — m1.small
    // (undersized disk) stays listed but disabled, m1.xlarge is pickable
    // (current m1.large excluded). No preselect, so the submit stays blocked
    // until a target is picked — then it unlocks.
    const flavor = page.locator("#dlg-flavor");
    await expect(flavor).toBeVisible({ timeout: 6_000 });
    await expect(dlgBtn(page, "Resize")).toBeDisabled();
    await flavor.click();
    await expect(page.getByRole("option", { name: /m1\.small/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await page.getByRole("option", { name: /m1\.xlarge/ }).click();
    await expect(dlgBtn(page, "Resize")).toBeEnabled();
  });

  test("flavor picker ERROR blocks submit with an inline message", async ({ page }) => {
    await gotoDetail(page, { failPickers: true });
    await expect(heading(page)).toBeVisible();

    await clickMenuItem(page, "Resize");
    await expect(dialog(page).getByText(/Couldn.t load options\./)).toBeVisible({
      timeout: 6_000,
    });
    await expect(dlgBtn(page, "Resize")).toBeDisabled();
  });

  test("attach-volume EMPTY picker blocks submit", async ({ page }) => {
    await gotoDetail(page, { availableVolumes: [] });
    await expect(heading(page)).toBeVisible();

    await clickMenuItem(page, "Attach volume");
    await expect(dialog(page).getByText("Nothing available to select.")).toBeVisible({
      timeout: 6_000,
    });
    await expect(dlgBtn(page, "Attach")).toBeDisabled();
  });
});
