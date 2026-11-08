/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import {
  K8S_MIN_VCPUS,
  eligibleK8sFlavors,
  isK8sEligibleFlavor,
  k8sFlavorName,
  resolveK8sFlavorId,
} from "./k8s-flavors";

/** A flavor spread: two of the five flavors are under the floor. */
const ROWS = [
  { id: "f1", name: "tiny", vcpus: 1, ram: 256 },
  { id: "f2", name: "nano-1vcpu", vcpus: 1, ram: 4096 },
  { id: "f3", name: "std-2vcpu-4gb", vcpus: 2, ram: 4096 },
  { id: "f4", name: "std-2vcpu-8gb", vcpus: 2, ram: 8192 },
  { id: "f5", name: "std-4vcpu-8gb", vcpus: 4, ram: 8192 },
];
const ELIGIBLE = eligibleK8sFlavors(ROWS);

describe("isK8sEligibleFlavor", () => {
  it("takes 2 vCPUs and rejects anything under Magnum's floor", () => {
    expect(K8S_MIN_VCPUS).toBe(2);
    expect(isK8sEligibleFlavor({ vcpus: 2 })).toBe(true);
    expect(isK8sEligibleFlavor({ vcpus: 4 })).toBe(true);
    expect(isK8sEligibleFlavor({ vcpus: 1 })).toBe(false);
    expect(isK8sEligibleFlavor({ vcpus: 0 })).toBe(false);
  });

  it("judges vCPUs only — RAM never disqualifies", () => {
    const smallRam = { id: "x", name: "x.2vcpu.0.5gb", vcpus: 2, ram: 512 };
    expect(isK8sEligibleFlavor(smallRam)).toBe(true);
    expect(eligibleK8sFlavors([smallRam])).toEqual([smallRam]);
  });
});

describe("eligibleK8sFlavors", () => {
  it("drops the sub-floor rows and preserves the order of the rest", () => {
    expect(ELIGIBLE.map((f) => f.name)).toEqual([
      "std-2vcpu-4gb",
      "std-2vcpu-8gb",
      "std-4vcpu-8gb",
    ]);
  });
});

describe("resolveK8sFlavorId", () => {
  it("matches a seed given as an id", () => {
    expect(resolveK8sFlavorId(ELIGIBLE, "f4")).toBe("f4");
  });

  it("matches a seed given as a NAME — what a cluster template stores", () => {
    expect(resolveK8sFlavorId(ELIGIBLE, "std-2vcpu-8gb")).toBe("f4");
  });

  it("prefers the earlier seed when both are eligible and differ", () => {
    // The cluster's own worker flavor beats its template's default: a cluster
    // runs what its nodes were actually built with.
    expect(resolveK8sFlavorId(ELIGIBLE, "std-2vcpu-4gb", "std-4vcpu-8gb")).toBe("f3");
  });

  it("falls through to the next seed when the first one is ineligible", () => {
    // The cluster's own worker flavor is 1 vCPU, under the floor; the template's
    // default is used instead.
    expect(resolveK8sFlavorId(ELIGIBLE, "nano-1vcpu", "std-4vcpu-8gb")).toBe("f5");
  });

  it("falls through to the next seed when the first is missing entirely", () => {
    expect(resolveK8sFlavorId(ELIGIBLE, undefined, "std-2vcpu-4gb")).toBe("f3");
    expect(resolveK8sFlavorId(ELIGIBLE, "", "std-2vcpu-4gb")).toBe("f3");
  });

  it("falls back to the first eligible row when no seed matches", () => {
    expect(resolveK8sFlavorId(ELIGIBLE, "tiny")).toBe("f3");
    expect(resolveK8sFlavorId(ELIGIBLE)).toBe("f3");
  });

  it("returns '' when nothing is eligible — the picker renders its empty state", () => {
    expect(resolveK8sFlavorId([], "std-2vcpu-4gb")).toBe("");
  });
});

describe("k8sFlavorName", () => {
  it("maps the picker's id to the NAME every Magnum write must carry", () => {
    expect(k8sFlavorName(ELIGIBLE, "f4")).toBe("std-2vcpu-8gb");
  });

  it("passes an unknown id through rather than dropping the selection", () => {
    expect(k8sFlavorName(ELIGIBLE, "not-a-flavor")).toBe("not-a-flavor");
  });
});
