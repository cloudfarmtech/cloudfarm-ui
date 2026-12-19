/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import {
  nodeCountRangeText,
  nodeCountHint,
  validateNodeCountInRange,
  ngOptionLabel,
  validateControlPlaneSize,
  validateAddNodegroup,
  workerResizeTargets,
  resizeFloor,
  type AddNodegroupInput,
} from "./k8s-detail-validate";

/* -------------------------------------------------------------------------- */
/* workerResizeTargets — header Resize picker options + initial selection      */
/* -------------------------------------------------------------------------- */

const ng = (name: string, role: string, isDefault: boolean, status = "UPDATE_COMPLETE") => ({
  name,
  role,
  isDefault,
  status,
});

describe("workerResizeTargets", () => {
  it("offers worker groups only — masters resize through the control-plane dialog", () => {
    const { groups } = workerResizeTargets([
      ng("default-master", "master", true),
      ng("default-worker", "worker", true),
      ng("gpu-pool", "worker", false),
    ]);
    expect(groups.map((g) => g.name)).toEqual(["default-worker", "gpu-pool"]);
  });

  it("pre-selects the default worker group, so the header Resize stays one click", () => {
    const { selected } = workerResizeTargets([
      ng("default-master", "master", true),
      ng("gpu-pool", "worker", false),
      ng("default-worker", "worker", true),
    ]);
    expect(selected?.name).toBe("default-worker");
  });

  it("falls back to the first worker group when none is flagged default", () => {
    const { selected } = workerResizeTargets([
      ng("default-master", "master", true),
      ng("pool-a", "worker", false),
      ng("pool-b", "worker", false),
    ]);
    expect(selected?.name).toBe("pool-a");
  });

  it("never selects a master, even as the fallback", () => {
    const { groups, selected } = workerResizeTargets([ng("default-master", "master", true)]);
    expect(groups).toEqual([]);
    expect(selected).toBeNull();
  });

  it("reports no target when the node groups have not loaded", () => {
    expect(workerResizeTargets([])).toEqual({ groups: [], selected: null });
  });

  it("keeps a failed or updating group selectable — shrinking it is the recovery path", () => {
    const { groups } = workerResizeTargets([
      ng("default-worker", "worker", true),
      ng("gpu-pool", "worker", false, "UPDATE_FAILED"),
      ng("burst", "worker", false, "UPDATE_IN_PROGRESS"),
    ]);
    expect(groups.map((g) => g.name)).toEqual(["default-worker", "gpu-pool", "burst"]);
  });

  it("drops a group already being deleted", () => {
    const { groups, selected } = workerResizeTargets([
      ng("doomed", "worker", true, "DELETE_IN_PROGRESS"),
      ng("gpu-pool", "worker", false),
    ]);
    expect(groups.map((g) => g.name)).toEqual(["gpu-pool"]);
    expect(selected?.name).toBe("gpu-pool");
  });

  it("keeps row order, so the picker matches the node-groups table", () => {
    const { groups } = workerResizeTargets([
      ng("zeta", "worker", false),
      ng("alpha", "worker", true),
    ]);
    expect(groups.map((g) => g.name)).toEqual(["zeta", "alpha"]);
  });
});

/* -------------------------------------------------------------------------- */
/* nodeCountRangeText / nodeCountHint / validateNodeCountInRange — Resize's    */
/* node-count field, bound to the SELECTED node group's own bounds            */
/* -------------------------------------------------------------------------- */

describe("nodeCountRangeText", () => {
  it("reads 'N or more nodes' when max is null (a real unbounded ceiling)", () => {
    expect(nodeCountRangeText(0, null)).toBe("0 or more nodes");
    expect(nodeCountRangeText(1, null)).toBe("1 or more nodes");
  });

  it("reads 'N–M nodes' when bounded", () => {
    expect(nodeCountRangeText(3, 6)).toBe("3–6 nodes");
  });
});

describe("nodeCountHint", () => {
  it("names the group, its range, and its current count", () => {
    expect(nodeCountHint("gpu-pool", 0, null, 2)).toBe(
      "Allowed range for gpu-pool: 0 or more nodes. It has 2 now.",
    );
    expect(nodeCountHint("default-worker", 3, 6, 3)).toBe(
      "Allowed range for default-worker: 3–6 nodes. It has 3 now.",
    );
  });
});

describe("validateNodeCountInRange", () => {
  it("accepts a count inside the selected group's bounds", () => {
    expect(validateNodeCountInRange("2", "gpu-pool", 0, null)).toBeNull();
    expect(validateNodeCountInRange("4", "default-worker", 3, 6)).toBeNull();
  });

  it("accepts the boundary values themselves", () => {
    expect(validateNodeCountInRange("3", "default-worker", 3, 6)).toBeNull();
    expect(validateNodeCountInRange("6", "default-worker", 3, 6)).toBeNull();
    expect(validateNodeCountInRange("0", "gpu-pool", 0, null)).toBeNull();
  });

  it("empty input reads 'Enter a node count.'", () => {
    expect(validateNodeCountInRange("", "gpu-pool", 0, null)).toBe("Enter a node count.");
    expect(validateNodeCountInRange("   ", "gpu-pool", 0, null)).toBe("Enter a node count.");
  });

  it("anything that is not a whole number reads the shared rule, never a truncated count", () => {
    for (const raw of ["abc", "3abc", "1.5", "1e3"]) {
      expect(validateNodeCountInRange(raw, "gpu-pool", 0, null)).toBe(
        "Node count must be an integer",
      );
    }
    expect(validateNodeCountInRange("3.0", "gpu-pool", 0, null)).toBeNull();
  });

  it("out-of-range names the group and its range", () => {
    expect(validateNodeCountInRange("2", "default-worker", 3, 6)).toBe(
      "default-worker accepts 3–6 nodes.",
    );
    expect(validateNodeCountInRange("8", "default-worker", 3, 6)).toBe(
      "default-worker accepts 3–6 nodes.",
    );
    expect(validateNodeCountInRange("-1", "gpu-pool", 0, null)).toBe(
      "gpu-pool accepts 0 or more nodes.",
    );
  });
});

describe("ngOptionLabel", () => {
  it("renders the plain name when the group is Ready", () => {
    expect(ngOptionLabel("default-worker", "Ready")).toBe("default-worker");
  });

  it("suffixes the state when the group is not Ready", () => {
    expect(ngOptionLabel("gpu-pool", "Failed")).toBe("gpu-pool — Failed");
    expect(ngOptionLabel("gpu-pool", "Updating")).toBe("gpu-pool — Updating");
  });
});

/* -------------------------------------------------------------------------- */
/* validateControlPlaneSize — masters ∈ {1,3}                                  */
/* -------------------------------------------------------------------------- */

describe("validateControlPlaneSize", () => {
  it("accepts 1 and 3", () => {
    expect(validateControlPlaneSize(1)).toBeNull();
    expect(validateControlPlaneSize(3)).toBeNull();
  });

  it("rejects any other size", () => {
    expect(validateControlPlaneSize(2)).toBe("Control plane size must be 1 or 3 nodes");
    expect(validateControlPlaneSize(0)).toBe("Control plane size must be 1 or 3 nodes");
    expect(validateControlPlaneSize(5)).toBe("Control plane size must be 1 or 3 nodes");
  });
});

/* -------------------------------------------------------------------------- */
/* validateAddNodegroup                                                        */
/* -------------------------------------------------------------------------- */

const base: AddNodegroupInput = {
  name: "gpu-pool",
  nodeCount: 2,
  autoscale: false,
  minNodes: 1,
  maxNodes: 3,
};

describe("validateAddNodegroup", () => {
  it("accepts a valid non-autoscaling node group", () => {
    expect(validateAddNodegroup(base)).toEqual({ ok: true });
  });

  it("requires a name", () => {
    const r = validateAddNodegroup({ ...base, name: "   " });
    expect(r.ok).toBe(false);
    expect(r.name).toBe("A node group name is required.");
  });

  it("rejects an invalid DNS name using the create-flow rule", () => {
    const r = validateAddNodegroup({ ...base, name: "GPU_Pool" });
    expect(r.ok).toBe(false);
    expect(r.name).toBe(
      "Use lowercase letters, digits and hyphens; start with a letter (max 30)",
    );
  });

  it("accepts an eligible flavor and tolerates none at all (empty picker)", () => {
    expect(validateAddNodegroup({ ...base, flavor: { vcpus: 2 } })).toEqual({ ok: true });
    expect(validateAddNodegroup({ ...base, flavor: undefined })).toEqual({ ok: true });
  });

  it("rejects a flavor under Magnum's 2-vCPU Kubernetes floor", () => {
    const r = validateAddNodegroup({ ...base, flavor: { vcpus: 1 } });
    expect(r.ok).toBe(false);
    expect(r.flavor).toBe("Kubernetes needs a flavor with at least 2 vCPUs.");
  });

  it("rejects a node count below 1", () => {
    const r = validateAddNodegroup({ ...base, nodeCount: 0 });
    expect(r.ok).toBe(false);
    expect(r.nodeCount).toBe("Node count must be at least 1.");
  });

  it("ignores min/max when autoscaling is off", () => {
    // maxNodes < minNodes but autoscale off → still ok
    expect(validateAddNodegroup({ ...base, autoscale: false, minNodes: 5, maxNodes: 1 })).toEqual({
      ok: true,
    });
  });

  it("rejects max < min when autoscaling (trailing period)", () => {
    const r = validateAddNodegroup({
      ...base,
      autoscale: true,
      minNodes: 3,
      maxNodes: 1,
      nodeCount: 3,
    });
    expect(r.ok).toBe(false);
    expect(r.maxNodes).toBe("Maximum must be greater than or equal to minimum.");
  });

  it("rejects min < 1 when autoscaling", () => {
    const r = validateAddNodegroup({
      ...base,
      autoscale: true,
      minNodes: 0,
      maxNodes: 3,
      nodeCount: 1,
    });
    expect(r.ok).toBe(false);
    expect(r.minNodes).toBe("Minimum nodes must be at least 1");
  });

  it("rejects a desired count outside [min,max] when autoscaling", () => {
    const r = validateAddNodegroup({
      ...base,
      autoscale: true,
      minNodes: 2,
      maxNodes: 4,
      nodeCount: 6,
    });
    expect(r.ok).toBe(false);
    expect(r.nodeCount).toBe("Desired count must be between the minimum and maximum");
  });

  it("accepts a valid autoscaling node group", () => {
    expect(
      validateAddNodegroup({
        name: "gpu-pool",
        nodeCount: 3,
        autoscale: true,
        minNodes: 2,
        maxNodes: 6,
      }),
    ).toEqual({ ok: true });
  });
});

/* -------------------------------------------------------------------------- */
/* resizeFloor — the lowest node count Resize may OFFER                       */
/*                                                                            */
/* Magnum can report `min_node_count: 0` for a worker group, which would      */
/* advertise "0 or more nodes" and leave Resize enabled on 0. That request     */
/* can never succeed: the client pins `container-infra 1.9`, and resizing a    */
/* nodegroup to zero needs 1.10+, so Magnum answers 400 "Resizing a nodegroup  */
/* to zero is not supported in the provided microversion." Until the           */
/* microversion is raised, the floor the UI offers is 1 — never the 0 the API  */
/* advertises.                                                                 */
/* -------------------------------------------------------------------------- */

describe("resizeFloor", () => {
  it("raises Magnum's advertised 0 to 1", () => {
    expect(resizeFloor(0)).toBe(1);
  });

  it("keeps a genuine floor above 1", () => {
    expect(resizeFloor(3)).toBe(3);
  });

  it("keeps 1 as 1", () => {
    expect(resizeFloor(1)).toBe(1);
  });

  it("defaults an absent floor to 1", () => {
    expect(resizeFloor(null)).toBe(1);
    expect(resizeFloor(undefined)).toBe(1);
  });
});

describe("resize range copy under the clamped floor", () => {
  it("advertises 1 rather than 0 as the lower bound", () => {
    expect(nodeCountRangeText(resizeFloor(0), null)).toBe("1 or more nodes");
  });

  it("rejects 0 before a request is sent", () => {
    expect(validateNodeCountInRange("0", "default-worker", resizeFloor(0), null)).toBe(
      "default-worker accepts 1 or more nodes.",
    );
  });
});
