/**
 * Per-key sliding-window limiter in process memory.
 *
 * Deliberately not persistent: a restart forgets every window, and a second
 * process has its own. Feedback is low-volume and the limit exists to stop a
 * runaway client, not to meter anything, so this is enough.
 */
export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Records a hit for `key` and reports whether it was within the limit. A refused hit is not recorded. */
  hit(key: string): boolean {
    const t = this.now();
    const live = (this.hits.get(key) ?? []).filter((at) => t - at < this.windowMs);
    if (live.length >= this.limit) {
      this.hits.set(key, live);
      return false;
    }
    live.push(t);
    this.hits.set(key, live);
    return true;
  }

  reset(): void {
    this.hits.clear();
  }
}

/** 5 reports per user per 10 minutes. */
export const feedbackLimiter = new SlidingWindowLimiter(5, 10 * 60_000);
