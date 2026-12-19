# patterns/ — the composed middle layer

Components here compose `@/components/ui` primitives into the reusable, semantic
patterns the console is built from (detail shells, confirm/form/view dialogs,
generic cells). Screens compose `ui/` + `patterns/`; they never re-draw a pattern.

**The bypass rule.** A pattern is only reliable when the primitives it is built
from stay behind it. `pnpm lint` fails on `radix-ui` imported from `src/app` or
from this directory: Radix is wrapped in a primitive under `components/ui`, and
that primitive is what gets composed. By the same convention, application code
does not import `ui/dialog`, `ui/skeleton` or `ui/data-table` directly, and does
not draw an `<h1>` in a detail or create route, a `<table>`/`role="table"`, a
`<dl>` or a settings `<nav>` of its own. If a pattern cannot express your flow,
the answer is a promotion — never a local re-draw.

**Contract:** every pattern has one implementation, and its own file header states
the behaviour it guarantees. A pattern's contract lives beside it, never in a
per-screen copy.

**Members:**
- `DetailHeader` — detail-page header scaffold: icon + middle-truncating name (tooltip +
  copy) · inline status (StatusIndicator, size md) · ID line (label + value + copy +
  trailing badges) · caller-owned action bar slot.
  **Middle-truncation (`head…tail`) is exclusive to this header title** — never in table cells
  (see `docs/UI-CONVENTIONS.md`).
- `ConfirmDialog` — destructive/confirm dialog (Sonner-owned lifecycle).
- `ViewDialog` — read-only detail-in-a-dialog (banded chrome) with its label/value rows.
- `FormDialog` + `FormField` — modal create/edit form shell + its label/control/error cell.
- `SubResourceTable` + `SectionState` + `ResourceLink`/`MonoLink` — the detail-page section table
  (typed cells, ID-driven links, action column, empty) + its per-section loading/error wrapper +
  the ID-driven cell links.
  Cells always end-truncate; middle truncation is reserved for `DetailHeader`. The full scoped
  sizing/resize/persistence contract is in `TABLE-CONTRACT.md`.
- `InlineSkeleton` — the single inline loading bar a screen places inside its own layout
  (Overview panel row, summary counter, picker option, the Settings Email value). Composed
  loading SURFACES stay with `DetailSkeleton` / `SectionState`; this is only the bar, and it
  keeps screens from importing `ui/skeleton` directly. It renders one element and forwards
  `className` + all props, so callers keep their own sizing. Every skeleton surface shares
  one gradient shimmer defined once in `ui/skeleton.module.css`.
- `CreateFootprint` — the live resource readout in the `CreateShell` footer (value + unit pairs:
  nodes/vCPU/GB RAM, instances/vCPU/GB RAM/GB disk, listeners/pools/members). It has NO label
  row — the unit carries the meaning, so units must be self-describing, and a second line would
  change the footer height `CreateShell` keeps fixed. `countMetric`/`gaugeMetric` own the
  pluralisation and thousands separators.
- `NotAvailableNotice` — the centred page notice behind the app's 404 (`src/app/not-found.tsx`),
  reached by an unmatched URL or a `/[type]` slug with no list, detail or create surface. Owns
  the page `<h1>`; the caller supplies the copy and an optional action.
- `SettingsSectionCard` — the bordered card a Settings section's collection sits in, and the
  three read states drawn inside it (skeleton · titled error + Retry · titled empty + create).
  Not `SectionState` (no card, no empty, a one-line error) and not `ListError`, which may not be
  wrapped — a Settings section's resting surface IS the card. The header row stays with the
  section: its type comes from a route stylesheet a pattern may not reach into.
