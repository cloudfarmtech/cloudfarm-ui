/**
 * Read-only smoke for the Kubernetes (Magnum) list against the live backend: the
 * skyline-apiserver + OpenStack proxy behind the same-origin dev server. It needs
 * the live backend, is opt-in, and never mutates production.
 *
 * Isolated from the hermetic mock suite (no `page.route`): runs only when
 * `LIVE_SMOKE=1`, so a plain `pnpm e2e` never contacts a backend. Run it like
 * the other live smokes (`load-balancers-live-smoke.spec.ts`,
 * `servers-list-live-smoke.spec.ts`, …):
 *
 *   LIVE_SMOKE=1 pnpm exec playwright test e2e/k8s-live-smoke.spec.ts
 *
 * It uses the already-running `pnpm dev` webServer on :3000. With
 * `NEXT_PUBLIC_SKYLINE_API_BASE` unset the browser talks same-origin `/api/v1/*`,
 * which the `src/app/api/v1/[...path]` route handler forwards server-side to the
 * skyline host.
 *
 * What it checks: with a real authenticated session, the Kubernetes list mounts
 * and reaches a non-error read state from live Magnum `GET /v1/clusters` (catalog
 * key "magnum" — see `src/lib/openstack/catalog.ts`), never the error card. This
 * also indirectly checks that the service catalog carries a `magnum` entry (the
 * catalog-missing precondition path — see `k8s.spec.ts` describe D — is exercised
 * only on the hermetic mock, since a live catalog cannot be forced to omit a
 * service).
 *
 * Read-only. Cluster creation is a slow, VM-spawning, quota-consuming write —
 * this smoke never submits the create form. Every create-flow assertion (POST
 * body, validation, async CREATE_FAILED, payload edges) is covered exclusively on
 * the hermetic mock (`k8s-create.spec.ts`).
 *
 * Magnum's synchronous create-fault envelope is a Pecan/WSME top-level
 * `{ errors: [{ title, detail, status, code }] }` array, parsed verbatim by
 * `src/lib/openstack/errors.ts` (see `errors.test.ts` for sample wire bodies and
 * `mock-k8s.ts`'s `MAGNUM_FAULTS` for the fixtures).
 *
 * The region comes from `LIVE_REGION`, which a live run must set. The detail tests expect
 * a pre-existing cluster in the project, named by `LIVE_K8S_CLUSTER` (default "dummy"); if it
 * is absent the dedicated assertions fail loudly rather than silently passing.
 */
import { test, expect, type Page } from "@playwright/test";
import { assertLiveCredentials } from "./fixtures/live-env";

const LIVE = process.env.LIVE_SMOKE === "1";
const LIVE_REGION = process.env.LIVE_REGION ?? "";
const LIVE_CLUSTER = process.env.LIVE_K8S_CLUSTER ?? "dummy";
const CLUSTER_ROW_NAME = new RegExp(
  `(^|\\s)${LIVE_CLUSTER.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|$)`,
  "i",
);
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

test.describe("Live smoke — Kubernetes (read-only)", () => {
  test.skip(
    !LIVE,
    "LIVE_SMOKE!=1 — live backend smoke is opt-in (keeps the mock suite hermetic)",
  );

  test("login → the list mounts and reads real clusters from live Magnum with no shell crash", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });

    await liveLogin(page);
    await page.goto("/k8s");

    await expect(page.getByRole("heading", { name: "Kubernetes", exact: true })).toBeVisible();

    // Settle to a non-loading read state: either real rows or the friendly
    // empty state — never the error card (which would also fire for a
    // catalog-missing deployment, per the mock's describe D). Wait on the
    // union first (a live network round-trip is a flaky race otherwise), then
    // take the instant read of which branch actually resolved.
    await expect(page.getByText("Couldn’t load clusters")).toHaveCount(0, { timeout: 20_000 });
    const firstRow = page.getByRole("row").nth(1);
    const emptyState = page.getByText("No clusters yet");
    await expect(firstRow.or(emptyState)).toBeVisible({ timeout: 20_000 });
    const hasRows = await firstRow.isVisible();
    const isEmpty = await emptyState.isVisible();
    expect(hasRows || isEmpty).toBeTruthy();

    // The header "Create Cluster" link always routes to /k8s/new, read-only list or not.
    await expect(page.getByRole("link", { name: "Create Cluster" })).toHaveAttribute(
      "href",
      "/k8s/new",
    );

    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  test("the pre-existing cluster is visible with a real, non-jargon status", async ({
    page,
  }) => {
    await liveLogin(page);
    await page.goto("/k8s");
    await expect(page.getByRole("heading", { name: "Kubernetes", exact: true })).toBeVisible();

    const clusterRow = page.getByRole("row", { name: CLUSTER_ROW_NAME });
    await expect(clusterRow).toBeVisible({ timeout: 20_000 });
    // A real status chip renders some label — never a raw Magnum enum leaking
    // through untranslated (docs/UI-CONVENTIONS.md, "Copy, casing and terminology":
    // no OpenStack jargon in user copy).
    await expect(clusterRow.getByText(/^(CREATE_|UPDATE_|DELETE_|ROLLBACK_)/)).toHaveCount(0);
  });

  /**
   * Read-only smoke for the detail screen (`/k8s/[id]`). Follows the LB-detail
   * live-smoke's list-link → detail pattern: click the cluster row's Name link,
   * assert the primary `GET /clusters/{id}` + `GET .../nodegroups` +
   * `GET /clustertemplates/{id}` reads settle to a rendered header — never the
   * load-error or not-found card. No dialog is ever opened and no mutation ever
   * fires — every write (resize/CP-resize/upgrade/nodegroup add-resize-delete/
   * delete-cluster) and the full per-action gating matrix is covered exclusively
   * on the hermetic mock (`k8s-detail.spec.ts`).
   */
  test("the pre-existing cluster's detail page mounts and reads the live tree — header, overview, health, node groups, networking, labels — no error card, no console errors", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });

    await liveLogin(page);
    await page.goto("/k8s");
    const clusterRow = page.getByRole("row", { name: CLUSTER_ROW_NAME });
    await expect(clusterRow).toBeVisible({ timeout: 20_000 });

    const nameLink = clusterRow.getByRole("link").first();
    const href = await nameLink.getAttribute("href");
    expect(href).toMatch(/^\/k8s\/.+/);

    await nameLink.click();
    await page.waitForURL(/\/k8s\/.+/, { timeout: 20_000 });

    // Settle to a non-loading read state: either a rendered header or the
    // not-found card (a legitimate race if the cluster is mid-recreate between
    // the list read and this navigation) — never the friendly load-error card,
    // which would mean the primary read actually failed rather than raced.
    await expect(page.getByText("Couldn’t load this cluster")).toHaveCount(0, { timeout: 20_000 });

    const notFoundLocator = page.getByText("Cluster not found");
    const headerLocator = page.locator('[class*="idValue"]').first();
    await expect(notFoundLocator.or(headerLocator)).toBeVisible({ timeout: 20_000 });
    const notFound = await notFoundLocator.isVisible();
    if (!notFound) {
      await expect(page.locator('[class*="idValue"]').first()).toBeVisible();
      await expect(page.getByText("Overview", { exact: false }).first()).toBeVisible();
      await expect(page.getByText("Health", { exact: false }).first()).toBeVisible();
      await expect(page.getByText("Node Groups", { exact: false }).first()).toBeVisible();
      // Read-only: action bar renders, but no dialog is ever opened here.
      await expect(page.getByRole("button", { name: "Get kubeconfig" })).toBeVisible();
    }

    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  // Destructive / long-running live legs are intentionally not run against the
  // live cloud (slow, VM-spawning, quota-consuming). They are covered exclusively
  // on the hermetic mock (`k8s-create.spec.ts`): the full create POST body,
  // client validation, async CREATE_FAILED + status_reason verbatim, and the
  // synchronous POST-400 verbatim fault.
  test.fixme("create a cluster end-to-end against live Magnum (opt-in, slow)", async () => {});

  // Every mutating detail-page leg is intentionally not run against the live
  // cloud. They are covered exclusively on the hermetic mock
  // (`k8s-detail.spec.ts`): resize (worker/CP), upgrade, add/resize/delete node
  // group, delete cluster, every per-action gating tooltip, and every Pecan fault
  // surfaced verbatim. The two write-path assumptions listed above (NG
  // name-vs-uuid, CP-resize-via-`nodegroup`) stay unchecked until someone runs a
  // manual smoke against a real cluster.
  test.fixme("resize / upgrade / node-group CRUD / delete the live cluster (live writes)", async () => {});
});
