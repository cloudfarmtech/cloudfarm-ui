"use client";

/**
 * PasswordField — password ENTRY: a value the USER chooses, masked with a
 * reveal toggle.
 *
 * It is the third member of the secret family and the only editable one:
 *
 *   SecretField   — a system-generated secret shown AT REST (reveal + copy)
 *   SecretReveal  — a system-generated secret shown ONCE
 *   PasswordField — a secret the user TYPES                    ← this file
 *
 * Contract rules, each load-bearing:
 *
 *  - Masked by default with a reveal toggle, and **no confirm field**. Reveal
 *    IS the confirm: the user reads back exactly what they typed, so a second
 *    field would only add a way to fail. Do not add one.
 *  - `autoComplete="new-password"` + `spellCheck={false}`, and no `name`, so
 *    the browser never files the value as an existing credential.
 *  - The value is never echoed anywhere else — no summary row, no review line,
 *    no toast, no log — and callers must not hold it in state that outlives the
 *    form. The create flow clears it on submit.
 *
 * Composition: the protected `Input` primitive plus the shared reveal glyph pair
 * (`EyeIcon`/`EyeOffIcon`, the same pair `SecretField` uses, so reveal reads
 * identically system-wide). The button is overlaid rather than the input being
 * redrawn, so every Input state — focus ring, invalid border, disabled fill —
 * is inherited untouched.
 */

import * as React from "react";

import { Input } from "@/components/ui/input";
import { IconButton } from "@/components/ui/icon-button";
import { EyeIcon, EyeOffIcon } from "@/components/icons";
import { cn } from "@/lib/utils";

export interface PasswordFieldProps {
  id?: string;
  /** Controlled value. Hold it in form state ONLY — never anywhere that
   *  outlives the form. */
  value: string;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  placeholder?: string;
  /** Red border. The message itself is rendered by the surrounding FormField,
   *  matching how every other create-surface control reports validation. */
  invalid?: boolean;
  required?: boolean;
  disabled?: boolean;
  /** Show the reveal toggle. `false` = permanently masked. @default true */
  revealable?: boolean;
  /** Accessible name used by the toggle ("Show password" / "Hide password").
   *  Override only when a screen has more than one password on it. */
  label?: string;
  className?: string;
  /** Forwarded to the input. `FormField` clones its child with this to point at
   *  the hint/error it renders; because this component takes a closed prop list
   *  rather than spreading the rest, the prop must be declared explicitly or it
   *  is dropped and the message reaches no screen reader. Accepting it lets the
   *  pattern's own wiring land on the real control. */
  "aria-describedby"?: string;
}

export function PasswordField({
  id,
  value,
  onChange,
  placeholder,
  invalid = false,
  required = false,
  disabled = false,
  revealable = true,
  label = "password",
  className,
  "aria-describedby": ariaDescribedBy,
}: PasswordFieldProps) {
  const [revealed, setRevealed] = React.useState(false);
  // A disabled field never reveals: the toggle is unreachable, so leaving the
  // value in plain text would strand it visible.
  const shown = revealable && revealed && !disabled;

  return (
    <div className={cn("cf-field-shell relative", className)}>
      <Input
        id={id}
        type={shown ? "text" : "password"}
        value={value}
        onChange={onChange}
        placeholder={placeholder}
        required={required}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        aria-describedby={ariaDescribedBy}
        autoComplete="new-password"
        spellCheck={false}
        className={revealable ? "pr-11" : undefined}
      />
      {revealable ? (
        <span className="absolute inset-y-0 right-1 flex items-center">
          <IconButton
            variant="ghost"
            size="sm"
            disabled={disabled}
            label={shown ? `Hide ${label}` : `Show ${label}`}
            onClick={() => setRevealed((r) => !r)}
          >
            {shown ? (
              <EyeOffIcon size={16} strokeWidth={1.7} />
            ) : (
              <EyeIcon size={16} strokeWidth={1.7} />
            )}
          </IconButton>
        </span>
      ) : null}
    </div>
  );
}
