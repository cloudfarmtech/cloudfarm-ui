/**
 * accordion-motion.spec.ts — the expand/collapse every detail-page section
 * inherits from `src/components/ui/accordion.tsx`.
 *
 * Like the dialog's and the disclosure's, this has to be a browser test: under
 * jsdom the vitest setup turns motion off outright, so a unit test can say that
 * a section opens and nothing at all about how. `src/components/ui/
 * accordion.test.tsx` holds the part that survives jsdom (a shut section is
 * empty, controlled and uncontrolled both open); everything about the movement
 * is here.
 *
 * The subject is the Networks detail page — the accordion at its real scale,
 * where a section holds a whole table and the sections BELOW it are what the
 * expand has to carry. `Overview` mounts open and `Subnets` mounts shut, so
 * there is one section to drive and one underneath to watch.
 *
 * What is guarded is what can break the product rather than merely look wrong:
 *   1. the box left at a fixed pixel height instead of `auto`, which silently
 *      CLIPS a table that grows later (a row resolving, a value wrapping);
 *   2. a section that pops open at its border and padding instead of from
 *      nothing, which jolts every section below it at both ends;
 *   3. movement that stretches the text — any frame with a scale on it;
 *   4. a fast second click leaving two content nodes, or a state the trigger
 *      and the content disagree about.
 *
 * All of it is read off a per-frame trace rather than a sample taken at some
 * hoped-for moment, for the reason spelled out in `dialog-motion.spec.ts`:
 * sampling races the animation and fails for having looked too late.
 */
import { test, expect, type Page } from "@playwright/test";

import { installNetworkDetailMock, NET_IDS } from "./fixtures/mock-networks";

// Tall viewport so every section stays in view and nothing is scrolled out of
// the trace mid-animation.
test.use({ viewport: { width: 1440, height: 1400 } });

const PROD = NET_IDS["prod-internal"];

/** The animated box of the `Subnets` section — the one this suite drives. */
const CONTENT = '#section-subnets [data-slot="accordion-content"]';
/** The section BELOW it, whose top the expand has to carry down. */
const BELOW = "#section-ports";

interface Frame {
  /** Whether the animated box is in the DOM at all this frame. */
  mounted: boolean;
  /** Computed height of the animated box, in px — `null` while it is not there. */
  height: number | null;
  /** The scale of the box and of the content inside it. 1 means nothing is
   *  stretching the text. */
  scale: number;
  innerScale: number;
  /** The inline height motion has written — `auto` once it has landed. */
  inline: string;
  /** Top of the next section, which the growing block pushes down the page. */
  below: number;
}

/** Record the section — and the section it moves — every frame. */
async function trace(page: Page) {
  await page.evaluate(
    ([sel, belowSel]) => {
      const store = window as unknown as { __frames: unknown[] };
      store.__frames = [];
      const readScale = (m: string) =>
        // A box with nothing to offset reads `none`, not `matrix(1, …)`.
        m === "none" ? 1 : Number(m.match(/matrix\(([^,]+)/)?.[1]);
      const tick = () => {
        const el = document.querySelector(sel) as HTMLElement | null;
        const below = document.querySelector(belowSel);
        // Frames from BEFORE the content mounts are kept, not skipped: where
        // the next section sat then is the baseline the mount must not move.
        const cs = el ? getComputedStyle(el) : null;
        const inner = el?.firstElementChild;
        store.__frames.push({
          mounted: !!el,
          // A `display: none` box (Radix's own empty wrapper, between states)
          // computes `height: auto` — not a number, and not a frame of anything.
          height: cs && cs.display !== "none" ? parseFloat(cs.height) : null,
          scale: cs ? readScale(cs.transform) : 1,
          innerScale: inner ? readScale(getComputedStyle(inner).transform) : 1,
          inline: el ? el.style.height || "(unset)" : "(unset)",
          below: below ? below.getBoundingClientRect().top : NaN,
        });
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    },
    [CONTENT, BELOW] as const,
  );
}

const readTrace = (page: Page) =>
  page.evaluate(() => (window as unknown as { __frames: Frame[] }).__frames);

/** Open the Networks detail page and hand back the `Subnets` section trigger. */
async function gotoDetail(page: Page) {
  await installNetworkDetailMock(page);
  await page.goto(`/networks/${PROD}`);
  const trigger = page.getByRole("button", { name: /^Subnets/ });
  await expect(trigger).toBeVisible();
  // The section starts shut, and the page has settled before anything is traced.
  // `toBeHidden` rather than a count: with motion on, the box is absent
  // entirely; under reduced motion Radix keeps its own empty `display: none`
  // wrapper. Neither is showing anything, which is the precondition.
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(CONTENT)).toBeHidden();
  return trigger;
}

test("a section expands on height alone, and hands the box back to `auto`", async ({
  page,
}) => {
  const trigger = await gotoDetail(page);

  await trace(page);
  await trigger.click();
  await expect.poll(async () => (await readTrace(page)).at(-1)?.inline).toBe("auto");

  const frames = (await readTrace(page)).filter((f) => f.height !== null);
  const heights = frames.map((f) => f.height!);

  // It grew rather than appearing at full height — frames strictly between the
  // two ends, which is what tells a running animation from a stuck one. This
  // product defines no `@keyframes` for shadcn's `animate-accordion-up`/`-down`,
  // so content carrying those classes would open in ONE frame.
  const settled = Math.max(...heights);
  expect(heights.filter((h) => h > 0 && h < settled).length).toBeGreaterThan(1);
  // From nothing, not from the section's own rule and padding: those live
  // INSIDE the clipped box, so there is no height already there when the expand
  // starts and none left behind when it ends.
  expect(Math.min(...heights)).toBe(0);
  // Nothing is scaled in any frame — not the box, and not the content inside
  // it. Glyphs distort under a scaling box and cannot under a clipping one.
  expect(frames.every((f) => f.scale === 1 && f.innerScale === 1)).toBe(true);
  // And the box ends on `auto`, not on the pixel height it was measured at. A
  // fixed height plus the `overflow-hidden` above it would clip whatever the
  // table grows into later.
  expect(frames.at(-1)?.inline).toBe("auto");
});

test("the sections below ride the expand rather than jumping to the end of it", async ({
  page,
}) => {
  const trigger = await gotoDetail(page);

  await trace(page);
  await trigger.click();
  await expect.poll(async () => (await readTrace(page)).at(-1)?.inline).toBe("auto");

  const traced = await readTrace(page);

  // NOTHING moves in the frame the content mounts in. The box is there at
  // height 0, so anything the layout gains at that moment — the accordion's own
  // flex gap, a border, padding on the box — is height the expand never
  // animates: an instant step the page below takes before the animation has
  // moved a pixel, and takes back at the end of every collapse.
  const beforeMount = traced.filter((f) => !f.mounted).at(-1)?.below;
  const atZero = traced.find((f) => f.height === 0)?.below;
  expect(beforeMount).toBeDefined(); // the trace really did start before the click
  expect(atZero).toBeDefined();
  expect(Math.abs(atZero! - beforeMount!)).toBeLessThan(1);

  const below = traced.map((f) => f.below).filter((y) => !Number.isNaN(y));
  expect(below.length).toBeGreaterThan(4);

  const travel = Math.abs(below.at(-1)! - below[0]);
  expect(travel).toBeGreaterThan(8); // it did move
  const steps = below.slice(1).map((y, i) => Math.abs(y - below[i]));
  expect(steps.filter((d) => d > 0.5).length).toBeGreaterThan(3);
  // No single frame carries most of the journey.
  expect(Math.max(...steps)).toBeLessThan(travel * 0.75);
});

test("collapsing takes the section out of the DOM, once it has finished leaving", async ({
  page,
}) => {
  const trigger = await gotoDetail(page);
  await trace(page);
  await trigger.click();
  // Fully open before the collapse is asked for, so this traces one animation.
  await expect.poll(async () => (await readTrace(page)).at(-1)?.inline).toBe("auto");

  await trace(page);
  await trigger.click();

  // Gone — not merely clipped. A collapsed section holds whole tables of links
  // and row actions, and those must be out of the tab order.
  await expect(page.locator(CONTENT)).toHaveCount(0);
  await expect(trigger).toHaveAttribute("aria-expanded", "false");

  // It shrank over frames rather than vanishing in one, and nothing scaled.
  const frames = (await readTrace(page)).filter((f) => f.height !== null);
  const heights = frames.map((f) => f.height!);
  const start = Math.max(...heights);
  expect(heights.filter((h) => h > 0 && h < start).length).toBeGreaterThan(1);
  expect(frames.every((f) => f.scale === 1 && f.innerScale === 1)).toBe(true);
});

test("the chevron turns over rather than snapping, and rests where the section is", async ({
  page,
}) => {
  const trigger = await gotoDetail(page);
  const CHEVRON = '#section-subnets [data-slot="accordion-chevron"]';

  // Per-frame again, and for a sharper reason than elsewhere: the shared ease
  // is heavily front-loaded, so a sample taken half way through the 180ms is
  // already at ~178deg. Only a trace can tell a turn from a snap.
  await page.evaluate((sel) => {
    const store = window as unknown as { __angles: number[] };
    store.__angles = [];
    const tick = () => {
      const el = document.querySelector(sel) as HTMLElement | null;
      if (el) {
        const m = getComputedStyle(el).transform;
        if (m === "none") store.__angles.push(0);
        else {
          const [a, b] = m.match(/matrix\(([^)]+)\)/)![1].split(",").map(Number);
          // `abs` because 180 and -180 are the same angle and the matrix can
          // report either side of the turn.
          store.__angles.push(Math.abs(Math.round((Math.atan2(b, a) * 180) / Math.PI)));
        }
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, CHEVRON);

  const angles = () =>
    page.evaluate(() => (window as unknown as { __angles: number[] }).__angles);

  // It rests pointing down before the click.
  expect((await angles())[0]).toBe(0);

  await trigger.click();
  await expect.poll(async () => (await angles()).at(-1)).toBe(180);

  const turned = await angles();
  // Frames strictly between the two rest angles — the turn was drawn, not cut.
  expect(turned.filter((a) => a > 5 && a < 175).length).toBeGreaterThan(1);
  // And it never overshoots past the turn: no bounce, no spring.
  expect(Math.max(...turned)).toBe(180);
});

test("hammering a section trigger leaves one node and an honest state", async ({ page }) => {
  const trigger = await gotoDetail(page);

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
  expect((await readTrace(page)).at(-1)!.height!).toBeGreaterThan(8);
});

test("prefers-reduced-motion shows and hides a section with no movement at all", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const trigger = await gotoDetail(page);

  await trace(page);
  await trigger.click();
  await expect(page.locator(CONTENT)).toBeVisible();
  // Long enough to have caught an animation had there been one: the expand it
  // is standing in for runs 260ms.
  await page.waitForTimeout(400);

  // Not one frame is part-way there: the section is its full height in every
  // frame it was ever laid out in, and no frame carries a scale or an inline
  // height for motion to have been animating. Only the frames where the box is
  // actually laid out — Radix keeps the content `hidden` for the frame or two
  // between mounting it and showing it, and a `display: none` box has no height.
  const frames = (await readTrace(page)).filter((f) => f.height !== null);
  expect(frames.length).toBeGreaterThan(1); // it was actually traced
  const settled = Math.max(...frames.map((f) => f.height!));
  expect(frames.every((f) => f.height === settled)).toBe(true);
  expect(frames.every((f) => f.scale === 1 && f.innerScale === 1)).toBe(true);
  expect(frames.every((f) => f.inline === "(unset)")).toBe(true);

  // The chevron changes angle without travelling.
  await expect
    .poll(async () =>
      page
        .locator('#section-subnets [data-slot="accordion-chevron"]')
        .first()
        .evaluate((el) => {
          const m = getComputedStyle(el).transform;
          if (m === "none") return 0;
          const [a, b] = m.match(/matrix\(([^)]+)\)/)![1].split(",").map(Number);
          return Math.abs(Math.round((Math.atan2(b, a) * 180) / Math.PI));
        }),
    )
    .toBe(180);

  // Hiding again is just as immediate. The box itself stays — with no animation
  // to wait for, Radix keeps its own empty `display: none` wrapper rather than
  // handing the unmount to `AnimatePresence` — but nothing inside it is showing,
  // which is what keeps a shut section out of the tab order.
  await trigger.click();
  await expect(page.locator(CONTENT)).toBeHidden();
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
});
