"use client";

/**
 * operations-store.ts — the global in-flight operation registry (Zustand).
 *
 * This is the SINGLE SOURCE OF TRUTH for the operation-notification system. It
 * holds only operations that are currently in flight or have just settled and
 * not yet been dismissed — there is no history, no notification center, no
 * unread badge. A completed operation leaves the store the moment its toast
 * dismisses (`remove`).
 *
 * The store is a pure data layer with no DOM dependency, so the lifecycle is
 * unit-testable in isolation. The `<OperationToaster/>` subscriber derives the
 * sonner view from this store; consumers never touch sonner directly.
 *
 * Lifecycle: pending → processing → success | accepted | error.
 */

import { create } from "zustand";

/**
 * `success` and `accepted` are BOTH terminal, and differ in what they claim:
 *
 *  - `success`  — the work is done and we confirmed it (a synchronous response
 *    that carries the changed resource, or a poll that saw it settle).
 *  - `accepted` — the backend took the request and nothing more is known. Every
 *    202-and-transition operation ends here; its title is a state report
 *    ("… is being created") and the resource table's status column carries the
 *    progress from there.
 *
 * Both leave the store when their toast dismisses; neither counts as in flight.
 */
export type OperationStatus =
  | "pending"
  | "processing"
  | "success"
  | "accepted"
  /**
   * Terminal and mostly-good: the run partly succeeded AND the toast is the only
   * surviving record of what failed. A partial whose failures stay visible on
   * the page is a `success`, not this.
   */
  | "warning"
  | "error";

export interface Operation {
  id: string;
  status: OperationStatus;
  /** Short headline, e.g. "Creating volume", "Deleting instance". */
  title: string;
  /** Optional supporting line, e.g. "web-prod-01 is provisioning…". */
  description?: string;
  /** What the operation acts on — for grouping / future filtering. */
  resource?: { type: string; name?: string; id?: string };
  /** Populated on status === "error" (the surfaced fault message). */
  error?: string;
  /**
   * HTTP status / fault code behind an error, shown as a muted "(HTTP 409)"
   * suffix on the error toast. Set by `trackOperation` from the parsed
   * OpenStack fault; absent for a generic (bodyless) failure.
   */
  errorCode?: number;
  /**
   * Completion percentage, 0–100, for an operation that genuinely knows it.
   *
   * Set it and the in-flight toast draws the shared DETERMINATE rail under the
   * card, beside the spinner. Leave it undefined and the toast shows the
   * spinner alone, which is every operation except upload: an OpenStack action
   * reports status transitions, not fractions, and inventing a percentage for
   * one would be a progress bar that lies.
   */
  progress?: number;
  /** Optional Retry action shown on an error toast. */
  action?: { label: string; onClick: () => void };
  /** Date.now() at creation — app code, fine to use here. */
  createdAt: number;
}

/** Input to `start` — id/status/createdAt are assigned by the store. */
export type StartInput = Omit<Operation, "id" | "status" | "createdAt"> & {
  id?: string;
};

export interface OperationsState {
  operations: Operation[];
  /** Register a new pending operation. Returns its id. */
  start(input: StartInput): string;
  /** pending → processing (request accepted, now polling for readiness). */
  setProcessing(id: string, patch?: Partial<Operation>): void;
  /**
   * Report completion percentage (0–100) on an IN-FLIGHT operation, adding the
   * determinate rail to its toast. Ignored once the operation is terminal.
   */
  setProgress(id: string, progress: number, patch?: Partial<Operation>): void;
  /** → success (terminal) — the change is confirmed. */
  succeed(id: string, patch?: Partial<Operation>): void;
  /** → warning (terminal) — a partial whose only surviving record is this toast. */
  warn(id: string, patch?: Partial<Operation>): void;
  /** → accepted (terminal) — the request was taken; the outcome is not known. */
  accept(id: string, patch?: Partial<Operation>): void;
  /** → error (terminal) with the surfaced message. */
  fail(id: string, message: string, patch?: Partial<Operation>): void;
  /** Drop one operation (called when its toast dismisses). */
  remove(id: string): void;
  /** Drop everything (e.g. on logout). */
  clear(): void;
}

let counter = 0;
function nextId(): string {
  counter += 1;
  return `op-${counter}`;
}

/** Immutably replace the matching op via `patch`; no-op if id is unknown. */
function patchOp(
  operations: Operation[],
  id: string,
  patch: (op: Operation) => Operation,
): Operation[] {
  let changed = false;
  const next = operations.map((op) => {
    if (op.id !== id) return op;
    changed = true;
    return patch(op);
  });
  return changed ? next : operations;
}

export const useOperationsStore = create<OperationsState>((set) => ({
  operations: [],

  start: (input) => {
    const id = input.id ?? nextId();
    const op: Operation = {
      ...input,
      id,
      status: "pending",
      createdAt: Date.now(),
    };
    set((s) => ({ operations: [...s.operations, op] }));
    return id;
  },

  setProcessing: (id, patch) =>
    set((s) => ({
      operations: patchOp(s.operations, id, (op) => ({
        ...op,
        ...patch,
        status: "processing",
      })),
    })),

  setProgress: (id, progress, patch) =>
    set((s) => ({
      operations: patchOp(s.operations, id, (op) =>
        // Progress only means anything while the operation is in flight. A
        // terminal op ignores it, so a late chunk callback landing after the
        // upload already failed cannot resurrect a rail on an error toast.
        op.status === "pending" || op.status === "processing"
          ? { ...op, ...patch, progress }
          : op,
      ),
    })),

  succeed: (id, patch) =>
    set((s) => ({
      operations: patchOp(s.operations, id, (op) => ({
        ...op,
        ...patch,
        status: "success",
      })),
    })),

  warn: (id, patch) =>
    set((s) => ({
      operations: patchOp(s.operations, id, (op) => ({
        ...op,
        ...patch,
        status: "warning",
      })),
    })),

  accept: (id, patch) =>
    set((s) => ({
      operations: patchOp(s.operations, id, (op) => ({
        ...op,
        ...patch,
        status: "accepted",
      })),
    })),

  fail: (id, message, patch) =>
    set((s) => ({
      operations: patchOp(s.operations, id, (op) => ({
        ...op,
        ...patch,
        status: "error",
        error: message,
      })),
    })),

  remove: (id) =>
    set((s) => {
      const next = s.operations.filter((op) => op.id !== id);
      return next.length === s.operations.length ? s : { operations: next };
    }),

  clear: () => set({ operations: [] }),
}));

/** Count of operations still in flight (pending + processing only). */
export function inFlightCount(operations: Operation[]): number {
  return operations.reduce(
    (n, op) =>
      op.status === "pending" || op.status === "processing" ? n + 1 : n,
    0,
  );
}

/** Subscribe to the live operation list. */
export const useOperations = (): Operation[] =>
  useOperationsStore((s) => s.operations);

/** Subscribe to the live in-flight count (pending + processing). */
export const useInFlightCount = (): number =>
  useOperationsStore((s) => inFlightCount(s.operations));
