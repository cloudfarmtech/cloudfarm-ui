/**
 * runPool — a bounded worker pool for client-side fan-outs (OpenStack has no
 * batch endpoints, so bulk actions POST one request per target). At most
 * `concurrency` tasks run at once; results are returned in INPUT order so a
 * caller can zip them back to the originating items. The default concurrency
 * is 6.
 */
export async function runPool<I, O>(
  items: readonly I[],
  task: (item: I, index: number) => Promise<O>,
  concurrency = 6,
): Promise<O[]> {
  const results = new Array<O>(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      results[i] = await task(items[i], i);
    }
  }
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}
