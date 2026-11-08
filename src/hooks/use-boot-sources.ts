"use client";

/**
 * use-boot-sources.ts — TanStack Query hooks backing the boot-source pickers on
 * the Instance create screen (`/servers/new`):
 *
 *  - boot-from-volume   → GET /extension/volumes        (skyline read)
 *  - boot-from-snapshot → GET /extension/volume_snapshots
 *
 * The other pickers on that screen (image / flavor / network / security-group /
 * key-pair / availability-zone / server-group) live in use-create-pickers.ts.
 * All server state flows through TanStack Query; components never call `fetch`
 * directly (CONTRIBUTING.md, "API and transport").
 *
 * Boot-from-volume requires a BOOTABLE, AVAILABLE volume: a volume that is
 * bootable but in-use cannot back a new instance. Cinder exposes
 * `bootable` (string "true"/"false") and `status`; we filter client-side so the
 * picker only offers volumes Nova will accept.
 *
 * Each hook returns a `BootSourceOptions` view model that drops straight into
 * the screen's existing `SelectField` (string options) + `PickerSurface`
 * (loading / empty / error / ready) — no component restructuring.
 *
 * Scoping mirrors use-vms: the query key includes project + region so switching
 * scope re-keys and re-fetches.
 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { apiFetch } from "@/lib/api";
import { useScope } from "@/hooks/use-overview";
import { qk } from "@/lib/query-keys";
import type { PickerState } from "@/app/[type]/new/_components/create-stubs";

/* ----------------------------- response shapes ---------------------------- */

/** Subset of skyline `VolumesResponseBase` the boot picker consumes. The full
 *  Nova/Cinder dict is in `origin_data`; the deprecated-but-present top-level
 *  fields are sufficient for the picker (same approach as use-vms). */
interface SkylineVolume {
  id: string;
  name?: string | null;
  size?: number | null;
  status?: string | null;
  bootable?: string | boolean | null;
  origin_data?: Record<string, unknown> | null;
}

interface VolumesResponse {
  count?: number;
  volumes: SkylineVolume[];
}

/** Subset of skyline `VolumeSnapshotsResponseBase` the boot picker consumes. */
interface SkylineVolumeSnapshot {
  id: string;
  name?: string | null;
  size?: number | null;
  status?: string | null;
  volume_name?: string | null;
}

interface VolumeSnapshotsResponse {
  count?: number;
  volume_snapshots: SkylineVolumeSnapshot[];
}

/* -------------------------------- view model ------------------------------ */

/** One pickable boot source: a stable id (the uuid the payload BDM needs) plus
 *  the display label the existing `SelectField` renders. */
export interface BootSourceOption {
  id: string;
  /** Human label, e.g. "vol-web-base · 80 GB · bootable". */
  label: string;
  /** Size in GB (drives the boot-volume size default downstream). */
  size: number;
}

export interface BootSourceOptions {
  /** Display labels for `SelectField` (value === label there). */
  labels: string[];
  /** label → option, so the screen can resolve the selected uuid for the BDM. */
  byLabel: Record<string, BootSourceOption>;
  /** PickerSurface state derived from the query + result set. */
  state: PickerState;
  /** Retry for the PickerSurface error state. */
  refetch: () => void;
}

const LIST_LIMIT = 100;

/** Cinder bootable flag is a string "true"/"false" on the wire (sometimes bool). */
function isBootable(v: SkylineVolume): boolean {
  const top = v.bootable;
  if (typeof top === "boolean") return top;
  if (typeof top === "string") return top.toLowerCase() === "true";
  const origin = v.origin_data?.["bootable"];
  if (typeof origin === "boolean") return origin;
  if (typeof origin === "string") return origin.toLowerCase() === "true";
  return false;
}

function pickerState(
  isLoading: boolean,
  isError: boolean,
  count: number,
): PickerState {
  if (isLoading) return "loading";
  if (isError) return "error";
  if (count === 0) return "empty";
  return "ready";
}

/* ------------------------------ boot volumes ------------------------------ */

/**
 * Live boot-from-volume picker source. Returns ONLY bootable + available
 * volumes (a bootable volume that is `in-use`/`error` cannot back a new
 * instance), filtered client-side.
 */
export function useBootVolumeOptions(): BootSourceOptions {
  const { projectId, region } = useScope();

  const query = useQuery({
    queryKey: qk.bootVolumes(projectId, region),
    queryFn: () => apiFetch<VolumesResponse>(`/extension/volumes?limit=${LIST_LIMIT}`),
    enabled: projectId != null,
  });

  return useMemo(() => {
    const options: BootSourceOption[] = (query.data?.volumes ?? [])
      .filter((v) => isBootable(v) && (v.status ?? "").toLowerCase() === "available")
      .map((v) => {
        const size = v.size ?? 0;
        const name = v.name?.trim() || v.id;
        return { id: v.id, size, label: `${name} · ${size} GB · bootable` };
      });

    const byLabel: Record<string, BootSourceOption> = {};
    for (const o of options) byLabel[o.label] = o;

    const loading = query.isLoading || (projectId != null && query.isPending);
    return {
      labels: options.map((o) => o.label),
      byLabel,
      state: pickerState(loading, query.isError, options.length),
      refetch: () => void query.refetch(),
    };
  }, [query, projectId]);
}

/* ----------------------------- boot snapshots ----------------------------- */

/**
 * Live boot-from-snapshot picker source. A new boot volume is created from the
 * snapshot, so any snapshot is offerable; we still surface only `available`
 * snapshots (a snapshot mid-create/error is not a valid source).
 */
export function useBootSnapshotOptions(): BootSourceOptions {
  const { projectId, region } = useScope();

  const query = useQuery({
    queryKey: qk.bootVolumeSnapshots(projectId, region),
    queryFn: () =>
      apiFetch<VolumeSnapshotsResponse>(`/extension/volume_snapshots?limit=${LIST_LIMIT}`),
    enabled: projectId != null,
  });

  return useMemo(() => {
    const options: BootSourceOption[] = (query.data?.volume_snapshots ?? [])
      .filter((s) => (s.status ?? "").toLowerCase() === "available")
      .map((s) => {
        const size = s.size ?? 0;
        const name = s.name?.trim() || s.id;
        return { id: s.id, size, label: `${name} · ${size} GB` };
      });

    const byLabel: Record<string, BootSourceOption> = {};
    for (const o of options) byLabel[o.label] = o;

    const loading = query.isLoading || (projectId != null && query.isPending);
    return {
      labels: options.map((o) => o.label),
      byLabel,
      state: pickerState(loading, query.isError, options.length),
      refetch: () => void query.refetch(),
    };
  }, [query, projectId]);
}
