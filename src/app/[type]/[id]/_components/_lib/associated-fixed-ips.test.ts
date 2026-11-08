/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import { associatedFixedIpsFromNetworks } from "./associated-fixed-ips";
import type { ServerNicRow } from "../server-detail-view";

function row(over: Partial<ServerNicRow>): ServerNicRow {
  return {
    port: "eth0",
    fixed: [],
    floatingIp: "—",
    network: "default",
    mac: "fa:16:3e:00:00:00",
    ...over,
  };
}

describe("associatedFixedIpsFromNetworks", () => {
  it("a port row with a floating IP contributes its fixed IPs", () => {
    const rows = [
      row({
        floatingIp: "203.0.113.181",
        floatingIpId: "fip-1",
        fixed: [{ ip: "10.10.10.76", subnet: "web", cidr: "10.10.10.0/24" }],
      }),
    ];
    expect(associatedFixedIpsFromNetworks(rows)).toEqual(["10.10.10.76"]);
  });

  it("a port row with no floating IP contributes nothing", () => {
    const rows = [
      row({
        floatingIp: "—",
        floatingIpId: undefined,
        fixed: [{ ip: "10.10.10.140", subnet: "web", cidr: "10.10.10.0/24" }],
      }),
    ];
    expect(associatedFixedIpsFromNetworks(rows)).toEqual([]);
  });

  it("a mixed two-port instance surfaces ONLY the taken port's fixed IPs", () => {
    const rows: ServerNicRow[] = [
      row({
        port: "port-taken",
        floatingIp: "203.0.113.181",
        floatingIpId: "fip-taken",
        fixed: [{ ip: "10.10.10.76", subnet: "web", cidr: "10.10.10.0/24" }],
      }),
      row({
        port: "port-free",
        floatingIp: "—",
        floatingIpId: undefined,
        fixed: [{ ip: "10.10.10.140", subnet: "web", cidr: "10.10.10.0/24" }],
      }),
    ];
    expect(associatedFixedIpsFromNetworks(rows)).toEqual(["10.10.10.76"]);
  });

  it("reads the floatingIpId DATA field, not the floatingIp display string", () => {
    // A row that (hypothetically) carries a display string but no resolved
    // id must NOT be treated as taken — floatingIpId is the source of truth,
    // never a re-derivation off the "—" placeholder text.
    const rows = [
      row({
        floatingIp: "203.0.113.9",
        floatingIpId: undefined,
        fixed: [{ ip: "10.10.10.9", subnet: "web", cidr: "10.10.10.0/24" }],
      }),
    ];
    expect(associatedFixedIpsFromNetworks(rows)).toEqual([]);
  });
});
