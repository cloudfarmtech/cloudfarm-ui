/**
 * RoutersDetailClient.dash.test.tsx — absent values in sub-table cells.
 *
 * The Static Routes / Floating IPs tables' Subnet + Network cells render the
 * shared em-dash renderer `MissDash` (role="presentation" + title="No value")
 * when the hop/destination subnet or network is unresolved, never a locally
 * constructed muted span.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";

import type { PageState, RouterDetailView } from "./routers-detail-view";
import type { SectionStateMap } from "@/hooks/use-router-detail";

const pushMock = vi.fn();
const replaceMock = vi.fn();
const routerStub = { push: pushMock, replace: replaceMock };
vi.mock("next/navigation", () => ({
  useRouter: () => routerStub,
  useParams: () => ({ id: "r-1" }),
}));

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
  useScope: () => ({ projectId: null, region: null }),
}));

vi.mock("@/components/console/ConsoleShell", () => ({
  ConsoleShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock("@/hooks/use-router-detail-actions", () => ({
  useRouterDetailActions: () => ({
    editRouter: vi.fn(),
    editTags: vi.fn(),
    setGateway: vi.fn(),
    clearGateway: vi.fn(),
    addInterface: vi.fn(),
    removeInterface: vi.fn(),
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

function viewWithUnresolvedHops(): RouterDetailView {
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
    interfaces: [],
    // Neither `subnet` nor `net` resolved yet — the absent-value branch.
    routes: [{ destination: "10.99.0.0/24", nextHop: "10.20.0.9" }],
    floatingIps: [
      { id: "fip-1", floatingIp: "203.0.113.7", fixedIp: "10.20.0.5", instance: "web-01", instanceId: "srv-1", portId: null },
    ],
    project: { name: "proj", id: "p" },
    adminAttrs: { distributed: false, ha: false, flavor: "" },
  };
}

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
  cleanup();
});

describe("RoutersDetailClient — Static Routes / Floating IPs unresolved Subnet+Network", () => {
  it("renders the shared MissDash — role=presentation + title=No value — never an untitled muted span", async () => {
    const user = userEvent.setup();
    mockDetail = { view: viewWithUnresolvedHops(), pageState: "ready", sectionStates: {}, isError: false, refetch: vi.fn() };
    renderClient();

    await user.click(screen.getByRole("button", { name: /static routes/i }));
    await user.click(screen.getByRole("button", { name: /floating ips/i }));

    const dashes = screen.getAllByText("—");
    expect(dashes.length).toBeGreaterThanOrEqual(4); // Subnet + Network, ×2 tables
    for (const dash of dashes) {
      expect(dash).toHaveAttribute("role", "presentation");
      expect(dash).toHaveAttribute("title", "No value");
    }
  });
});
