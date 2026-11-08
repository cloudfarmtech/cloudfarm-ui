/**
 * @vitest-environment node
 */
import { describe, it, expect, vi } from "vitest";

import type { TrackStore } from "@/lib/notifications";
import { startClusterCreate } from "./use-create-k8s";
import type { K8sCreateInput } from "@/app/[type]/new/_lib/k8s-create-body";

vi.mock("@/lib/openstack/magnum", () => ({
  createCluster: vi.fn(async () => ({ uuid: "cluster-1" })),
}));
vi.mock("@/lib/query-client", () => ({
  getQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

function makeStore() {
  const store: TrackStore & {
    started: string[];
    accepted: { title?: string }[];
    succeeded: { title?: string }[];
  } = {
    started: [],
    accepted: [],
    succeeded: [],
    start: vi.fn((input) => (store.started.push(input.title), "op-1")),
    setProcessing: vi.fn(),
    setProgress: () => {},
    succeed: vi.fn((_id, patch) => void store.succeeded.push({ title: patch?.title })),
    accept: vi.fn((_id, patch) => void store.accepted.push({ title: patch?.title })),
    warn: vi.fn(),
    fail: vi.fn(),
  };
  return store;
}

const input = {
  name: "prod ",
  template: { uuid: "t-1", labels: {} },
  cidrs: [],
} as unknown as K8sCreateInput;

describe("cluster create — accepted lifecycle", () => {
  it("ends at acceptance with the state-report title, never claiming completion", async () => {
    const store = makeStore();
    await startClusterCreate(input, store).result;

    expect(store.started).toEqual(["Creating Kubernetes Cluster prod"]);
    expect(store.accepted).toEqual([
      { title: "Kubernetes Cluster “prod” is being created" },
    ]);
    // Magnum only accepted the request — nothing may report a finished build.
    expect(store.succeed).not.toHaveBeenCalled();
  });

  it("never polls the cluster: the op is terminal the moment Magnum answers", async () => {
    const store = makeStore();
    await startClusterCreate(input, store).result;

    expect(store.setProcessing).not.toHaveBeenCalled();
  });
});
