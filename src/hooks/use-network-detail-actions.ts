"use client";

/**
 * use-network-detail-actions.ts — maps every Network detail-page dialog submit to
 * its Neutron call as a TRACKED sonner operation (pending → success | error,
 * with Retry), mirroring use-volume-actions / use-network-actions.
 *
 * Transport: all writes go DIRECT to Neutron via the
 * proxy + X-Auth-Token — skyline `/api/v1/*` is read-only and is used for none of
 * these:
 *   - Edit network → PUT  /v2.0/networks/{id}
 *   - Edit tags    → PUT  /v2.0/networks/{id}/tags
 *   - Add subnet   → POST /v2.0/subnets
 *   - Edit subnet  → PUT  /v2.0/subnets/{id}
 *   - Delete subnet→ DELETE /v2.0/subnets/{id}   (409 → honest "ports hold IPs")
 *   - Delete network → ports pre-flight + DELETE /v2.0/networks/{id}, reusing the
 *     LIST runner (`useNetworkDelete`) so the blocking-port rule lives in ONE
 *     place; on success the page navigates back to /networks.
 *
 * On terminal success each mutation invalidates the network-detail query and the
 * ["networks","list"] prefix so both the detail page and the list refresh.
 */

import { useCallback } from "react";
import { useRouter } from "next/navigation";
import type { QueryKey } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";
import * as neutron from "@/lib/openstack/neutron";
import {
  useTrackedMutation,
  opTitle,
  propertyTitle,
  VERBS,
} from "@/lib/notifications";
import { useNetworkDelete } from "@/hooks/use-network-actions";
import type { NetworkRow } from "@/app/[type]/_components/network-config";
import type { NetworkDetailView } from "@/app/[type]/[id]/_components/networks-detail-view";
import { qk } from "@/lib/query-keys";

/* ------------------------------ submit payloads --------------------------- */

export interface EditNetworkValues {
  name: string;
  description: string;
  admin_state_up: boolean;
  mtu: number;
  port_security_enabled: boolean;
  /** admin-only — only applied when the editor is admin. */
  shared?: boolean;
  /** admin-only. */
  external?: boolean;
}

/** A repeatable start→end / destination→nexthop input pair from the dialog. */
export type SubnetPair = [string, string];

export interface AddSubnetValues {
  name: string;
  ip_version: 4 | 6;
  cidr: string;
  gateway_ip: string;
  enable_dhcp: boolean;
  /** Raw comma/space separated nameserver input from the dialog. */
  dns: string;
  /** Allocation pools as raw [start, end] dialog rows (blanks filtered on build). */
  allocationPools: SubnetPair[];
  /** Host routes as raw [destination, nexthop] dialog rows (blanks filtered). */
  hostRoutes: SubnetPair[];
}

export interface EditSubnetValues {
  id: string;
  name: string;
  gateway_ip: string;
  enable_dhcp: boolean;
  dns: string;
  /** Allocation pools as raw [start, end] dialog rows (blanks filtered on build). */
  allocationPools: SubnetPair[];
  /** Host routes as raw [destination, nexthop] dialog rows (blanks filtered). */
  hostRoutes: SubnetPair[];
}

/** Parse the free-text DNS field into a clean nameserver list. */
export function parseDns(dns: string): string[] {
  return dns
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Map dialog [start, end] rows onto Neutron `allocation_pools`. Each side is
 * trimmed and a row is DROPPED unless BOTH sides are non-blank (a half-filled
 * pair is invalid to Neutron). An all-empty input yields `[]` so the caller can
 * omit the key entirely.
 */
export function buildAllocationPools(
  pairs: SubnetPair[],
): Array<{ start: string; end: string }> {
  return pairs
    .map(([start, end]) => [start.trim(), end.trim()] as const)
    .filter(([start, end]) => start !== "" && end !== "")
    .map(([start, end]) => ({ start, end }));
}

/**
 * Map dialog [destination, nexthop] rows onto Neutron `host_routes`. Same
 * trim-and-drop-blank rule as `buildAllocationPools`; an all-empty input yields
 * `[]` so the caller omits the key.
 */
export function buildHostRoutes(
  pairs: SubnetPair[],
): Array<{ destination: string; nexthop: string }> {
  return pairs
    .map(([destination, nexthop]) => [destination.trim(), nexthop.trim()] as const)
    .filter(([destination, nexthop]) => destination !== "" && nexthop !== "")
    .map(([destination, nexthop]) => ({ destination, nexthop }));
}

/* ------------------------------ payload builders -------------------------- */
// Pure, side-effect-free builders extracted from the mutation closures so the
// PUT/POST bodies can be asserted directly.

/**
 * Build the PUT /networks/{id} patch. Admin-only fields (`shared`,
 * `router:external`) are OMITTED unless the editor supplied them — the dialog
 * only sets them in admin mode, so a project user never sends them.
 *
 * With `baseline` (the values the dialog loaded), only the fields that
 * actually changed are sent. A full-object PUT would make a description-only
 * edit carry the MTU and port-security the dialog read when it opened,
 * silently reverting anything another operator changed in between. Comparison
 * is by value, so `false` and `""` are real writes rather than falsy values to
 * skip.
 *
 * Omitting `baseline` keeps the every-field behaviour, for callers with nothing
 * to diff against.
 */
export function buildNetworkPatch(
  v: EditNetworkValues,
  baseline?: EditNetworkValues,
): neutron.UpdateNetworkPatch {
  const patch: neutron.UpdateNetworkPatch = {};
  const changed = <K extends keyof EditNetworkValues>(k: K) =>
    baseline === undefined || v[k] !== baseline[k];

  if (changed("name")) patch.name = v.name;
  if (changed("description")) patch.description = v.description;
  if (changed("admin_state_up")) patch.admin_state_up = v.admin_state_up;
  if (changed("mtu")) patch.mtu = v.mtu;
  if (changed("port_security_enabled")) patch.port_security_enabled = v.port_security_enabled;
  if (v.shared !== undefined && changed("shared")) patch.shared = v.shared;
  if (v.external !== undefined && changed("external")) patch["router:external"] = v.external;
  return patch;
}

/** Build the POST /subnets create body from the Add-subnet dialog values. */
export function buildSubnetCreateBody(
  networkId: string,
  v: AddSubnetValues,
): neutron.CreateSubnetBody {
  const allocation_pools = buildAllocationPools(v.allocationPools);
  const host_routes = buildHostRoutes(v.hostRoutes);
  return {
    network_id: networkId,
    ip_version: v.ip_version,
    cidr: v.cidr,
    name: v.name.trim() || undefined,
    gateway_ip: v.gateway_ip.trim() || undefined,
    enable_dhcp: v.enable_dhcp,
    dns_nameservers: parseDns(v.dns),
    // Omit entirely when empty so an untouched dialog sends no change.
    ...(allocation_pools.length ? { allocation_pools } : {}),
    ...(host_routes.length ? { host_routes } : {}),
  };
}

/**
 * Build the PUT /subnets/{id} patch. `cidr` / `ip_version` are immutable in
 * Neutron and are NEVER part of the patch shape.
 */
export function buildSubnetUpdatePatch(v: EditSubnetValues): neutron.UpdateSubnetPatch {
  return {
    name: v.name.trim() || undefined,
    gateway_ip: v.gateway_ip.trim() || undefined,
    enable_dhcp: v.enable_dhcp,
    dns_nameservers: parseDns(v.dns),
    // ALWAYS sent, unlike the create body. The edit dialog is
    // prefilled from the subnet, so these rows are the subnet's own pools and
    // routes: re-sending them is what stops an unrelated edit from wiping them,
    // and an empty array is a deliberate clear rather than "the dialog never
    // loaded them".
    allocation_pools: buildAllocationPools(v.allocationPools),
    host_routes: buildHostRoutes(v.hostRoutes),
  };
}

const INVALIDATE: QueryKey[] = [qk.networkDetail.all, qk.networks.lists];

/** Map a Neutron error onto an honest message (409 = in-use). */
export function subnetDeleteError(err: unknown): string {
  if (err instanceof ApiError && err.status === 409) {
    return "This subnet still has ports holding IP addresses. Release or delete those ports first, then delete the subnet.";
  }
  if (err instanceof ApiError) return err.message;
  return "The subnet could not be deleted.";
}

/* ---------------------------------- hook ---------------------------------- */

export interface UseNetworkDetailActionsResult {
  editNetwork: (values: EditNetworkValues) => void;
  editTags: (tags: string[]) => void;
  /** Resolves on success, REJECTS on a backend failure, so the
   *  screen can keep the dialog (and everything typed into it) on a rejection. */
  addSubnet: (values: AddSubnetValues) => Promise<void>;
  editSubnet: (values: EditSubnetValues) => Promise<void>;
  deleteSubnet: (row: { id: string; name: string }) => void;
  /** Pre-flight + DELETE the network, then navigate back to /networks on success. */
  deleteNetwork: () => Promise<void>;
  /** True while the network delete fan-out is running. */
  isDeletingNetwork: boolean;
}

export function useNetworkDetailActions(
  view: NetworkDetailView,
): UseNetworkDetailActionsResult {
  const router = useRouter();
  const { runDelete } = useNetworkDelete();
  const networkId = view.id;
  const networkName = view.name;

  /* ---- Edit network (PUT /networks/{id}) ---- */
  // The values the dialog was opened with, so the patch carries
  // only what the user actually changed. Read off the same view the dialog
  // prefills from, which is what makes the comparison meaningful.
  const editBaseline: EditNetworkValues = {
    name: view.name,
    description: view.description,
    admin_state_up: view.adminStateUp,
    mtu: view.mtu,
    port_security_enabled: view.portSecurity,
    shared: view.shared,
    external: view.external,
  };
  // The dialog only sends the admin pair in admin mode; when it does not, there
  // is nothing to diff and the baseline must not fabricate one.
  const editPatchFor = (v: EditNetworkValues) =>
    buildNetworkPatch(v, {
      ...editBaseline,
      shared: v.shared === undefined ? undefined : editBaseline.shared,
      external: v.external === undefined ? undefined : editBaseline.external,
    });
  const editNet = useTrackedMutation<unknown, EditNetworkValues>({
    mutationFn: (v) => neutron.updateNetwork(networkId, editPatchFor(v)),
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.edit, type: "networks", name: networkName }),
      success: () => opTitle("success", { verb: VERBS.edit, type: "networks", name: networkName }),
      failure: () => opTitle("error", { verb: VERBS.edit, type: "networks", name: networkName }),
    },
    resource: { type: "network", id: networkId, name: networkName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  /* ---- Edit tags (PUT /networks/{id}/tags) ---- */
  const editTagsMut = useTrackedMutation<unknown, string[]>({
    mutationFn: (tags) => neutron.replaceNetworkTags(networkId, tags),
    messages: {
      pending: () =>
        propertyTitle("pending", { verb: VERBS.edit, property: "Tags", type: "networks", name: networkName }),
      success: () =>
        propertyTitle("success", { verb: VERBS.edit, property: "Tags", type: "networks", name: networkName }),
      failure: () =>
        propertyTitle("error", { verb: VERBS.edit, property: "Tags", type: "networks", name: networkName }),
    },
    resource: { type: "network", id: networkId, name: networkName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  /* ---- Add subnet (POST /subnets) ---- */
  const addSub = useTrackedMutation<unknown, AddSubnetValues>({
    mutationFn: (v) => neutron.createSubnet(buildSubnetCreateBody(networkId, v)),
    messages: {
      pending: (v) => opTitle("pending", { verb: VERBS.add, type: "subnet", name: v.cidr }),
      success: (_d, v) => opTitle("success", { verb: VERBS.add, type: "subnet", name: v.cidr }),
      failure: (_err, v) => opTitle("error", { verb: VERBS.add, type: "subnet", name: v.cidr }),
    },
    resource: { type: "network", id: networkId, name: networkName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  /* ---- Edit subnet (PUT /subnets/{id}) ---- */
  const editSub = useTrackedMutation<unknown, EditSubnetValues>({
    mutationFn: (v) => neutron.updateSubnet(v.id, buildSubnetUpdatePatch(v)),
    messages: {
      pending: (v) => opTitle("pending", { verb: VERBS.edit, type: "subnet", name: v.name || v.id }),
      success: (_d, v) => opTitle("success", { verb: VERBS.edit, type: "subnet", name: v.name || v.id }),
      failure: (_err, v) => opTitle("error", { verb: VERBS.edit, type: "subnet", name: v.name || v.id }),
    },
    resource: { type: "network", id: networkId, name: networkName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  /* ---- Delete subnet (DELETE /subnets/{id}) — 409 = honest in-use ---- */
  const delSub = useTrackedMutation<void, { id: string; name: string }>({
    mutationFn: (row) => neutron.deleteSubnet(row.id),
    messages: {
      pending: (row) => opTitle("pending", { verb: VERBS.delete, type: "subnet", name: row.name }),
      success: (_d, row) => opTitle("success", { verb: VERBS.delete, type: "subnet", name: row.name }),
      error: (err) => subnetDeleteError(err),
      failure: (_err, row) => opTitle("error", { verb: VERBS.delete, type: "subnet", name: row.name }),
    },
    resource: { type: "network", id: networkId, name: networkName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  /* ---- Delete network (reuse the LIST runner + navigate) ---- */
  const deleteNetwork = useCallback(async () => {
    const row: NetworkRow = {
      id: view.id,
      name: view.name,
      status: view.status,
      admin_state_up: view.adminStateUp,
      subnetCount: view.subnetsCount,
      shared: view.shared,
      external: view.external,
    };
    const results = await runDelete([row]);
    if (results[0]?.outcome === "done") {
      router.push("/networks");
    }
  }, [view, runDelete, router]);

  // A Save that changed nothing builds an EMPTY patch. Firing it would PUT
  // `{"network":{}}`, which Neutron accepts with a 200 and a bumped revision, so the
  // user would get a success toast for a write that did nothing. Skip the request instead; the dialog still closes.
  const editNetwork = (v: EditNetworkValues) => {
    if (Object.keys(editPatchFor(v)).length === 0) return;
    editNet.mutate(v);
  };

  return {
    editNetwork,
    editTags: editTagsMut.mutate,
    // The async variants let the screen close these dialogs on SUCCESS only.
    // A backend rejection (an overlapping CIDR is the common one, since DNS and
    // pools are caught client-side) keeps the dialog open with every field the
    // user typed.
    addSubnet: (v: AddSubnetValues) => addSub.mutateAsync(v).then(() => undefined),
    editSubnet: (v: EditSubnetValues) => editSub.mutateAsync(v).then(() => undefined),
    deleteSubnet: delSub.mutate,
    deleteNetwork,
    isDeletingNetwork: false,
  };
}
