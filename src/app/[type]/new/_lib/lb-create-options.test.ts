/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import {
  VALID_LISTENER_POOL_PROTOCOL_MAP,
  listenerProtocolOptions,
  poolProtocolOptions,
  derivePoolProtocol,
  algorithmOptions,
  defaultAlgorithm,
  monitorTypeOptions,
  defaultMonitorType,
  isHttpFamilyMonitor,
  sessionPersistenceOptions,
  fieldVisibility,
  humanizeAlgorithm,
  humanizePersistence,
} from "./lb-create-options";
import type { LbAlgorithm } from "@/lib/openstack/octavia";

describe("listener protocol options", () => {
  it("offers the full amphora set, HTTP-family first, TERMINATED_HTTPS beside HTTPS", () => {
    expect(listenerProtocolOptions("amphora")).toEqual([
      "HTTP",
      "HTTPS",
      "TERMINATED_HTTPS",
      "TCP",
      "UDP",
      "SCTP",
    ]);
  });
  it("reduces OVN to TCP/UDP only", () => {
    expect(listenerProtocolOptions("ovn")).toEqual(["TCP", "UDP"]);
  });
});

describe("poolProtocolOptions (dependent select)", () => {
  it("amphora offers the full valid pool set for the listener protocol", () => {
    expect(poolProtocolOptions("TCP", "amphora")).toEqual(["HTTP", "HTTPS", "PROXY", "PROXYV2", "TCP"]);
    expect(poolProtocolOptions("HTTP", "amphora")).toEqual(["HTTP", "PROXY", "PROXYV2"]);
    expect(poolProtocolOptions("UDP", "amphora")).toEqual(["UDP"]);
  });
  it("OVN locks the pool protocol to the listener's", () => {
    expect(poolProtocolOptions("TCP", "ovn")).toEqual(["TCP"]);
    expect(poolProtocolOptions("UDP", "ovn")).toEqual(["UDP"]);
  });
});

describe("VALID_LISTENER_POOL_PROTOCOL_MAP", () => {
  it("matches the Octavia master map verbatim", () => {
    expect(VALID_LISTENER_POOL_PROTOCOL_MAP).toEqual({
      TCP: ["HTTP", "HTTPS", "PROXY", "PROXYV2", "TCP"],
      HTTP: ["HTTP", "PROXY", "PROXYV2"],
      HTTPS: ["HTTPS", "PROXY", "PROXYV2", "TCP"],
      UDP: ["UDP"],
      SCTP: ["SCTP"],
      TERMINATED_HTTPS: ["HTTP", "PROXY", "PROXYV2"],
    });
  });
  it("every listener protocol is a valid pool protocol for itself (identity derivation is always legal)", () => {
    (["TCP", "UDP", "HTTP", "HTTPS", "SCTP"] as const).forEach((p) => {
      expect(VALID_LISTENER_POOL_PROTOCOL_MAP[p]).toContain(p);
    });
  });
});

describe("derivePoolProtocol (identity)", () => {
  it("derives the pool protocol from the listener protocol", () => {
    expect(derivePoolProtocol("TCP")).toBe("TCP");
    expect(derivePoolProtocol("HTTP")).toBe("HTTP");
    expect(derivePoolProtocol("HTTPS")).toBe("HTTPS");
    expect(derivePoolProtocol("UDP")).toBe("UDP");
    expect(derivePoolProtocol("SCTP")).toBe("SCTP");
  });
  // TERMINATED_HTTPS is the one listener protocol NOT a member of its own
  // valid pool set (see VALID_LISTENER_POOL_PROTOCOL_MAP above) — the balancer
  // decrypts it, so the pool always sees plain HTTP.
  it("derives HTTP for TERMINATED_HTTPS, never its own value", () => {
    expect(derivePoolProtocol("TERMINATED_HTTPS")).toBe("HTTP");
  });
});

describe("lb_algorithm is provider-disjoint", () => {
  it("amphora gets the three, defaulting ROUND_ROBIN", () => {
    expect(algorithmOptions("amphora")).toEqual(["ROUND_ROBIN", "LEAST_CONNECTIONS", "SOURCE_IP"]);
    expect(defaultAlgorithm("amphora")).toBe("ROUND_ROBIN");
  });
  it("OVN gets SOURCE_IP_PORT only, defaulting to it", () => {
    expect(algorithmOptions("ovn")).toEqual(["SOURCE_IP_PORT"]);
    expect(defaultAlgorithm("ovn")).toBe("SOURCE_IP_PORT");
  });
});

describe("health-monitor type derives from pool protocol", () => {
  it("UDP pool → UDP-CONNECT only", () => {
    expect(monitorTypeOptions("UDP", "amphora")).toEqual(["UDP-CONNECT"]);
    expect(defaultMonitorType("UDP", "amphora")).toBe("UDP-CONNECT");
  });
  it("SCTP pool → SCTP only", () => {
    expect(monitorTypeOptions("SCTP", "amphora")).toEqual(["SCTP"]);
  });
  it("TCP pool → transport probe leads, application probes still offered (amphora)", () => {
    expect(monitorTypeOptions("TCP", "amphora")).toEqual(["TCP", "PING", "HTTP", "HTTPS", "TLS-HELLO"]);
  });
  it("HTTP-family pool → HTTP probe leads, full amphora set", () => {
    expect(monitorTypeOptions("HTTP", "amphora")).toEqual(["HTTP", "HTTPS", "TCP", "PING", "TLS-HELLO"]);
    expect(monitorTypeOptions("PROXY", "amphora")).toEqual(["HTTP", "HTTPS", "TCP", "PING", "TLS-HELLO"]);
  });
  it("OVN loses all application-layer probes (TCP only for a TCP pool)", () => {
    expect(monitorTypeOptions("TCP", "ovn")).toEqual(["TCP"]);
    expect(monitorTypeOptions("UDP", "ovn")).toEqual(["UDP-CONNECT"]);
  });
});

describe("isHttpFamilyMonitor", () => {
  it("only HTTP and HTTPS unlock the HTTP probe fields", () => {
    expect(isHttpFamilyMonitor("HTTP")).toBe(true);
    expect(isHttpFamilyMonitor("HTTPS")).toBe(true);
    expect(isHttpFamilyMonitor("TCP")).toBe(false);
    expect(isHttpFamilyMonitor("UDP-CONNECT")).toBe(false);
  });
});

describe("session persistence options", () => {
  it("hidden entirely on OVN", () => {
    expect(sessionPersistenceOptions("ovn", "TCP")).toEqual([]);
    expect(sessionPersistenceOptions("ovn", "HTTP")).toEqual([]);
  });
  it("non-HTTP amphora pool offers SOURCE_IP only", () => {
    expect(sessionPersistenceOptions("amphora", "TCP")).toEqual(["SOURCE_IP"]);
  });
  it("HTTP-family amphora pool offers cookie types too", () => {
    expect(sessionPersistenceOptions("amphora", "HTTP")).toEqual([
      "SOURCE_IP",
      "HTTP_COOKIE",
      "APP_COOKIE",
    ]);
  });
});

describe("humanized labels match the detail page verbatim", () => {
  // Source of truth: LoadBalancersDetailClient.tsx. The label the user sees is
  // humanized; the value carried into the POST body stays the raw enum. These
  // assertions lock create ⟷ detail against drift.
  it("algorithm labels (all four enum values)", () => {
    const expected: Record<LbAlgorithm, string> = {
      ROUND_ROBIN: "Round robin",
      LEAST_CONNECTIONS: "Least connections",
      SOURCE_IP: "Source IP",
      SOURCE_IP_PORT: "Source IP + port",
    };
    (Object.keys(expected) as LbAlgorithm[]).forEach((v) => {
      expect(humanizeAlgorithm(v)).toBe(expected[v]);
    });
  });

  it("session-persistence labels (all three enum values)", () => {
    expect(humanizePersistence("SOURCE_IP")).toBe("Source IP");
    expect(humanizePersistence("HTTP_COOKIE")).toBe("HTTP cookie");
    expect(humanizePersistence("APP_COOKIE")).toBe("App cookie");
  });

  it("persistence humanizer passes through the 'None' sentinel unchanged", () => {
    expect(humanizePersistence("None")).toBe("None");
  });
});

describe("provider field visibility", () => {
  it("amphora unlocks the full advanced surface", () => {
    expect(fieldVisibility("amphora")).toEqual({
      listenerAdvanced: true,
      sessionPersistence: true,
      memberWeight: true,
      memberBackup: true,
      memberMonitor: true,
    });
  });
  it("OVN makes every provider-inert advanced field invisible", () => {
    expect(fieldVisibility("ovn")).toEqual({
      listenerAdvanced: false,
      sessionPersistence: false,
      memberWeight: false,
      memberBackup: false,
      memberMonitor: false,
    });
  });
});
