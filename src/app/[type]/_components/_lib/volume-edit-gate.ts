import { resourceEditGate, type EditGateResult, type EditGateSession } from "@/lib/resource-edit-gate";

export type { EditGateResult, EditGateSession };

/**
 * Cinder volumes have no visibility/sharing concept — this wiring is inert for
 * a non-admin, same reasoning as the Servers gate: `GET /volumes/detail` is
 * project-scoped server-side, so a non-admin never reaches a foreign-owned
 * volume; an admin correctly bypasses. `ownerProjectId` sources from Cinder's
 * `os-vol-tenant-attr:tenant_id` extension, which a project-scoped token's
 * `/volumes/detail` payload carries (see `src/lib/openstack/cinder.ts`'s
 * `Volume` type-def comment for the citation). Because list reads are
 * project-scoped for non-admins, this gate is load-bearing only for
 * admin/`all_tenants` views; `resourceEditGate` fails open on an unresolved
 * owner either way.
 */
export function volumeDeleteGate(
  row: { ownerProjectId?: string },
  session: EditGateSession,
): EditGateResult {
  return resourceEditGate({ ownerProjectId: row.ownerProjectId }, session);
}
