/**
 * LoadBalancersDetailClient.test.tsx — render-level pins for the load balancer
 * detail screen, among them the Pools → Health monitor node:
 *
 *  (1) row identity/meta split — the name slot carries the monitor's OWN name
 *      (never a synthesized "{type} monitor"), and the monitor's facts are
 *      `key: value` parameters on the node's sub-line, matching every other node
 *      row in the tree.
 *  (2) the "Health monitor" group band renders for EVERY expanded pool, with
 *      or without a monitor — only the in-band "Add health monitor" button is
 *      conditional on absence.
 *
 * Also pinned: L7 policy rules, the mutation lock, orphan pools and header
 * actions.
 *
 * Renders `LoadBalancersDetailScreen` directly (exported alongside the
 * wrapper) with plain view-model props — avoids mocking the two data hooks
 * the wrapper is normally fed by.
 */

import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { LoadBalancersDetailScreen } from "./LoadBalancersDetailClient";
import {
  emptyLoadBalancerDetailView,
  type LbPool,
  type LbL7Policy,
  type LbL7Rule,
  type LoadBalancerDetailView,
} from "./load-balancers-detail-view";
import type { UseLoadBalancerDetailActionsResult } from "@/hooks/use-load-balancer-detail-actions";

function actionsStub(): UseLoadBalancerDetailActionsResult {
  return {
    editLoadBalancer: vi.fn(),
    editTags: vi.fn(),
    deleteLoadBalancer: vi.fn(async () => {}),
    addListener: vi.fn(),
    editListener: vi.fn(),
    deleteListener: vi.fn(),
    addPool: vi.fn(),
    editPool: vi.fn(),
    deletePool: vi.fn(),
    addMember: vi.fn(),
    editMember: vi.fn(),
    deleteMember: vi.fn(),
    addHealthMonitor: vi.fn(),
    editHealthMonitor: vi.fn(),
    deleteHealthMonitor: vi.fn(),
    addL7Policy: vi.fn(),
    editL7Policy: vi.fn(),
    deleteL7Policy: vi.fn(),
    addL7Rule: vi.fn(),
    editL7Rule: vi.fn(),
    deleteL7Rule: vi.fn(),
    toggleL7RuleAdminState: vi.fn(),
    failover: vi.fn(),
    isFailoverPending: false,
  };
}

function pool(over: Partial<LbPool> = {}): LbPool {
  return {
    id: "pool-1",
    name: "pool-web",
    protocol: "HTTP",
    algorithm: "ROUND_ROBIN",
    sessionPersistence: null,
    sessionPersistenceCookieName: null,
    members: [],
    healthMonitor: null,
    tlsEnabled: false,
    tlsCertificateRef: "",
    caRef: "",
    crlRef: "",
    tlsCiphers: "",
    tlsVersions: [],
    alpnProtocols: [],
    adminStateUp: true,
    operatingStatus: "ONLINE",
    provisioningStatus: "ACTIVE",
    ...over,
  };
}

function viewWithPool(p: LbPool): LoadBalancerDetailView {
  const base = emptyLoadBalancerDetailView("lb-1");
  return {
    ...base,
    name: "lb-1",
    listeners: [
      {
        id: "lsn-1",
        name: "listener-http",
        protocol: "HTTP",
        port: 80,
        connectionLimit: null,
        allowedCidrs: [],
        timeoutClientData: null,
        timeoutTcpInspect: null,
        timeoutMemberConnect: null,
        timeoutMemberData: null,
        defaultCertificateRef: "",
        sniCertificateRefs: [],
        clientCaRef: "",
        crlRef: "",
        clientAuthentication: "NONE",
        tlsCiphers: "",
        tlsVersions: [],
        alpnProtocols: [],
        defaultPoolId: p.id,
        pools: [p],
        l7policies: [],
        adminStateUp: true,
        operatingStatus: "ONLINE",
        provisioningStatus: "ACTIVE",
      },
    ],
  };
}

function renderScreen(view: LoadBalancerDetailView, actions: UseLoadBalancerDetailActionsResult = actionsStub()) {
  // A pool/listener dialog mounts `ImportCertificateDialog` unconditionally
  // (driven by its own `open` prop, matching every other dialog in the
  // product — see load-balancers-detail-dialogs.tsx), which calls
  // `useQueryClient()` whether or not an import is actually open.
  const queryClient = new QueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <LoadBalancersDetailScreen
        view={view}
        admin={false}
        pageState="ready"
        sectionStates={{ listeners: "ready", stats: "ready" }}
        session={{ projectId: undefined, isAdmin: false }}
        onBack={vi.fn()}
        actions={actions}
      />
    </QueryClientProvider>,
  );
}

/** Same screen, with the refetch callback the wrapper normally supplies. */
function renderScreenWithRetry(view: LoadBalancerDetailView, onRetry: () => void) {
  const queryClient = new QueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <LoadBalancersDetailScreen
        view={view}
        admin={false}
        pageState="ready"
        sectionStates={{ listeners: "ready", stats: "ready" }}
        session={{ projectId: undefined, isAdmin: false }}
        onBack={vi.fn()}
        onRetry={onRetry}
        actions={actionsStub()}
      />
    </QueryClientProvider>,
  );
}

function rule(over: Partial<LbL7Rule> = {}): LbL7Rule {
  return {
    id: "r-1",
    type: "PATH",
    compareType: "STARTS_WITH",
    value: "/api",
    key: null,
    invert: false,
    adminStateUp: true,
    operatingStatus: "ONLINE",
    provisioningStatus: "ACTIVE",
    ...over,
  };
}

function l7Policy(over: Partial<LbL7Policy> = {}): LbL7Policy {
  return {
    id: "l7-1",
    name: "to-api-pool",
    action: "REDIRECT_TO_POOL",
    position: 1,
    rules: [],
    provisioningStatus: "ACTIVE",
    ...over,
  };
}

function viewWithL7(pol: LbL7Policy): LoadBalancerDetailView {
  const base = emptyLoadBalancerDetailView("lb-1");
  return {
    ...base,
    name: "lb-1",
    listeners: [
      {
        id: "lsn-1",
        name: "listener-https",
        protocol: "HTTPS",
        port: 443,
        connectionLimit: null,
        allowedCidrs: [],
        timeoutClientData: null,
        timeoutTcpInspect: null,
        timeoutMemberConnect: null,
        timeoutMemberData: null,
        defaultCertificateRef: "",
        sniCertificateRefs: [],
        clientCaRef: "",
        crlRef: "",
        clientAuthentication: "NONE",
        tlsCiphers: "",
        tlsVersions: [],
        alpnProtocols: [],
        defaultPoolId: null,
        pools: [],
        l7policies: [pol],
        adminStateUp: true,
        operatingStatus: "ONLINE",
        provisioningStatus: "ACTIVE",
      },
    ],
  };
}

describe("LoadBalancersDetailClient — L7 policy → Rules node", () => {
  it("renders each rule as its condition sentence, with the Rules group band and Add rule affordance", () => {
    renderScreen(
      viewWithL7(
        l7Policy({
          rules: [
            rule({ id: "r-1", type: "PATH", compareType: "STARTS_WITH", value: "/api" }),
            rule({ id: "r-2", type: "HEADER", compareType: "EQUAL_TO", key: "X-Env", value: "canary", invert: true }),
          ],
        }),
      ),
    );
    expect(screen.getByText("Rules")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /add rule/i })).toBeInTheDocument();
    expect(screen.getByText("starts with")).toBeInTheDocument();
    expect(screen.getByText("/api")).toBeInTheDocument();
    expect(screen.getByText("does not equal")).toBeInTheDocument();
  });

  it("an empty policy shows the consequence-aware empty line, not a bare 'No rules yet'", () => {
    renderScreen(viewWithL7(l7Policy({ rules: [] })));
    expect(
      screen.getByText("No rules: this policy matches nothing, so it is never applied to traffic."),
    ).toBeInTheDocument();
  });

  // There is no "Disabled" badge: the row would state the same fact three times.
  // It is still said once — the operating chip reads OFFLINE, and the action
  // offers to Enable rather than Disable.
  it("a disabled rule carries no 'Disabled' badge — the OFFLINE chip and the Enable action carry it", () => {
    // assembleL7Rule guarantees this pairing: a rule with admin_state_up false
    // reports Octavia's own word for it, OFFLINE.
    renderScreen(
      viewWithL7(l7Policy({ rules: [rule({ adminStateUp: false, operatingStatus: "OFFLINE" })] })),
    );
    expect(screen.queryByText("Disabled")).not.toBeInTheDocument();
    expect(screen.getByText("Offline")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Enable rule" })).toBeInTheDocument();
  });

  it("an enabled rule reads Online and offers Disable", () => {
    renderScreen(viewWithL7(l7Policy({ rules: [rule({ adminStateUp: true })] })));
    expect(screen.queryByText("Disabled")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Disable rule" })).toBeInTheDocument();
  });

  describe("InertMarker", () => {
    it("appears (Not enforced) for a policy with zero rules", async () => {
      renderScreen(viewWithL7(l7Policy({ rules: [] })));
      expect(screen.getByText("Not enforced")).toBeInTheDocument();
      const marker = screen.getByRole("note", { name: /^Not enforced/ });
      expect(marker).not.toHaveAttribute("title");
      const trigger = marker.closest("[tabindex]") as HTMLElement;
      fireEvent.focus(trigger);
      expect(
        await screen.findByText(
          "This policy has no rules, so it matches nothing and is never applied to traffic.",
        ),
      ).toBeInTheDocument();
    });

    it("appears for a policy whose every rule is disabled, with the distinct all-disabled reason", async () => {
      renderScreen(
        viewWithL7(
          l7Policy({ rules: [rule({ id: "r-1", adminStateUp: false }), rule({ id: "r-2", adminStateUp: false })] }),
        ),
      );
      expect(screen.getByText("Not enforced")).toBeInTheDocument();
      // Two disabled rules also each carry their own AttributeMarker
      // ("Disabled"), so scope the query to the policy-level InertMarker by its
      // accessible name rather than assuming a single `note` role.
      const marker = screen.getByRole("note", { name: /^Not enforced/ });
      expect(marker).not.toHaveAttribute("title");
      const trigger = marker.closest("[tabindex]") as HTMLElement;
      fireEvent.focus(trigger);
      expect(
        await screen.findByText(
          "Every rule on this policy is disabled, so it matches nothing and is never applied to traffic.",
        ),
      ).toBeInTheDocument();
    });

    it("does NOT appear when at least one rule is enabled", () => {
      renderScreen(
        viewWithL7(
          l7Policy({ rules: [rule({ id: "r-1", adminStateUp: false }), rule({ id: "r-2", adminStateUp: true })] }),
        ),
      );
      expect(screen.queryByText("Not enforced")).not.toBeInTheDocument();
    });
  });

  describe("admin-state row action", () => {
    it("Disable rule opens a neutral-tone confirm with the 'broadens the policy' warning copy", async () => {
      const user = userEvent.setup();
      renderScreen(
        viewWithL7(l7Policy({ rules: [rule({ id: "r-1", adminStateUp: true }), rule({ id: "r-2", adminStateUp: true })] })),
      );
      await user.click(screen.getAllByRole("button", { name: /disable rule/i })[0]);
      const dlg = screen.getByRole("dialog");
      expect(within(dlg).getByText(/stops requiring this condition.*match.*more traffic/i)).toBeInTheDocument();
    });

    it("Disable rule on the LAST enabled rule warns that the policy stops being applied entirely", async () => {
      const user = userEvent.setup();
      renderScreen(
        viewWithL7(l7Policy({ rules: [rule({ id: "r-1", adminStateUp: true }), rule({ id: "r-2", adminStateUp: false })] })),
      );
      await user.click(screen.getByRole("button", { name: /disable rule/i }));
      const dlg = screen.getByRole("dialog");
      expect(within(dlg).getByText(/last enabled rule/i)).toBeInTheDocument();
      expect(within(dlg).getByText(/matches nothing and stops being applied to traffic at all/i)).toBeInTheDocument();
    });

    it("Enable rule confirms and calls toggleL7RuleAdminState(true) on confirm", async () => {
      const user = userEvent.setup();
      const actions = actionsStub();
      renderScreen(viewWithL7(l7Policy({ rules: [rule({ id: "r-1", adminStateUp: false })] })), actions);
      await user.click(screen.getByRole("button", { name: /enable rule/i }));
      const dlg = screen.getByRole("dialog");
      expect(within(dlg).getByText(/match less traffic/i)).toBeInTheDocument();
      await user.click(within(dlg).getByRole("button", { name: /^enable$/i }));
      expect(actions.toggleL7RuleAdminState).toHaveBeenCalledWith(
        expect.objectContaining({ id: "l7-1" }),
        expect.objectContaining({ id: "r-1" }),
        true,
      );
    });
  });

  it("Delete rule opens the destructive confirm named by the rule's own condition sentence", async () => {
    const user = userEvent.setup();
    renderScreen(viewWithL7(l7Policy({ rules: [rule({ id: "r-1", type: "PATH", value: "/api" })] })));
    await user.click(screen.getByRole("button", { name: /delete rule/i }));
    const dlg = screen.getByRole("dialog");
    expect(within(dlg).getByText(/path starts with \/api/i)).toBeInTheDocument();
  });
});

describe("LoadBalancersDetailClient — Pools → Health monitor node", () => {
  it("a pool WITH a monitor: the band renders (labelled, not suppressed) and the row shows the monitor's own name + TYPE-led meta", () => {
    const p = pool({
      healthMonitor: {
        id: "hm-1",
        name: "hm-http",
        type: "HTTP",
        delay: 5,
        timeout: 3,
        maxRetries: 3,
        provisioningStatus: "ACTIVE",
      },
    });
    renderScreen(viewWithPool(p));

    // The group band is present (not suppressed) — "Health monitor" appears as
    // its own labelled row, distinct from the monitor's own identity.
    expect(screen.getByText("Health monitor")).toBeInTheDocument();
    // Identity slot: the monitor's OWN name — never a synthesized
    // "{type} monitor".
    expect(screen.getByText("hm-http")).toBeInTheDocument();
    expect(screen.queryByText("HTTP monitor")).toBeNull();
    // The monitor's facts are `key: value` parameters on the node's own
    // sub-line, not one run-on mono string after the name. Scoped to the
    // monitor's row: the listener above it carries a `proto: HTTP` pair of its
    // own, so an unscoped "HTTP" matches twice.
    const hmRow = screen.getByText("hm-http").closest("div")!;
    expect(hmRow.textContent).toContain("type: HTTP");
    expect(hmRow.textContent).toContain("checks: 5s / 3s / ×3");
    // No "Add health monitor" affordance — one already exists.
    expect(screen.queryByRole("button", { name: /add health monitor/i })).toBeNull();
  });

  it("a pool with NO monitor: the band still renders (labelled 'Health monitor'), with the empty explanatory line + Add affordance", () => {
    renderScreen(viewWithPool(pool({ healthMonitor: null })));

    const label = screen.getByText("Health monitor");
    expect(label).toBeInTheDocument();
    expect(
      screen.getByText("No health monitor: members in this pool aren’t health-checked."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /add health monitor/i })).toBeInTheDocument();
  });
});

/* ---------------------------------------------------------------------------
 * Mutation lock. Octavia refuses every edit while the load balancer is
 * PENDING_* and while it has FAILED — a PUT on a failed one answers
 * `Load Balancer <id> is immutable and cannot be updated.` (409). So the
 * Overview's inline Tags/Description pencils are gated on provisioning state as
 * well as ownership, and ERROR counts as locked.
 * ------------------------------------------------------------------------ */

/** The header keeps Edit in view; Add listener, Refresh, Fail over and Delete
 *  live behind More. */
function openMore() {
  fireEvent.click(screen.getByRole("button", { name: "More" }));
}

function menuItem(name: string) {
  return screen.getByRole("menuitem", { name: new RegExp(`^${name}`) });
}

function lockedView(provisioningStatus: LoadBalancerDetailView["provisioningStatus"]): LoadBalancerDetailView {
  return { ...viewWithPool(pool()), provisioningStatus };
}

describe.each(["PENDING_CREATE", "PENDING_UPDATE", "ERROR"] as const)(
  "mutations are locked while provisioning is %s",
  (status) => {
    it("disables the header actions and the tree's add buttons", () => {
      renderScreen(lockedView(status));
      expect(screen.getByRole("button", { name: "Edit" })).toBeDisabled();
      expect(screen.getByRole("button", { name: /add pool/i })).toBeDisabled();
      expect(screen.getByRole("button", { name: /add member/i })).toBeDisabled();
      expect(screen.getByRole("button", { name: /add l7 policy/i })).toBeDisabled();
      openMore();
      expect(menuItem("Add listener")).toHaveAttribute("aria-disabled", "true");
    });

    it("disables the Overview inline Tags and Description pencils", () => {
      renderScreen(lockedView(status));
      expect(screen.getByRole("button", { name: /edit tags/i })).toBeDisabled();
      expect(screen.getByRole("button", { name: /edit description/i })).toBeDisabled();
    });

    it("disables the per-row edit and delete actions", () => {
      renderScreen(lockedView(status));
      expect(screen.getByRole("button", { name: "Edit pool pool-web" })).toBeDisabled();
      expect(screen.getByRole("button", { name: "Delete pool pool-web" })).toBeDisabled();
    });
  },
);

describe("Delete stays reachable on a failed load balancer", () => {
  it("is enabled in ERROR — it is one of the two documented ways out", () => {
    renderScreen(lockedView("ERROR"));
    openMore();
    expect(menuItem("Delete")).not.toHaveAttribute("aria-disabled");
  });

  it("is still locked while a transition is in flight", () => {
    renderScreen(lockedView("PENDING_UPDATE"));
    openMore();
    expect(menuItem("Delete")).toHaveAttribute("aria-disabled", "true");
    expect(menuItem("Delete")).toHaveTextContent("operation in progress");
  });
});

/* A pool no listener routes to is ordinary, not exotic: deleting a listener
   detaches its default pool rather than deleting it, and a pool added to a
   listener that already has a default is created shared so an L7 policy can
   target it. Nested under listeners such a pool would have nowhere to render,
   so it would be invisible while still holding members and quota. */
describe("pools no listener routes to", () => {
  function viewWithOrphan(): LoadBalancerDetailView {
    const base = viewWithPool(pool());
    const orphan = pool({ id: "pool-detached", name: "api-pool", algorithm: "LEAST_CONNECTIONS" });
    return { ...base, pools: [...base.listeners[0].pools, orphan], unattachedPools: [orphan] };
  }

  it("renders them in their own group, with their actions", () => {
    renderScreen(viewWithOrphan());
    expect(screen.getByText("Pools with no listener")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit pool api-pool" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete pool api-pool" })).toBeInTheDocument();
  });

  it("explains why they are listed apart", () => {
    renderScreen(viewWithOrphan());
    expect(screen.getByText(/no listener sends traffic to them/i)).toBeInTheDocument();
  });

  it("shows no such group when every pool is attached", () => {
    renderScreen(viewWithPool(pool()));
    expect(screen.queryByText("Pools with no listener")).not.toBeInTheDocument();
  });
});

describe("Refresh", () => {
  it("is offered on the detail screen and stays live even while locked", () => {
    renderScreen(lockedView("PENDING_CREATE"));
    openMore();
    expect(menuItem("Refresh")).not.toHaveAttribute("aria-disabled");
  });

  it("refetches when clicked", async () => {
    const onRetry = vi.fn();
    renderScreenWithRetry(lockedView("ACTIVE"), onRetry);
    openMore();
    await userEvent.click(menuItem("Refresh"));
    expect(onRetry).toHaveBeenCalled();
  });
});

describe("a healthy load balancer keeps every action", () => {
  it("leaves the header, the inline pencils and the row actions enabled", () => {
    renderScreen(lockedView("ACTIVE"));
    expect(screen.getByRole("button", { name: "Edit" })).toBeEnabled();
    expect(screen.getByRole("button", { name: /edit tags/i })).toBeEnabled();
    expect(screen.getByRole("button", { name: /edit description/i })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Edit pool pool-web" })).toBeEnabled();
    openMore();
    expect(menuItem("Add listener")).not.toHaveAttribute("aria-disabled");
    expect(menuItem("Delete")).not.toHaveAttribute("aria-disabled");
  });
});

describe("header actions", () => {
  it("keeps Edit as the one visible action and the rest behind More", () => {
    renderScreen(lockedView("ACTIVE"));
    expect(screen.getByRole("button", { name: "Edit" })).toBeVisible();
    for (const name of ["Add listener", "Refresh", "Delete"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    openMore();
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Add listener", "Refresh", "Delete"]);
  });
});

describe("LoadBalancersDetailScreen — member dialog refreshes the member sources", () => {
  it("calls onMemberDialogOpen when the Add member dialog opens, not before", () => {
    const onMemberDialogOpen = vi.fn();
    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <LoadBalancersDetailScreen
          view={viewWithPool(pool())}
          admin={false}
          pageState="ready"
          sectionStates={{ listeners: "ready", stats: "ready" }}
          session={{ projectId: undefined, isAdmin: false }}
          onBack={vi.fn()}
          actions={actionsStub()}
          onMemberDialogOpen={onMemberDialogOpen}
        />
      </QueryClientProvider>,
    );
    expect(onMemberDialogOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole("button", { name: /Add member/ })[0]);
    expect(onMemberDialogOpen).toHaveBeenCalledTimes(1);
  });
});
