/**
 * networks-detail-dialogs.validation.test.tsx — Edit network / Add subnet compose the
 * shared `field-rules.ts` rules (via `network-create-validate.ts`).
 *
 * The gateway-containment case checks containment, not just the address shape: a gateway
 * outside the CIDR is rejected.
 */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { EditNetworkDialog, SubnetDialog } from "./networks-detail-dialogs";
import { emptyView } from "./networks-detail-view";

describe("EditNetworkDialog — MTU", () => {
  it("blocks submit and shows the shared rule's message when MTU is below the floor", async () => {
    const user = userEvent.setup();
    const view = { ...emptyView("net-1"), name: "demo-net", mtu: 1500 };
    render(<EditNetworkDialog view={view} admin={false} open onClose={() => {}} />);

    const mtuField = screen.getByLabelText(/^MTU/);
    await user.clear(mtuField);
    await user.type(mtuField, "12");

    expect(screen.getByText("MTU must be at least 68")).toBeInTheDocument();
  });

  it("does NOT invent a ceiling — Neutron owns the network's real maximum", async () => {
    // A fixed client-side ceiling would be fiction: the real maximum depends on the network's
    // type, so values above it would be offered and then rejected, while every value below it
    // would be accepted in silence. Neutron states the real ceiling in its 400 ("Requested MTU
    // is too big, maximum is <N>"), and that reaches the user verbatim.
    const user = userEvent.setup();
    const view = { ...emptyView("net-1"), name: "demo-net", mtu: 1500 };
    render(<EditNetworkDialog view={view} admin={false} open onClose={() => {}} />);

    const mtuField = screen.getByLabelText(/^MTU/);
    await user.clear(mtuField);
    await user.type(mtuField, "68000");

    expect(screen.queryByText(/MTU must be/)).not.toBeInTheDocument();
  });

  it("warns that the change reaches every instance on the network", async () => {
    const view = { ...emptyView("net-1"), name: "demo-net", mtu: 1500 };
    render(<EditNetworkDialog view={view} admin={false} open onClose={() => {}} />);

    expect(screen.getByText(/Applies to every instance on this network/)).toBeInTheDocument();
  });

  it("blocks submit with a required message when MTU is cleared to blank", async () => {
    const user = userEvent.setup();
    const view = { ...emptyView("net-1"), name: "demo-net", mtu: 1500 };
    render(<EditNetworkDialog view={view} admin={false} open onClose={() => {}} />);

    await user.clear(screen.getByLabelText(/^MTU/));

    expect(screen.getByText("MTU is required")).toBeInTheDocument();
  });

  it("names `abc` as not a whole number instead of reading it as blank", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    const view = { ...emptyView("net-1"), name: "demo-net", mtu: 1500 };
    render(<EditNetworkDialog view={view} admin={false} open onClose={() => {}} onSubmit={onSubmit} />);

    const mtuField = screen.getByLabelText(/^MTU/);
    await user.clear(mtuField);
    await user.type(mtuField, "abc");

    expect(mtuField).toHaveValue("abc");
    expect(screen.getByText("MTU must be an integer")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe("SubnetDialog — DNS nameservers hint", () => {
  it("states the accepted form, and adds the no-DNS consequence only while the field is empty", async () => {
    const user = userEvent.setup();
    render(<SubnetDialog mode="add" open onClose={() => {}} />);

    const dns = screen.getByLabelText("DNS nameservers");
    expect(dns).toHaveAccessibleDescription(
      "Comma-separated IPv4 addresses. Without DNS, instances on this subnet boot but can’t resolve names.",
    );

    await user.type(dns, "1.1.1.1");
    expect(dns).toHaveAccessibleDescription("Comma-separated IPv4 addresses.");
  });
});

describe("SubnetDialog — CIDR and gateway containment", () => {
  it("rejects a gateway outside the CIDR, not just a malformed one", async () => {
    const user = userEvent.setup();
    render(<SubnetDialog mode="add" open onClose={() => {}} />);

    await user.type(screen.getByLabelText(/^CIDR/), "10.77.0.0/24");
    await user.type(screen.getByLabelText("Gateway IP"), "10.99.99.99");

    expect(
      screen.getByText("Gateway IP must be inside the CIDR, or blank for no gateway"),
    ).toBeInTheDocument();
  });

  it("accepts a gateway inside the CIDR", async () => {
    const user = userEvent.setup();
    render(<SubnetDialog mode="add" open onClose={() => {}} />);

    await user.type(screen.getByLabelText(/^CIDR/), "10.77.0.0/24");
    await user.type(screen.getByLabelText("Gateway IP"), "10.77.0.1");

    expect(
      screen.queryByText("Gateway IP must be inside the CIDR, or blank for no gateway"),
    ).not.toBeInTheDocument();
  });

  it("leaves a blank gateway valid — blank means no gateway", async () => {
    const user = userEvent.setup();
    render(<SubnetDialog mode="add" open onClose={() => {}} />);

    await user.type(screen.getByLabelText(/^CIDR/), "10.77.0.0/24");

    expect(screen.queryByText(/Gateway IP must/)).not.toBeInTheDocument();
  });
});
