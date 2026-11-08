"use client";

/**
 * transfers-store.ts — the store behind the app-root transfer tray and the
 * Transfers dialog. Plain module state, no React.
 *
 * **Module-level on purpose.** This is the one thing in the upload flow that
 * has to OUTLIVE A ROUTE CHANGE: an operator who starts an 8 GB upload and then
 * clicks into another bucket must still see it. React state in the browser
 * screen cannot do that, and a modal certainly cannot — it is dismissed the
 * moment they navigate. So the state lives here and the tray reads it wherever
 * it is mounted.
 *
 * A cancelled transfer is KEPT, listed with the bytes it got through, and
 * offers to run again — the same treatment a failed one gets. That is what lets
 * "Cancel all" work without a confirm: an action recoverable from the surface
 * that performed it does not need a question first.
 *
 * WHY IN `src/lib` AND NOT BESIDE ITS HOOK. `resetClientCache()` (`session-lifecycle.ts`) has to
 * clear this at sign-out, and files under `src/hooks` import from `@/lib` while none imports the
 * other way. A store with no dependency beyond its own module state does not need to sit in
 * `src/hooks` just because its only reader is a hook, and keeping it here means no `src/lib` file
 * has to import from `@/hooks`. `use-transfers.ts` is the React reader over `subscribeTransfers` /
 * `transfersSnapshot` below.
 */

export type TransferStatus = "queued" | "uploading" | "done" | "failed" | "cancelled";

export interface Transfer {
  id: string;
  /** The file's own name, as the operator picked it. */
  name: string;
  /** Where it is going — `bucket/prefix`. */
  destination: string;
  bytes: number;
  loaded: number;
  status: TransferStatus;
  /** The store's own words, when it failed. */
  error?: string;
}

type Listener = () => void;

const listeners = new Set<Listener>();
let transfers: Transfer[] = [];

/** Cancel handles, kept out of the snapshot so a re-render never compares them. */
const controllers = new Map<string, AbortController>();
/** What each transfer needs to run again — never serialised into the snapshot. */
const retryables = new Map<string, () => void>();

function emit() {
  for (const listener of listeners) listener();
}

/** Abort every live upload and forget its handle. Shared by the two callers. */
function abortAll() {
  for (const [id, controller] of controllers) {
    controller.abort();
    controllers.delete(id);
  }
}

/**
 * Subscribe to changes. The `useSyncExternalStore` half of the contract, paired
 * with `transfersSnapshot`; nothing about it is React-specific.
 */
export function subscribeTransfers(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * The current rows, by reference.
 *
 * Stable between mutations on purpose: every mutating method below replaces the
 * array rather than mutating it, so a referential comparison is a correct
 * change check.
 */
export function transfersSnapshot(): Transfer[] {
  return transfers;
}

export const transfersStore = {
  add(transfer: Omit<Transfer, "loaded" | "status"> & Partial<Pick<Transfer, "status">>) {
    transfers = [
      ...transfers,
      { loaded: 0, status: transfer.status ?? "queued", ...transfer } as Transfer,
    ];
    emit();
  },

  patch(id: string, patch: Partial<Transfer>) {
    transfers = transfers.map((t) => (t.id === id ? { ...t, ...patch } : t));
    emit();
  },

  registerController(id: string, controller: AbortController) {
    controllers.set(id, controller);
  },

  registerRetry(id: string, run: () => void) {
    retryables.set(id, run);
  },

  cancel(id: string) {
    controllers.get(id)?.abort();
    controllers.delete(id);
  },

  cancelAll() {
    abortAll();
  },

  /**
   * Cancel everything and drop every row — the sign-out clear.
   *
   * Deliberately harsher than `clearFinished()`, which spares an in-flight
   * transfer so nothing that is still happening gets hidden. At sign-out both
   * halves are the point: the rows carry the outgoing operator's file names,
   * `bucket/prefix` destinations and error text, and this store outlives the
   * soft navigation to /login where `TransferTrayHost` is mounted too — while
   * an upload left running would keep writing under credentials that operator
   * already sent. Called from `resetClientCache()` (`@/lib/session-lifecycle`).
   *
   * An abort makes `use-s3-uploads.ts`'s `putObject` reject, and its catch
   * `patch()`es the row — which is a no-op here, because `patch` maps over the
   * now-empty list rather than re-adding anything.
   */
  clearAll() {
    abortAll();
    transfers = [];
    retryables.clear();
    emit();
  },

  retry(id: string) {
    retryables.get(id)?.();
  },

  /**
   * Drop everything that has settled.
   *
   * Only the settled ones: an in-flight transfer cannot be cleared, because
   * clearing it would hide something that is still happening.
   */
  clearFinished() {
    transfers = transfers.filter((t) => t.status === "queued" || t.status === "uploading");
    emit();
  },

  /** Test seam. */
  __reset() {
    transfers = [];
    controllers.clear();
    retryables.clear();
    emit();
  },
};
