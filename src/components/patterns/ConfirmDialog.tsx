"use client";

// ConfirmDialog — the ONE confirmation dialog for every "are you sure" in the
// console: single or bulk, destructive, neutral or remedial, with or without a
// pre-flight. Composes DialogShell, so it shares the header/footer bands with
// FormDialog and ViewDialog.
//
// Everything user-visible is GENERATED from `verb` + `resourceType` +
// `targets`: a screen cannot hand-write a title, a confirm label or the
// type-to-confirm string. There is no `className`, no `children` and no footer
// slot — every variation a screen may make is a named prop below.
//
// Behaviour carried here:
//   - skipped items are a titled box that NAMES them, capped at SKIP_CAP with
//     "+N more"; each row carries its own reason.
//   - in flight: spinner in the confirm button's icon slot, label unchanged,
//     every control disabled, the dialog cannot be dismissed.
//   - the secondary footer action is outline + ink, never danger-tinted.
//   - the gate expects the target's NAME for one target, DELETE for many —
//     derived here, never passed in.
//
// "Confirm intent + close": the Sonner tracked-toast owns the lifecycle. Only a
// dialog that cannot close on submit sets `pending`.
import * as React from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Glyph } from "@/components/icons";
import { cn } from "@/lib/utils";
import {
  FACTS_CAP,
  SKIP_CAP,
  confirmGate,
  confirmTitle,
  confirmVerbLabel,
  isDeletionVerb,
  lowerKeepingAcronyms,
  pluralize,
  typeLabel,
  type Verb,
} from "@/lib/notifications";

import { DialogShell, DialogSpinner, type DialogRoleSize } from "./DialogShell";
import { DialogSection, type DialogSectionProps } from "./DialogSection";
import type { HintTone } from "./hint-tone";
import { useBlockedReason } from "./blocked-reason";
import styles from "./ConfirmDialog.module.css";

export interface ConfirmTarget {
  id: string;
  /** Shown in the lede, in the target list and — for one target — in the gate. */
  name: string;
}

export interface ConfirmSkipped {
  name: string;
  /** Why this one will be skipped: one short clause, no API tokens, no status enums. */
  reason: string;
}

/** One short pair in the cascade-facts band. */
export interface ConfirmFact {
  label: string;
  value: string;
  /** Render `value` in the monospace face — an address, an id. */
  mono?: boolean;
  /** Trailing unit, e.g. "GiB" — its own muted span, never folded into `value`. */
  unit?: string;
}

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Fires the action (which fires the tracked toast); the dialog then closes. */
  onConfirm: () => void;
  /** destructive → alert glyph + danger confirm · neutral → info glyph + primary
   *  confirm · action → a remedy primary carrying a leading glyph. */
  tone?: "destructive" | "neutral" | "action";
  /** From VERBS — the same verb the trigger, the title and the toast use. */
  verb: Verb;
  /** Resource slug/alias → typeLabel / confirmTitle. */
  resourceType: string;
  /** 1 → single body · >1 → bulk (count + name list + counted confirm label). */
  targets: ConfirmTarget[];
  /** One consequence clause under the body — a muted hint line, no rule, no fill. */
  consequence?: string;
  /** `consequence`'s severity. Text-only at every tone. @default "info" */
  consequenceTone?: HintTone;
  /**
   * A short cascade summary for a SINGLE-target action: capped at
   * `FACTS_CAP` `{label, value}` pairs (plus optional `mono`/`unit`), one
   * wrapping line in the muted box treatment, under `consequence` and above
   * the gate. Never a body slot for arbitrary content — a longer inventory is
   * still `preflight`. Ignored on a bulk confirm (`targets.length > 1`) or a
   * blocker — per-target detail can't summarize across a batch, and
   * `skipped` is the shape that speaks for a selection there.
   */
  facts?: ConfirmFact[];
  /** What this bulk action will skip, and why. Named, capped, "+N more". */
  skipped?: ConfirmSkipped[];
  /** Require the gate. The expected string is derived from `targets`. */
  gate?: boolean;
  /** At most ONE extra decision carried inside the confirm. A second means a FormDialog. */
  option?: {
    label: React.ReactNode;
    checked: boolean;
    onChange: (checked: boolean) => void;
  };
  /** Blocker variant — one DialogSection per class of blocking dependent.
   *  Its presence is what makes the dialog a blocker, and widens it to `standard`. */
  preflight?: DialogSectionProps[];
  /** Blocker lede clause: "<name> can't be deleted yet — <reason>". */
  reason?: string;
  /** Teardown-order hint, shown only when the order matters. */
  teardownHint?: string;
  /** `teardownHint`'s severity. Text-only at every tone. @default "info" */
  teardownHintTone?: HintTone;
  /** Left-aligned outline action: a remedy or a navigation. Never danger-tinted. */
  secondary?: { label: string; onClick: () => void; icon?: React.ReactNode };
  /** Leading glyph on the confirm button, at any tone; it wins over the
   *  automatic one. Left unset, a DELETION verb's confirm carries the one
   *  canonical trash glyph and every other confirm carries none — the glyph
   *  follows the verb, not the tone (see `isDeletionVerb`). */
  confirmIcon?: React.ReactNode;
  /** Hold the confirm closed (e.g. a pre-flight that has not cleared). */
  confirmDisabled?: boolean;
  /** Why the confirm is closed; surfaces on hover. */
  confirmDisabledReason?: string;
  /** Request in flight: spinner in the confirm icon slot, dialog locked. */
  pending?: boolean;
  /**
   * The CALLER closes this dialog, not the confirm click — FormDialog's
   * `keepOpenOnSubmit`, for a confirm.
   *
   * `pending` cannot express this on its own: `handleConfirm` reads it from the
   * render the click happened in, and a mutation's in-flight flag only turns
   * true on the render AFTER. So a confirm whose write can be REJECTED — the
   * attached-group 400 on deleting a configuration group — would close before
   * the response arrived and take a typed-out confirmation gate with it. With
   * this set, the caller closes on success and the dialog survives a failure.
   */
  keepOpenOnConfirm?: boolean;
  /** Escape hatch. The variant already implies the size; sizes are role properties. */
  size?: DialogRoleSize;
  /** Restores focus to the invoking trigger when the dialog closes (a11y). */
  onCloseAutoFocus?: (event: Event) => void;
}

/** The cascade-facts band: a schema-shaped summary of what a
 *  SINGLE-target action carries with it. Short {label, value} pairs on one
 *  wrapping line, in the muted box treatment. A summary, not a detail view —
 *  capped at FACTS_CAP, no rows, no free-form body. */
function FactsBand({ facts }: { facts: ConfirmFact[] }) {
  const shown = facts.slice(0, FACTS_CAP);
  return (
    <div className={styles.facts}>
      {shown.map((f) => (
        <span key={f.label} className={styles.factItem}>
          <span className={styles.factLabel}>{f.label}</span>
          <span className={cn(styles.factValue, f.mono && styles.factValueMono)}>{f.value}</span>
          {f.unit ? <span className={styles.factUnit}>{f.unit}</span> : null}
        </span>
      ))}
    </div>
  );
}

const LEDE_ICON_CLASS = {
  destructive: styles.ledeIconDestructive,
  neutral: styles.ledeIconNeutral,
  action: styles.ledeIconAction,
} as const;

export function ConfirmDialog({
  open,
  onOpenChange,
  onConfirm,
  tone = "destructive",
  verb,
  resourceType,
  targets,
  consequence,
  consequenceTone = "info",
  facts,
  skipped,
  gate = false,
  option,
  preflight,
  reason,
  teardownHint,
  teardownHintTone = "info",
  secondary,
  confirmIcon,
  confirmDisabled = false,
  confirmDisabledReason,
  pending = false,
  keepOpenOnConfirm = false,
  size,
  onCloseAutoFocus,
}: ConfirmDialogProps) {
  const [typed, setTyped] = React.useState("");
  // Adjust state during render (React's documented escape hatch) instead of an
  // effect — clears the gate on close without a setState-in-effect cascade.
  const [wasOpen, setWasOpen] = React.useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (!open) setTyped("");
  }

  const count = targets.length || 1;
  const bulk = targets.length > 1;
  // Two things hold at once: a skipped item still appears in the target list
  // (the user selected it), and the confirm label counts only what will
  // actually run. Both are derivable only if the label counts the RUNNABLE
  // subset while the name list keeps everything. A screen therefore passes every
  // selected row in `targets` and names the excluded ones in `skipped`.
  const runnable = Math.max(1, count - (skipped?.length ?? 0));
  const isBlocker = !!preflight?.length;
  const expected = confirmGate(targets);
  const gateOpen = !gate || typed.trim() === expected;
  const blocked = confirmDisabled || !gateOpen || pending;

  // Why the confirm is held, ON SCREEN and linked to the button — the same
  // carrier FormDialog uses (src/components/patterns/blocked-reason.tsx).
  // A reason carried only in the button's `title` would not do: the CTA
  // carries the native `disabled`, so tabbing never reaches it, and the
  // reason on a delete confirm is the whole content of the decision — "All
  // selected routers still have interfaces or floating IPs. Clear those
  // first."
  //
  // Shown IMMEDIATELY, with no equivalent of FormDialog's `touched` gate. That
  // gate exists because a create form must not open stating a rule the
  // operator has not had a chance to satisfy yet; a confirm dialog opens
  // already blocked by a static fact about the rows they selected, and saying
  // it at once is the reason the dialog opened at all.
  //
  // Narrower than `blocked` on purpose. `blocked` also covers the typed gate
  // and the in-flight request, and `confirmDisabledReason` explains neither:
  // the gate states its own rule in its visible label, and a request under the
  // spinner is not held for this reason. `title` follows `blocked`, so the
  // mouse-hover affordance covers every hold.
  const shownReason = confirmDisabled && !pending ? confirmDisabledReason : undefined;
  const held = useBlockedReason(shownReason);

  const destructive = tone === "destructive";
  const ledeTone = isBlocker ? "action" : tone;
  const one = targets[0];
  const typeLower = lowerKeepingAcronyms(typeLabel(resourceType));
  const pluralLower = lowerKeepingAcronyms(pluralize(typeLabel(resourceType)));

  let lede: React.ReactNode;
  if (isBlocker) {
    lede = (
      <>
        <span className={styles.target}>{one ? one.name : typeLower}</span>
        {" can\u2019t be deleted yet"}
        {reason ? ` — ${reason}` : "."}
      </>
    );
  } else if (bulk) {
    lede = (
      <>
        {confirmVerbLabel(verb)}{" "}
        <span className={styles.target}>
          {count} {pluralLower}
        </span>
        ?
      </>
    );
  } else {
    lede = (
      <>
        {confirmVerbLabel(verb)} {typeLower} <span className={styles.target}>{one?.name}</span>?
      </>
    );
  }

  const handleConfirm = () => {
    if (blocked) return;
    onConfirm();
    if (!keepOpenOnConfirm && !pending) onOpenChange(false);
  };

  const shownSkipped = skipped?.slice(0, SKIP_CAP) ?? [];
  const moreSkipped = (skipped?.length ?? 0) - shownSkipped.length;

  const confirmGlyph = pending ? (
    <DialogSpinner />
  ) : (
    (confirmIcon ??
      (destructive && isDeletionVerb(verb) ? (
        <Glyph name="trash" size={14} strokeWidth={1.8} />
      ) : undefined))
  );

  return (
    <DialogShell
      open={open}
      onOpenChange={onOpenChange}
      title={confirmTitle(verb, resourceType, count)}
      size={size ?? (isBlocker ? "standard" : "compact")}
      pending={pending}
      onCloseAutoFocus={onCloseAutoFocus}
      footerLead={held.region}
      secondary={
        secondary ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={pending}
            iconLeft={secondary.icon}
            onClick={secondary.onClick}
          >
            {secondary.label}
          </Button>
        ) : undefined
      }
      actions={
        <>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={pending}
            data-dialog-dismiss=""
            onClick={() => onOpenChange(false)}
          >
            {isBlocker && secondary ? "Close" : "Cancel"}
          </Button>
          {!isBlocker || !secondary ? (
            <Button
              type="button"
              variant={destructive ? "danger" : "primary"}
              size="sm"
              disabled={blocked}
              title={blocked && confirmDisabledReason ? confirmDisabledReason : undefined}
              aria-describedby={held.describedBy}
              iconLeft={confirmGlyph}
              onClick={handleConfirm}
            >
              {confirmVerbLabel(verb, runnable, resourceType)}
            </Button>
          ) : null}
        </>
      }
    >
      <div className={styles.lede}>
        <span aria-hidden="true" className={cn(styles.ledeIcon, LEDE_ICON_CLASS[ledeTone])}>
          <Glyph name={ledeTone === "neutral" ? "info" : "alert"} size={18} strokeWidth={1.7} />
        </span>
        <p className={styles.ledeText}>{lede}</p>
      </div>

      {bulk && !isBlocker ? (
        <p className={styles.targets}>{targets.map((t) => t.name).join(", ")}</p>
      ) : null}

      {shownSkipped.length ? (
        <div className={styles.skipped}>
          {/* A wrapping div carries the margin, an inline span carries the
              text. A `display: block` span with its own margin-bottom looks
              equivalent but renders `normal` line-height 1px shorter than the
              wrapped-inline version, compounding into every row below it. */}
          <div className={styles.skippedTitleWrap}>
            <span className={styles.skippedTitle}>
              {skipped!.length} {skipped!.length === 1 ? typeLower : pluralLower} will be skipped
            </span>
          </div>
          <ul className={styles.skippedList}>
            {shownSkipped.map((s) => (
              <li key={s.name} className={styles.skippedRow}>
                <span className={styles.skippedName}>{s.name}</span>
                <span className={styles.skippedReason}>{s.reason}</span>
              </li>
            ))}
          </ul>
          {moreSkipped > 0 ? <p className={styles.skippedMore}>+{moreSkipped} more</p> : null}
        </div>
      ) : null}

      {isBlocker ? (
        <div className={styles.preflight}>
          {preflight!.map((section, i) => (
            <DialogSection key={i} {...section} disabled={pending} />
          ))}
        </div>
      ) : null}

      {teardownHint ? (
        <p
          className={cn(
            styles.hint,
            teardownHintTone === "warning" && styles.hintWarning,
            teardownHintTone === "error" && styles.hintError,
          )}
        >
          {teardownHint}
        </p>
      ) : null}

      {consequence ? (
        <p
          className={cn(
            styles.hint,
            consequenceTone === "warning" && styles.hintWarning,
            consequenceTone === "error" && styles.hintError,
          )}
        >
          {consequence}
        </p>
      ) : null}

      {facts && facts.length && !bulk && !isBlocker ? <FactsBand facts={facts} /> : null}

      {option ? (
        <label className={cn(styles.lede, styles.optionLede)}>
          <Checkbox checked={option.checked} disabled={pending} onCheckedChange={option.onChange} />
          <span className={cn(styles.ledeText, styles.optionText)}>{option.label}</span>
        </label>
      ) : null}

      {gate ? (
        <div className={styles.gate}>
          <label className={styles.gateLabel} htmlFor="cf-dialog-gate">
            Type <span className={styles.gateExpected}>{expected}</span> to confirm
          </label>
          <Input
            id="cf-dialog-gate"
            value={typed}
            disabled={pending}
            autoComplete="off"
            aria-label={`Type ${expected} to confirm`}
            onChange={(e) => setTyped(e.target.value)}
          />
        </div>
      ) : null}
    </DialogShell>
  );
}
