"use client";

/**
 * use-server-pickers.ts — live TanStack Query hooks feeding the parameter
 * dialogs on the Instance detail screen (`/servers/[id]`).
 *
 * These differ from `use-create-pickers.ts` in two ways:
 *   1. They are GATED on an `enabled` flag so the detail page issues ZERO picker
 *      GETs until the operator actually opens the matching dialog (the create
 *      screen always needs every picker; the detail screen needs one at a time).
 *   2. They map straight into the dialog-friendly `{ value, label }[]` shape
 *      (`PickerResult`) the dialog `<Select>` renders, plus the loading / empty /
 *      error flags (CONTRIBUTING.md, "Required states") the dialog surfaces inline.
 *
 * All reads go DIRECT to the OpenStack services via the typed clients in
 * `src/lib/openstack/*` (which call `apiFetch` → X-Auth-Token). Keyed on
 * [project, region] via useScope so a project / region switch re-fetches.
 */

import { useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useScope } from "@/hooks/use-overview";
import { flavorListQuery } from "@/hooks/use-flavors";
import { useInlinedPortForwardingCapability } from "@/hooks/use-floating-ips";
import { forwardsPorts } from "@/app/[type]/_components/_lib/fip-logic";
import { listAllImages } from "@/lib/openstack/glance";
import {
  listNetworks,
  listPorts,
  listSubnets,
  listFloatingIps,
  listSecurityGroups,
  type FloatingIpPortForwarding,
} from "@/lib/openstack/neutron";
import { listAvailableVolumes } from "@/lib/openstack/cinder";
import { fetchServerDirectory } from "@/lib/server-directory";
import { qk } from "@/lib/query-keys";
import type { PickerState } from "@/lib/async-state";

const STALE = 60_000;

/** A single dialog `<Select>` option — value (id sent to the API) + label. */
export interface PickerOption {
  value: string;
  label: string;
  /** Optional optgroup label (unused for live lists, kept for parity). */
  group?: string;
  /**
   * Rendered but NOT selectable (native `<option disabled>`). Used by the Resize
   * picker to keep an undersized-root-disk flavor visible yet un-pickable.
   */
  disabled?: boolean;
  /**
   * Glance `min_disk` (GB) — the minimum root-disk size the image needs. The
   * Rebuild picker compares this against the instance's boot volume to gate
   * compatibility; 0 means "no minimum". Only carried for the
   * image picker (absent / undefined on non-image lists).
   */
  minDisk?: number;
  /**
   * Why a `disabled` option is closed — surfaced on the option itself.
   * Only the Resize picker sets this (an undersized root disk); absent when the
   * option is not disabled.
   */
  disabledReason?: string;
  /**
   * The subnet's CIDR — carried on the subnet picker's own options (the Fixed IP
   * guard needs it) rather than parsed back out of the "name (cidr)" label. Only the
   * subnet picker sets this.
   */
  cidr?: string;
  /**
   * This port's own fixed IPs — carried as data (the already-taken-fixed-IP
   * filter needs them) rather than parsed back out of the "name · ip, ip" label. Only
   * the server-port picker sets this; empty for a port with no fixed IP (`portLabel`'s
   * "no fixed IP" case).
   */
  fixedIps?: string[];
}

/** A picker's resolved state for one dialog field (loading / empty / error surfaces). */
export interface PickerResult {
  options: PickerOption[];
  isLoading: boolean;
  isError: boolean;
  isEmpty: boolean;
}

/** Security-group transfer rows: [name, summary] tuples + state. */
export interface SgPickerResult {
  groups: Array<[string, string]>;
  isLoading: boolean;
  isError: boolean;
  isEmpty: boolean;
}

/* ─── pure mappers (extracted from the useMemo bodies) ─────────────────────────
 * Each is the EXACT projection its hook applies to a live list — testing these
 * directly exercises the same transform the dialog `<Select>` renders, with no
 * React / QueryClient / network (mirrors toRegionOptions / selectBootableImages).
 * The hooks below call straight into them so there is one implementation. */

/**
 * MB → GB display string: whole number when the GB value is exact, one decimal
 * otherwise (mirrors `ramGiB` in `_lib/flavor-format.ts`, just with a "GB" suffix
 * instead of "GiB" — the picker labels use "GB"). `Math.round` would round a
 * sub-1GB flavor (e.g. 512 MB) up to a whole "1 GB", masking a real 2x RAM
 * difference from a 1024 MB flavor.
 */
function ramGb(mib: number): string {
  const g = mib / 1024;
  return (Number.isInteger(g) ? String(g) : g.toFixed(1)) + " GB";
}

/** Resize flavors: sorted by vCPU, labelled "name · N vCPU / M GB". */
export function toFlavorOptions(
  flavors: ReadonlyArray<{ id: string; name: string; vcpus: number; ram: number }>,
): PickerOption[] {
  return [...flavors]
    .sort((a, b) => a.vcpus - b.vcpus)
    .map((f) => ({
      value: f.id,
      label: `${f.name} · ${f.vcpus} vCPU / ${ramGb(f.ram)}`,
    }));
}

/** The current flavor's identity + root-disk, for the Resize picker guard. */
export interface CurrentFlavor {
  id?: string | null;
  name?: string | null;
  /** Root disk in GiB. 0 = boot-from-volume (root on a volume, unconstrained). */
  disk?: number | null;
}

/**
 * Resize target flavors. Same sort/label as `toFlavorOptions`, plus:
 *  - EXCLUDE the current flavor (by id, falling back to name) — resizing to the
 *    same flavor is a no-op Nova rejects.
 *  - DISABLE an undersized root disk: `disk > 0 && disk < current.disk`. Nova
 *    hard-rejects a smaller root disk. `disk === 0` is a boot-from-volume flavor
 *    (root on a volume, unconstrained) → NEVER undersized, always selectable.
 *    RAM/vCPU decreases are NOT blocked (Nova allows them).
 */
export function toResizeFlavorOptions(
  flavors: ReadonlyArray<{ id: string; name: string; vcpus: number; ram: number; disk: number }>,
  current: CurrentFlavor,
): PickerOption[] {
  return [...flavors]
    .filter((f) => {
      if (current.id != null && f.id === current.id) return false;
      if (current.name != null && f.name === current.name) return false;
      return true;
    })
    .sort((a, b) => a.vcpus - b.vcpus)
    .map((f) => {
      const disabled = f.disk > 0 && current.disk != null && f.disk < current.disk;
      return {
        value: f.id,
        label: `${f.name} · ${f.vcpus} vCPU / ${ramGb(f.ram)}`,
        disabled,
        disabledReason: disabled
          ? `Needs a root disk of at least ${current.disk} GB — this flavor has ${f.disk} GB`
          : undefined,
      };
    });
}

/**
 * Glance images: id → {value, label, minDisk}. Label falls back to the id;
 * `minDisk` carries Glance `min_disk` (GB, 0 = no minimum) for the Rebuild
 * picker's boot-volume compatibility check.
 */
export function toImageOptions(
  images: ReadonlyArray<{ id: string; name?: string | null; min_disk?: number | null }>,
): PickerOption[] {
  return images.map((i) => ({
    value: i.id,
    label: i.name || i.id,
    minDisk: i.min_disk ?? 0,
  }));
}

/** Project networks: id → {value, label}, label falling back to the id. */
export function toNetworkOptions(
  networks: ReadonlyArray<{ id: string; name?: string | null }>,
): PickerOption[] {
  return networks.map((n) => ({ value: n.id, label: n.name || n.id }));
}

/** External networks ONLY (router:external) — the allocate-new FIP source. */
export function toExternalNetworkOptions(
  networks: ReadonlyArray<{ id: string; name?: string | null; "router:external"?: boolean }>,
): PickerOption[] {
  return networks
    .filter((n) => n["router:external"])
    .map((n) => ({ value: n.id, label: n.name || n.id }));
}

/** A network's subnets: id → {value, label "name (cidr)", cidr}. `cidr` rides
 *  alongside the label (not parsed back out of it) for the attach-interface
 *  Fixed IP guard, which needs the chosen subnet's CIDR to check the address
 *  against. */
export function toSubnetOptions(
  subnets: ReadonlyArray<{ id: string; name?: string | null; cidr: string }>,
): PickerOption[] {
  return subnets.map((s) => ({
    value: s.id,
    label: `${s.name?.trim() || s.id.slice(0, 8)} (${s.cidr})`,
    cidr: s.cidr,
  }));
}

function portLabel(p: { id: string; name?: string | null; fixed_ips: ReadonlyArray<{ ip_address: string }> }): string {
  const ips = p.fixed_ips.map((f) => f.ip_address).join(", ");
  return `${p.name?.trim() || p.id.slice(0, 8)} · ${ips || "no fixed IP"}`;
}

/** Unbound ports (device_id falsy) — the attach-interface "existing port" set. */
export function toUnboundPortOptions(
  ports: ReadonlyArray<{ id: string; name?: string | null; device_id?: string | null; fixed_ips: ReadonlyArray<{ ip_address: string }> }>,
): PickerOption[] {
  return ports.filter((p) => !p.device_id).map((p) => ({ value: p.id, label: portLabel(p) }));
}

/** The instance's OWN ports (already device_id-filtered upstream) → options.
 *  `fixedIps` rides alongside the label (the already-taken-fixed-IP filter
 *  needs the port's own addresses as data). */
export function toServerPortOptions(
  ports: ReadonlyArray<{ id: string; name?: string | null; fixed_ips: ReadonlyArray<{ ip_address: string }> }>,
): PickerOption[] {
  return ports.map((p) => ({
    value: p.id,
    label: portLabel(p),
    fixedIps: p.fixed_ips.map((f) => f.ip_address),
  }));
}

/** Attachable volumes — label "name (N GB)" (the caller scopes to available). */
export function toVolumeOptions(
  volumes: ReadonlyArray<{ id: string; name?: string | null; size: number }>,
): PickerOption[] {
  return volumes.map((v) => ({
    value: v.id,
    label: `${v.name?.trim() || v.id.slice(0, 8)} (${v.size} GB)`,
  }));
}

/**
 * The associate candidates: floating IPs holding no port. A forwarding address
 * holds no port either, yet Neutron refuses to associate it, so where
 * `forwardingsKnown` (`expose-port-forwarding-in-fip` is enabled) the inlined
 * `port_forwardings` leave it out and the survivors read "(available)". Where
 * the cloud cannot report forwardings, a free-looking address may still forward
 * ports, so every portless address is offered under its bare address.
 */
export function toAvailableFloatingIpOptions(
  fips: ReadonlyArray<{
    id: string;
    floating_ip_address: string;
    port_id?: string | null;
    port_forwardings?: ReadonlyArray<Partial<FloatingIpPortForwarding>> | null;
  }>,
  forwardingsKnown: boolean,
): PickerOption[] {
  return fips
    .filter((f) => !f.port_id && !(forwardingsKnown && forwardsPorts(f.port_forwardings)))
    .map((f) => ({
      value: f.id,
      label: forwardingsKnown ? `${f.floating_ip_address} (available)` : f.floating_ip_address,
    }));
}

/** Security-group transfer rows: [name, "N rule(s)"] keyed by NAME (Nova by-name). */
export function toSecurityGroupRows(
  groups: ReadonlyArray<{ name: string; security_group_rules?: ReadonlyArray<unknown> | null }>,
): Array<[string, string]> {
  return groups.map((g) => {
    const n = g.security_group_rules?.length ?? 0;
    return [g.name, `${n} rule${n === 1 ? "" : "s"}`] as [string, string];
  });
}

function toResult(
  options: PickerOption[],
  q: { isLoading: boolean; isPending: boolean; isError: boolean; isSuccess: boolean },
  enabled: boolean,
): PickerResult {
  return {
    options,
    isLoading: enabled && (q.isLoading || q.isPending),
    isError: q.isError,
    isEmpty: q.isSuccess && options.length === 0,
  };
}

/**
 * Resize target flavors. When `current` is given (the resize dialog), the list
 * excludes the current flavor and disables undersized-root-disk candidates;
 * otherwise it is the plain sorted flavor list.
 */
export function usePickerFlavors(enabled: boolean, current?: CurrentFlavor): PickerResult {
  const { projectId, region } = useScope();
  const on = enabled && projectId != null;
  // The same entry as `useFlavorList`, which the instance detail page already
  // holds for its flavor dialog — opening Resize reuses that read. This
  // observer keeps the default `refetchOnMount`, so a fresh entry is not
  // re-read when the dialog opens.
  const query = useQuery({
    ...flavorListQuery(projectId, region),
    enabled: on,
    staleTime: STALE,
  });
  const curId = current?.id ?? null;
  const curName = current?.name ?? null;
  const curDisk = current?.disk ?? null;
  const options = useMemo<PickerOption[]>(
    () =>
      current
        ? toResizeFlavorOptions(query.data ?? [], {
            id: curId,
            name: curName,
            disk: curDisk,
          })
        : toFlavorOptions(query.data ?? []),
    // Primitive deps keep the memo stable across the `current` object's identity.
    [query.data, current, curId, curName, curDisk],
  );
  return toResult(options, query, on);
}

/** Active Glance images — used by the Rescue (and Rebuild) image pickers. */
export function usePickerImages(enabled: boolean): PickerResult {
  const { projectId, region } = useScope();
  const on = enabled && projectId != null;
  const query = useQuery({
    queryKey: qk.serverPicker.sub("images", projectId, region),
    enabled: on,
    staleTime: STALE,
    queryFn: () => listAllImages({ status: "active" }),
  });
  const options = useMemo<PickerOption[]>(
    () => toImageOptions(query.data ?? []),
    [query.data],
  );
  return toResult(options, query, on);
}

/** Project networks — used by Attach interface (network mode). */
export function usePickerNetworks(enabled: boolean): PickerResult {
  const { projectId, region } = useScope();
  const on = enabled && projectId != null;
  const query = useQuery({
    queryKey: qk.serverPicker.sub("networks", projectId, region),
    enabled: on,
    staleTime: STALE,
    queryFn: () => listNetworks(),
  });
  const options = useMemo<PickerOption[]>(
    () => toNetworkOptions(query.data?.networks ?? []),
    [query.data],
  );
  return toResult(options, query, on);
}

/** External networks — the floating_network_id source for "allocate new" FIP. */
export function usePickerExternalNetworks(enabled: boolean): PickerResult {
  const { projectId, region } = useScope();
  const on = enabled && projectId != null;
  const query = useQuery({
    queryKey: qk.serverPicker.sub("ext-networks", projectId, region),
    enabled: on,
    staleTime: STALE,
    queryFn: () => listNetworks(),
  });
  const options = useMemo<PickerOption[]>(
    () => toExternalNetworkOptions(query.data?.networks ?? []),
    [query.data],
  );
  return toResult(options, query, on);
}

/**
 * Subnets of a single network — feeds the attach-interface "Subnet" select and
 * the assign-floating-IP "External subnet" select. Keyed on `networkId`, so the
 * component re-fetches when the chosen (external) network changes; gated until a
 * network is actually selected. The "Any subnet" sentinel is prepended by the
 * component (not here) so the raw list / count stays honest (≤1 subnet → the
 * attach dialog auto-collapses the field).
 */
export function usePickerSubnets(networkId: string, enabled: boolean): PickerResult {
  const { projectId, region } = useScope();
  const on = enabled && projectId != null && Boolean(networkId);
  const query = useQuery({
    queryKey: qk.serverPicker.sub("subnets", projectId, region, networkId),
    enabled: on,
    staleTime: STALE,
    queryFn: () => listSubnets({ network_id: networkId }),
  });
  const options = useMemo<PickerOption[]>(
    () => toSubnetOptions(query.data?.subnets ?? []),
    [query.data],
  );
  return toResult(options, query, on);
}

/**
 * Unbound ports (device_id === "") — the candidate ports for Attach interface
 * in "Existing port" mode. A port already bound to an instance cannot be
 * re-attached, so only free ports are offered.
 */
export function usePickerUnboundPorts(enabled: boolean): PickerResult {
  const { projectId, region } = useScope();
  const on = enabled && projectId != null;
  const query = useQuery({
    queryKey: qk.serverPicker.sub("unbound-ports", projectId, region),
    enabled: on,
    staleTime: STALE,
    queryFn: () => listPorts(),
  });
  const options = useMemo<PickerOption[]>(
    () => toUnboundPortOptions(query.data?.ports ?? []),
    [query.data],
  );
  return toResult(options, query, on);
}

/**
 * The instance's OWN ports — the target a floating IP binds to. Resolved via
 * Neutron ports filtered by device_id.
 */
export function usePickerServerPorts(id: string, enabled: boolean): PickerResult {
  const { projectId, region } = useScope();
  const on = enabled && projectId != null && Boolean(id);
  const query = useQuery({
    queryKey: qk.serverPicker.sub("server-ports", projectId, region, id),
    enabled: on,
    staleTime: STALE,
    queryFn: () => listPorts({ device_id: id }),
  });
  const options = useMemo<PickerOption[]>(
    () => toServerPortOptions(query.data?.ports ?? []),
    [query.data],
  );
  return toResult(options, query, on);
}

/** Cinder volumes in `available` state — the only attachable candidates. */
export function usePickerAvailableVolumes(enabled: boolean): PickerResult {
  const { projectId, region } = useScope();
  const on = enabled && projectId != null;
  const query = useQuery({
    queryKey: qk.serverPicker.sub("available-volumes", projectId, region),
    enabled: on,
    staleTime: STALE,
    queryFn: () => listAvailableVolumes(),
  });
  const options = useMemo<PickerOption[]>(
    () => toVolumeOptions(query.data?.volumes ?? []),
    [query.data],
  );
  return toResult(options, query, on);
}

/** Unassociated, non-forwarding floating IPs — the associate candidates. */
export function usePickerAvailableFloatingIps(enabled: boolean): PickerResult {
  const { projectId, region } = useScope();
  const forwardingsKnown = useInlinedPortForwardingCapability();
  const on = enabled && projectId != null;
  const query = useQuery({
    queryKey: qk.serverPicker.sub("available-fips", projectId, region),
    enabled: on,
    staleTime: STALE,
    queryFn: () => listFloatingIps(),
  });
  const options = useMemo<PickerOption[]>(
    () => toAvailableFloatingIpOptions(query.data?.floatingips ?? [], forwardingsKnown),
    [query.data, forwardingsKnown],
  );
  return toResult(options, query, on);
}

/**
 * Project security groups for the Manage-security-groups transfer list. Returns
 * [name, summary] tuples (summary = rule count) keyed by the group NAME, since
 * Nova add/removeSecurityGroup operate by name, not id.
 */
export function usePickerSecurityGroups(enabled: boolean): SgPickerResult {
  const { projectId, region } = useScope();
  const on = enabled && projectId != null;
  const query = useQuery({
    queryKey: qk.serverPicker.sub("security-groups", projectId, region),
    enabled: on,
    staleTime: STALE,
    queryFn: () => listSecurityGroups(),
  });
  const groups = useMemo<Array<[string, string]>>(
    () => toSecurityGroupRows(query.data?.security_groups ?? []),
    [query.data],
  );
  return {
    groups,
    isLoading: on && (query.isLoading || query.isPending),
    isError: query.isError,
    isEmpty: query.isSuccess && groups.length === 0,
  };
}

/* ─── AttachPortDialog's instance picker ────────────────────────────────────
 * Unlike the pickers above, AttachPortDialog's `<PickerSurface>` consumes a
 * `{ options, state, refetch }` shape (a single PickerState, not the
 * isLoading/isError/isEmpty triad above), so this keeps its OWN option/result
 * types rather than reusing `PickerOption`/`PickerResult`/`toResult` — the
 * shapes are not interchangeable. */

/** A single AttachPortDialog picker option — id (sent to the API) + label. */
export interface AttachPickerOption {
  id: string;
  label: string;
}

/** AttachPortDialog picker state — consumed directly by `<PickerSurface>`. */
export interface AttachPickerResult {
  options: AttachPickerOption[];
  state: PickerState;
  refetch: () => void;
}

/** Map a live query's flags + option count onto a PickerState. */
function attachPickerState(isError: boolean, isLoading: boolean, count: number): PickerState {
  if (isError) return "error";
  if (isLoading) return "loading";
  if (count === 0) return "empty";
  return "ready";
}

/**
 * Attachable instances — Nova `GET /servers`, scoped by project +
 * region. Feeds AttachPortDialog's "Instance" target picker. AttachPortDialog
 * is rendered ONLY while attaching (mounted conditionally by its controller),
 * so — unlike the `enabled`-gated pickers above — this gates purely on
 * `projectId != null`; there is no `open` param.
 */
export function usePickerAttachInstances(): AttachPickerResult {
  const { projectId, region } = useScope();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: qk.serverPicker.sub("ports-attach", projectId, region),
    queryFn: () => fetchServerDirectory(queryClient, { projectId, region }),
    enabled: projectId != null,
    staleTime: 5 * 60_000,
  });
  const options = useMemo<AttachPickerOption[]>(
    () => (query.data?.servers ?? []).map((s) => ({ id: s.id, label: s.name?.trim() || s.id })),
    [query.data],
  );
  return {
    options,
    state: attachPickerState(query.isError, query.isPending, options.length),
    refetch: () => void query.refetch(),
  };
}
