"use client";

/* ========================================================================== *
 *  List config — `/buckets` (Object Storage: Ceph RGW over the Swift API)
 * ========================================================================== *
 *
 * Structure, toolbar, table chrome and every state card come from `ResourceListClient` + the
 * shared shell; this file supplies only the columns, filters and copy.
 *
 * API facts (see `src/lib/openstack/swift.ts`). The ones that shaped this file:
 *
 * - Every rendered field is inline on `GET <account>?format=json`. There is NO
 *   per-bucket HEAD anywhere on this screen.
 * - The Created column reads the listing's `last_modified`; see
 *   `SwiftContainer.last_modified` in `src/lib/openstack/swift.ts` for what that value tracks.
 * - `count`/`bytes` are optional and eventually consistent: absent means
 *   unknown → em-dash, never `0`.
 * - Buckets have no lifecycle state, so there is no Status column and no poll.
 * - Swift supports no server-side sort and no substring filter; everything here
 *   is client-side over the fully-paged collection.
 *
 * DELIBERATELY ABSENT:
 *
 * - **Access (Public/Private)** and **Updated** — neither is buildable from this API in
 *   the list.
 *   `Access` reads `X-Container-Read`, which exists only on a per-bucket HEAD —
 *   one extra request per row on every refetch. `Updated` has no reliable source:
 *   `last_modified` is not a trustworthy creation or update time (see
 *   `SwiftContainer.last_modified`), and Swift publishes nothing that tracks the last object
 *   write.
 * - **Selection and bulk delete** (`selectable: false`) — Swift refuses to
 *   delete a non-empty bucket and has no recursive variant, so a select-all
 *   delete would fail partially by construction on most real selections.
 */

import { BucketIcon } from "@/components/icons";
import { formatDateTime, toUtcDate } from "@/lib/format";

import { MutedCell } from "./cells";
import { BucketNameCell, BucketSizeCell, ObjectCountCell } from "./bucket-cells";
import { ListLoading } from "./states";
import { BUCKETS_LOADING } from "./list-loading-columns";
import type { BucketRow } from "@/hooks/use-buckets";
import type { GenericResourceConfig } from "./_lib/list-adapter";
import type { ListColumnOf } from "./_lib/list-config";

/** A list-LOAD failure is infrastructure, not the operator's input — the shared
 *  `ListError` renders the friendly retry line from this label. */
// Hyphenated to match the other lists' form of this sentence ("The block-storage
// service is unavailable — retry in a moment.").
const BUCKETS_ERROR_SERVICE_LABEL = "object-storage";

/**
 * Copy for the non-retryable `unavailable` state, reached only behind an explicit
 * `hasService("swift")` catalog probe. Object storage is optional: a region without RGW
 * must say so rather than offer a retry that cannot succeed. The description names who
 * CAN change it, since the user cannot.
 *
 * Exported so `BucketListView` uses these exact strings rather than rewording
 * the same absence.
 */
export const BUCKETS_CATALOG_MISSING_TITLE =
  "Object storage isn’t available in this region";
// The two-clause form shared with /load-balancers and /databases.
export const BUCKETS_CATALOG_MISSING_MESSAGE =
  "This region doesn’t offer object storage. Your operator can tell you which regions do.";

/* --------------------------------- columns -------------------------------- */
// Visible by default: Name (locked) · Objects · Size · Created.
//
// NO STATUS COLUMN, and none may be invented: a Swift bucket has no lifecycle
// state, no task state and no fault. Like database-configurations, this list has no
// status axis, which is why Status is absent rather than rendering "—".

const columns: ListColumnOf<BucketRow>[] = [
  {
    key: "name",
    header: "Name",
    colClass: "locked",
    sortable: true,
    sortAccessor: (r) => r.name,
    cell: (r) => <BucketNameCell name={r.name} system={r.system} />,
  },
  {
    // RIGHT-ALIGNED, per the `numeric` preset in `table-layout.ts`
    // (`{ widthMode:"hug", maxWidth:140, align:"end" }` — "Size, counts →
    // right-aligned"), the same treatment images-list gives Size / Min Disk /
    // Min RAM. Left-aligning would be drift against the sizing contract, not a
    // neutral choice.
    key: "objectCount",
    header: "Objects",
    colClass: "default",
    align: "right",
    sortable: true,
    // `null`, NOT a `-1` sentinel. `orderRows` sinks a null LAST in BOTH
    // directions, which is what a value nobody has yet deserves; `-1` would sort
    // pending and unknown rows to the TOP of an ascending sort, reading as "the
    // emptiest buckets" on the very first paint, when every value is unknown.
    sortAccessor: (r) => (r.statsPending ? null : r.objectCount),
    // The rows whose number has not landed keep NAME order among themselves,
    // rather than whatever the sort happened to leave them in.
    sortTieBreak: (a, b) => a.name.localeCompare(b.name),
    cell: (r) => <ObjectCountCell value={r.objectCount} pending={r.statsPending} />,
  },
  {
    key: "bytes",
    header: "Size",
    colClass: "default",
    align: "right",
    sortable: true,
    sortAccessor: (r) => (r.statsPending ? null : r.bytes),
    sortTieBreak: (a, b) => a.name.localeCompare(b.name),
    cell: (r) => <BucketSizeCell value={r.bytes} pending={r.statsPending} />,
  },
  {
    // Header reads "Created", NOT "Last modified"; the wire field is called `last_modified`
    // (see the file header).
    key: "created",
    header: "Created",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => (r.created ? toUtcDate(r.created).getTime() : -1),
    cell: (r) => <MutedCell value={r.created ? formatDateTime(r.created) : "—"} />,
  },
];

/* ------------------------------ filter fields ------------------------------ */
// ALL CLIENT-SIDE. Swift's account listing honours `prefix` (prefix-only, not
// "contains") and no sort parameter at all, so a server-side facet here would
// look like it worked while silently doing nothing.

const filterFields: GenericResourceConfig<BucketRow>["filterFields"] = [
  { key: "name", label: "Name", freeText: true, getValue: (r) => r.name },
  {
    // The FIELD is Owner and the VALUES are the two kinds of owner. Labelling
    // the field "System" would put "System: Your buckets" on the chip.
    key: "owner",
    label: "Owner",
    getValue: (r) => (r.system ? "system" : "you"),
    options: [
      { value: "you", label: "Your buckets" },
      { value: "system", label: "System" },
    ],
  },
];

/* ------------------------------ placeholder data --------------------------- */
// Loading-skeleton shape only — `ResourceListClient` falls back to this array
// when no `rows` prop is passed. The wired view always passes live rows, so
// these values never render, only their shape/count.

const placeholderRows: BucketRow[] = [
  {
    id: "project-assets",
    name: "project-assets",
    objectCount: 1240,
    bytes: 5368709120,
    created: "2025-01-18T09:17:34.000Z",
    system: false,
    statsPending: false,
  },
  {
    id: "team-assets",
    name: "team-assets",
    objectCount: 120,
    bytes: 1073741824,
    created: "2025-01-10T17:53:17.000Z",
    system: true,
    statsPending: false,
  },
  {
    id: "static-site",
    name: "static-site",
    objectCount: 88,
    bytes: 10485760,
    created: "2025-02-02T11:04:12.000Z",
    system: false,
    statsPending: false,
  },
];

/* -------------------------------- config map ------------------------------- */

export const bucketsConfig: GenericResourceConfig<BucketRow> = {
  type: "buckets",
  apiResource: "containers",
  apiPath: "",
  title: "Object Storage",
  // The page is named after the service, the rows are buckets — so the
  // load-error title says "buckets".
  errorLabel: "buckets",
  // Swift has no folders — only key prefixes that look like them — so the subtitle does not
  // say "files and folders".
  subtitle: "Object containers for files, backups and static assets.",
  icon: BucketIcon,
  // No `createHref` — create opens a dialog, so the header CTA is supplied by
  // `headerActions` in the controller.
  // Title Case, like every sibling header CTA (Create Backup, Create Port, Create Load
  // Balancer).
  createLabel: "Create Bucket",
  filterPlaceholder: "Filter by name…",
  filterFields,
  columns,
  placeholderRows,
  // The skeleton matches this list's own column widths and count.
  renderLoading: () => <ListLoading {...BUCKETS_LOADING} />,
  // The accessors return numbers (counts and byte totals, null while unknown; epoch ms, -1 when
  // absent);
  // `orderRows` does not auto-detect, and omitting a numeric column here
  // silently falls back to string compare ("10" < "2").
  numericSortKeys: ["objectCount", "bytes", "created"],
  // NAME ASCENDING, a deliberate divergence from the other lists' `created` DESC
  // default: the account listing already arrives name-ordered from Swift,
  // bucket sets are tiny and long-lived, and alphabetical order is how an
  // operator finds a bucket they already know the name of.
  defaultSort: (a, b) => a.name.localeCompare(b.name),
  storageKey: "buckets.filters",
  colvisTitleId: "buckets-colvis",
  columnStorageKey: "buckets.columns",
  density: "compact",
  // No poll: a bucket has no transitional state, and RGW's counters are
  // eventually consistent — a poll would chase numbers that lag by design.
  refreshMessage: "Showing the latest buckets.",
  // No bulk bar, so a checkbox column would be dead chrome — see the file
  // header for why bulk delete is not offered at all.
  selectable: false,
  errorServiceLabel: BUCKETS_ERROR_SERVICE_LABEL,
  emptyTitle: "No buckets yet",
  emptyMessage:
    "Create a bucket to store files, backups and static assets in the object store.",
  emptyFilteredText: "No buckets match your filters",
  emptyFilteredMessage: "Clear a filter to widen the search.",
};
