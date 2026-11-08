"use client";

/**
 * useNetworksListController — the Networks selection-bar / row-menu / bulk-
 * delete state machine. Owns the selection bar, the per-row ⋯ menu, and the
 * type-`DELETE` confirm dialog (with its ports pre-flight blocker box); the
 * generic chrome host only knows it as a `ListController<NetworkRow>`. Uses the
 * shared `resource-list.module.css` selection-bar classes.
 *
 * The Create-Network dialog is NOT owned here — it is opened from the header
 * (`config.headerActions`) and the bespoke empty state (`config.renderEmpty`),
 * both assembled by `NetworkListView` (which owns the `createOpen`/`admin`
 * state), and rendered as a sibling of `ResourceListClient` there. Only the
 * delete flow is selection/row-menu driven, so only it belongs in this
 * controller.
 */

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Dropdown, type DropdownItemSpec } from "@/components/ui/dropdown";
import { ConfirmDialog, type ConfirmSkipped } from "@/components/patterns/ConfirmDialog";
import { EligibilityCount } from "@/components/patterns/EligibilityCount";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { toast } from "@/components/ui/toast";

import type {
  NetworkDeletePreflight,
  NetworkDeleteResult,
} from "@/hooks/use-network-actions";
import type { NetworkRow } from "./network-config";
import type { ListController, ListControllerDeps } from "./_lib/list-adapter";
import { networkEditGate } from "./_lib/network-edit-gate";
import {
  LOCK_REASON_SHORT,
  bulkTitle,
  VERBS,
  nothingDeletableTitle,
  nothingDeletableReason,
} from "@/lib/notifications/copy";
import { Glyph, NetGlyph } from "@/components/icons";
import styles from "../resource-list.module.css";

/* ----------------------------- delete eligibility --------------------------- */

const isBuild = (r: NetworkRow): boolean => r.status === "BUILD";
// Delete is blocked while the network is provisioning or has compute /
// router-interface ports attached (in-use). The live ports pre-flight is wired
// via `onPreflightDelete`; `inUse` is the placeholder-mode stand-in.
const canDelete = (r: NetworkRow): boolean => !isBuild(r) && !r.inUse;

/* ------------------------------- controller --------------------------------- */

export interface NetworksControllerExtra {
  /**
   * Live ports pre-flight (skyline `GET /extension/ports?network_id=`):
   * partitions a delete selection into deletable vs in-use (blocked) so the
   * confirm dialog's blocker note shows real data. Absent → placeholder mode
   * (static `inUse`).
   */
  onPreflightDelete?: (targets: NetworkRow[]) => Promise<NetworkDeletePreflight>;
  /**
   * Live delete (direct-Neutron fan-out + tracked toast). Receives ONLY the
   * deletable targets. Absent → placeholder mode (one-shot toast).
   */
  onDelete?: (targets: NetworkRow[]) => Promise<NetworkDeleteResult[]>;
}

export function useNetworksListController(
  deps: ListControllerDeps<NetworkRow>,
  extra: NetworksControllerExtra = {},
): ListController<NetworkRow> {
  const { byId, session } = deps;
  const { onPreflightDelete, onDelete } = extra;
  const router = useRouter();

  const [bulkDelete, setBulkDelete] = useState<{
    /** Everything the user selected (the count the "nothing deletable" toast reports). */
    targets: NetworkRow[];
    /** The subset actually sent to the live delete (not in use, not building). */
    deletable: NetworkRow[];
    /** The held-back networks, named, each with its own reason. */
    skipped: ConfirmSkipped[];
  } | null>(null);
  // Re-entrancy guard: a Delete click runs an async ports pre-flight before the
  // dialog opens; ignore further clicks while one is in flight (no markup change).
  const preflightingRef = useRef(false);
  // The generic's selection Set lives in ResourceListClient, not here.
  // `renderSelectionBar` is invoked with a `clear` callback; stash the latest
  // one so `runDelete`'s confirm button (outside the bar's own closure) can
  // still clear the table selection after any delete.
  const clearRef = useRef<() => void>(() => {});

  // Combines the transient/in-use check with `networkEditGate` —
  // used everywhere a delete-eligible subset is computed (the row menu, the
  // selection bar's elig/disabled/skip-count display, AND the internal
  // pre-flight/placeholder filtering `openBulkDelete` itself does) so an
  // ownership-locked row the row menu visibly blocks can never slip through
  // the bulk-selection path either.
  function deleteEligible(r: NetworkRow): boolean {
    return canDelete(r) && networkEditGate(r, session).editable;
  }

  /* -------------------------------- delete --------------------------------- */

  // Open the confirm dialog. LIVE: run the ports pre-flight (skyline) to skip
  // BUILD + in-use networks and feed the blocker note real data. PLACEHOLDER
  // (no live hook): fall back to the static `inUse` stand-in.
  //
  // One short clause per held-back network, in the order the reasons are
  // checked when the row is filtered out: provisioning, then ownership, then
  // the live ports pre-flight.
  function skipRows(targets: NetworkRow[], deletable: NetworkRow[]): ConfirmSkipped[] {
    const keep = new Set(deletable.map((r) => r.id));
    return targets
      .filter((r) => !keep.has(r.id))
      .map((r) => {
        const gate = networkEditGate(r, session);
        return {
          name: r.name,
          reason: isBuild(r)
            ? "still building"
            : !gate.editable
              ? LOCK_REASON_SHORT[gate.lockReason ?? "not-owned"]
              : "ports attached",
        };
      });
  }

  async function openBulkDelete(targets: NetworkRow[]) {
    if (onPreflightDelete) {
      if (preflightingRef.current) return;
      preflightingRef.current = true;
      // BUILD networks can never be deleted, and neither can an
      // ownership-locked one (another project's, non-owner-shared) —
      // exclude both before the ports check so a locked row can never reach
      // the live delete fan-out via the bulk-selection path.
      const candidates = targets.filter((r) => !isBuild(r) && networkEditGate(r, session).editable);
      let deletable = candidates;
      try {
        const pf = await onPreflightDelete(candidates);
        deletable = pf.deletable;
      } catch {
        // Pre-flight unavailable → let the delete attempt proceed; Neutron's
        // 409 stays the backstop and surfaces per-target on the tracked toast.
      } finally {
        preflightingRef.current = false;
      }
      setBulkDelete({ targets, deletable, skipped: skipRows(targets, deletable) });
      return;
    }

    // Placeholder mode — static `inUse` stand-in.
    const elig = targets.filter(deleteEligible);
    setBulkDelete({ targets, deletable: elig, skipped: skipRows(targets, elig) });
  }

  // Confirm → delete the pre-flight-eligible subset. LIVE: the hook fans out to
  // Neutron and drives the tracked toast (pending → success | partial | error)
  // and the list invalidation, so nothing more is reported here. PLACEHOLDER:
  // a one-shot result toast keeps the render non-silent.
  function runDelete() {
    if (!bulkDelete) return;
    const { deletable, targets } = bulkDelete;
    setBulkDelete(null);
    clearRef.current();
    if (deletable.length === 0) {
      toast.error(
        nothingDeletableTitle(targets.length, "networks"),
        nothingDeletableReason("networks"),
      );
      return;
    }
    if (onDelete) {
      void onDelete(deletable);
      return;
    }
    toast.success(
      bulkTitle("success", { verb: VERBS.delete, count: deletable.length, type: "networks" }),
    );
  }

  /* ----------------------------- selection bar ------------------------------ */

  function selectionBar(
    selected: Set<string | number>,
    clear: () => void,
  ): React.ReactNode {
    clearRef.current = clear;
    const targets = Array.from(selected)
      .map((id) => byId[id as string])
      .filter(Boolean);
    const m = targets.length;
    const elig = targets.filter(deleteEligible).length;
    const disabled = elig === 0;
    const reasonText =
      elig === 0
        ? "None of your selected networks can be deleted right now"
        : elig < m
          ? `Deletes ${elig} of ${m}. The rest are in use or locked.`
          : `Delete all ${m}`;
    // The confirm dialog's own titled box (opened next) is the ONE disclosure of
    // what will be skipped and why; the selection bar carries no explanatory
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
            iconLeft={<Glyph name="trash" size={15} />}
            onClick={disabled ? undefined : () => void openBulkDelete(targets)}
          >
            Delete <EligibilityCount eligible={elig} selected={m} />
          </Button>
        </ReasonTooltip>
        <span className={styles.selSpacer} />
        <Button variant="ghost" size="sm" onClick={() => clear()}>
          Clear
        </Button>
      </div>
    );
  }

  /* ------------------------------ row actions -------------------------------- */

  function rowActions(r: NetworkRow): React.ReactNode {
    const building = isBuild(r);
    const ownership = networkEditGate(r, session);
    const editLocked = !ownership.editable;
    const canDeleteRow = deleteEligible(r);
    const deleteLocked = canDelete(r) && !ownership.editable;
    const items: DropdownItemSpec[] = [
      {
        label: "Edit network",
        icon: <Glyph name="pencil" size={16} />,
        disabled: building || r.status === "ERROR" || editLocked,
        hint: editLocked ? LOCK_REASON_SHORT[ownership.lockReason ?? "not-owned"] : undefined,
        onClick:
          building || r.status === "ERROR" || editLocked
            ? undefined
            : () => router.push(`/networks/${r.id}`),
      },
      {
        label: "Manage subnets",
        icon: <NetGlyph name="layers" size={16} />,
        disabled: building,
        onClick: building ? undefined : () => router.push(`/networks/${r.id}`),
      },
      { divider: true },
      {
        label: "Delete",
        icon: <Glyph name="trash" size={16} />,
        danger: true,
        disabled: !canDeleteRow,
        hint: r.inUse
          ? "in use, ports attached"
          : deleteLocked
            ? LOCK_REASON_SHORT[ownership.lockReason ?? "not-owned"]
            : undefined,
        onClick: !canDeleteRow ? undefined : () => void openBulkDelete([r]),
      },
    ];
    return <Dropdown align="right" width={220} items={items} />;
  }

  /* -------------------------------- dialogs ---------------------------------- */

  function renderDialogs(): React.ReactNode {
    // The dialog gets the WHOLE selection, so every network the user picked
    // is named; everything the pre-flight held back is named again in the
    // skipped box and ConfirmDialog counts the runnable remainder on the confirm
    // button. When the pre-flight clears nothing the confirm is held closed.
    const nothing = !!bulkDelete && bulkDelete.deletable.length === 0;
    const shown = bulkDelete?.targets ?? [];
    return (
      <ConfirmDialog
        open={bulkDelete != null}
        onOpenChange={(open) => {
          if (!open) setBulkDelete(null);
        }}
        onConfirm={runDelete}
        verb={VERBS.delete}
        resourceType="networks"
        targets={shown.map((r) => ({ id: r.id, name: r.name }))}
        skipped={bulkDelete?.skipped}
        gate
        consequence="Each network’s subnets and DHCP port are removed automatically. This action cannot be undone."
        confirmDisabled={nothing}
        confirmDisabledReason={nothing ? nothingDeletableReason("networks") : undefined}
      />
    );
  }

  return {
    renderSelectionBar: selectionBar,
    renderRowActions: rowActions,
    renderDialogs,
  };
}
