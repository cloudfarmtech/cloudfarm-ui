/**
 * images-detail-view.ts — view model for the Glance v2 image detail screen.
 * Mirrors the security-groups / networks detail-view shape: a flat,
 * presentation-ready view the client renders directly. The direct-Glance read
 * (GET /v2/images/{id}) produces this shape.
 *
 * EDITABLE vs READ-ONLY (honored by the client + the Edit dialog):
 *   editable  — name, visibility (public = admin only), minDisk, minRam,
 *               protected, tags, properties (add/replace/remove)
 *   read-only — id, status, diskFormat, containerFormat, size, owner, created,
 *               updated, checksum
 *   diskFormat / containerFormat are IMMUTABLE once image data exists, so they
 *   are read-only everywhere — never offered for edit.
 */

import {
  isTransientImageStatus,
  type ImageVisibility,
} from "@/app/[type]/_components/image-config";
import type { LockReasonKey } from "@/lib/notifications/copy";

import type { PageState, SectionState } from "@/lib/async-state";
export type { PageState };

/** Per-section async state — Properties rides ON the primary image read, but
 *  still owns its own loading / empty / error slot (the shared per-section
 *  state shape every sub-section renders through). */
export type { SectionState };

export interface ImageProperty {
  key: string;
  value: string;
  /** Opt this row into KeyValueSection's inline copy affordance — set true
   *  only for a UUID-shaped value (see `extractImageProperties`), never for a
   *  plain enum like `ubuntu` or `22.04`. */
  copy?: boolean;
}

export interface ImageDetailView {
  id: string;
  name: string;
  /** Raw Glance status string (active, queued, saving, importing, …). */
  status: string;
  visibility: ImageVisibility;
  /** Immutable post-data — read-only everywhere. */
  diskFormat: string;
  /** Immutable post-data — read-only everywhere. */
  containerFormat: string;
  /** Byte size; null while queued / importing (before the data lands). */
  size: number | null;
  /** Boot requirement, GB. Editable. */
  minDisk: number;
  /** Boot requirement, MB. Editable. */
  minRam: number;
  protected: boolean;
  /** Owning project — admin-only detail (id shown for admins). */
  owner: { name: string; id: string };
  /** Already-formatted display timestamps. */
  created: string;
  updated: string;
  /** os_hash_algo:os_hash_value (or legacy checksum). Read-only, copyable. */
  checksum: string;
  tags: string[];
  /** Arbitrary os_ / hw_ string metadata. */
  properties: ImageProperty[];
  /** os_glance_failed_import / message — surfaced when status === 'killed'. */
  failReason?: string;
  /** Original import source URI (web-download). Present only when the record
   *  carries a real source URL; used to pre-seed Create image on killed-state
   *  recovery. Never fabricated — omitted when unknown. */
  sourceUrl?: string;
}

/* --------------------------- Download via CLI ----------------------------- */
// There is no in-browser image download: a multi-GB image would exhaust memory or hang
// a Blob download. Instead the "Download via CLI" dialog shows the operator the exact
// `openstack image save` command to run locally. This builder turns the image name into a
// safe local filename (whitespace and slashes become "-") with the disk format as extension.
function imageSaveFilename(view: ImageDetailView): string {
  const base = (view.name || view.id).replace(/[\s/\\]+/g, "-");
  const ext =
    view.diskFormat && view.diskFormat !== "—" ? `.${view.diskFormat}` : ".img";
  return base.endsWith(ext) ? base : `${base}${ext}`;
}

/** The exact `openstack image save` command shown in the Download-via-CLI dialog. */
export function imageSaveCommand(view: ImageDetailView): string {
  return `openstack image save --file ${imageSaveFilename(view)} ${view.id}`;
}

/* ----------------------------- action gate -------------------------------- */

export type ImageActionKey = "edit" | "download" | "protect" | "delete";

export interface ImageActionGate {
  ok: boolean;
  reason: string;
  /** Set when the action is blocked by resource ownership (not-owner / role) —
   *  the caller renders the short trailing lock label instead of a tooltip. */
  ownershipLocked?: boolean;
  lockReason?: LockReasonKey;
}

/**
 * Pure eligibility gate for the four state-changing image actions. Mirrors the
 * detail screen's rules:
 *   - no loaded object → everything blocked;
 *   - transient status → everything blocked, for as long as Glance reports it
 *     (the product never times a transition client-side);
 *   - ownership still governs edit / protect / delete;
 *   - otherwise the per-status rules (no edit on killed; download only when
 *     active) apply.
 */
export function imageActionGate(
  key: ImageActionKey,
  args: {
    status: string;
    noObject: boolean;
    ownershipEditable: boolean;
    ownershipLockReason?: LockReasonKey;
    /** Byte size, as Glance reports it. `null` means "not known here" — a
     *  queued/importing read, or the neutral `emptyImageView` — and is NEVER
     *  treated as "no data": those cases are already owned by `noObject` and
     *  the transient branch. Only an explicit `0` is emptiness. */
    size?: number | null;
  },
): ImageActionGate {
  const { status, noObject, ownershipEditable, ownershipLockReason, size } = args;
  if (noObject) return { ok: false, reason: "Couldn’t load this image" };

  if (isTransientImageStatus(status)) {
    return { ok: false, reason: "Wait for the image to finish importing" };
  }

  if ((key === "edit" || key === "protect" || key === "delete") && !ownershipEditable) {
    return { ok: false, reason: "", ownershipLocked: true, lockReason: ownershipLockReason };
  }

  switch (key) {
    case "edit":
      return { ok: status !== "killed", reason: "Editing is unavailable while the import is in error" };
    case "download":
      // An ACTIVE image can still hold no data: a boot-from-volume instance
      // snapshot is `active` with `size: 0`, because its disk lives in a Cinder
      // snapshot named by `block_device_mapping`, not in the image store.
      // `openstack image save` then "succeeds" and writes an empty file, so
      // offering the command is worse than withholding it.
      if (status === "active" && size === 0) {
        return { ok: false, reason: "This image record holds no image data to download" };
      }
      return {
        ok: status === "active",
        reason: status === "deactivated" ? "Reactivate the image to download it" : "Download is available only when the image is Active",
      };
    default:
      return { ok: true, reason: "" };
  }
}

