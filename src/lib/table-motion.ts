/**
 * When the list table is allowed to move, and how fast.
 *
 * A table on a resource list is not a static list: most of them poll, and every
 * one of them re-renders on a refetch whether or not anything changed. So the
 * question the animation has to answer is not "did the rows change" but "did
 * the USER change them" — a sort they asked for, a row they deleted, a resource
 * they created — because only those are worth moving for. A poll that returns
 * the same rows in a different order, or the same rows with a new status, must
 * look like nothing happened at all.
 *
 * The decision is a pure function of the ids before, the ids after, and whether
 * a sort header was just clicked, so it can be tested without a browser — which
 * matters, because the thing it protects against (a table that quietly moves
 * every few seconds on its own) is not something a rendering test can catch.
 */

/** Seconds a user-asked-for reorder takes to settle. */
export const MOVE_SORT = 0.2;
/** Seconds the rows below take to close the gap a removed row left, or open one. */
export const MOVE_CHANGE = 0.18;

/**
 * The furthest a row may travel and still be worth animating, counted in row
 * heights.
 *
 * A move has a fixed duration and an unbounded distance, so the further the
 * rows go the faster they go. On a 50-row page, reversing the sort would send
 * the top row 2499px in 200ms — 12,500px/s, landing in ~300px steps frame to
 * frame. That is not a movement anyone can follow; it strobes, and it
 * reads as the table stuttering even though every frame arrives on time.
 *
 * Ten rows is roughly 480px, or about 2,400px/s — the top of what the eye
 * tracks. Past it the rows are leaving the screen anyway, and the animation has
 * stopped telling the user anything: the table is better off simply being in
 * its new order. The default page holds ten rows, so the common table still
 * animates a full reversal; a 20- or 50-row page animates the modest reorders
 * and applies the sweeping ones.
 */
export const FOLLOWABLE_SHIFT = 10;

export interface RowMotionInput {
  /** Row ids as they were on the last render, in their rendered order. */
  prev: readonly (string | number)[];
  /** Row ids as they are now. */
  next: readonly (string | number)[];
  /** The user just clicked a sort header — this order is one they asked for. */
  sortClicked: boolean;
  /** The viewer prefers reduced motion. */
  reduced: boolean;
}

export interface RowMotion {
  /**
   * These are not the same rows any more — a page turn, a filter, a different
   * resource — so replace them outright: nothing enters, nothing leaves,
   * nothing moves.
   */
  swap: boolean;
  /** Seconds a row takes to reach its new position. `0` means "be there already". */
  move: number;
}

const STILL: RowMotion = { swap: false, move: 0 };

/**
 * `swap` is decided on how much of the table survived, not on whether anything
 * did. "Nothing in common" catches a page turn but not a filter that narrows 50
 * rows to 3 of the same rows — and 47 rows fading out one over another is the
 * exact flicker this is here to prevent. So: if more rows changed identity than
 * stayed, these are different rows, not an edit to the rows on screen.
 *
 * That also settles the two ends. Rows arriving where there were none (the
 * first load, or a skeleton resolving) are a swap, so they appear at once
 * rather than as a cascade of fades. And the last row leaving is a swap too,
 * which is what keeps a row fading out on top of the empty state that has
 * already taken its place.
 */
export function resolveRowMotion({
  prev,
  next,
  sortClicked,
  reduced,
}: RowMotionInput): RowMotion {
  const before = new Set(prev);
  const after = new Set(next);
  let kept = 0;
  for (const id of after) if (before.has(id)) kept += 1;
  const churn = before.size - kept + (after.size - kept);

  if (churn > kept) return { swap: true, move: 0 };
  // Reduced motion keeps every one of these decisions and drops only the
  // movement: rows still appear and disappear, they just do it where they are.
  if (reduced) return STILL;
  // Beyond a followable distance there is nothing to gain from moving, and a
  // great deal to lose — see `FOLLOWABLE_SHIFT`.
  const tooFar = maxShift(prev, next) > FOLLOWABLE_SHIFT;
  if (churn > 0) return { swap: false, move: tooFar ? 0 : MOVE_CHANGE };
  if (sortClicked && !sameOrder(prev, next)) {
    return { swap: false, move: tooFar ? 0 : MOVE_SORT };
  }
  // The same rows, in an order nobody asked for: a refetch that came back
  // shuffled, or one row's status crossing another's under the active sort.
  return STILL;
}

function sameOrder(a: readonly (string | number)[], b: readonly (string | number)[]) {
  if (a.length !== b.length) return false;
  return a.every((id, i) => id === b[i]);
}

/**
 * How far the furthest-travelling row goes, in row heights — the distance that
 * decides whether this reorder can be followed.
 *
 * Only rows present on both sides can travel; one that arrived or left has no
 * "before" or no "after" to measure against.
 */
function maxShift(
  prev: readonly (string | number)[],
  next: readonly (string | number)[],
) {
  const was = new Map(prev.map((id, i) => [id, i]));
  let worst = 0;
  next.forEach((id, i) => {
    const before = was.get(id);
    if (before !== undefined) worst = Math.max(worst, Math.abs(before - i));
  });
  return worst;
}
