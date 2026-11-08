import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { CountCell, RouterAdminStateCell } from "./router-cells";

// The shared attribute/status-tag Badge role, including list-cell counts,
// renders at the sm step (2px 8px / 0.6875rem).
describe("CountCell — Badge size", () => {
  it("renders a non-zero count Badge at the sm step", () => {
    const { container } = render(<CountCell count={3} />);
    const badge = container.querySelector("span")!;
    expect(badge.textContent).toBe("3");
    expect(badge.className).toContain("px-2");
    expect(badge.className).toContain("py-[2px]");
    expect(badge.className).not.toContain("px-[10px]");
    expect(badge.className).not.toContain("py-[4px]");
  });
});

// RouterAdminStateCell: plain Enabled/Disabled text — `admin_state_up` is
// operator-set, so it never renders as a status dot, matching the router
// detail view.
describe("RouterAdminStateCell", () => {
  it("renders Enabled as plain text — no dot", () => {
    const { container } = render(<RouterAdminStateCell up={true} />);
    expect(container.textContent).toBe("Enabled");
    expect(container.querySelector("svg")).toBeNull();
    expect(container.querySelector('[class*="dot"]')).toBeNull();
  });

  it("renders Disabled as plain text — no dot", () => {
    const { container } = render(<RouterAdminStateCell up={false} />);
    expect(container.textContent).toBe("Disabled");
    expect(container.querySelector("svg")).toBeNull();
    expect(container.querySelector('[class*="dot"]')).toBeNull();
  });
});
