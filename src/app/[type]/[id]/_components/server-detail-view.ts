// View-model for the instance (server) detail screen. The presentational
// component renders purely from this shape, so data sources can change without
// touching the UI. The 8-bucket status model is the screen's status vocabulary;
// it is shared with the /servers list cell.

export type ServerStatusKey =
  | "running" // ACTIVE
  | "off" // SHUTOFF / STOPPED
  | "paused" // PAUSED
  | "suspended" // SUSPENDED
  | "shelved" // SHELVED / SHELVED_OFFLOADED
  | "transitioning" // BUILD / REBUILD / RESIZE / MIGRATING / REBOOT / HARD_REBOOT / …
  | "action-required" // VERIFY_RESIZE / RESCUE — stable, awaiting an operator decision
  | "error"; // ERROR / UNKNOWN

/** Visual treatment kind per bucket (drives the status badge rendering). */
export type StatusKind =
  | "success"
  | "neutral"
  | "warning"
  | "progress"
  | "error";

export interface StatusSpec {
  label: string;
  kind: StatusKind;
  /** Short operator note rendered beside the "Confirm resize" warning dot. */
  note?: string;
}

// The `transitioning` label is contextual in production (Resizing…,
// Rebuilding…, …); the default here is the resize case.
export const STATUS_MODEL: Record<ServerStatusKey, StatusSpec> = {
  running: { label: "Running", kind: "success" },
  off: { label: "Off", kind: "neutral" },
  paused: { label: "Paused", kind: "warning" },
  suspended: { label: "Suspended", kind: "warning" },
  shelved: { label: "Shelved", kind: "neutral" },
  transitioning: { label: "Working", kind: "progress" },
  "action-required": {
    // Warning DOT + label + note — never an amber pill / icon-in-chip.
    // Label = "Confirm resize": one label for the awaiting-decision resize
    // state, on the list and the detail page.
    label: "Confirm resize",
    kind: "warning",
    note: "Verify or revert the resize",
  },
  error: { label: "Error", kind: "error" },
};

/**
 * The RESCUE half of the `action-required` bucket. STATUS_MODEL carries the
 * VERIFY_RESIZE case; a rescued instance is not being resized, so it must never
 * borrow that label or that note. Label "Rescue" matches the /servers list cell
 * (`statusLabelFor`).
 */
export const RESCUE_STATUS: StatusSpec = {
  label: "Rescue",
  kind: "warning",
  note: "Unrescue to exit",
};

import type { PageState } from "@/lib/async-state";
export type { PageState };
import type { BackingSnapshot, CompoundStatusKey } from "@/lib/openstack/instance-snapshot";
import type { InstanceSnapshotRow } from "@/app/[type]/_components/instance-snapshot-config";

/**
 * Action availability mode. `live` enables the actions, subject to each
 * action's own gating; `blocked` disables every action.
 */
export type ActionsMode = "blocked" | "live";

export interface IpEntry {
  ip: string;
}

export interface OverviewData {
  // Image is the only overview value with a detail route (/images/[id]); the
  // rest (flavor, fixed IPs, floating IP, key pair) have no detail page, so
  // they carry NO href and render as plain text — never an inert link.
  image: { name: string; href?: string };
  // `id`/`disk` carry the CURRENT flavor's identity + root-disk size (GiB) for
  // the Resize picker's exclude-self + undersized-disk guard.
  // `disk === 0` = boot-from-volume (root on a volume). Absent (null) at low
  // microversions that omit the embedded flavor id.
  flavor: { name: string; specs: string; id?: string | null; disk?: number | null };
  availabilityZone: string;
  fixedIps: IpEntry[];
  floatingIp: { ip: string } | null;
  /**
   * The read lifecycle behind `floatingIp` (`resolveOverviewFloatingIp`,
   * `use-server-detail.ts` — mirrors `ProfileEnrichState`'s vocabulary for
   * the identical shape). `floatingIp: null` means THREE different things
   * depending on this, and collapsing them would misreport the read:
   *   - `"loading"` — the Neutron read hasn't settled; render a skeleton,
   *     not a claim of any kind (present, absent, or unknown).
   *   - `"error"` — it settled and failed; render a persistently VISIBLE
   *     "couldn't confirm" marker, never a hover-only one (a keyboard/
   *     screen-reader operator gets nothing from a native `title`).
   *   - `"ready"` (or undefined) — trust `floatingIp` as-is: a real address,
   *     or a genuine, honest absence.
   * Optional so fixtures unrelated to the floating-IP behavior can omit it
   * (treated as `"ready"`); every real read sets it explicitly.
   */
  floatingIpReadState?: "loading" | "error" | "ready";
  keyPair: { name: string } | null;
  /** Raw ISO timestamp — formatted by `ValueCell`'s `ValueDateTime`, same as
   *  every other detail screen. */
  created: string;
  /** Raw ISO timestamp — formatted by `ValueCell`'s `ValueDateTime`. */
  updated: string;
  tags: string[];
  description: string;
  metadata: ServerMetaPair[];
}

/** One instance metadata key/value pair — a row of the Metadata section's
 *  per-row table (`MetadataSection`). */
export interface ServerMetaPair {
  key: string;
  value: string;
}

export interface SecurityRule {
  direction: "Ingress" | "Egress";
  protocol: string;
  portRange: string;
  /** The resolved peer-group NAME (bare, never carrying a "(self)" suffix — see
   *  `remoteSelf`), a CIDR, or "Any". */
  remote: string;
  /** True when `remote` names a security group (never set for a CIDR or "Any"). */
  remoteIsGroup?: boolean;
  /** The raw Neutron `remote_group_id` when `remoteIsGroup` — the cross-link
   *  target (`/security-groups/{remoteGroupId}`). */
  remoteGroupId?: string;
  /** True when the peer group is this rule's own security group (intra-group). */
  remoteSelf?: boolean;
}

export interface SecurityGroup {
  /** Neutron id — the cross-link target. Absent when the project list can't
   *  resolve the attached name (e.g. a group shared from another project). */
  id?: string;
  name: string;
  rules: SecurityRule[];
}

/**
 * One fixed IP on a port, paired with its subnet. A port may carry several
 * (dual-stack / multi-subnet), so the Networks table renders the Fixed IP and
 * Subnet columns as row-aligned stacked lists. `subnet`/`cidr` are resolved at
 * read time from a Neutron subnets fetch.
 */
export interface NetworkFixedIp {
  ip: string;
  subnet: string;
  cidr: string;
}

export interface ServerNicRow {
  port: string;
  portHref?: string;
  /** Raw Neutron port id — the detach-interface target (not rendered). */
  portId?: string;
  /** Per-fixed-IP rows: [ip, subnet name, CIDR]. Drives the Fixed IP + Subnet columns. */
  fixed: NetworkFixedIp[];
  floatingIp: string;
  /**
   * Raw Neutron floating-IP id bound to this port — the disassociate target,
   * resolved at read time from the grouped floating-IP list (not rendered).
   * The first FIP id when a port carries more than one.
   */
  floatingIpId?: string;
  network: string;
  networkHref?: string;
  mac: string;
}

export interface ServerVolumeRow {
  name: string;
  nameHref?: string;
  /** Raw Cinder volume id — the detach target (not rendered). */
  volumeId?: string;
  /** The Glance image this volume was created FROM, when Cinder recorded one
   *  (`volume_image_metadata`). On the BOOT volume this is the only surviving
   *  trace of what a volume-backed instance was built from — Nova's own image
   *  ref is empty for those. Not rendered as a column. */
  sourceImage?: { id?: string; name?: string };
  size: string;
  /** Cinder's numeric size in GiB — the Resize (extend) dialog's floor, which
   *  a display string like "80 GB" cannot supply. Absent when the volume read
   *  failed, which is what withdraws the Resize affordance. */
  sizeGb?: number;
  /** Raw Cinder status — the Resize gate (extend needs available | in-use). */
  status?: string;
  device: string;
  role: string;
  volumeType: string;
  onDelete: "Delete" | "Keep";
  /**
   * Raw Nova `delete_on_termination` for this attachment — the tri-state
   * source behind `onDelete`'s Keep/Delete display collapse. `onDelete` is
   * the display value shown in the Volumes table and MUST keep defaulting an
   * absent flag to "Keep" (other consumers read it);
   * `deleteOnTermination` is the separate, un-collapsed signal for callers —
   * the Delete confirm — that must tell "reported Keep"
   * apart from "Nova never reported the flag" (absent below microversion
   * 2.79, or the volumes read hasn't resolved) rather than asserting either
   * disposition for the latter. Not rendered directly.
   */
  deleteOnTermination?: boolean;
  /**
   * When the CURRENT attachment to THIS server began (Cinder's own
   * per-attachment `attached_at`, MV >= 3.51 / most clouds — Nova's
   * `os-volume_attachments` doesn't carry it, so this comes from the
   * matching entry in the volume's own `attachments[]`). Feeds the
   * Snapshots section's boot-from-volume source-instance join
   * (`_lib/snapshot-join.ts`): a volume attached to this server AFTER a
   * given Cinder snapshot's `created_at` cannot be that snapshot's source,
   * however it currently reads. Absent when Cinder didn't report it, or the
   * volume read failed — the join fails closed on either, never fabricating
   * an attribution. Not rendered as a column.
   */
  attachedAt?: string | null;
}

export interface ServerSnapshotRow {
  name: string;
  /**
   * The SAME compound row the Instance Snapshots list builds for this
   * snapshot, carried so the section's name can open that list's View dialog
   * instead of printing inert text. Undefined only when the row could not be
   * rebuilt from the section's own payload (it never is in practice — both
   * come from one read).
   */
  detail?: InstanceSnapshotRow;
  /** The Cinder volume snapshots this image references (empty for a plain
   *  image-backed snapshot) — drives the Backing column and the compound
   *  size/status this row already carries. */
  backing: BackingSnapshot[];
  /** Raw Glance image id — the delete target (not rendered). */
  imageId?: string;
  /** Glance `protected` flag — disables the delete control when true. */
  protected?: boolean;
  created: string;
  /** Compound size — summed backing-snapshot GiB for a BFV snapshot, else the
   *  Glance image bytes (never Glance's 0 B for a BFV row). */
  size: string;
  /** Derived COMPOUND status key (shared with the Instance-Snapshots list) —
   *  not the raw Glance image status. */
  status: CompoundStatusKey;
  /** Raw Glance image status — the verbatim fallback label for the `unknown`
   *  compound bucket (never the synthesized word "Unknown"; shared with the
   *  Instance-Snapshots list via `compoundStatusMeta`). */
  imageStatus?: string;
}

export interface ActionLogRow {
  action: string;
  detail: string;
  /** Display actor — a resolved username when known, else the raw user id. */
  actor: string;
  /**
   * Raw Keystone `user_id` for this entry (when Nova recorded one). Carried
   * separately so the actor column can be enriched to a username best-effort,
   * falling back to this id on any lookup failure. Not rendered directly.
   */
  actorId?: string;
  when: string;
  outcome: "success" | "error" | "pending";
}

export interface FaultData {
  code: number;
  message: string;
  details: string;
}

export interface ServerDetailView {
  id: string;
  /** Nova's plain top-level `tenant_id` field. See `VmRow.ownerProjectId`
   *  for the field-name verification note and fail-open-on-unresolved
   *  behavior. */
  ownerProjectId?: string;
  name: string;
  status: ServerStatusKey;
  /**
   * Which `action-required` case this is — only meaningful when
   * `status === "action-required"`. `VERIFY_RESIZE` ⇒ "resize" (the resize
   * confirm/revert bar applies); `RESCUE` ⇒ "rescue" (the rescue bar with the
   * single Unrescue exit applies). Undefined for every other status.
   */
  actionRequiredKind?: "resize" | "rescue";
  locked: boolean;
  lockedReason?: string;
  /** Present only when status ∈ {error}; drives the conditional Fault panel. */
  fault: FaultData | null;
  overview: OverviewData;
  security: SecurityGroup[];
  networks: ServerNicRow[];
  volumes: ServerVolumeRow[];
  snapshots: ServerSnapshotRow[];
  actionLog: ActionLogRow[];
}

/** Empty placeholder view — only built when the primary read isn't ready; the
 *  ready branch always has the real header, so this is never rendered. */
export function emptyView(id: string): ServerDetailView {
  return {
    id,
    name: id,
    status: "transitioning",
    locked: false,
    fault: null,
    // Empty strings, never a literal "—": every absent Overview value renders
    // through the ONE <MissDash /> primitive.
    overview: {
      image: { name: "" },
      flavor: { name: "", specs: "" },
      availabilityZone: "",
      fixedIps: [],
      floatingIp: null,
      keyPair: null,
      created: "",
      updated: "",
      tags: [],
      description: "",
      metadata: [],
    },
    security: [],
    networks: [],
    volumes: [],
    snapshots: [],
    actionLog: [],
  };
}

/**
 * What the Overview's "Image" field should point at.
 *
 * This product provisions every instance `destination_type: "volume"`, and Nova
 * carries NO image ref for a volume-backed server — so the common case is the
 * one where `image.href` is absent and the value would otherwise be the literal
 * text "Boot volume". Resolved in order:
 *
 *  1. Nova kept an image ref → that image's page. (Image-backed instances,
 *     typically ones created outside this console.)
 *  2. The boot volume records the image it was created from
 *     (`volume_image_metadata`) → THAT image's page, named. This is the true
 *     answer to "what image is this instance running", just recorded by Cinder
 *     rather than Nova.
 *  3. Otherwise → the boot volume itself. We can't name an image, so we point
 *     at the disk it booted from instead of at nothing.
 *
 * Volumes arrive on their own section read, so before it settles this returns
 * the primary read's value unchanged and upgrades when the rows land.
 *
 * Pure — no React, no I/O.
 */
export function resolveBootSource(
  image: { name: string; href?: string },
  volumes: ReadonlyArray<ServerVolumeRow>,
): { name: string; href?: string } {
  if (image.href) return image;
  const boot = volumes.find((v) => v.role === "boot");
  if (!boot) return image;
  const sourceId = boot.sourceImage?.id?.trim();
  if (sourceId) {
    return {
      name: boot.sourceImage?.name?.trim() || image.name,
      href: `/images/${sourceId}`,
    };
  }
  if (boot.volumeId) return { name: image.name, href: `/volumes/${boot.volumeId}` };
  return image;
}
