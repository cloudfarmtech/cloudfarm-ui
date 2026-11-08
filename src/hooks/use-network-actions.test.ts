/**
 * @vitest-environment node
 */
/**
 * use-network-actions.test.ts — unit tests for the Networks list DELETE
 * data-layer's PURE helpers (no network, no React):
 *
 *  - `isBlockingPort`  device_owner → does this port block its network's delete?
 *  - `networkInUse`    any blocking port ⇒ in use (delete must be skipped)
 *  - `failedDetail`    thrown error → the per-target `failed — …` outcome detail
 *
 * The blocking rule (from the ports pre-flight, skyline
 * `GET /extension/ports?network_id=`): a port blocks when its `device_owner`
 * starts with `compute:` (an instance interface) OR equals
 * `network:router_interface` (a router interface). `network:floatingip` and
 * `network:dhcp` (and any other owner) do NOT block — Neutron removes the DHCP
 * port itself and a floating-IP port lives on the EXTERNAL network.
 */

import { describe, it, expect } from "vitest";

import { ApiError } from "@/lib/api";
import {
  failedDetail,
  isBlockingPort,
  networkInUse,
} from "./use-network-actions";

/* ===========================================================================
 * isBlockingPort — the device_owner classifier.
 * ========================================================================= */

describe("isBlockingPort", () => {
  it("blocks any compute: instance-interface owner", () => {
    expect(isBlockingPort("compute:nova")).toBe(true);
    expect(isBlockingPort("compute:fra1-a")).toBe(true);
    expect(isBlockingPort("compute:")).toBe(true); // bare prefix still classifies
  });

  it("blocks a router interface", () => {
    expect(isBlockingPort("network:router_interface")).toBe(true);
  });

  it("does NOT block a DHCP port (Neutron removes it on cascade)", () => {
    expect(isBlockingPort("network:dhcp")).toBe(false);
  });

  it("does NOT block the OVN metadata port (Neutron removes it on cascade)", () => {
    // Deleting a network whose only port is `network:distributed` succeeds and
    // takes the port with it.
    expect(isBlockingPort("network:distributed")).toBe(false);
  });

  it("BLOCKS an unattached user port — the empty device_owner case", () => {
    // A port created from /ports and never attached carries
    // device_owner "". Neutron answers DELETE /networks/{id} with 409
    // NetworkInUse naming exactly that port, so the pre-flight must call it a
    // blocker instead of reporting the network clear.
    expect(isBlockingPort("")).toBe(true);
    expect(isBlockingPort("   ")).toBe(true);
    expect(isBlockingPort(null)).toBe(true);
    expect(isBlockingPort(undefined)).toBe(true);
  });

  it("blocks every owner outside the auto-delete set", () => {
    // Neutron auto-deletes only network:dhcp and network:distributed; anything
    // else on the network raises NetworkInUse. The rule is an allow-list, so a
    // owner nobody anticipated blocks rather than silently promising a clean
    // delete.
    expect(isBlockingPort("network:floatingip")).toBe(true);
    expect(isBlockingPort("network:router_gateway")).toBe(true);
    expect(isBlockingPort("network:ha_router_replicated_interface")).toBe(true);
    expect(isBlockingPort("network:router_centralized_snat")).toBe(true);
    expect(isBlockingPort("Octavia")).toBe(true);
    expect(isBlockingPort("network:router_interface_distributed")).toBe(true);
  });

  it("trims surrounding whitespace before classifying", () => {
    expect(isBlockingPort("  compute:nova  ")).toBe(true);
    expect(isBlockingPort("  network:dhcp  ")).toBe(false);
    expect(isBlockingPort("  network:distributed  ")).toBe(false);
  });
});

/* ===========================================================================
 * networkInUse — true iff ANY of the network's ports blocks.
 * ========================================================================= */

describe("networkInUse", () => {
  it("true when any port is a blocking (compute) port", () => {
    expect(
      networkInUse([
        { device_owner: "network:dhcp" },
        { device_owner: "compute:nova" },
      ]),
    ).toBe(true);
  });

  it("true when a router interface is attached", () => {
    expect(networkInUse([{ device_owner: "network:router_interface" }])).toBe(true);
  });

  it("false when every port is one Neutron cascades itself (dhcp / distributed)", () => {
    expect(
      networkInUse([
        { device_owner: "network:dhcp" },
        { device_owner: "network:distributed" },
      ]),
    ).toBe(false);
  });

  it("true when a floating-IP port sits on this network", () => {
    // Only reachable when the network being deleted IS the external one, but
    // Neutron does block there, so the pre-flight must not promise otherwise.
    expect(networkInUse([{ device_owner: "network:floatingip" }])).toBe(true);
  });

  it("false for an empty ports list (no ports → not in use)", () => {
    expect(networkInUse([])).toBe(false);
  });

  it("treats a port with no device_owner as in use", () => {
    expect(networkInUse([{}, { device_owner: null }])).toBe(true);
    expect(networkInUse([{}, { device_owner: "compute:nova" }])).toBe(true);
  });
});

/* ===========================================================================
 * failedDetail — error → per-target `failed — …` outcome detail.
 *     (A failed pre-flight resolves to "not in use" at the unexported
 *     preflightOne layer, which is not asserted here.)
 * ========================================================================= */

describe("failedDetail", () => {
  it("carries a Neutron 409 through VERBATIM — it names the blocking ports", () => {
    // Neutron's NetworkInUse message contains the id of every port still
    // holding the network, and that id is the only way an operator can find the
    // blocker, so the fault must not be paraphrased.
    const fault =
      "Unable to complete operation on network 0a1b2c3d. There are one or more " +
      "ports still in use on the network, id for these ports is: 4e5f6a7b.";
    expect(failedDetail(new ApiError(fault, 409))).toBe(`failed — ${fault}`);
  });

  it("falls back to a plain in-use line when the 409 carries no message", () => {
    expect(failedDetail(new ApiError("", 409))).toBe("failed — the network is still in use");
  });

  it("includes the status (and message when present) for other ApiErrors", () => {
    expect(failedDetail(new ApiError("Not Found", 404))).toBe("failed — 404 Not Found");
    // empty message → status only, no trailing space
    expect(failedDetail(new ApiError("", 500))).toBe("failed — 500");
  });

  it("uses the message of a plain Error", () => {
    expect(failedDetail(new Error("network down"))).toBe("failed — network down");
  });

  it("falls back to a generic detail for an empty/blank thrown value", () => {
    expect(failedDetail(new Error(""))).toBe("failed — request failed");
  });

  it("stringifies a non-Error throw", () => {
    expect(failedDetail("boom")).toBe("failed — boom");
  });
});
