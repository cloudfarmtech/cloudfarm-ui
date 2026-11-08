"use client";

/**
 * buildSnapshotListController — the Snapshots row-menu / selection-bar / dialog
 * set. Unlike `useServersListController` (a real hook with its OWN internal
 * `useState`), this is a PLAIN FACTORY FUNCTION with no hooks of its own: View/Edit/
 * Create-volume/Delete/Create are ALSO triggered from two places outside the
 * generic's controller reach — the Name-cell click (a `config.columns` cell,
 * evaluated independently of `config.useController`) and the header/empty-state
 * "Create Snapshot" buttons (`config.headerActions`/`renderEmpty`, likewise
 * outside the controller) — so `SnapshotListView` (the live data container)
 * owns ALL five dialogs' state itself and threads it into every slot
 * (`columns`, `headerActions`, `renderEmpty`, `useController`) that needs it,
 * keeping ONE source of truth. `config.useController` is assigned a fresh
 * closure over that lifted state each render; since this factory calls no React
 * hooks itself, that is not a Rules-of-Hooks violation (only
 * `useState`/`useEffect`/etc. calls are order-sensitive, and there are none
 * here).
 *
 * Shares `resource-list.module.css` with the generic list for its chrome classes.
 */

import type { ReactNode } from "react";

import { ConfirmDialog, type ConfirmTarget } from "@/components/patterns/ConfirmDialog";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { Button } from "@/components/ui/button";
import { Dropdown, type DropdownItemSpec } from "@/components/ui/dropdown";
import { VERBS } from "@/lib/notifications";

import type { ListController, ListControllerDeps } from "./_lib/list-adapter";
import { isSnapProgress, type SnapshotRow, type VolumeCandidate } from "./snapshot-config";
import { snapshotEditGate } from "./_lib/snapshot-edit-gate";
import { LOCK_REASON_SHORT } from "@/lib/notifications/copy";
import { SnapGlyph, SNAP_PATH } from "@/components/icons";
import { CreateSnapshotDialog, type CreateSnapshotValues } from "./CreateSnapshotDialog";
import { ViewSnapshotDialog } from "./ViewSnapshotDialog";
import { EditSnapshotDialog, type EditSnapshotValues } from "./EditSnapshotDialog";
import {
  CreateVolumeFromSnapshotDialog,
  type CreateVolumeValues,
} from "./CreateVolumeFromSnapshotDialog";
import styles from "../resource-list.module.css";

export interface SnapshotListControllerState {
  createOpen: boolean;
  setCreateOpen: (open: boolean) => void;
  view: SnapshotRow | null;
  setView: (row: SnapshotRow | null) => void;
  edit: SnapshotRow | null;
  setEdit: (row: SnapshotRow | null) => void;
  createVolume: SnapshotRow | null;
  setCreateVolume: (row: SnapshotRow | null) => void;
  del: ConfirmTarget[] | null;
  setDel: (targets: ConfirmTarget[] | null) => void;
  /** The generic (`ResourceListClient`) owns the DataTable's `sel` Set itself
   *  and only exposes a `clear` callback as `renderSelectionBar`'s 2nd arg; this
   *  ref is how the optimistic clear before a delete reaches the generic's state
   *  from OUTSIDE the selection bar's own render (mirrors `clearRef` in
   *  `servers-list-controller.tsx`). A ref (not a plain variable) because
   *  `SnapshotListView` rebuilds a fresh controller closure every render — the
   *  ref is the one thing that survives across those closures, owned by
   *  `SnapshotListView` itself (a real component, where `useRef` is legal) and
   *  threaded in here. */
  clearSelRef: { current: () => void };
}

export interface SnapshotListControllerActions {
  volumes: VolumeCandidate[];
  createSnapshot: (values: CreateSnapshotValues) => void;
  editSnapshot: (values: EditSnapshotValues) => void;
  createVolumeFromSnapshot: (values: CreateVolumeValues) => void;
  removeSnapshots: (targets: ConfirmTarget[]) => void | Promise<void>;
}

export function buildSnapshotListController(
  deps: ListControllerDeps<SnapshotRow>,
  state: SnapshotListControllerState,
  actions: SnapshotListControllerActions,
): ListController<SnapshotRow> {
  const { byId, session } = deps;
  const {
    createOpen, setCreateOpen,
    view, setView,
    edit, setEdit,
    createVolume, setCreateVolume,
    del, setDel,
    clearSelRef,
  } = state;
  const { volumes, createSnapshot, editSnapshot, createVolumeFromSnapshot, removeSnapshots } = actions;

  // Delete is the only ownership-gated snapshot mutation surfaced in the
  // selection bar (Edit has no bulk affordance) — combines the same
  // transient/status check the row menu uses with `snapshotEditGate`, so a
  // row the row-menu visibly blocks can never be deleted via the bulk bar
  // either. Mirrors `serverGroupDeleteGate`'s equivalent
  // `elig`-filter/disable/skip-count wiring in
  // `server-group-list-controller.tsx` (single-bulk-action precedent —
  // Volumes' multi-`BulkKey` badge/caption machinery doesn't apply here).
  function snapshotDeleteEligible(r: SnapshotRow): boolean {
    const statusOk = r.status === "available" || r.status === "error" || r.status === "error_deleting";
    return statusOk && snapshotEditGate(r, session).editable;
  }

  /* ------------------------------ row actions ----------------------------- */

  function rowActions(r: SnapshotRow): ReactNode {
    const transient = isSnapProgress(r.status);
    const canRestore = r.status === "available";
    const ownership = snapshotEditGate(r, session);
    const canEdit = !transient && ownership.editable;
    const canDelete = snapshotDeleteEligible(r);
    const items: DropdownItemSpec[] = [
      { label: "View details", icon: <SnapGlyph d={SNAP_PATH.eye} size={16} sw={1.7} />, onClick: () => setView(r) },
      {
        label: "Create volume from snapshot",
        icon: <SnapGlyph d={SNAP_PATH.restore} size={16} sw={1.7} />,
        disabled: !canRestore,
        onClick: canRestore ? () => setCreateVolume(r) : undefined,
      },
      { divider: true },
      {
        label: "Edit",
        icon: <SnapGlyph d={SNAP_PATH.edit} size={16} sw={1.7} />,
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
        icon: <SnapGlyph d={SNAP_PATH.trash} size={16} sw={1.7} />,
        danger: true,
        disabled: !canDelete,
        hint:
          !canDelete && !ownership.editable
            ? LOCK_REASON_SHORT[ownership.lockReason ?? "not-owned"]
            : undefined,
        onClick: canDelete ? () => setDel([{ id: r.id, name: r.name ?? r.id }]) : undefined,
      },
    ];
    return <Dropdown align="right" width={248} items={items} />;
  }

  /* ----------------------------- selection bar ---------------------------- */

  function selectionBar(selected: Set<string | number>, clear: () => void): ReactNode {
    clearSelRef.current = clear;
    const targets = Array.from(selected).map((id) => byId[id as string]).filter(Boolean);
    const m = targets.length;
    const elig = targets.filter(snapshotDeleteEligible);
    const disabled = elig.length === 0;
    const title =
      elig.length === 0
        ? "None of your selected snapshots can be deleted right now"
        : elig.length < m
          ? `Applies to ${elig.length} of your ${m} selected — the other ${m - elig.length} are skipped`
          : `Delete all ${m}`;
    return (
      <div className={styles.selBar}>
        <span className={styles.selCount}>{m} selected</span>
        <span className={styles.divider} />
        <ReasonTooltip reason={title}>
          <Button
            variant="danger"
            size="sm"
            disabled={disabled}
            iconLeft={<SnapGlyph d={SNAP_PATH.trash} size={15} sw={1.7} />}
            onClick={disabled ? undefined : () => setDel(elig.map((t) => ({ id: t.id, name: t.name ?? t.id })))}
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

  function handleDeleteConfirm(targets: ConfirmTarget[]) {
    // Optimistic clear FIRST, before firing the delete — via the ref since the
    // generic owns `sel`, not this controller.
    clearSelRef.current();
    void removeSnapshots(targets);
  }

  function renderDialogs(): ReactNode {
    return (
      <>
        <CreateSnapshotDialog
          open={createOpen}
          onClose={() => setCreateOpen(false)}
          volumes={volumes}
          onCreate={createSnapshot}
        />

        <ViewSnapshotDialog
          open={view != null}
          onClose={() => setView(null)}
          snapshot={view}
          onCreateVolume={(snap) => { setView(null); setCreateVolume(snap); }}
        />

        <EditSnapshotDialog
          open={edit != null}
          onClose={() => setEdit(null)}
          snapshot={edit}
          onSave={editSnapshot}
        />

        <CreateVolumeFromSnapshotDialog
          open={createVolume != null}
          onClose={() => setCreateVolume(null)}
          snapshot={createVolume}
          onCreate={createVolumeFromSnapshot}
        />

        <ConfirmDialog
          open={del != null}
          onOpenChange={(o) => { if (!o) setDel(null); }}
          tone="destructive"
          verb={VERBS.delete}
          resourceType="volume-snapshots"
          targets={del ?? []}
          consequence="Deleting a snapshot doesn’t affect its source volume or any volumes already created from it. This action cannot be undone."
          onConfirm={() => del && handleDeleteConfirm(del)}
        />
      </>
    );
  }

  return {
    renderSelectionBar: selectionBar,
    renderRowActions: rowActions,
    renderDialogs,
  };
}
