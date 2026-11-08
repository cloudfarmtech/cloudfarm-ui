"use client";

/**
 * use-transfers.ts — the React reader over `@/lib/transfers-store`.
 *
 * The store itself is plain module state and lives in `src/lib`, because
 * `resetClientCache()` has to clear it at sign-out and no `src/lib` module
 * should have to import from `@/hooks` to do that. This file holds only what is
 * React-shaped: the `useSyncExternalStore` subscription and the derived summary
 * the tray and the Transfers dialog render from.
 *
 * Components that MUTATE transfers import `transfersStore` from
 * `@/lib/transfers-store` directly; there is no re-export here, so the store's
 * home stays obvious at every call site.
 */

import * as React from "react";

import { subscribeTransfers, transfersSnapshot, type Transfer } from "@/lib/transfers-store";

export interface TransfersSummary {
  transfers: Transfer[];
  inFlight: Transfer[];
  failed: Transfer[];
  settled: Transfer[];
  /** Aggregate percentage across everything still moving. */
  percent: number;
  loaded: number;
  total: number;
  /** `null` when nothing has been started at all. */
  state: "uploading" | "partial" | "done" | "failed" | "cancelled" | null;
}

export function useTransfers(): TransfersSummary {
  const all = React.useSyncExternalStore(
    subscribeTransfers,
    transfersSnapshot,
    transfersSnapshot,
  );

  return React.useMemo(() => {
    const inFlight = all.filter((t) => t.status === "uploading" || t.status === "queued");
    const failed = all.filter((t) => t.status === "failed");
    const settled = all.filter((t) => t.status !== "uploading" && t.status !== "queued");

    const total = all.reduce((sum, t) => sum + t.bytes, 0);
    const loaded = all.reduce((sum, t) => sum + t.loaded, 0);

    let state: TransfersSummary["state"] = null;
    if (all.length > 0) {
      if (inFlight.length > 0) state = "uploading";
      else if (failed.length > 0) {
        // "partial" only when something also LANDED. A drop where everything
        // failed is a failure, not a partial success.
        state = all.some((t) => t.status === "done") ? "partial" : "failed";
      } else if (all.every((t) => t.status === "cancelled")) state = "cancelled";
      else state = "done";
    }

    return {
      transfers: all,
      inFlight,
      failed,
      settled,
      percent: total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0,
      loaded,
      total,
      state,
    };
  }, [all]);
}
