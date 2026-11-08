/**
 * The React binding for the settling window (jsdom — the pure store logic is
 * covered in `k8s-reconcile.test.ts`, which runs in node).
 *
 * The window has to close ON ITS OWN. Nothing else is guaranteed to re-render
 * the detail page at the moment it lapses: React Query's structural sharing
 * suppresses a re-render when a poll returns identical data, so a hook that only
 * recomputed on render could keep a settled cluster marked "applying changes"
 * indefinitely.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";

import {
  RECONCILE_WINDOW_MS,
  markReconciling,
  clearReconciling,
  useIsReconciling,
  useAnyReconciling,
  useK8sReconcileStore,
} from "./k8s-reconcile";

const A = "cluster-a";
const B = "cluster-b";

beforeEach(() => {
  vi.useFakeTimers();
  useK8sReconcileStore.setState({ entries: {} });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useIsReconciling", () => {
  it("is false for a cluster with no open window", () => {
    const { result } = renderHook(() => useIsReconciling(A));
    expect(result.current).toBe(false);
  });

  it("turns true as soon as the cluster is marked", () => {
    const { result } = renderHook(() => useIsReconciling(A));
    act(() => {
      markReconciling(A);
    });
    expect(result.current).toBe(true);
  });

  it("turns itself false when the window lapses, with no other re-render", () => {
    act(() => {
      markReconciling(A);
    });
    const { result } = renderHook(() => useIsReconciling(A));
    expect(result.current).toBe(true);

    act(() => {
      vi.advanceTimersByTime(RECONCILE_WINDOW_MS + 1);
    });
    expect(result.current).toBe(false);
  });

  it("stays true while the window is still open", () => {
    act(() => {
      markReconciling(A);
    });
    const { result } = renderHook(() => useIsReconciling(A));
    act(() => {
      vi.advanceTimersByTime(RECONCILE_WINDOW_MS - 1_000);
    });
    expect(result.current).toBe(true);
  });

  it("reflects an early clear", () => {
    act(() => {
      markReconciling(A);
    });
    const { result } = renderHook(() => useIsReconciling(A));
    act(() => {
      clearReconciling(A);
    });
    expect(result.current).toBe(false);
  });
});

/**
 * The LIST needs the same bridge. Its transition poll only starts once a cluster
 * already reads `*_IN_PROGRESS`, but Magnum writes that status some seconds
 * after it accepts the request — without this bridge the list would show a
 * deleted cluster as "Ready" straight after the DELETE returned 204.
 */
describe("useAnyReconciling", () => {
  it("is false when no cluster has an open window", () => {
    const { result } = renderHook(() => useAnyReconciling());
    expect(result.current).toBe(false);
  });

  it("is true while any cluster is settling", () => {
    const { result } = renderHook(() => useAnyReconciling());
    act(() => {
      markReconciling(B);
    });
    expect(result.current).toBe(true);
  });

  it("stays true until the LAST window closes", () => {
    act(() => {
      markReconciling(A);
    });
    const { result } = renderHook(() => useAnyReconciling());
    act(() => {
      vi.advanceTimersByTime(60_000);
      markReconciling(B);
    });

    // A's window lapses here; B's is still open.
    act(() => {
      vi.advanceTimersByTime(RECONCILE_WINDOW_MS - 60_000 + 1);
    });
    expect(result.current).toBe(true);

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(result.current).toBe(false);
  });
});
