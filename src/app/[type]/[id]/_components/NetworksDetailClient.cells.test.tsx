/**
 * Cells of the network detail Ports table: the Device Owner title (a mapped
 * owner carries its human label, an unmapped one the raw enum), the Attached
 * Device cell, the Ports Status fallback, the header status resolution and the
 * Security Groups deep links.
 */
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";

import { OwnerCell, DeviceCell, StatusPill, resolveNetworkStatus, SgLinksCell } from "./networks-detail-cells";
import type { NetworkPortRow } from "./networks-detail-view";

function port(overrides: Partial<NetworkPortRow>): NetworkPortRow {
  return {
    id: "p-1",
    ip: "10.0.0.5",
    mac: "fa:16:3e:00:00:01",
    status: "active",
    owner: "compute:nova",
    ownerRaw: "compute:nova",
    device: "web-prod-01",
    deviceId: null,
    routerId: null,
    securityGroups: "—",
    portSecurity: true,
    ...overrides,
  };
}

describe("NetworksDetailClient — Device Owner cell auto-title", () => {
  it("titles a mapped owner with its human label", () => {
    render(<OwnerCell row={port({ owner: "compute:nova" })} />);
    expect(screen.getByText("Instance").closest("span[title]")).toHaveAttribute("title", "Instance");
  });

  // The gateway, SNAT and load-balancer buckets are rendered explicitly here
  // because no mock fixture on THIS screen carries such a port:
  // `network:router_gateway`, `network:router_centralized_snat` and
  // `neutron:LOADBALANCERV2` appear only in the ports and security-groups
  // fixtures. Without these cases the labels and the LoadBalancerIcon call would
  // be mapped-but-never-rendered.
  it.each([
    ["network:router_gateway" as const, "Router gateway"],
    ["network:router_centralized_snat" as const, "Router SNAT"],
    ["octavia" as const, "Load balancer"],
  ])("renders and titles the bucket %s as %s", (owner, label) => {
    const { container } = render(<OwnerCell row={port({ owner, ownerRaw: owner })} />);
    expect(screen.getByText(label).closest("span[title]")).toHaveAttribute("title", label);
    // A widened bucket is a REAL bucket, not the muted "Other" fallback: it
    // draws a glyph and uses heading ink.
    expect(container.querySelector("svg")).not.toBeNull();
    expect(screen.getByText(label).className).not.toContain("--text-muted");
  });

  it("keeps the raw device_owner in the title for an unmapped owner (never as visible copy)", () => {
    render(
      <OwnerCell
        row={port({ owner: "other", ownerRaw: "network:distributed:ha_router_replicated_interface" })}
      />,
    );
    // Visible copy is the neutral "Other"; the raw enum rides only in the title.
    const cell = screen.getByText("Other").closest("span[title]");
    expect(cell).toHaveAttribute("title", "network:distributed:ha_router_replicated_interface");
  });
});

describe("NetworksDetailClient — Attached Device cell", () => {
  // The full value reveals through the shared clip tooltip, and only when the
  // cell is genuinely too narrow — so the resting DOM carries no native `title`.
  it("renders the unlinked deviceStrong branch as plain untitled text", () => {
    render(<DeviceCell row={port({ device: "a-very-long-appliance-name", deviceId: null, routerId: null })} />);
    const el = screen.getByText("a-very-long-appliance-name");
    expect(el.tagName).toBe("SPAN");
    expect(el).not.toHaveAttribute("title");
  });

  it("renders the shared MissDash when there is no attached device", () => {
    render(<DeviceCell row={port({ device: "—" })} />);
    // The ONE shared empty-value primitive — role=presentation + "No value"
    // title — never a locally constructed, untitled dash span.
    const dash = screen.getByText("—");
    expect(dash).toHaveAttribute("title", "No value");
    expect(dash).toHaveAttribute("role", "presentation");
  });

  it("renders an untitled link when the device has a detail route — its text is its accessible name", () => {
    render(<DeviceCell row={port({ device: "web-prod-01", deviceId: "srv-9" })} />);
    const a = screen.getByRole("link", { name: "web-prod-01" });
    expect(a).toHaveAttribute("href", "/servers/srv-9");
    expect(a).not.toHaveAttribute("title");
    expect(a.className).toContain("cf-resource-link");
  });
});

describe("NetworksDetailClient — Ports Status cell unknown-status fallback", () => {
  it("renders an unmapped Neutron status as the raw string VERBATIM — never Title-cased", () => {
    render(<StatusPill state="pending_delete" />);
    expect(screen.getByText("pending_delete")).toBeInTheDocument();
    expect(screen.queryByText("Pending_delete")).not.toBeInTheDocument();
  });

  it("still Title-cases the mapped buckets (active/down/build/error keep their own labels)", () => {
    render(<StatusPill state="active" />);
    expect(screen.getByText("Active")).toBeInTheDocument();
  });
});

describe("resolveNetworkStatus — detail-header kind fallback", () => {
  it("never synthesizes the green success dot for an unrecognized status", () => {
    expect(resolveNetworkStatus("PENDING_UPDATE")).toEqual({ kind: "neutral", label: "PENDING_UPDATE" });
  });

  it("keeps the mapped ACTIVE/DOWN/BUILD/ERROR presentations", () => {
    expect(resolveNetworkStatus("ACTIVE")).toEqual({ kind: "success", label: "Active" });
    expect(resolveNetworkStatus("ERROR")).toEqual({ kind: "error", label: "Error" });
  });

  it("never synthesizes a success kind for any value it does not recognize", () => {
    // Falling back to the ACTIVE presentation would show a green dot labelled
    // "Active" over a status the UI has never been taught.
    for (const raw of ["PENDING_DELETE", "", "active", "unknown"]) {
      expect(resolveNetworkStatus(raw).kind).not.toBe("success");
    }
  });

  it("is case-sensitive — it does not guess at a near-miss", () => {
    // "active" lowercase is not Neutron's "ACTIVE"; reporting it verbatim as
    // unknown is honest, silently upgrading it to success is not.
    expect(resolveNetworkStatus("active")).toEqual({ kind: "neutral", label: "active" });
  });
});

describe("NetworksDetailClient — Security Groups cell deep-links per-id (not the flat collection route)", () => {
  it("links each attached group to its per-id detail route, not the bare /security-groups list", () => {
    render(<SgLinksCell row={port({ securityGroups: "sg-1111, sg-2222" })} />);
    const a = screen.getByRole("link", { name: "sg-1111" });
    expect(a).toHaveAttribute("href", "/security-groups/sg-1111");
    expect(a).not.toHaveAttribute("title");
    const b = screen.getByRole("link", { name: "sg-2222" });
    expect(b).toHaveAttribute("href", "/security-groups/sg-2222");
  });

  it("renders the muted dash when the port has no attached security groups", () => {
    render(<SgLinksCell row={port({ securityGroups: "—" })} />);
    expect(screen.getByText("—")).toBeInTheDocument();
    expect(screen.queryByRole("link")).toBeNull();
  });
});
