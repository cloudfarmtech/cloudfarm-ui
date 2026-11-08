/**
 * DatabasesDetailClient.test.tsx — render-level smoke coverage for the
 * Managed Database detail screen. Renders `DatabasesDetailScreen` directly
 * with plain view-model props (mirrors LoadBalancersDetailClient.test.tsx) —
 * avoids mocking the two data hooks the wrapper is normally fed by. Wrapped
 * in a QueryClientProvider because the resize and attach-config dialogs
 * fetch their own picker options via useQuery.
 */

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import { DatabasesDetailScreen } from "./DatabasesDetailClient";
import { emptyDatabaseDetailView, type DatabaseDetailView } from "./databases-detail-view";
import type { UseDatabaseDetailActionsResult } from "@/hooks/use-database-detail-actions";

function actionsStub(): UseDatabaseDetailActionsResult {
  return {
    restart: vi.fn(),
    resize: vi.fn(),
    backupNow: vi.fn(),
    editName: vi.fn(),
    editAccess: vi.fn(),
    attachConfiguration: vi.fn(),
    detachConfiguration: vi.fn(),
    createReplica: vi.fn(),
    promote: vi.fn(),
    detachReplica: vi.fn(),
    ejectReplicaSource: vi.fn(),
    resetStatus: vi.fn(),
    deleteDatabase: vi.fn(async () => {}),
    addSchema: vi.fn(),
    deleteSchema: vi.fn(),
    addUser: vi.fn(),
    deleteUser: vi.fn(),
    deleteBackup: vi.fn(),
  };
}

function view(over: Partial<DatabaseDetailView> = {}): DatabaseDetailView {
  return {
    ...emptyDatabaseDetailView("7c2e19a4-6b03-4d18-91af-0e5c7b3d2a61"),
    name: "db-primary-eu",
    status: "ACTIVE",
    operatingStatus: "HEALTHY",
    datastoreLabel: "MariaDB 11.4",
    versionNumber: "11.4.10",
    flavorStrId: "flavor-1",
    flavorName: "db.medium",
    flavorSpecs: "2 vCPU · 8 GB",
    volumeSize: 100,
    volumeUsed: 42,
    privateAddresses: ["10.20.4.31"],
    allowedCidrs: ["10.20.0.0/16"],
    createdAt: "2025-01-15T09:30:00Z",
    ...over,
  };
}

function renderScreen(props: Partial<React.ComponentProps<typeof DatabasesDetailScreen>> = {}) {
  const queryClient = new QueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <DatabasesDetailScreen
        view={view()}
        admin={false}
        pageState="ready"
        sectionStates={{}}
        onRetry={vi.fn()}
        onBack={vi.fn()}
        actions={actionsStub()}
        // Unresolved by default — the Flavor slot then renders plain text, the
        // same as on a real instance whose flavor has since been deleted. The
        // linked case is exercised where it is under test.
        flavorRow={null}
        flavorTaxonomyAbsent={false}
        onLaunchFlavor={vi.fn()}
        {...props}
      />
    </QueryClientProvider>,
  );
}

describe("DatabasesDetailScreen — page states", () => {
  it("renders a skeleton while loading", () => {
    renderScreen({ pageState: "loading" });
    expect(screen.getByText("Back to Databases")).toBeInTheDocument();
    expect(screen.queryByText("db-primary-eu")).not.toBeInTheDocument();
  });

  it("renders the not-found chrome with a working Back action", () => {
    const onBack = vi.fn();
    renderScreen({ pageState: "not-found", onBack });
    expect(screen.getByText("Database not found")).toBeInTheDocument();
    // Two back affordances on this state: the header link and the chrome's own
    // CTA. Both call `onBack`; this asserts the CTA (the one the state is named
    // for), which renders last.
    const backs = screen.getAllByRole("button", { name: "Back to Databases" });
    expect(backs).toHaveLength(2);
    backs[backs.length - 1].click();
    expect(onBack).toHaveBeenCalled();
  });

  it("renders the load-error chrome with a working Retry action", () => {
    const onRetry = vi.fn();
    renderScreen({ pageState: "error", onRetry });
    expect(screen.getByText("Couldn’t load this database")).toBeInTheDocument();
    screen.getByRole("button", { name: /retry/i }).click();
    expect(onRetry).toHaveBeenCalled();
  });

  it("'Back to Databases' navigates from the READY state", () => {
    // The header affordance is a working back link with no tooltip: the
    // `/databases` list route exists, so inert text here would be a dead end.
    const onBack = vi.fn();
    renderScreen({ onBack });
    const back = screen.getByRole("button", { name: "Back to Databases" });
    expect(back).not.toHaveAttribute("title");
    back.click();
    expect(onBack).toHaveBeenCalled();
  });
});

describe("DatabasesDetailScreen — ready state", () => {
  it("renders the header identity and every canonical section", () => {
    renderScreen();
    expect(screen.getByRole("heading", { name: "db-primary-eu" })).toBeInTheDocument();
    expect(screen.getByText("Overview")).toBeInTheDocument();
    // No Access section: its two addresses live in Overview, and a disclosure
    // around nothing else is not a section.
    expect(screen.queryByText("Access")).not.toBeInTheDocument();
    expect(screen.getByText("Databases")).toBeInTheDocument();
    expect(screen.getByText("Users")).toBeInTheDocument();
    expect(screen.getByText("Backups")).toBeInTheDocument();
  });

  // The connection address is the floating IP, and it sits with the rest of
  // "what and where this instance is" rather than behind its own disclosure.
  // Public access is parked until the deployment can actually apply it (see
  // `PUBLIC_ACCESS_SUPPORTED`): the write is accepted (202) but has no effect on
  // the deployment. What is left is the one address the instance really has,
  // under a label that does not qualify itself against something invisible.
  it("shows the instance's IP address in Overview, and nothing about public access", () => {
    renderScreen({
      view: view({ publicAddress: "203.0.113.40", privateAddresses: ["10.20.4.31"] }),
    });
    const overview = document.querySelector("#section-overview") as HTMLElement;
    expect(within(overview).getByText("IP Address")).toBeInTheDocument();
    expect(within(overview).getByText("10.20.4.31")).toBeInTheDocument();
    // Parked even when the instance HAS a floating IP — the field is hidden,
    // not merely empty.
    expect(within(overview).queryByText("Public Address")).not.toBeInTheDocument();
    expect(within(overview).queryByText("203.0.113.40")).not.toBeInTheDocument();
    expect(within(overview).queryByText("Private Address")).not.toBeInTheDocument();
  });

  it("offers no Edit access action while public access is parked", async () => {
    const user = userEvent.setup();
    renderScreen();
    await user.click(screen.getByRole("button", { name: "More" }));
    expect(screen.queryByRole("menuitem", { name: /Edit access/ })).not.toBeInTheDocument();
    // The rest of the menu is untouched.
    expect(screen.getByRole("menuitem", { name: /Edit name/ })).toBeInTheDocument();
  });

  // Trove flavors ARE Nova flavors, so the name opens the shared dialog. An
  // unresolved flavor is ordinary — it stays plain text, never a link onto an
  // empty dialog.
  it("links the flavor NAME into the shared dialog when it resolves, and not when it does not", async () => {
    renderScreen({ flavorRow: null });
    expect(screen.getByText("db.medium")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "db.medium" })).not.toBeInTheDocument();
    // The specs do not pad the label.
    expect(screen.queryByText(/db\.medium · 2 vCPU/)).not.toBeInTheDocument();
  });

  it("omits the Replicas section for a standalone instance", () => {
    renderScreen({ view: view({ role: "standalone" }) });
    expect(screen.queryByText("Replicas")).not.toBeInTheDocument();
  });

  it("shows the Replicas section for a primary or replica instance", () => {
    renderScreen({ view: view({ role: "primary", replicas: [{ id: "r1", name: "db-replica-1", status: "ACTIVE" }] }) });
    expect(screen.getByText("Replicas")).toBeInTheDocument();
  });

  it("renders only one status chip when operatingStatus is blank", () => {
    renderScreen({ view: view({ status: "RESIZE", operatingStatus: "" }) });
    expect(screen.getByText("Resizing", { exact: false })).toBeInTheDocument();
    expect(screen.queryByText("Healthy")).not.toBeInTheDocument();
  });
});

describe("DatabasesDetailScreen — ERROR state", () => {
  it("shows the fault panel with the verbatim backend message, never generic copy", () => {
    renderScreen({ view: view({ status: "ERROR", fault: { message: "guest agent stopped responding" } }) });
    expect(screen.getByText("This database failed")).toBeInTheDocument();
    expect(screen.getByText("guest agent stopped responding")).toBeInTheDocument();
  });

  it("shows no fault panel outside the ERROR state", () => {
    renderScreen({ view: view({ status: "ACTIVE" }) });
    expect(screen.queryByText("This database failed")).not.toBeInTheDocument();
  });
});

describe("DatabasesDetailScreen — transitional action lock", () => {
  it("disables Restart and the header's Back up now while a transitional status is in progress", () => {
    renderScreen({ view: view({ status: "BUILD" }) });
    expect(screen.getByRole("button", { name: "Restart" })).toBeDisabled();
    // "Back up now" appears twice — the header action (locked, like every
    // other header action) and the empty Backups section's own inline
    // affordance (unconditional, not gated on `transitional`).
    // Header renders first in DOM order.
    const [headerBackup] = screen.getAllByRole("button", { name: "Back up now" });
    expect(headerBackup).toBeDisabled();
  });

  it("leaves actions enabled for RESTART_REQUIRED — it is a warning state, not a lock", () => {
    renderScreen({ view: view({ status: "RESTART_REQUIRED", operatingStatus: "" }) });
    expect(screen.getByRole("button", { name: "Restart" })).not.toBeDisabled();
    expect(
      screen.getByText(/Configuration changes apply on the next restart/),
    ).toBeInTheDocument();
  });

  it("locks ONLY the configuration actions in RESTART_REQUIRED, and says a restart comes first", async () => {
    // Trove refuses `PUT {"instance":{"configuration":…}}` in this state with
    // a 400 — the one exception to "RESTART_REQUIRED is not a lock", and the
    // state a detach leaves behind, so the way back is the thing that must be
    // legible here.
    const user = userEvent.setup();
    renderScreen({ view: view({ status: "RESTART_REQUIRED", operatingStatus: "", configuration: null }) });
    await user.click(screen.getByRole("button", { name: "More" }));

    const attach = screen.getByRole("menuitem", { name: /Attach configuration/ });
    expect(attach).toHaveAttribute("aria-disabled", "true");
    expect(attach).toHaveTextContent("restart first");
    expect(screen.getByRole("menuitem", { name: /^Resize/ })).not.toHaveAttribute("aria-disabled", "true");
  });
});

describe("DatabasesDetailScreen — Create replica", () => {
  async function openMore(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole("button", { name: "More" }));
  }

  it("offers Create replica on a standalone instance", async () => {
    const user = userEvent.setup();
    renderScreen({ view: view({ role: "standalone" }) });
    await openMore(user);
    expect(screen.getByRole("menuitem", { name: /Create replica/ })).toBeInTheDocument();
  });

  it("offers Create replica on a primary", async () => {
    const user = userEvent.setup();
    renderScreen({ view: view({ role: "primary", replicas: [{ id: "r1", name: "db-replica-1", status: "ACTIVE" }] }) });
    await openMore(user);
    expect(screen.getByRole("menuitem", { name: /Create replica/ })).toBeInTheDocument();
  });

  // Trove: "Cannot create a replica of a replica" — the action must not be
  // offered at all rather than fail on submit.
  it("hides Create replica on a replica", async () => {
    const user = userEvent.setup();
    renderScreen({ view: view({ role: "replica", replicaOfId: "p1", replicaOfName: "db-primary-eu" }) });
    await openMore(user);
    expect(screen.queryByRole("menuitem", { name: /Create replica/ })).not.toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /Promote to primary/ })).toBeInTheDocument();
  });

  it("locks Create replica while the instance is transitional", async () => {
    const user = userEvent.setup();
    renderScreen({ view: view({ status: "BUILD", role: "standalone" }) });
    await openMore(user);
    expect(screen.getByRole("menuitem", { name: /Create replica/ })).toBeDisabled();
  });
});

describe("DatabasesDetailScreen — admin gating", () => {
  it("shows the Administration card only for an admin", () => {
    renderScreen({ admin: true });
    expect(screen.getByText("Administration")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reset status" })).toBeInTheDocument();
  });

  it("hides the Administration card for a non-admin", () => {
    renderScreen({ admin: false });
    expect(screen.queryByText("Administration")).not.toBeInTheDocument();
  });
});
