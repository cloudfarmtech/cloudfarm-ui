/**
 * snapshot-join.ts — joins a Glance instance-snapshot image back to the
 * server it was taken FROM.
 *
 * Nova has two snapshot paths, and only one of them writes the fact this
 * page needs. The image-backed path (`nova/compute/api.py: snapshot()` →
 * Glance `create_image()`) stamps `instance_uuid` on the resulting image.
 * The boot-from-volume path — `snapshot_volume_backed()` — bypasses
 * `create_image()` entirely and does not write `instance_uuid` (upstream
 * source; not observed). A cloud whose instances are all boot-from-volume
 * would therefore show an empty Snapshots section and a Source Instance
 * column that is always `—` if the join relied on `instance_uuid` alone
 * (the Source Instance column doc comment in `instance-snapshot-config.tsx`
 * records the same fact for the boot-from-volume path in isolation).
 *
 * The second hop the boot-from-volume path DOES leave behind: the image's
 * `block_device_mapping` names the backing Cinder volume SNAPSHOT(s)
 * (`parseBackingSnapshotIds`, `@/lib/openstack/instance-snapshot` — the
 * same parse the compound delete already walks). Each backing snapshot
 * records its SOURCE VOLUME (`volume_id`). A server currently holding that
 * volume completes the chain:
 *
 *   image → backing Cinder snapshot → source volume → attached server
 *
 * Both functions here are the union of the two paths — image-backed via
 * `instance_uuid`, boot-from-volume via that chain — never a replacement
 * for either.
 *
 * The chain's weak link: "a server currently holding that volume" is NOT
 * "the server that held it when the snapshot was taken". Booting a new
 * instance from an existing volume is a first-class workflow — a volume can
 * be detached from the server the snapshot was actually taken from and later
 * attached to a completely different one. Resolving through whichever server
 * holds the volume TODAY would silently reassign a snapshot's attribution the
 * moment that happens. The gate: the CURRENT attachment must PREDATE the
 * Cinder snapshot's `created_at` (`attachmentPredatesSnapshot`) — proof the
 * volume was already attached to that server when the snapshot was taken,
 * not merely that it ended up there since. `attached_at` is Cinder's own
 * per-attachment timestamp (MV >= 3.51); absent, or not strictly before the
 * snapshot, it fails the gate and resolves to `null`.
 *
 * That gate also blanks some CORRECT links — same server, volume detached
 * and reattached again after the snapshot — because nothing here
 * distinguishes "reattached to the original server" from "reattached to a
 * different one" without the attachment's full history, which this app does
 * not read. That is deliberate: a wrong Source Instance is worse than none.
 *
 * Honest limitation: if the source volume was deleted, or its current
 * attachment doesn't predate the snapshot, the chain misses and the field
 * stays empty — the same honest blank the list shows for an orphaned
 * image-backed snapshot. Never fabricate a link.
 */

import type * as cinder from "@/lib/openstack/cinder";
import type * as glance from "@/lib/openstack/glance";
import { parseBackingSnapshotIds } from "@/lib/openstack/instance-snapshot";

/** Only the fields either join hop reads — narrow so a caller (or a test)
 *  can pass a minimal literal instead of a full `GlanceImage`. */
type JoinableImage = Pick<
  glance.GlanceImage,
  "instance_uuid" | "block_device_mapping"
>;

/** Only the fields the join reads off a Cinder snapshot. `created_at` is the
 *  time-gate's right-hand side (see module doc). */
type JoinableSnapshot = Pick<cinder.Snapshot, "id" | "volume_id" | "created_at">;

/**
 * ONE attachment of a volume, as far as the join needs to know: the server it
 * binds to and when it began. A volume has a LIST of these — Cinder's
 * `attachments[]` — and a multiattach volume genuinely holds several at once,
 * so the caller's index maps a volume id to all of them rather than to
 * whichever one happens to be first (see `serverIdForSnapshot`).
 */
export interface VolumeServerRef {
  serverId: string;
  /** Cinder's per-attachment `attached_at` (MV >= 3.51).
   *  Absent → the time gate fails closed (never fabricates a link). */
  attachedAt?: string | null;
}

/** One of THIS server's volumes — `snapshotsForServer` already knows the
 *  server, so it only needs the volume id + when it was attached. */
export interface ServerVolumeRef {
  id: string;
  attachedAt?: string | null;
}

/**
 * True when `attachedAt` (the volume's CURRENT attachment) predates
 * `snapshotCreatedAt` — proof the volume was already attached when the
 * snapshot was taken, not merely that it ended up there since. Missing or
 * unparseable input fails closed (no match), never fabricates.
 */
function attachmentPredatesSnapshot(
  attachedAt: string | null | undefined,
  snapshotCreatedAt: string,
): boolean {
  if (!attachedAt) return false;
  const attached = Date.parse(attachedAt);
  const created = Date.parse(snapshotCreatedAt);
  if (Number.isNaN(attached) || Number.isNaN(created)) return false;
  return attached < created;
}

/**
 * True when `image`'s backing Cinder snapshot(s) resolve to a volume THIS
 * server currently holds, attached since before that snapshot was taken —
 * the boot-from-volume half of the join. A backing id absent from
 * `cinderById` (the source snapshot was deleted), a volume not currently
 * ours, or an attachment that doesn't predate the snapshot (reattached
 * since — same server or a different one) misses honestly rather than
 * guessing.
 *
 * `cinderById` / `serverVolumesById` are caller-built indexes, not raw
 * arrays — rebuilding them per image would make `snapshotsForServer` O(images
 * × snapshots) instead of O(images + snapshots), and `images` is the
 * project-wide list (`listAllImages`), not one instance's handful.
 */
function backedByOneOf(
  image: JoinableImage,
  cinderById: ReadonlyMap<string, JoinableSnapshot>,
  serverVolumesById: ReadonlyMap<string, ServerVolumeRef>,
): boolean {
  const backingIds = parseBackingSnapshotIds(image.block_device_mapping);
  if (backingIds.length === 0) return false;
  return backingIds.some((id) => {
    const snap = cinderById.get(id);
    if (!snap) return false;
    const vol = serverVolumesById.get(snap.volume_id);
    if (!vol) return false;
    return attachmentPredatesSnapshot(vol.attachedAt, snap.created_at);
  });
}

/**
 * Every image that is a snapshot OF `serverId` — the union of both Nova
 * paths, de-duplicated by construction (one pass over `images`, each tested
 * once). Feeds the instance detail Snapshots section (`useServerSnapshots`),
 * including its polling `refetchInterval` — so the per-call cost is kept to
 * ONE index build (`cinderById` / `serverVolumesById`) shared across every
 * image, not one per image.
 */
export function snapshotsForServer<T extends JoinableImage>(args: {
  images: readonly T[];
  cinderSnapshots: readonly JoinableSnapshot[];
  serverId: string;
  serverVolumes: readonly ServerVolumeRef[];
}): T[] {
  const { images, cinderSnapshots, serverId, serverVolumes } = args;
  const cinderById = new Map(cinderSnapshots.map((s) => [s.id, s]));
  const serverVolumesById = new Map(serverVolumes.map((v) => [v.id, v]));
  return images.filter(
    (img) =>
      img.instance_uuid === serverId ||
      backedByOneOf(img, cinderById, serverVolumesById),
  );
}

/**
 * The server id `image` is a snapshot of, or `null` when neither path
 * resolves one. Feeds the Instance-Snapshots list's Source Instance column
 * (`buildInstanceSnapshotRows`), where the caller supplies EVERY project
 * volume's `volume_id → attachments` (not just one server's), since the list
 * has no single server in scope.
 *
 * The gate is per ATTACHMENT, and the answer is the SET of servers that pass
 * it — never "the first one". A multiattach volume is attached to several
 * servers at once, so reading `attachments[0]` and calling that the source
 * would make the two halves of this join disagree: the list could name one
 * server while the detail page's Snapshots section — which matches the
 * attachment by `server_id` (`use-server-detail.ts`) — attributes the same
 * snapshot to another. Both halves run the same rule; where it leaves more
 * than one qualifying server, this column has no basis for choosing between
 * them and says nothing, per the module doc's "a wrong Source Instance is
 * worse than none". The detail pages of both servers still list the
 * snapshot, which is the honest answer to the different question they ask.
 */
export function serverIdForSnapshot<T extends JoinableImage>(args: {
  image: T;
  cinderSnapshots: readonly JoinableSnapshot[];
  volumeServerIds: ReadonlyMap<string, readonly VolumeServerRef[]>;
}): string | null {
  const { image, cinderSnapshots, volumeServerIds } = args;
  if (image.instance_uuid) return image.instance_uuid;
  const cinderById = new Map(cinderSnapshots.map((s) => [s.id, s]));
  const candidates = new Set<string>();
  for (const id of parseBackingSnapshotIds(image.block_device_mapping)) {
    const snap = cinderById.get(id);
    if (!snap) continue;
    for (const att of volumeServerIds.get(snap.volume_id) ?? []) {
      if (attachmentPredatesSnapshot(att.attachedAt, snap.created_at)) {
        candidates.add(att.serverId);
      }
    }
  }
  return candidates.size === 1 ? [...candidates][0] : null;
}
