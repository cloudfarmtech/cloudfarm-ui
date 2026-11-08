/**
 * sidebar.ts — navigating the console shell's resource nav from a spec.
 *
 * The sidebar arrives with only the Compute group open (plus the group owning
 * the current page). A link in any other group is inside a
 * folded panel: `grid-template-rows: 0fr` collapses it to zero height, its
 * items are `opacity: 0`, and the panel carries `inert`. Playwright does not
 * fail fast on that — it waits out the actionability timeout — so a spec that
 * clicks such a link hangs instead of reporting anything useful.
 *
 * `sidebarLink` expands the owning group first when it is folded, then hands
 * back the link. It is a no-op for a group that is already open, so specs can
 * use it regardless of which group the default happens to leave open.
 */
import { expect, type Locator, type Page } from "@playwright/test";

/**
 * The sidebar link for `href`, with its nav group expanded.
 *
 * The group container is `aside nav > div` (one per group, holding the header
 * button and the collapsible panel) — structure, not a class name, so a CSS
 * module hash never invalidates this.
 */
export async function sidebarLink(page: Page, href: string): Promise<Locator> {
  const link = page.locator(`aside a[href="${href}"]`).first();
  const group = page
    .locator("aside nav > div")
    .filter({ has: page.locator(`a[href="${href}"]`) })
    .first();
  const header = group.getByRole("button").first();

  // Wait for the shell to render before reading fold state: a folded link is
  // still ATTACHED (only zero-height), so this settles without depending on
  // which group the default leaves open. Without it `header.count()` can race
  // the first paint, answer 0, and silently skip the expansion below.
  await link.waitFor({ state: "attached" });

  // The icon-only rail has no group header and folds nothing; `count()` is 0
  // there and every item is already reachable.
  if ((await header.count()) && (await header.getAttribute("aria-expanded")) === "false") {
    await header.click();
    await expect(header).toHaveAttribute("aria-expanded", "true");
  }
  return link;
}
