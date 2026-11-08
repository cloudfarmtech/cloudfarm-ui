"use client";

import { VolumeDenseIcon } from "@/components/icons";
import { StatusIndicator } from "@/components/patterns/status-indicator";

import { isError, isProgress } from "./volume-actions";
import { AttachedCell, AttributeCell, NameCell, SizeCell } from "./volume-cells";
import { CopyCell } from "./cells";
import { ListLoading } from "./states";
import { VOLUMES_LOADING } from "./list-loading-columns";
// Imported directly from @/lib/format (not re-exported via ./resource-config)
// to avoid a resource-config.tsx <-> volume-config.tsx import cycle:
// resource-config.tsx registers `volumesConfig` in `RESOURCE_CONFIGS`.
import { shortId } from "@/lib/format";
import type {
  FilterFieldConfig,
  ListColumnOf,
} from "./_lib/list-config";
import type { GenericResourceConfig } from "./_lib/list-adapter";
import { useVolumesListController } from "./volumes-list-controller";

/* --------------------------------- status --------------------------------- */

// Cinder status presentation labels (full 8-bucket set; spinner statuses drive
// auto-refresh).
export const VOLUME_STATUS_LABEL: Record<string, string> = {
  available: "Available",
  "in-use": "In use",
  creating: "Creating",
  deleting: "Deleting",
  attaching: "Attaching",
  detaching: "Detaching",
  "backing-up": "Backing up",
  "restoring-backup": "Restoring",
  downloading: "Downloading",
  uploading: "Uploading",
  retyping: "Retyping",
  extending: "Extending",
  "awaiting-transfer": "Awaiting transfer",
  maintenance: "Maintenance",
  reserved: "Reserved",
  error: "Error",
  error_deleting: "Error deleting",
  "error_backing-up": "Error backing up",
  error_restoring: "Error restoring",
  error_extending: "Error extending",
};

// Terminal-good statuses that render as the green "success" chip. Every other
// non-progress/non-error status (e.g. future or operator-specific values) falls
// through to the neutral grey dot so an unknown state is never mis-read as
// healthy. Four buckets: progress / error / terminal-good / unknown→neutral.
const TERMINAL_GOOD_STATUSES: ReadonlySet<string> = new Set(["available", "in-use"]);

export function volumeStatusLabel(status: string): string {
  return VOLUME_STATUS_LABEL[status] ?? status;
}

function VolumeStatusCell({ status }: { status: string }) {
  const kind = isProgress(status)
    ? "progress"
    : isError(status)
    ? "error"
    : TERMINAL_GOOD_STATUSES.has(status)
    ? "success"
    : "neutral";
  return <StatusIndicator kind={kind} label={volumeStatusLabel(status)} size="sm" />;
}

/* ---------------------------------- types --------------------------------- */

export interface VolumeAttachment {
  server_id: string;
  serverName: string;
  device: string;
}

export interface VolumeRow {
  id: string;
  /** Short copyable UID shown in the ID column / detail href. */
  uid: string;
  name: string;
  size: number;
  voltype: string;
  bootable: boolean;
  encrypted: boolean;
  az: string;
  created: string;
  createdAt: string;
  status: string;
  attachments: VolumeAttachment[];
  hasSnapshots?: boolean;
  /** Placeholder-only: a destructive bulk op fails this row with a 409 so the
   *  partial-result surface renders. Never set by the live mapping. */
  flaky?: boolean;
  /** Owning project id, from Cinder's `os-vol-tenant-attr:tenant_id` extended
   *  attribute — see `toVolumeRow` in `use-volumes.ts` for the citation.
   *  Undefined when the extension is unavailable/absent; `Delete`
   *  gating fails open (never locks) on an unresolved owner. */
  ownerProjectId?: string;
}

export type ListColumn = ListColumnOf<VolumeRow>;

// VolumeResourceConfig is the generic adapter surface
// (GenericResourceConfig<VolumeRow>), same as vmsConfig -> ResourceConfig.
export type { GenericResourceConfig } from "./_lib/list-adapter";
export type VolumeResourceConfig = GenericResourceConfig<VolumeRow>;

/* --------------------------------- columns -------------------------------- */

const columns: ListColumn[] = [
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
    sortAccessor: (r) => volumeStatusLabel(r.status),
    cell: (r) => <VolumeStatusCell status={r.status} />,
  },
  {
    key: "size",
    header: "Size",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => r.size,
    cell: (r) => <SizeCell size={r.size} />,
  },
  {
    key: "voltype",
    header: "Volume Type",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => r.voltype,
    cell: (r) => (
      <span className="whitespace-nowrap font-mono text-[length:var(--fs-sm)] text-[var(--text-muted)]">
        {r.voltype}
      </span>
    ),
  },
  {
    key: "attached",
    header: "Attached to",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => r.attachments[0]?.serverName ?? "",
    cell: (r) => <AttachedCell attachments={r.attachments} />,
  },
  {
    key: "bootable",
    header: "Bootable",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => (r.bootable ? "0" : "1"),
    cell: (r) => <AttributeCell on={r.bootable} />,
  },
  {
    key: "az",
    header: "Availability Zone",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.az,
    cell: (r) => (
      <span className="font-mono text-[length:var(--fs-sm)] text-[var(--text-muted)]">{r.az}</span>
    ),
  },
  {
    key: "created",
    header: "Created",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.createdAt,
    cell: (r) => (
      <span className="text-[length:var(--fs-sm)] text-[var(--text-muted)]">{r.created}</span>
    ),
  },
  {
    key: "encrypted",
    header: "Encrypted",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => (r.encrypted ? "0" : "1"),
    cell: (r) => <AttributeCell on={r.encrypted} />,
  },
  {
    key: "uid",
    header: "ID",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.uid,
    cell: (r) => <CopyCell value={r.id} display={shortId(r.id)} label="ID" muted />,
  },
];

// Every field carries its own `getValue` row accessor so `deriveFilterFields` /
// `applyFilterTokens` (`_lib/list-logic.ts`) are fully Row-generic here — no
// VolumeRow-specific cast in the generic. `status` also carries `formatOption`
// so its derived pick-list labels render via `volumeStatusLabel`.
const filterFields: FilterFieldConfig<VolumeRow>[] = [
  { key: "name", label: "Name", freeText: true, getValue: (r) => r.name },
  { key: "uid", label: "ID", freeText: true, getValue: (r) => r.uid },
  { key: "status", label: "Status", getValue: (r) => r.status, formatOption: volumeStatusLabel },
  { key: "voltype", label: "Volume Type", getValue: (r) => r.voltype },
  {
    key: "bootable",
    label: "Bootable",
    getValue: (r) => String(r.bootable),
    options: [{ value: "true", label: "Bootable" }, { value: "false", label: "Not bootable" }],
  },
  { key: "az", label: "Availability Zone", getValue: (r) => r.az },
  {
    key: "encrypted",
    label: "Encrypted",
    getValue: (r) => String(r.encrypted),
    options: [{ value: "true", label: "Encrypted" }, { value: "false", label: "Not encrypted" }],
  },
  {
    key: "attachState",
    label: "Attachment",
    getValue: (r) => (r.attachments.length > 0 ? "attached" : "detached"),
    options: [{ value: "attached", label: "Attached" }, { value: "detached", label: "Detached" }],
  },
];

/* ------------------------------ placeholder data -------------------------- */

// Placeholder rows (12 volumes across the status set, incl. two flaky error rows
// so the bulk partial-result surface renders).
const placeholderRows: VolumeRow[] = [
  { id: "8c21a3f9-1d4b-4c8a-9f2e-0b7a1c3d5e60", uid: "8c21-a3f9", name: "boot-web-prod-01", size: 80, voltype: "SSD · general", bootable: true, encrypted: false, az: "fra1-a", created: "12 Jun 2026", createdAt: "2026-06-12", status: "in-use", attachments: [{ server_id: "a3f9c21e-7b04", serverName: "web-prod-01", device: "/dev/vda" }] },
  { id: "4b7d9f04-2c11-4e88-8c3d-1f6b2a4e7d80", uid: "4b7d-9f04", name: "data-prod-01", size: 100, voltype: "SSD · high-IOPS", bootable: false, encrypted: true, az: "fra1-a", created: "12 Jun 2026", createdAt: "2026-06-12", status: "in-use", attachments: [{ server_id: "a3f9c21e-7b04", serverName: "web-prod-01", device: "/dev/vdb" }] },
  { id: "c1a844be-3f6d-4b2c-9d4e-2a7c3b5f8e90", uid: "c1a8-44be", name: "backup-scratch", size: 250, voltype: "HDD · capacity", bootable: false, encrypted: false, az: "fra1-b", created: "02 Jun 2026", createdAt: "2026-06-02", status: "available", hasSnapshots: true, attachments: [] },
  { id: "d9e37a10-4a7e-4c3d-8e5f-3b8d4c6a9f01", uid: "d9e3-7a10", name: "db-data-02", size: 500, voltype: "NVMe · high-IOPS", bootable: false, encrypted: true, az: "fra1-a", created: "08 Jun 2026", createdAt: "2026-06-08", status: "in-use", attachments: [{ server_id: "0b513e8a-9c21", serverName: "db-primary", device: "/dev/vdb" }] },
  { id: "e2b61c77-5b8f-4d4e-9f6a-4c9e5d7b0a12", uid: "e2b6-1c77", name: "golden-img-2406", size: 120, voltype: "SSD · general", bootable: true, encrypted: false, az: "fra1-a", created: "20 Jun 2026", createdAt: "2026-06-20", status: "available", hasSnapshots: true, attachments: [] },
  { id: "f4c08d59-6c9a-4e5f-8a7b-5d0f6e8c1b23", uid: "f4c0-8d59", name: "restore-tmp", size: 100, voltype: "SSD · general", bootable: false, encrypted: false, az: "fra1-b", created: "24 Jun 2026", createdAt: "2026-06-24", status: "creating", attachments: [] },
  { id: "0b513e8a-7c1d-4a90-9e2f-6d4f3a5b9c47", uid: "0b51-3e8a", name: "logs-archive", size: 1000, voltype: "HDD · capacity", bootable: false, encrypted: false, az: "fra1-c", created: "14 May 2026", createdAt: "2026-05-14", status: "available", attachments: [] },
  { id: "7d226f31-8e2a-4b71-9c3d-7e5a4b6c0d58", uid: "7d22-6f31", name: "shared-scratch", size: 200, voltype: "NVMe · high-IOPS", bootable: false, encrypted: false, az: "fra1-a", created: "08 Jun 2026", createdAt: "2026-06-08", status: "in-use", attachments: [{ server_id: "7d226f31-aa01", serverName: "cache-a", device: "/dev/vdb" }] },
  { id: "9a142c60-9f3b-4c82-8d4e-8f6b5c7d1e69", uid: "9a14-2c60", name: "retype-pending", size: 300, voltype: "SSD · general", bootable: false, encrypted: false, az: "fra1-b", created: "23 Jun 2026", createdAt: "2026-06-23", status: "retyping", attachments: [] },
  { id: "b3f17c20-1a2b-4c3d-8e4f-9a0b1c2d3e40", uid: "b3f1-7c20", name: "legacy-data", size: 40, voltype: "HDD · capacity", bootable: false, encrypted: false, az: "fra1-c", created: "14 Jan 2026", createdAt: "2026-01-14", status: "error", flaky: true, attachments: [] },
  { id: "a7710e44-2b3c-4d5e-9f60-0a1b2c3d4e50", uid: "a771-0e44", name: "old-snapshot-vol", size: 60, voltype: "SSD · general", bootable: false, encrypted: false, az: "fra1-a", created: "03 Apr 2026", createdAt: "2026-04-03", status: "error_deleting", flaky: true, attachments: [] },
  { id: "c0442b8d-3c4d-4e5f-8a6b-1c2d3e4f5a60", uid: "c044-2b8d", name: "media-render-cache", size: 750, voltype: "NVMe · high-IOPS", bootable: false, encrypted: true, az: "fra1-b", created: "21 Jun 2026", createdAt: "2026-06-21", status: "available", attachments: [] },
];

/* ------------------------------- config map ------------------------------- */

export const volumesConfig: VolumeResourceConfig = {
  type: "volumes",
  apiResource: "volumes",
  apiPath: "/extension/volumes",
  title: "Volumes",
  icon: VolumeDenseIcon,
  createHref: "/volumes/new",
  createLabel: "Create Volume",
  filterPlaceholder: "Filter by any field — name, status, type, AZ…",
  emptyTitle: "No volumes yet",
  emptyMessage: "Create a volume to add persistent block storage you can attach to an instance.",
  emptyFilteredText: "No volumes match your filters",
  errorServiceLabel: "block-storage",
  filterFields,
  columns,
  placeholderRows,
  // Size is the one numeric column (`sortAccessor` returns `r.size`, a real
  // number). Bootable/Encrypted's sortAccessors return "0"/"1" STRINGS, so they
  // are string-compared (same resulting order for a single digit) — omitted
  // here, per the numeric-sort warning in `_lib/list-adapter.ts`.
  numericSortKeys: ["size"],
  storageKey: "cf-volumes-colvis",
  colvisTitleId: "cf-vol-colvis-title",
  columnStorageKey: "cf-volumes-cols",
  density: "compact",
  refreshMessage: "Showing the latest volumes.",
  useController: useVolumesListController,
  renderLoading: () => <ListLoading {...VOLUMES_LOADING} />,
};
