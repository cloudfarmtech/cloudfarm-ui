import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi } from "vitest";

import { SettingsSectionCard, type SettingsSectionCardState } from "./SettingsSectionCard";

/**
 * The pattern contract for a Settings section's card — ONE test file, not one
 * per consumer (CONTRIBUTING.md, "Verification"). Application Credentials and
 * EC2 Credentials both render these three slots; what is asserted here covers
 * both, plus the two things a consumer cannot see: that exactly one state
 * renders at a time, and that the loading state carries the `skelRow` class
 * `e2e/settings.spec.ts` waits on for both surfaces.
 */

function renderCard(state: SettingsSectionCardState, onRetry = vi.fn()) {
  const utils = render(
    <SettingsSectionCard
      state={state}
      skeletonBars={["bar-a", "bar-b"]}
      errorTitle="Couldn’t load widgets"
      errorBody="The identity service is unavailable. Retry in a moment."
      onRetry={onRetry}
      emptyGlyph="ec2"
      emptyTitle="No widgets yet"
      emptyBody="Create one to get started."
      emptyAction={<button type="button">Create widget</button>}
    >
      <table>
        <tbody>
          <tr>
            <td>a widget</td>
          </tr>
        </tbody>
      </table>
    </SettingsSectionCard>,
  );
  return { ...utils, onRetry };
}

describe("SettingsSectionCard", () => {
  it("draws the settled collection inside the card", () => {
    renderCard("ready");
    expect(screen.getByText("a widget")).toBeInTheDocument();
    expect(screen.queryByText("No widgets yet")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  });

  it("draws one skeleton bar per caller class, and keeps the `skelRow` hook", () => {
    // The bar WIDTHS are the section's (its own columns); the shimmer is the
    // pattern's. Three rows by default.
    const { container } = renderCard("loading");
    const rows = container.querySelectorAll('[class*="skelRow"]');
    expect(rows).toHaveLength(3);
    expect(rows[0]!.querySelectorAll("span")).toHaveLength(2);
    expect(container.querySelectorAll(".bar-a")).toHaveLength(3);
    expect(screen.queryByText("a widget")).not.toBeInTheDocument();
  });

  it("names what failed, keeps the service out of it, and retries on demand", async () => {
    const { onRetry } = renderCard("error");
    expect(screen.getByRole("heading", { name: "Couldn’t load widgets" })).toBeInTheDocument();
    expect(
      screen.getByText("The identity service is unavailable. Retry in a moment."),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("a widget")).not.toBeInTheDocument();
  });

  it("carries the create action in the empty state — the only way out of it", () => {
    renderCard("empty");
    expect(screen.getByRole("heading", { name: "No widgets yet" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create widget" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
    expect(screen.queryByText("a widget")).not.toBeInTheDocument();
  });
});
