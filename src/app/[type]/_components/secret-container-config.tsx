"use client";

/* ========================================================================== *
 *  List config — `/secret-containers` (Barbican containers)
 * ========================================================================== *
 *
 * API facts live as doc comments in `src/lib/openstack/barbican.ts`
 * (`BarbicanContainer`, `listContainers`).
 *
 * NAMING. "Secret Container", never a bare "Container". This product already
 * calls a Swift container a Bucket, and an unqualified "Container" in a cloud
 * console reads as a compute container — the one wrong thing this label could
 * say. The qualifier is Barbican's own: its 404 on this route reads "Secrets
 * container not found."
 *
 * A SIBLING OF `/key-manager`, NOT A TAB ON IT. Same call as
 * `database-configurations` beside `databases`: a container is its own
 * resource with its own lifecycle, and it outlives — and is independent of —
 * any one secret. Deleting a container leaves its secrets untouched.
 *
 * NO EDIT, and none is withheld: `PATCH` and `PUT` are both 405 on this route.
 * A container cannot be renamed or re-typed after creation. Its MEMBERSHIP is
 * not frozen the same way — `POST`/`DELETE` on `/v1/containers/{id}/secrets`
 * do work, but only on a `generic` container — and no affordance for that
 * ships.
 *
 * CREATE OPENS A DIALOG, so `createLabel` is set and `createHref` is NOT: a
 * href here would render a `<Link>` to `/secret-containers/new`, which is not a
 * route. `SecretContainerListView` supplies the header button through
 * `headerActions` and passes the same label to the empty state, so the two
 * cannot drift apart.
 */

import { SecretContainerIcon } from "@/components/icons";
import { formatDateTime, toUtcDate } from "@/lib/format";

import { CopyCell, MutedCell } from "./cells";
import { ListLoading } from "./states";
import { SECRET_CONTAINERS_LOADING } from "./list-loading-columns";
import { SecretStatusCell } from "./key-manager-cells";
import {
  CONTAINER_TYPE_LABEL,
  ContainerNameCell,
  ContainerTypeBadge,
  SecretCountCell,
} from "./secret-container-cells";
import type { SecretContainerRow } from "@/hooks/use-secret-containers";
import type { GenericResourceConfig } from "./_lib/list-adapter";
import type { ListColumnOf } from "./_lib/list-config";

/** Same service as `/key-manager`, so the same word — the load error reads
 *  "Couldn't load secret containers / The key manager service is unavailable
 *  — retry in a moment." Never the codename "Barbican". */
const CONTAINERS_ERROR_SERVICE_LABEL = "key manager";

/* --------------------------------- columns -------------------------------- */
// Visible by default: Name, Type, Secrets, Created.
// Optional (off by default): Status, Last Updated, ID, Created By.
//
// STATUS IS OPTIONAL, for the same reason as on `/key-manager` — a container is
// ACTIVE from creation and nothing moves it — but here the reason is sharper
// and worth stating: a container stays ACTIVE even when a secret is deleted out
// from under it. `status` is not merely constant, it is actively unhelpful as a
// health signal on this resource. The Secrets count is the honest one.

const columns: ListColumnOf<SecretContainerRow>[] = [
  {
    key: "name",
    header: "Name",
    colClass: "locked",
    sortable: true,
    sortAccessor: (r) => r.name || r.id,
    cell: (r) => <ContainerNameCell name={r.name} id={r.id} />,
  },
  {
    key: "type",
    header: "Type",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => CONTAINER_TYPE_LABEL[r.type] ?? r.type,
    cell: (r) => <ContainerTypeBadge value={r.type} />,
  },
  {
    // A count, so it takes the count tier — a mono badge — rather than plain
    // text. Zero keeps the badge: zero is a count, not an absence.
    key: "secretCount",
    header: "Secrets",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => r.secretCount,
    cell: (r) => <SecretCountCell count={r.secretCount} type={r.type} />,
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
    key: "status",
    header: "Status",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.status,
    cell: (r) => <SecretStatusCell bucket={r.statusBucket} raw={r.status} />,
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
    // Worth a column for the same reason as on `/key-manager`: a container may
    // be nameless, names are not unique, and the id is what an Octavia listener
    // carries in `default_tls_container_ref`.
    key: "id",
    header: "ID",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.id,
    cell: (r) => <CopyCell value={r.id} label="ID" muted />,
  },
  {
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

// ALL CLIENT-SIDE. Barbican's `?name=` and `?type=` on this collection are
// exact matches, so a free-text box wired to them would return nothing for
// every partial word an operator types — the same trap as the secrets list.
const filterFields: GenericResourceConfig<SecretContainerRow>["filterFields"] = [
  { key: "name", label: "Name", freeText: true, getValue: (r) => r.name },
  { key: "id", label: "ID", freeText: true, getValue: (r) => r.id },
  {
    key: "type",
    label: "Type",
    getValue: (r) => r.type,
    formatOption: (v) => CONTAINER_TYPE_LABEL[v] ?? v,
  },
];

/* ------------------------------ placeholder data --------------------------- */

const placeholderRows: SecretContainerRow[] = [
  {
    id: "00000000-bbbb-4ccc-8ddd-000000000001",
    name: "lb-prod-tls",
    status: "ACTIVE",
    statusBucket: "active",
    type: "certificate",
    secretCount: 2,
    created: "2025-01-15T09:30:00",
    updated: "2025-01-15T09:30:00",
    creatorId: "00000000-1111-4222-8333-444444444444",
  },
  {
    id: "00000000-bbbb-4ccc-8ddd-000000000002",
    name: "app-signing-pair",
    status: "ACTIVE",
    statusBucket: "active",
    type: "rsa",
    secretCount: 2,
    created: "2025-01-10T11:00:00",
    updated: "2025-01-10T11:00:00",
    creatorId: "00000000-1111-4222-8333-444444444444",
  },
  {
    id: "00000000-bbbb-4ccc-8ddd-000000000003",
    name: "",
    status: "ACTIVE",
    statusBucket: "active",
    type: "generic",
    secretCount: 0,
    created: "2025-01-05T08:00:00",
    updated: "2025-01-05T08:00:00",
    creatorId: "00000000-1111-4222-8333-444444444444",
  },
];

/* -------------------------------- config map ------------------------------- */

export const secretContainersConfig: GenericResourceConfig<SecretContainerRow> = {
  type: "secret-containers",
  apiResource: "containers",
  apiPath: "/containers",
  title: "Secret Containers",
  subtitle: "Named groups of secrets, used together.",
  // `SecretContainerIcon` (Lucide `Package`), the SAME mark the sidebar row
  // carries — not `KeyManagerIcon`, which is the key manager's safe. The two
  // are deliberately distinct glyphs so the two Security nav rows stay
  // distinguishable, and a page whose header disagreed with the nav row that
  // reached it undid exactly that.
  icon: SecretContainerIcon,
  // Title Case, the CTA tier — one label at both mount points (the header
  // button and the empty state), exactly as `/key-manager` spells
  // "Create Secret". The DIALOG's own submit is the bare verb, which is what
  // `submitVerbLabel` generates for every FormDialog in the console.
  createLabel: "Create Secret Container",
  filterPlaceholder: "Filter by name, ID or type…",
  filterFields,
  columns,
  placeholderRows,
  numericSortKeys: ["secretCount", "created", "updated"],
  // REQUIRED, and it is the ONLY ordering this list has. Unlike the secrets
  // collection, Barbican ignores `sort` on containers entirely (every sort key
  // returns the same order, and a bogus key returns 200 instead of 400), so the
  // server contributes no order at all and this comparator is what the operator
  // actually sees.
  defaultSort: (a, b) =>
    (b.created ? toUtcDate(b.created).getTime() : 0) -
    (a.created ? toUtcDate(a.created).getTime() : 0),
  storageKey: "secret-containers.filters",
  colvisTitleId: "secret-containers-colvis",
  columnStorageKey: "secret-containers.columns",
  density: "compact",
  // No poll — nothing transitions. See the Status column note above.
  refreshMessage: "Showing the latest secret containers.",
  selectable: true,
  errorServiceLabel: CONTAINERS_ERROR_SERVICE_LABEL,
  // Named for the rows, not the page — the page title is already the noun here,
  // but setting it explicitly keeps the error heading stable if the title ever
  // shortens.
  errorLabel: "secret containers",
  emptyTitle: "No secret containers yet",
  emptyMessage: "This project has no secret containers.",
  emptyFilteredText: "No secret containers match your filters",
  emptyFilteredMessage: "Clear a filter to widen the search.",
  renderLoading: () => <ListLoading {...SECRET_CONTAINERS_LOADING} />,
};
