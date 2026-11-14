"use client";

/**
 * use-backups.ts — TanStack Query hook backing the Volume Backups list screen
 * (`/backups`). All server state flows through TanStack Query; the component never
 * calls `fetch` directly (CONTRIBUTING.md, "API and transport"). Mirrors
 * `use-snapshots.ts`.
 *
 * Transport: resource data is read DIRECT from Cinder
 * via the proxy + X-Auth-Token, NOT skyline `/extension/*`:
 *   - cinder GET /backups/detail → the backup rows (every status)
 *   - cinder GET /volumes/detail → the source-volume NAME JOIN, the Create
 *                                  source picker + Restore target candidate set
 *
 * SOURCE-VOLUME NAME JOIN (honest): a backup carries only `volume_id`. We resolve
 * the source-volume NAME from ONE `listVolumes()` id→name map built over EVERY
 * volume (any status). On a miss (the source volume was deleted, or the Cinder
 * volume read failed) the row keeps `sourceName` null → the cell renders the muted
 * "—" + raw id (never a fabricated name).
 *
 * PICKER CANDIDATES: the Create dialog offers `available` (default) and `in-use`
 * (auto-Force) volumes; the Restore "existing volume" target picker filters those
 * down to `available` & size >= backup size in the dialog itself. The returned
 * `volumes` set therefore carries each volume's `size` + `status` so the dialogs
 * can compute auto-Force and the size filter. `hasFull` is derived from the
 * backups (a volume has a base full backup) to gate the incremental toggle.
 *
 * `hasFull` alone only checks EXISTENCE of a base backup — Cinder additionally
 * rejects an incremental when the source volume has grown past the base's size
 * (async 400 → a persistent `Error` backup). Cinder chains a new incremental off
 * the LATEST `available` backup of the volume — which may itself be an
 * incremental, not necessarily a full. So the companion
 * `fullBackupSize[volume_id]` carries the SIZE of that latest `available` backup
 * of ANY incrementalness, selected by max `created_at` (never the last array
 * element — Cinder's list has no guaranteed order). `CreateBackupDialog` gates
 * the toggle on `volume.size === fullBackupSize[id]` in addition to `hasFull`.
 *
 * Auto-refresh: the list component owns the user-selected fixed cadence (its own
 * interval calls `refetch` via `onRefresh`). This hook adds the always-on
 * TRANSITION POLL — while any backup is in a progress status
 * (creating/restoring/deleting, and any unknown status) it refetches every 5 s
 * until everything settles, independent of the toolbar.
 *
 * Scoping: the query key includes the active project + region (shared `useScope`)
 * so switching project/region re-keys and re-fetches.
 */

import { useMemo } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import * as cinder from "@/lib/openstack/cinder";
import { incrementalBase } from "@/lib/openstack/backup-incremental";
import { useScope } from "@/hooks/use-overview";
import {
  isBackupProgress,
  type BackupRow,
  type VolumeCandidate,
} from "@/app/[type]/_components/backup-config";
import { formatDateTime } from "@/lib/format";
import { qk } from "@/lib/query-keys";
import {
  fetchServerDirectory,
  serverNameMap,
  type ServerDirectoryScope,
} from "@/lib/server-directory";
import { transitionRefetch } from "@/lib/transition-refetch";

/* -------------------------------- constants ------------------------------- */

export const BACKUP_POLL_INTERVAL_MS = 5_000;

/* --------------------------------- helpers -------------------------------- */

/** Format an ISO timestamp as "12 Jun 2026, 02:00" (display) — empty on bad
 *  input. Date AND time: a backup list whose rows were all created on the same
 *  day is unreadable without one. */
export function formatBackupDate(iso?: string | null): string {
  return formatDateTime(iso, "");
}

/**
 * Cinder's `data_timestamp` — the moment the backup's DATA is from, which on
 * an incremental backup is not when the backup was created.
 *
 * It renders through the shared `formatDateTime`, like every other timestamp in
 * the product, so a dialog that shows `data_timestamp` beside Created shows both
 * in one shape. `formatDateTime` parses through the shared `toUtcDate`
 * (Cinder's naive, no-`Z` shape).
 */
export function formatBackupDateTime(iso?: string | null): string {
  return formatDateTime(iso, "");
}

/* -------------------------------- mapping --------------------------------- */

/**
 * Project a Cinder backup onto the list `BackupRow`, resolving the source volume
 * NAME via `volNames` (raw-id fallback → `sourceName` stays null).
 */
export function toBackupRow(
  b: cinder.Backup,
  volNames: ReadonlyMap<string, string>,
): BackupRow {
  // Owning-project id — Cinder's `os-backup-project-attr:project_id`
  // extended attribute. NOT the same key as `toVolumeRow`/`toSnapshotRow`; see
  // the `cinder.Backup` type-def comment for the full citation and the important
  // caveat — this key defaults to admin-only Cinder policy and is absent from a
  // non-admin `/backups/detail` payload, so the read below resolves to
  // undefined for every non-admin user. Delete-gating for Backups is therefore
  // structurally inert under stock policy, not a mapper bug. Fails open
  // (undefined never locks Delete).
  const ownerRaw = b["os-backup-project-attr:project_id"];
  const ownerProjectId = ownerRaw || undefined;
  return {
    id: b.id,
    name: b.name?.trim() ? b.name : null,
    status: b.status,
    size: b.size,
    volume_id: b.volume_id,
    incremental: !!b.is_incremental,
    created: formatBackupDate(b.created_at),
    createdAt: b.created_at ?? null,
    data_ts: formatBackupDateTime(b.data_timestamp),
    dataTsAt: b.data_timestamp ?? null,
    updated: formatBackupDate(b.updated_at),
    updatedAt: b.updated_at ?? null,
    container: b.container ?? "",
    has_dependent: !!b.has_dependent_backups,
    object_count: b.object_count ?? 0,
    snapshot_id: b.snapshot_id ?? null,
    fail_reason: b.fail_reason ?? "",
    az: b.availability_zone ?? "",
    desc: b.description ?? "",
    meta: b.metadata ?? {},
    // Honest join over ALL volumes; null on a miss → muted "—" + raw id.
    sourceName: volNames.get(b.volume_id) ?? null,
    ownerProjectId,
  };
}

/**
 * Map an `available`/`in-use` Cinder volume → a Create/Restore picker option. For
 * an in-use volume, `attached` is the attached server's NAME (resolved from the
 * shared server directory); on a miss it falls back to the raw `server_id`
 * — never a fabricated name. Mirrors the snapshot candidate map.
 */
function toCandidate(v: cinder.Volume, serverNames: Map<string, string>): VolumeCandidate {
  const serverId = v.attachments?.[0]?.server_id;
  return {
    id: v.id,
    name: v.name?.trim() || v.id,
    size: v.size,
    status: v.status === "in-use" ? "in-use" : "available",
    attached: serverId ? (serverNames.get(serverId) ?? serverId) : undefined,
  };
}

/* ------------------------------ fetch composition ------------------------- */

interface BackupReads {
  rows: BackupRow[];
  /** Create source picker + Restore target candidates (`available` + `in-use`). */
  volumes: VolumeCandidate[];
  /** Volumes with ≥1 `available` backup (any incrementalness) → a base to chain
   *  the next incremental off; gates the Create incremental toggle. */
  hasFull: Record<string, boolean>;
  /** Latest `available` backup's SIZE per volume_id (any incrementalness) — the
   *  incremental toggle additionally requires `volume.size === this`. */
  fullBackupSize: Record<string, number>;
}

async function fetchBackupReads(
  client: QueryClient,
  scope: ServerDirectoryScope,
): Promise<BackupReads> {
  // Backups are the authoritative read — if it throws, the whole query errors
  // (the list shows its error state). The volume name-join + candidate set are
  // best-effort: a failure there degrades honestly (raw id / empty picker), it
  // never blocks the list.
  const [bkRes, volsRes, srvRes] = await Promise.allSettled([
    cinder.listBackups(),
    cinder.listVolumes(),
    fetchServerDirectory(client, scope),
  ]);

  if (bkRes.status === "rejected") throw bkRes.reason;

  // Server id→name map for the picker's "In use · <server>" — best-effort, like
  // the volume name-join: a failed/absent server read degrades to the raw id.
  const serverNames =
    srvRes.status === "fulfilled" ? serverNameMap(srvRes.value) : new Map<string, string>();

  const volNames = new Map<string, string>();
  const candidates: VolumeCandidate[] = [];
  if (volsRes.status === "fulfilled") {
    for (const v of volsRes.value.volumes) {
      if (v.id) volNames.set(v.id, v.name?.trim() || v.id);
      if (v.status === "available" || v.status === "in-use") {
        candidates.push(toCandidate(v, serverNames));
      }
    }
  }

  // The per-volume incremental-base facts come from the shared `incrementalBase`
  // gate primitive (src/lib/openstack/backup-incremental) so this list and the
  // volume-scoped Create backup action can never disagree.
  //   hasFull[volume_id]        = true when ≥1 `available` backup exists → a base
  //                               to chain the next incremental off of.
  //   fullBackupSize[volume_id] = the latest `available` backup's `size` (max
  //                               `created_at`, ANY incrementalness) — the
  //                               incremental toggle additionally requires
  //                               `volume.size === this` (an incremental against
  //                               a base taken before the volume grew is rejected
  //                               async → a stuck `error` backup).
  const byVolume = new Map<string, cinder.Backup[]>();
  for (const b of bkRes.value.backups) {
    const arr = byVolume.get(b.volume_id);
    if (arr) arr.push(b);
    else byVolume.set(b.volume_id, [b]);
  }
  const hasFull: Record<string, boolean> = {};
  const fullBackupSize: Record<string, number> = {};
  for (const [volumeId, backups] of byVolume) {
    const base = incrementalBase(backups);
    if (base.hasBase) {
      hasFull[volumeId] = true;
      if (base.baseSize !== undefined) fullBackupSize[volumeId] = base.baseSize;
    }
  }

  const rows = bkRes.value.backups.map((b) => toBackupRow(b, volNames));
  return { rows, volumes: candidates, hasFull, fullBackupSize };
}

/* --------------------------------- result --------------------------------- */

export interface UseBackupListResult {
  rows: BackupRow[];
  /** Live source/target-volume candidate set for the Create + Restore pickers. */
  volumes: VolumeCandidate[];
  /** Live base map (≥1 `available` backup) gating the Create incremental toggle. */
  hasFull: Record<string, boolean>;
  /** Live latest-`available`-backup SIZE map — see `BackupReads`. */
  fullBackupSize: Record<string, number>;
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
  dataUpdatedAt: number;
}

/** True when any row is in a progress (transitional) status — drives the poll. */
export function anyBackupTransitioning(rows: BackupRow[] | undefined): boolean {
  return !!rows && rows.some((r) => isBackupProgress(r.status));
}

/* ---------------------------------- hook ---------------------------------- */

/**
 * Drives the Volume Backups list. Returns mapped `BackupRow[]` + the live picker
 * candidate set + the base-full map, plus loading/error flags and a `refetch` for
 * the toolbar Refresh button, the segmented auto-refresh cadence, and the
 * error-state retry. The transition-poll is always on (5 s while any backup is
 * mid-operation) and stops once every row is terminal.
 */
export function useBackupList(autoRefreshMs: number | null = null): UseBackupListResult {
  const { projectId, region } = useScope();
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: qk.backups.list(projectId, region),
    queryFn: () => fetchBackupReads(queryClient, { projectId, region }),
    enabled: projectId != null,
    refetchOnMount: "always",
    refetchInterval: transitionRefetch(
      (data: BackupReads | undefined) => anyBackupTransitioning(data?.rows),
      BACKUP_POLL_INTERVAL_MS,
      autoRefreshMs,
    ),
  });

  const rows = useMemo(() => query.data?.rows ?? [], [query.data]);
  const volumes = useMemo(() => query.data?.volumes ?? [], [query.data]);
  const hasFull = useMemo(() => query.data?.hasFull ?? {}, [query.data]);
  const fullBackupSize = useMemo(() => query.data?.fullBackupSize ?? {}, [query.data]);

  return {
    rows,
    volumes,
    hasFull,
    fullBackupSize,
    isLoading: query.isLoading || (projectId != null && query.isPending),
    isError: query.isError,
    refetch: () => {
      void query.refetch();
    },
    dataUpdatedAt: query.dataUpdatedAt,
  };
}
