import { resourceEditGate, type EditGateResult, type EditGateSession } from "@/lib/resource-edit-gate";
import { isTransientImageStatus, type ImageVisibility } from "../image-config";

/**
 * Gates Images' "Edit metadata"/"Protect"/"Delete" affordances on ownership.
 * `protected` (Glance's data-protection flag) deliberately is NOT a fact
 * here — it only blocks Delete, not Edit/Protect, and the existing
 * `eligible("delete", r)`/`gate("delete")` checks already AND it in
 * separately; composing it into this shared ownership gate would
 * incorrectly block Edit/Protect on a protected-but-owned image too.
 * `visibility: "shared"` (a targeted RBAC image-member relationship) maps to
 * `lockReason: "shared"`; `"public"`/`"community"` (visible to every
 * project, no targeted relationship) map to `"not-owned"`.
 */
export function imageEditGate(
  row: { owner?: string; visibility: ImageVisibility },
  session: EditGateSession,
): EditGateResult {
  return resourceEditGate(
    { ownerProjectId: row.owner, shared: row.visibility === "shared" },
    session,
  );
}

/**
 * The one answer to "may this row be deleted?" — used by BOTH the row menu and
 * the selection bar, so an ownership-locked row the menu visibly blocks can
 * never slip through the bulk path. Composes the three independent facts:
 * a transient status (Glance rejects a delete mid-import), the `protected`
 * flag (403 until unprotected, admin included), and ownership.
 */
export function imageDeleteEligible(
  row: { status: string; protected: boolean; owner?: string; visibility: ImageVisibility },
  session: EditGateSession,
): boolean {
  if (isTransientImageStatus(row.status)) return false;
  if (row.protected) return false;
  return imageEditGate(row, session).editable;
}

/**
 * True when protection is the ONLY thing standing between this row and delete —
 * the operator owns it and it is not mid-transition.
 *
 * `imageDeleteEligible` returns false for three different reasons (transient,
 * protected, not-owned) and cannot tell them apart, so a caller must never
 * infer "protected-only" from `!imageDeleteEligible(row) && row.protected`:
 * that also matches a transient protected row, and a transient image has no
 * business opening a delete flow at all.
 *
 * The detail screen answers this case with an explanatory blocker carrying
 * "Unprotect image" rather than a dead menu item, and the list follows suit —
 * its row menu uses this to route into the confirm that already offers Unprotect
 * as its primary.
 */
export function imageBlockedByProtectionOnly(
  row: { status: string; protected: boolean; owner?: string; visibility: ImageVisibility },
  session: EditGateSession,
): boolean {
  if (isTransientImageStatus(row.status)) return false;
  if (!row.protected) return false;
  return imageEditGate(row, session).editable;
}
