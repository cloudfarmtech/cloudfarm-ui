/**
 * EditAccessDialog — visibility only, and the round-trip that keeps it safe.
 *
 * There is no CIDR editor: an `allowed_cidrs` write can leave the instance at
 * `task_status = UPDATING`, where every gated action is refused while the UI
 * still reads Active (see `updateInstance` in src/lib/openstack/trove.ts).
 *
 * Removing the field creates a hazard of its own, which is what this file
 * pins: Trove reads `access.allowed_cidrs` with a default of `[]`, so a
 * visibility change that omitted the key — or sent an empty list — would
 * silently clear a restriction set at CREATE time, the one path that does
 * store them. The dialog therefore sends the instance's current ranges back
 * untouched.
 */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import { EditAccessDialog } from "./databases-detail-dialogs";
import { emptyDatabaseDetailView, type DatabaseDetailView } from "./databases-detail-view";

vi.mock("@/hooks/use-overview", () => ({ useScope: () => ({ projectId: "p1", region: "r1" }) }));
vi.mock("@/lib/openstack/trove", () => ({
  listConfigurations: async () => ({ configurations: [] }),
  listAssociatedFlavors: async () => ({ flavors: [] }),
}));

function view(over: Partial<DatabaseDetailView> = {}): DatabaseDetailView {
  // `allowedCidrsRecorded: true` is the ordinary case for an instance whose
  // access has ever been set; the locked case overrides it explicitly.
  return {
    ...emptyDatabaseDetailView("db-1"),
    name: "appdb",
    status: "ACTIVE",
    allowedCidrsRecorded: true,
    ...over,
  };
}

function renderDialog(v: DatabaseDetailView, onSubmit = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <EditAccessDialog view={v} open onClose={vi.fn()} onSubmit={onSubmit} />
    </QueryClientProvider>,
  );
  return onSubmit;
}

describe("EditAccessDialog", () => {
  it("offers visibility and no CIDR editor", () => {
    renderDialog(view({ allowedCidrs: ["10.20.0.0/16"] }));
    expect(screen.getByLabelText("Visibility")).toBeInTheDocument();
    expect(screen.queryByLabelText(/Allowed CIDRs/)).not.toBeInTheDocument();
  });

  // The Access section shows no source-range list, so the dialog does not
  // explain one: an unlocked, unchanged dialog carries no note. The two notes
  // that exist describe what the change DOES, not the list behind it.
  it("carries no note when nothing is locked and nothing is widening", () => {
    renderDialog(view({ isPublic: false, allowedCidrs: ["10.20.0.0/16"] }));
    expect(screen.queryByText(/source range/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Source-range restrictions are set/)).not.toBeInTheDocument();
  });

  it("sends the instance's existing ranges back untouched, so a visibility change cannot clear them", async () => {
    const user = userEvent.setup();
    const onSubmit = renderDialog(view({ isPublic: false, allowedCidrs: ["10.20.0.0/16", "10.30.0.0/16"] }));

    await user.click(screen.getByRole("tab", { name: "Public" }));
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(onSubmit).toHaveBeenCalledWith({
      isPublic: true,
      cidrs: ["10.20.0.0/16", "10.30.0.0/16"],
    });
  });

  it("sends an empty list only when the instance really has none", async () => {
    const user = userEvent.setup();
    const onSubmit = renderDialog(view({ isPublic: true, allowedCidrs: [] }));

    await user.click(screen.getByRole("tab", { name: "Private" }));
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(onSubmit).toHaveBeenCalledWith({ isPublic: false, cidrs: [] });
  });

  it("does not submit when the visibility is unchanged — an access write is never a no-op", async () => {
    const user = userEvent.setup();
    const onSubmit = renderDialog(view({ isPublic: false, allowedCidrs: ["10.20.0.0/16"] }));
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    await user.click(screen.getByRole("tab", { name: "Public" }));
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  describe("an instance with no source-range list recorded", () => {
    // Trove clears every ingress rule when the stored list differs from the
    // submitted one and re-adds none for an empty list, and a record with no
    // list differs from everything the client can send. There is no safe
    // request, so the control is locked rather than offered.
    const pristine = view({ isPublic: false, allowedCidrs: [], allowedCidrsRecorded: false });

    it("shows the current visibility as a locked value, not a control", () => {
      renderDialog(pristine);
      expect(screen.queryByRole("tab", { name: "Public" })).not.toBeInTheDocument();
      expect(screen.getByText("Private")).toBeInTheDocument();
    });

    it("refuses to submit, and says why", () => {
      renderDialog(pristine);
      expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
      expect(
        screen.getAllByText(/would clear this database's network rules|unreachable/).length,
      ).toBeGreaterThan(0);
    });
  });
});

/* -------------------------------------------------------------------------- *
 * Dialog width                                                               *
 * -------------------------------------------------------------------------- */

// `narrow` (480px) is the width for a form that is one column of short fields.
// FormDialog's default is `wide` (660px), written for a form with sections —
// these carry a handful of inputs and would leave most of the panel empty.
// Asserted on the rendered panel rather than on the prop, so the size actually
// reaches DialogShell.
describe("databases detail — dialog width", () => {
  it("opens Edit access at the narrow width, not FormDialog's wide default", () => {
    renderDialog(view({ allowedCidrs: ["10.20.0.0/16"] }));
    const panel = screen.getByRole("dialog");
    expect(panel.className).toMatch(/narrow/);
    expect(panel.className).not.toMatch(/wide/);
  });
});
