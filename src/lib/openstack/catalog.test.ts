/**
 * @vitest-environment node
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

import { hasService, serviceBase, swiftBase, troveBase } from "./catalog";

// catalog.ts reads getCatalog()/getSession() from @/lib/auth (localStorage /
// sessionStorage). Mock the module so tests run without a real browser
// environment.
vi.mock("@/lib/auth", () => ({
  getCatalog: vi.fn(),
  getSession: vi.fn(),
}));

import { getCatalog, getSession } from "@/lib/auth";
const getCatalogMock = vi.mocked(getCatalog);
const getSessionMock = vi.mocked(getSession);

// ---------------------------------------------------------------------------
// serviceBase — catalog present
// ---------------------------------------------------------------------------
describe("serviceBase", () => {
  beforeEach(() => {
    getCatalogMock.mockReset();
  });

  it("returns versioned base URL from catalog", () => {
    getCatalogMock.mockReturnValue({
      nova: "/api/openstack/RegionOne/nova",
      glance: "/api/openstack/RegionOne/glance",
      neutron: "/api/openstack/RegionOne/neutron",
      cinder: "/api/openstack/RegionOne/cinder",
    });

    expect(serviceBase("nova")).toBe("/api/openstack/RegionOne/nova/v2.1");
    expect(serviceBase("glance")).toBe("/api/openstack/RegionOne/glance/v2");
    expect(serviceBase("neutron")).toBe("/api/openstack/RegionOne/neutron/v2.0");
    expect(serviceBase("cinder")).toBe("/api/openstack/RegionOne/cinder/v3");
  });

  it("throws when catalog is null", () => {
    getCatalogMock.mockReturnValue(null);
    expect(() => serviceBase("nova")).toThrow(/nova/);
  });

  it("throws when the requested service is missing from catalog", () => {
    getCatalogMock.mockReturnValue({ glance: "/api/openstack/RegionOne/glance" });
    expect(() => serviceBase("nova")).toThrow(/nova/);
  });
});

// ---------------------------------------------------------------------------
// troveBase — the one service whose base needs the project id appended
// ---------------------------------------------------------------------------
describe("troveBase", () => {
  beforeEach(() => {
    getCatalogMock.mockReset();
    getSessionMock.mockReset();
  });

  it("appends the active project id after the versioned base", () => {
    getCatalogMock.mockReturnValue({ trove: "/api/openstack/RegionOne/trove" });
    getSessionMock.mockReturnValue({
      project: { id: "9f2c1e", name: "demo", domain: { id: "default", name: "Default" } },
    } as ReturnType<typeof getSession>);

    expect(troveBase()).toBe("/api/openstack/RegionOne/trove/v1.0/9f2c1e");
  });

  it("throws when there is no active session/project", () => {
    getCatalogMock.mockReturnValue({ trove: "/api/openstack/RegionOne/trove" });
    getSessionMock.mockReturnValue(null);
    expect(() => troveBase()).toThrow(/project/i);
  });

  it("throws when the catalog has no trove entry", () => {
    getCatalogMock.mockReturnValue({});
    getSessionMock.mockReturnValue({
      project: { id: "9f2c1e", name: "demo", domain: { id: "default", name: "Default" } },
    } as ReturnType<typeof getSession>);
    expect(() => troveBase()).toThrow(/trove/);
  });
});

// ---------------------------------------------------------------------------
// swiftBase — the SECOND project-in-path service. The Swift account IS the
// project, spelled `AUTH_<project_id>`, and the `AUTH_` prefix is part of the
// account name rather than its own path segment (the one shape difference from
// troveBase).
// ---------------------------------------------------------------------------
describe("swiftBase", () => {
  beforeEach(() => {
    getCatalogMock.mockReset();
    getSessionMock.mockReset();
  });

  it("appends AUTH_<project id> after the versioned base", () => {
    getCatalogMock.mockReturnValue({ swift: "/api/openstack/RegionOne/swift" });
    getSessionMock.mockReturnValue({
      project: { id: "9f2c1e", name: "demo", domain: { id: "default", name: "Default" } },
    } as ReturnType<typeof getSession>);

    expect(swiftBase()).toBe("/api/openstack/RegionOne/swift/v1/AUTH_9f2c1e");
  });

  it("throws when there is no active session/project", () => {
    getCatalogMock.mockReturnValue({ swift: "/api/openstack/RegionOne/swift" });
    getSessionMock.mockReturnValue(null);
    expect(() => swiftBase()).toThrow(/project/i);
  });

  it("throws when the catalog has no swift entry", () => {
    getCatalogMock.mockReturnValue({});
    getSessionMock.mockReturnValue({
      project: { id: "9f2c1e", name: "demo", domain: { id: "default", name: "Default" } },
    } as ReturnType<typeof getSession>);
    expect(() => swiftBase()).toThrow(/swift/);
  });
});

// ---------------------------------------------------------------------------
// hasService — the explicit catalog probe behind the ratified non-retryable
// `unavailable` list state. It must answer ONLY "is this service deployed
// here", because the error-shape heuristic it replaces could not: troveBase()
// throws the same code-less Error for a missing catalog entry AND for a
// project-less session, so `fault.code == null` conflated the two.
// ---------------------------------------------------------------------------
describe("hasService", () => {
  beforeEach(() => {
    getCatalogMock.mockReset();
    getSessionMock.mockReset();
  });

  it("is true when the service is in the catalog", () => {
    getCatalogMock.mockReturnValue({ trove: "/api/openstack/RegionOne/trove" });
    expect(hasService("trove")).toBe(true);
  });

  it("is false when the catalog loaded without that service", () => {
    getCatalogMock.mockReturnValue({ nova: "/api/openstack/RegionOne/nova" });
    expect(hasService("trove")).toBe(false);
    expect(hasService("octavia")).toBe(false);
    expect(hasService("magnum")).toBe(false);
    // Object storage is optional — a region without RGW must read as absent so
    // /buckets renders the non-retryable `unavailable` state.
    expect(hasService("swift")).toBe(false);
  });

  it("is false when no catalog has loaded at all", () => {
    getCatalogMock.mockReturnValue(null);
    expect(hasService("magnum")).toBe(false);
  });

  // A deployed service with no active project must still read as PRESENT, so
  // the screen shows the retryable error rather than claiming "not available in
  // this region".
  it("stays true for a deployed service even with no active project", () => {
    getCatalogMock.mockReturnValue({ trove: "/api/openstack/RegionOne/trove" });
    getSessionMock.mockReturnValue(null);
    expect(hasService("trove")).toBe(true);
    expect(() => troveBase()).toThrow();
  });
});
