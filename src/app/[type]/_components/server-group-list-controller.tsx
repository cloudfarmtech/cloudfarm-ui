"use client";

/**
 * server-group-list-controller.tsx — builds the render-ready
 * `ServerGroupResourceConfig` (Name + admin-only Project columns, header
 * create button, bespoke empty state, and the `ListController` — row menu /
 * selection bar / dialogs) from the live state `ServerGroupListView` owns
 * (view/delete/create dialog state, the admin flag, the live member
 * directory). That state lives in the view container, which also owns the
 * TanStack Query hooks.
 *
 * Why a plain factory, not a config-level static: the Name cell opens the View
 * dialog and the Project column is admin-gated — both need live state
 * (`setView`, `admin`) that only exists once `ServerGroupListView` is mounted.
 * `GenericResourceConfig.columns` is read directly by `ResourceListClient`
 * (`allColumns = config.columns`), so the columns array itself must already
 * carry that state when `config` is handed to `ResourceListClient` — hence
 * `ServerGroupListView` rebuilds `config` (via this factory) every render
 * instead of using the static base export directly.
 *
 * `buildServerGroupsController` is a plain function (NOT a hook): every field
 * it needs is already closed over from `ServerGroupListView`'s own hooks, so
 * it calls none itself. `clearFn` plays the role of
 * `useServersListController`'s `clearRef` (a stable way for the delete-confirm handler to clear the
 * generic's selection set from outside `renderSelectionBar`'s own closure) but
 * as a plain closure variable — safe here because a fresh controller (and
 * fresh `clearFn`) is built every render, so there is no cross-render
 * staleness to guard against with a ref.
 */

import type * as React from "react";

import { Button } from "@/components/ui/button";
import { Dropdown, type DropdownItemSpec } from "@/components/ui/dropdown";
import { PlusIcon, ServerGroupIcon, SgGlyph, SG_PATH } from "@/components/icons";
import { ConfirmDialog, type ConfirmSkipped, type ConfirmTarget } from "@/components/patterns/ConfirmDialog";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { VERBS } from "@/lib/notifications";
import { LOCK_REASON_SHORT } from "@/lib/notifications/copy";
import type { EditGateSession } from "@/lib/resource-edit-gate";

import type { ListController } from "./_lib/list-adapter";
import {
  buildServerGroupBodyColumns,
  serverGroupsConfig,
  type ServerGroupResourceConfig,
  type ServerGroupRow,
  type ListColumn,
} from "./server-group-config";
import { ServerGroupNameCell, ProjectCell } from "./server-group-cells";
import { CreateServerGroupDialog, type CreateServerGroupValues } from "./CreateServerGroupDialog";
import { ViewServerGroupDialog } from "./ViewServerGroupDialog";
import { serverGroupDeleteGate } from "./_lib/server-group-edit-gate";
import kp from "./keypair.module.css";
import styles from "../resource-list.module.css";
import { ListEmpty } from "./states";

/** The delete-confirm state: every selected target (named regardless of
 *  eligibility), the runnable subset, and the held-back rows each with their
 *  own reason. Single-row delete carries an always-empty `skipped`. */
export interface ServerGroupDelState {
  targets: ConfirmTarget[];
  deletable: ConfirmTarget[];
  skipped: ConfirmSkipped[];
}

export interface ServerGroupsControllerArgs {
  rows: ServerGroupRow[];
  byId: Record<string, ServerGroupRow>;
  /** Admin/all-users session — appends the Project column + View Project/User
   *  rows. */
  admin: boolean;
  /** Ownership/policy session facts for `serverGroupDeleteGate`. */
  session: EditGateSession;
  /** Live Nova instance id→name directory for the View dialog member
   *  name-join. */
  servers: Record<string, string>;

  view: ServerGroupRow | null;
  setView: (r: ServerGroupRow | null) => void;
  del: ServerGroupDelState | null;
  setDel: (t: ServerGroupDelState | null) => void;
  createOpen: boolean;
  setCreateOpen: (o: boolean) => void;
  /** Verbatim Nova error from the last failed create, surfaced inline in the
   *  Create dialog (null hides the region). */
  createError: string | null;
  setCreateError: (e: string | null) => void;

  /** Fire-and-forget from the Create dialog (FormDialog `keepOpenOnSubmit`):
   *  the view container closes the dialog itself on success; on failure it
   *  sets `createError`, which the dialog stays open to render. */
  onCreate: (values: CreateServerGroupValues) => Promise<void>;
  /** Live delete fan-out (Nova DELETE /os-server-groups/{id}). Never throws —
   *  reports outcomes via the tracked Sonner store. */
  removeServerGroups: (targets: ConfirmTarget[]) => Promise<void>;
}

/** Full render-ready config: the static base (`serverGroupsConfig`) plus the
 *  Name column (+ admin-only Project column), the header create button, the
 *  bespoke empty state, and the stateful controller. */
export function buildServerGroupsConfig(
  args: ServerGroupsControllerArgs,
): ServerGroupResourceConfig {
  const { admin, servers, setView, setCreateOpen } = args;

  const nameColumn: ListColumn = {
    key: "name",
    header: "Name",
    colClass: "locked",
    sortable: true,
    sortAccessor: (r) => r.name,
    cell: (r) => <ServerGroupNameCell name={r.name} onView={() => setView(r)} />,
  };
  const projectColumn: ListColumn = {
    key: "project",
    header: "Project",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.project,
    cell: (r) => <ProjectCell value={r.project} />,
  };
  // Rebuilt here rather than taken from the static config, because the Members
  // cell needs the LIVE instance directory (for a single member's name) and the
  // same `setView` the Name column uses (for a group with several).
  const bodyColumns = buildServerGroupBodyColumns({ servers, onView: setView });
  const columns: ListColumn[] = admin
    ? [nameColumn, ...bodyColumns, projectColumn]
    : [nameColumn, ...bodyColumns];

  return {
    ...serverGroupsConfig,
    columns,
    headerActions: () => (
      <div className={kp.headerActions}>
        <Button
          variant="primary"
          iconLeft={<PlusIcon size={18} strokeWidth={1.8} />}
          onClick={() => setCreateOpen(true)}
        >
          {serverGroupsConfig.createLabel}
        </Button>
      </div>
    ),
    renderEmpty: () => (
      <ListEmpty
        icon={<ServerGroupIcon size={34} strokeWidth={1.6} aria-hidden="true" />}
        title={serverGroupsConfig.emptyTitle}
        message={serverGroupsConfig.emptyMessage}
        onClick={() => setCreateOpen(true)}
        createLabel={serverGroupsConfig.createLabel}
      />
    ),
    useController: () => buildServerGroupsController(args),
  };
}

function buildServerGroupsController(
  args: ServerGroupsControllerArgs,
): ListController<ServerGroupRow> {
  const {
    byId,
    session,
    servers,
    view,
    setView,
    del,
    setDel,
    createOpen,
    setCreateOpen,
    createError,
    setCreateError,
    rows,
    onCreate,
    removeServerGroups,
  } = args;

  // Stashed by `renderSelectionBar` (DataTable hands it the live `clear`
  // callback); read by the delete-confirm handler so a bulk delete clears the
  // generic's selection set immediately (optimistic). Safe as a plain variable
  // (not a ref) because this whole controller is rebuilt fresh every render —
  // see file header.
  let clearFn: () => void = () => {};

  function renderRowActions(r: ServerGroupRow): React.ReactNode {
    const gate = serverGroupDeleteGate(r, session);
    const items: DropdownItemSpec[] = [
      { label: "View details", icon: <SgGlyph d={SG_PATH.eye} size={16} sw={1.7} />, onClick: () => setView(r) },
      { divider: true },
      {
        label: "Delete",
        icon: <SgGlyph d={SG_PATH.trash} size={16} sw={1.7} />,
        danger: true,
        disabled: !gate.editable,
        hint: gate.editable ? undefined : LOCK_REASON_SHORT[gate.lockReason ?? "not-owned"],
        onClick: gate.editable
          ? () => {
              const t = { id: r.id, name: r.name };
              setDel({ targets: [t], deletable: [t], skipped: [] });
            }
          : undefined,
      },
    ];
    return <Dropdown align="right" width={200} items={items} />;
  }

  function renderSelectionBar(selected: Set<string | number>, clear: () => void): React.ReactNode {
    clearFn = clear;
    const targets = Array.from(selected).map((id) => byId[id as string]).filter(Boolean);
    const m = targets.length;
    const elig = targets.filter((r) => serverGroupDeleteGate(r, session).editable);
    const disabled = elig.length === 0;
    const title = disabled ? "None of your selected server groups can be deleted" : `Delete ${elig.length}`;
    return (
      <div className={styles.selBar}>
        <span className={styles.selCount}>{m} selected</span>
        <span className={styles.divider} />
        <ReasonTooltip reason={title}>
          <Button
            variant="danger"
            size="sm"
            disabled={disabled}
            iconLeft={<SgGlyph d={SG_PATH.trash} size={15} sw={1.7} />}
            onClick={
              disabled
                ? undefined
                : () =>
                    setDel({
                      targets: targets.map((t) => ({ id: t.id, name: t.name })),
                      deletable: elig.map((t) => ({ id: t.id, name: t.name })),
                      // The held-back rows, named, each with its own reason.
                      skipped: targets
                        .filter((r) => !serverGroupDeleteGate(r, session).editable)
                        .map((r) => ({
                          name: r.name,
                          reason:
                            LOCK_REASON_SHORT[
                              serverGroupDeleteGate(r, session).lockReason ?? "not-owned"
                            ],
                        })),
                    })
            }
          >
            Delete
          </Button>
        </ReasonTooltip>
        <span className={styles.selSpacer} />
        <Button variant="ghost" size="sm" onClick={() => clear()}>Clear</Button>
      </div>
    );
  }

  function renderDialogs(): React.ReactNode {
    return (
      <>
        <CreateServerGroupDialog
          open={createOpen}
          onClose={() => { setCreateOpen(false); setCreateError(null); }}
          existingNames={rows.map((r) => r.name)}
          submitError={createError}
          onCreate={onCreate}
        />

        <ViewServerGroupDialog
          open={view != null}
          onClose={() => setView(null)}
          group={view}
          servers={servers}
        />

        <ConfirmDialog
          open={del != null}
          onOpenChange={(o) => { if (!o) setDel(null); }}
          tone="destructive"
          verb={VERBS.delete}
          resourceType="server-groups"
          targets={del?.targets ?? []}
          skipped={del?.skipped}
          consequence="Instances in this group keep running. Deleting the group only removes the scheduling rule for future instances. This action cannot be undone."
          onConfirm={() => {
            if (!del) return;
            clearFn();
            void removeServerGroups(del.deletable);
          }}
        />
      </>
    );
  }

  return { renderRowActions, renderSelectionBar, renderDialogs };
}
