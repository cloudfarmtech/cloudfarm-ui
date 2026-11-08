"use client";


import { Badge } from "@/components/ui/badge";
import { LoadBalancerIcon } from "@/components/icons";
import { StatusIndicator, type StatusKind } from "@/components/patterns/status-indicator";
import { LOCK_REASON_SHORT } from "@/lib/notifications/copy";
import type { EditGateResult } from "@/lib/resource-edit-gate";
import { formatDateTime } from "@/lib/format";

import { CopyCell, MonoCell, MutedCell } from "./cells";
import { ListLoading } from "./states";
import { LOAD_BALANCERS_LOADING } from "./list-loading-columns";
import type { FilterFieldConfig, ListColumnOf } from "./_lib/list-config";
import type { GenericResourceConfig } from "./_lib/list-adapter";
import { ResourceNameLink } from "@/components/patterns/ResourceNameLink";

/**
 * Load Balancers (Octavia) list config: the column set, the dual-status chip
 * pair and the facets. The Octavia facts live in `src/lib/openstack/octavia.ts`.
 *
 * Two status conventions, both matching the ACTIVE→success mapping of
 * Networks/Routers/FloatingIps (see load-balancer-config.test.ts's header):
 *  - provisioning ACTIVE → `success` kind (a settled, healthy control plane),
 *    not `neutral`.
 *  - each PENDING_* state keeps its OWN verb label (Creating/Updating/
 *    Deleting), not one generic "Working" bucket word.
 */

/* --------------------------------- status --------------------------------- */

interface StatusPresentation {
  kind: StatusKind;
  label: string;
}

/**
 * Operating status — the health scan. NO_MONITOR (no health monitor
 * configured) and DRAINING/OFFLINE (steady, intentional states) are NEVER
 * error; only ERROR itself is red.
 */
export const LB_OPERATING_STATUS: Record<string, StatusPresentation> = {
  ONLINE: { kind: "success", label: "Online" },
  DEGRADED: { kind: "warning", label: "Degraded" },
  DRAINING: { kind: "neutral", label: "Draining" },
  NO_MONITOR: { kind: "neutral", label: "No monitor" },
  OFFLINE: { kind: "neutral", label: "Offline" },
  ERROR: { kind: "error", label: "Error" },
};

export function lbOperatingLabel(status: string): string {
  return LB_OPERATING_STATUS[status]?.label ?? status;
}

/** `size` defaults to the list/tree's "sm" — the detail header's StatusPair
 *  passes "md" (the DS step every detail-header status chip renders at). */
export function OperatingStatusCell({ status, size = "sm" }: { status: string; size?: "sm" | "md" }) {
  const present = LB_OPERATING_STATUS[status] ?? { kind: "neutral" as const, label: status };
  return <StatusIndicator kind={present.kind} label={present.label} size={size} />;
}

/**
 * Provisioning status — the control-plane lifecycle; drives the 409 action
 * lock + the auto-refresh poll.
 */
export const LB_PROVISIONING_STATUS: Record<string, StatusPresentation> = {
  ACTIVE: { kind: "success", label: "Active" },
  PENDING_CREATE: { kind: "progress", label: "Creating" },
  PENDING_UPDATE: { kind: "progress", label: "Updating" },
  PENDING_DELETE: { kind: "progress", label: "Deleting" },
  ERROR: { kind: "error", label: "Error" },
  DELETED: { kind: "neutral", label: "Deleted" },
};

export function lbProvisioningLabel(status: string): string {
  return LB_PROVISIONING_STATUS[status]?.label ?? status;
}

/**
 * `size` defaults to the list/tree's "sm" — the detail header's StatusPair
 * passes "md" (the DS step every detail-header status chip renders at).
 *
 * The chip says exactly what Octavia says. A transition that has run a long
 * time is still that transition: the product never times one client-side and
 * never restyles or annotates a status because a clock ran out.
 */
export function ProvisioningStatusCell({
  status,
  size = "sm",
}: {
  status: string;
  size?: "sm" | "md";
}) {
  const present = LB_PROVISIONING_STATUS[status] ?? { kind: "neutral" as const, label: status };
  return <StatusIndicator kind={present.kind} label={present.label} size={size} />;
}

const PENDING_PROVISIONING = new Set(["PENDING_CREATE", "PENDING_UPDATE", "PENDING_DELETE"]);

/** Octavia 409s any mutation of an in-flight load balancer. Pure. */
export function isPendingProvisioning(status: string): boolean {
  return PENDING_PROVISIONING.has(status);
}

/** Octavia's immutability rule is WIDER than `isPendingProvisioning`: it also
 *  refuses every edit on a load balancer that failed provisioning —
 *  `Load Balancer <id> is immutable and cannot be updated.` (409). Gating the
 *  tree on PENDING_* alone re-enabled every add/edit/delete the moment a build
 *  failed, and each one answered with that raw state string.
 *
 *  Deliberately NOT used for Delete or Fail over: those are the two documented
 *  ways out of ERROR, and the screen's own fault panel tells the operator to
 *  use them. They stay on `isPendingProvisioning`. Pure. */
export function isImmutableProvisioning(status: string): boolean {
  return PENDING_PROVISIONING.has(status) || status === "ERROR";
}

/* ---------------------------------- types --------------------------------- */

export interface LoadBalancerRow {
  id: string;
  name: string;
  /** Raw Octavia `operating_status` (ONLINE/DEGRADED/DRAINING/OFFLINE/NO_MONITOR/ERROR). */
  operatingStatus: string;
  /** Raw Octavia `provisioning_status` (ACTIVE/PENDING_CREATE/PENDING_UPDATE/PENDING_DELETE/ERROR/DELETED). */
  provisioningStatus: string;
  vip: string;
  provider: string;
  createdAt: string;
  /** `listeners[].length` — a ref-array count, not the resolved listener list. */
  listenerCount: number;
  /** `pools[].length` — a ref-array count, not the resolved pool list. */
  poolCount: number;
  /** Octavia AZ (NOT a Nova AZ); null when unset/deployment lacks Octavia AZs. */
  az: string | null;
  /** Octavia's `project_id`, as typed on the raw `LoadBalancer` response. */
  ownerProjectId?: string;
}

/** The precondition failure: Octavia is absent from the region's service
 *  catalog. Distinct from an outage (so the two are never conflated), and free
 *  of the raw catalog token + endpoint path that `catalog.ts`'s developer-facing
 *  Error carries (`docs/UI-CONVENTIONS.md`, "Copy, casing and terminology"). */
export const LB_CATALOG_MISSING_TITLE =
  "Load balancing isn\u2019t available in this region";
/** The body names who CAN change this, since the user cannot. */
export const LB_CATALOG_MISSING_MESSAGE =
  "This region doesn\u2019t offer managed load balancers. Your operator can tell you which regions do.";

/** Delete is 409-locked by Octavia while the LB is mid-transition — cascade
 *  delete tears down the whole tree regardless of children, so PENDING_* is
 *  the ONLY lock condition. Pure. */
export function lbDeleteEligible(row: Pick<LoadBalancerRow, "provisioningStatus">): boolean {
  return !isPendingProvisioning(row.provisioningStatus);
}

/** Which glyph the Delete row-action wears. `lock` = the padlock, reserved for
 *  an OWNERSHIP lock; `trash` = everything the caller owns — a merely transient
 *  PENDING_* state is not a lock and never draws the padlock. The glyph turns
 *  on ownership ALONE, independent of the transient eligibility gate. */
export type LbDeleteGlyph = "trash" | "lock";

export interface LbDeleteMenuState {
  glyph: LbDeleteGlyph;
  disabled: boolean;
  /** Trailing menu-item hint — the ownership reason, or `undefined`. A
   *  transient PENDING_* lock is label-only: like every sibling row menu
   *  (`volume-actions.menuReason` drops "operation in progress" via
   *  `MENU_KEEP_REASONS`) an obvious transient state carries no trailing
   *  reason. */
  hint?: string;
}

/**
 * Pure Delete row-action decision — glyph + disabled state + hint for the one
 * row-menu item Load Balancers has. Ownership OUTRANKS the transient lock
 * (mirrors `vm-actions.skipReason`'s "locked wins over operation in progress",
 * vm-actions.test.ts): a not-owned LB shows the padlock + its `LOCK_REASON_SHORT`
 * reason even mid-transition. Otherwise the caller owns it, so the glyph is the
 * trash — enabled when eligible, disabled (label only, no hint) while Octavia
 * has it PENDING_* (the sole `lbDeleteEligible` blocker).
 */
export function lbDeleteMenuState(
  elig: boolean,
  ownership: Pick<EditGateResult, "editable" | "lockReason">,
): LbDeleteMenuState {
  if (!ownership.editable) {
    return {
      glyph: "lock",
      disabled: true,
      hint: LOCK_REASON_SHORT[ownership.lockReason ?? "not-owned"],
    };
  }
  return { glyph: "trash", disabled: !elig };
}

export type ListColumn = ListColumnOf<LoadBalancerRow>;
export type LoadBalancerResourceConfig = GenericResourceConfig<LoadBalancerRow>;

/* --------------------------------- cells ----------------------------------- */

/**
 * Name cell — links to the detail page `/load-balancers/[id]`, matching every
 * other resource's `NameCell`.
 */
export function LbNameCell({ id, name }: { id: string; name: string }) {
  return (
    <ResourceNameLink
      href={`/load-balancers/${id}`}
      name={name}
      onClick={(e) => e.stopPropagation()}
    />
  );
}

/** Listener/Pool count — every value, including zero, renders through the same
 *  neutral mono Badge, never an amber "no IPs" warning treatment. */
export function LbCountCell({ count }: { count: number }) {
  return (
    <Badge tone="neutral" mono size="sm">
      {count}
    </Badge>
  );
}

export function LbAzCell({ az }: { az: string | null }) {
  return <MonoCell value={az ?? "—"} muted />;
}

/* --------------------------------- columns -------------------------------- */
// Default visible: Name · Operating status · Provisioning status · VIP address ·
// Provider · Created. Optional (off by default): Listener count · Pool count ·
// Availability zone. Name/Operating/Provisioning are locked (two adjacent
// status columns).

const columns: ListColumn[] = [
  {
    key: "name",
    header: "Name",
    colClass: "locked",
    sortable: true,
    sortAccessor: (r) => r.name,
    cell: (r) => <LbNameCell id={r.id} name={r.name} />,
  },
  {
    key: "operatingStatus",
    header: "Operating Status",
    colClass: "locked",
    sortable: true,
    sortAccessor: (r) => lbOperatingLabel(r.operatingStatus),
    cell: (r) => <OperatingStatusCell status={r.operatingStatus} />,
  },
  {
    key: "provisioningStatus",
    header: "Provisioning Status",
    colClass: "locked",
    sortable: true,
    sortAccessor: (r) => lbProvisioningLabel(r.provisioningStatus),
    cell: (r) => <ProvisioningStatusCell status={r.provisioningStatus} />,
  },
  {
    key: "vip",
    header: "VIP Address",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => r.vip,
    // Plain weight, not `strong`: the VIP is not this row's identity — Name
    // is. `strong` stays on the floating-ips list, where the address IS the
    // row's identity.
    cell: (r) => <CopyCell value={r.vip} label="VIP address" />,
  },
  {
    key: "provider",
    header: "Provider",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => r.provider,
    cell: (r) => <MonoCell value={r.provider} muted />,
  },
  {
    key: "created",
    header: "Created",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => new Date(r.createdAt).getTime(),
    cell: (r) => <MutedCell value={formatDateTime(r.createdAt)} />,
  },
  {
    key: "listenerCount",
    header: "Listeners",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.listenerCount,
    cell: (r) => <LbCountCell count={r.listenerCount} />,
  },
  {
    key: "poolCount",
    header: "Pools",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.poolCount,
    cell: (r) => <LbCountCell count={r.poolCount} />,
  },
  {
    key: "az",
    header: "Availability Zone",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.az ?? "",
    cell: (r) => <LbAzCell az={r.az} />,
  },
];

/* ------------------------------- filter fields ----------------------------- */
// Operating status / Provider are static+derived facets; Provisioning status
// collapses every PENDING_* value into one "In progress" option via
// `getValue`, no special matcher needed. Provider is a DYNAMIC-option facet — derives its
// distinct values from the rows at render time (same as Networks' networkType facet).

const filterFields: FilterFieldConfig<LoadBalancerRow>[] = [
  { key: "name", label: "Name", freeText: true, getValue: (r) => r.name },
  {
    key: "operatingStatus",
    label: "Operating Status",
    getValue: (r) => r.operatingStatus,
    options: [
      { value: "ONLINE", label: "Online" },
      { value: "DEGRADED", label: "Degraded" },
      { value: "DRAINING", label: "Draining" },
      { value: "NO_MONITOR", label: "No monitor" },
      { value: "OFFLINE", label: "Offline" },
      { value: "ERROR", label: "Error" },
    ],
  },
  {
    key: "provisioningStatus",
    label: "Provisioning Status",
    getValue: (r) => (isPendingProvisioning(r.provisioningStatus) ? "PENDING" : r.provisioningStatus),
    options: [
      { value: "ACTIVE", label: "Active" },
      { value: "PENDING", label: "In progress" },
      { value: "ERROR", label: "Error" },
      { value: "DELETED", label: "Deleted" },
    ],
  },
  // Provider's option list derives from the rows (dynamic facet) — no fixed
  // `options` here, same pattern as Networks' networkType facet.
  { key: "provider", label: "Provider", getValue: (r) => r.provider },
];

/* ------------------------------ placeholder data -------------------------- */
// Ten sample rows: spans every operating/provisioning status (incl. all three
// PENDING_* + the ERROR/ERROR row), both providers (amphora/ovn), and varying
// listener/pool counts (incl. zero).

const placeholderRows: LoadBalancerRow[] = [
  { id: "lb1", name: "lb-prod-web", operatingStatus: "ONLINE", provisioningStatus: "ACTIVE", vip: "10.0.4.40", provider: "amphora", createdAt: "2025-11-12T09:20:00Z", listenerCount: 2, poolCount: 2, az: "fra1-a" },
  { id: "lb2", name: "lb-prod-api", operatingStatus: "ONLINE", provisioningStatus: "ACTIVE", vip: "10.0.4.41", provider: "amphora", createdAt: "2025-12-02T14:05:00Z", listenerCount: 1, poolCount: 1, az: "fra1-a" },
  { id: "lb3", name: "lb-staging", operatingStatus: "DEGRADED", provisioningStatus: "ACTIVE", vip: "10.0.6.18", provider: "amphora", createdAt: "2026-01-18T11:40:00Z", listenerCount: 2, poolCount: 3, az: "fra1-b" },
  { id: "lb4", name: "lb-internal", operatingStatus: "ONLINE", provisioningStatus: "ACTIVE", vip: "10.0.8.9", provider: "ovn", createdAt: "2026-02-22T08:10:00Z", listenerCount: 1, poolCount: 1, az: "fra1-a" },
  { id: "lb5", name: "lb-new-edge", operatingStatus: "OFFLINE", provisioningStatus: "PENDING_CREATE", vip: "10.0.4.52", provider: "amphora", createdAt: "2026-06-30T07:55:00Z", listenerCount: 0, poolCount: 0, az: "fra1-c" },
  { id: "lb6", name: "lb-checkout", operatingStatus: "ONLINE", provisioningStatus: "PENDING_UPDATE", vip: "10.0.4.44", provider: "amphora", createdAt: "2026-03-09T16:30:00Z", listenerCount: 3, poolCount: 2, az: "fra1-a" },
  { id: "lb7", name: "lb-batch", operatingStatus: "DRAINING", provisioningStatus: "ACTIVE", vip: "10.0.7.21", provider: "amphora", createdAt: "2026-04-14T13:00:00Z", listenerCount: 1, poolCount: 1, az: "fra1-c" },
  { id: "lb8", name: "lb-cache", operatingStatus: "NO_MONITOR", provisioningStatus: "ACTIVE", vip: "10.0.9.6", provider: "amphora", createdAt: "2026-05-01T10:15:00Z", listenerCount: 1, poolCount: 1, az: "fra1-b" },
  { id: "lb9", name: "lb-legacy", operatingStatus: "ERROR", provisioningStatus: "ERROR", vip: "10.0.3.5", provider: "amphora", createdAt: "2025-08-21T19:45:00Z", listenerCount: 1, poolCount: 0, az: "fra1-c" },
  { id: "lb10", name: "lb-old-dmz", operatingStatus: "OFFLINE", provisioningStatus: "PENDING_DELETE", vip: "10.0.3.8", provider: "amphora", createdAt: "2025-09-30T12:00:00Z", listenerCount: 1, poolCount: 1, az: "fra1-c" },
];

/* ------------------------------- config map ------------------------------- */
// The create surface is a composable full-page create at /load-balancers/new,
// so `createHref`/`createLabel` are wired and the generic ListEmpty renders the
// "Create Load Balancer" CTA in both the header and the empty state.

export const loadBalancersConfig: LoadBalancerResourceConfig = {
  type: "load-balancers",
  apiResource: "loadbalancers",
  apiPath: "/v2/lbaas/loadbalancers",
  title: "Load Balancers",
  subtitle:
    "Load balancers distribute traffic across pools of members behind a single virtual IP.",
  icon: LoadBalancerIcon,
  createHref: "/load-balancers/new",
  createLabel: "Create Load Balancer",
  filterPlaceholder: "Filter by name, status or provider…",
  emptyTitle: "No load balancers yet",
  emptyMessage:
    "Create a load balancer to distribute traffic across a pool of members behind a single virtual IP.",
  emptyFilteredText: "No load balancers match your filters",
  filterFields,
  columns,
  placeholderRows,
  // Created uses a numeric (epoch ms) sortAccessor; listenerCount/poolCount are
  // real numbers too.
  numericSortKeys: ["created", "listenerCount", "poolCount"],
  storageKey: "cf-lb-colvis",
  colvisTitleId: "cf-lb-colvis-title",
  columnStorageKey: "cf-lb-cols",
  density: "compact",
  // No "Updated HH:MM:SS" stamp is rendered — same as Networks/Ports/Routers.
  refreshMessage: "Showing the latest load balancers.",
  renderLoading: () => <ListLoading {...LOAD_BALANCERS_LOADING} />,
};
