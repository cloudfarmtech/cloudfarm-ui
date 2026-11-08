import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { DeleteBlockerDialog } from "./networks-detail-dialogs";
import { emptyView, type NetworkBlockerPort } from "./networks-detail-view";

/**
 * The router blocking row in the delete-network dialog links to /routers/{id}. A router-kind
 * blocking row gets the same "Open" action an instance-kind row gets, and any row with no
 * real target shows an explicit muted "no detail page" fallback rather than an empty slot.
 */
function renderBlocker(
  ports: NetworkBlockerPort[],
  handlers: { onOpenDevice?: (id: string) => void; onOpenRouter?: (id: string) => void } = {},
) {
  const view = { ...emptyView("net-1"), name: "prod-vpc", blockerPorts: ports };
  return render(
    <DeleteBlockerDialog
      view={view}
      open
      onClose={() => {}}
      onOpenDevice={handlers.onOpenDevice}
      onOpenRouter={handlers.onOpenRouter}
    />,
  );
}

const instancePort: NetworkBlockerPort = {
  id: "p-inst",
  kind: "instance",
  name: "web-prod-01",
  detail: "Instance · 10.0.0.21",
  deviceId: "srv-1",
  routerId: null,
  remedy: "Delete or detach the instance first.",
};

const routerPort: NetworkBlockerPort = {
  id: "p-router",
  kind: "router",
  name: "prod-router",
  detail: "Router interface · 10.0.0.1",
  deviceId: null,
  routerId: "router-1",
  remedy: "Remove the router interface on this subnet first.",
};

describe("DeleteBlockerDialog — router blocking row navigation", () => {
  it("gives a router blocking row an Open button that navigates via onOpenRouter", async () => {
    const onOpenRouter = vi.fn();
    renderBlocker([routerPort], { onOpenRouter });

    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(onOpenRouter).toHaveBeenCalledWith("router-1");
  });

  it("keeps the instance blocking row's Open button wired to onOpenDevice", async () => {
    const onOpenDevice = vi.fn();
    renderBlocker([instancePort], { onOpenDevice });

    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(onOpenDevice).toHaveBeenCalledWith("srv-1");
  });

  it("renders one Open button per row when both an instance and a router block the delete", () => {
    renderBlocker([instancePort, routerPort]);
    expect(screen.getAllByRole("button", { name: "Open" })).toHaveLength(2);
  });

  it("shows the muted 'no detail page' fallback instead of an empty slot when a row has no target", () => {
    const noTargetRouter: NetworkBlockerPort = { ...routerPort, routerId: null };
    renderBlocker([noTargetRouter]);

    expect(screen.queryByRole("button", { name: "Open" })).not.toBeInTheDocument();
    expect(screen.getByText("no detail page")).toBeInTheDocument();
  });
});
