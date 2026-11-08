"use client";

import type * as React from "react";

import { ImageIcon } from "@/components/icons";
import type { StatusKind } from "@/components/patterns/status-indicator";
import { ListEmpty, ListLoading } from "./states";
import { IMAGES_LOADING } from "./list-loading-columns";

import {
  ImageNameCell,
  ImageStatusCell,
  VisibilityBadge,
  SizeCell,
  ProtectedCell,
  OsCell,
} from "./image-cells";
import { MonoCell, MutedCell, CopyCell } from "./cells";
import { formatDateTime, shortId } from "@/lib/format";
import type {
  FilterFieldConfig,
  ListColumnOf,
} from "./_lib/list-config";
import type { GenericResourceConfig } from "./_lib/list-adapter";

/** Single source for the Images create route — used by both the empty-state
 * CTA and `createHref` below so the two can never drift apart. */
const IMAGES_CREATE_HREF = "/images/new";

/* --------------------------------- status --------------------------------- */
// Glance v2 image lifecycle taxonomy — mirrors the servers `statusBucket` /
// STATUS_LABEL / STATUS_KIND shape in resource-config.tsx:
//   active                                 → ready          (success)
//   queued · saving · uploading · importing→ transitioning  (progress, TRANSIENT)
//   deactivated                            → disabled       (neutral)
//   killed                                 → error          (red; surface reason)
//   pending_delete                         → deleting       (neutral, TRANSIENT)
//   deleted                                → filtered out of the list
// Per-raw-status labels are preserved (Queued/Saving/Uploading/Importing) — the
// bucket drives color + the transient (auto-refresh) flag.

export type ImageStatusBucket =
  | "ready"
  | "transitioning"
  | "disabled"
  | "error"
  | "deleting";

const IMAGE_STATUS_KIND: Record<ImageStatusBucket, StatusKind> = {
  ready: "success",
  transitioning: "progress",
  disabled: "neutral",
  error: "error",
  deleting: "neutral",
};

const IMAGE_STATUS_TRANSIENT: Record<ImageStatusBucket, boolean> = {
  ready: false,
  transitioning: true,
  disabled: false,
  error: false,
  deleting: true,
};

interface ImageStatusMeta {
  label: string;
  bucket: ImageStatusBucket;
}

// Raw Glance status → { display label, presentation bucket }. `deleted` is not
// listed — those rows are filtered out before render (the live mapping drops
// them).
const IMAGE_STATUS: Record<string, ImageStatusMeta> = {
  active: { label: "Active", bucket: "ready" },
  queued: { label: "Queued", bucket: "transitioning" },
  saving: { label: "Saving", bucket: "transitioning" },
  uploading: { label: "Uploading", bucket: "transitioning" },
  importing: { label: "Importing", bucket: "transitioning" },
  deactivated: { label: "Deactivated", bucket: "disabled" },
  killed: { label: "Failed", bucket: "error" },
  pending_delete: { label: "Pending delete", bucket: "deleting" },
};

export function imageStatusMeta(status: string): ImageStatusMeta {
  return IMAGE_STATUS[status] ?? { label: status, bucket: "disabled" };
}

export function imageStatusLabel(status: string): string {
  return imageStatusMeta(status).label;
}

export function imageStatusKind(status: string): StatusKind {
  return IMAGE_STATUS_KIND[imageStatusMeta(status).bucket];
}

export function isTransientImageStatus(status: string): boolean {
  const m = IMAGE_STATUS[status];
  return m ? IMAGE_STATUS_TRANSIENT[m.bucket] : false;
}

/** Status filter options — every selectable Glance status with its display label. */
export const IMAGE_STATUS_OPTIONS = Object.keys(IMAGE_STATUS).map((value) => ({
  value,
  label: IMAGE_STATUS[value].label,
}));

/* ---------------------------------- size ---------------------------------- */
// Every image size goes through the one `formatSize()` in `src/lib/format.ts` —
// binary math with binary labels — via `ValueSize` on the detail Overview and
// `formatSize(bytes, "B")` on the list surfaces.

/* ------------------------------- visibility ------------------------------- */

export type ImageVisibility = "private" | "shared" | "public" | "community";

export const IMAGE_VISIBILITY_OPTIONS: Array<{ value: ImageVisibility; label: string }> = [
  { value: "private", label: "Private" },
  { value: "shared", label: "Shared" },
  { value: "public", label: "Public" },
  { value: "community", label: "Community" },
];

/* ---------------------------------- types --------------------------------- */

export interface ImageRow {
  id: string;
  name: string;
  /** Raw Glance status string (active, queued, saving, importing, …). */
  status: string;
  visibility: ImageVisibility;
  disk_format: string;
  container_format: string;
  /** Byte size; null while queued / importing (before the data lands). */
  size: number | null;
  protected: boolean;
  os_distro?: string;
  os_version?: string;
  /** Boot requirement, GB. */
  min_disk: number;
  /** Boot requirement, MB. */
  min_ram: number;
  /** Owning project — admin / all-projects only column. */
  owner?: string;
  /** ISO 8601 creation timestamp. */
  created_at: string;
  /** os_glance_failed_import / message — surfaced on the `killed` chip + detail. */
  failReason?: string;
}

export type ListColumn = ListColumnOf<ImageRow>;

// ImagesConfig is the generic adapter surface (`GenericResourceConfig<Row>`,
// see `_lib/list-adapter.ts`), same as VmRow's `ResourceConfig` in
// resource-config.tsx; `buildImagesConfig` below is the sole constructor.
export type ImagesConfig = GenericResourceConfig<ImageRow>;

/* --------------------------------- columns -------------------------------- */
// Default visible: Name · Status · Visibility · Format · Size.
// Optional (column menu, hidden): Protected · OS · Min disk · Min RAM ·
// Container · Created · ID. The Owner column is admin-only and injected by the
// client before Created. Name + Status are locked.

const columns: ListColumn[] = [
  {
    key: "name",
    header: "Name",
    colClass: "locked",
    sortable: true,
    sortAccessor: (r) => r.name,
    cell: (r) => <ImageNameCell row={r} />,
  },
  {
    key: "status",
    header: "Status",
    colClass: "locked",
    sortable: true,
    sortAccessor: (r) => imageStatusLabel(r.status),
    cell: (r) => <ImageStatusCell row={r} />,
  },
  {
    key: "visibility",
    header: "Visibility",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => r.visibility,
    cell: (r) => <VisibilityBadge value={r.visibility} />,
  },
  {
    key: "disk_format",
    header: "Format",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => r.disk_format,
    cell: (r) => <MonoCell value={r.disk_format} />,
  },
  {
    key: "size",
    header: "Size",
    colClass: "default",
    align: "right",
    sortable: true,
    sortAccessor: (r) => (r.size == null ? -1 : r.size),
    cell: (r) => <SizeCell bytes={r.size} />,
  },
  {
    key: "protected",
    header: "Protected",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => (r.protected ? 1 : 0),
    cell: (r) => <ProtectedCell value={r.protected} />,
  },
  {
    key: "os",
    header: "OS",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => (r.os_distro ?? "") + (r.os_version ?? ""),
    cell: (r) => <OsCell distro={r.os_distro} version={r.os_version} />,
  },
  {
    key: "min_disk",
    header: "Min Disk",
    colClass: "optional",
    align: "right",
    sortable: true,
    sortAccessor: (r) => r.min_disk,
    cell: (r) => (r.min_disk ? <MonoCell value={`${r.min_disk} GB`} muted /> : <MutedCell value="—" />),
  },
  {
    key: "min_ram",
    header: "Min RAM",
    colClass: "optional",
    align: "right",
    sortable: true,
    sortAccessor: (r) => r.min_ram,
    cell: (r) => (r.min_ram ? <MonoCell value={`${r.min_ram} MB`} muted /> : <MutedCell value="—" />),
  },
  {
    key: "container_format",
    header: "Container",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.container_format,
    cell: (r) => <MonoCell value={r.container_format} muted />,
  },
  {
    key: "created",
    header: "Created",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.created_at,
    cell: (r) => <MutedCell value={formatDateTime(r.created_at)} />,
  },
  {
    key: "id",
    header: "ID",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.id,
    cell: (r) => <CopyCell value={r.id} display={shortId(r.id)} label="image ID" muted />,
  },
];

// Every filterable field carries its own `getValue` row accessor. REQUIRED even
// for fixed-`options` fields: `fieldAccessor` (`_lib/list-logic.ts`) falls back to
// `""` when `getValue` is missing, so an accessor-less pick-list silently
// matches ZERO rows (the trap pinned in list-logic tests).
const filterFields: FilterFieldConfig<ImageRow>[] = [
  { key: "name", label: "Name", freeText: true, getValue: (r) => r.name },
  { key: "id", label: "ID", freeText: true, getValue: (r) => r.id },
  {
    key: "status",
    label: "Status",
    options: IMAGE_STATUS_OPTIONS,
    getValue: (r) => r.status,
  },
  {
    key: "visibility",
    label: "Visibility",
    options: IMAGE_VISIBILITY_OPTIONS.map((o) => ({ value: o.value, label: o.label })),
    getValue: (r) => r.visibility,
  },
  // Format facet derives its distinct values from the rows at render time.
  { key: "disk_format", label: "Format", getValue: (r) => r.disk_format },
];

/* ------------------------------ placeholder data -------------------------- */
// Placeholder rows (13 images): every status
// (active/importing/saving/deactivated/killed/pending_delete), all four
// visibility values, protected true/false, null sizes (queued/importing),
// and a killed row carrying a failure reason. The wired view replaces them with
// the live direct-Glance GET /v2/images.

const NOW = new Date();
function daysAgo(n: number): string {
  return new Date(NOW.getTime() - n * 86_400_000).toISOString();
}

const placeholderRows: ImageRow[] = [
  { id: "c1f4a8e2-9b30-4a1c-8d2e-0f1a2b3c4d50", name: "ubuntu-22.04-server", status: "active", visibility: "public", disk_format: "qcow2", container_format: "bare", size: 2576980378, protected: true, os_distro: "ubuntu", os_version: "22.04", min_disk: 8, min_ram: 1024, owner: "cloud-images", created_at: daysAgo(48) },
  { id: "7a02d4f5-1c61-4b2d-9e3f-1a2b3c4d5e61", name: "ubuntu-24.04-server", status: "active", visibility: "public", disk_format: "qcow2", container_format: "bare", size: 2899102925, protected: true, os_distro: "ubuntu", os_version: "24.04", min_disk: 10, min_ram: 1024, owner: "cloud-images", created_at: daysAgo(26) },
  { id: "4be19c2a-0a72-4c3e-8f4a-2b3c4d5e6f72", name: "debian-12-genericcloud", status: "active", visibility: "public", disk_format: "qcow2", container_format: "bare", size: 2254857830, protected: false, os_distro: "debian", os_version: "12", min_disk: 8, min_ram: 512, owner: "cloud-images", created_at: daysAgo(62) },
  { id: "d9e37a10-8d59-4d4f-9a5b-3c4d5e6f7a83", name: "windows-server-2022", status: "active", visibility: "private", disk_format: "vhd", container_format: "bare", size: 9985229783, protected: true, os_distro: "windows", os_version: "2022", min_disk: 40, min_ram: 4096, owner: "platform-team", created_at: daysAgo(106) },
  { id: "e2b61c77-3e8a-4e5a-8b6c-4d5e6f7a8b94", name: "rocky-9-cloud", status: "active", visibility: "shared", disk_format: "qcow2", container_format: "bare", size: 2040109465, protected: false, os_distro: "rocky", os_version: "9", min_disk: 10, min_ram: 1024, owner: "platform-team", created_at: daysAgo(39) },
  { id: "f4c08d59-7c20-4f6b-9c7d-5e6f7a8b9ca5", name: "web-golden-image", status: "active", visibility: "shared", disk_format: "qcow2", container_format: "bare", size: 3650722201, protected: false, os_distro: "ubuntu", os_version: "22.04", min_disk: 20, min_ram: 2048, owner: "platform-team", created_at: daysAgo(5) },
  { id: "0b513e8a-9b34-4a7c-8d8e-6f7a8b9c0db6", name: "app-base-snapshot", status: "active", visibility: "private", disk_format: "raw", container_format: "bare", size: 15268510924, protected: false, os_distro: "ubuntu", os_version: "24.04", min_disk: 30, min_ram: 2048, owner: "data-eng", created_at: daysAgo(3) },
  { id: "b3f17c20-1c77-4b8d-9e9f-7a8b9c0d1ec7", name: "centos-stream-9", status: "active", visibility: "community", disk_format: "qcow2", container_format: "bare", size: 1932735283, protected: false, os_distro: "centos", os_version: "9-stream", min_disk: 10, min_ram: 1024, owner: "community", created_at: daysAgo(81) },
  { id: "a134d5c6-7b21-4c9e-8f0a-8b9c0d1e2fd8", name: "fedora-40-importing", status: "importing", visibility: "private", disk_format: "qcow2", container_format: "bare", size: null, protected: false, os_distro: "fedora", os_version: "40", min_disk: 0, min_ram: 0, owner: "data-eng", created_at: daysAgo(0) },
  { id: "23bc4d4e-8f21-4d0a-9a1b-9c0d1e2f3ae9", name: "ci-runner-build", status: "saving", visibility: "private", disk_format: "qcow2", container_format: "bare", size: null, protected: false, os_distro: "ubuntu", os_version: "22.04", min_disk: 0, min_ram: 0, owner: "data-eng", created_at: daysAgo(0) },
  { id: "56ef4071-b254-4e1b-8b2c-0d1e2f3a4bfa", name: "legacy-appliance-v3", status: "deactivated", visibility: "private", disk_format: "qcow2", container_format: "bare", size: 6549825126, protected: false, os_distro: "centos", os_version: "7", min_disk: 20, min_ram: 2048, owner: "platform-team", created_at: daysAgo(147) },
  { id: "67f04182-c365-4f2c-9c3d-1e2f3a4b5c0b", name: "broken-import-test", status: "killed", visibility: "private", disk_format: "qcow2", container_format: "bare", size: null, protected: false, min_disk: 0, min_ram: 0, owner: "data-eng", created_at: daysAgo(2), failReason: "web-download failed: 404 fetching source URI." },
  { id: "7801429d-d476-4a3d-8d4e-2f3a4b5c6d1c", name: "old-ubuntu-20.04", status: "pending_delete", visibility: "private", disk_format: "qcow2", container_format: "bare", size: 2362232012, protected: false, os_distro: "ubuntu", os_version: "20.04", min_disk: 8, min_ram: 1024, owner: "platform-team", created_at: daysAgo(169) },
];

/* ---------------------------- admin Owner column --------------------------- */
// Owner is an admin-only column, injected before Created. Non-admin sessions
// never see it, even in the Columns menu.

function buildImageColumns(admin: boolean): ListColumn[] {
  if (!admin) return columns;
  const ownerCol: ListColumn = {
    key: "owner",
    header: "Project",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.owner ?? "",
    cell: (r) => <MonoCell value={r.owner ?? "—"} muted />,
  };
  const cols = [...columns];
  const createdIdx = cols.findIndex((c) => c.key === "created");
  cols.splice(createdIdx < 0 ? cols.length : createdIdx, 0, ownerCol);
  return cols;
}

/* -------------------------- numeric sort / storage ------------------------- */
// The generic does not auto-detect numeric columns (see `_lib/list-adapter.ts`),
// so they are declared. Every column whose `sortAccessor` returns a number: size
// (null coerced to -1), protected (bool→0/1), min_disk, min_ram.

const IMAGES_NUMERIC_SORT_KEYS = ["size", "protected", "min_disk", "min_ram"];
const IMAGES_COLVIS_KEY = "cf-images-colvis";
const IMAGES_COLVIS_TITLE_ID = "cf-images-colvis-title";
const IMAGES_COLUMN_STORAGE_KEY = "cf-images-cols";

/* ------------------------------ bespoke states ------------------------------ */
// The empty surface is a config-owned render slot — ListEmpty carries the
// resource's own glyph, which the generic error tone has no slot for and does
// not need (its mark is always `alertState`).
//
// The error surface is NOT bespoke: it renders the shared `ListError` through
// `errorLabel`/`errorServiceLabel` below. It must not be wrapped in a
// `TableCard`: the card's opaque surface would sit behind `.listError`'s
// translucent danger tint and add a second border outside its danger one.

function renderImagesEmpty(): React.ReactNode {
  return (
    <ListEmpty
      icon={<ImageIcon size={34} strokeWidth={1.6} />}
      title="No images yet"
      message="Instances can’t be booted without an image. Add a boot image from a URL or upload one, then select it when you launch an instance."
      createHref={IMAGES_CREATE_HREF}
      createLabel="Create Image"
    />
  );
}


/* ------------------------------- config builder ----------------------------- */
// `useController` is intentionally left unset here — `ImageListView` composes
// it in (`useImagesListController(deps, admin)`) so this file never imports the
// controller, avoiding a config↔controller circular import.

export function buildImagesConfig(admin: boolean): ImagesConfig {
  return {
    type: "images",
    apiResource: "images",
    apiPath: "/v2/images",
    title: "Images",
    subtitle:
      "Boot images for launching instances: Linux and Windows OS images, and custom snapshots.",
    icon: ImageIcon,
    createHref: IMAGES_CREATE_HREF,
    createLabel: "Create Image",
    filterPlaceholder: "Filter by name, status, visibility, format…",
    filterFields,
    columns: buildImageColumns(admin),
    placeholderRows,
    numericSortKeys: IMAGES_NUMERIC_SORT_KEYS,
    storageKey: IMAGES_COLVIS_KEY,
    colvisTitleId: IMAGES_COLVIS_TITLE_ID,
    columnStorageKey: IMAGES_COLUMN_STORAGE_KEY,
    density: "compact",
    // The refresh toast says "images".
    refreshMessage: "Showing the latest images.",
    emptyTitle: "No images yet",
    emptyMessage:
      "Instances can’t be booted without an image. Add a boot image from a URL or upload one, then select it when you launch an instance.",
    emptyFilteredText: "No images match your filters",
    renderEmpty: renderImagesEmpty,
    errorLabel: "images",
    errorServiceLabel: "image",
    renderLoading: () => <ListLoading {...IMAGES_LOADING} />,
  };
}

/** Non-admin default — used by `RESOURCE_CONFIGS` registration and anywhere a
 *  static reference is needed (tests, typing). `ImageListView` builds its own
 *  admin-aware instance (+ the live controller) via `buildImagesConfig`. */
export const imagesConfig: ImagesConfig = buildImagesConfig(false);
