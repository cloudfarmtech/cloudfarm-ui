/**
 * PortSecurityGroups.test.tsx — the empty state (no attached security groups /
 * system-managed port) goes through the one shared empty-row container
 * (SubResourceTable's `.emptyRow` — centered, padded, wrapping), never a
 * bespoke bare `<span>`.
 */
import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import userEvent from "@testing-library/user-event";

import { PortSecurityGroups } from "./PortSecurityGroups";
import subTableStyles from "@/components/patterns/SubResourceTable.module.css";
import type { SgSection } from "@/hooks/use-sg-rules";

describe("PortSecurityGroups — empty state", () => {
  it("renders the 'None.' empty line through the shared SubResourceTable emptyRow container", () => {
    render(<PortSecurityGroups sections={[]} phase="ready" onRetry={() => {}} systemManaged={false} />);
    const line = screen.getByText("None.");
    expect(line).toHaveClass(subTableStyles.emptyRow);
    expect(line.tagName).toBe("DIV");
  });

  it("renders the system-managed empty line through the same shared container", () => {
    render(<PortSecurityGroups sections={[]} phase="ready" onRetry={() => {}} systemManaged={true} />);
    const line = screen.getByText("System-managed: no security groups.");
    expect(line).toHaveClass(subTableStyles.emptyRow);
    expect(line.tagName).toBe("DIV");
  });

  // An Octavia/Trove group answers 404 to this project. The port HAS that group —
  // saying "None." would be a lie, and a retryable error would invite a retry that
  // can never succeed.
  it("says the group belongs to another project instead of claiming the port has none", () => {
    render(
      <PortSecurityGroups sections={[]} phase="ready" onRetry={() => {}} systemManaged unreadable={1} />,
    );
    const line = screen.getByText(
      "This security group belongs to another project and can’t be shown here.",
    );
    expect(line).toHaveClass(subTableStyles.emptyRow);
    expect(screen.queryByText("System-managed: no security groups.")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /retry/i })).not.toBeInTheDocument();
  });
});

async function expandFirstGroup() {
  const user = userEvent.setup();
  await user.click(screen.getAllByRole("button")[0]);
}

const SECTION: SgSection = {
  id: "sg-web",
  name: "web-tier",
  description: "",
  rules: [
    {
      id: "r-peer",
      direction: "ingress",
      ether: "IPv4",
      protocol: "tcp",
      portMin: 6379,
      portMax: 6379,
      remote: { kind: "group", group: "cache-tier", groupId: "sg-cache-tier", self: false },
      description: "",
    },
  ],
};

describe("PortSecurityGroups — rule Remote cross-links a peer group (never left inert)", () => {
  it("links the peer group's Remote cell to its per-id detail route", async () => {
    render(<PortSecurityGroups sections={[SECTION]} phase="ready" onRetry={() => {}} systemManaged={false} />);
    await expandFirstGroup();
    const remoteLink = screen.getByRole("link", { name: "cache-tier" });
    expect(remoteLink).toHaveAttribute("href", "/security-groups/sg-cache-tier");
    // No native title: the link's own text is its accessible name, and a
    // clipped one reveals through the shared clip tooltip instead.
    expect(remoteLink).not.toHaveAttribute("title");
  });
});

describe("PortSecurityGroups — a rule is distinguishable from its address-family twin", () => {
  // Without Ether Type, `default`'s two egress rules both read
  // "Egress · Any · Any · Any" and the section looks like it is repeating itself.
  // The column set here matches the Security Group detail page, so one rule reads
  // the same on both screens.
  const IPV4_EGRESS = {
    id: "r4",
    direction: "egress" as const,
    ether: "IPv4",
    protocol: null,
    portMin: null,
    portMax: null,
    remote: { kind: "any" as const },
    description: "",
  };
  const IPV6_EGRESS = { ...IPV4_EGRESS, id: "r6", ether: "IPv6" };

  it("renders Ether Type, so IPv4 and IPv6 rules are not identical rows", async () => {
    render(
      <PortSecurityGroups
        sections={[{ id: "sg-1", name: "default", description: "", rules: [IPV4_EGRESS, IPV6_EGRESS] }]}
        phase="ready"
        onRetry={() => {}}
        systemManaged={false}
      />,
    );
    await expandFirstGroup();

    expect(screen.getByText("Ether Type")).toBeInTheDocument();
    expect(screen.getByText("IPv4")).toBeInTheDocument();
    expect(screen.getByText("IPv6")).toBeInTheDocument();
  });

  it("carries the rule Description column too, matching the Security Group page", async () => {
    render(
      <PortSecurityGroups
        sections={[
          {
            id: "sg-1",
            name: "default",
            description: "",
            rules: [{ ...IPV4_EGRESS, description: "let everything out" }],
          },
        ]}
        phase="ready"
        onRetry={() => {}}
        systemManaged={false}
      />,
    );
    await expandFirstGroup();

    expect(screen.getByText("Description")).toBeInTheDocument();
    expect(screen.getByText("let everything out")).toBeInTheDocument();
  });
});
