/**
 * @vitest-environment node
 */
/**
 * use-create-router.test.ts — unit tests for the Create-Router body builder.
 * Pure, side-effect-free (no network — the launch flow is covered elsewhere):
 *  - `buildRouterCreateBody`  create form → Neutron POST /v2.0/routers body
 */

import { describe, it, expect } from "vitest";

import {
  buildRouterCreateBody,
  routerCreateErrorBody,
  type RouterCreateForm,
} from "./use-create-router";

const form = (over: Partial<RouterCreateForm> = {}): RouterCreateForm => ({
  name: "edge-router",
  adminStateUp: true,
  description: "",
  externalNetwork: "",
  enableSnat: true,
  externalFixedIps: [],
  admin: false,
  distributed: false,
  ha: false,
  flavor: "",
  ...over,
});

describe("buildRouterCreateBody", () => {
  it("always includes the trimmed name + admin_state_up", () => {
    const body = buildRouterCreateBody(form({ name: "  prod-router  ", adminStateUp: false }));
    expect(body.name).toBe("prod-router");
    expect(body.admin_state_up).toBe(false);
  });

  it("includes description only when non-empty (trimmed)", () => {
    expect(buildRouterCreateBody(form({ description: "  " })).description).toBeUndefined();
    expect(buildRouterCreateBody(form({ description: "  edge ingress " })).description).toBe(
      "edge ingress",
    );
  });

  it("OMITS external_gateway_info when no gateway network is picked", () => {
    const body = buildRouterCreateBody(form({ externalNetwork: "" }));
    expect(body.external_gateway_info).toBeUndefined();
  });

  it("includes external_gateway_info ONLY when a gateway network is picked", () => {
    // Non-admin: enable_snat is admin-only, so it is OMITTED from the body.
    const body = buildRouterCreateBody(form({ externalNetwork: "ext-public", enableSnat: false }));
    expect(body.external_gateway_info).toEqual({ network_id: "ext-public" });
  });

  it("sends enable_snat in the gateway block ONLY for admins", () => {
    const asMember = buildRouterCreateBody(form({ externalNetwork: "ext-public", enableSnat: false }));
    expect(asMember.external_gateway_info).not.toHaveProperty("enable_snat");

    const asAdmin = buildRouterCreateBody(
      form({ externalNetwork: "ext-public", enableSnat: false, admin: true }),
    );
    expect(asAdmin.external_gateway_info).toEqual({
      network_id: "ext-public",
      enable_snat: false,
    });
  });

  it("an admin with NO external network gets no gateway block at all (no enable_snat leak)", () => {
    // enable_snat only ever lives INSIDE external_gateway_info; with no gateway
    // network picked there is no gateway block, so enable_snat must not appear
    // anywhere in the body even for an admin session.
    const body = buildRouterCreateBody(form({ admin: true, externalNetwork: "", enableSnat: true }));
    expect(body.external_gateway_info).toBeUndefined();
    expect(body).not.toHaveProperty("enable_snat");
  });

  it("attaches external_fixed_ips to the gateway block when supplied", () => {
    const body = buildRouterCreateBody(
      form({ externalNetwork: "ext-public", externalFixedIps: ["203.0.113.4"] }),
    );
    expect(body.external_gateway_info?.external_fixed_ips).toEqual([
      { ip_address: "203.0.113.4" },
    ]);
  });

  it("does NOT attach fixed IPs without a gateway network even if the list is non-empty", () => {
    const body = buildRouterCreateBody(form({ externalNetwork: "", externalFixedIps: ["1.1.1.1"] }));
    expect(body.external_gateway_info).toBeUndefined();
  });

  it("OMITS the admin DVR/HA/flavor block in a non-admin session", () => {
    const body = buildRouterCreateBody(
      form({ admin: false, distributed: true, ha: true, flavor: "x-large" }),
    );
    expect(body.distributed).toBeUndefined();
    expect(body.ha).toBeUndefined();
    expect(body.flavor_id).toBeUndefined();
  });

  it("forwards distributed + ha in an admin session, and flavor_id only when set", () => {
    const withFlavor = buildRouterCreateBody(
      form({ admin: true, distributed: true, ha: false, flavor: "x-large" }),
    );
    expect(withFlavor.distributed).toBe(true);
    expect(withFlavor.ha).toBe(false);
    expect(withFlavor.flavor_id).toBe("x-large");

    const noFlavor = buildRouterCreateBody(form({ admin: true, flavor: "" }));
    expect(noFlavor).toHaveProperty("distributed");
    expect(noFlavor.flavor_id).toBeUndefined();
  });
});

describe("routerCreateErrorBody — create-error voice", () => {
  // `docs/UI-CONVENTIONS.md`, "Voice":
  // `We couldn’t create the {resource}. {verbatim fault}`.
  it("frames the verbatim backend fault (no service name, no HTTP code)", () => {
    expect(
      routerCreateErrorBody("Quota exceeded: this project has reached its limit of 10 routers."),
    ).toBe(
      "We couldn’t create the router. Quota exceeded: this project has reached its limit of 10 routers.",
    );
  });

  it("falls back to a calm first-person-plural line when the backend gave no message", () => {
    expect(routerCreateErrorBody(undefined)).toBe(
      "We couldn’t create the router. Please try again.",
    );
    expect(routerCreateErrorBody("")).toBe(
      "We couldn’t create the router. Please try again.",
    );
  });
});
