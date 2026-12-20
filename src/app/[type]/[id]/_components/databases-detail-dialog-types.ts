/**
 * databases-detail-dialog-types.ts — shared dialog-open type for the
 * Managed Database detail screen. Mirrors
 * load-balancers-detail-dialog-types.ts: one discriminated union covers every
 * ConfirmDialog and FormDialog the screen can open, so exactly one `dialog`
 * piece of state drives all of them (never N separate booleans).
 */

export type OpenDialog =
  | { kind: "resize" }
  | { kind: "name" }
  | { kind: "access" }
  | { kind: "attachConfig" }
  | { kind: "upgrade" }
  | { kind: "confirmUpgrade"; versionId: string; versionName: string }
  | { kind: "createReplica" }
  | { kind: "backup" }
  | { kind: "addSchema" }
  | { kind: "addUser" }
  | { kind: "restart" }
  | { kind: "delete" }
  | { kind: "detachConfig" }
  | { kind: "promote" }
  | { kind: "detachReplica" }
  | { kind: "eject" }
  | { kind: "reset" }
  | { kind: "exposePublic"; values: { isPublic: boolean; cidrs: string[] } }
  | { kind: "delSchema"; name: string }
  | { kind: "editUser"; name: string; host: string }
  | { kind: "userAccess"; name: string; host: string }
  | { kind: "delUser"; name: string; host: string }
  | { kind: "delBackup"; id: string; name: string }
  | null;
