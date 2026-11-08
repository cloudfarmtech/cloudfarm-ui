"use client";

/**
 * useDatabaseConfigurationListController — selection-bar bulk-delete state
 * machine for the Configuration Groups list. No row menu: rename/edit-values
 * stay detail-only (Trove's `PUT` is a full replace and re-applies to every
 * attached database — see `database-configuration-config.tsx`'s header
 * comment); only DELETE is safe to expose from the list, and it is never
 * pre-filtered on `appliedCount` (get-one-only, can be stale) — every
 * selected row is attempted and Trove's own 400 is the sole authority,
 * exactly as `DatabaseConfigurationsDetailClient`'s own delete already
 * works. There is therefore no eligibility split here (contrast
 * `k8s-list-controller.tsx`, which does have one) — no `skipped` list, no
 * `EligibilityCount`, every selected row goes straight to the confirm
 * dialog's target list.
 */

import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { ConfirmDialog, type ConfirmTarget } from "@/components/patterns/ConfirmDialog";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { Glyph } from "@/components/icons";
import { VERBS } from "@/lib/notifications";

import type { DatabaseConfigurationRow } from "@/hooks/use-database-configurations";
import type { ListController, ListControllerDeps } from "./_lib/list-adapter";
import styles from "../resource-list.module.css";

export interface DatabaseConfigurationControllerExtra {
  onDelete: (targets: ConfirmTarget[]) => Promise<void>;
}

export function useDatabaseConfigurationListController(
  deps: ListControllerDeps<DatabaseConfigurationRow>,
  extra: DatabaseConfigurationControllerExtra,
): ListController<DatabaseConfigurationRow> {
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
        <ReasonTooltip reason={disabled ? "Select a configuration group to delete" : `Delete ${m}`}>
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
        resourceType="database-configurations"
        targets={targets ?? []}
        gate
        consequence="A group that is still applied to a database can’t be deleted. Detach it there first. Databases already using it keep their current settings."
      />
    );
  }

  return {
    renderSelectionBar: selectionBar,
    renderDialogs,
  };
}
