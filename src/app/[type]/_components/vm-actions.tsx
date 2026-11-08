"use client";

import type { GlyphName } from "@/components/icons";
import { TAG_MAX } from "@/components/ui/tag-field";

import type { ConfirmedServerAction } from "./_lib/server-action-consequences";
import type { VmRow } from "./resource-config";
import { STATUS_LABEL } from "./server-status";

/**
 * Instance lifecycle action model — the per-action descriptors, the state/lock
 * eligibility gate (mirrors the instance-detail page), and the placeholder bulk
 * fan-out.
 *
 * `simulateBulkAction` produces the same done / skipped / failed shape the live
 * fan-out does, so the partial-result surface, selection-bar eligibility badges,
 * and per-row state-gating render without a backend. The live runner is a real
 * per-instance fan-out (Nova has no batch endpoint) that the page threads into
 * ResourceListClient via the `onBulkAction` prop.
 */

export type ActionKey =
  | "start"
  | "stop"
  | "softreboot"
  | "hardreboot"
  | "shelve"
  | "unshelve"
  | "lock"
  | "unlock"
  | "addtag"
  | "pause"
  | "unpause"
  | "suspend"
  | "resume"
  | "confirmresize"
  | "revertresize"
  | "delete";

interface ActionSpec {
  label: string;
  past: string;
  /**
   * The action's mark, by canonical name. Every entry resolves in the single
   * icon home (`src/components/icons.tsx`) — the list draws it through
   * `<Glyph name=…>`, exactly as the instance-detail action bar does, so an
   * instance action reads as the same glyph on every screen.
   */
  icon: GlyphName;
  danger?: boolean;
}

export const ACTIONS: Record<ActionKey, ActionSpec> = {
  start: { label: "Start", past: "Start", icon: "play" },
  stop: { label: "Stop", past: "Stop", icon: "stop" },
  // "Soft reboot", not "Reboot": the console offers both reboots, so on a
  // multi-instance action the bare verb does not say which one is about to run.
  softreboot: { label: "Soft reboot", past: "Soft reboot", icon: "reboot" },
  hardreboot: { label: "Hard reboot", past: "Hard reboot", icon: "reboot" },
  shelve: { label: "Shelve", past: "Shelve", icon: "shelve" },
  unshelve: { label: "Unshelve", past: "Unshelve", icon: "shelve" },
  lock: { label: "Lock", past: "Lock", icon: "lock" },
  // Unlock — canonical `lock-open` (icons.tsx key `lockOpen`), the Lucide open
  // padlock.
  unlock: { label: "Unlock", past: "Unlock", icon: "lockOpen" },
  // Add tag — the canonical tag mark, the one the detail's "Edit tags" draws.
  addtag: { label: "Add tag", past: "Tag", icon: "tag" },
  pause: { label: "Pause", past: "Pause", icon: "pause" },
  unpause: { label: "Unpause", past: "Unpause", icon: "play" },
  // Suspend — Lucide `moon`, the same mark the detail page renders.
  suspend: { label: "Suspend", past: "Suspend", icon: "moon" },
  resume: { label: "Resume", past: "Resume", icon: "play" },
  confirmresize: { label: "Confirm resize", past: "Confirm resize", icon: "check" },
  revertresize: { label: "Revert resize", past: "Revert resize", icon: "reboot" },
  delete: { label: "Delete", past: "Delete", icon: "trash", danger: true },
};

/**
 * The list actions that run only behind a confirm, mapped onto the detail
 * page's action vocabulary — which is the vocabulary
 * `SERVER_ACTION_CONSEQUENCE` is keyed in, so one clause serves both screens.
 * An action absent from this map runs the moment it is picked: Start,
 * Unpause, Resume and Unshelve bring an instance back, and Lock / Unlock /
 * Add tag only change metadata. Delete keeps its own gated confirm.
 */
export const CONFIRMED_ACTION: Partial<Record<ActionKey, ConfirmedServerAction>> = {
  stop: "stop",
  softreboot: "reboot",
  hardreboot: "hardReboot",
  pause: "pause",
  suspend: "suspend",
  shelve: "shelve",
};

/**
 * Lock + state gate. Mirrors the instance-detail page's eligibility exactly.
 * `attention` is the resource-config bucket for VERIFY_RESIZE / RESCUE.
 */
export function eligible(key: ActionKey, r: VmRow): boolean {
  const st = r.status;
  const locked = !!r.locked;
  if (key === "addtag") return true;
  if (key === "unlock") return locked;
  if (key === "lock") return !locked && st !== "transitioning";
  if (locked) return false;
  if (st === "transitioning") return false;
  switch (key) {
    case "start":
      return st === "off";
    case "stop":
      return st === "running" || st === "error";
    case "softreboot":
      return st === "running";
    case "hardreboot":
      return st === "running" || st === "error";
    case "shelve":
      return ["running", "off", "paused", "suspended"].indexOf(st) >= 0;
    case "unshelve":
      return st === "shelved";
    case "pause":
      return st === "running";
    case "unpause":
      return st === "paused";
    case "suspend":
      return st === "running";
    case "resume":
      return st === "suspended";
    case "confirmresize":
    case "revertresize":
      return st === "attention";
    case "delete":
      return true;
    default:
      return false;
  }
}

export function skipReason(key: ActionKey, r: VmRow): string {
  if (r.locked && key !== "unlock" && key !== "addtag") return "locked";
  if (r.status === "transitioning") return "operation in progress";
  return STATUS_LABEL[r.status].toLowerCase();
}

export type ActionOutcome = "done" | "skipped" | "failed";

export interface ActionResult {
  id: string;
  name: string;
  outcome: ActionOutcome;
  detail: string;
}

export interface BulkResult {
  label: string;
  items: ActionResult[];
  nDone: number;
  nSkip: number;
  nFail: number;
}

/**
 * Per-action parameters collected by a dialog before the fan-out runs. Only
 * `addtag` uses one today (the tag value from the Add-tag dialog); the field is
 * optional so every other action threads `undefined`.
 */
export interface BulkActionOpts {
  /** Single tag — the per-row Add-tag path. */
  tag?: string;
  /** Tag list queued by the list Add-tag CHIPS dialog. Append-only: each tag is
   *  added to every selected instance. The live per-instance fan-out applies the
   *  whole list (Nova has no batch endpoint; `nova.addServerTag` is one PUT per
   *  tag per instance). */
  tags?: string[];
}

/* The Add-tag draft rules (length window, slash refusal, duplicates, cap) belong
   to `TagField`, which every tag-editing surface shares; their cases live in
   src/components/ui/tag-field.test.tsx. `TAG_MAX` and `TAG_MAX_LENGTH` live in
   the component's own module — one definition, imported above for the fan-out's
   per-instance cap. */

/**
 * A fan-out runner over the selected rows. The placeholder runner
 * (`simulateBulkAction`) is synchronous; the live runner
 * (`use-bulk-server-actions.ts`) POSTs one Nova action per eligible row and so
 * resolves a Promise. The union lets `ResourceListClient` accept either —
 * `runBulk` awaits via `Promise.resolve(...)`. `opts` carries dialog-collected
 * parameters (e.g. the Add-tag value) to the per-instance call.
 */
export type BulkActionRunner = (
  key: ActionKey,
  targets: VmRow[],
  opts?: BulkActionOpts,
) => ActionResult[] | Promise<ActionResult[]>;

/**
 * Placeholder fan-out. Eligible targets report a 202 "requested"; ineligible
 * targets are skipped (with the reason); a `flaky` instance fails a destructive
 * op with a 409 (so the failed tone of the results renders). `addtag` echoes the
 * dialog-collected tag value in its per-instance detail. The live fan-out
 * replaces it at runtime.
 */
// Per-instance Add-tag detail line. The copy keys off the NEW tags (those not
// already on the instance), so an all-duplicate submission reports "already
// tagged — no change (200)", a single new tag echoes its value, and many report
// the count. `added` is computed per-row from the instance's existing tags.
export function addTagDetail(added: string[]): string {
  if (added.length === 0) return "already tagged — no change (200)";
  if (added.length === 1) return `tag “${added[0]}” added (202)`;
  return `${added.length} tags added (202)`;
}

export const simulateBulkAction = (
  key: ActionKey,
  targets: VmRow[],
  opts?: BulkActionOpts,
): ActionResult[] => {
  const a = ACTIONS[key];
  const tags = opts?.tags ?? (opts?.tag ? [opts.tag] : []);
  return targets.map((r) => {
    if (!eligible(key, r)) {
      return {
        id: r.id,
        name: r.name,
        outcome: "skipped" as const,
        detail: "skipped — " + skipReason(key, r),
      };
    }
    // Add-tag fan-out, per row: only NEW tags count, and the per-instance cap
    // (TAG_MAX) is enforced authoritatively here.
    if (key === "addtag") {
      const existing = r.tags || [];
      const added = tags.filter((t) => !existing.includes(t));
      if (existing.length + added.length > TAG_MAX) {
        return {
          id: r.id,
          name: r.name,
          outcome: "failed" as const,
          detail: `failed — tag limit reached (${TAG_MAX} max)`,
        };
      }
      return {
        id: r.id,
        name: r.name,
        outcome: "done" as const,
        detail: addTagDetail(added),
      };
    }
    const destructive =
      key === "stop" ||
      key === "softreboot" ||
      key === "hardreboot" ||
      key === "delete";
    if (r.flaky && destructive) {
      return {
        id: r.id,
        name: r.name,
        outcome: "failed" as const,
        detail: "failed — 409 conflict, instance is in a conflicting state",
      };
    }
    return {
      id: r.id,
      name: r.name,
      outcome: "done" as const,
      detail:
        key === "delete"
          ? "delete requested (202)"
          : a.past.toLowerCase() + " requested (202)",
    };
  });
};

export function summarize(label: string, items: ActionResult[]): BulkResult {
  return {
    label,
    items,
    nDone: items.filter((i) => i.outcome === "done").length,
    nSkip: items.filter((i) => i.outcome === "skipped").length,
    nFail: items.filter((i) => i.outcome === "failed").length,
  };
}
