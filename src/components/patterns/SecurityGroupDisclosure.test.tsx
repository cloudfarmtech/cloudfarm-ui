import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import userEvent from "@testing-library/user-event";

import { SecurityGroupDisclosure } from "./SecurityGroupDisclosure";

/**
 * One pattern contract test for the shared row chrome (CONTRIBUTING.md,
 * "Verification": one pattern contract test, not one per consumer). Both
 * consumers (Instance detail's `SecuritySection`, Port detail's
 * `PortSecurityGroups`) get their collapse/keyboard/rendering behaviour proved
 * here — they only need to prove their OWN rule-table body and spacing.
 */
describe("SecurityGroupDisclosure", () => {
  it("links the name to its own page on the shared link treatment, and shows the summary beside it", () => {
    render(
      <SecurityGroupDisclosure name="web" href="/security-groups/sg-web" summary="80 ingress" ruleCount={2}>
        <div>rule table</div>
      </SecurityGroupDisclosure>,
    );
    const link = screen.getByRole("link", { name: "web" });
    expect(link).toHaveAttribute("href", "/security-groups/sg-web");
    expect(link).not.toHaveAttribute("title");
    expect(link.className).toContain("cf-resource-link");
    expect(screen.getByText("80 ingress")).toBeInTheDocument();
  });

  it("renders the name as plain text — never a dead link — when no href is given", () => {
    render(
      <SecurityGroupDisclosure name="web" ruleCount={0}>
        <div>rule table</div>
      </SecurityGroupDisclosure>,
    );
    expect(screen.queryByRole("link", { name: "web" })).toBeNull();
    expect(screen.getByText("web")).toBeInTheDocument();
  });

  it("omits the summary entirely when none is given", () => {
    const { container } = render(
      <SecurityGroupDisclosure name="web" href="/security-groups/sg-web" ruleCount={0}>
        <div>rule table</div>
      </SecurityGroupDisclosure>,
    );
    expect(container.textContent).not.toContain("undefined");
  });

  it("singularizes the rule count in both the badge and the trigger's accessible name", () => {
    render(
      <SecurityGroupDisclosure name="web" href="/security-groups/sg-web" ruleCount={1}>
        <div>rule table</div>
      </SecurityGroupDisclosure>,
    );
    expect(screen.getByText("1 rule")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "1 rule — toggle rules for web" })).toBeInTheDocument();
  });

  it("pluralizes the rule count for any count other than one", () => {
    render(
      <SecurityGroupDisclosure name="web" href="/security-groups/sg-web" ruleCount={3}>
        <div>rule table</div>
      </SecurityGroupDisclosure>,
    );
    expect(screen.getByText("3 rules")).toBeInTheDocument();
  });

  it("never nests the name link inside the disclosure trigger button", () => {
    render(
      <SecurityGroupDisclosure name="web" href="/security-groups/sg-web" ruleCount={2}>
        <div>rule table</div>
      </SecurityGroupDisclosure>,
    );
    const trigger = screen.getByRole("button", { name: /toggle rules for web/ });
    expect(trigger.querySelector("a")).toBeNull();
  });

  it("is closed by default — the rule table body is not in the DOM", () => {
    render(
      <SecurityGroupDisclosure name="web" href="/security-groups/sg-web" ruleCount={2}>
        <div>rule table</div>
      </SecurityGroupDisclosure>,
    );
    expect(screen.queryByText("rule table")).not.toBeInTheDocument();
  });

  it("expands on click to reveal the caller's rule table body", async () => {
    const user = userEvent.setup();
    render(
      <SecurityGroupDisclosure name="web" href="/security-groups/sg-web" ruleCount={2}>
        <div>rule table</div>
      </SecurityGroupDisclosure>,
    );
    await user.click(screen.getByRole("button", { name: /toggle rules for web/ }));
    expect(screen.getByText("rule table")).toBeInTheDocument();
  });

  it("collapses again on a second click", async () => {
    const user = userEvent.setup();
    render(
      <SecurityGroupDisclosure name="web" href="/security-groups/sg-web" ruleCount={2}>
        <div>rule table</div>
      </SecurityGroupDisclosure>,
    );
    const trigger = screen.getByRole("button", { name: /toggle rules for web/ });
    await user.click(trigger);
    expect(screen.getByText("rule table")).toBeInTheDocument();
    await user.click(trigger);
    expect(screen.queryByText("rule table")).not.toBeInTheDocument();
  });

  it("is reachable and operable from the keyboard alone", async () => {
    const user = userEvent.setup();
    render(
      <SecurityGroupDisclosure name="web" href="/security-groups/sg-web" ruleCount={2}>
        <div>rule table</div>
      </SecurityGroupDisclosure>,
    );
    await user.tab(); // the name link
    await user.tab(); // the disclosure trigger
    const trigger = screen.getByRole("button", { name: /toggle rules for web/ });
    expect(trigger).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(screen.getByText("rule table")).toBeInTheDocument();
  });
});
