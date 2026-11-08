import type { LockReasonKey } from "@/lib/notifications/copy";

/**
 * Per-resource facts for one action/field class (e.g. "edit" or "delete" —
 * call this once per class, since a fact like `protected` may only apply to
 * one class: Glance's `protected` flag blocks delete, not edit-metadata).
 */
export interface EditGateSubject {
  /** The resource's owning project id, when the resource type tracks one.
   * Leave undefined when the resource type carries no ownership data
   * (e.g. Load Balancers) — unknown ownership never locks a control. */
  ownerProjectId?: string;
  /** RBAC-shared with the caller's project (Networks/Security Groups
   * `shared`, Images `visibility === "shared"`) as opposed to merely owned
   * elsewhere. Only consulted when `ownerProjectId` doesn't match the
   * session — it picks the lock copy, not whether the control locks. */
  shared?: boolean;
  /** System-protected (Glance `protected`, Neutron's un-deletable default
   * security group). Locks the action for every caller, admin included. */
  protected?: boolean;
  /** The action needs an admin role regardless of ownership. For actions
   * that stay visible-but-locked for non-admins — fields that should be
   * hidden outright for non-admins never call this gate. */
  requiresAdmin?: boolean;
}

export interface EditGateSession {
  projectId: string | undefined;
  isAdmin: boolean;
}

export interface EditGateResult {
  editable: boolean;
  readOnly: boolean;
  lockReason?: LockReasonKey;
}

export function resourceEditGate(
  subject: EditGateSubject,
  session: EditGateSession,
): EditGateResult {
  if (subject.protected) {
    return { editable: false, readOnly: true, lockReason: "protected" };
  }
  if (subject.requiresAdmin && !session.isAdmin) {
    return { editable: false, readOnly: true, lockReason: "role" };
  }
  if (session.isAdmin) {
    return { editable: true, readOnly: false };
  }
  if (subject.ownerProjectId != null && subject.ownerProjectId !== session.projectId) {
    return subject.shared
      ? { editable: false, readOnly: true, lockReason: "shared" }
      : { editable: false, readOnly: true, lockReason: "not-owned" };
  }
  return { editable: true, readOnly: false };
}
