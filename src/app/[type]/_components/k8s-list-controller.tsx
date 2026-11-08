"use client";

/**
 * useK8sListController — selection-bar bulk-delete state machine for the
 * Kubernetes clusters list. No row menu: single-cluster delete already lives
 * on the detail page (`/k8s/[id]`) — this controller only wires the bulk
 * path the checkbox column needs. Mirrors the delete half of
 * `backups-list-controller.tsx`, minus create/edit/restore/view (the list
 * has none of those).
 */

import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { ConfirmDialog, type ConfirmSkipped, type ConfirmTarget } from "@/components/patterns/ConfirmDialog";
import { EligibilityCount } from "@/components/patterns/EligibilityCount";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { Glyph } from "@/components/icons";
import { VERBS } from "@/lib/notifications";

import type { ClusterRow } from "@/hooks/use-k8s";
import type { ListController, ListControllerDeps } from "./_lib/list-adapter";
import styles from "../resource-list.module.css";

export interface K8sControllerExtra {
  onDelete: (targets: ConfirmTarget[]) => Promise<void>;
}

// Mirrors K8sDetailClient's own `canDelete` (status.endsWith gating aside):
// a cluster already mid-delete cannot be deleted again.
const canDeleteRow = (r: ClusterRow): boolean => r.status !== "DELETE_IN_PROGRESS";

export function useK8sListController(
  deps: ListControllerDeps<ClusterRow>,
  extra: K8sControllerExtra,
): ListController<ClusterRow> {
  const { byId } = deps;
  const { onDelete } = extra;

  const [bulkDelete, setBulkDelete] = useState<{
    /** Everything the user selected — named even if held back. */
    targets: ConfirmTarget[];
    /** The subset actually sent to delete. */
    deletable: ConfirmTarget[];
    /** The held-back clusters, named, each with its reason. */
    skipped: ConfirmSkipped[];
  } | null>(null);
  const clearRef = useRef<() => void>(() => {});

  function runDelete() {
    if (!bulkDelete) return;
    const { deletable } = bulkDelete;
    setBulkDelete(null);
    clearRef.current();
    if (deletable.length === 0) return;
    void onDelete(deletable);
  }

  function selectionBar(selected: Set<string | number>, clear: () => void): React.ReactNode {
    clearRef.current = clear;
    const targets = Array.from(selected)
      .map((id) => byId[id as string])
      .filter(Boolean);
    const m = targets.length;
    const elig = targets.filter(canDeleteRow);
    const disabled = elig.length === 0;
    const reasonText = disabled
      ? "None of your selected clusters can be deleted right now"
      : elig.length < m
        ? `Deletes ${elig.length} of ${m}. The rest are already being deleted.`
        : `Delete all ${m}`;
    return (
      <div className={styles.selBar}>
        <span className={styles.selCount}>{m} selected</span>
        <span className={styles.divider} />
        <ReasonTooltip reason={reasonText}>
          <Button
            variant="danger"
            size="sm"
            disabled={disabled}
            iconLeft={<Glyph name="trash" size={15} />}
            onClick={
              disabled
                ? undefined
                : () =>
                    setBulkDelete({
                      targets: targets.map((r) => ({ id: r.id, name: r.name })),
                      deletable: elig.map((r) => ({ id: r.id, name: r.name })),
                      skipped: targets
                        .filter((r) => !canDeleteRow(r))
                        .map((r) => ({ name: r.name, reason: "deletion already in progress" })),
                    })
            }
          >
            Delete <EligibilityCount eligible={elig.length} selected={m} />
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
    const nothing = !!bulkDelete && bulkDelete.deletable.length === 0;
    return (
      <ConfirmDialog
        open={bulkDelete != null}
        onOpenChange={(open) => {
          if (!open) setBulkDelete(null);
        }}
        onConfirm={runDelete}
        tone="destructive"
        verb={VERBS.delete}
        resourceType="k8s"
        targets={bulkDelete?.targets ?? []}
        skipped={bulkDelete?.skipped}
        gate
        consequence="Permanently deletes each cluster’s control plane, all node groups, the cluster network, and the load balancers Magnum created for it. Persistent volumes with a Retain reclaim policy are kept; everything else is destroyed. This action cannot be undone."
        confirmDisabled={nothing}
        confirmDisabledReason={nothing ? "None of your selected clusters can be deleted right now" : undefined}
      />
    );
  }

  return {
    renderSelectionBar: selectionBar,
    renderDialogs,
  };
}
