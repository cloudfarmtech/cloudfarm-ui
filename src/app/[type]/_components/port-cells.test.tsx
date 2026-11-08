import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import statusStyles from "@/components/patterns/status-indicator.module.css";
import { PortAttachmentCell, PortStatusCell } from "./port-cells";
import { PortNetworkCell } from "./ports-config";
import type { PortRow } from "./_lib/port-model";

const PORT_ROW: PortRow = {
  id: "port-1",
  name: "web-01-eth0",
  networkId: "net-1",
  networkName: "prod-vpc",
  fixedIps: [],
  status: "ACTIVE",
  adminStateUp: true,
  macAddress: "fa:16:3e:44:55:66",
  deviceOwner: "",
  deviceId: "",
  securityGroups: [],
  portSecurityEnabled: true,
  tags: [],
};

describe("PortStatusCell — detail-header status chip size", () => {
  it("defaults to the list's sm step", () => {
    const { container } = render(<PortStatusCell status="active" />);
    const chip = container.firstElementChild as HTMLElement;
    expect(chip).toHaveClass(statusStyles.sizeSm);
    expect(chip).not.toHaveClass(statusStyles.sizeMd);
  });

  it("renders at the design-system md step when the detail header asks for it — same as every other detail page", () => {
    const { container } = render(<PortStatusCell status="active" size="md" />);
    const chip = container.firstElementChild as HTMLElement;
    expect(chip).toHaveClass(statusStyles.sizeMd);
    expect(chip).not.toHaveClass(statusStyles.sizeSm);
  });
});

/**
 * The Attachment cell is the SHARED renderer for the ports list. Two things it must never do:
 * show the raw `device_owner` token (`docs/UI-CONVENTIONS.md`, "Copy, casing and terminology"),
 * and invent a link for an owner that is not a resource a reader can open.
 */
describe("PortAttachmentCell — the attached resource, linked", () => {
  it("links an instance-attached port to the instance, named after it", () => {
    const { getByRole } = render(
      <PortAttachmentCell deviceOwner="compute:nova" deviceId="srv-1" serverName="web-01" />,
    );
    const link = getByRole("link", { name: "web-01" });
    expect(link).toHaveAttribute("href", "/servers/srv-1");
  });

  it("links a router-attached port to the router, named by the batched join", () => {
    const { getByRole } = render(
      <PortAttachmentCell
        deviceOwner="network:router_interface"
        deviceId="rtr-1"
        routerName="edge-router"
      />,
    );
    expect(getByRole("link", { name: "edge-router" })).toHaveAttribute("href", "/routers/rtr-1");
  });

  it("falls back to the router's SHORT id when the best-effort join resolved nothing", () => {
    const id = "e5f6a7b8-5c6d-4e7f-8a8b-4d5e6f7a8b94";
    const { getByRole } = render(
      <PortAttachmentCell deviceOwner="network:router_interface" deviceId={id} />,
    );
    expect(getByRole("link", { name: "e5f6a7b8" })).toHaveAttribute("href", `/routers/${id}`);
  });

  it("names an instance-attached port on a compute:<az> owner, not just compute:nova", () => {
    const { getByRole } = render(
      <PortAttachmentCell deviceOwner="compute:fra1-a" deviceId="srv-9" serverName="db-primary" />,
    );
    expect(getByRole("link", { name: "db-primary" })).toHaveAttribute("href", "/servers/srv-9");
  });

  it("renders a system owner as plain translated text — no link, no raw token", () => {
    const { container, queryByRole } = render(
      <PortAttachmentCell deviceOwner="network:dhcp" deviceId="agent-1" />,
    );
    expect(queryByRole("link")).toBeNull();
    expect(container.textContent).toBe("DHCP");
  });
});

describe("PortNetworkCell — the port's network is reachable from the list", () => {
  it("links to the network detail page, named after the network", () => {
    const { getByRole } = render(
      <PortNetworkCell row={{ ...PORT_ROW, networkName: "prod-vpc" }} />,
    );
    expect(getByRole("link", { name: "prod-vpc" })).toHaveAttribute("href", "/networks/net-1");
  });

  it("falls back to the network's SHORT id when the name did not resolve", () => {
    const networkId = "a1b2c3d4-1e2f-4a3b-8c4d-0f1a2b3c4d50";
    const { getByRole } = render(
      <PortNetworkCell row={{ ...PORT_ROW, networkId, networkName: undefined }} />,
    );
    expect(getByRole("link", { name: "a1b2c3d4" })).toHaveAttribute(
      "href",
      `/networks/${networkId}`,
    );
  });
});
