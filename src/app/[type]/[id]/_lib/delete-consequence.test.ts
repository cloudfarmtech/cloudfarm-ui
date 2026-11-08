import { describe, expect, it } from "vitest";

import { buildDeleteConsequence } from "./delete-consequence";

describe("buildDeleteConsequence", () => {
  it("says the boot disk is destroyed when it is set to delete", () => {
    const text = buildDeleteConsequence({
      bootVolumeDeleted: true,
      hasDataVolumes: false,
      floatingIp: null,
      floatingIpKnown: true,
    });
    expect(text).toContain("boot disk is deleted permanently");
    expect(text).toContain("cannot be undone");
  });

  it("says the boot disk survives when it is set to keep", () => {
    const text = buildDeleteConsequence({
      bootVolumeDeleted: false,
      hasDataVolumes: false,
      floatingIp: null,
      floatingIpKnown: true,
    });
    expect(text).not.toContain("boot disk is deleted permanently");
    expect(text).toMatch(/boot disk is set to keep|boot disk is preserved/i);
  });

  it("mentions data volumes only when the instance has some", () => {
    const withData = buildDeleteConsequence({
      bootVolumeDeleted: true,
      hasDataVolumes: true,
      floatingIp: null,
      floatingIpKnown: true,
    });
    const without = buildDeleteConsequence({
      bootVolumeDeleted: true,
      hasDataVolumes: false,
      floatingIp: null,
      floatingIpKnown: true,
    });
    expect(withData).toMatch(/data volumes/i);
    expect(without).not.toMatch(/data volumes/i);
  });

  it("warns that a floating IP stays allocated", () => {
    const text = buildDeleteConsequence({
      bootVolumeDeleted: true,
      hasDataVolumes: false,
      floatingIp: "203.0.113.10",
      floatingIpKnown: true,
    });
    expect(text).toContain("203.0.113.10");
    expect(text).toMatch(/stays allocated/i);
  });

  it("says nothing about a floating IP when the instance has none", () => {
    const text = buildDeleteConsequence({
      bootVolumeDeleted: true,
      hasDataVolumes: false,
      floatingIp: null,
      floatingIpKnown: true,
    });
    expect(text).not.toMatch(/stays allocated/i);
    expect(text).not.toContain("null");
  });

  it("falls back to the neutral wording when the disposition is unknown — asserts neither destruction nor preservation", () => {
    const text = buildDeleteConsequence({
      bootVolumeDeleted: undefined,
      hasDataVolumes: false,
      floatingIp: null,
      floatingIpKnown: true,
    });
    expect(text).not.toContain("boot disk is deleted permanently");
    expect(text).not.toMatch(/boot disk is set to keep|boot disk is preserved/i);
    expect(text).toContain("cannot be undone");
  });

  it("warns that an address may survive when the floating-IP read never landed", () => {
    const text = buildDeleteConsequence({
      bootVolumeDeleted: true,
      hasDataVolumes: false,
      floatingIp: null,
      floatingIpKnown: false,
    });
    // The consequence is stated, and where to check it — the operator is never
    // told the instance has no address on the strength of a read that failed.
    expect(text).toMatch(/stays allocated/i);
    expect(text).toMatch(/Floating IPs/);
    // But no address is invented, and none is claimed to exist.
    expect(text).not.toContain("null");
    expect(text).not.toMatch(/Its floating IP/);
  });

  it("does not name an address it could not read, even if one was passed", () => {
    const text = buildDeleteConsequence({
      bootVolumeDeleted: true,
      hasDataVolumes: false,
      floatingIp: "203.0.113.10",
      floatingIpKnown: false,
    });
    expect(text).not.toContain("203.0.113.10");
    expect(text).toMatch(/stays allocated/i);
  });
});
