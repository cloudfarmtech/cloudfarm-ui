/**
 * Secret Containers CREATE E2E (Playwright) for `/secret-containers`.
 *
 * The create journey, split out from `secret-containers.spec.ts` the way
 * `key-manager-create.spec.ts` is split from `key-manager.spec.ts`.
 *
 * THE CAPTURED REQUEST BODY IS THE POINT, and for a reason no other create in
 * the console has: a container's `secret_ref` must be echoed back EXACTLY as
 * the secrets read returned it. Barbican checks every ref against its OWN
 * configured base URL, which is not the proxied path this app talks to, so a
 * ref rebuilt from an id is rejected — with `Provided field value is not
 * supported`, a message that explains nothing. A dialog that rebuilt it would
 * satisfy every assertion about the visible form and still be rejected by
 * Barbican. The fixture's `REF_HOST` is deliberately not the app's origin for that
 * reason.
 *
 * Coverage:
 *   1. Entry — both CTAs (header and empty state) open the same dialog.
 *   2. The body — the verbatim ref, the type, reference names per type,
 *      a blank name omitted rather than blanked.
 *   3. The type fork — Generic's repeatable rows against Certificate's and
 *      RSA's fixed slots, and that switching type clears what was filled.
 *   4. Guards — the minimum one reference (the rule Barbican does NOT have),
 *      the duplicate name, the row cap that must never trap the operator.
 *   5. Failure — a stale reference lands on its own row with the dialog still
 *      open and every other reference intact.
 *   6. The no-secrets state, and accessibility on it.
 */
import { test, expect, type Locator, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import {
  installSecretContainersMock,
  defaultPickableSecrets,
  PICK,
  type ContainersMockCtx,
  type ContainersMockInit,
} from "./fixtures/mock-secret-containers";

const LIST = "/secret-containers";

test.use({ viewport: { width: 1440, height: 1400 } });

/* --------------------------------- helpers -------------------------------- */

async function gotoList(page: Page, init: ContainersMockInit = {}): Promise<ContainersMockCtx> {
  const ctx = await installSecretContainersMock(page, init);
  await page.goto(LIST);
  return ctx;
}

function dialog(page: Page) {
  // Sentence case, generated from the verb and the resource type.
  return page.getByRole("dialog", { name: "Create secret container" });
}

async function openCreate(page: Page) {
  await page.getByRole("button", { name: "Create Secret Container" }).click();
  const dlg = dialog(page);
  await expect(dlg).toBeVisible();
  return dlg;
}

function toast(page: Page, type: "loading" | "success" | "error") {
  return page.locator(`[data-sonner-toast][data-type="${type}"]`);
}

/**
 * A typed slot's picker.
 *
 * `SecretRefPicker` draws no label of its own — the caller supplies the real
 * `<label htmlFor>` — and the id lands on the trigger, so the trigger's
 * ACCESSIBLE NAME is the slot's label ("Public key") while "Select a secret…"
 * is only its visible text. Asserting through the accessible name is therefore
 * also what proves the label is wired to a control that exists.
 */
function pickerIn(dlg: Locator, label: string) {
  return dlg.getByRole("button", { name: label, exact: true });
}

/** Open a picker and choose the option whose row carries `name`. */
async function pick(page: Page, trigger: Locator, name: string) {
  await trigger.click();
  await page.getByRole("option", { name: new RegExp(name) }).click();
}

/** The type fork renders as a tablist, not a button group. */
function typeTab(dlg: Locator, name: string) {
  return dlg.getByRole("tab", { name, exact: true });
}

/* ---------------------------------- entry --------------------------------- */

test.describe("entry", () => {
  test("the header CTA and the empty-state CTA open the same dialog", async ({ page }) => {
    await gotoList(page);
    const fromHeader = await openCreate(page);
    await expect(fromHeader).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeHidden();

    // Same label at both mount points, read from one config field.
    await gotoList(page, { containers: [] });
    await page
      .getByRole("button", { name: "Create Secret Container" })
      .last()
      .click();
    await expect(dialog(page)).toBeVisible();
  });

  test("the dialog opens on Generic, with one empty reference row", async ({ page }) => {
    await gotoList(page);
    const dlg = await openCreate(page);
    // No unchosen state: Generic is the one type that constrains nothing.
    await expect(typeTab(dlg, "Generic")).toHaveAttribute("aria-selected", "true");
    await expect(dlg.getByRole("textbox", { name: "Reference name" })).toHaveCount(1);
  });
});

/* -------------------------------- the body -------------------------------- */

test.describe("the request body", () => {
  test("echoes the secret_ref VERBATIM, never one rebuilt from an id", async ({ page }) => {
    const ctx = await gotoList(page);
    const dlg = await openCreate(page);

    await dlg.getByRole("textbox", { name: "Name", exact: true }).fill("app-prod-credentials");
    await pick(page, dlg.getByRole("button", { name: /Select a secret/ }), PICK.passphrase);
    await dlg.getByRole("button", { name: "Create" }).click();

    await expect(toast(page, "success")).toBeVisible();
    expect(ctx.calls.created).toHaveLength(1);

    const expected = defaultPickableSecrets().find((s) => s.name === PICK.passphrase)!.secret_ref;
    expect(ctx.calls.created[0]).toMatchObject({
      name: "app-prod-credentials",
      type: "generic",
      secret_refs: [{ secret_ref: expected }],
    });
    // The host is Barbican's own, not this app's origin — proof the value came
    // from the read rather than from string-building.
    expect(expected).not.toContain(new URL(page.url()).host);
  });

  test("names a typed container's references by their wire names", async ({ page }) => {
    const ctx = await gotoList(page);
    const dlg = await openCreate(page);

    await dlg.getByRole("textbox", { name: "Name", exact: true }).fill("edge-signing-keypair");
    await typeTab(dlg, "RSA").click();
    await pick(page, pickerIn(dlg, "Public key"), PICK.rsaPublic);
    await pick(page, pickerIn(dlg, "Private key"), PICK.rsaPrivate);
    await dlg.getByRole("button", { name: "Create" }).click();

    await expect(toast(page, "success")).toBeVisible();
    expect(ctx.calls.created[0].type).toBe("rsa");
    expect(ctx.calls.created[0].secret_refs).toMatchObject([
      { name: "public_key" },
      { name: "private_key" },
    ]);
  });

  test("sends a lone unnamed generic reference as a null name", async ({ page }) => {
    // One reference cannot collide with anything, so no name is required —
    // and `null` is not `""`, which Barbican would store verbatim.
    const ctx = await gotoList(page);
    const dlg = await openCreate(page);
    await dlg.getByRole("textbox", { name: "Name", exact: true }).fill("solo");
    await pick(page, dlg.getByRole("button", { name: /Select a secret/ }), PICK.passphrase);
    await dlg.getByRole("button", { name: "Create" }).click();

    await expect(toast(page, "success")).toBeVisible();
    expect(ctx.calls.created[0].secret_refs).toMatchObject([{ name: null }]);
  });

  test("keeps a nameless secret pickable", async ({ page }) => {
    const ctx = await gotoList(page);
    const dlg = await openCreate(page);
    await dlg.getByRole("textbox", { name: "Name", exact: true }).fill("holds-the-nameless-one");
    await pick(page, dlg.getByRole("button", { name: /Select a secret/ }), "Unnamed secret");
    await dlg.getByRole("button", { name: "Create" }).click();

    await expect(toast(page, "success")).toBeVisible();
    expect(String((ctx.calls.created[0].secret_refs as { secret_ref: string }[])[0].secret_ref))
      .toContain(PICK.namelessId);
  });
});

/* ------------------------------- the type fork ----------------------------- */

test.describe("the type fork", () => {
  test("Certificate and RSA show fixed slots, Generic shows named rows", async ({ page }) => {
    await gotoList(page);
    const dlg = await openCreate(page);

    // Generic: an operator names each reference.
    await expect(dlg.getByRole("textbox", { name: "Reference name" })).toBeVisible();

    await typeTab(dlg, "Certificate").click();
    await expect(dlg.getByRole("textbox", { name: "Reference name" })).toHaveCount(0);
    for (const slot of ["Certificate", "Private key", "Private key passphrase", "Intermediates"]) {
      await expect(pickerIn(dlg, slot)).toBeVisible();
    }

    await typeTab(dlg, "RSA").click();
    await expect(pickerIn(dlg, "Public key")).toBeVisible();
    await expect(pickerIn(dlg, "Intermediates")).toHaveCount(0);
  });

  test("switching type clears what was filled", async ({ page }) => {
    // Honest rather than lossy: none of the new slots existed yet, and a
    // Generic reference name is not a legal name in a typed container.
    await gotoList(page);
    const dlg = await openCreate(page);
    await dlg.getByRole("textbox", { name: "Name", exact: true }).fill("keeps-its-name");
    await dlg.getByRole("textbox", { name: "Reference name" }).fill("passphrase");
    await pick(page, dlg.getByRole("button", { name: /Select a secret/ }), PICK.passphrase);

    await typeTab(dlg, "RSA").click();
    await typeTab(dlg, "Generic").click();

    await expect(dlg.getByRole("textbox", { name: "Reference name" })).toHaveValue("");
    // The container's own name survives the fork — only the references reset.
    await expect(dlg.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("keeps-its-name");
  });
});

/* -------------------------------- geometry -------------------------------- */

test.describe("geometry", () => {
  test("the picker trigger is exactly as tall as the input beside it", async ({ page }) => {
    // It wears `.cf-field`, the shared field recipe, rather than a Button's own
    // size scale — so this holds by construction, not by a matched literal.
    await gotoList(page);
    const dlg = await openCreate(page);

    const input = await dlg.getByRole("textbox", { name: "Reference name" }).boundingBox();
    const trigger = await dlg.getByRole("button", { name: /Select a secret/ }).boundingBox();
    expect(input).not.toBeNull();
    expect(trigger).not.toBeNull();
    expect(Math.abs(trigger!.height - input!.height)).toBeLessThanOrEqual(1);
  });

  test("a row stays anchored to its top edge once a secret is chosen", async ({ page }) => {
    // Choosing turns a one-line trigger into a taller card; `align="start"`
    // keeps the reference-name input on the row's top edge instead of floating
    // it into the middle of the card.
    await gotoList(page);
    const dlg = await openCreate(page);
    await pick(page, dlg.getByRole("button", { name: /Select a secret/ }), PICK.passphrase);

    // The row's own grid cells, so this measures the boxes that are aligned
    // rather than a text node inside one of them.
    const cells = await dlg
      .getByRole("textbox", { name: "Reference name" })
      .evaluate((input) => {
        const row = input.closest<HTMLElement>('[style*="grid-template-columns"]')!;
        return [...row.children].map((c) => {
          const r = c.getBoundingClientRect();
          return { top: Math.round(r.top), height: Math.round(r.height) };
        });
      });

    const [nameCell, secretCell] = cells;
    // The card really is the taller cell — otherwise the alignment below would
    // pass for the wrong reason.
    expect(secretCell.height).toBeGreaterThan(nameCell.height);
    expect(Math.abs(secretCell.top - nameCell.top)).toBeLessThanOrEqual(1);
  });
});

/* --------------------------------- guards --------------------------------- */

test.describe("guards", () => {
  test("asks for the name under the Name field, not on the submit", async ({ page }) => {
    // A reason that names one control belongs where the operator is looking.
    await gotoList(page);
    const dlg = await openCreate(page);
    const name = dlg.getByRole("textbox", { name: "Name", exact: true });

    const hint = dlg.getByText("Enter a name for the secret container");
    await expect(hint).toBeVisible();
    // Under the field, and wired to it — the focused control itself names the
    // hint, so a screen reader announces it.
    const describedBy = (await name.getAttribute("aria-describedby")) ?? "";
    expect(describedBy.split(/\s+/)).toContain(await hint.getAttribute("id"));
    await expect(name).toHaveAccessibleDescription(/Enter a name for the secret container/);

    // Said once: the submit is held without repeating the sentence.
    await expect(dlg.getByRole("button", { name: "Create" })).toBeDisabled();
    await expect(hint).toHaveCount(1);

    // And it goes away once satisfied.
    await name.fill("app-prod-credentials");
    await expect(hint).toHaveCount(0);
  });

  test("holds submit until at least one secret is chosen", async ({ page }) => {
    // The rule Barbican does NOT have: it skips every per-type check on an
    // empty `secret_refs` and would create a container nothing can use.
    await gotoList(page);
    const dlg = await openCreate(page);
    await dlg.getByRole("textbox", { name: "Name", exact: true }).fill("empty-so-far");

    const create = dlg.getByRole("button", { name: "Create" });
    await expect(create).toBeDisabled();
    await expect(dlg.getByText("Choose at least one secret")).toBeVisible();
  });

  test("holds a Certificate container until its certificate is chosen", async ({ page }) => {
    await gotoList(page);
    const dlg = await openCreate(page);
    await dlg.getByRole("textbox", { name: "Name", exact: true }).fill("shop-tls");
    await typeTab(dlg, "Certificate").click();
    await pick(page, pickerIn(dlg, "Intermediates"), PICK.cert);

    // An optional slot filled is not a container: the required one still holds.
    await expect(dlg.getByRole("button", { name: "Create" })).toBeDisabled();
    await expect(dlg.getByText("Choose the certificate")).toBeVisible();
  });

  test("flags the second row that reuses a reference name", async ({ page }) => {
    await gotoList(page);
    const dlg = await openCreate(page);
    await dlg.getByRole("textbox", { name: "Name", exact: true }).fill("dupes");

    await dlg.getByRole("textbox", { name: "Reference name" }).first().fill("passphrase");
    await pick(page, dlg.getByRole("button", { name: /Select a secret/ }).first(), PICK.passphrase);

    await dlg.getByRole("button", { name: "Add another secret" }).click();
    await dlg.getByRole("textbox", { name: "Reference name" }).last().fill("passphrase");
    await pick(page, dlg.getByRole("button", { name: /Select a secret/ }).last(), PICK.rsaPrivate);

    await expect(dlg.getByText("Another row already uses this name.")).toBeVisible();
    await expect(dlg.getByRole("button", { name: "Create" })).toBeDisabled();
  });

  test("the row cap holds ADD without trapping the operator", async ({ page }) => {
    // A capped list that cannot be shrunk would leave closing the dialog as
    // the only way out.
    await gotoList(page);
    const dlg = await openCreate(page);
    const add = dlg.getByRole("button", { name: "Add another secret" });
    for (let i = 0; i < 9; i++) await add.click();

    await expect(dlg.getByRole("textbox", { name: "Reference name" })).toHaveCount(10);
    await expect(add).toBeDisabled();

    // The removes stay live, and using one re-arms add.
    await dlg.getByRole("button", { name: "Remove row 10" }).click();
    await expect(dlg.getByRole("textbox", { name: "Reference name" })).toHaveCount(9);
    await expect(add).toBeEnabled();
  });
});

/* --------------------------------- failure -------------------------------- */

test.describe("failure", () => {
  test("a stale reference lands on its own row, with everything else intact", async ({ page }) => {
    // Deleted, another project's, or merely EXPIRED between the read and the
    // submit — Barbican answers all three identically. The dialog stays open,
    // because closing would discard every reference the operator picked in
    // order to report that one of them went stale.
    await gotoList(page, {
      createFails: {
        status: 404,
        body: { code: 404, title: "Not Found", description: "Secret provided for 'signing' doesn't exist." },
      },
    });
    const dlg = await openCreate(page);
    await dlg.getByRole("textbox", { name: "Name", exact: true }).fill("goes-stale");

    await dlg.getByRole("textbox", { name: "Reference name" }).first().fill("passphrase");
    await pick(page, dlg.getByRole("button", { name: /Select a secret/ }).first(), PICK.passphrase);
    await dlg.getByRole("button", { name: "Add another secret" }).click();
    await dlg.getByRole("textbox", { name: "Reference name" }).last().fill("signing");
    await pick(page, dlg.getByRole("button", { name: /Select a secret/ }).last(), PICK.rsaPrivate);

    await dlg.getByRole("button", { name: "Create" }).click();

    await expect(toast(page, "error")).toBeVisible();
    await expect(dlg).toBeVisible();
    await expect(dlg.getByText(/Secret provided for 'signing' doesn't exist\./)).toBeVisible();
    // The other reference — and the container's name — survive for a retry.
    await expect(dlg.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("goes-stale");
    await expect(dlg.getByRole("textbox", { name: "Reference name" }).first()).toHaveValue("passphrase");
  });
});

/* ------------------------------ nothing to pick ---------------------------- */

test.describe("a project with no secrets", () => {
  test("says so once, and offers the way out", async ({ page }) => {
    // One statement of the fact, never one dashed panel per slot.
    await gotoList(page, { secrets: [] });
    const dlg = await openCreate(page);

    await expect(dlg.getByText("No secrets stored yet")).toHaveCount(1);
    await expect(dlg.getByText("Secrets are created in the key manager.")).toBeVisible();
    await expect(dlg.getByRole("link", { name: /Go to Secrets/ })).toHaveAttribute(
      "href",
      "/key-manager",
    );

    await expect(dlg.getByRole("button", { name: "Create" })).toBeDisabled();
    // The footer note in the warning tone is what says why, and it says so on
    // open — FormDialog gates the submit's own reason on `touched`, and there
    // is nothing here to touch.
    await expect(
      dlg.getByText("A secret container only groups secrets that already exist."),
    ).toBeVisible();
    // Nothing to name a reference for, and nothing to remove.
    await expect(dlg.getByRole("textbox", { name: "Reference name" })).toHaveCount(0);
  });

  test("reports a failed secrets read without naming the service", async ({ page }) => {
    await gotoList(page, { secretsFail: { status: 503, body: {} } });
    const dlg = await openCreate(page);
    const message = dlg.getByText("Couldn’t load secrets.");
    await expect(message.first()).toBeVisible();
    await expect(dlg.getByText(/barbican/i)).toHaveCount(0);
  });
});

/* ----------------------------- accessibility ------------------------------- */

test.describe("accessibility", () => {
  for (const state of ["generic", "no-secrets"] as const) {
    test(`axe is clean on the ${state} state`, async ({ page }) => {
      await gotoList(page, state === "no-secrets" ? { secrets: [] } : {});
      await openCreate(page);

      const results = await new AxeBuilder({ page })
        .include('[role="dialog"]')
        // color-contrast is report-only (CONTRIBUTING.md, "Accessibility baseline") —
        // surfaced below, never discarded.
        .disableRules(["color-contrast"])
        .analyze();
      expect(results.violations).toEqual([]);

      const contrast = await new AxeBuilder({ page })
        .include('[role="dialog"]')
        .withRules(["color-contrast"])
        .analyze();
      if (contrast.violations.length) {
        console.log(`[report-only] color-contrast on ${state}:`, JSON.stringify(contrast.violations, null, 2));
      }
    });
  }

  test("focus returns to the trigger when the dialog closes", async ({ page }) => {
    await gotoList(page);
    const trigger = page.getByRole("button", { name: "Create Secret Container" });
    await trigger.click();
    await expect(dialog(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeHidden();
    await expect(trigger).toBeFocused();
  });
});
