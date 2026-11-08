import { resourceEditGate, type EditGateResult, type EditGateSession } from "@/lib/resource-edit-gate";

/**
 * Neutron routers have no `shared`/visibility concept (unlike Networks or
 * Security Groups) — this gate only ever composes `ownerProjectId`, so the
 * only reachable `lockReason` in practice is `"not-owned"`.
 */
export function routerDeleteGate(
  row: { project?: { id: string } },
  session: EditGateSession,
): EditGateResult {
  return resourceEditGate({ ownerProjectId: row.project?.id }, session);
}
