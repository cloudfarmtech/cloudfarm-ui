"use client";

/**
 * KeyPairListView — data container for the Key Pairs list. Calls the
 * `useKeypairList` TanStack Query hook (the only place server state is read for
 * this screen) and feeds the generic `ResourceListClient` its rows
 * + loading / empty / error wiring. The live Nova os-keypairs list + create /
 * import / delete are pinned below microversion 2.92 so server-side key
 * generation — the Create reveal — keeps working. No layout lives here.
 *
 * Also composes the config `ResourceListClient` renders from: the static
 * `keypairsConfig` plus the dialog-state-dependent pieces (columns/headerActions/
 * renderEmpty/dialogs) `useKeypairsListController` builds — called directly here
 * (a real top-level hook call) so the Name column, the header's Import+Create
 * buttons, and the empty-state CTAs all close over the SAME render's dialog-open
 * state, with no module-scope mutation involved.
 */

import { useState } from "react";
import * as React from "react";

import { useKeypairList } from "@/hooks/use-keypairs";
import { useSessionSnapshot } from "@/hooks/use-session-snapshot";
import { ResourceListClient } from "./ResourceListClient";
import { keypairsConfig, useKeypairsListController, type KeypairRow } from "./keypair-config";
import { deriveEditGateSession, type GenericResourceConfig } from "./_lib/list-adapter";
import type { KeypairEditGateSession } from "./_lib/keypair-edit-gate";

export function KeyPairListView() {
  // Ownership/policy session facts. `gateSession` (project-shaped) only
  // satisfies the generic `ListControllerDeps.session` contract — it is NOT
  // what this resource's own ownership check needs. Nova key pairs are owned
  // by a user, not a project (`Keypair.user_id`, no project id on the
  // resource at all), so the actual Delete gate
  // (`useKeypairsListController`'s third argument) is derived separately
  // below as a user-shaped `KeypairEditGateSession`, from this same `session`
  // state.
  const { session, admin } = useSessionSnapshot();
  const gateSession = deriveEditGateSession(session);
  const keypairGateSession: KeypairEditGateSession = {
    userId: session?.user.id,
    isAdmin: admin,
  };

  const [autoRefreshMs, setAutoRefreshMs] = useState<number | null>(null);

  const { rows, isLoading, isError, refetch, dataUpdatedAt } = useKeypairList(autoRefreshMs);

  const data = rows ?? keypairsConfig.placeholderRows;
  const byId = React.useMemo(() => {
    const map: Record<string, KeypairRow> = {};
    for (const r of data) map[r.id] = r;
    return map;
  }, [data]);

  const controller = useKeypairsListController(
    { rows: data, byId, onRefresh: refetch, session: gateSession },
    admin,
    keypairGateSession,
  );

  const config: GenericResourceConfig<KeypairRow> = {
    ...keypairsConfig,
    columns: controller.columns,
    headerActions: controller.headerActions,
    renderEmpty: controller.renderEmpty,
    useController: () => ({
      renderSelectionBar: controller.renderSelectionBar,
      renderRowActions: controller.renderRowActions,
      renderDialogs: controller.renderDialogs,
    }),
  };

  return (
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
  );
}
