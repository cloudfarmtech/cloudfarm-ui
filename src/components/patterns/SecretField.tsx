"use client";

// SecretField — a secret shown AT REST: masked by default with a reveal (eye)
// toggle and a copy control. The honest counterpart to SecretReveal — use this
// for any value the backend returns on every fetch (EC2 access/secret keys —
// Keystone OS-EC2 `blob`) where the one-time modal's "shown once / can't be
// recovered" framing would be actively false.
//
// Deliberately has NO acknowledge interlock and NO irreversibility warning —
// that visual language belongs only to SecretReveal, so the two never blur. The
// value can be revealed and hidden repeatedly; copy works whether masked or not.
// When `revealable=false` the value is always shown (the access key isn't secret).
// Dimensional values live in the CSS module, glyphs come from the icon home (one
// glyph per concept), clipboard from src/lib/clipboard.ts.
import * as React from "react";

import { CheckIcon, CopyIcon, EyeIcon, EyeOffIcon } from "@/components/icons";
import { useCopyFeedback } from "@/hooks/use-copy-feedback";

import styles from "./SecretField.module.css";

export interface SecretFieldProps {
  /** The secret string. Copied verbatim whether masked or not. */
  value: string;
  /** Optional uppercase label above the field (e.g. "Access key", "Secret key"). */
  label?: React.ReactNode;
  /**
   * What the reveal/copy controls call the value in their accessible names
   * ("Copy payload", "Reveal payload"), when no visible `label` supplies it.
   *
   * Needed wherever the surrounding surface already names the field — a
   * section heading that reads "Payload" makes a PAYLOAD caption inside it
   * lexical noise, but dropping the caption would otherwise leave the buttons
   * announcing the generic "Copy value" to a screen reader. A string `label`
   * still wins when both are given.
   */
  valueName?: string;
  /** Controlled masked state. Pair with `onReveal`. Omit for uncontrolled. */
  masked?: boolean;
  /** Uncontrolled initial masked state. @default true */
  defaultMasked?: boolean;
  /** Show the eye reveal toggle. When false the value is always shown. @default true */
  revealable?: boolean;
  /** Show the copy control. @default true */
  copyable?: boolean;
  /** Dot count rendered while masked (fixed, so value length isn't leaked). @default 20 */
  maskLength?: number;
  /** Truncate the revealed value to one line with ellipsis (table-cell use). @default false */
  truncate?: boolean;
  /**
   * Keep the value's OWN line breaks (`white-space: pre-wrap`) and cap the
   * field's height, scrolling past it — for material that is genuinely
   * multi-line, such as a PEM key or certificate pasted into a Barbican
   * secret. The default collapses newlines, which is right for a single-token
   * secret (an EC2 key) and actively wrong for a PEM: the copy would still be
   * verbatim, but the operator could not read what they were about to copy.
   *
   * Ignored while masked — the mask is a fixed dot run with no line breaks of
   * its own, and letting it inherit the taller box would leak the value's
   * line count, which is exactly what `maskLength` exists to hide.
   */
  multiline?: boolean;
  /** Scroll cap for a `multiline` value, px. Ignored otherwise. @default 220 */
  maxHeight?: number;
  /** Mono value font size — a CSS size value (token or px). @default var(--fs-value-mono) */
  monoSize?: number | string;
  /**
   * Stretch the field to its parent's width instead of hugging the value.
   *
   * The default hug is what a TABLE CELL needs (the EC2 credentials rows,
   * where a stretched box would draw a full-column slab around a short key).
   * A field that IS a section's whole content needs the opposite: hugging
   * leaves it as a short box floating in a wide accordion body, and a masked
   * one hugs a fixed dot run, so its width would not even relate to the value
   * underneath. Same prop, same meaning, as `SegmentedControl`'s.
   */
  fullWidth?: boolean;
  /** Fires on toggle with the new revealed state (true = now visible). */
  onReveal?: (revealed: boolean) => void;
  style?: React.CSSProperties;
}

/** Small square icon button with an Info-blue keyboard focus ring (never brand). */
function FieldButton({
  onClick,
  label,
  active,
  children,
}: {
  onClick: () => void;
  label: string;
  active?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-pressed={active}
      title={label}
      className={styles.button}
      data-active={active ? "" : undefined}
    >
      {children}
    </button>
  );
}

export function SecretField({
  value,
  label,
  valueName,
  masked: maskedProp,
  defaultMasked = true,
  revealable = true,
  copyable = true,
  maskLength = 20,
  truncate = false,
  multiline = false,
  maxHeight = 220,
  monoSize = "var(--fs-value-mono)",
  fullWidth = false,
  onReveal,
  style,
}: SecretFieldProps) {
  const controlled = maskedProp !== undefined;
  const [internal, setInternal] = React.useState(defaultMasked);
  const masked = revealable ? (controlled ? maskedProp : internal) : false;
  const { copied, copy: copyValue } = useCopyFeedback();

  const toggle = () => {
    if (!controlled) setInternal(!masked);
    onReveal?.(masked); // masked now → revealed after the toggle
  };
  const copy = () => void copyValue(value);

  const showMultiline = multiline && !masked;
  const EyeGlyph = masked ? EyeIcon : EyeOffIcon;
  const labelText = typeof label === "string" ? label : (valueName ?? "value");

  return (
    <div className={styles.root} data-full={fullWidth ? "" : undefined} style={style}>
      {label ? <span className={styles.label}>{label}</span> : null}
      <div className={styles.field} data-multiline={showMultiline ? "" : undefined}>
        <span
          className={styles.value}
          title={!masked && truncate ? value : undefined}
          data-masked={masked ? "" : undefined}
          data-truncate={truncate ? "" : undefined}
          data-multiline={showMultiline ? "" : undefined}
          style={{ fontSize: monoSize, maxHeight: showMultiline ? maxHeight : undefined }}
        >
          {masked ? "•".repeat(maskLength) : value}
        </span>
        {revealable ? (
          <FieldButton
            onClick={toggle}
            active={!masked}
            label={`${masked ? "Reveal" : "Hide"} ${labelText}`}
          >
            <EyeGlyph size={16} strokeWidth={1.7} />
          </FieldButton>
        ) : null}
        {copyable ? (
          <FieldButton onClick={copy} label={copied ? "Copied" : `Copy ${labelText}`}>
            {copied ? (
              <CheckIcon size={15} strokeWidth={2.2} />
            ) : (
              <CopyIcon size={15} strokeWidth={1.7} />
            )}
          </FieldButton>
        ) : null}
      </div>
    </div>
  );
}
