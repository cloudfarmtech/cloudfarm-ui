"use client";

// ViewDialog — read-only detail in a dialog: label/value rows (proportional or
// mono, copyable where the value is meant to be pasted) plus command blocks
// with their own copy action. There is no footer Close: a read-only dialog has
// nothing to commit, so the header's X is the whole dismiss vocabulary, and the
// footer band exists only when there is a `secondary` action or a `note` —
// unless the dialog carries the one `primary` action, which mounts the confirm
// role's actions cluster and brings a `Close` back with it.
//
// It never gains an editable control: a screen that needs to edit opens a
// FormDialog. There is no `children` and no footer slot beyond `secondary`/
// `note` — the row list IS the body, and every value renders through
// ValueCell, so a field looks the same in a dialog as it does on a detail
// page.
import * as React from "react";

import { Button } from "@/components/ui/button";
import { Glyph } from "@/components/icons";
import { cn } from "@/lib/utils";
import { confirmTitle, lowerKeepingAcronyms, typeLabel, VERBS, type Verb } from "@/lib/notifications";
import type { SizeUnit } from "@/lib/format";

import {
  Collapsible,
  CollapsibleChevron,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";

import { CommandBlock } from "./CommandBlock";
import { hintToneIcon, type HintTone } from "./hint-tone";
import { DialogShell, DialogSpinner, type DialogRoleSize } from "./DialogShell";
import { DialogSection, type DialogSectionProps } from "./DialogSection";
import { ValueCell, type ValueType } from "./ValueCell";
import styles from "./ViewDialog.module.css";
// The row label's uppercase micro-label treatment is FieldRow's own `.kvLabel`,
// delegated to rather than duplicated, so a field's label reads identically on
// a detail page and inside a dialog.
import fieldRowStyles from "./FieldRow.module.css";
import { useBlockedReason } from "./blocked-reason";

export interface ViewDialogRow {
  label: React.ReactNode;
  value: unknown;
  /** ValueCell type — the per-data-type value rendering. */
  type?: ValueType;
  /** `size` rows only — the unit the API reports. */
  from?: SizeUnit;
  /** Adds the universal copy affordance (mono / address types). */
  copyable?: boolean;
  /** Accessible label for the copy button ("Copy snapshot ID"). Without it a
   *  screen reader announces the whole raw value. */
  copyLabel?: string;
  /** `link` rows — the route, and the `Open <resource> <name>` title. */
  href?: string;
  title?: string;
  /** `project` rows — the project's name; `value` carries the id. */
  name?: string | null;
  /** `boolean`/`state` rows — override the label pair. */
  labels?: { on: string; off: string };
  /** `mono`/`id` — keep a long value on one line, truncated in the middle,
   *  instead of wrapping. */
  clip?: "middle";
  /** One sentence under the value: what the value costs the operator.
   *  Distinct from the dialog-level `notice` (about the whole resource) and
   *  `note` (about a withdrawn action) — this is per-row. */
  hint?: React.ReactNode;
  /** @default "info" */
  hintTone?: HintTone;
  /**
   * Accepted for row-shape compatibility and otherwise unused: every row
   * renders in one vertical column regardless of this value, so `span` has no
   * visual effect.
   */
  span?: 2;
}

export interface ViewDialogCommand {
  /** Optional caption above the block. */
  label?: string;
  /** The command text; always copyable. */
  value: string;
  /** Accessible label for the copy button. Defaults to "Copy command" — the
   *  caption is prose and makes a nonsense button name when derived from. */
  copyLabel?: string;
}

export interface ViewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Title verb — defaults to the canonical "View". */
  verb?: Verb;
  /** Resource slug/alias → typeLabel / confirmTitle. */
  resourceType: string;
  /** The resource's own name. Set it on any dialog opened from a
   *  table row: it BECOMES the header title (a generic "View <Type>" title
   *  would not say which row), with the resource type riding along as a
   *  small eyebrow after it. Omitted only when the dialog has no specific
   *  resource to name — the type is then the title on its own. */
  subject?: React.ReactNode;
  /** Optional concept glyph beside the title — a substitutable slot, not tied
   *  to any one resource. */
  icon?: React.ReactNode;
  /** One sentence that is not a label/value pair (a credential warning).
   *  First block in the body. */
  notice?: React.ReactNode;
  /** `warning` for a credential or data-loss warning; never for emphasis. */
  noticeTone?: HintTone;
  /**
   * The footer line, left, non-interactive: the same treatment
   * FormDialog's `note` uses. Distinct from `notice` (the first block of the
   * BODY, about the resource itself); `note` is about what you can do with
   * it, and is the home for an action the dialog does not offer at all
   * (`unavailable`). A note and `secondary` coexist, but never for the same
   * action — the note is what takes the button's place when the action is
   * withdrawn.
   */
  note?: React.ReactNode;
  /** `warning`/`error` — why an action is blocked. `unavailable` — the
   *  action is not offered at all (ban glyph, muted ink). @default "info" */
  noteTone?: HintTone | "unavailable";
  /** Label / value rows; row order follows the detail page — same field, same slot. */
  rows?: ViewDialogRow[];
  /** Grouped records (backing snapshots, group members) as DialogSection blocks. */
  sections?: DialogSectionProps[];
  /** Command blocks, each with its own copy action. */
  commands?: ViewDialogCommand[];
  /** Identifiers and machine-facing fields (fingerprint, UUID, provider
   *  ID) a human reads only when they have a reason to. Same row shape as
   *  `rows`, behind a closed disclosure at the end of the body. */
  technical?: ViewDialogRow[];
  /** @default "Details" */
  technicalLabel?: string;
  /** Open the technical zone on mount — only for a screen whose whole job is
   *  those fields. @default false */
  technicalOpen?: boolean;
  /** Left-aligned outline action ("Download", "Open in console"). */
  secondary?: { label: string; onClick: () => void; icon?: React.ReactNode };
  /** The one primary footer action, for a view dialog that IS the resource's
   *  surface and whose errand ends in an act ("Create volume" from a snapshot,
   *  "Launch instance with this flavor"). Distinct from `secondary`: that one
   *  is a left-aligned utility action, this is the dialog's single emphasized
   *  call to action, and it mounts the confirm role's own actions cluster — an
   *  outline `Close` plus this action, primary right-most. Optional; absent,
   *  the footer is secondary and/or note, or no footer band at all. One action
   *  only: a view dialog needing two acts is a detail page. */
  primary?: {
    label: string;
    onClick: () => void;
    icon?: React.ReactNode;
    /** `destructive` renders the danger variant. Defaults to the primary one. */
    tone?: "primary" | "destructive";
    disabled?: boolean;
    /** Shown on hover while the action is held closed. */
    disabledReason?: string;
  };
  /** The secondary's/primary's request is in flight: it takes the shared
   *  spinner and goes disabled, and the X/Esc/scrim stop dismissing. Same
   *  treatment ConfirmDialog and FormDialog give their own action button; a
   *  read-only dialog needs it because the action can be genuinely async (a
   *  Download that signs a certificate first), and an un-guarded one signs
   *  twice. */
  pending?: boolean;
  /** View dialogs are `wide` (660). */
  size?: DialogRoleSize;
  /** Restores focus to the invoking trigger when the dialog closes (a11y). */
  onCloseAutoFocus?: (event: Event) => void;
}

/** The header's `kind` eyebrow: the resource TYPE, sentence case,
 *  acronyms intact ("Key pair", "Volume backup"). Generated from the same
 *  `resourceType` a screen already passes for the title and its toasts. */
function typeEyebrow(resourceType: string): string {
  const label = lowerKeepingAcronyms(typeLabel(resourceType));
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** Zone 2 (`rows`) and zone 3 (`technical`) are the same definition list —
 *  label, value, ValueCell. Shared so the two zones cannot drift. */
function RowList({ rows }: { rows: ViewDialogRow[] }) {
  return (
    <dl className={styles.rows}>
      {rows.map((r, i) => (
        <div key={i} className={styles.row}>
          <dt className={cn(styles.label, fieldRowStyles.kvLabel)}>{r.label}</dt>
          <dd className={styles.value}>
            <ValueCell
              type={r.type ?? "text"}
              value={r.value}
              from={r.from}
              copyable={r.copyable}
              copyLabel={r.copyLabel}
              clip={r.clip}
              href={r.href}
              title={r.title}
              name={r.name}
              labels={r.labels}
            />
            {r.hint ? (
              <p
                className={cn(
                  styles.rowHint,
                  r.hintTone === "warning" && styles.rowHintWarning,
                  r.hintTone === "error" && styles.rowHintError,
                )}
              >
                {r.hint}
              </p>
            ) : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function ViewDialog({
  open,
  onOpenChange,
  verb = VERBS.view,
  resourceType,
  subject,
  icon,
  notice,
  noticeTone = "info",
  note,
  noteTone = "info",
  rows,
  sections,
  commands,
  technical,
  technicalLabel = "Details",
  technicalOpen = false,
  secondary,
  primary,
  pending = false,
  size = "wide",
  onCloseAutoFocus,
}: ViewDialogProps) {
  const [detailsOpen, setDetailsOpen] = React.useState(technicalOpen);

  // The header is one line: the title IS the resource's name when the
  // dialog was opened from a specific row, with its TYPE riding along as a
  // small `kind` eyebrow after it. With no `subject` there is no specific
  // resource to name, so the type IS the subject: the generated "View <Type>"
  // title carries it instead, and no `kind` eyebrow repeats it.
  const named = subject != null && subject !== "";
  const dialogTitle = named ? subject : confirmTitle(verb, resourceType);
  const dialogKind = named ? typeEyebrow(resourceType) : undefined;

  // Why the primary action is held, ON SCREEN and linked to the button — the
  // shared carrier (src/components/patterns/blocked-reason.tsx), so a View
  // dialog's held primary reads the same way a FormDialog's or a
  // ConfirmDialog's does. Shown immediately: a View dialog's primary is held by
  // a fact about the resource being viewed, not by a form the operator is
  // partway through. `pending` is excluded — a request in flight is not a
  // `disabledReason`.
  const held = useBlockedReason(
    primary?.disabled && !pending ? primary.disabledReason : undefined,
  );

  // The footer note uses the same treatment as FormDialog's `note`: `warning`
  // and `error` get the triangle, `unavailable` gets the ban glyph (the
  // withdrawn-action mark), `info` gets neither.
  const noteNode = note ? (
    <span
      className={cn(
        styles.note,
        noteTone === "warning" && styles.noteWarning,
        noteTone === "error" && styles.noteError,
      )}
    >
      {noteTone === "warning" || noteTone === "error" ? (
        <span aria-hidden="true" className={styles.noteIcon}>
          <Glyph name={hintToneIcon(noteTone)} size={13} strokeWidth={1.9} />
        </span>
      ) : noteTone === "unavailable" ? (
        <span aria-hidden="true" className={styles.noteIcon}>
          <Glyph name="ban" size={14} strokeWidth={1.7} />
        </span>
      ) : null}
      <span className={styles.noteText}>{note}</span>
    </span>
  ) : null;

  return (
    <DialogShell
      open={open}
      onOpenChange={onOpenChange}
      title={dialogTitle}
      kind={dialogKind}
      icon={icon}
      size={size}
      onCloseAutoFocus={onCloseAutoFocus}
      pending={pending}
      // Gated on `primary`, unlike FormDialog's and ConfirmDialog's, which
      // always render an action row. `DialogShell` mounts the footer BAND —
      // hairline, wash and padding — as soon as any of `secondary`,
      // `footerLead` or `actions` is present, so an unconditional region would
      // grow an empty bordered band under every read-only dialog that has no
      // primary and no secondary. That surface, where the header X is the whole
      // dismiss vocabulary, must keep no footer at all.
      footerLead={primary ? held.region : undefined}
      secondary={
        secondary || noteNode ? (
          <>
            {secondary ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={pending}
                iconLeft={pending ? <DialogSpinner /> : secondary.icon}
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
        primary ? (
          // A primary action mounts the confirm role's actions cluster:
          // outline Close, primary right-most. The header X stays the whole
          // dismiss vocabulary for a dialog with no primary.
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pending}
              data-dialog-dismiss=""
              onClick={() => onOpenChange(false)}
            >
              Close
            </Button>
            <Button
              type="button"
              variant={primary.tone === "destructive" ? "danger" : "primary"}
              size="sm"
              iconLeft={pending ? <DialogSpinner /> : primary.icon}
              disabled={pending || primary.disabled}
              title={primary.disabled ? primary.disabledReason : undefined}
              aria-describedby={held.describedBy}
              onClick={primary.onClick}
            >
              {primary.label}
            </Button>
          </>
        ) : undefined
      }
    >
      {notice ? (
        <div
          role={noticeTone === "warning" || noticeTone === "error" ? "alert" : undefined}
          className={styles.noticeRow}
        >
          <span
            aria-hidden="true"
            className={cn(
              styles.noticeIcon,
              noticeTone === "warning" && styles.noticeIconWarning,
              noticeTone === "error" && styles.noticeIconError,
            )}
          >
            <Glyph name={hintToneIcon(noticeTone)} size={16} strokeWidth={1.8} />
          </span>
          <p
            className={cn(
              styles.notice,
              noticeTone === "warning" && styles.noticeWarning,
              noticeTone === "error" && styles.noticeError,
            )}
          >
            {notice}
          </p>
        </div>
      ) : null}

      {rows?.length ? <RowList rows={rows} /> : null}

      {sections?.map((section, i) => (
        <DialogSection key={i} {...section} />
      ))}

      {commands?.map((c, i) => (
        <div key={i}>
          {c.label ? <span className={styles.commandLabel}>{c.label}</span> : null}
          <CommandBlock value={c.value} copyLabel={c.copyLabel ?? "command"} />
        </div>
      ))}

      {technical?.length ? (
        <div className={styles.technical}>
          <Collapsible open={detailsOpen} onOpenChange={setDetailsOpen}>
            <CollapsibleTrigger className={styles.disclosure}>
              <CollapsibleChevron className={styles.disclosureIcon}>
                <Glyph name="chevronDown" size={14} strokeWidth={2} />
              </CollapsibleChevron>
              <span className={styles.disclosureLabel}>{technicalLabel}</span>
            </CollapsibleTrigger>
            <CollapsibleContent className={styles.disclosureContent}>
              <RowList rows={technical} />
            </CollapsibleContent>
          </Collapsible>
        </div>
      ) : null}
    </DialogShell>
  );
}
