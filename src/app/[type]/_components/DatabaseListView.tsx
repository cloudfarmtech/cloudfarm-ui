"use client";

/**
 * DatabaseListView — data container for the Managed Database (Trove) instance
 * list (`/databases`). Calls `useDatabaseList` (the live
 * `GET /instances/detail` read, joined against the flavor catalogue by
 * `str_id`) and feeds the generic `ResourceListClient` the rows + loading /
 * empty / error wiring.
 *
 * DELETE-ONLY selection bar: the checkbox column and
 * `useDatabasesListController` give this list the same select-and-act shape
 * every other collection screen has, over the live fan-out in
 * `useDatabaseListActions`. No row menu, and no other verb — restart, resize,
 * replica and configuration actions stay on `/databases/[id]`, which
 * already ships them; see the block comment in `database-config.tsx` for why.
 * The controller is wired HERE rather than in the config because a config is a
 * static module and cannot call the delete hook.
 *
 * Trove absent from the service catalog renders the non-retryable
 * `unavailable` state instead of the retryable load error — the
 * read fails in the client with nothing on the wire, so a Retry there is an
 * affordance that can never succeed. The split is made by `hasService("trove")`,
 * an explicit catalog probe: `troveBase()` throws the SAME code-less Error for
 * a missing catalog entry AND for a session with no active project, so keying
 * the copy off `fault.code == null` would mislabel one of them. Every other
 * failure keeps the shared `ListError` (config `title` + `errorServiceLabel`).
 */

import { useState } from "react";
import * as React from "react";

import { hasService } from "@/lib/openstack/catalog";

import { useDatabaseList } from "@/hooks/use-databases";
import { useDatabaseListActions } from "@/hooks/use-database-list-actions";
import { useDatabasesListController } from "./databases-list-controller";
import { ResourceListClient } from "./ResourceListClient";
import { useFlavorCellLink } from "./cross-link-dialogs";
import { ListUnavailable } from "./states";
import {
  buildDatabaseColumns,
  DATABASES_CATALOG_MISSING_MESSAGE,
  DATABASES_CATALOG_MISSING_TITLE,
  databasesConfig,
} from "./database-config";

export function DatabaseListView() {
  const [autoRefreshMs, setAutoRefreshMs] = useState<number | null>(null);

  const { rows, isLoading, isError, refetch, dataUpdatedAt } = useDatabaseList(autoRefreshMs);
  const { removeDatabases } = useDatabaseListActions();

  const available = hasService("trove");

  // A Trove flavor IS a Nova flavor, so the Flavor column opens the shared
  // ViewFlavorDialog resolved out of the Nova catalogue — exactly what
  // `/databases/[id]` already does for the same field.
  const { flavorFor, openFlavor, flavorDialog } = useFlavorCellLink();

  const config = React.useMemo(() => {
    const base = {
      ...databasesConfig,
      columns: buildDatabaseColumns({ flavorFor, openFlavor }),
      useController: (deps: Parameters<typeof useDatabasesListController>[0]) =>
        useDatabasesListController(deps, { onDelete: removeDatabases }),
    };
    if (available) return base;
    return {
      ...base,
      renderError: () => (
        <ListUnavailable
          title={DATABASES_CATALOG_MISSING_TITLE}
          message={DATABASES_CATALOG_MISSING_MESSAGE}
        />
      ),
    };
  }, [available, removeDatabases, flavorFor, openFlavor]);

  return (
    <>
      <ResourceListClient
        config={config}
        rows={rows}
        isLoading={isLoading}
        isError={isError}
        onRetry={refetch}
        onRefresh={refetch}
        onAutoRefreshChange={setAutoRefreshMs}
        lastUpdatedAt={dataUpdatedAt}
      />
      {flavorDialog}
    </>
  );
}
