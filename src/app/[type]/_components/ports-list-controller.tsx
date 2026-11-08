"use client";

/**
 * usePortsListController — the Ports selection-bar / row-menu / delete-dialog
 * state machine, mirroring `networks-list-controller.tsx` / `router-list-
 * controller.tsx`. Owns the per-row ⋯ menu (View details · Edit · Delete) and
 * the type-`DELETE` confirm dialog; the generic chrome host only knows it as a
 * `ListController<PortRow>`.
 *
 * Ports have NO delete pre-flight (unlike networks/routers): the delete gate is
 * the `portEditGate` alone — system-owned ports (any non-empty `device_owner`)
 * and other-project ports are read-only here. Anything that still reaches Neutron
 * is the authority (a bound port 409s, surfaced verbatim by `usePortDelete`).
 *
 * Gated controls render PLAIN-DISABLED with the reason in the item `hint` — NO
 * lock glyph. The live delete is threaded in via
 * `extra.onDelete` (from `usePortDelete()`); absent → placeholder toast.
 */

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Dropdown, type DropdownItemSpec } from "@/components/ui/dropdown";
import { ConfirmDialog, type ConfirmSkipped } from "@/components/patterns/ConfirmDialog";
import { EligibilityCount } from "@/components/patterns/EligibilityCount";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { Glyph, PathGlyph } from "@/components/icons";
import { toast } from "@/components/ui/toast";
import { bulkTitle, nothingDeletableReason, VERBS } from "@/lib/notifications/copy";

import type { PortDeleteResult } from "@/hooks/use-port-actions";
import { usePortAttach } from "@/hooks/use-port-attach";
import { type PortRow } from "./_lib/port-model";
import { portEditGate } from "./_lib/port-edit-gate";
import type { ListController, ListControllerDeps, EditGateSession } from "./_lib/list-adapter";
import { portDisplayName } from "./ports-config";
import { AttachPortDialog } from "./AttachPortDialog";
import styles from "../resource-list.module.css";

/* ----------------------------- small glyphs ------------------------------- */

const PATH = {
  eye: "M2.036 12.322a1.012 1.012 0 0 1 0-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  pencil:
    "m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125",
  trash:
    "M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0",
  info: "M11.25 11.25l.041-.02a.75.75 0 0 1 1.063.852l-.708 2.836a.75.75 0 0 0 1.063.853l.041-.021M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-3.75h.008v.008H12V8.25Z",
} as const;

/* ----------------------------- delete eligibility ------------------------- */

/**
 * Whether the caller may delete a port at the port level — the `portEditGate`
 * verdict (system-owned or other-project ⇒ blocked). Pure — exported so the
 * gating is testable without rendering the controller.
 */
export function portDeleteEligible(r: PortRow, session: EditGateSession): boolean {
  return portEditGate(
    { deviceOwner: r.deviceOwner, deviceId: r.deviceId, projectId: r.projectId },
    session,
  ).editable;
}

/* ---------------------------------- hook ---------------------------------- */

export interface PortsControllerExtra {
  /** Live delete (direct-Neutron fan-out + tracked toast). Receives ONLY the
   *  deletable targets. Absent → placeholder mode (one-shot toast). */
  onDelete?: (targets: PortRow[]) => Promise<PortDeleteResult[]>;
}

export function usePortsListController(
  deps: ListControllerDeps<PortRow>,
  extra: PortsControllerExtra = {},
): ListController<PortRow> {
  const { byId, session } = deps;
  const { onDelete } = extra;
  const router = useRouter();

  // Live "Attach" (direct Nova os-interface / Neutron add_router_interface +
  // tracked toast). Self-contained in the controller — no PortListView wiring.
  const { attach } = usePortAttach();
  const [attachTarget, setAttachTarget] = useState<PortRow | null>(null);

  const [bulkDelete, setBulkDelete] = useState<{
    /** Everything the user selected — the runner's input stays untouched. */
    targets: PortRow[];
    deletable: PortRow[];
    /** The held-back ports, named, each with its own reason. */
    skipped: ConfirmSkipped[];
  } | null>(null);
  // `renderSelectionBar` is invoked with a `clear` callback; stash the latest one
  // so the confirm button (outside the bar's own closure) can clear the table
  // selection after a delete (mirrors the sibling controllers' `clearRef`).
  const clearRef = useRef<() => void>(() => {});

  function eligible(r: PortRow): boolean {
    return portDeleteEligible(r, session);
  }

  /* -------------------------------- delete --------------------------------- */

  function openBulkDelete(targets: PortRow[]) {
    const deletable = targets.filter(eligible);
    // The gate already answers WHY a port is untouchable (managed by its
    // instance, managed by its router, system-managed, another project) in
    // one short clause — the same clause the row menu shows, so the two
    // surfaces can never disagree.
    const skipped: ConfirmSkipped[] = targets
      .filter((r) => !eligible(r))
      .map((r) => ({
        name: portDisplayName(r),
        reason:
          portEditGate(
            { deviceOwner: r.deviceOwner, deviceId: r.deviceId, projectId: r.projectId },
            session,
          ).hint ?? "can't be deleted",
      }));
    setBulkDelete({ targets, deletable, skipped });
  }

  function runDelete() {
    if (!bulkDelete) return;
    const { deletable } = bulkDelete;
    setBulkDelete(null);
    clearRef.current();
    if (deletable.length === 0) return;
    if (onDelete) {
      void onDelete(deletable);
      return;
    }
    toast.success(
      bulkTitle("success", { verb: VERBS.delete, count: deletable.length, type: "ports" }),
    );
  }

  /* ----------------------------- selection bar ----------------------------- */

  function selectionBar(
    selected: Set<string | number>,
    clear: () => void,
  ): React.ReactNode {
    clearRef.current = clear;
    const targets = Array.from(selected)
      .map((id) => byId[id as string])
      .filter(Boolean);
    const m = targets.length;
    const elig = targets.filter(eligible).length;
    const disabled = elig === 0;
    const reasonText =
      elig === 0
        ? "None of your selected ports can be deleted right now"
        : elig < m
          ? `Deletes ${elig} of ${m}. The rest are system-managed or not yours.`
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
            iconLeft={<PathGlyph d={PATH.trash} size={15} />}
            onClick={disabled ? undefined : () => openBulkDelete(targets)}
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

  /* ------------------------------ row actions ------------------------------ */

  function rowActions(r: PortRow): React.ReactNode {
    const gate = portEditGate(
      { deviceOwner: r.deviceOwner, deviceId: r.deviceId, projectId: r.projectId },
      session,
    );
    const canDeleteRow = gate.editable;
    // Attach is offered ONLY on an unattached port; once attached the row is
    // system-managed and the option is gone. An unattached-but-not-owned port
    // (other project) shows Attach plain-disabled with the ownership hint,
    // mirroring Delete's gate.
    const isUnattached = gate.attachmentClass === "unattached";
    const canAttach = gate.editable;
    const items: DropdownItemSpec[] = [
      {
        label: "View details",
        icon: <PathGlyph d={PATH.eye} size={16} />,
        onClick: () => router.push(`/ports/${r.id}`),
      },
      {
        label: "Edit",
        icon: <PathGlyph d={PATH.pencil} size={16} />,
        onClick: () => router.push(`/ports/${r.id}`),
      },
      ...(isUnattached
        ? [
            {
              label: "Attach",
              icon: <Glyph name="plug" size={16} strokeWidth={1.7} />,
              disabled: !canAttach,
              hint: canAttach ? undefined : gate.hint,
              onClick: canAttach ? () => setAttachTarget(r) : undefined,
            } as DropdownItemSpec,
          ]
        : []),
      { divider: true },
      {
        label: "Delete",
        icon: <PathGlyph d={PATH.trash} size={16} />,
        danger: true,
        disabled: !canDeleteRow,
        hint: canDeleteRow ? undefined : gate.hint,
        onClick: canDeleteRow ? () => openBulkDelete([r]) : undefined,
      },
    ];
    return <Dropdown align="right" width={210} items={items} />;
  }

  /* -------------------------------- dialogs -------------------------------- */

  function renderDialogs(): React.ReactNode {
    // The dialog gets the WHOLE selection, so every port the user picked is
    // named; the held-back ones are named again in the skipped box and
    // ConfirmDialog counts the runnable remainder on the confirm button. With
    // nothing deletable (only reachable when a selection is entirely
    // system-managed) the dialog still explains itself and holds the confirm
    // closed.
    const nothing = !!bulkDelete && bulkDelete.deletable.length === 0;
    const shown = bulkDelete?.targets ?? [];
    return (
      <>
      <ConfirmDialog
        open={bulkDelete != null}
        onOpenChange={(open) => {
          if (!open) setBulkDelete(null);
        }}
        onConfirm={runDelete}
        verb={VERBS.delete}
        resourceType="ports"
        targets={shown.map((r) => ({ id: r.id, name: portDisplayName(r) }))}
        skipped={bulkDelete?.skipped}
        gate
        consequence="This action cannot be undone."
        confirmDisabled={nothing}
        confirmDisabledReason={nothing ? nothingDeletableReason("ports") : undefined}
      />
      {/* Mounted only while attaching so the target-picker reads fire on open. */}
      {attachTarget ? (
        <AttachPortDialog
          open
          port={attachTarget}
          onClose={() => setAttachTarget(null)}
          onAttach={(port, target) => attach(port, target)}
        />
      ) : null}
      </>
    );
  }

  return {
    renderSelectionBar: selectionBar,
    renderRowActions: rowActions,
    renderDialogs,
  };
}
