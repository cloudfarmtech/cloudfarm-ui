"use client";

import { NetworkIcon } from "@/components/icons";
import { StatusIndicator, type StatusKind } from "@/components/patterns/status-indicator";
import { shortId } from "@/lib/format";

import {
  AdminStateCell,
  AvailabilityZonesCell,
  NameCell,
  NetworkTypeCell,
  SubnetCountCell,
  VisibilityCell,
} from "./network-cells";
import { CopyCell } from "./cells";
import { ListLoading } from "./states";
import { NETWORKS_LOADING } from "./list-loading-columns";
import type {
  FilterFieldConfig,
  ListColumnOf,
} from "./_lib/list-config";
import type { GenericResourceConfig } from "./_lib/list-adapter";

/* --------------------------------- status --------------------------------- */

// Neutron network lifecycle statuses. ACTIVE/DOWN/BUILD/ERROR are the values
// returned by neutron.list_networks(); BUILD drives the transition auto-refresh.
// Unknown keys fall back to a neutral chip with the raw label so the cell never hides an
// unexpected state.
interface StatusPresentation {
  kind: StatusKind;
  label: string;
}

const NETWORK_STATUS: Record<string, StatusPresentation> = {
  ACTIVE: { kind: "success", label: "Active" },
  BUILD: { kind: "progress", label: "Building" },
  DOWN: { kind: "neutral", label: "Down" },
  ERROR: { kind: "error", label: "Error" },
};

export function networkStatusLabel(status: string): string {
  return NETWORK_STATUS[status]?.label ?? status;
}

export function NetworkStatusCell({ status }: { status: string }) {
  const present = NETWORK_STATUS[status] ?? { kind: "neutral" as const, label: status };
  return <StatusIndicator kind={present.kind} label={present.label} size="sm" />;
}

/* ---------------------------------- types --------------------------------- */

export interface NetworkRow {
  id: string;
  name: string;
  status: string;
  admin_state_up: boolean;
  subnetCount: number;
  shared: boolean;
  /** From `router:external`. */
  external: boolean;
  /** From `provider:network_type` — admin-read-only; blank for private nets. */
  networkType?: string;
  mtu?: number;
  /** From `port_security_enabled`. */
  portSecurity?: boolean;
  availabilityZones?: string[];
  tags?: string[];
  /** Placeholder-only stand-in for the delete pre-flight: the network has
   *  compute / router-interface ports attached, so Delete is blocked. The live
   *  pre-flight reads GET /extension/ports?network_id=; the live mapping never
   *  sets this. */
  inUse?: boolean;
  /** Owning project — sourced from Neutron's `project_id`, the same standard
   *  field `RouterRow.project`/`FloatingIpRow.project` use. Name is not resolved
   *  on the list row (mirrors `RouterRow`). */
  project?: { name: string; id: string };
}

/** Derived single-axis visibility — one axis instead of separate Shared + External columns. */
export type NetworkVisibility = "Project" | "Shared" | "External";

export function networkVisibility(r: Pick<NetworkRow, "external" | "shared">): NetworkVisibility {
  return r.external ? "External" : r.shared ? "Shared" : "Project";
}

export type ListColumn = ListColumnOf<NetworkRow>;

/** Networks config is typed on the generic adapter surface (as
 *  `resource-config.tsx`'s `ResourceConfig = GenericResourceConfig<VmRow>`).
 *  `NetworkResourceConfig` is a named alias so call sites (`NetworkListView`,
 *  tests) don't need to know about `GenericResourceConfig` directly. */
export type NetworkResourceConfig = GenericResourceConfig<NetworkRow>;

/* --------------------------------- columns -------------------------------- */
// Default visible: Name · Status · Admin state · Subnets · Visibility.
// Optional (column popover, hidden): Network type · Availability zones · ID.
// MTU / Port Security / Tags are NOT list columns (detail-only).

const columns: ListColumn[] = [
  {
    key: "name",
    header: "Name",
    colClass: "locked",
    sortable: true,
    sortAccessor: (r) => r.name,
    cell: (r) => <NameCell row={r} />,
  },
  {
    key: "status",
    header: "Status",
    colClass: "locked",
    sortable: true,
    sortAccessor: (r) => networkStatusLabel(r.status),
    cell: (r) => <NetworkStatusCell status={r.status} />,
  },
  {
    key: "admin_state_up",
    header: "Admin State",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => (r.admin_state_up ? "0" : "1"),
    cell: (r) => <AdminStateCell up={r.admin_state_up} />,
  },
  {
    key: "subnetCount",
    header: "Subnets",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => r.subnetCount,
    cell: (r) => <SubnetCountCell count={r.subnetCount} />,
  },
  {
    key: "visibility",
    header: "Visibility",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => networkVisibility(r),
    cell: (r) => <VisibilityCell value={networkVisibility(r)} />,
  },
  {
    key: "networkType",
    header: "Network Type",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.networkType ?? "",
    cell: (r) => <NetworkTypeCell value={r.networkType} />,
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

// Every field carries its own `getValue` row accessor (REQUIRED per the
// generic's `fieldAccessor`: a field without one silently reads as "" and
// every option match becomes a false negative).
//
// KNOWN GAP: `availabilityZones` is an array-valued field (a Neutron network can
// carry MULTIPLE availability zone hints — see `use-networks.ts`'s
// `n.availability_zones` mapping), but `FilterFieldConfig.getValue` is
// single-valued (`(row) => string`) and the generic has no array-membership
// match path. `getValue` below joins the AZ list the SAME way
// `AvailabilityZonesCell` displays it (`.join(", ")`). For a single-AZ network
// this is identical to a membership match (a single-element array joined equals
// its one element); for a network that reports 2+ AZs a filter pick must match
// the JOINED string exactly rather than any one AZ. Closing it needs a
// `getValues: (row) => string[]` array accessor on `FilterFieldConfig`
// (`_lib/list-adapter.ts`), which would serve every AZ-array-filtering resource
// (Router included).
const filterFields: FilterFieldConfig<NetworkRow>[] = [
  { key: "name", label: "Name", freeText: true, getValue: (r) => r.name },
  { key: "id", label: "ID", freeText: true, getValue: (r) => r.id },
  {
    key: "status",
    label: "Status",
    options: [
      { value: "ACTIVE", label: "Active" },
      { value: "BUILD", label: "Building" },
      { value: "DOWN", label: "Down" },
      { value: "ERROR", label: "Error" },
    ],
    getValue: (r) => r.status,
  },
  {
    key: "admin_state_up",
    label: "Admin State",
    options: [
      { value: "true", label: "Enabled" },
      { value: "false", label: "Disabled" },
    ],
    getValue: (r) => String(r.admin_state_up),
  },
  {
    key: "visibility",
    label: "Visibility",
    options: [
      { value: "Project", label: "Project" },
      { value: "Shared", label: "Shared" },
      { value: "External", label: "External" },
    ],
    getValue: (r) => networkVisibility(r),
  },
  // networkType + availabilityZone facets derive their distinct values from the
  // rows at render time (no static option list).
  { key: "networkType", label: "Network Type", getValue: (r) => r.networkType ?? "" },
  {
    key: "availabilityZones",
    label: "Availability Zone",
    getValue: (r) => (r.availabilityZones ?? []).join(", "),
  },
];

/* ------------------------------ placeholder data -------------------------- */

// Placeholder rows — cover every status (ACTIVE/BUILD/DOWN/ERROR), the three
// visibility values (Project/Shared/External), admin up/down, varying subnet
// counts (incl. 0), in-use delete blockers, and both populated and blank
// optional fields. The live Neutron GET /v2.0/networks rows replace them.
const placeholderRows: NetworkRow[] = [
  {
    id: "a1b2c3d4-1e2f-4a3b-8c4d-0f1a2b3c4d50",
    name: "prod-vpc",
    status: "ACTIVE",
    admin_state_up: true,
    subnetCount: 2,
    shared: false,
    external: false,
    networkType: "vxlan",
    availabilityZones: ["fra1-a"],
    inUse: true,
  },
  {
    id: "b2c3d4e5-2f3a-4b4c-9d5e-1a2b3c4d5e61",
    name: "prod-public",
    status: "ACTIVE",
    admin_state_up: true,
    subnetCount: 1,
    shared: false,
    external: true,
    networkType: "flat",
    availabilityZones: ["fra1-a"],
    inUse: true,
  },
  {
    id: "c3d4e5f6-3a4b-4c5d-8e6f-2b3c4d5e6f72",
    name: "shared-services",
    status: "ACTIVE",
    admin_state_up: true,
    subnetCount: 3,
    shared: true,
    external: false,
    networkType: "vxlan",
    availabilityZones: ["fra1-a"],
  },
  {
    id: "d4e5f6a7-4b5c-4d6e-9f7a-3c4d5e6f7a83",
    name: "staging-vpc",
    status: "ACTIVE",
    admin_state_up: true,
    subnetCount: 2,
    shared: false,
    external: false,
    networkType: "vxlan",
    availabilityZones: ["fra1-b"],
  },
  {
    id: "e5f6a7b8-5c6d-4e7f-8a8b-4d5e6f7a8b94",
    name: "dev-vpc",
    status: "DOWN",
    admin_state_up: false,
    subnetCount: 1,
    shared: false,
    external: false,
    networkType: "vxlan",
    availabilityZones: ["fra1-b"],
  },
  {
    id: "f6a7b8c9-6d7e-4f8a-9b9c-5e6f7a8b9ca5",
    name: "mgmt-net",
    status: "ACTIVE",
    admin_state_up: true,
    subnetCount: 1,
    shared: true,
    external: false,
    networkType: "vlan",
    availabilityZones: ["fra1-a"],
  },
  {
    id: "a7b8c9d0-7e8f-4a9b-8c0d-6f7a8b9c0db6",
    name: "dmz-public",
    status: "ACTIVE",
    admin_state_up: true,
    subnetCount: 1,
    shared: false,
    external: true,
    networkType: "flat",
    availabilityZones: ["fra1-c"],
  },
  {
    id: "b8c9d0e1-8f9a-4b0c-9d1e-7a8b9c0d1ec7",
    name: "new-tenant-net",
    status: "BUILD",
    admin_state_up: true,
    subnetCount: 0,
    shared: false,
    external: false,
    networkType: "vxlan",
    availabilityZones: ["fra1-a"],
  },
  {
    id: "c9d0e1f2-9a0b-4c1d-8e2f-8b9c0d1e2fd8",
    name: "legacy-net",
    status: "ERROR",
    admin_state_up: false,
    subnetCount: 1,
    shared: false,
    external: false,
    networkType: "vxlan",
    availabilityZones: ["fra1-c"],
  },
];

/* ------------------------------- config map ------------------------------- */

// `headerActions` / `renderEmpty` / `useController` are NOT set here.
// Create Network is a DIALOG (not a route: `createHref` is intentionally
// omitted), and its open state — like the live `onPreflightDelete`/`onDelete`
// wiring the controller needs — only exists inside a mounted component, never
// at this static module scope. `NetworkListView` (the live data container)
// assembles the final runtime config by spreading this object and adding
// those three closures; see its file comment for why.
export const networksConfig: NetworkResourceConfig = {
  type: "networks",
  apiResource: "networks",
  apiPath: "/extension/networks",
  title: "Networks",
  subtitle:
    "Virtual networks and their subnets: the private and external networks your instances connect to.",
  icon: NetworkIcon,
  createLabel: "Create Network",
  filterPlaceholder: "Filter by any field — name, status, type, AZ…",
  emptyTitle: "No networks yet",
  emptyMessage: "Create your first virtual network to connect your instances.",
  emptyFilteredText: "No networks match your filters",
  errorServiceLabel: "networking",
  filterFields,
  columns,
  placeholderRows,
  // Subnets is the one numeric column (`sortAccessor` returns `r.subnetCount`,
  // a number) — every other sortAccessor returns a string.
  numericSortKeys: ["subnetCount"],
  storageKey: "cf-networks-colvis",
  colvisTitleId: "cf-net-colvis-title",
  columnStorageKey: "cf-networks-cols",
  density: "compact",
  // Off/10/30/60 Auto control — WITHOUT the "Updated HH:MM:SS" stamp (only
  // servers/Backup/Snapshot/Volume render it).
  refreshMessage: "Showing the latest networks.",
  renderLoading: () => <ListLoading {...NETWORKS_LOADING} />,
};
