"use client";

/**
 * ServerGroupListView — data + state container for the Server Groups list.
 * Calls the `useServerGroupList` TanStack Query hook (the Nova
 * `os-server-groups` list at microversion 2.79, joined against the server list
 * for member names) and the `useServerGroupActions` mutation hook (create +
 * per-ID delete fan-out), owns the create/view/delete dialog state, and
 * renders the shared `ResourceListClient` chrome through a `config` built fresh
 * each render by `buildServerGroupsConfig` (`server-group-list-controller.tsx`)
 * — the Name column (opens the View dialog) and the admin-only Project column
 * both need that state, so `config` can't be the static module-level export.
 */

import { useCallback, useMemo, useState } from "react";
import { useRouter } from "next/navigation";

import { isAdminRoles } from "@/lib/auth";
import { toast } from "@/components/ui/toast";
import { opTitle, VERBS } from "@/lib/notifications";
import { formatServiceError } from "@/lib/openstack/errors";

import { useServerGroupList } from "@/hooks/use-server-groups";
import { useServerGroupActions } from "@/hooks/use-server-group-actions";
import { useSessionSnapshot } from "@/hooks/use-session-snapshot";
import { ResourceListClient } from "./ResourceListClient";
import { buildServerGroupsConfig, type ServerGroupDelState } from "./server-group-list-controller";
import type { ServerGroupRow } from "./server-group-config";
import type { CreateServerGroupValues } from "./CreateServerGroupDialog";
import { deriveEditGateSession } from "./_lib/list-adapter";

export function ServerGroupListView() {
  const router = useRouter();
  const { session } = useSessionSnapshot();
  const admin = isAdminRoles(session?.roles);
  const gateSession = deriveEditGateSession(session);

  const [autoRefreshMs, setAutoRefreshMs] = useState<number | null>(null);

  const { rows, servers, isLoading, isError, refetch, dataUpdatedAt } = useServerGroupList(autoRefreshMs);
  const { createGroup, removeServerGroups } = useServerGroupActions();

  const [createOpen, setCreateOpen] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [view, setView] = useState<ServerGroupRow | null>(null);
  const [del, setDel] = useState<ServerGroupDelState | null>(null);

  const byId = useMemo(() => {
    const map: Record<string, ServerGroupRow> = {};
    for (const r of rows) map[r.id] = r;
    return map;
  }, [rows]);

  const announceCreated = useCallback(
    (name: string) => {
      toast.success(
        opTitle("success", { verb: VERBS.create, type: "server-groups", name }),
        `${name} is ready — select it when you launch an instance.`,
        // List-only resource (no per-id server-group detail route) → the
        // collection deep-link.
        { action: { label: "Open server groups", onClick: () => router.push("/server-groups") } },
      );
    },
    [router],
  );

  // Fire-and-forget: the FormDialog-based Create dialog does not await this
  // (`keepOpenOnSubmit`). On success we close the dialog ourselves; on failure
  // we set the verbatim Nova message into `createError` (rendered via
  // FormDialog's error slot) and leave the dialog open with the user's input.
  const handleCreate = useCallback(
    async (values: CreateServerGroupValues) => {
      setCreateError(null);
      try {
        await createGroup(values);
        setCreateOpen(false);
        announceCreated(values.name);
      } catch (err) {
        setCreateError(formatServiceError(err));
      }
    },
    [createGroup, announceCreated, setCreateOpen],
  );

  const config = useMemo(
    () =>
      buildServerGroupsConfig({
        rows,
        byId,
        admin,
        servers,
        view,
        setView,
        del,
        setDel,
        createOpen,
        setCreateOpen,
        createError,
        setCreateError,
        onCreate: handleCreate,
        removeServerGroups,
        session: gateSession,
      }),
    [rows, byId, admin, servers, view, del, createOpen, createError, handleCreate, removeServerGroups, gateSession],
  );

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
