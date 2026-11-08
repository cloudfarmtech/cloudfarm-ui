/**
 * draft-row-ids.ts — reconciles `KeyValueSection`'s `draft` `onChange`
 * (`[key, value][]`, no identity) back onto a create page's own
 * `{ id, key, value }[]` rows, keeping each SURVIVING row's `id` stable.
 *
 * Why this exists: `id` is what the page maps into `rowKey`, and `rowKey` is
 * what keeps a row's input DOM node (and the caret/focus it carries) from
 * being handed to a different row when the list shrinks — see
 * `KeyValueSection.tsx`'s `rowKey` doc comment. A naive `pairs.map(([k,v],i)
 * => ({ id: prev[i]?.id ?? nextId(), key: k, value: v }))` — zip strictly by
 * index — is correct for a keystroke edit and for the trailing "+" append,
 * but WRONG for a removal: after removing row `r`, every surviving row at
 * position `i >= r` now holds what used to be at `i + 1`, while the naive zip
 * still hands it `prev[i].id` — the id of the row that was just removed. That
 * would silently bring back the exact "successor inherits the removed row's
 * identity" bug this whole mechanism exists to prevent, just relocated from
 * the component's internal keying into the page's own state.
 *
 * A draft editor only ever produces three shapes of change, distinguished by
 * the length delta between `prev` and the incoming `pairs`:
 *  - unchanged length  → a keystroke edited exactly one field; every row kept
 *    its position, so zip by index.
 *  - +1                → the "+" trigger always appends one blank row at the
 *    END (`KeyValueSection`'s `addTrigger`, draft branch); the new row has no
 *    prior counterpart, so it gets a fresh id.
 *  - −1                → a row was removed. Find the first index where a
 *    pair's content no longer matches `prev` at that index — that is where
 *    the removed row used to sit. Everything before it kept its id and
 *    position; everything from there on inherits the NEXT prev row's id
 *    (the one that shifted up), not the one that was removed.
 *
 * Residual limit: if the removed row's content is indistinguishable from a
 * survivor's (e.g. removing one of several still-blank rows), the divergence
 * scan finds no difference and falls back to treating the LAST row as the one
 * removed. `onChange` emits `[key, value][]` with no row identity at all, so
 * there is no way to recover which node the operator actually clicked
 * Remove on from the page side alone — that gap belongs to `KeyValueSection`
 * carrying identity through `onChange`, not to this reconciliation.
 */

export interface DraftIdRow {
  id: string;
  key: string;
  value: string;
}

export function reconcileDraftRowIds(
  prev: DraftIdRow[],
  pairs: [string, string][],
  nextId: () => string,
): DraftIdRow[] {
  const delta = pairs.length - prev.length;

  if (delta < 0) {
    let removedAt = pairs.length;
    for (let i = 0; i < pairs.length; i++) {
      if (prev[i]?.key !== pairs[i][0] || prev[i]?.value !== pairs[i][1]) {
        removedAt = i;
        break;
      }
    }
    return pairs.map(([key, value], i) => ({
      id: (i < removedAt ? prev[i] : prev[i + 1])?.id ?? nextId(),
      key,
      value,
    }));
  }

  // Unchanged length (an edit) or +1 (the trailing append) both zip cleanly:
  // every row at index i < prev.length kept its position, and any pair past
  // prev.length has no counterpart, so it gets a fresh id.
  return pairs.map(([key, value], i) => ({ id: prev[i]?.id ?? nextId(), key, value }));
}
