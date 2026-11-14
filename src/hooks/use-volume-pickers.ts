"use client";

/**
 * use-volume-pickers.ts — live TanStack Query hooks for the Create-Volume screen
 * source pickers and the Create-image-from-volume dialog.
 *
 * All reads go DIRECT to the OpenStack services via the proxy + X-Auth-Token:
 *   - From image    → glance GET /images?status=active   (bootable images)
 *   - From snapshot → cinder GET /snapshots/detail
 *   - Clone volume  → cinder GET /volumes/detail (all statuses; client-filtered
 *     to `available`/`in-use` — both are valid `source_volid` clone sources,
 *     see `toCloneVolumeOptions`)
 *   - Volume type   → cinder GET /types
 *   - AZ            → nova   GET /os-availability-zone
 *
 * Each picker returns the same `PickerOptions` view model: a `labels` string[]
 * (the picker is value===label, which is also the `?clone=` deep-link contract),
 * a `byLabel` map so the screen resolves the selected UUID + size floor for the
 * create payload, a derived `PickerState`, and a `refetch`.
 *
 * The two source FACTS do not share one string: `name` and `sizeText` are
 * separate fields, and `label` is merely their composition. The screen feeds `name`
 * to `ChoiceList`'s title slot and `sizeText` to its description slot, and reads the
 * size FLOOR off `size` — nothing parses a size back out of display copy.
 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { useScope } from "@/hooks/use-overview";
import * as cinder from "@/lib/openstack/cinder";
import type { Volume } from "@/lib/openstack/cinder";
import { listAllImages, type GlanceImage } from "@/lib/openstack/glance";
import { listAvailabilityZones } from "@/lib/openstack/nova";
import type { PickerState } from "@/app/[type]/new/_components/create-stubs";
import { qk } from "@/lib/query-keys";

const STALE = 5 * 60_000;

export interface PickerOption {
  id: string;
  /** The source's own name — `ChoiceList`'s title slot. Never carries the size. */
  name: string;
  /** The size as displayed beside the name — `ChoiceList`'s description slot. */
  sizeText: string;
  /** `name · sizeText`: the option's identity, and the `?clone=` deep-link value. */
  label: string;
  /** Size / min-disk floor in GiB (drives the create size floor). */
  size: number;
  /**
   * The source's own Cinder volume-type NAME — clone sources only. Lets the
   * create form open a clone on the type the source already uses instead of
   * falling through to the project default, which would silently move a copy
   * onto a different storage tier. Absent for image/snapshot sources, which have no
   * volume type of their own.
   */
  volumeType?: string;
}

/** `min N GiB` for an image (Glance `min_disk`), `N GiB` for a sized source. */
function sizeText(kind: "image" | "size", gib: number): string {
  return (kind === "image" ? "min " : "") + gib + " GiB";
}

function toOption(
  kind: "image" | "size",
  id: string,
  name: string,
  size: number,
  volumeType?: string,
): PickerOption {
  const text = sizeText(kind, size);
  return { id, name, sizeText: text, label: `${name} · ${text}`, size, volumeType };
}

export interface PickerOptions {
  labels: string[];
  byLabel: Record<string, PickerOption>;
  state: PickerState;
  refetch: () => void;
}

function pickerState(isLoading: boolean, isError: boolean, count: number): PickerState {
  if (isLoading) return "loading";
  if (isError) return "error";
  if (count === 0) return "empty";
  return "ready";
}

function toOptions(
  isLoading: boolean,
  isError: boolean,
  options: PickerOption[],
  refetch: () => void,
): PickerOptions {
  const byLabel: Record<string, PickerOption> = {};
  for (const o of options) byLabel[o.label] = o;
  return {
    labels: options.map((o) => o.label),
    byLabel,
    state: pickerState(isLoading, isError, options.length),
    refetch,
  };
}

/* ------------------------------- from image -------------------------------- */

/**
 * Bootable Glance images (status=active, non-ISO). Label carries `min_disk` as
 * the size floor: a volume created from an image must be at least its min_disk.
 */
export function useVolumeImagePicker(): PickerOptions {
  const { projectId, region } = useScope();
  const query = useQuery({
    queryKey: qk.volumePicker.sub("images", projectId, region),
    queryFn: () => listAllImages({ status: "active" }),
    enabled: projectId != null,
    staleTime: STALE,
  });
  return useMemo(() => {
    const images = (query.data ?? []).filter(
      (img: GlanceImage) => img.status === "active" && img.disk_format !== "iso",
    );
    const options: PickerOption[] = images.map((img) =>
      toOption("image", img.id, img.name?.trim() || img.id, img.min_disk || 1),
    );
    const loading = query.isLoading || (projectId != null && query.isPending);
    return toOptions(loading, query.isError, options, () => void query.refetch());
  }, [query, projectId]);
}

/* ----------------------------- from snapshot ------------------------------- */

/** Volume snapshots (any status surfaced; the screen offers them as a source). */
export function useVolumeSnapshotPicker(): PickerOptions {
  const { projectId, region } = useScope();
  const query = useQuery({
    queryKey: qk.volumePicker.sub("snapshots", projectId, region),
    queryFn: () => cinder.listSnapshots(),
    enabled: projectId != null,
    staleTime: STALE,
  });
  return useMemo(() => {
    const options: PickerOption[] = (query.data?.snapshots ?? [])
      .filter((s) => s.status === "available")
      .map((s) => toOption("size", s.id, s.name?.trim() || s.id, s.size));
    const loading = query.isLoading || (projectId != null && query.isPending);
    return toOptions(loading, query.isError, options, () => void query.refetch());
  }, [query, projectId]);
}

/* ------------------------------- clone volume ------------------------------ */

/**
 * Cloneable source candidates: `available` AND `in-use` volumes.
 *
 * Cinder's create_volume API taskflow (`ExtractVolumeRequestTask`) gates
 * `source_volid` on `SRC_VOL_PROCEED_STATUS = ('available', 'in-use')`,
 * driver-independent (upstream: cinder/volume/flows/api/create_volume.py;
 * upstream source; not observed). On a Ceph RBD backend, `create_cloned_volume`
 * clones via a COW snapshot of the live rbd image and needs no exclusive lock,
 * so an attached (`in-use`) volume clones fine too (crash-consistent, not
 * quiesced — a caveat, not a blocker; upstream: cinder/volume/drivers/rbd.py;
 * upstream source; not observed). Any OTHER status (`creating`, `error`,
 * `backing-up`, `attaching`, etc.) is rejected by Cinder before it reaches the
 * driver, so it is correctly excluded here.
 *
 * Deliberately reads `listVolumes()` (ALL statuses) rather than
 * `listAvailableVolumes()` (`status=available` only) — that helper is scoped to
 * the boot-from-existing-volume path, which Nova requires unattached; reusing
 * it here would under-list valid clone sources.
 */
export function toCloneVolumeOptions(volumes: Volume[]): PickerOption[] {
  return volumes
    .filter((v) => v.status === "available" || v.status === "in-use")
    .map((v) => toOption("size", v.id, v.name?.trim() || v.id, v.size, v.volume_type?.trim() || undefined));
}

export function useVolumeClonePicker(): PickerOptions {
  const { projectId, region } = useScope();
  const query = useQuery({
    queryKey: qk.volumePicker.sub("clone-volumes", projectId, region),
    queryFn: () => cinder.listVolumes(),
    enabled: projectId != null,
    staleTime: STALE,
  });
  return useMemo(() => {
    const options = toCloneVolumeOptions(query.data?.volumes ?? []);
    const loading = query.isLoading || (projectId != null && query.isPending);
    return toOptions(loading, query.isError, options, () => void query.refetch());
  }, [query, projectId]);
}

/* ------------------------------- volume types ------------------------------ */

export interface VolumeTypeOption {
  id: string;
  name: string;
  encrypted: boolean;
  /** True for Cinder's default type — seeds the create form's initial pick. */
  isDefault?: boolean;
}

export interface VolumeTypesResult {
  types: VolumeTypeOption[];
  state: PickerState;
  refetch: () => void;
}

/**
 * Project volume types. `encrypted` is derived from the type's extra_specs
 * (`encryption:*` keys present) so the create form can show the LUKS hint
 * honestly per the selected type.
 */
export function useVolumeTypesPicker(): VolumeTypesResult {
  const { projectId, region } = useScope();
  const query = useQuery({
    queryKey: qk.volumePicker.sub("types", projectId, region),
    queryFn: () => cinder.listVolumeTypes(),
    enabled: projectId != null,
    staleTime: STALE,
  });
  const types = useMemo<VolumeTypeOption[]>(
    () =>
      (query.data?.volume_types ?? []).map((t) => ({
        id: t.id,
        name: t.name,
        encrypted: Object.keys(t.extra_specs ?? {}).some((k) =>
          k.startsWith("encryption:"),
        ),
        isDefault: t.is_default,
      })),
    [query.data],
  );
  const loading = query.isLoading || (projectId != null && query.isPending);
  return {
    types,
    state: pickerState(loading, query.isError, types.length),
    refetch: () => void query.refetch(),
  };
}

/* ----------------------------- availability zones -------------------------- */

export interface AZResult {
  zones: string[];
  state: PickerState;
  refetch: () => void;
}

/** Available availability zones (omit Nova-internal `internal` / `nova`). */
export function useVolumeAvailabilityZones(): AZResult {
  const { projectId, region } = useScope();
  const query = useQuery({
    queryKey: qk.volumePicker.sub("azs", projectId, region),
    queryFn: () => listAvailabilityZones(),
    enabled: projectId != null,
    staleTime: STALE,
  });
  const zones = useMemo(
    () =>
      (query.data?.availabilityZoneInfo ?? [])
        .filter(
          (az) =>
            az.zoneState.available &&
            az.zoneName !== "internal" &&
            az.zoneName !== "nova",
        )
        .map((az) => az.zoneName),
    [query.data],
  );
  const loading = query.isLoading || (projectId != null && query.isPending);
  return {
    zones,
    state: pickerState(loading, query.isError, zones.length),
    refetch: () => void query.refetch(),
  };
}

/* --------------------------- block-storage capacity ------------------------ */

export interface StorageCapacity {
  /**
   * GiB still available under the project's block-storage ceiling, or `null`
   * when there is nothing to compare against: the operator set no limit
   * (Cinder's documented `-1` sentinel), or the read has not answered yet, or
   * it failed.
   *
   * `null` is the "say nothing" value on purpose. Every consumer of this hook
   * is ADVISORY — it warns, it never blocks — so an unavailable capacity read
   * must leave the screen exactly as it was, never a spinner, an error or a
   * disabled control. Clamped at 0: a project already over its ceiling has zero
   * left, not a negative amount.
   */
  remainingGb: number | null;
}

/**
 * `limits.absolute` → GiB still allocatable, or `null` for "no answer to give".
 *
 * Exported and pure so the `-1` semantics can be exercised directly: `-1` is
 * Cinder's documented "no limit" sentinel and must never reach arithmetic, or
 * an unlimited project would read as one with a ceiling of minus one and every
 * cluster would look too big. Anything non-finite — an absent field, a value
 * the service should not have sent — is treated identically: say nothing rather
 * than guess.
 */
export function remainingGigabytes(
  absolute: Partial<cinder.CinderAbsoluteLimits> | undefined,
): number | null {
  const max = absolute?.maxTotalVolumeGigabytes;
  if (typeof max !== "number" || !Number.isFinite(max) || max < 0) return null;
  const used = absolute?.totalGigabytesUsed;
  return Math.max(0, max - (typeof used === "number" && Number.isFinite(used) ? used : 0));
}

/**
 * How much block storage the project can still allocate.
 *
 * Reads Cinder `GET /limits` — the project's OWN limits view, the only quota
 * read a non-admin token can make (`os-quota-sets` is admin-only by default
 * policy). See `cinder.getLimits()`.
 */
export function useStorageCapacity(): StorageCapacity {
  const { projectId, region } = useScope();
  const query = useQuery({
    queryKey: qk.volumePicker.sub("capacity", projectId, region),
    queryFn: () => cinder.getLimits(),
    enabled: projectId != null,
    staleTime: STALE,
  });
  return { remainingGb: remainingGigabytes(query.data?.limits?.absolute) };
}
