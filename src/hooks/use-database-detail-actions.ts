"use client";

/**
 * use-database-detail-actions.ts — maps every Managed Database detail-page
 * dialog/action submit to its Trove call as a TRACKED sonner operation
 * (pending → accepted | error), mirroring use-load-balancer-detail-actions.ts.
 *
 * Transport: all writes go DIRECT to Trove via the proxy + X-Auth-Token
 * (`troveBase()`). Every mutation invalidates the database-detail query
 * prefix (re-polls the instance).
 *
 * Settle model: EVERY write here is accept-and-return. Trove instance actions
 * return 202 and put the instance into a transitional `status`
 * (BUILD/RESIZE/REBOOT/BACKUP/UPGRADE/PROMOTE/EJECT/DETACH) while the
 * taskmanager reconciles; nothing in the response confirms completion. So
 * every operation ends at acceptance with the state-report title, and the
 * poll this hook's `invalidateKeys` triggers carries the reconciliation —
 * the same model as Load Balancers.
 *
 * `PUT /instances/{id}` accepts at most ONE attribute besides `name` per call
 * (a hard Trove API constraint, `400` otherwise; see `updateInstance` in
 * src/lib/openstack/trove.ts). Each mutable concern below is therefore its own
 * call, never combined.
 */

import { useCallback } from "react";
import { useRouter } from "next/navigation";
import type { QueryKey } from "@tanstack/react-query";

import * as trove from "@/lib/openstack/trove";
import { useTrackedMutation, opTitle, stateReportTitle, VERBS } from "@/lib/notifications";
import type { DatabaseDetailView } from "@/app/[type]/[id]/_components/databases-detail-view";
import { qk } from "@/lib/query-keys";
import { startDatabaseReplicaCreate } from "@/hooks/use-create-database";

/* ------------------------------ submit payloads --------------------------- */

export interface ResizeValues {
  flavorStrId: string;
  volumeSize: number;
}

export interface AccessValues {
  isPublic: boolean;
  cidrs: string[];
}

/** The Add User dialog's submit. Grants are set HERE and nowhere else — this
 *  screen has no edit-user surface, because a Trove user is identified by
 *  (name, host) and there is no rename path worth the ambiguity. Changing a
 *  user means deleting it and adding it again. */
export interface AddUserValues {
  name: string;
  host: string;
  password: string;
  databases: string[];
}

/** A user row's identity. Both halves are needed to address it. */
export interface UserRef {
  name: string;
  host: string;
}

/** The Create Replica dialog's submit. Deliberately carries no flavor, volume,
 *  datastore or availability zone — see `databases-replica-body.ts`. */
export interface CreateReplicaValues {
  name: string;
  networkId: string;
  configurationId?: string;
  allowedCidrs?: string[];
}

const INVALIDATE = (id: string): QueryKey[] => [qk.databaseDetail.all, [...qk.databaseDetail.all, id]];

export interface UseDatabaseDetailActionsResult {
  restart: () => void;
  resize: (v: ResizeValues) => void;
  backupNow: (name: string) => void;
  editName: (name: string) => void;
  editAccess: (v: AccessValues) => void;
  attachConfiguration: (configurationId: string) => void;
  detachConfiguration: () => void;
  createReplica: (v: CreateReplicaValues) => void;
  promote: () => void;
  detachReplica: () => void;
  ejectReplicaSource: () => void;
  resetStatus: () => void;
  deleteDatabase: () => Promise<void>;
  addSchema: (name: string) => void;
  deleteSchema: (name: string) => void;
  addUser: (v: AddUserValues) => void;
  deleteUser: (user: UserRef) => void;
  deleteBackup: (backupId: string, backupName: string) => void;
}

export function useDatabaseDetailActions(view: DatabaseDetailView): UseDatabaseDetailActionsResult {
  const router = useRouter();
  const id = view.id;
  const name = view.name;
  const invalidateKeys = INVALIDATE(id);

  const restartMut = useTrackedMutation<void, void>({
    mutationFn: () => trove.instanceAction(id, { restart: {} }),
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.restart, type: "databases", name }),
      success: () => stateReportTitle(VERBS.restart, { type: "databases", name }),
      failure: () => opTitle("error", { verb: VERBS.restart, type: "databases", name }),
    },
    terminal: "accepted",
    resource: { type: "databases", id, name },
    invalidateKeys,
    retry: true,
  });

  /** Two independent Trove calls (flavor resize, volume resize) behind one
   *  dialog submit — the form always shows both fields, but only the changed
   *  ones need to fire; both are safe to call unconditionally since Trove
   *  no-ops a resize to the current value. */
  const resizeMut = useTrackedMutation<void, ResizeValues>({
    mutationFn: async (v) => {
      if (v.flavorStrId && v.flavorStrId !== view.flavorStrId) {
        await trove.instanceAction(id, { resize: { flavorRef: v.flavorStrId } });
      }
      if (v.volumeSize && v.volumeSize !== view.volumeSize) {
        await trove.instanceAction(id, { resize: { volume: { size: v.volumeSize } } });
      }
    },
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.resize, type: "databases", name }),
      success: () => stateReportTitle(VERBS.resize, { type: "databases", name }),
      failure: () => opTitle("error", { verb: VERBS.resize, type: "databases", name }),
    },
    terminal: "accepted",
    resource: { type: "databases", id, name },
    invalidateKeys,
    retry: true,
  });

  const backupNowMut = useTrackedMutation<{ backup: trove.TroveBackup }, string>({
    mutationFn: (backupName) => trove.createBackup({ name: backupName, instance: id }),
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.backup, type: "databases", name }),
      success: () => stateReportTitle(VERBS.backup, { type: "databases", name }),
      failure: () => opTitle("error", { verb: VERBS.backup, type: "databases", name }),
    },
    terminal: "accepted",
    resource: { type: "databases", id, name },
    invalidateKeys,
    retry: true,
  });

  const editNameMut = useTrackedMutation<void, string>({
    mutationFn: (newName) => trove.updateInstance(id, { name: newName.trim() }),
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.edit, type: "databases", name }),
      success: () => stateReportTitle(VERBS.edit, { type: "databases", name }),
      failure: () => opTitle("error", { verb: VERBS.edit, type: "databases", name }),
    },
    terminal: "accepted",
    resource: { type: "databases", id, name },
    invalidateKeys,
    retry: true,
  });

  const editAccessMut = useTrackedMutation<void, AccessValues>({
    mutationFn: (v) =>
      trove.updateInstance(id, { access: { is_public: v.isPublic, allowed_cidrs: v.cidrs } }),
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.edit, type: "databases", name }),
      success: () => stateReportTitle(VERBS.edit, { type: "databases", name }),
      failure: () => opTitle("error", { verb: VERBS.edit, type: "databases", name }),
    },
    terminal: "accepted",
    resource: { type: "databases", id, name },
    invalidateKeys,
    retry: true,
  });


  const attachConfigMut = useTrackedMutation<void, string>({
    mutationFn: (configurationId) => trove.updateInstance(id, { configuration: configurationId }),
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.attach, type: "configuration group", name: "" }),
      success: () => opTitle("success", { verb: VERBS.attach, type: "configuration group", name: "" }),
      failure: () => opTitle("error", { verb: VERBS.attach, type: "configuration group", name: "" }),
    },
    invalidateKeys,
    retry: true,
  });

  /** Detach = `PUT` with an empty `instance` object (not an action, not a null
   *  configuration field). */
  const detachConfigMut = useTrackedMutation<void, void>({
    mutationFn: () => trove.updateInstance(id, {}),
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.detach, type: "configuration group", name: "" }),
      success: () => opTitle("success", { verb: VERBS.detach, type: "configuration group", name: "" }),
      failure: () => opTitle("error", { verb: VERBS.detach, type: "configuration group", name: "" }),
    },
    invalidateKeys,
    retry: true,
  });

  const promoteMut = useTrackedMutation<void, void>({
    mutationFn: () => trove.instanceAction(id, { promote_to_replica_source: {} }),
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.promote, type: "databases", name }),
      success: () => stateReportTitle(VERBS.promote, { type: "databases", name }),
      failure: () => opTitle("error", { verb: VERBS.promote, type: "databases", name }),
    },
    terminal: "accepted",
    resource: { type: "databases", id, name },
    invalidateKeys,
    retry: true,
  });

  /** `PUT {"instance":{"replica_of":null}}` — detach, not an action. */
  const detachReplicaMut = useTrackedMutation<void, void>({
    mutationFn: () => trove.updateInstance(id, { replica_of: null }),
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.detach, type: "databases", name }),
      success: () => stateReportTitle(VERBS.detach, { type: "databases", name }),
      failure: () => opTitle("error", { verb: VERBS.detach, type: "databases", name }),
    },
    terminal: "accepted",
    resource: { type: "databases", id, name },
    invalidateKeys,
    retry: true,
  });

  const ejectMut = useTrackedMutation<void, void>({
    mutationFn: () => trove.instanceAction(id, { eject_replica_source: {} }),
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.eject, type: "databases", name }),
      success: () => stateReportTitle(VERBS.eject, { type: "databases", name }),
      failure: () => opTitle("error", { verb: VERBS.eject, type: "databases", name }),
    },
    terminal: "accepted",
    resource: { type: "databases", id, name },
    invalidateKeys,
    retry: true,
  });

  /** `rule:admin` only — the screen gates the trigger with `isAdminRoles`. */
  const resetStatusMut = useTrackedMutation<void, void>({
    mutationFn: () => trove.instanceAction(id, { reset_status: {} }),
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.reset, type: "status", name: "" }),
      success: () => opTitle("success", { verb: VERBS.reset, type: "status", name: "" }),
      failure: () => opTitle("error", { verb: VERBS.reset, type: "status", name: "" }),
    },
    invalidateKeys,
    retry: true,
  });

  const deleteMut = useTrackedMutation<void, void>({
    mutationFn: () => trove.deleteInstance(id),
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.delete, type: "databases", name }),
      success: () => stateReportTitle(VERBS.delete, { type: "databases", name }),
      failure: () => opTitle("error", { verb: VERBS.delete, type: "databases", name }),
    },
    terminal: "accepted",
    resource: { type: "databases", id, name },
    invalidateKeys,
    retry: true,
  });

  const addSchemaMut = useTrackedMutation<void, string>({
    mutationFn: (schemaName) => trove.createDatabase(id, schemaName),
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.add, type: "database", name: "" }),
      success: () => opTitle("success", { verb: VERBS.add, type: "database", name: "" }),
      failure: () => opTitle("error", { verb: VERBS.add, type: "database", name: "" }),
    },
    invalidateKeys,
    retry: true,
  });

  const deleteSchemaMut = useTrackedMutation<void, string>({
    mutationFn: (schemaName) => trove.deleteDatabase(id, schemaName),
    messages: {
      pending: (schemaName) => opTitle("pending", { verb: VERBS.delete, type: "database", name: schemaName }),
      success: (_d, schemaName) => opTitle("success", { verb: VERBS.delete, type: "database", name: schemaName }),
      failure: (_e, schemaName) => opTitle("error", { verb: VERBS.delete, type: "database", name: schemaName }),
    },
    invalidateKeys,
    retry: true,
  });

  /** Grants ride the create body — Trove takes `databases` on `POST /users`,
   *  so a user arrives with its access already set and needs no second call. */
  const addUserMut = useTrackedMutation<void, AddUserValues>({
    mutationFn: (v) =>
      trove.createUser(id, {
        name: v.name,
        password: v.password,
        host: v.host || "%",
        databases: v.databases.map((name) => ({ name })),
      }),
    messages: {
      pending: (v) => opTitle("pending", { verb: VERBS.add, type: "user", name: v.name }),
      success: (_d, v) => opTitle("success", { verb: VERBS.add, type: "user", name: v.name }),
      failure: (_e, v) => opTitle("error", { verb: VERBS.add, type: "user", name: v.name }),
    },
    invalidateKeys,
    retry: true,
  });

  const deleteUserMut = useTrackedMutation<void, UserRef>({
    mutationFn: (u) => trove.deleteUser(id, u.name, u.host),
    messages: {
      pending: (u) => opTitle("pending", { verb: VERBS.delete, type: "user", name: `${u.name}@${u.host}` }),
      success: (_d, u) => opTitle("success", { verb: VERBS.delete, type: "user", name: `${u.name}@${u.host}` }),
      failure: (_e, u) => opTitle("error", { verb: VERBS.delete, type: "user", name: `${u.name}@${u.host}` }),
    },
    invalidateKeys,
    retry: true,
  });

  const deleteBackupMut = useTrackedMutation<void, { id: string; name: string }>({
    mutationFn: (b) => trove.deleteBackup(b.id),
    messages: {
      pending: (b) => opTitle("pending", { verb: VERBS.delete, type: "backup", name: b.name }),
      success: (_d, b) => opTitle("success", { verb: VERBS.delete, type: "backup", name: b.name }),
      failure: (_e, b) => opTitle("error", { verb: VERBS.delete, type: "backup", name: b.name }),
    },
    invalidateKeys,
    retry: true,
  });

  /**
   * Create Replica is the one write on this screen that is NOT a
   * `useTrackedMutation`: it creates a different resource, and the toast has to
   * carry a route to it, which only `trackOperation`'s `successAction` offers.
   * Same detached shape as the create form's own submit.
   *
   * No navigation — the replication relationship is legible here and nowhere
   * else, and the new replica's own page shows nothing but BUILD. The op
   * invalidates this detail's prefix, so the Replicas section polls the row in.
   */
  const createReplica = useCallback(
    (v: CreateReplicaValues) => {
      startDatabaseReplicaCreate(
        { ...v, sourceId: id },
        undefined,
        (replicaId) => ({
          label: "Open replica",
          onClick: () => router.push(`/databases/${replicaId}`),
        }),
      ).result.catch(() => {
        /* surfaced on the error toast */
      });
    },
    [id, router],
  );

  /** Back to the list the instance was deleted from, never the dashboard —
   *  that is where an operator confirms it is gone and carries on. */
  const deleteDatabase = useCallback(async () => {
    await deleteMut.mutateAsync();
    router.push("/databases");
  }, [deleteMut, router]);

  return {
    restart: () => restartMut.mutate(),
    resize: (v) => resizeMut.mutate(v),
    backupNow: (backupName) => backupNowMut.mutate(backupName),
    editName: (newName) => editNameMut.mutate(newName),
    editAccess: (v) => editAccessMut.mutate(v),
    attachConfiguration: (configurationId) => attachConfigMut.mutate(configurationId),
    detachConfiguration: () => detachConfigMut.mutate(),
    createReplica,
    promote: () => promoteMut.mutate(),
    detachReplica: () => detachReplicaMut.mutate(),
    ejectReplicaSource: () => ejectMut.mutate(),
    resetStatus: () => resetStatusMut.mutate(),
    deleteDatabase,
    addSchema: (schemaName) => addSchemaMut.mutate(schemaName),
    deleteSchema: (schemaName) => deleteSchemaMut.mutate(schemaName),
    addUser: (v) => addUserMut.mutate(v),
    deleteUser: (user) => deleteUserMut.mutate(user),
    deleteBackup: (backupId, backupName) => deleteBackupMut.mutate({ id: backupId, name: backupName }),
  };
}
