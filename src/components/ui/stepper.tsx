"use client";

import * as React from "react";

import { Glyph } from "@/components/icons";
import { hintToneIcon, type HintTone } from "@/components/patterns/hint-tone";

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

type AlertTone = Exclude<HintTone, "info">;

function isAlert(status?: HintTone): status is AlertTone {
  return status === "warning" || status === "error";
}

// Label ink: an alert tone wins, then active, then done, then the caller's idle ink.
function labelColor(status: HintTone | undefined, active: boolean, done: boolean, idle: string): string {
  if (status === "error") return "var(--color-danger-fg)";
  if (status === "warning") return "var(--color-warning-fg)";
  if (active) return "var(--color-primary)";
  if (done) return "var(--text-heading)";
  return idle;
}

function AlertMarker({ tone }: { tone: AlertTone }) {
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
      <Glyph name={hintToneIcon(tone)} size={11} strokeWidth={2.2} />
    </span>
  );
}

function Marker({ done, active, status }: { done: boolean; active: boolean; status?: HintTone }) {
  if (isAlert(status)) return <AlertMarker tone={status} />;
  if (done) return <CheckMark />;
  if (active) {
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

  const stepState = (step: StepperStep, i: number) => ({
    done: i < current,
    active: i === current,
    id: step.id ?? i,
  });

  const stepButton = (step: StepperStep, i: number) => {
    const { done, active } = stepState(step, i);
    return (
      <button
        type="button"
        onClick={() => onStepClick?.(i)}
        disabled={!onStepClick}
        aria-label={step.label + (isAlert(step.status) ? ` (${step.status})` : done ? " (completed)" : active ? " (current)" : "")}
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
        <Marker done={done} active={active} status={step.status} />
      </button>
    );
  };

  if (orientation === "horizontal") {
    return (
      <ul style={{ display: "flex", alignItems: "flex-start", listStyle: "none", margin: 0, padding: 0, ...style }}>
        {steps.map((step, i) => {
          const { done, active, id } = stepState(step, i);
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
                {stepButton(step, i)}
                <div
                  style={{
                    marginTop: 8,
                    textAlign: "center",
                    fontFamily: "var(--font-heading)",
                    fontWeight: active ? 600 : done ? 500 : 400,
                    fontSize: 13,
                    lineHeight: 1.3,
                    color: labelColor(step.status, active, done, "var(--text-muted)"),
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
        const { done, active, id } = stepState(step, i);
        return (
          <button
            key={id}
            type="button"
            onClick={() => onStepClick?.(i)}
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
              <Marker done={done} active={active} status={step.status} />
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
                  color: labelColor(step.status, active, done, "var(--text-body)"),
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
