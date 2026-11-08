/**
 * table-motion.spec.ts — how the shared list table moves, from
 * `src/components/ui/data-table.tsx`.
 *
 * The policy behind it — which renders are allowed to move at all — is a pure
 * function with its own unit tests (`src/lib/table-motion.test.ts`). What can
 * only be checked in a browser is that the policy reaches the DOM: that a sort
 * actually slides the rows and lands them square, that a refetch moves nothing,
 * and that the first load does not fade a page of rows in one over another.
 *
 * Everything is read off a per-frame trace rather than a sample taken at some
 * hoped-for moment, for the reason spelled out in `dialog-motion.spec.ts`.
 */
import { test, expect, type Page } from "@playwright/test";

import { installVmListMock, stableServers } from "./fixtures/mock-vms";
import { seedSession, singleProjectSession } from "./fixtures/mock-overview";
import { installKeypairsMock } from "./fixtures/mock-keypairs";

const ROWS = "tbody tr";

interface Frame {
  /** One entry per row: its computed transform matrix, or `none`. */
  transforms: string[];
  /** One entry per row: its opacity. */
  opacity: number[];
  /** The vertical offset each row is currently carrying, in px. */
  offsets: number[];
  /** Its scale — 1 unless something is stretching the text. */
  scales: number[];
  count: number;
}

async function trace(page: Page) {
  await page.evaluate((sel) => {
    const store = window as unknown as { __frames: unknown[] };
    store.__frames = [];
    const tick = () => {
      const rows = [...document.querySelectorAll(sel)];
      const styles = rows.map((r) => getComputedStyle(r));
      const matrices = styles.map((cs) => cs.transform);
      store.__frames.push({
        transforms: matrices,
        opacity: styles.map((cs) => Number(cs.opacity)),
        offsets: matrices.map((m) =>
          m === "none" ? 0 : Number(m.slice(m.lastIndexOf(",") + 1, -1)),
        ),
        scales: matrices.map((m) => (m === "none" ? 1 : Number(m.match(/matrix\(([^,]+)/)?.[1]))),
        count: rows.length,
      });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, ROWS);
}

const readTrace = (page: Page) =>
  page.evaluate(() => (window as unknown as { __frames: Frame[] }).__frames);

/** The biggest offset any row carried in any traced frame. */
const peakOffset = (frames: Frame[]) =>
  Math.max(0, ...frames.flatMap((f) => f.offsets.map(Math.abs)));

/** A page-full of rows whose names sort into a different order than their ids. */
function manyServers(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    ...stableServers[i % stableServers.length],
    id: `gen-${String(i).padStart(3, "0")}`,
    name: `vm-${String((i * 37) % n).padStart(3, "0")}-${i % 7}`,
  }));
}

/** Fewer rows than the 10 a page holds, so a sort REORDERS the rows on screen
 *  rather than replacing them — which is what makes it a move and not a swap. */
const SERVERS = stableServers.slice(0, 6);

async function gotoServers(page: Page) {
  await seedSession(page, singleProjectSession);
  const ctx = await installVmListMock(page, { servers: SERVERS });
  await page.goto("/servers");
  await expect(page.locator(ROWS).first()).toBeVisible();
  await expect(page.locator(ROWS)).toHaveCount(SERVERS.length);
  return ctx;
}

const names = (page: Page) => page.locator(`${ROWS} td:nth-child(2)`).allInnerTexts();

/**
 * Sort by a column, settle, then reverse it — and trace only the reversal, so
 * the trace holds one animation and every row in it has somewhere to go.
 * Returns the order the reversal starts from.
 */
async function sortAndReverse(page: Page, header: string) {
  const click = () => page.getByRole("button", { name: header }).first().click();
  await click();
  await page.waitForTimeout(400);
  const before = await names(page);
  await trace(page);
  await click();
  return before;
}

test("sorting slides the rows to their new places and lands them square", async ({
  page,
}) => {
  await gotoServers(page);
  const before = await sortAndReverse(page, "Name");

  await expect.poll(async () => (await names(page)).join()).toBe([...before].reverse().join());
  await expect.poll(async () => peakOffset((await readTrace(page)).slice(-3))).toBe(0);

  const frames = await readTrace(page);
  // It moved, over frames, and every row ended where the layout puts it — a
  // row left carrying an offset is a row sitting off its own grid line.
  expect(peakOffset(frames)).toBeGreaterThan(20);
  expect(frames.filter((f) => f.offsets.some((o) => Math.abs(o) > 0.5)).length).toBeGreaterThan(2);
  expect(frames.at(-1)!.offsets.every((o) => o === 0)).toBe(true);
  // Position only. A scaled row stretches its own text, and a row that fades
  // while it travels reads as a different row arriving.
  expect(frames.every((f) => f.scales.every((s) => s === 1))).toBe(true);
  expect(frames.every((f) => f.opacity.every((o) => o === 1))).toBe(true);
});

test("a sweeping reorder is applied, not flung across the screen", async ({ page }) => {
  // A move has a fixed duration and an unbounded distance: on a 50-row page a
  // full reversal would send the top row about 2500px in 200ms, in ~300px steps.
  // Every frame arrives on time and it still reads as the table stuttering,
  // because nothing travelling that fast can be followed. Past the cap the rows
  // are simply in their new order.
  await seedSession(page, singleProjectSession);
  await installVmListMock(page, { servers: manyServers(50) });
  await page.goto("/servers");
  await expect(page.locator(ROWS).first()).toBeVisible();
  await page.getByLabel("Rows per page").selectOption("50");
  await expect(page.locator(ROWS)).toHaveCount(50);

  const before = await sortAndReverse(page, "Name");
  await expect.poll(async () => (await names(page)).join()).toBe([...before].reverse().join());
  await page.waitForTimeout(400);

  const frames = await readTrace(page);
  const moving = frames.filter((f) => f.offsets.some((o) => Math.abs(o) > 0.5));
  // At most the single frame every layout change starts from (see the note in
  // `data-table.tsx`) — no travel.
  expect(moving.length).toBeLessThanOrEqual(1);
  expect(frames.every((f) => f.opacity.every((o) => o === 1))).toBe(true);
});

test("a refetch that changes nothing moves nothing", async ({ page }) => {
  // The case the whole policy exists for: these tables poll. A refetch
  // re-renders every row, and must look like it did not happen.
  await gotoServers(page);

  await trace(page);
  await page.getByRole("button", { name: "Refresh" }).click();
  await page.waitForTimeout(700);

  const frames = await readTrace(page);
  expect(frames.length).toBeGreaterThan(10);
  expect(peakOffset(frames)).toBe(0);
  // And nothing faded back in either — a re-rendered row is not a new row.
  expect(frames.every((f) => f.opacity.every((o) => o === 1))).toBe(true);
  expect(frames.every((f) => f.count === SERVERS.length)).toBe(true);
});

test("a status that changes under the sort re-orders the table without moving it", async ({
  page,
}) => {
  // The sharper version of the same case, and the one a table that polls
  // actually meets: the rows are sorted by a value that CHANGES. An instance
  // going Running → Error moves under a Status sort — but the user did not ask
  // for that move, so it is applied, not animated. Anything else is a table
  // that shuffles itself every few seconds while nobody is touching it.
  const ctx = await gotoServers(page);
  await page.getByRole("button", { name: "Status" }).first().click();
  await page.waitForTimeout(400);
  const before = await names(page);

  // The row at the BOTTOM of the status order goes to ERROR, which under this
  // sort belongs at the top — the longest move the table can make.
  ctx.servers = ctx.servers.map((s) =>
    s.name === before.at(-1) ? { ...s, status: "ERROR" } : s,
  );

  await trace(page);
  await page.getByRole("button", { name: "Refresh" }).click();

  // It really did re-order — otherwise this test proves nothing.
  await expect.poll(async () => (await names(page)).join()).not.toBe(before.join());
  await page.waitForTimeout(500);

  // Applied, not animated. One frame carries the old positions — motion starts
  // every layout animation from where the rows were, and a zero-duration one is
  // over before the next frame; there is no way to keep the measurement that
  // makes a real move possible and skip that frame (see the note in
  // `data-table.tsx`). One frame is 8-16ms. What must not happen is a table
  // that TRAVELS on its own, and that is what this counts.
  const frames = await readTrace(page);
  const moving = frames.filter((f) => f.offsets.some((o) => Math.abs(o) > 0.5));
  expect(moving.length).toBeLessThanOrEqual(1);
  expect(frames.every((f) => f.opacity.every((o) => o === 1))).toBe(true);
});

test("a row that arrives fades in under a tint that fades out after it", async ({ page }) => {
  const ctx = await gotoServers(page);
  ctx.servers = [
    ...ctx.servers,
    { ...ctx.servers[0], id: "new-instance-id", name: "zz-new-instance" },
  ];

  await trace(page);
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect(page.locator(ROWS)).toHaveCount(SERVERS.length + 1);

  // It arrived part-way: frames where one row is neither absent nor fully
  // there. Every other row stayed at full opacity — one row arriving is not a
  // reason to redraw the table.
  await expect
    .poll(async () => (await readTrace(page)).some((f) => f.opacity.some((o) => o > 0 && o < 1)))
    .toBe(true);

  // And it carries the tint, which outlives the fade: the row is fully opaque
  // long before its background has finished going.
  const flash = await page
    .getByRole("row", { name: /zz-new-instance/ })
    .evaluate((el) => getComputedStyle(el).getPropertyValue("--cf-row-flash").trim());
  expect(Number(flash)).toBeGreaterThan(0);
  await expect
    .poll(async () =>
      page
        .getByRole("row", { name: /zz-new-instance/ })
        .evaluate((el) => Number(getComputedStyle(el).getPropertyValue("--cf-row-flash"))),
    )
    .toBe(0);
});

test("the first load puts the rows there rather than fading them in", async ({ page }) => {
  // `AnimatePresence initial={false}`, plus the swap rule for rows arriving
  // where there were none: a page of rows appearing one fade at a time is the
  // cascade this is not allowed to have.
  await seedSession(page, singleProjectSession);
  await installVmListMock(page, { servers: SERVERS });
  await page.goto("/servers");
  await trace(page);
  await expect(page.locator(ROWS).first()).toBeVisible();
  await page.waitForTimeout(500);

  const frames = await readTrace(page);
  const withRows = frames.filter((f) => f.count > 0);
  expect(withRows.length).toBeGreaterThan(5);
  expect(withRows.every((f) => f.opacity.every((o) => o === 1))).toBe(true);
  expect(peakOffset(withRows)).toBe(0);
});

test("a deleted row fades out and the rows below close the gap", async ({ page }) => {
  await installKeypairsMock(page);
  await page.goto("/key-pairs");
  await expect(page.locator(ROWS)).toHaveCount(3);

  await trace(page);
  await page
    .getByRole("row", { name: /beta-key/ })
    .getByRole("button", { name: /actions|more/i })
    .click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();

  await expect(page.locator(ROWS)).toHaveCount(2);
  // Settled: the gap is closed by the rows below travelling into it, so the
  // last row is still moving for a moment after the deleted one has gone.
  await expect.poll(async () => peakOffset((await readTrace(page)).slice(-3))).toBe(0);
  const frames = await readTrace(page);

  // It faded rather than blinking out: frames where a row is part-way gone.
  const fading = frames.filter((f) => f.opacity.some((o) => o > 0 && o < 1));
  expect(fading.length).toBeGreaterThan(1);
  // And the row below travelled up into the space rather than jumping into it.
  const afterRemoval = frames.filter((f) => f.count === 2);
  expect(peakOffset(afterRemoval)).toBeGreaterThan(10);
  expect(frames.at(-1)!.offsets.every((o) => o === 0)).toBe(true);
  expect(frames.every((f) => f.scales.every((s) => s === 1))).toBe(true);
});

test("prefers-reduced-motion sorts without moving anything", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await gotoServers(page);
  const before = await sortAndReverse(page, "Name");

  await expect.poll(async () => (await names(page)).join()).toBe([...before].reverse().join());
  await page.waitForTimeout(400);

  // The rows are re-ordered, and not one frame of travel was spent doing it.
  const frames = await readTrace(page);
  expect(frames.length).toBeGreaterThan(5);
  expect(peakOffset(frames)).toBe(0);
});
