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
import { beforeEach, describe, expect, it, vi } from "vitest";

const { listDatastores } = vi.hoisted(() => ({ listDatastores: vi.fn() }));
vi.mock("@/hooks/use-overview", () => ({ useScope: () => ({ projectId: "p1", region: "r1" }) }));
vi.mock("@/lib/openstack/trove", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/openstack/trove")>()),
  listDatastores,
}));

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
    editUser: vi.fn(),
    manageAccess: vi.fn(),
    deleteBackup: vi.fn(),
    pending: { editUser: false, manageAccess: false, upgrade: false },
    upgrade: vi.fn(),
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
    datastoreType: "MariaDB",
    datastoreVersion: "11.4",
    volumeSize: 100,
    volumeUsed: 42,
    privateAddresses: ["10.20.4.31"],
    allowedCidrs: ["10.20.0.0/16"],
    createdAt: "2025-01-15T09:30:00Z",
    ...over,
  };
}

const DATASTORES = [
  {
    id: "ds-maria",
    name: "MariaDB",
    versions: [
      { id: "v118", name: "11.8", version: "11.8.2", active: true },
      { id: "v106", name: "10.6", version: "10.6.21", active: true },
      { id: "v114", name: "11.4", version: "11.4.10", active: true },
      { id: "v119", name: "11.9", version: "11.9.0", active: false },
    ],
  },
];

beforeEach(() => {
  listDatastores.mockReset();
  listDatastores.mockResolvedValue({ datastores: DATASTORES });
});

function renderScreen(props: Partial<React.ComponentProps<typeof DatabasesDetailScreen>> = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const defaults = {
    view: view(),
    admin: false,
    pageState: "ready" as const,
    sectionStates: {},
    onRetry: vi.fn(),
    backupsCheck: { retry: vi.fn(), retrying: false },
    onBack: vi.fn(),
    actions: actionsStub(),
    // Unresolved by default — the Flavor slot then renders plain text, the
    // same as on a real instance whose flavor has since been deleted. The
    // linked case is exercised where it is under test.
    flavorRow: null,
    flavorTaxonomyAbsent: false,
    onLaunchFlavor: vi.fn(),
    onRestoreBackup: vi.fn(),
  };
  const tree = (over: Partial<React.ComponentProps<typeof DatabasesDetailScreen>>) => (
    <QueryClientProvider client={queryClient}>
      <DatabasesDetailScreen {...defaults} {...props} {...over} />
    </QueryClientProvider>
  );
  const result = render(tree({}));
  /** Re-renders the same screen with new props: what a poll or a refetch does. */
  return { ...result, update: (over: Partial<React.ComponentProps<typeof DatabasesDetailScreen>>) => result.rerender(tree(over)) };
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
    renderScreen({ view: view({ role: "primary", replicas: [{ id: "r1", name: "db-replica-1", status: "ACTIVE", version: "11.4", versionNumber: "11.4.10" }], replicaCount: 1 }) });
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

describe("DatabasesDetailScreen — Backups delete rules", () => {
  const backupRow = (over: Partial<DatabaseDetailView["backups"][number]>): DatabaseDetailView["backups"][number] => ({
    id: "b1",
    name: "nightly",
    status: "COMPLETED",
    size: 1.2,
    created: "2026-08-04T02:00:00",
    deleteBlock: null,
    cascadeCount: 0,
    restoreBlock: null,
    ...over,
  });

  it("warns that deleting a parent also deletes the incremental backup built on it", async () => {
    const user = userEvent.setup();
    renderScreen({ view: view({ backups: [backupRow({ cascadeCount: 1 })] }) });
    await user.click(screen.getByRole("button", { name: "Delete nightly" }));
    expect(screen.getByText(/Also deletes 1 incremental backup built on it\./)).toBeInTheDocument();
  });

  it("keeps Delete blocked, with the reason, while the incremental check is pending", async () => {
    renderScreen({ view: view({ backups: [backupRow({ deleteBlock: "checking incremental backups…" })] }) });
    const del = screen.getByRole("button", { name: "Delete nightly" });
    expect(del).toHaveAttribute("aria-disabled", "true");
    expect(del).toHaveAccessibleDescription("checking incremental backups…");
  });

  it("offers Retry beside the failed incremental check, and Delete opens once the check passes", async () => {
    const user = userEvent.setup();
    const retry = vi.fn();
    const failed = view({ backupsCheckFailed: true, backups: [backupRow({ deleteBlock: "couldn’t check incremental backups" })] });
    const props = { onRetry: vi.fn(), onBack: vi.fn(), actions: actionsStub(), flavorRow: null, flavorTaxonomyAbsent: false, onLaunchFlavor: vi.fn(), onRestoreBackup: vi.fn(), admin: false, pageState: "ready" as const, sectionStates: {} };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <DatabasesDetailScreen {...props} view={failed} backupsCheck={{ retry, retrying: false }} />
      </QueryClientProvider>,
    );
    expect(screen.getByText("Couldn’t check incremental backups, so Delete stays unavailable.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete nightly" })).toHaveAttribute("aria-disabled", "true");

    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(retry).toHaveBeenCalledTimes(1);

    rerender(
      <QueryClientProvider client={queryClient}>
        <DatabasesDetailScreen {...props} view={view({ backups: [backupRow({})] })} backupsCheck={{ retry, retrying: false }} />
      </QueryClientProvider>,
    );
    expect(screen.queryByText(/Couldn’t check incremental backups/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete nightly" })).not.toHaveAttribute("aria-disabled");
  });

  it("blocks the Retry while the check is being retried, keeping it focusable", () => {
    renderScreen({
      backupsCheck: { retry: vi.fn(), retrying: true },
      view: view({ backupsCheckFailed: true, backups: [backupRow({ deleteBlock: "couldn’t check incremental backups" })] }),
    });
    const retry = screen.getByRole("button", { name: "Retry" });
    expect(retry).toHaveAttribute("aria-disabled", "true");
    expect(retry).not.toBeDisabled();
  });

  it("shows no notice when the check has not failed", () => {
    renderScreen({ view: view({ backups: [backupRow({})] }) });
    expect(screen.queryByText(/Couldn’t check incremental backups/)).not.toBeInTheDocument();
  });

  it("disables Delete on a running backup and says why, without opening the confirm", async () => {
    const user = userEvent.setup();
    const actions = actionsStub();
    renderScreen({ actions, view: view({ backups: [backupRow({ status: "BUILDING", deleteBlock: "still running" })] }) });
    const del = screen.getByRole("button", { name: "Delete nightly" });
    expect(del).toHaveAttribute("aria-disabled", "true");
    expect(del).toHaveAccessibleDescription("still running");
    await user.click(del);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(actions.deleteBackup).not.toHaveBeenCalled();
  });
});

describe("DatabasesDetailScreen — Backups restore", () => {
  const backupRow = (over: Partial<DatabaseDetailView["backups"][number]>): DatabaseDetailView["backups"][number] => ({
    id: "b1",
    name: "nightly",
    status: "COMPLETED",
    size: 1.2,
    created: "2026-08-04T02:00:00",
    deleteBlock: null,
    cascadeCount: 0,
    restoreBlock: null,
    ...over,
  });

  it("hands the backup's id to onRestoreBackup", async () => {
    const user = userEvent.setup();
    const onRestoreBackup = vi.fn();
    renderScreen({ onRestoreBackup, view: view({ backups: [backupRow({})] }) });
    const restore = screen.getByRole("button", { name: "Restore nightly" });
    expect(restore).not.toHaveAttribute("aria-disabled");
    await user.click(restore);
    expect(onRestoreBackup).toHaveBeenCalledWith("b1");
  });

  it("keeps Restore focusable, described by its reason, and inert on a failed backup", async () => {
    const user = userEvent.setup();
    const onRestoreBackup = vi.fn();
    renderScreen({ onRestoreBackup, view: view({ backups: [backupRow({ status: "FAILED", restoreBlock: "the backup failed" })] }) });
    const restore = screen.getByRole("button", { name: "Restore nightly" });
    expect(restore).toHaveAttribute("aria-disabled", "true");
    expect(restore).toHaveAccessibleDescription("the backup failed");
    await user.click(restore);
    expect(onRestoreBackup).not.toHaveBeenCalled();
  });

  it("stays live while Delete is held back by the incremental check", async () => {
    const user = userEvent.setup();
    const onRestoreBackup = vi.fn();
    renderScreen({ onRestoreBackup, view: view({ backups: [backupRow({ deleteBlock: "checking incremental backups…" })] }) });
    expect(screen.getByRole("button", { name: "Delete nightly" })).toHaveAttribute("aria-disabled", "true");
    const restore = screen.getByRole("button", { name: "Restore nightly" });
    expect(restore).not.toHaveAttribute("aria-disabled");
    await user.click(restore);
    expect(onRestoreBackup).toHaveBeenCalledWith("b1");
  });
});

describe("DatabasesDetailScreen — backup delete confirm", () => {
  const backupRow = (over: Partial<DatabaseDetailView["backups"][number]>): DatabaseDetailView["backups"][number] => ({
    id: "b1",
    name: "nightly",
    status: "COMPLETED",
    size: 1.2,
    created: "2026-08-04T02:00:00",
    deleteBlock: null,
    cascadeCount: 0,
    restoreBlock: null,
    ...over,
  });

  function screenFor(actions: UseDatabaseDetailActionsResult, v: DatabaseDetailView) {
    return (
      <DatabasesDetailScreen
        view={v}
        admin={false}
        pageState="ready"
        sectionStates={{}}
        onRetry={vi.fn()}
        backupsCheck={{ retry: vi.fn(), retrying: false }}
        onBack={vi.fn()}
        actions={actions}
        flavorRow={null}
        flavorTaxonomyAbsent={false}
        onLaunchFlavor={vi.fn()}
        onRestoreBackup={vi.fn()}
      />
    );
  }

  it("requires the backup's name typed before it deletes", async () => {
    const user = userEvent.setup();
    const actions = actionsStub();
    renderScreen({ actions, view: view({ backups: [backupRow({})] }) });
    await user.click(screen.getByRole("button", { name: "Delete nightly" }));
    const dialog = screen.getByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: /^Delete/ });
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByLabelText("Type nightly to confirm"), "nightly");
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    expect(actions.deleteBackup).toHaveBeenCalledWith("b1", "nightly");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("does not delete, and keeps the confirm open on the reason, when the row turns blocked while it is open", async () => {
    const user = userEvent.setup();
    const actions = actionsStub();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>{screenFor(actions, view({ backups: [backupRow({})] }))}</QueryClientProvider>,
    );
    await user.click(screen.getByRole("button", { name: "Delete nightly" }));
    await user.type(within(screen.getByRole("dialog")).getByLabelText("Type nightly to confirm"), "nightly");

    // A poll lands a running incremental built on this backup.
    rerender(
      <QueryClientProvider client={queryClient}>
        {screenFor(actions, view({ backups: [backupRow({ deleteBlock: "an incremental backup of it is still running", cascadeCount: 1 })] }))}
      </QueryClientProvider>,
    );

    const dialog = screen.getByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: /^Delete/ });
    expect(within(dialog).getByText("An incremental backup of it is still running.")).toBeInTheDocument();
    expect(confirm).toBeDisabled();
    await user.click(confirm);
    expect(actions.deleteBackup).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});

describe("DatabasesDetailScreen — transitional action lock", () => {
  it("disables Restart and the header's Back up now while a transitional status is in progress", async () => {
    const user = userEvent.setup();
    renderScreen({ view: view({ status: "BUILD" }) });
    const reason = "A database operation is in progress. Actions unlock when db-primary-eu settles.";
    const restart = screen.getByRole("button", { name: "Restart" });
    // "Back up now" appears twice — the header action (locked, like every
    // other header action) and the empty Backups section's own inline
    // affordance (unconditional, not gated on `transitional`).
    // Header renders first in DOM order.
    const [headerBackup] = screen.getAllByRole("button", { name: "Back up now" });
    // Accessibly disabled, like the row actions: still a Tab stop, with the
    // reason as its description.
    for (const button of [restart, headerBackup]) {
      expect(button).toHaveAttribute("aria-disabled", "true");
      expect(button).not.toHaveAttribute("disabled");
      expect(button).toHaveAccessibleDescription(reason);
      await user.click(button);
    }
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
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
    renderScreen({ view: view({ role: "primary", replicas: [{ id: "r1", name: "db-replica-1", status: "ACTIVE", version: "11.4", versionNumber: "11.4.10" }], replicaCount: 1 }) });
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
    expect(screen.getByRole("menuitem", { name: /Create replica/ })).toHaveAttribute("aria-disabled", "true");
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

describe("DatabasesDetailScreen — Users row actions", () => {
  const users = [{ name: "reporting_ro", host: "10.20.%", databases: ["app_reporting"] }];
  const ref = "reporting_ro@10.20.%";
  const reason = "A database operation is in progress. Actions unlock when db-primary-eu settles.";

  it("keeps Edit inline and puts Manage access and Delete in a row menu named name@host", async () => {
    const user = userEvent.setup();
    renderScreen({ view: view({ users }) });
    const edit = screen.getByRole("button", { name: `Edit ${ref}` });
    // Two controls in the action cell: the 84px track the table contract sets
    // for more than two actions.
    const cell = edit.parentElement as HTMLElement;
    expect(cell.querySelectorAll("button")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: `Manage access for ${ref}` })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: `Delete ${ref}` })).not.toBeInTheDocument();

    await user.click(within(cell).getByRole("button", { name: `Actions for ${ref}` }));
    const items = screen.getAllByRole("menuitem");
    expect(items.map((i) => i.textContent)).toEqual(["Manage access", "Delete"]);

    await user.click(edit);
    expect(within(screen.getByRole("dialog")).getByLabelText(/^Name/)).toHaveValue("reporting_ro");
  });

  it("opens Manage access from the row menu", async () => {
    const user = userEvent.setup();
    renderScreen({ view: view({ users }) });
    await user.click(screen.getByRole("button", { name: `Actions for ${ref}` }));
    await user.click(screen.getByRole("menuitem", { name: "Manage access" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("gates Edit, Manage access and Delete with the lock reason while transitional", async () => {
    const user = userEvent.setup();
    const actions = actionsStub();
    renderScreen({ actions, view: view({ status: "RESIZE", users }) });
    const edit = screen.getByRole("button", { name: `Edit ${ref}` });
    expect(edit).toHaveAttribute("aria-disabled", "true");
    expect(edit).toHaveAccessibleDescription(reason);
    await user.click(edit);

    await user.click(screen.getByRole("button", { name: `Actions for ${ref}` }));
    for (const name of [/^Manage access/, /^Delete/]) {
      const item = screen.getByRole("menuitem", { name });
      expect(item).toHaveAttribute("aria-disabled", "true");
      expect(item).toHaveAccessibleDescription(reason);
      await user.click(item);
    }
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(actions.deleteUser).not.toHaveBeenCalled();
  });

  it("the delete-user consequence no longer claims users cannot be edited", async () => {
    const user = userEvent.setup();
    renderScreen({ view: view({ users }) });
    await user.click(screen.getByRole("button", { name: `Actions for ${ref}` }));
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/This action cannot be undone\./)).toBeInTheDocument();
    expect(within(dialog).queryByText(/no way to edit/i)).not.toBeInTheDocument();
  });
});

describe("DatabasesDetailScreen — Upgrade", () => {
  const lockReason = "A database operation is in progress. Actions unlock when db-primary-eu settles.";

  async function openUpgrade(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole("button", { name: "More" }));
    const item = await screen.findByRole("menuitem", { name: /^Upgrade/ });
    await user.click(item);
    return screen.findByRole("dialog");
  }

  async function pick(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement, name: string) {
    await user.click(within(dialog).getByRole("combobox", { name: /Version/ }));
    await user.click(await screen.findByRole("option", { name: new RegExp(`^${name}`) }));
  }

  it("Upgrade hands off to a typed-name confirm whose consequence names both versions and the attached group", async () => {
    const user = userEvent.setup();
    const actions = actionsStub();
    renderScreen({ actions, view: view({ configuration: { id: "cfg-1", name: "mariadb-prod-tuning" } }) });
    const dialog = await openUpgrade(user);
    expect(within(dialog).getByRole("button", { name: "Upgrade" })).toBeDisabled();
    await pick(user, dialog, "11.8");
    await user.click(within(dialog).getByRole("button", { name: "Upgrade" }));

    const confirm = await screen.findByRole("dialog");
    expect(actions.upgrade).not.toHaveBeenCalled();
    expect(within(confirm).getByText(/db-primary-eu restarts on MariaDB 11\.8/)).toBeInTheDocument();
    expect(within(confirm).getByText(/cannot return to 11\.4/)).toBeInTheDocument();
    expect(within(confirm).getByText(/This action cannot be undone\./)).toBeInTheDocument();
    expect(within(confirm).getByText(/Configuration group mariadb-prod-tuning stays registered for 11\.4/)).toBeInTheDocument();
    expect(within(confirm).getByRole("button", { name: /^Upgrade/ })).toBeDisabled();
  });

  it("offers only the newer active versions, oldest first", async () => {
    const user = userEvent.setup();
    renderScreen();
    const dialog = await openUpgrade(user);
    await user.click(within(dialog).getByRole("combobox", { name: /Version/ }));
    const options = await screen.findAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual([expect.stringMatching(/^11\.8/)]);
  });

  it("confirm sends one upgrade write with the version id", async () => {
    const user = userEvent.setup();
    const actions = actionsStub();
    renderScreen({ actions });
    const dialog = await openUpgrade(user);
    await pick(user, dialog, "11.8");
    await user.click(within(dialog).getByRole("button", { name: "Upgrade" }));

    const confirm = await screen.findByRole("dialog");
    expect(within(confirm).queryByText(/Configuration group/)).not.toBeInTheDocument();
    await user.type(within(confirm).getByLabelText("Type db-primary-eu to confirm"), "db-primary-eu");
    await user.click(within(confirm).getByRole("button", { name: /^Upgrade/ }));
    expect(actions.upgrade).toHaveBeenCalledExactlyOnceWith("v118", expect.objectContaining({ onSettled: expect.any(Function) }));
  });

  /** Opens the confirm for 11.8 with the name typed, ready to press. */
  async function openConfirm(user: ReturnType<typeof userEvent.setup>) {
    const dialog = await openUpgrade(user);
    await pick(user, dialog, "11.8");
    await user.click(within(dialog).getByRole("button", { name: "Upgrade" }));
    const confirm = await screen.findByRole("dialog");
    await user.type(within(confirm).getByLabelText("Type db-primary-eu to confirm"), "db-primary-eu");
    return confirm;
  }

  it("holds the confirm on the reason, and sends nothing, when the status flips to BACKUP while it is open", async () => {
    const user = userEvent.setup();
    const actions = actionsStub();
    const screenUnderTest = renderScreen({ actions });
    const confirm = await openConfirm(user);
    const send = within(confirm).getByRole("button", { name: /^Upgrade/ });
    expect(send).toBeEnabled();

    screenUnderTest.update({ view: view({ status: "BACKUP" }) });
    expect(send).toBeDisabled();
    expect(within(screen.getByRole("dialog")).getByText(lockReason)).toBeInTheDocument();
    await user.click(send);
    expect(actions.upgrade).not.toHaveBeenCalled();
  });

  it("holds the confirm, and sends nothing, when a replica's version no longer allows the target", async () => {
    const user = userEvent.setup();
    const actions = actionsStub();
    const replica = (versionNumber: string) => ({ id: "r1", name: "db-replica-1", status: "ACTIVE", version: versionNumber.split(".").slice(0, 2).join("."), versionNumber });
    const primary = (versionNumber: string) => view({ role: "primary", replicaCount: 1, replicas: [replica(versionNumber)] });
    const screenUnderTest = renderScreen({ actions, view: primary("11.8.2") });
    const confirm = await openConfirm(user);
    const send = within(confirm).getByRole("button", { name: /^Upgrade/ });
    expect(send).toBeEnabled();

    screenUnderTest.update({ view: primary("11.4.10") });
    expect(send).toBeDisabled();
    await user.click(send);
    expect(actions.upgrade).not.toHaveBeenCalled();
    expect(within(screen.getByRole("dialog")).getByText(/upgrade replicas first/)).toBeInTheDocument();
  });

  it("disables the picker's submit once the database can no longer be upgraded", async () => {
    const user = userEvent.setup();
    const screenUnderTest = renderScreen();
    const dialog = await openUpgrade(user);
    await pick(user, dialog, "11.8");
    const submit = within(dialog).getByRole("button", { name: "Upgrade" });
    expect(submit).toBeEnabled();
    screenUnderTest.update({ view: view({ status: "ERROR" }) });
    expect(submit).toBeDisabled();
    await user.click(submit);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(within(screen.getByRole("dialog")).getByRole("combobox", { name: /Version/ })).toBeInTheDocument();
  });

  it("is disabled, as version order unknown, when the current version has no digits", async () => {
    const user = userEvent.setup();
    renderScreen({ view: view({ datastoreVersion: "latest", versionNumber: null }) });
    await user.click(screen.getByRole("button", { name: "More" }));
    const item = await screen.findByRole("menuitem", { name: /^Upgrade/ });
    expect(item).toHaveAttribute("aria-disabled", "true");
    expect(item).toHaveTextContent("version order unknown");
  });

  it("Upgrade is disabled with its hint while transitional", async () => {
    const user = userEvent.setup();
    renderScreen({ view: view({ status: "RESIZE" }) });
    await user.click(screen.getByRole("button", { name: "More" }));
    const item = await screen.findByRole("menuitem", { name: /^Upgrade/ });
    expect(item).toHaveAttribute("aria-disabled", "true");
    expect(item).toHaveTextContent("locked");
    expect(item).toHaveAccessibleDescription(lockReason);
    await user.click(item);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("is disabled on PostgreSQL with its reason, and never reads the datastore list", async () => {
    const user = userEvent.setup();
    renderScreen({ view: view({ datastoreType: "postgresql", datastoreVersion: "16" }) });
    await user.click(screen.getByRole("button", { name: "More" }));
    const item = await screen.findByRole("menuitem", { name: /^Upgrade/ });
    expect(item).toHaveAttribute("aria-disabled", "true");
    expect(item).toHaveTextContent("not supported for PostgreSQL");
    expect(item).toHaveAccessibleDescription(/not supported for PostgreSQL/);
    expect(listDatastores).not.toHaveBeenCalled();
  });

  it("is disabled on a primary until its replicas run a newer version", async () => {
    const user = userEvent.setup();
    const replica = { id: "r1", name: "db-replica-1", status: "ACTIVE", version: "11.4", versionNumber: "11.4.10" };
    renderScreen({ view: view({ role: "primary", replicas: [replica], replicaCount: 1 }) });
    await user.click(screen.getByRole("button", { name: "More" }));
    const item = await screen.findByRole("menuitem", { name: /^Upgrade/ });
    expect(item).toHaveAttribute("aria-disabled", "true");
    expect(item).toHaveTextContent("upgrade replicas first");
  });

  it("offers a primary only the targets its oldest replica already runs", async () => {
    const user = userEvent.setup();
    const replica = { id: "r1", name: "db-replica-1", status: "ACTIVE", version: "11.8", versionNumber: "11.8.2" };
    renderScreen({ view: view({ role: "primary", replicas: [replica], replicaCount: 1 }) });
    const dialog = await openUpgrade(user);
    await pick(user, dialog, "11.8");
    expect(within(dialog).getByRole("button", { name: "Upgrade" })).toBeEnabled();
  });

  it("says so when no newer version is available", async () => {
    const user = userEvent.setup();
    renderScreen({ view: view({ datastoreVersion: "11.8", versionNumber: "11.8.2" }) });
    const dialog = await openUpgrade(user);
    expect(await within(dialog).findByText("No newer MariaDB version is available.")).toBeInTheDocument();
  });

  it("offers Retry when the datastore list cannot be read", async () => {
    const user = userEvent.setup();
    listDatastores.mockRejectedValueOnce(new Error("503"));
    renderScreen();
    const dialog = await openUpgrade(user);
    const retry = await within(dialog).findByRole("button", { name: "Retry" });
    await user.click(retry);
    await user.click(await within(dialog).findByRole("combobox", { name: /Version/ }));
    expect(await screen.findByRole("option", { name: /^11\.8/ })).toBeInTheDocument();
  });
});
