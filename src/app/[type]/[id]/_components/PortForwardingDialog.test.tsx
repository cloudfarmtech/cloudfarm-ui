/**
 * PortForwardingDialog.test.tsx — the Forward-port form's composition.
 *
 * The rules themselves are pinned in `port-forwarding-form.test.ts`; what this
 * file owes is the part only the assembled dialog can be wrong about:
 *  - a capability the cloud lacks removes a field rather than disabling one;
 *  - the internal address is a locked value or a choice, decided by the
 *    interface, and does not exist before one is picked;
 *  - a rejection lands on the field the fault names, and the dialog stays open
 *    holding it;
 *  - the create submit reads the full verb-plus-noun label, the edit one "Save".
 */

import * as React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

import { PortForwardingDialog } from "./PortForwardingDialog";
import type { FipPortForwardingRow } from "./floating-ips-detail-view";
import type { PfCandidate } from "./port-forwarding-form";

const ONE_IP: PfCandidate = {
  portId: "p-1",
  instanceName: "web-prod-01",
  networkName: "app-net",
  ipv4: ["10.0.0.5"],
  routerId: "rtr-prod",
  routerName: "prod-router",
  reachesExternalNet: true,
  boundFloatingIp: null,
};

const TWO_IPS: PfCandidate = {
  ...ONE_IP,
  portId: "p-7",
  instanceName: "worker-prod-04",
  ipv4: ["10.0.0.70", "10.0.0.71"],
};

const CLOSED: PfCandidate = {
  ...ONE_IP,
  portId: "p-2",
  instanceName: "api-prod-02",
  boundFloatingIp: "203.0.113.11",
};

const ROW: FipPortForwardingRow = {
  id: "pf-1",
  protocol: "TCP",
  external: "8080",
  internal: "10.0.0.5:80",
  description: "Web ingress",
  protocolValue: "tcp",
  internalPortId: "p-1",
  internalAddress: "10.0.0.5",
  internalPorts: "80",
  shape: "single",
};

function open(over: Partial<React.ComponentProps<typeof PortForwardingDialog>> = {}) {
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  const onClearError = vi.fn();
  const result = render(
    <PortForwardingDialog
      open
      onClose={vi.fn()}
      row={null}
      candidates={[ONE_IP, TWO_IPS, CLOSED]}
      candidatesState="ready"
      onRetryCandidates={vi.fn()}
      eligibility={{
        externalNetworkName: "ext-public",
        pinnedRouterId: null,
        pinnedRouterName: null,
      }}
      rangeSupported
      descriptionSupported
      hasExistingForwardings={false}
      submitError={null}
      onClearError={onClearError}
      onSubmit={onSubmit}
      {...over}
    />,
  );
  return { ...result, onSubmit, onClearError };
}

/** Pick an interface through the ChoiceList's own combobox. */
function pickInterface(name: string) {
  fireEvent.click(screen.getByRole("combobox", { name: /Instance interface/i }));
  fireEvent.click(screen.getByText(new RegExp(name)));
}

beforeEach(() => {
  cleanup();
});

describe("capability gating", () => {
  it("offers the Mapping control where port ranges exist", () => {
    open();
    expect(screen.getByLabelText("Mapping")).toBeTruthy();
    expect(screen.getByLabelText(/^External port\*?$/)).toBeTruthy();
  });

  // A field the schema forbids is not rendered. Without the extension there is
  // no range shape to choose, so there is no control to disable either.
  it("removes it entirely on a cloud without them", () => {
    open({ rangeSupported: false });
    expect(screen.queryByLabelText("Mapping")).toBeNull();
    expect(screen.getByLabelText(/^External port\*?$/)).toBeTruthy();
  });

  it("removes Description on a cloud whose forwardings have no such attribute", () => {
    open({ descriptionSupported: false });
    expect(screen.queryByLabelText("Description")).toBeNull();
  });

  it("relabels both port fields for a range, and says the width rule once", () => {
    open();
    fireEvent.click(screen.getByRole("tab", { name: /Port range/i }));
    expect(screen.getByLabelText(/^External ports\*?$/)).toBeTruthy();
    expect(screen.getByLabelText(/^Internal ports\*?$/)).toBeTruthy();
    expect(
      screen.getByText(/range of the same width, or one port that receives every external port/),
    ).toBeTruthy();
  });
});

describe("the internal address", () => {
  it("does not exist before an interface is chosen", () => {
    open();
    // Matched loosely: the label carries a required mark once it is a choice, so
    // an exact string would pass here even if the field HAD been rendered.
    expect(screen.queryByText(/^Internal address/)).toBeNull();
  });

  // Exactly one value is legal, so it is shown as a value with the reason, never
  // as a one-option select.
  it("is a locked value when the interface has one IPv4 address", () => {
    open();
    pickInterface("web-prod-01");
    expect(screen.getByText("Internal address")).toBeTruthy();
    expect(screen.getByText("10.0.0.5")).toBeTruthy();
    expect(screen.getByText("The only IPv4 address on this interface.")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: /Internal address/i })).toBeNull();
  });

  it("is a choice when the interface has several", () => {
    open();
    pickInterface("worker-prod-04");
    const select = screen.getByLabelText(/^Internal address\*?$/);
    expect(select.tagName).toBe("SELECT");
    expect(screen.getByRole("option", { name: "10.0.0.70" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "10.0.0.71" })).toBeTruthy();
  });
});

describe("the picker", () => {
  it("lists a closed interface with the reason, rather than hiding it", () => {
    open();
    fireEvent.click(screen.getByRole("combobox", { name: /Instance interface/i }));
    expect(screen.getByText(/api-prod-02/)).toBeTruthy();
    expect(screen.getByText("Already bound to floating IP 203.0.113.11")).toBeTruthy();
  });

  it("owns its own error state, with a retry", () => {
    const onRetryCandidates = vi.fn();
    open({ candidatesState: "error", onRetryCandidates });
    expect(screen.getByText("Couldn’t load instance interfaces.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Retry/i }));
    expect(onRetryCandidates).toHaveBeenCalled();
  });
});

describe("submit", () => {
  it("reads the verb plus the noun on a create, and holds until the form is ready", () => {
    open();
    const submit = screen.getByRole("button", { name: /Forward port/i });
    expect(submit.hasAttribute("disabled")).toBe(true);
  });

  it("reads Save on an edit, pre-filled from the rule", () => {
    open({ row: ROW });
    expect(screen.getByRole("button", { name: /^Save$/ })).toBeTruthy();
    expect((screen.getByLabelText(/^External port\*?$/) as HTMLInputElement).value).toBe("8080");
    expect((screen.getByLabelText(/^Internal port\*?$/) as HTMLInputElement).value).toBe("80");
    expect((screen.getByLabelText("Description") as HTMLInputElement).value).toBe("Web ingress");
  });

  it("sends exactly one form per side and both sides", async () => {
    const { onSubmit } = open({ row: ROW });
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
    expect(onSubmit).toHaveBeenCalledWith({
      protocol: "tcp",
      internal_port_id: "p-1",
      internal_ip_address: "10.0.0.5",
      external_port: 8080,
      internal_port: 80,
      description: "Web ingress",
    });
  });
});

describe("rejections", () => {
  const COLLISION =
    "There is a port collision with the external_port_range. The following ranges collide: 8080:8080 and 8080:8080";
  const DUPLICATE =
    "A duplicate port forwarding entry with same attributes already exists, conflicting values are {}";

  it("puts the fault on the field it names, verbatim", () => {
    open({ row: ROW, submitError: COLLISION });
    const marked = screen.getByLabelText(/^External port\*?$/);
    expect(marked.getAttribute("aria-invalid")).toBe("true");
    const message = screen.getByRole("alert");
    expect(message.textContent).toBe(COLLISION);
    expect(marked.getAttribute("aria-describedby")).toBe(message.id);
  });

  it("puts a fault that names none on the dialog's own panel", () => {
    open({ row: ROW, submitError: DUPLICATE });
    expect(screen.getByText(DUPLICATE)).toBeTruthy();
    expect(screen.getByLabelText(/^External port\*?$/).getAttribute("aria-invalid")).toBeNull();
  });

  it("keeps what the operator typed, and withdraws the rejection when they edit", () => {
    const { onClearError } = open({ row: ROW, submitError: COLLISION });
    const field = screen.getByLabelText(/^External port\*?$/) as HTMLInputElement;
    expect(field.value).toBe("8080");
    fireEvent.change(field, { target: { value: "8081" } });
    expect(onClearError).toHaveBeenCalled();
  });
});

describe("the first forwarding", () => {
  const CONSEQUENCE = /can’t be associated or released while it has port forwardings/;

  it("says what it costs the address, naming the router it will route through", () => {
    open();
    pickInterface("web-prod-01");
    expect(screen.getByText(CONSEQUENCE).textContent).toContain("prod-router");
  });

  it("says nothing on an address that already forwards ports", () => {
    open({ hasExistingForwardings: true });
    pickInterface("web-prod-01");
    expect(screen.queryByText(CONSEQUENCE)).toBeNull();
  });

  it("says nothing on an edit", () => {
    open({ row: ROW });
    expect(screen.queryByText(CONSEQUENCE)).toBeNull();
  });
});
