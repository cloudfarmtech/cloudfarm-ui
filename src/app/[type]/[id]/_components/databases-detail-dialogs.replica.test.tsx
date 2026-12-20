/**
 * CreateReplicaDialog — the behaviour that is not obvious from the field list.
 *
 * The payload rules themselves live in `databases-replica-body.test.ts`; this
 * file covers what the dialog decides BEFORE handing values over: which
 * network it defaults to, when it refuses to default, and what it refuses to
 * ask for at all.
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi, beforeEach } from "vitest";

import { CreateReplicaDialog } from "./databases-detail-dialogs";
import { emptyDatabaseDetailView, type DatabaseDetailView } from "./databases-detail-view";
import type { DatabaseNetworkOption } from "@/app/[type]/new/_lib/database-networks";

const networksMock = vi.fn();

vi.mock("@/hooks/use-create-database", () => ({
  useDatabaseReplicaNetworks: (open: boolean) => networksMock(open),
}));

vi.mock("@/hooks/use-overview", () => ({
  useScope: () => ({ projectId: "p1", region: "r1" }),
}));

vi.mock("@/lib/openstack/trove", () => ({
  listConfigurations: async () => ({
    configurations: [
      { id: "cfg-1", name: "mariadb-prod-tuning", description: "9 parameters" },
      { id: "cfg-2", name: "mariadb-analytics" },
    ],
  }),
  listAssociatedFlavors: async () => ({ flavors: [] }),
}));

const ROUTED: DatabaseNetworkOption = { id: "net-a", name: "internal", selectable: true };
const UNROUTED: DatabaseNetworkOption = {
  id: "net-b", name: "isolated", selectable: false, reason: "No router attached",
};

function setNetworks(
  networks: DatabaseNetworkOption[],
  state: "ready" | "loading" | "error" | "empty" = "ready",
) {
  networksMock.mockReturnValue({ networks, state, retry: vi.fn() });
}

function view(over: Partial<DatabaseDetailView> = {}): DatabaseDetailView {
  return {
    ...emptyDatabaseDetailView("db-1"),
    name: "db-primary-eu",
    status: "ACTIVE",
    datastoreLabel: "MariaDB 11.4",
    flavorName: "db.medium",
    flavorSpecs: "2 vCPU · 8 GB",
    volumeSize: 100,
    networkId: "net-a",
    allowedCidrs: ["10.20.0.0/16"],
    configuration: { id: "cfg-1", name: "mariadb-prod-tuning" },
    ...over,
  };
}

function renderDialog(over: Partial<DatabaseDetailView> = {}, onSubmit = vi.fn()) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CreateReplicaDialog view={view(over)} open onClose={() => {}} onSubmit={onSubmit} />
    </QueryClientProvider>,
  );
  return onSubmit;
}

beforeEach(() => {
  networksMock.mockReset();
  setNetworks([ROUTED, UNROUTED]);
});

describe("CreateReplicaDialog — copy", () => {
  // `formDialogTitle` is deliberately NOT tier-aware: every form dialog title
  // is sentence case regardless of the resource's tier, so "Create replica" is
  // correct and a Title Case "Create Replica" is not.
  it("titles the dialog in the sentence case every FormDialog uses", () => {
    renderDialog();
    expect(screen.getByRole("heading", { name: "Create replica" })).toBeInTheDocument();
  });

});

describe("CreateReplicaDialog — source range hint", () => {
  it("states the accepted form and what an empty list means", () => {
    renderDialog();
    expect(screen.getByText("IPv4 only, such as 10.0.0.0/8. An empty list means no restriction.")).toBeInTheDocument();
  });
});

describe("CreateReplicaDialog — what it does not ask for", () => {
  it("offers no flavor, volume, datastore, availability-zone or replica-count control", () => {
    renderDialog();
    for (const label of [/flavor/i, /volume/i, /datastore/i, /availability/i, /number of replicas/i]) {
      expect(screen.queryByRole("combobox", { name: label })).not.toBeInTheDocument();
      expect(screen.queryByRole("spinbutton", { name: label })).not.toBeInTheDocument();
      expect(screen.queryByRole("textbox", { name: label })).not.toBeInTheDocument();
    }
  });

  // An unrouted network is listed and disabled with its reason, never silently
  // missing.
  it("lists an unrouted network disabled, with its reason", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.click(screen.getByLabelText(/^Network/));
    expect(await screen.findByText("No router attached")).toBeInTheDocument();
  });

  // The four fields stand alone, with no readonly inheritance summary above
  // them.
  it("shows no readonly summary of the inherited values", () => {
    renderDialog();
    expect(screen.queryByText("db.medium · 2 vCPU · 8 GB")).not.toBeInTheDocument();
    expect(screen.queryByText("100 GB")).not.toBeInTheDocument();
  });
});

describe("CreateReplicaDialog — network default", () => {
  it("defaults to the source's own network and submits it", async () => {
    const user = userEvent.setup();
    const onSubmit = renderDialog();

    await user.type(screen.getByLabelText("Name", { exact: false }), "appdb-prod-replica");
    await user.click(screen.getByRole("button", { name: /^Create/ }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ name: "appdb-prod-replica", networkId: "net-a" }),
    );
  });

  // A network can lose its router interface after the source was built. A
  // preselected unusable option would send the operator into a build that
  // fails minutes after a 200.
  it("drops the default when the source's network is no longer selectable", async () => {
    setNetworks([{ ...ROUTED, selectable: false, reason: "No router attached" }]);
    const user = userEvent.setup();
    const onSubmit = renderDialog();

    await user.type(screen.getByLabelText("Name", { exact: false }), "appdb-prod-replica");
    await waitFor(() => expect(screen.getByRole("button", { name: /^Create/ })).toBeDisabled());
    expect(onSubmit).not.toHaveBeenCalled();
  });

  // `useDatabaseReplicaNetworks` reports a settled read with no candidate
  // network as `empty`, not `ready` — the guard has to treat it as settled or
  // the source's network id survives with nothing on screen to change it.
  it("clears a stale default when the project has no candidate network at all", async () => {
    setNetworks([], "empty");
    const user = userEvent.setup();
    const onSubmit = renderDialog();

    await user.type(screen.getByLabelText("Name", { exact: false }), "appdb-prod-replica");
    await waitFor(() => expect(screen.getByRole("button", { name: /^Create/ })).toBeDisabled());
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("has no default at all while the source is still building", async () => {
    const user = userEvent.setup();
    const onSubmit = renderDialog({ networkId: null, privateAddresses: [] });

    await user.type(screen.getByLabelText("Name", { exact: false }), "appdb-prod-replica");
    expect(screen.getByRole("button", { name: /^Create/ })).toBeDisabled();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe("CreateReplicaDialog — submit gate", () => {
  it("blocks submit until a name is typed", async () => {
    renderDialog();
    expect(screen.getByRole("button", { name: /^Create/ })).toBeDisabled();
  });

  it("carries the source's CIDRs and configuration group through", async () => {
    const user = userEvent.setup();
    const onSubmit = renderDialog();

    await user.type(screen.getByLabelText("Name", { exact: false }), "appdb-prod-replica");
    await user.click(screen.getByRole("button", { name: /^Create/ }));

    expect(onSubmit).toHaveBeenCalledWith({
      name: "appdb-prod-replica",
      networkId: "net-a",
      configurationId: "cfg-1",
      allowedCidrs: ["10.20.0.0/16"],
    });
  });
});
