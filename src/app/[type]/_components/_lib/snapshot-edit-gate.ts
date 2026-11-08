import { resourceEditGate, type EditGateResult, type EditGateSession } from "@/lib/resource-edit-gate";

export type { EditGateResult, EditGateSession };

/**
 * Cinder volume snapshots have no visibility/sharing concept — same reasoning
 * as `volumeDeleteGate`: `GET /snapshots/detail` is project-scoped
 * server-side, so a non-admin never reaches a foreign-owned snapshot; an
 * admin correctly bypasses. `ownerProjectId` sources from Cinder's
 * `os-extended-snapshot-attributes:project_id` extension (snapshots use this
 * extension with a `project_id` suffix, not the volume-only
 * `os-vol-tenant-attr:tenant_id`). See `src/lib/openstack/cinder.ts`'s
 * `Snapshot` type-def comment for the citation. Because list reads are
 * project-scoped for non-admins, this gate is load-bearing only for
 * admin/`all_tenants` views; `resourceEditGate` fails open on an unresolved
 * owner either way.
 *
 * Gates BOTH Edit and Delete — Volume Snapshots' `rowActions()` has an
 * ownership-shaped Edit affordance (`canEdit = !transient`) sitting next to
 * Delete.
 */
export function snapshotEditGate(
  row: { ownerProjectId?: string },
  session: EditGateSession,
): EditGateResult {
  return resourceEditGate({ ownerProjectId: row.ownerProjectId }, session);
}
