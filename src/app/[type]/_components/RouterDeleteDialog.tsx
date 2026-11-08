"use client";

import * as React from "react";

import { ConfirmDialog } from "@/components/patterns/ConfirmDialog";
import { RouterGlyph } from "@/components/icons";
import { VERBS } from "@/lib/notifications";

import type { RouterRow } from "./router-config";
import { deleteEligibility } from "./router-delete";

/** The subset of a router the delete pre-flight needs. */
export type RouterDeleteTarget = Pick<
  RouterRow,
  "id" | "name" | "status" | "gateway" | "interfaces" | "floatingIps"
>;

interface RouterDeleteDialogProps {
  target: RouterDeleteTarget | null;
  open: boolean;
  onClose: () => void;
  /** Fired with the target when the (clear) delete is confirmed. */
  onConfirm: (target: RouterDeleteTarget) => void;
  /** Remediation deep-links — close the dialog and route/open the relevant flow. */
  onGoToFip?: (fipId: string) => void;
  onRemoveInterface?: (portId: string) => void;
}

/**
 * Shared extended delete pre-flight for a single router (list row + detail).
 *
 * Composes `ConfirmDialog`'s `preflight` slot — two faces, driven by
 * `deleteEligibility`:
 *  - BLOCKED (interfaces or FIPs remain): a clear-these-first checklist with the
 *    teardown order, per-blocker remediation deep-links, and a DISABLED Delete.
 *    Passing `preflight` is what makes the dialog the blocker variant.
 *  - CLEAR (no interfaces, no FIPs): no checklist, a type-to-confirm gate (the
 *    router's own name), and an enabled Delete (the gateway auto-clears).
 *
 * Blocker presence is driven by the target's `interfaces` / `floatingIps`.
 */
export function RouterDeleteDialog({
  target,
  open,
  onClose,
  onConfirm,
  onGoToFip,
  onRemoveInterface,
}: RouterDeleteDialogProps) {
  const elig = target
    ? deleteEligibility(target)
    : {
        interfaces: 0,
        floatingIps: 0,
        hasGateway: false,
        blockedByInterfaces: false,
        blockedByFips: false,
        gatewayInformational: false,
        building: false,
        canDelete: false,
      };
  const blocked = elig.blockedByInterfaces || elig.blockedByFips;
  const gateway = target?.gateway ?? null;

  return (
    <ConfirmDialog
      open={open && target != null}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      tone="destructive"
      verb={VERBS.delete}
      resourceType="routers"
      targets={target ? [{ id: target.id, name: target.name }] : []}
      reason={blocked ? "it still has interfaces or associated floating IPs" : undefined}
      teardownHint={
        blocked
          ? "Teardown order: release floating IPs → remove static routes that hop via those subnets → remove interfaces → clear gateway → delete."
          : undefined
      }
      consequence={
        blocked
          ? undefined
          : "Its external gateway port is cleared automatically as part of the delete. This action cannot be undone."
      }
      preflight={
        target && blocked
          ? [
              {
                icon: <RouterGlyph name="fip" />,
                title: "Floating IPs",
                count: elig.blockedByFips ? `${elig.floatingIps} associated` : undefined,
                state: elig.blockedByFips ? "blocked" : "clear",
                items: target.floatingIps.map((fip) => ({
                  name: fip.floatingIp,
                  sub: `${fip.fixedIp} · ${fip.instance}`,
                  action: { label: "Go to Floating IP", onClick: () => onGoToFip?.(fip.id) },
                })),
                emptyText: "No floating IPs routed via this router.",
              },
              {
                icon: <RouterGlyph name="ethernet" />,
                title: "Interfaces",
                count: elig.blockedByInterfaces ? `${elig.interfaces} connected` : undefined,
                state: elig.blockedByInterfaces ? "blocked" : "clear",
                items: target.interfaces.map((iface) => ({
                  name: `${iface.subnetName} · ${iface.cidr}`,
                  sub: `${iface.networkName} · ${iface.fixedIp}`,
                  // No `icon` on the action: DialogSection then keeps the label
                  // and draws its own fixed forward chevron.
                  action: {
                    label: "Remove interface",
                    onClick: () => onRemoveInterface?.(iface.portId),
                  },
                })),
                emptyText: "No subnets connected.",
              },
              {
                icon: <RouterGlyph name="globe" />,
                title: "External Gateway",
                count: gateway ? gateway.networkName : undefined,
                state: "neutral",
                emptyText: gateway ? "Auto-clears on delete." : "No external gateway set.",
              },
            ]
          : undefined
      }
      gate={!blocked}
      confirmDisabled={blocked}
      onConfirm={() => {
        if (target) onConfirm(target);
      }}
    />
  );
}
