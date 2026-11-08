/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import { classifyNetworks, type ClassifiableNetwork } from "./network-classify";

/**
 * Neutron network classification for the attach picker.
 *
 *  - Project  = `!shared && !router:external`
 *  - Public   = `shared === true` (including shared-and-external)
 *  - External = `router:external && !shared` (FIP step only; in NEITHER attach group)
 */

interface Net extends ClassifiableNetwork {
  id: string;
}

const net = (
  id: string,
  shared: boolean,
  external: boolean,
): Net => ({ id, shared, "router:external": external });

describe("classifyNetworks", () => {
  it("classifies a project network (!shared && !external)", () => {
    const n = net("p", false, false);
    const { projectNets, publicNets, externalNets } = classifyNetworks([n]);
    expect(projectNets).toEqual([n]);
    expect(publicNets).toEqual([]);
    expect(externalNets).toEqual([]);
  });

  it("classifies a public network (shared)", () => {
    const n = net("pub", true, false);
    const { projectNets, publicNets, externalNets } = classifyNetworks([n]);
    expect(publicNets).toEqual([n]);
    expect(projectNets).toEqual([]);
    expect(externalNets).toEqual([]);
  });

  it("treats shared-and-external as Public (shared wins)", () => {
    const n = net("se", true, true);
    const { publicNets, externalNets, projectNets } = classifyNetworks([n]);
    expect(publicNets).toEqual([n]);
    expect(externalNets).toEqual([]);
    expect(projectNets).toEqual([]);
  });

  it("excludes pure-external (external && !shared) from BOTH attach groups", () => {
    const n = net("ext", false, true);
    const { projectNets, publicNets, externalNets } = classifyNetworks([n]);
    expect(externalNets).toEqual([n]);
    expect(projectNets).toEqual([]);
    expect(publicNets).toEqual([]);
  });

  it("reads the colon-key `router:external` correctly", () => {
    // A network with the colon key true and shared false must be external-only,
    // not project — proves the bracket key is read, not a camelCase alias.
    const n: Net = { id: "x", shared: false, "router:external": true };
    const { externalNets, projectNets } = classifyNetworks([n]);
    expect(externalNets).toEqual([n]);
    expect(projectNets).toEqual([]);
  });

  it("splits a mixed list into the three disjoint buckets", () => {
    const proj = net("proj", false, false);
    const pub = net("pub", true, false);
    const sharedExt = net("se", true, true);
    const ext = net("ext", false, true);
    const result = classifyNetworks([proj, pub, sharedExt, ext]);
    expect(result.projectNets).toEqual([proj]);
    expect(result.publicNets).toEqual([pub, sharedExt]);
    expect(result.externalNets).toEqual([ext]);
  });

  it("empty input → empty groups", () => {
    const { projectNets, publicNets, externalNets } = classifyNetworks([]);
    expect(projectNets).toEqual([]);
    expect(publicNets).toEqual([]);
    expect(externalNets).toEqual([]);
  });
});
