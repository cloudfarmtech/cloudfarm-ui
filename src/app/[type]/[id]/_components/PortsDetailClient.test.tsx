/**
 * PortsDetailClient.test.tsx — offline characterization test of the Ports-detail
 * screen:
 *
 *  - the Overview grid renders the shared Created field BEFORE Updated, not
 *    Updated-then-Created;
 *  - the fourth accordion section heading is Title-Cased ("Address Pairs"),
 *    matching the same screen's "Fixed IPs" / "Security Groups". The sub-resource
 *    noun is "address pair", not "allowed address pair", across the add form, the
 *    remove confirm and the section label;
 *  - the Overview attachment slot is labelled "Attached to".
 *
 * Follows the VolumesDetailClient render-test conventions (jsdom, every data
 * hook stubbed, no network).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import type { PortDetailView } from "@/app/[type]/_components/_lib/port-model";

/* --------------------------- offline hook stubs --------------------------- */

const pushMock = vi.fn();
const replaceMock = vi.fn();
const routerStub = { push: pushMock, replace: replaceMock };
vi.mock("next/navigation", () => ({
  useRouter: () => routerStub,
  useParams: () => ({ id: "port-1" }),
}));

vi.mock("@/lib/auth", () => ({
  getSession: () => ({
    token: "t",
    user: { id: "u", name: "tester" },
    project: { id: "p", name: "proj" },
    roles: ["member"],
  }),
  isAdminRoles: () => false,
}));

vi.mock("@/hooks/use-overview", () => ({
  // Child dialogs (EditPortDialog → useSecurityGroups, etc.) read scope; null
  // scope disables their picker queries so the render stays offline.
  useScope: () => ({ projectId: null, region: null }),
}));

vi.mock("@/components/console/ConsoleShell", () => ({
  ConsoleShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

// Security-groups sub-read is its own Neutron fetch — stub it ready+empty.
vi.mock("@/hooks/use-sg-rules", () => ({
  useSgRules: () => ({ phase: "ready", sections: [], retry: vi.fn() }),
}));

// Action dialogs are exercised by e2e, not here — no-op every mutation.
vi.mock("@/hooks/use-port-detail-actions", () => ({
  usePortDetailActions: () => ({
    editPort: vi.fn(),
    editTags: vi.fn(),
    addFixedIp: vi.fn(),
    addAddressPair: vi.fn(),
    deletePort: vi.fn(),
    detach: vi.fn(),
    removeFixedIp: vi.fn(),
    removeAddressPair: vi.fn(),
  }),
}));

let mockDetail: {
  view: PortDetailView | null;
  pageState: "loading" | "not-found" | "error" | "ready";
  ownerName?: string;
  /** False when the owning instance/router 404s for this project. */
  ownerVisible?: boolean;
  subnets: [];
  refetch: () => void;
};
vi.mock("@/hooks/use-port-detail", () => ({
  usePortDetail: () => mockDetail,
}));

function populatedView(): PortDetailView {
  return {
    id: "port-1",
    name: "reserved-db-vip",
    networkId: "net-1",
    networkName: "prod-net",
    fixedIps: [{ ip: "10.0.0.5", subnetId: "sub-1", subnetName: "prod-subnet" }],
    status: "DOWN",
    adminStateUp: true,
    macAddress: "fa:16:3e:aa:bb:cc",
    deviceOwner: "",
    deviceId: "",
    securityGroups: [],
    portSecurityEnabled: true,
    projectId: "p",
    tags: ["db"],
    description: "Reserved VIP for the primary DB.",
    createdAt: "2025-01-15T09:30:00Z",
    updatedAt: "2025-01-20T16:45:00Z",
    allowedAddressPairs: [],
  };
}

// Import AFTER the mocks are registered.
import { PortsDetailClient } from "./PortsDetailClient";

function renderClient() {
  const queryClient = new QueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <PortsDetailClient />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  pushMock.mockClear();
  replaceMock.mockClear();
  cleanup();
});

describe("PortsDetailClient — Overview field order", () => {
  it("renders the shared Created field BEFORE Updated, never Updated-then-Created", () => {
    mockDetail = { view: populatedView(), pageState: "ready", subnets: [], refetch: vi.fn() };
    const { container } = renderClient();

    const labels = Array.from(
      container.querySelectorAll('[class*="ovLabel"]:not([class*="ovLabelRow"])'),
    ).map((el) => el.textContent);

    expect(labels).toEqual([
      "Admin State",
      "Attached to",
      "Network",
      "MAC Address",
      "Created",
      "Updated",
      "Port Security",
      "Tags",
      "Description",
    ]);
    // Guard the Updated-then-Created inversion.
    expect(labels.indexOf("Created")).toBeLessThan(labels.indexOf("Updated"));
  });
});

describe("PortsDetailClient — Fixed IPs subnet cell tone", () => {
  it("renders the shared MissDash when a fixed IP's subnet is genuinely absent (no name AND no id)", () => {
    const view = populatedView();
    view.fixedIps = [{ ip: "10.0.0.5", subnetId: "", subnetName: undefined }];
    mockDetail = { view, pageState: "ready", subnets: [], refetch: vi.fn() };
    const { container } = renderClient();
    fireEvent.click(screen.getByRole("button", { name: /Fixed IPs/ }));

    expect(container.querySelector('[class*="unlinkedStrong"]')).toBeNull();
    // The ONE shared empty-value primitive — role=presentation + "No value"
    // title — never a locally constructed, untitled muted dash span.
    const dash = screen.getByText("—");
    expect(dash).toHaveAttribute("role", "presentation");
    expect(dash).toHaveAttribute("title", "No value");
  });

  it("renders non-muted strong text when the subnet is present but unroutable", () => {
    const view = populatedView();
    view.fixedIps = [{ ip: "10.0.0.5", subnetId: "sub-1", subnetName: "prod-subnet" }];
    mockDetail = { view, pageState: "ready", subnets: [], refetch: vi.fn() };
    const { container } = renderClient();
    fireEvent.click(screen.getByRole("button", { name: /Fixed IPs/ }));

    const strong = container.querySelector('[class*="unlinkedStrong"]');
    expect(strong).not.toBeNull();
    expect(strong?.textContent).toBe("prod-subnet");
  });
});

// The Fixed IPs table has no emptyAction, unlike Address pairs, which both passes
// one AND keeps a persistent Add below the populated table. "Add fixed IP" lives
// ONLY in the header/More action bar for this section — see
// e2e/ports-detail.spec.ts for the same distinction.
describe("PortsDetailClient — Fixed IPs empty state has no in-section Add", () => {
  it("shows the empty message with no Add button inside the section itself", () => {
    const view = populatedView();
    view.fixedIps = [];
    mockDetail = { view, pageState: "ready", subnets: [], refetch: vi.fn() };
    const { container } = renderClient();
    fireEvent.click(screen.getByRole("button", { name: /Fixed IPs/ }));

    const sec = container.querySelector<HTMLElement>("#section-fixedips")!;
    expect(sec).toBeTruthy();
    expect(within(sec).getByText("No fixed IPs: this port holds no addresses.")).toBeInTheDocument();
    expect(within(sec).queryByRole("button", { name: "Add fixed IP" })).toBeNull();
  });
});

describe("PortsDetailClient — address-pairs section heading casing", () => {
  it("renders the Title-Cased 'Address Pairs' heading, not sentence-case", () => {
    mockDetail = { view: populatedView(), pageState: "ready", subnets: [], refetch: vi.fn() };
    renderClient();

    expect(screen.getByText("Address Pairs")).toBeInTheDocument();
    expect(screen.queryByText("Address pairs")).toBeNull();
    // The long noun is not used in the section label.
    expect(screen.queryByText(/Allowed Address Pairs/i)).toBeNull();
    // Sits alongside the other Title-Cased section headings on the same screen.
    expect(screen.getByText("Fixed IPs")).toBeInTheDocument();
    expect(screen.getByText("Security Groups")).toBeInTheDocument();
  });
});

/* ---------------------------------------------------------------------------
 * Copy of the attachment slot: a router port's Overview value, and the
 * unresolved-owner path, which the e2e mock never exercises because it always
 * resolves an owner name.
 * ------------------------------------------------------------------------- */

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

function instanceView(): PortDetailView {
  return { ...populatedView(), deviceOwner: "compute:az1", deviceId: "00000000-1111-4222-8333-444444444444" };
}

describe("PortsDetailClient — the attachment slot under the Attached to label", () => {
  it("renders the BARE instance name, never the preposition twice", () => {
    const view = { ...instanceView(), serverName: "web-01" };
    mockDetail = { view, pageState: "ready", subnets: [], refetch: vi.fn(), ownerName: "web-01" };
    renderClient();

    // Label "Attached to" + value "web-01" — not "Attached to web-01", which
    // would read "Attached to | Attached to web-01" against the field label.
    expect(screen.getByText("web-01")).toBeInTheDocument();
    expect(screen.queryByText("Attached to web-01")).toBeNull();
  });

  it("renders the router's resolved NAME as the anchor, 'Router interface' as a separate muted category marker — never the bare category standing in for the identity", () => {
    const view = { ...populatedView(), deviceOwner: "network:router_interface", deviceId: "r-1" };
    mockDetail = { view, pageState: "ready", subnets: [], refetch: vi.fn(), ownerName: "prod-router" };
    renderClient();

    const link = screen.getByRole("link", { name: "prod-router" });
    expect(link).toHaveAttribute("href", "/routers/r-1");
    expect(link).not.toHaveAttribute("title");
    // The category still reads on the page, just never as the anchor text.
    expect(screen.getByText("· Router interface")).toBeInTheDocument();
    expect(screen.queryByText("Router interface", { exact: true })).toBeNull();
  });

  it("falls back to 'a router' (never a raw UUID) when the router name can't be resolved, category marker still present", () => {
    const view = { ...populatedView(), deviceOwner: "network:router_interface", deviceId: "r-1" };
    mockDetail = { view, pageState: "ready", subnets: [], refetch: vi.fn(), ownerName: undefined };
    renderClient();

    expect(screen.getByText("a router")).toBeInTheDocument();
    expect(screen.getByText("· Router interface")).toBeInTheDocument();
    expect((screen.getByText("a router").closest("a,span")?.textContent ?? "")).not.toMatch(UUID_RE);
  });

  it("never renders a raw device UUID when the owner read fails", () => {
    // An Octavia-owned amphora port whose instance lives in another project: the
    // Nova read 404s and ownerName is absent.
    mockDetail = { view: instanceView(), pageState: "ready", subnets: [], refetch: vi.fn(), ownerName: undefined };
    const { container } = renderClient();

    expect(container.textContent ?? "").not.toMatch(UUID_RE);
    expect(screen.getByText("an instance")).toBeInTheDocument();
  });

  it("the Detach consequence names 'The instance', not a device id", () => {
    // The consequence falls back to the literal "The instance" when `ownerName`
    // is absent; the device id is never used as the fallback.
    mockDetail = { view: instanceView(), pageState: "ready", subnets: [], refetch: vi.fn(), ownerName: undefined };
    renderClient();

    fireEvent.click(screen.getByRole("button", { name: "Detach" }));
    const dlg = screen.getByRole("dialog");
    expect(dlg.textContent ?? "").toContain("The instance loses this network interface");
    expect(dlg.textContent ?? "").not.toMatch(UUID_RE);
  });
});

/* ========================================================================== *
 * An owner this project cannot read is not a destination
 * ========================================================================== */

describe("PortsDetailClient — an unreadable owner disables Detach and withholds the link", () => {
  it("disables Detach when the owning instance is not visible in this project", () => {
    // A Trove-managed server lives in a service project, so GET /servers/{id}
    // 404s. Nova's detach against it can only fail — and the control would read
    // as though a managed database's NIC were ours to pull.
    mockDetail = {
      view: instanceView(),
      pageState: "ready",
      subnets: [],
      refetch: vi.fn(),
      ownerName: undefined,
      ownerVisible: false,
    };
    renderClient();

    expect(screen.getByRole("button", { name: "Detach" })).toBeDisabled();
    expect(screen.queryByRole("link", { name: "Go to instance" })).toBeNull();
    expect(screen.getByRole("button", { name: "Go to instance" })).toBeDisabled();
  });

  it("renders the attachment as plain text, never an anchor that lands on 'Instance not found'", () => {
    mockDetail = {
      view: instanceView(),
      pageState: "ready",
      subnets: [],
      refetch: vi.fn(),
      ownerName: undefined,
      ownerVisible: false,
    };
    const { container } = renderClient();

    expect(screen.getByText("an instance")).toBeInTheDocument();
    expect(container.querySelector('a[href^="/servers/"]')).toBeNull();
  });

  it("leaves a readable owner exactly as it was — link and Detach both live", () => {
    mockDetail = {
      view: { ...instanceView(), serverName: "web-01" },
      pageState: "ready",
      subnets: [],
      refetch: vi.fn(),
      ownerName: "web-01",
      ownerVisible: true,
    };
    renderClient();

    expect(screen.getByRole("button", { name: "Detach" })).not.toBeDisabled();
    expect(screen.getByRole("link", { name: "Go to instance" })).toHaveAttribute(
      "href",
      "/servers/00000000-1111-4222-8333-444444444444",
    );
  });

  it("withholds a deleted router's link the same way", () => {
    const view = { ...populatedView(), deviceOwner: "network:router_interface", deviceId: "r-1" };
    mockDetail = {
      view,
      pageState: "ready",
      subnets: [],
      refetch: vi.fn(),
      ownerName: undefined,
      ownerVisible: false,
    };
    const { container } = renderClient();

    expect(screen.getByRole("button", { name: "Go to router" })).toBeDisabled();
    expect(container.querySelector('a[href^="/routers/"]')).toBeNull();
    expect(screen.getByText("a router")).toBeInTheDocument();
  });
});

describe("PortsDetailClient — disabled/protected row action carries the gate reason in its ReasonTooltip, not `aria-label`", () => {
  it("Remove fixed IP keeps the plain verb-phrase accessible name; the reason rides only in the ReasonTooltip", async () => {
    mockDetail = { view: instanceView(), pageState: "ready", subnets: [], refetch: vi.fn() };
    renderClient();
    fireEvent.click(screen.getByRole("button", { name: /Fixed IPs/ }));

    const btn = screen.getByRole("button", { name: "Remove fixed IP 10.0.0.5" });
    expect(btn).toBeDisabled();
    expect(btn).not.toHaveAttribute("title");
    // Disabled — the button itself can't receive focus, so ReasonTooltip's
    // own wrapper span is the tab stop that surfaces the reason.
    const trigger = btn.closest("[tabindex]") as HTMLElement;
    expect(trigger).not.toBeNull();
    fireEvent.focus(trigger);
    expect(
      await screen.findByText("Managed by its instance. Detach it from the instance to change or delete this port."),
    ).toBeInTheDocument();
  });

  it("Remove address pair keeps the plain verb-phrase accessible name; the reason rides only in the ReasonTooltip", async () => {
    const view = { ...instanceView(), allowedAddressPairs: [{ ip: "203.0.113.9", mac: "fa:16:3e:11:22:33" }] };
    mockDetail = { view, pageState: "ready", subnets: [], refetch: vi.fn() };
    renderClient();
    fireEvent.click(screen.getByRole("button", { name: /Address Pairs/ }));

    const btn = screen.getByRole("button", { name: "Remove address pair 203.0.113.9" });
    expect(btn).toBeDisabled();
    expect(btn).not.toHaveAttribute("title");
    const trigger = btn.closest("[tabindex]") as HTMLElement;
    expect(trigger).not.toBeNull();
    fireEvent.focus(trigger);
    expect(
      await screen.findByText("Managed by its instance. Detach it from the instance to change or delete this port."),
    ).toBeInTheDocument();
  });
});
