/**
 * Load Balancers — TLS termination journey, against mocks.
 *
 * Scope: the operator risk this file exists for is the one thing a unit or contract test cannot
 * see — the wire contract and the cross-surface journey. It does not re-assert every field the
 * create wizard already covers in `load-balancers-create.spec.ts`, and it does not re-check
 * `ImportCertificateDialog`'s own preview/error rules, which are covered field-by-field in
 * `ImportCertificateDialog.test.tsx`.
 *
 * Journeys:
 *   1. Import a certificate FROM INSIDE the listener step and find it already selected in the
 *      field that opened the dialog — the point of an inline import is that the operator never
 *      goes looking for it in a list.
 *   2. The same import, but with the encrypted `.p12` shape that a plain
 *      `openssl pkcs12 -export -passout pass:` produces on a modern OpenSSL — accepted, previewed
 *      and imported exactly like the synthetic unencrypted bundle.
 *   3. Create a load balancer with a TERMINATED_HTTPS listener and assert the POST body carries
 *      `default_tls_container_ref` set to the Barbican secret_ref VERBATIM — a fully-qualified URL
 *      on Barbican's internal host, never rewritten.
 *   4. Barbican rejects the certificate on import — the verbatim backend fault appears after
 *      "We couldn't import the certificate.", no service name, no HTTP code, no rewriting.
 *   5. The word "container" — Octavia's own field-name vocabulary — never reaches the screen, on
 *      the create wizard or inside the import dialog.
 *
 * Mock wiring: `mock-load-balancers-create.ts`'s Barbican support
 * (`includeBarbican`/`secrets`/`secretPayloads`/`fail.importCertificate`) is reused rather than
 * forked, so this spec's environment (catalog, project, region) cannot drift from the create
 * wizard's own.
 */
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";

import {
  installLoadBalancersCreateMock,
  type LbCreateMockInit,
  type LbCreateMockCtx,
  type MockBarbicanSecret,
} from "./fixtures/mock-load-balancers-create";

const CREATE_URL = "/load-balancers/new";

/**
 * TWO fixtures, both built from the SAME key/cert pair
 * (`src/lib/certificates/pkcs12.test.ts`'s origin:
 * `openssl req -x509 -newkey rsa:2048 ... -subj "/CN=lb-tls.fixture.test"`),
 * covering the two shapes `parsePkcs12` must accept:
 *
 *   - `lb-tls-fixture.p12` — SYNTHETIC. Built with
 *     `openssl pkcs12 -export -inkey k.pem -in c.pem -out lb-tls-fixture.p12
 *       -passout pass: -keypbe NONE -certpbe NONE -macalg sha256`
 *     Truly unencrypted SafeContents + a plain (non-shrouded) key bag — a
 *     shape no default `openssl pkcs12 -export` invocation produces. It is a
 *     clean, minimal "definitely readable" bundle for tests that don't care
 *     about the encryption shape — it is NOT a stand-in for a real operator's
 *     upload.
 *   - `lb-tls-fixture-encrypted.p12` — the default export shape. Built with the
 *     plain `-passout pass:` export, no encryption flags of any kind:
 *     `openssl pkcs12 -export -inkey k.pem -in c.pem -out lb-tls-fixture-encrypted.p12 -passout pass:`
 *     `ImportCertificateDialog` prints a close variant:
 *     `openssl pkcs12 -export -inkey key.pem -in cert.pem -certfile chain.pem -out bundle.p12 -passout pass:`,
 *     which differs in its filenames and adds the optional `-certfile`. The
 *     part that matters is identical: `-passout pass:` with nothing
 *     overriding the default algorithms.
 *     On OpenSSL >= 3.0 this ENCRYPTS the SafeContents (PBES2/AES-256-CBC) and
 *     individually shrouds the key bag, even though the password given is
 *     empty — and Octavia's own `cryptography.pkcs12.load_pkcs12(bytes, None)`
 *     opens it. `parsePkcs12` must accept it rather than report it as
 *     password-protected. This is the shape every operator following the
 *     documented command uploads.
 */
const P12_FIXTURE = path.join(__dirname, "fixtures/files/lb-tls-fixture.p12");
const P12_FIXTURE_REAL_WORLD = path.join(__dirname, "fixtures/files/lb-tls-fixture-encrypted.p12");
const FIXTURE_CN = "lb-tls.fixture.test";

const SECRET_REF_HOST = "https://kms-internal.example.net:9311";
const PRESEEDED_SECRET_ID = "00000000-1111-4222-8333-444444444444"; // gitleaks:allow — fixture UUID against the reserved example domain above, no live Barbican host or secret
const PRESEEDED_SECRET_REF = `${SECRET_REF_HOST}/v1/secrets/${PRESEEDED_SECRET_ID}`;

/* --------------------------------- helpers -------------------------------- */

async function gotoCreate(page: Page, init: LbCreateMockInit = {}): Promise<LbCreateMockCtx> {
  const ctx = await installLoadBalancersCreateMock(page, { includeBarbican: true, ...init });
  await page.goto(CREATE_URL);
  await expect(page.getByRole("heading", { name: "Create Load Balancer" })).toBeVisible();
  return ctx;
}

function section(page: Page, id: "lb" | "listener" | "pool") {
  return page.locator(`#grp-${id}`);
}

function toast(page: Page, type: "loading" | "success" | "error") {
  return page.locator(`[data-sonner-toast][data-type="${type}"]`);
}
function toastDescription(page: Page, type: "loading" | "success" | "error") {
  return toast(page, type).locator("[data-description]");
}

function cta(page: Page) {
  return page.getByRole("button", { name: "Create load balancer" });
}

/** Switches the listener into TERMINATED_HTTPS — Amphora is the default
 *  provider, and its protocol set includes it (`lb-create-options.ts`). */
async function setTerminatedHttps(page: Page) {
  await section(page, "listener")
    .getByLabel("Listener protocol")
    .selectOption("TERMINATED_HTTPS");
}

function importDialog(page: Page) {
  return page.getByRole("dialog", { name: "Import certificate" });
}

/** The listener's TLS group carries four identical "Import a certificate"
 *  triggers — default certificate, SNI, client CA and the revocation
 *  list. `.first()` is the default-certificate one, the first in
 *  DOM order (`LoadBalancersCreateClient.tsx`'s `listenerTlsBody`). */
function defaultCertImportTrigger(page: Page) {
  return section(page, "listener")
    .getByRole("group", { name: "TLS" })
    .getByRole("button", { name: "Import a certificate" })
    .first();
}

async function fillMinimumTree(page: Page, names: { lb: string; listener: string; pool: string }) {
  await section(page, "lb").getByLabel("Name").fill(names.lb);
  await section(page, "listener").getByLabel("Name").fill(names.listener);
  await section(page, "pool").getByLabel("Name").fill(names.pool);
}

function preseededSecret(overrides: Partial<MockBarbicanSecret> = {}): MockBarbicanSecret {
  return {
    secret_ref: PRESEEDED_SECRET_REF,
    name: "prod-tls-cert",
    status: "ACTIVE",
    secret_type: "opaque",
    algorithm: null,
    bit_length: null,
    mode: null,
    expiration: null,
    created: "2025-01-15T09:30:00",
    updated: "2025-01-15T09:30:00",
    creator_id: "00000000111142228333444444444444",
    content_types: { default: "application/octet-stream" },
    ...overrides,
  };
}

/* ========================================================================== *
 * 1. IMPORT INLINE FROM THE LISTENER STEP
 * ========================================================================== */

test.describe("Load Balancers create — TLS: import a certificate inline (mock)", () => {
  test("upload a .p12, preview it, store it, and find it already selected in the field that opened the dialog", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page, { secrets: [] });

    await section(page, "lb").getByLabel("Name").fill("lb-prod-tls");
    await setTerminatedHttps(page);

    // The TLS group only exists once the listener actually terminates TLS.
    // With no certificates yet, the field renders its empty `PickerState`
    // (no combobox to label) — the "Import a certificate" trigger is what
    // makes that state actionable, which is the journey under test.
    await expect(section(page, "listener").getByText("No certificates stored yet").first()).toBeVisible();

    // The operator never leaves the listener step to go find a certificate —
    // the "Import a certificate" trigger lives right next to the field.
    await defaultCertImportTrigger(page).click();

    const dlg = importDialog(page);
    await expect(dlg).toBeVisible();

    await dlg.getByLabel("Bundle").setInputFiles(P12_FIXTURE);

    // The PREVIEW, before anything is written — the whole point of this
    // dialog (`ImportCertificateDialog.tsx`'s header).
    await expect(dlg.getByText(FIXTURE_CN, { exact: true })).toBeVisible({ timeout: 10_000 });

    await dlg.getByLabel("Name").fill("lb-prod-tls-cert");
    await dlg.getByRole("button", { name: "Import", exact: true }).click();

    // The write landed — captured verbatim, base64/octet-stream, no password.
    await expect.poll(() => ctx.calls.secretsCreate.length).toBe(1);
    expect(ctx.calls.secretsCreate[0]).toMatchObject({
      name: "lb-prod-tls-cert",
      secret_type: "opaque",
      payload_content_type: "application/octet-stream",
      payload_content_encoding: "base64",
    });

    // Dialog closes on success (no keepOpenOnSubmit stall on a clean write).
    await expect(dlg).toBeHidden();

    // Found ALREADY SELECTED in the field that opened the dialog — never a
    // second trip to go find it in a list. The empty state is gone now that a
    // certificate exists; the picker's own selected-summary card, leading
    // with the common name, takes its place. `getByLabel("Certificate")` is
    // ambiguous here — the card also carries Change/Clear/Copy controls whose
    // own accessible names all contain the substring "certificate" — so this
    // reads the card's text directly instead.
    await expect(
      section(page, "listener").getByText(FIXTURE_CN, { exact: true }),
    ).toBeVisible({ timeout: 10_000 });
  });

  test("the default-export encrypted .p12 shape (plain openssl pkcs12 -export -passout pass:) is accepted, previewed and imported identically", async ({
    page,
  }) => {
    // This exact shape — PBES2/AES-256-encrypted SafeContents, a shrouded key
    // bag, empty password — must not be rejected as password-protected.
    const ctx = await gotoCreate(page, { secrets: [] });

    await section(page, "lb").getByLabel("Name").fill("lb-prod-tls-realworld");
    await setTerminatedHttps(page);
    await defaultCertImportTrigger(page).click();

    const dlg = importDialog(page);
    await expect(dlg).toBeVisible();
    await dlg.getByLabel("Bundle").setInputFiles(P12_FIXTURE_REAL_WORLD);

    // ACCEPTED and PREVIEWED — not declared password-protected. The preview
    // error state is the dialog's only `role="alert"` (`ImportCertificateDialog.tsx`'s
    // `CertificatePreview`); a bare text search for "password" would
    // false-positive on the static OpenSSL-recipe hint copy, which says
    // "password-protected bundle" as ordinary help text regardless of outcome.
    await expect(dlg.getByText(FIXTURE_CN, { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(dlg.getByRole("alert")).toHaveCount(0);

    await dlg.getByLabel("Name").fill("lb-prod-tls-realworld-cert");
    await dlg.getByRole("button", { name: "Import", exact: true }).click();

    await expect.poll(() => ctx.calls.secretsCreate.length).toBe(1);
    expect(ctx.calls.secretsCreate[0]).toMatchObject({
      name: "lb-prod-tls-realworld-cert",
      secret_type: "opaque",
      payload_content_type: "application/octet-stream",
      payload_content_encoding: "base64",
    });
    await expect(dlg).toBeHidden();

    // IMPORTED — same end state as the synthetic-fixture journey above.
    await expect(
      section(page, "listener").getByText(FIXTURE_CN, { exact: true }),
    ).toBeVisible({ timeout: 10_000 });
  });
});

/* ========================================================================== *
 * 2. THE WIRE CONTRACT — default_tls_container_ref, VERBATIM
 * ========================================================================== */

test.describe("Load Balancers create — TLS: the POST body (mock)", () => {
  test("a TERMINATED_HTTPS listener's certificate ref reaches Octavia verbatim as default_tls_container_ref", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page, { secrets: [preseededSecret()] });

    await fillMinimumTree(page, { lb: "lb-tls-wire", listener: "https-listener", pool: "https-pool" });
    await setTerminatedHttps(page);

    // `getByLabel("Certificate")` is ambiguous once the field's own
    // "Import a certificate" trigger sits beside it — both accessible names
    // contain the substring "certificate", and the wizard's field ids are
    // `useId()`-generated (unstable) so an id selector cannot target it
    // either. The trigger's OWN accessible name (from the FormField label)
    // is "Certificate*" — it starts with "Certificate", "Import a
    // certificate" does not — so an anchored regex disambiguates the two.
    const certificateField = section(page, "listener").getByRole("button", { name: /^Certificate/ });
    await certificateField.click();
    await page.getByRole("option", { name: /prod-tls-cert/ }).click();

    await cta(page).click();
    await page.waitForURL("**/load-balancers");

    await expect.poll(() => ctx.calls.create.length).toBe(1);
    const body = ctx.calls.create[0].loadbalancer as {
      listeners: Array<Record<string, unknown>>;
    };
    const listener = body.listeners[0];
    expect(listener.protocol).toBe("TERMINATED_HTTPS");
    // VERBATIM: the same fully-qualified Barbican URL the picker carried, on
    // Barbican's own internal host — never rewritten, never re-hosted, never
    // shortened to a bare id.
    expect(listener.default_tls_container_ref).toBe(PRESEEDED_SECRET_REF);
    expect(listener.default_tls_container_ref).toMatch(/^https:\/\/kms-internal\.example\.net:9311\//);
  });
});

/* ========================================================================== *
 * 3. THE ERROR FLOW — Barbican's verbatim fault
 * ========================================================================== */

test.describe("Load Balancers create — TLS: the import error flow (mock)", () => {
  test("Barbican rejects the certificate — the verbatim fault appears after “We couldn't…”, no service name, no HTTP code", async ({
    page,
  }) => {
    await gotoCreate(page, {
      secrets: [],
      fail: {
        importCertificate: {
          status: 500,
          body: {
            code: 500,
            title: "Internal Server Error",
            description: "Secret creation failure seen - please contact site administrator.",
          },
        },
      },
    });

    await section(page, "lb").getByLabel("Name").fill("lb-cert-rejected");
    await setTerminatedHttps(page);
    await defaultCertImportTrigger(page).click();

    const dlg = importDialog(page);
    await dlg.getByLabel("Bundle").setInputFiles(P12_FIXTURE);
    await expect(dlg.getByText(FIXTURE_CN, { exact: true })).toBeVisible({ timeout: 10_000 });
    await dlg.getByRole("button", { name: "Import", exact: true }).click();

    await expect(toast(page, "error")).toBeVisible({ timeout: 10_000 });
    // The exact error sentence, with Barbican's own words verbatim after it —
    // no rewriting, even though Barbican's own message is unhelpful.
    await expect(toastDescription(page, "error")).toHaveText(
      "We couldn’t import the certificate. Secret creation failure seen - please contact site administrator.",
    );
    await expect(toastDescription(page, "error")).not.toContainText("barbican", { ignoreCase: true });
    await expect(toastDescription(page, "error")).not.toContainText("(HTTP 500)");
    await expect(toastDescription(page, "error")).not.toContainText("(HTTP");

    // The dialog stays open with the paste intact — a rejected import never
    // throws away what the operator supplied (`keepOpenOnSubmit`).
    await expect(dlg).toBeVisible();
  });
});

/* ========================================================================== *
 * 4. "CONTAINER" NEVER RENDERS
 * ========================================================================== */

test.describe("Load Balancers create — TLS: no Octavia field-name leakage (mock)", () => {
  test("the word “container” appears nowhere in the create wizard or the import dialog, despite the wire fields using it", async ({
    page,
  }) => {
    await gotoCreate(page, { secrets: [preseededSecret()] });

    await section(page, "lb").getByLabel("Name").fill("lb-tls-copy-check");
    await setTerminatedHttps(page);
    // Anchored, for the reason this file's own POST-body test states:
    // "Import a certificate" also contains "certificate", and `getByLabel`
    // matches case-insensitively on a substring. The field's accessible name
    // STARTS with "Certificate"; the import trigger's does not. Unanchored,
    // the client-CA picker's empty state — whose Import control carries that
    // same label — makes the match a strict-mode violation once it renders.
    await expect(
      section(page, "listener").getByRole("button", { name: /^Certificate/ }),
    ).toBeVisible();

    // Scoped to the create form's `<main>`, never the whole page — the
    // console's own nav carries an UNRELATED "Secret Containers" link
    // (Barbican's list screen, a different resource) that would otherwise
    // false-positive this check on every page in the app.
    await expect(page.locator("main").getByText(/container/i)).toHaveCount(0);

    await defaultCertImportTrigger(page).click();
    const dlg = importDialog(page);
    await expect(dlg).toBeVisible();
    await expect(dlg.getByText(/container/i)).toHaveCount(0);
  });
});
