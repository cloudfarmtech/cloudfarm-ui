import { test, expect, type Page } from "@playwright/test";

import { installNetworkDetailMock, NET_IDS } from "./fixtures/mock-networks";
import { installPortDetailMock, detailInstancePort } from "./fixtures/mock-ports";
import { installRouterDetailMock, detailRouter } from "./fixtures/mock-routers";
import { installSecurityGroupsMock, SG_IDS } from "./fixtures/mock-security-groups";
import { installImagesMock, detailImages, IMG_IDS } from "./fixtures/mock-images";
import { installVolumesMock, makeVolumes, VOL_IDS } from "./fixtures/mock-volumes";
import { installLoadBalancerDetailMock, richAmphoraLb } from "./fixtures/mock-load-balancer-detail";
import { installK8sDetailMock, readyCluster } from "./fixtures/mock-k8s-detail";
import { seedSession, singleProjectSession } from "./fixtures/mock-overview";
import { installServerDetailMock, DETAIL_SERVER_ID } from "./fixtures/mock-server-detail";

/**
 * Detail-page Overview content check.
 *
 * The nine detail Overviews share one `ValueCell` family, so a change to the
 * grid, the unit dialect, the boolean vocabulary or the empty-value sentinel
 * lands on all of them at once. Each test drives one screen's own mock and
 * asserts the Overview section actually renders that screen's fields.
 *
 * The section is an accordion: a collapsed header is "visible" too, so opening
 * it before asserting is what makes the check mean anything.
 *
 * FIXTURE CHOICES are deliberate — each `setup` seeds data that exercises the
 * value shapes its screen is responsible for.
 */

/** One width for all nine, so the 3-column grid does not reflow between screens. */
test.use({ viewport: { width: 1440, height: 1600 } });

interface ScreenSpec {
  /** Screen name, used in the test title. */
  slug: string;
  /** Installs the mock and navigates to the detail page. */
  setup: (page: Page) => Promise<void>;
  /**
   * Text that must be inside the Overview section. Every entry is asserted, so
   * this doubles as the guard that (a) the section is expanded, (b) the primary
   * read resolved, and (c) — where a value comes from an independently-settling
   * sub-read (counts) — that sub-read landed too.
   */
  expect: Array<string | RegExp>;
  /**
   * Text that must be inside the Overview section's `title` attribute (a
   * hover tooltip), rather than its visible text — the Flavor value's spec
   * string rides on hover instead of inline, via the `title` prop of
   * server-detail-sections.tsx's `ValueLinkButton`/`ValueMono`.
   */
  expectTitle?: Array<string | RegExp>;
}

const SCREENS: ScreenSpec[] = [
  {
    // Flavor line: `4 vCPU · 8 GiB · 80 GiB`. It does not sit in the visible
    // Overview text — it rides the Flavor value's hover `title` — so it's
    // asserted via `expectTitle`, not `expect`.
    // The default detail server is m1.large (4 / 8192 MB / 80 GB) and carries a
    // floating IP, so the Floating IP cell (which has no /floating-ips
    // collection link) is in frame too.
    slug: "servers",
    setup: async (page) => {
      await seedSession(page, singleProjectSession);
      await installServerDetailMock(page, {});
      await page.goto(`/servers/${DETAIL_SERVER_ID}`);
    },
    expect: ["Flavor"],
    expectTitle: [/8 GiB · 80 GiB/],
  },
  {
    // `boot-web-prod-01` is the ENCRYPTED volume in the shared seed: Encrypted
    // reads a plain `Yes`, and its volume type names LUKS.
    slug: "volumes",
    setup: async (page) => {
      await installVolumesMock(page, {
        volumes: makeVolumes().map((v) =>
          v.status === "creating" ? { ...v, status: "available" } : { ...v },
        ),
      });
      await page.goto(`/volumes/${VOL_IDS["boot-web-prod-01"]}`);
    },
    expect: ["Encrypted", "Encrypted-LUKS · SSD"],
  },
  {
    // Admin session so the Project cell (`ValueProject`) renders. Subnets is
    // a `ValueCount` fed by an independently-settling sub-read — asserting the
    // count is what proves the cell is not still a skeleton at capture time.
    slug: "networks",
    setup: async (page) => {
      await installNetworkDetailMock(page, { admin: true });
      await page.goto(`/networks/${NET_IDS["prod-internal"]}`);
    },
    expect: ["Admin State", "Port Security", "Project", /Subnets\s*3/],
  },
  {
    // The compute-attached port: the attachment slot is a `ValueLink`, matching
    // Network beside it, the MAC address carries the universal copy affordance,
    // and this fixture has neither tags nor a description → two `MissDash`es
    // side by side.
    //
    // The slot label is "Attached to". The Overview VALUE is the bare target
    // name; only the LIST column reads "Attachment".
    slug: "ports",
    setup: async (page) => {
      await installPortDetailMock(page, { port: detailInstancePort() });
      await page.goto(`/ports/${detailInstancePort().id}`);
    },
    expect: ["Attached to", "MAC Address", "Port Security"],
  },
  {
    // Admin session — Admin Attributes is admin-only, and it renders
    // `DVR Yes`/`HA No`. The default router has one AZ (singular label),
    // distributed:false + ha:true (both words in one render) and no flavor
    // (an empty-value dash).
    slug: "routers",
    setup: async (page) => {
      await installRouterDetailMock(page, { admin: true, router: detailRouter() });
      await page.goto(`/routers/${detailRouter().id}`);
    },
    expect: ["Admin Attributes", "DVR", "HA", "Availability Zone", /Interfaces\s*2/, /Static Routes\s*1/],
  },
  {
    // The shared 3-column grid, with a `ValueProject` Project cell. The Shared
    // boolean is not a grid row: it lives in the identity header, where it
    // renders only when the group IS shared — `web-tier` is not, so neither the
    // row nor the marker is expected here.
    slug: "security-groups",
    setup: async (page) => {
      await installSecurityGroupsMock(page, { admin: true });
      await page.goto(`/security-groups/${SG_IDS.webTier}`);
    },
    expect: ["Project", /Rules\s*9/],
  },
  {
    // `web-golden-2026-06`: size 3650722201 B → `3.4 GiB`, and
    // min_disk 20 / min_ram 2048 MB → `20 GiB / 2 GiB`, so Min Disk and Min RAM
    // read in the same unit. Checksum wraps instead of ellipsizing.
    slug: "images",
    setup: async (page) => {
      await installImagesMock(page, { images: detailImages() });
      await page.goto(`/images/${IMG_IDS.webGolden}`);
    },
    expect: ["Size", "Min Disk / Min RAM", /GiB/],
  },
  {
    // The AMPHORA load balancer, not the OVN one: `amphora` renders as
    // `Amphora`. It is not a grid CELL, though — neither Provider nor Octavia
    // Flavor is a grid row, Provider because the header badge and this section's
    // own accordion meta already say it, Flavor because an Octavia flavor id is
    // an opaque UUID with no detail surface to route to. The word is inside
    // `#section-overview`, in that accordion meta, which is what this assertion
    // reads.
    slug: "load-balancers",
    setup: async (page) => {
      const lb = richAmphoraLb();
      await installLoadBalancerDetailMock(page, { lb });
      await page.goto(`/load-balancers/${lb.id}`);
    },
    expect: ["Amphora", "Admin State", "VIP Address"],
  },
  {
    // Auto-scaling ON, auto-healing off — the two sibling booleans read
    // `Yes`/`No`, and having one of each in a single render shows both values.
    // `kube_tag` is kept because it feeds the Version fallback.
    slug: "k8s",
    setup: async (page) => {
      const cluster = readyCluster({
        labels: {
          octavia_provider: "amphora",
          kube_tag: "v1.34.4",
          auto_scaling_enabled: "true",
        },
      });
      await installK8sDetailMock(page, { cluster });
      await page.goto(`/k8s/${cluster.uuid}`);
    },
    expect: ["Auto-scaling", "Auto-healing", "Kubernetes Version"],
  },
];

for (const screen of SCREENS) {
  test(`detail overview — ${screen.slug}`, async ({ page }) => {
    await screen.setup(page);

    const section = page.locator("#section-overview");
    await expect(section).toBeVisible();

    // A collapsed accordion header is "visible" too, so the assertion above
    // alone would prove nothing — open it, then require the values on screen.
    const trigger = section.getByRole("button").first();
    if ((await trigger.getAttribute("data-state")) === "closed") {
      await trigger.click();
    }
    for (const needle of screen.expect) {
      await expect(section).toContainText(needle);
    }
    if (screen.expectTitle?.length) {
      const titles = await section.locator("[title]").evaluateAll((els) => els.map((el) => el.getAttribute("title") ?? ""));
      for (const needle of screen.expectTitle) {
        const matcher = typeof needle === "string" ? new RegExp(needle) : needle;
        expect(titles.some((t) => matcher.test(t)), `expected some title attribute in #section-overview to match ${matcher} — got: ${JSON.stringify(titles)}`).toBe(true);
      }
    }
  });
}
