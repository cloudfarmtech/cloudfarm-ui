/**
 * port-action-set.ts — PURE placement of the port detail action-bar controls by
 * attachment class. Enablement is applied separately from the edit gate; this
 * only decides WHICH controls sit in the primary cluster vs the "More" overflow
 * menu.
 *
 *   instance   → primary [Go to instance, Detach]   more [Edit, Add fixed IP]
 *   router     → primary [Go to router]             more [Edit, Add fixed IP, Delete]
 *   unattached → primary [Edit, Add fixed IP]        more [Delete]
 *   system     → primary [ ]                         more [Edit, Add fixed IP, Delete]
 *
 * "Add address pair" is never in this bar, for any attachment class: it belongs
 * to the Address Pairs section's own header alone (its Add button),
 * unconditional on populated vs. empty.
 *
 * Side-effect-free — exported for the unit tests.
 */

import type { AttachmentClass } from "@/app/[type]/_components/_lib/port-model";

export type PortActionKey =
  | "edit"
  | "addFixedIp"
  | "delete"
  | "detach"
  | "goInstance"
  | "goRouter";

export interface PortActionSet {
  /** Visible cluster (in order). */
  primary: PortActionKey[];
  /** Overflow "More" menu (in order). */
  more: PortActionKey[];
}

export function portActionSet(cls: AttachmentClass): PortActionSet {
  switch (cls) {
    case "instance":
      return { primary: ["goInstance", "detach"], more: ["edit", "addFixedIp"] };
    case "router":
      return { primary: ["goRouter"], more: ["edit", "addFixedIp", "delete"] };
    case "unattached":
      return { primary: ["edit", "addFixedIp"], more: ["delete"] };
    case "system":
    default:
      return { primary: [], more: ["edit", "addFixedIp", "delete"] };
  }
}

/** The short, menu-sized disabled reason surfaced on gated More items — distinct
 *  from the full edit-gate reason (which is honest but too long for a menu row). */
export function portActionShortReason(cls: AttachmentClass): string {
  switch (cls) {
    case "instance":
      return "managed by its instance";
    case "router":
      return "managed by its router";
    case "system":
      return "system-managed port";
    case "unattached":
    default:
      return "";
  }
}
