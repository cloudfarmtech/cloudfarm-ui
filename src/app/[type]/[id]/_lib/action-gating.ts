/**
 * action-gating.ts — the PURE instance action-availability matrix.
 *
 * Single source of truth for "which lifecycle actions are enabled, and why not"
 * given an instance's status AND its lock state. Extracted out of the
 * `ActionBar` closure (ServerDetailClient) so it is importable and
 * unit-testable in isolation. No React, no fetch, no imports beyond a type —
 * deterministic input → output.
 *
 * The component renders FROM this predicate: it picks which toggle to show
 * (Pause vs Unpause, Lock vs Unlock, Start vs Stop) and reads the matching
 * action's `{ enabled, reason }` for the button's disabled state + tooltip.
 *
 * ── Rules ────────────────────────────────────────────────────────────────────
 * The validity rules below are the product's availability rules for the
 * action bar and the More menu.
 *
 * Two cross-cutting freezes apply:
 *  - LOCK FREEZE: a locked instance disables EVERY mutating action except those
 *    in `ALLOW_WHEN_LOCKED` — Lock/Unlock, Manage security groups, and Edit
 *    tags. The reason is "Unlock the instance before continuing".
 *  - TASK FREEZE: while a task is in flight the status collapses to
 *    the `transitioning` bucket; the attach items and Delete gate on
 *    `status !== 'transitioning'`. Status-specific actions fail naturally
 *    because `transitioning` matches none of their predicates.
 *
 * NOTE on the action-required bucket: the detail status model collapses Nova's
 * VERIFY_RESIZE and RESCUE into the single `action-required` key (see
 * server-detail-view.ts). With only `ServerStatusKey` as input we cannot tell
 * the two apart, so `confirmResize` / `revertResize` (VERIFY_RESIZE) and
 * `unrescue` (RESCUE) are all gated on `action-required`.
 *
 * Admin-only operations (migrate, live-migrate, evacuate, reset-state,
 * shelve-offload, force-delete) are intentionally absent — they are never
 * offered in the project-user action bar.
 */

import type { ServerStatusKey } from "../_components/server-detail-view";

export type ActionName =
  // power / reboot
  | "start"
  | "stop"
  | "rebootSoft"
  | "rebootHard"
  // pause / suspend / shelve
  | "pause"
  | "unpause"
  | "suspend"
  | "resume"
  | "shelve"
  | "unshelve"
  // resize lifecycle
  | "resize"
  | "confirmResize"
  | "revertResize"
  // rescue
  | "rescue"
  | "unrescue"
  // other mutating
  | "rebuild"
  | "snapshot"
  | "attachInterface"
  | "attachVolume"
  | "attachFloatingIp"
  | "manageSecurityGroups"
  | "modifyTags"
  | "lock"
  | "unlock"
  | "delete"
  // reads
  | "console";

export interface ActionGate {
  enabled: boolean;
  /** Why the action is disabled — shown as the control's tooltip. */
  reason?: string;
}

export interface ActionGateInput {
  status: ServerStatusKey;
  /**
   * Lock state. A locked instance disables every mutating action except those
   * in `ALLOW_WHEN_LOCKED` (Lock/Unlock, Manage security groups, Edit tags).
   */
  locked: boolean;
}

export type ActionGateMatrix = Record<ActionName, ActionGate>;

const ENABLED: ActionGate = { enabled: true };
const disabled = (reason: string): ActionGate => ({ enabled: false, reason });

/** A locked instance shows this reason on frozen actions. */
const LOCK_REASON = "Unlock the instance before continuing";

/** The only mutating actions a locked instance keeps. */
const ALLOW_WHEN_LOCKED: ReadonlySet<ActionName> = new Set<ActionName>([
  "lock",
  "unlock",
  "manageSecurityGroups",
  "modifyTags",
]);

/** Attach items + Delete are unsafe while a task is in flight. */
const TASK_FREEZE_REASON = "Wait for the current operation to finish";

/**
 * Per-status availability. Pure: depends only on `status` (the lock freeze is
 * layered on top in `actionGate`).
 */
function statusGate(action: ActionName, status: ServerStatusKey): ActionGate {
  const is = (...s: ServerStatusKey[]) => s.includes(status);
  const notTransitioning = status !== "transitioning";

  switch (action) {
    // ── power ─────────────────────────────────────────────────────────────────
    // Stop is shown + enabled when Running OR Error (force a stuck instance off).
    // Start is shown + enabled only when Off.
    case "start":
      return is("off")
        ? ENABLED
        : disabled("Start is available only when the instance is Off");
    case "stop":
      return is("running", "error")
        ? ENABLED
        : disabled("Stop is available only when the instance is Running");

    // ── primary ───────────────────────────────────────────────────────────────
    case "rebootSoft":
      return is("running")
        ? ENABLED
        : disabled("Reboot is available only when the instance is Running");
    case "snapshot":
      return is("running", "off")
        ? ENABLED
        : disabled("Snapshot is available only when the instance is Running or Off");
    case "resize":
      return is("running", "off")
        ? ENABLED
        : disabled("Resize is available only when the instance is Running or Off");
    case "console":
      return is("running")
        ? ENABLED
        : disabled("Console is available only when the instance is Running");

    // ── More menu ─────────────────────────────────────────────────────────────
    case "pause":
      return is("running")
        ? ENABLED
        : disabled("Pause is available only when the instance is Running");
    case "unpause":
      return is("paused")
        ? ENABLED
        : disabled("Unpause is available only when the instance is Paused");
    case "suspend":
      return is("running")
        ? ENABLED
        : disabled("Suspend is available only when the instance is Running");
    case "resume":
      return is("suspended")
        ? ENABLED
        : disabled("Resume is available only when the instance is Suspended");
    // Shelve/Unshelve: a single predicate,
    // running || off || shelved || paused || suspended (the component flips the
    // label to Unshelve when already Shelved).
    case "shelve":
      return is("running", "off", "shelved", "paused", "suspended")
        ? ENABLED
        : disabled("Shelve is available only when the instance is Running, Off, Paused or Suspended");
    case "unshelve":
      return is("shelved")
        ? ENABLED
        : disabled("Unshelve is available only when the instance is Shelved");

    case "rescue":
      return is("running")
        ? ENABLED
        : disabled("Rescue is available only when the instance is Running");
    case "rebuild":
      return is("running", "off")
        ? ENABLED
        : disabled("Rebuild is available only when the instance is Running or Off");
    case "rebootHard":
      return is("running")
        ? ENABLED
        : disabled("Hard reboot is available only when the instance is Running");

    // Attach items: disabled only while transitioning.
    case "attachInterface":
    case "attachVolume":
    case "attachFloatingIp":
      return notTransitioning ? ENABLED : disabled(TASK_FREEZE_REASON);

    // ── status-independent ────────────────────────────────────────────────────
    case "lock":
    case "unlock":
    case "manageSecurityGroups":
    case "modifyTags":
      return ENABLED;

    // ── resize/rescue resolution ─────────────────────────────────────────────
    case "confirmResize":
      return is("action-required")
        ? ENABLED
        : disabled("Confirm is available only while a resize is awaiting your decision");
    case "revertResize":
      return is("action-required")
        ? ENABLED
        : disabled("Revert is available only while a resize is awaiting your decision");
    case "unrescue":
      return is("action-required")
        ? ENABLED
        : disabled("Unrescue is available only while the instance is in rescue mode");

    // ── delete ────────────────────────────────────────────────────────────────
    // valid iff status !== 'transitioning'. Behind type-to-confirm in the UI.
    case "delete":
      return notTransitioning ? ENABLED : disabled(TASK_FREEZE_REASON);

    default: {
      const _never: never = action;
      return _never;
    }
  }
}

const ALL_ACTIONS: ActionName[] = [
  "start",
  "stop",
  "rebootSoft",
  "rebootHard",
  "pause",
  "unpause",
  "suspend",
  "resume",
  "shelve",
  "unshelve",
  "resize",
  "confirmResize",
  "revertResize",
  "rescue",
  "unrescue",
  "rebuild",
  "snapshot",
  "attachInterface",
  "attachVolume",
  "attachFloatingIp",
  "manageSecurityGroups",
  "modifyTags",
  "lock",
  "unlock",
  "delete",
  "console",
];

/**
 * Resolve the full action matrix for an instance state. Pure: same input → same
 * output. Status drives the base availability; a locked instance then freezes
 * every action except `ALLOW_WHEN_LOCKED` with the `LOCK_REASON`.
 */
export function actionGate(input: ActionGateInput): ActionGateMatrix {
  const { status, locked } = input;

  return ALL_ACTIONS.reduce((acc, action) => {
    const base = statusGate(action, status);
    acc[action] =
      locked && !ALLOW_WHEN_LOCKED.has(action) ? disabled(LOCK_REASON) : base;
    return acc;
  }, {} as ActionGateMatrix);
}

/**
 * Graphical (noVNC) console availability — layered on top of the `console`
 * gate (text console: Running only) to ALSO allow the RESCUE sub-state,
 * mirroring skyline-console's `checkStatus(['active', 'rescue'], item)`.
 *
 * Kept OUTSIDE the `ActionName` matrix deliberately: RESCUE is not
 * distinguishable from VERIFY_RESIZE by `status` alone — both collapse to the
 * single `action-required` bucket (see the file-level NOTE above), so this
 * needs the `actionRequiredKind` disambiguator the pure per-status matrix
 * intentionally does not carry. Reuses `actionGate`'s `console` predicate (and
 * its lock freeze) rather than re-deriving the Running check.
 */
export function vncConsoleGate(input: {
  status: ServerStatusKey;
  locked: boolean;
  actionRequiredKind?: "resize" | "rescue";
}): ActionGate {
  const base = actionGate({ status: input.status, locked: input.locked }).console;
  if (base.enabled) return base;
  if (
    !input.locked &&
    input.status === "action-required" &&
    input.actionRequiredKind === "rescue"
  ) {
    return ENABLED;
  }
  return input.locked
    ? base
    : disabled("The graphical console is available only when the instance is Running or in rescue mode");
}
