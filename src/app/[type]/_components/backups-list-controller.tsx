"use client";

/**
 * useBackupsListController — the Volume Backups bulk/dialog state machine.
 * Unlike `useServersListController` (a hook the GENERIC calls, via
 * `config.useController`, from inside `ResourceListClient`), this hook is
 * called directly by `BackupListView` — Backups' header "Create Backup"
 * button and its bespoke empty-state CTA both need to open the SAME Create
 * dialog the row/selection actions and `renderDialogs` share, but
 * `GenericResourceConfig.headerActions`/`renderEmpty` are static, zero-arg
 * config-level closures with no route to a controller instance that only
 * exists once the generic itself renders. Building the controller in the
 * wrapper up front — then handing the generic a trivial
 * `useController: () => ctrl` passthrough (a plain closure that calls no
 * hooks itself, so it carries no Rules-of-Hooks weight regardless of how the
 * generic invokes it) — lets `headerActions`/`renderEmpty`/`renderDialogs`/
 * the Name column all close over the SAME `openCreate`/dialog state, with
 * no change to the shared generic's controller contract. Imports the shared
 * `resource-list.module.css` for the list chrome classes.
 */

import { useCallback, useRef, useState } from "react";

import { ConfirmDialog, type ConfirmSkipped, type ConfirmTarget } from "@/components/patterns/ConfirmDialog";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { Button } from "@/components/ui/button";
import { Dropdown, type DropdownItemSpec } from "@/components/ui/dropdown";
import { VERBS } from "@/lib/notifications";

import { BackupNameCell } from "./backup-cells";
import { BK_PATH, BkGlyph } from "@/components/icons";
import {
  backupActionGate,
  type BackupRow,
  type ListColumn,
  type VolumeCandidate,
} from "./backup-config";
import { backupEditGate } from "./_lib/backup-edit-gate";
import { LOCK_REASON_SHORT } from "@/lib/notifications/copy";
import { CreateBackupDialog, type CreateBackupValues } from "./CreateBackupDialog";
import { RestoreBackupDialog, type RestoreBackupValues } from "./RestoreBackupDialog";
import { ViewBackupDialog } from "./ViewBackupDialog";
import { EditBackupDialog, type EditBackupValues } from "./EditBackupDialog";
import type { ListController, ListControllerDeps } from "./_lib/list-adapter";
import styles from "../resource-list.module.css";

export interface BackupControllerOpts {
  volumes: VolumeCandidate[];
  hasFull: Record<string, boolean>;
  /** Latest full backup's SIZE per volume_id — see `use-backups.ts`. */
  fullBackupSize: Record<string, number>;
  onCreate: (values: CreateBackupValues) => void;
  onRestore: (values: RestoreBackupValues) => void;
  onEdit: (values: EditBackupValues) => void;
  onDelete: (targets: ConfirmTarget[]) => void;
}

export interface BackupListController extends ListController<BackupRow> {
  /** Opens the Create dialog — shared by the header button and the empty-state CTA. */
  openCreate: () => void;
  /** The locked Name column (opens the View dialog), assembled here since it
   *  needs this controller's own `setView`. Prepended to `config.columns` by
   *  the wrapper. */
  nameColumn: ListColumn;
}

export function useBackupsListController(
  deps: ListControllerDeps<BackupRow>,
  opts: BackupControllerOpts,
): BackupListController {
  const { byId, session } = deps;
  const { volumes, hasFull, fullBackupSize, onCreate, onRestore, onEdit, onDelete } = opts;

  const [createOpen, setCreateOpen] = useState(false);
  const [view, setView] = useState<BackupRow | null>(null);
  const [edit, setEdit] = useState<BackupRow | null>(null);
  const [restore, setRestore] = useState<BackupRow | null>(null);
  const [del, setDel] = useState<{
    /** Everything the user selected — every one is named, runnable or not. */
    targets: ConfirmTarget[];
    /** What will actually be deleted — never the held-back rows. */
    deletable: ConfirmTarget[];
    /** The held-back backups, named, each with its own reason. */
    skipped: ConfirmSkipped[];
  } | null>(null);

  // The table's own selection Set lives in the generic (ResourceListClient);
  // `renderSelectionBar` hands this controller a `clear` callback each render —
  // stash the latest one so the delete-confirm handler can clear it (mirrors
  // useServersListController's clearRef).
  const clearRef = useRef<() => void>(() => {});

  const handleCreate = useCallback((values: CreateBackupValues) => onCreate(values), [onCreate]);
  const handleRestore = useCallback((values: RestoreBackupValues) => onRestore(values), [onRestore]);
  const handleEdit = useCallback((values: EditBackupValues) => onEdit(values), [onEdit]);
  const handleDeleteConfirm = useCallback(
    (targets: ConfirmTarget[]) => {
      clearRef.current();
      onDelete(targets);
    },
    [onDelete],
  );

  // Delete is the only ownership-gated bulk mutation surfaced in the
  // selection bar (Edit has no bulk affordance) — combines the same
  // transient/chain-blocked check the row menu uses (`backupActionGate`'s
  // `canDelete`) with `backupEditGate`, so a row the row-menu visibly blocks
  // can never be deleted via the bulk bar either. Mirrors
  // `snapshotDeleteEligible`/`serverGroupDeleteGate`'s equivalent
  // `elig`-filter/disable-wiring (single-bulk-action precedent — Volumes'
  // multi-`BulkKey` machinery doesn't apply here).
  function backupDeleteEligible(r: BackupRow): boolean {
    return backupActionGate(r).canDelete && backupEditGate(r, session).editable;
  }

  /** The reason clause for a backup the bulk delete will hold back — mirrors
   *  the row menu's own Delete hint so the two can never disagree. */
  function backupSkipReason(r: BackupRow): string {
    const ownership = backupEditGate(r, session);
    if (!ownership.editable) return LOCK_REASON_SHORT[ownership.lockReason ?? "not-owned"];
    if (backupActionGate(r).chainBlocked) return "has dependent backups, so delete those first";
    return "operation in progress";
  }

  /* ------------------------------ row actions ----------------------------- */

  function rowActions(r: BackupRow): React.ReactNode {
    const { canRestore, canEdit: canEditGate, canDelete: canDeleteGate, chainBlocked } = backupActionGate(r);
    const ownership = backupEditGate(r, session);
    const canEdit = canEditGate && ownership.editable;
    const canDelete = canDeleteGate && ownership.editable;
    const items: DropdownItemSpec[] = [
      { label: "View details", icon: <BkGlyph d={BK_PATH.eye} size={16} sw={1.7} />, onClick: () => setView(r) },
      {
        label: "Restore…",
        icon: <BkGlyph d={BK_PATH.restore} size={16} sw={1.7} />,
        disabled: !canRestore,
        onClick: canRestore ? () => setRestore(r) : undefined,
      },
      { divider: true },
      {
        label: "Edit",
        icon: <BkGlyph d={BK_PATH.edit} size={16} sw={1.7} />,
        disabled: !canEdit,
        hint:
          !canEdit && !ownership.editable
            ? LOCK_REASON_SHORT[ownership.lockReason ?? "not-owned"]
            : undefined,
        onClick: canEdit ? () => setEdit(r) : undefined,
      },
      { divider: true },
      {
        label: "Delete",
        icon: <BkGlyph d={BK_PATH.trash} size={16} sw={1.7} />,
        danger: true,
        disabled: !canDelete,
        hint: canDelete
          ? undefined
          : !ownership.editable
            ? LOCK_REASON_SHORT[ownership.lockReason ?? "not-owned"]
            : chainBlocked
              ? "has incremental backups that depend on it, so delete those first"
              : undefined,
        onClick: canDelete
          ? () => {
              const t = { id: r.id, name: r.name ?? r.id };
              setDel({ targets: [t], deletable: [t], skipped: [] });
            }
          : undefined,
      },
    ];
    return <Dropdown align="right" width={248} items={items} />;
  }

  /* ----------------------------- selection bar ---------------------------- */

  function selectionBar(selected: Set<string | number>, clear: () => void): React.ReactNode {
    clearRef.current = clear;
    const targets = Array.from(selected).map((id) => byId[id as string]).filter(Boolean);
    const m = targets.length;
    const elig = targets.filter(backupDeleteEligible);
    const disabled = elig.length === 0;
    const title = disabled ? "None of your selected backups can be deleted right now" : `Delete ${elig.length}`;
    return (
      <div className={styles.selBar}>
        <span className={styles.selCount}>{m} selected</span>
        <span className={styles.divider} />
        <ReasonTooltip reason={title}>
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
                      targets: targets.map((t) => ({ id: t.id, name: t.name ?? t.id })),
                      deletable: elig.map((t) => ({ id: t.id, name: t.name ?? t.id })),
                      // The held-back rows, named, each with its own reason. The confirm
                      // dialog's titled box is the one disclosure; the selection bar
                      // carries no skip caption.
                      skipped: targets
                        .filter((t) => !backupDeleteEligible(t))
                        .map((t) => ({ name: t.name ?? t.id, reason: backupSkipReason(t) })),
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

  /* -------------------------------- dialogs -------------------------------- */

  function renderDialogs(): React.ReactNode {
    return (
      <>
        <CreateBackupDialog
          open={createOpen}
          onClose={() => setCreateOpen(false)}
          volumes={volumes}
          hasFull={hasFull}
          fullBackupSize={fullBackupSize}
          onCreate={handleCreate}
        />

        <ViewBackupDialog
          open={view != null}
          onClose={() => setView(null)}
          backup={view}
          onRestore={(b) => { setView(null); setRestore(b); }}
        />

        <RestoreBackupDialog
          open={restore != null}
          onClose={() => setRestore(null)}
          backup={restore}
          volumes={volumes}
          onRestore={handleRestore}
        />

        <EditBackupDialog
          open={edit != null}
          onClose={() => setEdit(null)}
          backup={edit}
          onSave={handleEdit}
        />

        <ConfirmDialog
          open={del != null}
          onOpenChange={(o) => { if (!o) setDel(null); }}
          tone="destructive"
          verb={VERBS.delete}
          resourceType="backups"
          targets={del?.targets ?? []}
          skipped={del?.skipped}
          consequence="Deleting a backup doesn’t affect its source volume or any volume already restored from it. This action cannot be undone."
          onConfirm={() => del && handleDeleteConfirm(del.deletable)}
        />
      </>
    );
  }

  const nameColumn: ListColumn = {
    key: "name",
    header: "Name",
    colClass: "locked",
    sortable: true,
    sortAccessor: (r) => r.name ?? r.id,
    cell: (r) => <BackupNameCell row={r} onView={() => setView(r)} />,
  };

  return {
    renderSelectionBar: selectionBar,
    renderRowActions: rowActions,
    renderDialogs,
    openCreate: () => setCreateOpen(true),
    nameColumn,
  };
}
