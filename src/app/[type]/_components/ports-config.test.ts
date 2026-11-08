/**
 * @vitest-environment node
 */
/**
 * ports-config.test.ts — the non-trivial display/filter derivations in the Ports
 * list config:
 *  - `portDisplayName`   name, else a short id (system ports are often unnamed)
 *  - `portNetworkLabel`  resolved network name, else the short network id
 *  - the Attachment facet's `getValue` collapses device_owner to the 4
 *    `AttachmentClass` buckets (all system owners → "system") so the filter
 *    options match 1:1.
 */

import { describe, it, expect } from "vitest";

import { shortId } from "@/lib/format";
import type { PortRow } from "./_lib/port-model";
import { portDisplayName, portNetworkLabel, portsConfig } from "./ports-config";

function mkRow(over: Partial<PortRow> = {}): PortRow {
  return {
    id: "b1c2d3e4-1a2b-4c3d-8e4f-0a1b2c3d4e50",
    name: "web-01-eth0",
    networkId: "a1b2c3d4-1e2f-4a3b-8c4d-0f1a2b3c4d50",
    networkName: "prod-vpc",
    fixedIps: [],
    status: "ACTIVE",
    adminStateUp: true,
    macAddress: "fa:16:3e:11:22:33",
    deviceOwner: "",
    deviceId: "",
    securityGroups: [],
    portSecurityEnabled: true,
    tags: [],
    ...over,
  };
}

describe("portDisplayName", () => {
  it("uses the trimmed name when present", () => {
    expect(portDisplayName(mkRow({ name: "  web-01-eth0  " }))).toBe("web-01-eth0");
  });
  it("falls back to a short id for an unnamed port", () => {
    const row = mkRow({ name: "" });
    expect(portDisplayName(row)).toBe(shortId(row.id));
  });
});

describe("portNetworkLabel", () => {
  it("uses the resolved network name when present", () => {
    expect(portNetworkLabel(mkRow({ networkName: "prod-vpc" }))).toBe("prod-vpc");
  });
  it("falls back to the short network id when the name did not resolve", () => {
    const row = mkRow({ networkName: undefined });
    expect(portNetworkLabel(row)).toBe(shortId(row.networkId));
  });
});

describe("Attachment facet getValue → AttachmentClass bucket", () => {
  const facet = portsConfig.filterFields.find((f) => f.key === "attachment");
  const getValue = (r: PortRow) => facet!.getValue!(r);

  it("is wired with the 4 option values matching the klass enum", () => {
    expect(facet).toBeDefined();
    expect(facet!.options?.map((o) => o.value)).toEqual([
      "unattached",
      "instance",
      "router",
      "system",
    ]);
  });

  it("empty device_owner → unattached", () => {
    expect(getValue(mkRow({ deviceOwner: "" }))).toBe("unattached");
  });
  it("compute:nova → instance", () => {
    expect(getValue(mkRow({ deviceOwner: "compute:nova", deviceId: "s1" }))).toBe("instance");
  });
  it("router interface → router", () => {
    expect(getValue(mkRow({ deviceOwner: "network:router_interface", deviceId: "r1" }))).toBe(
      "router",
    );
  });
  it("dhcp / floatingip / octavia all collapse to system", () => {
    expect(getValue(mkRow({ deviceOwner: "network:dhcp" }))).toBe("system");
    expect(getValue(mkRow({ deviceOwner: "network:floatingip" }))).toBe("system");
    expect(getValue(mkRow({ deviceOwner: "Octavia" }))).toBe("system");
  });
});
