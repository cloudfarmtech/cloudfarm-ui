"use client";

import { StatusIndicator, type StatusKind } from "@/components/patterns/status-indicator";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { DatabaseIcon } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { formatDateTime, toUtcDate } from "@/lib/format";

import { MutedCell } from "./cells";
import { ResourceLink } from "@/components/patterns/cells";
import { FlavorCell } from "./cross-link-dialogs";
import type { FlavorRow } from "./flavor-config";
import { ListLoading } from "./states";
import { DATABASES_LOADING } from "./list-loading-columns";
import type { DatabaseRow } from "@/hooks/use-databases";
import type { GenericResourceConfig } from "./_lib/list-adapter";
import type { ListColumnOf } from "./_lib/list-config";
import { ResourceNameLink } from "@/components/patterns/ResourceNameLink";

/**
 * Managed Database (Trove) status vocabulary — `/databases/[id]`.
 *
 * Source: Trove's `SimpleInstance.status`/`.operating_status`
 * (upstream: trove/instance/models.py; see also the file header of
 * `src/lib/openstack/trove.ts`). Two status axes:
 *
 * - `status` (instance lifecycle) — TROVE_INSTANCE_STATUS below.
 * - `operating_status` (datastore health) — TROVE_OPERATING_STATUS below.
 *   Blank (`""`) for the WHOLE duration of every transition, unlike Octavia's
 *   always-populated pair — render the second chip only when it is non-empty
 *   (`docs/UI-CONVENTIONS.md`). This is a general rule, not Databases-only.
 *
 * `status` can also be the literal string `"UNKNOWN"` — reachable (the last
 * fall-through branch of `SimpleInstance.status`), but NOT a member of Trove's
 * own `InstanceStatus` enum, so a status map built from that enum misses it. It
 * is handled by the explicit unknown-status fallback below rather than left to
 * an implicit lookup-miss, so an unrecognized status never fakes an Active chip.
 */

interface StatusPresentation {
  kind: StatusKind;
  label: string;
}

/** Reachable via `status` — BUILD/REBOOT/RESIZE/BACKUP/UPGRADE/
 *  PROMOTE/EJECT/DETACH are transitional (poll, actions locked);
 *  RESTART_REQUIRED is a steady warning state, NOT a lock (the universal
 *  action gate explicitly allows it); SHUTDOWN is steady/neutral (also the
 *  status shown while deleting — never labelled as an error). */
export const TROVE_INSTANCE_STATUS: Record<string, StatusPresentation> = {
  ACTIVE: { kind: "success", label: "Active" },
  BUILD: { kind: "progress", label: "Building" },
  REBOOT: { kind: "progress", label: "Rebooting" },
  RESIZE: { kind: "progress", label: "Resizing" },
  BACKUP: { kind: "progress", label: "Backing up" },
  UPGRADE: { kind: "progress", label: "Upgrading" },
  PROMOTE: { kind: "progress", label: "Promoting" },
  EJECT: { kind: "progress", label: "Ejecting" },
  DETACH: { kind: "progress", label: "Detaching" },
  RESTART_REQUIRED: { kind: "warning", label: "Restart required" },
  SHUTDOWN: { kind: "neutral", label: "Shut down" },
  ERROR: { kind: "error", label: "Error" },
};

/** The set that locks the action bar and drives the poll interval — mirrors
 *  `TROVE_INSTANCE_STATUS`'s `progress` kind exactly (kept as an explicit set
 *  rather than derived, so gating logic doesn't silently change if a status's
 *  presentation kind is ever retuned for cosmetic reasons). */
export const TROVE_TRANSITIONAL_STATUSES = new Set([
  "BUILD",
  "REBOOT",
  "RESIZE",
  "BACKUP",
  "UPGRADE",
  "PROMOTE",
  "EJECT",
  "DETACH",
]);

export function isTroveTransitional(status: string | undefined): boolean {
  return !!status && TROVE_TRANSITIONAL_STATUSES.has(status);
}

/** Reachable via `operating_status` when non-empty. In practice, because of
 *  the gate that blanks it, only a subset of Trove's full `ServiceStatuses`
 *  domain is ever seen here. */
export const TROVE_OPERATING_STATUS: Record<string, StatusPresentation> = {
  HEALTHY: { kind: "success", label: "Healthy" },
  ACTIVE: { kind: "success", label: "Active" },
  // `progress`, not neutral: an operating status of NEW is the service still
  // coming up, and the shared status lexicon reads it that way (`new` maps to a
  // spinning `pending` kind, so it renders "New…"). Neutral would draw a settled
  // grey dot on a row that is still moving.
  NEW: { kind: "progress", label: "New" },
  BLOCKED: { kind: "warning", label: "Blocked" },
  RESTART_REQUIRED: { kind: "warning", label: "Restart required" },
  SHUTDOWN: { kind: "neutral", label: "Shut down" },
  ERROR: { kind: "error", label: "Error" },
};

/** Every value in `trove/backup/state.py`. `SAVING` is defined but nothing
 *  sets it today; `RESTORED` is a backup imported from another region and is
 *  as restorable as `COMPLETED`. */
export const TROVE_BACKUP_STATUS: Record<string, StatusPresentation> = {
  NEW: { kind: "neutral", label: "New" },
  BUILDING: { kind: "progress", label: "Building" },
  SAVING: { kind: "progress", label: "Saving" },
  COMPLETED: { kind: "success", label: "Completed" },
  RESTORED: { kind: "success", label: "Restored" },
  FAILED: { kind: "error", label: "Failed" },
  DELETE_FAILED: { kind: "error", label: "Delete failed" },
};

/** Unknown-status fallback (docs/UI-CONVENTIONS.md): neutral grey dot, raw
 *  status string unchanged as the label — never inferred success or progress,
 *  never a hard-coded "Unknown" that hides the real value. Trove's literal
 *  `"UNKNOWN"` value falls through to this same branch (it is a reachable status
 *  with no entry in `TROVE_INSTANCE_STATUS`), so no Databases-specific
 *  indeterminate chip is needed. */
function resolve(map: Record<string, StatusPresentation>, raw: string): StatusPresentation {
  return map[raw] ?? { kind: "neutral", label: raw };
}

export function InstanceStatusCell({ status, size = "sm" }: { status: string; size?: "sm" | "md" }) {
  const present = resolve(TROVE_INSTANCE_STATUS, status);
  return <StatusIndicator kind={present.kind} label={present.label} size={size} />;
}

export function OperatingStatusCell({ status, size = "sm" }: { status: string; size?: "sm" | "md" }) {
  const present = resolve(TROVE_OPERATING_STATUS, status);
  return <StatusIndicator kind={present.kind} label={present.label} size={size} />;
}

export function BackupStatusCell({ status, size = "sm" }: { status: string; size?: "sm" | "md" }) {
  const present = resolve(TROVE_BACKUP_STATUS, status);
  return <StatusIndicator kind={present.kind} label={present.label} size={size} />;
}

/** Header status pair: the second chip renders ONLY when `operatingStatus` is
 *  non-empty; there is no placeholder, dash, or "Unknown" slot for the blank
 *  window. This differs from Load Balancers' always-populated pair on purpose. */
export function DatabaseStatusPair({
  status,
  operatingStatus,
  size = "md",
}: {
  status: string;
  operatingStatus?: string;
  size?: "sm" | "md";
}) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 14 }}>
      <InstanceStatusCell status={status} size={size} />
      {operatingStatus ? (
        <>
          <span
            aria-hidden="true"
            style={{ width: 1, height: 14, background: "var(--border-default)" }}
          />
          <OperatingStatusCell status={operatingStatus} size={size} />
        </>
      ) : null}
    </span>
  );
}

/* ========================================================================== *
 *  List config — `/databases`
 * ========================================================================== *
 *
 * Structure, toolbar and table chrome come from `ResourceListClient`; this
 * config supplies the resource-specific columns and copy. Role and Access are
 * neutral Badges (not plain text), and headers are Title Case.
 *
 * DELETE is the ONE verb this list carries, through the checkbox column and a
 * selection bar. Trove's remaining mutating actions (see `instanceAction` and
 * `updateInstance` in `src/lib/openstack/trove.ts`) stay detail-only: they are
 * gated on `validate_can_perform_action()` state the list row does not carry,
 * and the one-attribute-per-`PUT` rule means every edit concern is its own
 * dialog. The bulk delete is never pre-gated on the row's `status`/`role`
 * either — both are a poll-old snapshot and Trove's own refusal names the
 * remedy, so every selected row is attempted and partial success is reported
 * (`use-database-list-actions.ts`). No row menu: a single row's other verbs all
 * live one click away on the detail page.
 *
 * The create CTA and empty-state copy match the create screen at
 * `/databases/new`.
 */

/** A list-LOAD failure is infrastructure, not the operator's input — the shared
 *  `ListError` state renders the friendly retry line from `title` +
 *  `errorServiceLabel`. */
const DATABASES_ERROR_SERVICE_LABEL = "database";

/** Trove absent from the region's catalog — the non-retryable `unavailable`
 *  tone, told apart from an outage by `hasService("trove")` rather than by the
 *  error's shape (`troveBase()` throws the same code-less Error for a
 *  project-less session). Mirrors LB_CATALOG_MISSING_*: the body names who CAN
 *  change this. */
export const DATABASES_CATALOG_MISSING_TITLE =
  "Managed databases aren’t available in this region";
export const DATABASES_CATALOG_MISSING_MESSAGE =
  "This region doesn’t offer managed databases. Your cloud operator can tell you which regions do.";

function DatabaseNameCell({ id, name }: { id: string; name: string }) {
  return (
    <ResourceNameLink
      href={`/databases/${id}`}
      name={name}
      onClick={(e) => e.stopPropagation()}
    />
  );
}

const ROLE_LABEL: Record<DatabaseRow["role"], string> = {
  standalone: "Standalone",
  primary: "Primary",
  replica: "Replica",
};

/** The Role badge tooltips. */
const ROLE_TITLE: Record<DatabaseRow["role"], string> = {
  primary: "Source of one or more replicas",
  replica: "Replicates from a primary. Read-only.",
  standalone: "Not part of a replication set",
};

const ACCESS_TITLE = {
  Public: "Reachable from outside the project. The allowed source ranges are on the detail page.",
  Private: "Reachable only from inside the project network",
} as const;

/* --------------------------------- columns -------------------------------- */
// Default visible: Name, Status, Operating Status, Datastore, Flavor,
// Volume size, Role. Optional (off by default): Address, Access,
// Configuration, Created. Name/Status are locked.
//
// TWO SEPARATE STATUS COLUMNS, not the fused `DatabaseStatusPair` the detail
// header uses. The load balancers list is the placement reference for a
// two-status resource — independent columns with independent filter facets — and
// the same field keeps the same slot across resources. The pair component stays
// the DETAIL header's contract; a table cell is a different slot with a
// different scan pattern. The blank rule survives the split intact:
// `operating_status` is "" through every transition, so this column
// legitimately renders "—" on the rows a user is actively watching. That is
// exactly why it is not a locked column here (unlike LB, whose second status is
// always populated).
//
// Deliberately ABSENT, because the collection read cannot fill them:
// - volume USED / fill level — `InstanceDetailView` gates `volume.used` on
//   `isinstance(instance, DetailInstance)`, which only the single-instance
//   read satisfies (see `trove.listInstances()`). A fill column here would be
//   permanently blank.
// - availability zone and volume type — never serialized to a project member
//   by ANY Trove read (see the field-shape notes in the `src/lib/openstack/trove.ts`
//   file header).
// - the PRIMARY'S NAME on a replica row — `replica_of` is `{id, links}`, so a
//   name would cost one `GET /instances/{id}` per replica row, an unbounded
//   N+1 for a label. The Role column carries the relationship; the detail page
//   names it.

/**
 * The Flavor column's cross-link wiring, supplied by `DatabaseListView`. A Trove
 * flavor IS a Nova flavor (`trove/flavor/models.py` fetches them through the
 * Nova client and `str_id` is the Nova id), so it opens the very
 * `ViewFlavorDialog` the Flavors list and the databases DETAIL page open.
 * Absent — the registry default, the placeholder rows — the cell is plain text.
 */
export interface DatabaseColumnLinks {
  flavorFor?: (name?: string | null) => FlavorRow | null;
  openFlavor?: (row: FlavorRow) => void;
}

export function buildDatabaseColumns(links: DatabaseColumnLinks = {}): ListColumnOf<DatabaseRow>[] {
  return [
    {
      key: "name",
      header: "Name",
      colClass: "locked",
      sortable: true,
      sortAccessor: (r) => r.name,
      cell: (r) => <DatabaseNameCell id={r.id} name={r.name} />,
    },
    {
      key: "status",
      header: "Status",
      colClass: "locked",
      sortable: true,
      sortAccessor: (r) => TROVE_INSTANCE_STATUS[r.status]?.label ?? r.status,
      cell: (r) => <InstanceStatusCell status={r.status} />,
    },
    {
      key: "operatingStatus",
      header: "Operating Status",
      colClass: "default",
      sortable: true,
      // Blank sorts as "" — transitional rows group together rather than
      // scattering under whatever label a placeholder would have invented.
      sortAccessor: (r) =>
        r.operatingStatus ? (TROVE_OPERATING_STATUS[r.operatingStatus]?.label ?? r.operatingStatus) : "",
      cell: (r) =>
        r.operatingStatus ? <OperatingStatusCell status={r.operatingStatus} /> : <MutedCell value="—" />,
    },
    {
      key: "datastore",
      header: "Datastore",
      colClass: "default",
      sortable: true,
      sortAccessor: (r) => r.datastoreLabel,
      cell: (r) => <MutedCell value={r.datastoreLabel || "—"} />,
    },
    {
      key: "flavor",
      header: "Flavor",
      colClass: "default",
      sortable: true,
      // Sorts on what the cell SHOWS: the bare flavor name in the mono identity
      // tier, the same way the Instances list renders it. The specs ride the
      // dialog this cell opens, and `/databases/[id]` builds its own from its own
      // flavor read.
      sortAccessor: (r) => r.flavorName,
      cell: (r) => {
        const flavor = links.flavorFor?.(r.flavorName) ?? null;
        return (
          <FlavorCell
            name={r.flavorName}
            onView={flavor && links.openFlavor ? () => links.openFlavor!(flavor) : undefined}
          />
        );
      },
    },
    {
      key: "volumeSize",
      header: "Volume Size",
      colClass: "default",
      sortable: true,
      sortAccessor: (r) => r.volumeSize ?? 0,
      cell: (r) => <MutedCell value={r.volumeSize != null ? `${r.volumeSize} GB` : "—"} />,
    },
    {
      // Free — `replicas[]`/`replica_of` presence is on every collection row, so
      // this costs no extra call. Default-visible because it determines which
      // actions are legal on the instance at all.
      key: "role",
      header: "Role",
      colClass: "default",
      sortable: true,
      sortAccessor: (r) => ROLE_LABEL[r.role],
      // A neutral Badge, not plain muted text. Role is a low-cardinality
      // classification, the same shape as the networks list's Visibility and the
      // backup Type cell.
      cell: (r) => (
        <ReasonTooltip reason={ROLE_TITLE[r.role]}>
          <Badge tone="neutral" size="sm">
            {ROLE_LABEL[r.role]}
          </Badge>
        </ReasonTooltip>
      ),
    },
    {
      // Optional: a multi-address instance truncates to its first address here,
      // so the detail page stays the complete reachability surface.
      key: "address",
      header: "Address",
      colClass: "optional",
      sortable: true,
      sortAccessor: (r) => r.address,
      cell: (r) => <MutedCell value={r.address || "—"} />,
    },
    {
      key: "access",
      header: "Access",
      colClass: "optional",
      sortable: true,
      sortAccessor: (r) => (r.isPublic ? "Public" : "Private"),
      // A neutral Badge with NO risk emphasis, deliberately diverging from
      // databases-detail, which gives Public the action-required chip. The detail
      // page owns the expose/restrict verbs and knows whether the CIDR list is
      // empty; a list row knows neither, so it cannot tell public+CIDR-limited
      // (routine) from public-open (the risky one) and offers no action to take.
      // An attention chip on both would over-signal on rows that are fine.
      cell: (r) => (
        <ReasonTooltip reason={r.isPublic ? ACCESS_TITLE.Public : ACCESS_TITLE.Private}>
          <Badge tone="neutral" size="sm">
            {r.isPublic ? "Public" : "Private"}
          </Badge>
        </ReasonTooltip>
      ),
    },
    {
      // `configuration.name` ships inline on the collection read (detail
      // serializer) — no fan-out. Attached groups are an operational detail worth
      // scanning for.
      key: "configuration",
      header: "Configuration",
      colClass: "optional",
      sortable: true,
      sortAccessor: (r) => r.configurationName ?? "",
      // Linked to the group's own page — the same href the detail page uses. Both
      // halves of the ref ship inline on the collection read, so the link costs
      // nothing. A row with no group attached keeps the muted em-dash.
      cell: (r) =>
        r.configurationName && r.configurationId ? (
          <ResourceLink
            href={`/database-configurations/${r.configurationId}`}
            name={r.configurationName}
          />
        ) : (
          <MutedCell value={r.configurationName || "—"} />
        ),
    },
    {
      key: "created",
      header: "Created",
      colClass: "optional",
      sortable: true,
      sortAccessor: (r) => toUtcDate(r.created).getTime(),
      cell: (r) => <MutedCell value={formatDateTime(r.created)} />,
    },
  ];
}

// The static default — no flavor link wired. `DatabaseListView` replaces
// `config.columns` with a wired set built from the same function.
const columns: ListColumnOf<DatabaseRow>[] = buildDatabaseColumns();

/* ------------------------------ filter fields ------------------------------ */

// Independent facets for the two status axes — the same split as the two
// columns, and as `load-balancer-config.tsx`. Trove supports NO server-side
// filtering (`_get_instances` reads only `include_clustered`; `?name=`/
// `?status=` are silently ignored and return the unfiltered page; upstream
// source, not observed), so every facet here is client-side over the
// fully-paged-in collection.
const filterFields: GenericResourceConfig<DatabaseRow>["filterFields"] = [
  { key: "name", label: "Name", freeText: true, getValue: (r) => r.name },
  {
    key: "status",
    label: "Status",
    options: Array.from(new Set(Object.values(TROVE_INSTANCE_STATUS).map((s) => s.label))).map(
      (label) => ({ value: label, label }),
    ),
    getValue: (r) => TROVE_INSTANCE_STATUS[r.status]?.label ?? r.status,
  },
  {
    key: "operatingStatus",
    label: "Operating Status",
    options: Array.from(new Set(Object.values(TROVE_OPERATING_STATUS).map((s) => s.label))).map(
      (label) => ({ value: label, label }),
    ),
    getValue: (r) =>
      r.operatingStatus ? (TROVE_OPERATING_STATUS[r.operatingStatus]?.label ?? r.operatingStatus) : "",
  },
  { key: "datastore", label: "Datastore", getValue: (r) => r.datastoreLabel },
  {
    key: "role",
    label: "Role",
    options: Object.values(ROLE_LABEL).map((label) => ({ value: label, label })),
    getValue: (r) => ROLE_LABEL[r.role],
  },
];

/* ------------------------------ placeholder data --------------------------- */
// Loading-skeleton shape only — `ResourceListClient` falls back to this array
// when no `rows` prop is passed. The wired `DatabaseListView` always passes
// live rows, so these values never render, only their shape/count.

const placeholderRows: DatabaseRow[] = [
  {
    id: "d1",
    name: "appdb-primary",
    status: "ACTIVE",
    operatingStatus: "HEALTHY",
    datastoreLabel: "MariaDB 11.4",
    flavorName: "db.medium",
    volumeSize: 40,
    address: "10.0.0.24",
    isPublic: false,
    role: "primary",
    configurationName: "mariadb-prod-tuning",
    configurationId: "c1d2e3f4-1a2b-4c3d-8e4f-0a1b2c3d4e55",
    created: "2025-01-12T09:20:00Z",
  },
  {
    id: "d2",
    name: "appdb-replica",
    status: "BUILD",
    operatingStatus: "",
    datastoreLabel: "MariaDB 11.4",
    flavorName: "db.medium",
    volumeSize: 40,
    address: "10.0.0.25",
    isPublic: false,
    role: "replica",
    configurationName: null,
    configurationId: null,
    created: "2025-02-28T07:55:00Z",
  },
  {
    id: "d3",
    name: "analytics",
    status: "ERROR",
    operatingStatus: "ERROR",
    datastoreLabel: "MariaDB 10.6",
    flavorName: "db.small",
    volumeSize: 20,
    address: "10.0.0.31",
    isPublic: true,
    role: "standalone",
    configurationName: null,
    configurationId: null,
    created: "2024-12-14T13:00:00Z",
  },
];

/* -------------------------------- config map ------------------------------- */

export const databasesConfig: GenericResourceConfig<DatabaseRow> = {
  type: "databases",
  apiResource: "instances",
  apiPath: "/instances/detail",
  title: "Databases",
  // Header subtitle, toolbar count and auto-refresh are shared-shell opt-ins.
  subtitle:
    "Managed database instances — OpenStack Trove runs the engine, storage and backups.",
  icon: DatabaseIcon,
  createLabel: "Create database",
  createHref: "/databases/new",
  refreshMessage: "Showing the latest databases.",
  filterPlaceholder: "Filter by name, status or datastore…",
  filterFields,
  columns,
  placeholderRows,
  // volumeSize is a real number; created's sortAccessor returns epoch ms.
  numericSortKeys: ["volumeSize", "created"],
  // REQUIRED, not cosmetic. Trove cuts pages on instance `id` ASC but
  // serializes each page `created` DESC, so the concatenation `listInstances()`
  // returns is not globally ordered — newest-first has to be re-established
  // here or a multi-page fleet renders in an order that looks arbitrary.
  // `toUtcDate`, not `new Date`: Trove emits NAIVE datetimes (e.g.
  // "2025-01-15T09:30:00", no `Z`), which `new Date` would parse as
  // browser-local — the same trap as Cinder/Nova.
  defaultSort: (a, b) => toUtcDate(b.created).getTime() - toUtcDate(a.created).getTime(),
  storageKey: "databases.filters",
  colvisTitleId: "databases-colvis",
  columnStorageKey: "databases.columns",
  density: "compact",
  errorServiceLabel: DATABASES_ERROR_SERVICE_LABEL,
  emptyTitle: "No databases yet",
  emptyMessage:
    "Create a managed MariaDB, MySQL or PostgreSQL database and OpenStack Trove runs the engine, storage and backups for you.",
  emptyFilteredText: "No databases match your filters",
  // `useController` is supplied by `DatabaseListView`, which owns the live
  // delete: a config is a static module and cannot call a hook. Selection is
  // left at the shared default (`selectable` unset → true).
  renderLoading: () => <ListLoading {...DATABASES_LOADING} />,
};
