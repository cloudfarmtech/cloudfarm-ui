import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { StatusIndicator } from "./status-indicator";

/**
 * Action-required renders as a WARNING DOT + label, never an amber pill /
 * icon-in-chip. The warning-dot path carries the operator note beside the
 * label.
 */
describe("StatusIndicator — warning (action-required) renders a dot + note, not a pill", () => {
  it("renders the warning dot, the label, and the note — never the amber pill / glyph", () => {
    const { container } = render(
      <StatusIndicator kind="warning" label="Action required" note="Verify or revert the resize" size="md" />,
    );
    expect(container.querySelector('[class*="dotWarning"]')).not.toBeNull();
    // No amber pill (alertBadge) and no icon.
    expect(container.querySelector('[class*="alertBadge"]')).toBeNull();
    expect(container.querySelector('[class*="alertIcon"]')).toBeNull();
    expect(container.querySelector("svg")).toBeNull();
    // Label + note render as a single run: "label · note".
    expect(container.textContent).toContain("Action required · Verify or revert the resize");
  });

  it("renders just the label when no note is supplied", () => {
    const { container } = render(<StatusIndicator kind="warning" label="Paused" size="md" />);
    expect(container.querySelector('[class*="dotWarning"]')).not.toBeNull();
    expect(container.textContent).toContain("Paused");
    expect(container.textContent).not.toContain("·");
  });
});

describe("StatusIndicator — neutral renders the grey dot", () => {
  it("neutral ⇒ dotNeutral, no spinner, no success dot", () => {
    const { container } = render(<StatusIndicator kind="neutral" label="frobnicated" size="sm" />);
    expect(container.querySelector('[class*="dotNeutral"]')).not.toBeNull();
    expect(container.querySelector('[class*="spinner"]')).toBeNull();
    expect(container.querySelector('[class*="dotSuccess"]')).toBeNull();
    expect(container.textContent).toContain("frobnicated");
  });
});

/**
 * The unrecognized/raw-status branch is deliberately distinct: `--font-mono` /
 * `--fw-medium`, against the default `--font-heading` / `--fw-semibold`
 * dot-and-label recipe. `raw` is the app-side signal for it.
 */
describe("StatusIndicator — raw (unrecognized status) branch", () => {
  it("raw ⇒ mono class present on the dot path", () => {
    const { container } = render(
      <StatusIndicator kind="neutral" label="SOME_UNMAPPED_STATE" size="sm" raw />,
    );
    expect(container.querySelector('[class*="raw"]')).not.toBeNull();
    expect(container.textContent).toContain("SOME_UNMAPPED_STATE");
  });

  it("raw ⇒ mono class also present on the progress (spinner) path", () => {
    const { container } = render(
      <StatusIndicator kind="progress" label="SOME_UNMAPPED_STATE" size="sm" raw />,
    );
    expect(container.querySelector('[class*="spinner"]')).not.toBeNull();
    expect(container.querySelector('[class*="raw"]')).not.toBeNull();
  });

  it("omitting raw (default false) keeps the resolved-label heading treatment", () => {
    const { container } = render(<StatusIndicator kind="neutral" label="Off" size="sm" />);
    expect(container.querySelector('[class*="raw"]')).toBeNull();
  });
});
