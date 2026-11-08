import { resourceEditGate, type EditGateResult, type EditGateSession } from "@/lib/resource-edit-gate";

/**
 * Gates Edit/Delete on ownership and RBAC sharing (`NetworkRow.shared` /
 * `NetworkDetailView.shared`). `project` (the owning project) distinguishes
 * "my project shared this outward" (still fully editable by the owner) from
 * "another project shared this to me" (read-only) — `shared` alone can't
 * make that call.
 */
export function networkEditGate(
  row: { project?: { id: string }; shared: boolean },
  session: EditGateSession,
): EditGateResult {
  return resourceEditGate(
    { ownerProjectId: row.project?.id, shared: row.shared },
    session,
  );
}
