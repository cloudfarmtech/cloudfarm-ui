/**
 * tooltip-geometry.spec.ts — the measured half of the tooltip contract
 * (docs/UI-CONVENTIONS.md, "Tooltip").
 *
 * `src/components/ui/tooltip.test.tsx` pins the rules — the class contract and
 * the prop defaults — and says plainly that it cannot pin their effect: jsdom
 * has no layout engine, so `offsetWidth` there is 0 and a width assertion would
 * pass while measuring nothing. This file is where the cap is actually
 * measured, in a real engine.
 *
 * The case is a self-signed certificate's `Untrusted` marker inside the View
 * certificate dialog. Without the cap that tooltip renders as one unbroken
 * line wider than the dialog, spilling past both of its edges; the cap keeps
 * it inside.
 *
 * The fixture is a self-signed certificate generated with `openssl req -x509`
 * (`files/self-signed.crt`), stored as a `text/plain` Barbican secret — the
 * `pem-certificate` shape `use-certificate-list.ts` classifies as role `ca`.
 * Subject equals issuer, which is what makes `CertificateFacts.isSelfSigned`
 * true and puts the marker on the ISSUER row.
 */
import fs from "node:fs";
import path from "node:path";
import { test, expect, type Page, type Route } from "@playwright/test";

const REGION = "RegionOne";
const SECRET_ID = "0f2b1c44-9a7e-4c1e-bb3f-2d7a55e0c911"; // gitleaks:allow — fixture UUID against the reserved example domain below, no live Barbican host or secret
const REF_HOST = "https://barbican.internal.example.test";
const PEM = fs.readFileSync(path.join(__dirname, "fixtures/files/self-signed.crt"), "utf8");

/** The cap, --tooltip-max-width. Read from the token rather than
 *  restated, so moving the token moves this check with it. */
const CAP_TOKEN = "--tooltip-max-width";

/** A 64-char certificate fingerprint: one unbroken token with nothing to wrap
 *  at. This is the shape SubResourceTable and DetailHeader feed the tooltip,
 *  and the only shape that can catch a missing wrap rule at all — a prose
 *  sentence wraps at its own spaces and stays inside the cap regardless. */
const FINGERPRINT = "A1B2C3D4E5F60718293A4B5C6D7E8F90A1B2C3D4E5F60718293A4B5C6D7E8F90";

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

async function seedSession(page: Page) {
  await page.addInitScript((r) => {
    const base = `/api/openstack/${r}`;
    window.localStorage.setItem("cloudfarm.region", r as string);
    window.localStorage.setItem(
      "cloudfarm.catalog",
      JSON.stringify({
        nova: `${base}/nova`,
        glance: `${base}/glance`,
        neutron: `${base}/neutron`,
        cinder: `${base}/cinder`,
        keystone: `${base}/keystone`,
        barbican: `${base}/barbican`,
      }),
    );
    window.sessionStorage.setItem(
      "cloudfarm.session",
      JSON.stringify({
        region: r,
        // One hour ahead of the page clock, so the session is live whenever the run happens.
        exp: Math.floor(Date.now() / 1000) + 60 * 60,
        user: { id: "u-1001", name: "john", domain: { id: "default", name: "Default" } },
        project: { id: "proj-a-0001", name: "Platform Team", domain: { id: "default", name: "Default" } },
        projects: [
          { id: "proj-a-0001", name: "Platform Team", enabled: true, domain_id: "default", description: "Primary" },
        ],
        defaultProjectId: "proj-a-0001",
        roles: ["member"],
      }),
    );
  }, REGION);
}

export async function installCertificateMock(page: Page) {
  await seedSession(page);
  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await page.route("**/api/v1/contrib/regions", (route) => json(route, [REGION]));
  await page.route("**/api/openstack/**", async (route) => {
    const p = new URL(route.request().url()).pathname;
    if (!/\/barbican\/v1\//.test(p)) return json(route, {}, 200);
    if (p.endsWith(`/secrets/${SECRET_ID}/payload`)) {
      return route.fulfill({ status: 200, contentType: "text/plain", body: PEM });
    }
    if (p.endsWith("/secrets")) {
      return json(route, {
        total: 1,
        secrets: [
          {
            secret_ref: `${REF_HOST}/v1/secrets/${SECRET_ID}`,
            name: "internal-ca",
            status: "ACTIVE",
            secret_type: "opaque",
            content_types: { default: "text/plain" },
            created: "2025-01-15T09:30:00",
            updated: "2025-01-15T09:30:00",
            expiration: null,
            mode: null,
            algorithm: null,
            bit_length: null,
            creator_id: "00000000-1111-4222-8333-444444444444",
          },
        ],
      });
    }
    if (p.endsWith("/containers")) return json(route, { total: 0, containers: [] });
    return json(route, {}, 200);
  });
}

/** Open the View certificate dialog and hover the `Untrusted` marker. */
export async function openUntrustedTooltip(page: Page) {
  await page.goto("/certificates");
  const nameLink = page.getByRole("button", { name: /api\.example\.test/ }).first();
  await nameLink.waitFor({ state: "visible", timeout: 20_000 });
  await nameLink.click();

  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByText("Untrusted").hover();
  // Playwright's expect auto-retries, so the 500ms open delay needs no
  // explicit wait here — it is simply absorbed by the retry window.
  await expect(page.getByRole("tooltip")).toBeVisible();
  return dialog;
}

test.describe("Tooltip geometry — the cap, measured", () => {
  test("the self-signed reason wraps at the cap and stays inside the dialog", async ({ page }) => {
    await installCertificateMock(page);
    const dialog = await openUntrustedTooltip(page);

    const cap = await page.evaluate(
      (token) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(token)),
      CAP_TOKEN,
    );
    expect(cap, "--tooltip-max-width must be declared").toBeGreaterThan(0);

    const tip = (await page.getByRole("tooltip").boundingBox())!;
    const box = (await dialog.boundingBox())!;

    // The cap holds.
    expect(tip.width).toBeLessThanOrEqual(cap);

    // And the cap is what keeps it inside the dialog — the content is portalled
    // to the body, so nothing clips it; only the width does the work.
    expect(tip.x).toBeGreaterThanOrEqual(box.x);
    expect(tip.x + tip.width).toBeLessThanOrEqual(box.x + box.width);

    // It wrapped rather than staying one line: a single --fs-xs line is ~17px.
    expect(tip.height).toBeGreaterThan(40);
  });

  test("the cap never adapts to the viewport — identical text, identical width", async ({ page }) => {
    await installCertificateMock(page);

    const widths: number[] = [];
    for (const [width, height] of [
      [1440, 900],
      [900, 560],
      [700, 420],
    ] as const) {
      await page.setViewportSize({ width, height });
      await openUntrustedTooltip(page);
      const tip = (await page.getByRole("tooltip").boundingBox())!;
      widths.push(Math.round(tip.width));

      expect(tip.x).toBeGreaterThanOrEqual(0);
    }

    // One cap everywhere. A percentage- or viewport-derived width would drift
    // across these three; the tooltip must wrap identically on every screen.
    expect(new Set(widths).size, `widths drifted across viewports: ${widths.join(", ")}`).toBe(1);
  });

  test("collision padding holds the bubble off the viewport edge", async ({ page }) => {
    await installCertificateMock(page);

    // These widths are chosen because they exercise the padding. At 1440 the bubble
    // has ~530px of slack on the right, so an edge assertion there passes with
    // `collisionPadding` deleted entirely and proves nothing. At 420 and 380
    // the 320px bubble cannot be centred on its trigger without overhanging, so
    // Radix's shift is what produces the gap — and the gap it produces is
    // exactly --space-2. Without the prop the right gap is 0 and this test fails.
    for (const width of [420, 380]) {
      await page.setViewportSize({ width, height: 700 });
      await openUntrustedTooltip(page);
      const tip = (await page.getByRole("tooltip").boundingBox())!;

      const rightGap = width - (tip.x + tip.width);
      expect(rightGap, `bubble reached the right edge at ${width}px`).toBeGreaterThanOrEqual(8);
      // It is pinned AT the pad, not merely inside it — the bubble is being
      // actively clamped here, which is the whole point of the check.
      expect(Math.round(rightGap)).toBe(8);
      expect(tip.x).toBeGreaterThanOrEqual(8);
    }
  });

  test("an unbroken fingerprint breaks at the cap instead of blowing past it", async ({ page }) => {
    await installCertificateMock(page);
    await openUntrustedTooltip(page);

    // Swap a 64-char unbroken token into the rendered tooltip content node, so the
    // measurement runs against the production element and its production class
    // set in a real engine.
    //
    // What this does and does not guard:
    //   - cap removed          -> 488px, fails. This is the real guard.
    //   - `whitespace-nowrap`  -> fails on scrollWidth.
    //   - `break-words` instead of `wrap-anywhere` -> passes.
    // The last one is a limitation: with `max-width` doing the clamping,
    // `break-word` breaks the token as a last resort and wraps identically, so
    // no rendered measurement can separate the two modes here.
    // `wrap-anywhere` itself is pinned as a CLASS in
    // `src/components/ui/tooltip.test.tsx`; what this test proves is that an
    // unbroken token cannot widen or overflow the capped box.
    const measured = await page.evaluate((token) => {
      const node = document.querySelector<HTMLElement>("[data-slot='tooltip-content']")!;
      const text = node.firstChild!;
      text.textContent = token;
      return { width: node.getBoundingClientRect().width, scrollWidth: node.scrollWidth };
    }, FINGERPRINT);

    const cap = await page.evaluate(
      (t) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(t)),
      CAP_TOKEN,
    );

    expect(measured.width).toBeLessThanOrEqual(cap);
    // scrollWidth catches the other half of the failure: a box that is 320 wide
    // while its content silently overflows it.
    expect(measured.scrollWidth).toBeLessThanOrEqual(cap);
  });
});
