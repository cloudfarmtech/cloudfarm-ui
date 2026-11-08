"use client";

/**
 * useServersListController — the VM bulk/tag/delete state machine. Owns the
 * selection bar, the per-row ⋯ menu, and three dialogs: the bulk delete confirm
 * (the canonical `ConfirmDialog`, gated + naming every skipped instance), the
 * lifecycle confirm the six interrupting actions run behind (the same
 * `ConfirmDialog`, ungated, carrying a warning consequence) and Add tags (a
 * `FormDialog` with the canonical `TagField`). The generic chrome host only
 * knows it as a `ListController<VmRow>`. The selection-bar chrome shares
 * `resource-list.module.css` with the generic list.
 */

import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dropdown, type DropdownItemSpec } from "@/components/ui/dropdown";
import { ConfirmDialog, type ConfirmSkipped } from "@/components/patterns/ConfirmDialog";
import { EligibilityCount } from "@/components/patterns/EligibilityCount";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { FormDialog } from "@/components/patterns/FormDialog";
import { TagField } from "@/components/ui/tag-field";
import { toast } from "@/components/ui/toast";
import { ChevronDownIcon, Glyph, PathGlyph } from "@/components/icons";

import type { VmRow } from "./resource-config";
import { serverDeleteGate } from "./_lib/server-edit-gate";
import { LOCK_REASON_SHORT, VERBS } from "@/lib/notifications/copy";
import {
  ACTIONS,
  CONFIRMED_ACTION,
  type ActionKey,
  type ActionResult,
  type BulkActionOpts,
  eligible,
  simulateBulkAction,
  skipReason,
  summarize,
} from "./vm-actions";
import { SERVER_ACTION_CONSEQUENCE } from "./_lib/server-action-consequences";
import {
  bulkOpSummary,
  resultTone,
} from "./_lib/list-logic";
import type { ListController, ListControllerDeps } from "./_lib/list-adapter";
import {
  BULK_VERB,
  bulkServerPendingTitle,
  bulkServerSingleTitle,
  bulkServerTitle,
} from "@/hooks/use-bulk-server-actions";
import { trackBulkOperation, type BulkTerminal } from "@/lib/notifications";
import styles from "../resource-list.module.css";

/* ----------------------------- small glyphs ------------------------------- */
// The wrapper is the shared PathGlyph (src/components/icons.tsx); only this file's
// `d`-string constants are local.

const PATH = {
  info: "M11.25 11.25l.041-.02a.75.75 0 0 1 1.063.852l-.708 2.836a.75.75 0 0 0 1.063.853l.041-.021M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-3.75h.008v.008H12V8.25Z",
};

export function useServersListController(
  deps: ListControllerDeps<VmRow>,
): ListController<VmRow> {
  const { byId, onBulkAction = simulateBulkAction, session } = deps;

  // Delete is the only ownership-gated server mutation (see
  // `_lib/server-edit-gate.ts`) — every OTHER bulk/row action is gated solely by
  // `eligible()`'s transient-state checks, so ownership can never diverge from
  // operability.
  function deleteEligible(r: VmRow): boolean {
    return eligible("delete", r) && serverDeleteGate(r, session).editable;
  }

  // Three flows, three dialogs: the gated bulk Delete (ConfirmDialog), the
  // interrupting lifecycle actions — Stop, Soft reboot, Hard reboot, Pause,
  // Suspend, Shelve — behind an ungated ConfirmDialog carrying a warning
  // clause, and Add tags (FormDialog). One state slot decides which is open,
  // since all three are opened from the same selection bar / row menu.
  const [confirm, setConfirm] = useState<
    | { kind: "delete"; targets: VmRow[]; deletable: VmRow[]; skipped: ConfirmSkipped[] }
    | {
        kind: "lifecycle";
        action: ActionKey;
        targets: VmRow[];
        skipped: ConfirmSkipped[];
        /** Selection-bar and bulk-More flows clear the selection on commit; a
         *  row-menu flow acts on one row and leaves the selection alone. */
        clear: boolean;
      }
    | { kind: "addtag"; targets: VmRow[] }
    | null
  >(null);
  // Queued tag chips for the Add-tag dialog (append-only; applied to each
  // selected instance by the fan-out). `TagField` owns the draft AND the rules,
  // so this controller holds the committed chips and nothing else — no draft
  // state, no validation, no cap pre-flight.
  const [tagChips, setTagChips] = useState<string[]>([]);

  // The selection SET itself lives in the generic (ResourceListClient), not in
  // this controller. `renderSelectionBar` is invoked by DataTable with a
  // `clear` callback (ultimately `() => setSel(new Set())` in the generic);
  // stashing the latest one here gives `runBulk` a stable way to clear the
  // generic's selection from call sites outside `selectionBar`'s own closure
  // (the Delete-dialog confirm button, the Add-tag submit). Any captured
  // instance works since they all close over the same stable `setSel`.
  const clearRef = useRef<() => void>(() => {});

  function runBulk(
    key: ActionKey,
    targets: VmRow[],
    doClear: boolean,
    opts?: BulkActionOpts,
  ) {
    // The live runner is async (one Nova POST per eligible row); the placeholder
    // runner (`simulateBulkAction`) is sync. `Promise.resolve` normalizes both,
    // so this signature stays void for every caller (bar button, row menu,
    // delete/add-tag dialog). `opts` threads dialog-collected values (e.g. the
    // Add-tag value).
    if (doClear) clearRef.current();

    // Live path — wrap the fan-out in ONE global tracked operation: processing
    // "Stopping N instances" → "N done · M skipped · K failed". The tracked op is
    // the SOLE transient feedback (the live table reflects each row's real
    // state); it REPLACES the per-call terminal toast so the two never
    // double-fire. The placeholder runner fires its own one-shot toast (no
    // operation store in that context).
    const isLive = onBulkAction !== simulateBulkAction;
    if (isLive) {
      // A single target reads as a single-resource toast ("Stopping web-01" →
      // "web-01 — stop complete"), NOT the batch "N done · M skipped · K failed".
      const single = targets.length === 1 ? targets[0] : null;
      // `run` catches its own throw (rather than letting trackBulkOperation's
      // built-in catch parse it) so a thrown `onBulkAction` keeps the EXACT
      // fallback text ("The bulk action could not be completed.") — the shared
      // parsed-fault default differs on non-Error / bodyless throws.
      void trackBulkOperation<{ items: ActionResult[] } | { thrown: string }>({
        title: single
          ? bulkServerSingleTitle("pending", key, single.name)
          : bulkServerPendingTitle(key, targets.length),
        resource: { type: "instance" },
        run: async () => {
          try {
            return { items: await Promise.resolve(onBulkAction(key, targets, opts)) };
          } catch (err) {
            return {
              thrown: err instanceof Error ? err.message : "The bulk action could not be completed.",
            };
          }
        },
        resolve: (result): BulkTerminal => {
          if ("thrown" in result) return { status: "error", message: result.thrown };
          const items = result.items;
          const res = summarize(ACTIONS[key].label, items);
          if (single) {
            const it = items[0];
            return it && it.outcome === "done"
              ? { status: "success", title: bulkServerSingleTitle("success", key, single.name) }
              : {
                  status: "error",
                  message: it?.detail || "The action was rejected.",
                  title: bulkServerSingleTitle("error", key, single.name),
                };
          }
          // Any successes → success toast with "X of N"; the done/skipped/failed
          // tally rides the description. Zero successes → error toast.
          const total = targets.length;
          const detail = bulkOpSummary(res);
          return res.nDone > 0
            ? {
                status: "success",
                title: bulkServerTitle("success", key, total, res.nDone),
                description: res.nDone < total ? detail : undefined,
              }
            : { status: "error", message: detail, title: bulkServerTitle("error", key, total) };
        },
      }).catch(() => {});
      return;
    }

    // Placeholder runner — no operation store, so fire a SINGLE one-shot summary
    // toast so the render isn't silent. Warning tone when any instance failed,
    // success otherwise.
    void (async () => {
      const items = await Promise.resolve(onBulkAction(key, targets, opts));
      const res = summarize(ACTIONS[key].label, items);
      const total = targets.length;
      const single = total === 1;
      const detail = bulkOpSummary(res);
      if (resultTone(res).toastKind === "warning")
        toast.warning(
          single
            ? bulkServerSingleTitle("error", key, targets[0].name)
            : bulkServerTitle(res.nDone > 0 ? "success" : "error", key, total, res.nDone),
          detail,
        );
      else
        toast.success(
          single
            ? bulkServerSingleTitle("success", key, targets[0].name)
            : bulkServerTitle("success", key, total),
        );
    })();
  }

  function openBulkDelete(targets: VmRow[]) {
    const elig = targets.filter((r) => deleteEligible(r));
    // One short clause per held-back instance: the ownership lock when
    // that is what blocks it, otherwise the same state clause the fan-out
    // reports ("locked", "operation in progress", the status label).
    const skipped: ConfirmSkipped[] = targets
      .filter((r) => !deleteEligible(r))
      .map((r) => {
        const gate = serverDeleteGate(r, session);
        return {
          name: r.name,
          reason: gate.editable
            ? skipReason("delete", r)
            : LOCK_REASON_SHORT[gate.lockReason ?? "not-owned"],
        };
      });
    setConfirm({ kind: "delete", targets, deletable: elig, skipped });
  }

  /**
   * The single entry point for every non-delete lifecycle action, from any of
   * the three triggers. An action in `CONFIRMED_ACTION` opens its confirm
   * first; every other one still runs the moment it is picked.
   */
  function fire(key: ActionKey, targets: VmRow[], doClear: boolean) {
    if (!CONFIRMED_ACTION[key]) {
      runBulk(key, targets, doClear);
      return;
    }
    // Same disclosure the bulk Delete makes: the confirm names every instance
    // the user picked, and says which of them this action will pass over, with
    // the reason. A row menu disables an ineligible action outright, so there
    // it is always empty.
    const skipped: ConfirmSkipped[] = targets
      .filter((r) => !eligible(key, r))
      .map((r) => ({ name: r.name, reason: skipReason(key, r) }));
    setConfirm({ kind: "lifecycle", action: key, targets, skipped, clear: doClear });
  }

  function openTagDialog(targets: VmRow[]) {
    setConfirm({ kind: "addtag", targets });
    setTagChips([]);
  }

  function closeConfirm() {
    setConfirm(null);
    setTagChips([]);
  }

  /* ----------------------------- selection bar ---------------------------- */

  function barBtn(key: ActionKey, targets: VmRow[]) {
    const a = ACTIONS[key];
    const m = targets.length;
    const elig = targets.filter((r) =>
      key === "delete" ? deleteEligible(r) : eligible(key, r),
    ).length;
    const disabled = elig === 0;
    const reason =
      elig === 0
        ? `None of your selected instances can be ${a.label.toLowerCase()}ed right now`
        : elig < m
          ? `Applies to ${elig} of your ${m} selected — the other ${m - elig} are skipped`
          : `${a.label} all ${m}`;
    return (
      <ReasonTooltip key={key} reason={reason}>
        <Button
          variant={a.danger ? "danger" : "outline"}
          size="sm"
          disabled={disabled}
          iconLeft={<Glyph name={a.icon} size={15} />}
          onClick={
            disabled
              ? undefined
              : () =>
                  key === "delete"
                    ? openBulkDelete(targets)
                    : fire(key, targets, true)
          }
        >
          {a.label} <EligibilityCount eligible={elig} selected={m} />
        </Button>
      </ReasonTooltip>
    );
  }

  function moreItem(key: ActionKey, targets: VmRow[]): DropdownItemSpec {
    const a = ACTIONS[key];
    // "Add tag" opens the Add-tag dialog to collect the tag value, then fans the
    // value out over the selection (eligible even for locked/transitioning rows).
    // Always enabled.
    if (key === "addtag") {
      return {
        label: a.label,
        icon: <Glyph name={a.icon} size={16} />,
        onClick: () => openTagDialog(targets),
      };
    }
    const m = targets.length;
    const elig = targets.filter((r) => eligible(key, r)).length;
    const dis = elig === 0;
    const hint =
      elig === 0 ? "none eligible" : elig < m ? `${elig}/${m}` : undefined;
    return {
      label: a.label,
      icon: <Glyph name={a.icon} size={16} />,
      disabled: dis,
      hint,
      onClick: dis ? undefined : () => fire(key, targets, true),
    };
  }

  function selectionBar(
    selected: Set<string | number>,
    clear: () => void,
  ): React.ReactNode {
    clearRef.current = clear;
    const targets = Array.from(selected)
      .map((id) => byId[id as string])
      .filter(Boolean);
    const m = targets.length;
    const moreItems: DropdownItemSpec[] = (
      ["hardreboot", "shelve", "unshelve", "lock", "unlock", "addtag"] as ActionKey[]
    ).map((k) => moreItem(k, targets));
    // Delete's own skip disclosure lives ONLY in the confirm dialog's titled box,
    // so it is excluded here: the caption would otherwise duplicate the same
    // information the dialog is about to show. The interrupting actions (Stop,
    // Soft reboot, Hard reboot, Shelve) name their skips in a confirm too, but
    // they stay in this list: the caption explains the `1/3` BADGE on the bar
    // button, which renders for them, and the badge is read before any dialog
    // opens.
    const visKeys: ActionKey[] = [
      "start",
      "stop",
      "softreboot",
      "hardreboot",
      "shelve",
      "unshelve",
      "lock",
      "unlock",
      "addtag",
    ];
    const anyPartial = visKeys.some((k) => {
      const e = targets.filter((r) => eligible(k, r)).length;
      return e > 0 && e < m;
    });
    return (
      <div>
        <div
          className={`${styles.selBar}${anyPartial ? " " + styles.selBarWithCaption : ""}`}
        >
          <span className={styles.selCount}>{m} selected</span>
          <span className={styles.divider} />
          {barBtn("start", targets)}
          {barBtn("stop", targets)}
          {barBtn("softreboot", targets)}
          <Dropdown
            align="left"
            width={220}
            items={moreItems}
            trigger={
              <Button
                variant="ghost"
                size="sm"
                iconRight={<ChevronDownIcon size={14} strokeWidth={2} />}
                title="More bulk actions"
              >
                More
              </Button>
            }
          />
          <span className={styles.divider} />
          {barBtn("delete", targets)}
          <span className={styles.selSpacer} />
          <Button variant="ghost" size="sm" onClick={() => clear()}>
            Clear
          </Button>
        </div>
        {anyPartial ? (
          <div className={styles.selCaption}>
            <span className={styles.selCaptionIcon}>
              <PathGlyph d={PATH.info} size={13} />
            </span>
            <span>
              A badge like{" "}
              <span className={styles.selCaptionMono}>1/{m}</span> means the
              action applies to that many of your {m} selected — instances in
              the wrong state (or locked) are skipped, not failed.
            </span>
          </div>
        ) : null}
      </div>
    );
  }

  /* ------------------------------ row actions ----------------------------- */

  function menuItem(key: ActionKey, r: VmRow, label?: string): DropdownItemSpec {
    const a = ACTIONS[key];
    const ok = eligible(key, r);
    return {
      label: label ?? a.label,
      icon: <Glyph name={a.icon} size={16} />,
      disabled: !ok,
      danger: a.danger,
      onClick: ok ? () => fire(key, [r], false) : undefined,
    };
  }

  function rowActions(r: VmRow): React.ReactNode {
    const items: DropdownItemSpec[] = [
      r.status === "off" ? menuItem("start", r) : menuItem("stop", r),
      menuItem("softreboot", r),
      menuItem("hardreboot", r),
      r.status === "paused"
        ? menuItem("unpause", r, "Unpause")
        : menuItem("pause", r),
      r.status === "suspended"
        ? menuItem("resume", r, "Resume")
        : menuItem("suspend", r),
      r.status === "shelved"
        ? menuItem("unshelve", r)
        : menuItem("shelve", r),
      r.locked ? menuItem("unlock", r) : menuItem("lock", r),
      { divider: true },
      {
        label: ACTIONS.addtag.label,
        icon: <Glyph name={ACTIONS.addtag.icon} size={16} />,
        onClick: () => openTagDialog([r]),
      },
    ];
    if (r.status === "attention") {
      items.push(
        { divider: true },
        menuItem("confirmresize", r),
        menuItem("revertresize", r),
      );
    }
    const ownershipGate = serverDeleteGate(r, session);
    const canDelete = eligible("delete", r) && ownershipGate.editable;
    items.push(
      { divider: true },
      {
        label: "Delete",
        icon: <Glyph name={ACTIONS.delete.icon} size={16} />,
        danger: true,
        disabled: !canDelete,
        hint:
          !canDelete && !ownershipGate.editable
            ? LOCK_REASON_SHORT[ownershipGate.lockReason ?? "not-owned"]
            : undefined,
        onClick: canDelete ? () => openBulkDelete([r]) : undefined,
      },
    );
    return <Dropdown align="right" width={224} items={items} />;
  }

  /* -------------------------------- dialogs -------------------------------- */

  // Add-tag chips. The rules are `TagField`'s: it commits on Enter, blur
  // and a comma, refuses a duplicate / slash / over-long draft in place, and
  // enforces the cap itself. Nothing about a draft is this controller's.
  const tagCount = confirm?.kind === "addtag" ? confirm.targets.length : 0;
  // The cap is enforced INSIDE the field via `reserved`, so the 51st chip is
  // refused as it is typed rather than by a submit-time error the operator only
  // meets after filling the dialog. Single-target ONLY: with more than one
  // instance selected the counts differ per instance and only the fan-out can
  // know them (use-bulk-server-actions.ts:195-220), so reserved is 0 and the
  // per-instance cap is reported there, unchanged.
  const soleExisting =
    tagCount === 1 && confirm?.kind === "addtag" ? (confirm.targets[0].tags ?? []) : [];

  function submitTags() {
    if (confirm?.kind !== "addtag" || tagChips.length === 0) return;
    const t = confirm.targets;
    const tags = tagChips;
    closeConfirm();
    runBulk("addtag", t, true, { tags });
  }

  function renderDialogs(): React.ReactNode {
    const del = confirm?.kind === "delete" ? confirm : null;
    // The dialog gets the WHOLE selection, so every instance the user
    // picked is named; the held-back ones are named again in the skipped box and
    // ConfirmDialog counts the runnable remainder on the confirm button.
    const nothing = !!del && del.deletable.length === 0;
    const shown = del?.targets ?? [];
    const addtag = confirm?.kind === "addtag" ? confirm : null;
    const life = confirm?.kind === "lifecycle" ? confirm : null;
    return (
      <>
        {/* The interrupting lifecycle actions. ACTION tone: the alert glyph in
            the warning colour and a primary commit — not `destructive`, whose
            commit carries the canonical trash glyph (a trash can has no
            business on "Stop"), and not `neutral`, whose lede draws the info
            circle. These are cautions. No gate: every one of them is
            reversible. */}
        <ConfirmDialog
          open={life != null}
          onOpenChange={(open) => {
            if (!open) closeConfirm();
          }}
          onConfirm={() => {
            if (!life) return;
            // The runner keeps receiving the FULL selection, exactly as Delete
            // does: it runs its own eligibility pass and reports the tally.
            const { action, targets, clear } = life;
            closeConfirm();
            runBulk(action, targets, clear);
          }}
          tone="action"
          confirmIcon={<Glyph name={ACTIONS[life?.action ?? "stop"].icon} size={14} strokeWidth={1.8} />}
          verb={BULK_VERB[life?.action ?? "stop"]}
          resourceType="servers"
          targets={(life?.targets ?? []).map((r) => ({ id: r.id, name: r.name }))}
          skipped={life?.skipped}
          consequence={
            life ? SERVER_ACTION_CONSEQUENCE[CONFIRMED_ACTION[life.action]!] : undefined
          }
          consequenceTone="warning"
        />

        <ConfirmDialog
          open={del != null}
          onOpenChange={(open) => {
            if (!open) closeConfirm();
          }}
          onConfirm={() => {
            if (!del) return;
            // The runner keeps receiving the FULL selection: it does its own
            // eligibility pass and reports the per-item tally ("2 of 3").
            const t = del.targets;
            closeConfirm();
            runBulk("delete", t, true);
          }}
          verb={VERBS.delete}
          resourceType="servers"
          targets={shown.map((r) => ({ id: r.id, name: r.name }))}
          skipped={del?.skipped}
          gate
          consequence="The boot disk is deleted with each instance. This action cannot be undone."
          confirmDisabled={nothing}
        />

        <FormDialog
          open={addtag != null}
          onOpenChange={(open) => {
            if (!open) closeConfirm();
          }}
          onSubmit={submitTags}
          verb={VERBS.add}
          resourceType="tags"
          size="narrow"
          groups={[
            {
              fields: [
                {
                  // `TagField` takes the field's id, so the dialog's own
                  // <label htmlFor> reaches the chip editor's input.
                  id: "cf-bulk-tags",
                  label: "Tags",
                  control: (
                    <TagField
                      id="cf-bulk-tags"
                      tags={tagChips}
                      rules="tag"
                      // The count of existing tags a queued chip does NOT
                      // already duplicate. Re-adding a tag the instance already
                      // carries is an append no-op and contributes nothing to
                      // its total, so it must not consume a slot.
                      reserved={soleExisting.filter((t) => !tagChips.includes(t)).length}
                      capNote={
                        tagCount === 1 && addtag
                          ? `${addtag.targets[0].name} already has ${soleExisting.length}.`
                          : undefined
                      }
                      placeholder="e.g. team-payments"
                      onAdd={(t) => setTagChips(tagChips.concat(t))}
                      onRemove={(t) => setTagChips(tagChips.filter((x) => x !== t))}
                    />
                  ),
                },
              ],
            },
          ]}
          note={
            tagCount === 1 && addtag
              ? `Added to ${addtag.targets[0].name}. Existing tags are left unchanged.`
              : `Added to each of the ${tagCount} selected instances. Existing tags are left unchanged.`
          }
          submit={{ disabled: tagChips.length === 0 }}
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
