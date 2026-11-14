"use client";

/**
 * use-images.ts — TanStack Query hook backing the Images list screen (`/images`).
 * All server state flows through TanStack Query; the component never calls
 * `fetch` directly (CONTRIBUTING.md, "API and transport").
 *
 * Transport: images are read DIRECT from Glance via the proxy + X-Auth-Token, NOT skyline —
 * skyline-apiserver has no `/extension/images` endpoint:
 *   - glance GET /v2/images (paged with ?limit=&marker=) → every project-visible
 *     image in every lifecycle state. `deleted` rows are filtered out.
 *
 * Auto-refresh: the list component owns the user-selected fixed cadence (its own
 * interval calls `refetch`). This hook adds the always-on TRANSITION POLL — while
 * any image is mid-flight (queued/saving/uploading/importing/pending_delete) it
 * refetches every ~4 s until everything settles, independent of the toolbar
 * segmented control. Mirrors the `use-networks` BUILD transition-poll pattern.
 *
 * Scoping: the query key includes the active project + region (shared `useScope`)
 * so switching project/region re-keys and re-fetches.
 */

import { useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import * as glance from "@/lib/openstack/glance";
import * as cinder from "@/lib/openstack/cinder";
import * as nova from "@/lib/openstack/nova";
import { isInstanceSnapshotImage } from "@/lib/openstack/instance-snapshot";
import { useScope } from "@/hooks/use-overview";
import {
  type ImageRow,
  type ImageVisibility,
  isTransientImageStatus,
} from "@/app/[type]/_components/image-config";
import {
  type InstanceSnapshotRow,
  buildInstanceSnapshotRows,
} from "@/app/[type]/_components/instance-snapshot-config";
import type { VolumeServerRef } from "@/app/[type]/[id]/_lib/snapshot-join";
import { fetchServerDirectory } from "@/lib/server-directory";
import { qk } from "@/lib/query-keys";
import { transitionRefetch } from "@/lib/transition-refetch";

/* -------------------------------- constants ------------------------------- */

export const IMAGE_POLL_INTERVAL_MS = 4_000;

/* -------------------------------- mapping --------------------------------- */

/**
 * Project a raw Glance image onto the list `ImageRow`.
 *
 * - `failReason` is the import-failure detail (`os_glance_failed_import`, else the
 *   human `message`), surfaced on the `killed` chip — never fabricated when absent.
 * - `size` stays the raw byte count (null while queued/importing); the cell formats
 *   it via the shared `formatSize()` (binary math, binary labels).
 * - `visibility` is narrowed to the four-value union the row type expects.
 */
export function toImageRow(img: glance.GlanceImage): ImageRow {
  const failReason =
    img.os_glance_failed_import?.trim() || img.message?.trim() || undefined;
  return {
    id: img.id,
    name: img.name?.trim() || img.id,
    status: img.status,
    visibility: img.visibility as ImageVisibility,
    disk_format: img.disk_format,
    container_format: img.container_format,
    size: img.size ?? null,
    protected: img.protected,
    os_distro: img.os_distro,
    os_version: img.os_version,
    min_disk: img.min_disk ?? 0,
    min_ram: img.min_ram ?? 0,
    owner: img.owner,
    created_at: img.created_at,
    failReason,
  };
}

/** True when any image is mid-flight — drives the transition poll. */
export function anyImageTransitioning(
  images: glance.GlanceImage[] | undefined,
): boolean {
  return !!images && images.some((img) => isTransientImageStatus(img.status));
}

/**
 * Pure partition: split a page of Glance images into plain images vs instance
 * snapshots (`deleted` rows dropped from both — belt-and-braces, Glance already
 * hides them). The instance-snapshot side uses the selection predicate
 * `isInstanceSnapshotImage` — `image_type==="snapshot"` OR a
 * `block_device_mapping` present — so a boot-from-volume snapshot (which Nova
 * never tags `image_type=snapshot`) lands on Instance Snapshots AND is EXCLUDED
 * from the Images list, never double-listed. Everything else is a plain image.
 * Client-side (not a server filter) so it also holds on deployments without the
 * `image_type` query filter.
 */
export function partitionImages(all: glance.GlanceImage[]): {
  images: glance.GlanceImage[];
  snapshots: glance.GlanceImage[];
} {
  const images: glance.GlanceImage[] = [];
  const snapshots: glance.GlanceImage[] = [];
  for (const img of all) {
    if (img.status === "deleted") continue;
    if (isInstanceSnapshotImage(img)) snapshots.push(img);
    else images.push(img);
  }
  return { images, snapshots };
}

/**
 * Fetch-and-partition: page through every project-visible Glance image, then
 * apply `partitionImages`. `useImageList` and `useInstanceSnapshotList` each
 * call this from their OWN `useQuery` (separate cache keys, separate network
 * fetches — only one of the two is ever mounted at a time per the routing).
 */
async function fetchPartitionedImages(): Promise<{
  images: glance.GlanceImage[];
  snapshots: glance.GlanceImage[];
}> {
  return partitionImages(await glance.listAllImages());
}

/* --------------------------------- result --------------------------------- */

export interface UseImageListResult {
  rows: ImageRow[];
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
  dataUpdatedAt: number;
}

export interface UseInstanceSnapshotListResult {
  rows: InstanceSnapshotRow[];
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
  dataUpdatedAt: number;
}

/* ---------------------------------- hook ---------------------------------- */

/**
 * Drives the Images list. Returns mapped `ImageRow[]` plus loading/error flags
 * and a `refetch` for the toolbar Refresh button, the auto-refresh cadence, and
 * the error-state retry. The transition-poll is always on (~4 s while any image
 * is queued/saving/uploading/importing/pending_delete).
 *
 * `deleted` images are filtered out at the query boundary so they never reach
 * the row mapping (belt-and-braces — Glance hides them by default).
 * Instance-snapshot-typed images (`image_type=snapshot`) are also excluded
 * here — they get their own list (`useInstanceSnapshotList`) so they are never
 * double-listed.
 */
export function useImageList(autoRefreshMs: number | null = null): UseImageListResult {
  const { projectId, region } = useScope();

  const query = useQuery({
    queryKey: qk.images.list(projectId, region),
    queryFn: async () => (await fetchPartitionedImages()).images,
    enabled: projectId != null,
    refetchOnMount: "always",
    refetchInterval: transitionRefetch(anyImageTransitioning, IMAGE_POLL_INTERVAL_MS, autoRefreshMs),
  });

  const rows = useMemo(() => {
    const data = query.data;
    if (!data) return [] as ImageRow[];
    return data.map(toImageRow);
  }, [query.data]);

  return {
    rows,
    isLoading: query.isLoading || (projectId != null && query.isPending),
    isError: query.isError,
    refetch: () => {
      void query.refetch();
    },
    dataUpdatedAt: query.dataUpdatedAt,
  };
}

/** True when any compound row is mid-flight (creating/deleting) — drives the
 *  instance-snapshots transition poll. */
export function anyCompoundTransitioning(
  rows: InstanceSnapshotRow[] | undefined,
): boolean {
  return (
    !!rows &&
    rows.some(
      (r) =>
        r.compoundStatus === "creating" || r.compoundStatus === "deleting",
    )
  );
}

/**
 * Drives the Instance Snapshots list — its own `useQuery` (separate cache key
 * from `useImageList`). Selects the instance-snapshot images via the
 * predicate (`partitionImages`), then JOINS each boot-from-volume image's
 * `block_device_mapping` backing ids against the project's Cinder snapshots to
 * build the COMPOUND rows (`buildInstanceSnapshotRows`). Transition-polls while
 * any compound is creating/deleting.
 */
export function useInstanceSnapshotList(autoRefreshMs: number | null = null): UseInstanceSnapshotListResult {
  const { projectId, region } = useScope();
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: qk.instanceSnapshots.list(projectId, region),
    queryFn: async (): Promise<InstanceSnapshotRow[]> => {
      // Glance + Cinder GATE the list (either reject → the table's error slot).
      // Nova (name-join) and the Cinder volume list (source-instance join for
      // the boot-from-volume path) are BOTH best-effort
      // arms only: a reject degrades each source instance to its muted
      // raw-uuid fallback (or, for a BFV row, to a plain blank), never
      // faulting the table.
      const [[{ snapshots: images }, { snapshots: cinderSnaps }], servers, volumes] =
        await Promise.all([
          Promise.all([fetchPartitionedImages(), cinder.listSnapshots()]),
          fetchServerDirectory(queryClient, { projectId, region }).then(
            (r) => r.servers,
            () => [] as Array<Pick<nova.Server, "id" | "name">>,
          ),
          cinder.listVolumes().then(
            (r) => r.volumes,
            () => [] as cinder.Volume[],
          ),
        ]);
      const serverNames = new Map<string, string>();
      for (const s of servers) {
        if (s.id) serverNames.set(s.id, s.name?.trim() || s.id);
      }
      // `volume_id → attachments`, the boot-from-volume half of the
      // source-instance join (`serverIdForSnapshot`, `_lib/snapshot-join.ts`):
      // image → backing Cinder snapshot → source volume (this map's key) →
      // attached server (this map's values). `attachedAt` is the time gate's
      // right-hand side: a volume reattached to a DIFFERENT server after the
      // snapshot was taken must never be attributed to that server.
      //
      // EVERY attachment, not `attachments[0]`: a multiattach volume is bound
      // to several servers at once, and taking the first made this column name
      // one of them while the instance detail page's Snapshots section — which
      // matches the attachment by `server_id` — attributed the same snapshot to
      // another. `serverIdForSnapshot` gates each attachment and declines to
      // guess when more than one qualifies.
      const volumeServerIds = new Map<string, VolumeServerRef[]>();
      for (const v of volumes) {
        const attachments = (v.attachments ?? [])
          .filter((a) => a.server_id)
          .map((a) => ({ serverId: a.server_id, attachedAt: a.attached_at }));
        if (attachments.length > 0) volumeServerIds.set(v.id, attachments);
      }
      return buildInstanceSnapshotRows(
        images,
        cinderSnaps,
        projectId ?? undefined,
        serverNames,
        volumeServerIds,
      );
    },
    enabled: projectId != null,
    refetchOnMount: "always",
    refetchInterval: transitionRefetch(
      anyCompoundTransitioning,
      IMAGE_POLL_INTERVAL_MS,
      autoRefreshMs,
    ),
  });

  const rows = useMemo(
    () => query.data ?? ([] as InstanceSnapshotRow[]),
    [query.data],
  );

  return {
    rows,
    isLoading: query.isLoading || (projectId != null && query.isPending),
    isError: query.isError,
    refetch: () => {
      void query.refetch();
    },
    dataUpdatedAt: query.dataUpdatedAt,
  };
}
