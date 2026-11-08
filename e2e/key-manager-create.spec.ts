/**
 * Key Manager (Barbican) CREATE E2E (Playwright) for `/key-manager`.
 *
 * The create journey, split out from `key-manager.spec.ts` the way
 * `networks-create.spec.ts` is split from `networks.spec.ts`.
 *
 * THE CAPTURED REQUEST BODY IS THE POINT. A payload-carrying write fails with a 500 when the
 * secret store's crypto plugin is misconfigured, so this flow cannot always be verified against
 * a live service. What the dialog puts on the wire is asserted key by key here instead, because
 * nothing downstream will catch a wrong shape.
 *
 * Coverage:
 *   1. Entry — both CTAs (header and empty state) open the same dialog.
 *   2. The body — every field, blanks omitted, expiration converted to UTC,
 *      bit length as a number, the derived content type.
 *   3. Guards — the payload gate, the size ceiling, the advisory type
 *      mismatch that must never block.
 *   4. Failure — a server 500 surfaces on the tracked sonner toast with the form left open
 *      and the pasted payload intact; a field-attributed 400 renders on its field (and, since
 *      the toast starts before the response exists, on the toast too).
 *   5. Accessibility.
 *   6. Generate — the client-side path: `crypto.getRandomValues`, revealed once through
 *      `SecretReveal`'s ack interlock, THEN stored through the same `POST /v1/secrets` above —
 *      never `POST /v1/orders`.
 *
 * EDIT is absent from this file and is not a gap: a Barbican secret is
 * immutable, and `key-manager.spec.ts` asserts the row menu offers no Edit.
 */
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import {
  installKeyManagerMock,
  CREATED_SECRET_ID,
  SEC,
  type KeyManagerMockCtx,
  type KeyManagerMockInit,
} from "./fixtures/mock-key-manager";

const KM_LIST = "/key-manager";
const CERT = "-----BEGIN CERTIFICATE-----\nMIIDdzCCAl+g\n-----END CERTIFICATE-----";

test.use({ viewport: { width: 1440, height: 1400 } });

/* --------------------------------- helpers -------------------------------- */

async function gotoList(page: Page, init: KeyManagerMockInit = {}): Promise<KeyManagerMockCtx> {
  const ctx = await installKeyManagerMock(page, init);
  await page.goto(KM_LIST);
  return ctx;
}

function dialog(page: Page) {
  return page.getByRole("dialog", { name: "Create secret" });
}

async function openCreate(page: Page) {
  await page.getByRole("button", { name: "Create Secret" }).click();
  const dlg = dialog(page);
  await expect(dlg).toBeVisible();
  return dlg;
}

function successToast(page: Page, text: string) {
  return page.locator('[data-sonner-toast][data-type="success"]').filter({ hasText: text });
}

/** Reused across the repo's create specs (e.g. `images-create.spec.ts`) rather
 *  than inventing a new toast locator — ad-hoc ones are flake-prone here. */
function toast(page: Page, type: "loading" | "success" | "error") {
  return page.locator(`[data-sonner-toast][data-type="${type}"]`);
}

/** The title row inside a toast (sonner stamps `[data-title]`) — same pattern
 *  as `networks-create.spec.ts`, so the error title's exact wording can be
 *  pinned with `toHaveText` instead of a loose substring. */
function toastTitle(page: Page, type: "loading" | "success" | "error") {
  return toast(page, type).locator("[data-title]");
}

/** The description row inside a toast (sonner stamps `[data-description]`). */
function toastDesc(page: Page, type: "loading" | "success" | "error") {
  return toast(page, type).locator("[data-description]");
}

/**
 * Sets the Expiration field through the Date Picker (calendar popover + Time
 * field), then returns the `datetime-local`-shaped value it landed on and the
 * UTC instant Barbican should receive for it.
 *
 * NEAR-FUTURE, NOT A FIXED YEAR: a fixed date is dozens of month-clicks away from whatever
 * "today" happens to be in CI. Two "next month" clicks from the CURRENT month is deterministic
 * regardless of the run date — the calendar has no month/year dropdown to jump further — and
 * lands comfortably inside Barbican's "at least a minute from now" floor.
 *
 * THE POPOVER IS PORTALED to `document.body`, outside the dialog's own DOM
 * subtree, so every locator here is scoped to `page`, never to `dlg` — same
 * reason `dlg.getByLabel("Expiration")` (the trigger, which IS inside the
 * dialog) still works to OPEN it, but nothing inside the panel can be found
 * through `dlg`.
 */
async function pickExpiration(
  page: Page,
  dlg: ReturnType<typeof dialog>,
  time = "08:30",
): Promise<{ expectedUtc: string }> {
  const target = new Date();
  target.setDate(1); // avoid month-length overflow before adding months
  target.setMonth(target.getMonth() + 2);
  target.setDate(15);
  const isoDate = `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, "0")}-${String(target.getDate()).padStart(2, "0")}`;

  await dlg.getByLabel("Expiration").click();
  await page.getByRole("button", { name: "Go to the Next Month" }).click();
  await page.getByRole("button", { name: "Go to the Next Month" }).click();
  await page.locator(`[data-day="${isoDate}"] button`).click();
  await page.getByLabel("Time").fill(time);
  // Escape closes the POPOVER only (see date-picker.focus.test.tsx) — the dialog underneath
  // stays open and the rest of the form is reachable.
  await page.keyboard.press("Escape");

  const localValue = `${isoDate}T${time}`;
  const expectedUtc = await page.evaluate((v) => new Date(v).toISOString(), localValue);
  return { expectedUtc };
}

function row(page: Page, name: string) {
  return page.getByRole("row", { name: new RegExp(`(^|\\s)${name}(\\s|$)`) });
}

/* ========================================================================== *
 * 1. ENTRY                                                                   *
 * ========================================================================== */

test.describe("Key Manager create — entry", () => {
  test("the header CTA opens the create dialog", async ({ page }) => {
    await gotoList(page);
    const dlg = await openCreate(page);
    // Sentence case, from the shared `formDialogTitle` — never "Create Key
    // Manager": the screen is named for the service, the row for the resource.
    await expect(dlg.getByRole("heading", { name: "Create secret" })).toBeVisible();
    await expect(dlg.getByRole("button", { name: "Create", exact: true })).toBeVisible();
  });

  test("the empty state offers the same CTA, with the same label", async ({ page }) => {
    await gotoList(page, { secrets: [] });
    await expect(page.getByText("No secrets yet")).toBeVisible();
    // Both CTAs read `createLabel` from the config, so they cannot drift.
    await page.getByRole("button", { name: "Create Secret" }).last().click();
    await expect(dialog(page)).toBeVisible();
  });

  test("a region with no key manager keeps the CTA but fails in its own words", async ({
    page,
  }) => {
    // The header CTA is drawn even here, as on Trove's configuration groups: withholding it
    // would be an app-side invention. So this submit is reachable, and it fails inside
    // `serviceBase()` — whose Error names the service codename and an endpoint path. Neither
    // may reach user copy, so the catalog probe supplies a fixed sentence instead of the
    // exception's text. This fault owns no field, so it surfaces on the tracked toast ONLY —
    // the dialog itself says nothing.
    await gotoList(page, { noBarbican: true });
    await expect(page.getByRole("button", { name: "Create Secret" })).toHaveCount(1);

    const dlg = await openCreate(page);
    await dlg.getByLabel("Payload").fill("hunter2");
    await dlg.getByRole("button", { name: "Create", exact: true }).click();

    await expect(toast(page, "error")).toBeVisible({ timeout: 10_000 });
    await expect(toast(page, "error")).toContainText("No key manager is deployed here");
    await expect(toast(page, "error")).not.toContainText(/barbican/i);
    await expect(toast(page, "error")).not.toContainText("api/v1/profile");

    await expect(dlg).toBeVisible();
    await expect(dlg.getByText(/No key manager is deployed here/)).toHaveCount(0);
    await expect(dlg.getByText(/barbican/i)).toHaveCount(0);
    await expect(dlg.getByText(/api\/v1\/profile/)).toHaveCount(0);
  });

  test("the dialog states the one thing that cannot be undone later", async ({ page }) => {
    await gotoList(page);
    const dlg = await openCreate(page);
    // A secret is the only resource in this console with no edit of any kind.
    await expect(dlg.getByText(/can’t be renamed, re-typed or changed/)).toBeVisible();
  });
});

/* ========================================================================== *
 * 2. THE REQUEST BODY                                                        *
 * ========================================================================== */

test.describe("Key Manager create — the request body", () => {
  test("a full form posts every field, with the content type derived", async ({ page }) => {
    const ctx = await gotoList(page);
    const dlg = await openCreate(page);

    await dlg.getByLabel("Name").fill("lb-new-tls");
    await dlg.getByLabel("Payload").fill(CERT);
    await dlg.getByLabel("Type").selectOption("certificate");
    await pickExpiration(page, dlg);

    // The three descriptive fields sit behind the Advanced disclosure, and all
    // three are pickers — the vocabulary is Barbican's, though Barbican itself
    // validates none of it.
    await dlg.getByRole("button", { name: "Advanced" }).click();
    await dlg.getByLabel("Algorithm").selectOption("rsa");
    await dlg.getByLabel("Bit length").selectOption("4096");
    // Mode belongs to a symmetric block cipher; with RSA chosen it is not
    // drawn at all rather than sitting there inapplicable.
    await expect(dlg.getByLabel("Mode")).toHaveCount(0);

    await dlg.getByRole("button", { name: "Create", exact: true }).click();

    await expect(successToast(page, "Created Secret lb-new-tls")).toBeVisible();
    expect(ctx.calls.created).toHaveLength(1);
    const body = ctx.calls.created[0];

    expect(body.name).toBe("lb-new-tls");
    expect(body.secret_type).toBe("certificate");
    expect(body.payload).toBe(CERT);
    // Required whenever a payload is present, and `text/plain` must carry NO
    // encoding key — every other pair is a 400.
    expect(body.payload_content_type).toBe("text/plain");
    expect("payload_content_encoding" in body).toBe(false);
    expect(body.algorithm).toBe("rsa");
    // A JSON number, never a string: the schema types this as an integer.
    expect(body.bit_length).toBe(4096);
    expect(typeof body.bit_length).toBe("number");
    expect("mode" in body).toBe(false);
  });

  test("the Advanced pickers depend on each other, and clear when they must", async ({ page }) => {
    const ctx = await gotoList(page);
    const dlg = await openCreate(page);
    await dlg.getByLabel("Payload").fill("hunter2");
    await dlg.getByRole("button", { name: "Advanced" }).click();

    // AES is a block cipher: Mode applies, and the lengths are the AES ones.
    // The placeholder shows only while Bit length is still blank — it is not a permanent
    // "no choice" row.
    await dlg.getByLabel("Algorithm").selectOption("aes");
    await expect(dlg.getByLabel("Bit length").locator("option")).toHaveText([
      "Select bit length",
      "128",
      "192",
      "256",
    ]);
    await dlg.getByLabel("Bit length").selectOption("256");
    await dlg.getByLabel("Mode").selectOption("cbc");

    // Switching to RSA invalidates both: 256 is not an RSA length, and RSA has
    // no mode. Leaving either would post a value the operator cannot see.
    await dlg.getByLabel("Algorithm").selectOption("rsa");
    await expect(dlg.getByLabel("Bit length")).toHaveValue("");
    await expect(dlg.getByLabel("Mode")).toHaveCount(0);
    // Mode simply disappears — no hint, nothing lost from the operator's view.
    // Bit length can't be hidden the same way, so the one visible loss gets a
    // plain line naming what did it.
    await expect(dlg.getByText("Cleared: not valid for RSA.")).toBeVisible();

    // Picking a fresh bit length retires the hint.
    await dlg.getByLabel("Bit length").selectOption("2048");
    await expect(dlg.getByText(/Cleared: not valid for/)).toHaveCount(0);

    await dlg.getByRole("button", { name: "Create", exact: true }).click();
    await expect(dialog(page)).toBeHidden();
    const body = ctx.calls.created[0];
    expect(body.algorithm).toBe("rsa");
    expect(body.bit_length).toBe(2048);
    expect("mode" in body).toBe(false);
  });

  test("a symmetric secret carries its mode", async ({ page }) => {
    const ctx = await gotoList(page);
    const dlg = await openCreate(page);
    await dlg.getByLabel("Payload").fill("hunter2");
    await dlg.getByLabel("Type").selectOption("symmetric");
    await dlg.getByRole("button", { name: "Advanced" }).click();
    await dlg.getByLabel("Algorithm").selectOption("aes");
    await dlg.getByLabel("Bit length").selectOption("256");
    await dlg.getByLabel("Mode").selectOption("gcm");
    await dlg.getByRole("button", { name: "Create", exact: true }).click();

    await expect(dialog(page)).toBeHidden();
    const body = ctx.calls.created[0];
    expect(body.secret_type).toBe("symmetric");
    expect(body.algorithm).toBe("aes");
    expect(body.bit_length).toBe(256);
    expect(body.mode).toBe("gcm");
  });

  test("the expiration leaves as UTC, not as the picker's local wall clock", async ({ page }) => {
    // Barbican parses a zone-less datetime as UTC. Posting "08:30" verbatim
    // would move the expiry by the browser's offset, silently.
    const ctx = await gotoList(page);
    const dlg = await openCreate(page);
    await dlg.getByLabel("Payload").fill("hunter2");
    const { expectedUtc } = await pickExpiration(page, dlg);
    await dlg.getByRole("button", { name: "Create", exact: true }).click();

    await expect(dialog(page)).toBeHidden();
    const expiration = ctx.calls.created[0].expiration as string;
    expect(expiration).toMatch(/Z$/);
    expect(expiration).toBe(expectedUtc);
  });

  test("blank optional fields are OMITTED, not sent empty", async ({ page }) => {
    // Barbican stores "" as "", not as null — a blanked name would show as an
    // empty value on the row for ever, and it can never be edited.
    const ctx = await gotoList(page);
    const dlg = await openCreate(page);
    await dlg.getByLabel("Payload").fill("hunter2");
    await dlg.getByRole("button", { name: "Create", exact: true }).click();

    await expect(dialog(page)).toBeHidden();
    const body = ctx.calls.created[0];
    expect(Object.keys(body).sort()).toEqual(
      ["payload", "payload_content_type", "secret_type"].sort(),
    );
    // The server default, stated rather than assumed.
    expect(body.secret_type).toBe("opaque");
  });

  test("a nameless secret is named by its short id in the toast", async ({ page }) => {
    // Guards against "Created Secret " with nothing after it. The fallback is the same one
    // the Name cell uses.
    await gotoList(page);
    const dlg = await openCreate(page);
    await dlg.getByLabel("Payload").fill("hunter2");
    await dlg.getByRole("button", { name: "Create", exact: true }).click();

    const short = CREATED_SECRET_ID.replace(/-/g, "").slice(0, 4) +
      "-" +
      CREATED_SECRET_ID.replace(/-/g, "").slice(4, 8);
    await expect(successToast(page, `Created Secret ${short}`)).toBeVisible();
  });

  test("the new row appears in the list without a manual refresh", async ({ page }) => {
    await gotoList(page);
    const dlg = await openCreate(page);
    await dlg.getByLabel("Name").fill("lb-new-tls");
    await dlg.getByLabel("Payload").fill(CERT);
    await dlg.getByRole("button", { name: "Create", exact: true }).click();

    await expect(dialog(page)).toBeHidden();
    // Create invalidates the key-manager query tree; nothing polls.
    await expect(row(page, "lb-new-tls")).toBeVisible();
    await expect(row(page, SEC.tls)).toBeVisible();
  });
});

/* ========================================================================== *
 * 3. GUARDS                                                                  *
 * ========================================================================== */

test.describe("Key Manager create — guards", () => {
  test("submit is blocked until a payload is entered, and says why", async ({ page }) => {
    // Barbican would ACCEPT a payload-less secret; this product will not —
    // such a row reads ACTIVE and can never be completed from here.
    const ctx = await gotoList(page);
    const dlg = await openCreate(page);
    const submit = dlg.getByRole("button", { name: "Create", exact: true });

    await expect(submit).toBeDisabled();
    await expect(submit).toHaveAttribute("title", "Enter the secret to store");
    expect(ctx.calls.created).toHaveLength(0);

    await dlg.getByLabel("Payload").fill("hunter2");
    await expect(submit).toBeEnabled();
  });

  test("an over-size payload is caught before any request is made", async ({ page }) => {
    const ctx = await gotoList(page);
    const dlg = await openCreate(page);
    await dlg.getByLabel("Payload").fill("a".repeat(20_001));

    await expect(dlg.getByText(/the limit is 20,000/i)).toBeVisible();
    await expect(dlg.getByRole("button", { name: "Create", exact: true })).toBeDisabled();
    expect(ctx.calls.created).toHaveLength(0);
  });

  test("a type mismatch warns but never blocks — Barbican does not check it", async ({ page }) => {
    const ctx = await gotoList(page);
    const dlg = await openCreate(page);
    await dlg.getByLabel("Payload").fill(CERT);
    // Default type is Opaque, so pasting a certificate contradicts it.
    await expect(dlg.getByText(/This looks like a certificate/)).toBeVisible();

    const submit = dlg.getByRole("button", { name: "Create", exact: true });
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect(dialog(page)).toBeHidden();
    // The warning is advisory: what the operator declared is what is sent.
    expect(ctx.calls.created[0].secret_type).toBe("opaque");
  });

  test("the warning clears when the type is corrected", async ({ page }) => {
    await gotoList(page);
    const dlg = await openCreate(page);
    await dlg.getByLabel("Payload").fill(CERT);
    await expect(dlg.getByText(/This looks like a certificate/)).toBeVisible();
    await dlg.getByLabel("Type").selectOption("certificate");
    await expect(dlg.getByText(/This looks like a certificate/)).toHaveCount(0);
  });
});

/* ========================================================================== *
 * 4. FAILURE                                                                 *
 * ========================================================================== */

test.describe("Key Manager create — failure", () => {
  test("a server 500 surfaces on the tracked sonner toast, verbatim and undiagnosed — the dialog stays open with the paste intact", async ({ page }) => {
    // A misconfigured crypto plugin makes every payload write fail this way. Barbican sanitises
    // the message at the source, so the console must not guess at a cause. The failure is
    // reported through the SAME tracked sonner lifecycle every other create in this console
    // uses, not a dialog-level banner.
    await gotoList(page, {
      createFails: {
        status: 500,
        body: {
          code: 500,
          title: "Internal Server Error",
          description: "Secret creation failure seen - please contact site administrator.",
        },
      },
    });
    const dlg = await openCreate(page);
    await dlg.getByLabel("Name").fill("lb-new-tls");
    await dlg.getByLabel("Payload").fill(CERT);
    await dlg.getByRole("button", { name: "Create", exact: true }).click();

    // The verbatim fault, framed by the create-error voice, lands on the toast — never a
    // dialog-level region. Title and description are pinned EXACTLY: a stray "(HTTP 500)"
    // suffix must not leak into user copy, and a loose substring check would not catch it.
    await expect(toast(page, "error")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "error")).toHaveText("Failed to create Secret lb-new-tls");
    await expect(toastDesc(page, "error")).toHaveText(
      "We couldn’t create the secret. Secret creation failure seen - please contact site administrator.",
    );
    // The `formatFault()` "(HTTP N)" idiom belongs to the inline field banner,
    // never to this toast — `dropCodeOnOverride` must keep it off entirely.
    await expect(toastDesc(page, "error")).not.toContainText("(HTTP 500)");
    await expect(toastDesc(page, "error")).not.toContainText("(HTTP");

    // The form stays up with the paste intact — the operator does not retype a
    // certificate because the backend failed. It closes on SUCCESS only.
    await expect(dlg).toBeVisible();
    await expect(dlg.getByLabel("Name")).toHaveValue("lb-new-tls");
    await expect(dlg.getByLabel("Payload")).toHaveValue(CERT);
    // No field owns this fault, so the dialog itself renders nothing about it.
    await expect(dlg.getByText(/We couldn’t create the secret\./)).toHaveCount(0);
  });

  test("a rejection Barbican attributes to a field renders on that field AND the toast", async ({ page }) => {
    // The realistic race: an expiration that was future when it was picked and
    // past by the time Barbican parsed it. `trackOperation` starts the pending
    // toast before the response exists, so a field-attributed fault cannot
    // suppress it — it shows in both places, exactly like `use-create-router`.
    await gotoList(page, {
      createFails: {
        status: 400,
        body: {
          code: 400,
          title: "Bad Request",
          description:
            "Provided object does not match schema 'Secret': 'expiration' is before current time. Invalid property: 'expiration'",
        },
      },
    });
    const dlg = await openCreate(page);
    await dlg.getByLabel("Payload").fill("hunter2");
    await pickExpiration(page, dlg);
    await dlg.getByRole("button", { name: "Create", exact: true }).click();

    await expect(dlg).toBeVisible();
    await expect(dlg.getByText(/is before current time/)).toBeVisible();
    // Attributed to a field, so the dialog-LEVEL framing is never shown — scoped to the dialog,
    // not the page.
    await expect(dlg.getByText(/We couldn’t create the secret\./)).toHaveCount(0);
    // aria-invalid lands on the trigger — a real <button>, so it resolves through
    // <label htmlFor>.
    await expect(dlg.getByLabel("Expiration")).toHaveAttribute("aria-invalid", "true");

    // The SAME fault also settles the tracked op into an error toast.
    await expect(toast(page, "error")).toBeVisible({ timeout: 10_000 });
    await expect(toast(page, "error")).toContainText("We couldn’t create the secret.");
    await expect(toast(page, "error")).toContainText("is before current time");
  });

  test("editing the field clears the rejection it owned", async ({ page }) => {
    await gotoList(page, {
      createFails: {
        status: 400,
        body: {
          code: 400,
          title: "Bad Request",
          description:
            "Provided object does not match schema 'Secret': too long. Invalid property: 'name'",
        },
      },
    });
    const dlg = await openCreate(page);
    await dlg.getByLabel("Name").fill("nope");
    await dlg.getByLabel("Payload").fill("hunter2");
    await dlg.getByRole("button", { name: "Create", exact: true }).click();
    await expect(dlg.getByText(/too long/)).toBeVisible();

    await dlg.getByLabel("Name").fill("shorter");
    await expect(dlg.getByText(/too long/)).toHaveCount(0);
  });
});

/* ========================================================================== *
 * 5. ACCESSIBILITY                                                           *
 * ========================================================================== */

async function expectNoSeriousAxe(page: Page) {
  const results = await new AxeBuilder({ page }).disableRules(["color-contrast"]).analyze();
  const serious = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(serious, serious.map((v) => `${v.id} (${v.impact}): ${v.help}`).join("\n")).toEqual([]);
}

test.describe("Key Manager create — accessibility", () => {
  test("the create dialog is axe-clean and closes on Escape", async ({ page }) => {
    await gotoList(page);
    const dlg = await openCreate(page);
    await dlg.getByRole("button", { name: "Advanced" }).click();
    await expectNoSeriousAxe(page);

    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
  });

  test("the Expiration date picker is axe-clean while OPEN, keyboard-operable, and Escape closes only the popover", async ({
    page,
  }) => {
    // The highest-risk state: a hand-assembled calendar popover. Radix's Popover.Content
    // renders `role="dialog"` by default, so it needs an accessible name (axe
    // `aria-dialog-name`); `date-picker.tsx` supplies its own `aria-label`.
    await gotoList(page);
    const dlg = await openCreate(page);
    await dlg.getByLabel("Expiration").click();
    await expect(page.getByRole("grid")).toBeVisible();
    await expectNoSeriousAxe(page);

    // Today's day (react-day-picker's own focus target, no selection yet)
    // takes focus on open — not the "Previous month" chevron a naive mount
    // autofocus would land on, which would leave arrow keys inert.
    const isoDay = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const today = new Date();
    const todayBtn = page.locator(`[data-day="${isoDay(today)}"] button`);
    await expect(todayBtn).toBeFocused();

    // Arrows move the focused day; the calendar owns this, react-day-picker's
    // own keyboard model, unmodified. Asserted as "tomorrow now has focus"
    // rather than "today no longer does": on the last day of a month the grid
    // navigates to the next one, so today's cell leaves the DOM entirely and a
    // `not.toBeFocused()` on it would fail for want of an element.
    const tomorrow = new Date(today);
    tomorrow.setDate(today.getDate() + 1);
    await page.keyboard.press("ArrowRight");
    await expect(page.locator(`[data-day="${isoDay(tomorrow)}"] button`)).toBeFocused();

    // Escape closes the POPOVER only — the dialog underneath stays open —
    // and focus returns to the DatePicker's own trigger.
    await page.keyboard.press("Escape");
    await expect(page.getByRole("grid")).toHaveCount(0);
    await expect(dlg).toBeVisible();
    await expect(dlg.getByLabel("Expiration")).toBeFocused();
  });
});

/* ========================================================================== *
 * 6. GENERATE                                                                *
 * ========================================================================== */

function reveal(page: Page) {
  return page.getByRole("dialog", { name: "Generated secret" });
}

test.describe("Key Manager create — generate", () => {
  test("Generate is offered only for symmetric and passphrase", async ({ page }) => {
    await gotoList(page);
    const dlg = await openCreate(page);
    const generateBtn = dlg.getByRole("button", { name: "Generate" });

    // Opaque is the default type, and none of the other three material types
    // this form can't invent (certificate, private, public) offer it either.
    await expect(generateBtn).toHaveCount(0);
    for (const value of ["certificate", "private", "public"]) {
      await dlg.getByLabel("Type").selectOption(value);
      await expect(generateBtn).toHaveCount(0);
    }

    await dlg.getByLabel("Type").selectOption("symmetric");
    await expect(generateBtn).toBeVisible();
    await dlg.getByLabel("Type").selectOption("passphrase");
    await expect(generateBtn).toBeVisible();
  });

  test("Generate is held until the rest of the form is valid, so an ack can never be followed by silence", async ({
    page,
  }) => {
    await gotoList(page);
    const dlg = await openCreate(page);
    await dlg.getByLabel("Type").selectOption("symmetric");
    const generateBtn = dlg.getByRole("button", { name: "Generate" });
    await expect(generateBtn).toBeEnabled();

    // A name over Barbican's 255-char cap invalidates the rest of the form —
    // Generate must not open a reveal `submit()` will just no-op on.
    await dlg.getByLabel("Name").fill("n".repeat(256));
    await expect(generateBtn).toBeDisabled();
    // The reason lives in an accessible ReasonTooltip, not a native title= (invisible to
    // keyboard users).
    await expect(generateBtn).not.toHaveAttribute("title");
    // The `has:` locator must be PAGE-rooted. `generateBtn` is built from
    // `dlg`, so it carries the dialog's own selector chain, and `has:` runs the
    // inner selector against each candidate — it would look for a whole dialog nested INSIDE
    // the trigger span and silently match nothing. The outer `dlg.locator(...)` already scopes
    // it.
    const generateTrigger = dlg
      .locator("[data-slot='tooltip-trigger']")
      .filter({ has: page.getByRole("button", { name: "Generate" }) });
    await generateTrigger.hover();
    await expect(page.getByRole("tooltip")).toHaveText("Fix the highlighted fields first");

    await dlg.getByLabel("Name").fill("short");
    await expect(generateBtn).toBeEnabled();
  });

  test("generate → reveal → acknowledge → create: the value shown is the value sent", async ({
    page,
  }) => {
    const ctx = await gotoList(page);
    const dlg = await openCreate(page);
    await dlg.getByLabel("Name").fill("app-cache-key");
    await dlg.getByLabel("Type").selectOption("symmetric");
    await dlg.getByRole("button", { name: "Generate" }).click();

    const dlg2 = reveal(page);
    await expect(dlg2).toBeVisible();
    // The one-time framing this pattern exists for: no icon on this title
    // (docs/UI-CONVENTIONS.md), the exact meta this create carried, and the
    // consequence stated as this resource's own (no edit, ever).
    await expect(dlg2.getByRole("heading", { name: "Generated secret" })).toBeVisible();
    await expect(dlg2.getByText("app-cache-key")).toBeVisible();
    await expect(dlg2.getByText("Symmetric key")).toBeVisible();
    await expect(dlg2.getByText(/can’t be edited here afterwards/)).toBeVisible();

    const shown = await dlg2.getByRole("region", { name: /Secret \(scrollable\)/i }).innerText();
    expect(shown.length).toBeGreaterThan(0);

    // Locked until acknowledged: the close X isn't even drawn, and Escape is
    // swallowed rather than dismissing anything.
    await expect(dlg2.getByRole("button", { name: "Close" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(dlg2).toBeVisible();
    const done = dlg2.getByRole("button", { name: "Create", exact: true });
    await expect(done).toBeDisabled();

    await dlg2.getByRole("checkbox").click();
    await expect(dlg2.getByRole("button", { name: "Close" })).toBeVisible();
    await expect(done).toBeEnabled();
    await done.click();

    await expect(successToast(page, "Created Secret app-cache-key")).toBeVisible();
    await expect(dlg2).toBeHidden();
    expect(ctx.calls.created).toHaveLength(1);
    const body = ctx.calls.created[0];
    // The exact value acknowledged in the reveal is the exact value on the
    // wire — no re-generation, no drift between what was shown and what was
    // sent.
    expect(body.payload).toBe(shown);
    expect(body.secret_type).toBe("symmetric");
    expect(body.payload_content_type).toBe("text/plain");
    expect("payload_content_encoding" in body).toBe(false);
    // Standard base64: decodes cleanly, no astral/non-ASCII character.
    expect(() => atob(body.payload as string)).not.toThrow();
    expect(body.payload as string).toMatch(/^[A-Za-z0-9+/]+=*$/);

    await expect(row(page, "app-cache-key")).toBeVisible();
  });

  test("a generated passphrase carries no bit length the operator never chose", async ({
    page,
  }) => {
    const ctx = await gotoList(page);
    const dlg = await openCreate(page);
    await dlg.getByLabel("Type").selectOption("passphrase");
    await dlg.getByRole("button", { name: "Generate" }).click();

    const dlg2 = reveal(page);
    await dlg2.getByRole("checkbox").click();
    await dlg2.getByRole("button", { name: "Create", exact: true }).click();

    await expect(dlg2).toBeHidden();
    const body = ctx.calls.created[0];
    expect(body.secret_type).toBe("passphrase");
    expect("bit_length" in body).toBe(false);
    expect("algorithm" in body).toBe(false);
  });

  test("a failed create after acknowledgement returns to the form with the generated value intact", async ({
    page,
  }) => {
    await gotoList(page, {
      createFails: {
        status: 500,
        body: {
          code: 500,
          title: "Internal Server Error",
          description: "Secret creation failure seen - please contact site administrator.",
        },
      },
    });
    const dlg = await openCreate(page);
    await dlg.getByLabel("Type").selectOption("symmetric");
    await dlg.getByRole("button", { name: "Generate" }).click();

    const dlg2 = reveal(page);
    const shown = await dlg2.getByRole("region", { name: /Secret \(scrollable\)/i }).innerText();
    await dlg2.getByRole("checkbox").click();
    await dlg2.getByRole("button", { name: "Create", exact: true }).click();

    // The verbatim fault, same tracked-toast lifecycle every other create
    // failure in this console uses — no separate contract for the generate
    // path.
    await expect(toast(page, "error")).toBeVisible({ timeout: 10_000 });
    await expect(toastDesc(page, "error")).toContainText(
      "Secret creation failure seen - please contact site administrator.",
    );

    // Back on the FORM (not stuck on the reveal, not silently gone), with the
    // acknowledged material still sitting in Payload so nothing has to be
    // regenerated and re-acknowledged to retry.
    await expect(dlg2).toBeHidden();
    const formDlg = dialog(page);
    await expect(formDlg).toBeVisible();
    await expect(formDlg.getByLabel("Payload")).toHaveValue(shown);
    await expect(formDlg.getByLabel("Type")).toHaveValue("symmetric");
  });

  test("the reveal is axe-clean", async ({ page }) => {
    await gotoList(page);
    const dlg = await openCreate(page);
    await dlg.getByLabel("Type").selectOption("symmetric");
    await dlg.getByRole("button", { name: "Generate" }).click();
    await expect(reveal(page)).toBeVisible();
    await expectNoSeriousAxe(page);
  });
});
