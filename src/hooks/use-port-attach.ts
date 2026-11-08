"use client";

/**
 * use-port-attach.ts — the "Attach" runner behind the `/ports` list row
 * action (offered only on an UNATTACHED port; see ports-list-controller.tsx).
 * Binds a reserved/free port to a target that adopts it, so the port flips to
 * system-managed and the row-gate stops offering Attach.
 *
 * TWO valid targets ONLY — Instance and Router. There is NO operation to attach
 * an existing arbitrary port to an already-created load balancer (Octavia sets
 * its VIP networking only at LB create), so "Load balancer" is not offered in
 * the dialog and never reaches this hook.
 *
 *   Instance → Nova  POST /servers/{id}/os-interface { port_id }  (nova.attachInterface)
 *   Router   → Neutron PUT /v2.0/routers/{id}/add_router_interface { port_id }
 *              (neutron.addRouterInterface — already accepts port_id)
 *
 * Both go DIRECT to the service via the proxy + X-Auth-Token (never skyline).
 * The attach drives ONE global tracked toast (pending → success | error) whose
 * copy follows the shared opTitle grammar (verb-first, mirroring the tracked
 * shape in use-port-actions.ts) and whose failure surfaces the service fault
 * VERBATIM (settle.ts's parseOpenStackError extraction; CONTRIBUTING.md,
 * "Required states"). On success the `["ports","list",…]` query tree is
 * invalidated so the row refreshes (attached → Attach disappears). The
 * type→call mapping is a pure planner (`planPortAttach`) + executor
 * (`runPortAttach`) so it is unit-testable.
 */

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

import * as nova from "@/lib/openstack/nova";
import * as neutron from "@/lib/openstack/neutron";
import { trackOperation, opTitle, VERBS } from "@/lib/notifications";
import { qk } from "@/lib/query-keys";
import type { PortRow } from "@/app/[type]/_components/_lib/port-model";

/* --------------------------------- types ---------------------------------- */

/** The two valid attach targets (no load balancer). */
export type AttachTargetType = "instance" | "router";

export interface AttachTarget {
  type: AttachTargetType;
  /** The chosen server id (instance) or router id (router). */
  targetId: string;
  /** The chosen target's display name (resolved from the picker options). */
  targetName: string;
}

/** A resolved, service-specific attach call (pure — exported for the logic tests). */
export type AttachPlan =
  | { kind: "instance"; serverId: string; portId: string }
  | { kind: "router"; routerId: string; portId: string };

/* ------------------------------ pure mapping ------------------------------- */

/**
 * Decide WHICH service call an attach resolves to, purely from the target type.
 * Instance → a Nova os-interface attach; Router → a Neutron add_router_interface.
 * No third branch exists (a load balancer is not a valid target).
 */
export function planPortAttach(
  type: AttachTargetType,
  targetId: string,
  portId: string,
): AttachPlan {
  return type === "instance"
    ? { kind: "instance", serverId: targetId, portId }
    : { kind: "router", routerId: targetId, portId };
}

/**
 * Execute an attach plan against the owning service. Both are single calls that
 * bind the existing port by id (the port keeps its fixed IP + MAC). Any thrown
 * service fault propagates for the tracked toast to surface verbatim.
 */
export function runPortAttach(plan: AttachPlan): Promise<unknown> {
  switch (plan.kind) {
    case "instance":
      return nova.attachInterface(plan.serverId, { port_id: plan.portId });
    case "router":
      return neutron.addRouterInterface(plan.routerId, { port_id: plan.portId });
  }
}

/* -------------------------------- toast copy ------------------------------- */

/** The display name a port shows in the toast — its name, else the raw id. */
function portName(p: PortRow): string {
  return p.name.trim() || p.id;
}

/**
 * The tracked-toast titles for an attach — the shared verb-first grammar
 * ("Attaching Port <name> to <Instance|Router> <targetName>" → past →
 * "Failed to …"). All three states share the same `parts` object, so the
 * target name is included uniformly across pending/success/failure. Pure,
 * exported for the copy test.
 */
export function attachToastCopy(name: string, type: AttachTargetType, targetName: string) {
  const parts = {
    verb: VERBS.attach,
    type: "port",
    name,
    connector: "to" as const,
    targetType: type,
    targetName,
  };
  return {
    pending: opTitle("pending", parts),
    success: opTitle("success", parts),
    failure: opTitle("error", parts),
  };
}

/* ---------------------------------- hook ----------------------------------- */

export interface UsePortAttachResult {
  /**
   * Attach `port` to the chosen target. Fires the matching service call, drives a
   * single tracked toast (pending → success | error, service fault verbatim), and
   * on success invalidates the ports list so the now-attached row refreshes.
   * Fire-and-forget for the caller (the toast owns the outcome).
   */
  attach: (port: PortRow, target: AttachTarget) => void;
}

export function usePortAttach(): UsePortAttachResult {
  const queryClient = useQueryClient();

  const attach = useCallback(
    (port: PortRow, target: AttachTarget) => {
      const name = portName(port);
      const copy = attachToastCopy(name, target.type, target.targetName);
      const plan = planPortAttach(target.type, target.targetId, port.id);

      const { result } = trackOperation({
        title: copy.pending,
        resource: { type: "port", id: port.id, name },
        run: () => runPortAttach(plan),
        successTitle: copy.success,
        errorTitle: copy.failure,
        onSuccess: () => {
          void queryClient.invalidateQueries({ queryKey: qk.ports.lists });
        },
      });
      // Non-chaining caller: swallow the rejection so a failed attach never
      // surfaces as an unhandled rejection (the toast already shows the fault).
      void result.catch(() => {});
    },
    [queryClient],
  );

  return { attach };
}
