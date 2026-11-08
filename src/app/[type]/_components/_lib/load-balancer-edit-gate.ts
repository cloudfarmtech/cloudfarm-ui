import { resourceEditGate, type EditGateResult, type EditGateSession } from "@/lib/resource-edit-gate";

export function loadBalancerDeleteGate(
  row: { ownerProjectId?: string },
  session: EditGateSession,
): EditGateResult {
  return resourceEditGate({ ownerProjectId: row.ownerProjectId }, session);
}
