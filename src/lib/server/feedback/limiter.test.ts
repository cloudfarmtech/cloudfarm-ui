// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { SlidingWindowLimiter, feedbackLimiter } from "./limiter";

describe("SlidingWindowLimiter", () => {
  it("allows `limit` hits per window per key and refuses the next", () => {
    const t = 0;
    const l = new SlidingWindowLimiter(2, 1000, () => t);
    expect(l.hit("a")).toBe(true);
    expect(l.hit("a")).toBe(true);
    expect(l.hit("a")).toBe(false);
    expect(l.hit("b")).toBe(true);
  });

  it("does not count refused hits, and frees the slot once a hit leaves the window", () => {
    let t = 0;
    const l = new SlidingWindowLimiter(1, 1000, () => t);
    expect(l.hit("a")).toBe(true);
    t = 500;
    expect(l.hit("a")).toBe(false);
    t = 999;
    expect(l.hit("a")).toBe(false);
    t = 1000;
    expect(l.hit("a")).toBe(true);
  });

  it("reset clears every key", () => {
    const l = new SlidingWindowLimiter(1, 1000, () => 0);
    l.hit("a");
    l.reset();
    expect(l.hit("a")).toBe(true);
  });

  it("the shared limiter allows 5 hits", () => {
    feedbackLimiter.reset();
    for (let i = 0; i < 5; i++) expect(feedbackLimiter.hit("u")).toBe(true);
    expect(feedbackLimiter.hit("u")).toBe(false);
    feedbackLimiter.reset();
  });

  it("the shared limiter's window is 10 minutes, not some other duration", async () => {
    // `feedbackLimiter` defaults its clock to `Date.now` at construction time,
    // which already ran (with the real clock) the moment this file's static
    // import was evaluated — enabling fake timers here cannot retroactively
    // change that captured reference. So this proves the window on a *fresh*
    // instance of the same shared singleton: reset the module registry,
    // enable fake time first, then re-import, so the freshly-constructed
    // `feedbackLimiter` captures the fake clock instead of the real one.
    const TEN_MINUTES_MS = 10 * 60_000;
    vi.useFakeTimers();
    vi.setSystemTime(0);
    vi.resetModules();
    try {
      const fresh = await import("./limiter");
      const start = Date.now();
      for (let i = 0; i < 5; i++) expect(fresh.feedbackLimiter.hit("w")).toBe(true);

      vi.setSystemTime(start + TEN_MINUTES_MS - 1);
      expect(fresh.feedbackLimiter.hit("w")).toBe(false);

      vi.setSystemTime(start + TEN_MINUTES_MS);
      expect(fresh.feedbackLimiter.hit("w")).toBe(true);
    } finally {
      vi.useRealTimers();
      vi.resetModules();
    }
  });
});
