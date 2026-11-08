"use client";

/**
 * SecurityGroupListView — data container for the Security Groups list, built
 * on the generic `ResourceListClient`. Wires the direct-Neutron
 * query (`GET /v2.0/security-groups`, rule count = embedded
 * `security_group_rules.length`) + the create / edit / delete write actions
 * (tracked-toast lifecycle) into the config-driven generic. No layout lives here
 * — visuals live in `resource-list.module.css` / the config's bespoke render
 * slots. The `admin` role read inserts the Project column.
 *
 * The Create dialog is the ONE piece of state this wrapper owns directly: it is
 * opened from two config-level render slots (the header CTA and the empty-state
 * CTA), neither of which has access to the row-scoped controller
 * (`useSecurityGroupListController`, which owns Edit/Delete). Both slots close
 * over the SAME `createOpen`/`setCreateOpen` declared here.
 */

import { useState } from "react";
import * as React from "react";

import { PlusIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { useSecurityGroupList } from "@/hooks/use-security-groups";
import { useSessionSnapshot } from "@/hooks/use-session-snapshot";
import {
  useSecurityGroupCreate,
  useSecurityGroupEdit,
  useSecurityGroupDelete,
} from "@/hooks/use-security-group-actions";
import { ResourceListClient } from "./ResourceListClient";
import { CreateSecurityGroupDialog } from "./CreateSecurityGroupDialog";
import { ListEmpty } from "./states";
import {
  securityGroupProjectColumn,
  securityGroupsConfig,
  type SecurityGroupResourceConfig,
  type SecurityGroupRow,
} from "./security-group-config";
import { useSecurityGroupListController } from "./security-group-list-controller";

export function SecurityGroupListView() {
  const { admin } = useSessionSnapshot();

  const [autoRefreshMs, setAutoRefreshMs] = useState<number | null>(null);

  const { rows, isLoading, isError, refetch, dataUpdatedAt } = useSecurityGroupList(autoRefreshMs);
  const { launch: create } = useSecurityGroupCreate();
  const editMut = useSecurityGroupEdit();
  const { runDelete } = useSecurityGroupDelete();

  const [createOpen, setCreateOpen] = React.useState(false);

  const onEdit = React.useCallback(
    (id: string, values: { name: string; description: string }) => {
      // Resolve the current name + default-ness for the toast grammar / the
      // name-carrying guard from the loaded rows.
      const row = rows.find((r) => r.id === id);
      const current = row?.name ?? values.name;
      editMut.mutate({ id, displayName: current, isDefault: row?.isDefault ?? false, ...values });
    },
    [rows, editMut],
  );

  const onDelete = React.useCallback(
    (targets: SecurityGroupRow[]) => runDelete(targets),
    [runDelete],
  );

  const columns = React.useMemo(
    () => (admin ? [...securityGroupsConfig.columns, securityGroupProjectColumn] : securityGroupsConfig.columns),
    [admin],
  );

  const Icon = securityGroupsConfig.icon;

  const config = React.useMemo<SecurityGroupResourceConfig>(
    () => ({
      ...securityGroupsConfig,
      columns,
      headerActions: () => (
        <Button variant="primary" iconLeft={<PlusIcon size={18} strokeWidth={1.8} />} onClick={() => setCreateOpen(true)}>
          {securityGroupsConfig.createLabel}
        </Button>
      ),
      renderEmpty: () => (
        <ListEmpty
          icon={<Icon size={34} strokeWidth={1.6} />}
          title={securityGroupsConfig.emptyTitle}
          message={securityGroupsConfig.emptyMessage}
          onClick={() => setCreateOpen(true)}
          createLabel={securityGroupsConfig.createLabel}
        />
      ),
      useController: (deps) => useSecurityGroupListController({ ...deps, onEdit, onDelete }),
    }),
    [columns, Icon, onEdit, onDelete],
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
      <CreateSecurityGroupDialog open={createOpen} onClose={() => setCreateOpen(false)} onSubmit={create} />
    </>
  );
}
