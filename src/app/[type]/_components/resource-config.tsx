"use client";

import { VmDenseIcon } from "@/components/icons";
import {
  StatusIndicator,
  type StatusKind,
} from "@/components/patterns/status-indicator";
import { shortId } from "@/lib/format";
import { ListLoading } from "./states";
import { RESOURCE_LIST_LOADING } from "./list-loading-columns";
import type {
  ColClass,
  FilterFieldConfig,
  ListColumnOf,
} from "./_lib/list-config";
import type { GenericResourceConfig } from "./_lib/list-adapter";
import { rowField } from "./_lib/list-logic";
import { snapshotsConfig } from "./snapshot-config";
import { backupsConfig } from "./backup-config";
import {
  CopyCell,
  FloatingIpCell,
  IpCell,
  MonoCell,
  MutedCell,
  NameCell,
} from "./cells";
import { ResourceLink } from "@/components/patterns/cells";
import { FlavorCell, KeyPairCell } from "./cross-link-dialogs";
import type { FlavorRow } from "./flavor-config";
import { useServersListController } from "./servers-list-controller";
import { routersConfig } from "./router-config";
import { volumesConfig } from "./volume-config";
import { serverGroupsConfig } from "./server-group-config";
import { securityGroupsConfig } from "./security-group-config";
import { networksConfig } from "./network-config";
import { portsConfig } from "./ports-config";
import { imagesConfig } from "./image-config";
import { instanceSnapshotsConfig } from "./instance-snapshot-config";
import { keypairsConfig } from "./keypair-config";
// The status vocabulary lives in a leaf module so the row actions can read it
// without importing this file — see `server-status.ts` for why.
import {
  STATUS_LABEL,
  statusLabelFor,
  type StatusBucket,
} from "./server-status";

// Visual treatment per bucket — shared with the instance-detail header through
// the <StatusIndicator> renderer (spinner for `transitioning`, warning dot for
// `attention`, neutral dot for `unknown`, dot+halo otherwise) so list and
// detail stay identical.
const STATUS_KIND: Record<StatusBucket, StatusKind> = {
  running:       "success",
  off:           "neutral",
  paused:        "warning",
  suspended:     "warning",
  shelved:       "neutral",
  transitioning: "progress",
  attention:     "warning",
  error:         "error",
  unknown:       "neutral",
};

export function StatusCell({
  bucket,
  taskState,
  rawLabel,
}: {
  bucket: StatusBucket;
  taskState?: string | null;
  /** Raw Nova status string — displayed verbatim when bucket === "unknown". */
  rawLabel?: string;
}) {
  // `attention` covers BOTH VERIFY_RESIZE and RESCUE. Labels are per raw state:
  // verify_resize → "Confirm resize" (STATUS_LABEL.attention), rescue → "Rescue".
  const label = statusLabelFor(bucket, rawLabel);
  return (
    <StatusIndicator
      kind={STATUS_KIND[bucket]}
      label={label}
      trailing={taskState ? taskState.toLowerCase().replace(/_/g, " ") : undefined}
      size="sm"
      // `unknown` is the raw Nova status string verbatim (statusLabelFor),
      // not a resolved word.
      raw={bucket === "unknown"}
    />
  );
}

/* ---------------------------------- types --------------------------------- */

export interface VmRow {
  id: string;
  name: string;
  /** Resolved Glance image name. Null for volume-backed servers or deleted images. */
  image_name: string | null;
  /** The Glance image UUID Nova recorded (`image`). Null for a volume-backed
   *  server — Nova keeps no image ref for one. Carries the Image column's
   *  cross-link target; the list runs no boot-volume read, so a volume-backed
   *  row keeps its plain "Boot volume" text (the detail page, which DOES read
   *  the boot volume, resolves the image behind it). */
  image_id: string | null;
  /** Availability zone (origin_data["OS-EXT-AZ:availability_zone"]). */
  az: string | null;
  /** Flavor display name (origin_data.flavor.original_name). */
  flavor: string;
  /** Collapsed status bucket for color-coding and filter. */
  status: StatusBucket;
  /** Raw Nova status string (ACTIVE, SHUTOFF, BUILD, …) for tooltips / detail. */
  rawStatus?: string;
  /** OS-EXT-STS:task_state — non-null when Nova is mid-operation. */
  taskState: string | null;
  /** Fixed (internal) IP addresses. */
  fixedIps: string[];
  /** Floating (public) IP addresses. */
  floatingIps: string[];
  /** Whether the server is locked (rejects most mutating actions). */
  locked: boolean;
  /** Server creation timestamp (ISO 8601, from origin_data.created). */
  createdAt: string;
  /** SSH key pair name (origin_data.key_name). Optional column, hidden by
   *  default. */
  keypair: string | null;
  /** Marks a placeholder row whose destructive action the bulk stub fails with a
   *  409, so the partial-result surface renders. Never set by the live mapping. */
  flaky?: boolean;
  /** Existing Nova server tags (origin_data.tags). Drives the Add-tag dialog's
   *  50-tag-cap (TAG_MAX) pre-flight and the bulk fan-out's per-instance cap.
   *  The placeholder rows seed it so the at-limit state is exercisable. */
  tags?: string[];
  /** Nova's plain top-level `tenant_id` field — the owning project (see
   *  `use-vms.ts`'s `toVmRow` for the citation). Undefined
   *  when the key wasn't present in `origin_data`; `resourceEditGate` treats
   *  an unresolved owner as editable (fail-open), never a false lock. */
  ownerProjectId?: string;
}

export type { ColClass };
export type ListColumn = ListColumnOf<VmRow>;

// ResourceConfig is the VmRow specialization of the generic adapter surface
// (`GenericResourceConfig<Row>`, see `_lib/list-adapter.ts`).
export type { GenericResourceConfig } from "./_lib/list-adapter";
export type ResourceConfig = GenericResourceConfig<VmRow>;

/* --------------------------------- helpers -------------------------------- */

export { shortId } from "@/lib/format";

// Resource configs import `formatDateTime` from @/lib/format directly, not from
// here: re-exporting it through this file created a registry -> config ->
// resource-config import cycle that crashed detail pages with a TDZ error.
import { formatDateTime } from "@/lib/format";

/* --------------------------------- columns -------------------------------- */

// Column order and visibility class. Default-visible set, in order: Name ·
// Status · Fixed IP · Floating IP · Flavor · Image. Optional (hidden until
// enabled via the Columns menu): Availability Zone · ID · Created · Key Pair.
// Name + Status are locked (always shown). All sortable.
/**
 * The cross-link wiring the Instances table's Flavor / Image / Key Pair columns
 * need, supplied by `VmListView`, so the three fields that answer "what was
 * this built from" are reachable from the list, not only from the detail page.
 * Absent — the registry's static default, the placeholder rows, any consumer
 * that has not wired the reads — every one of them renders as plain text. See
 * `cross-link-dialogs.tsx` for why the lookups arrive as closures rather than
 * as a hook called per row.
 */
export interface VmColumnLinks {
  flavorFor?: (name?: string | null) => FlavorRow | null;
  openFlavor?: (row: FlavorRow) => void;
  hasKeyPair?: (name?: string | null) => boolean;
  openKeyPair?: (name: string) => void;
}

export function buildVmColumns(links: VmColumnLinks = {}): ListColumn[] {
  return [
    {
      key: "name",
      header: "Name",
      colClass: "locked",
      sortable: true,
      sortAccessor: (r) => r.name,
      cell: (r) => <NameCell row={r} />,
    },
    {
      key: "status",
      header: "Status",
      colClass: "locked",
      sortable: true,
      sortAccessor: (r) => statusLabelFor(r.status, r.rawStatus),
      cell: (r) => <StatusCell bucket={r.status} taskState={r.taskState} rawLabel={r.rawStatus} />,
    },
    {
      key: "ip",
      header: "Fixed IP",
      colClass: "default",
      sortable: true,
      sortAccessor: (r) => r.fixedIps[0] ?? "",
      cell: (r) => <IpCell row={r} />,
    },
    {
      key: "floating",
      header: "Floating IP",
      colClass: "default",
      sortable: true,
      sortAccessor: (r) => r.floatingIps[0] ?? "",
      cell: (r) => <FloatingIpCell row={r} />,
    },
    {
      key: "flavor",
      header: "Flavor",
      colClass: "default",
      sortable: true,
      sortAccessor: (r) => r.flavor,
      // Flavors have no detail ROUTE anywhere in the product — the shared
      // ViewFlavorDialog is their detail surface, so this opens a dialog rather
      // than navigating. A flavor deleted out from under a running instance
      // resolves to nothing and stays plain text.
      cell: (r) => {
        const flavor = links.flavorFor?.(r.flavor) ?? null;
        return (
          <FlavorCell
            name={r.flavor}
            onView={flavor && links.openFlavor ? () => links.openFlavor!(flavor) : undefined}
          />
        );
      },
    },
    {
      key: "image",
      header: "Image",
      colClass: "default",
      sortable: true,
      sortAccessor: (r) => r.image_name ?? "",
      // The Glance image the instance was built from, linked to its detail page.
      // A volume-backed instance carries no image ref at all (Nova records none),
      // and the list runs no boot-volume read to recover one — it keeps the plain
      // "Boot volume" text, and the detail page stays the surface that resolves
      // the image behind a boot volume. An image-backed row whose name did not
      // resolve (the image was deleted) links by its short id.
      cell: (r) =>
        r.image_id ? (
          <ResourceLink
            href={`/images/${r.image_id}`}
            name={r.image_name ?? r.image_id}
          >
            {r.image_name ?? shortId(r.image_id)}
          </ResourceLink>
        ) : (
          <MutedCell value={r.image_name ?? "Boot volume"} />
        ),
    },
    {
      key: "az",
      header: "Availability Zone",
      colClass: "optional",
      sortable: true,
      sortAccessor: (r) => r.az ?? "",
      cell: (r) => <MonoCell value={r.az ?? "—"} muted />,
    },
    {
      key: "id",
      header: "ID",
      colClass: "optional",
      sortable: true,
      sortAccessor: (r) => r.id,
      cell: (r) => <CopyCell value={r.id} display={shortId(r.id)} label="ID" muted />,
    },
    {
      key: "created",
      header: "Created",
      colClass: "optional",
      sortable: true,
      sortAccessor: (r) => r.createdAt,
      cell: (r) => <MutedCell value={formatDateTime(r.createdAt)} />,
    },
    {
      key: "keypair",
      header: "Key Pair",
      colClass: "optional",
      sortable: true,
      sortAccessor: (r) => r.keypair ?? "",
      // Same shape as Flavor: no detail route, but a real detail surface — the
      // shared ViewKeyPairDialog. A key pair deleted while its instances keep
      // running stays plain text.
      cell: (r) => {
        if (!r.keypair) return <MutedCell value="—" />;
        const name = r.keypair;
        const known = links.hasKeyPair?.(name) && links.openKeyPair;
        return <KeyPairCell name={name} onView={known ? () => links.openKeyPair!(name) : undefined} />;
      },
    },
  ];
}

// The static default — no links wired, every cell plain text. `VmListView`
// replaces `config.columns` with a wired set built from the same function.
const vmColumns: ListColumn[] = buildVmColumns();

// Every field carries its own `getValue` row accessor (delegating to the shared
// `rowField` switch) so the generic's filterFields memo and `applyFilterTokens`
// need no VmRow-specific cast to read these rows; `status` also carries
// `formatOption` so its derived pick-list labels (STATUS_LABEL) render.
const vmFilterFields: FilterFieldConfig<VmRow>[] = [
  { key: "name", label: "Name", freeText: true, getValue: (r) => rowField(r, "name") },
  { key: "id", label: "ID", freeText: true, getValue: (r) => rowField(r, "id") },
  // Matches EITHER address kind (rowField joins fixed + floating) — the filter
  // stays one field even though the column display is split into two, since a
  // user searching by IP doesn't care which kind it is. Label kept generic
  // ("IP", not "Fixed IP") so it doesn't claim to be exclusively one or the
  // other.
  { key: "ip", label: "IP", freeText: true, getValue: (r) => rowField(r, "ip") },
  { key: "image", label: "Image", getValue: (r) => rowField(r, "image") },
  { key: "az", label: "Availability Zone", getValue: (r) => rowField(r, "az") },
  { key: "flavor", label: "Flavor", getValue: (r) => rowField(r, "flavor") },
  {
    key: "status",
    label: "Status",
    getValue: (r) => rowField(r, "status"),
    formatOption: (v) => STATUS_LABEL[v as VmRow["status"]],
  },
];

/* ------------------------------ placeholder data -------------------------- */

const NOW = new Date();
function daysAgo(n: number) {
  return new Date(NOW.getTime() - n * 86_400_000).toISOString();
}

// Mixed-state sample (nine rows): locked, transitioning, off, error, shelved, and an
// action-required row, plus one `flaky` instance so the bulk stub produces a 409 failure and
// the partial-result surface renders.
const vmPlaceholderRows: VmRow[] = [
  {
    id: "a3f9c21e-1d4b-4c8a-9f2e-0b7a1c3d5e60",
    name: "web-prod-01",
    image_name: "Ubuntu 24.04 LTS",
    image_id: "f1e2d3c4-1a2b-4c3d-8e4f-0a1b2c3d4e51",
    az: "fra1-a",
    flavor: "m1.large",
    status: "running",
    rawStatus: "ACTIVE",
    taskState: null,
    fixedIps: ["10.0.4.21"],
    floatingIps: ["203.0.113.21"],
    locked: true,
    createdAt: daysAgo(9),
    keypair: "ops@example.test",
  },
  {
    id: "b7d29f04-2e5c-4a1b-8c3d-1f6b2a4e7d80",
    name: "api-prod-02",
    image_name: "Ubuntu 24.04 LTS",
    image_id: "f1e2d3c4-1a2b-4c3d-8e4f-0a1b2c3d4e51",
    az: "fra1-a",
    flavor: "m1.xlarge",
    status: "running",
    rawStatus: "ACTIVE",
    taskState: null,
    fixedIps: ["10.0.4.22"],
    floatingIps: ["203.0.113.22"],
    locked: false,
    createdAt: daysAgo(9),
    keypair: "ops@example.test",
    flaky: true,
  },
  {
    id: "c1a844be-3f6d-4b2c-9d4e-2a7c3b5f8e90",
    name: "batch-runner",
    image_name: "Debian 12",
    image_id: "a2b3c4d5-2b3c-4d4e-9f5a-1b2c3d4e5f62",
    az: "iad1-b",
    flavor: "c2.2xlarge",
    status: "transitioning",
    rawStatus: "BUILD",
    taskState: "spawning",
    fixedIps: ["10.0.7.5"],
    floatingIps: [],
    locked: false,
    createdAt: daysAgo(0),
    keypair: "deploy@example.test",
  },
  {
    id: "d9e37a10-4a7e-4c3d-8e5f-3b8d4c6a9f01",
    name: "edge-cache-sg",
    image_name: "Alpine 3.20",
    image_id: "b3c4d5e6-3c4d-4e5f-8a6b-2c3d4e5f6a73",
    az: "sgp1-a",
    flavor: "m1.small",
    status: "running",
    rawStatus: "ACTIVE",
    taskState: null,
    fixedIps: ["10.5.0.8"],
    floatingIps: ["203.0.114.9"],
    locked: false,
    createdAt: daysAgo(49),
    keypair: "edge-deploy",
  },
  {
    id: "e2b61c77-5b8f-4d4e-9f6a-4c9e5d7b0a12",
    name: "staging-app",
    image_name: "Ubuntu 24.04 LTS",
    image_id: "f1e2d3c4-1a2b-4c3d-8e4f-0a1b2c3d4e51",
    az: "fra1-b",
    flavor: "m1.small",
    status: "off",
    rawStatus: "SHUTOFF",
    taskState: null,
    fixedIps: ["10.0.2.41"],
    floatingIps: [],
    locked: false,
    createdAt: daysAgo(53),
    keypair: "dev-shared",
  },
  {
    id: "f4c08d59-6c9a-4e5f-8a7b-5d0f6e8c1b23",
    name: "legacy-worker",
    image_name: "CentOS 7",
    image_id: null,
    az: "iad1-a",
    flavor: "m1.small",
    status: "error",
    rawStatus: "ERROR",
    taskState: null,
    fixedIps: ["10.0.9.12"],
    floatingIps: [],
    locked: false,
    createdAt: daysAgo(158),
    keypair: null,
  },
  {
    id: "0b513e8a-7c1d-4a90-9e2f-6d4f3a5b9c47",
    name: "db-primary",
    image_name: "Rocky Linux 9.4",
    image_id: "c4d5e6f7-4d5e-4f6a-9b7c-3d4e5f6a7b84",
    az: "fra1-a",
    flavor: "m1.xlarge",
    status: "running",
    rawStatus: "ACTIVE",
    taskState: null,
    fixedIps: ["10.0.4.2"],
    floatingIps: [],
    locked: true,
    createdAt: daysAgo(80),
    keypair: "dba@example.test",
  },
  {
    id: "7d226f31-8e2a-4b71-9c3d-7e5a4b6c0d58",
    name: "cache-replica",
    image_name: "Alpine 3.20",
    image_id: "b3c4d5e6-3c4d-4e5f-8a6b-2c3d4e5f6a73",
    az: "sgp1-b",
    flavor: "m1.small",
    status: "shelved",
    rawStatus: "SHELVED_OFFLOADED",
    taskState: null,
    fixedIps: ["10.0.4.8"],
    floatingIps: [],
    locked: false,
    createdAt: daysAgo(120),
    keypair: "edge-deploy",
  },
  {
    id: "9a142c60-9f3b-4c82-8d4e-8f6b5c7d1e69",
    name: "resize-pending-01",
    image_name: "Debian 12",
    image_id: "a2b3c4d5-2b3c-4d4e-9f5a-1b2c3d4e5f62",
    az: "iad1-b",
    flavor: "m1.large",
    status: "attention",
    rawStatus: "VERIFY_RESIZE",
    taskState: null,
    fixedIps: ["10.0.6.3"],
    floatingIps: [],
    locked: false,
    createdAt: daysAgo(2),
    keypair: "deploy@example.test",
  },
];

// Tag seed: every instance carries one tag, and the second row (api-prod-02)
// sits one short of the 50-tag cap so the Add-tag dialog's overCap pre-flight
// and the bulk fan-out's per-instance failure are both exercisable.
vmPlaceholderRows.forEach((r) => {
  if (!r.tags) r.tags = ["prod"];
});
vmPlaceholderRows[1].tags = Array.from({ length: 49 }, (_, i) => `svc-${i + 1}`);

/* ------------------------------- config map ------------------------------- */

export const vmsConfig: ResourceConfig = {
  type: "servers",
  apiResource: "servers",
  apiPath: "/extension/servers",
  title: "Instances",
  // Servers has no subtitle sibling to collapse the h1 bottom margin against,
  // so the 6px margin is set explicitly.
  titleMarginBottom: 6,
  icon: VmDenseIcon,
  createHref: "/servers/new",
  createLabel: "Create Instance",
  filterPlaceholder: "Filter by any field — name, status, image, AZ…",
  emptyTitle: "No instances yet",
  emptyMessage: "Create an instance to run a workload in this project.",
  emptyFilteredText: "No instances match your filters",
  errorServiceLabel: "compute",
  filterFields: vmFilterFields,
  columns: vmColumns,
  placeholderRows: vmPlaceholderRows,
  // List configs set `density: "compact"` explicitly: `ui/data-table.tsx` defaults
  // to "comfortable", so a config that omits it renders taller rows.
  density: "compact",
  // The adapter surface's per-resource identifiers. The Off/10/30/60 segmented
  // control and the "Updated HH:MM:SS" stamp are not config-gated — every list
  // renders the full toolbar.
  numericSortKeys: [],
  storageKey: "cf-servers-colvis",
  colvisTitleId: "cf-colvis-title",
  columnStorageKey: "cf-servers-cols",
  // Declared explicitly so the refresh toast keeps its "instances" noun rather
  // than relying on the generic "results" fallback.
  refreshMessage: "Showing the latest instances.",
  useController: useServersListController,
  renderLoading: () => <ListLoading {...RESOURCE_LIST_LOADING} />,
};

// Per-type registry — swap in the next type (volumes, …) by adding its config.
// The registry is intentionally row-type-erased at this one boundary:
// ResourceListClient only ever reads `id` + each config's own declared
// `columns`, so the `any` never leaks into a call site that assumes a
// concrete Row shape.
// eslint-disable-next-line
export const RESOURCE_CONFIGS: Record<string, GenericResourceConfig<any>> = {
  servers: vmsConfig,
  // Registered for discoverability/consistency; `routers` reaches the generic
  // through its OWN `page.tsx` branch + `RouterListView` (dedicated live-query
  // wrapper), not through this registry's landing-pad fallback.
  routers: routersConfig,
  volumes: volumesConfig,
  "server-groups": serverGroupsConfig,
  "security-groups": securityGroupsConfig,
  networks: networksConfig,
  ports: portsConfig,
  // `page.tsx` keeps its own explicit `type === "volume-snapshots"` branch
  // (Snapshots need live Cinder query wiring via `SnapshotListView`, so it does
  // NOT fall through the bare landing pad).
  "volume-snapshots": snapshotsConfig,
  "key-pairs": keypairsConfig,
  backups: backupsConfig,
  images: imagesConfig,
  "instance-snapshots": instanceSnapshotsConfig,
};
