/**
 * load-balancers-detail-dialog-types.ts — shared dialog-open type for the
 * Load Balancer detail screen.
 *
 * Lives in its own file so the dialog components and the main screen can share it
 * without depending on the monolithic client file.
 */

import type {
  LbListener,
  LbPool,
  LbMember,
  LbHealthMonitor,
  LbL7Policy,
  LbL7Rule,
} from "./load-balancers-detail-view";

export type OpenDialog =
  | { kind: "editlb" }
  | { kind: "tags" }
  | { kind: "listener"; row: LbListener | null }
  /* `listener` is null when editing a pool no listener routes to — a
     detached pool has no owning listener, and editing never needs one
     (only Add does, to decide whether to claim the default slot). */
  | { kind: "pool"; listener: LbListener | null; row: LbPool | null }
  | { kind: "member"; pool: LbPool; row: LbMember | null }
  | { kind: "hm"; pool: LbPool; row: LbHealthMonitor | null }
  | { kind: "l7"; listener: LbListener; row: LbL7Policy | null }
  | { kind: "rule"; policy: LbL7Policy; row: LbL7Rule | null }
  | { kind: "deletelb" }
  | { kind: "deletelistener"; row: LbListener }
  | { kind: "deletepool"; row: LbPool }
  | { kind: "deletemember"; pool: LbPool; row: LbMember }
  | { kind: "deletehm"; pool: LbPool; row: LbHealthMonitor }
  | { kind: "deletel7"; row: LbL7Policy }
  | { kind: "deleterule"; policy: LbL7Policy; row: LbL7Rule }
  | { kind: "ruleadminstate"; policy: LbL7Policy; row: LbL7Rule; adminStateUp: boolean }
  | { kind: "failover" }
  | null;
