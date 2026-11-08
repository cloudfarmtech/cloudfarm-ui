/**
 * @vitest-environment node
 */
import { describe, expect, it } from "vitest";
import { runPool } from "./run-pool";

describe("runPool", () => {
  it("returns results in input order regardless of completion order", async () => {
    const out = await runPool([30, 10, 20], (ms, i) => new Promise<number>((r) => setTimeout(() => r(i), ms)));
    expect(out).toEqual([0, 1, 2]);
  });
  it("never exceeds the concurrency bound", async () => {
    let inFlight = 0;
    let peak = 0;
    await runPool(
      Array.from({ length: 20 }, (_, i) => i),
      async () => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight -= 1;
      },
      6,
    );
    expect(peak).toBeLessThanOrEqual(6);
  });
  it("handles an empty list without spawning workers", async () => {
    expect(await runPool([], async () => 1)).toEqual([]);
  });
  it("propagates the input index to the task", async () => {
    expect(await runPool(["a", "b"], async (v, i) => `${i}:${v}`)).toEqual(["0:a", "1:b"]);
  });
  it("propagates a task rejection out of the pool", async () => {
    const items = [1, 2, 3, 4];
    await expect(
      runPool(items, async (n) => {
        if (n === 3) throw new Error("boom");
        return n;
      }, 2),
    ).rejects.toThrow("boom");
  });
});
