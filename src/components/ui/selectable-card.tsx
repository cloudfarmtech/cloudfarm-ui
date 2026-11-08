"use client";

import * as React from "react";

// Large clickable option row: a control (Checkbox for multi-select, a radio dot
// for single-select) + optional bare icon, a title and a monospace description,
// inside a bordered card. The whole card is the hit target. Selected state uses
// the Info blue (matching the control; docs/UI-CONVENTIONS.md, "Focus and selection") —
// never the brand primary.

export interface SelectableCardProps {
  selected?: boolean;
  onToggle?: () => void;
  /** Optional leading icon node (rendered bare — no filled chip). */
  icon?: React.ReactNode;
  title?: React.ReactNode;
  /** Secondary monospace line (CIDR, fingerprint, etc). */
  description?: React.ReactNode;
  /** Multi-select (Checkbox, default) vs single-select (radio). */
  multi?: boolean;
  disabled?: boolean;
  name?: string;
  value?: string;
  /** Accessible name for the control when `title` is a styled ReactNode. */
  "aria-label"?: string;
  style?: React.CSSProperties;
}

// Visual-only checkbox. The card owns the interactive semantics
// (role="checkbox", aria-checked, tabIndex, key handlers); this is
// presentational so there is no nested interactive control. Checked fill uses
// Info-blue (docs/UI-CONVENTIONS.md, "Focus and selection"), never primary.
//
// Geometry follows `ui/checkbox.tsx` — 20 square (`size-5`), `--radius-sm`,
// 1px border, a 12 tick — so the same control is the same size whether a screen
// reaches for the primitive or for a card. Do NOT "correct" it to 18.
//
// The sibling `RadioDot` stays 18 on purpose: it follows `ui/radio-group.tsx`,
// which is 18. Checkbox and radio are different sizes; that split lives
// between the two PRIMITIVES, and this card mirrors whichever one it is
// drawing.
function CheckBox({
  selected,
  disabled,
}: {
  selected: boolean;
  disabled?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      style={{
        width: 20,
        height: 20,
        flexShrink: 0,
        borderRadius: "var(--radius-sm)",
        border:
          "1px solid " +
          (selected ? "var(--color-info)" : "var(--border-strong)"),
        background: selected ? "var(--color-info)" : "var(--color-surface)",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        opacity: disabled ? 0.5 : 1,
      }}
    >
      {selected ? (
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
          <path
            d="M2.5 6.2 5 8.5 9.5 3.5"
            stroke="var(--color-on-primary)"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      ) : null}
    </span>
  );
}

function RadioDot({ selected }: { selected: boolean }) {
  return (
    <span
      aria-hidden="true"
      style={{
        width: 18,
        height: 18,
        flexShrink: 0,
        borderRadius: "var(--radius-full)",
        border: "1px solid " + (selected ? "var(--color-info)" : "var(--border-strong)"),
        // Selected FILLS the control and puts a light dot on it (fill and border
        // `--color-info`, dot `--color-on-primary`), matching the radio
        // primitive; a white box with a blue dot reads a full weight lighter at
        // the same size.
        background: selected ? "var(--color-info)" : "var(--color-surface)",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {selected ? (
        <span
          style={{
            width: 7,
            height: 7,
            borderRadius: "var(--radius-full)",
            background: "var(--color-on-primary)",
          }}
        />
      ) : null}
    </span>
  );
}

export function SelectableCard({
  selected = false,
  onToggle,
  icon,
  title,
  description,
  multi = true,
  disabled = false,
  value,
  style,
  "aria-label": ariaLabel,
}: SelectableCardProps) {
  const [hover, setHover] = React.useState(false);
  const [focus, setFocus] = React.useState(false);
  const interactive = !disabled;

  const accessibleName =
    ariaLabel ?? (typeof title === "string" ? title : value);

  const borderColor = selected
    ? "var(--color-info)"
    : hover && interactive
      ? "var(--border-strong)"
      : "var(--border-default)";
  const background = selected ? "var(--color-info-tint)" : "var(--color-surface)";

  const fire = () => {
    if (interactive && onToggle) onToggle();
  };

  return (
    <div
      role={multi ? "checkbox" : "radio"}
      aria-checked={selected}
      aria-label={accessibleName}
      aria-disabled={disabled || undefined}
      tabIndex={interactive ? 0 : -1}
      onClick={fire}
      onKeyDown={(e) => {
        if (interactive && (e.key === " " || e.key === "Enter")) {
          e.preventDefault();
          fire();
        }
      }}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setFocus(true)}
      onBlur={() => setFocus(false)}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 11,
        border: "1px solid " + borderColor,
        borderRadius: "var(--radius-md)",
        // Vertical padding is named at the tokens (--option-card-pad-y) so the
        // loading placeholder that stands in for a list of these cards reserves
        // the same box — see PickerSurface's `cards` shape.
        padding: "var(--option-card-pad-y) 14px",
        background,
        cursor: disabled ? "not-allowed" : "pointer",
        opacity: disabled ? 0.7 : 1,
        outline: "none",
        boxShadow: focus && interactive ? "var(--shadow-focus-ring)" : "none",
        transition:
          "border-color var(--dur-fast) var(--ease-standard), background var(--dur-fast) var(--ease-standard), box-shadow var(--dur-fast) var(--ease-standard)",
        ...style,
      }}
    >
      {/* control is presentational — the card owns the role/aria/keyboard toggle */}
      <span style={{ display: "inline-flex", flexShrink: 0, pointerEvents: "none" }}>
        {multi ? (
          <CheckBox selected={selected} disabled={disabled} />
        ) : (
          <RadioDot selected={selected} />
        )}
      </span>
      {icon ? (
        <span style={{ display: "inline-flex", flexShrink: 0, color: "var(--text-muted)" }}>
          {icon}
        </span>
      ) : null}
      <span style={{ flex: 1, minWidth: 0 }}>
        {title ? (
          <span
            style={{
              display: "block",
              fontFamily: "var(--font-heading)",
              fontWeight: "var(--fw-semibold)" as React.CSSProperties["fontWeight"],
              fontSize: "var(--fs-option-card-title)",
              color: "var(--text-heading)",
            }}
          >
            {title}
          </span>
        ) : null}
        {description ? (
          <span
            style={{
              display: "block",
              fontFamily: "var(--font-mono)",
              fontSize: "var(--fs-xs)",
              color: "var(--text-muted)",
              marginTop: 1,
            }}
          >
            {description}
          </span>
        ) : null}
      </span>
    </div>
  );
}
