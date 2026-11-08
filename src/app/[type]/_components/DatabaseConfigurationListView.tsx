"use client";

/**
 * DatabaseConfigurationListView — data container for the read-only Trove
 * configuration-group list (`/database-configurations`). Calls
 * `useDatabaseConfigurationList` (the live, fully-paged `GET /configurations`
 * read) and feeds the generic `ResourceListClient` the rows + loading / empty /
 * error wiring.
 *
 * No row menu and no selection bar — the reasons are API-side (full-replace
 * `PUT`, write-time re-apply to every attached database, attachment count
 * unavailable on the collection route) and are set out in
 * `database-configuration-config.tsx`. Every write verb lives on
 * `/database-configurations/[id]` instead.
 *
 * CREATE is the exception and lives here, as a dialog rather than a `/new`
 * route: a group is four fields and no parameter editor (the editor needs the
 * detail page's catalogue and consequence copy). `headerActions` and
 * `renderEmpty`'s CTA open the SAME `CreateDatabaseConfigurationDialog`,
 * rendered as a sibling of `ResourceListClient` — Dialog portals to
 * `document.body`, so its DOM position doesn't affect the render. Both read
 * their label from `createLabel`, so they cannot drift apart. This is the
 * `RouterListView` shape.
 *
 * Trove absent from the service catalog renders the non-retryable
 * `unavailable` state instead of the retryable load error, by the
 * same `hasService("trove")` catalog probe `DatabaseListView` uses: `troveBase()`
 * throws the SAME code-less Error for a missing catalog entry AND for a session
 * with no active project, so keying the copy off `fault.code == null` would
 * mislabel one of them. The copy is imported from `database-config` rather than
 * reworded — same service, same absence, same remedy.
 */

import { useState } from "react";
import * as React from "react";

import { hasService } from "@/lib/openstack/catalog";
import { Button } from "@/components/ui/button";
import { PlusIcon, DbConfigIcon } from "@/components/icons";

import { useDatabaseConfigurationList } from "@/hooks/use-database-configurations";
import { useDatabaseConfigurationListActions } from "@/hooks/use-database-configuration-list-actions";
import { useDatabaseConfigurationListController } from "./database-configuration-list-controller";
import { ResourceListClient } from "./ResourceListClient";
import { ListEmpty, ListUnavailable } from "./states";
import {
  DATABASES_CATALOG_MISSING_MESSAGE,
  DATABASES_CATALOG_MISSING_TITLE,
} from "./database-config";
import { databaseConfigurationsConfig } from "./database-configuration-config";
import { CreateDatabaseConfigurationDialog } from "./CreateDatabaseConfigurationDialog";

export function DatabaseConfigurationListView() {
  const [autoRefreshMs, setAutoRefreshMs] = useState<number | null>(null);

  const { rows, isLoading, isError, refetch, dataUpdatedAt } = useDatabaseConfigurationList(autoRefreshMs);
  const { removeConfigurations } = useDatabaseConfigurationListActions();

  const [createOpen, setCreateOpen] = React.useState(false);
  const openCreate = React.useCallback(() => setCreateOpen(true), []);

  const available = hasService("trove");

  const config = React.useMemo(() => {
    const base = {
      ...databaseConfigurationsConfig,
      // ListEmpty hardcodes PlusIcon, so the header CTA draws the plus too —
      // see NetworkListView.
      headerActions: () => (
        <Button
          variant="primary"
          // 16/1.9 — the create-CTA plus, the shared `resource-list` geometry
          // that the list routes compose.
          iconLeft={<PlusIcon size={16} strokeWidth={1.9} />}
          onClick={openCreate}
        >
          {databaseConfigurationsConfig.createLabel}
        </Button>
      ),
      renderEmpty: () => (
        <ListEmpty
          icon={<DbConfigIcon size={34} strokeWidth={1.6} aria-hidden="true" />}
          title={databaseConfigurationsConfig.emptyTitle}
          message={databaseConfigurationsConfig.emptyMessage}
          onClick={openCreate}
          createLabel={databaseConfigurationsConfig.createLabel}
        />
      ),
      useController: (deps: Parameters<typeof useDatabaseConfigurationListController>[0]) =>
        useDatabaseConfigurationListController(deps, { onDelete: removeConfigurations }),
    };
    if (available) return base;
    return {
      ...base,
      // The header CTA stays even with Trove absent, so the `unavailable`
      // state keeps the same header as the loaded list.
      renderError: () => (
        <ListUnavailable
          title={DATABASES_CATALOG_MISSING_TITLE}
          message={DATABASES_CATALOG_MISSING_MESSAGE}
        />
      ),
    };
  }, [available, openCreate, removeConfigurations]);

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
      <CreateDatabaseConfigurationDialog open={createOpen} onClose={() => setCreateOpen(false)} />
    </>
  );
}
