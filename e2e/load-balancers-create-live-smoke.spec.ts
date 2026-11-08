/**
 * Live smoke for the Load Balancers (Octavia) CREATE screen (`/load-balancers/new`) against the
 * real skyline-apiserver + OpenStack proxy behind the same-origin dev server. Needs the live
 * backend, is opt-in and never mutates production.
 *
 * The VIP source is a Network/Port SegmentedControl (Network mode: Network + dependent Subnet
 * selects; Port mode: a Port select); the health-monitor opt-in is an "Add …"/"Skip for now"
 * tab that defaults to "Add"; Listener and Pool each have a required Name field; the submit CTA
 * reads "Create load balancer".
 *
 * ISOLATED from the hermetic mock suite (no `page.route`): runs ONLY when `LIVE_SMOKE=1`, so a
 * plain `pnpm e2e` never contacts a backend. Run it like the other live smokes:
 *
 *   PORT=3100 pnpm dev --port 3100
 *   LIVE_SMOKE=1 E2E_BASE_URL=http://localhost:3100 \
 *     pnpm exec playwright test load-balancers-create-live-smoke.spec.ts
 *
 * What the RUNNABLE (non-mutating) test proves: with a real authenticated session, the create
 * form mounts and its pickers wire to live reads — `GET /v2.0/networks` + `GET /v2.0/subnets`
 * (Neutron) populate the VIP Network/Subnet selects (or the empty-precondition block renders
 * if the cloud has none), and `GET /v2/lbaas/providers` (Octavia) drives the provider card
 * set. This is READ ONLY — it never submits.
 *
 * The riskiest shape — the single nested `POST /v2/lbaas/loadbalancers` graph
 * (listeners[].default_pool.{members[],healthmonitor}) — is gated behind `LIVE_CREATE_LB=1`
 * (in ADDITION to `LIVE_SMOKE=1`) and is not run by default, mirroring the opt-in posture of
 * every sibling create-live-smoke (`images-create-live-smoke.spec.ts`,
 * `servers-create-live-smoke.spec.ts`). It is the one leg in the e2e suite that mutates a live
 * cloud, so point it at a disposable environment only. It goes through the REAL app code path
 * (the actual create form + the real `createLoadBalancer`/launcher/assembler), never a
 * hand-crafted request. It builds a small but representative tree (1 listener HTTP:80 →
 * default_pool ROUND_ROBIN → 1 member → 1 HTTP health monitor) on provider `amphora` — a
 * minutes-long, VM-spawning, quota-consuming write — polls to a terminal `provisioning_status`,
 * reads the status tree to confirm every nested child actually landed (not silently dropped),
 * and ALWAYS cascade-deletes in a `finally` (with retries if the delete races a
 * still-PENDING_CREATE 409-lock). Opt in deliberately:
 *
 *   LIVE_SMOKE=1 LIVE_CREATE_LB=1 E2E_BASE_URL=http://localhost:3000 \
 *     pnpm exec playwright test load-balancers-create-live-smoke.spec.ts --grep "nested POST"
 *
 * The nested-POST body shape and every outcome (success settle, Octavia 400 fault, poll-ERROR)
 * are ALSO fully proven on the hermetic mock (`load-balancers-create.spec.ts`) — this live leg
 * is the end-to-end confirmation that real Octavia accepts the shape the mock only assumes.
 *
 * Octavia requires child names on a "fully populated" (nested) create, so the assembler derives
 * `default_pool.name` and `listeners[].name` from the LB name (`buildPool()`/`buildListener()`
 * in `src/app/[type]/new/_lib/lb-create-body.ts`). A throwaway member address has nothing
 * listening, so the health monitor reports the pool and member `operating_status` as ERROR; the
 * test asserts on `provisioning_status` and the status tree only.
 */
import { test, expect, type Page, type Locator } from "@playwright/test";
import { assertLiveCredentials } from "./fixtures/live-env";

/** Every accordion section renders as `<section id="grp-{id}">` (CreateShell)
 *  — Name repeats across LB/Listener/Pool, so scope by section. */
function section(page: Page, id: "lb" | "listener" | "pool" | "member" | "hm"): Locator {
  return page.locator(`#grp-${id}`);
}

const LIVE = process.env.LIVE_SMOKE === "1";
const LIVE_REGION = process.env.LIVE_REGION ?? "";
const LIVE_USERNAME = process.env.LIVE_USERNAME ?? "";
const LIVE_PASSWORD = process.env.LIVE_PASSWORD ?? "";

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

test.describe("Live smoke — Load Balancers create (read-only)", () => {
  test.skip(
    !LIVE,
    "LIVE_SMOKE!=1 — live backend smoke is opt-in (keeps the mock suite hermetic)",
  );

  test("the create form mounts and its pickers wire to live Neutron networks/subnets + live Octavia providers", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });

    // Observe the live provider-driver discovery so the run can report it.
    const providers: string[] = [];
    page.on("response", async (res) => {
      if (/\/lbaas\/providers(\?|$)/.test(new URL(res.url()).pathname) && res.ok()) {
        try {
          const body = (await res.json()) as { providers?: Array<{ name?: string }> };
          for (const p of body.providers ?? []) if (p.name) providers.push(p.name);
        } catch {
          /* non-JSON — ignore */
        }
      }
    });

    await liveLogin(page);
    await page.goto("/load-balancers/new");

    await expect(page.getByRole("heading", { name: "Create Load Balancer" })).toBeVisible({
      timeout: 20_000,
    });

    // VIP source precondition — defaults to Network mode. EITHER a real live
    // Network+Subnet picker OR the honest empty-precondition block ("Go to
    // Networks"), never a dead/crashed control.
    const networkSelect = section(page, "lb").getByLabel("Network");
    const emptyBlock = page.getByText(
      "No networks with a subnet are available for a virtual IP. Create a network and subnet first.",
    );
    await expect(networkSelect.or(emptyBlock)).toBeVisible({ timeout: 20_000 });
    const hasNetworks = await networkSelect.isVisible();
    if (hasNetworks) {
      const optionCount = await networkSelect.locator("option").count();
      expect(optionCount).toBeGreaterThan(0);
      const subnetSelect = section(page, "lb").getByLabel("Subnet");
      await expect(subnetSelect).toBeVisible();
      expect(await subnetSelect.locator("option").count()).toBeGreaterThan(0);
    } else {
      await expect(page.getByRole("link", { name: "Go to Networks" })).toHaveAttribute(
        "href",
        "/networks",
      );
    }

    // Provider master switch — at least one live driver card renders (the hook defaults to
    // ["amphora"] while loading/empty, so this is never literally absent, but confirm the live
    // discovery call actually fired). The cloud may expose one or both drivers — count, don't
    // assume.
    const providerCardCount = await page.getByRole("radio").count();
    expect(providerCardCount).toBeGreaterThan(0);

    await expect
      .poll(() => providers.length > 0, { timeout: 15_000 })
      .toBeTruthy();
    // eslint-disable-next-line no-console
    console.log(
      `[live-smoke] GET /v2/lbaas/providers: ${providers.length ? providers.join(", ") : "(not observed)"}; ` +
        `VIP network precondition: ${hasNetworks ? "ready" : "empty (Go to Networks shown)"}`,
    );

    expect(errors, errors.join("\n")).toHaveLength(0);
  });

});

/* ========================================================================== *
 * The real nested POST, MUTATING, on a disposable environment. Double-gated: LIVE_SMOKE=1 AND
 * LIVE_CREATE_LB=1.
 * ========================================================================== */

const CREATE_LB = LIVE && process.env.LIVE_CREATE_LB === "1";

/** Read the app's own auth artifacts out of the live page so cleanup/poll can issue direct API
 *  calls through the SAME proxied, authenticated session.
 *
 *  The browser holds no readable Keystone token — it lives in an HttpOnly `cloudfarm.token`
 *  cookie (`Path=/api`) page script cannot see. `page.request` shares the browsing context's
 *  cookie jar (including HttpOnly cookies — that restriction is a page-script/`document.cookie`
 *  rule, not a network-layer one), and `catalog.octavia` is the SAME-ORIGIN proxied base
 *  (`/api/openstack/<region>/octavia`, see `persistSession` in `src/lib/auth.ts`), so every
 *  call below authenticates without building an `X-Auth-Token` header by hand — the proxy mints
 *  it server-side from the cookie. A request with neither `Origin` nor `Sec-Fetch-Site` — which
 *  is what `page.request` sends — falls through `isForeignInitiator`
 *  (`src/lib/server/session-cookie.ts`) as NOT foreign (only a mismatched `Origin` is rejected),
 *  so the `crossSiteRejection` gate does not 403 a `page.request` call.
 *
 *  This function also carries the one assertion in this file that a REAL live login keeps the
 *  token out of JS-readable storage and sets the `cloudfarm.token` cookie as `HttpOnly`. */
async function readLiveAuth(page: Page): Promise<{ octaviaBase: string }> {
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
  return { octaviaBase: `${catalog.octavia}/v2` };
}

async function getLiveLb(
  page: Page,
  octaviaBase: string,
  id: string,
): Promise<{ status: number; body: unknown }> {
  const res = await page.request.get(`${octaviaBase}/lbaas/loadbalancers/${id}`);
  return { status: res.status(), body: await res.json().catch(() => null) };
}

async function getLiveLbStatusTree(
  page: Page,
  octaviaBase: string,
  id: string,
): Promise<{ status: number; body: unknown }> {
  const res = await page.request.get(`${octaviaBase}/lbaas/loadbalancers/${id}/status`);
  return { status: res.status(), body: await res.json().catch(() => null) };
}

/** Cascade-delete with retries — a DELETE issued while the LB is still
 *  PENDING_CREATE/PENDING_UPDATE 409-locks; a real Amphora LB can still be settling seconds
 *  after our poll gives up, so retry instead of leaving an orphan. */
async function cascadeDeleteWithRetry(
  page: Page,
  octaviaBase: string,
  id: string,
): Promise<{ finalStatus: number; attempts: number }> {
  // Amphora provisioning can still be finishing well past our primary poll deadline — 24
  // attempts × 20s ≈ 8 more minutes of retry budget, so a slow amphora boot doesn't leave a
  // live orphan just because the delete raced a still-PENDING_CREATE 409-lock.
  const MAX_ATTEMPTS = 24;
  let lastStatus = 0;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const res = await page.request.delete(`${octaviaBase}/lbaas/loadbalancers/${id}?cascade=true`);
    lastStatus = res.status();
    // eslint-disable-next-line no-console
    console.log(`[live-smoke MUTATE] cleanup DELETE attempt ${attempt} → HTTP ${lastStatus}`);
    if (lastStatus === 202 || lastStatus === 204 || lastStatus === 404) {
      return { finalStatus: lastStatus, attempts: attempt };
    }
    if (lastStatus === 409) {
      await new Promise((r) => setTimeout(r, 20_000));
      continue;
    }
    // Unexpected status — stop retrying, surface it.
    return { finalStatus: lastStatus, attempts: attempt };
  }
  return { finalStatus: lastStatus, attempts: MAX_ATTEMPTS };
}

test.describe("Live smoke — Load Balancers create MUTATING (opt-in, disposable environment)", () => {
  test.skip(
    !CREATE_LB,
    "LIVE_SMOKE=1 AND LIVE_CREATE_LB=1 both required — this leg creates + deletes a real Octavia load balancer",
  );

  test("live nested POST /v2/lbaas/loadbalancers (listener+pool+members+HM) is accepted, the status tree carries every nested child, then cascade-deletes cleanly", async ({
    page,
  }) => {
    // Amphora provisioning + the extended cleanup-delete retry budget
    // (cascadeDeleteWithRetry can itself run ~8 more minutes past the
    // primary poll deadline) together can exceed 15 minutes.
    test.setTimeout(20 * 60_000);

    let createStatus: number | null = null;
    let createResponseBody: unknown = null;
    let createRequestBody: unknown = null;
    page.on("response", async (res) => {
      const req = res.request();
      if (req.method() === "POST" && /\/lbaas\/loadbalancers$/.test(new URL(res.url()).pathname)) {
        createStatus = res.status();
        try {
          createRequestBody = req.postDataJSON();
        } catch {
          /* ignore */
        }
        try {
          createResponseBody = await res.json();
        } catch {
          /* ignore (empty/non-JSON body) */
        }
      }
    });

    await liveLogin(page);
    await page.goto("/load-balancers/new");
    await expect(page.getByRole("heading", { name: "Create Load Balancer" })).toBeVisible({
      timeout: 20_000,
    });

    const lbName = `zz-e2e-nested-post-smoke-${Date.now()}`;
    await section(page, "lb").getByLabel("Name").fill(lbName);

    // A real live VIP — defaults to Network mode, auto-seeded to the first live network + its
    // first subnet (the read-only smoke above checks the same pickers; this run confirms the
    // seed lands on a real subnet).
    const networkSelect = section(page, "lb").getByLabel("Network");
    await expect(networkSelect).toBeVisible({ timeout: 20_000 });
    const networkOptionCount = await networkSelect.locator("option").count();
    expect(networkOptionCount, "no live network with a subnet to pick a VIP from").toBeGreaterThan(0);
    const subnetSelect = section(page, "lb").getByLabel("Subnet");
    await expect(subnetSelect).toBeVisible();
    expect(await subnetSelect.locator("option").count()).toBeGreaterThan(0);

    // Provider — explicit Amphora (the representative, full-featured path;
    // OVN's reduced field set is already proven on the mock matrix).
    const amphoraCard = page.getByRole("radio", { name: "Amphora" });
    if (await amphoraCard.count()) await amphoraCard.click();

    // Listener — required Name field; leave the default HTTP:80.
    await section(page, "listener").getByLabel("Name").fill(`${lbName}-listener`);
    // Pool — required Name field; leave the default ROUND_ROBIN.
    await section(page, "pool").getByLabel("Name").fill(`${lbName}-pool`);

    // One member — a syntactically valid throwaway backend (Octavia does not
    // validate reachability at create time).
    await section(page, "member").getByRole("button", { name: "Add member" }).click();
    await section(page, "member").getByLabel("Member 1 address").fill("10.0.0.101");
    await section(page, "member").getByLabel("Member 1 port").fill("80");

    // Health monitor — the "Add …"/"Skip for now" toggle defaults to "Add", so no click is
    // needed; leave the defaults (delay 5 / timeout 3 / retries 3 / GET / / 200).
    await expect(section(page, "hm").getByRole("tab", { name: "Add a health monitor" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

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

    // A 4xx here means the nested single-POST shape is REJECTED by real Octavia — the fault is
    // captured verbatim (already logged above) and this assertion fails loudly.
    expect(
      createStatus,
      `Octavia rejected the nested POST — fault: ${JSON.stringify(createResponseBody)}`,
    ).toBeLessThan(400);

    const createdId = (createResponseBody as { loadbalancer?: { id?: string } } | null)?.loadbalancer?.id;
    expect(createdId, "201/202 response carried no loadbalancer.id").toBeTruthy();
    const id = createdId!;

    try {
      const { octaviaBase } = await readLiveAuth(page);

      // Poll to a terminal provisioning_status (same predicate the real app's
      // pollUntilReady uses: leaves PENDING_CREATE).
      let provisioningStatus = "PENDING_CREATE";
      const deadline = Date.now() + 8 * 60_000;
      while (provisioningStatus === "PENDING_CREATE" && Date.now() < deadline) {
        const { status, body } = await getLiveLb(page, octaviaBase, id);
        const lb = (body as { loadbalancer?: { provisioning_status?: string } } | null)?.loadbalancer;
        provisioningStatus = lb?.provisioning_status ?? provisioningStatus;
        // eslint-disable-next-line no-console
        console.log(`[live-smoke MUTATE] poll GET .../loadbalancers/${id} → HTTP ${status}, provisioning_status=${provisioningStatus}`);
        if (provisioningStatus === "PENDING_CREATE") await new Promise((r) => setTimeout(r, 10_000));
      }
      // eslint-disable-next-line no-console
      console.log(`[live-smoke MUTATE] FINAL provisioning_status: ${provisioningStatus}`);

      // The status tree — the actual proof the nested children landed (not
      // silently dropped by the single-POST call).
      const { status: treeStatus, body: treeBody } = await getLiveLbStatusTree(page, octaviaBase, id);
      // eslint-disable-next-line no-console
      console.log(`[live-smoke MUTATE] GET .../status → HTTP ${treeStatus}: ${JSON.stringify(treeBody)}`);

      const treeLb = (
        treeBody as { statuses?: { loadbalancer?: { listeners?: unknown[] } } } | null
      )?.statuses?.loadbalancer;
      const listeners = (treeLb?.listeners ?? []) as Array<{
        pools?: Array<{ members?: unknown[]; health_monitor?: unknown }>;
      }>;
      expect(listeners.length, "nested listener missing from the status tree").toBeGreaterThan(0);
      const pools = listeners[0]?.pools ?? [];
      expect(pools.length, "nested default_pool missing from the status tree").toBeGreaterThan(0);
      expect(pools[0]?.members?.length ?? 0, "nested member missing from the status tree").toBeGreaterThan(0);
      expect(pools[0]?.health_monitor, "nested health monitor missing from the status tree").toBeTruthy();

      expect(provisioningStatus, "did not settle to ACTIVE within the poll deadline").toBe("ACTIVE");
    } finally {
      // MANDATORY — always attempt cleanup, even if an assertion above threw.
      const { octaviaBase } = await readLiveAuth(page);
      const { finalStatus, attempts } = await cascadeDeleteWithRetry(page, octaviaBase, id);
      // eslint-disable-next-line no-console
      console.log(
        `[live-smoke MUTATE] cleanup settled: HTTP ${finalStatus} after ${attempts} attempt(s) — ` +
          // 202 (Accepted, async teardown) / 204 (No Content) / 404 (already gone) are all
          // success; cascadeDeleteWithRetry treats all three as terminal-success (see its own
          // status check).
          (finalStatus === 202 || finalStatus === 204 || finalStatus === 404
            ? `LB ${id} (${lbName}) is gone/deleting.`
            : `MANUAL CLEANUP MAY BE NEEDED — LB ${id} (${lbName}) did not confirm deleted.`),
      );
    }
  });
});
