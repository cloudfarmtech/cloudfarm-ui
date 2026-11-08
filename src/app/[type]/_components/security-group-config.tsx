"use client";

import { FirewallIcon } from "@/components/icons";

import {
  RuleCountCell,
  SecurityGroupNameCell,
  SecurityGroupDescriptionCell,
  SharedCell,
} from "./security-group-cells";
import { CopyCell } from "./cells";
import { ListLoading } from "./states";
import { SECURITY_GROUPS_LOADING } from "./list-loading-columns";
import { shortId } from "@/lib/format";
import type {
  FilterFieldConfig,
  ListColumnOf,
} from "./_lib/list-config";
import type { GenericResourceConfig } from "./_lib/list-adapter";

/* ---------------------------------- types --------------------------------- */

/** A single security-group rule, in the compact shape the list needs for the
 *  derived rule-count column + its hover mini-table. The detail page carries the
 *  full rule model; the list only needs direction + the four summary fields. */
export interface SecurityGroupRuleLite {
  direction: "ingress" | "egress";
  /** Ether type — "IPv4" / "IPv6". */
  ether: string;
  /** Protocol display — "TCP" / "Any" / … (already humanised). */
  protocol: string;
  /** Port-range display — "80" / "1–65535" / "Any" / "Type 8 / Code 0". */
  ports: string;
  /** Remote display — a CIDR, a peer-group name, or "Any". */
  remote: string;
}

export interface SecurityGroupRow {
  /** Full Neutron id — the row key + the detail-route segment. */
  id: string;
  name: string;
  description: string;
  /** RBAC-shared (read-only) — drives the optional Shared column. */
  shared: boolean;
  /** The project's un-deletable `default` group. */
  isDefault: boolean;
  /** In use by a port — drives the simulated 409 SecurityGroupInUse on delete
   *  (membership is not pre-flighted per row; Neutron is the backstop). */
  inUse: boolean;
  created: string;
  /** The group's rules (embedded in the Neutron list GET). The Rule-count column
   *  is `rules.length`; the hover mini-table reads the rules themselves. */
  rules: SecurityGroupRuleLite[];
  /** Owning project (admin-only column). */
  project?: { name: string; id: string };
}

export type ListColumn = ListColumnOf<SecurityGroupRow>;

// The resource-config surface is the SecurityGroupRow specialization of the
// generic adapter surface (`GenericResourceConfig<Row>`, see
// `_lib/list-adapter.ts`).
export type SecurityGroupResourceConfig = GenericResourceConfig<SecurityGroupRow>;

/* --------------------------------- helpers -------------------------------- */

/** A group is deletable when it is not the project's `default` group. Neutron
 *  blocks deleting `default` (SecurityGroupCannotRemoveDefault); in-use groups
 *  return 409 on the attempt rather than being pre-flighted. Pure. */
export function canDelete(sg: Pick<SecurityGroupRow, "isDefault">): boolean {
  return !sg.isDefault;
}

/* --------------------------------- columns -------------------------------- */
// Default visible: Name · Description · Rule count.
// Optional (column popover, hidden): Shared · Created · ID.
// Project is inserted (optional) only for admin sessions (in the ListView).
// Name is locked (always shown). No Status / Admin-state column — an SG has
// neither field.

const columns: ListColumn[] = [
  {
    key: "name",
    header: "Name",
    colClass: "locked",
    sortable: true,
    sortAccessor: (r) => r.name,
    cell: (r) => <SecurityGroupNameCell row={r} />,
  },
  {
    key: "description",
    header: "Description",
    colClass: "default",
    sortable: false,
    cell: (r) => <SecurityGroupDescriptionCell value={r.description} />,
  },
  {
    key: "rules",
    header: "Rule Count",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => r.rules.length,
    cell: (r) => <RuleCountCell rules={r.rules} />,
  },
  {
    key: "shared",
    header: "Shared",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => (r.shared ? "0" : "1"),
    cell: (r) => <SharedCell shared={r.shared} />,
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
    key: "id",
    header: "ID",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.id,
    cell: (r) => <CopyCell value={r.id} display={shortId(r.id)} label="security group ID" muted />,
  },
];

// Admin-only Project column, appended by `SecurityGroupListView` when the
// session carries an admin role.
export const securityGroupProjectColumn: ListColumn = {
  key: "project",
  header: "Project",
  colClass: "optional",
  sortable: true,
  sortAccessor: (r) => r.project?.name ?? "",
  cell: (r) => (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-[var(--space-2)]">
      <span className="text-[length:var(--fs-sm)] text-[var(--text-heading)]">{r.project?.name ?? "—"}</span>
      {r.project?.id ? <span className="font-mono text-[length:var(--fs-xs)] text-[var(--text-muted)]">{r.project.id}</span> : null}
    </span>
  ),
};

// Each field carries its own `getValue` row accessor so the generic's
// filterFields memo and `applyFilterTokens` read these rows with no
// SecurityGroupRow-specific cast.
const filterFields: FilterFieldConfig<SecurityGroupRow>[] = [
  { key: "name", label: "Name", freeText: true, getValue: (r) => r.name },
  { key: "description", label: "Description", freeText: true, getValue: (r) => r.description },
  { key: "id", label: "ID", freeText: true, getValue: (r) => r.id },
  {
    key: "shared",
    label: "Shared",
    getValue: (r) => String(r.shared),
    options: [
      { value: "true", label: "Shared" },
      { value: "false", label: "Not shared" },
    ],
  },
];

/* ------------------------------ placeholder data -------------------------- */

// Placeholder rows (8 groups): the un-deletable `default`, shared vs not, in-use
// vs free, varying rule counts (incl. a 0-rule group), and a shared group. The
// live list reads Neutron directly; rule count + the hover mini-table both
// read the embedded security_group_rules (no join).
const r = (
  direction: "ingress" | "egress",
  ether: string,
  protocol: string,
  ports: string,
  remote: string,
): SecurityGroupRuleLite => ({ direction, ether, protocol, ports, remote });

const PROJECT = { name: "platform-team", id: "00000000-cccc-4ddd-8eee-000000000001" };

const placeholderRows: SecurityGroupRow[] = [
  {
    id: "d1e9c47e-7a40-4b21-9c0f-2ad7e1b35a90",
    name: "default",
    description: "Default security group",
    shared: false,
    isDefault: true,
    inUse: true,
    created: "01 Jun 2026",
    rules: [
      r("egress", "IPv4", "Any", "Any", "Any"),
      r("egress", "IPv6", "Any", "Any", "Any"),
      r("ingress", "IPv4", "Any", "Any", "default"),
      r("ingress", "IPv6", "Any", "Any", "default"),
    ],
    project: PROJECT,
  },
  {
    id: "a1f7c93e-2b04-4f51-8d6a-9c1e44b0e2f7",
    name: "web-tier",
    description: "Public ingress for the web tier (80/443) + intra-group",
    shared: false,
    isDefault: false,
    inUse: true,
    created: "07 Jun 2026",
    rules: [
      r("egress", "IPv4", "Any", "Any", "Any"),
      r("egress", "IPv6", "Any", "Any", "Any"),
      r("ingress", "IPv4", "Any", "Any", "web-tier"),
      r("ingress", "IPv4", "TCP", "80", "0.0.0.0/0"),
      r("ingress", "IPv4", "TCP", "443", "0.0.0.0/0"),
      r("ingress", "IPv4", "TCP", "22", "10.8.0.0/16"),
    ],
    project: PROJECT,
  },
  {
    id: "5c220a31-7d18-4b4c-9d5e-1a2b3c4d5e61",
    name: "db-tier",
    description: "Postgres from app tier only",
    shared: false,
    isDefault: false,
    inUse: true,
    created: "07 Jun 2026",
    rules: [
      r("egress", "IPv4", "Any", "Any", "Any"),
      r("egress", "IPv6", "Any", "Any", "Any"),
      r("ingress", "IPv4", "Any", "Any", "db-tier"),
      r("ingress", "IPv4", "TCP", "5432", "web-tier"),
      r("ingress", "IPv4", "TCP", "22", "10.8.0.0/16"),
    ],
    project: PROJECT,
  },
  {
    id: "b8e10a92-3a4b-4c5d-8e6f-2b3c4d5e6f72",
    name: "bastion-ssh",
    description: "SSH from the corporate VPN range",
    shared: false,
    isDefault: false,
    inUse: false,
    created: "11 Jun 2026",
    rules: [
      r("egress", "IPv4", "Any", "Any", "Any"),
      r("ingress", "IPv4", "TCP", "22", "10.8.0.0/16"),
    ],
    project: PROJECT,
  },
  {
    id: "d4a03f57-4b5c-4d6e-9f7a-3c4d5e6f7a83",
    name: "cache-tier",
    description: "Redis between cache members",
    shared: false,
    isDefault: false,
    inUse: false,
    created: "14 Jun 2026",
    rules: [
      r("egress", "IPv4", "Any", "Any", "Any"),
      r("ingress", "IPv4", "Any", "Any", "cache-tier"),
      r("ingress", "IPv4", "TCP", "6379", "cache-tier"),
    ],
    project: PROJECT,
  },
  {
    id: "e9b31c44-5c6d-4e7f-8a8b-4d5e6f7a8b94",
    name: "lb-frontend",
    description: "Shared ingress set for load balancers",
    shared: true,
    isDefault: false,
    inUse: false,
    created: "18 Jun 2026",
    rules: [
      r("egress", "IPv4", "Any", "Any", "Any"),
      r("egress", "IPv6", "Any", "Any", "Any"),
      r("ingress", "IPv4", "TCP", "80", "0.0.0.0/0"),
      r("ingress", "IPv4", "TCP", "443", "0.0.0.0/0"),
    ],
    project: PROJECT,
  },
  {
    id: "f2c88e61-6d7e-4f8a-9b9c-5e6f7a8b9ca5",
    name: "monitoring",
    description: "Metrics scrape (9100/9090)",
    shared: false,
    isDefault: false,
    inUse: false,
    created: "21 Jun 2026",
    rules: [
      r("egress", "IPv4", "Any", "Any", "Any"),
      r("ingress", "IPv4", "TCP", "9100", "10.0.0.0/8"),
      r("ingress", "IPv4", "TCP", "9090", "10.0.0.0/8"),
    ],
    project: PROJECT,
  },
  {
    id: "0b513e8a-7c1d-4a90-9e2f-6d4f3a5b9c47",
    name: "blue-green-spare",
    description: "",
    shared: false,
    isDefault: false,
    inUse: false,
    created: "27 Jun 2026",
    rules: [],
    project: PROJECT,
  },
];

/* ------------------------------- config map ------------------------------- */

export const securityGroupsConfig: SecurityGroupResourceConfig = {
  type: "security-groups",
  apiResource: "security-groups",
  // Direct Neutron (no skyline endpoint), read via the
  // /api/openstack/<region>/network/v2.0 proxy. Path recorded for the slug→API map.
  apiPath: "/network/v2.0/security-groups",
  title: "Security Groups",
  subtitle:
    "Firewall rule sets that control inbound and outbound traffic for your instances.",
  icon: FirewallIcon,
  // Create opens a dialog (not a route) — no createHref; the header CTA + the
  // empty-state CTA are supplied by `SecurityGroupListView` via `headerActions`/
  // `renderEmpty`, both closing over the same `createOpen` state.
  createLabel: "Create Security Group",
  filterPlaceholder: "Filter by name, description, ID…",
  emptyTitle: "No security groups yet",
  emptyMessage:
    "A security group is a set of ingress/egress rules you attach to instances. Create one to control which traffic reaches your instances. (Most projects already have a default group.)",
  emptyFilteredText: "No security groups match your filters",
  filterFields,
  columns,
  placeholderRows,
  // The generic's `orderRows` only compares numerically for keys listed here.
  // "rules" is the ONLY column whose `sortAccessor` returns a number (rule
  // count) — every other column returns a string (including "shared", whose
  // accessor returns "0"/"1" as strings).
  numericSortKeys: ["rules"],
  storageKey: "cf-secgroups-colvis",
  colvisTitleId: "cf-secgroup-colvis-title",
  columnStorageKey: "cf-secgroups-cols",
  density: "compact",
  // The manual Refresh button renders, so the toast body must carry this
  // resource's own noun.
  refreshMessage: "Showing the latest security groups.",
  errorLabel: "security groups",
  errorServiceLabel: "networking",
  renderLoading: () => <ListLoading {...SECURITY_GROUPS_LOADING} />,
};
