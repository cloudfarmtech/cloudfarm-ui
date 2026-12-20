"use client";

import * as React from "react";

import { Combobox } from "@/components/ui/combobox";
import type { PanelState } from "@/lib/async-state";

import { PickerState } from "./PickerState";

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
