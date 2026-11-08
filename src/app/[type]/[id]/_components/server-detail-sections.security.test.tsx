import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { SecuritySection } from "./server-detail-sections";
import type { ServerDetailView, SecurityGroup } from "./server-detail-view";

/** Each security group's rule table sits behind a closed-by-default
 *  Collapsible (Radix unmounts the content while closed) — open every
 *  group's trigger so its rule rows are queryable. */
async function expandAllGroups() {
  const user = userEvent.setup();
  for (const trigger of screen.getAllByRole("button")) {
    await user.click(trigger);
  }
}

/* ========================================================================= *
 * The Server-detail Security rule table renders on the shared SubResourceTable
 * pattern (parity with SecurityGroupsDetailClient's Rules table). These tests
 * lock in: the per-security-group Collapsible grouping, the exact 4-column set
 * (Direction / Protocol / Port Range / Remote), cell values, and
 * ingress/egress direction styling — no hand-rolled rule-row markup.
 * ========================================================================= */

function viewWithGroups(security: SecurityGroup[]): ServerDetailView {
  return {
    id: "srv-1",
    name: "web-prod-01",
    status: "running",
    locked: false,
    fault: null,
    overview: {
      image: { name: "Ubuntu 24.04 LTS" },
      flavor: { name: "m1.large", specs: "4 vCPU · 8 GB · 80 GB" },
      availabilityZone: "fra1-a",
      fixedIps: [{ ip: "10.0.4.21" }],
      floatingIp: null,
      keyPair: null,
      created: "2025-01-15T09:30:00Z",
      updated: "2025-01-16T10:00:00Z",
      tags: [],
      description: "",
      metadata: [],
    },
    security,
    networks: [],
    volumes: [],
    snapshots: [],
    actionLog: [],
  };
}

const DEFAULT_GROUP: SecurityGroup = {
  id: "sg-default",
  name: "default",
  rules: [
    { direction: "Ingress", protocol: "TCP", portRange: "80", remote: "0.0.0.0/0" },
    { direction: "Egress", protocol: "Any", portRange: "Any", remote: "0.0.0.0/0" },
  ],
};

const WEB_GROUP: SecurityGroup = {
  id: "sg-web",
  name: "web",
  rules: [
    { direction: "Ingress", protocol: "TCP", portRange: "443", remote: "10.0.0.0/24" },
  ],
};

describe("SecuritySection — rule table on SubResourceTable", () => {
  it("renders one collapsible group per security group, each with its rule count", () => {
    render(<SecuritySection view={viewWithGroups([DEFAULT_GROUP, WEB_GROUP])} />);
    expect(screen.getByText("default")).toBeInTheDocument();
    expect(screen.getByText("web")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "2 rules — toggle rules for default" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "1 rule — toggle rules for web" }),
    ).toBeInTheDocument();
  });

  // The group name reaches its own page, with nothing beside it: the ports
  // the group opens are in the rule table below, so a comma-joined port list
  // in the row only repeated them. The anchor is a SIBLING of the disclosure
  // button (an anchor inside a button is invalid and axe flags it), matching
  // ports-detail's identical section.
  it("links each group name to its own page and repeats no rule summary beside it", () => {
    render(<SecuritySection view={viewWithGroups([DEFAULT_GROUP, WEB_GROUP])} />);
    const link = screen.getByRole("link", { name: "default" });
    expect(link).toHaveAttribute("href", "/security-groups/sg-default");
    expect(screen.queryByText(/ingress$/)).toBeNull();
    // No anchor is nested inside the disclosure button.
    const toggle = screen.getByRole("button", { name: "2 rules — toggle rules for default" });
    expect(toggle.querySelector("a")).toBeNull();
  });

  it("renders an unresolvable group (no Neutron id) as plain text, never a dead link", () => {
    render(<SecuritySection view={viewWithGroups([{ ...DEFAULT_GROUP, id: undefined }])} />);
    expect(screen.queryByRole("link", { name: "default" })).toBeNull();
    expect(screen.getByText("default")).toBeInTheDocument();
  });

  it("renders the exact 4-column header set, in order, per group", async () => {
    render(<SecuritySection view={viewWithGroups([DEFAULT_GROUP])} />);
    await expandAllGroups();
    const headers = screen.getAllByText(/^(Direction|Protocol|Port Range|Remote)$/);
    expect(headers.map((h) => h.textContent)).toEqual([
      "Direction",
      "Protocol",
      "Port Range",
      "Remote",
    ]);
  });

  it("never renders columns the Server rule shape doesn't have (no Ether Type / Description / Actions)", async () => {
    render(<SecuritySection view={viewWithGroups([DEFAULT_GROUP])} />);
    await expandAllGroups();
    expect(screen.queryByText("Ether Type")).not.toBeInTheDocument();
    expect(screen.queryByText("Description")).not.toBeInTheDocument();
    expect(screen.queryByText("Actions")).not.toBeInTheDocument();
  });

  it("renders every rule's cell values verbatim", async () => {
    render(<SecuritySection view={viewWithGroups([DEFAULT_GROUP])} />);
    await expandAllGroups();
    expect(screen.getByText("Ingress")).toBeInTheDocument();
    expect(screen.getByText("Egress")).toBeInTheDocument();
    expect(screen.getByText("TCP")).toBeInTheDocument();
    expect(screen.getByText("80")).toBeInTheDocument();
    expect(screen.getAllByText("0.0.0.0/0")).toHaveLength(2);
    expect(screen.getAllByText("Any")).toHaveLength(2);
  });

  it("styles Ingress and Egress direction cells distinctly", async () => {
    render(<SecuritySection view={viewWithGroups([DEFAULT_GROUP])} />);
    await expandAllGroups();
    const ingress = screen.getByText("Ingress");
    const egress = screen.getByText("Egress");
    expect(ingress.className).not.toBe(egress.className);
  });

  it("keeps groups independent — a second group's rules render under its own table", async () => {
    render(<SecuritySection view={viewWithGroups([DEFAULT_GROUP, WEB_GROUP])} />);
    await expandAllGroups();
    expect(screen.getByText("443")).toBeInTheDocument();
    expect(screen.getByText("10.0.0.0/24")).toBeInTheDocument();
  });

  // The Remote cell holds an unbounded value (CIDR / peer group) and carries a
  // native title equal to its full value.
  it("titles the Remote cell with its full value", async () => {
    render(<SecuritySection view={viewWithGroups([WEB_GROUP])} />);
    await expandAllGroups();
    expect(screen.getByText("10.0.0.0/24")).toHaveAttribute("title", "10.0.0.0/24");
  });

  it("renders no dead hand-rolled rule-row markup (SubResourceTable owns the grid)", async () => {
    const { container } = render(<SecuritySection view={viewWithGroups([DEFAULT_GROUP])} />);
    await expandAllGroups();
    // The hand-rolled rule-row classes are absent from the DOM entirely.
    expect(container.querySelector('[class*="ruleTable"]')).not.toBeInTheDocument();
    expect(container.querySelector('[class*="ruleHeadRow"]')).not.toBeInTheDocument();
    expect(container.querySelector('[class*="ruleRow"]')).not.toBeInTheDocument();
  });

  // A peer-security-group Remote links to its detail page, like ports-detail's
  // SG chip (same resource, same page family).
  it("cross-links a peer-group Remote to its per-id detail route — never leaves it inert", async () => {
    const PEER_GROUP: SecurityGroup = {
      name: "web",
      rules: [
        { direction: "Ingress", protocol: "TCP", portRange: "6379", remote: "cache-tier", remoteIsGroup: true, remoteGroupId: "sg-cache-tier" },
      ],
    };
    render(<SecuritySection view={viewWithGroups([PEER_GROUP])} />);
    await expandAllGroups();
    const link = screen.getByRole("link", { name: "cache-tier" });
    expect(link).toHaveAttribute("href", "/security-groups/sg-cache-tier");
    expect(link).not.toHaveAttribute("title");
  });

  it("keeps a CIDR/'Any' Remote as plain text — the self-referencing marker never enters the anchor", async () => {
    const SELF_GROUP: SecurityGroup = {
      name: "web",
      rules: [
        { direction: "Ingress", protocol: "Any", portRange: "Any", remote: "web", remoteIsGroup: true, remoteGroupId: "sg-web", remoteSelf: true },
      ],
    };
    render(<SecuritySection view={viewWithGroups([SELF_GROUP])} />);
    await expandAllGroups();
    const link = screen.getByRole("link", { name: "web" });
    expect(link).toHaveAttribute("href", "/security-groups/sg-web");
    expect(screen.getByText("(self)")).toBeInTheDocument();
  });
});
