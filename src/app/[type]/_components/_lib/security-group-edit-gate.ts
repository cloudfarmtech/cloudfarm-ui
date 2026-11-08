import { resourceEditGate, type EditGateResult, type EditGateSession } from "@/lib/resource-edit-gate";

/**
 * Gates Edit on ownership and RBAC sharing (`SecurityGroupRow.shared` /
 * `SecurityGroupDetailView.shared`). Delete additionally depends on
 * `isDefault` (the un-deletable per-project default group — a SEPARATE,
 * system-protection concern this gate does not touch; compose it alongside,
 * not instead of, `canDelete()`).
 */
export function securityGroupEditGate(
  row: { project?: { id: string }; shared: boolean },
  session: EditGateSession,
): EditGateResult {
  return resourceEditGate(
    { ownerProjectId: row.project?.id, shared: row.shared },
    session,
  );
}
