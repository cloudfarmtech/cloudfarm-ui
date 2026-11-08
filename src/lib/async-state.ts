/** Detail-page load state; "not-found" is a page-level concept only. */
export type PageState = "ready" | "loading" | "error" | "not-found";

/**
 * Per-section load state on detail pages (sections have no not-found).
 *
 * `pending` is NOT a slower `loading`: it means the resource itself is not
 * ready, so this section has nothing to show yet and there is nothing to
 * retry. A Trove instance still BUILDING refuses its own sub-resource reads
 * with `422 "is not ready"`, and rendering that as "Couldn't load databases"
 * with a Retry button would tell the operator something had broken when nothing
 * had. Sections whose read has genuinely failed use `error`.
 */
export type SectionState = "ready" | "loading" | "error" | "pending";
export type SectionStateMap = Partial<Record<string, SectionState>>;

/**
 * The single home for the accordion meta-count ready-gate. A section's count is shown only once its
 * read has settled to "ready", so a loading or errored section never flashes a
 * stale or zero count. Sections whose data rides the primary detail read have no
 * independent sub-read — their state is `undefined` here and always "ready", so
 * the gate is a harmless no-op that still shows a valid `0`. Routing every
 * section's meta through this one helper is what keeps a page from half-gating.
 */
export function readyMeta(state: SectionState | undefined, value: string | number): string {
  return (state ?? "ready") === "ready" ? String(value) : "";
}

/** Overview-panel / picker load state; "empty" is a data-surface concept. */
export type PanelState = "loading" | "error" | "empty" | "ready";
export type PickerState = PanelState;

/** A picker/list control that renders only while it has nothing to offer
 *  yet — no "ready" member, since the caller renders its real control
 *  instead once ready. */
export type PickerControlState = Exclude<PanelState, "ready">;
