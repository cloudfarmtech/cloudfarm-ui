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

import { useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";

import * as trove from "@/lib/openstack/trove";
import { parseOpenStackError } from "@/lib/openstack/errors";
import { useTrackedMutation, opTitle, stateReportTitle, VERBS } from "@/lib/notifications";
import type { WriteOptions } from "@/hooks/use-database-configuration-actions";
import { assembleDatabaseDetailView, upgradeRefusal, type DatabaseDetailView } from "@/app/[type]/[id]/_components/databases-detail-view";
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

/** The Add User dialog's submit. Grants are set at creation; an existing
 *  user's name, host, password and grants change through `editUser` and
 *  `manageAccess`. */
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

/** The Edit User dialog's submit: the row it opened on and the keys that differ. */
export interface EditUserValues {
  user: UserRef;
  changes: trove.TroveUserUpdate;
}

/** The Manage Access dialog's submit: the databases to grant and to revoke. */
export interface ManageAccessValues {
  user: UserRef;
  grant: string[];
  revoke: string[];
}

/** True while each user write is in flight — feeds the dialogs' `pending`, which
 *  keeps them open across the round trip. */
export interface DatabaseDetailPending {
  editUser: boolean;
  manageAccess: boolean;
  upgrade: boolean;
}

/** What the confirm passes to `upgrade`. */
export interface UpgradeOptions {
  /** Called when the write settles, accepted or not. The confirm closes then:
   *  after a refusal or a failure the operator reopens the flow, which reads
   *  the database again, rather than resending from a dialog that is stale. */
  onSettled?: () => void;
}

/** An upgrade the console withheld; its message is the toast's sentence. */
class UpgradeWithheld extends Error {}

/** The Create Replica dialog's submit. Deliberately carries no flavor, volume,
 *  datastore or availability zone — see `databases-replica-body.ts`. */
export interface CreateReplicaValues {
  name: string;
  networkId: string;
  configurationId?: string;
  allowedCidrs?: string[];
}

/** The project-wide backup list the detail page reads its delete cascade from
 *  (`/database-backups` shares it): a backup created or deleted here changes it. */
const INVALIDATE_BACKUPS = (): QueryKey[] => [qk.databaseBackups.all];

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
  /** Accepted, not applied: the edit is a guest cast and the row catches up on
   *  the next read, so nothing polls. */
  editUser: (v: EditUserValues, opts?: WriteOptions) => void;
  /** One grant for everything added, then one revoke per removal, in order. */
  manageAccess: (v: ManageAccessValues, opts?: WriteOptions) => void;
  /** Upgrade to a datastore version, by its UUID. Accepted, not applied: the
   *  status turns UPGRADE and the detail poll carries it from there. Re-checks
   *  the gate on fresh reads before it sends, and ignores a call made while an
   *  earlier one is in flight. */
  upgrade: (datastoreVersionId: string, opts?: UpgradeOptions) => void;
  deleteBackup: (backupId: string, backupName: string) => void;
  pending: DatabaseDetailPending;
}

export function useDatabaseDetailActions(
  view: DatabaseDetailView,
  /** Called with a backup's id once Trove accepted its delete. */
  onBackupDeleteAccepted?: (backupId: string) => void,
): UseDatabaseDetailActionsResult {
  const router = useRouter();
  const queryClient = useQueryClient();
  const id = view.id;
  const name = view.name;
  const invalidateKeys = INVALIDATE(id);
  const backupInvalidateKeys = [...invalidateKeys, ...INVALIDATE_BACKUPS()];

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
    invalidateKeys: backupInvalidateKeys,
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

  const userLabel = (u: UserRef) => `${u.name}@${u.host}`;

  const editUserMut = useTrackedMutation<void, EditUserValues>({
    mutationFn: (v) => trove.updateUser(id, v.user, v.changes),
    messages: {
      pending: (v) => opTitle("pending", { verb: VERBS.update, type: "user", name: userLabel(v.user) }),
      success: (_d, v) => stateReportTitle(VERBS.update, { type: "user", name: userLabel(v.user) }),
      failure: (_e, v) => opTitle("error", { verb: VERBS.update, type: "user", name: userLabel(v.user) }),
      error: (err) => parseOpenStackError(err).message,
    },
    terminal: "accepted",
    resource: { type: "databases", id, name },
    invalidateKeys,
  });

  /** The grant lands before the first revoke and a failure stops the sequence,
   *  so a partial run leaves the earlier steps applied. The tracked mutation
   *  invalidates only on success, so the failure path refreshes the users and
   *  the user-access read itself — both sit under the detail prefix — and the
   *  open dialog then shows what actually landed. No toast retry: it would
   *  replay the submitted difference and 404 on a revoke that already went
   *  through. The dialog, still open on the refreshed read, is the retry. */
  const manageAccessMut = useTrackedMutation<void, ManageAccessValues>({
    mutationFn: async (v) => {
      try {
        if (v.grant.length > 0) await trove.grantUserAccess(id, v.user.name, v.user.host, v.grant);
        for (const database of v.revoke) {
          await trove.revokeUserAccess(id, v.user.name, v.user.host, database);
        }
      } catch (err) {
        void queryClient.invalidateQueries({ queryKey: qk.databaseDetail.all });
        throw err;
      }
    },
    messages: {
      pending: (v) => opTitle("pending", { verb: VERBS.update, type: "database access", name: userLabel(v.user) }),
      success: (_d, v) => opTitle("success", { verb: VERBS.update, type: "database access", name: userLabel(v.user) }),
      failure: (_e, v) => opTitle("error", { verb: VERBS.update, type: "database access", name: userLabel(v.user) }),
      error: (err) => parseOpenStackError(err).message,
    },
    invalidateKeys,
  });

  /**
   * The only gate on an upgrade is the console's, and the view it was opened on
   * can be stale by the time the operator confirms (the instance is polled only
   * while transitional). So the instance, every replica and the datastore list
   * are read again here and `upgradeRefusal` is applied to what came back. A
   * read that fails withholds the write: it is never sent on a guess.
   *
   * No toast retry: replaying an upgrade that failed after Trove recorded the
   * new version would send it again against a database already in ERROR.
   */
  const upgradeMut = useTrackedMutation<void, string>({
    mutationFn: async (datastoreVersionId) => {
      let fresh: DatabaseDetailView;
      let datastores: trove.TroveDatastoreEntry[];
      try {
        const { instance } = await trove.getInstance(id);
        const [replicaInstances, listed] = await Promise.all([
          Promise.all((instance.replicas ?? []).map(async (r) => (await trove.getInstance(r.id)).instance)),
          trove.listDatastores(),
        ]);
        fresh = assembleDatabaseDetailView({
          instance, flavor: null, databases: [], users: [], backups: [], projectBackups: "loading",
          replicaInstances, replicaOfInstance: null,
        });
        datastores = listed.datastores ?? [];
      } catch {
        throw new UpgradeWithheld(`Couldn’t re-check ${name} before upgrading, so nothing was changed.`);
      }
      const refusal = upgradeRefusal(fresh, datastores, datastoreVersionId);
      if (refusal) {
        // The page was showing a state the re-check just disproved; refresh it
        // so Upgrade stops looking available.
        void queryClient.invalidateQueries({ queryKey: qk.databaseDetail.all });
        throw new UpgradeWithheld(`Can’t upgrade ${name}: ${refusal}. Nothing was changed.`);
      }
      await trove.upgradeDatastoreVersion(id, datastoreVersionId);
    },
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.upgrade, type: "databases", name }),
      success: () => stateReportTitle(VERBS.upgrade, { type: "databases", name }),
      failure: () => opTitle("error", { verb: VERBS.upgrade, type: "databases", name }),
      error: (err) => (err instanceof UpgradeWithheld ? err.message : parseOpenStackError(err).message),
    },
    terminal: "accepted",
    resource: { type: "databases", id, name },
    invalidateKeys,
  });

  /** Held from the call until the write settles, because `isPending` only turns
   *  true on the render after a click and two clicks can land in between. */
  const upgradeInFlight = useRef(false);
  const upgrade = useCallback(
    (datastoreVersionId: string, opts?: UpgradeOptions) => {
      if (upgradeInFlight.current) return;
      upgradeInFlight.current = true;
      upgradeMut.mutate(datastoreVersionId, {
        onSettled: () => {
          upgradeInFlight.current = false;
          opts?.onSettled?.();
        },
      });
    },
    [upgradeMut],
  );

  const deleteBackupMut = useTrackedMutation<void, { id: string; name: string }>({
    mutationFn: async (b) => {
      await trove.deleteBackup(b.id);
      onBackupDeleteAccepted?.(b.id);
    },
    messages: {
      pending: (b) => opTitle("pending", { verb: VERBS.delete, type: "backup", name: b.name }),
      success: (_d, b) => opTitle("success", { verb: VERBS.delete, type: "backup", name: b.name }),
      failure: (_e, b) => opTitle("error", { verb: VERBS.delete, type: "backup", name: b.name }),
    },
    invalidateKeys: backupInvalidateKeys,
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
    editUser: (v, opts) => editUserMut.mutate(v, { onSuccess: opts?.onSuccess }),
    manageAccess: (v, opts) => manageAccessMut.mutate(v, { onSuccess: opts?.onSuccess }),
    upgrade,
    deleteBackup: (backupId, backupName) => deleteBackupMut.mutate({ id: backupId, name: backupName }),
    pending: { editUser: editUserMut.isPending, manageAccess: manageAccessMut.isPending, upgrade: upgradeMut.isPending },
  };
}
