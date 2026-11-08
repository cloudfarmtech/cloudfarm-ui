import { resourceEditGate, type EditGateResult, type EditGateSession } from "@/lib/resource-edit-gate";

/**
 * `row.project` is already populated (`sg.project_id ?? ""`, use-server-groups.ts)
 * but as a required `string`, not `string | undefined` — normalize the empty
 * string (Nova didn't report an owner) to `undefined` so `resourceEditGate`'s
 * fail-open-on-unresolved-owner rule applies instead of comparing "" against
 * a real project id.
 */
export function serverGroupDeleteGate(
  row: { project: string },
  session: EditGateSession,
): EditGateResult {
  return resourceEditGate(
    { ownerProjectId: row.project || undefined },
    session,
  );
}
