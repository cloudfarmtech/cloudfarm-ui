"use client";


import { PortIcon } from "@/components/icons";
import { shortId } from "@/lib/format";

import { PortStatusCell, PortAttachmentCell } from "./port-cells";
import { attachmentDisplay, attachmentOf, type PortRow } from "./_lib/port-model";
import { AdminStateCell, PortSecurityCell } from "./network-cells";
import { CopyCell, MonoCell } from "./cells";
import { ResourceLink } from "@/components/patterns/cells";
import { ListLoading } from "./states";
import { PORTS_LOADING } from "./list-loading-columns";
import type { FilterFieldConfig, ListColumnOf } from "./_lib/list-config";
import type { GenericResourceConfig } from "./_lib/list-adapter";
import { ResourceNameLink } from "@/components/patterns/ResourceNameLink";

/**
 * ports-config.tsx — the static `GenericResourceConfig<PortRow>` for the Ports
 * list (`/ports`), mirroring `network-config.tsx`. Status + attachment render
 * through the SHARED `port-cells` (identical presentation on the detail page);
 * the raw `device_owner` token is never shown (`docs/UI-CONVENTIONS.md`, "Copy, casing and
 * terminology").
 *
 * Default visible: Name · Network · Fixed IPs · Attachment · Status.
 * Optional (column popover, hidden): Admin State · MAC · Security Groups ·
 * Port Security · ID.
 *
 * Create is a DIALOG (`CreatePortDialog`, opened over the list) — no
 * `createHref`; `PortListView` supplies the header + empty-state CTA that open
 * it.
 */

/* ---------------------------------- helpers ------------------------------- */

/** The list's display name for a port: its name, else a short id (many system
 *  ports are unnamed). Used by the name cell AND the name filter/sort so what
 *  you see is what you filter. */
export function portDisplayName(r: Pick<PortRow, "name" | "id">): string {
  return r.name.trim() || shortId(r.id);
}

/** The network label for a port: the resolved name, else the short network id. */
export function portNetworkLabel(r: Pick<PortRow, "networkName" | "networkId">): string {
  return r.networkName?.trim() || shortId(r.networkId);
}

/* ----------------------------------- cells -------------------------------- */

/** Heading-weight link to the port detail route, mirroring the networks
 *  `NameCell` — with the unnamed-port short-id fallback. An unnamed port
 *  renders a SHORTENING of its id, so that branch (and only that branch)
 *  states the accessible name explicitly, leading with the visible short id so
 *  the row stays identifiable by it. A named port's own text already IS its
 *  accessible name and gets no label. */
export function PortNameCell({ row }: { row: PortRow }) {
  const label = portDisplayName(row);
  const named = row.name.trim().length > 0;
  return (
    <span className="inline-flex min-w-0 items-center gap-[var(--space-2)]">
      <ResourceNameLink
        href={`/ports/${row.id}`}
        name={named ? label : row.id}
        ariaLabel={named ? undefined : `${label} — unnamed port, full ID ${row.id}`}
        onClick={(e) => e.stopPropagation()}
      >
        {label}
      </ResourceNameLink>
    </span>
  );
}

/**
 * The port's network — a cross-link to that network's detail page: a network is
 * a real resource with a real route, so the reader does not have to open the
 * port first to reach it. Named after the network, or its short id when the name
 * did not resolve — the same fallback the Name column uses for an unnamed port.
 * Built on the shared `ResourceLink`, so it reads exactly like the Attachment
 * link beside it.
 */
export function PortNetworkCell({ row }: { row: PortRow }) {
  const label = portNetworkLabel(row);
  const named = !!row.networkName?.trim();
  return (
    <ResourceLink href={`/networks/${row.networkId}`} name={named ? label : row.networkId}>
      {label}
    </ResourceLink>
  );
}

/** The port's fixed IP addresses, comma-joined; a muted em-dash when none. */
export function FixedIpsCell({ row }: { row: PortRow }) {
  const ips = row.fixedIps.map((f) => f.ip).filter(Boolean);
  if (ips.length === 0) {
    return <span className="text-[length:var(--fs-sm)] text-[var(--text-muted)]">—</span>;
  }
  const joined = ips.join(", ");
  return (
    <span
      title={ips.length > 1 ? joined : undefined}
      className="overflow-hidden text-ellipsis whitespace-nowrap font-mono text-[length:var(--fs-sm)] text-foreground"
    >
      {joined}
    </span>
  );
}

/* --------------------------------- types ---------------------------------- */

export type PortResourceConfig = GenericResourceConfig<PortRow>;
export type PortListColumn = ListColumnOf<PortRow>;

/* --------------------------------- columns -------------------------------- */

const columns: PortListColumn[] = [
  {
    key: "name",
    header: "Name",
    colClass: "locked",
    sortable: true,
    sortAccessor: (r) => portDisplayName(r),
    cell: (r) => <PortNameCell row={r} />,
  },
  // Status sits in position #2 on every list, as in the other configs.
  {
    key: "status",
    header: "Status",
    colClass: "locked",
    sortable: true,
    sortAccessor: (r) => r.status,
    cell: (r) => <PortStatusCell status={r.status} />,
  },
  {
    key: "adminStateUp",
    header: "Admin State",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => (r.adminStateUp ? "0" : "1"),
    cell: (r) => <AdminStateCell up={r.adminStateUp} />,
  },
  {
    key: "network",
    header: "Network",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => portNetworkLabel(r),
    cell: (r) => <PortNetworkCell row={r} />,
  },
  {
    key: "fixedIps",
    header: "Fixed IPs",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => r.fixedIps.map((f) => f.ip).join(", "),
    cell: (r) => <FixedIpsCell row={r} />,
  },
  {
    key: "attachment",
    header: "Attachment",
    colClass: "default",
    sortable: true,
    // Sorts on what the cell SHOWS (the attached resource's name / short id),
    // not on `attachmentOf`'s sentence label — otherwise every instance-attached
    // row sorted under "A" for "Attached to…".
    sortAccessor: (r) =>
      attachmentDisplay(
        attachmentOf(r.deviceOwner, r.deviceId, r.serverName),
        r.deviceId,
        r.serverName,
        r.routerName,
      ).text,
    cell: (r) => (
      <PortAttachmentCell
        deviceOwner={r.deviceOwner}
        deviceId={r.deviceId}
        serverName={r.serverName}
        routerName={r.routerName}
      />
    ),
  },
  {
    key: "macAddress",
    header: "MAC Address",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.macAddress,
    cell: (r) => <MonoCell value={r.macAddress} muted />,
  },
  {
    key: "securityGroups",
    header: "Security Groups",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.securityGroups.length,
    cell: (r) => <MonoCell value={String(r.securityGroups.length)} muted />,
  },
  {
    key: "portSecurity",
    header: "Port Security",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => (r.portSecurityEnabled ? "0" : "1"),
    cell: (r) => <PortSecurityCell enabled={r.portSecurityEnabled} />,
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

/* --------------------------------- filters -------------------------------- */

// Every field carries its own `getValue` row accessor (a field without one reads
// as "" and every option match becomes a false negative — see network-config).
// The attachment-class facet collapses `device_owner` to the 4 `AttachmentClass`
// buckets via `attachmentOf(...).klass` (all system owners → "system").
const filterFields: FilterFieldConfig<PortRow>[] = [
  { key: "name", label: "Name", freeText: true, getValue: (r) => portDisplayName(r) },
  { key: "id", label: "ID", freeText: true, getValue: (r) => r.id },
  {
    key: "status",
    label: "Status",
    options: [
      { value: "ACTIVE", label: "Active" },
      { value: "DOWN", label: "Down" },
      { value: "BUILD", label: "Building" },
      { value: "ERROR", label: "Error" },
    ],
    getValue: (r) => r.status,
  },
  {
    key: "attachment",
    label: "Attachment",
    options: [
      { value: "unattached", label: "Unattached" },
      { value: "instance", label: "Instance" },
      { value: "router", label: "Router" },
      { value: "system", label: "System" },
    ],
    getValue: (r) => attachmentOf(r.deviceOwner, r.deviceId, r.serverName).klass,
  },
  {
    key: "network",
    label: "Network",
    freeText: true,
    getValue: (r) => portNetworkLabel(r),
  },
];

/* ------------------------------ placeholder data -------------------------- */

// Placeholder rows — cover every status (ACTIVE/DOWN/BUILD/ERROR) and every
// attachment class (unattached / instance / router / dhcp=system), plus admin
// up/down and both empty + populated fixed-IP / SG sets. The live Neutron
// GET /v2.0/ports read (use-ports.ts) replaces them.
const placeholderRows: PortRow[] = [
  {
    id: "b1c2d3e4-1a2b-4c3d-8e4f-0a1b2c3d4e50",
    name: "reserved-db-vip",
    networkId: "a1b2c3d4-1e2f-4a3b-8c4d-0f1a2b3c4d50",
    networkName: "prod-vpc",
    fixedIps: [{ ip: "10.0.0.42", subnetId: "sub-1" }],
    status: "DOWN",
    adminStateUp: true,
    macAddress: "fa:16:3e:11:22:33",
    deviceOwner: "",
    deviceId: "",
    securityGroups: ["sg-default"],
    portSecurityEnabled: true,
    tags: [],
  },
  {
    id: "c2d3e4f5-2b3c-4d4e-9f5a-1b2c3d4e5f61",
    name: "web-01-eth0",
    networkId: "a1b2c3d4-1e2f-4a3b-8c4d-0f1a2b3c4d50",
    networkName: "prod-vpc",
    fixedIps: [{ ip: "10.0.0.11", subnetId: "sub-1" }],
    status: "ACTIVE",
    adminStateUp: true,
    macAddress: "fa:16:3e:44:55:66",
    deviceOwner: "compute:nova",
    deviceId: "d4e5f6a7-4b5c-4d6e-9f7a-3c4d5e6f7a83",
    serverName: "web-01",
    securityGroups: ["sg-default", "sg-web"],
    portSecurityEnabled: true,
    tags: [],
  },
  {
    id: "d3e4f5a6-3c4d-4e5f-8a6b-2c3d4e5f6a72",
    name: "",
    networkId: "c3d4e5f6-3a4b-4c5d-8e6f-2b3c4d5e6f72",
    networkName: "shared-services",
    fixedIps: [{ ip: "10.0.1.1", subnetId: "sub-2" }],
    status: "ACTIVE",
    adminStateUp: true,
    macAddress: "fa:16:3e:77:88:99",
    deviceOwner: "network:router_interface",
    deviceId: "e5f6a7b8-5c6d-4e7f-8a8b-4d5e6f7a8b94",
    securityGroups: [],
    portSecurityEnabled: false,
    tags: [],
  },
  {
    id: "e4f5a6b7-4d5e-4f6a-9b7c-3d4e5f6a7b83",
    name: "",
    networkId: "a1b2c3d4-1e2f-4a3b-8c4d-0f1a2b3c4d50",
    networkName: "prod-vpc",
    fixedIps: [{ ip: "10.0.0.2", subnetId: "sub-1" }],
    status: "ACTIVE",
    adminStateUp: true,
    macAddress: "fa:16:3e:aa:bb:cc",
    deviceOwner: "network:dhcp",
    deviceId: "dhcp-agent-1",
    securityGroups: [],
    portSecurityEnabled: false,
    tags: [],
  },
  {
    id: "f5a6b7c8-5e6f-4a7b-8c8d-4e5f6a7b8c94",
    name: "new-reserved-ip",
    networkId: "d4e5f6a7-4b5c-4d6e-9f7a-3c4d5e6f7a83",
    networkName: "staging-vpc",
    fixedIps: [],
    status: "BUILD",
    adminStateUp: true,
    macAddress: "fa:16:3e:dd:ee:ff",
    deviceOwner: "",
    deviceId: "",
    securityGroups: ["sg-default"],
    portSecurityEnabled: true,
    tags: [],
  },
  {
    id: "a6b7c8d9-6f7a-4b8c-9d9e-5f6a7b8c9da5",
    name: "orphaned-port",
    networkId: "e5f6a7b8-5c6d-4e7f-8a8b-4d5e6f7a8b94",
    networkName: "dev-vpc",
    fixedIps: [{ ip: "10.0.9.7", subnetId: "sub-3" }],
    status: "ERROR",
    adminStateUp: false,
    macAddress: "fa:16:3e:12:34:56",
    deviceOwner: "",
    deviceId: "",
    securityGroups: ["sg-default"],
    portSecurityEnabled: true,
    tags: [],
  },
];

/* ------------------------------- config map ------------------------------- */

// `headerActions` / `renderEmpty` / `useController` are NOT set here. Create is a
// DIALOG, so `PortListView` supplies `headerActions` + `renderEmpty` (both open
// `CreatePortDialog`) plus `useController` — the delete controller
// (`usePortsListController`) needs the LIVE `runDelete` from `usePortDelete()`,
// which only exists inside a mounted component. `PortListView` assembles the
// final runtime config by spreading this object and adding those closures.
export const portsConfig: PortResourceConfig = {
  type: "ports",
  apiResource: "ports",
  apiPath: "/v2.0/ports",
  title: "Ports",
  icon: PortIcon,
  createLabel: "Create Port",
  filterPlaceholder: "Filter by any field — name, network, status, attachment…",
  emptyTitle: "No ports yet",
  emptyMessage: "Create a port to reserve an address or pre-wire a NIC for an instance.",
  emptyFilteredText: "No ports match your filters",
  errorServiceLabel: "networking",
  filterFields,
  columns,
  placeholderRows,
  // Security Groups is the one numeric column (its sortAccessor returns
  // `securityGroups.length`) — declare it so `orderRows` compares numerically
  // (omitting it silently falls back to lexicographic: "10" < "2").
  numericSortKeys: ["securityGroups"],
  storageKey: "cf-ports-colvis",
  colvisTitleId: "cf-ports-colvis-title",
  columnStorageKey: "cf-ports-cols",
  density: "compact",
  refreshMessage: "Showing the latest ports.",
  // Off/10/30/60 Auto control — WITHOUT the "Updated HH:MM:SS" stamp (mirrors
  // networks/routers; only servers/Backup/Snapshot/Volume render the stamp).
  // The Columns popover marks the two locked columns (Name/Status) with a lock
  // glyph + "Always shown" tooltip, as on the networking siblings.
  renderLoading: () => <ListLoading {...PORTS_LOADING} />,
};
