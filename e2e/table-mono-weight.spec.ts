import { test, expect, type Page } from "@playwright/test";

import { installVmListMock } from "./fixtures/mock-vms";
import { installKeypairsMock } from "./fixtures/mock-keypairs";
import { installFlavorsMock } from "./fixtures/mock-flavors";
import { installServerGroupsMock } from "./fixtures/mock-server-groups";
import { installVolumesMock, makeVolumes, VOL_IDS } from "./fixtures/mock-volumes";
import { installSnapshotsMock } from "./fixtures/mock-snapshots";
import { installBackupsMock } from "./fixtures/mock-backups";
import { installImagesMock, detailImages, makeImages, IMG_IDS } from "./fixtures/mock-images";
import { BUCKET, defaultObjects, installBucketsMock, seedBucketsEnv } from "./fixtures/mock-buckets";
import { installNetworksMock, installNetworkDetailMock, NET_IDS } from "./fixtures/mock-networks";
import { installPortsMock, installPortDetailMock, detailInstancePort } from "./fixtures/mock-ports";
import { installRoutersMock, installRouterDetailMock, detailRouter, defaultRouterFips, ROUTER_IDS } from "./fixtures/mock-routers";
import { installFloatingIpsMock } from "./fixtures/mock-floating-ips";
import { installSecurityGroupsMock, SG_IDS } from "./fixtures/mock-security-groups";
import { installLoadBalancersMock } from "./fixtures/mock-load-balancers";
import { installKeyManagerMock } from "./fixtures/mock-key-manager";
import { installSecretContainersMock } from "./fixtures/mock-secret-containers";
import { installDatabaseListMock } from "./fixtures/mock-databases";
import { installDatabaseConfigurationsMock } from "./fixtures/mock-database-configurations";
import { installDatabaseBackupsMock } from "./fixtures/mock-database-backups";
import { installSettingsMock } from "./fixtures/mock-settings";
import { installServerDetailMock, DETAIL_SERVER_ID } from "./fixtures/mock-server-detail";
import { installK8sDetailMock, readyCluster } from "./fixtures/mock-k8s-detail";
import { installDatabaseDetailMock } from "./fixtures/mock-database-detail";
import { installConfigurationDetailMock } from "./fixtures/mock-database-configuration-detail";
import { seedSession, singleProjectSession } from "./fixtures/mock-overview";

/**
 * Cross-screen proof of the mono-weight rule: a monospace value inside a data table cell
 * renders at `--fw-regular` (400) on both tiers — list (`DataTable`, a real <table>) and
 * detail (`SubResourceTable` and `KeyValueSection`, CSS grids of divs) — links included.
 * Mono outside a table keeps its slot's weight.
 *
 * Built to fail loudly, not to pass easily. Four guards:
 *
 *  1. WEIGHT — every collected mono cell is "400", except the sanctioned
 *     carriers, which are asserted to still be heavy rather than skipped.
 *  2. NO FAIL-OPEN — each screen declares a minimum mono-cell count, calibrated
 *     once from the observed census. A screen that renders nothing must fail,
 *     not pass silently.
 *  3. CLASS COVERAGE — the union of class attributes seen across the sweep must
 *     contain every module class the rule covers. This is what catches the
 *     collapsed-section hole: `.ruleCell` and `.ruleMono` live inside a
 *     `CollapsibleContent` that is closed by default, so a count-only guard
 *     would go green having never measured them.
 *  4. SCOPE + LINK — a known non-table mono element is still 500, and the two
 *     mono links the rule covers are 400 and still `--text-link`.
 */

// 1920 wide so `colClass: "optional"` columns (e.g. the /key-pairs Created
// cell) are actually in the DOM; 1600 tall so long tables do not virtualise out.
test.use({ viewport: { width: 1920, height: 1600 } });

/**
 * All 34 screens walk inside one test, deliberately.
 *
 * `playwright.config.ts` sets `fullyParallel: true`, so one-test-per-screen
 * would split the set across workers and the class-coverage guard — which needs
 * the union of everything seen — would pass vacuously on a fraction of it.
 * `mode: "serial"` fixes the sharing but aborts the run at the first failure,
 * which destroys the census: the whole point is to see every screen's count in
 * one pass, especially on a red run. So: one test, one page, a full walk, and
 * every failure accumulated and reported together at the end.
 */

/** `DataTable` renders a real table. */
const LIST_CELLS = "table td";
/**
 * `SubResourceTable` and `KeyValueSection` have no table ARIA roles — hook, not
 * role. Both put `data-cell` on each cell; the Overview grid carries none.
 */
const DETAIL_CELLS = "[data-cell]";

/**
 * Elements allowed to carry a heavy mono weight inside a cell. Matched by an
 * ancestor's class attribute; asserted to STILL be heavy, never skipped.
 */
const EXCEPTIONS = [
  // Badge `mono` uses `font-[family-name:var(--font-mono)]`, which never picked
  // up the base-layer weight; it keeps its own semibold by variant.
  { name: "Badge mono", match: "font-[family-name:var(--font-mono)]", weight: "600", local: null },
  // The unrecognized-status fallback must read as not a resolved label.
  // `src/components/patterns/status-indicator.test.tsx` documents this.
  { name: "StatusIndicator raw", match: "status-indicator-module__", weight: "500", local: "raw" },
  // A list Name cell is the row's identity, not a value: it keeps --fw-link
  // whatever its family, so /flavors — the only list with a mono name — reads at
  // the same weight as every other list's name link. The value-tier mono link
  // (SubResourceTable .monoLink) is not covered and stays 400; the link guard
  // below asserts both halves.
  { name: "Flavors mono name link", match: "flavor-module__", weight: "500", local: "nameButton" },
] as const;

interface MonoCell {
  weight: string;
  text: string;
  cls: string;
  exception: string | null;
}

/**
 * Every element inside `selector` that owns text of its own and computes to a
 * mono family. "Owns text" = has a direct non-empty text-node child, so a
 * wrapper never masquerades as the value and one value is never counted twice.
 */
async function collectMono(page: Page, selector: string): Promise<MonoCell[]> {
  return page.evaluate(
    ({ sel, exceptions }) => {
      const out: MonoCell[] = [];

      const classOf = (el: Element) => el.getAttribute("class") ?? "";

      const exceptionFor = (el: Element): string | null => {
        for (let node: Element | null = el; node; node = node.parentElement) {
          const cls = classOf(node);
          for (const ex of exceptions) {
            if (!cls.includes(ex.match)) continue;
            if (ex.local && !cls.includes(`__${ex.local}`)) continue;
            return ex.name;
          }
        }
        return null;
      };

      const walk = (el: Element) => {
        const own = Array.from(el.childNodes)
          .filter((n) => n.nodeType === Node.TEXT_NODE)
          .map((n) => n.textContent ?? "")
          .join("")
          .trim();
        const cs = getComputedStyle(el);
        if (own && /Plex Mono|monospace/i.test(cs.fontFamily)) {
          out.push({
            weight: cs.fontWeight,
            text: own.slice(0, 40),
            // Parent fallback so a bare inner <span> (StatusIndicator's text
            // node, ValueCell wrappers) still reports something identifiable.
            // Loose: a REQUIRED_CLASSES entry can be satisfied by a parent's
            // class. That risks a false green on class coverage only — the
            // per-screen weight assertion still bites on the element itself.
            cls: classOf(el) || classOf(el.parentElement ?? el),
            exception: exceptionFor(el),
          });
        }
        for (const child of Array.from(el.children)) walk(child);
      };

      for (const cell of Array.from(document.querySelectorAll(sel))) walk(cell);
      return out;
    },
    { sel: selector, exceptions: EXCEPTIONS.map((e) => ({ match: e.match, name: e.name, local: e.local })) },
  );
}

/**
 * Expand every closed disclosure so collapsed sub-tables are actually measured.
 *
 * Re-queries each pass: the locator is LIVE, so an indexed loop over a
 * shrinking count silently skips triggers. Detail pages also nest — the rules
 * `Collapsible` only becomes present-and-closed AFTER its outer section
 * accordion opens — so a single pass cannot reach it either.
 *
 * The closing assertion is the point: it makes the mechanism observable instead
 * of inferred. Without it, a selector that matches nothing exits at count === 0
 * and the only symptom is a confusing REQUIRED_CLASSES failure three tests on.
 */
async function expandAll(page: Page): Promise<void> {
  // `:not([aria-haspopup])` is what keeps this from running forever. A row's
  // Actions button is a Radix DropdownMenu trigger and carries exactly the
  // `data-state="closed"` + `aria-expanded="false"` a Collapsible trigger does.
  // On the list screens every such match is a menu trigger and there is no real
  // disclosure. Clicking them opens one menu and shuts the last, so the count
  // oscillates for the whole round budget, and once a menu is open its overlay
  // swallows the pointer — an unbounded click there waits out the entire test
  // budget and starves the remaining screens.
  // A popup trigger is not a disclosure; only a real one has no `aria-haspopup`.
  const closed = () =>
    page.locator('[data-state="closed"][aria-expanded="false"]:not([aria-haspopup]):visible');
  // Two rounds: opening an outer section mounts inner disclosures that were not
  // in the DOM at all on the first pass, and a section fed by its own sub-read
  // can mount later still. The pause between rounds lets those land.
  for (let round = 0; round < 3; round += 1) {
    for (let pass = 0; pass < 30; pass += 1) {
      if ((await closed().count()) === 0) break;
      // Bounded on purpose: a disclosure that will not open is a failure to
      // report in seconds, never a reason to hold the suite's whole budget.
      await closed().first().click({ timeout: 10_000 });
      await page.waitForTimeout(60);
    }
    await page.waitForTimeout(300);
    if ((await closed().count()) === 0) break;
  }
  expect(await closed().count(), "expandAll left a disclosure closed").toBe(0);
}

/**
 * Module classes whose weight this rule covers. Every one must be observed at
 * least once across the sweep — that is what proves a collapsed or unrendered
 * section did not quietly drop out of coverage.
 *
 * Turbopack emits CSS-module names as `<file-stem>-module__<hash>__<local>`, so
 * the match is a regex over the class attribute, not a fixed prefix.
 */
const REQUIRED_CLASSES: Array<{ file: string; local: string }> = [
  // list tier
  // Not security-group-cells.miniVal: RuleMiniTable renders inside a Radix
  // Tooltip popover (security-group-cells.tsx), which portals out of the
  // table entirely. Tooltip chrome, not a cell — it stays Medium.
  { file: "server-group-cells", local: "membersCount" },
  { file: "server-group-cells", local: "mono" },
  { file: "server-group-cells", local: "monoMuted" },
  { file: "keypair", local: "createdCell" },
  { file: "flavor", local: "numMono" },
  // Observed as a sanctioned 500 carrier, not as a 400 cell — see EXCEPTIONS.
  { file: "flavor", local: "nameButtonName" },
  { file: "SecretField", local: "value" },
  // detail tier
  { file: "SubResourceTable", local: "cMono" },
  { file: "SubResourceTable", local: "monoLink" },
  // Metadata, Properties, Labels and Encryption on the detail pages.
  { file: "KeyValueSection", local: "mono" },
  { file: "resource-detail", local: "ruleCell" },
  { file: "resource-detail", local: "stackIp" },
  { file: "resource-detail", local: "subnetCidr" },
  { file: "security-groups-detail", local: "mono" },
  { file: "security-groups-detail", local: "assocPortId" },
  // The rule table is the shared pattern both Ports and Load Balancers detail
  // expand into.
  { file: "SecurityGroupRuleTable", local: "ruleMono" },
];

const classKey = (c: { file: string; local: string }) => `${c.file}.${c.local}`;
const classRe = (c: { file: string; local: string }) =>
  new RegExp(`\\b${c.file}-module__[A-Za-z0-9_-]+__${c.local}\\b`);

interface ScreenSpec {
  slug: string;
  tier: "list" | "detail";
  /** Installs the screen's own mock and navigates. */
  setup: (page: Page) => Promise<void>;
  /**
   * Minimum mono cells this screen must render — calibrated from the observed
   * census, never a guess and never 0. A drop below it means a
   * column, a section or a disclosure stopped rendering; fix the coverage, do
   * not lower the number.
   */
  min: number;
}

/**
 * Turn on every `colClass: "optional"` column. They are hidden by default
 * (`effectiveColVis`), so without this the sweep never measures the Created
 * cell on /key-pairs, the Max / Project cells on /server-groups, or the rules
 * preview on /security-groups — a coverage hole the count guard cannot see.
 */
async function enableAllColumns(page: Page): Promise<void> {
  const trigger = page.getByRole("button", { name: /columns/i }).first();
  if ((await trigger.count()) === 0 || !(await trigger.isVisible())) return;
  await trigger.click();
  const menu = page.getByRole("menu");
  const off = menu.getByRole("menuitemcheckbox", { checked: false });
  for (let pass = 0; pass < 40; pass += 1) {
    const n = await off.count();
    if (n === 0) break;
    const item = off.first();
    if (await item.isDisabled()) break;
    await item.click();
  }
  await page.keyboard.press("Escape");
  await page.waitForTimeout(120);
}

/** A list surface may legitimately render an empty state; the `min` guard, not
 *  this wait, is what decides. Swallow the timeout and let the count speak. */
async function settle(page: Page, tier: "list" | "detail"): Promise<void> {
  try {
    await page.waitForSelector(tier === "list" ? "table tbody tr" : "[data-cell]", { timeout: 15_000 });
  } catch {
    /* no rows — reported as a count shortfall below */
  }
}

/**
 * Not swept, per their column configs:
 *  - `/k8s` — the cluster list declares no mono column at all.
 *  - `/settings/application-credentials` — name, roles and expiry are all Sans.
 * Both render zero mono cells, so including them would mean a `min: 0` guard,
 * which is precisely the fail-open this suite exists to prevent.
 */
const LIST_SCREENS: ScreenSpec[] = [
  { slug: "servers", tier: "list", min: 50,
    setup: async (p) => { await seedSession(p, singleProjectSession); await installVmListMock(p, {}); await p.goto("/servers"); } },
  { slug: "key-pairs", tier: "list", min: 6,
    setup: async (p) => { await seedSession(p, singleProjectSession); await installKeypairsMock(p, {}); await p.goto("/key-pairs"); } },
  { slug: "flavors", tier: "list", min: 42,
    setup: async (p) => { await seedSession(p, singleProjectSession); await installFlavorsMock(p, {}); await p.goto("/flavors"); } },
  { slug: "server-groups", tier: "list", min: 13,
    setup: async (p) => { await seedSession(p, singleProjectSession); await installServerGroupsMock(p, { admin: true }); await p.goto("/server-groups"); } },
  { slug: "instance-snapshots", tier: "list", min: 40,
    setup: async (p) => {
      await seedSession(p, singleProjectSession);
      // The default image set carries no snapshot-typed rows, so the list would
      // render empty. Flip the fixture's own factory output rather than author a
      // new one — `image_type: "snapshot"` is the discriminator the list reads.
      await installImagesMock(p, {
        images: makeImages().map((i) => ({ ...i, image_type: "snapshot", instance_uuid: "9d80f3c8-2f7f-4e0f-8b21-7f9c1e6a3b02" })),
      });
      await p.goto("/instance-snapshots");
    } },
  { slug: "volumes", tier: "list", min: 54,
    setup: async (p) => { await seedSession(p, singleProjectSession); await installVolumesMock(p, {}); await p.goto("/volumes"); } },
  { slug: "volume-snapshots", tier: "list", min: 20,
    setup: async (p) => { await seedSession(p, singleProjectSession); await installSnapshotsMock(p, {}); await p.goto("/volume-snapshots"); } },
  { slug: "backups", tier: "list", min: 41,
    setup: async (p) => { await seedSession(p, singleProjectSession); await installBackupsMock(p, {}); await p.goto("/backups"); } },
  { slug: "images", tier: "list", min: 56,
    setup: async (p) => { await seedSession(p, singleProjectSession); await installImagesMock(p, {}); await p.goto("/images"); } },
  { slug: "buckets", tier: "list", min: 6,
    setup: async (p) => { await seedBucketsEnv(p); await installBucketsMock(p, {}); await p.goto("/buckets"); } },
  { slug: "bucket-objects", tier: "list", min: 2,
    setup: async (p) => {
      await seedSession(p, singleProjectSession);
      await seedBucketsEnv(p);
      await installBucketsMock(p, { objects: { [BUCKET.assets]: defaultObjects() } });
      await p.goto(`/buckets/${BUCKET.assets}`);
    } },
  { slug: "networks", tier: "list", min: 28,
    setup: async (p) => { await seedSession(p, singleProjectSession); await installNetworksMock(p, {}); await p.goto("/networks"); } },
  { slug: "ports", tier: "list", min: 38,
    setup: async (p) => { await seedSession(p, singleProjectSession); await installPortsMock(p, {}); await p.goto("/ports"); } },
  { slug: "routers", tier: "list", min: 37,
    setup: async (p) => { await seedSession(p, singleProjectSession); await installRoutersMock(p, {}); await p.goto("/routers"); } },
  { slug: "floating-ips", tier: "list", min: 14,
    setup: async (p) => { await seedSession(p, singleProjectSession); await installFloatingIpsMock(p, {}); await p.goto("/floating-ips"); } },
  { slug: "security-groups", tier: "list", min: 18,
    setup: async (p) => { await seedSession(p, singleProjectSession); await installSecurityGroupsMock(p, {}); await p.goto("/security-groups"); } },
  { slug: "load-balancers", tier: "list", min: 50,
    setup: async (p) => { await seedSession(p, singleProjectSession); await installLoadBalancersMock(p, {}); await p.goto("/load-balancers"); } },
  { slug: "key-manager", tier: "list", min: 14,
    setup: async (p) => { await seedSession(p, singleProjectSession); await installKeyManagerMock(p, {}); await p.goto("/key-manager"); } },
  { slug: "secret-containers", tier: "list", min: 13,
    setup: async (p) => { await seedSession(p, singleProjectSession); await installSecretContainersMock(p, {}); await p.goto("/secret-containers"); } },
  { slug: "databases", tier: "list", min: 3,
    setup: async (p) => { await seedSession(p, singleProjectSession); await installDatabaseListMock(p, {}); await p.goto("/databases"); } },
  { slug: "database-configurations", tier: "list", min: 7,
    setup: async (p) => { await seedSession(p, singleProjectSession); await installDatabaseConfigurationsMock(p, {}); await p.goto("/database-configurations"); } },
  // Size cells, datastore versions and the deleted database's bare id.
  { slug: "database-backups", tier: "list", min: 11,
    setup: async (p) => { await seedSession(p, singleProjectSession); await installDatabaseBackupsMock(p, {}); await p.goto("/database-backups"); } },
  { slug: "settings-ec2", tier: "list", min: 4,
    setup: async (p) => { await seedSession(p, singleProjectSession); await installSettingsMock(p, {}); await p.goto("/settings/ec2"); } },
];

const DETAIL_SCREENS: ScreenSpec[] = [
  { slug: "servers-detail", tier: "detail", min: 19,
    setup: async (p) => {
      await seedSession(p, singleProjectSession);
      await installServerDetailMock(p, {});
      await p.goto(`/servers/${DETAIL_SERVER_ID}`);
    } },
  { slug: "volumes-detail", tier: "detail", min: 3,
    setup: async (p) => {
      await installVolumesMock(p, {
        volumes: makeVolumes().map((v) => (v.status === "creating" ? { ...v, status: "available" } : { ...v })),
      });
      await p.goto(`/volumes/${VOL_IDS["boot-web-prod-01"]}`);
    } },
  { slug: "networks-detail", tier: "detail", min: 16,
    setup: async (p) => { await seedSession(p, singleProjectSession); await installNetworkDetailMock(p, { admin: true }); await p.goto(`/networks/${NET_IDS["prod-internal"]}`); } },
  { slug: "ports-detail", tier: "detail", min: 7,
    setup: async (p) => { await seedSession(p, singleProjectSession); await installPortDetailMock(p, { port: detailInstancePort() }); await p.goto(`/ports/${detailInstancePort().id}`); } },
  { slug: "routers-detail", tier: "detail", min: 10,
    setup: async (p) => {
      await seedSession(p, singleProjectSession);
      // The detail mock defaults `fips` to [], so the Floating IPs table renders
      // empty and the shared `.monoLink` cross-link (its only mock-reachable
      // consumer) is never measured. Borrow the list fixture's own rows.
      await installRouterDetailMock(p, {
        admin: true,
        router: detailRouter(),
        fips: defaultRouterFips()[ROUTER_IDS["prod-router"]],
      });
      await p.goto(`/routers/${detailRouter().id}`);
    } },
  { slug: "security-groups-detail", tier: "detail", min: 27,
    setup: async (p) => { await seedSession(p, singleProjectSession); await installSecurityGroupsMock(p, { admin: true }); await p.goto(`/security-groups/${SG_IDS.webTier}`); } },
  { slug: "images-detail", tier: "detail", min: 8,
    setup: async (p) => { await seedSession(p, singleProjectSession); await installImagesMock(p, { images: detailImages() }); await p.goto(`/images/${IMG_IDS.webGolden}`); } },
  { slug: "k8s-detail", tier: "detail", min: 11,
    setup: async (p) => {
      const cluster = readyCluster({});
      await seedSession(p, singleProjectSession);
      await installK8sDetailMock(p, { cluster });
      await p.goto(`/k8s/${cluster.uuid}`);
    } },
  { slug: "databases-detail", tier: "detail", min: 9,
    setup: async (p) => { await seedSession(p, singleProjectSession); const { instance } = await installDatabaseDetailMock(p); await p.goto(`/databases/${instance.id}`); } },
  { slug: "database-configurations-detail", tier: "detail", min: 8,
    setup: async (p) => { await seedSession(p, singleProjectSession); await installConfigurationDetailMock(p); await p.goto("/database-configurations/cg1"); } },
];

const ALL_SCREENS = [...LIST_SCREENS, ...DETAIL_SCREENS];

test("mono values inside table cells are Regular on every screen", async ({ page }) => {
  // 34 navigations, each with its own mock install and (detail tier) a full
  // disclosure expansion. Well past the default per-test budget.
  test.setTimeout(900_000);

  const census: string[] = [];
  const failures: string[] = [];
  const seenClasses = new Set<string>();
  const seenExceptions = new Map<string, string>();

  for (const s of ALL_SCREENS) {
    let cells: MonoCell[] = [];
    try {
      await s.setup(page);
      await settle(page, s.tier);
      if (s.tier === "list") await enableAllColumns(page);
      // Both tiers, though in practice only the detail tier has anything to
      // open: no list screen carries a disclosure, and the /security-groups rules
      // preview lives in a Tooltip popover (see the REQUIRED_CLASSES note on
      // `miniVal`), which is chrome rather than a section and is out of scope.
      await expandAll(page);
      cells = await collectMono(page, s.tier === "list" ? LIST_CELLS : DETAIL_CELLS);
    } catch (err) {
      // A setup/expand failure is a coverage failure, not a reason to stop the
      // walk — the census is only useful when every screen reports.
      failures.push(`${s.slug}: setup or expandAll threw — ${(err as Error).message.split("\n")[0]}`);
    }

    census.push(`${s.slug}=${cells.length}`);
    console.log(`[mono] ${s.slug}: ${cells.length} mono cells (min ${s.min})`);

    for (const c of cells) {
      for (const req of REQUIRED_CLASSES) if (classRe(req).test(c.cls)) seenClasses.add(classKey(req));
      if (c.exception) seenExceptions.set(c.exception, c.weight);
    }

    // Guard 2 — no fail-open. A screen that renders no mono value fails.
    if (cells.length < s.min) {
      failures.push(`${s.slug}: rendered ${cells.length} mono cells, expected at least ${s.min}`);
    }

    // Guard 1 — weight. Exceptions are checked, never skipped.
    for (const c of cells) {
      if (!c.exception) {
        if (c.weight !== "400") failures.push(`${s.slug}: weight ${c.weight} "${c.text}" [${c.cls}]`);
        continue;
      }
      const ex = EXCEPTIONS.find((e) => e.name === c.exception)!;
      if (c.weight !== ex.weight) {
        failures.push(`${s.slug}: ${ex.name} must stay ${ex.weight}, got ${c.weight} — "${c.text}"`);
      }
    }
  }

  console.log(`[mono] census: ${census.join(" ")}`);
  console.log(`[mono] exceptions observed: ${JSON.stringify([...seenExceptions])}`);

  // Guard 3 — class coverage. This is what catches a collapsed section: a
  // count-only guard would go green having never measured .ruleCell/.ruleMono.
  const missing = REQUIRED_CLASSES.map(classKey).filter((c) => !seenClasses.has(c));
  if (missing.length) {
    failures.push(
      `never observed: ${missing.join(", ")} — the section did not render (most likely a ` +
        `CollapsibleContent that stayed closed). Fix the setup, do not drop the class.`,
    );
  }

  expect(failures, "mono table cells must be 400 on every screen").toEqual([]);
});

test("scope guard — non-table mono keeps its weight", async ({ page }) => {
  await seedSession(page, singleProjectSession);
  await installVolumesMock(page, {});
  await page.goto("/volumes");
  // `resource-list.module.css .showingMono` — the "N of M" showing count
  // (ResourceListClient.tsx). Toolbar chrome, not a cell: it must not have
  // moved to 400.
  //
  // A failure on toBeVisible() here means the count did not render — it does
  // not mean scope leaked. Only the weight assertion below carries that meaning.
  const count = page.locator('[class*="__showingMono"]').first();
  await expect(count).toBeVisible();
  expect(await count.evaluate((el) => getComputedStyle(el).fontWeight)).toBe("500");
});

test("link guard — mono links are Regular and still link-coloured", async ({ page }) => {
  await seedSession(page, singleProjectSession);
  await installFlavorsMock(page, {});
  await page.goto("/flavors");
  const flavorName = page.locator('table td [class*="__nameButtonName"]').first();
  await expect(flavorName).toBeVisible();
  const flavorStyle = await flavorName.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { weight: cs.fontWeight, color: cs.color, family: cs.fontFamily };
  });
  expect(flavorStyle.family).toMatch(/Plex Mono|monospace/i);
  // Row identity, not a value: --fw-link, same as every other list's name link.
  expect(flavorStyle.weight).toBe("500");
  // The rule changes weight only, never colour: resolve --text-link through
  // the same channel (a probe element's computed colour) so hex/oklch/rgb
  // authoring differences cannot weaken the assertion into a regex.
  const linkColor = await page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.color = "var(--text-link)";
    document.body.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    return c;
  });
  expect(flavorStyle.color).toBe(linkColor);

  await seedSession(page, singleProjectSession);
  await installRouterDetailMock(page, {
    admin: true,
    router: detailRouter(),
    fips: defaultRouterFips()[ROUTER_IDS["prod-router"]],
  });
  await page.goto(`/routers/${detailRouter().id}`);
  await settle(page, "detail");
  await expandAll(page);
  // The value-tier mono link is the other half of the rule and stays Regular —
  // asserting both in one test is what keeps the carve-out from widening.
  const fipLink = page.locator('[data-cell] [class*="__monoLink"]').first();
  await expect(fipLink).toBeVisible();
  expect(await fipLink.evaluate((el) => getComputedStyle(el).fontWeight)).toBe("400");
});
