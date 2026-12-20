import type { Locator, Page } from "@playwright/test";

/** Hover the way a pointer does: a run of moves, not one jump. Tooltips share
 *  one provider, and Radix keeps a trigger shut while the pointer is still "in
 *  transit" from the previous one until the next move says otherwise. A single
 *  teleporting move between adjacent triggers never sends that next move.
 *
 *  The target is scrolled into view first, as a person would: a pointer cannot
 *  move to a row below the fold, so a hover there reaches nothing. */
export async function hoverLikeAPointer(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) throw new Error("hover target is not visible");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
}
