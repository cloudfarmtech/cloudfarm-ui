"use client";

/**
 * PortListView — data container for the Ports list. Wires the Neutron query
 * + delete action into the generic `ResourceListClient`, mirroring
 * `NetworkListView.tsx`.
 *
 * Create is a DIALOG (`CreatePortDialog`) opened over the list, NOT a
 * `/ports/new` route, so this component owns `createOpen` and supplies the two
 * closures the static config can't carry:
 *  - `headerActions` — the "Create Port" header button, opens the dialog;
 *  - `renderEmpty`   — the zero-ports state (same Create Port CTA).
 * It also adds `useController`, which needs the `runDelete` from
 * `usePortDelete()`. No layout lives here.
 */

import { useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { PlusIcon } from "@/components/icons";

import { usePortList } from "@/hooks/use-ports";
import { usePortDelete } from "@/hooks/use-port-actions";
import { ResourceListClient } from "./ResourceListClient";
import { portsConfig } from "./ports-config";
import { usePortsListController } from "./ports-list-controller";
import { CreatePortDialog } from "./CreatePortDialog";
import { ListEmpty } from "./states";

export function PortListView() {
  const [autoRefreshMs, setAutoRefreshMs] = useState<number | null>(null);

  const { rows, isLoading, isError, refetch, dataUpdatedAt } = usePortList(autoRefreshMs);
  // Delete: direct-Neutron fan-out driving a tracked sonner toast (Neutron's
  // 409 on a bound port surfaces verbatim). The list's only data write.
  const { runDelete } = usePortDelete();

  const [createOpen, setCreateOpen] = useState(false);

  const config = useMemo(
    () => ({
      ...portsConfig,
      headerActions: () => (
        <Button
          variant="primary"
          iconLeft={<PlusIcon size={18} strokeWidth={1.8} />}
          onClick={() => setCreateOpen(true)}
        >
          {portsConfig.createLabel}
        </Button>
      ),
      renderEmpty: () => (
        <ListEmpty
          icon={<portsConfig.icon size={34} strokeWidth={1.6} aria-hidden="true" />}
          title={portsConfig.emptyTitle}
          message={portsConfig.emptyMessage}
          onClick={() => setCreateOpen(true)}
          createLabel={portsConfig.createLabel}
        />
      ),
      useController: (deps: Parameters<typeof usePortsListController>[0]) =>
        usePortsListController(deps, { onDelete: runDelete }),
    }),
    [runDelete],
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
      <CreatePortDialog open={createOpen} onClose={() => setCreateOpen(false)} />
    </>
  );
}
