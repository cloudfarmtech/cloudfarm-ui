"use client";

/**
 * useVolumesListController — the Volume bulk/delete state machine + row-menu +
 * action-dialog set. Owns the selection bar, the per-row menu
 * (`buildVolumeMenu`), the bulk delete confirm (the canonical `ConfirmDialog` —
 * cascade-snapshots rides its `option` slot), and the shared
 * `VolumeActionDialog` (edit/snapshot/backup/attach/detach/etc., which owns the
 * single-row delete). The selection-bar chrome shares `resource-list.module.css`
 * with the generic list.
 *
 * Unlike the servers controller, this one calls its OWN live hooks internally
 * (`useBulkVolumeActions`, `useVolumeActionRouter`, `useActionDialogOptions`,
 * `useRouter`) instead of reading them off `ListControllerDeps` — `deps.onBulkAction`
 * is VM-shaped (servers-only, see `_lib/list-adapter.ts`), and `VolumeListView`
 * (the ONLY call site; one wrapper per resource type) always wires these live,
 * so there is no simulated fallback.
 */

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Dropdown, type DropdownItemSpec } from "@/components/ui/dropdown";
import { ConfirmDialog, type ConfirmSkipped } from "@/components/patterns/ConfirmDialog";
import { EligibilityCount } from "@/components/patterns/EligibilityCount";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { PathGlyph } from "@/components/icons";

import type { VolumeRow } from "./volume-config";
import {
  type VolumeActionKey,
  type VolumeDialogConfig,
  type VolumeFacts,
  VolumeActionDialog,
  VolumeGlyph,
  buildVolumeMenu,
  menuReason,
  reason,
  dialogConfig,
  eligible,
} from "./volume-actions";
import { volumeDeleteGate } from "./_lib/volume-edit-gate";
import * as cinder from "@/lib/openstack/cinder";
import { incrementalBase, type BackupBaseInfo } from "@/lib/openstack/backup-incremental";
import { LOCK_REASON_SHORT, nothingDeletableReason } from "@/lib/notifications/copy";
import { useBulkVolumeActions } from "@/hooks/use-bulk-volume-actions";
import {
  useActionDialogOptions,
  useVolumeActionRouter,
} from "@/hooks/use-volume-actions";
import {
  trackBulkOperation,
  type BulkTerminal,
  VERBS,
  opTitle,
  bulkTitle,
  type Verb,
  type OpState,
} from "@/lib/notifications";
import { bulkOpSummary } from "./_lib/list-logic";
import type { ListController, ListControllerDeps } from "./_lib/list-adapter";
import styles from "../resource-list.module.css";

/* --------------------------------- glyphs --------------------------------- */
// The wrapper is the shared PathGlyph (src/components/icons.tsx); only this file's
// `d`-string constants are local.

const PATH = {
  info: "M11.25 11.25l.041-.02a.75.75 0 0 1 1.063.852l-.708 2.836a.75.75 0 0 0 1.063.853l.041-.021M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-3.75h.008v.008H12V8.25Z",
};

/* ------------------------------ bulk action set --------------------------- */

type BulkKey = "detach" | "changebootable" | "delete";
const BULK_LABEL: Record<BulkKey, string> = {
  detach: "Detach",
  changebootable: "Change bootable",
  delete: "Delete",
};
const BULK_ICON: Record<BulkKey, "detach" | "bootable" | "trash"> = {
  detach: "detach",
  changebootable: "bootable",
  delete: "trash",
};
// Grammar verb per bulk volume action (changebootable carries a compound verb
// so "bootable" stays legible in the count form).
const BULK_VERB: Record<BulkKey, Verb> = {
  detach: VERBS.detach,
  changebootable: { base: "change bootable", gerund: "Changing bootable", past: "Changed bootable" },
  delete: VERBS.delete,
};
const bulkVolumeSingleTitle = (state: OpState, key: BulkKey, name: string): string =>
  opTitle(state, { verb: BULK_VERB[key], type: "volumes", name });
const bulkVolumeTitle = (state: OpState, key: BulkKey, count: number, succeeded?: number): string =>
  bulkTitle(state, { verb: BULK_VERB[key], count, type: "volumes", succeeded });
// Map a bulk key to the volume-actions eligibility key.
const ELIG_KEY: Record<BulkKey, VolumeActionKey> = {
  detach: "detach",
  changebootable: "bootable",
  delete: "delete",
};

interface ActionResult {
  id: string;
  name: string;
  outcome: "done" | "skipped" | "failed";
  detail: string;
}

function factsOf(r: VolumeRow): VolumeFacts {
  return {
    name: r.name,
    size: r.size,
    status: r.status,
    attached: r.attachments.length > 0,
    bootable: r.bootable,
    hasSnapshots: !!r.hasSnapshots,
    // Seeds the row's Change-volume-type dialog with the type this volume
    // actually has. `voltype` is a display string (and is DASH when Cinder
    // reports none), so the dialog only trusts it when it matches a real type
    // from the live list — otherwise it falls back to no preselect.
    volumeType: r.voltype,
    attachments: r.attachments,
  };
}

function tally(items: ActionResult[]) {
  return {
    nDone: items.filter((i) => i.outcome === "done").length,
    nSkip: items.filter((i) => i.outcome === "skipped").length,
    nFail: items.filter((i) => i.outcome === "failed").length,
  };
}

export function useVolumesListController(
  deps: ListControllerDeps<VolumeRow>,
): ListController<VolumeRow> {
  const { byId, session } = deps;
  const router = useRouter();

  // Delete is the only ownership-gated volume mutation (see
  // `_lib/volume-edit-gate.ts`) — every other bulk/row action is gated solely
  // by `eligible()`'s transient-state checks, as for Servers (ownership can
  // never diverge from operability for any reachable caller).
  function deleteEligible(r: VolumeRow): boolean {
    return eligible("delete", factsOf(r)) && volumeDeleteGate(r, session).editable;
  }

  // Live wiring — internal hooks (see file header for why these aren't threaded
  // through `deps`).
  const onBulkAction = useBulkVolumeActions();
  const onAction = useVolumeActionRouter();
  const dialogLive = useActionDialogOptions();

  const [bulkDelete, setBulkDelete] = useState<{
    /** Everything the user selected — `runBulk` still filters it itself, so the
     *  tracked toast keeps reporting "X of N" over the whole selection. */
    targets: VolumeRow[];
    deletable: VolumeRow[];
    /** The held-back volumes, named, each with its own reason. */
    skipped: ConfirmSkipped[];
    cascade: boolean;
  } | null>(null);
  const [dialog, setDialog] = useState<VolumeDialogConfig | null>(null);
  const [dialogTarget, setDialogTarget] = useState<VolumeRow | null>(null);

  // The selection SET lives in the generic (ResourceListClient); `clearRef`
  // gives `runBulk` a stable way to clear it from call sites outside
  // `selectionBar`'s own closure (the bulk-delete dialog's confirm button) —
  // mirrors `servers-list-controller.tsx`'s identical pattern.
  const clearRef = useRef<() => void>(() => {});

  function runBulk(
    key: BulkKey,
    targets: VolumeRow[],
    doClear: boolean,
    opts?: { cascade?: boolean },
  ) {
    if (doClear) clearRef.current();
    const eligKey = ELIG_KEY[key];

    // A single target reads as a single-resource toast, not the batch tally.
    const single = targets.length === 1 ? targets[0] : null;
    // `run` catches its own throw (rather than letting trackBulkOperation's
    // built-in catch parse it) so a thrown `onBulkAction` keeps the EXACT
    // fallback text ("The bulk action could not be completed.") — the shared
    // parsed-fault default differs on non-Error / bodyless throws.
    void trackBulkOperation<{ items: ActionResult[] } | { thrown: string }>({
      title: single
        ? bulkVolumeSingleTitle("pending", key, single.name)
        : bulkVolumeTitle("pending", key, targets.length),
      resource: { type: "volume" },
      run: async () => {
        try {
          return { items: await onBulkAction(eligKey, targets, { cascade: opts?.cascade }) };
        } catch (err) {
          return {
            thrown: err instanceof Error ? err.message : "The bulk action could not be completed.",
          };
        }
      },
      resolve: (result): BulkTerminal => {
        if ("thrown" in result) return { status: "error", message: result.thrown };
        const items = result.items;
        const c = tally(items);
        if (single) {
          const it = items[0];
          return it && it.outcome === "done"
            ? { status: "success", title: bulkVolumeSingleTitle("success", key, single.name) }
            : {
                status: "error",
                message: it?.detail || "The action was rejected.",
                title: bulkVolumeSingleTitle("error", key, single.name),
              };
        }
        // Any successes → success toast with "X of N"; the tally rides the
        // description. Zero successes → error toast.
        const total = targets.length;
        const detail = bulkOpSummary(c);
        return c.nDone > 0
          ? {
              status: "success",
              title: bulkVolumeTitle("success", key, total, c.nDone),
              description: c.nDone < total ? detail : undefined,
            }
          : { status: "error", message: detail, title: bulkVolumeTitle("error", key, total) };
      },
    }).catch(() => {});
  }

  function openBulkDelete(targets: VolumeRow[]) {
    const elig = targets.filter((r) => deleteEligible(r));
    // One short clause per held-back volume: the ownership lock when that
    // is what blocks it, otherwise the same state clause the row menu computes
    // ("detach first", "in use", "operation in progress").
    const skipped: ConfirmSkipped[] = targets
      .filter((r) => !deleteEligible(r))
      .map((r) => {
        const gate = volumeDeleteGate(r, session);
        return {
          name: r.name,
          reason: gate.editable
            ? reason("delete", factsOf(r))
            : LOCK_REASON_SHORT[gate.lockReason ?? "not-owned"],
        };
      });
    setBulkDelete({ targets, deletable: elig, skipped, cascade: false });
  }

  async function openAct(key: VolumeActionKey, r: VolumeRow) {
    if (key === "clone") {
      router.push(`/volumes/new?clone=${encodeURIComponent(`${r.name} · ${r.size} GiB`)}`);
      return;
    }
    let facts = factsOf(r);
    if (key === "backup") {
      // The list row carries no backups, so fetch THIS volume's backups on open
      // to gate the Create backup Incremental choice. On a read
      // failure the base stays { hasBase: false } → Incremental blocked (safe
      // default), never an ungated submit.
      let backupBase: BackupBaseInfo = { hasBase: false };
      try {
        const { backups } = await cinder.listBackups(r.id);
        backupBase = incrementalBase(backups);
      } catch {
        /* keep the safe default — block Incremental */
      }
      facts = { ...facts, backupBase };
    }
    const cfg = dialogConfig(key, facts, dialogLive);
    if (cfg) {
      setDialogTarget(r);
      setDialog(cfg);
    }
  }

  /* ------------------------------ selection bar -------------------------- */

  function barBtn(key: BulkKey, targets: VolumeRow[]) {
    const m = targets.length;
    const elig = targets.filter((r) =>
      key === "delete" ? deleteEligible(r) : eligible(ELIG_KEY[key], factsOf(r)),
    ).length;
    const disabled = elig === 0;
    const label = BULK_LABEL[key];
    const reasonText = elig === 0 ? `None of your selected volumes can be ${label.toLowerCase()}ed right now`
      : elig < m ? `Applies to ${elig} of ${m}. The other ${m - elig} are skipped.` : `${label} all ${m}`;
    return (
      <ReasonTooltip key={key} reason={reasonText}>
        <Button
          variant={key === "delete" ? "danger" : "outline"}
          size="sm"
          disabled={disabled}
          iconLeft={<VolumeGlyph icon={BULK_ICON[key]} size={15} />}
          onClick={disabled ? undefined : () => (key === "delete" ? openBulkDelete(targets) : runBulk(key, targets, true))}
        >
          {label} <EligibilityCount eligible={elig} selected={m} />
        </Button>
      </ReasonTooltip>
    );
  }

  function selectionBar(selected: Set<string | number>, clear: () => void): React.ReactNode {
    clearRef.current = clear;
    const targets = Array.from(selected).map((id) => byId[id as string]).filter(Boolean);
    const m = targets.length;
    // Delete's own skip disclosure lives ONLY in the confirm dialog's titled
    // box (below), so it is excluded here: the caption would otherwise
    // duplicate the same information the dialog is about to show. Detach and
    // change-bootable have no confirm step, so the caption is still their only
    // disclosure.
    const visKeys: BulkKey[] = ["detach", "changebootable"];
    const anyPartial = visKeys.some((k) => {
      const e = targets.filter((r) => eligible(ELIG_KEY[k], factsOf(r))).length;
      return e > 0 && e < m;
    });
    return (
      <div>
        <div className={`${styles.selBar}${anyPartial ? " " + styles.selBarWithCaption : ""}`}>
          <span className={styles.selCount}>{m} selected</span>
          <span className={styles.divider} />
          {barBtn("detach", targets)}
          {barBtn("changebootable", targets)}
          <span className={styles.divider} />
          {barBtn("delete", targets)}
          <span className={styles.selSpacer} />
          <Button variant="ghost" size="sm" onClick={() => clear()}>Clear</Button>
        </div>
        {anyPartial ? (
          <div className={styles.selCaption}>
            <span className={styles.selCaptionIcon}><PathGlyph d={PATH.info} size={13} /></span>
            <span>
              A badge like <span className={styles.selCaptionMono}>1/{m}</span> means the action applies to that many of your {m} selected. In-use or transitioning volumes are skipped, not failed.
            </span>
          </div>
        ) : null}
      </div>
    );
  }

  /* ------------------------------ row actions ----------------------------- */

  function rowActions(r: VolumeRow): React.ReactNode {
    const facts = factsOf(r);
    const ownershipGate = volumeDeleteGate(r, session);
    const canDelete = eligible("delete", facts) && ownershipGate.editable;
    const items: DropdownItemSpec[] = [
      // Delete is EXCLUDED from the generic builder (it only knows the
      // transient-state gate) and appended manually below with ownership
      // ANDed in — same divider-separated, destructive, last-position
      // contract `buildVolumeMenu` would otherwise apply itself.
      ...buildVolumeMenu({ v: facts, exclude: { delete: true }, open: (key) => openAct(key, r) }),
      { divider: true },
      {
        label: "Delete",
        icon: <VolumeGlyph icon="trash" size={16} />,
        danger: true,
        disabled: !canDelete,
        hint: canDelete
          ? undefined
          : !ownershipGate.editable
            ? LOCK_REASON_SHORT[ownershipGate.lockReason ?? "not-owned"]
            : menuReason("delete", facts),
        onClick: canDelete ? () => openAct("delete", r) : undefined,
      },
    ];
    return <Dropdown align="right" width={240} items={items} />;
  }

  /* -------------------------------- dialogs -------------------------------- */

  function closeBulkDelete() {
    setBulkDelete(null);
  }

  function renderDialogs(): React.ReactNode {
    // The dialog gets the WHOLE selection, so every volume the user picked
    // is named; the held-back ones are named again in the skipped box and
    // ConfirmDialog counts the runnable remainder on the confirm button. The
    // cascade-snapshots checkbox is the ONE extra decision a confirm may carry
    // (`option`).
    const nothing = !!bulkDelete && bulkDelete.deletable.length === 0;
    const shown = bulkDelete?.targets ?? [];
    return (
      <>
        <ConfirmDialog
          open={bulkDelete != null}
          onOpenChange={(open) => {
            if (!open) closeBulkDelete();
          }}
          onConfirm={() => {
            if (!bulkDelete) return;
            // The runner keeps receiving the FULL selection: it does its own
            // eligibility pass and reports the per-item tally ("1 of 3").
            const t = bulkDelete.targets;
            const cas = bulkDelete.cascade;
            closeBulkDelete();
            runBulk("delete", t, true, { cascade: cas });
          }}
          verb={VERBS.delete}
          resourceType="volumes"
          targets={shown.map((r) => ({ id: r.id, name: r.name }))}
          skipped={bulkDelete?.skipped}
          gate
          consequence="The data on each volume is deleted with it. This action cannot be undone."
          option={{
            label: "Also delete dependent snapshots",
            checked: !!bulkDelete?.cascade,
            onChange: (checked) =>
              setBulkDelete((c) => (c ? { ...c, cascade: checked } : c)),
          }}
          confirmDisabled={nothing}
          confirmDisabledReason={nothing ? nothingDeletableReason("volumes") : undefined}
        />

        <VolumeActionDialog
          config={dialog}
          onClose={() => { setDialog(null); setDialogTarget(null); }}
          onSubmit={
            dialogTarget
              ? (key, vals) =>
                  onAction({
                    key,
                    volumeId: dialogTarget.id,
                    facts: factsOf(dialogTarget),
                    values: vals,
                  })
              : undefined
          }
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
