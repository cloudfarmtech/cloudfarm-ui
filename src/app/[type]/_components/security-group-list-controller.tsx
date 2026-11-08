"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { Glyph, SecurityGroupGlyph } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Dropdown, type DropdownItemSpec } from "@/components/ui/dropdown";
import { toast } from "@/components/ui/toast";
import { ConfirmDialog, type ConfirmSkipped } from "@/components/patterns/ConfirmDialog";
import { EligibilityCount } from "@/components/patterns/EligibilityCount";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { opTitle, bulkTitle, VERBS } from "@/lib/notifications";
import {
  LOCK_REASON_SHORT,
  MENU_HINT_SHORT,
  nothingDeletableTitle,
  nothingDeletableReason,
} from "@/lib/notifications/copy";
import { securityGroupEditGate } from "./_lib/security-group-edit-gate";

import {
  EditSecurityGroupDialog,
  type EditSecurityGroupTarget,
} from "./EditSecurityGroupDialog";
import type {
  ListController,
  ListControllerDeps,
} from "./_lib/list-adapter";
import { canDelete, type SecurityGroupRow } from "./security-group-config";
import listStyles from "../resource-list.module.css";

/* ------------------------------- controller -------------------------------- */

export interface SecurityGroupControllerDeps
  extends ListControllerDeps<SecurityGroupRow> {
  /** Live edit — PUT /v2.0/security-groups/{id} (tracked toast). */
  onEdit?: (id: string, values: { name: string; description: string }) => void;
  /**
   * Live delete — DELETE fan-out with the default-group guard + 409 surfacing.
   * When absent (placeholder rows), the outcome is simulated.
   */
  onDelete?: (rows: SecurityGroupRow[]) => Promise<unknown>;
}

/**
 * useSecurityGroupListController — the row-menu / selection-bar / edit+delete
 * dialog state machine. The Create dialog is deliberately OUT of scope here: it
 * is opened from the header CTA and the empty-state CTA (both config-level
 * render slots, outside this hook's reach), so `SecurityGroupListView` owns
 * that one piece of state and renders `CreateSecurityGroupDialog` itself. The
 * selection bar and row menu emit `resource-list.module.css` classes; the two
 * delete confirms are `ConfirmDialog`, which owns its own chrome and copy, so
 * this surface carries no stylesheet of its own.
 */
export function useSecurityGroupListController(
  deps: SecurityGroupControllerDeps,
): ListController<SecurityGroupRow> {
  const { byId, session, onEdit, onDelete } = deps;
  const router = useRouter();

  // Combines the default-group guard with `securityGroupEditGate` —
  // used everywhere a delete-eligible subset is computed (the row menu AND the
  // selection bar's elig/disabled/skip-count display) so an ownership-locked
  // row the row menu visibly blocks can never slip through the bulk-selection
  // path either. `isDefault` is a SEPARATE, system-protection concern from
  // ownership — composed alongside, not instead of.
  function deleteEligible(r: SecurityGroupRow): boolean {
    return canDelete(r) && securityGroupEditGate(r, session).editable;
  }

  // Every skipped row carries its OWN reason, in the same words the
  // disabled row-menu item already uses for the same two exclusions (the
  // system-protected default group; an ownership lock). Not coined here.
  function skipReason(r: SecurityGroupRow): string {
    if (!canDelete(r)) return MENU_HINT_SHORT["sg-default-undeletable"];
    return LOCK_REASON_SHORT[securityGroupEditGate(r, session).lockReason ?? "not-owned"];
  }

  const [editTarget, setEditTarget] = useState<EditSecurityGroupTarget | null>(null);
  const [rowDelete, setRowDelete] = useState<SecurityGroupRow | null>(null);
  const [bulkDelete, setBulkDelete] = useState<
    {
      /** Everything the user selected, in table order — what the confirm NAMES. */
      targets: SecurityGroupRow[];
      /** What the confirm actually runs on. */
      eligible: SecurityGroupRow[];
      skipped: SecurityGroupRow[];
      clear: () => void;
    } | null
  >(null);

  // Stashes the generic's `clear` (ultimately `() => setSel(new Set())`) so a
  // row-kebab delete (outside the selection bar's own closure) can still reset
  // the table's selection — mirrors `useServersListController`'s `clearRef`.
  const clearRef = useRef<() => void>(() => {});

  /* -------------------------------- delete -------------------------------- */

  function runRowDelete(r: SecurityGroupRow) {
    setRowDelete(null);
    clearRef.current();
    if (onDelete) {
      // Live: the tracked-toast lifecycle (pending → success | 409 in-use) is
      // owned by the delete runner; no local toast here.
      void onDelete([r]);
      return;
    }
    // No live runner: simulate the outcome (in-use → 409).
    if (r.inUse) {
      toast.error(
        opTitle("error", { verb: VERBS.delete, type: "security-groups", name: r.name }),
        "It's still attached to one or more ports. Detach it from those instances, then try again.",
      );
    }
  }

  function runBulkDelete() {
    if (!bulkDelete) return;
    const { targets, eligible, clear } = bulkDelete;
    setBulkDelete(null);
    clear();
    if (eligible.length === 0) {
      // Bulk-delete "nothing eligible" toast. Belt-and-suspenders: the
      // selection bar already disables Delete once nothing is eligible, but
      // this fires regardless of onDelete live/simulated —
      // networks-list-controller is the reference.
      toast.error(
        nothingDeletableTitle(targets.length, "security-groups"),
        nothingDeletableReason("security-groups"),
      );
      return;
    }
    if (onDelete) {
      // Live: one tracked toast drives the bulk fan-out (success | partial |
      // error); per-item 409 SecurityGroupInUse is surfaced by the runner.
      void onDelete(eligible);
      return;
    }
    // No live runner: simulate the outcome.
    const inUse = eligible.filter((r) => r.inUse).length;
    const done = eligible.length - inUse;
    if (done === 0) {
      toast.error(nothingDeletableTitle(inUse, "security-groups"), nothingDeletableReason("security-groups"));
    } else {
      toast.success(
        bulkTitle("success", { verb: VERBS.delete, count: done, type: "security-groups" }),
        inUse ? `${inUse} skipped — still attached to a port.` : "Selected groups were removed.",
      );
    }
  }

  /* ----------------------------- selection bar ---------------------------- */

  function selectionBar(selected: Set<string | number>, clear: () => void): React.ReactNode {
    clearRef.current = clear;
    const targets = Array.from(selected).map((id) => byId[id as string]).filter(Boolean);
    const m = targets.length;
    const elig = targets.filter(deleteEligible).length;
    const disabled = elig === 0;
    const reason =
      elig === 0
        ? "None of your selected groups can be deleted right now"
        : elig < m
          ? `Deletes ${elig} of ${m}. The default group and locked groups are skipped.`
          : `Delete all ${m}`;
    const openBulk = () => {
      const eligible = targets.filter(deleteEligible);
      const skipped = targets.filter((r) => !deleteEligible(r));
      setBulkDelete({ targets, eligible, skipped, clear });
    };
    // The confirm dialog's own titled box (opened next) is the ONE disclosure
    // of what will be skipped and why; the selection bar carries no explanatory
    // caption under the badge.
    return (
      <div className={listStyles.selBar}>
        <span className={listStyles.selCount}>{m} selected</span>
        <span className={listStyles.divider} />
        <ReasonTooltip reason={reason}>
          <Button
            variant="danger"
            size="sm"
            disabled={disabled}
            iconLeft={<Glyph name="trash" size={15} strokeWidth={1.7} />}
            onClick={disabled ? undefined : openBulk}
          >
            Delete <EligibilityCount eligible={elig} selected={m} />
          </Button>
        </ReasonTooltip>
        <span className={listStyles.selSpacer} />
        <Button variant="ghost" size="sm" onClick={() => clear()}>Clear</Button>
      </div>
    );
  }

  /* ------------------------------ row actions ----------------------------- */

  function rowActions(r: SecurityGroupRow): React.ReactNode {
    const ownership = securityGroupEditGate(r, session);
    const editLocked = !ownership.editable;
    const deleteLocked = !r.isDefault && !ownership.editable;
    const items: DropdownItemSpec[] = [
      {
        label: "Edit",
        icon: <Glyph name="pencil" size={16} strokeWidth={1.7} />,
        disabled: editLocked,
        hint: editLocked ? LOCK_REASON_SHORT[ownership.lockReason ?? "not-owned"] : undefined,
        onClick: editLocked
          ? undefined
          : () => setEditTarget({ id: r.id, name: r.name, description: r.description, isDefault: r.isDefault }),
      },
      {
        label: "Manage rules",
        icon: <SecurityGroupGlyph name="lines" size={16} strokeWidth={1.7} />,
        onClick: () => router.push(`/security-groups/${r.id}`),
      },
      { divider: true },
      {
        label: "Delete",
        icon: <Glyph name="trash" size={16} strokeWidth={1.7} />,
        danger: true,
        disabled: r.isDefault || !ownership.editable,
        hint: r.isDefault
          ? MENU_HINT_SHORT["sg-default-undeletable"]
          : deleteLocked
            ? LOCK_REASON_SHORT[ownership.lockReason ?? "not-owned"]
            : undefined,
        onClick:
          r.isDefault || !ownership.editable
            ? undefined
            : () => setRowDelete(r),
      },
    ];
    return <Dropdown align="right" width={210} items={items} />;
  }

  /* -------------------------------- dialogs -------------------------------- */

  function renderDialogs(): React.ReactNode {
    return (
      <>
        <EditSecurityGroupDialog
          target={editTarget}
          open={editTarget != null}
          onClose={() => setEditTarget(null)}
          onSubmit={onEdit && editTarget ? (values) => onEdit(editTarget.id, values) : undefined}
        />

        {/* single delete — the gate string is DERIVED: one target, so it is
            that group's own name, never the literal DELETE. */}
        <ConfirmDialog
          open={rowDelete != null}
          onOpenChange={(open) => { if (!open) setRowDelete(null); }}
          tone="destructive"
          verb={VERBS.delete}
          resourceType="security-groups"
          targets={rowDelete ? [{ id: rowDelete.id, name: rowDelete.name }] : []}
          gate
          consequence="If any instance or port still uses this group, it can’t be deleted. Detach it from those instances first."
          onConfirm={() => rowDelete && runRowDelete(rowDelete)}
        />

        {/* bulk delete — `targets` is the WHOLE selection, so every group
            the user picked is named; the ineligible ones are named again
            row-by-row in `skipped`, and ConfirmDialog counts the runnable
            remainder on the confirm button. `runBulkDelete` still runs on
            `eligible` only. */}
        <ConfirmDialog
          open={bulkDelete != null}
          onOpenChange={(open) => { if (!open) setBulkDelete(null); }}
          tone="destructive"
          verb={VERBS.delete}
          resourceType="security-groups"
          targets={(bulkDelete?.targets ?? []).map((r) => ({ id: r.id, name: r.name }))}
          skipped={(bulkDelete?.skipped ?? []).map(
            (r): ConfirmSkipped => ({ name: r.name, reason: skipReason(r) }),
          )}
          gate
          consequence="Any group still in use by a port is skipped and reported in the result."
          onConfirm={runBulkDelete}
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
