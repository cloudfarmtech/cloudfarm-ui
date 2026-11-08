/**
 * use-k8s-detail-actions.test.tsx — every Magnum write on the cluster detail
 * page is accept-and-return, so each one must end at ACCEPTANCE with a
 * state-report title and must never read the cluster back to claim more.
 *
 * The title itself carries the honesty: a "Resized" toast for a resize Magnum had
 * only accepted would overclaim. See the hook's header for why Magnum cannot
 * confirm more than this.
 */

import * as React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/lib/openstack/magnum", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/magnum")>();
  return {
    ...actual,
    deleteCluster: vi.fn(() => Promise.resolve(undefined)),
    resizeCluster: vi.fn(() => Promise.resolve(undefined)),
    upgradeCluster: vi.fn(() => Promise.resolve(undefined)),
    createNodegroup: vi.fn(() => Promise.resolve({ uuid: "ng-9", name: "gpu-pool" })),
    resizeNodegroup: vi.fn(() => Promise.resolve(undefined)),
    deleteNodegroup: vi.fn(() => Promise.resolve(undefined)),
    getNodegroups: vi.fn(() => Promise.resolve([])),
  };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

import * as magnum from "@/lib/openstack/magnum";
import { useOperationsStore } from "@/lib/notifications";
import { isActive, useK8sReconcileStore } from "@/lib/k8s-reconcile";
import { useK8sDetailActions } from "./use-k8s-detail-actions";
import type { K8sDetailView } from "@/app/[type]/[id]/_components/k8s-detail-view";

const view = { id: "c-1", name: "prod" } as K8sDetailView;
const ngRef = { uuid: "ng-1", name: "gpu-pool" };
type Actions = ReturnType<typeof useK8sDetailActions>;

function wrapper({ children }: { children: React.ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return React.createElement(QueryClientProvider, { client }, children);
}

/** The most recent operation in the store. */
function liveOp() {
  const ops = useOperationsStore.getState().operations;
  return ops[ops.length - 1];
}

async function run(fire: (a: ReturnType<typeof useK8sDetailActions>) => void) {
  const { result } = renderHook(() => useK8sDetailActions(view), { wrapper });
  await act(async () => {
    fire(result.current);
  });
  await waitFor(() => expect(liveOp()?.status).not.toBe("pending"));
  return liveOp();
}

beforeEach(() => {
  vi.clearAllMocks();
  useOperationsStore.getState().clear();
  useK8sReconcileStore.setState({ entries: {} });
});

describe("k8s detail actions — every write ends at acceptance", () => {
  it.each([
    [
      "resize control plane",
      (a: ReturnType<typeof useK8sDetailActions>) => a.resizeControlPlane(3),
      "Control plane on Kubernetes Cluster “prod” is being resized",
    ],
    [
      "upgrade",
      (a: ReturnType<typeof useK8sDetailActions>) => a.upgrade("t-2"),
      "Kubernetes Cluster “prod” is being upgraded",
    ],
    [
      "add node group",
      (a: ReturnType<typeof useK8sDetailActions>) =>
        a.addNodegroup({ name: "gpu-pool", nodeCount: 2, autoscale: false }),
      "Node Group “gpu-pool” is being added",
    ],
    [
      "resize node group",
      (a: ReturnType<typeof useK8sDetailActions>) => a.resizeNodegroup(ngRef, 4),
      "Node Group “gpu-pool” is being resized",
    ],
    [
      "delete node group",
      (a: ReturnType<typeof useK8sDetailActions>) => a.deleteNodegroup(ngRef),
      "Node Group “gpu-pool” is being deleted",
    ],
    [
      "delete cluster",
      (a: ReturnType<typeof useK8sDetailActions>) => void a.deleteCluster(),
      "Kubernetes Cluster “prod” is being deleted",
    ],
  ])("%s reports acceptance, not completion", async (_label, fire, title) => {
    const op = await run(fire);
    expect(op.status).toBe("accepted");
    expect(op.title).toBe(title);
  });

  it("never reads the node groups back — nothing polls for a claim it can't make", async () => {
    await run((a) => a.resizeNodegroup(ngRef, 4));
    await run((a) => a.addNodegroup({ name: "gpu-pool", nodeCount: 2, autoscale: false }));
    expect(magnum.getNodegroups).not.toHaveBeenCalled();
  });

  it("a rejected request still fails, with the Magnum fault surfaced verbatim", async () => {
    vi.mocked(magnum.resizeNodegroup).mockRejectedValueOnce(
      new Error("Resize to 0 nodes is not supported."),
    );
    const op = await run((a) => a.resizeNodegroup(ngRef, 0));

    expect(op.status).toBe("error");
    expect(op.title).toBe("Failed to resize Node Group gpu-pool");
    expect(op.error).toContain("Resize to 0 nodes is not supported.");
  });
});

/* -------------------------------------------------------------------------- */
/* The settling window                                                        */
/*                                                                            */
/* Magnum never reports `UPDATE_IN_PROGRESS` for a resize or a node-group      */
/* create — the cluster goes straight to `UPDATE_COMPLETE` while the driver is */
/* still working. The page's poll and its action gating are therefore driven   */
/* off a client-side window opened here.                                       */
/* -------------------------------------------------------------------------- */

describe("k8s detail actions — settling window", () => {
  const isOpen = () => isActive(useK8sReconcileStore.getState().entries, view.id, Date.now());

  it.each([
    ["resize control plane", (a: Actions) => a.resizeControlPlane(3)],
    ["upgrade", (a: Actions) => a.upgrade("t-2")],
    ["add node group", (a: Actions) => a.addNodegroup({ name: "gpu-pool", nodeCount: 2, autoscale: false })],
    ["resize node group", (a: Actions) => a.resizeNodegroup(ngRef, 4)],
    ["delete node group", (a: Actions) => a.deleteNodegroup(ngRef)],
  ])("%s opens the window for the cluster", async (_label, fire) => {
    expect(isOpen()).toBe(false);
    await run(fire);
    expect(isOpen()).toBe(true);
  });

  // A refused request changed nothing, so there is nothing to wait for — and
  // leaving the window open would gate every action for five minutes after a
  // typo.
  it("does not open the window when the write is refused", async () => {
    vi.mocked(magnum.resizeNodegroup).mockRejectedValueOnce(new Error("nope"));
    const op = await run((a) => a.resizeNodegroup(ngRef, 4));
    expect(op.status).toBe("error");
    expect(isOpen()).toBe(false);
  });

  // Downloading a kubeconfig signs a certificate; it changes no cluster state.
  it("does not open the window for a kubeconfig download", async () => {
    const { result } = renderHook(() => useK8sDetailActions(view), { wrapper });
    await act(async () => {
      result.current.downloadKubeconfig();
    });
    await waitFor(() => expect(liveOp()?.status).not.toBe("pending"));
    expect(isOpen()).toBe(false);
  });
});
