import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { RuleCountCell } from "./security-group-cells";
import type { SecurityGroupRuleLite } from "./security-group-config";

const RULE: SecurityGroupRuleLite = {
  direction: "ingress",
  ether: "IPv4",
  protocol: "TCP",
  ports: "80",
  remote: "Any",
};

// The Rule Count Badge renders at the md step (4px 10px / 0.75rem).
describe("RuleCountCell — Badge size", () => {
  it("renders a non-zero count Badge at the md step", () => {
    const { container } = render(<RuleCountCell rules={[RULE]} />);
    const badge = container.querySelector("span[class*='rounded-full']")!;
    expect(badge.textContent).toBe("1");
    expect(badge.className).toContain("px-[10px]");
    expect(badge.className).toContain("py-[4px]");
    expect(badge.className).not.toContain("px-[9px]");
    expect(badge.className).not.toContain("py-[3px]");
  });
});
