import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";

import { ProgressRail } from "./progress-rail";

describe("ProgressRail", () => {
  it("reports its position to assistive technology", () => {
    render(<ProgressRail value={42} aria-label="Uploading report.pdf" />);

    const rail = screen.getByRole("progressbar");
    expect(rail).toHaveAttribute("aria-valuenow", "42");
    expect(rail).toHaveAttribute("aria-valuemin", "0");
    expect(rail).toHaveAttribute("aria-valuemax", "100");
  });

  it("names the progressbar itself, from aria-label or the visible label", () => {
    const { rerender } = render(<ProgressRail value={42} aria-label="Uploading report.pdf" />);
    expect(screen.getByRole("progressbar", { name: "Uploading report.pdf" })).toBeInTheDocument();

    rerender(<ProgressRail value={42} label="report.pdf" />);
    expect(screen.getByRole("progressbar", { name: "report.pdf" })).toBeInTheDocument();
  });

  it("has NO position while indeterminate, rather than claiming zero", () => {
    // The request is away and no bytes are reported yet. Announcing "0%" would
    // state a measurement nobody has taken.
    render(<ProgressRail value={null} aria-label="Starting" />);

    expect(screen.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");
  });

  it("clamps out-of-range values instead of overflowing the track", () => {
    const { rerender } = render(<ProgressRail value={140} />);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "100");

    rerender(<ProgressRail value={-20} />);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");
  });

  it("keeps the fill it reached when the transfer failed", () => {
    // A transfer that stopped at 60% did not lose that 60%, and resetting the
    // bar would say it did.
    render(<ProgressRail value={60} tone="danger" />);

    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "60");
  });

  it("renders the label and the transferred-of-total figure", () => {
    render(<ProgressRail value={30} label="report.pdf" meta="512 MiB of 1.2 GiB" />);

    expect(screen.getByText("report.pdf")).toBeInTheDocument();
    expect(screen.getByText("512 MiB of 1.2 GiB")).toBeInTheDocument();
  });

  it("draws the rail alone when neither label nor meta is given", () => {
    render(<ProgressRail value={10} />);

    expect(screen.getByRole("progressbar")).toBeInTheDocument();
  });
});
