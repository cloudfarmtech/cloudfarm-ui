/**
 * RoutersDetailClient.skeleton-geometry.test.tsx — the Interfaces section's
 * loading skeleton must be table-shaped, mirroring the section's OWN active
 * column geometry (SubResourceTable card: subgrid, one bar per resolved
 * column track, the action track included) — never a fixed/hand-picked bar
 * count that can drift out of sync with the real table. The bar count is
 * DERIVED from the same `ifaceColumns` array the table renders, so this test
 * fails hard if the two diverge.
 *
 * Mock setup mirrors RoutersDetailClient.remove-iface.test.tsx (jsdom, every
 * data hook stubbed, no network).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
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

function readyView(): RouterDetailView {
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
  cleanup();
});

describe("RoutersDetailClient — Interfaces loading skeleton geometry", () => {
  it("draws one bar per Interfaces column (Subnet/CIDR/Network/Fixed IP/Port Status/Admin State = 6) plus the 1-icon action track = 7 bars per row", async () => {
    mockDetail = {
      view: readyView(),
      pageState: "ready",
      sectionStates: { interfaces: "loading" },
      isError: false,
      refetch: vi.fn(),
    };
    renderClient();

    // "Interfaces" is closed by default — expand it so the loading skeleton mounts.
    await screen.findByRole("button", { name: /^interfaces/i }).then((btn) => btn.click());

    const skel = await screen.findByTestId("section-loading");
    const firstRow = skel.firstElementChild as HTMLElement;
    expect(firstRow.childElementCount).toBe(7);
  });
});
