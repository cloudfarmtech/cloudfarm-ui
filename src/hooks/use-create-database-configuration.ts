"use client";

/**
 * use-create-database-configuration.ts — the datastore/version picker and the
 * tracked launcher behind the "Create Configuration Group" dialog on
 * `/database-configurations`.
 *
 * Transport: DIRECT to Trove via the proxy + X-Auth-Token (`troveBase()`).
 *
 * ONE picker read, `GET /datastores`, which returns every datastore AND its
 * versions in a single response — the same call `/databases/new` makes, sharing
 * `qk.databases.datastores` so opening either surface warms the other. It is
 * SHAPE-COMPATIBLE: both cache the bare `datastores` array.
 *
 * This hook keeps its own option shape rather than reusing
 * `useDatabaseCreatePickers`'s `DatastoreOption`, which carries version NAMES
 * only. A configuration group must be bound by version ID: the display string
 * ("11.4") repeats across datastores, and binding by name would let a MariaDB
 * group be created against a PostgreSQL version.
 */

import { useCallback, useMemo } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import * as trove from "@/lib/openstack/trove";
import { parseOpenStackError } from "@/lib/openstack/errors";
import { useScope } from "@/hooks/use-overview";
import { qk } from "@/lib/query-keys";
import { trackOperation, opTitle, VERBS } from "@/lib/notifications";

/* --------------------------------- picker --------------------------------- */

export interface ConfigurationVersionOption {
  /** The version's uuid — what the create body's `datastore.version` takes. */
  id: string;
  /** Display string, e.g. "11.4". */
  name: string;
}

export interface ConfigurationDatastoreOption {
  /** Trove's datastore name, e.g. "MariaDB" — what `datastore.type` takes. */
  name: string;
  /** Newest first. */
  versions: ConfigurationVersionOption[];
}

/** Newest-first by numeric segments, so "11.8" sorts above "11.4" above "10.6"
 *  (a plain string sort gets that wrong). Same comparator as the instance
 *  create form's. */
function byVersionDesc(a: ConfigurationVersionOption, b: ConfigurationVersionOption): number {
  const pa = a.name.split(".").map(Number);
  const pb = b.name.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pb[i] ?? 0) - (pa[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

export interface ConfigurationDatastorePickers {
  datastores: ConfigurationDatastoreOption[];
  isLoading: boolean;
}

export function useConfigurationDatastores(): ConfigurationDatastorePickers {
  const { projectId, region } = useScope();
  const enabled = projectId != null;

  const query = useQuery({
    queryKey: qk.databases.datastores(projectId, region),
    enabled,
    queryFn: async () => (await trove.listDatastores()).datastores,
  });

  const datastores = useMemo<ConfigurationDatastoreOption[]>(
    () =>
      (query.data ?? [])
        .map((d) => ({
          name: d.name,
          versions: (d.versions ?? [])
            // A version with no id cannot bind a group, so it is dropped rather
            // than offered as a choice that would fail on submit.
            .filter((v) => Boolean(v.id) && Boolean(v.name))
            .map((v) => ({ id: v.id, name: v.name }))
            .sort(byVersionDesc),
        }))
        // A datastore with no usable version would be a dead option.
        .filter((d) => d.versions.length > 0),
    [query.data],
  );

  return { datastores, isLoading: enabled && query.isLoading };
}

/* --------------------------------- launcher -------------------------------- */

export interface DatabaseConfigurationCreateValues {
  name: string;
  description: string;
  /** Datastore NAME ("MariaDB"). */
  datastore: string;
  /** Datastore VERSION ID (uuid). */
  versionId: string;
}

export interface UseCreateDatabaseConfigurationResult {
  launch: (values: DatabaseConfigurationCreateValues) => void;
}

/**
 * Build the `POST /configurations` body.
 *
 * `values` is sent as an EMPTY map deliberately. The group is created bare and
 * every parameter is set afterwards on the detail page, which is where the
 * datastore version's parameter catalogue, the type/range checks and the
 * "this re-applies to every attached database" consequence all live. Omitting
 * the key entirely is not the same thing: `_configuration_items_list` reads it
 * on the create path too, so an explicit `{}` states the intent.
 *
 * A blank description is omitted rather than sent as `""`, so a group with no
 * description reads back as `null` and renders the shared miss dash.
 */
export function buildConfigurationCreateBody(
  values: DatabaseConfigurationCreateValues,
): trove.TroveConfigurationCreateBody {
  const description = values.description.trim();
  return {
    name: values.name.trim(),
    ...(description ? { description } : {}),
    datastore: { type: values.datastore, version: values.versionId },
    values: {},
  };
}

export function useCreateDatabaseConfigurationLauncher(): UseCreateDatabaseConfigurationResult {
  const router = useRouter();
  const queryClient = useQueryClient();

  const launch = useCallback(
    (values: DatabaseConfigurationCreateValues) => {
      const name = values.name.trim() || "configuration group";
      const body = buildConfigurationCreateBody(values);

      const handle = trackOperation<{ id: string }>({
        title: opTitle("pending", { verb: VERBS.create, type: "database-configurations", name }),
        resource: { type: "database-configurations", name },
        run: async () => {
          const { configuration } = await trove.createConfiguration(body);
          return { id: configuration.id };
        },
        successTitle: opTitle("success", { verb: VERBS.create, type: "database-configurations", name }),
        errorTitle: opTitle("error", { verb: VERBS.create, type: "database-configurations", name }),
        // Trove's own fault, verbatim — it names the offending field on a 422.
        errorMessage: (err) => parseOpenStackError(err).message,
        onSuccess: (data) => {
          // Prefix match — the full key is scoped by project/region, and the
          // create dialog has no reason to know the current scope tuple.
          void queryClient.invalidateQueries({ queryKey: qk.databases.configurationsAll });
          // Straight to the new group. It is created EMPTY — the dialog says so
          // in as many words ("Add parameters from its page") — so the list is
          // never where the user wanted to be, and the detail page is the only
          // place the work continues.
          router.push(`/database-configurations/${data.id}`);
        },
      });
      handle.result.catch(() => {
        /* the error toast already surfaced the failure */
      });
    },
    [router, queryClient],
  );

  return { launch };
}
