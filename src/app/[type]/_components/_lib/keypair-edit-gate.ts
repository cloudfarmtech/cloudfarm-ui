import { resourceEditGate, type EditGateResult } from "@/lib/resource-edit-gate";

export interface KeypairEditGateSession {
  userId: string | undefined;
  isAdmin: boolean;
}

/**
 * Nova key pairs are owned by a user, not a project (`Keypair.user_id` —
 * there is no project id on this resource type at all). Reuses
 * `resourceEditGate`'s ownership + admin-bypass precedence with the
 * keypair's owning user in the "owner" slot and the caller's own user id in
 * the session's "project" slot — the check is structurally identical even
 * though the two ids mean something different here than for a project-scoped
 * resource. `GET /os-keypairs` is self-scoped per caller by Nova itself, so a
 * non-admin can never reach another user's row through this app; an admin
 * viewing the all-users column correctly bypasses.
 *
 * MV 2.79's LIST omits `user_id` altogether (only SHOW returns it), so
 * `toKeypairRow` maps the absent owner to `""`. Normalize that to `undefined`
 * so `resourceEditGate`'s fail-open-on-unresolved-owner rule applies: on a
 * self-scoped endpoint an unresolved owner means "mine", and comparing `""`
 * against a real user id would lock every row the caller can see.
 */
export function keypairDeleteGate(
  row: { user: string },
  session: KeypairEditGateSession,
): EditGateResult {
  return resourceEditGate(
    { ownerProjectId: row.user || undefined },
    { projectId: session.userId, isAdmin: session.isAdmin },
  );
}
