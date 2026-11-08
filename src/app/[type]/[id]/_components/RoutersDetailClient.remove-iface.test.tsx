/**
 * RoutersDetailClient.remove-iface.test.tsx — the delete-blocked dialog's
 * "Remove interface" remediation.
 *
 * The router delete-blocked dialog (ConfirmDialog's `preflight` variant, whose
 * lede reads "<name> can’t be deleted yet — …") lists each connected interface
 * with an inline "Remove interface" remediation button. The button maps its
 * `portId` to the interface row and opens the Remove-interface confirmation.
 *
 * This test drives the real client: open More → Delete, click the SECOND
 * interface's "Remove interface" button, and assert that (a) the shared
 * Remove-interface confirmation opens for the matching row, and (b) confirming
 * it invokes `actions.removeInterface` with THAT interface (portId "port-app").
 * A handler that only closed the dialog would open no confirmation and never
 * fire the mutation.
 *
 * Offline conventions mirror VolumesDetailClient.test.tsx (jsdom, every data
 * hook stubbed, no network).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";

import type { PageState, RouterDetailView } from "./routers-detail-view";
import type { SectionStateMap } from "@/hooks/use-router-detail";

/* --------------------------- offline hook stubs --------------------------- */

const pushMock = vi.fn();
const replaceMock = vi.fn();
// Stable router instance — the session gate's mount effect depends on it.
const routerStub = { push: pushMock, replace: replaceMock };
vi.mock("next/navigation", () => ({
  useRouter: () => routerStub,
  useParams: () => ({ id: "r-1" }),
}));

// Non-admin session whose project matches the router's owner project ("p"), so
// the delete gate is `editable` and the More → Delete item is enabled.
const sessionStub = {
  token: "t",
  user: { id: "u", name: "tester" },
  project: { id: "p", name: "proj" },
  roles: ["member"],
};
vi.mock("@/lib/auth", () => ({
  getSession: () => sessionStub,
  isAdminRoles: () => false,
}));

vi.mock("@/hooks/use-authenticated-session", () => ({
  useAuthenticatedSession: () => ({ session: sessionStub, resolved: true }),
}));

vi.mock("@/hooks/use-overview", () => ({
  // Child dialogs (SetGateway/Add-interface pickers) read scope; a null scope
  // disables their picker queries so the render stays offline.
  useScope: () => ({ projectId: null, region: null }),
}));

vi.mock("@/components/console/ConsoleShell", () => ({
  ConsoleShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

// The captured removal mutation — the load-bearing assertion target.
const removeInterfaceMock = vi.fn();
vi.mock("@/hooks/use-router-detail-actions", () => ({
  useRouterDetailActions: () => ({
    editRouter: vi.fn(),
    editTags: vi.fn(),
    setGateway: vi.fn(),
    clearGateway: vi.fn(),
    addInterface: vi.fn(),
    removeInterface: removeInterfaceMock,
    addRoute: vi.fn(),
    removeRoute: vi.fn(),
    deleteRouter: vi.fn(() => Promise.resolve()),
  }),
}));

let mockDetail: {
  view: RouterDetailView | null;
  pageState: PageState;
  sectionStates: SectionStateMap;
  isError: boolean;
  refetch: () => void;
};
vi.mock("@/hooks/use-router-detail", () => ({
  useRouterDetail: () => mockDetail,
}));

/* A ready view owned by project "p" with TWO interfaces (distinct subnets), so
 * the delete pre-flight is BLOCKED and renders two "Remove interface" buttons. */
function blockedView(): RouterDetailView {
  return {
    id: "r-1",
    uid: "r-1-uuid",
    name: "prod-router",
    status: "ACTIVE",
    adminStateUp: true,
    created: "07 Jun 2026, 09:14",
    updated: "26 Jun 2026, 11:32",
    revision: 7,
    az: "fra1-a",
    description: "Primary L3 router.",
    tags: [],
    gateway: null,
    interfaces: [
      { portId: "port-web", subnetName: "web-sub", cidr: "10.20.0.0/24", networkName: "prod-net", networkId: "net-1", fixedIp: "10.20.0.1", portStatus: "ACTIVE", adminStateUp: true },
      { portId: "port-app", subnetName: "app-sub", cidr: "10.20.10.0/24", networkName: "prod-net", networkId: "net-1", fixedIp: "10.20.10.1", portStatus: "ACTIVE", adminStateUp: true },
    ],
    routes: [],
    floatingIps: [],
    project: { name: "proj", id: "p" },
    adminAttrs: { distributed: false, ha: false, flavor: "" },
  };
}

// Import AFTER the mocks are registered.
import { RoutersDetailClient } from "./RoutersDetailClient";

function renderClient() {
  const queryClient = new QueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RoutersDetailClient />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  pushMock.mockClear();
  replaceMock.mockClear();
  removeInterfaceMock.mockClear();
  cleanup();
});

describe("RoutersDetailClient — delete-blocked 'Remove interface' wiring", () => {
  it("resolves the clicked interface by portId, opens the Remove-interface confirm, and fires the removal", async () => {
    const user = userEvent.setup();
    mockDetail = { view: blockedView(), pageState: "ready", sectionStates: {}, isError: false, refetch: vi.fn() };
    renderClient();

    // Open More → Delete → the delete-blocked pre-flight: the generated
    // "Delete Router" heading plus the blocker lede naming the router.
    await user.click(screen.getByRole("button", { name: /^more$/i }));
    await user.click(screen.getByRole("menuitem", { name: /^delete$/i }));
    expect(await screen.findByText(/can’t be deleted yet/)).toBeInTheDocument();

    // Two interfaces → two remediation buttons. Click the SECOND (app-sub /
    // port-app) to prove the handler maps THIS portId, not a fixed one.
    const removeButtons = screen.getAllByRole("button", { name: "Remove interface" });
    expect(removeButtons).toHaveLength(2);
    await user.click(removeButtons[1]);

    // The shared Remove-interface confirmation opens for the matching row (its
    // DialogTitle is a heading — distinct from the pre-flight buttons).
    expect(await screen.findByRole("heading", { name: "Remove interface" })).toBeInTheDocument();
    // The generated lede names the target: "Remove interface <subnet · cidr>?"
    expect(screen.getByText("app-sub · 10.20.10.0/24")).toBeInTheDocument();

    // Confirming fires the real removal mutation with the resolved interface.
    // The confirm label is generated from the verb ("Remove").
    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(removeInterfaceMock).toHaveBeenCalledTimes(1);
    expect(removeInterfaceMock).toHaveBeenCalledWith(expect.objectContaining({ portId: "port-app" }));
  });
});
