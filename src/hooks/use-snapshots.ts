"use client";

/**
 * use-snapshots.ts — TanStack Query hook backing the Snapshots list screen
 * (`/volume-snapshots`). All server state flows through TanStack Query; the
 * component never calls `fetch` directly (CONTRIBUTING.md, "API and transport").
 *
 * Transport: resource data is read DIRECT from Cinder
 * via the proxy + X-Auth-Token, NOT skyline `/extension/*`:
 *   - cinder GET /snapshots/detail → the snapshot rows (every status)
 *   - cinder GET /volumes/detail   → the source-volume NAME JOIN and the
 *                                    Create-snapshot picker candidate set
 *
 * SOURCE-VOLUME NAME JOIN (honest): a snapshot carries only `volume_id`. We
 * resolve the source-volume NAME from ONE `listVolumes()` id→name map built over
 * EVERY volume (any status). On a miss (the source volume was deleted, or the
 * Cinder volume read failed) the row keeps `sourceName` null → the cell renders
 * the muted "—" + raw id (never a fabricated name).
 *
 * PICKER CANDIDATES: the Create dialog only offers `available` (default) and
 * `in-use` (Force-required) volumes, so the returned `volumes` candidate set is
 * the same `listVolumes()` filtered to those two statuses — distinct from the
 * full name-join map above.
 *
 * Auto-refresh: the list component owns the user-selected fixed cadence (its own
 * interval calls `refetch` via `onRefresh`). This hook adds the always-on
 * TRANSITION POLL — while any snapshot is in a progress status
 * (creating/deleting/restoring/backing-up/unmanaging, and any unknown status) it
 * refetches every 5 s until everything settles, independent of the toolbar.
 *
 * Scoping: the query key includes the active project + region (shared `useScope`)
 * so switching project/region re-keys and re-fetches.
 */

import { useMemo } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import * as cinder from "@/lib/openstack/cinder";
import { useScope } from "@/hooks/use-overview";
import {
  isSnapProgress,
  type SnapshotRow,
  type VolumeCandidate,
} from "@/app/[type]/_components/snapshot-config";
import { formatDateTime } from "@/lib/format";
import { qk } from "@/lib/query-keys";
import {
  fetchServerDirectory,
  serverNameMap,
  type ServerDirectoryScope,
} from "@/lib/server-directory";
import { transitionRefetch } from "@/lib/transition-refetch";

/* -------------------------------- constants ------------------------------- */

export const SNAPSHOT_POLL_INTERVAL_MS = 5_000;

/* --------------------------------- helpers -------------------------------- */

/** Format an ISO timestamp as "12 Jun 2026, 02:00" (display) — empty on bad
 *  input. Date AND time: a snapshot list whose rows were all created on the same
 *  day is unreadable without one. */
export function formatSnapshotDate(iso?: string | null): string {
  return formatDateTime(iso, "");
}

/**
 * Parse the "47%"/"47" extended progress string to an int 0–100, or `null` when
 * Cinder reported none.
 *
 * `null`, not 0: the attribute is an extension and a deployment that does not
 * serve it would otherwise make every creating snapshot read "0%" — a number the
 * service never said, on the one status where a reader is watching that number
 * move. An absent progress renders the em-dash every other unknown value does.
 */
export function parseProgress(raw?: string): number | null {
  if (!raw) return null;
  const n = parseInt(String(raw).replace("%", "").trim(), 10);
  return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : null;
}

/* -------------------------------- mapping --------------------------------- */

/**
 * Project a Cinder snapshot onto the list `SnapshotRow`, resolving the source
 * volume NAME via `volNames` (raw-id fallback → `sourceName` stays null).
 */
export function toSnapshotRow(
  s: cinder.Snapshot,
  volNames: ReadonlyMap<string, string>,
): SnapshotRow {
  // Owning-project id — Cinder's `os-extended-snapshot-attributes:project_id`
  // extended attribute. This key is DIFFERENT from the volume ownership key
  // (`os-vol-tenant-attr:tenant_id`, read by `toVolumeRow` in `use-volumes.ts`):
  // snapshots use their own `os-extended-snapshot-attributes` extension with a
  // `project_id` suffix, as listed in `OSVolumeSnapshot._attrs` in
  // skyline-apiserver's `api/wrapper/openstack.py`. See the `Snapshot` type in
  // `src/lib/openstack/cinder.ts`. Absent/non-string stays undefined;
  // resourceEditGate never false-locks on an unresolved owner (fail-open).
  const ownerRaw = s["os-extended-snapshot-attributes:project_id"];
  const ownerProjectId = ownerRaw || undefined;
  return {
    id: s.id,
    name: s.name?.trim() ? s.name : null,
    status: s.status,
    size: s.size,
    volume_id: s.volume_id,
    created: formatSnapshotDate(s.created_at),
    createdAt: s.created_at ?? null,
    updated: formatSnapshotDate(s.updated_at),
    updatedAt: s.updated_at ?? null,
    progress: parseProgress(s["os-extended-snapshot-attributes:progress"]),
    desc: s.description ?? "",
    meta: s.metadata ?? {},
    // Honest join over ALL volumes; null on a miss → muted "—" + raw id.
    sourceName: volNames.get(s.volume_id) ?? null,
    ownerProjectId,
  };
}

/**
 * Map an `available`/`in-use` Cinder volume → a Create-snapshot picker option.
 * For an in-use volume, `attached` is the attached server's NAME (resolved from
 * the shared server directory); on a miss it falls back to the raw
 * `server_id` — never a fabricated name. Rendered as e.g. "In use · web-prod-01".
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

interface SnapshotReads {
  rows: SnapshotRow[];
  /** Create-snapshot picker candidates (`available` + `in-use` only). */
  volumes: VolumeCandidate[];
}

async function fetchSnapshotReads(
  client: QueryClient,
  scope: ServerDirectoryScope,
): Promise<SnapshotReads> {
  // Snapshots are the authoritative read — if it throws, the whole query errors
  // (the list shows its error state). The volume name-join + candidate set are
  // best-effort: a failure there degrades honestly (raw id / empty picker), it
  // never blocks the list.
  const [snapsRes, volsRes, srvRes] = await Promise.allSettled([
    cinder.listSnapshots(),
    cinder.listVolumes(),
    fetchServerDirectory(client, scope),
  ]);

  if (snapsRes.status === "rejected") throw snapsRes.reason;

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

  const rows = snapsRes.value.snapshots.map((s) => toSnapshotRow(s, volNames));
  return { rows, volumes: candidates };
}

/* --------------------------------- result --------------------------------- */

export interface UseSnapshotListResult {
  rows: SnapshotRow[];
  /** Live source-volume candidate set for the Create dialog picker. */
  volumes: VolumeCandidate[];
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
  dataUpdatedAt: number;
}

/** True when any row is in a progress (transitional) status — drives the poll. */
export function anySnapshotTransitioning(rows: SnapshotRow[] | undefined): boolean {
  return !!rows && rows.some((r) => isSnapProgress(r.status));
}

/* ---------------------------------- hook ---------------------------------- */

/**
 * Drives the Snapshots list. Returns mapped `SnapshotRow[]` + the live picker
 * candidate set, plus loading/error flags and a `refetch` for the toolbar
 * Refresh button, the segmented auto-refresh cadence, and the error-state retry.
 * The transition-poll is always on (5 s while any snapshot is mid-operation) and
 * stops once every row is terminal.
 */
export function useSnapshotList(autoRefreshMs: number | null = null): UseSnapshotListResult {
  const { projectId, region } = useScope();
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: qk.snapshots.list(projectId, region),
    queryFn: () => fetchSnapshotReads(queryClient, { projectId, region }),
    enabled: projectId != null,
    refetchOnMount: "always",
    refetchInterval: transitionRefetch(
      (data: SnapshotReads | undefined) => anySnapshotTransitioning(data?.rows),
      SNAPSHOT_POLL_INTERVAL_MS,
      autoRefreshMs,
    ),
  });

  const rows = useMemo(() => query.data?.rows ?? [], [query.data]);
  const volumes = useMemo(() => query.data?.volumes ?? [], [query.data]);

  return {
    rows,
    volumes,
    isLoading: query.isLoading || (projectId != null && query.isPending),
    isError: query.isError,
    refetch: () => {
      void query.refetch();
    },
    dataUpdatedAt: query.dataUpdatedAt,
  };
}
