import type * as React from "react";

import type { SizeUnit } from "@/lib/format";
import type { Verb } from "@/lib/notifications";

import type { DialogRoleSize } from "./DialogShell";
import type { HintTone } from "./hint-tone";
import type { ValueType } from "./ValueCell";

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
