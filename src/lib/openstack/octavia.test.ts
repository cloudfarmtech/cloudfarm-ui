/**
 * @vitest-environment node
 */
/**
 * octavia.test.ts — Gate 2 unit tests for the Octavia client's pure logic.
 *
 * `cascadeDeleteUrl` is the one piece of pure, testable logic in this thin
 * client (everything else is a direct `apiFetch` passthrough) — it must always
 * cascade (Octavia 409s a non-cascade delete of an LB with children) and must
 * encode the id so a load balancer name/id containing URL-special characters
 * never breaks the path.
 */

import { describe, it, expect } from "vitest";

import {
  cascadeDeleteUrl,
  TLS_VERSION_DEFAULT,
  ALPN_PROTOCOL_VALUES,
} from "./octavia";

describe("cascadeDeleteUrl", () => {
  it("builds the cascade-delete path for a plain id", () => {
    expect(cascadeDeleteUrl("b1d9c47e-3a02-4f51-9c2a-7e1f0a4b6d33")).toBe(
      "/lbaas/loadbalancers/b1d9c47e-3a02-4f51-9c2a-7e1f0a4b6d33?cascade=true",
    );
  });

  it("always includes cascade=true — never a plain delete (Octavia 409s otherwise)", () => {
    expect(cascadeDeleteUrl("any-id")).toContain("?cascade=true");
  });

  it("URL-encodes the id", () => {
    expect(cascadeDeleteUrl("weird id/slash")).toBe(
      "/lbaas/loadbalancers/weird%20id%2Fslash?cascade=true",
    );
  });
});

describe("TLS constants", () => {
  it("defaults to Octavia's own default, not to everything it accepts", () => {
    expect(TLS_VERSION_DEFAULT).toEqual(["TLSv1.2", "TLSv1.3"]);
  });

  it("lists ALPN protocols in Octavia's own preference order", () => {
    expect(ALPN_PROTOCOL_VALUES).toEqual(["h2", "http/1.1", "http/1.0"]);
  });
});
