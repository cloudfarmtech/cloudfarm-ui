"use client";
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import * as magnum from "@/lib/openstack/magnum";
import type { ClusterTemplate } from "@/lib/openstack/magnum";
import { listNetworks, listPorts, listRouters, listSubnets } from "@/lib/openstack/neutron";
import { externallyRoutedSubnetIds } from "@/app/[type]/new/_lib/subnet-reachability";
import { qk } from "@/lib/query-keys";
import { useScope } from "@/hooks/use-overview";
import type { PickerState } from "@/app/[type]/new/_components/create-stubs";

const STALE = 60_000;
const NET_STALE = 5 * 60_000;

function pickerState(isLoading: boolean, isError: boolean, count: number): PickerState {
  if (isLoading) return "loading";
  if (isError) return "error";
  if (count === 0) return "empty";
  return "ready";
}

export interface ClusterTemplatePickerResult {
  templates: ClusterTemplate[];
  state: PickerState;
  refetch: () => void;
}

export function useClusterTemplatePicker(): ClusterTemplatePickerResult {
  const { projectId, region } = useScope();
  const query = useQuery({
    queryKey: qk.k8sPicker("templates", projectId, region),
    queryFn: () => magnum.listClusterTemplates(),
    enabled: projectId != null,
    staleTime: STALE,
  });
  return useMemo(() => {
    const templates = magnum.sortTemplatesNewestFirst(
      (query.data?.clustertemplates ?? []).filter((t) => !t.hidden),
    );
    return {
      templates,
      state: pickerState(query.isLoading || (projectId != null && query.isPending), query.isError, templates.length),
      refetch: () => { void query.refetch(); },
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberate: `refetch` is bound to the observer and stable, and depending on the whole `query` would rebuild this memo on every render
  }, [query.data, query.isLoading, query.isPending, query.isError, projectId]);
}

/* ------------------------------ cluster network --------------------------- */

export interface K8sNetworkOption {
  id: string;
  name: string;
}

export interface K8sSubnetOption {
  id: string;
  label: string;
}

export interface K8sNetworkPickerResult {
  /** Tenant (non-external) networks — feeds the Extra network select. */
  networks: K8sNetworkOption[];
  /** Subnet options grouped by network id — every subnet, reachable or not. */
  subnetsByNetwork: Record<string, K8sSubnetOption[]>;
  /** The same map narrowed to subnets that reach an external gateway. This is
   *  what the existing-network Network + Subnet selects offer: a cluster whose
   *  fixed subnet has no way out cannot finish creating. */
  routedSubnetsByNetwork: Record<string, K8sSubnetOption[]>;
  state: PickerState;
  refetch: () => void;
}

/** Existing-network mode + Extra network select: tenant networks (external ones
 *  filtered out — a cluster's fixed network must be internal) with their subnets
 *  scoped by network id (Neutron GET /v2.0/networks + /v2.0/subnets). Mirrors the
 *  LB VIP picker's shape but keeps networks that have no subnet (the Extra network
 *  select offers them; the existing-network Network select filters them out in the
 *  client).
 *
 *  Also reads routers + ports to derive which subnets reach an external gateway
 *  (`subnet-reachability.ts`). A cluster's fixed subnet MUST have a way out or
 *  the create wedges, so the existing-network selects offer only those. All four
 *  reads feed `state` and `refetch` together: a failed routers/ports read must
 *  surface as an ERROR with a Retry, never as "no reachable network" — that
 *  would tell the operator to go wire a router they may already have. */
export function useK8sNetworkPicker(): K8sNetworkPickerResult {
  const { projectId, region } = useScope();
  const netQuery = useQuery({
    queryKey: qk.k8sPicker("networks", projectId, region),
    queryFn: () => listNetworks(),
    enabled: projectId != null,
    staleTime: NET_STALE,
  });
  const subQuery = useQuery({
    queryKey: qk.k8sPicker("subnets", projectId, region),
    queryFn: () => listSubnets(),
    enabled: projectId != null,
    staleTime: NET_STALE,
  });
  const routerQuery = useQuery({
    queryKey: qk.k8sPicker("routers", projectId, region),
    queryFn: () => listRouters(),
    enabled: projectId != null,
    staleTime: NET_STALE,
  });
  const portQuery = useQuery({
    queryKey: qk.k8sPicker("ports", projectId, region),
    queryFn: () => listPorts(),
    enabled: projectId != null,
    staleTime: NET_STALE,
  });
  return useMemo(() => {
    const reachable = externallyRoutedSubnetIds(
      routerQuery.data?.routers ?? [],
      portQuery.data?.ports ?? [],
    );
    const subnetsByNetwork: Record<string, K8sSubnetOption[]> = {};
    const routedSubnetsByNetwork: Record<string, K8sSubnetOption[]> = {};
    for (const s of subQuery.data?.subnets ?? []) {
      const label = `${s.name?.trim() || s.id} · ${s.cidr}`;
      (subnetsByNetwork[s.network_id] ??= []).push({ id: s.id, label });
      // Reachability is a SUBNET property: one network can hold both a routed
      // and an isolated subnet, so filtering only at network level would still
      // let the bad one be picked.
      if (reachable.has(s.id)) (routedSubnetsByNetwork[s.network_id] ??= []).push({ id: s.id, label });
    }
    const networks: K8sNetworkOption[] = (netQuery.data?.networks ?? [])
      .filter((n) => !n["router:external"])
      .map((n) => ({ id: n.id, name: n.name?.trim() || n.id }));
    const loading =
      netQuery.isLoading ||
      subQuery.isLoading ||
      routerQuery.isLoading ||
      portQuery.isLoading ||
      (projectId != null &&
        (netQuery.isPending || subQuery.isPending || routerQuery.isPending || portQuery.isPending));
    const isError =
      netQuery.isError || subQuery.isError || routerQuery.isError || portQuery.isError;
    return {
      networks,
      subnetsByNetwork,
      routedSubnetsByNetwork,
      state: pickerState(loading, isError, networks.length),
      refetch: () => {
        void netQuery.refetch();
        void subQuery.refetch();
        void routerQuery.refetch();
        void portQuery.refetch();
      },
    };
  }, [netQuery, subQuery, routerQuery, portQuery, projectId]);
}
