/**
 * catalog.ts — OpenStack service-catalog resolver.
 *
 * Reads the service catalog persisted by auth.ts (from GET /api/v1/profile)
 * and resolves versioned base URLs for individual OpenStack services.
 *
 * Usage:
 *   import { serviceBase } from "@/lib/openstack/catalog";
 *   const base = serviceBase("nova"); // e.g. "/api/openstack/RegionOne/nova/v2.1"
 *   authFetch(`${base}/servers`, options);
 */

import { getCatalog, getSession } from "@/lib/auth";

/** Service name union — expand when new services are needed. */
export type ServiceName =
  | "nova"
  | "glance"
  | "neutron"
  | "cinder"
  | "keystone"
  | "octavia"
  | "magnum"
  | "trove"
  | "swift"
  | "barbican";

/** API version for each OpenStack service. */
const VERSION: Record<ServiceName, string> = {
  nova: "v2.1",
  glance: "v2",
  neutron: "v2.0",
  cinder: "v3",
  // Identity service. skyline maps catalog service_type "identity" → "keystone"
  // (config.openstack.service_mapping); the proxied base is /api/openstack/<region>/keystone.
  keystone: "v3",
  // Load-balancer service (Octavia). skyline maps catalog service_type
  // "load-balancer" → catalog key "octavia" (skyline_apiserver/config/openstack.py
  // service_mapping: `"load-balancer": "octavia"` — the SAME direction as
  // "identity" → "keystone" above), so the proxied base is
  // /api/openstack/<region>/octavia, and Octavia's LBaaS v2 API already carries
  // its own "v2" segment before "/lbaas/..." (`serviceBase("octavia")` + "/lbaas/…").
  octavia: "v2",
  // Magnum service (container-infra). skyline maps catalog service_type
  // "container-infra" → catalog key "magnum" (same pattern as octavia),
  // so the proxied base is /api/openstack/<region>/magnum/v1.
  magnum: "v1",
  // Managed database service (Trove). v1.0 is the only version Trove has ever
  // shipped — there are no microversions to negotiate. Unlike every other
  // service here, Trove's own router has NO project-less route: every path is
  // `/{tenant_id}/...`, and the skyline proxy strips that segment along with
  // the version (`generate_nginx.py` collapses the whole `/v1.0/%(tenant_id)s`
  // catalog suffix to the service root). `serviceBase("trove")` therefore
  // returns the version-only base; callers MUST append the project id
  // themselves — use `troveBase()` in `trove.ts`, never `serviceBase("trove")`
  // directly. Omitting the project segment doesn't 404, it 403s (Trove parses
  // the next path token as the tenant id and the policy check denies it).
  trove: "v1.0",
  // Object storage (Ceph RADOS Gateway, spoken to over the Swift API). skyline
  // maps catalog service_type "object-store" → catalog key "swift"
  // (skyline_apiserver/config/openstack.py service_mapping), so the proxied
  // base is /api/openstack/<region>/swift.
  //
  // The SECOND service, after Trove, whose base is not just `${catalog}/
  // ${version}`: every Swift path is `/v1/AUTH_{project_id}/...`. The catalog
  // endpoint is templated (`.../swift/v1/AUTH_%(tenant_id)s`), so
  // `generate_nginx.py` strips BOTH the `AUTH_…` segment and the version
  // (its `*[%$](*_id)s` branch takes `parents[1]`), leaving the proxy rooted at
  // the service itself. Callers therefore append version + account themselves —
  // use `swiftBase()` below, never `serviceBase("swift")` directly.
  swift: "v1",
  // Key manager (Barbican). skyline maps catalog service_type "key-manager" →
  // catalog key "barbican" (skyline_apiserver/config/openstack.py
  // service_mapping), so the proxied base is /api/openstack/<region>/barbican.
  //
  // Back in the ORDINARY family, after Trove and Swift: the catalog endpoint is
  // the bare service root (e.g. `https://…:9311/v1/`) with no `%(tenant_id)s`
  // template, so `generate_nginx.py` strips only the version and callers append
  // it here. There is no project segment anywhere in a Barbican path — the
  // token's scope alone selects the project. `serviceBase("barbican")` is
  // therefore the whole story; no `barbicanBase()` helper exists or is needed.
  //
  // OPTIONAL service, like Swift: probe `hasService("barbican")` before calling
  // this on a render path, so a region without a key manager gets the
  // non-retryable `unavailable` state instead of a retry that cannot succeed.
  barbican: "v1",
} as const;

/**
 * Return the versioned base URL for an OpenStack service.
 *
 * Reads the service catalog from localStorage (auth.ts → `getCatalog()`).
 * The catalog values are already in proxied form:
 *   e.g. `{ nova: "/api/openstack/RegionOne/nova" }`
 *
 * Returns: `${catalog[svc]}/${VERSION[svc]}`
 *   e.g. "/api/openstack/RegionOne/nova/v2.1"
 *
 * Throws a descriptive Error when:
 *   - The catalog has not been loaded yet (user not authenticated).
 *   - The requested service is absent from the catalog.
 */
export function serviceBase(svc: ServiceName): string {
  const cat = getCatalog();
  if (!cat?.[svc]) {
    throw new Error(
      `No ${svc} endpoint in catalog — ensure the user is authenticated and ` +
        `the service catalog has been loaded via GET /api/v1/profile.`,
    );
  }
  return `${cat[svc]}/${VERSION[svc]}`;
}

/**
 * Is this service deployed in the current region?
 *
 * The explicit catalog probe a list screen needs before it may claim the
 * ratified non-retryable `unavailable` state. `serviceBase()`/`troveBase()`
 * throw the same code-less Error for an absent service AND for a session with
 * no active project, so branching on the error's shape tells the two apart by
 * luck; this reads the catalog directly and answers only the first question.
 *
 * `false` means the catalog loaded and has no entry for `svc`. An unloaded
 * catalog (not authenticated yet) also returns `false`, so callers pair this
 * with their query's own error state rather than treating it as a route guard.
 */
export function hasService(svc: ServiceName): boolean {
  return Boolean(getCatalog()?.[svc]);
}

/**
 * Trove's project-aware base URL — the one service whose base isn't just
 * `${catalog}/${version}` (see the `trove` entry in `VERSION` above). Every
 * Trove path is `/v1.0/{project_id}/...`; this appends the active project id
 * from the stored session on top of `serviceBase("trove")`.
 *
 * Throws when the catalog has no `trove` entry (same contract as
 * `serviceBase()`) or when there is no active session/project — a caller
 * hitting this path without an authenticated, project-scoped session is a
 * bug, not a recoverable state.
 */
export function troveBase(): string {
  const projectId = getSession()?.project.id;
  if (!projectId) {
    throw new Error("No active project — Trove requires a project-scoped session.");
  }
  return `${serviceBase("trove")}/${projectId}`;
}

/**
 * Swift's account base URL — `${serviceBase("swift")}/AUTH_${projectId}`.
 *
 * The Swift "account" IS the project, addressed in the path as
 * `AUTH_<project_id>`; every container (bucket) and object path hangs off it.
 * Same project-in-path family as `troveBase()` above, with one difference: the
 * `AUTH_` prefix is part of the account name, not a separate segment.
 *
 * Throws when the catalog has no `swift` entry (same contract as
 * `serviceBase()`) or when there is no active session/project. Object storage
 * is an OPTIONAL service — probe `hasService("swift")` before calling this on a
 * render path, so an undeployed region gets the non-retryable `unavailable`
 * state instead of a retry that cannot succeed.
 */
export function swiftBase(): string {
  const projectId = getSession()?.project.id;
  if (!projectId) {
    throw new Error(
      "No active project — object storage requires a project-scoped session.",
    );
  }
  return `${serviceBase("swift")}/AUTH_${projectId}`;
}
