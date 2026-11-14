"use client";

/**
 * operation-toaster.tsx — the ONE subscriber that derives the sonner view from
 * the operations store (the store is the single source of truth, sonner is a
 * derived view). Mount exactly once in `Providers`, alongside the branded
 * `<Toaster/>`.
 *
 * Reconciliation is store → sonner, one-directional. Each operation maps 1:1 to
 * a sonner toast that REUSES the operation id as the sonner id, so a status
 * change updates the toast in place (loading → success/error) instead of
 * stacking a new one:
 *
 *   pending / processing       → toast.loading  (never auto-dismisses)
 *   success | accepted         → toast.success  (auto-dismisses ~4.5s)
 *   warning                    → toast.warning  (persists; carries View details)
 *   error                      → toast.error    (persists; optional Retry)
 *   removed from store         → toast.dismiss
 *
 * `accepted` deliberately shares `success`'s affordance and timer. The two differ
 * in what the TITLE claims ("Created X" vs "X is being created"), not in how the
 * toast looks, so routing every accepted operation here keeps one look across
 * the whole state-report family.
 *
 * Terminal cleanup closes the loop: a terminal toast's onAutoClose/onDismiss,
 * and a click on its action, call `operations.remove(id)`, which drops the op
 * and triggers the dismiss reconcile above (idempotent).
 */

import * as React from "react";

import { toast } from "@/components/ui/sonner";
import { formatFault } from "@/lib/openstack/errors";
import {
  isInFlightStatus,
  useOperations,
  useOperationsStore,
  type Operation,
  type OperationStatus,
} from "./operations-store";

const SUCCESS_DURATION_MS = 4_500;

/**
 * Content signature for an operation's toast view. The subscriber re-emits only
 * when this changes — so a status transition (pending → success) or an
 * in-flight content change (a new description, a progress tick) re-emits, while
 * an op whose visible content is unchanged is skipped (no duplicate toast).
 * Keyed on the fields `pushToast` actually renders.
 */
function toastSignature(op: Operation): string {
  return [
    op.status,
    op.title,
    op.description ?? "",
    op.error ?? "",
    op.errorCode ?? "",
    op.action?.label ?? "",
    // Progress is part of the rendered content: an upload ticking 12 → 40 → 88
    // must re-emit, or the rail freezes at whatever it first showed.
    op.progress ?? "",
  ].join(" ");
}

/**
 * The determinate-rail attributes for an in-flight toast, or undefined.
 *
 * `cf-toast--progress` + `--cf-progress` are the SHARED contract from
 * the design system's sonner-theme: the same 3px info-blue rail wherever a real
 * percentage is shown. An in-flight toast without a percentage shows the
 * spinner alone — there is no indeterminate rail.
 */
function progressAttrs(op: Operation) {
  if (op.progress == null) return undefined;
  // Clamp: a percentage outside 0–100 would render a rail wider than its track.
  const pct = Math.max(0, Math.min(100, Math.round(op.progress)));
  return {
    className: "cf-toast--progress",
    style: { "--cf-progress": String(pct) } as React.CSSProperties,
  };
}

/** Error description = the fault message + an "(HTTP N)" code suffix. */
function errorDescription(op: Operation): string | undefined {
  return op.error ? formatFault({ message: op.error, code: op.errorCode }) : undefined;
}

type TerminalStatus = Exclude<OperationStatus, "pending" | "processing">;

/**
 * Sonner method and timer per terminal status. Typed over every terminal
 * status, so a status added to `OperationStatus` fails to TYPECHECK here
 * instead of silently pushing no toast (the subscriber writes the signature
 * into `seen` before calling `pushToast`, so an unhandled status never retries).
 */
const TERMINAL_TOAST: Record<
  TerminalStatus,
  { kind: "success" | "warning" | "error"; duration: number }
> = {
  success: { kind: "success", duration: SUCCESS_DURATION_MS },
  accepted: { kind: "success", duration: SUCCESS_DURATION_MS },
  // A partial persists when the toast is the only route to its per-item
  // report. Auto-dismissing here loses the report's only entry point along
  // with the name of the file that never arrived.
  warning: { kind: "warning", duration: Infinity },
  error: { kind: "error", duration: Infinity },
};

function pushToast(op: Operation, remove: (id: string) => void): void {
  if (isInFlightStatus(op.status)) {
    // Loading toasts never auto-dismiss while the operation is in flight.
    toast.loading(op.title, {
      id: op.id,
      description: op.description,
      duration: Infinity,
      ...progressAttrs(op),
    });
    return;
  }

  const { kind, duration } = TERMINAL_TOAST[op.status];
  // Capture only the id: sonner keeps dismissed toasts in its history, and a
  // closure over `op` would keep the whole operation alive with them.
  const { id, action } = op;
  const drop = () => remove(id);
  toast[kind](op.title, {
    id,
    description: op.status === "error" ? errorDescription(op) : op.description,
    duration,
    // A success toast may carry a follow-up deep-link (e.g. a create flow's
    // "Review rules"), a warning its "View details", an error its Retry.
    // Sonner closes the toast after an action click without calling
    // `onDismiss`, so the action drops the op itself.
    action: action && {
      label: action.label,
      onClick: () => {
        action.onClick();
        drop();
      },
    },
    onAutoClose: drop,
    onDismiss: drop,
  });
}

/** Subscriber component — renders nothing; drives sonner from the store. */
export function OperationToaster(): null {
  const operations = useOperations();
  // operationId → last toast signature rendered, so we re-emit on any real
  // change to the rendered content and skip ops whose visible content is
  // unchanged.
  const seen = React.useRef<Map<string, string>>(new Map());

  React.useEffect(() => {
    const remove = useOperationsStore.getState().remove;

    // Emit a toast for every new operation, status transition, or content change.
    for (const op of operations) {
      const sig = toastSignature(op);
      if (seen.current.get(op.id) === sig) continue;
      seen.current.set(op.id, sig);
      pushToast(op, remove);
    }

    // Dismiss toasts whose operation has left the store.
    const live = new Set(operations.map((op) => op.id));
    for (const id of seen.current.keys()) {
      if (!live.has(id)) {
        seen.current.delete(id);
        toast.dismiss(id);
      }
    }
  }, [operations]);

  return null;
}
