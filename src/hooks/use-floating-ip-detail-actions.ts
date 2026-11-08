"use client";

/**
 * use-floating-ip-detail-actions.ts — every Floating IP detail-page action as a
 * TRACKED sonner operation (pending → success | error, with Retry), mirroring
 * `use-port-detail-actions` / `use-router-detail-actions`.
 *
 * Transport (direct-Neutron contract) — all writes go DIRECT to Neutron via the
 * proxy + X-Auth-Token:
 *   - associate     → PUT    /v2.0/floatingips/{id} { port_id, fixed_ip_address? }
 *   - disassociate  → PUT    /v2.0/floatingips/{id} { port_id: null }
 *   - edit          → PUT    /v2.0/floatingips/{id} { description?, qos_policy_id? }
 *   - edit tags     → PUT    /v2.0/floatingips/{id}/tags { tags }
 *   - release       → DELETE /v2.0/floatingips/{id}, then navigate to /floating-ips
 *
 * Tags are their OWN sub-resource, not part of the floating-IP body — Neutron
 * refuses `tags` there, so bundling them into the edit would fail the whole
 * request. A property-scoped edit (Description alone, Tags alone) says which
 * property it touched in its toast, through `propertyTitle`; the action bar's
 * Edit, which touches the whole editable set, keeps the plain `opTitle`.
 *
 * Why this is not `use-floating-ip-actions`: that hook is LIST-shaped. Its
 * `release` takes an array, drives a bulk fan-out with partial success, and
 * invalidates in place — which on a detail page refetches an object that no
 * longer exists and drops the operator on "Floating IP not found" instead of
 * back at the list. Release here is single, and navigates.
 *
 * `associate` stays a PROMISE rather than a tracked toast: the Associate dialog
 * shows Neutron's 400/409 verbatim in its own inline error region and must stay
 * open for a retry, exactly as it does on the list.
 *
 * Every terminal success invalidates both the detail query and the
 * `["floating-ips"]` list tree, so the list is right when the operator returns.
 */

import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";

import * as neutron from "@/lib/openstack/neutron";
import { neutronErrorMessage } from "@/hooks/use-floating-ip-actions";
import { useTrackedMutation, opTitle, propertyTitle, VERBS } from "@/lib/notifications";
import { qk } from "@/lib/query-keys";

/** Edit payload — the two writable properties, resolved to ids by the caller. */
export interface FipEditInput {
  description: string;
  /** A policy id; `null` clears it; `undefined` leaves it unchanged (no qos-fip). */
  qosPolicyId?: string | null;
}

const INVALIDATE: QueryKey[] = [qk.floatingIpDetail.all, qk.floatingIps.all];

export interface UseFloatingIpDetailActionsResult {
  /** Bind the address to a port. Rejects with the verbatim Neutron fault so the
   *  dialog can render it inline and stay open. */
  associate: (portId: string, fixedIp?: string) => Promise<void>;
  /** The verbatim Neutron fault from the last failed associate; null when clear. */
  associateError: string | null;
  clearAssociateError: () => void;
  disassociate: () => void;
  edit: (input: FipEditInput) => void;
  /** Description alone — the inline pencil on the Description field. */
  editDescription: (description: string) => void;
  editTags: (tags: string[]) => void;
  /** DELETE, then navigate back to /floating-ips on success. */
  release: () => Promise<void>;
}

export function useFloatingIpDetailActions(
  fip: { id: string; ip: string },
): UseFloatingIpDetailActionsResult {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { id, ip } = fip;
  const [associateError, setAssociateError] = useState<string | null>(null);

  const invalidate = useCallback(() => {
    for (const key of INVALIDATE) {
      void queryClient.invalidateQueries({ queryKey: key });
    }
  }, [queryClient]);

  /* ---- Associate (PUT port_id [+ fixed_ip_address]) ---- */
  // Not a tracked mutation: the dialog owns the failure surface (verbatim,
  // inline, dialog stays open). The success toast is fired by the caller once
  // it has closed the dialog, same sequencing the list uses.
  const associate = useCallback(
    async (portId: string, fixedIp?: string): Promise<void> => {
      setAssociateError(null);
      try {
        const body: neutron.UpdateFloatingIpPatch & {
          port_id: string;
          fixed_ip_address?: string;
        } = { port_id: portId };
        // Required by Neutron only when the port holds more than one fixed IP;
        // the dialog has already disambiguated by the time it reaches here.
        if (fixedIp) body.fixed_ip_address = fixedIp;
        await neutron.updateFloatingIp(id, body as neutron.UpdateFloatingIpPatch);
        invalidate();
      } catch (err) {
        setAssociateError(neutronErrorMessage(err) || "The request failed.");
        throw err;
      }
    },
    [id, invalidate],
  );

  /* ---- Disassociate (PUT port_id: null) ---- */
  const disassociateMut = useTrackedMutation<unknown, void>({
    mutationFn: () => neutron.disassociateFloatingIp(id),
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.disassociate, type: "floating-ips", name: ip }),
      success: () => opTitle("success", { verb: VERBS.disassociate, type: "floating-ips", name: ip }),
      failure: () => opTitle("error", { verb: VERBS.disassociate, type: "floating-ips", name: ip }),
    },
    resource: { type: "floating-ips", id, name: ip },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  /* ---- Edit (PUT description [+ qos_policy_id]) ---- */
  const editMut = useTrackedMutation<unknown, FipEditInput>({
    mutationFn: (input) => {
      const patch: neutron.UpdateFloatingIpPatch = { description: input.description };
      // `undefined` OMITS the key (no qos-fip extension — the field was never
      // shown); `null` is the explicit clear.
      if (input.qosPolicyId !== undefined) patch.qos_policy_id = input.qosPolicyId;
      return neutron.updateFloatingIp(id, patch);
    },
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.edit, type: "floating-ips", name: ip }),
      success: () => opTitle("success", { verb: VERBS.edit, type: "floating-ips", name: ip }),
      failure: () => opTitle("error", { verb: VERBS.edit, type: "floating-ips", name: ip }),
    },
    resource: { type: "floating-ips", id, name: ip },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  /* ---- Edit description alone (PUT description) ---- */
  const editDescriptionMut = useTrackedMutation<unknown, string>({
    mutationFn: (description) => neutron.updateFloatingIp(id, { description }),
    messages: {
      pending: () => propertyTitle("pending", { verb: VERBS.edit, property: "Description", type: "floating-ips", name: ip }),
      success: () => propertyTitle("success", { verb: VERBS.edit, property: "Description", type: "floating-ips", name: ip }),
      failure: () => propertyTitle("error", { verb: VERBS.edit, property: "Description", type: "floating-ips", name: ip }),
    },
    resource: { type: "floating-ips", id, name: ip },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  /* ---- Edit tags (PUT /floatingips/{id}/tags) ---- */
  const editTagsMut = useTrackedMutation<unknown, string[]>({
    mutationFn: (tags) => neutron.replaceFloatingIpTags(id, tags),
    messages: {
      pending: () => propertyTitle("pending", { verb: VERBS.edit, property: "Tags", type: "floating-ips", name: ip }),
      success: () => propertyTitle("success", { verb: VERBS.edit, property: "Tags", type: "floating-ips", name: ip }),
      failure: () => propertyTitle("error", { verb: VERBS.edit, property: "Tags", type: "floating-ips", name: ip }),
    },
    resource: { type: "floating-ips", id, name: ip },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  /* ---- Release (DELETE) + navigate ---- */
  const releaseMut = useTrackedMutation<void, void>({
    mutationFn: () => neutron.deleteFloatingIp(id),
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.release, type: "floating-ips", name: ip }),
      success: () => opTitle("success", { verb: VERBS.release, type: "floating-ips", name: ip }),
      failure: () => opTitle("error", { verb: VERBS.release, type: "floating-ips", name: ip }),
    },
    resource: { type: "floating-ips", id, name: ip },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  const release = useCallback(async () => {
    try {
      await releaseMut.mutateAsync();
      // The object this page renders is gone; staying would refetch a 404 and
      // show "Floating IP not found" over a successful release.
      router.push("/floating-ips");
    } catch {
      // The tracked toast already surfaced the fault verbatim — stay on the
      // page so the operator can see the address and retry.
    }
  }, [releaseMut, router]);

  return {
    associate,
    associateError,
    clearAssociateError: useCallback(() => setAssociateError(null), []),
    disassociate: disassociateMut.mutate,
    edit: editMut.mutate,
    editDescription: editDescriptionMut.mutate,
    editTags: editTagsMut.mutate,
    release,
  };
}
