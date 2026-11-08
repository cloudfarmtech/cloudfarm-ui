import { VolumeGlyph, type VolumeGlyphName } from "@/components/icons";
import type { DropdownItemSpec } from "@/components/ui/dropdown";
import type { BackupBaseInfo } from "@/lib/openstack/backup-incremental";

import styles from "../volume-actions.module.css";

/**
 * Pure Volume action gating + grouped flat-menu model, split out of
 * `volume-actions.tsx`. No React state, no dialogs: just the eligibility gate,
 * the disabled-reason text, and the flat Dropdown item builder, plus the
 * glyph/label/icon leaves they depend on (kept together so the dependency graph
 * stays one-way — `volume-actions.tsx` re-exports every public symbol here).
 */

/* --------------------------------- icons ---------------------------------- */
// The action glyph set (paths, the Lucide override map and the `VolumeGlyph`
// renderer) lives in the single icon home, `src/components/icons.tsx`
// (CONTRIBUTING.md, "Icons and tokens"). Re-exported here for the importers of
// this module (and of `volume-actions.tsx`, which re-exports it in turn).
export { VolumeGlyph };

/* --------------------------------- model ---------------------------------- */

export type VolumeActionKey =
  | "edit"
  | "snapshot"
  | "backup"
  | "image"
  | "clone"
  | "revert"
  | "attach"
  | "detach"
  | "extend"
  | "retype"
  | "bootable"
  | "transfer"
  | "cancel-transfer"
  | "delete"
  | "resetstatus"
  | "migrate"
  | "forcedelete";

const LABELS: Record<VolumeActionKey, string> = {
  edit: "Edit",
  snapshot: "Create snapshot",
  backup: "Create backup",
  image: "Create image",
  clone: "Clone volume",
  revert: "Revert to snapshot",
  attach: "Attach to instance",
  detach: "Detach",
  extend: "Extend",
  retype: "Change volume type",
  bootable: "Change bootable",
  transfer: "Create transfer",
  "cancel-transfer": "Cancel transfer",
  delete: "Delete",
  resetstatus: "Reset status",
  migrate: "Migrate",
  forcedelete: "Force delete",
};

const ICON_FOR: Record<VolumeActionKey, VolumeGlyphName> = {
  edit: "edit",
  snapshot: "snapshot",
  backup: "backup",
  image: "image",
  clone: "clone",
  revert: "revert",
  attach: "attach",
  detach: "detach",
  extend: "extend",
  retype: "retype",
  bootable: "bootable",
  transfer: "transfer",
  "cancel-transfer": "cancelTransfer",
  delete: "trash",
  resetstatus: "reset",
  migrate: "migrate",
  forcedelete: "trash",
};

// Cinder status buckets (full set). Spinner statuses drive auto-refresh.
export const PROGRESS_STATUSES: ReadonlySet<string> = new Set([
  "creating", "deleting", "attaching", "detaching", "backing-up",
  "restoring-backup", "downloading", "uploading", "retyping", "extending",
  "awaiting-transfer", "maintenance", "reserved",
]);
export const ERROR_STATUSES: ReadonlySet<string> = new Set([
  "error", "error_deleting", "error_backing-up", "error_restoring", "error_extending",
]);

export function isProgress(s: string): boolean {
  return PROGRESS_STATUSES.has(s);
}
export function isError(s: string): boolean {
  return ERROR_STATUSES.has(s);
}

/**
 * Cinder's revert-to-snapshot (mv 3.40+) always targets the volume's LATEST
 * snapshot (max `created_at`) among `available`-status ones — never a
 * user-chosen snapshot. Shared by the submit-time call (`use-volume-actions`)
 * and the detail-view assembly (`use-volume-detail`) so the preflight size
 * check and the actual revert target can never disagree.
 */
export function latestAvailableSnapshot<T extends { status: string; created_at?: string | null }>(
  snapshots: readonly T[],
): T | undefined {
  return [...snapshots]
    .filter((s) => s.status === "available")
    .sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""))[0];
}

/** Eligibility facts the gate reads off a volume. */
export interface VolumeFacts {
  name: string;
  size: number;
  status: string;
  attached: boolean;
  bootable: boolean;
  hasSnapshots: boolean;
  /**
   * The volume's CURRENT type name. Seeds the Change-volume-type dialog so it
   * opens on the type the volume actually has (not a fixed entry from the type
   * list, which would silently offer a retype nobody asked for) and feeds that
   * dialog's same-type guard. Optional and FAILS OPEN when omitted
   * (the `latestSnapshotSize` idiom): a caller without type data keeps a
   * preselect-free dialog rather than a wrong one.
   */
  volumeType?: string;
  /**
   * Size (GiB) of the volume's LATEST snapshot (max `created_at` among
   * `available`-status snapshots) — the one Cinder's revert-to-snapshot
   * (mv 3.40+) actually targets. Cinder requires `snapshot.size === volume.size`
   * and 400s otherwise (e.g. the volume was extended after the snapshot was
   * taken). Optional and FAILS OPEN when omitted (mirrors the `ownerProjectId`
   * fail-open idiom): callers that don't carry per-snapshot size data (the
   * volumes list / bulk actions) skip the check — only the volume detail
   * screen, which already loads the snapshot rows, wires the strict check. See
   * `latestAvailableSnapshot()` below for the shared selection logic.
   */
  latestSnapshotSize?: number;
  /** Name and formatted timestamp of that same latest `available` snapshot —
   *  the restore point Revert actually targets. Optional: when omitted the
   *  Revert confirm falls back to "its most recent snapshot". */
  latestSnapshotName?: string;
  latestSnapshotCreated?: string;
  /**
   * Incremental-backup base facts — ≥1 `available` backup exists
   * and, if so, the size of the latest one (max `created_at`, any incrementalness).
   * The volume-scoped Create backup dialog (`dialogConfig`'s `backup` case) gates
   * the Incremental choice on `hasBase && volume.size === baseSize`; Cinder
   * rejects (async → a stuck `Error` backup) an incremental against a base taken
   * before the volume grew. Optional and BLOCKS Incremental when omitted (the
   * safe default — a caller with no backup data can't prove a valid base). The
   * detail screen wires it from `view.backupBase`; the list row fetches this
   * volume's backups on open. Not read by `eligible`/`reason` (Create backup's
   * eligibility is status-only) — only by `dialogConfig`.
   */
  backupBase?: BackupBaseInfo;
  desc?: string;
  attachments?: Array<{ server_id: string; serverName: string; device: string }>;
  /** Current key-value metadata pairs (carried on the facts; per-row edits live
   * in the detail Metadata section, not in an action dialog). */
  metadata?: Array<{ key: string; value: string }>;
}

/** Pure state/lock gate. */
export function eligible(key: VolumeActionKey, v: VolumeFacts): boolean {
  const st = v.status;
  // Cancel transfer is the SOLE enabled action while a transfer is pending. It
  // must be checked BEFORE the progress early-return, since `awaiting-transfer`
  // is itself a progress status (which disables every other action here).
  if (key === "cancel-transfer") return st === "awaiting-transfer";
  if (isProgress(st)) return false; // nothing while transitioning
  switch (key) {
    case "edit": return true;
    case "snapshot": return st === "available" || st === "in-use";
    case "backup": return st === "available" || st === "in-use";
    case "image": return st === "available" || st === "in-use";
    case "clone": return st === "available";
    case "revert":
      return (
        st === "available" &&
        v.hasSnapshots &&
        (v.latestSnapshotSize == null || v.latestSnapshotSize === v.size)
      );
    case "attach": return st === "available" && !v.attached;
    // A bootable+attached volume IS the instance's root device
    // (mirrors the proxy already used in use-server-detail.ts's mapVolumeRow:
    // `vol?.bootable === "true" || att.device?.endsWith("/vda")` — at this
    // scope we only have the volume's own record, so `bootable && attached`
    // is the right predicate). Nova rejects detaching it (400 "Cannot detach
    // a root device volume") — the Instance-detail page's Volumes table
    // already guards this correctly; this is the same guard for the two other
    // surfaces (Volume-detail primary button, Volumes-list row menu) that
    // expose the same Detach action for the same volume.
    case "detach": return (st === "in-use" || v.attached) && !(v.bootable && v.attached);
    case "extend": return st === "available" || st === "in-use";
    case "retype": return st === "available" || st === "in-use";
    case "bootable": return st === "available" && !v.attached;
    case "transfer": return st === "available" && !v.attached;
    case "delete": return st === "available" || isError(st);
    case "resetstatus":
    case "migrate":
    case "forcedelete": return true;
    default: return false;
  }
}

/** Short disabled-reason for a greyed menu item. */
export function reason(key: VolumeActionKey, v: VolumeFacts): string {
  // Mirror the eligible() ordering — cancel-transfer's reason is meaningful only
  // against `awaiting-transfer`, checked before the shared in-progress note
  // (awaiting-transfer is itself a progress status).
  if (key === "cancel-transfer") return "no transfer pending";
  if (isProgress(v.status)) return "operation in progress";
  switch (key) {
    case "clone": return v.attached ? "in use, detach the volume first" : "available only";
    case "revert": {
      if (v.status !== "available") return "in use, detach the volume first";
      if (!v.hasSnapshots) return "no snapshots";
      if (v.latestSnapshotSize != null && v.latestSnapshotSize !== v.size) return "size mismatch";
      return "no snapshots";
    }
    case "attach": return v.attached ? "already attached" : "available only";
    case "detach": return v.bootable && v.attached ? "boot volume" : "not attached";
    case "bootable": return v.attached ? "in use, detach the volume first" : "available only";
    case "transfer": return v.attached ? "in use, detach the volume first" : "available only";
    case "delete": return v.status === "in-use" ? "in use, detach the volume first" : "in use";
    default: return v.status;
  }
}

/**
 * Row-menu hint allowlist over {@link reason}. A disabled menu item shows a
 * trailing reason only for a non-obvious, actionable dependency the user must
 * clear first — never an obvious transient / wrong-state note (which is
 * conveyed by the greyed item itself). `reason()` still feeds the bulk-skip
 * "skipped — <reason>" detail text unfiltered.
 */
const MENU_KEEP_REASONS: ReadonlySet<string> = new Set(["in use, detach the volume first", "no snapshots", "size mismatch", "boot volume"]);
export function menuReason(key: VolumeActionKey, v: VolumeFacts): string | undefined {
  const r = reason(key, v);
  return MENU_KEEP_REASONS.has(r) ? r : undefined;
}

/* ----------------------------- grouped flat menu --------------------------- */

interface MenuGroup {
  header?: string;
  keys: VolumeActionKey[];
}

const GROUPS: MenuGroup[] = [
  { keys: ["edit"] },
  { header: "Data Protection", keys: ["snapshot", "backup", "image", "clone", "revert"] },
  { header: "Instance", keys: ["attach", "detach"] },
  { header: "Capacity & Type", keys: ["extend", "retype", "bootable"] },
  { header: "Transfer", keys: ["transfer"] },
];
const ADMIN_GROUP: MenuGroup = { header: "Admin", keys: ["resetstatus", "migrate", "forcedelete"] };

export interface BuildMenuOptions {
  v: VolumeFacts;
  admin?: boolean;
  blocked?: boolean;
  open: (key: VolumeActionKey) => void;
  /** Keys to omit (the detail action bar excludes the buttons it already shows). */
  exclude?: Partial<Record<VolumeActionKey, boolean>>;
}

/** Build the flat Dropdown items: section headers + dividers, then Delete. */
export function buildVolumeMenu(o: BuildMenuOptions): DropdownItemSpec[] {
  const exclude = o.exclude ?? {};
  const headerItem = (t: string): DropdownItemSpec => ({
    disabled: true,
    label: <span className={styles.menuHeader}>{t}</span>,
  });
  const actItem = (key: VolumeActionKey): DropdownItemSpec => {
    const elig = eligible(key, o.v);
    const danger = key === "delete" || key === "forcedelete";
    const dis = !!o.blocked || !elig;
    return {
      label: LABELS[key],
      icon: <VolumeGlyph icon={ICON_FOR[key]} size={16} />,
      disabled: dis,
      hint: !elig ? menuReason(key, o.v) : undefined,
      danger,
      onClick: dis ? undefined : () => o.open(key),
    };
  };
  const items: DropdownItemSpec[] = [];
  const groups = o.admin ? [...GROUPS, ADMIN_GROUP] : GROUPS;
  let first = true;
  for (const g of groups) {
    const keys = g.keys.filter((k) => !exclude[k]);
    if (!keys.length) continue;
    if (!first) items.push({ divider: true });
    if (g.header) items.push(headerItem(g.header));
    for (const k of keys) items.push(actItem(k));
    first = false;
  }
  if (!exclude.delete) {
    items.push({ divider: true }, actItem("delete"));
  }
  return items;
}
