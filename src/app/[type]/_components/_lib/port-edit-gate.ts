import {
  resourceEditGate,
  type EditGateSession,
} from "@/lib/resource-edit-gate";
import { LOCK_REASON, LOCK_REASON_SHORT, type LockReasonKey } from "@/lib/notifications/copy";
import { attachmentOf, type AttachmentClass } from "./port-model";

/**
 * port-edit-gate.ts — whether the caller may edit/delete a port AT THE PORT
 * LEVEL. Two locks compose:
 *   1. system-managed — any non-empty `device_owner` (router/dhcp/floating-ip/
 *      octavia/instance/…) is owned by another service; read-only here for
 *      EVERYONE, admin included. Router/instance owners still get a "Go to …"
 *      affordance and (for instances) Detach — surfaced by the caller off
 *      `attachmentClass`, not this gate.
 *   2. ownership — an unattached port owned by another project falls through to
 *      the shared `resourceEditGate` (not-owned / shared / admin override).
 *
 * Mirrors `network-edit-gate.ts`. Reasons are copy the caller drops into a
 * plain-disabled control's `title` (`reason`) or a menu item's `hint` (`hint`)
 * — no lock glyph. Pure; import-safe from Node.
 *
 * SPEC: `Port.device_owner` and `PortPatch` in `src/lib/openstack/neutron.ts`.
 */

export interface PortGateSubject {
  deviceOwner: string;
  deviceId?: string;
  projectId?: string;
}

export interface PortGateResult {
  editable: boolean;
  readOnly: boolean;
  systemManaged: boolean;
  attachmentClass: AttachmentClass;
  /** Title-length reason for a disabled control; undefined when editable. */
  reason?: string;
  /** Short reason for a disabled menu item's hint; undefined when editable. */
  hint?: string;
  /** Set only for ownership locks (non-system) — the shared lexicon key. */
  lockReason?: LockReasonKey;
}

// System-owner reason copy (data, not UI). The router/instance cases point the
// user at where the port IS managed; everything else is a flat system lock.
const SYSTEM_REASON: Record<Exclude<AttachmentClass, "unattached">, { reason: string; hint: string }> = {
  instance: {
    reason: "Managed by its instance. Detach it from the instance to change or delete this port.",
    hint: "managed by its instance",
  },
  router: {
    reason: "Managed by its router. Change it from the router.",
    hint: "managed by its router",
  },
  system: {
    reason: "System-managed port. Not editable here.",
    hint: "system-managed port",
  },
};

export function portEditGate(
  subject: PortGateSubject,
  session: EditGateSession,
): PortGateResult {
  const attachment = attachmentOf(subject.deviceOwner, subject.deviceId, undefined);

  if (attachment.klass !== "unattached") {
    const copy = SYSTEM_REASON[attachment.klass];
    return {
      editable: false,
      readOnly: true,
      systemManaged: true,
      attachmentClass: attachment.klass,
      reason: copy.reason,
      hint: copy.hint,
    };
  }

  const g = resourceEditGate({ ownerProjectId: subject.projectId }, session);
  if (g.editable) {
    return { editable: true, readOnly: false, systemManaged: false, attachmentClass: "unattached" };
  }
  const key = g.lockReason ?? "not-owned";
  return {
    editable: false,
    readOnly: true,
    systemManaged: false,
    attachmentClass: "unattached",
    lockReason: key,
    reason: LOCK_REASON[key],
    hint: LOCK_REASON_SHORT[key],
  };
}
