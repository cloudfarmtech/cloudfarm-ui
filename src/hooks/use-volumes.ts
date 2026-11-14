"use client";

/**
 * use-volumes.ts — TanStack Query hook backing the Volumes list screen
 * (`/volumes`). All server state flows through TanStack Query (CONTRIBUTING.md,
 * "API and transport"); the component never calls `fetch` directly.
 *
 * Transport: resource data is read DIRECT from the OpenStack services via the
 * proxy + X-Auth-Token, NOT skyline `/extension/*`:
 *   - cinder GET /volumes/detail            → all volumes (every status)
 *   - nova   GET /servers                   → instance NAME JOIN for the
 *                                             "Attached to" column, through the
 *                                             shared server directory
 *   - cinder GET /snapshots/detail          → has-snapshots flag (drives the
 *                                             revert eligibility / delete reason)
 *
 * NAME JOIN (honest): a Cinder volume carries only `attachments[].server_id`.
 * We resolve the instance NAME by joining each server_id against the Nova list.
 * On a miss (server not in the list, or the Nova read failed) the row shows the
 * RAW server_id — never a fabricated name. The list cell renders the single
 * attachment (instance link + device) or an em-dash when detached.
 *
 * Auto-refresh: the list component owns the user-selected fixed cadence (its own
 * interval calls `refetch`). This hook adds the always-on TRANSITION POLL — while
 * any volume is in a spinner status (creating/attaching/retyping/…) it refetches
 * every 5 s until everything settles, independent of the toolbar setting.
 *
 * Scoping: the query key includes the active project + region (shared `useScope`)
 * so switching project/region re-keys and re-fetches.
 */

import { useMemo } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import * as cinder from "@/lib/openstack/cinder";
import {
  fetchServerDirectory,
  serverNameMap,
  type ServerDirectoryScope,
} from "@/lib/server-directory";
import { useScope } from "@/hooks/use-overview";
import { isProgress } from "@/app/[type]/_components/volume-actions";
import {
  type VolumeRow,
  type VolumeAttachment as RowAttachment,
} from "@/app/[type]/_components/volume-config";
import { formatDateTime, shortId } from "@/lib/format";
import { qk } from "@/lib/query-keys";
import { transitionRefetch } from "@/lib/transition-refetch";

/* -------------------------------- constants ------------------------------- */

export const VOLUME_POLL_INTERVAL_MS = 5_000;

const DASH = "—";

/* --------------------------------- helpers -------------------------------- */

/** Format an ISO timestamp as "12 Jun 2026, 02:00" (display) — empty on bad
 *  input. Date AND time: a volume list whose rows were all created on the same
 *  day is unreadable without one. */
export function formatVolumeDate(iso?: string | null): string {
  return formatDateTime(iso, "");
}

/** Cinder bootable flag is a string "true"/"false" on the wire (sometimes bool). */
export function bootableOf(v: Pick<cinder.Volume, "bootable">): boolean {
  const b = v.bootable as unknown;
  if (typeof b === "boolean") return b;
  return String(b ?? "").toLowerCase() === "true";
}

/* -------------------------------- mapping --------------------------------- */

/**
 * Project a Cinder volume onto the list `VolumeRow`, joining attachment
 * server_ids to instance names via `serverNames` (raw id on a miss). `withSnaps`
 * is the set of volume ids that have at least one snapshot.
 */
export function toVolumeRow(
  v: cinder.Volume,
  serverNames: ReadonlyMap<string, string>,
  withSnaps: ReadonlySet<string>,
): VolumeRow {
  const attachments: RowAttachment[] = (v.attachments ?? []).map((a) => ({
    server_id: a.server_id,
    // Honest join: resolved name, else the raw server_id (never fabricated).
    serverName: serverNames.get(a.server_id) ?? a.server_id,
    device: a.device ?? "",
  }));
  // Owning-project id — Cinder's `os-vol-tenant-attr:tenant_id` extended
  // attribute, present on a non-admin project token's `/volumes/detail` payload
  // (value equals the caller's own project id); see the type-def comment on
  // `cinder.Volume` for the full citation. Absent/non-string stays undefined;
  // resourceEditGate never false-locks on an unresolved owner (fail-open).
  const ownerRaw = v["os-vol-tenant-attr:tenant_id"];
  const ownerProjectId = ownerRaw || undefined;
  return {
    id: v.id,
    uid: shortId(v.id),
    name: v.name?.trim() || v.id,
    size: v.size,
    voltype: v.volume_type?.trim() || DASH,
    bootable: bootableOf(v),
    encrypted: Boolean(v.encrypted),
    az: v.availability_zone?.trim() || DASH,
    created: formatVolumeDate(v.created_at),
    createdAt: v.created_at ?? new Date(0).toISOString(),
    status: v.status,
    attachments,
    hasSnapshots: withSnaps.has(v.id),
    ownerProjectId,
  };
}

/* ------------------------------ fetch composition ------------------------- */

interface VolumesReads {
  volumes: cinder.Volume[];
  /** server_id → instance name (best-effort; empty when the Nova read failed). */
  serverNames: Map<string, string>;
  /** volume ids that have ≥ 1 snapshot (best-effort; empty when the read failed). */
  withSnaps: Set<string>;
}

async function fetchVolumesReads(
  client: QueryClient,
  scope: ServerDirectoryScope,
): Promise<VolumesReads> {
  // Volumes are the authoritative read — if it throws, the whole query errors
  // (the list shows its error state). The name-join and snapshot enrichment are
  // best-effort: a failure there degrades honestly (raw id / revert hidden), it
  // never blocks the list.
  const [volsRes, serversRes, snapsRes] = await Promise.allSettled([
    cinder.listVolumes(),
    fetchServerDirectory(client, scope),
    cinder.listSnapshots(),
  ]);

  if (volsRes.status === "rejected") throw volsRes.reason;

  const serverNames =
    serversRes.status === "fulfilled" ? serverNameMap(serversRes.value) : new Map<string, string>();

  const withSnaps = new Set<string>();
  if (snapsRes.status === "fulfilled") {
    for (const s of snapsRes.value.snapshots) {
      if (s.volume_id) withSnaps.add(s.volume_id);
    }
  }

  return { volumes: volsRes.value.volumes, serverNames, withSnaps };
}

/* --------------------------------- result --------------------------------- */

export interface UseVolumeListResult {
  rows: VolumeRow[];
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
  dataUpdatedAt: number;
}

export function anyVolumeTransitioning(volumes: cinder.Volume[] | undefined): boolean {
  return !!volumes && volumes.some((v) => isProgress(v.status));
}

/* ---------------------------------- hook ---------------------------------- */

/**
 * Drives the Volumes list. Returns mapped `VolumeRow[]` plus loading/error flags
 * and a `refetch` for the toolbar Refresh button and the error-state retry. The
 * transition-poll is always on (5 s while anything is mid-operation).
 */
export function useVolumeList(autoRefreshMs: number | null = null): UseVolumeListResult {
  const { projectId, region } = useScope();
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: qk.volumes.list(projectId, region),
    queryFn: () => fetchVolumesReads(queryClient, { projectId, region }),
    enabled: projectId != null,
    refetchOnMount: "always",
    refetchInterval: transitionRefetch(
      (data: VolumesReads | undefined) => anyVolumeTransitioning(data?.volumes),
      VOLUME_POLL_INTERVAL_MS,
      autoRefreshMs,
    ),
  });

  const rows = useMemo(() => {
    const data = query.data;
    if (!data) return [] as VolumeRow[];
    return data.volumes.map((v) =>
      toVolumeRow(v, data.serverNames, data.withSnaps),
    );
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
