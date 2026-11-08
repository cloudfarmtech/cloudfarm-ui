import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { LbCountCell } from "./load-balancer-config";

// The shared attribute/status-tag Badge role, including list-cell counts,
// renders at the design-system sm step (2px 8px / 0.6875rem).
describe("LbCountCell — Badge size", () => {
  it("renders a non-zero count Badge at the DS sm step", () => {
    const { container } = render(<LbCountCell count={2} />);
    const badge = container.querySelector("span")!;
    expect(badge.textContent).toBe("2");
    expect(badge.className).toContain("px-2");
    expect(badge.className).toContain("py-[2px]");
    expect(badge.className).not.toContain("px-[10px]");
    expect(badge.className).not.toContain("py-[4px]");
  });
});
