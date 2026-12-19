"use client";

// GenerateDialog — the dialog that turns a CHOICE into a GENERATED VALUE and
// then keeps the operator there to take it.
//
// Why none of the three existing roles fit:
//   · FormDialog submits and CLOSES. A value it minted would have nowhere to be
//     read — the dialog is gone by the time it exists.
//   · ViewDialog shows values that already existed before it opened. Here there
//     is nothing to show until the operator asks for it.
//   · ConfirmDialog confirms an intent and hands the outcome to a toast; a
//     toast cannot hold a value that has to be copied.
//
// Use it ONLY where the value is CREATED by this dialog and cannot be re-read
// afterwards — a share link, a one-time credential.
//
// **The result stage IS the choose stage with one more field under it.** The
// generated value is a read-only field in the same stack, not a muted panel, so
// nothing moves when it arrives and the operator reads it where they were
// already looking. The generate action is WITHDRAWN there — a second press
// would mint a second value and quietly invalidate the one already copied — and
// Copy takes its place as the primary.
import * as React from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Glyph } from "@/components/icons";
import { copyToClipboard } from "@/lib/clipboard";

import { DialogShell, DialogSpinner, DISMISS_ATTR, type DialogRoleSize } from "./DialogShell";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import { hintToneIcon, hintToneRole, type HintTone } from "./hint-tone";
import styles from "./GenerateDialog.module.css";

export interface GenerateDialogChoice {
  label: React.ReactNode;
  /** The control — ONE form component. One decision per dialog. */
  control?: React.ReactNode;
  /** One guidance line under the control. */
  hint?: React.ReactNode;
  /** Field id, wired to the label's `htmlFor`. */
  id?: string;
}

export interface GenerateDialogContextRow {
  label?: React.ReactNode;
  value?: React.ReactNode;
  mono?: boolean;
  hint?: React.ReactNode;
}

export interface GenerateDialogProps {
  open: boolean;
  onClose: () => void;
  /** Verb shared by the trigger and the generate action. */
  verb?: string;
  /** Lowercase singular of the thing generated ("share link"). */
  resourceType: string;
  /** The subject the value is generated FOR. Becomes the title. */
  subject?: React.ReactNode;
  icon?: React.ReactNode;
  stage?: "choose" | "result";
  /** The one decision the generation needs. Withdrawn in the result stage. */
  choice?: GenerateDialogChoice;
  /**
   * The subject the generation is ABOUT, as read-only fields ABOVE the choice —
   * so it sits in the same stack rather than reading as a separate summary
   * block. Read-only inputs, not a muted panel: the value stays selectable and
   * copyable, which a panel is not.
   */
  context?: GenerateDialogContextRow[];
  /** The honesty sentence about what the generated value permits. */
  notice?: React.ReactNode;
  noticeTone?: HintTone;
  generateLabel?: string;
  onGenerate?: () => void;
  /** Request away: everything locked, dismiss inert. */
  pending?: boolean;
  /** The generated value. */
  value?: string;
  valueLabel?: React.ReactNode;
  copyLabel?: string;
  /** The consequence the value carries, under a rule at the end of the body. */
  consequence?: React.ReactNode;
  /** Generation failed — the choose stage stays intact so it can be retried. */
  error?: React.ReactNode;
  size?: DialogRoleSize;
}

const NOTICE_TONE_CLASS: Record<HintTone, string | undefined> = {
  info: styles.notice,
  warning: styles.noticeWarning,
  error: styles.noticeError,
};

export function GenerateDialog(props: GenerateDialogProps) {
  // `copied` is the only state this pattern owns locally — everything else
  // (`stage`, `value`, the choice control) is controlled by the caller. A
  // fresh mount on every open resets it with no stale "Copied" label shown
  // for a frame; the caller's own props are unaffected by the remount.
  const resetKey = useDialogResetKey(props.open);
  return <GenerateDialogBody key={resetKey} {...props} />;
}

function GenerateDialogBody({
  open,
  onClose,
  verb = "Generate",
  resourceType,
  subject,
  icon,
  stage = "choose",
  choice,
  context,
  notice,
  noticeTone = "info",
  generateLabel,
  onGenerate,
  pending = false,
  value,
  valueLabel,
  copyLabel = "Copy link",
  consequence,
  error,
  size = "standard",
}: GenerateDialogProps) {
  const [copied, setCopied] = React.useState(false);

  const issued = stage === "result";

  return (
    <DialogShell
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      pending={pending}
      // The subject IS the title; the type sits beside it as the kind.
      title={subject ?? `${verb} ${resourceType}`}
      kind={subject ? resourceType : undefined}
      icon={icon}
      size={size}
      actions={
        issued ? (
          <Button
            variant="primary"
            iconLeft={<Glyph name="copy" size={16} strokeWidth={1.7} />}
            onClick={() => {
              // "Copied" only once the value is really on the clipboard: this
              // is a one-time credential the operator cannot fetch again.
              if (value) void copyToClipboard(value).then((ok) => ok && setCopied(true));
            }}
          >
            {copied ? "Copied" : copyLabel}
          </Button>
        ) : (
          <>
            <Button variant="ghost" disabled={pending} onClick={onClose} {...DISMISS_ATTR}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={pending}
              onClick={onGenerate}
              iconLeft={pending ? <DialogSpinner /> : undefined}
            >
              {generateLabel ?? verb}
            </Button>
          </>
        )
      }
    >
      <div className={styles.body}>
        {error ? (
          <div className={styles.error} role="alert">
            <span aria-hidden="true" className={styles.errorIcon}>
              <Glyph name="alertState" size={16} strokeWidth={1.8} />
            </span>
            <p className={styles.errorText}>{error}</p>
          </div>
        ) : null}

        {notice ? (
          <div role={hintToneRole(noticeTone)} className={NOTICE_TONE_CLASS[noticeTone]}>
            <span aria-hidden="true" className={styles.noticeIcon}>
              <Glyph name={hintToneIcon(noticeTone)} size={16} strokeWidth={1.8} />
            </span>
            <p className={styles.noticeText}>{notice}</p>
          </div>
        ) : null}

        {context?.map((row, i) => (
          <div key={i} className={styles.field}>
            {row.label ? <span className={styles.fieldLabel}>{row.label}</span> : null}
            <Input readOnly value={String(row.value ?? "")} mono={row.mono} />
            {row.hint ? <span className={styles.hint}>{row.hint}</span> : null}
          </div>
        ))}

        {!issued && choice ? (
          <div className={styles.field}>
            <label className={styles.fieldLabel} htmlFor={choice.id}>
              {choice.label}
            </label>
            {choice.control}
            {choice.hint ? <span className={styles.hint}>{choice.hint}</span> : null}
          </div>
        ) : null}

        {issued && value != null ? (
          <div className={styles.field}>
            {valueLabel ? <span className={styles.fieldLabel}>{valueLabel}</span> : null}
            <Input readOnly value={value} mono />
          </div>
        ) : null}

        {consequence ? <p className={styles.consequence}>{consequence}</p> : null}
      </div>
    </DialogShell>
  );
}
