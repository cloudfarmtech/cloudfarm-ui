"use client";

/**
 * use-create-database.ts — the pickers and the launcher behind `/databases/new`.
 *
 * API semantics: see the file header and per-call doc comments in
 * `src/lib/openstack/trove.ts`. The create screen owns copy and layout; this
 * file owns only where the option lists come from and what a submit does.
 *
 * Picker reads, all member-visible:
 *  - `GET /datastores`   — one call fills BOTH the datastore and version
 *    selects. Versions arrive unsorted and a datastore may carry no
 *    `default_version`, so the form sorts and picks the newest itself.
 *  - `GET /flavors`      — joined on `str_id`; the integer `id` can be null.
 *  - Neutron networks + router-interface ports — the two reads behind the
 *    router-attachment predicate (see `_lib/database-networks.ts`). A network
 *    without a router interface fails the build minutes AFTER a 200, so this
 *    pair is what keeps the form honest.
 *  - `GET /configurations` — filtered to the selected version by
 *    `datastore_version_id`.
 *  - Nova availability zones — AZ is an explicit required choice.
 *  - The backup list, only when the page was opened with `?backup=<id>`
 *    (`useRestoreSource`); it shares the backup page's query.
 *
 * Submit is a detached tracked operation, like every other create in the app:
 * fire, navigate, let the global toast carry the outcome. Trove's create is
 * synchronous-ish (200 with the full record) but the instance comes back in
 * BUILD, so acceptance is the terminal outcome and the list/detail status
 * carries the build.
 */

import { useCallback, useMemo } from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";

import * as trove from "@/lib/openstack/trove";
import * as neutron from "@/lib/openstack/neutron";
import { listAvailabilityZones } from "@/lib/openstack/nova";
import { parseOpenStackError } from "@/lib/openstack/errors";
import { getQueryClient } from "@/lib/query-client";
import { qk } from "@/lib/query-keys";
import { useScope } from "@/hooks/use-overview";
import {
  trackOperation,
  type TrackStore,
  type TrackedOperationHandle,
} from "@/lib/notifications";
import { opTitle, stateReportTitle, createErrorBody, VERBS } from "@/lib/notifications/copy";
import {
  buildDatabaseCreateBody,
  type DatabaseCreateInput,
} from "@/app/[type]/new/_lib/databases-create-body";
import {
  buildDatabaseReplicaBody,
  type DatabaseReplicaCreateInput,
} from "@/app/[type]/new/_lib/databases-replica-body";
import type { RestoreSource } from "@/app/[type]/new/_lib/databases-restore";
import {
  backupRestoreBlock,
  restoreMinVolumeGb,
} from "@/app/[type]/_components/_lib/database-backup-rules";
import {
  databaseNetworkOptions,
  networkPrecondition,
  ROUTER_INTERFACE_OWNERS,
  type DatabaseNetworkOption,
  type NetworkPrecondition,
} from "@/app/[type]/new/_lib/database-networks";

/* --------------------------------- pickers -------------------------------- */

export interface DatastoreVersionOption {
  /** Display string, e.g. "11.4" — what `datastore.version` takes on create. */
  name: string;
  /** The version's uuid. The ONLY thing a configuration group can be matched
   *  against: `name` repeats across datastores, so it cannot decide whether a
   *  group belongs to the selected version. */
  id: string;
}

export interface DatastoreOption {
  /** Trove's datastore name, e.g. "MariaDB" — what `datastore.type` takes. */
  name: string;
  /** Newest first. */
  versions: DatastoreVersionOption[];
}

export interface FlavorOption {
  strId: string;
  name: string;
  vcpus: number;
  /** GB, rounded from the API's MB. */
  ramGb: number;
}

export interface DatabaseCreatePickers {
  datastores: DatastoreOption[];
  flavors: FlavorOption[];
  networks: DatabaseNetworkOption[];
  precondition: NetworkPrecondition;
  availabilityZones: string[];
  configurations: { id: string; name: string; versionId?: string }[];
  isLoading: boolean;
}

/** Newest-first by numeric segments, so "11.8" sorts above "11.4" above "10.6"
 *  (a plain string sort gets that wrong). */
function byVersionDesc(a: DatastoreVersionOption, b: DatastoreVersionOption): number {
  const pa = a.name.split(".").map(Number);
  const pb = b.name.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pb[i] ?? 0) - (pa[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

export function useDatabaseCreatePickers(): DatabaseCreatePickers {
  const { projectId, region } = useScope();
  const enabled = projectId != null;

  const datastoresQuery = useQuery({
    queryKey: qk.databases.datastores(projectId, region),
    enabled,
    queryFn: async () => (await trove.listDatastores()).datastores,
  });

  const flavorsQuery = useQuery({
    queryKey: qk.databases.flavors(projectId, region),
    enabled,
    queryFn: async () => (await trove.listFlavors()).flavors,
  });

  const networksQuery = useQuery({
    queryKey: qk.databases.createNetworks(projectId, region),
    enabled,
    queryFn: async () => {
      // Both reads are needed to answer one question, so they settle together:
      // a network list without the router-interface ports cannot be filtered.
      const [nets, ...portPages] = await Promise.all([
        neutron.listNetworks(),
        ...ROUTER_INTERFACE_OWNERS.map((owner) => neutron.listPorts({ device_owner: owner })),
      ]);
      return { networks: nets.networks, ports: portPages.flatMap((p) => p.ports) };
    },
  });

  const configurationsQuery = useQuery({
    queryKey: qk.databases.configurations(projectId, region),
    enabled,
    queryFn: async () => {
      try {
        return (await trove.listConfigurations()).configurations;
      } catch {
        // An optional Advanced picker must never fail the form.
        return [];
      }
    },
  });

  const azQuery = useQuery({
    queryKey: qk.databases.availabilityZones(projectId, region),
    enabled,
    queryFn: async () => {
      try {
        const { availabilityZoneInfo } = await listAvailabilityZones();
        // Only zones that are actually up can host a new instance.
        return availabilityZoneInfo
          .filter((z) => z.zoneState?.available !== false)
          .map((z) => z.zoneName);
      } catch {
        return [] as string[];
      }
    },
  });

  const datastores = useMemo<DatastoreOption[]>(
    () =>
      (datastoresQuery.data ?? []).map((d) => ({
        name: d.name,
        versions: (d.versions ?? [])
          .filter((v) => v.name)
          .map((v) => ({ name: v.name, id: v.id }))
          .sort(byVersionDesc),
      })),
    [datastoresQuery.data],
  );

  const flavors = useMemo<FlavorOption[]>(
    () =>
      (flavorsQuery.data ?? []).map((f) => ({
        strId: f.str_id,
        name: f.name,
        vcpus: f.vcpus ?? 0,
        ramGb: Math.round((f.ram ?? 0) / 1024),
      })),
    [flavorsQuery.data],
  );

  const networks = useMemo(
    () =>
      databaseNetworkOptions(
        networksQuery.data?.networks ?? [],
        networksQuery.data?.ports ?? [],
        { projectId },
      ),
    [networksQuery.data, projectId],
  );

  return {
    datastores,
    flavors,
    networks,
    // Only meaningful once the read settled; a loading form must not claim the
    // project has no networks.
    precondition: networksQuery.isSuccess ? networkPrecondition(networks) : "ok",
    availabilityZones: azQuery.data ?? [],
    configurations: (configurationsQuery.data ?? []).map((c) => ({
      id: c.id,
      name: c.name,
      versionId: c.datastore_version_id,
    })),
    isLoading:
      datastoresQuery.isLoading || flavorsQuery.isLoading || networksQuery.isLoading,
  };
}

/**
 * The Create Replica dialog's network picker.
 *
 * A replica needs exactly the same network predicate as a fresh database —
 * a network with no router interface fails the build minutes AFTER a 200 — so
 * this reuses `databaseNetworkOptions` and, deliberately, the create form's
 * own query key: a user who visited `/databases/new` in this session pays
 * nothing for the dialog's picker, and vice versa.
 *
 * `enabled` is the dialog's open state: nothing is fetched until it opens.
 */
export interface DatabaseReplicaNetworks {
  networks: DatabaseNetworkOption[];
  /** `empty` is a settled read with no candidate network at all — distinct
   *  from a project whose networks exist but are all unrouted, which returns
   *  `ready` with every option disabled and its reason on it. */
  state: "ready" | "loading" | "error" | "empty";
  retry: () => void;
}

export function useDatabaseReplicaNetworks(enabled: boolean): DatabaseReplicaNetworks {
  const { projectId, region } = useScope();

  const query = useQuery({
    queryKey: qk.databases.createNetworks(projectId, region),
    enabled: enabled && projectId != null,
    queryFn: async () => {
      const [nets, ...portPages] = await Promise.all([
        neutron.listNetworks(),
        ...ROUTER_INTERFACE_OWNERS.map((owner) => neutron.listPorts({ device_owner: owner })),
      ]);
      return { networks: nets.networks, ports: portPages.flatMap((p) => p.ports) };
    },
  });

  const networks = useMemo(
    () =>
      databaseNetworkOptions(query.data?.networks ?? [], query.data?.ports ?? [], { projectId }),
    [query.data, projectId],
  );

  return {
    networks,
    state: query.data
      ? networks.length === 0
        ? "empty"
        : "ready"
      : query.isError
        ? "error"
        : "loading",
    retry: () => void query.refetch(),
  };
}

/* ------------------------------ restore source ----------------------------- */

/**
 * The backup `/databases/new?backup=<id>` was opened to restore, resolved
 * from the project's backup list.
 *
 * It reads the very query `/database-backups` reads — the same key and the
 * same `queryFn` — so arriving from that page costs no request, and no single
 * `GET /backups/{id}` is added. It does not poll: the form needs a verdict on
 * one backup, not a live list.
 *
 * `undefined` when there is no `backup` param (a plain create). Otherwise the
 * answer is derived data first, then error, then loading, so a project scope
 * that has not resolved yet (the query is disabled) reads as `loading`, never
 * as a missing backup.
 */
export function useRestoreSource(backupId: string | null | undefined): RestoreSource | undefined {
  const { projectId, region } = useScope();
  const query = useQuery({
    queryKey: qk.databaseBackups.list(projectId, region),
    enabled: !!backupId && projectId != null,
    queryFn: async () => (await trove.listBackups()).backups,
  });
  const { data, isError, refetch } = query;

  return useMemo<RestoreSource | undefined>(() => {
    if (!backupId) return undefined;
    if (data) {
      const backup = data.find((b) => b.id === backupId);
      if (!backup) return { state: "missing" };
      const ds = backup.datastore;
      // `backupRestoreBlock` already refuses a backup with no datastore type;
      // the `ds` check narrows the type and fails closed all the same.
      const reason = backupRestoreBlock(backup) ?? (ds ? null : "its datastore is unknown");
      if (reason || !ds) return { state: "blocked", name: backup.name, reason: reason ?? "its datastore is unknown" };
      return {
        state: "ready",
        id: backup.id,
        name: backup.name,
        datastoreType: ds.type,
        versionId: ds.version_id,
        versionName: ds.version,
        minVolumeGb: restoreMinVolumeGb(backup.size),
      };
    }
    if (isError) return { state: "error", retry: () => void refetch() };
    return { state: "loading" };
  }, [backupId, data, isError, refetch]);
}

/* -------------------------------- the submit ------------------------------- */

/**
 * Start the create as a detached tracked op. Pure of React so it can be called
 * immediately before navigating away. `store` is injectable for tests.
 */
export function startDatabaseCreate(
  input: DatabaseCreateInput,
  store?: TrackStore,
  successAction?: (id: string) => { label: string; onClick: () => void },
): TrackedOperationHandle<string> {
  const name = input.name.trim();
  const body = buildDatabaseCreateBody(input);

  return trackOperation<string>(
    {
      title: opTitle("pending", { verb: VERBS.create, type: "databases", name }),
      resource: { type: "databases", name },
      run: async () => (await trove.createInstance(body)).instance.id,
      // Create returns 200 with the full record, but the instance is in BUILD
      // and accepts connections minutes later. Acceptance is the terminal
      // outcome; the list/detail status column carries the build.
      terminal: "accepted",
      successTitle: stateReportTitle(VERBS.create, { type: "databases", name }),
      errorTitle: opTitle("error", { verb: VERBS.create, type: "databases", name }),
      errorMessage: (err) => createErrorBody("databases", parseOpenStackError(err).message),
      dropCodeOnOverride: true,
      successAction,
      onSuccess: () => {
        void getQueryClient().invalidateQueries({ queryKey: qk.databases.lists });
      },
    },
    store,
  );
}

/**
 * Start a REPLICA create as a detached tracked op — the Create Replica dialog's
 * submit, fired from the SOURCE database's detail page.
 *
 * Same op shape as `startDatabaseCreate` (200 with the full record, instance
 * comes back in BUILD, acceptance is terminal), with two deliberate
 * differences:
 *
 * - the caller does NOT navigate. The replication relationship is legible on
 *   the source's page and nowhere else, and a brand-new replica's own detail
 *   page shows nothing but BUILD; the source's Replicas section polls the new
 *   row in. The success toast still carries a one-click route to it.
 * - it invalidates the database-detail prefix as well as the list, because the
 *   new row belongs to a section of the page the user is still looking at.
 *
 * `name` is the replica's name, `sourceName` only ever appears in copy.
 */
export function startDatabaseReplicaCreate(
  input: DatabaseReplicaCreateInput,
  store?: TrackStore,
  successAction?: (id: string) => { label: string; onClick: () => void },
): TrackedOperationHandle<string> {
  const name = input.name.trim();
  const body = buildDatabaseReplicaBody(input);

  return trackOperation<string>(
    {
      title: opTitle("pending", { verb: VERBS.create, type: "databases", name }),
      resource: { type: "databases", name },
      run: async () => (await trove.createInstance(body)).instance.id,
      terminal: "accepted",
      successTitle: stateReportTitle(VERBS.create, { type: "databases", name }),
      errorTitle: opTitle("error", { verb: VERBS.create, type: "databases", name }),
      errorMessage: (err) => createErrorBody("databases", parseOpenStackError(err).message),
      dropCodeOnOverride: true,
      successAction,
      onSuccess: () => {
        const qc = getQueryClient();
        void qc.invalidateQueries({ queryKey: qk.databases.lists });
        // The WHOLE detail prefix, not the source's key: this function is
        // module-scope so it cannot reach `useScope()` for the
        // project/region tuple `qk.databaseDetail.detail` needs. The
        // over-invalidation costs one refetch of whichever detail page is
        // mounted, which is the source's — the only page this can be
        // launched from.
        void qc.invalidateQueries({ queryKey: qk.databaseDetail.all });
      },
    },
    store,
  );
}

/**
 * The form's `launch(input)` — fire, then navigate to the list ONCE THE CREATE
 * IS ACCEPTED.
 *
 * `run` is the POST alone and `terminal` is `"accepted"`, so the result promise
 * settles on Trove's answer, not on the build — the navigation is still
 * immediate for any successful create, and the user is not held on a form while
 * the instance spends minutes in BUILD.
 *
 * Navigating unconditionally would throw the filled form away on every
 * rejection. That is reachable in ordinary use: a project at its instance quota
 * gets a 413, and the operator would lose a completed form — name, flavor,
 * network, schema, user — to an error toast on a list page.
 */
export function useDatabaseCreateLauncher(): (input: DatabaseCreateInput) => void {
  const router = useRouter();
  return useCallback(
    (input: DatabaseCreateInput) => {
      startDatabaseCreate(input, undefined, (id) => ({
        label: "Open database",
        onClick: () => router.push(`/databases/${id}`),
      })).result.then(
        () => router.push("/databases"),
        () => {
          /* surfaced on the error toast; the form stays, filled in */
        },
      );
    },
    [router],
  );
}
