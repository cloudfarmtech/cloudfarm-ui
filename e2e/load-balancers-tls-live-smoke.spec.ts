/**
 * Live, MUTATING smoke for TLS termination on the Load Balancers (Octavia) create screen, through
 * Barbican for the certificate. It needs the live backend, is opt-in, and never mutates production.
 *
 * It follows the mutating leg of `load-balancers-create-live-smoke.spec.ts`:
 *
 *   - Double-gated: `LIVE_SMOKE=1` alone only unlocks a read-only leg (none exists in this file;
 *     every test here mutates). A second flag, `LIVE_CREATE_LB_TLS=1`, is required on top, so a
 *     plain `LIVE_SMOKE=1` run of the whole live suite never creates a real amphora and a real
 *     Barbican secret.
 *   - Built through the real app code path (the actual create form, the actual
 *     `ImportCertificateDialog`, the actual launcher), never a hand-crafted request. The point of
 *     a live leg is to confirm that real Octavia and Barbican accept the shape the mock only
 *     assumes.
 *   - Always cleans up in a `finally`: it cascade-deletes the load balancer with retries (a DELETE
 *     issued while any node is still PENDING_* answers 409 for the whole tree), then deletes the
 *     imported Barbican secret. Cleanup runs even when an assertion above it throws.
 *
 * Point `LIVE_CREATE_LB_TLS=1` only at a disposable environment.
 *
 *   PORT=3100 pnpm dev --port 3100
 *   LIVE_SMOKE=1 LIVE_CREATE_LB_TLS=1 E2E_BASE_URL=http://localhost:3100 \
 *     pnpm exec playwright test load-balancers-tls-live-smoke.spec.ts
 *
 * Region note: the login uses the region in `LIVE_REGION` (required).
 *
 * PKCS12 fixture note: the plain recipe
 *   `openssl pkcs12 -export -inkey key.pem -in cert.pem -out bundle.p12 -passout pass:`
 * is what an operator actually produces, and it is what this live smoke uses
 * (`lb-tls-fixture-encrypted.p12`, a synthetic bundle built from a throwaway key). On OpenSSL
 * >= 3.0 that command encrypts the SafeContents (PBES2/AES-256-CBC) and individually shrouds the
 * key bag even though the password given is empty. Octavia's own
 * `cryptography.pkcs12.load_pkcs12(bytes, None)` opens that shape, which is what this live leg
 * confirms against the real service.
 * `parsePkcs12()` accepts it too. A second fixture (`lb-tls-fixture.p12`, truly unencrypted, built
 * with `-keypbe NONE -certpbe NONE -macalg sha256` added) is a synthetic reference shape and is
 * not used here. See the mocked spec's header for both fixtures.
 */
import fs from "node:fs";
import path from "node:path";
import { test, expect, type Page, type Locator } from "@playwright/test";
import { assertLiveCredentials } from "./fixtures/live-env";

/** Every accordion section renders as `<section id="grp-{id}">` (CreateShell). */
function section(page: Page, id: "lb" | "listener" | "pool" | "member" | "hm"): Locator {
  return page.locator(`#grp-${id}`);
}

const LIVE = process.env.LIVE_SMOKE === "1";
const LIVE_REGION = process.env.LIVE_REGION ?? "";
const LIVE_USERNAME = process.env.LIVE_USERNAME ?? "";
const LIVE_PASSWORD = process.env.LIVE_PASSWORD ?? "";
const CREATE_LB_TLS = LIVE && process.env.LIVE_CREATE_LB_TLS === "1";

const P12_FIXTURE = path.join(__dirname, "fixtures/files/lb-tls-fixture-encrypted.p12");
const FIXTURE_CN = "lb-tls.fixture.test";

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

/** Read the app's own auth artifacts out of the live page so cleanup/poll can
 *  issue direct API calls through the SAME proxied, authenticated session.
 *
 *  Same convention as `load-balancers-create-live-smoke.spec.ts`: the
 *  browser holds no readable Keystone token — it lives in an HttpOnly
 *  `cloudfarm.token` cookie (`Path=/api`). `page.request` shares the browsing
 *  context's cookie jar (HttpOnly only blocks page-script/`document.cookie`
 *  access, not the network layer), and `catalog.octavia`/`catalog.barbican`
 *  are SAME-ORIGIN proxied bases, so no `X-Auth-Token` header is built here —
 *  the proxy mints it server-side from the cookie. `crossSiteRejection`
 *  (`src/lib/server/session-cookie.ts`) does not treat a request with neither
 *  `Origin` nor `Sec-Fetch-Site` — what `page.request` sends — as foreign.
 *
 *  This function also asserts that, after a real login, the token is absent
 *  from JS-readable storage and the cookie the server set instead is
 *  `HttpOnly`. */
async function readLiveAuth(
  page: Page,
): Promise<{ octaviaBase: string; barbicanBase: string }> {
  const leaked = await page.evaluate(() => window.localStorage.getItem("cloudfarm.keystone_token"));
  if (leaked) throw new Error("raw keystone token leaked into localStorage after live login");
  const tokenCookie = (await page.context().cookies()).find((c) => c.name === "cloudfarm.token");
  if (!tokenCookie) throw new Error("no cloudfarm.token cookie after live login");
  if (!tokenCookie.httpOnly) throw new Error("cloudfarm.token cookie is not HttpOnly");

  const catalog = await page.evaluate(() => {
    const raw = window.localStorage.getItem("cloudfarm.catalog");
    return raw ? (JSON.parse(raw) as Record<string, string>) : null;
  });
  if (!catalog?.octavia) throw new Error("no octavia entry in the live service catalog");
  if (!catalog?.barbican) throw new Error("no barbican entry in the live service catalog");
  return { octaviaBase: `${catalog.octavia}/v2`, barbicanBase: `${catalog.barbican}/v1` };
}

async function getLiveLb(
  page: Page,
  octaviaBase: string,
  id: string,
): Promise<{ status: number; body: unknown }> {
  const res = await page.request.get(`${octaviaBase}/lbaas/loadbalancers/${id}`);
  return { status: res.status(), body: await res.json().catch(() => null) };
}

/** Cascade-delete with retries — a DELETE issued while the LB is still
 *  PENDING_* answers 409; same retry budget as the sibling MUTATING leg,
 *  since an amphora can still be settling well past the poll deadline. */
async function cascadeDeleteWithRetry(
  page: Page,
  octaviaBase: string,
  id: string,
): Promise<{ finalStatus: number; attempts: number }> {
  const MAX_ATTEMPTS = 24;
  let lastStatus = 0;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const res = await page.request.delete(`${octaviaBase}/lbaas/loadbalancers/${id}?cascade=true`);
    lastStatus = res.status();
    // eslint-disable-next-line no-console
    console.log(`[live-smoke MUTATE] cleanup DELETE loadbalancer attempt ${attempt} → HTTP ${lastStatus}`);
    if (lastStatus === 202 || lastStatus === 204 || lastStatus === 404) {
      return { finalStatus: lastStatus, attempts: attempt };
    }
    if (lastStatus === 409) {
      await new Promise((r) => setTimeout(r, 20_000));
      continue;
    }
    return { finalStatus: lastStatus, attempts: attempt };
  }
  return { finalStatus: lastStatus, attempts: MAX_ATTEMPTS };
}

/** `DELETE /v1/secrets/{id}` is SYNCHRONOUS on Barbican — one attempt is
 *  enough (no PENDING_* lock exists for a secret the way it does for an LB
 *  tree), but the cascade-delete above must complete FIRST: Octavia holds its
 *  own reference to the secret while the listener exists, and deleting it out
 *  from under a still-live listener is not a scenario this smoke needs to
 *  prove. */
async function deleteLiveSecret(
  page: Page,
  barbicanBase: string,
  secretId: string,
): Promise<number> {
  const res = await page.request.delete(`${barbicanBase}/secrets/${secretId}`);
  // eslint-disable-next-line no-console
  console.log(`[live-smoke MUTATE] cleanup DELETE secret ${secretId} → HTTP ${res.status()}`);
  return res.status();
}

test.describe("Live smoke — Load Balancers TLS termination MUTATING (disposable environment only)", () => {
  test.skip(
    !CREATE_LB_TLS,
    "LIVE_SMOKE=1 AND LIVE_CREATE_LB_TLS=1 both required — this leg creates a real amphora load balancer AND a real Barbican secret",
  );

  test("import a real .p12, attach it to a TERMINATED_HTTPS listener, reach ACTIVE, then cascade-delete the load balancer and the secret", async ({
    page,
  }) => {
    // Amphora provisioning + the extended cleanup-delete retry budget can
    // together exceed 15 minutes — same budget as the sibling nested-POST
    // MUTATING leg.
    test.setTimeout(20 * 60_000);

    expect(fs.existsSync(P12_FIXTURE), `fixture .p12 missing at ${P12_FIXTURE}`).toBe(true);

    let importStatus: number | null = null;
    let importResponseBody: unknown = null;
    let createStatus: number | null = null;
    let createRequestBody: unknown = null;
    let createResponseBody: unknown = null;

    page.on("response", async (res) => {
      const req = res.request();
      const p = new URL(res.url()).pathname;
      if (req.method() === "POST" && /\/barbican\/v1\/secrets$/.test(p)) {
        importStatus = res.status();
        importResponseBody = await res.json().catch(() => null);
      }
      if (req.method() === "POST" && /\/lbaas\/loadbalancers$/.test(p)) {
        createStatus = res.status();
        try {
          createRequestBody = req.postDataJSON();
        } catch {
          /* ignore */
        }
        createResponseBody = await res.json().catch(() => null);
      }
    });

    const lbName = `zz-e2e-tls-smoke-${Date.now()}`;

    // A real Barbican secret exists from the
    // moment the import POST succeeds — well before the load balancer create
    // POST is even attempted. `secretRef`/`id` are declared OUTSIDE this
    // `try` and assigned (not `const`-declared inside it) the instant each
    // resource is confirmed created, so the `finally` below can see and clean
    // up whichever ones actually got made, however far execution got before
    // throwing — including a failure between the import and the create.
    let secretRef: string | undefined;
    let secretName = "";
    let id: string | undefined;

    try {
      await liveLogin(page);
      await page.goto("/load-balancers/new");
      await expect(page.getByRole("heading", { name: "Create Load Balancer" })).toBeVisible({
        timeout: 20_000,
      });

      await section(page, "lb").getByLabel("Name").fill(lbName);

      // A real live VIP — auto-seeded to the first live network + subnet, same
      // as the sibling nested-POST leg.
      const networkSelect = section(page, "lb").getByLabel("Network");
      await expect(networkSelect).toBeVisible({ timeout: 20_000 });
      expect(
        await networkSelect.locator("option").count(),
        "no live network with a subnet in the disposable environment to pick a VIP from",
      ).toBeGreaterThan(0);

      // Provider — explicit Amphora: TERMINATED_HTTPS is amphora-only, OVN
      // takes TCP/UDP/SCTP only (upstream source; not observed).
      const amphoraCard = page.getByRole("radio", { name: "Amphora" });
      if (await amphoraCard.count()) await amphoraCard.click();

      // Listener — TERMINATED_HTTPS.
      await section(page, "listener").getByLabel("Name").fill(`${lbName}-listener`);
      await section(page, "listener").getByLabel("Listener protocol").selectOption("TERMINATED_HTTPS");

      // Import a REAL .p12 from inside the listener step — never a hand-crafted
      // Barbican write, so this proves the actual `ImportCertificateDialog` +
      // `useImportCertificate` path against the live secret store.
      await section(page, "listener")
        .getByRole("group", { name: "TLS" })
        .getByRole("button", { name: "Import a certificate" })
        .first()
        .click();
      const importDlg = page.getByRole("dialog", { name: "Import certificate" });
      await expect(importDlg).toBeVisible();
      await importDlg.getByLabel("Bundle").setInputFiles(P12_FIXTURE);
      // The preview reads the real bundle — proves the live parse path, not
      // just that a file was attached.
      await expect(importDlg.getByText(FIXTURE_CN, { exact: true })).toBeVisible({ timeout: 15_000 });
      secretName = `${lbName}-cert`;
      await importDlg.getByLabel("Name").fill(secretName);
      await importDlg.getByRole("button", { name: "Import", exact: true }).click();
      await expect(importDlg).toBeHidden({ timeout: 20_000 });

      await expect.poll(() => importStatus !== null, { timeout: 20_000 }).toBeTruthy();
      // eslint-disable-next-line no-console
      console.log(`[live-smoke MUTATE] POST /v1/secrets → HTTP ${importStatus}: ${JSON.stringify(importResponseBody)}`);
      expect(
        importStatus,
        `Barbican rejected the certificate import — response: ${JSON.stringify(importResponseBody)}`,
      ).toBeLessThan(400);
      // ASSIGNED THE MOMENT it is known — from here on, the `finally` below
      // owns this secret regardless of what throws next.
      secretRef = (importResponseBody as { secret_ref?: string } | null)?.secret_ref;
      expect(secretRef, "201 response carried no secret_ref").toBeTruthy();

      // Found already selected in the field that opened the dialog.
      await expect(section(page, "listener").getByLabel("Certificate")).toHaveValue(FIXTURE_CN, {
        timeout: 15_000,
      });

      // Pool — required Name; leave the defaults.
      await section(page, "pool").getByLabel("Name").fill(`${lbName}-pool`);

      // One member — a syntactically valid throwaway backend.
      await section(page, "member").getByRole("button", { name: "Add member" }).click();
      await section(page, "member").getByLabel("Member 1 address").fill("10.0.0.101");
      await section(page, "member").getByLabel("Member 1 port").fill("80");

      await page.getByRole("button", { name: "Create load balancer" }).click();

      // The real launcher navigates away IMMEDIATELY — the POST fires after nav.
      await page.waitForURL("**/load-balancers", { timeout: 20_000 });
      await expect.poll(() => createStatus !== null, { timeout: 20_000 }).toBeTruthy();

      // eslint-disable-next-line no-console
      console.log(`[live-smoke MUTATE] request body: ${JSON.stringify(createRequestBody)}`);
      // eslint-disable-next-line no-console
      console.log(`[live-smoke MUTATE] POST /v2/lbaas/loadbalancers → HTTP ${createStatus}`);
      // eslint-disable-next-line no-console
      console.log(`[live-smoke MUTATE] response body: ${JSON.stringify(createResponseBody)}`);

      expect(
        createStatus,
        `Octavia rejected the TERMINATED_HTTPS create — fault: ${JSON.stringify(createResponseBody)}`,
      ).toBeLessThan(400);

      // THE WIRE CONTRACT — verbatim, never rewritten.
      const createdLoadBalancerRequest = (
        createRequestBody as { loadbalancer?: Record<string, unknown> } | null
      )?.loadbalancer;
      const listeners = (createdLoadBalancerRequest?.listeners ?? []) as Array<Record<string, unknown>>;
      expect(listeners.length, "nested listener missing from the create request").toBeGreaterThan(0);
      expect(listeners[0]?.protocol).toBe("TERMINATED_HTTPS");
      expect(listeners[0]?.default_tls_container_ref).toBe(secretRef);

      const createdId = (createResponseBody as { loadbalancer?: { id?: string } } | null)?.loadbalancer
        ?.id;
      expect(createdId, "201/202 response carried no loadbalancer.id").toBeTruthy();
      // ASSIGNED THE MOMENT it is known — same reasoning as `secretRef` above.
      id = createdId!;

      const { octaviaBase } = await readLiveAuth(page);

      // Certificate validation is SYNCHRONOUS (upstream source; not observed) — a bad ref
      // would already have failed the create call above, never a
      // PENDING_UPDATE → ERROR transition, so this poll only needs to watch
      // ordinary amphora provisioning.
      let provisioningStatus = "PENDING_CREATE";
      const deadline = Date.now() + 8 * 60_000;
      while (provisioningStatus.startsWith("PENDING_") && Date.now() < deadline) {
        const { status, body } = await getLiveLb(page, octaviaBase, id);
        const lb = (body as { loadbalancer?: { provisioning_status?: string } } | null)?.loadbalancer;
        provisioningStatus = lb?.provisioning_status ?? provisioningStatus;
        // eslint-disable-next-line no-console
        console.log(`[live-smoke MUTATE] poll GET .../loadbalancers/${id} → HTTP ${status}, provisioning_status=${provisioningStatus}`);
        if (provisioningStatus.startsWith("PENDING_")) await new Promise((r) => setTimeout(r, 10_000));
      }
      // eslint-disable-next-line no-console
      console.log(`[live-smoke MUTATE] FINAL provisioning_status: ${provisioningStatus}`);

      expect(provisioningStatus, "did not settle to ACTIVE within the poll deadline").toBe("ACTIVE");
    } finally {
      // MANDATORY — always attempt cleanup, even if an assertion above threw,
      // however early. `id`/`secretRef` may be `undefined` here if execution
      // never got that far — each branch below is a no-op in that case.
      //
      // The two cleanups are ISOLATED from each other. A thrown error from
      // `page.request.delete` itself (a network failure, not merely a non-2xx
      // status — that path is already handled inside
      // `cascadeDeleteWithRetry`/`deleteLiveSecret`) would otherwise cancel
      // whichever cleanup ran second, silently leaking it. Each step has its
      // own `try`/`catch`, and a caught failure is LOGGED PLAINLY — a leaked
      // load balancer blocks the next run; a leaked secret is quieter but
      // just as real, and neither may fail silently.
      //
      // ORDER MATTERS when both succeed cleanly: the load balancer (and its
      // listener, which still references the secret) goes first, THEN the
      // secret — reversing this order risks deleting a secret Octavia's tree
      // still points at. Isolation does not change that preferred order; it
      // only stops one FAILURE from blocking the other attempt.
      if (id) {
        try {
          const { octaviaBase } = await readLiveAuth(page);
          const { finalStatus: lbFinalStatus, attempts } = await cascadeDeleteWithRetry(
            page,
            octaviaBase,
            id,
          );
          // eslint-disable-next-line no-console
          console.log(
            `[live-smoke MUTATE] load balancer cleanup settled: HTTP ${lbFinalStatus} after ${attempts} attempt(s) — ` +
              (lbFinalStatus === 202 || lbFinalStatus === 204 || lbFinalStatus === 404
                ? `LB ${id} (${lbName}) is gone/deleting.`
                : `MANUAL CLEANUP MAY BE NEEDED — LB ${id} (${lbName}) did not confirm deleted.`),
          );
        } catch (err) {
          // eslint-disable-next-line no-console
          console.log(
            `[live-smoke MUTATE] MANUAL CLEANUP MAY BE NEEDED — load balancer ${id} (${lbName}) cleanup THREW (not merely a bad status): ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      } else {
        // eslint-disable-next-line no-console
        console.log(
          "[live-smoke MUTATE] no load balancer id was ever captured — nothing to clean up on Octavia's side.",
        );
      }

      if (secretRef) {
        try {
          const { barbicanBase } = await readLiveAuth(page);
          const secretIdFromRef = secretRef.split("/").pop();
          if (!secretIdFromRef) {
            throw new Error(`could not parse a secret id out of secret_ref ${secretRef}`);
          }
          const secretFinalStatus = await deleteLiveSecret(page, barbicanBase, secretIdFromRef);
          // eslint-disable-next-line no-console
          console.log(
            secretFinalStatus === 204 || secretFinalStatus === 404
              ? `[live-smoke MUTATE] secret ${secretIdFromRef} (${secretName}) is gone.`
              : `[live-smoke MUTATE] MANUAL CLEANUP MAY BE NEEDED — secret ${secretIdFromRef} (${secretName}) did not confirm deleted (HTTP ${secretFinalStatus}).`,
          );
        } catch (err) {
          // eslint-disable-next-line no-console
          console.log(
            `[live-smoke MUTATE] MANUAL CLEANUP MAY BE NEEDED — secret_ref ${secretRef} (${secretName}) cleanup THREW (not merely a bad status): ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      } else {
        // eslint-disable-next-line no-console
        console.log(
          "[live-smoke MUTATE] no secret_ref was ever captured — nothing to clean up on Barbican's side.",
        );
      }
    }
  });
});
