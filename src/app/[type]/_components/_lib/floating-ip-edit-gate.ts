import { resourceEditGate, type EditGateResult, type EditGateSession } from "@/lib/resource-edit-gate";

export function floatingIpEditGate(
  row: { project?: { id: string } },
  session: EditGateSession,
): EditGateResult {
  return resourceEditGate({ ownerProjectId: row.project?.id }, session);
}
