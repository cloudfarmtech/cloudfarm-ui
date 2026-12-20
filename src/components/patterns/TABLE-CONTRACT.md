# Shared table contract

This is the scoped implementation contract for the detail `SubResourceTable`.
The cross-screen summary lives in `docs/UI-CONVENTIONS.md`; table work reads this
file for the full model.

**Scope.** The floor + share model below is
consumed by `SubResourceTable` and by the table-shaped `SectionState` skeleton.
The list-page `data-table` does NOT consume this resolver: it sizes through
native table auto-layout plus an optional per-column `width`. What it DOES
share with `SubResourceTable`: the 64px resize floor, the one resize-and-persistence
owner (`useColumnWidths` in `src/hooks`, which wraps the `useColumnResizeDrag`
drag engine and its 3px movement threshold), the `table-layout` storage
*module*, and the truncation/fade rules. It keeps its own wire shape — a raw,
unversioned `{ colKey: px }` map under a consumer-supplied key
(`rawColumnWidthStorage`), never the versioned `{ version, columns }` envelope
`SubResourceTable` uses (`versionedColumnWidthStorage`) — and its own native
auto-layout track model; its resized-cell fade and sticky focal density are
designed against auto-layout.

## Automatic layout — floor + share

Every regular track is `minmax(<floor>px, <share>fr)`. A semantic preset supplies
both numbers:

- **floor** — the width below which that *kind* of value stops being readable
  (an IPv6 gateway, `Provisioning` + dot, `Jul 1, 2026`), cell padding included.
- **share** — how much of the leftover width that kind deserves. Arbitrary-length
  values earn the most because they are the ones most likely to be cut (name 1.8,
  uuid 1.5, text 1.4); bounded values earn less, because past their own content
  width the extra pixels are void (ip/cidr 1.1, mac/status/badge 1.0, date 0.9,
  numeric/boolean 0.8, ipVersion 0.6). No preset → 130px floor, 1.3 share.

Only fixed-purpose tracks (actions) use an explicit width.

- **Content does not size a track.** A column is as wide as what it *means*, so
  `Status` is the same fraction of every table instead of a different width per
  fixture. Per-fixture hugging is what the consistency costs.
- **Crowded tables truncate and scroll, unchanged.** Once the floors exceed the
  container there is no slack to divide: every track sits at its floor, cells
  end-truncate with the tooltip carrying the full value, and the wrapper scrolls.
- **No intrinsic keyword may appear in a track.** `fit-content()` is not a legal
  `<track-breadth>` inside `minmax()` — a browser that rejects it drops the whole
  `grid-template-columns` declaration and the table collapses to one implicit
  column — and `max-content` would let one long value push a track past its
  share, which is the concentration this model removes.
- **An explicit `maxWidth` is a tightness hint**, not a cap: an `fr` track cannot
  be capped in CSS, so it scales the share down (`maxWidth / 260`), only ever
  tightening, never below half the share.
- **The identity column is a name, not a size.** `resolveFlexIndex` says which
  column carries the row's identity; it does not select a single track to absorb
  the slack, so two columns declaring `flex` is not an error — both take
  the identity share.

A model that gave exactly one column `minmax(140px, 1fr)` and every other
`fit-content(cap)` is not used: `fit-content()` tracks take no free space, so all
slack would land in that single track — a three-column section (name · status ·
actions) would render ~80 / 10 / 10, a several-hundred-px void inside Name while
Status stayed a stripe. The floor + share model renders it ~64 / 36.

Every column normalizes to the shared definition:

```ts
{
  id,
  preset,
  widthMode,
  minWidth,
  maxWidth,
  fixedWidth,
  truncate,
  tooltip,
  isPrimary,
  isActions
}
```

Semantic presets—not visible labels—select behaviour. The registry covers at
least primary name, ID, UUID, CIDR, IP, MAC, IP version, date, numeric, status,
boolean, badge, text and actions.

**Every column declares a preset.** A column without one takes the default floor
and share, which is a legacy fallback, not a sizing decision.

## Shared geometry

The table wrapper owns one grid template. Header, rows and skeletons inherit it
through CSS subgrid. A browser fallback may pass the same computed template to
every row; rows never measure or construct tracks independently.

Cells use `min-width: 0` and `overflow: hidden`. The viewport uses horizontal
scrolling; the internal grid uses `width: 100%` and `min-width: min-content`.
That pair is required by the share model, not a style choice — an `fr` share only
resolves against a definite width, and `width: fit-content` would resolve the
shares against a max-content pass, silently reinstating content-driven widths.
`min-content` is the sum of the floors plus gaps, and is what still makes a
crowded table scroll instead of crushing. Skeleton content never participates
in intrinsic measurement.

## Actions

- No actions: no action track.
- One visible action: 56px.
- Two visible actions: 84px.
- More than two available actions: 84px, with secondary actions in the overflow
  menu.

Action tracks do not participate in flex resolution and remain fixed during
data-column resize.

## Resize and persistence

On the first resize gesture, measure every visible track, freeze the complete
template to pixels, then apply the delta. The absolute manual floor is 64px;
the automatic preset floors are a separate concept.

Persist widths by stable `column.id` under a versioned table key,
`subtable:{tableId}:v2`. Hidden and reordered columns retain the correct
value by ID; new columns use defaults; removed columns are ignored. Invalid,
unknown-version or inaccessible storage must never block rendering.

A value stored under an earlier key generation (positional or v1) is never read:
the table opens in automatic layout. A shared `Reset column widths` action clears
sizing state and storage, removes the old entry along with the current one, and
restores automatic layout without a reload.

## Values and truncation

Absent scalar values use one shared em dash renderer unless absence has a domain
meaning. Density may change row height, padding and typography but not sizing,
resize, persistence, action widths or truncation.

Clipped table values always end-truncate. The text-bearing inner wrapper owns
nowrap, ellipsis and clipping detection; compound cells keep icons/status marks
outside the ellipsis calculation. Show the shared accessible tooltip only when
the value is actually clipped and preserve link/button/copy behaviour.

Native `title` alone is insufficient. Middle truncation is reserved exclusively
for the `DetailHeader` title.

## Ownership

Shared helpers own flex resolution, presets, action widths, grid generation,
resize conversion, persistence parsing, reset, truncation detection and empty
values. Resource wrappers supply data, labels, semantic presets and actions;
they do not reimplement the table model.
