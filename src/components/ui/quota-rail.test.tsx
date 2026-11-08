import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";

import { QuotaRail } from "./quota-rail";

/**
 * The rail's whole contract is that pressure is derived here, from the same
 * pair it prints — so a call site cannot hand it a colour that contradicts its
 * own numbers. These assert the thresholds and that the
 * printed figure and the fill always describe one ratio.
 */

function fill(): HTMLElement {
  const bar = screen.getByRole("progressbar");
  return bar.firstElementChild as HTMLElement;
}

describe("QuotaRail", () => {
  it("is informational below 80% of the limit", () => {
    render(<QuotaRail label="Instances" used={7} limit={20} />);
    expect(fill().style.background).toContain("--color-info");
  });

  it("warns above 80%", () => {
    render(<QuotaRail label="vCPU" used={68} limit={80} />);
    expect(fill().style.background).toContain("--color-warning");
  });

  it("reads danger above 95%", () => {
    render(<QuotaRail label="Floating IPs" used={5} limit={5} />);
    expect(fill().style.background).toContain("--color-danger");
  });

  it("treats exactly 80% as still informational — the threshold is above, not at", () => {
    render(<QuotaRail label="Ports" used={40} limit={50} />);
    expect(fill().style.background).toContain("--color-info");
  });

  it("prints used / limit when no meta is given", () => {
    render(<QuotaRail label="Volumes" used={4} limit={20} />);
    expect(screen.getByText("4 / 20")).toBeInTheDocument();
  });

  it("prints a unit-carrying meta verbatim", () => {
    render(<QuotaRail label="Storage" used={320} limit={2048} meta="320 / 2048 GB" />);
    expect(screen.getByText("320 / 2048 GB")).toBeInTheDocument();
  });

  it("exposes the pair to assistive technology, with the printed text as the value", () => {
    render(<QuotaRail label="RAM" used={98304} limit={262144} meta="96 / 256 GB" />);
    const bar = screen.getByRole("progressbar", { name: "RAM" });
    expect(bar).toHaveAttribute("aria-valuenow", "98304");
    expect(bar).toHaveAttribute("aria-valuemax", "262144");
    expect(bar).toHaveAttribute("aria-valuetext", "96 / 256 GB");
  });

  it("renders an empty rail for a zero limit rather than dividing by zero", () => {
    render(<QuotaRail label="Nothing" used={3} limit={0} />);
    expect(fill().style.width).toBe("0%");
  });

  it("clamps an over-quota value at a full rail", () => {
    render(<QuotaRail label="Over" used={30} limit={20} />);
    expect(fill().style.width).toBe("100%");
  });

  it("has no tone prop — the rail cannot be told to contradict its numbers", () => {
    // A tone passed as an unknown prop must not reach the fill's colour.
    render(
      // @ts-expect-error deliberately probing the absent escape hatch
      <QuotaRail label="Instances" used={7} limit={20} tone="danger" />,
    );
    expect(fill().style.background).toContain("--color-info");
  });
});
