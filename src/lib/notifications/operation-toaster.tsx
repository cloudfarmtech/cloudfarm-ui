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
 *   new / pending / processing → toast.loading  (never auto-dismisses)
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
 * Terminal cleanup closes the loop: a success/error toast's onAutoClose/onDismiss
 * calls `operations.remove(id)`, which drops the op and triggers the dismiss
 * reconcile above (idempotent).
 */

import * as React from "react";

import { toast } from "@/components/ui/sonner";
import {
  useOperations,
  useOperationsStore,
  type Operation,
} from "./operations-store";

const SUCCESS_DURATION_MS = 4_500;

/**
 * Content signature for an operation's toast view. The subscriber re-emits only
 * when this changes — so a status transition (pending → success) re-emits, AND
 * an already-terminal op that GAINS a late action/description (e.g. a create
 * flow attaches its deep-link once the new id is known) also re-emits, while an
 * op whose visible content is unchanged is skipped (no duplicate toast). Keyed
 * on the fields `pushToast` actually renders.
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

/** Error description = the fault message + a muted "(HTTP N)" code suffix. */
function errorDescription(op: Operation): string | undefined {
  if (!op.error) return undefined;
  return op.errorCode != null ? `${op.error} (HTTP ${op.errorCode})` : op.error;
}

function pushToast(op: Operation, remove: (id: string) => void): void {
  const description = op.status === "error" ? errorDescription(op) : op.description;

  switch (op.status) {
    case "pending":
    case "processing":
      // Loading toasts never auto-dismiss while the operation is in flight.
      toast.loading(op.title, {
        id: op.id,
        description: op.description,
        duration: Infinity,
        ...progressAttrs(op),
      });
      return;

    case "success":
    case "accepted":
      toast.success(op.title, {
        id: op.id,
        description,
        duration: SUCCESS_DURATION_MS,
        // A success toast may carry a follow-up deep-link (e.g. a create flow's
        // "Review rules"); forward it the same way the error branch forwards Retry.
        action: op.action
          ? { label: op.action.label, onClick: op.action.onClick }
          : undefined,
        onAutoClose: () => remove(op.id),
        onDismiss: () => remove(op.id),
      });
      return;

    case "warning":
      // A partial persists when the toast is the only route to its
      // per-item report. Auto-dismissing here loses the report's only entry
      // point along with the name of the file that never arrived.
      toast.warning(op.title, {
        id: op.id,
        description,
        duration: Infinity,
        action: op.action
          ? { label: op.action.label, onClick: op.action.onClick }
          : undefined,
        onDismiss: () => remove(op.id),
        onAutoClose: () => remove(op.id),
      });
      return;

    case "error":
      toast.error(op.title, {
        id: op.id,
        description,
        duration: Infinity, // persists until dismissed
        action: op.action
          ? { label: op.action.label, onClick: op.action.onClick }
          : undefined,
        onDismiss: () => remove(op.id),
        onAutoClose: () => remove(op.id),
      });
      return;

    default: {
      // Exhaustiveness guard: a status added to `OperationStatus` without a
      // branch here must fail to TYPECHECK, not silently push no toast. Without
      // this, `OperationToaster` still writes the signature into `seen` (below)
      // before calling `pushToast`, so the unhandled status would never retry.
      const _exhaustive: never = op.status;
      return _exhaustive;
    }
  }
}

/** Subscriber component — renders nothing; drives sonner from the store. */
export function OperationToaster(): null {
  const operations = useOperations();
  // operationId → last toast signature rendered, so we re-emit on any real
  // change to the rendered content (status transition OR a late action /
  // description upgrade) and skip ops whose visible content is unchanged.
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
    for (const id of [...seen.current.keys()]) {
      if (!live.has(id)) {
        seen.current.delete(id);
        toast.dismiss(id);
      }
    }
  }, [operations]);

  return null;
}
