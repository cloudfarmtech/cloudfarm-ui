"use client";

// FileField — ONE local file chosen inside a form: a PKCS#12 bundle, a config
// fragment, anything the browser reads before a request is built.
//
// This is the one carrier for the single-file case inside a form field: a drop
// target that becomes a file card once a file is chosen. A screen whose upload
// also needs a progress rail, a destination or per-file failure exceeds the
// single-file contract and owns that itself.
//
// Two slots this component deliberately does not own, because the form
// already has them: the LABEL (the field's) and the EXPECTED FILE TYPE (the
// field's `hint`). A second copy slot inside the target is how two voices end
// up describing one field.
//
// The native input stays in the tree, focusable and keyboard-operable — the
// label is a click surface over it, never a replacement for it. Drop and
// browse are the same event.
//
// Deliberately single-file: the multi-file transfer case also owns progress
// rows, per-file failure and a destination, which is a transfer-tray /
// progress-rail concern, not this field's.
import * as React from "react";

import { Glyph } from "@/components/icons";
import { formatSize } from "@/lib/format";
import { cn } from "@/lib/utils";

import styles from "./file-field.module.css";

export interface FileFieldFile {
  name: string;
  size?: number;
}

export interface FileFieldProps {
  /** Field id — the native file input's, so the form field's `<label htmlFor>` focuses and activates it. */
  id?: string;
  /** Native accept list (".p12", ".pem,.crt"). Advisory, as in the browser — the parse is what actually rejects a file. */
  accept?: string;
  /** The chosen file, or a `{ name, size }` fixture. `null`/`undefined` renders the drop target. */
  file?: File | FileFieldFile | null;
  /** Fires with the chosen file, and with `null` when the operator removes it. */
  onChange?: (file: File | null) => void;
  /** Red border only — the message is the field's (`error`). */
  invalid?: boolean;
  disabled?: boolean;
  className?: string;
}

export function FileField({
  id,
  accept,
  file = null,
  onChange,
  invalid = false,
  disabled = false,
  className,
}: FileFieldProps) {
  const [focus, setFocus] = React.useState(false);
  const [over, setOver] = React.useState(false);

  const pick = (f: File | null | undefined) => {
    onChange?.(f ?? null);
  };

  const input = (
    <input
      id={id}
      type="file"
      accept={accept}
      disabled={disabled}
      aria-invalid={invalid || undefined}
      onFocus={() => setFocus(true)}
      onBlur={() => setFocus(false)}
      onChange={(e) => pick(e.target.files?.[0])}
      className={styles.input}
    />
  );

  if (file) {
    const bytes = "size" in file ? file.size : undefined;
    const size = bytes != null ? formatSize(bytes) : null;
    return (
      <div
        className={cn(
          styles.card,
          invalid ? styles.cardInvalid : focus && styles.cardFocus,
          disabled && styles.cardDisabled,
          className,
        )}
      >
        {/* Name and size on one line, separated by a middot: the size is a
            qualifier of the name, not a second fact needing its own row, so the
            card matches the height of every other control in the field column.
            The name truncates; the size never wraps. */}
        <span className={styles.fileInfo}>
          <span title={file.name} className={styles.fileName}>
            {file.name}
          </span>
          {size != null ? <span className={styles.fileSize}>&middot; {size}</span> : null}
        </span>
        <button
          type="button"
          className={styles.remove}
          aria-label={`Remove ${file.name}`}
          disabled={disabled}
          onClick={() => pick(null)}
        >
          <Glyph name="close" size={15} strokeWidth={1.8} />
        </button>
        {input}
      </div>
    );
  }

  return (
    <label
      htmlFor={id}
      className={cn(
        styles.target,
        over ? styles.targetOver : invalid && styles.targetInvalid,
        (focus || over) && !invalid && styles.targetFocus,
        disabled && styles.targetDisabled,
        className,
      )}
      onDragOver={(e) => {
        if (disabled) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        if (disabled) return;
        e.preventDefault();
        setOver(false);
        const f = e.dataTransfer?.files?.[0];
        if (f) pick(f);
      }}
    >
      <span aria-hidden="true" className={cn(styles.uploadIcon, disabled && styles.uploadIconDisabled)}>
        <Glyph name="upload" size={22} strokeWidth={1.6} />
      </span>
      <span className={cn(styles.targetText, disabled && styles.targetTextDisabled)}>
        Drop a file here, or browse
      </span>
      {input}
    </label>
  );
}
