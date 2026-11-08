"use client";

/**
 * RouterListView — data container for the Routers list. Wires the Neutron
 * query into the generic `ResourceListClient`; the selection bar, row menu and
 * delete dialog live in `useRouterListController`, wired through
 * `routersConfig.useController`.
 *
 * Two pieces stay here rather than in the controller because they both need
 * the `admin` flag this view already resolves for the query, and
 * `GenericResourceConfig`/`ListControllerDeps` have no admin slot:
 *   - the admin-only Project column (spliced into `routersConfig.columns` via
 *     `withProjectColumn`);
 *   - the Create-Router affordance — `headerActions` (header button) and
 *     `renderEmpty`'s CTA both open the SAME `CreateRouterDialog`, rendered
 *     here as a sibling of `ResourceListClient` (Dialog portals to
 *     `document.body`, so its DOM position doesn't affect the render).
 */

import { useState } from "react";
import * as React from "react";

import { useRouterList } from "@/hooks/use-routers";
import { useSessionSnapshot } from "@/hooks/use-session-snapshot";
import { Button } from "@/components/ui/button";
import { PlusIcon, RouterListEmptyIcon } from "@/components/icons";
import { ResourceListClient } from "./ResourceListClient";
import { routersConfig, withProjectColumn } from "./router-config";
import { CreateRouterDialog } from "./CreateRouterDialog";
import { ListEmpty } from "./states";

export function RouterListView() {
  const { admin } = useSessionSnapshot();

  const [autoRefreshMs, setAutoRefreshMs] = useState<number | null>(null);

  const { rows, isLoading, isError, refetch, dataUpdatedAt } = useRouterList(autoRefreshMs);

  const [createOpen, setCreateOpen] = React.useState(false);
  const openCreate = React.useCallback(() => setCreateOpen(true), []);

  const config = React.useMemo(
    () => ({
      ...routersConfig,
      columns: admin ? withProjectColumn(routersConfig.columns) : routersConfig.columns,
      headerActions: () => (
        // The header button draws PlusIcon directly, matching the empty state's
        // CTA: ListEmpty hardcodes PlusIcon.
        <Button variant="primary" iconLeft={<PlusIcon size={18} strokeWidth={1.8} />} onClick={openCreate}>
          {routersConfig.createLabel}
        </Button>
      ),
      renderEmpty: () => (
        <ListEmpty
          icon={<RouterListEmptyIcon size={34} strokeWidth={1.6} aria-hidden="true" />}
          title={routersConfig.emptyTitle}
          message={routersConfig.emptyMessage}
          onClick={openCreate}
          createLabel={routersConfig.createLabel}
        />
      ),
    }),
    [admin, openCreate],
  );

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
      <CreateRouterDialog open={createOpen} onClose={() => setCreateOpen(false)} admin={admin} />
    </>
  );
}
