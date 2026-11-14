"use client";

/**
 * use-create-pickers.ts — TanStack Query hooks for the Instance create screen
 * pickers. Each hook calls a direct OpenStack service GET (the clients in
 * src/lib/openstack/) via apiFetch; the server proxy injects X-Auth-Token from
 * the HttpOnly cookie.
 *
 * The hooks call the OpenStack service APIs directly (nova/glance/neutron) — the
 * same pattern as the other data hooks in this codebase (use-boot-sources.ts).
 *
 * All hooks:
 *  - Key on [type, key, projectId, region] via useScope() so switching
 *    project/region re-keys and re-fetches (same pattern as use-vms.ts).
 *  - staleTime: 5 * 60_000 (5 min) — picker lists change infrequently.
 *  - enabled: projectId != null (gate on an active session).
 *
 * selectBootableImages is exported as a pure helper so it can be unit-tested
 * directly without a React/QueryClient wrapper.
 *
 * Excluded from this file (lives in use-boot-sources.ts):
 *  - useBootVolumeOptions  → Cinder volumes via skyline /extension/volumes
 *  - useBootSnapshotOptions → Cinder snapshots via /extension/volume_snapshots
 */

import { useQuery } from "@tanstack/react-query";

import { apiFetch } from "@/lib/api";
import { useScope } from "@/hooks/use-overview";
import {
  listFlavors,
  listKeypairs,
  listAvailabilityZones,
  listServerGroups,
} from "@/lib/openstack/nova";
import { listAllImages, type GlanceImage } from "@/lib/openstack/glance";
import {
  listNetworks,
  listSecurityGroups,
  listPorts,
  listSubnets,
} from "@/lib/openstack/neutron";
import { listVolumeTypes } from "@/lib/openstack/cinder";
import { qk } from "@/lib/query-keys";
import type { FlavorFamily } from "@/app/[type]/new/_lib/flavor-groups";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const STALE = 5 * 60_000;

// ---------------------------------------------------------------------------
// selectBootableImages — pure filter helper (unit-testable without React)
// ---------------------------------------------------------------------------

/**
 * Filter an image list to bootable candidates only:
 *  - status must be "active" (any other status means the image is not ready)
 *  - disk_format must not be "iso" (ISO images cannot be used as a BDM boot
 *    source without special hypervisor/libvirt ISO-boot config that most
 *    deployments do not have — filter them out defensively).
 *
 * Generic over T so callers get back the same object shape they passed in
 * (no fields are dropped), and so pure test fixtures typecheck without having
 * to satisfy every GlanceImage field.
 */
export function selectBootableImages<
  T extends Pick<GlanceImage, "status" | "disk_format">,
>(images: T[]): T[] {
  return images.filter(
    (img) => img.status === "active" && img.disk_format !== "iso",
  );
}

// ---------------------------------------------------------------------------
// Picker hooks
// ---------------------------------------------------------------------------

/** Flavors available in the current project (nova GET /flavors/detail). */
export function useFlavors() {
  const { projectId, region } = useScope();
  return useQuery({
    queryKey: qk.createPicker("flavors", projectId, region),
    queryFn: () => listFlavors(),
    enabled: projectId != null,
    staleTime: STALE,
  });
}

/** skyline setting envelope: `GET /api/v1/setting/{key}`. */
interface SettingResponse<T> {
  key: string;
  value: T;
  hidden?: boolean;
  restart_service?: boolean;
}

/**
 * Flavor-family taxonomy from skyline.
 *
 * Routing note: this is a SKYLINE `/api/v1` read (NOT the OpenStack proxy) —
 * `apiFetch("/setting/flavor_families")` resolves under API_BASE (/api/v1).
 * skyline owns the category taxonomy; `value` is the FlavorFamily list. The
 * grouping helper (`groupFlavors`) matches each flavor's `extra_specs` against
 * each category, falling back to a flat list when families are absent/empty.
 *
 * Any non-200 / malformed / empty response is treated as "no families" → the
 * hook resolves to `[]` so the flavor picker degrades to the honest flat list
 * (no error surface — `useFlavors` owns the picker's loading/empty/error).
 */
export function useFlavorFamilies() {
  const { projectId, region } = useScope();
  return useQuery({
    queryKey: qk.createPicker("flavor-families", projectId, region),
    queryFn: async (): Promise<FlavorFamily[]> => {
      try {
        const res =
          await apiFetch<SettingResponse<FlavorFamily[]>>("/setting/flavor_families");
        return Array.isArray(res?.value) ? res.value : [];
      } catch {
        // No families → flat flavor list. Never block the picker on this read.
        return [];
      }
    },
    enabled: projectId != null,
    staleTime: STALE,
  });
}

/**
 * Bootable Glance images for the current project, every page of them.
 *
 * listAllImages() sends status=active to the server; selectBootableImages
 * applies the secondary ISO filter client-side so the picker never shows
 * disk images that cannot boot a Nova instance via BDM.
 */
export function useImages() {
  const { projectId, region } = useScope();
  return useQuery({
    queryKey: qk.createPicker("images", projectId, region),
    queryFn: async () => {
      const images = await listAllImages({ status: "active" });
      return { images: selectBootableImages(images) };
    },
    enabled: projectId != null,
    staleTime: STALE,
  });
}

/** Project networks visible to the current project (neutron GET /networks). */
export function useNetworks() {
  const { projectId, region } = useScope();
  return useQuery({
    queryKey: qk.createPicker("networks", projectId, region),
    queryFn: () => listNetworks(),
    enabled: projectId != null,
    staleTime: STALE,
  });
}

/** Security groups for the current project (neutron GET /security-groups). */
export function useSecurityGroups() {
  const { projectId, region } = useScope();
  return useQuery({
    queryKey: qk.createPicker("security-groups", projectId, region),
    queryFn: () => listSecurityGroups(),
    enabled: projectId != null,
    staleTime: STALE,
  });
}

/**
 * Key pairs accessible to the current user (nova GET /os-keypairs).
 *
 * Nova wraps each keypair in an extra `{ keypair: Keypair }` envelope. This
 * hook unwraps it so callers see a flat `{ keypairs: Keypair[] }` shape that
 * mirrors the Glance / Neutron list convention.
 */
export function useKeyPairs() {
  const { projectId, region } = useScope();
  return useQuery({
    queryKey: qk.createPicker("keypairs", projectId, region),
    queryFn: async () => {
      const result = await listKeypairs();
      return { keypairs: result.keypairs.map((k) => k.keypair) };
    },
    enabled: projectId != null,
    staleTime: STALE,
  });
}

/**
 * Available availability zones (nova GET /os-availability-zone).
 *
 * Filters to zones whose `zoneState.available` is true and whose name is not
 * "internal" (the internal AZ is Nova-internal and must never be exposed to
 * users — Nova rejects create requests targeting it from tenant projects).
 */
export function useAvailabilityZones() {
  const { projectId, region } = useScope();
  return useQuery({
    queryKey: qk.createPicker("availability-zones", projectId, region),
    queryFn: async () => {
      const result = await listAvailabilityZones();
      return {
        availabilityZones: result.availabilityZoneInfo.filter(
          (az) => az.zoneState.available && az.zoneName !== "internal",
        ),
      };
    },
    enabled: projectId != null,
    staleTime: STALE,
  });
}

/**
 * Volume types available in the current project (cinder GET /types).
 *
 * Used for the boot-volume-type picker in the image boot path. Returns all
 * public volume types. The selected type is display-only on the picker (the
 * Nova BDM does not carry volume_type; this surfaces what Cinder has).
 */
export function useVolumeTypes() {
  const { projectId, region } = useScope();
  return useQuery({
    queryKey: qk.createPicker("volume-types", projectId, region),
    queryFn: () => listVolumeTypes(),
    enabled: projectId != null,
    staleTime: STALE,
  });
}

/** Server groups for the current project (nova GET /os-server-groups). */
export function useServerGroups() {
  const { projectId, region } = useScope();
  return useQuery({
    queryKey: qk.createPicker("server-groups", projectId, region),
    queryFn: () => listServerGroups(),
    enabled: projectId != null,
    staleTime: STALE,
  });
}

/**
 * Neutron ports visible to the current project (neutron GET /ports).
 *
 * No device_owner filter is applied here: device_owner can be `compute:<az>`
 * and varies by AZ — filter by device_id if you need ports already attached to
 * a specific instance.
 */
export function usePorts() {
  const { projectId, region } = useScope();
  return useQuery({
    queryKey: qk.createPicker("ports", projectId, region),
    queryFn: () => listPorts(),
    enabled: projectId != null,
    staleTime: STALE,
  });
}

/**
 * Neutron subnets visible to the current project (neutron GET /subnets).
 *
 * Feeds the port attach-mode rows: `port.fixed_ips[].subnet_id` is joined
 * against this list (keyed by id) to render `subnet (cidr) · <fixed-ip-text>`.
 * On error/empty the join degrades to fixed-IP text only (the port rows stay
 * structured, just without the subnet/cidr prefix).
 */
export function useSubnets() {
  const { projectId, region } = useScope();
  return useQuery({
    queryKey: qk.createPicker("subnets", projectId, region),
    queryFn: () => listSubnets(),
    enabled: projectId != null,
    staleTime: STALE,
  });
}
