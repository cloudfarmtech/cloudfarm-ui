/**
 * The shared resource-link treatment, as the browser actually renders it.
 *
 * `src/styles/resource-link.css` states one recipe for every resource-name link
 * in the product: the underline is DECLARED at rest and merely transparent, so
 * hover fades its colour in instead of snapping a line into existence. None of
 * that is checkable in jsdom, which computes no cascade — the unit contract
 * (`ResourceNameLink.test.tsx`) can only pin that the class is present. This
 * spec pins what the class does, on the Instances list's Name column, which is
 * the canonical consumer; every other consumer wears the same class, so one screen
 * is the right amount of coverage (one pattern contract test, not one per consumer).
 *
 * What is asserted:
 *   1. at rest — `--text-link` ink, `underline` declared, colour transparent
 *   2. on hover — `--color-primary-hover` ink, underline colour = the ink
 *   3. on keyboard focus — the underline shows outright, plus a focus outline
 *      in the focus blue (never brand primary)
 *   4. the browser's own tooltip is gone: no `title` on the link
 *   5. the truncation reveal fires only on real clipping, and is reachable by
 *      keyboard, not just by pointer
 *
 * Runs against the mock — no live cloud is touched.
 */
import { test, expect, type Locator, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import { installVmListMock, stableServers } from "./fixtures/mock-vms";
import { seedSession, singleProjectSession } from "./fixtures/mock-overview";

const VM_LIST = "/servers";

/** The design tokens this recipe is written against, resolved to the values the
 *  engine reports, so a token rename fails loudly here instead of silently
 *  passing against a stale literal. */
async function tokens(page: Page) {
  return page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    const probe = document.createElement("span");
    document.body.appendChild(probe);
    const resolve = (name: string) => {
      probe.style.color = cs.getPropertyValue(name).trim();
      const v = getComputedStyle(probe).color;
      return v;
    };
    const out = {
      link: resolve("--text-link"),
      hover: resolve("--color-primary-hover"),
      ring: resolve("--color-ring"),
    };
    probe.remove();
    return out;
  });
}

function decoration(link: Locator) {
  return link.evaluate((el) => {
    const s = getComputedStyle(el);
    return {
      color: s.color,
      line: s.textDecorationLine,
      decorationColor: s.textDecorationColor,
      thickness: s.textDecorationThickness,
      offset: s.textUnderlineOffset,
      skip: s.textDecorationSkipInk,
      outlineWidth: s.outlineWidth,
      outlineColor: s.outlineColor,
      outlineStyle: s.outlineStyle,
    };
  });
}

async function gotoList(page: Page) {
  await seedSession(page, singleProjectSession);
  await installVmListMock(page, { servers: stableServers });
  await page.goto(VM_LIST);
}

function nameLink(page: Page, name: string) {
  return page.getByRole("link", { name, exact: true });
}

test.describe("Resource links — the shared hover treatment", () => {
  test("declares the underline at rest and keeps it invisible until hover", async ({ page }) => {
    await gotoList(page);
    const t = await tokens(page);
    const link = nameLink(page, stableServers[0].name);
    await expect(link).toBeVisible();

    const rest = await decoration(link);
    expect(rest.color).toBe(t.link);
    // Declared, not toggled — this is what lets the reveal be a colour fade
    // rather than a line appearing out of nothing.
    expect(rest.line).toBe("underline");
    expect(rest.decorationColor).toBe("rgba(0, 0, 0, 0)");
    expect(rest.thickness).toBe("1px");
    expect(rest.offset).toBe("3px");
    expect(rest.skip).toBe("auto");

    await link.hover();
    // The transition is --dur-fast; wait for the settled value rather than
    // sampling mid-fade.
    await expect
      .poll(async () => (await decoration(link)).decorationColor)
      .toBe(t.hover);
    const hovered = await decoration(link);
    expect(hovered.color).toBe(t.hover);
    // `currentColor` — the line is the ink, never a second colour of its own.
    expect(hovered.decorationColor).toBe(hovered.color);
    expect(hovered.line).toBe("underline");
  });

  test("shows the underline outright on keyboard focus, with a focus ring in the focus blue", async ({
    page,
  }) => {
    await gotoList(page);
    const t = await tokens(page);
    const link = nameLink(page, stableServers[0].name);
    await expect(link).toBeVisible();

    // A real keyboard focus, so :focus-visible matches — clicking it would not.
    await link.evaluate((el) => (el as HTMLElement).focus());
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(link).toBeFocused();

    // The reveal is a --dur-fast colour fade; wait for the settled value rather
    // than sampling mid-transition.
    await expect
      .poll(async () => {
        const d = await decoration(link);
        return d.decorationColor === d.color;
      })
      .toBe(true);
    const focused = await decoration(link);
    expect(focused.line).toBe("underline");
    expect(focused.outlineStyle).toBe("solid");
    expect(focused.outlineWidth).toBe("2px");
    expect(focused.outlineColor).toBe(t.ring);
    // Focus is never brand primary (docs/UI-CONVENTIONS.md, "Focus and selection").
    expect(focused.outlineColor).not.toBe(t.link);
  });

  test("carries no native browser tooltip on any list-table name link", async ({ page }) => {
    await gotoList(page);
    const links = page.getByRole("link", { name: new RegExp(`^${stableServers[0].name}$`) });
    await expect(links.first()).toBeVisible();
    for (const link of await page.locator("table a[href^='/servers/']").all()) {
      await expect(link).not.toHaveAttribute("title");
    }
  });

  // A main list table does NOT clip the link itself: the `<td>` is sized to the
  // column width and hides its overflow behind a fade mask, so a name that does
  // not fit keeps its full intrinsic width and simply runs past the cell edge.
  // Seeding a narrow persisted width for the Name column is therefore the way
  // to produce real clipping deterministically — the same state a user reaches
  // by dragging the column handle.
  test("reveals a clipped name through the shared tooltip — on hover and on keyboard focus — and never one that fits", async ({
    page,
  }) => {
    const LONG = "web-production-frontend-replica-with-a-very-long-name-01";
    const servers = stableServers.map((s, i) => (i === 0 ? { ...s, name: LONG } : s));
    await seedSession(page, singleProjectSession);
    await page.addInitScript(() => {
      localStorage.setItem("cf-servers-cols", JSON.stringify({ name: 150 }));
    });
    await installVmListMock(page, { servers });
    await page.goto(VM_LIST);

    const long = nameLink(page, LONG);
    await expect(long).toBeVisible();

    await long.hover();
    await expect(page.getByRole("tooltip")).toHaveText(LONG);

    // Reachable without a pointer — the whole reason the native title had to go.
    // Reload rather than moving the mouse away, so the keyboard path is proved
    // from a clean slate instead of inheriting the pointer's open tooltip.
    await page.reload();
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await nameLink(page, LONG).evaluate((el) => (el as HTMLElement).focus());
    await expect(page.getByRole("tooltip")).toHaveText(LONG);
  });

  test("opens no tooltip for a name that fits its column", async ({ page }) => {
    await gotoList(page);
    const short = nameLink(page, stableServers[1].name);
    await expect(short).toBeVisible();
    await short.hover();
    await expect(page.getByRole("tooltip")).toHaveCount(0);
  });

  // The name cell wraps the anchor in a tooltip trigger. Sweep the clipped state
  // specifically: an unclipped list is already covered by the per-resource suites,
  // and it is the TRIGGER markup that is specific to this state.
  test("a clipped, tooltip-bearing name column stays axe-clean", async ({ page }) => {
    const LONG = "web-production-frontend-replica-with-a-very-long-name-01";
    const servers = stableServers.map((s, i) => (i === 0 ? { ...s, name: LONG } : s));
    await seedSession(page, singleProjectSession);
    await page.addInitScript(() => {
      localStorage.setItem("cf-servers-cols", JSON.stringify({ name: 150 }));
    });
    await installVmListMock(page, { servers });
    await page.goto(VM_LIST);
    await expect(nameLink(page, LONG)).toBeVisible();

    // color-contrast is report-only (CONTRIBUTING.md, "Accessibility baseline"), so it is
    // reported below rather than silently dropped.
    const results = await new AxeBuilder({ page }).analyze();
    const contrast = results.violations.filter((v) => v.id === "color-contrast");
    if (contrast.length) {
      console.log(
        "color-contrast (report-only):",
        contrast.map((v) => `${v.nodes.length} node(s): ${v.help}`).join("\n"),
      );
    }
    const serious = results.violations.filter(
      (v) => v.id !== "color-contrast" && (v.impact === "serious" || v.impact === "critical"),
    );
    expect(serious, serious.map((v) => `${v.id} (${v.impact}): ${v.help}`).join("\n")).toEqual([]);
  });
});
