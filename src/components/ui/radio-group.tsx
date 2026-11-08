import * as React from "react";

import { cn } from "@/lib/utils";

// Radio group. Selected fill uses Info-blue (--color-info), not primary
// (docs/UI-CONVENTIONS.md, "Focus and selection").
// Single-select, controlled via `value` + `onChange(value)`.

export interface RadioOption {
  value: string;
  label: React.ReactNode;
  hint?: React.ReactNode;
  disabled?: boolean;
}

export interface RadioGroupProps {
  label?: React.ReactNode;
  /** Accessible name when there is no visible `label` (the field labels it). */
  "aria-label"?: string;
  name?: string;
  value?: string;
  onChange?: (value: string) => void;
  options: RadioOption[];
  orientation?: "vertical" | "horizontal";
  disabled?: boolean;
  className?: string;
}

export function RadioGroup({
  label,
  "aria-label": ariaLabel,
  name,
  value,
  onChange,
  options,
  orientation = "vertical",
  disabled = false,
  className,
}: RadioGroupProps) {
  const auto = React.useId();
  const groupName = name || auto;

  return (
    <div
      role="radiogroup"
      aria-label={typeof label === "string" ? label : ariaLabel}
      className={className}
    >
      {label ? (
        <div className="mb-[var(--space-3)] font-[family-name:var(--font-body)] text-[length:var(--fs-sm)] font-medium text-[var(--text-heading)]">
          {label}
        </div>
      ) : null}
      <div
        className={cn(
          "flex",
          orientation === "horizontal"
            ? "flex-row flex-wrap gap-[var(--space-6)]"
            : "flex-col gap-[var(--space-3)]",
        )}
      >
        {options.map((opt) => {
          const checked = value === opt.value;
          const isDisabled = disabled || opt.disabled;
          return (
            <label
              key={opt.value}
              htmlFor={`${groupName}-${opt.value}`}
              className={cn(
                "inline-flex gap-[var(--space-2)]",
                opt.hint ? "items-start" : "items-center",
                isDisabled ? "cursor-not-allowed opacity-50" : "cursor-pointer",
              )}
            >
              <span
                className={cn(
                  "relative inline-flex shrink-0",
                  // With a hint the label is top-aligned, so the control has to
                  // centre itself on the first line of the label rather than on
                  // its own box: a line-tall box, centred, does that at any
                  // font size.
                  opt.hint && "h-[calc(var(--fs-sm)*var(--lh-relaxed))] items-center",
                )}
              >
                <input
                  id={`${groupName}-${opt.value}`}
                  name={groupName}
                  type="radio"
                  value={opt.value}
                  checked={checked}
                  disabled={isDisabled}
                  onChange={() => onChange?.(opt.value)}
                  className="peer absolute inset-0 m-0 size-full cursor-[inherit] opacity-0"
                />
                <span
                  aria-hidden="true"
                  className={cn(
                    "inline-flex size-[18px] items-center justify-center rounded-[var(--radius-full)] border transition-colors",
                    checked
                      ? "border-[var(--color-info)] bg-[var(--color-info)]"
                      : "border-[var(--border-strong)] bg-card",
                    "peer-focus-visible:border-[var(--color-ring)] peer-focus-visible:ring-[3px] peer-focus-visible:ring-[var(--color-focus-ring)]",
                  )}
                >
                  {checked ? (
                    <span className="size-[7px] rounded-[var(--radius-full)] bg-[var(--color-on-primary)]" />
                  ) : null}
                </span>
              </span>
              <span className="flex flex-col gap-px">
                <span className="font-[family-name:var(--font-body)] text-[length:var(--fs-sm)] leading-[var(--lh-relaxed)] text-[var(--text-body)]">
                  {opt.label}
                </span>
                {opt.hint ? (
                  <span className="font-[family-name:var(--font-body)] text-[length:var(--fs-xs)] leading-[1.45] text-[var(--text-muted)]">
                    {opt.hint}
                  </span>
                ) : null}
              </span>
            </label>
          );
        })}
      </div>
    </div>
  );
}
