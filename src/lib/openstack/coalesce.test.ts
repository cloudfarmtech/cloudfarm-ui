/**
 * @vitest-environment node
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { coalesce, resetCoalesceForTests } from "./coalesce";

afterEach(() => resetCoalesceForTests());

/** A read whose settling this test controls. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("coalesce", () => {
  it("runs one read for callers that arrive while it is still in flight", async () => {
    const d = deferred<string>();
    const read = vi.fn(() => d.promise);

    const a = coalesce("u", read);
    const b = coalesce("u", read);
    const c = coalesce("u", read);
    d.resolve("servers");

    expect(await Promise.all([a, b, c])).toEqual(["servers", "servers", "servers"]);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("issues a fresh read once the first has settled", async () => {
    // No cache and no staleness: this collapses a burst, it does not remember
    // an answer. The always-on transition polls depend on that.
    const read = vi.fn(async () => "v");

    await coalesce("u", read);
    await coalesce("u", read);

    expect(read).toHaveBeenCalledTimes(2);
  });

  it("keeps different keys apart", async () => {
    const read = vi.fn(async () => "v");
    await Promise.all([coalesce("a", read), coalesce("b", read)]);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("gives every joined caller the failure, and forgets it", async () => {
    // Each caller applies its own fallback — the join sites do
    // `.catch(() => ({ servers: [] }))` — so the rejection must reach all of
    // them, and must not poison the next read.
    const d = deferred<string>();
    const failing = vi.fn(() => d.promise);
    const a = coalesce("u", failing);
    const b = coalesce("u", failing);
    d.reject(new Error("boom"));

    await expect(a).rejects.toThrow("boom");
    await expect(b).rejects.toThrow("boom");
    expect(failing).toHaveBeenCalledTimes(1);

    const ok = vi.fn(async () => "v");
    expect(await coalesce("u", ok)).toBe("v");
  });
});
