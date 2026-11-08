/**
 * Ports (Neutron) CREATE E2E flows (Playwright) — create is a DIALOG (`CreatePortDialog`, a modal
 * of about 640px) opened over the Ports list, not a full-page route. Mirrors CreateNetworkDialog's
 * launch model.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * E2E FLOW MODEL — grounded in `src/lib/openstack/neutron.ts` and the implementation
 * (CreatePortDialog.tsx, port-create-validate.ts, use-create-port.ts).
 *
 * Ground truth used for every assertion:
 *   - The dialog opens from the Ports list "Create Port" button (header +
 *     empty-state CTA); Esc / backdrop / Cancel close it back to the list with
 *     no navigation. A SUCCESSFUL create closes the dialog and refetches the
 *     list; a create FAULT keeps the dialog open to fix + retry.
 *   - Network is the ONLY required field and starts UNSELECTED (a
 *     "Select a network…" placeholder), so the CTA is DISABLED on mount with
 *     the reason "Choose a network" (in the footer + the button title). There
 *     is no auto-select and no click-to-reveal — the gate is live immediately.
 *   - `buildPortCreateBody` (use-create-port.ts) sends ONLY non-default values —
 *     a submit with just a network POSTs `{ network_id }` alone.
 *   - `validatePortCreate` (port-create-validate.ts): a malformed specific IP is
 *     the only client-side blocker besides a missing network.
 *   - Precondition-missing (zero networks): the FormDialog `PickerState` renders
 *     "Nothing available to select." and the network stays "" → the CTA stays
 *     disabled with the "Choose a network" reason.
 *   - Dialog chrome + copy come from `patterns/FormDialog` (schema API): the
 *     title is the generated "Create Port" and the submit is the generated
 *     "Create" — NOT the list trigger's "Create Port".
 *
 * Transport mocked: see fixtures/mock-ports.ts → installPortsMock
 *   GET  /v2.0/networks · GET /v2.0/subnets · GET /v2.0/security-groups (pickers)
 *   GET  /v2.0/ports (list) · POST /v2.0/ports → 201 { port } |
 *   403 IpAddressGenerationFailure (fail.createPost)
 * ─────────────────────────────────────────────────────────────────────────────
 */
import { test, expect, type Page, type Locator } from "@playwright/test";

import { installPortsMock, makePorts, type PortsMockCtx, type PortsMockInit } from "./fixtures/mock-ports";

test.use({ viewport: { width: 1440, height: 1500 } });

/* --------------------------------- helpers -------------------------------- */

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

function dialog(page: Page): Locator {
  return page.getByRole("dialog");
}

/** The dialog's primary CTA. FormDialog generates the submit label from the
 *  verb, so it is the bare "Create" — `exact` keeps it off the list header's
 *  own "Create Port" trigger behind the modal (name matching is a
 *  case-insensitive SUBSTRING by default). */
function cta(page: Page): Locator {
  return dialog(page).getByRole("button", { name: "Create", exact: true });
}

/** Open the create dialog from the list header button. */
async function openCreate(page: Page, init: PortsMockInit = {}): Promise<PortsMockCtx> {
  const ctx = await installPortsMock(page, { ports: makePorts(), ...init });
  await page.goto("/ports");
  await page.getByRole("button", { name: "Create Port" }).click();
  await expect(dialog(page)).toBeVisible();
  return ctx;
}

async function pickNetwork(page: Page, label: string) {
  await page.getByLabel("Network").selectOption({ label });
}

/** Open the FormDialog `collapsible` group. Its trigger's accessible name is the
 *  group title verbatim, which CreatePortDialog passes as "ADVANCED" (the
 *  disclosure is uppercased by CSS either way) — matched case-insensitively so
 *  the casing of that one literal is not what this suite pins. */
async function expandAdvanced(page: Page) {
  await dialog(page).getByRole("button", { name: /advanced/i }).click();
}

function toast(page: Page, type: "loading" | "success" | "error") {
  return page.locator(`[data-sonner-toast][data-type="${type}"]`);
}
function toastTitle(page: Page, type: "loading" | "success" | "error") {
  return toast(page, type).locator("[data-title]");
}

/* ========================================================================== *
 * A. ENTRY + LAYOUT
 * ========================================================================== */

test.describe("Ports create — entry + layout (mock)", () => {
  test("Create Port from the list opens the dialog (no navigation); no console errors", async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    await openCreate(page);

    await expect(dialog(page).getByRole("heading", { name: "Create port" })).toBeVisible();
    await expect(page).toHaveURL(/\/ports$/);
    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  test("core fields render; Advanced is collapsed by default", async ({ page }) => {
    await openCreate(page);

    await expect(page.getByLabel("Network")).toBeVisible();
    // By ROLE, not a bare `getByLabel("Name")`. The create dialog opens over the
    // ports list, whose unnamed rows carry aria-labels like
    // "d3e4f5a6 — unnamed port, full ID …" — and `getByLabel` matches a
    // substring, so "unNAMEd" collided with the field five ways.
    await expect(dialog(page).getByRole("textbox", { name: "Name" })).toBeVisible();
    // Advanced body is unmounted until expanded — the Admin state switch is absent.
    await expect(page.getByRole("switch", { name: "Admin state" })).toHaveCount(0);

    await expandAdvanced(page);
    await expect(page.getByRole("switch", { name: "Admin state" })).toBeVisible();
    await expect(page.getByRole("switch", { name: "Port security" })).toBeVisible();
    await expect(page.getByLabel("vNIC type")).toBeVisible();
  });

  test("Cancel closes the dialog without creating", async ({ page }) => {
    const ctx = await openCreate(page);
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await expect(dialog(page)).toBeHidden();
    await expect(page).toHaveURL(/\/ports$/);
    expect(ctx.calls.createPost).toHaveLength(0);
  });
});

/* ========================================================================== *
 * B. PRECONDITION — no networks
 * ========================================================================== */

test.describe("Ports create — precondition: no networks (mock)", () => {
  test("empty network picker shows the honest empty state; the CTA stays disabled with 'Choose a network'", async ({
    page,
  }) => {
    const ctx = await openCreate(page, { networks: [] });

    await expect(page.getByText("Nothing available to select.")).toBeVisible();
    await expect(cta(page)).toBeDisabled();
    // The blocking reason is the disabled CTA's hover title, not printed copy:
    // a pristine dialog carries no footer note (the note says what the hover
    // reason cannot, never the same sentence twice).
    await expect(cta(page)).toHaveAttribute("title", "Choose a network to create a port");
    expect(ctx.calls.createPost).toHaveLength(0);
  });
});

/* ========================================================================== *
 * C. HAPPY PATH — minimal submit (network only)
 * ========================================================================== */

test.describe("Ports create — happy path minimal (mock)", () => {
  test("pick a network → CTA enables → POST carries ONLY network_id → dialog closes → success toast", async ({
    page,
  }) => {
    const ctx = await openCreate(page);

    // Starts disabled (network unselected); enables once a network is chosen.
    await expect(cta(page)).toBeDisabled();
    await pickNetwork(page, "prod-vpc");
    await expect(cta(page)).toBeEnabled();

    await cta(page).click();

    await expect(dialog(page)).toBeHidden();
    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Created Port");

    expect(ctx.calls.createPost).toHaveLength(1);
    const body = ctx.calls.createPost[0];
    expect(Object.keys(body)).toEqual(["network_id"]);
    expect(body.network_id).toBeTruthy();
  });
});

/* ========================================================================== *
 * D. RECOMMENDED FIELDS — name, subnet + specific IP, security group, description
 * ========================================================================== */

test.describe("Ports create — recommended fields (mock)", () => {
  test("filled Name/subnet/IP/SG/description → POST body carries every field", async ({
    page,
  }) => {
    const ctx = await openCreate(page);

    await pickNetwork(page, "prod-vpc");
    // By ROLE — see the layout test above: `getByLabel("Name")` also matches the
    // list's "unnamed port" row labels behind the dialog.
    await dialog(page).getByRole("textbox", { name: "Name" }).fill("scratch-reserved-ip");
    await page.getByLabel("Subnet").selectOption("sub-1");
    await page.getByLabel("IP address").fill("10.0.0.77");
    await dialog(page).getByRole("button", { name: /^default/i }).click(); // attach the "default" SG
    await page.getByLabel("Description").fill("Held for a future NIC.");

    await cta(page).click();
    await expect(dialog(page)).toBeHidden();
    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });

    expect(ctx.calls.createPost).toHaveLength(1);
    const body = ctx.calls.createPost[0] as {
      name?: string;
      description?: string;
      fixed_ips?: Array<{ subnet_id?: string; ip_address?: string }>;
      security_groups?: string[];
    };
    expect(body.name).toBe("scratch-reserved-ip");
    expect(body.description).toBe("Held for a future NIC.");
    expect(body.fixed_ips).toEqual([{ subnet_id: "sub-1", ip_address: "10.0.0.77" }]);
    expect(body.security_groups).toEqual(["sg-default"]);
  });

  test("a subnet with no specific IP submits fixed_ips with the subnet only (Neutron auto-assigns)", async ({
    page,
  }) => {
    const ctx = await openCreate(page);
    await pickNetwork(page, "prod-vpc");
    await page.getByLabel("Subnet").selectOption("sub-1");
    await cta(page).click();
    await expect(dialog(page)).toBeHidden();

    const body = ctx.calls.createPost[0] as { fixed_ips?: Array<{ subnet_id?: string; ip_address?: string }> };
    expect(body.fixed_ips).toEqual([{ subnet_id: "sub-1" }]);
  });
});

/* ========================================================================== *
 * E. VALIDATION — malformed specific IP blocks submit
 * ========================================================================== */

test.describe("Ports create — validation (mock)", () => {
  test("a malformed specific IP disables the CTA with the reason; no POST fires", async ({
    page,
  }) => {
    const ctx = await openCreate(page);
    await pickNetwork(page, "prod-vpc");
    await page.getByLabel("IP address").fill("not-an-ip");

    await expect(cta(page)).toBeDisabled();
    await expect(cta(page)).toHaveAttribute("title", /Enter a valid IP address/);
    // The reason is also stated under the field: the `title` attribute alone is
    // not on screen and is not announced, which would leave a dead button
    // beside a red field with no message in the dialog.
    // Scoped to the FIELD's own error node: the footer live region states
    // the same reason beside the held CTA, so the dialog carries it twice.
    await expect(dialog(page).locator("#port-ip-error")).toHaveText(/Enter a valid IP address/);
    expect(ctx.calls.createPost).toHaveLength(0);
  });

  test("fixing the IP clears the reason and re-enables the CTA", async ({ page }) => {
    await openCreate(page);
    await pickNetwork(page, "prod-vpc");
    await page.getByLabel("IP address").fill("not-an-ip");
    await expect(cta(page)).toBeDisabled();

    await page.getByLabel("IP address").fill("10.0.0.55");
    await expect(cta(page)).toBeEnabled({ timeout: 5000 });
  });
});

/* ========================================================================== *
 * F. ADVANCED — admin state / port security / vNIC type (defaulted knobs)
 * ========================================================================== */

test.describe("Ports create — advanced defaults (mock)", () => {
  test("turning Admin state + Port security OFF and picking a non-default vNIC type sends all three", async ({
    page,
  }) => {
    const ctx = await openCreate(page);
    await pickNetwork(page, "prod-vpc");
    await expandAdvanced(page);

    await page.getByRole("switch", { name: "Admin state" }).click();
    await page.getByRole("switch", { name: "Port security" }).click();
    await page.getByLabel("vNIC type").selectOption("direct");

    await cta(page).click();
    await expect(dialog(page)).toBeHidden();

    const body = ctx.calls.createPost[0] as {
      admin_state_up?: boolean;
      port_security_enabled?: boolean;
      "binding:vnic_type"?: string;
    };
    expect(body.admin_state_up).toBe(false);
    expect(body.port_security_enabled).toBe(false);
    expect(body["binding:vnic_type"]).toBe("direct");
  });

  test("the defaults (normal vNIC / admin up / port security on) are never sent", async ({
    page,
  }) => {
    const ctx = await openCreate(page);
    await pickNetwork(page, "prod-vpc");
    await cta(page).click();
    await expect(dialog(page)).toBeHidden();
    const body = ctx.calls.createPost[0] as Record<string, unknown>;
    expect(body["binding:vnic_type"]).toBeUndefined();
    expect(body.admin_state_up).toBeUndefined();
    expect(body.port_security_enabled).toBeUndefined();
  });
});

/* ========================================================================== *
 * G. CREATE FAILURE — Neutron rejects a shared-network specific IP verbatim
 * ========================================================================== */

test.describe("Ports create — submit failure (mock)", () => {
  test("a 403 on POST /ports surfaces Neutron's message verbatim; the dialog stays open", async ({
    page,
  }) => {
    const ctx = await openCreate(page, { fail: { createPost: true } });
    await pickNetwork(page, "prod-vpc");
    await page.getByLabel("IP address").fill("10.0.0.60");

    await cta(page).click();

    await expect(toast(page, "error")).toBeVisible({ timeout: 10_000 });
    await expect(toast(page, "error").locator("[data-description]")).toContainText(
      "Fixed IP allocation on a shared network requires network-owner privileges.",
    );
    // The operator stays in the open dialog to fix and retry.
    await expect(dialog(page)).toBeVisible();
    await expect(page.getByLabel("IP address")).toHaveValue("10.0.0.60");
    expect(ctx.calls.createPost).toHaveLength(1);
  });
});
