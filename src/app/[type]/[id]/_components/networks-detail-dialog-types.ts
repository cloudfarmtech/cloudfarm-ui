/**
 * networks-detail-dialog-types.ts — shared dialog/toggle types for the
 * Network detail screen.
 *
 * Shared by the dialog components and the main screen (NetworksDetailClient.tsx) so the
 * dialogs do not depend on the client file.
 */

import type { EditGateSession } from "@/lib/resource-edit-gate";
import type { NetworkSubnetRow, PageState } from "./networks-detail-view";

/** A repeatable [from, to] input pair (allocation pool / host route). */
export type Pair = [string, string];

/** Raw form values emitted by SubnetDialog (the screen maps add vs edit). */
export interface SubnetFormValues {
  id?: string;
  name: string;
  ipVersion: "4" | "6";
  cidr: string;
  gateway: string;
  dhcp: boolean;
  dns: string;
  allocationPools: Pair[];
  hostRoutes: Pair[];
}

export type OpenDialog =
  | { kind: "editnet" }
  | { kind: "tags" }
  | { kind: "addsubnet" }
  | { kind: "editsubnet"; row: NetworkSubnetRow }
  | { kind: "confirmDelete" }
  | { kind: "delsubnet"; row: NetworkSubnetRow }
  | { kind: "blocker" }
  | null;

export interface Toggles {
  /** Read-only preview — disables every write action. */
  blocked: boolean;
  /** Admin role — reveals admin-only surfaces. Default false (project-user). */
  admin: boolean;
  pageState: PageState;
  /** Ownership/policy session facts for `networkEditGate`. See
   *  `src/lib/resource-edit-gate.ts`. */
  session: EditGateSession;
}
