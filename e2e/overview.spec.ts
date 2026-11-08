/**
 * Overview (post-login home `/`) E2E flows (Playwright) against intercepted skyline and
 * OpenStack-proxy mocks (see fixtures/mock-overview.ts) — no separate server and no live backend.
 *
 * Coverage:
 *   1. Happy path: login → land on `/` → region badge, Action Required list,
 *      the Resources rows, the Usage and Limits rails, Quick Actions, and the
 *      no-OpenStack-jargon guarantee.
 *   2. Project re-scope via the sidebar ProjectSwitcher → overview queries
 *      re-fire under the new project id.
 *   3. Per-panel data states (independent): loading skeletons, empty (no stub
 *      numbers), and a single failing surface (the quota sets 500) that errors
 *      its own panel + "Retry" while every other panel still renders.
 *   4. Quick actions and Resources rows point at the correct routes.
 *
 * There is no Recent Activity panel: no per-project activity feed is readable by this console, so
 * the panel is not shown rather than shipped permanently empty.
 *
 * There is no live-smoke leg for the Overview; the mock flow is the gate.
 *
 * Selectors prefer accessible roles/labels/text.
 */
import { test, expect, type Page } from "@playwright/test";

import {
  installSkylineMock,
  fulfillProfile,
  fulfillError,
  waitForRootNavigation,
} from "./fixtures/mock-skyline";
import {
  singleProjectProfile,
  switchedToBProfile,
  PROJECTS,
  VALID_CREDENTIALS,
} from "./fixtures/profiles";
import {
  installOverviewMock,
  seedSession,
  singleProjectSession,
  multiProjectSession,
  emptyOverview,
  type OverviewMockCtx,
} from "./fixtures/mock-overview";

/**
 * OpenStack jargon that must never leak into the Overview's visible copy —
 * SERVICE NAMES, which `docs/UI-CONVENTIONS.md` ("Copy, casing and terminology") bans from
 * user-facing copy.
 *
 * "Floating IP" is deliberately NOT here. `docs/UI-CONVENTIONS.md` ("Copy, casing and
 * terminology") prescribes it verbatim as this product's own name for the resource, alongside
 * "Security Group" and "Key Pair", and the sidebar shows it. Resources mirrors the nav, so banning
 * the product's own noun here would mean renaming a resource on this one page alone.
 */
const JARGON = ["nova", "cinder", "neutron", "octavia", "glance", "flavor"];

async function fillCredentials(page: Page) {
  await page.getByLabel("Username").fill(VALID_CREDENTIALS.username);
  await page.getByLabel("Password").fill(VALID_CREDENTIALS.password);
}

/** Collect page console errors so each flow can assert a clean render. */
function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

test.describe("Overview — happy path (login → home)", () => {
  test("lands on the Overview and renders every live panel with real data", async ({
    page,
  }) => {
    const consoleErrors = trackConsoleErrors(page);

    // Overview data first (lower precedence), then login (registered last → wins).
    const overview = await installOverviewMock(page, { projectId: PROJECTS.A.id });
    await installSkylineMock(page, {
      login: (route) => fulfillProfile(route, singleProjectProfile),
    });

    await page.goto("/login");
    await fillCredentials(page);

    const rootNav = waitForRootNavigation(page);
    await page.locator('form button[type="submit"]').click();
    await rootNav;

    // We are on the Overview, NOT bounced back to /login.
    await expect(
      page.getByRole("heading", { name: "Overview", exact: true }),
    ).toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/");

    /* ---- header: plain title, muted region · project subtitle -------------- */
    await expect(page.getByText(`eu1 · ${PROJECTS.A.name}`)).toBeVisible();

    /* ---- Action Required: derived list + its derived count ---------------- */
    await expect(
      page.getByRole("heading", { name: "Action Required" }),
    ).toBeVisible();
    // 2 ERROR instances + 1 BUILD instance + 2 unattached volumes = 5.
    await expect(page.getByText("5 resources")).toBeVisible();
    await expect(page.getByText("Instance has an error.").first()).toBeVisible();
    // The unnamed instance is named by its SHORT ID, never a bare UUID.
    await expect(page.getByText("a3f9c21e", { exact: true })).toBeVisible();
    await expect(
      page.getByText("a3f9c21e-0000-4000-8000-000000000005"),
    ).toHaveCount(0);

    /* ---- Resources rows — counts come from each list's OWN hook ----------- */
    await expect(page.getByRole("heading", { name: "Resources" })).toBeVisible();
    await expect(page.getByRole("link", { name: /5 Instances/ })).toBeVisible();
    await expect(page.getByRole("link", { name: /5 Volumes/ })).toBeVisible();
    await expect(page.getByRole("link", { name: /3 Networks/ })).toBeVisible();
    await expect(
      page.getByRole("link", { name: /2 Load Balancers/ }),
    ).toBeVisible();
    // A group that loads LAST still arrives — proof the staging chain runs to
    // the end rather than stalling after the first group.
    await expect(page.getByRole("link", { name: /0 Databases/ })).toBeVisible();

    /* ---- Usage and Limits rails ------------------------------------------ */
    await expect(page.getByRole("heading", { name: "Usage and Limits" })).toBeVisible();
    await expect(page.getByText("5 / 10")).toBeVisible(); // Instances
    await expect(page.getByText("8 / 40")).toBeVisible(); // vCPU
    await expect(page.getByText("16 / 64 GB")).toBeVisible(); // RAM
    await expect(page.getByText("250 / 1000 GB")).toBeVisible(); // Storage
    // 5 compute + 5 volume + 7 network rails, sorted by pressure.
    await expect(page.getByRole("progressbar")).toHaveCount(17);
    // Floating IPs is the only row at its ceiling, so it sorts first.
    await expect(page.getByRole("progressbar").first()).toHaveAccessibleName(
      "Floating IPs",
    );

    /* ---- Quick actions present ------------------------------------------- */
    await expect(page.getByRole("heading", { name: "Quick Actions" })).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Create instance" }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Create database" }),
    ).toBeVisible();

    /* ---- no OpenStack jargon in the Overview's own copy ------------------ */
    // Scope to the <main> content landmark: the jargon ban governs the home
    // page's own copy, not the persistent resource nav (which legitimately lists
    // Flavors, Floating IPs, etc.).
    const mainText = (await page.getByRole("main").innerText()).toLowerCase();
    for (const term of JARGON) {
      expect(mainText, `jargon "${term}" leaked into visible Overview copy`).not.toContain(term);
    }

    // Every panel resolved cleanly — no runtime console errors.
    expect(consoleErrors, consoleErrors.join("\n")).toHaveLength(0);

    // Live data really came from the mock (not stub fallbacks).
    expect(overview.calls.servers.length).toBeGreaterThan(0);
    expect(overview.calls.quota.length).toBeGreaterThan(0);
  });
});

test.describe("Overview — no Recent Activity panel", () => {
  test("does not render a Recent Activity panel", async ({ page }) => {
    await installOverviewMock(page);
    await seedSession(page, singleProjectSession);

    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "Overview", exact: true }),
    ).toBeVisible();

    await expect(
      page.getByRole("heading", { name: "Recent Activity" }),
    ).toHaveCount(0);
  });
});

test.describe("Overview — project re-scope (ProjectSwitcher)", () => {
  test("switching project re-fires the overview queries under the new scope", async ({
    page,
  }) => {
    const overview = await installOverviewMock(page, { projectId: PROJECTS.A.id });
    // switch_project re-scopes to project B; login handler is unused (seeded).
    await installSkylineMock(page, {
      login: (route) => fulfillError(route, 404),
      switchProject: async (route) => {
        // The new scope's series must now carry B's project id.
        overview.projectId = PROJECTS.B.id;
        await fulfillProfile(route, switchedToBProfile);
      },
    });
    await seedSession(page, multiProjectSession);

    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "Overview", exact: true }),
    ).toBeVisible();

    // Queries fired under project A — the quota sets are addressed BY project
    // id, so the URL is the re-scope evidence.
    await expect
      .poll(() => overview.calls.quota.some((q) => q.includes(PROJECTS.A.id)))
      .toBe(true);
    const serversBefore = overview.calls.servers.length;

    // Open the sidebar switcher and pick project B.
    await page.getByRole("button", { name: /Current project/ }).click();
    await page.getByRole("menuitem", { name: PROJECTS.B.name }).click();

    // ProjectSwitcher full-reloads to "/"; the header re-renders under B.
    await expect(
      page.getByText(`eu1 · ${PROJECTS.B.name}`),
    ).toBeVisible();

    // Overview queries re-fired: quota sets under B's id + new /extension/*.
    await expect
      .poll(() => overview.calls.quota.some((q) => q.includes(PROJECTS.B.id)))
      .toBe(true);
    expect(overview.calls.servers.length).toBeGreaterThan(serversBefore);

    // Panels updated under the new scope (still live data, no error/empty).
    await expect(page.getByRole("link", { name: /5 Instances/ })).toBeVisible();
  });
});

test.describe("Overview — data states", () => {
  test("loading: panels show skeletons before data resolves", async ({ page }) => {
    await installOverviewMock(page, { delayMs: 1200 });
    await seedSession(page, singleProjectSession);

    await page.goto("/");

    // Skeleton shimmer is visible while the queries are in flight. CSS-modules
    // hashed class, matched by substring like the rest of the corpus asserts a
    // module class (states.test.tsx, table-mono-weight.spec.ts) — not the
    // Tailwind `animate-pulse` utility, which the shared shimmer does not apply.
    await expect(page.locator('[class*="skel"]').first()).toBeVisible();

    // Once every staged group has answered, no skeleton is left anywhere. The
    // LAST group's row is the one to wait on: Resources loads group by group,
    // so a quota rail resolving says nothing about the rows still in flight.
    await expect(page.getByRole("link", { name: /0 Databases/ })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.locator('[class*="skel"]')).toHaveCount(0);
  });

  test("empty: counts read 0, panels show empty copy, no stub numbers", async ({
    page,
  }) => {
    await installOverviewMock(page, { data: emptyOverview });
    await seedSession(page, singleProjectSession);

    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "Overview", exact: true }),
    ).toBeVisible();

    // Each data panel shows its own empty copy. The Action Required header
    // count is absent here, not zero: `Panel` shows its header action only in
    // the ready state.
    await expect(page.getByText(/\d+ resources/)).toHaveCount(0);
    // Resources only reaches its empty state once EVERY staged group has
    // answered — a project cannot be called empty while a group is unread.
    await expect(page.getByText("No action required.")).toBeVisible();
    await expect(page.getByText("No resources yet")).toBeVisible();
    await expect(
      page.getByText("No quotas set for this project"),
    ).toBeVisible();
    // The empty Resources panel collapses to one line — not eighteen zero rows.
    await expect(page.getByRole("link", { name: /0 Instances/ })).toHaveCount(0);

    // No fabricated/placeholder numbers leaked in.
    const body = await page.locator("body").innerText();
    expect(body).not.toContain("legacy-worker");
    expect(body).not.toContain("batch-runner");
    expect(body).not.toContain("5 / 10");
    // Usage bars are absent in the empty state.
    await expect(page.getByRole("progressbar")).toHaveCount(0);
  });

  test("a stored certificate is counted without its bundle ever being fetched", async ({
    page,
  }) => {
    // The security property of the landing page, asserted where it can
    // actually be broken: at the network. A `pkcs12` secret's payload is the
    // certificate AND its private key — Barbican has no partial read — so `/`
    // must classify and count it from the secret listing alone. Expiry, which
    // does need the payload, lives on `/certificates`.
    await installOverviewMock(page);
    await seedSession(page, singleProjectSession);

    // AFTER the mock: Playwright matches routes in reverse registration order,
    // so a route registered before `installOverviewMock` would never fire.
    const payloadRequests: string[] = [];
    await page.route("**/barbican/v1/secrets/*/payload*", async (route) => {
      payloadRequests.push(new URL(route.request().url()).pathname);
      await route.fulfill({ status: 200, contentType: "application/octet-stream", body: "" });
    });
    await page.route("**/barbican/v1/secrets**", async (route) => {
      if (route.request().url().includes("/payload")) return route.fallback();
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          total: 1,
          secrets: [
            {
              secret_ref: "https://barbican/v1/secrets/bundle-1",
              name: "shop-prod",
              status: "ACTIVE",
              secret_type: "opaque",
              content_types: { default: "application/octet-stream" },
              created: "2025-01-15T09:30:00",
              updated: "2025-01-15T09:30:00",
            },
          ],
        }),
      });
    });

    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "Overview", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: /1 Certificate\b/ })).toBeVisible();

    expect(payloadRequests).toEqual([]);
    // And Action Required carries no expiry category.
    await expect(page.getByText("Replace it")).toHaveCount(0);
  });

  test("error: ONE Resources row's list 500s and only that row degrades", async ({
    page,
  }) => {
    await installOverviewMock(page, { fail: { buckets: true } });
    await seedSession(page, singleProjectSession);

    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "Overview", exact: true }),
    ).toBeVisible();

    // The failed row keeps its name and its link — it never claims a count,
    // and it never escalates into a panel-level error that would blank the
    // seventeen rows that loaded (independently queried sections own their
    // own state).
    const buckets = page.getByRole("link", { name: /Buckets/ });
    await expect(buckets).toBeVisible();
    await expect(buckets).toHaveAttribute("href", "/buckets");
    await expect(buckets).toContainText("Couldn’t load");
    await expect(page.getByRole("link", { name: /\d+ Buckets/ })).toHaveCount(0);

    // Its group still completes, so every LATER group still loads.
    await expect(page.getByRole("link", { name: /5 Instances/ })).toBeVisible();
    await expect(page.getByRole("link", { name: /3 Networks/ })).toBeVisible();
    await expect(page.getByRole("link", { name: /0 Databases/ })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Resources" })).toBeVisible();
  });

  test("error: the quota sets 500 errors only their panel, retry refetches", async ({
    page,
  }) => {
    const overview: OverviewMockCtx = await installOverviewMock(page, {
      fail: { quota: true },
    });
    await seedSession(page, singleProjectSession);

    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "Overview", exact: true }),
    ).toBeVisible();

    // The quota panel shows ITS error + a retry; the rest of the page still renders.
    await expect(page.getByText("Couldn’t load usage and limits")).toBeVisible();
    const retry = page.getByRole("button", { name: "Retry" });
    await expect(retry).toBeVisible();

    // One failing call must NOT blank the page — other panels are intact.
    await expect(page.getByRole("link", { name: /5 Instances/ })).toBeVisible();
    await expect(page.getByRole("link", { name: /3 Networks/ })).toBeVisible();
    await expect(page.getByText("5 resources")).toBeVisible();
    // The error state shows no rails.
    await expect(page.getByRole("progressbar")).toHaveCount(0);

    // Recover the backend, then retry → the quota query refetches and the rails render.
    const quotaCallsBefore = overview.calls.quota.length;
    overview.fail.quota = false;
    await retry.click();

    await expect(page.getByText("5 / 10")).toBeVisible({ timeout: 5_000 });
    await expect(page.getByRole("progressbar")).toHaveCount(17);
    expect(overview.calls.quota.length).toBeGreaterThan(quotaCallsBefore);
  });
});

test.describe("Overview — quick actions & links point at correct routes", () => {
  test("quick actions and Resources rows carry the expected hrefs", async ({
    page,
  }) => {
    await installOverviewMock(page);
    await seedSession(page, singleProjectSession);

    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Quick Actions" })).toBeVisible();

    // Quick actions (assert hrefs only).
    const quickActions: Array<[string, string]> = [
      ["Create instance", "/servers/new"],
      ["Create volume", "/volumes/new"],
      ["Create kubernetes cluster", "/k8s/new"],
      ["Create bucket", "/buckets"],
      ["Create network", "/networks"],
      ["Create router", "/routers"],
      ["Create security group", "/security-groups"],
      ["Create load balancer", "/load-balancers/new"],
      ["Create database", "/databases/new"],
    ];
    for (const [name, href] of quickActions) {
      await expect(page.getByRole("link", { name })).toHaveAttribute("href", href);
    }

    // There are no "Upload Image" or "Invite Teammate" tiles: /team/invite and
    // /quotas are not routes in this product, so no tile or link points at them.
    await expect(page.getByRole("link", { name: /Invite/i })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /Upload image/i })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Manage", exact: true })).toHaveCount(0);

    // Resources rows → resource-list routes.
    await expect(page.getByRole("link", { name: /5 Instances/ })).toHaveAttribute(
      "href",
      "/servers",
    );
    await expect(page.getByRole("link", { name: /5 Volumes/ })).toHaveAttribute(
      "href",
      "/volumes",
    );
    await expect(page.getByRole("link", { name: /3 Networks/ })).toHaveAttribute(
      "href",
      "/networks",
    );
    await expect(page.getByRole("link", { name: /2 Load Balancers/ })).toHaveAttribute(
      "href",
      "/load-balancers",
    );
  });
});
