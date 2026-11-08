/**
 * @vitest-environment node
 */
/**
 * use-router-detail-actions.test.ts — unit tests for the Router detail
 * payload builders. Pure, side-effect-free (no network):
 *  - `parseFixedIps`      comma/space list → clean string[]
 *  - `buildGatewayInfo`   gateway-dialog values → external_gateway_info object
 *  - `buildRouterPatch`   edit-router values → PUT patch
 */

import { describe, it, expect } from "vitest";

import {
  parseFixedIps,
  buildGatewayInfo,
  buildRouterPatch,
  type GatewayValues,
  type EditRouterValues,
} from "./use-router-detail-actions";

/* ===========================================================================
 * parseFixedIps — split/trim/drop-empties.
 * ========================================================================= */

describe("parseFixedIps", () => {
  it("splits on commas and whitespace, trimming each entry", () => {
    expect(parseFixedIps("203.0.113.4, 2001:db8::4")).toEqual(["203.0.113.4", "2001:db8::4"]);
    expect(parseFixedIps("10.0.0.1  10.0.0.2")).toEqual(["10.0.0.1", "10.0.0.2"]);
  });

  it("drops empty segments from stray separators", () => {
    expect(parseFixedIps("10.0.0.1, , ,10.0.0.2,")).toEqual(["10.0.0.1", "10.0.0.2"]);
  });

  it("returns an empty list for a blank input", () => {
    expect(parseFixedIps("")).toEqual([]);
    expect(parseFixedIps("   ")).toEqual([]);
  });
});

/* ===========================================================================
 * buildGatewayInfo — external_gateway_info object.
 * ========================================================================= */

describe("buildGatewayInfo", () => {
  const v = (over: Partial<GatewayValues> = {}): GatewayValues => ({
    networkId: "ext-public",
    enableSnat: true,
    externalFixedIps: [],
    ...over,
  });

  it("builds network_id + enable_snat, omitting external_fixed_ips when none", () => {
    const info = buildGatewayInfo(v());
    expect(info).toEqual({ network_id: "ext-public", enable_snat: true });
    expect(info.external_fixed_ips).toBeUndefined();
  });

  it("includes external_fixed_ips as { ip_address } objects when present", () => {
    const info = buildGatewayInfo(v({ externalFixedIps: ["203.0.113.4", "2001:db8::4"] }));
    expect(info.external_fixed_ips).toEqual([
      { ip_address: "203.0.113.4" },
      { ip_address: "2001:db8::4" },
    ]);
  });

  it("carries enable_snat false through (admin supplied a value)", () => {
    expect(buildGatewayInfo(v({ enableSnat: false })).enable_snat).toBe(false);
  });

  it("OMITS enable_snat when undefined (member — the field is admin-only)", () => {
    const info = buildGatewayInfo(v({ enableSnat: undefined }));
    expect(info).toEqual({ network_id: "ext-public" });
    expect(info).not.toHaveProperty("enable_snat");
  });
});

/* ===========================================================================
 * buildRouterPatch — edit-router PUT patch.
 * ========================================================================= */

describe("buildRouterPatch", () => {
  const v = (over: Partial<EditRouterValues> = {}): EditRouterValues => ({
    name: "prod-router",
    description: "Primary router.",
    adminStateUp: true,
    ...over,
  });

  it("builds name / description / admin_state_up from the form values", () => {
    expect(buildRouterPatch(v())).toEqual({
      name: "prod-router",
      description: "Primary router.",
      admin_state_up: true,
    });
  });

  it("trims the name and drops it (undefined) when blank — never an empty name", () => {
    expect(buildRouterPatch(v({ name: "  edge  " })).name).toBe("edge");
    expect(buildRouterPatch(v({ name: "   " })).name).toBeUndefined();
  });

  it("treats the em-dash placeholder description as a clear ('')", () => {
    expect(buildRouterPatch(v({ description: "—" })).description).toBe("");
  });

  it("carries admin_state_up false through", () => {
    expect(buildRouterPatch(v({ adminStateUp: false })).admin_state_up).toBe(false);
  });
});
