import { resourceEditGate, type EditGateResult, type EditGateSession } from "@/lib/resource-edit-gate";

export type { EditGateResult, EditGateSession };

/**
 * Cinder backups have no visibility/sharing concept — same reasoning as
 * `volumeDeleteGate`/`snapshotEditGate`: `GET /backups/detail` is
 * project-scoped server-side, so a non-admin never reaches a foreign-owned
 * backup; an admin correctly bypasses. `ownerProjectId` sources from Cinder's
 * `os-backup-project-attr:project_id` extension (not the volume-only key
 * `os-vol-tenant-attr:tenant_id`). That key defaults to admin-only Cinder
 * policy (`backup:backup_project_attribute` = `RULE_ADMIN_API`), so it is
 * absent from a non-admin `/backups/detail` payload (see the `Backup` type in
 * `src/lib/openstack/cinder.ts`). `resourceEditGate` fails open on an
 * unresolved owner, so for a non-admin this gate is structurally inert.
 *
 * Gates BOTH Edit and Delete, unlike most single-action gates — Backups'
 * `rowActions()` has an ownership-shaped Edit affordance (`canEdit`, from
 * `backupActionGate`) sitting next to Delete.
 */
export function backupEditGate(
  row: { ownerProjectId?: string },
  session: EditGateSession,
): EditGateResult {
  return resourceEditGate({ ownerProjectId: row.ownerProjectId }, session);
}
