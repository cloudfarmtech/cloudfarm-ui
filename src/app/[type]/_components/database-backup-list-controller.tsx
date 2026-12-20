"use client";

/**
 * useDatabaseBackupListController — row menu, selection bar and dialogs for
 * `/database-backups`: View, Restore, Create and Delete. There is no Edit (Trove has no
 * update route for a backup).
 *
 * Restore is a row action only: it opens Create database pre-filled from the
 * backup (`/databases/new?backup=<id>`), and a backup that cannot seed a new
 * database stays in the menu, disabled with its reason.
 *
 * DELETE follows the API's two rules (see `deleteBackup` in `src/lib/openstack/trove.ts`):
 * - a running backup younger than three days, or one with a running
 *   incremental descendant, is refused with a 422 — such rows are held back
 *   with their reason, never sent;
 * - a delete cascades to every incremental descendant, so the confirm states
 *   how many more backups go with it.
 */

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { ConfirmDialog, type ConfirmSkipped, type ConfirmTarget } from "@/components/patterns/ConfirmDialog";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { Button } from "@/components/ui/button";
import { Dropdown, type DropdownItemSpec } from "@/components/ui/dropdown";
import { BK_PATH, BkGlyph } from "@/components/icons";
import { VERBS } from "@/lib/notifications";
import type { CreateBackupInput, TroveInstance } from "@/lib/openstack/trove";

import { BackupNameCell } from "./backup-cells";
import { CreateDatabaseBackupDialog } from "./CreateDatabaseBackupDialog";
import { ViewDatabaseBackupDialog } from "./ViewDatabaseBackupDialog";
import {
  ALREADY_DELETING_BLOCK,
  backupDeleteBlock,
  cascadeCount,
  deleteConsequence,
  type DatabaseBackupRow,
} from "./_lib/database-backup-rules";
import type { ListController, ListControllerDeps } from "./_lib/list-adapter";
import type { ListColumnOf } from "./_lib/list-config";
import styles from "../resource-list.module.css";

interface DelState {
  targets: ConfirmTarget[];
  deletable: ConfirmTarget[];
  skipped: ConfirmSkipped[];
}

export interface DatabaseBackupControllerExtra {
  instances: TroveInstance[];
  instancesLoading: boolean;
  instancesError: boolean;
  createOpen: boolean;
  setCreateOpen: (open: boolean) => void;
  createPending: boolean;
  createError: string | null;
  onCreate: (input: CreateBackupInput) => void;
  onDelete: (targets: ConfirmTarget[]) => void;
  /** Ids whose DELETE Trove accepted; the row lingers until the background
   *  delete finishes, and a second DELETE would queue it twice. */
  pendingDeletes: ReadonlySet<string>;
}

export interface DatabaseBackupListController extends ListController<DatabaseBackupRow> {
  nameColumn: ListColumnOf<DatabaseBackupRow>;
}

const target = (r: DatabaseBackupRow): ConfirmTarget => ({ id: r.id, name: r.name || r.id });

export function useDatabaseBackupListController(
  deps: ListControllerDeps<DatabaseBackupRow>,
  extra: DatabaseBackupControllerExtra,
): DatabaseBackupListController {
  const { byId } = deps;
  const router = useRouter();
  const [viewId, setViewId] = useState<string | null>(null);
  const [del, setDel] = useState<DelState | null>(null);
  const clearRef = useRef<() => void>(() => {});

  // Read through `byId` so an open View follows the list's poll.
  const view = viewId ? (byId[viewId] ?? null) : null;

  const blockOf = (r: DatabaseBackupRow): string | null =>
    extra.pendingDeletes.has(r.id) ? ALREADY_DELETING_BLOCK : backupDeleteBlock(r);

  function rowActions(r: DatabaseBackupRow): React.ReactNode {
    const block = blockOf(r);
    const restoreBlock = extra.pendingDeletes.has(r.id) ? ALREADY_DELETING_BLOCK : r.restoreBlock;
    const items: DropdownItemSpec[] = [
      { label: "View details", icon: <BkGlyph d={BK_PATH.eye} size={16} sw={1.7} />, onClick: () => setViewId(r.id) },
      {
        label: "Restore",
        icon: <BkGlyph d={BK_PATH.restore} size={16} sw={1.7} />,
        disabled: !!restoreBlock,
        hint: restoreBlock ?? undefined,
        onClick: restoreBlock ? undefined : () => router.push(`/databases/new?backup=${encodeURIComponent(r.id)}`),
      },
      { divider: true },
      {
        label: "Delete",
        icon: <BkGlyph d={BK_PATH.trash} size={16} sw={1.7} />,
        danger: true,
        disabled: !!block,
        hint: block ?? undefined,
        onClick: block ? undefined : () => setDel({ targets: [target(r)], deletable: [target(r)], skipped: [] }),
      },
    ];
    return <Dropdown align="right" width={248} items={items} />;
  }

  function selectionBar(selected: Set<string | number>, clear: () => void): React.ReactNode {
    clearRef.current = clear;
    const rows = Array.from(selected)
      .map((id) => byId[id as string])
      .filter(Boolean);
    const eligible = rows.filter((r) => !blockOf(r));
    const disabled = eligible.length === 0;
    return (
      <div className={styles.selBar}>
        <span className={styles.selCount}>{rows.length} selected</span>
        <span className={styles.divider} />
        <ReasonTooltip reason={disabled ? "None of your selected backups can be deleted right now" : `Delete ${eligible.length}`}>
          <Button
            variant="danger"
            size="sm"
            disabled={disabled}
            iconLeft={<BkGlyph d={BK_PATH.trash} size={15} sw={1.7} />}
            onClick={
              disabled
                ? undefined
                : () =>
                    setDel({
                      targets: rows.map(target),
                      deletable: eligible.map(target),
                      skipped: rows
                        .filter((r) => blockOf(r))
                        .map((r) => ({ name: r.name || r.id, reason: blockOf(r)! })),
                    })
            }
          >
            Delete
          </Button>
        </ReasonTooltip>
        <span className={styles.selSpacer} />
        <Button variant="ghost" size="sm" onClick={() => clear()}>
          Clear
        </Button>
      </div>
    );
  }

  function renderDialogs(): React.ReactNode {
    const extraCount = del ? cascadeCount(del.deletable, byId) : 0;
    return (
      <>
        <CreateDatabaseBackupDialog
          open={extra.createOpen}
          onClose={() => extra.setCreateOpen(false)}
          instances={extra.instances}
          instancesLoading={extra.instancesLoading}
          instancesError={extra.instancesError}
          pending={extra.createPending}
          submitError={extra.createError}
          onCreate={extra.onCreate}
        />

        <ViewDatabaseBackupDialog open={view != null} onClose={() => setViewId(null)} backup={view} byId={byId} />

        <ConfirmDialog
          open={del != null}
          onOpenChange={(o) => {
            if (!o) setDel(null);
          }}
          tone="destructive"
          verb={VERBS.delete}
          resourceType="database-backups"
          targets={del?.targets ?? []}
          skipped={del?.skipped}
          gate
          consequence={deleteConsequence(extraCount)}
          consequenceTone={extraCount > 0 ? "warning" : undefined}
          onConfirm={() => {
            if (!del) return;
            const t = del.deletable;
            setDel(null);
            clearRef.current();
            extra.onDelete(t);
          }}
        />
      </>
    );
  }

  const nameColumn: ListColumnOf<DatabaseBackupRow> = {
    key: "name",
    header: "Name",
    colClass: "locked",
    sortable: true,
    sortAccessor: (r) => r.name || r.id,
    cell: (r) => <BackupNameCell row={r} onView={() => setViewId(r.id)} />,
  };

  return {
    renderSelectionBar: selectionBar,
    renderRowActions: rowActions,
    renderDialogs,
    nameColumn,
  };
}
