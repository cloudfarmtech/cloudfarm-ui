"use client";

/**
 * use-router-detail-actions.ts — maps every Router detail-page dialog/action submit
 * to its Neutron call as a TRACKED sonner operation (pending → success | error,
 * with Retry), mirroring use-network-detail-actions.
 *
 * Transport: all writes go DIRECT to Neutron via the
 * proxy + X-Auth-Token — skyline `/api/v1/*` is read-only:
 *   - Edit router        → PUT  /v2.0/routers/{id}
 *   - Edit tags          → PUT  /v2.0/routers/{id}/tags
 *   - Set/Change gateway → PUT  /v2.0/routers/{id}  (external_gateway_info object)
 *   - Toggle SNAT        → PUT  /v2.0/routers/{id}  (external_gateway_info.enable_snat)
 *   - Clear gateway      → PUT  /v2.0/routers/{id}  (external_gateway_info = null)
 *   - Add interface      → PUT  /v2.0/routers/{id}/add_router_interface    {subnet_id}
 *   - Remove interface   → PUT  /v2.0/routers/{id}/remove_router_interface {port_id}
 *   - Add route          → PUT  /v2.0/routers/{id}/add_extraroutes    (atomic)
 *   - Remove route       → PUT  /v2.0/routers/{id}/remove_extraroutes (atomic)
 *   - Delete router      → DELETE /v2.0/routers/{id}, reusing the LIST runner
 *     (`useRouterDelete`) so the blocking rule lives in ONE place; on success the
 *     page navigates back to /routers.
 *
 * On terminal success each mutation invalidates the router-detail query and the
 * ["routers","list"] prefix so both the detail page and the list refresh.
 */

import { useCallback } from "react";
import { useRouter } from "next/navigation";
import type { QueryKey } from "@tanstack/react-query";

import * as neutron from "@/lib/openstack/neutron";
import {
  useTrackedMutation,
  opTitle,
  propertyTitle,
  VERBS,
} from "@/lib/notifications";
import { useRouterDelete } from "@/hooks/use-router-actions";
import type {
  RouterRow,
  RouterInterface,
  RouterStaticRoute,
} from "@/app/[type]/_components/router-config";
import type { RouterDetailView } from "@/app/[type]/[id]/_components/routers-detail-view";
import { qk } from "@/lib/query-keys";

/* ------------------------------ submit payloads --------------------------- */

export interface EditRouterValues {
  name: string;
  description: string;
  adminStateUp: boolean;
}

/** Gateway dialog values (Set / Change / Edit fixed IPs). */
export interface GatewayValues {
  networkId: string;
  /**
   * SNAT is admin-only in Neutron (policy
   * `update_router:external_gateway_info:enable_snat` = `rule:admin_only`).
   * Leave `undefined` for non-admins so it is omitted from the request — the
   * parent gateway rule allows members, so omitting it lets members still
   * change the gateway/fixed-IPs without a 403.
   */
  enableSnat?: boolean;
  /** External fixed IPs (already parsed to a clean list; [] = auto-assign). */
  externalFixedIps: string[];
}

/* ------------------------------ payload builders -------------------------- */
// Pure, side-effect-free builders extracted from the mutation closures so the
// PUT bodies can be asserted directly.

/** Parse the comma/space-separated external-fixed-IPs field into a clean list. */
export function parseFixedIps(raw: string): string[] {
  return raw
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Build the `external_gateway_info` object from gateway-dialog values. External
 *  fixed IPs are sent as `{ ip_address }` (Neutron infers the subnet); omitted
 *  entirely when the list is empty (auto-assign). Pure. */
export function buildGatewayInfo(v: GatewayValues): neutron.ExternalGatewayInfo {
  const info: neutron.ExternalGatewayInfo = {
    network_id: v.networkId,
  };
  // enable_snat is admin-only — include it only when a value was supplied
  // (admins). Omitting it for members avoids the admin_only policy 403.
  if (v.enableSnat !== undefined) info.enable_snat = v.enableSnat;
  if (v.externalFixedIps.length) {
    info.external_fixed_ips = v.externalFixedIps.map((ip) => ({ ip_address: ip }));
  }
  return info;
}

/** Build the router PUT patch for the Edit-router dialog. Pure. */
export function buildRouterPatch(v: EditRouterValues): neutron.UpdateRouterPatch {
  return {
    name: v.name.trim() || undefined,
    description: v.description === "—" ? "" : v.description,
    admin_state_up: v.adminStateUp,
  };
}

const INVALIDATE: QueryKey[] = [qk.routerDetail.all, qk.routers.lists];

/* ---------------------------------- hook ---------------------------------- */

export interface UseRouterDetailActionsResult {
  editRouter: (values: EditRouterValues) => void;
  editTags: (tags: string[]) => void;
  setGateway: (values: GatewayValues) => void;
  toggleSnat: () => void;
  clearGateway: () => void;
  addInterface: (subnetId: string) => void;
  /** Awaitable form of `addInterface` — resolves on success, REJECTS with the
   *  Neutron fault. Lets the Add-interface dialog stay open and show the fault
   *  inline instead of closing optimistically and losing the operator's pick
   *  (the toast still tracks the operation either way). */
  addInterfaceAsync: (subnetId: string) => Promise<unknown>;
  removeInterface: (iface: RouterInterface) => void;
  addRoute: (route: RouterStaticRoute) => void;
  /** Awaitable form of `addRoute` — see `addInterfaceAsync`. */
  addRouteAsync: (route: RouterStaticRoute) => Promise<unknown>;
  removeRoute: (route: RouterStaticRoute) => void;
  /** Pre-flight-gated DELETE, then navigate back to /routers on success. */
  deleteRouter: () => Promise<void>;
}

export function useRouterDetailActions(
  view: RouterDetailView,
): UseRouterDetailActionsResult {
  const router = useRouter();
  const { runDelete } = useRouterDelete();
  const routerId = view.uid;
  const routerName = view.name;

  /* ---- Edit router (PUT /routers/{id}) ---- */
  const editRouterMut = useTrackedMutation<unknown, EditRouterValues>({
    mutationFn: (v) => neutron.updateRouter(routerId, buildRouterPatch(v)),
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.edit, type: "routers", name: routerName }),
      success: () => opTitle("success", { verb: VERBS.edit, type: "routers", name: routerName }),
      failure: () => opTitle("error", { verb: VERBS.edit, type: "routers", name: routerName }),
    },
    resource: { type: "routers", id: routerId, name: routerName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  /* ---- Edit tags (PUT /routers/{id}/tags) ---- */
  const editTagsMut = useTrackedMutation<unknown, string[]>({
    mutationFn: (tags) => neutron.replaceRouterTags(routerId, tags),
    messages: {
      pending: () => propertyTitle("pending", { verb: VERBS.edit, property: "Tags", type: "routers", name: routerName }),
      success: () => propertyTitle("success", { verb: VERBS.edit, property: "Tags", type: "routers", name: routerName }),
      failure: () => propertyTitle("error", { verb: VERBS.edit, property: "Tags", type: "routers", name: routerName }),
    },
    resource: { type: "routers", id: routerId, name: routerName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  /* ---- Set / Change gateway / Edit fixed IPs (PUT external_gateway_info) ---- */
  const setGatewayMut = useTrackedMutation<unknown, GatewayValues>({
    mutationFn: (v) =>
      neutron.updateRouter(routerId, { external_gateway_info: buildGatewayInfo(v) }),
    messages: {
      pending: () => propertyTitle("pending", { verb: VERBS.update, property: "Gateway", type: "routers", name: routerName }),
      success: () => propertyTitle("success", { verb: VERBS.update, property: "Gateway", type: "routers", name: routerName }),
      failure: () => propertyTitle("error", { verb: VERBS.update, property: "Gateway", type: "routers", name: routerName }),
    },
    resource: { type: "routers", id: routerId, name: routerName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  /* ---- Toggle SNAT (PUT external_gateway_info.enable_snat) ---- */
  const toggleSnatMut = useTrackedMutation<unknown, void>({
    mutationFn: () => {
      const gw = view.gateway;
      if (!gw) throw new Error("No external gateway is set.");
      return neutron.updateRouter(routerId, {
        external_gateway_info: buildGatewayInfo({
          networkId: gw.networkId,
          enableSnat: !gw.snat,
          externalFixedIps: gw.fixedIps,
        }),
      });
    },
    messages: {
      pending: () => propertyTitle("pending", { verb: VERBS.update, property: "SNAT", type: "routers", name: routerName }),
      success: () => propertyTitle("success", { verb: VERBS.update, property: "SNAT", type: "routers", name: routerName }),
      failure: () => propertyTitle("error", { verb: VERBS.update, property: "SNAT", type: "routers", name: routerName }),
    },
    resource: { type: "routers", id: routerId, name: routerName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  /* ---- Clear gateway (PUT external_gateway_info: null) ---- */
  const clearGatewayMut = useTrackedMutation<unknown, void>({
    mutationFn: () => neutron.updateRouter(routerId, { external_gateway_info: null }),
    messages: {
      pending: () => propertyTitle("pending", { verb: VERBS.delete, property: "Gateway", type: "routers", name: routerName }),
      success: () => propertyTitle("success", { verb: VERBS.delete, property: "Gateway", type: "routers", name: routerName }),
      failure: () => propertyTitle("error", { verb: VERBS.delete, property: "Gateway", type: "routers", name: routerName }),
    },
    resource: { type: "routers", id: routerId, name: routerName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  /* ---- Add interface (PUT add_router_interface) ---- */
  const addIfaceMut = useTrackedMutation<unknown, string>({
    mutationFn: (subnetId) => neutron.addRouterInterface(routerId, { subnet_id: subnetId }),
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.attach, type: "interface", connector: "to", targetType: "routers", targetName: routerName }),
      success: () => opTitle("success", { verb: VERBS.attach, type: "interface", connector: "to", targetType: "routers", targetName: routerName }),
      failure: () => opTitle("error", { verb: VERBS.attach, type: "interface", connector: "to", targetType: "routers", targetName: routerName }),
    },
    resource: { type: "routers", id: routerId, name: routerName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  /* ---- Remove interface (PUT remove_router_interface) ---- */
  const removeIfaceMut = useTrackedMutation<unknown, RouterInterface>({
    mutationFn: (iface) => neutron.removeRouterInterface(routerId, { port_id: iface.portId }),
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.remove, type: "interface", connector: "from", targetType: "routers", targetName: routerName }),
      success: () => opTitle("success", { verb: VERBS.remove, type: "interface", connector: "from", targetType: "routers", targetName: routerName }),
      failure: () => opTitle("error", { verb: VERBS.remove, type: "interface", connector: "from", targetType: "routers", targetName: routerName }),
    },
    resource: { type: "routers", id: routerId, name: routerName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  /* ---- Add route (atomic PUT add_extraroutes) ---- */
  const addRouteMut = useTrackedMutation<unknown, RouterStaticRoute>({
    mutationFn: (route) =>
      neutron.addExtraRoutes(routerId, [{ destination: route.destination, nexthop: route.nextHop }]),
    messages: {
      pending: (route) => opTitle("pending", { verb: VERBS.add, type: "Route", name: route.destination }),
      success: (_d, route) => opTitle("success", { verb: VERBS.add, type: "Route", name: route.destination }),
      failure: (_err, route) => opTitle("error", { verb: VERBS.add, type: "Route", name: route.destination }),
    },
    resource: { type: "routers", id: routerId, name: routerName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  /* ---- Remove route (atomic PUT remove_extraroutes) ---- */
  const removeRouteMut = useTrackedMutation<unknown, RouterStaticRoute>({
    mutationFn: (route) =>
      neutron.removeExtraRoutes(routerId, [{ destination: route.destination, nexthop: route.nextHop }]),
    messages: {
      pending: (route) => opTitle("pending", { verb: VERBS.delete, type: "Route", name: route.destination }),
      success: (_d, route) => opTitle("success", { verb: VERBS.delete, type: "Route", name: route.destination }),
      failure: (_err, route) => opTitle("error", { verb: VERBS.delete, type: "Route", name: route.destination }),
    },
    resource: { type: "routers", id: routerId, name: routerName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  /* ---- Delete router (reuse the LIST runner + navigate) ---- */
  const deleteRouter = useCallback(async () => {
    const row: RouterRow = {
      id: view.uid,
      name: view.name,
      status: view.status,
      admin_state_up: view.adminStateUp,
      gateway: view.gateway,
      interfaces: view.interfaces,
      routes: view.routes,
      floatingIps: view.floatingIps,
    };
    const results = await runDelete([row]);
    if (results[0]?.outcome === "done") {
      router.push("/routers");
    }
  }, [view, runDelete, router]);

  return {
    editRouter: editRouterMut.mutate,
    editTags: editTagsMut.mutate,
    setGateway: setGatewayMut.mutate,
    toggleSnat: () => toggleSnatMut.mutate(),
    clearGateway: () => clearGatewayMut.mutate(),
    addInterface: addIfaceMut.mutate,
    addInterfaceAsync: addIfaceMut.mutateAsync,
    removeInterface: removeIfaceMut.mutate,
    addRoute: addRouteMut.mutate,
    addRouteAsync: addRouteMut.mutateAsync,
    removeRoute: removeRouteMut.mutate,
    deleteRouter,
  };
}
