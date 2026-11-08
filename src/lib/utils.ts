import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Render a count with a correctly-singularized noun: `"1 group"`, `"0 groups"`,
 * `"3 groups"`. `plural` defaults to `singular + "s"`; pass it explicitly for
 * irregular forms or invariant words (e.g. `pluralize(n, "attached", "attached")`).
 */
export function pluralize(n: number, singular: string, plural = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : plural}`;
}

let rowSeq = 0;

/**
 * A stable React `key` for a row the user can add and remove from the middle of
 * a list — the free-text tuple editors in the create forms (image custom
 * properties, load-balancer pool members, volume metadata).
 *
 * Those rows have no natural id: the key half is the only candidate and it is
 * blank while being typed. Keying by array index instead makes React reuse one
 * row's DOM for the next row's data when a middle row is removed, which carries
 * the caret into the wrong field and drops focus off the end of the list. The
 * values themselves stay correct — the inputs are controlled — so the damage is
 * invisible to a test that only reads values.
 *
 * A module counter rather than `crypto.randomUUID()` or `useId()`: the id has to
 * be created inside the "add row" handler, not during a render, so nothing here
 * runs on the server and no two rows can collide within a page's lifetime. Never
 * call it during render or from module scope, or the server and the client will
 * disagree about the id.
 */
export function nextRowId(): string {
  rowSeq += 1;
  return `row-${rowSeq}`;
}
