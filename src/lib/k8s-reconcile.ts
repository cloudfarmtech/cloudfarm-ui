"use client";

/**
 * k8s-reconcile.ts — the client-side "this cluster is still settling" window.
 *
 * WHY THIS EXISTS. Every other resource in the product knows when it is busy
 * because the backend says so: Octavia reports `PENDING_UPDATE`, Nova reports a
 * `task_state`, Neutron reports `BUILD`. Magnum under the capi-helm driver does
 * not. For `resize` and `nodegroup create` the cluster goes straight from
 * `*_COMPLETE` to `UPDATE_COMPLETE` — it never passes through
 * `UPDATE_IN_PROGRESS` — while `node_count` is Magnum's DESIRED state, written
 * before the driver has done anything. Only `nodegroup delete` sets a real
 * in-progress status.
 *
 * The consequence: after a resize the detail page would sit unchanged until a
 * manual reload, because its poll is gated on `_IN_PROGRESS` and the single
 * post-mutation invalidation races the conductor's write and loses. Meanwhile
 * every action would stay enabled, so a second resize could be fired on top of
 * an in-flight one.
 *
 * WHAT THIS IS. A per-cluster expiry timestamp, opened when we submit a
 * mutation and closed when it lapses. It is a CLIENT-SIDE ASSERTION, not a
 * backend fact: it says "we asked for a change recently, so keep reading and
 * do not pretend this cluster is idle." It cannot know when reconciliation has
 * genuinely finished — nothing Magnum exposes can — so it is deliberately a
 * plain timer rather than anything that claims completion.
 *
 * It is mirrored into `sessionStorage` so the window survives a reload: the
 * operator reloading mid-resize is exactly the case that needs it.
 *
 * If Magnum ever reports reconciliation honestly, this module is what should be
 * deleted, not extended.
 */

import { useEffect, useMemo, useState } from "react";
import { create } from "zustand";

/** How long after a mutation the cluster keeps being treated as settling. A
 *  node provision takes minutes, so the window is generous. */
export const RECONCILE_WINDOW_MS = 5 * 60_000;

const STORAGE_KEY = "cf.k8s.reconciling"; // gitleaks:allow — localStorage key name, not a secret value

/** clusterId → epoch ms at which the window lapses. */
export type ReconcileEntries = Record<string, number>;

/** Live iff the deadline is still in the future. */
export function isActive(entries: ReconcileEntries, clusterId: string, now: number): boolean {
  const expiresAt = entries[clusterId];
  return expiresAt != null && expiresAt > now;
}

/** Drop lapsed deadlines so the map cannot grow for a whole session. */
export function pruneExpired(entries: ReconcileEntries, now: number): ReconcileEntries {
  const kept: ReconcileEntries = {};
  for (const [id, expiresAt] of Object.entries(entries)) {
    if (expiresAt > now) kept[id] = expiresAt;
  }
  return kept;
}

/* ------------------------------- persistence ------------------------------ */

// sessionStorage throws in a private window / when site data is blocked, and is
// absent during SSR — every access is guarded and a failure simply means the
// window does not survive a reload.
function readStored(): ReconcileEntries {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (parsed == null || typeof parsed !== "object") return {};
    const entries: ReconcileEntries = {};
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "number" && Number.isFinite(value)) entries[id] = value;
    }
    return pruneExpired(entries, Date.now());
  } catch {
    return {};
  }
}

function writeStored(entries: ReconcileEntries): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Storage unavailable — the window still works for this page's lifetime.
  }
}

/* --------------------------------- store ---------------------------------- */

interface ReconcileState {
  entries: ReconcileEntries;
}

export const useK8sReconcileStore = create<ReconcileState>(() => ({
  entries: readStored(),
}));

function commit(entries: ReconcileEntries): void {
  useK8sReconcileStore.setState({ entries });
  writeStored(entries);
}

/** Open (or extend) the settling window for one cluster. Called on every
 *  accepted cluster mutation. `now` is injectable for tests. */
export function markReconciling(clusterId: string, now: number = Date.now()): void {
  const entries = pruneExpired(useK8sReconcileStore.getState().entries, now);
  commit({ ...entries, [clusterId]: now + RECONCILE_WINDOW_MS });
}

/** Close the window early — used when the cluster reaches a real terminal
 *  state, so the page stops asserting a change that has demonstrably landed. */
export function clearReconciling(clusterId: string): void {
  const { [clusterId]: _dropped, ...rest } = useK8sReconcileStore.getState().entries;
  void _dropped;
  commit(rest);
}

/**
 * Close every settling window at once — for a sign-out or an identity change.
 *
 * Goes through `commit` so the `sessionStorage` mirror is emptied as well.
 * `clearSession()` in auth.ts cannot do this: it removes `STORAGE_KEY`, and that
 * is auth's OWN constant (`"cloudfarm.session"`), not this module's
 * (`"cf.k8s.reconciling"`). Two same-named constants, two different keys — so
 * `clearSession()` alone would leave these entries on disk after a sign-out.
 */
export function clearAllReconciling(): void {
  commit({});
}

/* ------------------------------- React binding ---------------------------- */

/**
 * Whether this cluster is inside its settling window.
 *
 * The window must close ON ITS OWN. React Query's structural sharing suppresses
 * a re-render when a poll returns identical data, so a hook that recomputed only
 * on render could leave a settled cluster marked "applying changes" forever.
 * The timer below fires once, exactly at the deadline.
 */
export function useIsReconciling(clusterId: string): boolean {
  const expiresAt = useK8sReconcileStore((s) => s.entries[clusterId]);
  return useDeadline(expiresAt);
}

/**
 * Whether ANY cluster is settling — the list's equivalent.
 *
 * The list's own transition poll only starts once a cluster already reads
 * `*_IN_PROGRESS`, but Magnum writes that status seconds AFTER it accepts the
 * request. Without this, the list would show a cluster as "Ready" immediately
 * after its DELETE returned 204. Tracks the LAST window to close.
 */
export function useAnyReconciling(): boolean {
  const entries = useK8sReconcileStore((s) => s.entries);
  const last = useMemo(() => {
    const deadlines = Object.values(entries);
    return deadlines.length ? Math.max(...deadlines) : undefined;
  }, [entries]);
  return useDeadline(last);
}

/** True until `expiresAt`, re-rendering once when it passes. */
function useDeadline(expiresAt: number | undefined): boolean {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (expiresAt == null) return;
    const remaining = expiresAt - Date.now();
    if (remaining <= 0) {
      setNow(Date.now());
      return;
    }
    const id = window.setTimeout(() => setNow(Date.now()), remaining);
    return () => window.clearTimeout(id);
  }, [expiresAt]);

  return expiresAt != null && expiresAt > now;
}
