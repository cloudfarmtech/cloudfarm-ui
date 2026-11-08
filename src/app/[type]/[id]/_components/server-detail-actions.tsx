"use client";

/**
 * server-detail-actions.tsx — action chrome for the Server detail screen.
 *
 * Holds the primary action bar (ActButton, MoreMenu, ActionBar) and the
 * resize/rescue action-required banner (ActionRequiredBar). Re-exported from
 * ServerDetailClient.tsx so the main screen imports them from one place.
 *
 * Action-bar convention: at most TWO visible buttons, one `primary` (Console)
 * and one `outline` — then a single "More" dropdown holding everything else,
 * with Delete always last behind a divider, styled destructive. Visible =
 * Console + Reboot (Console primary); when Off, Start replaces the slot (Start
 * outline, Console primary). Every other lifecycle/attach/metadata action —
 * including the demoted power toggle, Snapshot and Resize — lives in More.
 */

import * as React from "react";

import type { ConfirmConfig, DialogConfig } from "./server-detail-dialog-types";
import { Button, buttonVariants } from "@/components/ui/button";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { Glyph, type GlyphName } from "@/components/icons";
import { type ActionsMode, type ServerDetailView } from "./server-detail-view";
import { actionGate, vncConsoleGate, type ActionGate } from "../_lib/action-gating";
import { buildDeleteConsequence } from "../_lib/delete-consequence";
import { dialogFor } from "./server-detail-dialogs";
import { serverDeleteGate } from "../../_components/_lib/server-edit-gate";
import {
  SERVER_ACTION_CONSEQUENCE,
  type ConfirmedServerAction,
} from "../../_components/_lib/server-action-consequences";
import { LOCK_REASON_SHORT } from "@/lib/notifications/copy";
import type { EditGateSession } from "@/lib/resource-edit-gate";
import styles from "../resource-detail.module.css";

/* --------------------------------- action bar ----------------------------- */

function ActButton({
  label,
  icon,
  valid,
  reason,
  blocked,
  variant = "outline",
  onClick,
}: {
  label: string;
  icon: GlyphName;
  valid: boolean;
  reason?: string;
  blocked: boolean;
  /** Visible-slot styling: `primary` for the first button, `outline` for the
   *  second, `danger` for a lone destructive control. */
  variant?: "primary" | "outline" | "danger";
  onClick?: () => void;
}) {
  const disabled = blocked || !valid;
  const title = blocked
    ? undefined
    : valid
      ? undefined
      : reason ?? "This action isn’t available in the current state";
  // Accessible disable: stay focusable so keyboard + SR users can reach the
  // control and hear WHY it is unavailable (a native `disabled` button drops out
  // of the tab order and its `title` never reaches anyone). Mirror the More-menu
  // pattern — `aria-disabled` + a visually-hidden reason wired via
  // `aria-describedby`, activation no-oped. The disabled utility classes
  // reproduce the native disabled look (50% opacity, not-allowed cursor, no hover
  // change) pixel-for-pixel since `:disabled` no longer fires.
  const descId = React.useId();
  return (
    <>
      <ReasonTooltip reason={title}>
        <Button
          variant={variant}
          size="sm"
          aria-disabled={disabled || undefined}
          aria-describedby={disabled && title ? descId : undefined}
          onClick={(event) => {
            if (disabled) {
              event.preventDefault();
              return;
            }
            onClick?.();
          }}
          className={
            disabled
              ? cn(
                  "cursor-not-allowed opacity-50",
                  variant === "danger"
                    ? "hover:bg-[var(--color-danger)]"
                    : variant === "primary"
                      ? "hover:bg-primary"
                      : "hover:bg-transparent",
                )
              : undefined
          }
          iconLeft={<Glyph name={icon} size={16} strokeWidth={1.7} />}
          iconRight={
            disabled && blocked ? (
              <Glyph name="clock" size={13} strokeWidth={1.7} />
            ) : undefined
          }
        >
          {label}
        </Button>
      </ReasonTooltip>
      {disabled && title && (
        <span id={descId} className="sr-only">
          {title}
        </span>
      )}
    </>
  );
}

type AdvItem =
  | { divider: true }
  | {
      divider?: false;
      label: string;
      icon: GlyphName;
      valid: boolean;
      /** Why the item is disabled (honest tooltip on greyed items). */
      reason?: string;
      /** Destructive item (Delete) — always last, styled with danger text. */
      danger?: boolean;
      onClick?: () => void;
    };

function MoreMenu({
  items,
  blocked,
}: {
  items: AdvItem[];
  blocked: boolean;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        data-action-more
        className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
      >
        {/* 16, like every other glyph on this bar. At 18 the trigger's content
            box outgrew `size="sm"`'s 28px min-height and the More button stood
            2px taller than Console and Soft reboot beside it — one row of
            actions has one height. */}
        <Glyph name="more" size={16} strokeWidth={1.9} />
        More
        <Glyph name="chevronDown" size={14} strokeWidth={1.8} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {items.map((item, i) =>
          item.divider ? (
            <DropdownMenuSeparator key={`d${i}`} />
          ) : (
            <DropdownMenuItem
              key={item.label}
              disabled={blocked || !item.valid}
              danger={item.danger}
              icon={<Glyph name={item.icon} size={16} strokeWidth={1.7} />}
              onSelect={item.onClick}
            >
              <ReasonTooltip reason={!item.valid && !blocked ? item.reason : undefined}>
                <span className="flex w-full items-center gap-[var(--space-2)]">
                  <span className="flex-1">{item.label}</span>
                  {blocked && (
                    <Glyph name="clock" size={13} strokeWidth={1.7} />
                  )}
                </span>
              </ReasonTooltip>
            </DropdownMenuItem>
          ),
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ActionBar({
  ref,
  view,
  actionsMode,
  session,
  onAction,
  onConfirm,
  onDialog,
  onEditTags,
  onConsole,
}: {
  /** Root ref — used as the focus-restore fallback anchor on dialog close. */
  ref?: React.Ref<HTMLDivElement>;
  view: ServerDetailView;
  actionsMode: ActionsMode;
  /** Ownership/policy session facts for `resourceEditGate` — gates Delete
   *  ownership independently of the transient-state matrix below. */
  session: EditGateSession;
  /** Fires a live lifecycle action AND surfaces the result toast. */
  onAction: (name: string, label: string) => void;
  onConfirm: (cfg: ConfirmConfig) => void;
  /** Opens an advanced-action parameter dialog. */
  onDialog: (cfg: DialogConfig) => void;
  /** Opens the canonical EditTagsDialog (the same instance every top-level
   *  resource's "Edit tags" trigger opens — not a ParamDialog kind). */
  onEditTags: () => void;
  /** Opens the graphical (noVNC) console directly — the
   *  same mint flow the Console Output section's own "Open graphical (noVNC)"
   *  button uses, with no confirm step (opening a console destroys nothing). */
  onConsole: () => void;
}) {
  const status = view.status;
  const blocked = actionsMode === "blocked";
  const locked = view.locked;

  // Single source of truth for enabled/disabled + reason per action — pure
  // matrix over { status, locked }. A locked instance freezes every mutating
  // action except Unlock / Manage security groups / Edit tags; a transitioning
  // instance freezes the attach items + Delete. `locked` also selects which lock
  // toggle label to surface.
  const gate = actionGate({ status, locked });
  const toItem = (g: ActionGate) => ({ valid: g.enabled, reason: g.reason });
  const dlg = (kind: string) => () => {
    const cfg = dialogFor(kind, view.name);
    if (cfg) onDialog(cfg);
  };
  // The six interrupting lifecycle actions (Stop, Soft reboot, Hard reboot,
  // Pause, Suspend, Shelve) ask first, wherever they are offered — the same
  // confirm and the same clause the servers list shows for them. The confirm
  // kind IS the action name, so `ServerConfirm`'s commit hands it straight to
  // the lifecycle loop.
  const ask = (action: ConfirmedServerAction) => () =>
    onConfirm({
      kind: action,
      targets: [{ id: view.id, name: view.name }],
      consequence: SERVER_ACTION_CONSEQUENCE[action],
      consequenceTone: "warning",
    });

  const isOff = status === "off";
  // The primary Console button mints the SAME graphical (noVNC) session the
  // Console Output section's own "Open graphical (noVNC)" button does, so it is
  // gated by the SAME rule, `vncConsoleGate` (Running or Rescue), not the base
  // `console` gate (Running only). Rescue is exactly the state an operator most
  // needs a console to diagnose a failed boot — the base gate would disable the
  // header's primary button, with a "Running" reason, right beside an enabled
  // Unrescue banner, while the working entry point sits one accordion-expand
  // below.
  const consoleGate = toItem(
    vncConsoleGate({ status, locked, actionRequiredKind: view.actionRequiredKind }),
  );
  const rebootGate = toItem(gate.rebootSoft);
  const startGate = toItem(gate.start);
  const stopGate = toItem(gate.stop);
  const snapshotGate = toItem(gate.snapshot);
  const resizeGate = toItem(gate.resize);
  const deleteGate = toItem(gate.delete);
  // Ownership gate ANDs onto the transient-state gate above — never replaces
  // it. `AdvItem` here uses `{ valid, reason }` (not the list controller's
  // `{ disabled, hint }` shape), so the override matches this file's own
  // convention.
  const ownershipGate = serverDeleteGate({ ownerProjectId: view.ownerProjectId }, session);
  const deleteGateFinal = ownershipGate.editable
    ? deleteGate
    : {
        valid: false,
        reason: LOCK_REASON_SHORT[ownershipGate.lockReason ?? "not-owned"],
      };

  // Delete's confirm reads THIS instance's own volumes/floating-IP rather
  // than asserting a fixed consequence — the Volumes section below already
  // carries the boot volume's disposition and whether a data volume is
  // attached. `deleteOnTermination` — NOT the display field `onDelete`, which
  // defaults an absent Nova flag to "Keep" — is read here: it stays `undefined`
  // both when the Volumes read hasn't resolved a boot row yet AND when Nova
  // never reported the flag (< microversion 2.79), so the confirm falls back to
  // neutral wording in both cases instead of asserting a disposition Nova
  // didn't send.
  const bootVolume = view.volumes.find((v) => v.role === "boot");
  const bootVolumeDeleted = bootVolume?.deleteOnTermination;
  const hasDataVolumes = view.volumes.some((v) => v.role !== "boot");
  // `floatingIp` is null for a loading or failed Neutron read as well as for an
  // instance with no address, so the read state travels with it — otherwise a
  // failed read silently drops the one warning this confirm exists to give.
  const deleteConsequence = buildDeleteConsequence({
    bootVolumeDeleted,
    hasDataVolumes,
    floatingIp: view.overview.floatingIp?.ip ?? null,
    floatingIpKnown: view.overview.floatingIpReadState === "ready",
  });

  // Visible cluster (Console + Soft reboot; Start replaces the slot when Off —
  // [Start, Console]). CONSOLE is the primary in both arrangements, and only it:
  // it is the one action on this bar that takes you INTO the machine rather
  // than acting ON it, so it is what an operator opening this page most often
  // came for. Its slot moves when the instance is Off, but its emphasis does
  // not — Start does not inherit the primary treatment by taking first
  // position, or the bar's weight would shift under a state change.
  const consoleAction = {
    label: "Console",
    icon: "console" as GlyphName,
    ...consoleGate,
    variant: "primary" as const,
    onClick: onConsole,
  };
  const primaryAction = isOff
    ? {
        label: "Start",
        icon: "play" as GlyphName,
        ...startGate,
        variant: "outline" as const,
        onClick: () => onAction("start", "Start"),
      }
    : consoleAction;
  const secondAction = isOff
    ? consoleAction
    : {
        // "Soft reboot" — this action sends Nova's default SOFT reboot, and the
        // same surface offers "Hard reboot…" below, so the bare verb would not
        // say which one runs (the servers list carries the identical pair).
        label: "Soft reboot",
        icon: "reboot" as GlyphName,
        ...rebootGate,
        variant: "outline" as const,
        onClick: ask("reboot"),
      };

  // Demote the less-frequent primary actions (power, snapshot, resize) into
  // More, ahead of the rest (`powerMoreItem` + snapshot + resize).
  const powerMoreItem: AdvItem[] =
    status === "running" || status === "error"
      ? [
          {
            label: "Stop",
            icon: "stop",
            ...stopGate,
            onClick: ask("stop"),
          },
        ]
      : isOff
        ? []
        : [
            {
              label: "Start",
              icon: "play",
              ...startGate,
              onClick: () => onAction("start", "Start"),
            },
          ];

  const advItems: AdvItem[] = [
    ...powerMoreItem,
    {
      label: "Create snapshot",
      icon: "camera",
      ...snapshotGate,
      onClick: dlg("snapshot"),
    },
    {
      label: "Resize",
      icon: "resize",
      ...resizeGate,
      onClick: dlg("resize"),
    },
    { divider: true },
    {
      // Icons mirror the servers-list `vm-actions.tsx` entries: pause → P.pause,
      // unpause → P.play (returning to running gets the play glyph, not clock).
      label: status === "paused" ? "Unpause" : "Pause",
      icon: status === "paused" ? "play" : "pause",
      ...toItem(status === "paused" ? gate.unpause : gate.pause),
      // Only the interrupting half asks — Unpause brings the instance back.
      onClick: () =>
        status === "paused" ? onAction("unpause", "Resume") : ask("pause")(),
    },
    {
      // Suspend glyph = Moon system-wide, matching vm-actions.tsx's suspend →
      // P.moon. Resume mirrors the list's resume → P.play, same as Unpause above.
      label: status === "suspended" ? "Resume" : "Suspend",
      icon: status === "suspended" ? "play" : "moon",
      ...toItem(status === "suspended" ? gate.resume : gate.suspend),
      onClick: () =>
        status === "suspended" ? onAction("resume", "Resume") : ask("suspend")(),
    },
    {
      // Unshelve draws the SAME mark as Shelve — not Camera, which is the Volume-Snapshot entity
      // glyph and would otherwise render identically to "Create snapshot" in this menu.
      label: status === "shelved" ? "Unshelve" : "Shelve",
      icon: "shelve",
      ...toItem(status === "shelved" ? gate.unshelve : gate.shelve),
      onClick: () =>
        status === "shelved" ? onAction("unshelve", "Unshelve") : ask("shelve")(),
    },
    {
      // Lock toggle: both halves stay enabled even when locked / transitioning;
      // `locked` only selects which label to surface.
      label: locked ? "Unlock" : "Lock",
      // The mark flips with the label: `lock-open` is the Unlock glyph, the
      // counterpart of `lock`.
      icon: locked ? "lockOpen" : "lock",
      ...toItem(locked ? gate.unlock : gate.lock),
      onClick: () =>
        locked ? onAction("unlock", "Unlock") : onAction("lock", "Lock"),
    },
    {
      // Rescue is state-gated; the RESCUE action-required bar carries the
      // Unrescue exit.
      label: "Rescue",
      icon: "shield",
      ...toItem(gate.rescue),
      onClick: dlg("rescue"),
    },
    { divider: true },
    {
      label: "Rebuild…",
      icon: "rebuild",
      ...toItem(gate.rebuild),
      onClick: () =>
        onConfirm({
          kind: "rebuild",
          targets: [{ id: view.id, name: view.name }],
        }),
    },
    {
      label: "Hard reboot…",
      icon: "reboot",
      ...toItem(gate.rebootHard),
      onClick: ask("hardReboot"),
    },
    { divider: true },
    {
      label: "Attach interface",
      icon: "plug",
      ...toItem(gate.attachInterface),
      onClick: dlg("attach-interface"),
    },
    {
      label: "Attach volume",
      icon: "vol",
      ...toItem(gate.attachVolume),
      onClick: dlg("attach-detach-volume"),
    },
    {
      label: "Assign floating IP",
      icon: "net",
      ...toItem(gate.attachFloatingIp),
      onClick: dlg("attach-detach-floating-ip"),
    },
    {
      label: "Manage security groups",
      icon: "shield",
      ...toItem(gate.manageSecurityGroups),
      onClick: dlg("manage-security-groups"),
    },
    { divider: true },
    {
      label: "Edit tags",
      icon: "tag",
      ...toItem(gate.modifyTags),
      onClick: onEditTags,
    },
    { divider: true },
    {
      // Delete — ALWAYS last, behind a divider, destructive. An
      // ownership-locked Delete is shown plain-disabled — no lock glyph (see
      // NetworksDetailClient.tsx for the sibling pattern).
      label: "Delete",
      icon: "trash",
      danger: true,
      ...deleteGateFinal,
      onClick: () =>
        onConfirm({
          kind: "delete",
          targets: [{ id: view.id, name: view.name }],
          consequence: deleteConsequence,
        }),
    },
  ];

  return (
    <div className={styles.actionBar} ref={ref}>
      <div className={styles.actionRow}>
        <div className={styles.primaryCluster}>
          <ActButton
            label={primaryAction.label}
            icon={primaryAction.icon}
            valid={primaryAction.valid}
            reason={primaryAction.reason}
            blocked={blocked}
            variant={primaryAction.variant}
            onClick={primaryAction.onClick}
          />
          <ActButton
            label={secondAction.label}
            icon={secondAction.icon}
            valid={secondAction.valid}
            reason={secondAction.reason}
            blocked={blocked}
            variant={secondAction.variant}
            onClick={secondAction.onClick}
          />
        </div>
        <MoreMenu items={advItems} blocked={blocked} />
      </div>
    </div>
  );
}

/* --------------------- action-required (resize / rescue) bar -------------- */

// The `action-required` bucket collapses two distinct Nova states; the view
// threads `actionRequiredKind` to disambiguate. Each renders its own escape
// affordance — VERIFY_RESIZE → Confirm/Revert resize; RESCUE → Unrescue.
function ActionRequiredBar({
  kind,
  onResolve,
}: {
  kind: "resize" | "rescue";
  onResolve: (verb: string) => void;
}) {
  if (kind === "rescue") {
    return (
      <div className={styles.actionRequiredBar}>
        <span className={styles.arIcon}>
          <Glyph name="alertState" size={20} strokeWidth={1.8} />
        </span>
        <div className={styles.arBody}>
          <div className={styles.arTitle}>Instance in rescue mode</div>
          <div className={styles.arText}>
            The instance is running a rescue image so you can repair the root
            disk. Exit rescue to return the instance to Active on its normal
            boot disk.
          </div>
        </div>
        <div className={styles.arButtons}>
          <Button
            variant="primary"
            size="sm"
            onClick={() => onResolve("Unrescue")}
          >
            Unrescue
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className={styles.actionRequiredBar}>
      <span className={styles.arIcon}>
        <Glyph name="alertState" size={20} strokeWidth={1.8} />
      </span>
      <div className={styles.arBody}>
        <div className={styles.arTitle}>Resize awaiting your decision</div>
        <div className={styles.arText}>
          The instance is running with the new flavor. Confirm the resize to
          keep it, or revert to the previous flavor.
        </div>
      </div>
      <div className={styles.arButtons}>
        <Button
          variant="outline"
          size="sm"
          onClick={() => onResolve("Revert resize")}
        >
          Revert resize
        </Button>
        <Button
          variant="primary"
          size="sm"
          onClick={() => onResolve("Confirm resize")}
        >
          Confirm resize
        </Button>
      </div>
    </div>
  );
}

export { ActButton, MoreMenu, ActionBar, ActionRequiredBar };
export type { AdvItem };
