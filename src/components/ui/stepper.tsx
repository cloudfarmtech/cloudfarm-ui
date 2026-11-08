"use client";

import * as React from "react";

import { Glyph } from "@/components/icons";
import type { HintTone } from "@/components/patterns/hint-tone";

// Step-progress indicator for create-resource wizards and multi-section forms.
// `current` is 0-based: steps before it are "done" (sienna check), the current
// step shows a filled ring, later steps a muted dot. Horizontal renders a
// top-of-card bar; vertical renders a connected right-rail (CreateShell's).
// Progress markers use the brand primary by design.
//
// `status` overrides done/active styling for that one step, using the shared
// `HintTone` severity vocabulary (hint-tone.ts): `"warning"` is an amber-toned
// dot with the triangle alert glyph + amber-toned label. `"error"` is a
// distinct, genuinely danger-toned tier, sharing the same triangle glyph per
// hint-tone.ts's own convention and differing only in color.

export interface StepperStep {
  id?: string | number;
  label: string;
  description?: string;
  status?: HintTone;
}

export interface StepperProps {
  steps: StepperStep[];
  current: number;
  orientation?: "vertical" | "horizontal";
  onStepClick?: (index: number) => void;
  style?: React.CSSProperties;
}

function CheckMark() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="var(--color-primary)"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

function AlertMarker({ tone }: { tone: "warning" | "error" }) {
  return (
    <span
      style={{
        width: 16,
        height: 16,
        borderRadius: "var(--radius-full)",
        background: tone === "error" ? "var(--color-danger)" : "var(--color-warning)",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        color: "var(--color-on-primary)",
        flexShrink: 0,
      }}
    >
      <Glyph name="alert" size={11} strokeWidth={2.2} />
    </span>
  );
}

function Marker({ index, current, status }: { index: number; current: number; status?: HintTone }) {
  if (status === "warning" || status === "error") return <AlertMarker tone={status} />;
  if (index < current) return <CheckMark />;
  if (index === current) {
    return (
      <span
        style={{
          width: 16,
          height: 16,
          borderRadius: "var(--radius-full)",
          border: "2px solid var(--color-primary)",
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          boxSizing: "border-box",
        }}
      >
        <span
          style={{
            width: 6,
            height: 6,
            borderRadius: "var(--radius-full)",
            background: "var(--color-primary)",
          }}
        />
      </span>
    );
  }
  return (
    <span
      style={{
        width: 9,
        height: 9,
        borderRadius: "var(--radius-full)",
        background: "var(--color-disabled)",
      }}
    />
  );
}

export function Stepper({
  steps,
  current,
  orientation = "vertical",
  onStepClick,
  style,
}: StepperProps) {
  const last = steps.length - 1;

  const stepButton = (i: number, done: boolean, active: boolean, label: string, status?: HintTone) => (
    <button
      type="button"
      onClick={onStepClick ? () => onStepClick(i) : undefined}
      disabled={!onStepClick}
      aria-label={
        label +
        (status === "warning" || status === "error"
          ? ` (${status})`
          : done
            ? " (completed)"
            : active
              ? " (current)"
              : "")
      }
      style={{
        width: 18,
        height: 18,
        padding: 0,
        border: "none",
        background: "none",
        cursor: onStepClick ? "pointer" : "default",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
    >
      <Marker index={i} current={current} status={status} />
    </button>
  );

  if (orientation === "horizontal") {
    return (
      <ul style={{ display: "flex", alignItems: "flex-start", listStyle: "none", margin: 0, padding: 0, ...style }}>
        {steps.map((step, i) => {
          const done = i < current;
          const active = i === current;
          const id = step.id != null ? step.id : i;
          return (
            <React.Fragment key={id}>
              <li
                aria-current={active ? "step" : undefined}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  flex: 1,
                  minWidth: 0,
                }}
              >
                {stepButton(i, done, active, step.label, step.status)}
                <div
                  style={{
                    marginTop: 8,
                    textAlign: "center",
                    fontFamily: "var(--font-heading)",
                    fontWeight: active ? 600 : done ? 500 : 400,
                    fontSize: 13,
                    lineHeight: 1.3,
                    color:
                      step.status === "error"
                        ? "var(--color-danger-fg)"
                        : step.status === "warning"
                          ? "var(--color-warning-fg)"
                          : active
                            ? "var(--color-primary)"
                            : done
                              ? "var(--text-heading)"
                              : "var(--text-muted)",
                  }}
                >
                  {step.label}
                </div>
                {step.description ? (
                  <div
                    style={{
                      marginTop: 2,
                      fontSize: 11,
                      color: "var(--text-muted)",
                      textAlign: "center",
                      lineHeight: 1.3,
                    }}
                  >
                    {step.description}
                  </div>
                ) : null}
              </li>
              {i < last ? (
                // Purely visual rail between two steps. It is an <li> because a
                // <ul> may only contain list items, and aria-hidden so it is
                // never announced as a step of its own.
                <li
                  aria-hidden="true"
                  style={{
                    display: "block",
                    flex: 0,
                    flexBasis: 40,
                    height: 2,
                    minWidth: 24,
                    margin: "8px 0 0",
                    borderRadius: 1,
                    background: done ? "var(--color-primary)" : "var(--border-subtle)",
                  }}
                />
              ) : null}
            </React.Fragment>
          );
        })}
      </ul>
    );
  }

  // Vertical rail: ONE button per step (marker + line + label together) — not
  // two separate focusable controls for the same action. The marker is a
  // decorative (aria-hidden) visual inside the single step button, so a step
  // never has two identically-named accessible controls.
  return (
    <nav aria-label="Steps" style={{ display: "flex", flexDirection: "column", ...style }}>
      {steps.map((step, i) => {
        const done = i < current;
        const active = i === current;
        const id = step.id != null ? step.id : i;
        return (
          <button
            key={id}
            type="button"
            onClick={onStepClick ? () => onStepClick(i) : undefined}
            disabled={!onStepClick}
            aria-current={active ? "step" : undefined}
            style={{
              display: "flex",
              gap: 14,
              textAlign: "left",
              border: "none",
              background: "none",
              cursor: onStepClick ? "pointer" : "default",
              padding: 0,
              width: "100%",
            }}
          >
            <span
              aria-hidden="true"
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                flexShrink: 0,
                width: 18,
              }}
            >
              <Marker index={i} current={current} status={step.status} />
              {i < last ? (
                <span
                  style={{
                    flex: 1,
                    width: 2,
                    minHeight: 38,
                    margin: "5px 0",
                    borderRadius: 1,
                    background: done ? "var(--color-primary)" : "var(--border-subtle)",
                  }}
                />
              ) : null}
            </span>
            <span
              style={{
                display: "block",
                padding: i < last ? "0 0 36px" : "0",
                flex: 1,
                minWidth: 0,
              }}
            >
              <span
                style={{
                  display: "block",
                  fontFamily: "var(--font-heading)",
                  fontWeight: 600,
                  fontSize: 14,
                  color:
                    step.status === "error"
                      ? "var(--color-danger-fg)"
                      : step.status === "warning"
                        ? "var(--color-warning-fg)"
                        : active
                          ? "var(--color-primary)"
                          : done
                            ? "var(--text-heading)"
                            : "var(--text-body)",
                }}
              >
                {step.label}
              </span>
              {step.description ? (
                <span style={{ display: "block", marginTop: 2, fontSize: 12, color: "var(--text-muted)", lineHeight: 1.4 }}>
                  {step.description}
                </span>
              ) : null}
            </span>
          </button>
        );
      })}
    </nav>
  );
}
