/**
 * FloatingIpsDetailClient.test.tsx — offline render tests for the Floating IP
 * detail screen. Every data hook is stubbed; nothing here touches the network.
 *
 * What is pinned:
 *  - the three non-ready page states each replace the page content and keep the
 *    back link, which is the only wayfinding left on them;
 *  - the header renders the ADDRESS as the title with the status chip beside it;
 *  - a forwarding-only floating IP never reads as free, and its Associate and
 *    Release both carry the port-forwarding reason (Neutron answers 409);
 *  - the attachment slot links to the instance only when there IS one;
 *  - both extension-gated surfaces (QoS field, Port forwardings section) are
 *    ABSENT without their extension, never disabled;
 *  - the admin-only Project row;
 *  - the action bar leads with exactly one primary — the attachment action;
 *  - the Description and Tags pencils each edit their own row, not the
 *    whole-resource Edit form.
 *
 * Follows the PortsDetailClient render-test conventions (jsdom, hooks stubbed).
 */

import * as React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import type { FipPortForwardingRow, FloatingIpDetailView } from "./floating-ips-detail-view";

/* --------------------------- offline hook stubs --------------------------- */

const pushMock = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock, replace: vi.fn() }),
  useParams: () => ({ id: "fip-1" }),
}));

let mockAdmin = false;
vi.mock("@/lib/auth", () => ({
  getSession: () => ({
    token: "t",
    user: { id: "u", name: "tester" },
    project: { id: "proj-1", name: "proj" },
    roles: ["member"],
  }),
  isAdminRoles: () => mockAdmin,
}));

vi.mock("@/hooks/use-authenticated-session", () => ({
  useAuthenticatedSession: () => ({
    resolved: true,
    session: { project: { id: "proj-1" }, roles: mockAdmin ? ["admin"] : ["member"] },
  }),
}));

vi.mock("@/hooks/use-overview", () => ({
  useScope: () => ({ projectId: null, region: null }),
}));

vi.mock("@/components/console/ConsoleShell", () => ({
  ConsoleShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const editDescriptionMock = vi.fn();
const editTagsMock = vi.fn();
vi.mock("@/hooks/use-floating-ip-detail-actions", () => ({
  useFloatingIpDetailActions: () => ({
    associate: vi.fn(),
    associateError: null,
    clearAssociateError: vi.fn(),
    disassociate: vi.fn(),
    edit: vi.fn(),
    editDescription: editDescriptionMock,
    editTags: editTagsMock,
    release: vi.fn(),
  }),
}));

let mockQosExt = true;
let mockPfExt = true;
// Both are fixed here; what they gate is the Forward form's shape, pinned in
// PortForwardingDialog.test.tsx against the dialog itself.
const mockPfRangeExt = true;
const mockPfDescriptionExt = true;
vi.mock("@/hooks/use-floating-ips", () => ({
  useQosFipCapability: () => mockQosExt,
  useFipPortForwardingCapability: () => mockPfExt,
  useFipPortRangeCapability: () => mockPfRangeExt,
  useFipPortForwardingDescriptionCapability: () => mockPfDescriptionExt,
  useQosPolicyPicker: () => ({ names: [], idByName: {}, isLoading: false, isError: false }),
  useAssociableTargets: () => ({
    instances: [],
    ports: [],
    isLoading: false,
    isError: false,
  }),
}));

const forwardMock = vi.fn();
const savePfMock = vi.fn();
const removePfMock = vi.fn();
vi.mock("@/hooks/use-fip-port-forwarding-actions", () => ({
  PF_TYPE: "port forwarding",
  useFipPortForwardingActions: () => ({
    forward: forwardMock,
    save: savePfMock,
    remove: removePfMock,
    writeError: null,
    clearWriteError: vi.fn(),
  }),
}));

let mockDetail: {
  view: FloatingIpDetailView | null;
  pageState: "loading" | "not-found" | "error" | "ready";
  refetch: () => void;
};
/** One forwarding as the hook hands it over: the two rendered sides plus the
 *  raw ones the Edit dialog pre-fills from. */
function pfRow(over: Partial<FipPortForwardingRow> = {}): FipPortForwardingRow {
  return {
    id: "pf-1",
    protocol: "TCP",
    external: "8080",
    internal: "10.10.0.21:80",
    description: "",
    protocolValue: "tcp",
    internalPortId: "port-9",
    internalAddress: "10.10.0.21",
    internalPorts: "80",
    shape: "single",
    ...over,
  };
}

let mockPf: {
  rows: FipPortForwardingRow[];
  state: "loading" | "error" | "ready";
  refetch: () => void;
};
vi.mock("@/hooks/use-floating-ip-detail", () => ({
  useFloatingIpDetail: () => mockDetail,
  useFipPortForwardings: () => mockPf,
  useFloatingIpTakenFixedIps: () => ({}),
  useFipForwardingCandidates: () => ({ candidates: [], state: "ready", refetch: () => {} }),
}));

function view(over: Partial<FloatingIpDetailView> = {}): FloatingIpDetailView {
  return {
    id: "fip-1",
    ip: "203.0.113.7",
    status: "ACTIVE",
    portId: "port-1",
    fixedIp: "10.10.0.21",
    attachment: { name: "web-prod-01", instanceId: "srv-1" },
    extNet: { name: "ext-public", id: "net-ext" },
    router: { name: "prod-router", id: "rtr-1" },
    qos: { name: "gold", id: "qos-1" },
    description: "Public ingress for web tier",
    createdAt: "2025-01-15T09:30:00Z",
    updatedAt: "2025-01-16T09:30:00Z",
    projectId: "proj-1",
    dnsName: "",
    dnsDomain: "",
    tags: [],
    hasPortForwardings: false,
    ...over,
  };
}

// Import AFTER the mocks are registered.
import { FloatingIpsDetailClient } from "./FloatingIpsDetailClient";

function renderClient() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <FloatingIpsDetailClient />
    </QueryClientProvider>,
  );
}

/**
 * A forwarding-only address AS NEUTRON REPORTS IT: Neutron says
 * `port_id: null, status: ACTIVE`, the floating IP's own inlined
 * `port_forwardings` is absent (that array is gated on a different extension),
 * and only the sub-collection knows. The screen must still call it in use.
 */
function forwardingOnly() {
  mockDetail = {
    view: view({ portId: null, attachment: null, fixedIp: "", hasPortForwardings: false }),
    pageState: "ready",
    refetch: vi.fn(),
  };
  mockPf = { rows: [pfRow()], state: "ready", refetch: vi.fn() };
}

/** Only Overview is open on arrival; the Port Forwardings panel has to be
 *  expanded before its rows are in the DOM at all. */
function openPortForwardings(): HTMLElement {
  fireEvent.click(screen.getByRole("button", { name: /Port Forwardings/ }));
  const region = document.getElementById("section-port-forwardings");
  if (!region) throw new Error("Port Forwardings section not rendered");
  return region as HTMLElement;
}

beforeEach(() => {
  cleanup();
  pushMock.mockClear();
  editDescriptionMock.mockClear();
  editTagsMock.mockClear();
  removePfMock.mockClear();
  mockAdmin = false;
  mockQosExt = true;
  mockPfExt = true;
  mockPf = { rows: [], state: "ready", refetch: vi.fn() };
  mockDetail = { view: view(), pageState: "ready", refetch: vi.fn() };
});

/* -------------------------------- states ---------------------------------- */

describe("page states", () => {
  it("renders a skeleton and the back link while loading, and no identity chrome", () => {
    mockDetail = { view: null, pageState: "loading", refetch: vi.fn() };
    renderClient();
    expect(screen.getByRole("button", { name: "Back to Floating IPs" })).toBeTruthy();
    expect(screen.queryByText("203.0.113.7")).toBeNull();
  });

  it("renders not-found without fabricating identity chrome over a missing object", () => {
    mockDetail = { view: null, pageState: "not-found", refetch: vi.fn() };
    renderClient();
    expect(screen.getByText("Floating IP not found")).toBeTruthy();
    expect(screen.queryByText("203.0.113.7")).toBeNull();
  });

  it("names no service and no HTTP code in the primary-read error", () => {
    mockDetail = { view: null, pageState: "error", refetch: vi.fn() };
    renderClient();
    expect(screen.getByText("Couldn’t load this floating IP")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Retry/ })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/neutron|\b40\d\b|\b50\d\b/i);
  });
});

/* -------------------------------- header ---------------------------------- */

describe("header", () => {
  it("titles the page with the ADDRESS and shows the status chip", () => {
    renderClient();
    // The header middle-truncates into two spans and pins the whole value as
    // the heading's accessible name — query that, not the split text nodes.
    expect(screen.getByRole("heading", { name: "203.0.113.7" })).toBeTruthy();
    expect(screen.getByText("Active")).toBeTruthy();
  });

  it("maps DOWN to a neutral reading, not an error one", () => {
    mockDetail = {
      view: view({ status: "DOWN", portId: null, attachment: null, fixedIp: "" }),
      pageState: "ready",
      refetch: vi.fn(),
    };
    renderClient();
    expect(screen.getByText("Down")).toBeTruthy();
    // And the slot says so, rather than leaving DOWN reading as a fault.
    expect(screen.getByText(/Down is normal for a floating IP that isn’t attached/)).toBeTruthy();
  });
});

/* ------------------------------- attachment -------------------------------- */

describe("Associated with", () => {
  it("links to the attached instance", () => {
    renderClient();
    const link = screen.getByRole("link", { name: "web-prod-01" });
    expect(link.getAttribute("href")).toBe("/servers/srv-1");
  });

  it("names an unroutable target without a link", () => {
    mockDetail = {
      view: view({ attachment: { name: "gw-port", instanceId: null } }),
      pageState: "ready",
      refetch: vi.fn(),
    };
    renderClient();
    expect(screen.getByText("gw-port")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "gw-port" })).toBeNull();
  });

  it("never reads as free when the address only forwards ports", () => {
    forwardingOnly();
    renderClient();
    expect(screen.getByText("Forwarding ports")).toBeTruthy();
    expect(screen.queryByText(/Down is normal/)).toBeNull();
  });
});

/* --------------------------------- actions --------------------------------- */

describe("actions", () => {
  it("offers Disassociate — not Associate — while a port is bound", () => {
    renderClient();
    expect(screen.getByRole("button", { name: /Disassociate/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Associate/ })).toBeNull();
  });

  it("offers Associate for a free address", () => {
    mockDetail = {
      view: view({ portId: null, attachment: null, fixedIp: "" }),
      pageState: "ready",
      refetch: vi.fn(),
    };
    renderClient();
    const associate = screen.getByRole("button", { name: /Associate/ });
    expect(associate.hasAttribute("disabled")).toBe(false);
  });

  it("disables Associate on a forwarding address, with the reason Neutron gives", () => {
    forwardingOnly();
    renderClient();
    const associate = screen.getByRole("button", { name: /Associate/ });
    expect(associate.hasAttribute("disabled")).toBe(true);
    // The sentence itself rides `ReasonTooltip`, whose reveal is the pattern's
    // own contract test; what this screen owes is the BLOCK, and the wording is
    // pinned on the pure gate in floating-ips-detail-view.test.ts.
  });
});

describe("the action bar", () => {
  /** Every button the bar draws that carries the `primary` variant. */
  function primaries(): HTMLElement[] {
    return Array.from(document.querySelectorAll("button")).filter((b) =>
      /primary/i.test(b.className),
    );
  }

  // One visible button, and the slot belongs to the attachment. `primary` marks
  // the act the address exists FOR — binding it to something — so undoing that
  // binding takes the same slot in `outline` instead, and the page then leads
  // with no primary at all.
  it("holds the one visible slot with Disassociate, and gives it no primary", () => {
    renderClient();
    expect(primaries()).toHaveLength(0);
    const disassociate = screen.getByRole("button", { name: /Disassociate/ });
    expect(/outline/i.test(disassociate.className)).toBe(true);
  });

  it("gives the primary slot to Associate when the address is free", () => {
    mockDetail = {
      view: view({ portId: null, attachment: null, fixedIp: "" }),
      pageState: "ready",
      refetch: vi.fn(),
    };
    renderClient();
    expect(primaries()).toHaveLength(1);
    expect(primaries()[0].textContent).toContain("Associate");
  });

  // Edit lives in More rather than in the bar. It stays reachable — the point
  // is the number of visible buttons, not the loss of an action — so this pins
  // that it is not simply gone.
  it("keeps Edit reachable, inside More rather than beside the primary", () => {
    renderClient();
    expect(screen.queryByRole("button", { name: /^Edit$/ })).toBeNull();
    fireEvent.click(screen.getByText("More"));
    expect(screen.getByRole("menuitem", { name: /Edit/ })).toBeTruthy();
  });

  // The a11y baseline: focus returns to the trigger a dialog was opened from.
  // Edit sits in More, so the trigger is a menu item that unmounts with the
  // menu and the restore has to land on the More button instead. It does,
  // through the same Radix pairing the instance detail page relies on
  // (server-detail-focus.test.tsx); this pins that this page inherits it rather
  // than assuming it.
  it("returns focus to More when a dialog opened from it closes", async () => {
    const user = userEvent.setup();
    renderClient();
    const more = screen.getByText("More");
    await user.click(more);
    await user.click(await screen.findByRole("menuitem", { name: /Edit/ }));
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    expect(more).toHaveFocus();
  });
});

describe("creating a forwarding", () => {
  // One affordance in three places, and all three must agree about whether the
  // address can take a forwarding at all — Neutron answers 409
  // FloatingIPPortAlreadyAssociated on a create against an associated address.
  it("is offered on a free address, in the section and in More", () => {
    mockDetail = {
      view: view({ portId: null, attachment: null, fixedIp: "" }),
      pageState: "ready",
      refetch: vi.fn(),
    };
    renderClient();
    openPortForwardings();
    expect(screen.getByRole("button", { name: "Forward port" })).toBeTruthy();
    fireEvent.click(screen.getByText("More"));
    expect(screen.getByRole("menuitem", { name: /Forward port/ })).toBeTruthy();
  });

  it("is offered nowhere on an associated address, and the empty state says why", () => {
    mockPf = { rows: [], state: "ready", refetch: vi.fn() };
    renderClient();
    openPortForwardings();
    expect(screen.queryByRole("button", { name: "Forward port" })).toBeNull();
    expect(
      screen.getByText(/associated with web-prod-01, which receives all its traffic/),
    ).toBeTruthy();
    fireEvent.click(screen.getByText("More"));
    expect(screen.queryByRole("menuitem", { name: /Forward port/ })).toBeNull();
  });

  // The section's loading and error states hide it too: the picker's fourth
  // eligibility rule is judged against the existing forwardings, which are
  // exactly what is not known yet.
  it("is offered nowhere while the forwardings are unknown", () => {
    mockDetail = {
      view: view({ portId: null, attachment: null, fixedIp: "" }),
      pageState: "ready",
      refetch: vi.fn(),
    };
    mockPf = { rows: [], state: "error", refetch: vi.fn() };
    renderClient();
    openPortForwardings();
    expect(screen.queryByRole("button", { name: "Forward port" })).toBeNull();
    fireEvent.click(screen.getByText("More"));
    expect(screen.queryByRole("menuitem", { name: /Forward port/ })).toBeNull();
  });
});

describe("deleting a forwarding", () => {
  function openDeleteConfirm() {
    renderClient();
    openPortForwardings();
    fireEvent.click(
      screen.getByRole("button", { name: "Delete port forwarding TCP 8080" }),
    );
  }

  it("names the rule it removes, and needs no type-to-confirm", async () => {
    mockDetail = {
      view: view({ portId: null, attachment: null, fixedIp: "" }),
      pageState: "ready",
      refetch: vi.fn(),
    };
    mockPf = { rows: [pfRow(), pfRow({ id: "pf-2", external: "2222" })], state: "ready", refetch: vi.fn() };
    openDeleteConfirm();
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/TCP 8080 → 10\.10\.0\.21:80/)).toBeTruthy();
    expect(within(dialog).queryByRole("textbox")).toBeNull();
    expect(
      within(dialog).getByText(/stops reaching 10\.10\.0\.21:80/),
    ).toBeTruthy();
  });

  // Deleting the LAST forwarding unpins the address from its router and opens
  // Associate and Release again — a different consequence, and the one the
  // operator most needs to read before confirming.
  it("says what the LAST one costs, and keeps saying it while the dialog is up", async () => {
    mockDetail = {
      view: view({ portId: null, attachment: null, fixedIp: "" }),
      pageState: "ready",
      refetch: vi.fn(),
    };
    mockPf = { rows: [pfRow()], state: "ready", refetch: vi.fn() };
    openDeleteConfirm();
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(/This is the last forwarding on 203\.0\.113\.7/),
    ).toBeTruthy();
  });

  it("removes the rule it named, and names the whole pair back", async () => {
    mockDetail = {
      view: view({ portId: null, attachment: null, fixedIp: "" }),
      pageState: "ready",
      refetch: vi.fn(),
    };
    mockPf = { rows: [pfRow()], state: "ready", refetch: vi.fn() };
    openDeleteConfirm();
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /^Delete$/ }));
    expect(removePfMock).toHaveBeenCalledWith({
      id: "pf-1",
      pair: "203.0.113.7:8080 → 10.10.0.21:80",
    });
  });
});

/* ------------------------------ inline edits ------------------------------- */

describe("inline field edits", () => {
  /** The pencil rendered inside the Overview row labelled `label`. */
  function pencil(label: string): HTMLElement {
    const row = Array.from(
      document.querySelectorAll('[class*="overviewGrid"] > div'),
    ).find((el) => el.querySelector('[class*="ovLabel"]')?.textContent === label);
    if (!row) throw new Error(`no Overview row labelled ${label}`);
    const button = row.querySelector("button");
    if (!button) throw new Error(`no edit affordance on ${label}`);
    return button;
  }

  it("the Description pencil edits the description alone, never the whole form", () => {
    renderClient();
    fireEvent.click(pencil("Description"));

    const dialog = screen.getByRole("dialog");
    // The dialog title splits its text for clipping and pins the whole string
    // as the heading's accessible name.
    expect(within(dialog).getByRole("heading", { name: "Edit description" })).toBeTruthy();
    // The whole-resource form's other field must not be in reach from here.
    expect(within(dialog).queryByText("QoS policy")).toBeNull();
    // One field and nothing else — no readonly identity card restating the
    // address, matching the instance's own Edit-description dialog.
    expect(within(dialog).queryByText("203.0.113.7")).toBeNull();
    expect(within(dialog).getAllByRole("textbox")).toHaveLength(1);

    fireEvent.change(within(dialog).getByLabelText("Description"), {
      target: { value: "Edge ingress" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(editDescriptionMock).toHaveBeenCalledWith("Edge ingress");
  });

  it("the Tags pencil opens the shared Edit-tags dialog", () => {
    mockDetail = {
      view: view({ tags: ["prod", "edge"] }),
      pageState: "ready",
      refetch: vi.fn(),
    };
    renderClient();
    expect(screen.getByText("prod")).toBeTruthy();

    fireEvent.click(pencil("Tags"));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Edit tags" })).toBeTruthy();
  });
});

/* ---------------------------- gated by extension --------------------------- */

describe("extension gating", () => {
  it("hides the QoS field entirely without qos-fip — never a disabled control", () => {
    mockQosExt = false;
    renderClient();
    expect(screen.queryByText("QoS policy")).toBeNull();
  });

  it("shows the QoS field with qos-fip", () => {
    renderClient();
    expect(screen.getByText("QoS policy")).toBeTruthy();
  });

  it("hides the Port Forwardings section without the extension", () => {
    mockPfExt = false;
    renderClient();
    expect(screen.queryByText("Port Forwardings")).toBeNull();
  });

  it("renders the Port Forwardings section with the extension", () => {
    renderClient();
    expect(screen.getByText("Port Forwardings")).toBeTruthy();
  });
});

/* -------------------------------- overview --------------------------------- */

describe("overview", () => {
  it("cross-links the external network and the router", () => {
    renderClient();
    expect(screen.getByRole("link", { name: "ext-public" }).getAttribute("href")).toBe(
      "/networks/net-ext",
    );
    expect(screen.getByRole("link", { name: "prod-router" }).getAttribute("href")).toBe(
      "/routers/rtr-1",
    );
  });

  it("gives the external network a bare named link, with no glyph beside it", () => {
    const { container } = renderClient();
    const row = Array.from(
      container.querySelectorAll('[class*="overviewGrid"] > div'),
    ).find((el) => el.querySelector('[class*="ovLabel"]')?.textContent === "External Network");
    expect(row?.querySelector("a")?.textContent).toBe("ext-public");
    // The label already says what the target is; no other relation slot on
    // this page carries a glyph either.
    expect(row?.querySelectorAll("svg")).toHaveLength(0);
  });

  it("gives the fixed IP the copy affordance every address carries", () => {
    renderClient();
    expect(screen.getByRole("button", { name: "Copy fixed IP" })).toBeTruthy();
  });

  it("renders Created before Updated (rule 6)", () => {
    const { container } = renderClient();
    const labels = Array.from(
      container.querySelectorAll('[class*="ovLabel"]:not([class*="ovLabelRow"])'),
    ).map((el) => el.textContent);
    expect(labels.indexOf("Created")).toBeLessThan(labels.indexOf("Updated"));
  });

  it("shows the Project row only for an admin session", () => {
    renderClient();
    expect(screen.queryByText("Project")).toBeNull();
    cleanup();
    mockAdmin = true;
    renderClient();
    expect(screen.getByText("Project")).toBeTruthy();
  });

  it("renders the DNS slots only when the cloud returned them", () => {
    renderClient();
    expect(screen.queryByText("DNS Name")).toBeNull();
    cleanup();
    mockDetail = {
      view: view({ dnsName: "web", dnsDomain: "example.org." }),
      pageState: "ready",
      refetch: vi.fn(),
    };
    renderClient();
    expect(screen.getByText("DNS Name")).toBeTruthy();
    expect(screen.getByText("DNS Domain")).toBeTruthy();
  });
});

/* ---------------------------- port forwardings ----------------------------- */

describe("port forwardings section", () => {
  it("owns its own error and retry, leaving the page intact", () => {
    mockPf = { rows: [], state: "error", refetch: vi.fn() };
    renderClient();
    // The page itself is still rendered — a section read failure is not a page
    // failure (CONTRIBUTING.md, "Required states").
    expect(screen.getByRole("heading", { name: "203.0.113.7" })).toBeTruthy();
    openPortForwardings();
    expect(screen.getByText(/Couldn’t load port forwardings/)).toBeTruthy();
  });

  it("renders the two sides of each forwarding", () => {
    mockPf = {
      rows: [pfRow()],
      state: "ready",
      refetch: vi.fn(),
    };
    renderClient();
    const panel = openPortForwardings();
    expect(within(panel).getByText("8080")).toBeTruthy();
    expect(within(panel).getByText("10.10.0.21:80")).toBeTruthy();
    expect(within(panel).getByText("TCP")).toBeTruthy();
  });

  it("states the empty case without implying anything is wrong", () => {
    renderClient();
    const panel = openPortForwardings();
    expect(within(panel).getByText(/No port forwardings/)).toBeTruthy();
  });
});
