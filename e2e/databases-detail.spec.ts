/**
 * Managed Database (Trove) DETAIL E2E — `/databases/[id]`
 * (`DatabasesDetailClient.tsx`). Covers the display-by-ID journey.
 *
 * Scope is intentionally the read path plus the replica create journey and the
 * overview facts. This spec asserts the primary read renders correctly and the
 * four non-ready page states (loading/not-found/load-error/transitional) each
 * resolve to the right surface.
 */
import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import {
  installDatabaseDetailMock,
  readyInstance,
  readyUsers,
  readyDatabases,
  readyBackups,
  REPLICA_1,
  REPLICA_1_ID,
  SOURCE_NETWORK_ID,
} from "./fixtures/mock-database-detail";

test.describe.configure({ mode: "parallel" });

/** Scopes to one `DetailField` row (label + value) — the header Badge, the
 *  Accordion trigger's meta text, and the OverviewGrid value all render the
 *  same string for e.g. "MariaDB 11.4", so a page-wide `getByText` strict-
 *  mode-violates; this pins the assertion to the actual field value cell. */
function fieldValue(page: import("@playwright/test").Page, label: string) {
  // `data-field` is DetailField's own stable hook — a hashed-class filter would
  // have to guess which wrapper held the label, which is exactly what breaks
  // when a field gains a hint row.
  return page.locator(`[data-field="${label}"]`).locator('[class*="ovValue"]');
}

test.describe("Databases detail — entry + happy path (mock)", () => {
  test("authenticated → header, overview, access, databases, users, replicas, backups render with no console errors", async ({ page }) => {
    const errors: string[] = [];
    page.on("console", (msg) => { if (msg.type() === "error") errors.push(msg.text()); });

    const { instance } = await installDatabaseDetailMock(page);
    await page.goto(`/databases/${instance.id}`);

    const heading = page.getByRole("heading", { name: instance.name });
    await expect(heading).toBeVisible();
    await expect(heading.locator("xpath=../..").getByText("Active", { exact: true })).toBeVisible();

    // Overview
    await expect(fieldValue(page, "Datastore")).toContainText("MariaDB 11.4");
    await expect(fieldValue(page, "Version Number")).toContainText("11.4.10");
    // The NAME alone — the specs live in the flavor dialog and the link title.
    await expect(fieldValue(page, "Flavor")).toContainText("db.medium");
    await expect(fieldValue(page, "Flavor")).not.toContainText("2 vCPU");
    await expect(fieldValue(page, "Volume")).toContainText("42 / 100 GB used");
    await expect(fieldValue(page, "Replication")).toContainText("Primary · 2 replicas");
    await expect(fieldValue(page, "Configuration Group")).toContainText("mariadb-prod-tuning");

    // The address the cloud serves, and the network it sits on. Public access is
    // not offered — see the Access describe below.
    await expect(fieldValue(page, "IP Address")).toContainText("10.20.4.31");
    await expect(fieldValue(page, "Network")).toContainText("internal");
    // Allowed CIDRs and Hostname are not shown — see the Access describe below.
    await expect(page.getByText("Allowed CIDRs")).toHaveCount(0);
    await expect(page.getByText("Hostname")).toHaveCount(0);

    // Databases / Users / Backups / Replicas rows — schema names repeat as
    // Tag chips inside the Users table's Databases column, so scope to the
    // first match; presence, not uniqueness, is under test here.
    for (const db of readyDatabases()) await expect(page.getByText(db.name, { exact: true }).first()).toBeVisible();
    for (const user of readyUsers()) await expect(page.getByText(user.name, { exact: true }).first()).toBeVisible();
    for (const backup of readyBackups(instance.id)) await expect(page.getByText(backup.name, { exact: true }).first()).toBeVisible();
    await expect(page.getByText("db-replica-eu-1")).toBeVisible();
    await expect(page.getByText("db-replica-eu-2")).toBeVisible();

    expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
  });

  test("not-found → DetailNotFound renders, no header", async ({ page }) => {
    await installDatabaseDetailMock(page, { notFound: true });
    await page.goto(`/databases/${readyInstance().id}`);
    await expect(page.getByText("Database not found")).toBeVisible();
    await expect(page.getByRole("heading", { name: "db-primary-eu" })).toHaveCount(0);
  });

  test("load-error → DetailLoadError renders with Retry", async ({ page }) => {
    await installDatabaseDetailMock(page, {
      fail: { status: 500, body: { message: "internal error" } },
    });
    await page.goto(`/databases/${readyInstance().id}`);
    await expect(page.getByText("Couldn’t load this database")).toBeVisible();
    await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  });

  test("loading → skeleton renders before the primary read resolves", async ({ page }) => {
    await installDatabaseDetailMock(page, { delayMs: 60_000 });
    await page.goto(`/databases/${readyInstance().id}`);
    await expect(page.getByRole("heading", { name: "db-primary-eu" })).toHaveCount(0);
    await expect(page.locator('[class*="skel"]').first()).toBeVisible();
  });

  test("transitional status (BUILD) locks actions", async ({ page }) => {
    const instance = readyInstance({ status: "BUILD", operating_status: "" });
    await installDatabaseDetailMock(page, { instance });
    await page.goto(`/databases/${instance.id}`);
    await expect(page.getByRole("button", { name: "Back up now" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Restart" })).toBeDisabled();
  });

  // Zero axe violations at any impact level, color-contrast excepted
  // (CONTRIBUTING.md, "Accessibility baseline").
  test("basic axe sweep — ready state (color-contrast excepted)", async ({ page }) => {
    const { instance } = await installDatabaseDetailMock(page);
    await page.goto(`/databases/${instance.id}`);
    await expect(page.getByRole("heading", { name: instance.name })).toBeVisible();
    const results = await new AxeBuilder({ page }).disableRules(["color-contrast"]).analyze();
    expect(
      results.violations,
      results.violations.map((v) => `${v.id} (${v.impact}): ${v.help}`).join("\n"),
    ).toEqual([]);
  });
});

/* ========================================================================== *
 * OVERVIEW — the flavor, and what Locality means                             *
 * ========================================================================== */

test.describe("Databases detail — Overview flavor (mock)", () => {
  // A Trove flavor IS a Nova flavor — `trove/flavor/models.py` fetches it
  // through the Nova client and serializes the Nova id as `str_id` — so the
  // name opens the same dialog the Flavors list opens, carrying the fields the
  // Trove read never returns.
  test("the flavor name opens the shared flavor dialog", async ({ page }) => {
    const { instance } = await installDatabaseDetailMock(page);
    await page.goto(`/databases/${instance.id}`);
    const flavor = page.locator('[data-field="Flavor"]').getByRole("button", { name: "db.medium" });
    await expect(flavor).toBeVisible();
    await flavor.click();
    const dlg = page.getByRole("dialog");
    await expect(dlg.getByRole("heading", { name: /db\.medium/ })).toBeVisible();
    // Root Disk is Nova's and is exactly the kind of fact the Trove read never
    // returns — proof this is the shared catalogue dialog and not a local
    // restatement of what the instance already knew. (The extra specs live
    // behind the dialog's own Details disclosure and are its business, not
    // this journey's.)
    await expect(dlg.getByText("vCPUs")).toBeVisible();
    await expect(dlg.getByText("Root Disk")).toBeVisible();
  });

  // Ordinary, not an error: a flavor is deletable while the instances built
  // from it keep running. It must not become a link onto an empty dialog.
  test("an unresolved flavor stays plain text", async ({ page }) => {
    const { instance } = await installDatabaseDetailMock(page, { novaFlavorMissing: true });
    await page.goto(`/databases/${instance.id}`);
    const field = page.locator('[data-field="Flavor"]');
    await expect(field).toContainText("db.medium");
    await expect(field.getByRole("button")).toHaveCount(0);
  });

  // The name is Trove's and explains nothing on its own, so the field carries
  // its explanation rather than being dropped: it is a Nova server-group policy
  // governing where an instance and its replicas are placed relative to each
  // other (trove/common/server_group.py:46-56).
  test("Locality carries an explanation on the label", async ({ page }) => {
    const { instance } = await installDatabaseDetailMock(page);
    await page.goto(`/databases/${instance.id}`);
    const marker = page.getByRole("img", { name: "About Locality" });
    await expect(marker).toBeVisible();
    await marker.hover();
    await expect(page.getByRole("tooltip")).toContainText("separate compute hosts");
  });
});

/* ========================================================================== *
 * ACCESS — what Trove can actually tell us                                   *
 * ========================================================================== */

test.describe("Databases detail — Access facts in Overview (mock)", () => {
  // Public access is not offered anywhere in the product. Asserted on an
  // instance that HAS a floating IP, which is what proves the field is hidden
  // rather than merely empty.
  test("no public-access surface at all; the served address is just IP Address", async ({
    page,
  }) => {
    const { instance } = await installDatabaseDetailMock(page);
    await page.goto(`/databases/${instance.id}`);
    await expect(fieldValue(page, "IP Address")).toContainText("10.20.4.31");
    await expect(page.locator('[data-field="Public Address"]')).toHaveCount(0);
    await expect(page.locator('[data-field="Private Address"]')).toHaveCount(0);
    await expect(page.getByText("203.0.113.40")).toHaveCount(0);

    await page.getByRole("button", { name: "More" }).click();
    await expect(page.getByRole("menuitem", { name: /Edit access/ })).toHaveCount(0);
    // The rest of the menu is untouched.
    await expect(page.getByRole("menuitem", { name: /Edit name/ })).toBeVisible();
  });

  // The network the instance sits on: named, and a link to its own page. The
  // instance read carries only the Neutron id, so the name is a second read;
  // the field degrades to the id — still a legal link target — if it fails.
  test("the network is named and links to its detail page", async ({ page }) => {
    const { instance } = await installDatabaseDetailMock(page);
    await page.goto(`/databases/${instance.id}`);
    const link = page.locator('[data-field="Network"]').getByRole("link");
    await expect(link).toHaveText("internal");
    await expect(link).toHaveAttribute("href", `/networks/${SOURCE_NETWORK_ID}`);
  });

  // A failed name read must not cost the link: the id the instance carries is
  // the route parameter, so the link still goes to the right page.
  test("an unresolved network name still links, by id", async ({ page }) => {
    const { instance } = await installDatabaseDetailMock(page, { networkNameMissing: true });
    await page.goto(`/databases/${instance.id}`);
    const link = page.locator('[data-field="Network"]').getByRole("link");
    await expect(link).toHaveAttribute("href", `/networks/${SOURCE_NETWORK_ID}`);
    await expect(link).toHaveText(SOURCE_NETWORK_ID);
  });

  // There is no Allowed CIDRs field. It would report stored intent that can
  // never be reconciled against enforcement — the security group belongs to
  // Trove's own service project and a tenant cannot read it — and two opposite
  // realities would render as one sentence: a recorded `[]` means no ingress
  // rules at all, while an ABSENT key means Trove creates the group on
  // `0.0.0.0/0` (see `TroveAccess` in src/lib/openstack/trove.ts).
  test("no Allowed CIDRs field, on an instance that records ranges and on one that does not", async ({
    page,
  }) => {
    const withRanges = await installDatabaseDetailMock(page);
    await page.goto(`/databases/${withRanges.instance.id}`);
    await expect(page.getByText("Allowed CIDRs")).toHaveCount(0);
    await expect(page.getByText("10.20.0.0/16")).toHaveCount(0);

    const noRanges = await installDatabaseDetailMock(page, {
      instance: readyInstance({ access: { is_public: false } }),
    });
    await page.goto(`/databases/${noRanges.instance.id}`);
    await expect(page.getByText("Allowed CIDRs")).toHaveCount(0);
  });

  // There is no Hostname field: it is set once at create and only under
  // `trove_dns_support`, which is off by default (upstream: trove/common/cfg.py),
  // so an instance normally has none and the field would be a permanent em dash.
  test("no Hostname field", async ({ page }) => {
    const { instance } = await installDatabaseDetailMock(page);
    await page.goto(`/databases/${instance.id}`);
    await expect(page.getByText("Hostname")).toHaveCount(0);
  });

  // There is no Access section: the address and network live in Overview, and
  // Visibility, Allowed CIDRs and Hostname are not shown (see `TroveAccess` in
  // src/lib/openstack/trove.ts).
  test("no Access section, and nothing asserts a visibility", async ({ page }) => {
    const { instance } = await installDatabaseDetailMock(page, {
      // The case a Visibility field would get wrong: Trove recorded no access
      // at all, so nothing may claim the instance is Private.
      instance: readyInstance({ access: undefined }),
    });
    await page.goto(`/databases/${instance.id}`);
    await expect(page.locator("#section-access")).toHaveCount(0);
    await expect(page.locator('[data-field="Visibility"]')).toHaveCount(0);
    await expect(page.getByText("Private", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Allowed CIDRs")).toHaveCount(0);
    await expect(page.getByText("Hostname")).toHaveCount(0);
    // The address it does serve is still there.
    await expect(fieldValue(page, "IP Address")).toContainText("10.20.4.31");
  });
});

/**
 * Create Replica — the create journey for a replica. A replica is a full
 * database instance, so this is a create, not a sub-resource add.
 *
 * The assertion is the request BODY, not a toast string: the whole point of
 * this flow is that the keys a normal create requires must be absent, and
 * only a body assertion can prove that.
 */
test.describe("Databases detail — Create replica (mock)", () => {
  test("primary → dialog defaults the network from the source and posts a replica_of body", async ({ page }) => {
    const { instance, createdInstances } = await installDatabaseDetailMock(page);
    await page.goto(`/databases/${instance.id}`);
    await expect(page.getByRole("heading", { name: instance.name })).toBeVisible();

    await page.getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: /Create replica/ }).click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();

    // Four fields and nothing else — no flavor, volume or version control,
    // because Trove rejects all three for a replica.
    await expect(dialog.getByLabel("Name", { exact: false })).toBeVisible();
    await expect(dialog.getByLabel(/^Network/)).toBeVisible();
    await expect(dialog.getByLabel("Configuration group")).toBeVisible();
    await expect(dialog.getByLabel("Allowed source ranges")).toBeVisible();
    await expect(dialog.getByLabel(/flavor/i)).toHaveCount(0);

    await dialog.getByLabel("Name", { exact: false }).fill("db-primary-eu-replica");
    await dialog.getByRole("button", { name: /^Create/ }).click();

    await expect.poll(() => createdInstances.length).toBe(1);
    const body = createdInstances[0];
    expect(body).toMatchObject({
      name: "db-primary-eu-replica",
      replica_of: instance.id,
      nics: [{ network_id: SOURCE_NETWORK_ID }],
    });
    // The keys Trove rejects for a replica.
    for (const key of ["flavorRef", "datastore", "volume", "locality", "users", "databases"]) {
      expect(body, `sent ${key}`).not.toHaveProperty(key);
    }
    // And the two this product never sends.
    expect(body).not.toHaveProperty("availability_zone");
    expect(body).not.toHaveProperty("replica_count");
  });

  test("a replica offers no Create replica action — Trove refuses a replica of a replica", async ({ page }) => {
    const replicaSource = readyInstance({
      replicas: undefined,
      replica_of: { id: REPLICA_1_ID },
    });
    const { instance } = await installDatabaseDetailMock(page, {
      instance: replicaSource,
      replicaInstances: [REPLICA_1],
    });
    await page.goto(`/databases/${instance.id}`);
    await expect(page.getByRole("heading", { name: instance.name })).toBeVisible();

    await page.getByRole("button", { name: "More" }).click();
    await expect(page.getByRole("menuitem", { name: /Promote to primary/ })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: /Create replica/ })).toHaveCount(0);
  });
});

/**
 * Sub-table GEOMETRY — the floor + share width model.
 *
 * These assertions need a browser: the unit tests pin the template STRING that
 * `buildAutoTemplate` emits, which is true whether or not the element it lands
 * on can lay those tracks out. Both defects this covers were invisible to
 * Vitest — the skeleton's container was `display: flex`, so its subgrid rows
 * collapsed to one track, and a `width: fit-content` wrapper would resolve the
 * shares against a max-content pass and silently reinstate content-driven
 * widths.
 */
test.describe("Databases detail — sub-table column geometry (mock)", () => {
  test("every data track is minmax(floor, share fr); the sparse section divides its width", async ({ page }) => {
    const { instance } = await installDatabaseDetailMock(page);
    await page.goto(`/databases/${instance.id}`);
    await expect(page.getByRole("heading", { name: instance.name })).toBeVisible();
    // Sections mount their own skeleton first; wait for the real tables.
    await page.locator('[class*="scrollInner"]').first().waitFor();
    await expect(page.getByTestId("section-loading")).toHaveCount(0);

    const grids = await page.evaluate(() =>
      [...document.querySelectorAll('[class*="scrollInner"]')].map((g) => {
        const cs = getComputedStyle(g);
        return {
          inline: (g as HTMLElement).style.gridTemplateColumns,
          computed: cs.gridTemplateColumns,
          width: cs.width,
          minWidth: cs.minWidth,
        };
      }),
    );

    expect(grids.length).toBeGreaterThan(0);
    for (const g of grids) {
      // No intrinsic keyword may reach a track: fit-content() inside minmax()
      // is rejected by the parser and drops the whole declaration.
      expect(g.inline).not.toContain("fit-content");
      expect(g.inline).not.toContain("max-content");
      expect(g.inline).toMatch(/minmax\(\d+px, [\d.]+fr\)/);
      // An fr share only resolves against a definite width.
      expect(g.width).not.toBe("fit-content");
      expect(g.minWidth).toBe("min-content");
      // Every track resolved to real pixels rather than collapsing.
      for (const track of g.computed.split(" ")) expect(parseFloat(track)).toBeGreaterThan(0);
    }

    // The Replicas section is the sparse case (name · status): it must divide
    // its width, not concentrate it in Name.
    const sparse = grids.find((g) => g.inline === "minmax(140px, 1.8fr) minmax(120px, 1fr)");
    expect(sparse, "the Replicas section's two-column template").toBeDefined();
    const [nameW, statusW] = sparse!.computed.split(" ").map(parseFloat);
    expect(nameW / (nameW + statusW)).toBeGreaterThan(0.55);
    expect(nameW / (nameW + statusW)).toBeLessThan(0.72);
  });

  test("a section skeleton lays out the same tracks as the table it stands in for", async ({ page }) => {
    const { instance } = await installDatabaseDetailMock(page);
    // Registered AFTER the fixture, so this route wins: the page settles while
    // the Users section alone is still loading.
    await page.route(`**/instances/${instance.id}/users`, async (route) => {
      await new Promise((r) => setTimeout(r, 4000));
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ users: [] }) });
    });
    await page.goto(`/databases/${instance.id}`);
    await expect(page.getByRole("heading", { name: instance.name })).toBeVisible();

    const skel = page.getByTestId("section-loading").first();
    await expect(skel).toBeVisible();

    const geometry = await skel.evaluate((el) => {
      const cs = getComputedStyle(el);
      const row = el.firstElementChild as HTMLElement;
      return {
        display: cs.display,
        columns: cs.gridTemplateColumns,
        bars: [...row.children].map((b) => Math.round(b.getBoundingClientRect().width)),
        barTops: [...row.children].map((b) => Math.round(b.getBoundingClientRect().top)),
      };
    });

    expect(geometry.display).toBe("grid");
    // More than one resolved track — a collapsed subgrid reports exactly one.
    expect(geometry.columns.split(" ").length).toBeGreaterThan(1);
    // The bars sit side by side on one row, not stacked in a single column.
    expect(new Set(geometry.barTops).size).toBe(1);
    expect(new Set(geometry.bars).size).toBeGreaterThan(1);
  });
});
