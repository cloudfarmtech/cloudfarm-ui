"use client";

/* ========================================================================== *
 *  List config — `/key-manager` (Barbican secrets)
 * ========================================================================== *
 *
 * API facts are documented beside the calls in `src/lib/openstack/barbican.ts`.
 *
 * NAMING. The screen is "Secrets" — named for the ROW, like almost every other
 * list in this console. The slug, the route and the client keep the OpenStack
 * service name (`key-manager`), so only the visible title uses the row name.
 *
 * This keeps the title consistent with the rest of the copy: `TYPE_LABELS` in
 * `src/lib/notifications/copy.ts` binds the slug to "Secret" so a confirm reads
 * "Delete Secret", and every column header, empty state and toast says "secret".
 *
 * The SERVICE keeps its own name where the sentence is genuinely about the
 * service: `errorServiceLabel` ("the key manager service is unavailable") and
 * the catalog-missing copy below. A region with no Barbican is a fact about
 * the deployment, not about this screen's title.
 *
 * NO EDIT AFFORDANCE, and none is being withheld: a Barbican secret is
 * IMMUTABLE once created. The API exposes no `PATCH` at all, and its single
 * `PUT` writes the payload of a secret created without one — a one-shot
 * completion step, not an edit. Name, type, algorithm, bit length, mode and
 * expiration can never change after create. This is the one list whose row menu
 * has no Edit for an API reason rather than a scope one.
 *
 * CREATE OPENS A DIALOG, so `createLabel` is set and `createHref` is NOT:
 * `ResourceListClient` renders a `<Link>` whenever a href is present and
 * suppresses `headerActions` entirely, and `/key-manager/new` is a route that
 * does not exist. `KeyManagerListView` draws both CTAs — the header button and
 * the empty-state one — from this label so they cannot drift apart.
 *
 * The form itself is single-call and payload-required (`CreateSecretDialog`).
 * There is no metadata-only secret: a payload-less secret reads ACTIVE and
 * identical to a real one in every column below, and nothing in this console can
 * complete it afterwards.
 *
 * A create can fail when the secret store's crypto plugin is misconfigured. The
 * fault surfaces verbatim in the dialog and nothing special-cases it, because
 * Barbican sanitises that message at the source and it cannot be told apart
 * from a transient failure.
 *
 * DELETE is the only other write. It is synchronous (204, then an immediate
 * 404 on re-read), so its toast is simple past — as create's is, for the same
 * reason: the 201 IS the settled secret.
 */

import { KeyManagerIcon } from "@/components/icons";
import { formatDateTime, toUtcDate } from "@/lib/format";

import { CopyCell, MonoCell, MutedCell } from "./cells";
import { ListLoading } from "./states";
import { KEY_MANAGER_LOADING } from "./list-loading-columns";
import {
  SECRET_TYPE_LABEL,
  SecretExpirationCell,
  SecretNameCell,
  SecretStatusCell,
  SecretTypeBadge,
} from "./key-manager-cells";
import type { SecretRow } from "@/hooks/use-secrets";
import type { GenericResourceConfig } from "./_lib/list-adapter";
import type { ListColumnOf } from "./_lib/list-config";

/** A list-LOAD failure is infrastructure, not the operator's input
 *  (`CONTRIBUTING.md`, "Required states"). The shared `ListError` renders its retry line from
 *  `title` + this label ("Couldn't load secrets / The key manager service is unavailable —
 *  retry in a moment."), naming the capability and never the codename "Barbican". */
export const SECRETS_ERROR_SERVICE_LABEL = "key manager";

/** The non-retryable `unavailable` copy for a region with no Barbican in its
 *  catalog. Names the CAPABILITY, not the service codename, and points at who
 *  can change it — the operator, since the user cannot. Exported so the view
 *  and any future key-manager surface read the same two strings. */
export const KEY_MANAGER_CATALOG_MISSING_TITLE =
  "Key management isn't available in this region";
export const KEY_MANAGER_CATALOG_MISSING_MESSAGE =
  "No key manager is deployed here. Your administrator can enable it, or you can switch to a region that has one.";

/* --------------------------------- columns -------------------------------- */
// Visible by default: Name, Type, Expiration, Created.
// Optional (off by default): Status, Algorithm, Bit Length, Mode, Last Updated,
// ID, Created By. Name is locked.
//
// STATUS IS NOT A DEFAULT COLUMN, which is unusual enough to say why. Barbican
// has a three-value status vocabulary (PENDING / ACTIVE / ERROR), but a SECRET
// can only ever hold one of them: `Secret.__init__` sets ACTIVE unconditionally,
// and the PENDING/ERROR writes in the source are all on ORDERS, a resource this
// console does not surface (upstream: barbican/model/models.py). A secret created
// with no payload at all still reads ACTIVE.
//
// A default-visible column of one repeated word is noise, so it is demoted
// rather than drawn. It is not DELETED, because the wire field is real and an
// unmapped value would be a genuine signal — the column stays one click away
// and renders anything unexpected verbatim (`SecretStatusCell`'s `raw` branch).
// This is the middle position between `database-configurations` (no status
// field exists at all, so no column) and every polling list (status varies, so
// it leads).
//
// Every column is filled from the ONE collection read. Barbican's get-one route returns a
// byte-identical shape, so unlike Trove's configurations there is no field this list must leave
// out for want of a second call — and equally no richer column a detail page could add.
//
// DELIBERATELY ABSENT: anything derived from the payload. `content_types` is
// the only field that appears once a payload is stored, and a column built on
// it would read as a claim about the secret material. This console never reads
// a payload (`barbican.ts` implements no `/payload` route at all), and the list
// says nothing about one.

const columns: ListColumnOf<SecretRow>[] = [
  {
    key: "name",
    header: "Name",
    colClass: "locked",
    sortable: true,
    // A nameless secret sorts with the other nameless ones under its own id
    // rather than colliding at the top of an ascending sort on "".
    sortAccessor: (r) => r.name || r.id,
    cell: (r) => <SecretNameCell name={r.name} id={r.id} />,
  },
  {
    key: "status",
    header: "Status",
    colClass: "optional",
    sortable: true,
    // Sorts by the word the operator can actually SEE, never the raw enum —
    // a row must never sort under a string that is not on screen.
    sortAccessor: (r) => r.status,
    cell: (r) => <SecretStatusCell bucket={r.statusBucket} raw={r.status} />,
  },
  {
    key: "secretType",
    header: "Type",
    colClass: "default",
    sortable: true,
    // The DISPLAY label, so "Private key" files under P where the operator
    // reads it, not under the wire value `private`.
    sortAccessor: (r) => SECRET_TYPE_LABEL[r.secretType] ?? r.secretType,
    cell: (r) => <SecretTypeBadge value={r.secretType} />,
  },
  {
    key: "expiration",
    header: "Expiration",
    colClass: "default",
    sortable: true,
    // A never-expiring secret sorts LAST ascending — it outlives every dated
    // one, so `Infinity` is the honest key, not 0 (which would file it with
    // the epoch, above everything).
    sortAccessor: (r) => (r.expiration ? toUtcDate(r.expiration).getTime() : Infinity),
    cell: (r) => <SecretExpirationCell value={r.expiration} />,
  },
  {
    key: "created",
    header: "Created",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => (r.created ? toUtcDate(r.created).getTime() : 0),
    cell: (r) => <MutedCell value={r.created ? formatDateTime(r.created) : "—"} />,
  },
  {
    // Optional, not default: these three are caller-supplied metadata that
    // Barbican never derives, so they are null on most secrets in practice
    // and a default-visible column would be mostly dashes.
    key: "algorithm",
    header: "Algorithm",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.algorithm,
    cell: (r) => (r.algorithm ? <MonoCell value={r.algorithm} /> : <MutedCell value="—" />),
  },
  {
    key: "bitLength",
    header: "Bit Length",
    colClass: "optional",
    sortable: true,
    // -1, not 0: an absent bit length is an absence of information and sorts
    // below every real length rather than pretending to be the smallest key.
    sortAccessor: (r) => r.bitLength ?? -1,
    cell: (r) =>
      r.bitLength == null ? <MutedCell value="—" /> : <MonoCell value={String(r.bitLength)} />,
  },
  {
    key: "mode",
    header: "Mode",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.mode,
    cell: (r) => (r.mode ? <MonoCell value={r.mode} /> : <MutedCell value="—" />),
  },
  {
    key: "updated",
    header: "Last Updated",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => (r.updated ? toUtcDate(r.updated).getTime() : -1),
    cell: (r) => <MutedCell value={r.updated ? formatDateTime(r.updated) : "—"} />,
  },
  {
    // The id is worth a column here in a way it is not on most lists: a secret
    // may be nameless, names are not unique, and the id is what an operator
    // pastes into `openstack secret get` or an Octavia listener's
    // `default_tls_container_ref`. Copy yields the FULL uuid.
    key: "id",
    header: "ID",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.id,
    cell: (r) => <CopyCell value={r.id} label="ID" muted />,
  },
  {
    // The raw Keystone user id, NOT name-joined — see `use-secrets.ts` for why.
    // Rendered as mono data in its own cell, which is what the "no API tokens
    // in user copy" rule permits (a UUID as data, never as prose).
    key: "creatorId",
    header: "Created By",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.creatorId,
    cell: (r) =>
      r.creatorId ? <CopyCell value={r.creatorId} label="user ID" muted /> : <MutedCell value="—" />,
  },
];

/* ------------------------------ filter fields ------------------------------ */

// ALL CLIENT-SIDE, and that is a correctness decision rather than a shortcut.
// Barbican DOES honour a `?name=` parameter, but it matches EXACTLY — a partial
// name returns zero secrets. Wiring the FilterBar's free-text field to it would give the
// operator a box that silently returns nothing for every partial word they
// type. The client-side substring match is the one that behaves the way the
// control looks.
const filterFields: GenericResourceConfig<SecretRow>["filterFields"] = [
  { key: "name", label: "Name", freeText: true, getValue: (r) => r.name },
  { key: "id", label: "ID", freeText: true, getValue: (r) => r.id },
  {
    key: "status",
    label: "Status",
    getValue: (r) => r.status,
  },
  {
    key: "secretType",
    label: "Type",
    getValue: (r) => r.secretType,
    formatOption: (v) => SECRET_TYPE_LABEL[v] ?? v,
  },
  { key: "algorithm", label: "Algorithm", getValue: (r) => r.algorithm },
];

/* ------------------------------ placeholder data --------------------------- */
// Loading-skeleton shape only — `ResourceListClient` falls back to this array
// when no `rows` prop is passed. The wired view always passes live rows, so
// these values never render, only their shape/count.

const placeholderRows: SecretRow[] = [
  {
    id: "00000000-aaaa-4bbb-8ccc-000000000001",
    ref: "https://openstack.example.com:9311/v1/secrets/00000000-aaaa-4bbb-8ccc-000000000001",
    name: "lb-prod-tls",
    status: "ACTIVE",
    statusBucket: "active",
    secretType: "certificate",
    algorithm: "",
    bitLength: null,
    mode: "",
    expiration: "2027-01-01T00:00:00",
    created: "2025-01-15T09:30:00",
    updated: "2025-01-15T09:30:00",
    creatorId: "00000000-1111-4222-8333-444444444444",
  },
  {
    id: "00000000-aaaa-4bbb-8ccc-000000000002",
    ref: "https://openstack.example.com:9311/v1/secrets/00000000-aaaa-4bbb-8ccc-000000000002",
    name: "db-backup-passphrase",
    status: "ACTIVE",
    statusBucket: "active",
    secretType: "passphrase",
    algorithm: "aes",
    bitLength: 256,
    mode: "cbc",
    expiration: "",
    created: "2025-01-10T11:00:00",
    updated: "2025-01-10T11:00:00",
    creatorId: "00000000-1111-4222-8333-444444444444",
  },
  {
    id: "00000000-aaaa-4bbb-8ccc-000000000003",
    ref: "https://openstack.example.com:9311/v1/secrets/00000000-aaaa-4bbb-8ccc-000000000003",
    name: "",
    status: "PENDING",
    statusBucket: "pending",
    secretType: "opaque",
    algorithm: "",
    bitLength: null,
    mode: "",
    expiration: "",
    created: "2025-01-05T08:00:00",
    updated: "2025-01-05T08:00:00",
    creatorId: "00000000-1111-4222-8333-444444444444",
  },
];

/* -------------------------------- config map ------------------------------- */

export const keyManagerConfig: GenericResourceConfig<SecretRow> = {
  type: "key-manager",
  apiResource: "secrets",
  apiPath: "/secrets",
  title: "Secrets",
  subtitle: "Secrets stored for this project.",
  icon: KeyManagerIcon,
  // `createLabel` WITHOUT `createHref`: create is a dialog, and a href here
  // would render a link to a route that does not exist AND suppress the header
  // action that opens the dialog. See the file header.
  createLabel: "Create Secret",
  filterPlaceholder: "Filter by name, ID, status or type…",
  filterFields,
  columns,
  placeholderRows,
  // `expiration`/`created`/`updated` sortAccessors return epoch ms, `bitLength`
  // a plain number. `orderRows` does NOT auto-detect these — a numeric column
  // omitted here silently string-sorts, which would put "512" above "4096".
  numericSortKeys: ["expiration", "created", "updated", "bitLength"],
  // REQUIRED, not cosmetic. Barbican pages on its own internal ordering, so the
  // concatenation `listSecrets()` returns is arbitrary to a reader. Newest
  // first, the default across lists.
  // `toUtcDate`, not `new Date`: Barbican emits NAIVE datetimes
  // ("2025-01-15T09:30:00", no `Z`), which `new Date` parses as browser-local
  // (the same trap as Trove/Cinder/Nova). Guarded the same way the
  // sortAccessors are: `toUtcDate("")` is NaN, and a NaN comparator does not
  // just misplace one row, it destabilises the whole order.
  defaultSort: (a, b) =>
    (b.created ? toUtcDate(b.created).getTime() : 0) -
    (a.created ? toUtcDate(a.created).getTime() : 0),
  storageKey: "key-manager.filters",
  colvisTitleId: "key-manager-colvis",
  columnStorageKey: "key-manager.columns",
  density: "compact",
  // No poll. A secret's only lifecycle field is `status`, and nothing moves it
  // on its own — PENDING exists solely between a metadata POST and the payload
  // PUT, neither of which this console issues. See `use-secrets.ts`.
  refreshMessage: "Showing the latest secrets.",
  // Selection IS on: delete is a real bulk action here (Barbican has no batch
  // endpoint, so the controller fans out per-id), unlike the read-only lists
  // that set this false.
  selectable: true,
  errorServiceLabel: SECRETS_ERROR_SERVICE_LABEL,
  // REQUIRED here, exactly as on `/buckets`: this page is named after the
  // SERVICE, not the rows. Without it the load error lowercases `title` and
  // reads "Couldn't load key manager", which names the thing that failed rather
  // than the thing the user wanted. The rows are secrets.
  errorLabel: "secrets",
  emptyTitle: "No secrets yet",
  emptyMessage: "This project has no stored secrets.",
  emptyFilteredText: "No secrets match your filters",
  emptyFilteredMessage: "Clear a filter to widen the search.",
  renderLoading: () => <ListLoading {...KEY_MANAGER_LOADING} />,
};
