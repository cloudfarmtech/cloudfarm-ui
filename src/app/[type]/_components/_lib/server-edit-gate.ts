import { resourceEditGate, type EditGateResult, type EditGateSession } from "@/lib/resource-edit-gate";

export type { EditGateResult, EditGateSession };

/**
 * Delete is the only ownership-sensitive server mutation this wires — Nova's
 * `/extension/servers` list is always scoped to the caller's own active
 * project (no all-tenants toggle in this app), so a non-admin can never reach
 * a server they don't own; an admin correctly bypasses ownership. Lifecycle
 * actions (start/stop/reboot/etc.) stay gated only by their existing
 * transient-state `eligible()` checks in `vm-actions.tsx` — ownership can
 * never diverge from operability for any reachable caller.
 */
export function serverDeleteGate(
  row: { ownerProjectId?: string },
  session: EditGateSession,
): EditGateResult {
  return resourceEditGate({ ownerProjectId: row.ownerProjectId }, session);
}
