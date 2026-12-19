/**
 * SecurityGroupsDetailClient.test.tsx — characterization test for the loading
 * and not-found chrome built on the shared `detail-chrome.tsx`
 * (`DetailSkeleton` / `DetailNotFound`) components that the other detail
 * clients also use. The skeleton shape is 5 spec rows + 1 section (the
 * Rules table skeleton).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, cleanup, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider, QueryClient } from "@tanstack/react-query";

import { TooltipProvider } from "@/components/ui/tooltip";

import type { PageState, SecurityGroupDetailView, AssociatedPort } from "./security-groups-detail-view";
import { MOCK_SECURITY_GROUP, MOCK_ASSOCIATED_PORTS } from "./security-groups-detail-view";
import type { PeerGroup } from "@/hooks/use-security-group-detail";
import { DEFAULT_REASON, SHARED_REASON } from "@/app/[type]/_components/security-group-cells";

/* --------------------------- offline hook stubs --------------------------- */

const pushMock = vi.fn();
const replaceMock = vi.fn();
const routerStub = { push: pushMock, replace: replaceMock };
vi.mock("next/navigation", () => ({
  useRouter: () => routerStub,
  useParams: () => ({ id: "sg-1" }),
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
}));

vi.mock("@/components/console/ConsoleShell", () => ({
  ConsoleShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock("@/hooks/use-security-group-detail-actions", () => ({
  useSecurityGroupDetailActions: () => ({
    editGroup: vi.fn(),
    addRule: vi.fn(),
    deleteRule: vi.fn(),
    deleteGroup: vi.fn(),
  }),
}));

let mockPorts: { phase: string; ports: AssociatedPort[]; retry: () => void } = {
  phase: "loading",
  ports: [],
  retry: vi.fn(),
};
vi.mock("@/hooks/use-security-group-ports", () => ({
  useSecurityGroupPorts: () => mockPorts,
}));

let mockDetail: {
  view: SecurityGroupDetailView | null;
  pageState: PageState;
  isError: boolean;
  refetch: () => void;
  peerGroups: PeerGroup[];
};
vi.mock("@/hooks/use-security-group-detail", () => ({
  useSecurityGroupDetail: () => mockDetail,
}));

// Import the component AFTER the mocks are registered.
import { SecurityGroupsDetailClient, RemoteCell } from "./SecurityGroupsDetailClient";

function renderClient() {
  const queryClient = new QueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <SecurityGroupsDetailClient />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  pushMock.mockClear();
  replaceMock.mockClear();
  mockPorts = { phase: "loading", ports: [], retry: vi.fn() };
  cleanup();

  // jsdom has no ResizeObserver, and TooltipContent's Arrow measures itself
  // with one (@radix-ui/react-use-size) — needed because the identity
  // markers' AttributeMarker renders its reason through a real Radix
  // tooltip. Same stub shape as reason-tooltip.test.tsx.
  class StubResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  global.ResizeObserver = StubResizeObserver;
});

describe("SecurityGroupsDetailClient — loading", () => {
  it("renders the SecurityGroups-shape skeleton (5 spec rows / 1 section, DIV leaves), no identity <h1>", () => {
    mockDetail = { view: null, pageState: "loading", isError: false, refetch: vi.fn(), peerGroups: [] };
    const { container } = renderClient();

    const specRows = container.querySelectorAll('[class*="skelSpecCard"] > div');
    // 5 rows: the Shared boolean lives in the identity header, not the Overview
    // grid — the skeleton is hand-counted against that grid, so the two move
    // together.
    expect(specRows.length).toBe(5);
    expect(container.querySelectorAll('[class*="skelSectionCard"]').length).toBe(1);

    // Leaves are DIVs: the shared `.skLabel`/`.skValue` classes set
    // width/height, which a SPAN's default `display: inline` ignores, so SPAN
    // leaves would render as collapsed, invisible bars.
    container.querySelectorAll('[class*="skelSpecCard"] [class*="skLabel"], [class*="skelSpecCard"] [class*="skValue"]').forEach((leaf) => {
      expect(leaf.tagName).toBe("DIV");
    });

    const headerRow = container.querySelector('[class*="skelHeaderRow"]') as HTMLElement;
    expect(headerRow.querySelector('[class*="skIconBox"]')).not.toBeNull();
    expect(headerRow.querySelector('[class*="skTitle"]')).not.toBeNull();
    expect(headerRow.querySelector('[class*="skStatus"]')).not.toBeNull();

    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
  });
});

/* ========================================================================= *
 * Every clip-prone SubResourceTable cell carries a native title equal to its
 * full value.
 * ========================================================================= */
describe("RemoteCell — both branches", () => {
  it("titles the CIDR branch with the full CIDR", () => {
    const cidrRule = MOCK_SECURITY_GROUP.rules.find((r) => r.remote.kind === "cidr")!;
    render(<RemoteCell rule={cidrRule} />);
    const value = cidrRule.remote.cidr ?? "";
    expect(screen.getByText(value)).toHaveAttribute("title", value);
  });

  it("renders the unlinked (no groupId) peer-group branch as plain untitled text", () => {
    // r3/r4 are self-referencing rules with no resolved groupId in the fixture —
    // the ResourceLink no-href branch. The full name does not ride a native
    // title on every row; a clipped one reveals through the clip tooltip.
    const groupRule = MOCK_SECURITY_GROUP.rules.find(
      (r) => r.remote.kind === "group" && r.remote.self && !r.remote.groupId,
    )!;
    render(<RemoteCell rule={groupRule} />);
    const value = groupRule.remote.group ?? "";
    expect(screen.getByText(value)).not.toHaveAttribute("title");
    expect(screen.queryByRole("link")).toBeNull();
  });

  // This very screen IS /security-groups/{id}, so a peer group with a resolved
  // groupId always has a per-id detail route to link to.
  it("cross-links a peer group with a resolved groupId to its own detail route", () => {
    const groupRule = MOCK_SECURITY_GROUP.rules.find(
      (r) => r.remote.kind === "group" && !r.remote.self && r.remote.groupId,
    )!;
    render(<RemoteCell rule={groupRule} />);
    const value = groupRule.remote.group ?? "";
    const link = screen.getByRole("link", { name: value });
    expect(link).toHaveAttribute("href", `/security-groups/${groupRule.remote.groupId}`);
    expect(link).not.toHaveAttribute("title");
  });
});

describe("SecurityGroupsDetailClient — associated ports auto-title", () => {
  it("titles the Port name and the ID cell with their full values", async () => {
    mockDetail = {
      view: MOCK_SECURITY_GROUP,
      pageState: "ready",
      isError: false,
      refetch: vi.fn(),
      peerGroups: [],
    };
    mockPorts = { phase: "ready", ports: MOCK_ASSOCIATED_PORTS, retry: vi.fn() };
    renderClient();

    // The Associated Ports accordion section is collapsed by default (Radix
    // unmounts collapsed content) — open it so its rows are queryable.
    await userEvent.click(screen.getByRole("button", { name: /associated ports/i }));

    const firstPort = MOCK_ASSOCIATED_PORTS[0];
    expect(screen.getByText(firstPort.name)).toHaveAttribute("title", firstPort.name);
    expect(screen.getByText(firstPort.id)).toHaveAttribute("title", firstPort.id);
  });
});

describe("SecurityGroupsDetailClient — Rules table shared slots", () => {
  it("renders the right-justified 'Actions' header via rowActions (not a blank-header 7th column)", () => {
    mockDetail = { view: MOCK_SECURITY_GROUP, pageState: "ready", isError: false, refetch: vi.fn(), peerGroups: [] };
    mockPorts = { phase: "empty", ports: [], retry: vi.fn() };
    renderClient();
    // The Rules accordion is open by default.
    expect(screen.getByText("Actions")).toBeInTheDocument();
  });

  it("routes the empty Rules state through the shared SubResourceTable empty slot (no headers)", () => {
    mockDetail = {
      view: { ...MOCK_SECURITY_GROUP, rules: [] },
      pageState: "ready",
      isError: false,
      refetch: vi.fn(),
      peerGroups: [],
    };
    mockPorts = { phase: "empty", ports: [], retry: vi.fn() };
    renderClient();
    expect(
      screen.getByText("No rules yet: this group blocks all inbound traffic and allows nothing extra."),
    ).toBeInTheDocument();
    // Two "Add rule" affordances: the header primary + the empty-slot's emptyAction.
    expect(screen.getAllByRole("button", { name: "Add rule" }).length).toBe(2);
    // Empty SubResourceTable renders no header row → no "Actions" header.
    expect(screen.queryByText("Actions")).not.toBeInTheDocument();
  });
});

describe("SecurityGroupsDetailClient — Associated Ports shared SectionState", () => {
  async function openAssoc() {
    await userEvent.click(screen.getByRole("button", { name: /associated ports/i }));
  }

  it("renders the shared per-section loading skeleton while ports load", async () => {
    mockDetail = { view: MOCK_SECURITY_GROUP, pageState: "ready", isError: false, refetch: vi.fn(), peerGroups: [] };
    mockPorts = { phase: "loading", ports: [], retry: vi.fn() };
    renderClient();
    await openAssoc();
    expect(screen.getByTestId("section-loading")).toBeInTheDocument();
  });

  it("renders the shared SectionState error (heading + Retry, no technical subline) and wires Retry", async () => {
    const retryMock = vi.fn();
    mockDetail = { view: MOCK_SECURITY_GROUP, pageState: "ready", isError: false, refetch: vi.fn(), peerGroups: [] };
    mockPorts = { phase: "error", ports: [], retry: retryMock };
    renderClient();
    await openAssoc();
    expect(screen.getByText("Couldn’t load associated ports")).toBeInTheDocument();
    // The "separate service call" explanation is developer noise and is not shown.
    expect(screen.queryByText(/loaded separately/i)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(retryMock).toHaveBeenCalled();
  });

  it("routes the empty Associated Ports state through the shared SubResourceTable empty slot", async () => {
    mockDetail = { view: MOCK_SECURITY_GROUP, pageState: "ready", isError: false, refetch: vi.fn(), peerGroups: [] };
    mockPorts = { phase: "empty", ports: [], retry: vi.fn() };
    renderClient();
    await openAssoc();
    expect(screen.getByText("Not used by any ports.")).toBeInTheDocument();
  });
});

describe("SecurityGroupsDetailClient — identity markers", () => {
  async function openOverview() {
    await userEvent.click(screen.getByRole("button", { name: /overview/i }));
  }

  it("renders the default marker through the shared AttributeMarker, not a local pill or a Badge", async () => {
    mockDetail = {
      view: { ...MOCK_SECURITY_GROUP, isDefault: true },
      pageState: "ready",
      isError: false,
      refetch: vi.fn(),
      peerGroups: [],
    };
    mockPorts = { phase: "empty", ports: [], retry: vi.fn() };
    renderClient();
    // Asserted against the tier contract rather than a class name: T3 is one
    // muted word that always carries its reason as an accessible tooltip
    // (ReasonTooltip, not a native title=) and the accessible name.
    // A Badge would carry neither, and a local pill would drift from the
    // component the list cell also composes.
    const marker = screen.getByText("Default");
    expect(marker.tagName).toBe("SPAN");
    expect(marker).not.toHaveAttribute("title");
    expect(marker).toHaveAccessibleName(`Default — ${DEFAULT_REASON}`);
    expect(marker).toHaveAttribute("role", "note");

    const trigger = marker.closest("[tabindex]") as HTMLElement;
    expect(trigger).not.toBeNull();
    fireEvent.focus(trigger);
    expect(await screen.findByText(DEFAULT_REASON)).toBeInTheDocument();
  });

  // The button's tooltip reuses the shared DEFAULT_REASON constant rather than
  // wording the same fact a second way.
  it("gives the disabled Delete button on a default group the same reason as the Default marker", async () => {
    mockDetail = {
      view: { ...MOCK_SECURITY_GROUP, isDefault: true },
      pageState: "ready",
      isError: false,
      refetch: vi.fn(),
      peerGroups: [],
    };
    mockPorts = { phase: "empty", ports: [], retry: vi.fn() };
    renderClient();

    const deleteButton = screen.getByRole("button", { name: "Delete" });
    expect(deleteButton).toBeDisabled();
    fireEvent.focus(deleteButton.closest("[tabindex]") as HTMLElement);
    expect(await screen.findAllByText(DEFAULT_REASON)).not.toHaveLength(0);
  });

  // Shared states a property of the GROUP in the identity header, not a row in
  // its property grid — and only when it is true. Both halves are asserted,
  // because the ABSENCE matters: "Project" is the default every group has, so a
  // grid row reading Project on almost every screen is a slot spent saying
  // nothing.
  it("renders the Shared marker through the shared AttributeMarker when the group is shared", async () => {
    mockDetail = {
      view: { ...MOCK_SECURITY_GROUP, shared: true },
      pageState: "ready",
      isError: false,
      refetch: vi.fn(),
      peerGroups: [],
    };
    mockPorts = { phase: "empty", ports: [], retry: vi.fn() };
    renderClient();

    const marker = screen.getByText("Shared");
    expect(marker.tagName).toBe("SPAN");
    expect(marker).toHaveAttribute("role", "note");
    expect(marker).not.toHaveAttribute("title");
    expect(marker).toHaveAccessibleName(`Shared — ${SHARED_REASON}`);

    const trigger = marker.closest("[tabindex]") as HTMLElement;
    expect(trigger).not.toBeNull();
    fireEvent.focus(trigger);
    expect(await screen.findByText(SHARED_REASON)).toBeInTheDocument();
  });

  it("says nothing at all for a project-only group — no Shared marker, and no Project row in the Overview grid", async () => {
    // MOCK_SECURITY_GROUP is `shared: false`.
    mockDetail = {
      view: MOCK_SECURITY_GROUP,
      pageState: "ready",
      isError: false,
      refetch: vi.fn(),
      peerGroups: [],
    };
    mockPorts = { phase: "empty", ports: [], retry: vi.fn() };
    renderClient();

    expect(screen.queryByText("Shared")).toBeNull();
    // The Overview grid does not carry the boolean at all — an "off" label
    // would be the word "Project", which must not appear as a grid LABEL.
    // (The admin-only Project name+id field is a different slot and is not
    // rendered here — this session is not admin.)
    await openOverview();
    expect(screen.queryByText("Project")).toBeNull();
  });
});

describe("SecurityGroupsDetailClient — not-found", () => {
  it("renders the not-found surface verbatim, no identity <h1>", () => {
    mockDetail = { view: null, pageState: "not-found", isError: false, refetch: vi.fn(), peerGroups: [] };
    renderClient();

    expect(screen.getByRole("heading", { name: "Security group not found" })).toBeInTheDocument();
    expect(
      screen.getByText(
        "No security group with this ID exists in the current project. It may have been deleted, or you may be in the wrong project or region.",
      ),
    ).toBeInTheDocument();
    // Two "Back to Security Groups" affordances exist: the always-present top
    // nav back + the not-found panel's own Back button.
    expect(screen.getAllByRole("button", { name: /back to security groups/i }).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
  });
});

describe("SecurityGroupsDetailClient — error (primary read failed)", () => {
  it("renders the shared full-page load error with Retry + Back, and Retry calls the wired refetch", async () => {
    const user = userEvent.setup();
    const refetchMock = vi.fn();
    mockDetail = { view: null, pageState: "error", isError: true, refetch: refetchMock, peerGroups: [] };
    renderClient();

    expect(screen.getByRole("heading", { name: "Couldn’t load this security group" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /back to security groups/i }).length).toBeGreaterThanOrEqual(1);

    await user.click(screen.getByRole("button", { name: /retry/i }));
    expect(refetchMock).toHaveBeenCalled();
  });

  it("renders NO identity chrome and NO destructive actions over the non-existent group", () => {
    mockDetail = { view: null, pageState: "error", isError: true, refetch: vi.fn(), peerGroups: [] };
    renderClient();

    // The hook maps a non-404 primary-read failure to `error` rather than
    // `not-found`, so this reaches the shared error surface instead of falsely
    // telling the operator the group was deleted.
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    expect(screen.queryByRole("button", { name: /^delete$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^add rule$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^edit$/i })).toBeNull();
  });
});

describe("SecurityGroupsDetailClient — disabled rule-delete carries the ownership-lock reason in an accessible tooltip, not `aria-label`", () => {
  it("keeps the row's identity-summary accessible name; the lock reason rides only in the ReasonTooltip", async () => {
    // MOCK_SECURITY_GROUP's owning project ("platform-team") differs
    // from the mocked session's project ("proj"/p) — an ownership lock. The
    // Rules section starts open by default, so no click is needed.
    mockDetail = { view: MOCK_SECURITY_GROUP, pageState: "ready", isError: false, refetch: vi.fn(), peerGroups: [] };
    mockPorts = { phase: "ready", ports: [], retry: vi.fn() };
    renderClient();

    // Every row's own accessible name (never a lock reason) — one per
    // MOCK_SECURITY_GROUP rule, each distinguished by direction/ether/
    // protocol/port so no two rows announce the same name.
    const deleteButtons = screen.getAllByRole("button", { name: /^Delete rule /i });
    expect(deleteButtons).toHaveLength(MOCK_SECURITY_GROUP.rules.length);
    expect(new Set(deleteButtons.map((b) => b.getAttribute("aria-label"))).size).toBe(MOCK_SECURITY_GROUP.rules.length);
    // The reason rides an accessible tooltip, not a native title — the
    // ReasonTooltip wrapper span is the tab stop that surfaces it.
    for (const btn of deleteButtons) {
      expect(btn).toBeDisabled();
      expect(btn).not.toHaveAttribute("title");
    }
    const trigger = deleteButtons[0].closest("[tabindex]") as HTMLElement;
    expect(trigger).not.toBeNull();
    fireEvent.focus(trigger);
    expect(
      await screen.findByText("Owned by another project. You can use it, but not edit it."),
    ).toBeInTheDocument();
  });
});

describe("SecurityGroupsDetailClient — every disabled HEADER action says why", () => {
  // The header's Add rule / Edit / Delete render disabled for a non-owner
  // project, and each says why — the same `LOCK_REASON` sentence the rules
  // table's disabled trash carries.
  const LOCK_SENTENCE = "Owned by another project. You can use it, but not edit it.";

  beforeEach(() => {
    // MOCK_SECURITY_GROUP is owned by "platform-team" while the mocked session
    // is in "proj" — an ownership lock — and `isDefault` is false, so Delete
    // takes the ownership branch rather than the default-group one.
    mockDetail = { view: MOCK_SECURITY_GROUP, pageState: "ready", isError: false, refetch: vi.fn(), peerGroups: [] };
    mockPorts = { phase: "ready", ports: [], retry: vi.fn() };
  });

  it.each(["Add rule", "Edit", "Delete"])(
    "%s: the reason reaches the keyboard through aria-describedby, never a native title",
    async (name) => {
      renderClient();
      const button = screen.getByRole("button", { name });
      expect(button).toBeDisabled();
      // A native title is invisible to the keyboard and unreliable for screen
      // readers.
      expect(button).not.toHaveAttribute("title");

      // A disabled button fires no pointer or focus events of its own, so the
      // tab stop is ReasonTooltip's wrapper span. It is identified by Radix's
      // own `data-slot`, not by `[tabindex]`: `Button` renders a
      // `motion.button`, and Motion puts `tabindex="0"` on the ENABLED one for
      // its tap gesture — so `[tabindex]` would match the button itself and
      // silently stop discriminating wrapped from unwrapped.
      const trigger = button.closest('[data-slot="tooltip-trigger"]') as HTMLElement;
      expect(trigger).not.toBeNull();
      fireEvent.focus(trigger);

      // Asserting the sentence is merely PRESENT would pass against a native
      // title too. What matters is that the trigger points a screen reader at
      // it — the same check reason-tooltip.test.tsx makes.
      const describedBy = await vi.waitFor(() => {
        const id = trigger.getAttribute("aria-describedby");
        expect(id).toBeTruthy();
        return id as string;
      });
      expect(document.getElementById(describedBy)?.textContent).toContain(LOCK_SENTENCE);
    },
  );

  it("says nothing extra once the group IS editable", async () => {
    // The enabled branch must stay a bare button: no wrapper, no tab stop, no
    // describedby. A reason with nothing to explain is noise.
    mockDetail = {
      view: { ...MOCK_SECURITY_GROUP, project: { name: "proj", id: "p" } },
      pageState: "ready",
      isError: false,
      refetch: vi.fn(),
      peerGroups: [],
    };
    renderClient();

    for (const name of ["Add rule", "Edit", "Delete"]) {
      const button = screen.getByRole("button", { name });
      expect(button).toBeEnabled();
      expect(button.closest('[data-slot="tooltip-trigger"]')).toBeNull();
    }
  });
});

describe("SecurityGroupsDetailClient — the delete-rule confirm dialog names the rule the same way the row does", () => {
  // Owned by the mocked session's own project ("proj"/p), so the row delete
  // action is enabled and the confirm dialog actually opens.
  const editableView: SecurityGroupDetailView = {
    ...MOCK_SECURITY_GROUP,
    project: { name: "proj", id: "p" },
    rules: [
      {
        id: "r-icmpv6",
        direction: "ingress",
        ether: "IPv6",
        protocol: "icmpv6",
        portMin: null,
        portMax: null,
        remote: { kind: "any" },
        description: "",
      },
      {
        id: "r-unresolved-group",
        direction: "ingress",
        ether: "IPv4",
        protocol: "tcp",
        portMin: 22,
        portMax: 22,
        // No `group` name resolved (remoteSummary's "another group" fallback).
        remote: { kind: "group", groupId: "g9" },
        description: "",
      },
    ],
  };

  it("reads the ICMPv6 protocol the same as the table row (propagated to the confirm dialog)", async () => {
    mockDetail = { view: editableView, pageState: "ready", isError: false, refetch: vi.fn(), peerGroups: [] };
    mockPorts = { phase: "ready", ports: [], retry: vi.fn() };
    const user = userEvent.setup();
    renderClient();

    // The row itself already reads "ICMPv6" (ProtocolCell → protocolLabel).
    expect(screen.getByText("ICMPv6")).toBeInTheDocument();

    const deleteButton = screen.getByRole("button", { name: /^Delete rule Ingress IPv6 ICMPv6 /i });
    await user.click(deleteButton);

    // The confirm dialog's lede names the SAME rule — it must read "ICMPv6",
    // never the raw stored "icmpv6" or the Neutron-normalised "ipv6-icmp"
    // uppercased ("IPV6-ICMP"). Scoped to the dialog itself: the table row
    // behind it still reads "ICMPv6" too, so an unscoped query would be
    // ambiguous.
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/ICMPv6/)).toBeInTheDocument();
    expect(within(dialog).queryByText(/IPV6-ICMP\b/)).toBeNull();
  });

  it("falls back to 'another group' for an unresolved peer group, never 'from undefined'", async () => {
    mockDetail = { view: editableView, pageState: "ready", isError: false, refetch: vi.fn(), peerGroups: [] };
    mockPorts = { phase: "ready", ports: [], retry: vi.fn() };
    const user = userEvent.setup();
    renderClient();

    const deleteButton = screen.getByRole("button", { name: /^Delete rule Ingress IPv4 TCP 22 /i });
    await user.click(deleteButton);

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/from another group/)).toBeInTheDocument();
    expect(within(dialog).queryByText(/from undefined/)).toBeNull();
  });

  it("calls an ICMPv6 rule's fields type/code when Neutron returns it as `ipv6-icmp`", async () => {
    const view: SecurityGroupDetailView = {
      ...editableView,
      rules: [{ ...editableView.rules[0], protocol: "ipv6-icmp", portMin: 128, portMax: 0 }],
    };
    mockDetail = { view, pageState: "ready", isError: false, refetch: vi.fn(), peerGroups: [] };
    mockPorts = { phase: "ready", ports: [], retry: vi.fn() };
    const user = userEvent.setup();
    renderClient();

    expect(screen.getByText("Type 128 / Code 0")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Delete rule Ingress IPv6 ICMPv6 /i }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/type\/code/)).toBeInTheDocument();
    expect(within(dialog).queryByText(/ports? 128/)).toBeNull();
  });
});
