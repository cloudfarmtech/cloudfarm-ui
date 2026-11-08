/**
 * network-cells.test.tsx — cell renderers for the networks list.
 *
 * SubnetCountCell: every count, including zero, renders through the same
 * neutral mono count Badge. Zero is a count like any other: there is no bare
 * muted-text branch, no amber circle-alert affordance and no "No subnets —
 * instances can't get IPs" tooltip.
 *
 * AdminStateCell / PortSecurityCell: plain Enabled/Disabled text —
 * `admin_state_up` and `port_security_enabled` are operator-set, so neither
 * renders as a status dot, matching every detail page.
 */

import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";

import { AdminStateCell, PortSecurityCell, SubnetCountCell } from "./network-cells";

describe("AdminStateCell", () => {
  it("renders Enabled as plain text — no dot", () => {
    const { container } = render(<AdminStateCell up={true} />);
    expect(container.textContent).toBe("Enabled");
    expect(container.querySelector("svg")).toBeNull();
    expect(container.querySelector('[class*="dot"]')).toBeNull();
  });

  it("renders Disabled as plain text — no dot", () => {
    const { container } = render(<AdminStateCell up={false} />);
    expect(container.textContent).toBe("Disabled");
    expect(container.querySelector("svg")).toBeNull();
    expect(container.querySelector('[class*="dot"]')).toBeNull();
  });
});

describe("PortSecurityCell", () => {
  it("renders Enabled as plain text — no dot", () => {
    const { container } = render(<PortSecurityCell enabled={true} />);
    expect(container.textContent).toBe("Enabled");
    expect(container.querySelector("svg")).toBeNull();
  });

  it("renders Disabled as plain text — no dot", () => {
    const { container } = render(<PortSecurityCell enabled={false} />);
    expect(container.textContent).toBe("Disabled");
    expect(container.querySelector("svg")).toBeNull();
  });
});

describe("SubnetCountCell", () => {
  it("renders a zero count through the same neutral mono count Badge as any other count", () => {
    const { container } = render(<SubnetCountCell count={0} />);

    const badge = container.querySelector("span");
    expect(badge).not.toBeNull();
    expect(badge!.textContent).toBe("0");
    expect(badge!.className).toContain("bg-[var(--color-neutral-tint)]");
    expect(badge!.className).toContain("font-[family-name:var(--font-mono)]");

    // No invented amber affordance and no invented tooltip.
    expect(badge!.className).not.toContain("--color-warning-fg");
    expect(container.querySelector("svg")).toBeNull();
    expect(badge!.getAttribute("title")).toBeNull();
  });

  it("renders a non-zero count through the same neutral mono count Badge", () => {
    const { container } = render(<SubnetCountCell count={7} />);

    const badge = container.querySelector("span");
    expect(badge!.textContent).toBe("7");
    expect(badge!.className).toContain("bg-[var(--color-neutral-tint)]");
    expect(badge!.className).toContain("font-[family-name:var(--font-mono)]");
    expect(container.querySelector("svg")).toBeNull();
  });

  // The shared attribute/status-tag Badge role, including list-cell counts,
  // renders at the design-system sm step (2px 8px / 0.6875rem).
  it("renders the count Badge at the DS sm step", () => {
    const { container } = render(<SubnetCountCell count={7} />);
    const badge = container.querySelector("span")!;
    expect(badge.className).toContain("px-2");
    expect(badge.className).toContain("py-[2px]");
    expect(badge.className).not.toContain("px-[10px]");
    expect(badge.className).not.toContain("py-[4px]");
  });
});
