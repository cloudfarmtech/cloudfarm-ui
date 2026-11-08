/**
 * A router's delete-eligibility verdict — the gate the list controller and the
 * delete dialog both ask before offering the action.
 *
 * A LEAF module at RUNTIME: its only import is type-only, so nothing of this
 * file survives into the emitted graph. The verdict lives here, not in
 * `router-config.tsx`: the config imports its controller only to set
 * `useController`, and both the controller and `RouterDeleteDialog` read the
 * verdict, so keeping it in the config would close an import cycle. Such a
 * cycle is harmless only while every read happens inside a function body; a
 * single module-scope read would turn it into an init-order bug with no
 * warning.
 *
 * The `import type` is deliberate and load-bearing. Declaring the parameter
 * structurally instead would let this file import nothing at all, but it would
 * also accept any object of the right shape — `interfaces: router.routes` would
 * typecheck on a delete gate. Keeping `Pick<RouterRow, …>` keeps the precise
 * type; the type-only edge is erased before it can re-form the cycle.
 */
import type { RouterRow } from "./router-config";

/** The three-axis delete-eligibility verdict for a router. */
export interface RouterDeleteEligibility {
  interfaces: number;
  floatingIps: number;
  /** A gateway is set (informational — it auto-clears on delete). */
  hasGateway: boolean;
  /** Interfaces still attached → blocks the delete. */
  blockedByInterfaces: boolean;
  /** Floating IPs still associated → blocks the delete. */
  blockedByFips: boolean;
  /** Gateway present but non-blocking (auto-clears on delete). */
  gatewayInformational: boolean;
  /** Router is mid-provisioning (BUILD) — never deletable. */
  building: boolean;
  /** True only when interfaces AND FIPs are empty and the router isn't building. */
  canDelete: boolean;
}

/**
 * Resolve a router's delete eligibility across the three blocker dimensions.
 * Interfaces and floating IPs BLOCK the delete (Neutron 409 RouterInUse); the
 * external gateway is INFORMATIONAL — Neutron auto-clears it as part of the
 * delete, so it never blocks on its own. Pure.
 */
export function deleteEligibility(
  router: Pick<RouterRow, "status" | "gateway" | "interfaces" | "floatingIps">,
): RouterDeleteEligibility {
  const interfaces = router.interfaces.length;
  const floatingIps = router.floatingIps.length;
  const hasGateway = router.gateway != null;
  const building = router.status === "BUILD";
  const blockedByInterfaces = interfaces > 0;
  const blockedByFips = floatingIps > 0;
  return {
    interfaces,
    floatingIps,
    hasGateway,
    blockedByInterfaces,
    blockedByFips,
    gatewayInformational: hasGateway,
    building,
    canDelete: !building && interfaces === 0 && floatingIps === 0,
  };
}
