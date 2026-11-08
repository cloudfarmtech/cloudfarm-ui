"use client";

/**
 * use-load-balancer-pickers.ts — live TanStack Query hooks feeding the Load
 * Balancer create surface's lookups. All reads go DIRECT to the services via the
 * proxy + X-Auth-Token:
 *   - VIP subnet → Neutron GET /v2.0/subnets
 *   - Provider   → Octavia GET /v2/lbaas/providers   (the master switch)
 *   - Flavor     → Octavia GET /v2/lbaas/flavors     (LB flavor, NOT Nova)
 *   - AZ         → Octavia GET /v2/lbaas/availabilityzones (LB AZ, NOT Nova)
 *
 * Flavors and AZs are deployment-conditional — their Advanced controls render
 * only when the list comes back non-empty (see the create client).
 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { useScope } from "@/hooks/use-overview";
import { listSubnets, listNetworks, listPorts } from "@/lib/openstack/neutron";
import * as octavia from "@/lib/openstack/octavia";
import type { LbProvider } from "@/lib/openstack/octavia";
import type { PickerState } from "@/app/[type]/new/_components/create-stubs";
import { qk } from "@/lib/query-keys";

const STALE = 5 * 60_000;

function pickerState(isLoading: boolean, isError: boolean, count: number): PickerState {
  if (isLoading) return "loading";
  if (isError) return "error";
  if (count === 0) return "empty";
  return "ready";
}

/* --------------------------------- subnets -------------------------------- */

export interface SubnetOption {
  id: string;
  /** Option text — carries the CIDR so the operator picks by range. */
  label: string;
  /** The subnet's own name. The Summary/topology review lines name the
   *  resource rather than repeating its enriched option text. */
  name: string;
  /** The subnet's CIDR as its own fact, not only as part of `label`. The create
   *  form checks a typed VIP address for containment against it — a VIP outside
   *  its subnet gets a 500 wrapping a 400 from Octavia that names no field.
   *  Parsing it back out of `label` would break
   *  on any subnet whose name contains the separator. */
  cidr: string;
}

/* ---------------------------- VIP network + subnet ------------------------ */

export interface NetworkOption {
  id: string;
  name: string;
}

export interface VipNetworkPickerResult {
  /** Networks that have at least one subnet (a VIP needs a subnet). */
  networks: NetworkOption[];
  /** Subnet options grouped by their network id — feeds the dependent Subnet select. */
  subnetsByNetwork: Record<string, SubnetOption[]>;
  state: PickerState;
  refetch: () => void;
}

/** VIP source in Network mode: pick a network, then a subnet within it. The
 *  chosen subnet is what actually flows to `vip_subnet_id`; the network is a
 *  scoping filter (Neutron GET /v2.0/networks + /v2.0/subnets). */
export function useLbVipNetworkPicker(): VipNetworkPickerResult {
  const { projectId, region } = useScope();
  const netQuery = useQuery({
    queryKey: qk.lbPicker("vip-networks", projectId, region),
    queryFn: () => listNetworks(),
    enabled: projectId != null,
    staleTime: STALE,
  });
  const subQuery = useQuery({
    queryKey: qk.lbPicker("vip-subnets", projectId, region),
    queryFn: () => listSubnets(),
    enabled: projectId != null,
    staleTime: STALE,
  });
  return useMemo(() => {
    const subnetsByNetwork: Record<string, SubnetOption[]> = {};
    for (const s of subQuery.data?.subnets ?? []) {
      const name = s.name?.trim() || s.id;
      (subnetsByNetwork[s.network_id] ??= []).push({
        id: s.id,
        label: `${name} · ${s.cidr}`,
        name,
        cidr: s.cidr,
      });
    }
    const networks: NetworkOption[] = (netQuery.data?.networks ?? [])
      .filter((n) => (subnetsByNetwork[n.id]?.length ?? 0) > 0)
      .map((n) => ({ id: n.id, name: n.name?.trim() || n.id }));
    const loading =
      netQuery.isLoading ||
      subQuery.isLoading ||
      (projectId != null && (netQuery.isPending || subQuery.isPending));
    return {
      networks,
      subnetsByNetwork,
      state: pickerState(loading, netQuery.isError || subQuery.isError, networks.length),
      refetch: () => {
        void netQuery.refetch();
        void subQuery.refetch();
      },
    };
  }, [netQuery, subQuery, projectId]);
}

/* -------------------------------- VIP port -------------------------------- */

export interface PortOption {
  id: string;
  /** Option text — carries the first fixed IP so the operator picks by address. */
  label: string;
  /** The port's own name — used by the Summary/topology review lines, which
   *  name the resource rather than repeating its enriched option text. */
  name: string;
}

export interface PortPickerResult {
  options: PortOption[];
  byLabel: Record<string, PortOption>;
  state: PickerState;
  refetch: () => void;
}

/** VIP source in Port mode: attach the VIP to an existing Neutron port. Label
 *  carries the port's first fixed IP so the operator picks by address. */
export function useLbPortPicker(): PortPickerResult {
  const { projectId, region } = useScope();
  const query = useQuery({
    queryKey: qk.lbPicker("vip-ports", projectId, region),
    queryFn: () => listPorts(),
    enabled: projectId != null,
    staleTime: STALE,
  });
  return useMemo(() => {
    const options: PortOption[] = (query.data?.ports ?? []).map((p) => {
      const name = p.name?.trim() || p.id;
      const ip = p.fixed_ips?.[0]?.ip_address;
      return { id: p.id, label: ip ? `${name} · ${ip}` : name, name };
    });
    const byLabel: Record<string, PortOption> = {};
    for (const o of options) byLabel[o.label] = o;
    const loading = query.isLoading || (projectId != null && query.isPending);
    return {
      options,
      byLabel,
      state: pickerState(loading, query.isError, options.length),
      refetch: () => void query.refetch(),
    };
  }, [query, projectId]);
}

/* -------------------------------- providers ------------------------------- */

export interface ProviderPickerResult {
  /** Lowercase API provider names (e.g. "amphora", "ovn"). */
  names: LbProvider[];
  state: PickerState;
  refetch: () => void;
}

/** Deployed provider drivers — the create form's master switch. Unknown driver
 *  names are dropped (the form only models amphora/ovn). */
export function useLbProviderPicker(): ProviderPickerResult {
  const { projectId, region } = useScope();
  const query = useQuery({
    queryKey: qk.lbPicker("providers", projectId, region),
    queryFn: () => octavia.listProviders(),
    enabled: projectId != null,
    staleTime: STALE,
  });
  return useMemo(() => {
    const names = (query.data?.providers ?? [])
      .map((p) => p.name?.toLowerCase())
      .filter((n): n is LbProvider => n === "amphora" || n === "ovn");
    const loading = query.isLoading || (projectId != null && query.isPending);
    return {
      names,
      state: pickerState(loading, query.isError, names.length),
      refetch: () => void query.refetch(),
    };
  }, [query, projectId]);
}

/* --------------------------------- flavors -------------------------------- */

export interface FlavorOption {
  id: string;
  name: string;
}

export interface FlavorPickerResult {
  options: FlavorOption[];
  state: PickerState;
  refetch: () => void;
}

/** Octavia LB flavors (deployment-conditional; often absent single-tenant). */
export function useLbFlavorPicker(): FlavorPickerResult {
  const { projectId, region } = useScope();
  const query = useQuery({
    queryKey: qk.lbPicker("flavors", projectId, region),
    queryFn: () => octavia.listOctaviaFlavors(),
    enabled: projectId != null,
    staleTime: STALE,
  });
  return useMemo(() => {
    const options: FlavorOption[] = (query.data?.flavors ?? [])
      .filter((f) => f.enabled !== false)
      .map((f) => ({ id: f.id, name: f.name?.trim() || f.id }));
    const loading = query.isLoading || (projectId != null && query.isPending);
    return {
      options,
      state: pickerState(loading, query.isError, options.length),
      refetch: () => void query.refetch(),
    };
  }, [query, projectId]);
}

/* ---------------------------- availability zones -------------------------- */

export interface AzPickerResult {
  /** AZ names (the AZ primary key is `name`, no uuid). */
  names: string[];
  state: PickerState;
  refetch: () => void;
}

/** Octavia availability zones (deployment-conditional). */
export function useLbAvailabilityZonePicker(): AzPickerResult {
  const { projectId, region } = useScope();
  const query = useQuery({
    queryKey: qk.lbPicker("azs", projectId, region),
    queryFn: () => octavia.listOctaviaAvailabilityZones(),
    enabled: projectId != null,
    staleTime: STALE,
  });
  return useMemo(() => {
    const names = (query.data?.availability_zones ?? [])
      .filter((z) => z.enabled !== false)
      .map((z) => z.name);
    const loading = query.isLoading || (projectId != null && query.isPending);
    return {
      names,
      state: pickerState(loading, query.isError, names.length),
      refetch: () => void query.refetch(),
    };
  }, [query, projectId]);
}
