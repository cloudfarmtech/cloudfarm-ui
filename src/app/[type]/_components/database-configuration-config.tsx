"use client";

/* ========================================================================== *
 *  List config — `/database-configurations` (Trove configuration groups)
 * ========================================================================== *
 *
 * A dedicated per-resource list on the shared resource-list envelope. The nav
 * glyph, label and slug, the empty-state copy, subtitle, filter placeholder,
 * `createLabel`, Name cell and Description cap are all set below.
 *
 * API facts: see `getConfiguration`, `TroveConfigurationValues` and
 * `replaceConfiguration` in src/lib/openstack/trove.ts.
 *
 * SELECTION SHIPS FOR DELETE ONLY. There is no row menu and no
 * rename/edit-values affordance here — both are detail-only, for API-side
 * reasons:
 *
 * - `PUT /configurations/{id}` is a FULL REPLACE: `update()` calls
 *   `remove_all_items()` then re-saves from the body, and a body without
 *   `values` yields `[]`. A "rename" that omits values WIPES every parameter
 *   in the group. A list row cannot re-send a values map it never fetched
 *   (`values` is get-one only), so rename cannot exist here safely.
 * - Both write verbs call `_refresh_on_all_instances`, re-applying the group to
 *   every attached database and typically driving each to *Restart required*.
 *   That blast radius is invisible from a table row.
 *
 * DELETE is different: it is a single verb with no re-apply side effect, and
 * it is NEVER pre-gated on `appliedCount` (a best-effort client-side join
 * against `GET /instances`, `null`-safe, and known imperfect — it excludes
 * clustered members). Every selected row is attempted; Trove's own 400 while
 * a group is still attached to a non-terminated instance is the sole
 * authority, already naming the remedy in its fault string, and is surfaced
 * verbatim on the bulk toast — the same rule
 * `DatabaseConfigurationsDetailClient`'s own single-item delete follows
 * (never gated on `view.instanceCount` either).
 *
 * CREATE, by contrast, is safe from here: it touches no existing
 * group and needs no values map. It is a dialog rather than a `/new` route, so
 * this config sets `createLabel` but NO `createHref` — `DatabaseConfigurationListView`
 * owns both the header button and the empty-state CTA, and they open the same
 * `CreateDatabaseConfigurationDialog`. Attach/detach is an INSTANCE action and
 * ships on `/databases/[id]`.
 */


import { DbConfigIcon } from "@/components/icons";
import { formatDateTime, toUtcDate } from "@/lib/format";

import { MutedCell } from "./cells";
import { ListLoading } from "./states";
import { DATABASE_CONFIGURATIONS_LOADING } from "./list-loading-columns";
import cellStyles from "./database-configuration-cells.module.css";
import type { DatabaseConfigurationRow } from "@/hooks/use-database-configurations";
import type { GenericResourceConfig } from "./_lib/list-adapter";
import type { ListColumnOf } from "./_lib/list-config";
import { ResourceNameLink } from "@/components/patterns/ResourceNameLink";

/** A list-LOAD failure is infrastructure, not the operator's input — the shared
 *  `ListError` renders the friendly retry line from `title` + this label
 *  ("Couldn't load configuration groups / The database service is unavailable —
 *  retry in a moment."). Same service as `/databases`. */
const CONFIGURATIONS_ERROR_SERVICE_LABEL = "database";

/**
 * The name of a group, as a `<Link>` to its detail page — the same
 * affordance every other list carries.
 */
function ConfigurationNameCell({ id, name }: { id: string; name: string }) {
  return (
    <ResourceNameLink
      href={`/database-configurations/${id}`}
      name={name}
      onClick={(e) => e.stopPropagation()}
      className={`cf-resource-link ${cellStyles.name}`}
    />
  );
}

/**
 * Datastore — ONE fused value, but TWO typographic parts: the engine in the
 * body face at `--text-heading`, the version
 * in the MONO face at `--text-muted`, baseline-aligned with a 6px gap. The
 * engine without its version is not something a user can act on, so the column
 * fuses them; the facets stay split because "11.4" repeats across datastores.
 *
 * Not `MutedCell`: that renders one uniformly muted string and would drop the
 * version's mono treatment and the engine's heading colour.
 */
export function DatastoreCell({ name, version }: { name: string; version: string }) {
  if (!name && !version) return <MutedCell value="—" />;
  return (
    <span className={cellStyles.datastore}>
      <span className={cellStyles.datastoreName}>{name}</span>
      {version ? <span className={cellStyles.datastoreVersion}>{version}</span> : null}
    </span>
  );
}

/**
 * Applied To — how many databases currently use this group.
 *
 * Three distinct states, and collapsing any two of them would mislead:
 *   n > 0  → "3 databases" (singular at 1)
 *   n = 0  → "Not in use"
 *   null   → the shared miss dash: the join has not settled, or failed
 *
 * `null` must NEVER render as `0`. Trove 400s a delete while a group is still
 * attached, so a fabricated zero would say "safe to remove" about a group the
 * API will refuse to delete — the one number on this screen that must not be
 * invented.
 */
function AppliedToCell({ count }: { count: number | null }) {
  if (count == null) return <MutedCell value="—" />;
  if (count === 0) return <MutedCell value="Not in use" />;
  return (
    <span>
      {count} database{count === 1 ? "" : "s"}
    </span>
  );
}

/**
 * Description — capped at `DESC_W`.
 *
 * The shared Table is `table-layout: auto`, so an uncapped nowrap span
 * contributes its full min-content width and one long description would push
 * Last Updated off the 1440 viewport. The cap is applied BOTH as the column's
 * `width` and as the span's `maxWidth`: the span is block + overflow-hidden, so
 * its own min-content contribution is 0 and the column width is what resolves.
 * Colour is `--text-muted`, following the security-groups Description column.
 */
const DESC_W = 380;

function DescriptionCell({ value }: { value: string }) {
  if (!value) return <MutedCell value="—" />;
  return (
    <span title={value} className={cellStyles.desc}>
      {value}
    </span>
  );
}

/* --------------------------------- columns -------------------------------- */
// Visible by default: Name, Datastore, Description, Last updated.
// Optional (off by default): Created. Name is locked.
//
// NO STATUS COLUMN, and none may be invented: a configuration group has no
// lifecycle state, no task state and no fault — `ConfigurationView` serializes
// no status field of any kind. This is the one list with no
// status axis, which is why `Status` is absent rather than rendering "—".
//
// Deliberately ABSENT, because the COLLECTION read cannot fill them (both are
// present only on `GET /configurations/{id}`):
// - `values` / a parameter-count column — the parameter map is get-one only.
// - `instance_count` — this resource's `volume.used`.
//
// "Applied To" is therefore derived, not read: it joins the whole
// `GET /instances/detail` collection client-side and groups by
// `configuration.id`, and it must render "—" (never "0") when that read fails
// or is loading, since a "0" would imply a group is safe to delete when the API
// will 400. The inverse relation also ships: `/databases` has a `Configuration`
// column naming each instance's attached group.
//
// Name is a link to `/database-configurations/[id]`. It is NOT a key: `Configuration.create`
// enforces no uniqueness, so two groups may share a name — the link carries the id, never the
// name.

const columns: ListColumnOf<DatabaseConfigurationRow>[] = [
  {
    key: "name",
    header: "Name",
    colClass: "locked",
    sortable: true,
    sortAccessor: (r) => r.name,
    cell: (r) => <ConfigurationNameCell id={r.id} name={r.name} />,
  },
  {
    key: "datastore",
    header: "Datastore",
    colClass: "default",
    sortable: true,
    // The fused label, so engines group together and versions order within an
    // engine.
    sortAccessor: (r) => r.datastoreLabel,
    cell: (r) => <DatastoreCell name={r.datastoreName} version={r.datastoreVersion} />,
  },
  {
    // Joined client-side from the ONE shared `GET /instances` the databases list
    // already makes — never a per-row read, and never `instance_count`, which
    // the collection route does not carry at all.
    key: "appliedTo",
    header: "Applied To",
    colClass: "default",
    sortable: true,
    // Unknown sorts with the never-used groups rather than above the busiest:
    // it is an absence of information, not a large attachment count.
    sortAccessor: (r) => r.appliedCount ?? -1,
    cell: (r) => <AppliedToCell count={r.appliedCount} />,
  },
  {
    // A group's only statement of intent. Unlike a Trove INSTANCE (which has no
    // description at all), a configuration group does carry one on every
    // collection row.
    key: "description",
    header: "Description",
    colClass: "default",
    sortable: true,
    width: DESC_W,
    // An absent description sorts LAST ascending
    // rather than first, so the rows that say something stay together at the
    // top. `~` is above every printable ASCII letter.
    sortAccessor: (r) => r.description || "~",
    cell: (r) => <DescriptionCell value={r.description} />,
  },
  {
    // Default-visible, above Created: editing a group's values re-applies them
    // to every attached database, so "when did this last change" is the
    // operationally load-bearing timestamp here, not "when was it made".
    key: "updated",
    header: "Last Updated",
    colClass: "default",
    sortable: true,
    // `-1` (not 0) for a group never edited since creation, so those rows sort
    // below every real timestamp instead of colliding with the epoch.
    sortAccessor: (r) => (r.updated ? toUtcDate(r.updated).getTime() : -1),
    cell: (r) => <MutedCell value={r.updated ? formatDateTime(r.updated) : "—"} />,
  },
  {
    key: "created",
    header: "Created",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => (r.created ? toUtcDate(r.created).getTime() : 0),
    cell: (r) => <MutedCell value={r.created ? formatDateTime(r.created) : "—"} />,
  },
];

/* ------------------------------ filter fields ------------------------------ */

// ALL CLIENT-SIDE. Trove honours no filter or sort parameter on this
// collection — `Configurations.load` reads only the pagination pair, so
// `?name=`, `?datastore=` and `?sort_key=` return the full unfiltered page. A
// server-side facet here would look like it worked while silently doing
// nothing.
//
// Datastore and Version are separate facets even though the COLUMN fuses them:
// the version string ("11.4") repeats across datastores, so a fused facet value
// could not express "every PostgreSQL group". Both are derived from the rows,
// never from `GET /datastores` — the labels are already inline on every row,
// and offering a datastore with zero groups is noise.
const filterFields: GenericResourceConfig<DatabaseConfigurationRow>["filterFields"] = [
  { key: "name", label: "Name", freeText: true, getValue: (r) => r.name },
  { key: "description", label: "Description", freeText: true, getValue: (r) => r.description },
  { key: "datastore", label: "Datastore", getValue: (r) => r.datastoreName },
  { key: "version", label: "Version", getValue: (r) => r.datastoreVersion },
];

/* ------------------------------ placeholder data --------------------------- */
// Loading-skeleton shape only — `ResourceListClient` falls back to this array
// when no `rows` prop is passed. The wired view always passes live rows, so
// these values never render, only their shape/count.

const placeholderRows: DatabaseConfigurationRow[] = [
  {
    id: "c1",
    name: "mariadb-prod-tuning",
    description: "Larger buffer pool for the order database",
    datastoreLabel: "MariaDB 11.4",
    datastoreName: "MariaDB",
    datastoreVersion: "11.4",
    appliedCount: 3,
    created: "2025-01-15T09:30:00",
    updated: "2025-01-15T09:40:00",
  },
  {
    id: "c2",
    name: "pg-analytics",
    description: "",
    datastoreLabel: "PostgreSQL 17",
    datastoreName: "PostgreSQL",
    datastoreVersion: "17",
    appliedCount: 0,
    created: "2024-12-02T11:00:00",
    updated: "2024-12-02T11:00:00",
  },
  {
    id: "c3",
    name: "mysql-slow-query-log",
    description: "Slow-query logging for debugging",
    datastoreLabel: "MySQL 8.4",
    datastoreName: "MySQL",
    datastoreVersion: "8.4",
    appliedCount: null,
    created: "2024-11-20T09:15:00",
    updated: "2024-11-28T16:30:00",
  },
];

/* -------------------------------- config map ------------------------------- */

export const databaseConfigurationsConfig: GenericResourceConfig<DatabaseConfigurationRow> = {
  type: "database-configurations",
  apiResource: "configurations",
  apiPath: "/configurations",
  title: "Configuration Groups",
  subtitle: "Reusable parameter sets applied to managed databases.",
  // A dedicated glyph (Lucide sliders-horizontal) in `icons.tsx`; the
  // `DatabaseIcon` mark means Databases only.
  icon: DbConfigIcon,
  // `createLabel` WITHOUT `createHref` — create is a dialog, not a route, so
  // the shell's own `createHref`-gated CTA stays off and
  // `DatabaseConfigurationListView` renders both affordances itself. The label
  // is the shared source both of them read, so the header button and the
  // empty-state button can never drift apart.
  createLabel: "Create Configuration Group",
  // Version is a first-class facet precisely because the fused Datastore
  // column cannot express "every PostgreSQL group".
  filterPlaceholder: "Filter by name, datastore or version…",
  filterFields,
  columns,
  placeholderRows,
  // `created`/`updated` sortAccessors return epoch ms.
  numericSortKeys: ["created", "updated"],
  // REQUIRED, not cosmetic. Trove cuts pages on `id` ASC, so the concatenation
  // `listConfigurations()` returns is in id order — arbitrary to a reader.
  // `toUtcDate`, not `new Date`: Trove emits NAIVE datetimes
  // ("2025-01-15T09:30:00", no `Z`), which `new Date` parses as browser-local
  // (the same trap as Cinder/Nova).
  // Guarded the same way the `created`/`updated` sortAccessors are: an absent
  // timestamp would make `toUtcDate("")` NaN, and a NaN comparator does not
  // just misplace that one row — it makes the whole sort order unstable.
  defaultSort: (a, b) =>
    (b.created ? toUtcDate(b.created).getTime() : 0) -
    (a.created ? toUtcDate(a.created).getTime() : 0),
  storageKey: "database-configurations.filters",
  colvisTitleId: "database-configurations-colvis",
  columnStorageKey: "database-configurations.columns",
  density: "compact",
  // No poll: this resource has no status, so nothing can transition.
  refreshMessage: "Showing the latest configuration groups.",
  errorServiceLabel: CONFIGURATIONS_ERROR_SERVICE_LABEL,
  // The empty state carries an action: the button is rendered by
  // `DatabaseConfigurationListView`, from `createLabel` above.
  emptyTitle: "No configuration groups yet",
  emptyMessage: "This project has no database configuration groups.",
  emptyFilteredText: "No configuration groups match your filters",
  emptyFilteredMessage: "Clear a filter to widen the search.",
  renderLoading: () => <ListLoading {...DATABASE_CONFIGURATIONS_LOADING} />,
};
