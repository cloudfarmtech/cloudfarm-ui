"use client";

// FormDialog — every create / edit / add-sub-resource form in the console. The
// screen supplies a FIELD SCHEMA; the dialog owns the chrome, the column grid,
// required marks, per-field and dialog-level errors, the footer note, the
// secondary action and the in-flight lock.
//
// There is no `className`, no `children` and no free-form footer: a screen
// varies the dialog only through named props with fixed values. That is the
// point — open slots let dialogs drift into several different drawings.
//
// While the request is in flight the submit button KEEPS ITS LABEL and
// shows a spinner in its icon slot; every control is disabled and the dialog
// cannot be dismissed. A server rejection the response attributes to a field
// renders on that field; the dialog-level region is only for a failure no field
// owns, and the two never appear for the same error.
// The secondary action is a left-aligned outline button in ink, never
// danger-tinted: a dialog has exactly one destructive affordance, the submit.
import * as React from "react";

import { Button } from "@/components/ui/button";
import { Glyph } from "@/components/icons";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { confirmGate, formDialogTitle, submitVerbLabel } from "@/lib/notifications";

import { DialogShell, DialogSpinner, DISMISS_ATTR } from "./DialogShell";
import { hintToneIcon } from "./hint-tone";
import { useBlockedReason } from "./blocked-reason";
import { FormDialogGroupBlock } from "./form-dialog-group";
import type { FormDialogProps } from "./form-dialog-types";
import styles from "./FormDialog.module.css";

export type { FormDialogField, FormDialogGroup, FormDialogProps } from "./form-dialog-types";
export { PickerState } from "./PickerState";
export { RepeatRows } from "./RepeatRows";
export { NumberStepper } from "./NumberStepper";
export { ChoiceList, type ChoiceListOption } from "./ChoiceList";

/**
 * The tag editor lives in `ui/tag-field.tsx`: it is a PRIMITIVE, not a composed
 * capability, and CONTRIBUTING.md, "Component boundary" puts a primitive in
 * `src/components/ui`. Re-exported here so `import { TagField } from
 * "@/components/patterns/FormDialog"` resolves.
 */
export { TagField } from "@/components/ui/tag-field";

const NOTE_TONE_CLASS = { info: undefined, warning: styles.noteWarning, error: styles.noteError } as const;

export function FormDialog({
  open,
  onOpenChange,
  onSubmit,
  verb,
  resourceType,
  groups,
  error,
  note,
  noteTone = "info",
  secondary,
  submit,
  gateTarget,
  pending = false,
  size = "wide",
  keepOpenOnSubmit,
  onCloseAutoFocus,
}: FormDialogProps) {
  const destructive = submit?.tone === "destructive";
  // The gate is a property of the action's severity: it is honoured only on a
  // destructive submit, so a screen cannot gate an ordinary edit behind typing.
  const gated = gateTarget != null && destructive;
  const [typed, setTyped] = React.useState("");
  // Has the operator started? A dialog must not OPEN stating a rule — a form
  // that opens red is noise (the "does not open red" tests pin this), and
  // nearly every call site's `disabledReason`
  // is already populated at open ("Enter a name"). So the reason is revealed
  // by the first interaction, the same moment the fields reveal their own
  // rules, rather than by mounting.
  //
  // The signal is interaction with a FIELD — `keydown`, `input`, `change` in
  // the capture phase — and deliberately NOT a bare pointer or click event.
  // Revealing the reason grows the footer, so a gate that fires on any pointer
  // event moves the layout at the worst possible moment:
  //
  //  - on `pointerdown`, the control slid out from under the cursor between the
  //    down and the up, the browser dispatched the click to a common ancestor,
  //    and the control never fired — the first click in a dialog was silently
  //    swallowed (caught by `ports-create.spec.ts`'s Advanced disclosure);
  //  - on `click`, the control does fire, but a disclosure's expand and the
  //    reveal land in the same frame, so the footer takes an instant step
  //    before the animation has moved a pixel (caught by
  //    `collapsible-motion.spec.ts`, which traces exactly that).
  //
  // Field interaction has neither problem: the growth happens while the eye is
  // on the field, which is also the moment the fields reveal their own rules.
  // `click` is the fourth signal because a control that is neither native nor
  // keyboard-driven — our own Checkbox, or a Combobox — operated purely by
  // mouse emits keydown, input and change alike never. The CSR dialog is where
  // that matters: its "Preserve local private key"
  // checkbox is the only place a single mouse click disarms submit on its own,
  // so the reason under the CTA must show for exactly the operator who
  // needs it. Click is scoped to this fieldset, so the footer and the CTA do
  // not trip it; the cost is that clicking a label or a hint also counts as
  // touching the form, which is true enough to be worth stating early.
  const [touched, setTouched] = React.useState(false);
  const [wasOpen, setWasOpen] = React.useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (!open) {
      setTyped("");
      setTouched(false);
    }
  }
  const markTouched = () => setTouched(true);
  /**
   * The same signal, minus a disclosure trigger.
   *
   * A trigger is not a field: clicking "Advanced" REVEALS fields rather than
   * answering one, and the comment above already names what happens when the
   * two land in the same frame — the reason's own growth is an instant step the
   * footer takes before the expand has moved a pixel, and takes back at the end
   * of every collapse. `click` is needed for a mouse-only Checkbox or Combobox
   * (neither emits keydown, input nor change); excluding the trigger keeps the
   * disclosure's expand animation free of that step.
   *
   * Without the exclusion the `blocked-reason` region goes from 0 to about 26px
   * in the frame the content mounts, and because the panel is centred that is a
   * visible footer jump while the box it is meant to be riding is still at
   * height 0.
   *
   * `closest` matches the trigger only — a keystroke or click INSIDE the
   * revealed content is a field interaction and still counts.
   */
  const markTouchedByControl = (e: React.SyntheticEvent) => {
    const target = e.target as Element | null;
    if (target?.closest?.('[data-slot="collapsible-trigger"]')) return;
    setTouched(true);
  };
  const expected = gateTarget ? confirmGate([gateTarget]) : "";
  const gateOpen = !gated || typed.trim() === expected;
  const disabled = pending || !!submit?.disabled || !gateOpen;
  // ONE string, read by the footer region and by `title` alike, so the rule can
  // never be stated two ways.
  const blockedReason = disabled && submit?.disabledReason ? submit.disabledReason : undefined;
  // What is actually PUT ON SCREEN, and what the CTA is described by. `title`
  // stays ungated: a pristine disabled CTA carries its tooltip. `pending` is excluded
  // because a request in flight disables the CTA for a reason that has nothing
  // to do with `disabledReason` — stating a stale rule under the spinner would
  // be a new, wrong sentence.
  const shownReason = touched && !pending ? blockedReason : undefined;
  // The region and the `aria-describedby` that links it to the CTA both come
  // from the shared `useBlockedReason` (src/components/patterns/blocked-reason.tsx)
  // — the same carrier ConfirmDialog, ViewDialog and the raw-`DialogContent`
  // dialogs use. WHEN to show it stays here: `shownReason`'s `touched`
  // gate is this pattern's own rule and no other surface's.
  const held = useBlockedReason(shownReason);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (disabled) return;
    onSubmit();
    if (!keepOpenOnSubmit) onOpenChange(false);
  };

  const noteNode = note ? (
    <span className={cn(styles.note, NOTE_TONE_CLASS[noteTone])}>
      {noteTone !== "info" ? (
        <span className={styles.noteIcon}>
          <Glyph name={hintToneIcon(noteTone)} size={13} strokeWidth={1.9} />
        </span>
      ) : null}
      <span className={styles.noteText}>{note}</span>
    </span>
  ) : null;

  return (
    <DialogShell
      open={open}
      onOpenChange={onOpenChange}
      title={formDialogTitle(verb, resourceType)}
      size={size}
      pending={pending}
      onSubmit={handleSubmit}
      onCloseAutoFocus={onCloseAutoFocus}
      // Why the submit is held, ON SCREEN and linked to the button. A reason
      // carried only in the CTA's `title` is unreachable by
      // keyboard (the CTA carries the native `disabled`, so tabbing never
      // reaches it), dropped by several screen readers, and absent from the
      // dialog's text. CreateShell solves the same problem for the
      // create PAGES; this is that solution at the dialog tier, minus its
      // focus move: CreateShell's CTA is enabled-with-reason until the first
      // blocked submit, so the browser blurs it on rejection and focus has to
      // be recovered. A FormDialog CTA is disabled from the start — there is
      // no rejected-submit moment and nothing to recover from.
      //
      // ALWAYS MOUNTED, never conditional: a live region has to exist before
      // its content changes to be announced reliably. Empty it is a 0px flex
      // row inside the footer band, which carries no gap of its own, so a
      // dialog with no reason keeps a pixel-identical footer.
      //
      // `aria-live="polite"`, not `role="alert"`: the reason changes WHILE the
      // user is filling the form, and an assertive region would cut across
      // whatever is being read at the time.
      //
      // The MESSAGE is gated on `touched` (see `shownReason`) so the dialog
      // never opens stating a rule; the REGION is not.
      footerLead={held.region}
      secondary={
        secondary || noteNode ? (
          <>
            {secondary ? (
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
            ) : null}
            {noteNode}
          </>
        ) : undefined
      }
      actions={
        <>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={pending}
            {...DISMISS_ATTR}
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            variant={destructive ? "danger" : "primary"}
            size="sm"
            disabled={disabled}
            // `title` stays, purely as the mouse-hover affordance; the real
            // accessible description is the footer region above.
            title={blockedReason}
            aria-describedby={held.describedBy}
            iconLeft={pending ? <DialogSpinner /> : submit?.icon}
          >
            {submit?.label ?? submitVerbLabel(verb)}
          </Button>
        </>
      }
    >
      {error ? (
        <div role="alert" className={styles.error}>
          <span aria-hidden="true" className={styles.errorIcon}>
            {/* Triangle `alert` for the dialog-level error region — NOT the
                circle `alertState`, which is reserved for a load-failure STATE
                surface, not a submit rejection. */}
            <Glyph name="alert" size={16} strokeWidth={1.8} />
          </span>
          <p className={styles.errorText}>{error}</p>
        </div>
      ) : null}
      {/* Every control is disabled while the request is in flight. A native
          disabled <fieldset> reaches every form control inside it, so this is
          the PATTERN's duty rather than a per-call-site one: a screen that
          forgot to thread `disabled` would leave its inputs live behind a
          locked dialog. `display: contents` keeps the fieldset out of the
          layout it wraps. */}
      {/* The touch detector rides the fieldset that is already here rather than
          a wrapper of its own: `.body` is a flex column with a gap, so one
          wrapping child would collapse that gap and move the whole form. */}
      <fieldset
        disabled={pending}
        className={styles.lock}
        onKeyDownCapture={markTouchedByControl}
        onInputCapture={markTouched}
        onChangeCapture={markTouched}
        onClickCapture={markTouchedByControl}
      >
        {groups.map((g, i) => (
          <FormDialogGroupBlock key={g.title ?? i} group={g} />
        ))}
      </fieldset>
      {gated ? (
        <div className={styles.gate}>
          <label className={styles.gateLabel} htmlFor="cf-form-gate">
            Type <span className={styles.gateExpected}>{expected}</span> to confirm
          </label>
          <Input
            id="cf-form-gate"
            value={typed}
            disabled={pending}
            autoComplete="off"
            aria-label={`Type ${expected} to confirm`}
            onChange={(e) => {
              // The gate sits OUTSIDE the fieldset carrying the touch
              // detector, so it flips the flag itself.
              markTouched();
              setTyped(e.target.value);
            }}
          />
        </div>
      ) : null}
    </DialogShell>
  );
}
