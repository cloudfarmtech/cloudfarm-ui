import { shortId } from "@/lib/format";
import type { StatusKind } from "@/components/patterns/status-indicator";

/**
 * port-model.ts — PURE model helpers shared by the ports list, detail, and
 * create surfaces: the row/detail types, the ports-specific status buckets,
 * and the `device_owner` → user-facing attachment translation.
 *
 * Side-effect-free and import-safe from Node (vitest).
 *
 * SPEC: `Port.device_owner` and `Port.status` in `src/lib/openstack/neutron.ts`
 * (ownership + status rules).
 */

/* --------------------------------- types ---------------------------------- */

export interface PortFixedIp {
  ip: string;
  subnetId: string;
  /** Resolved subnet name (api seam — undefined until joined via GET /subnets). */
  subnetName?: string;
}

export interface PortAddressPair {
  ip: string;
  mac?: string;
}

/** List-row projection of a Neutron port (from the enriched /extension/ports read). */
export interface PortRow {
  id: string;
  /** origin_data.name — may be empty; callers fall back to a short id. */
  name: string;
  networkId: string;
  networkName?: string;
  fixedIps: PortFixedIp[];
  status: string;
  adminStateUp: boolean;
  macAddress: string;
  /** Raw — NEVER rendered; drives the translated attachment + links only. */
  deviceOwner: string;
  /** Raw — NEVER rendered; used only to build the attachment link target. */
  deviceId: string;
  /** Enriched instance name for an instance-attached port (`isInstanceOwner`). */
  serverName?: string;
  /** Enriched router name for a router-attached port, from the batched
   *  `GET /v2.0/routers` join. Undefined when that read failed or the router is
   *  not visible to this project — the Attachment cell then names the router by
   *  its short id. */
  routerName?: string;
  securityGroups: string[];
  portSecurityEnabled: boolean;
  vnicType?: string;
  projectId?: string;
  tags: string[];
  description?: string;
  createdAt?: string;
  updatedAt?: string;
}

/** Detail projection — the row plus the fields only the detail page shows. */
export interface PortDetailView extends PortRow {
  allowedAddressPairs: PortAddressPair[];
  dnsName?: string;
  dnsDomain?: string;
  qosPolicyId?: string;
  revisionNumber?: number;
}

/**
 * What to CALL a port on screen: its name, or a short id when it is unnamed
 * (system ports and freshly created ports usually are). One helper so the
 * header, the toasts and the confirm dialogs all name the same port the same
 * way — a toast that says `00000000-1111-4222-8333-444444444444` while the page
 * says `00000000` reads as two different resources. Pure.
 */
export function portDisplayName(name: string | null | undefined, id: string): string {
  const n = (name ?? "").trim();
  if (n) return n;
  return shortId(id);
}

/* ------------------------------- status ----------------------------------- */

// Neutron port lifecycle statuses. NOTE: these are NOT Nova server statuses —
// do not reuse `statusBucket` from resource-config.tsx. `DOWN` is BENIGN
// (normal for an unattached or admin-down port) and must read neutral, never
// error-red. BUILD drives the transition auto-refresh, mirroring networks.
const PORT_STATUS: Record<string, { kind: StatusKind; label: string }> = {
  ACTIVE: { kind: "success", label: "Active" },
  DOWN: { kind: "neutral", label: "Down" },
  BUILD: { kind: "progress", label: "Building" },
  ERROR: { kind: "error", label: "Error" },
};

export interface PortStatusMeta {
  kind: StatusKind;
  label: string;
}

/**
 * Map a raw Neutron port status to a display bucket. `N/A` and any unmapped
 * value fall back to a neutral dot with the raw string preserved as the label
 * (never a lie about the state). Case-insensitive on the incoming status.
 */
export function portStatusMeta(status: string | null | undefined): PortStatusMeta {
  const raw = (status ?? "").trim();
  const mapped = PORT_STATUS[raw.toUpperCase()];
  if (mapped) return mapped;
  return { kind: "neutral", label: raw || "Unknown" };
}

/* ------------------------------ attachment -------------------------------- */

export type AttachmentClass =
  | "unattached"
  | "instance"
  | "router"
  | "system";

export interface Attachment {
  /** User-facing label — NEVER the raw device_owner token. */
  label: string;
  klass: AttachmentClass;
  /** True only for a truly unattached port (empty device_owner). */
  manageable: boolean;
  /** Where the "Go to …" affordance points, when the owner is navigable. */
  link?: { type: "instance" | "router"; id: string };
}

/**
 * Is this `device_owner` an INSTANCE attachment?
 *
 * Nova sets `device_owner = compute:<availability_zone>` (e.g. `compute:az1`),
 * not a fixed `compute:nova` — `compute:kuryr` is the one compute-prefixed owner
 * that is a container port instead. Exported because the ports HOOK has to
 * select exactly the same ports for its instance-name join as this module
 * translates as instances: the Attachment column names the resource, so a port
 * the join skipped would render a bare id. One predicate, so the two cannot
 * drift.
 */
export function isInstanceOwner(deviceOwner: string | null | undefined): boolean {
  const owner = (deviceOwner ?? "").trim();
  return owner.startsWith("compute:") && owner !== "compute:kuryr";
}

const ROUTER_INTERFACE_OWNERS = new Set([
  "network:router_interface",
  "network:router_interface_distributed",
  "network:router_ha_interface",
  "network:ha_router_replicated_interface",
]);

/**
 * A port that is a router's INTERNAL leg on a tenant network — the evidence that
 * a router reaches that network at all. Deliberately not `network:router_gateway`,
 * which is the router's EXTERNAL side and says nothing about what it routes for.
 * One predicate, so the attachment label above and the port-forwarding picker's
 * reachability rule cannot drift apart.
 */
export function isRouterInterfaceOwner(deviceOwner: string | null | undefined): boolean {
  return ROUTER_INTERFACE_OWNERS.has((deviceOwner ?? "").trim());
}

/**
 * Translate a port's `device_owner` (+ device id / enriched server name) into a
 * user-facing attachment. The raw token never appears in the result. Any
 * non-empty owner is "system" (read-only in this UI); router and instance
 * owners additionally carry a navigation link.
 */
export function attachmentOf(
  deviceOwner: string | null | undefined,
  deviceId: string | null | undefined,
  serverName: string | null | undefined,
): Attachment {
  const owner = (deviceOwner ?? "").trim();
  const id = (deviceId ?? "").trim();

  if (owner === "") {
    return { label: "Unattached", klass: "unattached", manageable: true };
  }

  // See `isInstanceOwner` for why this is not a `=== "compute:nova"` test.
  if (isInstanceOwner(owner)) {
    const label = serverName ? `Attached to ${serverName}` : "Attached to an instance";
    return {
      label,
      klass: "instance",
      manageable: false,
      link: id ? { type: "instance", id } : undefined,
    };
  }

  if (ROUTER_INTERFACE_OWNERS.has(owner)) {
    return { label: "Router interface", klass: "router", manageable: false, link: id ? { type: "router", id } : undefined };
  }
  if (owner === "network:router_gateway") {
    return { label: "Router gateway", klass: "router", manageable: false, link: id ? { type: "router", id } : undefined };
  }
  if (owner === "network:router_centralized_snat") {
    return { label: "Router SNAT", klass: "system", manageable: false };
  }

  const SYSTEM_LABELS: Record<string, string> = {
    "compute:kuryr": "Container port",
    "network:floatingip": "Floating IP",
    "network:floatingip_agent_gateway": "Floating IP gateway",
    "network:dhcp": "DHCP",
    "network:local_ip": "Local IP",
    "network:routed": "Routed",
    "network:distributed": "Routed",
    Octavia: "Load balancer",
  };
  const known = SYSTEM_LABELS[owner];
  return { label: known ?? "System-managed", klass: "system", manageable: false };
}

/**
 * What the Attachment CELL shows, and what its column sorts on.
 *
 * When a port is attached to something a reader can open, the cell names THAT
 * RESOURCE — "web-01", not "Attached to web-01" — because the row's subject is
 * already the port and the sentence form would repeat a relationship the column
 * header states. When the name did not resolve (a best-effort name join can
 * miss — the read failed, the resource is not visible to this project, or it
 * has no name) it falls back to the resource's SHORT ID, the console's one
 * spelling for an unnamed resource. A port with no navigable owner keeps the
 * translated class label — "Unattached", "DHCP", "Load balancer" — because
 * there is no resource to name.
 *
 * `attachmentOf`'s own `label` carries the sentence form that the filter facet,
 * the delete hints and the network-detail blockers read.
 */
export function attachmentDisplay(
  a: Attachment,
  deviceId: string | null | undefined,
  serverName?: string | null,
  routerName?: string | null,
): { text: string; named: boolean } {
  if (!a.link) return { text: a.label, named: true };
  const resolved = (a.link.type === "instance" ? serverName : routerName)?.trim();
  if (resolved) return { text: resolved, named: true };
  const id = (deviceId ?? a.link.id ?? "").trim();
  return { text: shortId(id), named: false };
}
