"use client";

/**
 * useRouterListController — the Router selection-bar / row-menu / delete-dialog
 * state machine. Owns the extended delete pre-flight (skyline ports + neutron
 * floating-ips) and the live fan-out delete by calling `useRouterDelete()`
 * directly, since `ListControllerDeps` has no slots for pre-flight or delete
 * callbacks (only `rows`/`byId`/`onRefresh`/the VM-only `onBulkAction`).
 *
 * Create (`CreateRouterDialog`) and the admin-only Project column live in
 * `RouterListView` instead of here: both need the `admin` flag, which
 * `ListControllerDeps` also doesn't carry, and `RouterListView` already
 * resolves it for the live query. `Dialog` portals to `document.body`, so a
 * dialog rendered by the View instead of this controller's `renderDialogs`
 * produces identical DOM — only the React ownership differs.
 *
 * Shares `resource-list.module.css` with the other list controllers.
 */

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Dropdown, type DropdownItemSpec } from "@/components/ui/dropdown";
import { ConfirmDialog, type ConfirmSkipped } from "@/components/patterns/ConfirmDialog";
import { EligibilityCount } from "@/components/patterns/EligibilityCount";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { PathGlyph } from "@/components/icons";

import type { ListController, ListControllerDeps } from "./_lib/list-adapter";
import type { RouterRow } from "./router-config";
import { deleteEligibility } from "./router-delete";
import { RouterDeleteDialog, type RouterDeleteTarget } from "./RouterDeleteDialog";
import { useRouterDelete } from "@/hooks/use-router-actions";
import { routerDeleteGate } from "./_lib/router-edit-gate";
import {
  LOCK_REASON_SHORT,
  VERBS,
  nothingDeletableTitle,
  nothingDeletableReason,
} from "@/lib/notifications/copy";
import { toast } from "@/components/ui/toast";
import styles from "../resource-list.module.css";

/* ----------------------------- small glyphs ------------------------------- */

const PATH = {
  pencil:
    "m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125",
  trash:
    "M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0",
  info: "M11.25 11.25l.041-.02a.75.75 0 0 1 1.063.852l-.708 2.836a.75.75 0 0 0 1.063.853l.041-.021M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-3.75h.008v.008H12V8.25Z",
} as const;

/* ----------------------------- delete eligibility ------------------------- */

const canDelete = (r: RouterRow): boolean => deleteEligibility(r).canDelete;

/* ---------------------------------- hook ---------------------------------- */

export function useRouterListController(
  deps: ListControllerDeps<RouterRow>,
): ListController<RouterRow> {
  const { byId, session } = deps;
  const router = useRouter();
  const { preflightRow, preflight, runDelete } = useRouterDelete();

  const [rowDelete, setRowDelete] = useState<RouterDeleteTarget | null>(null);
  const [bulkDelete, setBulkDelete] = useState<{
    /** Everything the user selected (the count the "nothing deletable" toast reports). */
    targets: RouterRow[];
    deletable: RouterRow[];
    /** The held-back routers, named, each with its own reason. */
    skipped: ConfirmSkipped[];
  } | null>(null);
  // Re-entrancy guard: a Delete click runs an async pre-flight before the dialog
  // opens; ignore further clicks while one is in flight.
  const preflightingRef = useRef(false);
  // The selection SET itself lives in the generic (ResourceListClient), not in
  // this controller. `renderSelectionBar` is invoked by DataTable with a
  // `clear` callback; stashing the latest one here gives the delete runners a
  // stable way to clear the generic's selection (as `useServersListController`'s
  // `clearRef` does).
  const clearRef = useRef<() => void>(() => {});

  // Combines the transient/in-use check with `routerDeleteGate` —
  // used by the selection bar's elig/disabled/badge display so an
  // ownership-locked router the row menu visibly blocks can never register as
  // "eligible" in the bulk-selection path either.
  function deleteEligible(r: RouterRow): boolean {
    return canDelete(r) && routerDeleteGate(r, session).editable;
  }

  /* -------------------------------- delete -------------------------------- */

  async function openBulkDelete(targets: RouterRow[]) {
    if (preflightingRef.current) return;
    preflightingRef.current = true;
    // BUILD routers can never be deleted, and neither can an ownership-locked
    // one — exclude both before the live pre-flight so a locked row can never
    // reach the delete fan-out via the bulk-selection path (as Networks'
    // `openBulkDelete` does). Every excluded row — provisioning, locked or held
    // by the pre-flight — is named with its own reason by `skipRows`.
    const candidates = targets.filter((r) => r.status !== "BUILD" && routerDeleteGate(r, session).editable);
    let deletable = candidates;
    try {
      const pf = await preflight(candidates);
      deletable = pf.deletable;
    } catch {
      // Pre-flight unavailable → let the delete attempt proceed; Neutron's 409
      // stays the backstop and surfaces per-target on the tracked toast.
    } finally {
      preflightingRef.current = false;
    }
    setBulkDelete({ targets, deletable, skipped: skipRows(targets, deletable) });
  }

  // One short clause per held-back router, in the order the reasons are
  // checked when the row is filtered out: provisioning, then ownership, then
  // the live interfaces/floating-IP pre-flight.
  function skipRows(targets: RouterRow[], deletable: RouterRow[]): ConfirmSkipped[] {
    const keep = new Set(deletable.map((r) => r.id));
    return targets
      .filter((r) => !keep.has(r.id))
      .map((r) => {
        const gate = routerDeleteGate(r, session);
        return {
          name: r.name,
          reason:
            r.status === "BUILD"
              ? "still building"
              : !gate.editable
                ? LOCK_REASON_SHORT[gate.lockReason ?? "not-owned"]
                : "interfaces or floating IPs attached",
        };
      });
  }

  function runBulkDelete() {
    if (!bulkDelete) return;
    const { deletable, targets } = bulkDelete;
    setBulkDelete(null);
    clearRef.current();
    if (deletable.length === 0) {
      toast.error(
        nothingDeletableTitle(targets.length, "routers"),
        nothingDeletableReason("routers"),
      );
      return;
    }
    void runDelete(deletable);
  }

  // Open the shared single-row delete dialog, enriched with its live blockers
  // (so the dialog's clear/blocked face is accurate) before opening.
  async function openRowDelete(r: RouterRow) {
    if (preflightingRef.current) return;
    preflightingRef.current = true;
    try {
      const enriched = await preflightRow(r);
      setRowDelete(enriched);
    } catch {
      setRowDelete(r);
    } finally {
      preflightingRef.current = false;
    }
  }

  function runRowDelete(target: RouterDeleteTarget) {
    clearRef.current();
    const row = byId[target.id];
    if (row) void runDelete([row]);
  }

  /* ----------------------------- selection bar ---------------------------- */

  function selectionBar(selected: Set<string | number>, clear: () => void): React.ReactNode {
    clearRef.current = clear;
    const targets = Array.from(selected).map((id) => byId[id as string]).filter(Boolean);
    const m = targets.length;
    const elig = targets.filter(deleteEligible).length;
    const disabled = elig === 0;
    const reasonText =
      elig === 0
        ? "None of your selected routers can be deleted right now"
        : elig < m
          ? `Deletes ${elig} of ${m}. The rest have interfaces or floating IPs.`
          : `Delete all ${m}`;
    // The confirm dialog's own titled box (opened next) is the ONE disclosure
    // of what will be skipped and why; the selection bar carries no explanatory
    // caption under the badge.
    return (
      <div className={styles.selBar}>
        <span className={styles.selCount}>{m} selected</span>
        <span className={styles.divider} />
        <ReasonTooltip reason={reasonText}>
          <Button
            variant="danger"
            size="sm"
            disabled={disabled}
            iconLeft={<PathGlyph d={PATH.trash} size={15} />}
            onClick={disabled ? undefined : () => void openBulkDelete(targets)}
          >
            Delete <EligibilityCount eligible={elig} selected={m} />
          </Button>
        </ReasonTooltip>
        <span className={styles.selSpacer} />
        <Button variant="ghost" size="sm" onClick={() => clear()}>Clear</Button>
      </div>
    );
  }

  /* ------------------------------ row actions ----------------------------- */

  function rowActions(r: RouterRow): React.ReactNode {
    const building = r.status === "BUILD";
    const ownership = routerDeleteGate(r, session);
    const locked = !ownership.editable;
    const items: DropdownItemSpec[] = [
      {
        label: "Edit router",
        icon: <PathGlyph d={PATH.pencil} size={16} />,
        disabled: building || locked,
        hint: locked ? LOCK_REASON_SHORT[ownership.lockReason ?? "not-owned"] : undefined,
        onClick: building || locked ? undefined : () => router.push(`/routers/${r.id}`),
      },
      { divider: true },
      {
        label: "Delete",
        icon: <PathGlyph d={PATH.trash} size={16} />,
        danger: true,
        disabled: locked,
        hint: locked ? LOCK_REASON_SHORT[ownership.lockReason ?? "not-owned"] : undefined,
        onClick: locked ? undefined : () => void openRowDelete(r),
      },
    ];
    return <Dropdown align="right" width={210} items={items} />;
  }

  /* -------------------------------- dialogs -------------------------------- */

  function renderDialogs(): React.ReactNode {
    // The dialog gets the WHOLE selection, so every router the user picked
    // is named; everything the pre-flight held back is named again in the
    // skipped box and ConfirmDialog counts the runnable remainder on the confirm
    // button. When the pre-flight clears nothing the confirm is held closed.
    const nothing = !!bulkDelete && bulkDelete.deletable.length === 0;
    const shown = bulkDelete?.targets ?? [];
    return (
      <>
        <RouterDeleteDialog
          target={rowDelete}
          open={rowDelete != null}
          onClose={() => setRowDelete(null)}
          onConfirm={runRowDelete}
          onGoToFip={() => { setRowDelete(null); router.push("/floating-ips"); }}
          onRemoveInterface={() => { const id = rowDelete?.id; setRowDelete(null); if (id) router.push(`/routers/${id}#interfaces`); }}
        />

        <ConfirmDialog
          open={bulkDelete != null}
          onOpenChange={(open) => {
            if (!open) setBulkDelete(null);
          }}
          onConfirm={runBulkDelete}
          verb={VERBS.delete}
          resourceType="routers"
          targets={shown.map((r) => ({ id: r.id, name: r.name }))}
          skipped={bulkDelete?.skipped}
          gate
          consequence="Each router’s external gateway port is cleared automatically. This action cannot be undone."
          confirmDisabled={nothing}
          confirmDisabledReason={nothing ? nothingDeletableReason("routers") : undefined}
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
