"use client";

import { RouterIcon } from "@/components/icons";
import { StatusIndicator, type StatusKind } from "@/components/patterns/status-indicator";
import { MissDash, ValueBoolean } from "@/components/patterns/ValueCell";

import {
  AvailabilityZonesCell,
  CountCell,
  ExternalGatewayCell,
  RouterAdminStateCell,
  RouterNameCell,
} from "./router-cells";
import { CopyCell } from "./cells";
import { ListLoading } from "./states";
import { ROUTERS_LOADING } from "./list-loading-columns";
// Imported directly from `@/lib/format` (not `./resource-config`, which
// re-exports it) so this module has no dependency on `resource-config.tsx` —
// `resource-config.tsx` registers `routersConfig` in `RESOURCE_CONFIGS`, which
// would otherwise be a circular import between the two files.
import { shortId } from "@/lib/format";
import type {
  FilterFieldConfig,
  ListColumnOf,
} from "./_lib/list-config";
import type { GenericResourceConfig } from "./_lib/list-adapter";
import { useRouterListController } from "./router-list-controller";

/* --------------------------------- status --------------------------------- */

// Neutron router lifecycle statuses (Neutron L3). ACTIVE/DOWN/ERROR are the
// values neutron returns for a router; BUILD covers the just-created transition
// (drives the list auto-refresh). Unknown keys fall back to a neutral chip with
// the raw label so the cell never hides an unexpected state.
interface StatusPresentation {
  kind: StatusKind;
  label: string;
}

const ROUTER_STATUS: Record<string, StatusPresentation> = {
  ACTIVE: { kind: "success", label: "Active" },
  BUILD: { kind: "progress", label: "Building" },
  DOWN: { kind: "neutral", label: "Down" },
  ERROR: { kind: "error", label: "Error" },
};

export function routerStatusLabel(status: string): string {
  return ROUTER_STATUS[status]?.label ?? status;
}

export function RouterStatusCell({ status }: { status: string }) {
  const present = ROUTER_STATUS[status] ?? { kind: "neutral" as const, label: status };
  return <StatusIndicator kind={present.kind} label={present.label} size="sm" />;
}

/* ---------------------------------- types --------------------------------- */

/** A subnet attached to the router (router_interface port). Drives the
 *  Interfaces count column + the delete pre-flight; the live mapping reads the
 *  Neutron ports where device_id === router.id. */
export interface RouterInterface {
  /** Router-interface port id. */
  portId: string;
  /** Attached subnet id (used by the Add-interface picker to exclude it). */
  subnetId?: string;
  subnetName: string;
  cidr: string;
  networkName: string;
  networkId: string;
  fixedIp: string;
  portStatus: "ACTIVE" | "DOWN" | "ERROR";
  adminStateUp: boolean;
}

/** A floating IP routed via this router. Read-only cross-link + delete blocker. */
export interface RouterFloatingIp {
  id: string;
  floatingIp: string;
  fixedIp: string;
  /** Associated instance display name (or "—"). */
  instance: string;
  /** Detail-page id for the associated instance; null → no link. */
  instanceId: string | null;
  /** The Neutron port this floating IP is bound to, or null when unassociated.
   *  Neutron returns `port_id` on every floating IP, so the detail table's Port
   *  column shows and cross-links it rather than rendering a permanent dash. */
  portId: string | null;
}

/** A static (extra) route on the router. */
export interface RouterStaticRoute {
  destination: string;
  nextHop: string;
}

/** The router's external gateway, or null when none is set. */
export interface RouterGateway {
  networkId: string;
  networkName: string;
  snat: boolean;
  /** External fixed IPs assigned on the gateway port. */
  fixedIps: string[];
}

export interface RouterRow {
  id: string;
  name: string;
  status: string;
  admin_state_up: boolean;
  /** External gateway, or null. Drives the External gateway + SNAT columns. */
  gateway: RouterGateway | null;
  /** Attached subnets (router_interface ports). */
  interfaces: RouterInterface[];
  /** Static (extra) routes. */
  routes: RouterStaticRoute[];
  /** Floating IPs routed via this router (delete blocker). */
  floatingIps: RouterFloatingIp[];
  availabilityZones?: string[];
  description?: string;
  tags?: string[];
  /** Owning project (admin-only column). */
  project?: { name: string; id: string };
}

export type ListColumn = ListColumnOf<RouterRow>;

// RouterResourceConfig is the generic adapter surface
// (`GenericResourceConfig<Row>`, see `_lib/list-adapter.ts`).
export type { GenericResourceConfig } from "./_lib/list-adapter";
export type RouterResourceConfig = GenericResourceConfig<RouterRow>;

/* --------------------------------- helpers -------------------------------- */

/**
 * Resolve the router's external-network display name, or null when no gateway is
 * set. `extNetNameById` joins the gateway's external_network_id to a friendly
 * name (Neutron returns only the id on the router); the row may already carry
 * the resolved name, so the map is consulted first and the carried name is the
 * fallback. Pure.
 */
export function externalGatewayName(
  router: Pick<RouterRow, "gateway">,
  extNetNameById: Record<string, string> = {},
): string | null {
  const gw = router.gateway;
  if (!gw) return null;
  return extNetNameById[gw.networkId] ?? gw.networkName ?? null;
}

/**
 * Count a router's interfaces by grouping the project's ports on `device_id`
 * (Neutron sets device_id = router id on each router_interface port). The
 * placeholder rows carry a pre-grouped `interfaces` array instead. Pure.
 */
export function routerInterfaceCount(
  ports: Array<{ deviceId: string | null }>,
  routerId: string,
): number {
  return ports.reduce((n, p) => (p.deviceId === routerId ? n + 1 : n), 0);
}

/* --------------------------------- columns -------------------------------- */
// Default visible: Name · Status · Admin state · External gateway.
// Optional (column popover, hidden): SNAT · Interfaces · Static Routes · Availability
// zones · ID. Project is inserted (default) only for admin sessions.
// Name + Status are locked (always shown).

const columns: ListColumn[] = [
  {
    key: "name",
    header: "Name",
    colClass: "locked",
    sortable: true,
    sortAccessor: (r) => r.name,
    cell: (r) => <RouterNameCell row={r} />,
  },
  {
    key: "status",
    header: "Status",
    colClass: "locked",
    sortable: true,
    sortAccessor: (r) => routerStatusLabel(r.status),
    cell: (r) => <RouterStatusCell status={r.status} />,
  },
  {
    key: "admin_state_up",
    header: "Admin State",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => (r.admin_state_up ? "0" : "1"),
    cell: (r) => <RouterAdminStateCell up={r.admin_state_up} />,
  },
  {
    key: "gateway",
    header: "External Gateway",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => externalGatewayName(r) ?? "",
    cell: (r) => <ExternalGatewayCell gateway={r.gateway} />,
  },
  {
    key: "snat",
    header: "SNAT",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => (r.gateway ? (r.gateway.snat ? "1" : "0") : "-"),
    // SNAT is operator-set, so it renders through the shared boolean-text path,
    // never a status dot.
    cell: (r) => (r.gateway ? <ValueBoolean value={r.gateway.snat} /> : <MissDash />),
  },
  {
    key: "interfaces",
    header: "Interfaces",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.interfaces.length,
    cell: (r) => <CountCell count={r.interfaces.length} />,
    // The chip carries a short label and no `title`: "ports join" is a
    // transport-layer term that user-facing copy avoids
    // (`docs/UI-CONVENTIONS.md`, "Copy, casing and terminology").
    hint: { label: "join" },
  },
  {
    key: "routes",
    header: "Static Routes",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.routes.length,
    cell: (r) => <CountCell count={r.routes.length} />,
  },
  {
    key: "availabilityZones",
    header: "Availability Zone",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => (r.availabilityZones ?? []).join(", "),
    cell: (r) => <AvailabilityZonesCell values={r.availabilityZones} />,
  },
  {
    key: "id",
    header: "ID",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.id,
    cell: (r) => <CopyCell value={r.id} display={shortId(r.id)} label="ID" muted />,
  },
];

/**
 * Admin-only Project column, inserted (default-visible) right after External
 * gateway. The generic's `config.columns` is a static array with no
 * admin/session awareness, so `RouterListView` (which already resolves the
 * admin flag for the create dialog) builds the admin variant of the config by
 * splicing this column in via this helper.
 */
export function withProjectColumn(cols: ListColumn[]): ListColumn[] {
  const next = [...cols];
  const projectCol: ListColumn = {
    key: "project",
    header: "Project",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => r.project?.name ?? "",
    cell: (r) => (
      <span className="inline-flex min-w-0 flex-wrap items-center gap-[var(--space-2)]">
        <span className="text-[length:var(--fs-sm)] text-[var(--text-heading)]">{r.project?.name ?? "—"}</span>
        {r.project?.id ? <span className="font-mono text-[length:var(--fs-xs)] text-[var(--text-muted)]">{r.project.id}</span> : null}
      </span>
    ),
  };
  const at = next.findIndex((c) => c.key === "gateway");
  next.splice(at + 1, 0, projectCol);
  return next;
}

// The row accessor `applyFilterTokens` reads through `FilterFieldConfig.getValue`
// (`_lib/list-logic.ts` `fieldAccessor`). It covers the five fields wired into
// `filterFields` below; there is no `availabilityZones` filter field, so no
// branch for it.
function rowField(r: RouterRow, key: string): string {
  switch (key) {
    case "name":
      return r.name;
    case "id":
      return r.id;
    case "status":
      return r.status;
    case "admin_state_up":
      return String(r.admin_state_up);
    case "gateway":
      return r.gateway ? "has" : "none";
    default:
      return "";
  }
}

const filterFields: FilterFieldConfig<RouterRow>[] = [
  { key: "name", label: "Name", freeText: true, getValue: (r) => rowField(r, "name") },
  { key: "id", label: "ID", freeText: true, getValue: (r) => rowField(r, "id") },
  {
    key: "status",
    label: "Status",
    getValue: (r) => rowField(r, "status"),
    options: [
      { value: "ACTIVE", label: "Active" },
      { value: "BUILD", label: "Building" },
      { value: "DOWN", label: "Down" },
      { value: "ERROR", label: "Error" },
    ],
  },
  {
    key: "admin_state_up",
    label: "Admin State",
    getValue: (r) => rowField(r, "admin_state_up"),
    options: [
      { value: "true", label: "Enabled" },
      { value: "false", label: "Disabled" },
    ],
  },
  {
    key: "gateway",
    label: "External Gateway",
    getValue: (r) => rowField(r, "gateway"),
    options: [
      { value: "has", label: "Has gateway" },
      { value: "none", label: "No gateway" },
    ],
  },
];

/* ------------------------------ placeholder data -------------------------- */

// Placeholder rows (8 routers) cover every status (ACTIVE/DOWN/ERROR + a BUILD),
// admin up/down, gateway-set vs no-gateway, SNAT on/off/none, varying
// interface/route counts, and every delete-blocker combination (FIP-blocked,
// interface-blocked, build-blocked, and clear with/without a gateway). The live
// list comes from the Neutron router list plus parallel ports / floating-ips
// pre-flight reads.
const placeholderRows: RouterRow[] = [
  {
    id: "a1f7c93e-2b04-4f51-9c2a-7e1f0a4b6d33",
    name: "prod-router",
    status: "ACTIVE",
    admin_state_up: true,
    gateway: { networkId: "ext-public", networkName: "ext-public", snat: true, fixedIps: ["203.0.113.4", "2001:db8:1::4"] },
    interfaces: [
      { portId: "if-1", subnetName: "prod-web", cidr: "10.20.0.0/24", networkName: "prod-net", networkId: "prod-net", fixedIp: "10.20.0.1", portStatus: "ACTIVE", adminStateUp: true },
      { portId: "if-2", subnetName: "prod-app", cidr: "10.20.10.0/24", networkName: "prod-net", networkId: "prod-net", fixedIp: "10.20.10.1", portStatus: "ACTIVE", adminStateUp: true },
      { portId: "if-3", subnetName: "prod-db", cidr: "10.20.20.0/24", networkName: "prod-net", networkId: "prod-net", fixedIp: "10.20.20.1", portStatus: "ACTIVE", adminStateUp: true },
    ],
    routes: [
      { destination: "10.50.0.0/16", nextHop: "10.20.0.5" },
      { destination: "172.16.0.0/12", nextHop: "10.20.10.5" },
    ],
    floatingIps: [
      { id: "fip-1", floatingIp: "203.0.113.30", fixedIp: "10.20.0.21", instance: "prod-web-vm-1", instanceId: "a3f9c21e-7b04", portId: null },
      { id: "fip-2", floatingIp: "203.0.113.31", fixedIp: "10.20.10.22", instance: "prod-app-vm-1", instanceId: "b7d29f04-2e5c", portId: null },
    ],
    availabilityZones: ["fra1-a"],
    description: "Primary L3 router for the EU production tier.",
    tags: ["production", "eu", "edge"],
    project: { name: "platform-team", id: "00000000-cccc-4ddd-8eee-000000000001" },
  },
  {
    id: "5c220a31-7d18-4b4c-9d5e-1a2b3c4d5e61",
    name: "edge-router",
    status: "ACTIVE",
    admin_state_up: true,
    gateway: { networkId: "ext-public", networkName: "ext-public", snat: true, fixedIps: ["203.0.113.7"] },
    interfaces: [
      { portId: "if-4", subnetName: "edge-a", cidr: "10.30.0.0/24", networkName: "edge-net", networkId: "edge-net", fixedIp: "10.30.0.1", portStatus: "ACTIVE", adminStateUp: true },
      { portId: "if-5", subnetName: "edge-b", cidr: "10.30.10.0/24", networkName: "edge-net", networkId: "edge-net", fixedIp: "10.30.10.1", portStatus: "ACTIVE", adminStateUp: true },
    ],
    routes: [],
    floatingIps: [],
    availabilityZones: ["fra1-a"],
    description: "Edge ingress router.",
    tags: ["edge"],
    project: { name: "platform-team", id: "00000000-cccc-4ddd-8eee-000000000001" },
  },
  {
    id: "b8e10a92-3a4b-4c5d-8e6f-2b3c4d5e6f72",
    name: "staging-router",
    status: "ACTIVE",
    admin_state_up: true,
    gateway: { networkId: "ext-staging", networkName: "ext-staging", snat: false, fixedIps: ["198.51.100.9"] },
    interfaces: [
      { portId: "if-6", subnetName: "staging-a", cidr: "10.40.0.0/24", networkName: "staging-net", networkId: "staging-net", fixedIp: "10.40.0.1", portStatus: "ACTIVE", adminStateUp: true },
    ],
    routes: [{ destination: "10.60.0.0/16", nextHop: "10.40.0.5" }],
    floatingIps: [],
    availabilityZones: ["fra1-b"],
    description: "Staging tier router.",
    tags: ["staging"],
    project: { name: "platform-team", id: "00000000-cccc-4ddd-8eee-000000000001" },
  },
  {
    id: "d4a03f57-4b5c-4d6e-9f7a-3c4d5e6f7a83",
    name: "dev-router",
    status: "DOWN",
    admin_state_up: false,
    gateway: null,
    interfaces: [
      { portId: "if-7", subnetName: "dev-a", cidr: "10.70.0.0/24", networkName: "dev-net", networkId: "dev-net", fixedIp: "10.70.0.1", portStatus: "DOWN", adminStateUp: false },
    ],
    routes: [],
    floatingIps: [],
    availabilityZones: ["fra1-b"],
    description: "Developer sandbox router.",
    tags: ["dev"],
    project: { name: "platform-team", id: "00000000-cccc-4ddd-8eee-000000000001" },
  },
  {
    id: "e9b31c44-5c6d-4e7f-8a8b-4d5e6f7a8b94",
    name: "mgmt-router",
    status: "ACTIVE",
    admin_state_up: true,
    gateway: { networkId: "ext-public", networkName: "ext-public", snat: true, fixedIps: ["203.0.113.11"] },
    interfaces: [],
    routes: [],
    floatingIps: [],
    availabilityZones: ["fra1-a"],
    description: "Management-plane router.",
    tags: ["mgmt"],
    project: { name: "platform-team", id: "00000000-cccc-4ddd-8eee-000000000001" },
  },
  {
    id: "f2c88e61-6d7e-4f8a-9b9c-5e6f7a8b9ca5",
    name: "dmz-router",
    status: "ACTIVE",
    admin_state_up: true,
    gateway: { networkId: "ext-dmz", networkName: "ext-dmz", snat: true, fixedIps: ["203.0.113.20"] },
    interfaces: [
      { portId: "if-8", subnetName: "dmz-a", cidr: "10.80.0.0/24", networkName: "dmz-net", networkId: "dmz-net", fixedIp: "10.80.0.1", portStatus: "ACTIVE", adminStateUp: true },
      { portId: "if-9", subnetName: "dmz-b", cidr: "10.80.10.0/24", networkName: "dmz-net", networkId: "dmz-net", fixedIp: "10.80.10.1", portStatus: "ACTIVE", adminStateUp: true },
    ],
    routes: [
      { destination: "192.168.0.0/16", nextHop: "10.80.0.254" },
      { destination: "100.64.0.0/10", nextHop: "10.80.0.253" },
      { destination: "10.90.0.0/16", nextHop: "10.80.10.5" },
    ],
    floatingIps: [],
    availabilityZones: ["fra1-c"],
    description: "DMZ perimeter router.",
    tags: ["dmz"],
    project: { name: "platform-team", id: "00000000-cccc-4ddd-8eee-000000000001" },
  },
  {
    id: "0b513e8a-7c1d-4a90-9e2f-6d4f3a5b9c47",
    name: "legacy-router",
    status: "ERROR",
    admin_state_up: false,
    gateway: null,
    interfaces: [],
    routes: [],
    floatingIps: [],
    availabilityZones: ["fra1-c"],
    description: "Legacy router pending decommission.",
    tags: ["legacy"],
    project: { name: "platform-team", id: "00000000-cccc-4ddd-8eee-000000000001" },
  },
  {
    id: "c3f17c20-8e2a-4b71-9c3d-7e5a4b6c0d58",
    name: "new-router",
    status: "BUILD",
    admin_state_up: true,
    gateway: null,
    interfaces: [],
    routes: [],
    floatingIps: [],
    availabilityZones: ["fra1-a"],
    description: "",
    tags: [],
    project: { name: "platform-team", id: "00000000-cccc-4ddd-8eee-000000000001" },
  },
];

/* ------------------------------- config map ------------------------------- */

// The `interfaces`/`routes` sortAccessors return numbers (`.length`); every
// other column returns a string (including the "0"/"1" string-literal
// sortAccessors on admin_state_up/snat, which are NOT numeric). The generic's
// `orderRows` only compares numerically for keys listed here — omitting one
// silently falls back to lexicographic string compare.
const numericSortKeys = ["interfaces", "routes"];

export const routersConfig: RouterResourceConfig = {
  type: "routers",
  apiResource: "routers",
  apiPath: "/extension/routers",
  title: "Routers",
  subtitle:
    "Virtual routers that connect your subnets to each other and to external networks.",
  icon: RouterIcon,
  // No `createHref` — Create Router opens `CreateRouterDialog`, not a route.
  // `RouterListView` supplies `headerActions` (+ `renderEmpty`'s CTA) bound to
  // its own `createOpen` state, since it already owns the `admin` flag the
  // dialog needs and the two share nothing else project-static configs can
  // hold.
  createLabel: "Create Router",
  filterPlaceholder: "Filter by any field — name, status, gateway, AZ…",
  emptyTitle: "No routers yet",
  emptyMessage:
    "A router connects your subnets to each other and to external networks. Create one to give instances a route off their network.",
  emptyFilteredText: "No routers match your filters",
  errorServiceLabel: "networking",
  filterFields,
  columns,
  placeholderRows,
  numericSortKeys,
  storageKey: "cf-routers-colvis",
  colvisTitleId: "cf-router-colvis-title",
  columnStorageKey: "cf-routers-cols",
  density: "compact",
  refreshMessage: "Showing the latest routers.",
  useController: useRouterListController,
  renderLoading: () => <ListLoading {...ROUTERS_LOADING} />,
};
