/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import { toClusterRow, anyClusterTransitioning, K8S_POLL_INTERVAL_MS } from "./use-k8s";
import type { Cluster } from "@/lib/openstack/magnum";

const cluster: Cluster = {
  uuid: "c1d2e3f4",
  name: "dummy",
  status: "CREATE_COMPLETE",
  health_status: "HEALTHY",
  cluster_template_id: "a9b8c7d6",
  coe_version: "v1.34.4",
  master_count: 1,
  node_count: 1,
  created_at: "2026-07-03T18:34:02+00:00",
};

describe("toClusterRow", () => {
  it("maps API cluster to row", () => {
    expect(toClusterRow(cluster)).toEqual({
      id: "c1d2e3f4",
      name: "dummy",
      status: "CREATE_COMPLETE",
      healthStatus: "HEALTHY",
      version: "1.34.4",
      masters: 1,
      nodes: 1,
      created: "2026-07-03T18:34:02+00:00",
    });
  });
  it("tolerates missing optionals", () => {
    const row = toClusterRow({
      ...cluster,
      coe_version: null,
      health_status: null,
      created_at: undefined,
    });
    expect(row.version).toBe("");
    expect(row.healthStatus).toBe("");
    expect(row.created).toBe("");
  });
  it("falls back to kube_tag label when coe_version is missing", () => {
    const row = toClusterRow({
      ...cluster,
      coe_version: null,
      labels: { kube_tag: "v1.34.4" },
    });
    expect(row.version).toBe("1.34.4");
  });
  it("returns empty string when both coe_version and kube_tag are missing", () => {
    const row = toClusterRow({
      ...cluster,
      coe_version: null,
      labels: undefined,
    });
    expect(row.version).toBe("");
  });
});

/* -------------------------------------------------------------------------- */
/* Transition poll. A cluster mid-operation must move without a manual        */
/* Refresh, as every other list (networks, ports, images, servers) does while  */
/* anything is in flight. Mirrors `anyNetworkTransitioning`.                   */
/* -------------------------------------------------------------------------- */

describe("anyClusterTransitioning", () => {
  const at = (status: string): Cluster => ({ ...cluster, status });

  it("is false when every cluster is settled", () => {
    expect(anyClusterTransitioning([at("CREATE_COMPLETE"), at("UPDATE_COMPLETE")])).toBe(false);
  });

  it("is true while a cluster is creating, updating or deleting", () => {
    expect(anyClusterTransitioning([at("CREATE_IN_PROGRESS")])).toBe(true);
    expect(anyClusterTransitioning([at("UPDATE_IN_PROGRESS")])).toBe(true);
    expect(anyClusterTransitioning([at("DELETE_IN_PROGRESS")])).toBe(true);
  });

  it("is true when only one of several clusters is transitioning", () => {
    expect(anyClusterTransitioning([at("CREATE_COMPLETE"), at("DELETE_IN_PROGRESS")])).toBe(true);
  });

  // A settled failure is not going to move on its own; polling it forever would
  // be a permanent background request on every operator's list.
  it("does not poll a settled failure", () => {
    expect(anyClusterTransitioning([at("CREATE_FAILED"), at("UPDATE_FAILED")])).toBe(false);
  });

  it("is false for absent or empty data", () => {
    expect(anyClusterTransitioning(undefined)).toBe(false);
    expect(anyClusterTransitioning([])).toBe(false);
  });
});

describe("K8S_POLL_INTERVAL_MS", () => {
  it("matches the 5s cadence the sibling list transition polls use", () => {
    expect(K8S_POLL_INTERVAL_MS).toBe(5_000);
  });
});
