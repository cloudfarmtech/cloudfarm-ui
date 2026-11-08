/**
 * dialog-motion.spec.ts — the shared open/close animation every dialog inherits
 * from `src/components/ui/dialog.tsx`.
 *
 * This has to be a browser test. Under jsdom the vitest setup turns motion's
 * animations off outright (`MotionGlobalConfig.skipAnimations`), because without
 * frames to run in a closing dialog would never finish leaving and every unit
 * test that waits for one to go would hang. So a unit test can assert that a
 * dialog opens and closes, and nothing at all about how.
 *
 * What is guarded here is not the aesthetic — it is the two ways this animation
 * can break the product rather than merely look wrong:
 *   1. the panel never leaving its starting frame, which is invisible, not
 *      "subtle" (`scale: 0` has no bounding box at all — the failure a
 *      `motion.create(DialogPrimitive.Content)` composition produces);
 *   2. the close outliving itself — a panel or scrim left mounted over a page
 *      the user has returned to, swallowing their next click.
 *
 * Both are read off a per-frame TRACE rather than off a sample taken at some
 * hoped-for moment. Sampling races the animation: on a fast machine the panel
 * has already arrived by the time the assertion runs, and the test fails for
 * having looked too late rather than for anything being wrong.
 */
import { test, expect, type Page } from "@playwright/test";

import { installKeypairsMock } from "./fixtures/mock-keypairs";

const PANEL = '[data-slot="dialog-content"]';

/**
 * Record the panel's scale and its `pointer-events` every frame, from before it
 * exists.
 *
 * The two are recorded as ONE entry, and a second call cancels the loop the
 * first one started. Both matter: the assertions below read a frame's
 * pointer-events by the INDEX of its scale, and a test that keeps two loops
 * pushing into two shared arrays — which is what starting a second trace would
 * do — is one frame of drift away from comparing a scale against the
 * pointer-events of some other frame entirely.
 */
async function traceScale(page: Page, selector: string = PANEL) {
  await page.evaluate((panel) => {
    const store = window as unknown as {
      __frames: { scale: number; pointerEvents: string }[];
      __traceHandle?: number;
    };
    if (store.__traceHandle !== undefined) cancelAnimationFrame(store.__traceHandle);
    store.__frames = [];
    const tick = () => {
      const el = document.querySelector(panel);
      if (el) {
        const styles = getComputedStyle(el);
        const transform = styles.transform;
        // A settled panel that has nothing left to offset reads `none`, not
        // `matrix(1, …)` — motion drops the transform entirely once every value
        // is at rest. That IS scale 1, and reading it as "unparseable" would
        // leave the trace stalled a thousandth short of its target for ever.
        const scale = transform === "none" ? 1 : Number(transform.match(/matrix\(([^,]+)/)?.[1]);
        if (!Number.isNaN(scale)) {
          store.__frames.push({ scale, pointerEvents: styles.pointerEvents });
        }
      }
      store.__traceHandle = requestAnimationFrame(tick);
    };
    store.__traceHandle = requestAnimationFrame(tick);
  }, selector);
}

interface PanelFrame {
  scale: number;
  pointerEvents: string;
}

const readFrames = (page: Page) =>
  page.evaluate(() => (window as unknown as { __frames: PanelFrame[] }).__frames);

const readTrace = async (page: Page) => (await readFrames(page)).map((f) => f.scale);

/** Open the raw-`DialogContent` create dialog and hand back its panel. */
async function openDialog(page: Page) {
  await installKeypairsMock(page);
  await page.goto("/key-pairs");
  await traceScale(page);
  await page.getByRole("button", { name: "Create key pair" }).first().click();
  return page.getByRole("dialog");
}

test("a dialog animates open — a short step up to full size, and settles there", async ({
  page,
}) => {
  const dialog = await openDialog(page);

  await expect(dialog).toBeVisible();
  await expect.poll(async () => (await readTrace(page)).at(-1)).toBe(1);

  const trace = await readTrace(page);
  // It grew rather than appearing at full size — frames strictly between the
  // two ends, which is what tells a running animation from a stuck one.
  expect(trace.filter((s) => s > 0 && s < 1).length).toBeGreaterThan(1);
  // From 0.94, not from nothing: no frame is ever meaningfully smaller, so the
  // panel never has a moment without a box to click, and never inflates out of
  // a point.
  expect(Math.min(...trace)).toBeGreaterThan(0.93);
  // The scale IS a spring (bounce 0.12), so a frame a hair past 1 is allowed —
  // but only a hair. The peak with the shipped params is 1 to six decimal
  // places; the ceiling here holds that the panel never visibly exceeds its own
  // final size and rocks back.
  expect(Math.max(...trace)).toBeLessThanOrEqual(1.005);
  expect(Math.max(...trace)).toBeGreaterThanOrEqual(1);

  const centring = await dialog.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return {
      offX: Math.abs(box.left + box.width / 2 - window.innerWidth / 2),
      offY: Math.abs(box.top + box.height / 2 - window.innerHeight / 2),
    };
  });
  expect(centring.offX).toBeLessThan(2);
  expect(centring.offY).toBeLessThan(2);
});

test("a dismissed dialog animates out, then leaves the page interactive behind it", async ({
  page,
}) => {
  const dialog = await openDialog(page);
  await expect(dialog).toBeVisible();
  // SETTLED, not merely visible. `toBeVisible` is satisfied by the animation's
  // first frame, and every frame of the enter is a frame at less than full
  // size — with the panel correctly still interactive, since a dialog on its
  // way IN takes clicks. Tracing from there mixes those frames into the exit
  // and the assertion below reads them as a leaving dialog that never went
  // inert. It is a race the trace loses on a loaded machine, and it says
  // nothing about the product.
  await expect.poll(async () => (await readTrace(page)).at(-1)).toBe(1);

  await traceScale(page);
  await page.keyboard.press("Escape");

  // Genuinely gone: no panel, no scrim, and the page beneath takes pointer
  // events again.
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('[data-slot="dialog-overlay"]')).toHaveCount(0);
  expect(await page.evaluate(() => getComputedStyle(document.body).pointerEvents)).toBe("auto");

  // It eased out rather than vanishing in one frame — and it steps down rather
  // than collapsing: the exit settles at 0.96, so anything much below that is a
  // shrink-to-nothing coming back.
  const trace = await readTrace(page);
  expect(trace.filter((s) => s > 0 && s < 1).length).toBeGreaterThan(1);
  expect(Math.min(...trace)).toBeGreaterThan(0.95);

  // And it was inert for every one of those frames. A dismissed dialog is still
  // the topmost thing on the page while it fades; a click in that window must
  // reach what is underneath, not the panel the user has just closed.
  const whileLeaving = (await readFrames(page))
    .filter((f) => f.scale < 1)
    .map((f) => f.pointerEvents);
  expect(whileLeaving.length).toBeGreaterThan(1);
  expect(whileLeaving.every((pe) => pe === "none")).toBe(true);
});

test("opening a dialog never pushes the page sideways on a phone", async ({ page }) => {
  // A dialog is `calc(100% - gutter*2)` wide, so at a phone width anything that
  // scales it meaningfully past 1 is necessarily wider than the viewport. The
  // enter spring's overshoot is a fraction of a percent, far inside the gutter —
  // and this is the check that keeps it that way if a bouncier curve is ever
  // put back.
  await page.setViewportSize({ width: 390, height: 844 });
  const dialog = await openDialog(page);
  await expect(dialog).toHaveCount(1);

  const widest = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        let worst = 0;
        let frames = 0;
        const tick = () => {
          worst = Math.max(worst, document.documentElement.scrollWidth);
          if (++frames > 45) resolve(worst);
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
  expect(widest).toBeLessThanOrEqual(390);
});

test("SecretReveal — the one dialog off ui/dialog — animates too", async ({ page }) => {
  // It is bespoke (its close is inert until the secret is acknowledged, which
  // `onOpenChange` cannot express) and so inherits nothing from ui/dialog. It
  // reads the shared `useDialogMotion` instead — this is the check that the
  // borrowing still works, since a dialog stuck on its first frame is a dialog
  // that never quite arrives.
  await installKeypairsMock(page);
  await page.goto("/key-pairs");

  await page.getByRole("button", { name: "Create key pair" }).first().click();
  const form = page.getByRole("dialog", { name: "Create key pair" });
  await form.getByLabel("Name", { exact: false }).fill("kp-motion");
  // The reveal card is SecretReveal's own `.card`, not a Radix panel — start
  // tracing that, and only once the form (a Radix dialog) is out of the way.
  await traceScale(page, '[role="dialog"][class*="card"]');
  await form.getByRole("button", { name: "Create", exact: true }).click();

  const card = page.getByRole("dialog", { name: "Key pair created" });
  await expect(card).toBeVisible();
  // `toBeVisible` is satisfied by the very first frame, which is already 94% of
  // the card. Wait for it to actually land before reading the trace.
  await expect.poll(async () => (await readTrace(page)).at(-1)).toBe(1);

  const trace = await readTrace(page);
  expect(trace.filter((s) => s > 0 && s < 1).length).toBeGreaterThan(1);
  expect(Math.min(...trace)).toBeGreaterThan(0.93);
  expect(Math.max(...trace)).toBeLessThanOrEqual(1.005);
});

test("prefers-reduced-motion drops the movement and keeps the fade", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const dialog = await openDialog(page);
  await expect(dialog).toBeVisible();

  // Not one frame carries a scale: `useDialogMotion` leaves the key out of the
  // targets entirely under a reduced-motion preference, so the panel's transform
  // is its centring offset and nothing else — full size in every frame it was
  // ever seen in, and only the fade left to run.
  const trace = await readTrace(page);
  expect(trace.length).toBeGreaterThan(1);
  expect(trace.every((s) => s === 1)).toBe(true);

  const centring = await dialog.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return {
      offX: Math.abs(box.left + box.width / 2 - window.innerWidth / 2),
      offY: Math.abs(box.top + box.height / 2 - window.innerHeight / 2),
    };
  });
  expect(centring.offX).toBeLessThan(2);
  expect(centring.offY).toBeLessThan(2);
});
