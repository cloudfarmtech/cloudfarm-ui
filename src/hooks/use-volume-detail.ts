"use client";

/**
 * use-volume-detail.ts — TanStack Query hook backing the Volume (Cinder) detail
 * screen (`/volumes/[id]`).
 *
 * Transport: reads go DIRECT to the OpenStack services via the proxy +
 * X-Auth-Token, NOT skyline `/extension/*`:
 *   - cinder GET /volumes/{id}              → header / overview / attachments /
 *                                             image-metadata (bootable only)
 *   - nova   GET /servers                   → attachment instance NAME JOIN, via
 *                                             the shared server directory
 *   - cinder GET /snapshots/detail?volume_id → Snapshots section
 *   - cinder GET /backups/detail?volume_id  → Backups section
 *   - cinder GET /volumes/{id}/encryption   → Encryption section (encrypted only)
 *
 * The PRIMARY `getVolume` read drives the page state (loading / not-found(404) /
 * error / ready). Sub-resource reads are independent queries: a
 * snapshot/backup/encryption read failure drives THAT section to its
 * per-section "Couldn’t load …" error slot (via `sectionStates`) instead of
 * blanking the whole page or silently degrading to an empty section.
 *
 * PER-SECTION STATE: the detail screen accepts a `sectionStates` map keyed by
 * section id (overview/attachments/snapshots/backups/encryption/metadata).
 * Each section's state is attributed from its backing read:
 *   - snapshots / backups → from their own settled result (error if rejected)
 *   - encryption → from its settled result, but only meaningful when the volume
 *     is `encrypted` (the section is rendered only then)
 *   - attachments → the rows come from the PRIMARY `getVolume` read (always
 *     present on a ready page); the server-directory name-join is best-effort
 *     and a miss falls back to the raw server_id, so a Nova failure does NOT flip
 *     the section to error. Attachments is therefore "ready" whenever the page is.
 *   - metadata / overview → all sourced from the primary read → "ready"
 *     whenever the page is ready.
 * Whole-page loading / not-found / error are still handled by `pageState`.
 *
 * NAME JOIN is honest: on a miss the attachment row shows the raw server_id.
 */

import { useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";
import * as cinder from "@/lib/openstack/cinder";
import { useScope } from "@/hooks/use-overview";
import { bootableOf } from "@/hooks/use-volumes";
import { isProgress, latestAvailableSnapshot } from "@/app/[type]/_components/volume-actions";
import { toSnapshotRow } from "@/hooks/use-snapshots";
import { incrementalBase } from "@/lib/openstack/backup-incremental";
import { formatDateTime as fmtDateTime, shortId } from "@/lib/format";
import { fetchServerDirectory, serverNameMap } from "@/lib/server-directory";
import { qk } from "@/lib/query-keys";
import {
  type PageState,
  type VolumeDetailView,
  type VolumeMetaPair,
} from "@/app/[type]/[id]/_components/volume-detail-view";

const DASH = "—";

/* --------------------------------- helpers -------------------------------- */

/** Derive the human "Source" line from the volume's source fields. */
export function sourceLabel(v: cinder.Volume): string {
  if (v.snapshot_id) return "Restored from snapshot";
  if (v.source_volid) return "Cloned from volume";
  if (v.volume_image_metadata?.image_name) return "Created from image";
  return "Empty (no source)";
}

/** Build the Encryption spec rows from GET /volumes/{id}/encryption. */
export function buildEncryptionRows(
  enc: cinder.VolumeEncryption | null | undefined,
): VolumeMetaPair[] {
  if (!enc) return [];
  const labels: Array<[string, string | number | null | undefined]> = [
    ["Provider", enc.provider],
    ["Cipher", enc.cipher],
    ["Key size", enc.key_size],
    ["Control location", enc.control_location],
  ];
  return labels
    .filter(([, value]) => value != null && String(value).trim() !== "")
    .map(([key, value]) => ({ key, value: String(value) }));
}

/* -------------------------------- assembly -------------------------------- */

interface DetailReads {
  volume: cinder.Volume;
  serverNames: Map<string, string>;
  snapshots: cinder.Snapshot[];
  backups: cinder.Backup[];
  encryption: cinder.VolumeEncryption | null;
}

/** Per-section read state fed to the detail screen's `sectionStates` slot. */
import type { SectionState, SectionStateMap } from "@/lib/async-state";
export type { SectionStateMap };


export function assembleView(reads: DetailReads): VolumeDetailView {
  const v = reads.volume;
  const bootable = bootableOf(v);

  const attachments = (v.attachments ?? []).map((a) => ({
    serverId: a.server_id,
    serverName: reads.serverNames.get(a.server_id) ?? a.server_id,
    device: a.device || DASH,
    attachedAt: fmtDateTime(a.attached_at),
    host: a.host_name?.trim() || DASH,
  }));

  // The SAME mapper the /volume-snapshots list uses, so this section's rows
  // and its View dialog read one shape (`SnapshotRow`) instead of a reduced
  // local one that the dialog could not open. The id→name map holds exactly
  // one entry — every snapshot here belongs to THIS volume by construction
  // (the read is `?volume_id=`), so the Source Volume row resolves without a
  // project-wide volume list.
  const volNames = new Map([[v.id, v.name?.trim() || v.id]]);
  const snapshots = reads.snapshots.map((s) => ({
    ...toSnapshotRow(s, volNames),
    name: s.name?.trim() || s.id,
  }));

  // Computed off the RAW `reads.snapshots` (ISO `created_at` sorts correctly),
  // never the display `snapshots` rows above (their `created` is already
  // locale-formatted and unsortable). Shares the exact selection logic the live
  // revert submit uses (`latestAvailableSnapshot`), so the preflight gate and
  // the actual revert target can never disagree.
  const latestSnapshot = latestAvailableSnapshot(reads.snapshots);
  const latestSnapshotSize = latestSnapshot?.size;
  // Named so the Revert confirm can say WHICH snapshot it is about to restore.
  // Same `latestAvailableSnapshot` result as the size above, so the name shown
  // and the snapshot Cinder reverts to are the same one by construction.
  const latestSnapshotName = latestSnapshot?.name?.trim() || latestSnapshot?.id;
  const latestSnapshotCreated = latestSnapshot ? fmtDateTime(latestSnapshot.created_at) : undefined;

  const backups = reads.backups.map((b) => ({
    id: b.id,
    name: b.name?.trim() || b.id,
    kind: (b.is_incremental ? "Incremental" : "Full") as "Full" | "Incremental",
    status: b.status,
    size: b.size,
    created: fmtDateTime(b.created_at),
    failReason: b.fail_reason?.trim() || "",
  }));

  // The incremental-backup base facts, computed off the RAW `reads.backups`
  // (ISO `created_at` sorts correctly) via the shared gate primitive the
  // volume-scoped Create backup dialog reads. Mirrors the `latestSnapshotSize`
  // pattern above so the create dialog's preflight and Cinder's auto-chosen
  // base can never disagree.
  const backupBase = incrementalBase(reads.backups);

  const metadata = Object.entries(v.metadata ?? {}).map(([key, value]) => ({
    key,
    value: String(value),
  }));

  const imageName = v.volume_image_metadata?.image_name;
  const imageId = v.volume_image_metadata?.image_id;

  // Owning-project id — same Cinder `os-vol-tenant-attr:tenant_id` extended
  // attribute as `toVolumeRow` in `use-volumes.ts` (see that comment / the
  // `cinder.Volume` type-def for the citation). Fails open (undefined never
  // locks Delete).
  const ownerRaw = v["os-vol-tenant-attr:tenant_id"];
  const ownerProjectId = ownerRaw || undefined;

  return {
    id: v.id,
    ownerProjectId,
    uid: shortId(v.id),
    name: v.name?.trim() || v.id,
    status: v.status,
    size: v.size,
    voltype: v.volume_type?.trim() || "",
    bootable,
    encrypted: Boolean(v.encrypted),
    az: v.availability_zone?.trim() || "",
    source: sourceLabel(v),
    sourceImage: imageName
      ? { name: imageName, href: imageId ? `/images/${imageId}` : undefined }
      : undefined,
    // Raw ISO (not pre-formatted): the Overview renders it through
    // `ValueDateTime`, same as every other detail screen, so a change of the
    // canonical format reaches this screen too.
    created: v.created_at ?? "",
    updated: v.updated_at ?? "",
    description: v.description?.trim() || "",
    attachments,
    snapshots,
    latestSnapshotSize,
    latestSnapshotName,
    latestSnapshotCreated,
    backups,
    backupBase,
    metadata,
    encryption: v.encrypted ? buildEncryptionRows(reads.encryption) : undefined,
  };
}

/* ---------------------------------- hook ---------------------------------- */

export interface UseVolumeDetailResult {
  view: VolumeDetailView | null;
  pageState: PageState;
  /** Per-section settled state (snapshots/backups/encryption may fail alone). */
  sectionStates: SectionStateMap;
  isError: boolean;
  /** Page-wide — refetches the primary read AND every sub-read. Only the
   *  primary error page and the fields riding the primary read use this;
   *  every other section retries through `retry` below. */
  refetch: () => void;
  /** One entry per independently-settled sub-read. A section's Retry
   *  refetches exactly the read that failed, never the whole detail query. */
  retry: {
    snapshots: () => void;
    backups: () => void;
    encryption: () => void;
  };
}

/** Derive a sub-read's SectionState from its own query — the same split
 *  k8s's nodegroups read and use-network-detail use. */
function subSectionState(q: {
  isError: boolean;
  isLoading: boolean;
  isFetching: boolean;
}): SectionState {
  if (q.isError) return "error";
  if (q.isLoading && q.isFetching) return "loading";
  return "ready";
}

/**
 * Drives the Volume detail screen. The primary read and each sub-read
 * are INDEPENDENT queries: each section's loading skeleton is reachable on
 * its own timing, and each section's Retry refetches only the read that
 * failed, never the whole detail query. The Nova server-name join stays a
 * best-effort auxiliary read with no section of its own — a miss falls the
 * attachment row back to the raw server_id, it never flips a section to error.
 * The encryption read only fires once the primary volume read resolves AND
 * reports `encrypted` — it genuinely depends on that primary data, unlike the
 * other three sub-reads.
 */
export function useVolumeDetail(id: string): UseVolumeDetailResult {
  const { projectId, region } = useScope();
  const queryClient = useQueryClient();
  const enabled = projectId != null && Boolean(id);

  const volumeQuery = useQuery({
    queryKey: qk.volumeDetail.detail(projectId, region, id),
    enabled,
    refetchInterval: (q) => {
      const data = q.state.data as { volume?: cinder.Volume } | undefined;
      return data?.volume && isProgress(data.volume.status) ? 5000 : false;
    },
    queryFn: async (): Promise<{ notFound?: true; volume?: cinder.Volume }> => {
      try {
        return { volume: (await cinder.getVolume(id)).volume };
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return { notFound: true };
        throw err;
      }
    },
  });

  const volume = volumeQuery.data?.volume;
  const polling = volume != null && isProgress(volume.status);
  const encrypted = Boolean(volume?.encrypted);

  const serversQuery = useQuery({
    queryKey: qk.volumeDetail.servers(projectId, region, id),
    enabled,
    queryFn: () => fetchServerDirectory(queryClient, { projectId, region }),
  });
  const serverNames = useMemo(
    () => (serversQuery.data ? serverNameMap(serversQuery.data) : new Map<string, string>()),
    [serversQuery.data],
  );

  const snapshotsQuery = useQuery({
    queryKey: qk.volumeDetail.snapshots(projectId, region, id),
    enabled,
    refetchInterval: polling ? 5000 : false,
    queryFn: () => cinder.listSnapshots(id),
  });

  const backupsQuery = useQuery({
    queryKey: qk.volumeDetail.backups(projectId, region, id),
    enabled,
    refetchInterval: polling ? 5000 : false,
    queryFn: () => cinder.listBackups(id),
  });

  // Genuinely dependent on the primary read: only fires once `volume` has
  // resolved AND reports `encrypted` — an unencrypted volume never issues it.
  const encryptionQuery = useQuery({
    queryKey: qk.volumeDetail.encryption(projectId, region, id),
    enabled: enabled && volumeQuery.isSuccess && encrypted,
    queryFn: () => cinder.getEncryption(id),
  });

  const view = useMemo(() => {
    if (!volume) return null;
    const reads: DetailReads = {
      volume,
      serverNames,
      snapshots: snapshotsQuery.data?.snapshots ?? [],
      backups: backupsQuery.data?.backups ?? [],
      encryption: encryptionQuery.data ?? null,
    };
    return assembleView(reads);
  }, [volume, serverNames, snapshotsQuery.data, backupsQuery.data, encryptionQuery.data]);

  const isNotFound = volumeQuery.isSuccess && volumeQuery.data?.notFound === true;
  const pageState: PageState = !enabled
    ? "loading"
    : volumeQuery.isLoading || volumeQuery.isPending
      ? "loading"
      : isNotFound
        ? "not-found"
        : volumeQuery.isError
          ? "error"
          : "ready";

  // Attribute each section's state. The primary volume read backs overview /
  // attachments / metadata, so those are "ready" whenever the page is.
  // snapshots / backups / encryption each come from their own sub-read and
  // flip to "error" only when that read rejected (Nova name-join misses do NOT
  // flip attachments — they fall back to the raw server_id). Encryption is
  // only meaningful (and only ever queried) for an encrypted volume.
  const sectionStates = useMemo<SectionStateMap>(
    () => ({
      overview: "ready",
      attachments: "ready",
      snapshots: subSectionState(snapshotsQuery),
      backups: subSectionState(backupsQuery),
      encryption: encrypted ? subSectionState(encryptionQuery) : "ready",
      metadata: "ready",
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberate: the memo reads only these query FIELDS, and depending on the query OBJECT would rebuild it on every render
    [
      encrypted,
      snapshotsQuery.isError, snapshotsQuery.isLoading, snapshotsQuery.isFetching,
      backupsQuery.isError, backupsQuery.isLoading, backupsQuery.isFetching,
      encryptionQuery.isError, encryptionQuery.isLoading, encryptionQuery.isFetching,
    ],
  );

  return {
    view,
    pageState,
    sectionStates,
    isError: volumeQuery.isError,
    refetch: () => {
      void volumeQuery.refetch();
      void serversQuery.refetch();
      void snapshotsQuery.refetch();
      void backupsQuery.refetch();
      if (encrypted) void encryptionQuery.refetch();
    },
    retry: {
      snapshots: () => void snapshotsQuery.refetch(),
      backups: () => void backupsQuery.refetch(),
      encryption: () => void encryptionQuery.refetch(),
    },
  };
}
