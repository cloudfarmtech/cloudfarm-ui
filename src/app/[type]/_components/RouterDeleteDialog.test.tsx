/**
 * RouterDeleteDialog.test.tsx — light coverage for the ConfirmDialog +
 * DialogSection composition. Asserts the blocked-vs-clear split, remediation
 * callbacks, and the confirm gate.
 *
 * Dialog contract:
 *  - the title is generated — "Delete Router" — and the blocked face is a lede
 *    naming the target ("<name> can’t be deleted yet — <reason>");
 *  - `preflight` is passed ONLY while blocked, so the clear face has no
 *    checklist at all — it carries the consequence hint instead;
 *  - the gate is derived: ONE target gates on that target's NAME, so this
 *    dialog asks for "prod-router", never the literal DELETE.
 */

import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

import { RouterDeleteDialog, type RouterDeleteTarget } from "./RouterDeleteDialog";

function target(over: Partial<RouterDeleteTarget> = {}): RouterDeleteTarget {
  return {
    id: "r-1",
    name: "prod-router",
    status: "ACTIVE",
    gateway: null,
    interfaces: [],
    floatingIps: [],
    ...over,
  };
}

describe("RouterDeleteDialog — blocked", () => {
  it("shows the blocker lede, teardown-order hint, and disables confirm even without a target", () => {
    const t = target({
      floatingIps: [
        { id: "fip-1", floatingIp: "203.0.113.30", fixedIp: "10.20.0.21", instance: "prod-web-vm-1", instanceId: null, portId: null },
      ],
      interfaces: [
        { portId: "port-1", subnetName: "app-sub", cidr: "10.20.10.0/24", networkName: "prod-net", networkId: "net-1", fixedIp: "10.20.10.1", portStatus: "ACTIVE", adminStateUp: true },
      ],
    });
    const onGoToFip = vi.fn();
    const onRemoveInterface = vi.fn();

    render(
      <RouterDeleteDialog
        target={t}
        open
        onClose={vi.fn()}
        onConfirm={vi.fn()}
        onGoToFip={onGoToFip}
        onRemoveInterface={onRemoveInterface}
      />,
    );

    // Generated title + the blocker lede that names the router and the reason.
    expect(screen.getByRole("heading", { name: "Delete Router" })).toBeInTheDocument();
    expect(
      screen.getByText(/can’t be deleted yet — it still has interfaces or associated floating IPs/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Teardown order:/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Go to Floating IP" }));
    expect(onGoToFip).toHaveBeenCalledWith("fip-1");

    fireEvent.click(screen.getByRole("button", { name: "Remove interface" }));
    expect(onRemoveInterface).toHaveBeenCalledWith("port-1");

    expect(screen.getByRole("button", { name: "Delete" })).toBeDisabled();
    // No type-to-confirm gate while blocked — whatever string it would derive.
    expect(screen.queryByLabelText(/to confirm$/)).not.toBeInTheDocument();
  });
});

describe("RouterDeleteDialog — clear", () => {
  it("gates confirm on typing the router's NAME and fires onConfirm with the target", () => {
    const t = target({ gateway: { networkId: "ext-1", networkName: "ext-public", snat: true, fixedIps: ["203.0.113.4"] } });
    const onConfirm = vi.fn();

    render(<RouterDeleteDialog target={t} open onClose={vi.fn()} onConfirm={onConfirm} />);

    // Clear face: no pre-flight sections at all — just the consequence hint.
    expect(screen.queryByText("Floating IPs")).toBeNull();
    expect(screen.queryByText("Interfaces")).toBeNull();
    expect(screen.queryByText("External Gateway")).toBeNull();
    expect(
      screen.getByText(
        "Its external gateway port is cleared automatically as part of the delete. This action cannot be undone.",
      ),
    ).toBeInTheDocument();

    const confirmButton = screen.getByRole("button", { name: "Delete" });
    expect(confirmButton).toBeDisabled();

    // One target ⇒ the gate expects that target's own name.
    fireEvent.change(screen.getByLabelText("Type prod-router to confirm"), {
      target: { value: "prod-router" },
    });
    expect(confirmButton).toBeEnabled();

    fireEvent.click(confirmButton);
    expect(onConfirm).toHaveBeenCalledWith(t);
  });
});

describe("RouterDeleteDialog — null target", () => {
  it("renders without crashing and stays closed", () => {
    render(<RouterDeleteDialog target={null} open onClose={vi.fn()} onConfirm={vi.fn()} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
