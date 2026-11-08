"use client";

/**
 * useDatabasesListController — selection-bar bulk-delete state machine for the
 * Managed Database list (`/databases`). DELETE only, and no row menu: every
 * other Trove verb (restart, resize, replica promotion,
 * configuration attach/detach) is gated on `validate_can_perform_action()`
 * state the list row does not carry and mostly needs its own dialog, so those
 * stay on `/databases/[id]` — the reasoning is set out in full in
 * `database-config.tsx`'s header comment.
 *
 * No eligibility split (contrast `k8s-list-controller.tsx`, which has one):
 * `status`/`role` on a list row are a poll-old snapshot, and Trove's own
 * refusal already names the remedy, so every selected row goes straight to the
 * confirm dialog's target list and the fan-out reports partial success. Same
 * call `database-configuration-list-controller.tsx` makes.
 */

import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { ConfirmDialog, type ConfirmTarget } from "@/components/patterns/ConfirmDialog";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { Glyph } from "@/components/icons";
import { VERBS } from "@/lib/notifications";

import type { DatabaseRow } from "@/hooks/use-databases";
import type { ListController, ListControllerDeps } from "./_lib/list-adapter";
import styles from "../resource-list.module.css";

export interface DatabasesControllerExtra {
  onDelete: (targets: ConfirmTarget[]) => Promise<void>;
}

export function useDatabasesListController(
  deps: ListControllerDeps<DatabaseRow>,
  extra: DatabasesControllerExtra,
): ListController<DatabaseRow> {
  const { byId } = deps;
  const { onDelete } = extra;

  const [targets, setTargets] = useState<ConfirmTarget[] | null>(null);
  const clearRef = useRef<() => void>(() => {});

  function runDelete() {
    if (!targets) return;
    const t = targets;
    setTargets(null);
    clearRef.current();
    void onDelete(t);
  }

  function selectionBar(selected: Set<string | number>, clear: () => void): React.ReactNode {
    clearRef.current = clear;
    const rows = Array.from(selected)
      .map((id) => byId[id as string])
      .filter(Boolean);
    const m = rows.length;
    const disabled = m === 0;
    return (
      <div className={styles.selBar}>
        <span className={styles.selCount}>{m} selected</span>
        <span className={styles.divider} />
        <ReasonTooltip reason={disabled ? "Select a database to delete" : `Delete ${m}`}>
          <Button
            variant="danger"
            size="sm"
            disabled={disabled}
            iconLeft={<Glyph name="trash" size={15} />}
            onClick={() => setTargets(rows.map((r) => ({ id: r.id, name: r.name })))}
          >
            Delete {m}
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
    return (
      <ConfirmDialog
        open={targets != null}
        onOpenChange={(open) => {
          if (!open) setTargets(null);
        }}
        onConfirm={runDelete}
        tone="destructive"
        verb={VERBS.delete}
        resourceType="databases"
        targets={targets ?? []}
        gate
        consequence="Every schema, user and replica on a deleted database is destroyed. Existing backups are kept and can be restored onto a new database."
      />
    );
  }

  return {
    renderSelectionBar: selectionBar,
    renderDialogs,
  };
}
