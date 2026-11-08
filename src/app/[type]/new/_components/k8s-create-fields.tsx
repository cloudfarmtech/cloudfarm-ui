"use client";

/**
 * k8s-create-fields.tsx — pure, prop-only leaf helpers for the Kubernetes
 * (Magnum) cluster create screen.
 *
 * Each export takes everything via props/args and closes over no
 * K8sCreateClient state.
 */

import { useId } from "react";

import { Select } from "@/components/ui/select";
import { Glyph } from "@/components/icons";
import { FormField } from "@/components/patterns/FormField";

import { PickerSurface } from "./PickerSurface";
import type { PickerState } from "./create-stubs";

export function pickerStateOf(isLoading: boolean, isError: boolean, count: number): PickerState {
  if (isError) return "error";
  if (isLoading) return "loading";
  if (count === 0) return "empty";
  return "ready";
}

/* --------------------------------- helpers -------------------------------- */

/** Boxed note — three tones (info / warn / muted): info-tint + info glyph,
 *  warning-tint + alert triangle, surface-muted + info glyph. */
export function Note({ children, tone = "info" }: { children: React.ReactNode; tone?: "info" | "warn" | "muted" }) {
  const bg =
    tone === "muted" ? "var(--color-surface-muted)" : tone === "warn" ? "var(--color-warning-tint)" : "var(--color-info-tint)";
  const border =
    tone === "muted" ? "var(--border-subtle)" : tone === "warn" ? "var(--color-warning)" : "var(--color-info-muted)";
  const iconColor =
    tone === "muted" ? "var(--text-muted)" : tone === "warn" ? "var(--color-warning-fg)" : "var(--color-info-strong)";
  const textColor = tone === "muted" ? "var(--text-muted)" : "var(--text-body)";
  return (
    <div
      style={{
        display: "flex",
        alignItems: "flex-start",
        gap: 9,
        paddingBlock: 11,
        paddingInline: 14,
        borderRadius: "var(--radius-md)",
        background: bg,
        borderWidth: 1,
        borderStyle: "solid",
        borderColor: border,
      }}
    >
      <span style={{ display: "inline-flex", flexShrink: 0, color: iconColor, marginTop: 1 }}>
        <Glyph name={tone === "warn" ? "alert" : "info"} size={16} strokeWidth={1.7} />
      </span>
      <div style={{ fontFamily: "var(--font-body)", fontSize: 13, color: textColor, lineHeight: 1.5 }}>{children}</div>
    </div>
  );
}

/** Bare Select with a label — for the value≠label selects (version, flavors,
 *  network/subnet, extra network, LB provider, boot/etcd type) the string-only
 *  `SelectField` can't express. Optionally wrapped in a PickerSurface. */
export function LabeledSelect({
  label,
  value,
  onChange,
  required,
  children,
  pickerState,
  onRetry,
  ariaLabel,
  error,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  required?: boolean;
  children: React.ReactNode;
  pickerState?: PickerState;
  onRetry?: () => void;
  ariaLabel?: string;
  /** Validation message. FormField wires `aria-invalid`/`aria-describedby`/
   *  `role="alert"` from it — a select whose value is refused must be marked
   *  like any other control. */
  error?: string;
}) {
  const id = useId();
  // The a11y wiring is set HERE rather than left to FormField's cloneElement:
  // with a `pickerState` the child FormField sees is `PickerSurface`, which
  // renders its own markup and drops any prop cloned onto it — the select would
  // carry the message's id in neither branch. `${id}-error` is FormField's own
  // derived id for the message it renders from `error`.
  const select = (
    <Select
      id={id}
      aria-label={ariaLabel ?? label}
      aria-invalid={error ? true : undefined}
      aria-describedby={error ? `${id}-error` : undefined}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {children}
    </Select>
  );
  return (
    <FormField legacyCreateSpacing label={label} htmlFor={id} required={required} error={error}>
      {pickerState ? (
        <PickerSurface state={pickerState} onRetry={onRetry}>
          {select}
        </PickerSurface>
      ) : (
        select
      )}
    </FormField>
  );
}
