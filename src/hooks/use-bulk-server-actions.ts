"use client";

/**
 * use-bulk-server-actions.ts — the fan-out runner behind the `/servers`
 * list selection bar AND the per-row ⋯ menu.
 *
 * Nova has NO batch endpoint: a "bulk" action is a client-side fan-out, one
 * `POST /servers/{id}/action` per instance, with partial success as a first-
 * class outcome. A single-row action is just a fan-out of ONE — both the bar
 * and the row menu route through this one runner so they share one code path,
 * one result shape, and one toast/partial-result treatment.
 *
 * Writes go DIRECT to Nova via `src/lib/openstack/nova.ts` (the OpenStack proxy
 * + X-Auth-Token), exactly as the instance-detail page does — NOT through
 * skyline's read-only `/extension/*` routes. This hook reuses the same per-action
 * call surface as `use-server-actions.ts` (`nova.*`); it does NOT poll (the bar
 * reports the 202/409 outcome per row, and `use-vms.ts` auto-refresh reconciles
 * the rows to backend truth — this hook invalidates that query on completion).
 *
 * Eligibility is computed with the SAME pure predicate the UI uses
 * (`eligible()` / `skipReason()` in `vm-actions.tsx`) — ineligible rows are
 * SKIPPED without an API call, so a wrong-state/locked row is never a "failure".
 */

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";
import * as nova from "@/lib/openstack/nova";
import { VERBS, opTitle, bulkTitle, type Verb, type OpState } from "@/lib/notifications";
import { invalidateServerDirectory } from "@/lib/server-directory";
import { qk } from "@/lib/query-keys";
import { runPool } from "@/lib/run-pool";
import {
  ACTIONS,
  type ActionKey,
  type ActionResult,
  type BulkActionOpts,
  eligible,
  skipReason,
} from "@/app/[type]/_components/vm-actions";
// The tag cap is owned by the component that owns the tag rules. The fan-out's
// PER-INSTANCE cap reporting below lives here: for n > 1 targets the cap is
// only knowable per instance.
import { TAG_MAX } from "@/components/ui/tag-field";
import type { VmRow } from "@/app/[type]/_components/resource-config";

/**
 * ActionKey → Nova call. Keyed off the LIST action vocabulary (vm-actions.tsx),
 * which differs slightly from the detail page's `LifecycleAction` enum
 * (softreboot/hardreboot vs reboot/hardReboot, confirmresize/revertresize), but
 * lands on the SAME `nova.*` functions. Each call receives the row id plus the
 * dialog-collected `opts` (the Add-tag value rides in `opts.tag`).
 *
 * `addtag` is the tag-add path: the Add-tag dialog collects one or more tags
 * (the chips dialog emits `opts.tags: string[]`; the per-row / legacy path emits
 * a single `opts.tag`). Both are normalized to a list and fanned out as one
 * `nova.addServerTag` (PUT /servers/{id}/tags/{tag}) per tag per instance —
 * APPEND-ONLY (PUT /tags/{tag} never removes existing tags; it is idempotent).
 * Unlike the lifecycle actions it is synchronous (201/204, not a 202 fire-and-
 * poll), but it shares the same per-instance done/skip/fail result shape: the
 * tag loop runs sequentially within a row, so any one tag rejecting marks that
 * INSTANCE failed (partial-result granularity stays per-instance, matching the
 * other bulk actions); other instances are unaffected.
 */

/** Normalize the dialog opts to the tag list to apply: the chips dialog's
 *  `tags` array wins; otherwise the legacy single `tag`; otherwise empty. */
export function tagsFromOpts(opts?: BulkActionOpts): string[] {
  if (opts?.tags && opts.tags.length > 0) return opts.tags;
  return opts?.tag ? [opts.tag] : [];
}

const CALLS: Partial<
  Record<ActionKey, (id: string, opts?: BulkActionOpts) => Promise<unknown>>
> = {
  start: nova.startServer,
  stop: nova.stopServer,
  softreboot: (id) => nova.rebootServer(id, "SOFT"),
  hardreboot: (id) => nova.rebootServer(id, "HARD"),
  shelve: nova.shelveServer,
  unshelve: nova.unshelveServer,
  lock: nova.lockServer,
  unlock: nova.unlockServer,
  pause: nova.pauseServer,
  unpause: nova.unpauseServer,
  suspend: nova.suspendServer,
  resume: nova.resumeServer,
  confirmresize: nova.confirmResize,
  revertresize: nova.revertResize,
  delete: nova.deleteServer,
  // NOTE: `addtag` is intentionally NOT in CALLS. It needs the row's EXISTING
  // tags to (a) run the client-side 50-tag cap pre-check and (b) PUT only the
  // NEWLY-added tags (skipping ones already present). That requires the whole
  // `VmRow`, not just its id, so `runOne` routes `addtag` to the dedicated
  // `runAddTag` below rather than this id-only call table.
};

/**
 * The grammar verb per bulk action. unpause/resume both read "Resuming". The
 * resize confirm/revert carry compound verbs so the resize stays legible in the
 * count form ("Confirming resize 3 Instances"). Mirrors VolumeListClient's
 * BULK_VERB.
 */
export const BULK_VERB: Record<ActionKey, Verb> = {
  start: VERBS.start,
  stop: VERBS.stop,
  softreboot: VERBS.reboot,
  hardreboot: VERBS.hardReboot,
  shelve: VERBS.shelve,
  unshelve: VERBS.unshelve,
  lock: VERBS.lock,
  unlock: VERBS.unlock,
  addtag: VERBS.tag,
  pause: VERBS.pause,
  unpause: VERBS.resume,
  suspend: VERBS.suspend,
  resume: VERBS.resume,
  confirmresize: { base: "confirm resize", gerund: "Confirming resize", past: "Confirmed resize" },
  revertresize: { base: "revert resize", gerund: "Reverting resize", past: "Reverted resize" },
  delete: VERBS.delete,
};

/**
 * Single-target bulk title — the same grammar as any single-resource action:
 * "Stopping Instance web-01" → "Stopped Instance web-01" → "Failed to stop …".
 */
export function bulkServerSingleTitle(state: OpState, key: ActionKey, name: string): string {
  return opTitle(state, { verb: BULK_VERB[key], type: "servers", name });
}

/**
 * Batch bulk title: "Stopping 3 Instances" → "Stopped 3
 * Instances" (or "Stopped 2 of 3 Instances" partial) → "Failed to stop 3
 * Instances". The done/skipped/failed detail rides the description line.
 */
export function bulkServerTitle(
  state: OpState,
  key: ActionKey,
  count: number,
  succeeded?: number,
): string {
  return bulkTitle(state, { verb: BULK_VERB[key], count, type: "servers", succeeded });
}

/** In-progress lifecycle title for a bulk server fan-out, e.g. "Stopping 3 Instances". */
export function bulkServerPendingTitle(key: ActionKey, n: number): string {
  return bulkServerTitle("pending", key, n);
}

export function doneDetail(key: ActionKey, opts?: BulkActionOpts): string {
  if (key === "delete") return "delete requested (202)";
  // Tag-add is synchronous (PUT /tags/{tag} → 201 added / 204 already present),
  // NOT a fire-and-poll 202 — so report it as settled, not "requested (202)".
  // One tag echoes its value; many report the count (matches the simulated runner).
  // NOTE: the real addtag path does NOT reach here — `runOne` routes `addtag` to
  // `runAddTag`, whose success copy is keyed off the NEWLY-added tags via
  // `liveAddTagDetail` (incl. the 0-new "already tagged — no change" case). This
  // branch is retained only for the generic-detail unit coverage; it keys off all
  // submitted tags and so cannot express the dedup/0-new wording.
  if (key === "addtag") {
    const tags = tagsFromOpts(opts);
    return tags.length === 1
      ? `tag “${tags[0]}” added`
      : `${tags.length} tags added`;
  }
  return ACTIONS[key].past.toLowerCase() + " requested (202)";
}

/**
 * Add-tag success detail, keyed off the NEWLY-added tags (those not already on
 * the instance):
 *   0 new  → "already tagged — no change"
 *   1 new  → tag “<x>” added
 *   many   → <n> tags added
 *
 * The simulated runner (`vm-actions.tsx` `addTagDetail`) appends an HTTP suffix —
 * "already tagged — no change (200)", `tag “<x>” added (202)`, `<n> tags added
 * (202)`. This runner deliberately OMITS those suffixes:
 * `PUT /servers/{id}/tags/{tag}` is SYNCHRONOUS (201 added / 204 already
 * present), NOT a 202 fire-and-poll, so a "(202)" would misreport the real HTTP
 * semantics. Keep the two honest; do not reconcile by copying suffixes.
 */
export function liveAddTagDetail(added: string[]): string {
  if (added.length === 0) return "already tagged — no change";
  if (added.length === 1) return `tag “${added[0]}” added`;
  return `${added.length} tags added`;
}

/**
 * Add-tag for ONE instance. Mirrors the simulated bulk `addtag` semantics
 * (vm-actions `simulateBulkAction`) against real Nova, keyed off NEWLY-added tags
 * (`added` = submitted tags not already on the row):
 *
 *  1. CLIENT-SIDE 50-tag cap pre-check (only fires when the row's tags are
 *     KNOWN): if `existing.length + added.length > TAG_MAX`, report the instance
 *     `failed` WITHOUT issuing any PUTs — appending would exceed Nova's cap.
 *  2. Otherwise PUT only the NEW tags (APPEND-ONLY, one
 *     `PUT /servers/{id}/tags/{tag}` each); already-present tags are skipped — re-
 *     adding a tag is a no-op, and the success copy reflects the NEW count.
 *  3. SERVER STAYS AUTHORITATIVE: when the row's tags are unknown (`r.tags`
 *     undefined — e.g. not surfaced for that row) the pre-check is dormant and a
 *     Nova 4xx at the cap surfaces as the failed-row reason via `failedDetail`
 *     (the catch below), exactly like any other per-tag rejection.
 */
async function runAddTag(r: VmRow, opts?: BulkActionOpts): Promise<ActionResult> {
  const submitted = tagsFromOpts(opts);
  const existing = r.tags ?? [];
  const added = submitted.filter((t) => !existing.includes(t));

  // (1) Client-side cap pre-check — only meaningful when tags are known. When
  // `r.tags` is undefined, `existing` is [] so this stays dormant and Nova's PUT
  // 4xx (handled by the catch) remains the sole cap authority for that row.
  if (existing.length + added.length > TAG_MAX) {
    return {
      id: r.id,
      name: r.name,
      outcome: "failed",
      detail: `failed — tag limit reached (${TAG_MAX} max)`,
    };
  }

  try {
    // (2) APPEND-ONLY: PUT only the NEW tags, sequentially. Re-adding an existing
    // tag is skipped (no-op). Any one PUT rejecting throws → instance failed.
    for (const tag of added) {
      await nova.addServerTag(r.id, tag);
    }
    return {
      id: r.id,
      name: r.name,
      outcome: "done",
      detail: liveAddTagDetail(added),
    };
  } catch (err) {
    // (3) Nova-side rejection (incl. a 4xx at the cap when tags were unknown).
    return { id: r.id, name: r.name, outcome: "failed", detail: failedDetail(err) };
  }
}

/** Map a thrown Nova error onto the `failed` outcome detail. Real 409s drive
 *  the danger tone. */
function failedDetail(err: unknown): string {
  if (err instanceof ApiError) {
    const msg = (err.message ?? "").trim();
    return `failed — ${err.status}${msg ? " " + msg : ""}`;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return `failed — ${msg || "request failed"}`;
}

async function runOne(
  key: ActionKey,
  r: VmRow,
  opts?: BulkActionOpts,
): Promise<ActionResult> {
  if (!eligible(key, r)) {
    return {
      id: r.id,
      name: r.name,
      outcome: "skipped",
      detail: "skipped — " + skipReason(key, r),
    };
  }
  // Add-tag needs the row's existing tags (cap pre-check + new-only PUTs), so it
  // takes a dedicated path instead of the id-only CALLS table.
  if (key === "addtag") return runAddTag(r, opts);
  const call = CALLS[key];
  if (!call) {
    // Defensive: every ActionKey the list surfaces has a CALLS entry. If a new
    // key is added to the vocabulary without a call, skip it rather than
    // throw, so the rest of the fan-out still completes.
    return {
      id: r.id,
      name: r.name,
      outcome: "skipped",
      detail: "skipped — no action available",
    };
  }
  try {
    await call(r.id, opts);
    return {
      id: r.id,
      name: r.name,
      outcome: "done",
      detail: doneDetail(key, opts),
    };
  } catch (err) {
    return { id: r.id, name: r.name, outcome: "failed", detail: failedDetail(err) };
  }
}

/** Run `runOne` over `targets` with a bounded worker pool, preserving the
 *  input order in the returned results. */
async function fanOut(
  key: ActionKey,
  targets: VmRow[],
  opts?: BulkActionOpts,
): Promise<ActionResult[]> {
  return runPool(targets, (r) => runOne(key, r, opts));
}

/**
 * Returns the fan-out runner. Matches the `BulkActionRunner` shape the
 * list UI consumes (`ResourceListClient.runBulk` awaits it), so it drops in for
 * `simulateBulkAction`. On any 202 it invalidates the `["vms","list"]` query so
 * the list refetches and the auto-refresh interval engages while rows settle.
 */
export function useBulkServerActions(): (
  key: ActionKey,
  targets: VmRow[],
  opts?: BulkActionOpts,
) => Promise<ActionResult[]> {
  const queryClient = useQueryClient();
  return useCallback(
    async (key: ActionKey, targets: VmRow[], opts?: BulkActionOpts) => {
      const results = await fanOut(key, targets, opts);
      if (results.some((r) => r.outcome === "done")) {
        // Partial key — invalidates every project/region-scoped list variant.
        void queryClient.invalidateQueries({ queryKey: qk.vms.lists });
        if (key === "delete") void invalidateServerDirectory(queryClient);
      }
      return results;
    },
    [queryClient],
  );
}
