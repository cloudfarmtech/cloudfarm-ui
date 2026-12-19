"use client";

/**
 * useInstanceSnapshotsListController — the Instance Snapshots selection-bar /
 * row-menu / dialog state machine. Owns: the per-row ⋯ menu (View details ·
 * Launch instance · Edit · Delete), the compound View dialog (the snapshot's
 * detail surface — properties, then the backing snapshots and the
 * machine-facing remainder behind Details), the Edit form (name/description →
 * PATCH the Glance image), the single + bulk compound-delete confirms (every
 * part listed before confirming), and the whole-row click that opens View.
 *
 * Live writes run through `useInstanceSnapshotActions` — each carries its own
 * tracked-toast lifecycle and invalidation. Composed from the shared patterns
 * (Dropdown · ViewDialog · FormDialog · ConfirmDialog), one glyph per concept
 * from `@/components/icons`.
 */

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type * as React from "react";

import { Button } from "@/components/ui/button";
import { Dropdown, type DropdownItemSpec } from "@/components/ui/dropdown";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { FormDialog } from "@/components/patterns/FormDialog";
import { ConfirmDialog, type ConfirmSkipped } from "@/components/patterns/ConfirmDialog";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { IGlyph, IMG_PATH, FlGlyph, FL_PATH } from "@/components/icons";
import { VERBS } from "@/lib/notifications";
import { nothingDeletableReason } from "@/lib/notifications/copy";
import { maxLengthError } from "@/lib/validation/field-rules";
import {
  type InstanceSnapshotRow,
  isCompoundDeleteEligible,
} from "./instance-snapshot-config";
import { ViewInstanceSnapshotDialog } from "./ViewInstanceSnapshotDialog";
import { backingSizeGiB } from "@/lib/openstack/instance-snapshot";
import { useInstanceSnapshotActions } from "@/hooks/use-instance-snapshot-actions";
import type {
  ListController,
  ListControllerDeps,
} from "./_lib/list-adapter";
import styles from "../resource-list.module.css";

const isTransient = (r: InstanceSnapshotRow): boolean =>
  r.compoundStatus === "creating" || r.compoundStatus === "deleting";

/* ------------------------------- controller ------------------------------- */

type DialogState =
  | { kind: "view"; row: InstanceSnapshotRow }
  | { kind: "edit"; row: InstanceSnapshotRow }
  | null;

type ConfirmState =
  | { kind: "delete"; row: InstanceSnapshotRow }
  | {
      kind: "bulkDelete";
      /** Everything the user selected — the confirm names every one, runnable or not. */
      targets: InstanceSnapshotRow[];
      deletable: InstanceSnapshotRow[];
      /** The held-back compounds, named, each with its own reason. */
      skipped: ConfirmSkipped[];
    }
  | null;

/** The reason clause for a compound the bulk delete will hold back — the same
 *  clause the row menu's own Delete hint already shows. */
function skipReason(r: InstanceSnapshotRow): string {
  return r.protected ? "protected, unprotect it first" : "operation in progress";
}

export function useInstanceSnapshotsListController(
  deps: ListControllerDeps<InstanceSnapshotRow>,
): ListController<InstanceSnapshotRow> {
  const { byId } = deps;
  const router = useRouter();
  const { runDelete, edit } = useInstanceSnapshotActions();

  const [dialog, setDialog] = useState<DialogState>(null);
  const [editVals, setEditVals] = useState<{ name: string; desc: string }>({
    name: "",
    desc: "",
  });
  const [confirm, setConfirm] = useState<ConfirmState>(null);
  const clearRef = useRef<() => void>(() => {});

  function openView(row: InstanceSnapshotRow) {
    setDialog({ kind: "view", row });
  }
  function openEdit(row: InstanceSnapshotRow) {
    setEditVals({ name: row.name, desc: row.description ?? "" });
    setDialog({ kind: "edit", row });
  }
  /**
   * Launch from this snapshot — the create form's IMAGE boot source, seeded with
   * the snapshot's own Glance image id (`/servers/new?image=<id>`, the landing
   * contract in `_lib/boot-image-seed-params.ts`).
   *
   * An instance snapshot is a Glance image on BOTH of Nova's paths, and Nova
   * reads the image's own `block_device_mapping` at boot — so a
   * boot-from-volume snapshot launches through this same image source, creating
   * one volume per backing snapshot. It needs no boot source of its own.
   *
   * The create form's "Snapshot" boot source is a CINDER volume snapshot, a
   * different resource, so Launch seeds the IMAGE source rather than that one.
   */
  function launch(row: InstanceSnapshotRow) {
    router.push(`/servers/new?image=${encodeURIComponent(row.id)}`);
  }

  function confirmDelete() {
    if (!confirm) return;
    const targets =
      confirm.kind === "delete" ? [confirm.row] : confirm.deletable;
    setConfirm(null);
    clearRef.current();
    if (targets.length === 0) return;
    void runDelete(targets).catch(() => {});
  }

  function submitEdit() {
    if (dialog?.kind !== "edit") return;
    void edit(dialog.row, {
      name: editVals.name,
      description: editVals.desc,
    }).catch(() => {});
  }

  /* --------------------------- row action menu --------------------------- */

  function renderRowActions(r: InstanceSnapshotRow): React.ReactNode {
    const transient = isTransient(r);
    const canLaunch = r.compoundStatus === "available";
    const canEdit = !transient;
    const canDelete = isCompoundDeleteEligible(r);
    const items: DropdownItemSpec[] = [
      {
        label: "View details",
        icon: <IGlyph d={IMG_PATH.eye} size={16} />,
        onClick: () => openView(r),
      },
      {
        label: "Launch instance",
        icon: <FlGlyph d={FL_PATH.rocket} size={16} sw={1.7} />,
        disabled: !canLaunch,
        hint: !canLaunch
          ? transient
            ? "operation in progress"
            : "available only"
          : undefined,
        onClick: canLaunch ? () => launch(r) : undefined,
      },
      { divider: true },
      {
        label: "Edit",
        icon: <IGlyph d={IMG_PATH.pencil} size={16} />,
        disabled: !canEdit,
        hint: !canEdit ? "operation in progress" : undefined,
        onClick: canEdit ? () => openEdit(r) : undefined,
      },
      { divider: true },
      {
        label: "Delete",
        icon: <IGlyph d={IMG_PATH.trash} size={16} />,
        danger: true,
        disabled: !canDelete,
        hint: !canDelete
          ? r.protected
            ? "protected, unprotect it first"
            : "operation in progress"
          : undefined,
        onClick: canDelete
          ? () => setConfirm({ kind: "delete", row: r })
          : undefined,
      },
    ];
    return <Dropdown align="right" width={248} items={items} />;
  }

  /* --------------------------- selection bar ----------------------------- */

  function renderSelectionBar(
    selected: Set<string | number>,
    clear: () => void,
  ): React.ReactNode {
    clearRef.current = clear;
    const targets = Array.from(selected)
      .map((id) => byId[id as string])
      .filter(Boolean);
    const deletable = targets.filter(isCompoundDeleteEligible);
    const m = targets.length;
    const disabled = deletable.length === 0;
    // The confirm dialog's own titled box is the ONE place that names what will
    // be skipped and why; the selection bar does not duplicate it with a
    // caption.
    const skipped: ConfirmSkipped[] = targets
      .filter((r) => !isCompoundDeleteEligible(r))
      .map((r) => ({ name: r.name || r.id, reason: skipReason(r) }));
    return (
      <div className={styles.selBar}>
        <span className={styles.selCount}>{m} selected</span>
        <span className={styles.divider} />
        <ReasonTooltip
          reason={
            disabled
              ? nothingDeletableReason("instance-snapshots")
              : `Delete ${deletable.length}`
          }
        >
          <Button
            variant="danger"
            size="sm"
            disabled={disabled}
            iconLeft={<IGlyph d={IMG_PATH.trash} size={15} />}
            onClick={
              disabled
                ? undefined
                : () => setConfirm({ kind: "bulkDelete", targets, deletable, skipped })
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

  /* ------------------------------ dialogs -------------------------------- */

  function renderDialogs(): React.ReactNode {
    return (
      <>
        {renderView()}
        {renderEdit()}
        {renderDeleteConfirm()}
        {renderBulkConfirm()}
      </>
    );
  }

  /** The snapshot's read-only surface — the shared dialog, so the list and an
   *  instance's own Snapshots section read one snapshot one way. */
  function renderView(): React.ReactNode {
    const open = dialog?.kind === "view";
    return (
      <ViewInstanceSnapshotDialog
        open={open}
        onClose={() => setDialog(null)}
        snapshot={open ? dialog.row : null}
        onLaunch={launch}
      />
    );
  }

  function renderEdit(): React.ReactNode {
    const open = dialog?.kind === "edit";
    const row = open ? dialog.row : null;
    if (!row) return null;
    const nameTrim = editVals.name.trim();
    const nameLengthError = maxLengthError(editVals.name, 255, "Name");
    const tooLong = !!nameLengthError;
    const canSubmit = !!nameTrim && !tooLong;
    return (
      <FormDialog
        open={open}
        onOpenChange={(o) => !o && setDialog(null)}
        verb={VERBS.edit}
        resourceType="instance-snapshots"
        size="standard"
        groups={[
          {
            fields: [
              {
                id: "cf-is-edit-name",
                label: "Name",
                required: true,
                error: nameLengthError,
                control: (
                  <Input
                    id="cf-is-edit-name"
                    value={editVals.name}
                    onChange={(e) =>
                      setEditVals((v) => ({ ...v, name: e.target.value }))
                    }
                  />
                ),
              },
              {
                id: "cf-is-edit-desc",
                label: "Description",
                control: (
                  <Textarea
                    id="cf-is-edit-desc"
                    rows={3}
                    value={editVals.desc}
                    placeholder="Optional notes about this snapshot"
                    onChange={(e) =>
                      setEditVals((v) => ({ ...v, desc: e.target.value }))
                    }
                  />
                ),
              },
            ],
          },
        ]}
        submit={{
          disabled: !canSubmit,
          disabledReason: canSubmit ? undefined : "Enter a name",
        }}
        onSubmit={submitEdit}
      />
    );
  }

  function renderDeleteConfirm(): React.ReactNode {
    const open = confirm?.kind === "delete";
    const row = open ? confirm.row : null;
    if (!row) return null;
    const bfv = row.backing.some((b) => !b.missing);
    return (
      <ConfirmDialog
        open={open}
        onOpenChange={(o) => !o && setConfirm(null)}
        tone="destructive"
        verb={VERBS.delete}
        resourceType="instance-snapshots"
        targets={[{ id: row.id, name: row.name }]}
        consequence={
          bfv
            ? "The backing volume snapshot is removed first, then the image, so a failure never leaves an orphaned snapshot consuming storage. The source instance and its volumes are not affected. This action cannot be undone."
            : "Deleting a snapshot doesn’t affect its source instance or any instances launched from it. This action cannot be undone."
        }
        onConfirm={confirmDelete}
      />
    );
  }

  function renderBulkConfirm(): React.ReactNode {
    const open = confirm?.kind === "bulkDelete";
    if (!open) return null;
    const targets = confirm.targets;
    // The consequence describes what will actually RUN — the deletable
    // subset — never the whole selection (the confirm label and its
    // consequence both count only the runnable remainder).
    const deletable = confirm.deletable;
    const nImg = deletable.length;
    const nSnap = deletable.reduce(
      (a, t) => a + t.backing.filter((b) => !b.missing).length,
      0,
    );
    const gib = deletable.reduce((a, t) => a + backingSizeGiB(t.backing), 0);
    return (
      <ConfirmDialog
        open={open}
        onOpenChange={(o) => !o && setConfirm(null)}
        tone="destructive"
        verb={VERBS.delete}
        resourceType="instance-snapshots"
        targets={targets.map((t) => ({ id: t.id, name: t.name }))}
        skipped={confirm.skipped}
        consequence={
          nSnap > 0
            ? `That removes ${nImg} image${nImg === 1 ? "" : "s"} and ${nSnap} backing volume snapshot${nSnap === 1 ? "" : "s"}, totalling ${gib} GiB. Backing snapshots are deleted with their images, so nothing is left orphaned. Source instances are not affected.`
            : "Backing volume snapshots are deleted with their images, so nothing is left orphaned. Source instances are not affected."
        }
        onConfirm={confirmDelete}
      />
    );
  }

  return {
    renderSelectionBar,
    renderRowActions,
    renderDialogs,
    onRowClick: openView,
  };
}
