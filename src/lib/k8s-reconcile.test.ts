/**
 * @vitest-environment node
 */
import { describe, it, expect, beforeEach } from "vitest";

import {
  RECONCILE_WINDOW_MS,
  isActive,
  pruneExpired,
  useK8sReconcileStore,
  markReconciling,
  clearReconciling,
} from "./k8s-reconcile";

const A = "cluster-a";
const B = "cluster-b";
const T0 = 1_700_000_000_000;

beforeEach(() => {
  useK8sReconcileStore.setState({ entries: {} });
});

/* ------------------------------ pure helpers ------------------------------ */

describe("isActive", () => {
  it("is false for a cluster that was never marked", () => {
    expect(isActive({}, A, T0)).toBe(false);
  });

  it("is true before the entry expires", () => {
    expect(isActive({ [A]: T0 + 1000 }, A, T0)).toBe(true);
  });

  it("is false once the expiry is reached", () => {
    expect(isActive({ [A]: T0 }, A, T0)).toBe(false);
    expect(isActive({ [A]: T0 - 1 }, A, T0)).toBe(false);
  });

  it("does not leak between clusters", () => {
    expect(isActive({ [A]: T0 + 1000 }, B, T0)).toBe(false);
  });
});

describe("pruneExpired", () => {
  it("drops expired entries and keeps live ones", () => {
    expect(pruneExpired({ [A]: T0 + 1000, [B]: T0 - 1000 }, T0)).toEqual({ [A]: T0 + 1000 });
  });

  it("returns an empty map when everything has expired", () => {
    expect(pruneExpired({ [A]: T0 - 1 }, T0)).toEqual({});
  });
});

/* -------------------------------- the store ------------------------------- */

describe("markReconciling", () => {
  it("opens a window of RECONCILE_WINDOW_MS from now", () => {
    markReconciling(A, T0);
    expect(useK8sReconcileStore.getState().entries[A]).toBe(T0 + RECONCILE_WINDOW_MS);
  });

  it("makes the cluster active for the length of the window and no longer", () => {
    markReconciling(A, T0);
    const { entries } = useK8sReconcileStore.getState();
    expect(isActive(entries, A, T0 + RECONCILE_WINDOW_MS - 1)).toBe(true);
    expect(isActive(entries, A, T0 + RECONCILE_WINDOW_MS)).toBe(false);
  });

  // A second operation while one is already in flight must not settle early on
  // the FIRST operation's deadline.
  it("extends the window when the cluster is marked again", () => {
    markReconciling(A, T0);
    markReconciling(A, T0 + 60_000);
    expect(useK8sReconcileStore.getState().entries[A]).toBe(T0 + 60_000 + RECONCILE_WINDOW_MS);
  });

  it("tracks clusters independently", () => {
    markReconciling(A, T0);
    const { entries } = useK8sReconcileStore.getState();
    expect(isActive(entries, A, T0)).toBe(true);
    expect(isActive(entries, B, T0)).toBe(false);
  });

  // Without this the map grows for the whole session on a busy project.
  it("prunes entries that expired before this mark", () => {
    markReconciling(B, T0);
    markReconciling(A, T0 + RECONCILE_WINDOW_MS + 1);
    expect(useK8sReconcileStore.getState().entries).not.toHaveProperty(B);
  });
});

describe("clearReconciling", () => {
  it("ends the window early", () => {
    markReconciling(A, T0);
    clearReconciling(A);
    expect(isActive(useK8sReconcileStore.getState().entries, A, T0)).toBe(false);
  });

  it("leaves other clusters alone", () => {
    markReconciling(A, T0);
    markReconciling(B, T0);
    clearReconciling(A);
    expect(isActive(useK8sReconcileStore.getState().entries, B, T0)).toBe(true);
  });
});

describe("RECONCILE_WINDOW_MS", () => {
  // A node provision takes minutes, so the settle window is generous.
  it("outlasts a real node provision", () => {
    expect(RECONCILE_WINDOW_MS).toBeGreaterThanOrEqual(5 * 60_000);
  });
});
