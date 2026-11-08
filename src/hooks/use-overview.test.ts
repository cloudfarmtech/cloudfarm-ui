/**
 * @vitest-environment node
 *
 * use-overview.test.ts — the Overview's resource counts come from the list hooks.
 *
 * A count derived from a separate read (for example a Prometheus gauge labelled
 * by the network-owner project) can disagree with the list it links to: a
 * shared or external network owned by a different project is missing from the
 * gauge but present in the list. The Overview therefore has no count query of
 * its own. Each Resources row calls THE LIST HOOK ITSELF, so there is no second
 * query function, and the count cannot diverge from the list.
 *
 * This is a static assertion about wiring rather than a render test: the risk
 * is "two reads for one number", and the only durable guard is that there is
 * exactly one read.
 */
import { describe, it, expect } from "vitest";

import { RESOURCE_ROW_GROUPS } from "@/app/_components/resource-rows";
import { useNetworkList } from "./use-networks";
import { useVmList } from "./use-vms";
import { useLoadBalancerList } from "./use-load-balancers";
import { useVolumeList } from "./use-volumes";

const SPECS = RESOURCE_ROW_GROUPS.flat();

function specFor(type: string) {
  const spec = SPECS.find((s) => s.type === type);
  if (!spec) throw new Error(`No Resources row for "${type}"`);
  return spec;
}

describe("Overview resource counts read the list hooks themselves", () => {
  it("counts networks with the Networks list's own hook", () => {
    expect(specFor("networks").useList).toBe(useNetworkList);
  });

  it("counts instances, volumes and load balancers with their list hooks too", () => {
    expect(specFor("servers").useList).toBe(useVmList);
    expect(specFor("volumes").useList).toBe(useVolumeList);
    expect(specFor("load-balancers").useList).toBe(useLoadBalancerList);
  });

  it("gives every row a distinct resource type, so no type is counted twice", () => {
    const types = SPECS.map((s) => s.type);
    expect(new Set(types).size).toBe(types.length);
  });

  it("covers every project resource type the Resources panel promises", () => {
    expect(SPECS.map((s) => s.type)).toEqual([
      "servers",
      "images",
      "key-pairs",
      "server-groups",
      "instance-snapshots",
      "k8s",
      "volumes",
      "volume-snapshots",
      "backups",
      "buckets",
      "networks",
      "ports",
      "routers",
      "floating-ips",
      "security-groups",
      "load-balancers",
      "certificates",
      "databases",
    ]);
  });
});
