"use client";

import { ServerGroupIcon } from "@/components/icons";
import { ListLoading } from "./states";
import { SERVER_GROUPS_LOADING } from "./list-loading-columns";

import {
  MaxCell,
  MembersCell,
  PolicyBadge,
  policyLabel,
  type ServerGroupPolicy,
} from "./server-group-cells";
import type {
  FilterFieldConfig,
  ListColumnOf,
} from "./_lib/list-config";
import type { GenericResourceConfig } from "./_lib/list-adapter";

/* ---------------------------------- types --------------------------------- */

export interface ServerGroupRow {
  /** `server_group.id` — mono, copy affordance (dialog-only). */
  id: string;
  /** `server_group.name` — the row identity (opens View-details). */
  name: string;
  /** `server_group.policy` — the single MV 2.79 policy string. */
  policy: ServerGroupPolicy;
  /** `server_group.rules.max_server_per_host` — anti-affinity only; null = Nova
   *  default. */
  max: number | null;
  /** Owning project — admin/all-users context only. */
  project: string;
  /** Owning user — dialog-only (admin context). */
  user: string;
  /** `server_group.members` — instance UUIDs, name-resolved via listServers(). */
  members: string[];
}

export type ListColumn = ListColumnOf<ServerGroupRow>;

// ServerGroupResourceConfig is the generic adapter surface
// (`GenericResourceConfig<ServerGroupRow>`, see `_lib/list-adapter.ts`) plus
// the one bespoke field the generic has no slot for: the instance directory
// (the View dialog's member name-join source).
export interface ServerGroupResourceConfig
  extends GenericResourceConfig<ServerGroupRow> {
  /** Instance directory (listServers() join source) — the base/build-time
   *  placeholder value; `ServerGroupListView` supplies the live directory from
   *  the Nova server list (`use-server-groups.ts`) instead. */
  servers: Record<string, string>;
}

/* --------------------------------- columns -------------------------------- */
// Default visible: Name (locked) · Policy · Members.
// Optional (column popover, hidden): Max/host · Project (admin sessions only).
// No status column — server groups are immutable and stateless.

/**
 * The three body columns. `servers` (the live instance directory) and `onView`
 * (the View dialog opener) are what makes the Members cell navigable; without
 * them — the static default below, the placeholder rows — it renders a plain
 * "N instances" phrase.
 */
export function buildServerGroupBodyColumns({
  servers = {},
  onView,
}: {
  servers?: Record<string, string>;
  onView?: (row: ServerGroupRow) => void;
} = {}): ListColumn[] {
  return [
    {
      key: "policy",
      header: "Policy",
      colClass: "default",
      sortable: true,
      sortAccessor: (r) => policyLabel(r.policy),
      cell: (r) => <PolicyBadge policy={r.policy} />,
    },
    {
      key: "members",
      header: "Members",
      colClass: "default",
      sortable: true,
      sortAccessor: (r) => r.members.length,
      cell: (r) => (
        <MembersCell
          members={r.members}
          servers={servers}
          onView={onView ? () => onView(r) : undefined}
        />
      ),
    },
    {
      key: "max",
      header: "Max/Host",
      colClass: "optional",
      sortable: true,
      sortAccessor: (r) => (r.policy === "anti-affinity" && r.max != null ? r.max : -1),
      cell: (r) => <MaxCell policy={r.policy} max={r.max} />,
    },
  ];
}

const columns: ListColumn[] = buildServerGroupBodyColumns();

// Every filterable field carries its own `getValue` row accessor (required by
// the generic's `applyFilterTokens`/`deriveFilterFields`; omitting it on a
// fixed-`options` field silently matches zero rows): `name` substring-matches
// the raw name, `policy` strict-equals the raw (non-friendly) token.
const filterFields: FilterFieldConfig<ServerGroupRow>[] = [
  { key: "name", label: "Name", freeText: true, getValue: (r) => r.name },
  {
    key: "policy",
    label: "Policy",
    getValue: (r) => r.policy,
    options: [
      { value: "anti-affinity", label: "Anti-affinity" },
      { value: "affinity", label: "Affinity" },
      { value: "soft-anti-affinity", label: "Soft anti-affinity" },
      { value: "soft-affinity", label: "Soft affinity" },
    ],
  },
];

/* ------------------------------ placeholder data -------------------------- */
// Placeholder instance directory — the listServers() name-join source.
const SERVERS: Record<string, string> = {
  "6f1c2a4e-12ab-4c3d-9e10-aa01bb02cc03": "web-01",
  "7a2d3b5f-23bc-4d4e-8f21-bb12cc13dd14": "web-02",
  "8b3e4c60-34cd-4e5f-9032-cc23dd24ee25": "web-03",
  "9c4f5d71-45de-4f60-a143-dd34ee35ff36": "db-primary",
  "a0506e82-56ef-4071-b254-ee45ff46aa47": "redis-01",
  "b1617f93-67f0-4182-c365-ff56aa57bb58": "redis-02",
  "c2728004-7801-4293-d476-aa67bb68cc69": "worker-01",
  "d3839115-8912-43a4-e587-bb78cc79dd70": "worker-02",
  "e4940226-9023-44b5-f698-cc89dd80ee81": "worker-03",
  "f5051337-a134-45c6-0709-dd90ee91ff92": "gpu-01",
  "06162448-b245-46d7-181a-ee01ff02aa03": "gpu-02",
};

// Placeholder rows (6 groups across all four policies). `db-pair` carries one
// member UUID NOT in the directory (the unresolved-fallback case); `edge-spare`
// is an empty group.
const placeholderRows: ServerGroupRow[] = [
  {
    id: "sg-7f3a",
    name: "web-frontend",
    policy: "anti-affinity",
    max: 1,
    project: "platform-team",
    user: "user.one",
    members: [
      "6f1c2a4e-12ab-4c3d-9e10-aa01bb02cc03",
      "7a2d3b5f-23bc-4d4e-8f21-bb12cc13dd14",
      "8b3e4c60-34cd-4e5f-9032-cc23dd24ee25",
    ],
  },
  {
    id: "sg-2c91",
    name: "db-pair",
    policy: "anti-affinity",
    max: null,
    project: "platform-team",
    user: "user.one",
    members: [
      "9c4f5d71-45de-4f60-a143-dd34ee35ff36",
      "11223344-aaaa-4bbb-8ccc-557788990011",
    ],
  },
  {
    id: "sg-9b04",
    name: "cache-ring",
    policy: "affinity",
    max: null,
    project: "platform-team",
    user: "user.two",
    members: [
      "a0506e82-56ef-4071-b254-ee45ff46aa47",
      "b1617f93-67f0-4182-c365-ff56aa57bb58",
    ],
  },
  {
    id: "sg-4e18",
    name: "batch-pool",
    policy: "soft-anti-affinity",
    max: null,
    project: "data-eng",
    user: "svc-batch",
    members: [
      "c2728004-7801-4293-d476-aa67bb68cc69",
      "d3839115-8912-43a4-e587-bb78cc79dd70",
      "e4940226-9023-44b5-f698-cc89dd80ee81",
    ],
  },
  {
    id: "sg-6a55",
    name: "ml-train",
    policy: "soft-affinity",
    max: null,
    project: "data-eng",
    user: "user.three",
    members: [
      "f5051337-a134-45c6-0709-dd90ee91ff92",
      "06162448-b245-46d7-181a-ee01ff02aa03",
    ],
  },
  {
    id: "sg-0d72",
    name: "edge-spare",
    policy: "anti-affinity",
    max: 2,
    project: "platform-team",
    user: "user.one",
    members: [],
  },
];

/* ------------------------------- config map ------------------------------- */

// The BASE config: shape + copy + the three body columns (Policy · Members ·
// Max/host). It intentionally OMITS the Name column (opens the View dialog —
// needs live `setView` state) and the admin-only Project column, and carries no
// `useController`/`headerActions`/`renderEmpty` — those slots need live state
// (the create/view/delete dialogs, the admin flag) that only exists once
// mounted. `ServerGroupListView` builds the full, render-ready config via
// `buildServerGroupsConfig` (`server-group-list-controller.tsx`), spreading
// this base and filling in every stateful slot. Registered in `RESOURCE_CONFIGS`
// for registry completeness (server-groups keeps its own `page.tsx` branch, so
// the registry entry is not on the render path, but must still be shape-valid).

export const serverGroupsConfig: ServerGroupResourceConfig = {
  type: "server-groups",
  apiResource: "os-server-groups",
  apiPath: "/os-server-groups",
  title: "Server Groups",
  subtitle: "Scheduling hints that keep instances together or apart across hosts.",
  icon: ServerGroupIcon,
  createLabel: "Create Server Group",
  refreshMessage: "Showing the latest server groups.",
  filterPlaceholder: "Filter by name or policy…",
  emptyTitle: "No server groups yet",
  emptyMessage:
    "Server groups are optional scheduling hints that keep instances together or apart across hosts. Create one, then select it when you launch an instance.",
  emptyFilteredText: "No server groups match your filters",
  errorLabel: "server groups",
  errorServiceLabel: "compute",
  filterFields,
  columns,
  placeholderRows,
  servers: SERVERS,
  // `members`/`max` sortAccessors both return numbers (member count / host
  // cap) — the generic's `orderRows` only compares numerically for keys listed
  // here (it does not auto-detect).
  numericSortKeys: ["members", "max"],
  storageKey: "cf-servergroups-colvis",
  colvisTitleId: "cf-sg-colvis-title",
  columnStorageKey: "cf-servergroups-cols",
  density: "compact",
  // Error is the shared `ListError`, reached through the `errorLabel` /
  // `errorServiceLabel` pair above. Loading goes through the shared
  // `ListLoading`. renderEmpty needs the live `setCreateOpen` setter and is added by
  // `buildServerGroupsConfig` instead.
  renderLoading: () => <ListLoading {...SERVER_GROUPS_LOADING} />,
};
