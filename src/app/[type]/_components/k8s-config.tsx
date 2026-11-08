"use client";


import { StatusIndicator, type StatusKind } from "@/components/patterns/status-indicator";
import { KubernetesIcon } from "@/components/icons";
import { formatDateTime } from "@/lib/format";

import { MutedCell } from "./cells";
import type { ClusterRow } from "@/hooks/use-k8s";
import type { GenericResourceConfig } from "./_lib/list-adapter";
import type { ListColumnOf } from "./_lib/list-config";
import { ResourceNameLink } from "@/components/patterns/ResourceNameLink";

/**
 * Kubernetes (Magnum) list config. The Name column links to the detail page
 * (`/k8s/[id]`, K8sDetailClient), matching every other resource's
 * `NameCell`. Selection + bulk delete ship (`K8sListView` wires
 * `useK8sListController` via `useController`) — no per-row kebab menu: a
 * cluster's own detail page already carries single-cluster Delete, so the
 * list only needs the checkbox + selection-bar path. `selectable` is left at
 * its default (`true`) rather than asserted, like most enabled configs.
 */

/* --------------------------------- status --------------------------------- */

// Status vocabulary — Ready / Creating / Updating / Failed — used system-wide
// (list + detail); the *_FAILED family collapses to "Failed".
// CLUSTER-scoped. Node groups have their own, lifecycle-pure vocabulary
// (`NG_STATUS`, k8s-detail-view.ts) — "Degraded" stays off every node-group
// row; it is a cluster-level state only.
export const K8S_STATUS: Record<string, { kind: StatusKind; label: string }> = {
  CREATE_IN_PROGRESS: { kind: "progress", label: "Creating" },
  CREATE_COMPLETE: { kind: "success", label: "Ready" },
  CREATE_FAILED: { kind: "error", label: "Failed" },
  UPDATE_IN_PROGRESS: { kind: "progress", label: "Updating" },
  UPDATE_COMPLETE: { kind: "success", label: "Ready" },
  UPDATE_FAILED: { kind: "error", label: "Failed" },
  DELETE_IN_PROGRESS: { kind: "progress", label: "Deleting" },
  DELETE_FAILED: { kind: "error", label: "Failed" },
  ROLLBACK_IN_PROGRESS: { kind: "progress", label: "Rolling back" },
  ROLLBACK_COMPLETE: { kind: "warning", label: "Rolled back" },
  ROLLBACK_FAILED: { kind: "error", label: "Failed" },
};

export function clusterStatusLabel(status: string): string {
  return K8S_STATUS[status]?.label ?? status;
}

/** The precondition failure: Magnum is absent from the service catalog
 *  (`serviceBase("magnum")` throws a plain, code-less Error) — distinct from an
 *  outage, and free of the raw catalog token + endpoint path `catalog.ts`'s
 *  developer-facing Error carries (CONTRIBUTING.md, "Required states").
 *  Mirrors LB_CATALOG_MISSING_MESSAGE. */
export const K8S_CATALOG_MISSING_TITLE =
  "Kubernetes isn’t available in this region";
/** Mirrors LB_CATALOG_MISSING_MESSAGE's shape for the `unavailable` tone: the
 *  body names who CAN change this, since the user cannot. */
export const K8S_CATALOG_MISSING_MESSAGE =
  "This region doesn’t offer managed Kubernetes clusters. Your cloud operator can tell you which regions do.";

/** Status cell — the Magnum lifecycle status drives the chip's kind/label;
 *  `health` (Magnum's separate `health_status` field) rides along as a
 *  `note` ONLY when the cluster is otherwise settled (`success`) but its
 *  health check disagrees — an unhealthy cluster mid-CREATE/UPDATE already
 *  shows its own transitional label and would be misleading with a second,
 *  contradictory note. */
export function ClusterStatusCell({ status, health }: { status: string; health?: string }) {
  const p = K8S_STATUS[status] ?? { kind: "neutral" as StatusKind, label: status };
  // The list column's `note` reads "Unhealthy"; the detail page's header chip
  // and Health section take their wording from `HEALTH_MAP` in
  // `k8s-detail-view.ts`.
  const note = p.kind === "success" && health && health !== "HEALTHY" ? "Unhealthy" : undefined;
  return <StatusIndicator kind={note ? "warning" : p.kind} label={p.label} note={note} size="sm" />;
}

/* --------------------------------- cells ----------------------------------- */

function ClusterNameCell({ id, name }: { id: string; name: string }) {
  return (
    <ResourceNameLink
      href={`/k8s/${id}`}
      name={name}
      onClick={(e) => e.stopPropagation()}
    />
  );
}

/* --------------------------------- columns -------------------------------- */
// Default visible: Name, Status, Version, Control Plane, Workers. Optional
// (off by default): Created. Name/Status are locked.

const columns: ListColumnOf<ClusterRow>[] = [
  {
    key: "name",
    header: "Name",
    colClass: "locked",
    sortable: true,
    sortAccessor: (r) => r.name,
    cell: (r) => <ClusterNameCell id={r.id} name={r.name} />,
  },
  {
    key: "status",
    header: "Status",
    colClass: "locked",
    sortable: true,
    sortAccessor: (r) => clusterStatusLabel(r.status),
    cell: (r) => <ClusterStatusCell status={r.status} health={r.healthStatus} />,
  },
  {
    key: "version",
    header: "Version",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => r.version,
    cell: (r) => <MutedCell value={r.version || "—"} />,
  },
  {
    key: "masters",
    header: "Control Plane",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => r.masters,
    cell: (r) => String(r.masters),
  },
  {
    key: "nodes",
    header: "Workers",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => r.nodes,
    cell: (r) => String(r.nodes),
  },
  {
    key: "created",
    header: "Created",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => new Date(r.created).getTime(),
    cell: (r) => <MutedCell value={formatDateTime(r.created)} />,
  },
];

/* ------------------------------- filter fields ----------------------------- */

const filterFields: GenericResourceConfig<ClusterRow>["filterFields"] = [
  { key: "name", label: "Name", freeText: true, getValue: (r) => r.name },
  {
    key: "status",
    label: "Status",
    options: Array.from(new Set(Object.values(K8S_STATUS).map((s) => s.label))).map((label) => ({
      value: label,
      label,
    })),
    getValue: (r) => clusterStatusLabel(r.status),
  },
];

/* ------------------------------ placeholder data -------------------------- */
// Loading-skeleton shape only (`ResourceListClient` falls back to this array
// when no `rows` prop is passed; the wired `K8sListView` always passes live
// `rows`, so these values are never rendered, only their shape/count while the
// table skeletons).

const placeholderRows: ClusterRow[] = [
  { id: "c1", name: "cluster-prod", status: "CREATE_COMPLETE", healthStatus: "HEALTHY", version: "1.29.3", masters: 3, nodes: 5, created: "2025-01-12T09:20:00Z" },
  { id: "c2", name: "cluster-staging", status: "CREATE_IN_PROGRESS", healthStatus: "", version: "1.29.3", masters: 1, nodes: 2, created: "2025-01-30T07:55:00Z" },
  { id: "c3", name: "cluster-dev", status: "UPDATE_FAILED", healthStatus: "UNHEALTHY", version: "1.28.9", masters: 1, nodes: 1, created: "2024-11-14T13:00:00Z" },
];

/* ------------------------------- config map ------------------------------- */

export const k8sConfig: GenericResourceConfig<ClusterRow> = {
  type: "k8s",
  apiResource: "clusters",
  apiPath: "/clusters",
  title: "Kubernetes",
  icon: KubernetesIcon,
  createLabel: "Create Cluster",
  createHref: "/k8s/new",
  filterPlaceholder: "Filter by name, status…",
  filterFields,
  columns,
  placeholderRows,
  // masters/nodes are real numbers; created's sortAccessor returns epoch ms.
  numericSortKeys: ["masters", "nodes", "created"],
  storageKey: "k8s.filters",
  colvisTitleId: "k8s-colvis",
  columnStorageKey: "k8s.columns",
  density: "compact",
  emptyTitle: "No clusters yet",
  emptyMessage: "Create a Kubernetes cluster to get started.",
  emptyFilteredText: "No clusters match your filters",
};
