/**
 * RoutersDetailClient.status-fallback.test.tsx — unrecognized router status.
 *
 * An unrecognized Neutron router status must not fall back to
 * `ROUTER_STATUS.ACTIVE` — a green "Active" chip would tell the operator the
 * router is healthy when it is in a state the UI has never classified. It
 * falls back to the neutral grey chip with the raw status string verbatim,
 * like `router-config.tsx`'s `RouterStatusCell`.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";

import type { PageState, RouterDetailView, RouterStatus } from "./routers-detail-view";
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

function viewWithStatus(status: string): RouterDetailView {
  return {
    id: "r-1",
    uid: "r-1-uuid",
    name: "prod-router",
    // `RouterStatus` is a closed union at the type level, but the fallback this
    // test exercises only matters for a value Neutron sends that the union
    // doesn't model — hence the cast to simulate it.
    status: status as RouterStatus,
    adminStateUp: true,
    created: "07 Jun 2026, 09:14",
    updated: "26 Jun 2026, 11:32",
    revision: 7,
    az: "fra1-a",
    description: "Primary L3 router.",
    tags: [],
    gateway: null,
    interfaces: [],
    routes: [],
    floatingIps: [],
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

describe("RoutersDetailClient — unrecognized status fallback", () => {
  it("renders the raw status string, never the fake-Active label, for an unrecognized status", () => {
    mockDetail = { view: viewWithStatus("PENDING_SOMETHING_WEIRD"), pageState: "ready", sectionStates: {}, isError: false, refetch: vi.fn() };
    renderClient();

    expect(screen.getByText("PENDING_SOMETHING_WEIRD")).toBeInTheDocument();
    expect(screen.queryByText("Active")).not.toBeInTheDocument();
  });

  it("still renders the normal 'Active' label for a recognized ACTIVE status", () => {
    mockDetail = { view: viewWithStatus("ACTIVE"), pageState: "ready", sectionStates: {}, isError: false, refetch: vi.fn() };
    renderClient();

    expect(screen.getByText("Active")).toBeInTheDocument();
  });
});
