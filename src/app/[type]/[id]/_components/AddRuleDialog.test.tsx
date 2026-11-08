/**
 * AddRuleDialog.test.tsx — field-dependency behaviour: the Ether type carries
 * its own default CIDR and a Preset resets the ICMP fields it governs.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { TooltipProvider } from "@/components/ui/tooltip";
import { AddRuleDialog } from "./AddRuleDialog";

afterEach(cleanup);

function renderDialog() {
  const onSubmit = vi.fn(async () => ({ status: "success" }) as const);
  render(
    <TooltipProvider>
      <AddRuleDialog open onClose={vi.fn()} peerGroups={[]} onSubmit={onSubmit} />
    </TooltipProvider>,
  );
  return { onSubmit };
}

const cidrField = () => screen.getByLabelText("CIDR") as HTMLInputElement;

describe("Ether type carries its default CIDR", () => {
  it("swaps the IPv4 default for the IPv6 one", async () => {
    renderDialog();
    expect(cidrField().value).toBe("0.0.0.0/0");
    await userEvent.selectOptions(screen.getByLabelText(/^Ether type/), "IPv6");
    expect(cidrField().value).toBe("::/0");
  });

  it("swaps back", async () => {
    renderDialog();
    await userEvent.selectOptions(screen.getByLabelText(/^Ether type/), "IPv6");
    await userEvent.selectOptions(screen.getByLabelText(/^Ether type/), "IPv4");
    expect(cidrField().value).toBe("0.0.0.0/0");
  });

  it("never overwrites a CIDR the operator typed", async () => {
    renderDialog();
    await userEvent.clear(cidrField());
    await userEvent.type(cidrField(), "10.20.30.0/24");
    await userEvent.selectOptions(screen.getByLabelText(/^Ether type/), "IPv6");
    expect(cidrField().value).toBe("10.20.30.0/24");
  });

  it("fills an empty field with the family default", async () => {
    renderDialog();
    await userEvent.clear(cidrField());
    await userEvent.selectOptions(screen.getByLabelText(/^Ether type/), "IPv6");
    expect(cidrField().value).toBe("::/0");
  });
});

describe("the CIDR field shows a worked example before the mistake, not just after", () => {
  it("hints an IPv4 example for the IPv4 default", () => {
    renderDialog();
    expect(screen.getByText("e.g. 10.0.0.0/24")).toBeTruthy();
  });

  it("swaps to an IPv6 example when Ether type is IPv6", async () => {
    renderDialog();
    await userEvent.selectOptions(screen.getByLabelText(/^Ether type/), "IPv6");
    expect(screen.getByText("e.g. 2001:db8::/32")).toBeTruthy();
    expect(screen.queryByText("e.g. 10.0.0.0/24")).toBeNull();
  });

  it("stays visible alongside the malformed-CIDR error", async () => {
    renderDialog();
    await userEvent.clear(cidrField());
    await userEvent.type(cidrField(), "not-a-cidr");
    expect(await screen.findByText("CIDR must be a valid IPv4 CIDR")).toBeTruthy();
    expect(screen.getByText("e.g. 10.0.0.0/24")).toBeTruthy();
  });

  // The empty-field error carries no example of its own (it can't know which
  // family to show), so it never contradicts the hint above it, however the
  // field got there — including switch-then-clear, which leaves state
  // {ethertype: "IPv6", cidr: ""} and would otherwise pair an IPv6 hint with
  // a hardcoded IPv4 example in the error beneath it.
  it("the empty-field error never contradicts the ether-type-aware hint above it", async () => {
    renderDialog();
    await userEvent.selectOptions(screen.getByLabelText(/^Ether type/), "IPv6");
    await userEvent.clear(cidrField());
    expect(await screen.findByText("Enter a CIDR, or set Remote to Any for any source")).toBeTruthy();
    expect(screen.getByText("e.g. 2001:db8::/32")).toBeTruthy();
    expect(screen.queryByText(/10\.0\.0\.0/)).toBeNull();
  });

  // The in-field placeholder is the other half of the same promise: an empty
  // IPv6 field must not advertise the IPv4 all-sources value under an IPv6 hint.
  it("the placeholder follows the selected family, never contradicting the hint", async () => {
    renderDialog();
    expect(cidrField().placeholder).toBe("0.0.0.0/0");

    await userEvent.selectOptions(screen.getByLabelText(/^Ether type/), "IPv6");
    await userEvent.clear(cidrField());
    expect(cidrField().placeholder).toBe("::/0");
  });
});

describe("a Preset resets the ICMP fields", () => {
  it("clears type and code left over from an earlier edit", async () => {
    renderDialog();
    await userEvent.selectOptions(screen.getByLabelText(/^Protocol/), "icmp");
    await userEvent.type(screen.getByLabelText("ICMP type"), "8");
    await userEvent.type(screen.getByLabelText("ICMP code"), "0");
    await userEvent.selectOptions(screen.getByLabelText("Preset"), "alltcp");
    await userEvent.selectOptions(screen.getByLabelText("Preset"), "icmp");

    expect((screen.getByLabelText("ICMP type") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("ICMP code") as HTMLInputElement).value).toBe("");
  });
});

describe("the Preset hint says what a preset actually sets", () => {
  it("promises Protocol and Port range only", () => {
    renderDialog();
    expect(
      screen.getByText("Sets Protocol and Port range. Everything else stays as you left it."),
    ).toBeTruthy();
  });
});

describe("a rejected rule keeps the dialog and its values", () => {
  it("shows the verbatim fault and leaves every field intact", async () => {
    const onClose = vi.fn();
    const onSubmit = vi.fn(async () => ({
      status: "error" as const,
      message: "Security group rule already exists. Rule id is rule-1.",
    }));
    render(
      <TooltipProvider>
        <AddRuleDialog open onClose={onClose} peerGroups={[]} onSubmit={onSubmit} />
      </TooltipProvider>,
    );

    await userEvent.selectOptions(screen.getByLabelText("Preset"), "ssh");
    await userEvent.click(screen.getByRole("button", { name: "Add" }));

    expect(await screen.findByText(/Security group rule already exists/)).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    expect((screen.getByLabelText("Port range") as HTMLInputElement).value).toBe("22");
    expect((screen.getByLabelText("CIDR") as HTMLInputElement).value).toBe("0.0.0.0/0");
  });

  it("closes when the rule is created", async () => {
    const onClose = vi.fn();
    const onSubmit = vi.fn(async () => ({ status: "success" }) as const);
    render(
      <TooltipProvider>
        <AddRuleDialog open onClose={onClose} peerGroups={[]} onSubmit={onSubmit} />
      </TooltipProvider>,
    );

    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("closes on a partial fan-out, since the toast owns the mixed result", async () => {
    const onClose = vi.fn();
    const onSubmit = vi.fn(async () => ({ status: "partial" }) as const);
    render(
      <TooltipProvider>
        <AddRuleDialog open onClose={onClose} peerGroups={[]} onSubmit={onSubmit} />
      </TooltipProvider>,
    );

    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  // `onSubmit` is documented never to throw (it resolves an `AddRuleOutcome`
  // instead of rejecting), but `handleSubmit` does not rely on that alone:
  // `keepOpenOnSubmit` + `pending` disables Cancel and dismissal in
  // `DialogShell`, so a rejection with no catch would leave an undismissable
  // modal. This proves the structural backstop, not the documented contract.
  it("a rejected onSubmit clears pending and shows a fallback, leaving the dialog dismissable", async () => {
    const onClose = vi.fn();
    const onSubmit = vi.fn(async () => {
      throw new Error("boom");
    });
    render(
      <TooltipProvider>
        <AddRuleDialog open onClose={onClose} peerGroups={[]} onSubmit={onSubmit} />
      </TooltipProvider>,
    );

    await userEvent.click(screen.getByRole("button", { name: "Add" }));

    expect(
      await screen.findByText("The rule was rejected. Check the protocol, port range and remote, then try again."),
    ).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    // Dismissible again: Cancel is enabled and clickable, not locked by `pending`.
    const cancelBtn = screen.getByRole("button", { name: "Cancel" });
    expect(cancelBtn).toBeEnabled();
    await userEvent.click(cancelBtn);
    expect(onClose).toHaveBeenCalled();
  });
});
