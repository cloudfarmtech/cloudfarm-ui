/**
 * K8sDetailClient.labels.test.tsx — the Labels section of the cluster detail
 * screen, rendered through KeyValueSection.
 *
 * `k8s-detail-dialogs.test.tsx` only mounts `AddNodegroupDialog` in isolation, so
 * this file carries the screen-level render and fixture helper, following the
 * sibling-DetailClient convention (`VolumesDetailClient.test.tsx`): every data hook
 * is stubbed offline, no network, `useK8sDetail` swapped per test via a mutable
 * `mockDetail`.
 *
 * Renders the SCREEN, not `KeyValueSection` on its own — the section is read-only
 * here and draws no Key / Value header row, which only the screen's wiring
 * decides.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, cleanup, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import type { K8sDetailView, PageState } from "./k8s-detail-view";
import { emptyK8sDetailView } from "./k8s-detail-view";
import kvStyles from "@/components/patterns/KeyValueSection.module.css";

/* --------------------------- offline hook stubs --------------------------- */

const pushMock = vi.fn();
const replaceMock = vi.fn();
const routerStub = { push: pushMock, replace: replaceMock };
vi.mock("next/navigation", () => ({
  useRouter: () => routerStub,
  useParams: () => ({ id: "cl-1" }),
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

vi.mock("@/components/console/ConsoleShell", () => ({
  ConsoleShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock("@/hooks/use-k8s-detail-actions", () => ({
  useK8sDetailActions: () => ({
    deleteCluster: vi.fn(),
    downloadKubeconfig: vi.fn(),
    kubeconfigPending: false,
    resizeControlPlane: vi.fn(),
    upgrade: vi.fn(),
    addNodegroup: vi.fn(),
    resizeNodegroup: vi.fn(),
    deleteNodegroup: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-k8s-pickers", () => ({
  useClusterTemplatePicker: () => ({ templates: [], state: "ready", refetch: vi.fn() }),
}));

vi.mock("@/hooks/use-flavors", () => ({
  useFlavorList: () => ({
    rows: [],
    isLoading: false,
    isError: false,
    taxonomyAbsent: false,
    refetch: vi.fn(),
    dataUpdatedAt: 0,
  }),
}));

let mockDetail: {
  view: K8sDetailView | null;
  pageState: PageState;
  sectionStates: { nodegroups?: "ready" | "loading" | "error" };
  refetch: () => void;
};
vi.mock("@/hooks/use-k8s-detail", () => ({
  useK8sDetail: () => mockDetail,
}));

function populatedView(labels: Record<string, string>): K8sDetailView {
  return {
    ...emptyK8sDetailView("cl-1"),
    name: "prod-cluster",
    status: "CREATE_COMPLETE",
    statusKind: "success",
    statusLabel: "Created",
    health: "HEALTHY",
    healthKind: "success",
    healthLabel: "Healthy",
    labels: Object.entries(labels).map(([key, value]) => ({ key, value })),
  };
}

// Import the component AFTER the mocks are registered.
import { K8sDetailClient } from "./K8sDetailClient";

function renderK8sDetail(labels: Record<string, string>) {
  mockDetail = {
    view: populatedView(labels),
    pageState: "ready",
    sectionStates: { nodegroups: "ready" },
    refetch: vi.fn(),
  };
  const queryClient = new QueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <K8sDetailClient />
    </QueryClientProvider>,
  );
}

async function openLabels(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: /^Labels/ }));
}

beforeEach(() => {
  pushMock.mockClear();
  replaceMock.mockClear();
  cleanup();
});

describe("Kubernetes detail — Labels", () => {
  const labels = { kube_tag: "v1.31.1", container_runtime: "containerd" };

  it("renders each label's key and value in the KeyValueSection's own mono class, with no Key/Value column headers", async () => {
    const user = userEvent.setup();
    renderK8sDetail(labels);
    await openLabels(user);
    expect(screen.getByText("kube_tag")).toBeInTheDocument();
    const value = screen.getByText("v1.31.1");
    // KeyValueSection's own ink, not a badge — `.mono` is its value class.
    expect(value).toHaveClass(kvStyles.mono);
    // A table would draw a KEY / VALUE header row; this section is a list.
    expect(screen.queryByText("Key")).not.toBeInTheDocument();
    expect(screen.queryByText("Value")).not.toBeInTheDocument();
  });

  it("is read-only: the section offers no edit, remove or add", async () => {
    const user = userEvent.setup();
    renderK8sDetail(labels);
    await openLabels(user);
    const section = screen.getByRole("region", { name: /Labels/ });
    expect(within(section).queryAllByRole("button", { name: /^(Edit|Remove|Delete|Add) /i })).toHaveLength(0);
  });

  it("shows the cluster's own empty sentence when Magnum reports no labels", async () => {
    const user = userEvent.setup();
    renderK8sDetail({});
    await openLabels(user);
    expect(screen.getByText("No labels set on this cluster.")).toBeInTheDocument();
  });
});
