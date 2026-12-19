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
import { Checkbox } from "@/components/ui/checkbox";
import { Glyph } from "@/components/icons";
import { IconButton } from "@/components/ui/icon-button";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { cn } from "@/lib/utils";
import {
  Collapsible,
  CollapsibleChevron,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { confirmGate, formDialogTitle, submitVerbLabel, type Verb } from "@/lib/notifications";
import type { SizeUnit } from "@/lib/format";
import type { PanelState, PickerControlState } from "@/lib/async-state";

import { DialogShell, DialogSpinner, DISMISS_ATTR, type DialogRoleSize } from "./DialogShell";
import { DialogIdentity } from "./DialogSection";
import { ValueCell, type ValueType } from "./ValueCell";
import { hintToneIcon, type HintTone } from "./hint-tone";
import { useBlockedReason } from "./blocked-reason";
import styles from "./FormDialog.module.css";

export interface FormDialogField {
  /** Field id — wired to the label's `htmlFor`. */
  id?: string;
  /**
   * Omit only when the enclosing group's own `title` already names this
   * field's one control unambiguously (a single-field group whose title and
   * label would otherwise repeat the same word) — never to save space on a
   * field that needs its own identity. When absent, no label row renders at
   * all (not an empty one).
   */
  label?: React.ReactNode;
  /** One line of guidance about THIS control, BENEATH the control by
   *  default, not between the label and the control: the label names the
   *  field, the control is the thing being described, and guidance reads as
   *  a footnote to it rather than as an obstacle before it.
   *  NOT a home for the consequence of submitting (that is `note`). */
  hint?: React.ReactNode;
  /** `hint`'s severity. Text-only at every tone — never an icon.
   *  @default "info" */
  tone?: HintTone;
  /**
   * Opt-in override of the default hint position. No current call site needs
   * `"above-control"`, so reach for it only if a genuine layout exception
   * arises, never as a general stylistic choice.
   * @default "below-control"
   */
  hintPlacement?: "above-control" | "below-control";
  /** Renders the required mark after the label. */
  required?: boolean;
  /**
   * The schema forbids this field for the choice made above it, so it is
   * not rendered. Use for a field that *cannot legally exist* here; a value the
   * viewer merely may not change is `locked`, and a live option that exists but
   * cannot be used is `disabledReason` on the control's own option list.
   */
  hidden?: boolean;
  /**
   * Exactly one value is legal for the choice made above it: `value`
   * renders on the muted field surface with a lock glyph instead of `control`,
   * and `hint` should say why. Never a one-option select.
   */
  locked?: boolean;
  /** `locked` fields only — render `value` in the monospace face. */
  mono?: boolean;
  /** Per-field error — client validation OR a server rejection this field owns.
   *  Rendered with `role="alert"` and, when `id` is set, carries the id
   *  `${id}-error` so the control can point `aria-describedby` at it. */
  error?: React.ReactNode;
  /** The control itself: a form primitive with its own label omitted. */
  control?: React.ReactNode;
  /**
   * A boolean field: renders the shared `Checkbox` with `label` beside
   * the box, not above it as a separate label row — a boolean isn't a value
   * you enter, it's a sentence you agree with, so the sentence touches the
   * box. Mutually exclusive with `label`/`control`/`locked`; when a boolean
   * needs a second explanatory line, that's `hint`, indented 26px (18px box +
   * 8px gap) to align to the label's text column, not the box — `error`
   * follows the same indent.
   */
  check?: {
    label: React.ReactNode;
    checked: boolean;
    onChange: (checked: boolean) => void;
    disabled?: boolean;
  };
  /** Columns this field spans inside its group. */
  span?: 1 | 2 | 3;
  /** `readonly` groups only, and `locked` fields — the immutable value shown instead of a control. */
  value?: unknown;
  /** `readonly` groups only — the ValueCell type for that value. */
  type?: ValueType;
  /** `readonly` `size` fields only — the unit the API reports. */
  from?: SizeUnit;
  /** `readonly` groups only — adds the copy affordance. */
  copyable?: boolean;
  /** `readonly` groups only — accessible label for the copy button. */
  copyLabel?: string;
  /** `readonly` `link` fields only — the route and its `Open …` title. */
  href?: string;
  hrefTitle?: string;
  /** `readonly` `project` fields only — the project's name. */
  projectName?: string | null;
  /** `readonly` `boolean`/`state` fields only — override the label pair. */
  labels?: { on: string; off: string };
}

export interface FormDialogGroup {
  /** Uppercase group heading. Omit for an unlabelled group. */
  title?: string;
  /**
   * One muted line under the WHOLE grid, for a sentence that is true of
   * every field in the group. Hanging it on the first field would claim it
   * describes that field only, and in a 2–3 column group it would wrap in a
   * fraction of the width. A sentence about one control is still that field's
   * own `hint`.
   */
  hint?: React.ReactNode;
  /** `hint`'s severity. Text-only at every tone — never an icon.
   *  @default "info" */
  tone?: HintTone;
  /** Field columns in this group. */
  columns?: 1 | 2 | 3;
  /** `readonly` renders the immutable post-data block. */
  variant?: "default" | "readonly";
  /**
   * `readonly` groups only. The group's OWN identity, mounted via
   * `DialogIdentity` above its fields: the resource this readonly summary is
   * about (a backup, a floating IP), not one more field. `ValueCell` gets no
   * icon slot by design — this is the group's glyph, not a field's.
   */
  icon?: React.ReactNode;
  /** `readonly` groups only — the subject's name/value. */
  subject?: React.ReactNode;
  /** `readonly` groups only — `ValueCell` type for `subject` (e.g. `"ip"`). */
  subjectType?: ValueType;
  /** Conditional reveal — also how a role-gated group works: an admin sees the
   *  fields, everyone else never sees the group at all. */
  hidden?: boolean;
  /** Render the group as a user-operated disclosure ("Advanced"),
   *  collapsed unless `defaultOpen`. Requires `title`, and is IGNORED for a
   *  group holding a required field: a field the form demands must not sit
   *  behind a click. */
  collapsible?: boolean;
  defaultOpen?: boolean;
  /**
   * Opt-in: names the plain (non-collapsible, non-readonly) group as a real
   * ARIA `group` — `role="group"` + `aria-label={title}` — for a titled group
   * whose fields genuinely belong together as one unit a screen-reader user
   * should hear announced (e.g. Listener/Pool's "TLS" group). Requires
   * `title`. Defaults to `false` so a titled group stays unnamed unless a call
   * site opts in — this is a per-call-site decision, not a product-wide one;
   * do not flip the default without reviewing every other titled group it
   * would also change.
   */
  ariaGroup?: boolean;
  fields: FormDialogField[];
}

export interface FormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: () => void;
  /** The verb the trigger, the title and the toast share. */
  verb: Verb;
  /** Resource slug/alias → typeLabel / confirmTitle. */
  resourceType: string;
  /** The form body, as groups of fields. */
  groups: FormDialogGroup[];
  /** Dialog-level failure — only for a rejection no field owns. */
  error?: string | null;
  /** Footer note. Only when the consequence of submitting is not obvious, or
   *  (warning/error tone) why submit is blocked — never a restatement of Save. */
  note?: React.ReactNode;
  noteTone?: HintTone;
  /** Left-aligned outline action. Ink label, never danger-tinted. */
  secondary?: { label: string; onClick: () => void; icon?: React.ReactNode };
  /** Submit button. The label defaults from the verb ("Edit" → "Save"). */
  submit?: {
    label?: string;
    tone?: "primary" | "destructive";
    icon?: React.ReactNode;
    disabled?: boolean;
    /** Shown on hover while the submit is disabled. */
    disabledReason?: string;
  };
  /**
   * Require the type-to-confirm gate before submit enables. The expected
   * string is derived from the target's name; it is never passed in.
   * Legal only alongside `submit.tone="destructive"` — the gate belongs to the
   * action's severity, not to the confirm role. This is what lets a destructive
   * form that also needs a choice (Rebuild instance) exist at all.
   */
  gateTarget?: { id: string; name: string };
  /** Request in flight: spinner in the submit icon slot, dialog locked. */
  pending?: boolean;
  /**
   * Panel width. `wide` (660) is the form default and stays the answer for a
   * multi-column or multi-group form. `standard` (520) and `narrow` (480) are
   * for a form that is a single narrow column of short fields — `narrow` for
   * the tighter case. `compact` (440) belongs to the confirm role, not this
   * prop.
   */
  size?: DialogRoleSize;
  /** Stay open after submit — the parent closes on success and sets `error` on
   *  failure. Default is the optimistic close, with the toast owning the result. */
  keepOpenOnSubmit?: boolean;
  /** Restores focus to the invoking trigger when the dialog closes (a11y). */
  onCloseAutoFocus?: (event: Event) => void;
}

const COLS_CLASS = { 1: styles.cols1, 2: styles.cols2, 3: styles.cols3 } as const;
const SPAN_CLASS = { 1: undefined, 2: styles.span2, 3: styles.span3 } as const;
const HINT_TONE_CLASS = { info: undefined, warning: styles.hintWarning, error: styles.hintError } as const;
const NOTE_TONE_CLASS = { info: undefined, warning: styles.noteWarning, error: styles.noteError } as const;

function GroupHeading({ title }: { title?: string }) {
  if (!title) return null;
  return <span className={styles.groupHeading}>{title}</span>;
}

/** The control a field shows when exactly one value is legal for the
 *  choice made above it: the value itself, on the muted field surface, with
 *  the lock glyph. Never a one-option select, never a disabled input. */
function LockedValue({ field }: { field: FormDialogField }) {
  return (
    <div className={cn(styles.lockedValue, field.mono && styles.lockedValueMono)}>
      <span aria-hidden="true" className={styles.lockedValueIcon}>
        <Glyph name="lock" size={14} />
      </span>
      <span className={styles.lockedValueText}>{field.value as React.ReactNode}</span>
    </div>
  );
}


/** `control` with `describedBy` added to its `aria-describedby`, when it is
 *  the single element whose `id` is `id`; otherwise `control` unchanged. */
function describeControl(control: React.ReactNode, id: string | undefined, describedBy: string | undefined): React.ReactNode {
  if (!id || !describedBy) return control;
  if (!React.isValidElement<{ id?: string; "aria-describedby"?: string }>(control)) return control;
  if (control.props.id !== id) return control;
  const ids = new Set([...(control.props["aria-describedby"]?.split(/\s+/).filter(Boolean) ?? []), describedBy]);
  return React.cloneElement(control, { "aria-describedby": [...ids].join(" ") });
}

function Field({ field }: { field: FormDialogField }) {
  const auto = React.useId();
  // The hint is wired to the control with aria-describedby — a sentence a
  // sighted user reads above the input has to reach a screen reader too, and a
  // bare <span> next to the control does not. A screen reader reads the
  // description of the focused element only, so the id goes on the control
  // itself whenever the control is the element `field.id` names (the label's
  // `htmlFor` target), merged with any ids the call site already set. A
  // composite control (a Fragment, a picker) keeps it on the wrapper.
  const hintId = field.hint ? `${field.id ?? auto}-hint` : undefined;
  // Memoised on the control element: when Field re-renders on its own (focus)
  // and the caller's element is unchanged, React must see the SAME element and
  // skip the input. A fresh clone would re-commit the controlled input with
  // its old value in the middle of an edit and undo it.
  const describedControl = React.useMemo(
    () => describeControl(field.control, field.id, hintId),
    [field.control, field.id, hintId],
  );
  // A field the schema forbids for the current choice is not rendered at
  // all: an impossible field is not a field, and disabling it teaches nothing.
  if (field.hidden) return null;
  // A boolean field's text sits beside the box: the Checkbox carries the
  // label, so there is no separate label row. hint/error indent 26px (18px
  // box + 8px gap) to align to the label's text column, not the box.
  // The error message carries an id derived from the field's id, so a call site
  // can point its control's `aria-describedby` at it — the same `<id>-error`
  // convention `FormField` uses. Without it the message renders beside the
  // control and nothing links the two: a screen-reader user who tabs back into
  // a marked field hears `invalid` and no reason.
  // Opt-in: a field with no `id`, or a call site that does not set
  // `aria-describedby`, gets no link. FormDialog cannot clone the
  // control the way FormField does — several fields pass a Fragment as
  // `control` — so the link is completed at the call site.
  const errorId = field.id && field.error ? `${field.id}-error` : undefined;
  if (field.check) {
    const c = field.check;
    return (
      <div className={cn(styles.field, SPAN_CLASS[field.span ?? 1])}>
        <label className={styles.checkRow}>
          <Checkbox checked={c.checked} disabled={c.disabled} onCheckedChange={c.onChange} />
          <span className={styles.checkLabel}>{c.label}</span>
        </label>
        {field.hint ? (
          <span
            className={cn(styles.hint, styles.checkIndent, field.tone && HINT_TONE_CLASS[field.tone])}
          >
            {field.hint}
          </span>
        ) : null}
        {field.error ? (
          <span id={errorId} role="alert" className={cn(styles.fieldError, styles.checkIndent)}>
            <span aria-hidden="true" className={styles.fieldErrorIcon}>
              <Glyph name="alert" size={13} strokeWidth={1.9} />
            </span>
            {field.error}
          </span>
        ) : null}
      </div>
    );
  }
  const belowControl = field.hintPlacement !== "above-control";
  // A hint below the control pulls itself 4px closer to the control with
  // `marginTop: calc(var(--space-2) * -0.5)`; the "above the control"
  // placement keeps the plain `.hint` box-model instead.
  const hintNode = field.hint ? (
    <span
      id={hintId}
      className={cn(
        styles.hint,
        belowControl && styles.hintBelowControl,
        field.tone && HINT_TONE_CLASS[field.tone],
      )}
    >
      {field.hint}
    </span>
  ) : null;
  return (
    <div className={cn(styles.field, SPAN_CLASS[field.span ?? 1])}>
      {field.label != null ? (
        <label className={styles.label} htmlFor={field.id}>
          {field.label}
          {field.required ? (
            <span aria-hidden="true" className={styles.required}>
              *
            </span>
          ) : null}
        </label>
      ) : null}
      {belowControl ? null : hintNode}
      {field.locked ? (
        <LockedValue field={field} />
      ) : (
        <div
          className={field.error ? styles.invalid : undefined}
          aria-describedby={describedControl === field.control ? hintId : undefined}
        >
          {describedControl}
        </div>
      )}
      {belowControl ? hintNode : null}
      {field.error ? (
        <span id={errorId} role="alert" className={styles.fieldError}>
          <span aria-hidden="true" className={styles.fieldErrorIcon}>
            <Glyph name="alert" size={13} strokeWidth={1.9} />
          </span>
          <span className={styles.fieldErrorText}>{field.error}</span>
        </span>
      ) : null}
    </div>
  );
}

function Group({ group }: { group: FormDialogGroup }) {
  // A disclosure never hides a required field — the form would demand something
  // the user cannot see. That is why `collapsible` is a request, not a promise.
  const collapsible =
    !!group.collapsible && !!group.title && !group.fields.some((f) => f.required);
  const [open, setOpen] = React.useState(!!group.defaultOpen);
  if (group.hidden) return null;
  // A group whose every field is inapplicable disappears with them,
  // heading included: a schema constraint on every field in the group means
  // the group itself does not apply to this choice. A readonly group can
  // be meaningful through `subject` alone (no fields at all beyond the
  // identity line), so an empty/all-hidden field list doesn't hide it.
  if (group.fields.every((f) => f.hidden) && group.subject == null) return null;
  const cols = COLS_CLASS[group.columns ?? 1];
  // Same `ariaGroup` opt-in for the plain and the collapsible group — off by default.
  const groupA11y = {
    role: group.ariaGroup && group.title ? "group" : undefined,
    "aria-label": group.ariaGroup ? group.title : undefined,
  };
  // The grid and the group-level hint are the same in the plain and the
  // collapsible group; only what wraps them differs.
  const body = (
    <>
      <div className={cn(styles.grid, cols)}>
        {group.fields.map((f, i) => (
          <Field key={f.id ?? i} field={f} />
        ))}
      </div>
      {group.hint ? (
        <span className={cn(styles.hint, group.tone && HINT_TONE_CLASS[group.tone])}>
          {group.hint}
        </span>
      ) : null}
    </>
  );
  if (collapsible) {
    // The shared Collapsible primitive supplies the open/close semantics and
    // the trigger/content wiring from one place rather than a hand-rolled
    // aria-expanded button per dialog.
    //
    // A group title is ONE thing whether or not the group collapses: the
    // trigger carries `GroupHeading`, not a second typography of its own, so a
    // plain and a collapsible group render the same heading.
    return (
      <Collapsible
        open={open}
        onOpenChange={setOpen}
        className={cn(styles.group, styles.disclosureGroup)}
        {...groupA11y}
      >
        <CollapsibleTrigger className={styles.disclosure}>
          <CollapsibleChevron className={styles.disclosureIcon}>
            <Glyph name="chevronDown" size={14} strokeWidth={2} />
          </CollapsibleChevron>
          <GroupHeading title={group.title} />
        </CollapsibleTrigger>
        <CollapsibleContent className={styles.disclosureContent}>{body}</CollapsibleContent>
      </Collapsible>
    );
  }
  if (group.variant === "readonly") {
    return (
      <div className={styles.readonly}>
        <GroupHeading title={group.title} />
        {group.subject != null && group.subject !== "" ? (
          <DialogIdentity icon={group.icon} name={group.subject} type={group.subjectType} />
        ) : null}
        {/* Same COLS_CLASS/SPAN_CLASS mechanism the non-readonly branch below
            uses for `group.columns`/`field.span`. */}
        <div className={cn(styles.readonlyGrid, cols)}>
          {group.fields.map((f, i) => (
            <div key={f.id ?? i} className={cn(styles.readonlyRow, SPAN_CLASS[f.span ?? 1])}>
              <span className={styles.readonlyLabel}>{f.label}</span>
              <span className={styles.readonlyValue}>
                <ValueCell
                  type={f.type ?? "text"}
                  value={f.value}
                  from={f.from}
                  copyable={f.copyable}
                  copyLabel={f.copyLabel}
                  href={f.href}
                  title={f.hrefTitle}
                  name={f.projectName}
                  labels={f.labels}
                />
              </span>
            </div>
          ))}
        </div>
      </div>
    );
  }
  // Opt-in only (`ariaGroup`, e.g. Listener/Pool's "TLS" group): a real ARIA
  // group named by its heading, for a screen-reader user landing inside it to
  // hear what the surrounding fields belong to. Every other titled group
  // stays unnamed — see the field's own doc comment.
  return (
    <div className={styles.group} {...groupA11y}>
      <GroupHeading title={group.title} />
      {body}
    </div>
  );
}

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
          <Group key={g.title ?? i} group={g} />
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

/** Stands in for a picker control that has nothing to offer yet — options
 *  loading, options failed to load, or nothing available to select. Copy never
 *  names a service, an endpoint or an HTTP code. */
export function PickerState({
  state = "loading",
  message,
  onRetry,
  retryLabel = "Retry",
}: {
  state?: PickerControlState;
  message?: React.ReactNode;
  onRetry?: () => void;
  retryLabel?: string;
}) {
  const failed = state === "error";
  return (
    <div className={cn(styles.picker, failed && styles.pickerError)}>
      {state === "loading" ? (
        <span className={styles.pickerIcon}>
          <DialogSpinner size={13} />
        </span>
      ) : null}
      {failed ? (
        <span className={styles.pickerIcon}>
          <Glyph name="alert" size={14} strokeWidth={1.8} />
        </span>
      ) : null}
      <span className={styles.pickerText}>
        {message ??
          (state === "loading"
            ? "Loading options…"
            : failed
              ? "Couldn’t load options."
              : "Nothing available to select.")}
      </span>
      {failed && onRetry ? (
        <Button type="button" variant="ghost" size="sm" onClick={onRetry}>
          {retryLabel}
        </Button>
      ) : null}
    </div>
  );
}

/** Repeatable field rows with add / remove — allocation pools, host routes. */
export function RepeatRows({
  items,
  columns = 2,
  shares,
  align = "center",
  addLabel = "Add row",
  addAffordance = "link",
  addDisabled,
  addDisabledReason,
  onAdd,
  onRemove,
  disabled,
}: {
  items: { key: string | number; cells: React.ReactNode }[];
  columns?: number;
  /**
   * One proportion per column, defaulting to equal. Equal halves are right
   * when both cells hold the same KIND of value — two addresses, two ports —
   * and wrong when they do not: a short typed word beside a card carrying its
   * own sub-line clips the card, and the sub-line is what the row is read for.
   * A shorter array than `columns` pads with 1.
   */
  shares?: number[];
  /**
   * Cross-axis alignment of a row's cells. `center` is right when every cell
   * is one control of the same height (two addresses, two ports). `start`
   * is for a row whose cells GROW unequally — a one-line input beside a card
   * that gains lines as it fills — where centring floats the short cell into
   * the middle of the tall one.
   * @default "center"
   */
  align?: "center" | "start";
  addLabel?: string;
  /**
   * `plus-row` puts a bare "+" in a row of its own at the end of the list,
   * right-aligned over the remove column, with `addLabel` as its accessible
   * name and tooltip. It is the same control `KeyValueSection`'s
   * section-level Add ships, so the console has ONE "one more row" affordance
   * rather than two. `link` is the default.
   */
  addAffordance?: "link" | "plus-row";
  /**
   * Holds the ADD affordance alone — a cap on how many rows there may be.
   * Distinct from `disabled`, which locks the whole control while a request is
   * in flight: a capped list must still let a row be REMOVED, or the cap is a
   * dead end with the dialog's close button as its only exit.
   */
  addDisabled?: boolean;
  /** Why add is held, on the control itself. A cap the operator meets needs
   *  its reason where they meet it, not on a blocked submit. */
  addDisabledReason?: string;
  onAdd?: () => void;
  onRemove?: (key: string | number) => void;
  disabled?: boolean;
}) {
  const template = Array.from(
    { length: columns },
    (_, i) => `minmax(0, ${shares?.[i] ?? 1}fr)`,
  ).join(" ");

  const addOff = !!disabled || !!addDisabled;
  // A disabled <button> fires no pointer events, so the reason has to be
  // carried by a wrapper — the same shape `KeyValueSection`'s gated Add uses.
  const withReason = (node: React.ReactElement) =>
    addDisabled && addDisabledReason && !disabled ? (
      <ReasonTooltip reason={addDisabledReason}>{node}</ReasonTooltip>
    ) : (
      node
    );

  const add = withReason(
    addAffordance === "plus-row" ? (
      <IconButton size="sm" variant="ghost" disabled={addOff} label={addLabel} onClick={onAdd}>
        <Glyph name="plus" size={16} strokeWidth={1.8} />
      </IconButton>
    ) : (
      <Button
        type="button"
        variant="link"
        size="sm"
        disabled={addOff}
        className={styles.addRow}
        iconLeft={<Glyph name="plus" size={13} strokeWidth={2} />}
        onClick={onAdd}
      >
        {addLabel}
      </Button>
    ),
  );

  return (
    <div className={styles.repeat}>
      {items.map((row, i) => (
        <div
          key={row.key}
          className={styles.repeatRow}
          style={{ gridTemplateColumns: `${template} auto`, alignItems: align }}
        >
          {row.cells}
          <button
            type="button"
            className={styles.iconBtn}
            aria-label={`Remove row ${i + 1}`}
            disabled={disabled}
            onClick={() => onRemove?.(row.key)}
          >
            <Glyph name="close" size={15} strokeWidth={1.9} />
          </button>
        </div>
      ))}
      {addAffordance === "plus-row" ? (
        // Right-aligned over the remove column, so the "+" sits under the
        // column whose glyph it answers.
        <div className={styles.addPlusRow}>{add}</div>
      ) : (
        add
      )}
    </div>
  );
}

/**
 * The tag editor lives in `ui/tag-field.tsx`: it is a PRIMITIVE, not a composed
 * capability, and CONTRIBUTING.md, "Component boundary" puts a primitive in
 * `src/components/ui`. Re-exported here so `import { TagField } from
 * "@/components/patterns/FormDialog"` resolves.
 */
export { TagField } from "@/components/ui/tag-field";

/** Keys that step the value: direction, and whether the step is `pageStep`. */
const STEP_KEYS: Partial<Record<string, { sign: 1 | -1; page: boolean }>> = {
  ArrowUp: { sign: 1, page: false },
  ArrowDown: { sign: -1, page: false },
  PageUp: { sign: 1, page: true },
  PageDown: { sign: -1, page: true },
};

/**
 * Numeric stepper with a floor — sizes, counts, quotas. The value is TYPED as
 * well as stepped: free typing while focused, clamped into [min,max] on
 * Enter or blur, Escape reverts, arrows step.
 */
export function NumberStepper({
  id,
  value,
  min = 0,
  max,
  step = 1,
  pageStep,
  unit,
  onChange,
  disabled,
}: {
  /** Forwarded to the inner input, so a field's `<label htmlFor>` resolves. */
  id?: string;
  value: number;
  min?: number;
  max?: number;
  /** Button/arrow-key increment. Typing is NOT restricted to multiples. */
  step?: number;
  /**
   * PageUp/PageDown increment — the WAI-ARIA APG spinbutton pattern's larger
   * jump. Defaults to 10x `step`, matching the APG's own example ratio.
   */
  pageStep?: number;
  /** Shown after the value ("GiB"). Never typed by the user. */
  unit?: string;
  /** Fires on COMMIT (Enter, blur, button, arrow) — not per keystroke. */
  onChange?: (value: number) => void;
  disabled?: boolean;
}) {
  const page = pageStep ?? step * 10;
  // `draft` is the half-typed string; null means "showing the committed value".
  // Focus is CSS (:focus-within), not state — the ring belongs to the control.
  const [draft, setDraft] = React.useState<string | null>(null);
  const clamp = (n: number) => Math.min(max ?? Infinity, Math.max(min, n));
  const set = (n: number) => {
    setDraft(null);
    if (n !== value) onChange?.(clamp(n));
  };
  const commit = () => {
    const raw = draft ?? String(value);
    const n = parseInt(raw.replace(/[^0-9]/g, ""), 10);
    const clamped = clamp(n);
    setDraft(null);
    if (!Number.isNaN(n) && clamped !== value) onChange?.(clamped);
  };
  const shown = draft ?? String(value);
  const stepFrom = draft == null ? value : (parseInt(draft, 10) || value);
  return (
    <div
      className={cn(styles.stepper, disabled && styles.stepperDisabled)}
    >
      <button
        type="button"
        aria-label="Decrease"
        disabled={disabled || value <= min}
        className={cn(styles.iconBtn, styles.stepperBtn)}
        onClick={() => set(value - step)}
      >
        <Glyph name="minus" size={14} strokeWidth={2} />
      </button>
      <span className={styles.stepperValue}>
        <input
          id={id}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          className={styles.stepperInput}
          value={shown}
          disabled={disabled}
          // A text input's implicit role is textbox, which does not support the
          // aria-value* properties. spinbutton does, and is what this control is.
          role="spinbutton"
          aria-valuenow={value}
          aria-valuemin={min}
          aria-valuemax={max}
          // A raw number alone does not say what it counts. Mirroring the
          // visible unit (or, absent one, the value itself — APG's own
          // fallback for a spinbutton with no separate unit) means a screen
          // reader announces the same thing a sighted operator reads.
          aria-valuetext={unit ? `${value} ${unit}` : String(value)}
          style={{ width: `${Math.max(2, shown.length) + 1}ch` }}
          onChange={(e) => setDraft(e.target.value.replace(/[^0-9]/g, ""))}
          onFocus={(e) => e.target.select()}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              // Enter must COMMIT the typed value before the form reads it, so
              // native submission is suppressed here and re-issued below —
              // letting it through unchanged would submit the previous value.
              // Suppressing it and stopping would leave Enter doing nothing:
              // the submit button is `disabled` until the commit lands, so
              // implicit submission is blocked and the dialog could not be
              // completed from the keyboard.
              e.preventDefault();
              const form = e.currentTarget.form;
              commit();
              if (!form) return;
              // Next tick: the commit's onChange has re-rendered by then, so the
              // button's `disabled` reflects the value just entered. Clicking
              // the real button (rather than `form.requestSubmit()`) keeps every
              // disabled/validity rule the dialog already enforces.
              setTimeout(() => {
                const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]');
                if (submit && !submit.disabled) submit.click();
              }, 0);
            } else if (e.key === "Escape") {
              setDraft(null);
            } else {
              const delta = STEP_KEYS[e.key];
              if (delta == null) return;
              e.preventDefault();
              set(stepFrom + (delta.page ? page : step) * delta.sign);
            }
          }}
        />
        {unit ? <span className={styles.stepperUnit}>{unit}</span> : null}
      </span>
      <button
        type="button"
        aria-label="Increase"
        disabled={disabled || (max != null && value >= max)}
        className={cn(styles.iconBtn, styles.stepperBtn)}
        onClick={() => set(value + step)}
      >
        <Glyph name="plus" size={14} strokeWidth={2} />
      </button>
    </div>
  );
}

export interface ChoiceListOption {
  value: string;
  /** The option's name, shown in the trigger when selected. */
  title: React.ReactNode;
  /** Right-aligned secondary text — size, spec, visibility. */
  description?: React.ReactNode;
  /** Held closed: listed but unselectable. */
  disabled?: boolean;
  /** Why it is closed — surfaces on the option. */
  disabledReason?: React.ReactNode;
}

/**
 * The single-choice control for a dialog whose action cannot be made
 * without a choice from a LIVE set: a select-shaped trigger over a filterable
 * listbox, plus the three picker states and a per-option closed reason.
 * One choice per dialog — a second means a screen.
 */
export function ChoiceList({
  options,
  value,
  onChange,
  state = "ready",
  id,
  placeholder = "Search…",
  emptyMessage,
  errorMessage,
  onRetry,
  disabled,
  clearable,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedBy,
}: {
  options: ChoiceListOption[];
  value?: string;
  onChange?: (value: string) => void;
  state?: PanelState;
  id?: string;
  placeholder?: string;
  emptyMessage?: React.ReactNode;
  errorMessage?: React.ReactNode;
  onRetry?: () => void;
  disabled?: boolean;
  /**
   * An OPTIONAL picker must have a way back to no selection. Forwarded to
   * `Combobox`, which draws a focusable clear once a
   * value is set. Off by default — a required picker has nothing to go back to.
   */
  clearable?: boolean;
  /**
   * Validation/naming wiring forwarded to the `Combobox` input.
   *
   * `FormField` clones `aria-invalid`/`aria-describedby` onto its direct
   * child, and this component destructures a fixed prop list, so it forwards
   * them explicitly; otherwise the error message would render with
   * `role="alert"` while the control it belongs to was never marked or linked.
   */
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-invalid"?: boolean | "true" | "false";
  "aria-describedby"?: string;
}) {
  if (state !== "ready") {
    return (
      <PickerState
        state={state}
        message={state === "error" ? errorMessage : state === "empty" ? emptyMessage : undefined}
        onRetry={onRetry}
      />
    );
  }
  return (
    <Combobox
      id={id}
      value={value}
      onChange={onChange}
      disabled={disabled}
      clearable={clearable}
      placeholder={placeholder}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      aria-invalid={ariaInvalid}
      aria-describedby={ariaDescribedBy}
      options={options.map((o) => ({
        value: o.value,
        // The closed reason rides with the option itself, so an operator sees
        // WHY a candidate cannot be picked without hunting for a tooltip.
        label: o.title,
        description: o.disabled && o.disabledReason ? o.disabledReason : o.description,
        disabled: o.disabled,
      }))}
    />
  );
}
