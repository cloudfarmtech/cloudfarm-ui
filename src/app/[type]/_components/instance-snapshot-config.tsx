"use client";

import type * as React from "react";

import type * as glance from "@/lib/openstack/glance";
import type * as cinder from "@/lib/openstack/cinder";
import {
  type BackingSnapshot,
  type CompoundStatusKey,
  parseBackingBdm,
  deriveCompoundStatus,
  backingSizeGiB,
  backingLabel,
  backingHasMissing,
} from "@/lib/openstack/instance-snapshot";
import {
  serverIdForSnapshot,
  type VolumeServerRef,
} from "@/app/[type]/[id]/_lib/snapshot-join";
import { InstanceSnapshotIcon, IGlyph, IMG_PATH } from "@/components/icons";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import {
  StatusIndicator,
  type StatusKind,
} from "@/components/patterns/status-indicator";

import { ListEmpty, ListLoading } from "./states";
import { INSTANCE_SNAPSHOTS_LOADING } from "./list-loading-columns";
import { formatSize } from "@/lib/format";
import { SourceInstanceCell, MonoCell, CopyCell } from "./cells";
import { formatDateTime, shortId } from "@/lib/format";
import type {
  FilterFieldConfig,
  ListColumnOf,
} from "./_lib/list-config";
import type { GenericResourceConfig } from "./_lib/list-adapter";
import { useInstanceSnapshotsListController } from "./instance-snapshot-list-controller";
import { ClipTooltip, useClipped } from "@/components/patterns/clip-tooltip";

/**
 * Instance Snapshots — ONE Nova instance snapshot is ONE
 * manageable artifact even when it is physically two resources: the Glance image
 * (the row's identity: its name and id) plus the Cinder volume snapshot(s) its
 * `block_device_mapping` references (backing, shown inside the row/View, never
 * as separate rows). Selection, backing resolution, derived status/size, and the
 * safe compound delete all live in `@/lib/openstack/instance-snapshot`; this
 * file is the list surface (columns, filters, cells, controller wiring).
 */

/* ---------------------------------- types --------------------------------- */

export interface InstanceSnapshotRow {
  /** Glance image id — the snapshot's identity/id. */
  id: string;
  name: string;
  /** Raw Glance image status (drives the derived compound chip). */
  imageStatus: string;
  /** Raw Glance image bytes (0/null for a boot-from-volume snapshot). */
  imageSize: number | null;
  protected: boolean;
  owner?: string;
  created_at: string;
  updated_at?: string;
  /** Glance visibility. Nova sets `private`, or `shared` when the snapshotting
   *  project differs from the instance's own. */
  visibility?: string;
  /** `min_disk` (GiB) / `min_ram` (MiB) — a real floor Nova enforces when you
   *  launch (`FlavorDiskSmallerThanMinDisk` / `FlavorMemoryTooSmall`). Only the
   *  image-backed path computes them from the source flavor; on BFV they are
   *  inherited from thin volume image metadata and mean nothing, which is why
   *  the View shows them on the image-backed path only. */
  minDisk?: number;
  minRam?: number;
  /** Nova pops both and the force-activate branch re-sets `raw`/`bare` on the
   *  BFV path — an artifact there, a fact only on the image-backed path. */
  diskFormat?: string;
  containerFormat?: string;
  /** The image the SOURCE INSTANCE was booted from (`base_image_ref`). */
  baseImageRef?: string;
  /** `owner_user_name` — the user who created the source INSTANCE, captured at
   *  boot and never refreshed. Not the user who took the snapshot. */
  createdByUser?: string;
  osDistro?: string;
  osVersion?: string;
  /** `root_device_name` — BFV path only. */
  rootDeviceName?: string;
  tags?: string[];
  /** Source server id, resolved by `serverIdForSnapshot`
   *  (`_lib/snapshot-join.ts`): Glance `instance_uuid` on the image-backed
   *  path, or image → backing Cinder snapshot → source volume → attached
   *  server on the boot-from-volume path (which never sets `instance_uuid`).
   *  Null when neither resolves — the source volume was deleted or
   *  reattached elsewhere; an honest miss, never fabricated. */
  sourceInstanceId: string | null;
  /** Source server NAME, resolved via the best-effort Nova name-join. Null
   *  when `sourceInstanceId` itself is null OR the join couldn't resolve a
   *  name for it (instance deleted / Nova unreachable) → the cell falls back
   *  to a muted raw-uuid or a plain em-dash. */
  sourceInstanceName: string | null;
  description?: string;
  /** Import-failure detail surfaced on an `error` compound. */
  failReason?: string;
  /** Backing Cinder volume snapshots resolved from the image's bdm. Empty for an
   *  image-backed snapshot. */
  backing: BackingSnapshot[];
  /** Derived compound status (precomputed for sort/filter). */
  compoundStatus: CompoundStatusKey;
}

export type ListColumn = ListColumnOf<InstanceSnapshotRow>;
export type InstanceSnapshotsConfig = GenericResourceConfig<InstanceSnapshotRow>;

/* ---------------------------- compound status meta ------------------------- */

export const COMPOUND_STATUS: Record<
  CompoundStatusKey,
  { label: string; kind: StatusKind }
> = {
  available: { label: "Available", kind: "success" },
  creating: { label: "Creating", kind: "progress" },
  deleting: { label: "Deleting", kind: "progress" },
  error: { label: "Error", kind: "error" },
  "backing-missing": { label: "Backing missing", kind: "error" },
  deactivated: { label: "Deactivated", kind: "neutral" },
  unknown: { label: "Unknown", kind: "neutral" },
};

export function compoundStatusLabel(key: CompoundStatusKey): string {
  return COMPOUND_STATUS[key].label;
}

/**
 * The compound status chip's kind+label for a SPECIFIC row. `unknown` is a
 * genuinely empty/unclassifiable read only when the underlying Glance image
 * status itself doesn't resolve — every other unrecognized case shows the raw
 * `imageStatus` verbatim, never the synthesized word "Unknown" (see
 * docs/UI-CONVENTIONS.md, "Status, chips and values — the tier contract").
 * Shared by the list
 * cell, the View dialog, and the Server-detail Snapshots section so the three
 * surfaces can't drift apart on the same field.
 */
export function compoundStatusMeta(row: {
  compoundStatus: CompoundStatusKey;
  imageStatus?: string;
}): { kind: StatusKind; label: string } {
  const meta = COMPOUND_STATUS[row.compoundStatus];
  if (row.compoundStatus === "unknown" && row.imageStatus) {
    return { kind: meta.kind, label: row.imageStatus };
  }
  return meta;
}

/** A compound can be deleted only when it is not mid-flight (creating/deleting)
 *  and its Glance image is not protected (Glance 403s a protected delete). The
 *  single source of truth for BOTH the row kebab's Delete gate and the bulk
 *  selection bar's skip filter — so the two can never disagree about which
 *  compounds a bulk delete will remove vs. silently skip. */
export function isCompoundDeleteEligible(row: InstanceSnapshotRow): boolean {
  const transient =
    row.compoundStatus === "creating" || row.compoundStatus === "deleting";
  return !transient && !row.protected;
}

const COMPOUND_STATUS_OPTIONS = (
  Object.keys(COMPOUND_STATUS) as CompoundStatusKey[]
)
  .filter((k) => k !== "unknown")
  .map((k) => ({ value: k, label: COMPOUND_STATUS[k].label }));

/* -------------------------------- row build ------------------------------- */

const EMPTY_VOLUME_SERVER_IDS: ReadonlyMap<string, readonly VolumeServerRef[]> = new Map();

/**
 * Build the compound rows: one row per project-owned Glance instance-snapshot
 * image, each BFV row's `backing[]` resolved from its `block_device_mapping`
 * against the project's Cinder snapshots (an unresolved id → `missing:true`).
 * Pure; unit tested. Callers pass the already-selected snapshot images
 * (`partitionImages(...).snapshots`) and every project Cinder snapshot.
 */
export function buildInstanceSnapshotRows(
  images: glance.GlanceImage[],
  cinderSnapshots: cinder.Snapshot[],
  projectId?: string,
  /** Best-effort Nova instance id→name directory (from `listServers`). A miss
   *  (deleted instance / Nova unreachable) leaves `sourceInstanceName` null and
   *  the cell degrades to the muted raw-uuid fallback. */
  serverNames?: Map<string, string>,
  /** Every project volume's `volume_id → attachments` (from Cinder's own
   *  `attachments`, all of them — a multiattach volume has several) — the
   *  boot-from-volume half of the source-instance join
   *  (`serverIdForSnapshot`, `_lib/snapshot-join.ts`), which only resolves a
   *  server whose CURRENT attachment predates the backing snapshot (never
   *  attributes to wherever the volume ended up since) and declines to guess
   *  when more than one qualifies. Absent/unresolved → a BFV row's
   *  `sourceInstanceId` stays null, the same honest blank an image-backed row
   *  shows when its `instance_uuid` is missing. */
  volumeServerIds?: ReadonlyMap<string, readonly VolumeServerRef[]>,
): InstanceSnapshotRow[] {
  const index = new Map(cinderSnapshots.map((s) => [s.id, s]));
  const scoped =
    projectId != null
      ? images.filter((img) => img.owner === projectId)
      : images;
  return scoped.map((img) => {
    const backing: BackingSnapshot[] = parseBackingBdm(
      img.block_device_mapping,
    ).map((entry) => {
      const id = entry.snapshot_id;
      const s = index.get(id);
      // `boot_index` and `delete_on_termination` come from the bdm ENTRY, not
      // from Cinder — they survive even when the snapshot itself is missing.
      const fromBdm = {
        bootIndex: entry.boot_index,
        deleteOnTermination: entry.delete_on_termination,
      };
      if (!s) return { id, missing: true, ...fromBdm };
      return {
        id,
        status: s.status,
        size: s.size,
        volume_id: s.volume_id,
        name: s.name,
        created_at: s.created_at,
        ...fromBdm,
      };
    });
    // Image-backed via `instance_uuid`, boot-from-volume via image → backing
    // Cinder snapshot → source volume → attached server (`volumeServerIds`).
    // Nova never writes `instance_uuid` on the BFV path, so `img.instance_uuid`
    // alone would leave every BFV row's Source Instance blank.
    const sourceInstanceId = serverIdForSnapshot({
      image: img,
      cinderSnapshots,
      volumeServerIds: volumeServerIds ?? EMPTY_VOLUME_SERVER_IDS,
    });
    return {
      id: img.id,
      name: img.name?.trim() || img.id,
      imageStatus: img.status,
      imageSize: img.size ?? null,
      protected: img.protected ?? false,
      owner: img.owner,
      created_at: img.created_at,
      updated_at: img.updated_at,
      visibility: img.visibility,
      minDisk: img.min_disk,
      minRam: img.min_ram,
      diskFormat: img.disk_format,
      containerFormat: img.container_format,
      baseImageRef: img.base_image_ref?.trim() || undefined,
      createdByUser: img.owner_user_name?.trim() || undefined,
      osDistro: img.os_distro?.trim() || undefined,
      osVersion: img.os_version?.trim() || undefined,
      rootDeviceName: img.root_device_name?.trim() || undefined,
      tags: img.tags,
      sourceInstanceId,
      sourceInstanceName: sourceInstanceId
        ? (serverNames?.get(sourceInstanceId) ?? null)
        : null,
      description: img.description?.trim() || undefined,
      // Kept as a backstop only (upstream source; not observed). Nova uploads snapshot data with
      // a direct `PUT /v2/images/{id}/file` and `initialize_instance_snapshot_metadata` strips
      // the whole `os_glance` namespace from inherited properties, so a Nova instance snapshot
      // never carries `os_glance_failed_import`; a `killed` compound therefore falls through to
      // the View's own sentence.
      // The real fault lives in Cinder user messages (backing) or Nova
      // instance-actions (image-backed) — neither is read on this surface.
      failReason:
        img.os_glance_failed_import?.trim() || img.message?.trim() || undefined,
      backing,
      compoundStatus: deriveCompoundStatus({
        imageStatus: img.status,
        backing,
      }),
    };
  });
}

/* --------------------------------- cells ---------------------------------- */

function CompoundStatusCell({ row }: { row: InstanceSnapshotRow }) {
  const meta = compoundStatusMeta(row);
  return <StatusIndicator kind={meta.kind} label={meta.label} />;
}

function BackingCell({ row }: { row: InstanceSnapshotRow }) {
  // Label + missing test come from the shared instance-snapshot module — the
  // Instance-detail Snapshots section renders the same column from the same
  // two helpers, so the wording can't drift between the two screens.
  const anyMissing = backingHasMissing(row.backing);
  const label = backingLabel(row.backing);
  if (row.backing.length === 0) {
    return (
      <span className="whitespace-nowrap text-[length:var(--fs-sm)] text-[var(--text-body)]">
        {label}
      </span>
    );
  }
  if (!anyMissing) {
    return (
      <span className="whitespace-nowrap text-[length:var(--fs-sm)] text-[var(--text-body)]">
        {label}
      </span>
    );
  }
  return (
    <span
      title="The referenced volume snapshot no longer exists"
      className="inline-flex items-center gap-[var(--space-1)] whitespace-nowrap text-[length:var(--fs-sm)] text-[var(--color-warning-fg)]"
    >
      <IGlyph d={IMG_PATH.alert} size={14} sw={1.8} />
      {label} · missing
    </span>
  );
}

function CompoundSizeCell({ row }: { row: InstanceSnapshotRow }) {
  if (row.backing.length > 0) {
    return (
      <span className="whitespace-nowrap font-mono text-[length:var(--fs-sm)] tabular-nums text-[var(--text-body)]">
        {backingSizeGiB(row.backing)}
        <span className="text-[var(--text-muted)]"> GiB</span>
      </span>
    );
  }
  const size = formatSize(row.imageSize, "B");
  return (
    <span
      className={
        "whitespace-nowrap font-mono text-[length:var(--fs-sm)] tabular-nums " +
        (row.imageSize ? "text-[var(--text-body)]" : "text-[var(--text-muted)]")
      }
    >
      {size ?? "—"}
    </span>
  );
}

/* --------------------------------- columns -------------------------------- */

/**
 * Row identity — a link-like button, because the row opens the View dialog
 * rather than a route. `cf-resource-link-host` on the button and
 * `cf-resource-link` on the name make the WHOLE control one hover target while
 * only the name is underlined, so the trailing "protected" glyph never picks up
 * a line of its own. The name's full text reveals through the shared clip
 * tooltip, and only when the column is actually too narrow for it.
 */
function SnapshotNameCell({ row }: { row: InstanceSnapshotRow }) {
  const [ref, clipped] = useClipped<HTMLSpanElement>(row.name);
  return (
    <button
      type="button"
      className="cf-resource-link-host group inline-flex min-w-0 cursor-pointer items-center gap-[var(--space-2)] rounded-[var(--radius-sm)] border-0 bg-transparent p-0 text-left"
    >
      <ClipTooltip text={row.name} clipped={clipped}>
        <span
          ref={ref}
          className="cf-resource-link overflow-hidden text-ellipsis whitespace-nowrap font-[family-name:var(--font-heading)] text-[length:var(--fs-sm)] font-medium"
        >
          {row.name}
        </span>
      </ClipTooltip>
      {row.protected ? (
        <ReasonTooltip reason="Protected: can’t be deleted until unprotected">
          <span className="inline-flex shrink-0 text-[var(--text-muted)]">
            <IGlyph d={IMG_PATH.fileLock} size={13} sw={1.8} />
          </span>
        </ReasonTooltip>
      ) : null}
    </button>
  );
}

const columns: ListColumn[] = [
  {
    key: "name",
    header: "Name",
    colClass: "locked",
    sortable: true,
    sortAccessor: (r) => r.name,
    // The row opens the View dialog (`instance-snapshot-list-controller`'s
    // `onRowClick`) — a real interactive element, not link-coloured text with
    // no control behind it. No onClick here: the config's static `columns` have
    // no access to the controller's `openView` closure, so the button
    // deliberately does NOT stop propagation — its native click/Enter/Space
    // activation bubbles to the row's own onClick, which already calls
    // `openView(row)` (same mechanism the kebab menu's "View details" item
    // uses). Same pattern as the keypair, flavor and server-group name cells
    // (the row opens a dialog).
    cell: (r) => <SnapshotNameCell row={r} />,
  },
  {
    key: "status",
    header: "Status",
    colClass: "locked",
    sortable: true,
    sortAccessor: (r) => compoundStatusLabel(r.compoundStatus),
    cell: (r) => <CompoundStatusCell row={r} />,
  },
  {
    key: "backing",
    header: "Backing",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => r.backing.length,
    cell: (r) => <BackingCell row={r} />,
  },
  {
    key: "size",
    header: "Size",
    colClass: "default",
    align: "right",
    sortable: true,
    sortAccessor: (r) =>
      r.backing.length > 0 ? backingSizeGiB(r.backing) : (r.imageSize ?? -1),
    cell: (r) => <CompoundSizeCell row={r} />,
  },
  {
    key: "sourceInstance",
    header: "Source Instance",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => r.sourceInstanceName ?? r.sourceInstanceId ?? "",
    cell: (r) => <SourceInstanceCell row={r} />,
  },
  {
    key: "created",
    header: "Created",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => r.created_at,
    cell: (r) => <MonoCell value={formatDateTime(r.created_at)} muted />,
  },
  {
    key: "id",
    header: "Image ID",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.id,
    cell: (r) => (
      <CopyCell value={r.id} display={shortId(r.id)} label="image ID" muted />
    ),
  },
];

const filterFields: FilterFieldConfig<InstanceSnapshotRow>[] = [
  { key: "name", label: "Name", freeText: true, getValue: (r) => r.name },
  {
    key: "status",
    label: "Status",
    options: COMPOUND_STATUS_OPTIONS,
    getValue: (r) => r.compoundStatus,
  },
  {
    key: "backing",
    label: "Backing",
    options: [
      { value: "image", label: "Image" },
      { value: "volume-snapshot", label: "Volume snapshot" },
    ],
    getValue: (r) => (r.backing.length > 0 ? "volume-snapshot" : "image"),
  },
  {
    key: "sourceInstance",
    label: "Source Instance",
    freeText: true,
    getValue: (r) =>
      `${r.sourceInstanceName ?? ""} ${r.sourceInstanceId ?? ""}`.trim(),
  },
];

/* ------------------------------ placeholder data -------------------------- */

const NOW = new Date();
function daysAgo(n: number): string {
  return new Date(NOW.getTime() - n * 86_400_000).toISOString();
}

const placeholderRows: InstanceSnapshotRow[] = [
  {
    id: "9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f",
    name: "web-prod-01-pre-upgrade",
    imageStatus: "active",
    imageSize: 1024,
    protected: false,
    created_at: daysAgo(4),
    sourceInstanceId: "9d80f3c8-2f7f-4e0f-8b21-7f9c1e6a3b02",
    sourceInstanceName: "web-prod-01",
    description: "Checkpoint before the 4.2 rollout.",
    backing: [
      {
        id: "snap-9d24-e11a",
        name: "snapshot for web-prod-01-pre-upgrade",
        size: 20,
        status: "available",
        volume_id: "vol-boot-web-prod-01",
      },
    ],
    compoundStatus: "available",
  },
  {
    id: "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
    name: "api-prod-02-golden",
    imageStatus: "active",
    imageSize: 2578243584,
    protected: true,
    created_at: daysAgo(11),
    sourceInstanceId: "3e5f7a91-4c6d-4b8e-9f0a-1b2c3d4e5f6a",
    sourceInstanceName: "api-prod-02",
    description: "Golden image for the API tier.",
    backing: [],
    compoundStatus: "available",
  },
  {
    id: "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e",
    name: "legacy-app-2025q4",
    imageStatus: "active",
    imageSize: 0,
    protected: false,
    created_at: daysAgo(280),
    sourceInstanceId: null,
    sourceInstanceName: null,
    backing: [{ id: "snap-7b19-2288", missing: true }],
    compoundStatus: "backing-missing",
  },
];

/* -------------------------- numeric sort / storage ------------------------- */

const INSTANCE_SNAPSHOTS_NUMERIC_SORT_KEYS = ["size", "backing"];
const INSTANCE_SNAPSHOTS_COLVIS_KEY = "cf-instance-snapshots-colvis";
const INSTANCE_SNAPSHOTS_COLVIS_TITLE_ID = "cf-instance-snapshots-colvis-title";
const INSTANCE_SNAPSHOTS_COLUMN_STORAGE_KEY = "cf-instance-snapshots-cols";

/* ------------------------------ bespoke states ------------------------------ */

function renderInstanceSnapshotsEmpty(): React.ReactNode {
  return (
    <ListEmpty
      icon={<InstanceSnapshotIcon size={34} strokeWidth={1.6} />}
      title="No instance snapshots yet"
      message="A snapshot captures an instance at a point in time. Use Create snapshot on an instance to keep a restore point you can launch new instances from."
    />
  );
}


/* ------------------------------- config builder ----------------------------- */

export function buildInstanceSnapshotsConfig(): InstanceSnapshotsConfig {
  return {
    type: "instance-snapshots",
    apiResource: "instance-snapshots",
    apiPath: "/v2/images",
    title: "Instance Snapshots",
    subtitle:
      "Point-in-time snapshots of your instances — restore points you can launch new instances from",
    icon: InstanceSnapshotIcon,
    // No page-level Create CTA — creation belongs to the instance (Create
    // snapshot action); the empty state says so.
    createLabel: "",
    filterPlaceholder: "Filter by name, status, backing, instance…",
    filterFields,
    columns,
    placeholderRows,
    numericSortKeys: INSTANCE_SNAPSHOTS_NUMERIC_SORT_KEYS,
    storageKey: INSTANCE_SNAPSHOTS_COLVIS_KEY,
    colvisTitleId: INSTANCE_SNAPSHOTS_COLVIS_TITLE_ID,
    columnStorageKey: INSTANCE_SNAPSHOTS_COLUMN_STORAGE_KEY,
    density: "compact",
    refreshMessage: "Showing the latest instance snapshots.",
    useController: useInstanceSnapshotsListController,
    emptyTitle: "No instance snapshots yet",
    emptyMessage:
      "A snapshot captures an instance at a point in time. Use Create snapshot on an instance to keep a restore point you can launch new instances from.",
    emptyFilteredText: "No instance snapshots match your filters",
    renderEmpty: renderInstanceSnapshotsEmpty,
    errorLabel: "instance snapshots",
    errorServiceLabel: "image",
    renderLoading: () => <ListLoading {...INSTANCE_SNAPSHOTS_LOADING} />,
  };
}

/** Static reference — used by `RESOURCE_CONFIGS` registration and anywhere a
 *  non-live static instance is needed (tests, typing). */
export const instanceSnapshotsConfig: InstanceSnapshotsConfig =
  buildInstanceSnapshotsConfig();
