"use client";

import { PublicIpIcon } from "@/components/icons";
import { StatusIndicator, type StatusKind } from "@/components/patterns/status-indicator";

import {
  AssociatedWithCell,
  DescriptionCell,
  ExternalNetworkCell,
  FixedIpCell,
  FloatingIpCell,
  QosPolicyCell,
  RouterLinkCell,
} from "./floating-ip-cells";
import { CopyCell } from "./cells";
import { ListLoading } from "./states";
import { FLOATING_IPS_LOADING } from "./list-loading-columns";
import {
  FORWARDING_PORTS_LABEL,
  forwardingCellText,
  type FipForwardingSummary,
} from "./_lib/fip-logic";
import { shortId } from "@/lib/format";
import type {
  FilterFieldConfig,
  ListColumnOf,
} from "./_lib/list-config";
import type { GenericResourceConfig } from "./_lib/list-adapter";

/* --------------------------------- status --------------------------------- */

// Neutron floating-IP lifecycle statuses. ACTIVE/DOWN/ERROR are the values
// Neutron returns for a floatingip. Mirrors the routers status-chip mapping
// (ACTIVE → success, DOWN → neutral, ERROR → error). Unknown keys fall back to a
// neutral chip with the raw label so the cell never hides an unexpected state.
interface StatusPresentation {
  kind: StatusKind;
  label: string;
}

const FIP_STATUS: Record<string, StatusPresentation> = {
  ACTIVE: { kind: "success", label: "Active" },
  DOWN: { kind: "neutral", label: "Down" },
  ERROR: { kind: "error", label: "Error" },
};

export function fipStatusLabel(status: string): string {
  return FIP_STATUS[status]?.label ?? status;
}

/** Status dot + label through the FIP bucket map (DOWN reads neutral, not error
 *  — it is the ordinary state of an unattached address). `size` defaults to the
 *  list's "sm"; the detail header passes "md", the step every detail-header
 *  status chip renders at. Shared so the list column and the detail header
 *  cannot drift into two status maps. */
export function FipStatusCell({
  status,
  size = "sm",
}: {
  status: string;
  size?: "sm" | "md";
}) {
  const present = FIP_STATUS[status] ?? { kind: "neutral" as const, label: status };
  return <StatusIndicator kind={present.kind} label={present.label} size={size} />;
}

/* ---------------------------------- types --------------------------------- */

/** The resource a floating IP is attached to, resolved from `port_id`. NAME-ONLY
 *  in the list cell (links to the instance detail route); the fixed IP it maps to
 *  lives in its own optional Fixed IP column, never as a secondary line. */
export interface FloatingIpAssoc {
  /** Associated instance display name. */
  name: string;
  /** Instance id for the detail link (`/servers/{instanceId}`); null → no link. */
  instanceId: string | null;
  /** The private fixed IP the floating IP maps to. */
  fixedIp: string;
}

export interface FloatingIpRow {
  id: string;
  /** `floating_ip_address` — the row identity (mono, copy affordance). */
  ip: string;
  /** `status` — ACTIVE / DOWN / ERROR. */
  status: string;
  /** `port_id` — drives action enablement (null → free). */
  port_id: string | null;
  /**
   * `port_forwardings` is non-empty — read for EXISTENCE ONLY, never for its
   * contents. Neutron filters the inlined copy to a subset that changes by
   * release (Yoga carried neither `id` nor `internal_port_id`) and omits the
   * port-range attributes entirely; `FloatingIp.port_forwardings` and
   * `FloatingIpPortForwarding` in `src/lib/openstack/neutron.ts` say so.
   * Existence is all this list needs, and it is what Neutron refuses Associate
   * and Release on.
   */
  forwardsPorts: boolean;
  /**
   * What the row may SAY about those forwardings, as distinct from whether any
   * exist. Read only by the "Associated with" cell and that column's sort key;
   * every gate above still turns on `forwardsPorts` alone.
   */
  forwarding: FipForwardingSummary;
  /**
   * Whether `forwardsPorts: false` is EVIDENCE or merely an absence.
   *
   * The inlined array comes from `expose-port-forwarding-in-fip`, a DIFFERENT
   * extension from the `floating-ip-port-forwarding` that serves the
   * forwardings themselves, and the dependency runs one way: a cloud can serve
   * them without inlining them. `/floating-ips/[id]` settles the question with
   * `GET /floatingips/{id}/port_forwardings`; a LIST cannot — that is one read
   * per row. So the list says what it knows and no more: with the extension
   * absent this is false, and the "Associated with" cell drops its claim of
   * free-ness rather than making an unprovable one.
   */
  forwardingsKnown: boolean;
  /** Resolved association (from `port_id`), or null when free. */
  assoc: FloatingIpAssoc | null;
  /** `description` (free text, often empty). */
  description: string;
  /** `qos_policy_id` resolved to the policy name, or null. */
  qos: string | null;
  /** `router_id` resolved to the router name, or null. */
  router: string | null;
  /** Raw `router_id` — deep-links the Router cell to `/routers/{routerId}`. */
  routerId: string | null;
  /** `floating_network_id` resolved to the external-network (pool) name. */
  extNet: string;
  /** `created_at`, pre-formatted for display. */
  created: string;
  /** Owning project (admin-only column). */
  project?: { name: string; id: string };
}

/**
 * True when the floating IP carries no traffic and may be associated. Pure.
 * Action enablement keys off this, NOT status: an
 * ERROR address with no port is still associable, and Neutron accepts the PUT
 * in any status, so gating on status would invent a rule.
 *
 * A forwarding address is NOT free even with `port_id: null`. Neutron refuses
 * the associate PUT with 409 `FipInUseByPortForwarding`, so the list must not
 * render that row as free while `/floating-ips/[id]` renders the same address
 * as in service (`floating-ips-detail-view.ts` → `isFloatingIpInUse`, which is
 * this rule in that surface's own shape and copy register).
 */
export function isFree(row: Pick<FloatingIpRow, "port_id" | "forwardsPorts">): boolean {
  return !row.port_id && !row.forwardsPorts;
}

/**
 * Release. A BOUND floating IP may be released — Neutron disassociates and
 * frees it in one step — so attachment is a consequence for the confirm dialog
 * to state, never a block. A forwarding is the one real block: the same 409.
 * Deliberately not `isFree`; the two differ exactly on `port_id`.
 */
export function canRelease(row: Pick<FloatingIpRow, "forwardsPorts">): boolean {
  return !row.forwardsPorts;
}

/** Release confirm target (single row or bulk) — carries `ip`/`port_id`, so it
 *  is not a plain `ConfirmTarget`; the ConfirmDialog boundary maps `ip`→`name`. */
export type ReleaseTarget = Pick<FloatingIpRow, "id" | "ip" | "port_id">;

export type ListColumn = ListColumnOf<FloatingIpRow>;

// The config interface is the generic adapter surface
// (`GenericResourceConfig<Row>`, see `_lib/list-adapter.ts`).
export type FloatingIpResourceConfig = GenericResourceConfig<FloatingIpRow>;

/* --------------------------------- columns -------------------------------- */
// Default visible: Floating IP · Status · Associated with.
// Optional (column popover, hidden): Fixed IP · Description · QoS Policy
// (injected by the client only when the qos-fip extension is present) · Router ·
// External network · Created · ID. Project is appended (admin sessions only).
// Floating IP + Status are locked (always shown).

const columns: ListColumn[] = [
  {
    key: "ip",
    header: "Floating IP",
    colClass: "locked",
    sortable: true,
    sortAccessor: (r) => r.ip,
    cell: (r) => <FloatingIpCell ip={r.ip} id={r.id} />,
  },
  {
    key: "status",
    header: "Status",
    colClass: "locked",
    sortable: true,
    sortAccessor: (r) => fipStatusLabel(r.status),
    cell: (r) => <FipStatusCell status={r.status} />,
  },
  {
    key: "assoc",
    header: "Associated with",
    colClass: "default",
    sortable: true,
    // Mirrors what the cell renders, so the sort order matches the visible
    // text — but it is one string comparison, not a grouping: an instance
    // named "Foo" sorts next to "Forwarding ports", not away from it. "~"
    // collates BEFORE letters under localeCompare (`_lib/list-logic.ts`), so
    // genuinely free rows LEAD ascending order, not trail it.
    sortAccessor: (r) =>
      r.assoc?.name ?? (r.forwardsPorts ? forwardingCellText(r.forwarding) : "~"),
    cell: (r) => (
      <AssociatedWithCell
        assoc={r.assoc}
        forwardsPorts={r.forwardsPorts}
        forwarding={r.forwarding}
        forwardingsKnown={r.forwardingsKnown}
      />
    ),
  },
  {
    key: "fixed",
    header: "Fixed IP",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.assoc?.fixedIp ?? "~",
    cell: (r) => <FixedIpCell assoc={r.assoc} />,
  },
  {
    key: "description",
    header: "Description",
    colClass: "optional",
    sortable: false,
    cell: (r) => <DescriptionCell value={r.description} />,
  },
  {
    key: "router",
    header: "Router",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.router ?? "~",
    cell: (r) => <RouterLinkCell name={r.router} routerId={r.routerId} />,
  },
  {
    key: "extNet",
    header: "External Network",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.extNet,
    cell: (r) => <ExternalNetworkCell name={r.extNet} />,
  },
  {
    key: "created",
    header: "Created",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.created,
    cell: (r) => (
      <span className="whitespace-nowrap font-mono text-[length:var(--fs-sm)] text-[var(--text-muted)]">
        {r.created}
      </span>
    ),
  },
  {
    key: "uid",
    header: "ID",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.id,
    cell: (r) => <CopyCell value={r.id} display={shortId(r.id)} label="ID" muted />,
  },
];

/** The QoS Policy column — injected by the client right after Description, only
 *  when the `qos-fip` extension is present (otherwise the column is hidden
 *  entirely, never a disabled control). */
export const qosColumn: ListColumn = {
  key: "qos",
  header: "QoS policy",
  colClass: "optional",
  sortable: true,
  sortAccessor: (r) => r.qos ?? "~",
  cell: (r) => <QosPolicyCell name={r.qos} />,
};

// Every field carries its own `getValue` row accessor so the generic's
// filterFields memo and `applyFilterTokens` read FloatingIpRow with no cast.
// `status`/`assoc` keep FIXED `options` (never derived from rows) but still need
// `getValue` — omitting it is the documented ""-fallback trap
// (`_lib/list-config.ts`), which would silently match zero rows for every
// selection.
const filterFields: FilterFieldConfig<FloatingIpRow>[] = [
  { key: "ip", label: "Floating IP", freeText: true, getValue: (r) => r.ip },
  {
    key: "assocName",
    label: "Instance",
    freeText: true,
    getValue: (r) => r.assoc?.name ?? "",
  },
  {
    key: "status",
    label: "Status",
    getValue: (r) => r.status,
    options: [
      { value: "ACTIVE", label: "Active" },
      { value: "DOWN", label: "Down" },
      { value: "ERROR", label: "Error" },
    ],
  },
  {
    key: "assoc",
    label: "Association",
    // Three states, not two. An address that forwards ports holds no port and
    // is not free either — Neutron refuses both Associate and Release on it
    // with 409 FipInUseByPortForwarding. A filter option is global rather than
    // per-row, so "Free" keeps its label even on a cloud without
    // `expose-port-forwarding-in-fip`; the cell carries that per-row nuance.
    getValue: (r) => (r.assoc ? "yes" : r.forwardsPorts ? "forwarding" : "no"),
    options: [
      { value: "yes", label: "Associated" },
      { value: "forwarding", label: FORWARDING_PORTS_LABEL },
      { value: "no", label: "Free" },
    ],
  },
];

/* ------------------------------ placeholder data -------------------------- */

// Placeholder rows (6 floating IPs) covering every status (ACTIVE/DOWN/ERROR),
// associated vs free (port_id set vs null), with/without description, QoS set vs
// none, and the router/external-network/created/ID optional columns. The wired
// view replaces them with the live Neutron floatingips list + batched name
// resolution.
const placeholderRows: FloatingIpRow[] = [
  {
    id: "a1f7c93e-2b04-4f51-9c2a-7e1f0a4b6d33",
    ip: "203.0.113.7",
    status: "ACTIVE",
    port_id: "p-101",
    forwardsPorts: false,
    forwarding: { count: 0, pair: null },
    forwardingsKnown: true,
    assoc: { name: "web-prod-01", instanceId: "a3f9c21e-1d4b-4c8a-9f2e-0b7a1c3d5e60", fixedIp: "10.10.0.21" },
    description: "Public ingress for web tier",
    qos: "gold",
    router: "prod-router",
    routerId: "r-prod-1",
    extNet: "ext-public",
    created: "12 Jan 2025",
    project: { name: "platform-team", id: "00000000-cccc-4ddd-8eee-000000000001" },
  },
  {
    id: "5c220a31-7d18-4b4c-9d5e-1a2b3c4d5e61",
    ip: "203.0.113.11",
    status: "ACTIVE",
    port_id: "p-102",
    forwardsPorts: false,
    forwarding: { count: 0, pair: null },
    forwardingsKnown: true,
    assoc: { name: "api-prod-02", instanceId: "b7d29f04-2e5c-4a1b-8c3d-1f6b2a4e7d80", fixedIp: "10.10.0.45" },
    description: "",
    qos: null,
    router: "prod-router",
    routerId: "r-prod-1",
    extNet: "ext-public",
    created: "14 Jan 2025",
    project: { name: "platform-team", id: "00000000-cccc-4ddd-8eee-000000000001" },
  },
  {
    id: "b8e10a92-3a4b-4c5d-8e6f-2b3c4d5e6f72",
    ip: "203.0.113.20",
    status: "DOWN",
    port_id: null,
    forwardsPorts: false,
    forwarding: { count: 0, pair: null },
    forwardingsKnown: true,
    assoc: null,
    description: "Reserved for blue/green swap",
    qos: null,
    router: null,
    routerId: null,
    extNet: "ext-public",
    created: "20 Jan 2025",
    project: { name: "platform-team", id: "00000000-cccc-4ddd-8eee-000000000001" },
  },
  {
    id: "d4a03f57-4b5c-4d6e-9f7a-3c4d5e6f7a83",
    ip: "198.51.100.9",
    status: "ACTIVE",
    port_id: "p-104",
    forwardsPorts: false,
    forwarding: { count: 0, pair: null },
    forwardingsKnown: true,
    assoc: { name: "db-staging-01", instanceId: "e2b61c77-5b8f-4d4e-9f6a-4c9e5d7b0a12", fixedIp: "10.20.0.5" },
    description: "",
    qos: "silver",
    router: "staging-router",
    routerId: "r-staging-1",
    extNet: "ext-staging",
    created: "21 Jan 2025",
    project: { name: "platform-team", id: "00000000-cccc-4ddd-8eee-000000000001" },
  },
  {
    id: "e9b31c44-5c6d-4e7f-8a8b-4d5e6f7a8b94",
    ip: "203.0.113.30",
    status: "DOWN",
    port_id: null,
    forwardsPorts: false,
    forwarding: { count: 0, pair: null },
    forwardingsKnown: true,
    assoc: null,
    description: "",
    qos: null,
    router: null,
    routerId: null,
    extNet: "ext-public",
    created: "24 Jan 2025",
    project: { name: "platform-team", id: "00000000-cccc-4ddd-8eee-000000000001" },
  },
  {
    id: "f2c88e61-6d7e-4f8a-9b9c-5e6f7a8b9ca5",
    ip: "203.0.113.42",
    status: "ERROR",
    port_id: null,
    forwardsPorts: false,
    forwarding: { count: 0, pair: null },
    forwardingsKnown: true,
    assoc: null,
    description: "Allocation errored — release and retry",
    qos: null,
    router: null,
    routerId: null,
    extNet: "ext-dmz",
    created: "27 Jan 2025",
    project: { name: "platform-team", id: "00000000-cccc-4ddd-8eee-000000000001" },
  },
];

/* ------------------------------- config map ------------------------------- */

// The BASE config passed into the generic. `createHref`/`headerActions`/
// `renderEmpty`/`useController` are intentionally OMITTED here: Allocate opens
// a dialog (not a route), and the dialog-open state + the controller (bulk
// release / row menu / the five dialogs) need access to state that only
// exists once the component tree is mounted — `FloatingIpListView` (the
// data container + composition) builds those on top of this base via a spread,
// same pattern `useServersListController` uses for `vmsConfig`.
//
// numericSortKeys: [] — every `sortAccessor` above returns a string
// (ip/label/name/date-string/id), so no numeric columns exist for this
// resource, and the empty list is deliberate, not an omission.
export const floatingIpsConfig: FloatingIpResourceConfig = {
  type: "floating-ips",
  apiResource: "floatingips",
  apiPath: "/v2.0/floatingips",
  title: "Floating IPs",
  subtitle:
    "Public addresses you allocate from an external pool and attach to instances.",
  icon: PublicIpIcon,
  createLabel: "Allocate Floating IP",
  filterPlaceholder: "Filter by IP, status, instance…",
  emptyTitle: "No floating IPs yet",
  emptyMessage:
    "Allocate a public address from an external pool, then attach it to an instance to make it reachable from outside.",
  emptyFilteredText: "No floating IPs match your filters",
  errorServiceLabel: "networking",
  filterFields,
  columns,
  placeholderRows,
  numericSortKeys: [],
  storageKey: "cf-fips-colvis",
  colvisTitleId: "cf-fip-colvis-title",
  columnStorageKey: "cf-fips-cols",
  density: "compact",
  // The manual-refresh toast says "floating IPs" (not "instances").
  refreshMessage: "Showing the latest floating IPs.",
  renderLoading: () => <ListLoading {...FLOATING_IPS_LOADING} />,
};
