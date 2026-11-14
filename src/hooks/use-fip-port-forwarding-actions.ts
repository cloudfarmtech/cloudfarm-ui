"use client";

/**
 * use-fip-port-forwarding-actions.ts — the three writes behind the Floating IP
 * detail page's Port Forwardings section.
 *
 * Transport (direct-Neutron contract):
 *   - forward → POST   /v2.0/floatingips/{id}/port_forwardings
 *   - save    → PUT    /v2.0/floatingips/{id}/port_forwardings/{pfId}
 *   - remove  → DELETE /v2.0/floatingips/{id}/port_forwardings/{pfId}
 *
 * Forward and Save are PROMISES, not tracked toasts, for the same reason
 * `associate` is one in `use-floating-ip-detail-actions`: their dialog has to
 * stay open holding what the operator typed and show Neutron's fault verbatim on
 * the field the fault names. Delete is a tracked toast like the page's other
 * confirms — there is no form left to hold.
 *
 * Every write invalidates `floating-ip-detail`, which prefix-covers the floating
 * IP itself, its port-forwardings sub-collection and the picker's candidates.
 * That breadth is not caution: a create sets the address's own `router_id` and a
 * delete of the LAST forwarding clears it (`FloatingIp.router_id` in
 * `src/lib/openstack/neutron.ts`), so
 * the Overview Router field and the Associate/Release gates are downstream of
 * this sub-collection, not beside it.
 */

import { useCallback, useState } from "react";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";

import * as neutron from "@/lib/openstack/neutron";
import { parseOpenStackError } from "@/lib/openstack/errors";
import { useTrackedMutation, opTitle, VERBS } from "@/lib/notifications";
import { qk } from "@/lib/query-keys";

/** The resource label every port-forwarding notification and dialog reads from. */
export const PF_TYPE = "port forwarding";

const INVALIDATE: QueryKey[] = [qk.floatingIpDetail.all, qk.floatingIps.all];

/** What a delete needs in order to name what it removed, in its own toast. */
export interface PfDeleteTarget {
  id: string;
  /** The full pair, public side included: "203.0.113.20:8080 → 10.0.0.5:80". */
  pair: string;
}

export interface UseFipPortForwardingActionsResult {
  /** Create. Rejects with the verbatim Neutron fault; the dialog stays open. */
  forward: (body: neutron.PortForwardingWrite) => Promise<void>;
  /** Update. Same contract as `forward`. */
  save: (pfId: string, body: neutron.PortForwardingWrite) => Promise<void>;
  /** The verbatim fault from the last failed forward/save; null when clear. */
  writeError: string | null;
  clearWriteError: () => void;
  remove: (target: PfDeleteTarget) => void;
}

export function useFipPortForwardingActions(
  fip: { id: string; ip: string },
): UseFipPortForwardingActionsResult {
  const queryClient = useQueryClient();
  const { id, ip } = fip;
  const [writeError, setWriteError] = useState<string | null>(null);

  const invalidate = useCallback(() => {
    for (const key of INVALIDATE) {
      void queryClient.invalidateQueries({ queryKey: key });
    }
  }, [queryClient]);

  const forward = useCallback(
    async (body: neutron.PortForwardingWrite): Promise<void> => {
      setWriteError(null);
      try {
        await neutron.createFloatingIpPortForwarding(id, body);
        invalidate();
      } catch (err) {
        setWriteError(parseOpenStackError(err, "The request failed.").message);
        throw err;
      }
    },
    [id, invalidate],
  );

  const save = useCallback(
    async (pfId: string, body: neutron.PortForwardingWrite): Promise<void> => {
      setWriteError(null);
      try {
        await neutron.updateFloatingIpPortForwarding(id, pfId, body);
        invalidate();
      } catch (err) {
        setWriteError(parseOpenStackError(err, "The request failed.").message);
        throw err;
      }
    },
    [id, invalidate],
  );

  // The toast names the pair rather than the address: this page shows one
  // address and several forwardings, so "203.0.113.20" would not say which rule
  // went away.
  const removeMut = useTrackedMutation<void, PfDeleteTarget>({
    mutationFn: (target) => neutron.deleteFloatingIpPortForwarding(id, target.id),
    messages: {
      pending: (v) => opTitle("pending", { verb: VERBS.delete, type: PF_TYPE, name: v.pair }),
      success: (_d, v) => opTitle("success", { verb: VERBS.delete, type: PF_TYPE, name: v.pair }),
      failure: (_e, v) => opTitle("error", { verb: VERBS.delete, type: PF_TYPE, name: v.pair }),
    },
    resource: { type: PF_TYPE, id, name: ip },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  return {
    forward,
    save,
    writeError,
    clearWriteError: useCallback(() => setWriteError(null), []),
    remove: removeMut.mutate,
  };
}
