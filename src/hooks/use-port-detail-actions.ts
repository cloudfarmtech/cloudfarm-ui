"use client";

/**
 * use-port-detail-actions.ts — maps every Port detail-page dialog/action submit
 * to its call as a TRACKED sonner operation (pending → success | error,
 * with Retry), mirroring use-network-detail-actions / use-router-detail-actions.
 *
 * Transport: all writes go DIRECT to Neutron via the
 * proxy + X-Auth-Token, EXCEPT the detach which is a Nova call:
 *   - Edit port          → PUT  /v2.0/ports/{id}  (name/description/admin_state/SGs)
 *   - Add / remove fixed IP        → PUT /v2.0/ports/{id} { fixed_ips: [...] }
 *   - Add / remove allowed pair    → PUT /v2.0/ports/{id} { allowed_address_pairs }
 *   - Edit tags          → PUT  /v2.0/ports/{id}/tags
 *   - Delete port        → DELETE /v2.0/ports/{id}, then navigate to /ports
 *   - Detach (compute)   → Nova DELETE /servers/{deviceId}/os-interface/{portId};
 *                          the port persists (now unattached) or 404s, so this
 *                          invalidates + stays on the page (no navigation).
 *
 * Neutron REPLACES the whole array on a PUT, so add/remove submit the full
 * intended `fixed_ips` / `allowed_address_pairs` array (built purely below). The
 * tracked toast surfaces the raw Neutron/Nova fault verbatim by default (a bound
 * port's delete 409, a shared-network fixed-IP 403/409); CONTRIBUTING.md,
 * "Required states".
 *
 * On terminal success each mutation invalidates the port-detail query and the
 * ["ports","list"] prefix so both the detail page and the list refresh.
 */

import { useCallback } from "react";
import { useRouter } from "next/navigation";
import type { QueryKey } from "@tanstack/react-query";

import * as neutron from "@/lib/openstack/neutron";
import * as nova from "@/lib/openstack/nova";
import {
  useTrackedMutation,
  opTitle,
  propertyTitle,
  VERBS,
} from "@/lib/notifications";
import { qk } from "@/lib/query-keys";
import {
  portDisplayName,
  type PortDetailView,
  type PortFixedIp,
  type PortAddressPair,
} from "@/app/[type]/_components/_lib/port-model";

/* ------------------------------ submit payloads --------------------------- */

export interface EditPortValues {
  name: string;
  description: string;
  admin_state_up: boolean;
  port_security_enabled: boolean;
  /**
   * The port's intended group set — or `undefined` when the dialog could not
   * establish one (the group list never resolved). `undefined` OMITS the key
   * from the PUT, which Neutron reads as "leave membership as it is"; sending
   * `[]` there would silently strip the port's firewall policy while the user
   * was editing an unrelated field.
   */
  security_groups?: string[];
}

/** A new fixed-IP row from the Add dialog (either side may be blank). */
export interface FixedIpInput {
  subnetId: string;
  ip: string;
}

/** A new allowed-address-pair row from the Add dialog (MAC optional). */
export interface AddressPairInput {
  ip: string;
  mac: string;
}

/* ------------------------------ payload builders -------------------------- */
// Pure, side-effect-free builders extracted from the mutation closures so the
// PUT bodies can be asserted directly. Neutron PUT replaces the whole
// array, so every builder returns the COMPLETE intended array.

/** Build the PUT /ports/{id} patch for the Edit-port dialog. Pure. */
export function buildPortPatch(v: EditPortValues): neutron.PortPatch {
  const patch: neutron.PortPatch = {
    name: v.name.trim(),
    // "—" is the view's empty sentinel for an absent description → send "" so PUT
    // clears/leaves it empty rather than persisting the dash literal.
    description: v.description === "—" ? "" : v.description,
    admin_state_up: v.admin_state_up,
    port_security_enabled: v.port_security_enabled,
  };
  // Membership is only ever sent when the dialog KNOWS it. An unknown set omits
  // the key entirely rather than defaulting to `[]` — see EditPortValues.
  if (v.security_groups) patch.security_groups = v.security_groups;
  return patch;
}

/** Serialize a view fixed-IP row to the Neutron `fixed_ips` shape (omit blanks). */
function fixedIpToBody(row: PortFixedIp): { subnet_id?: string; ip_address?: string } {
  const out: { subnet_id?: string; ip_address?: string } = {};
  if (row.subnetId) out.subnet_id = row.subnetId;
  if (row.ip) out.ip_address = row.ip;
  return out;
}

/**
 * The full `fixed_ips` array after ADDING a row. Existing entries are preserved
 * (re-serialized as `{ subnet_id, ip_address }`); the new row omits a blank
 * subnet/IP so a subnet-only add lets Neutron auto-assign the address.
 */
export function buildFixedIpsForAdd(
  current: PortFixedIp[],
  row: FixedIpInput,
): Array<{ subnet_id?: string; ip_address?: string }> {
  const added: PortFixedIp = { subnetId: row.subnetId.trim(), ip: row.ip.trim() };
  return [...current, added].map(fixedIpToBody);
}

/**
 * The full `fixed_ips` array after REMOVING a row (matched by IP + subnet id).
 * Removing the last row yields `[]` (Neutron clears the fixed IPs).
 */
export function buildFixedIpsForRemove(
  current: PortFixedIp[],
  target: PortFixedIp,
): Array<{ subnet_id?: string; ip_address?: string }> {
  return current
    .filter((f) => !(f.ip === target.ip && f.subnetId === target.subnetId))
    .map(fixedIpToBody);
}

/** Serialize a view address pair to the Neutron shape (omit a blank MAC). */
function pairToBody(p: PortAddressPair): neutron.AllowedAddressPair {
  const out: neutron.AllowedAddressPair = { ip_address: p.ip };
  if (p.mac) out.mac_address = p.mac;
  return out;
}

/** The full `allowed_address_pairs` array after ADDING a row (blank MAC omitted). */
export function buildAddressPairsForAdd(
  current: PortAddressPair[],
  row: AddressPairInput,
): neutron.AllowedAddressPair[] {
  const added: PortAddressPair = { ip: row.ip.trim(), mac: row.mac.trim() || undefined };
  return [...current, added].map(pairToBody);
}

/** The full `allowed_address_pairs` array after REMOVING a row (matched by IP + MAC). */
export function buildAddressPairsForRemove(
  current: PortAddressPair[],
  target: PortAddressPair,
): neutron.AllowedAddressPair[] {
  return current
    .filter((p) => !(p.ip === target.ip && (p.mac ?? "") === (target.mac ?? "")))
    .map(pairToBody);
}

const INVALIDATE: QueryKey[] = [qk.portDetail.all, qk.ports.lists];

/* ---------------------------------- hook ---------------------------------- */

export interface UsePortDetailActionsResult {
  editPort: (values: EditPortValues) => void;
  editTags: (tags: string[]) => void;
  addFixedIp: (row: FixedIpInput) => void;
  removeFixedIp: (row: PortFixedIp) => void;
  addAddressPair: (row: AddressPairInput) => void;
  removeAddressPair: (row: PortAddressPair) => void;
  /** DELETE the port, then navigate back to /ports on success. */
  deletePort: () => Promise<void>;
  /** Nova detach; the port persists (unattached) — refetch, stay on the page. */
  detach: () => void;
}

export function usePortDetailActions(
  view: PortDetailView,
): UsePortDetailActionsResult {
  const router = useRouter();
  const portId = view.id;
  // The same name the header shows — never a bare UUID next to a short id.
  const portName = portDisplayName(view.name, view.id);

  /* ---- Edit port (PUT /ports/{id}) ---- */
  const editPortMut = useTrackedMutation<unknown, EditPortValues>({
    mutationFn: (v) => neutron.updatePort(portId, buildPortPatch(v)),
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.edit, type: "port", name: portName }),
      success: () => opTitle("success", { verb: VERBS.edit, type: "port", name: portName }),
      failure: () => opTitle("error", { verb: VERBS.edit, type: "port", name: portName }),
    },
    resource: { type: "port", id: portId, name: portName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  /* ---- Edit tags (PUT /ports/{id}/tags) ---- */
  const editTagsMut = useTrackedMutation<unknown, string[]>({
    mutationFn: (tags) => neutron.replacePortTags(portId, tags),
    messages: {
      pending: () => propertyTitle("pending", { verb: VERBS.edit, property: "Tags", type: "port", name: portName }),
      success: () => propertyTitle("success", { verb: VERBS.edit, property: "Tags", type: "port", name: portName }),
      failure: () => propertyTitle("error", { verb: VERBS.edit, property: "Tags", type: "port", name: portName }),
    },
    resource: { type: "port", id: portId, name: portName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  /* ---- Add fixed IP (PUT full fixed_ips array) ---- */
  const addFixedIpMut = useTrackedMutation<unknown, FixedIpInput>({
    mutationFn: (row) =>
      neutron.updatePort(portId, { fixed_ips: buildFixedIpsForAdd(view.fixedIps, row) }),
    messages: {
      pending: (row) => opTitle("pending", { verb: VERBS.add, type: "Fixed IP", name: row.ip || undefined, awaitingName: !row.ip }),
      success: (_d, row) => opTitle("success", { verb: VERBS.add, type: "Fixed IP", name: row.ip || undefined, awaitingName: !row.ip }),
      failure: (_err, row) => opTitle("error", { verb: VERBS.add, type: "Fixed IP", name: row.ip || undefined }),
    },
    resource: { type: "port", id: portId, name: portName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  /* ---- Remove fixed IP (PUT full fixed_ips array) ---- */
  const removeFixedIpMut = useTrackedMutation<unknown, PortFixedIp>({
    mutationFn: (row) =>
      neutron.updatePort(portId, { fixed_ips: buildFixedIpsForRemove(view.fixedIps, row) }),
    messages: {
      pending: (row) => opTitle("pending", { verb: VERBS.remove, type: "Fixed IP", name: row.ip }),
      success: (_d, row) => opTitle("success", { verb: VERBS.remove, type: "Fixed IP", name: row.ip }),
      failure: (_err, row) => opTitle("error", { verb: VERBS.remove, type: "Fixed IP", name: row.ip }),
    },
    resource: { type: "port", id: portId, name: portName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  /* ---- Add allowed address pair (PUT full allowed_address_pairs array) ---- */
  const addPairMut = useTrackedMutation<unknown, AddressPairInput>({
    mutationFn: (row) =>
      neutron.updatePort(portId, {
        allowed_address_pairs: buildAddressPairsForAdd(view.allowedAddressPairs, row),
      }),
    messages: {
      pending: (row) => opTitle("pending", { verb: VERBS.add, type: "Address pair", name: row.ip }),
      success: (_d, row) => opTitle("success", { verb: VERBS.add, type: "Address pair", name: row.ip }),
      failure: (_err, row) => opTitle("error", { verb: VERBS.add, type: "Address pair", name: row.ip }),
    },
    resource: { type: "port", id: portId, name: portName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  /* ---- Remove allowed address pair (PUT full allowed_address_pairs array) ---- */
  const removePairMut = useTrackedMutation<unknown, PortAddressPair>({
    mutationFn: (row) =>
      neutron.updatePort(portId, {
        allowed_address_pairs: buildAddressPairsForRemove(view.allowedAddressPairs, row),
      }),
    messages: {
      pending: (row) => opTitle("pending", { verb: VERBS.remove, type: "Address pair", name: row.ip }),
      success: (_d, row) => opTitle("success", { verb: VERBS.remove, type: "Address pair", name: row.ip }),
      failure: (_err, row) => opTitle("error", { verb: VERBS.remove, type: "Address pair", name: row.ip }),
    },
    resource: { type: "port", id: portId, name: portName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  /* ---- Detach from instance (Nova) — port persists unattached, stay on page ---- */
  const detachMut = useTrackedMutation<void, void>({
    mutationFn: () => nova.detachInterface(view.deviceId, portId),
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.detach, type: "port", name: portName }),
      success: () => opTitle("success", { verb: VERBS.detach, type: "port", name: portName }),
      failure: () => opTitle("error", { verb: VERBS.detach, type: "port", name: portName }),
    },
    resource: { type: "port", id: portId, name: portName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  /* ---- Delete port (DELETE /ports/{id}) + navigate ---- */
  const deletePortMut = useTrackedMutation<void, void>({
    mutationFn: () => neutron.deletePort(portId),
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.delete, type: "port", name: portName }),
      success: () => opTitle("success", { verb: VERBS.delete, type: "port", name: portName }),
      failure: () => opTitle("error", { verb: VERBS.delete, type: "port", name: portName }),
    },
    resource: { type: "port", id: portId, name: portName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  const deletePort = useCallback(async () => {
    try {
      await deletePortMut.mutateAsync();
      router.push("/ports");
    } catch {
      // The tracked toast already surfaced the fault (verbatim); stay on the page.
    }
  }, [deletePortMut, router]);

  // The port persists (now unattached) or 404s after a detach — `invalidateKeys`
  // refetches the detail, so `pageState` renders the new reality. No navigation.
  const detach = detachMut.mutate;

  return {
    editPort: editPortMut.mutate,
    editTags: editTagsMut.mutate,
    addFixedIp: addFixedIpMut.mutate,
    removeFixedIp: removeFixedIpMut.mutate,
    addAddressPair: addPairMut.mutate,
    removeAddressPair: removePairMut.mutate,
    deletePort,
    detach,
  };
}
