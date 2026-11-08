/**
 * collapsible-motion.spec.ts — the shared expand/collapse every disclosure
 * inherits from `src/components/ui/collapsible.tsx`.
 *
 * Like the dialog's, this has to be a browser test: under jsdom the vitest
 * setup turns motion off outright, so a unit test can say that a disclosure
 * opens and nothing at all about how. `src/components/ui/collapsible.test.tsx`
 * holds the part that survives jsdom (a shut disclosure is empty, an
 * uncontrolled one still opens); everything about the movement is here.
 *
 * The subject is the ViewDialog "Details" disclosure on a key pair — a
 * disclosure inside a dialog, which is the case where the animation has to
 * carry something else with it: the panel is content-sized, so the footer
 * below moves for every frame the block grows.
 *
 * What is guarded is what can break the product rather than merely look wrong:
 *   1. the box left at a fixed pixel height instead of `auto`, which silently
 *      CLIPS a block that grows later (a row resolving, a value wrapping);
 *   2. movement that stretches the text — any frame with a scale on it;
 *   3. a fast second click leaving two content nodes, or a state the trigger
 *      and the content disagree about.
 *
 * All of it is read off a per-frame trace rather than a sample taken at some
 * hoped-for moment, for the reason spelled out in `dialog-motion.spec.ts`:
 * sampling races the animation and fails for having looked too late.
 */
import { test, expect, type Page } from "@playwright/test";

import { installKeypairsMock } from "./fixtures/mock-keypairs";
import { installKeyManagerMock } from "./fixtures/mock-key-manager";

const CONTENT = '[data-slot="collapsible-content"]';
const KP = "alpha-key";

interface Frame {
  /** Whether the animated box is in the DOM at all this frame. */
  mounted: boolean;
  /** Computed height of the animated box, in px — `null` while it is not there. */
  height: number | null;
  /** The scale of the box, and of the content inside it — the element that
   *  actually carries a transform. 1 means nothing is stretching the text. */
  scale: number;
  innerScale: number;
  /** The inline height motion has written — `auto` once it has landed. */
  inline: string;
  /** Top of the dialog's footer, which the growing block pushes around. */
  footer: number;
}

/** Record the disclosure — and the footer it moves — every frame. */
async function trace(page: Page) {
  await page.evaluate((sel) => {
    const store = window as unknown as { __frames: unknown[] };
    store.__frames = [];
    const readScale = (m: string) =>
      // A box with nothing left to offset reads `none`, not `matrix(1, …)`.
      m === "none" ? 1 : Number(m.match(/matrix\(([^,]+)/)?.[1]);
    const tick = () => {
      const el = document.querySelector(sel) as HTMLElement | null;
      const footer = document.querySelector('[data-slot="dialog-footer"]');
      // Frames from BEFORE the content mounts are kept, not skipped: where the
      // footer sat then is the baseline the mount itself must not move.
      const cs = el ? getComputedStyle(el) : null;
      // The inner element is the one a scale would have to be written to, if
      // anything ever put one there — the box only ever carries height.
      const inner = el?.firstElementChild;
      store.__frames.push({
        mounted: !!el,
        // A `display: none` box (Radix's own empty wrapper, between states)
        // computes `height: auto` — not a number, and not a frame of anything.
        height: cs && cs.display !== "none" ? parseFloat(cs.height) : null,
        scale: cs ? readScale(cs.transform) : 1,
        innerScale: inner ? readScale(getComputedStyle(inner).transform) : 1,
        inline: el ? el.style.height || "(unset)" : "(unset)",
        footer: footer ? footer.getBoundingClientRect().top : NaN,
      });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, CONTENT);
}

const readTrace = (page: Page) =>
  page.evaluate(() => (window as unknown as { __frames: Frame[] }).__frames);

/** Open a key pair's read-only dialog and hand back it and its Details trigger. */
async function openViewDialog(page: Page) {
  await installKeypairsMock(page);
  await page.goto("/key-pairs");
  await page.getByRole("button", { name: KP, exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: KP });
  await expect(dialog).toBeVisible();
  // Let the dialog's own enter finish, so its motion is not in this trace.
  await expect
    .poll(async () => dialog.evaluate((el) => getComputedStyle(el).opacity))
    .toBe("1");
  return { dialog, trigger: dialog.getByRole("button", { name: "Details" }) };
}

/** Open the Create-secret form dialog and hand back its "Advanced" trigger. */
async function openCreateSecret(page: Page) {
  await installKeyManagerMock(page);
  await page.goto("/key-manager");
  await page.getByRole("button", { name: "Create Secret" }).click();
  const dialog = page.getByRole("dialog", { name: "Create secret" });
  await expect(dialog).toBeVisible();
  await expect
    .poll(async () => dialog.evaluate((el) => getComputedStyle(el).opacity))
    .toBe("1");
  return dialog.getByRole("button", { name: "Advanced" });
}

test("Details expands on height alone, and hands the box back to `auto`", async ({ page }) => {
  const { trigger } = await openViewDialog(page);

  await trace(page);
  await trigger.click();
  await expect.poll(async () => (await readTrace(page)).at(-1)?.inline).toBe("auto");

  const frames = (await readTrace(page)).filter((f) => f.height !== null);
  const heights = frames.map((f) => f.height!);

  // It grew rather than appearing at full height — frames strictly between the
  // two ends, which is what tells a running animation from a stuck one.
  const settled = Math.max(...heights);
  expect(heights.filter((h) => h > 0 && h < settled).length).toBeGreaterThan(1);
  // From nothing, not from the disclosure's own padding: the caller's padding
  // lives INSIDE the clipped box, so there is no block of height already there
  // when the expand starts and none left behind when it ends.
  expect(Math.min(...heights)).toBe(0);
  // Nothing is scaled in any frame — not the box, and not the content inside
  // it, which is the element motion actually transforms. This is the whole
  // "the text does not stretch" guarantee: glyphs distort under a scaling box
  // and cannot under a clipping one.
  expect(frames.every((f) => f.scale === 1 && f.innerScale === 1)).toBe(true);
  // And the box ends on `auto`, not on the pixel height it was measured at. A
  // fixed height plus the `overflow-hidden` above it would clip whatever the
  // block grows into later.
  expect(frames.at(-1)?.inline).toBe("auto");
});

test("the dialog footer rides the expand rather than jumping to the end of it", async ({
  page,
}) => {
  // A different subject: the Create-secret form's "Advanced" group. The
  // read-only Details dialog carries no footer band at all, and a form dialog
  // is where the question actually bites — the panel is content-sized, so
  // Create and Cancel move by whatever the disclosure adds. That is only
  // smooth if they move a little on many frames; a footer that arrives in one
  // or two steps is the animation not driving the layout.
  const trigger = await openCreateSecret(page);

  await trace(page);
  await trigger.click();
  await expect.poll(async () => (await readTrace(page)).at(-1)?.inline).toBe("auto");

  const traced = await readTrace(page);

  // NOTHING moves in the frame the content mounts in. The box is there at
  // height 0, so anything the layout gains at that moment — a flex gap on the
  // group, padding on the box — is height the expand never animates: an
  // instant step the footer takes before the animation has moved a pixel, and
  // takes back at the end of every collapse.
  const beforeMount = traced.filter((f) => !f.mounted).at(-1)?.footer;
  const atZero = traced.find((f) => f.height === 0)?.footer;
  expect(beforeMount).toBeDefined(); // the trace really did start before the click
  expect(atZero).toBeDefined();
  expect(Math.abs(atZero! - beforeMount!)).toBeLessThan(1);

  const footer = traced.map((f) => f.footer).filter((y) => !Number.isNaN(y));
  expect(footer.length).toBeGreaterThan(4);

  const travel = Math.abs(footer.at(-1)! - footer[0]);
  expect(travel).toBeGreaterThan(8); // it did move
  const steps = footer.slice(1).map((y, i) => Math.abs(y - footer[i]));
  const moved = steps.filter((d) => d > 0.5);
  expect(moved.length).toBeGreaterThan(3);
  // No single frame carries most of the journey.
  expect(Math.max(...steps)).toBeLessThan(travel * 0.75);
});

test("collapsing takes the content out of the DOM, once it has finished leaving", async ({
  page,
}) => {
  const { trigger } = await openViewDialog(page);
  await trace(page);
  await trigger.click();
  // Fully open before the collapse is asked for, so this traces one animation.
  await expect.poll(async () => (await readTrace(page)).at(-1)?.inline).toBe("auto");

  await trace(page);
  await trigger.click();

  // Gone — not merely clipped. A field inside a shut disclosure must be out of
  // the tab order, which is why this animates a real unmount.
  await expect(page.locator(CONTENT)).toHaveCount(0);
  await expect(trigger).toHaveAttribute("aria-expanded", "false");

  // It shrank over frames rather than vanishing in one, and nothing scaled.
  const frames = (await readTrace(page)).filter((f) => f.height !== null);
  const heights = frames.map((f) => f.height!);
  const start = Math.max(...heights);
  expect(heights.filter((h) => h > 0 && h < start).length).toBeGreaterThan(1);
  expect(frames.every((f) => f.scale === 1 && f.innerScale === 1)).toBe(true);
});

test("hammering the trigger leaves one node and an honest state", async ({ page }) => {
  const { trigger } = await openViewDialog(page);

  // Three clicks well inside the 260ms expand and the 200ms collapse, so each
  // one interrupts the animation the one before it started.
  await trigger.click();
  await page.waitForTimeout(60);
  await trigger.click();
  await page.waitForTimeout(60);
  await trigger.click();

  // Exactly one content node — a re-open mid-collapse hands `AnimatePresence`
  // back the element already on screen instead of mounting a second copy
  // beside the one still leaving.
  await expect(page.locator(CONTENT)).toHaveCount(1);
  await expect(trigger).toHaveAttribute("aria-expanded", "true");

  // And it settles where the trigger says it is: open, at its full height, on
  // `auto` — not stranded at whatever height the interrupted collapse reached.
  await trace(page);
  await expect.poll(async () => (await readTrace(page)).at(-1)?.inline).toBe("auto");
  const last = (await readTrace(page)).at(-1)!;
  expect(last.height!).toBeGreaterThan(8);
  await expect(page.getByRole("button", { name: "Copy fingerprint" })).toBeAttached();
});

test("prefers-reduced-motion shows and hides the content with no movement at all", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { trigger } = await openViewDialog(page);

  await trace(page);
  await trigger.click();
  await expect(page.locator(CONTENT)).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Copy fingerprint" })).toBeAttached();
  // Long enough to have caught an animation had there been one: the expand it
  // is standing in for runs 260ms.
  await page.waitForTimeout(400);

  // Not one frame is part-way there: the content is its full height in every
  // frame it was ever seen in, and no frame carries a scale or an inline height
  // for motion to have been animating.
  // Only the frames where the box is actually laid out — Radix keeps the
  // content `hidden` for the frame or two between mounting it and showing it,
  // and a `display: none` box has no height to read.
  const frames = (await readTrace(page)).filter((f) => f.height !== null);
  expect(frames.length).toBeGreaterThan(1); // it was actually traced
  const settled = Math.max(...frames.map((f) => f.height!));
  expect(frames.every((f) => f.height === settled)).toBe(true);
  expect(frames.every((f) => f.scale === 1 && f.innerScale === 1)).toBe(true);
  // Motion never touched it: no inline height was ever written, so there was
  // nothing to animate from or to.
  expect(frames.every((f) => f.inline === "(unset)")).toBe(true);

  // Hiding again is just as immediate. The box itself stays — with no
  // animation to wait for, Radix keeps its own empty `display: none` wrapper
  // rather than handing the unmount to `AnimatePresence` — but the content
  // inside it is gone, which is what keeps a shut disclosure out of the tab
  // order.
  await trigger.click();
  await expect(page.getByRole("button", { name: "Copy fingerprint" })).toHaveCount(0);
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
});
