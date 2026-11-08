/**
 * networks-list-controller.test.tsx — the controller's own behaviour. The
 * selection bar is local chrome and keeps its `resource-list.module.css`
 * identity check; the delete confirm is the shared `ConfirmDialog`, so its
 * title, counted label and gate string are GENERATED and the assertions below
 * check what it produces. The pre-flight contract — only the deletable subset
 * ever reaches `onDelete` — is guarded here.
 */

import { useState } from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

import {
  useNetworksListController,
  type NetworksControllerExtra,
} from "./networks-list-controller";
import type { NetworkRow } from "./network-config";
import styles from "../resource-list.module.css";

function net(over: Partial<NetworkRow> & { id: string; name: string }): NetworkRow {
  return {
    status: "ACTIVE",
    admin_state_up: true,
    subnetCount: 1,
    shared: false,
    external: false,
    ...over,
  };
}

/** Minimal host component: mounts the controller as a real hook (so its
 *  internal state drives re-renders) and renders the selection bar + dialogs
 *  in the same slots `ResourceListClient` renders them in. */
function Harness({
  rows,
  onPreflightDelete,
  onDelete,
}: {
  rows: NetworkRow[];
  onPreflightDelete?: NetworksControllerExtra["onPreflightDelete"];
  onDelete?: NetworksControllerExtra["onDelete"];
}) {
  const byId: Record<string, NetworkRow> = {};
  for (const r of rows) byId[r.id] = r;
  const ctrl = useNetworksListController(
    { rows, byId, session: { projectId: "proj-a", isAdmin: false } },
    { onPreflightDelete, onDelete },
  );
  const [selected, setSelected] = useState<Set<string | number>>(
    () => new Set(rows.map((r) => r.id)),
  );
  return (
    <>
      {selected.size > 0
        ? ctrl.renderSelectionBar?.(selected, () => setSelected(new Set()))
        : null}
      {ctrl.renderDialogs?.()}
    </>
  );
}

describe("useNetworksListController — selection bar, bulk delete, pre-flight", () => {
  it("renderSelectionBar emits the exact resource-list.module.css selection-bar classes", () => {
    const rows = [
      net({ id: "a", name: "prod-vpc" }),
      net({ id: "b", name: "staging-vpc" }),
    ];
    render(<Harness rows={rows} />);

    const bar = document.querySelector(`.${CSS.escape(styles.selBar)}`);
    expect(bar).not.toBeNull();

    const count = document.querySelector(`.${CSS.escape(styles.selCount)}`);
    expect(count).toHaveTextContent("2 selected");

    expect(screen.getByRole("button", { name: /^Delete/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clear" })).toBeInTheDocument();
  });

  it("the delete confirm counts the deletable networks and gates on DELETE (placeholder mode)", () => {
    const rows = [
      net({ id: "a", name: "prod-vpc" }),
      net({ id: "b", name: "staging-vpc" }),
    ];
    render(<Harness rows={rows} />);

    fireEvent.click(screen.getByRole("button", { name: /^Delete/ }));

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Delete Networks");
    expect(dialog).toHaveTextContent("Delete 2 networks?");
    expect(dialog).toHaveTextContent("prod-vpc, staging-vpc");
    expect(dialog).toHaveTextContent(
      "Each network’s subnets and DHCP port are removed automatically.",
    );

    const confirmBtn = screen.getByRole("button", { name: /^Delete 2 networks$/ });
    expect(confirmBtn).toBeDisabled();

    // More than one target, so the gate is the literal DELETE.
    fireEvent.change(screen.getByLabelText("Type DELETE to confirm"), {
      target: { value: "DELETE" },
    });
    expect(confirmBtn).toBeEnabled();
  });

  it("clearing the selection via the bar's Clear button empties the selection count", () => {
    const rows = [net({ id: "a", name: "prod-vpc" })];
    render(<Harness rows={rows} />);

    expect(screen.getByText("1 selected")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.queryByText("1 selected")).not.toBeInTheDocument();
  });

  it("pre-flight blocker: the in-use network is NAMED in the skipped box; only the deletable one is sent to onDelete", async () => {
    const rows = [
      net({ id: "a", name: "prod-vpc" }),
      net({ id: "b", name: "staging-vpc" }),
    ];
    const onPreflightDelete = vi.fn().mockResolvedValue({
      deletable: [rows[1]],
      blocked: [rows[0]],
    });
    const onDelete = vi.fn().mockResolvedValue([]);
    render(<Harness rows={rows} onPreflightDelete={onPreflightDelete} onDelete={onDelete} />);

    fireEvent.click(screen.getByRole("button", { name: /^Delete/ }));

    await waitFor(() => expect(onPreflightDelete).toHaveBeenCalled());
    const dialog = screen.getByRole("dialog");
    // One titled box names the skipped network and says why.
    await waitFor(() => expect(dialog).toHaveTextContent("1 network will be skipped"));
    expect(dialog).toHaveTextContent("prod-vpc");
    // The reason does not name only instances and routers: any port Neutron
    // will not cascade blocks the delete.
    expect(dialog).toHaveTextContent("ports attached");
    // The user selected two, so both are still named…
    expect(dialog).toHaveTextContent("Delete 2 networks?");
    expect(dialog).toHaveTextContent("prod-vpc, staging-vpc");
    // …while the confirm counts only the one that will run (count dropped at 1),
    // and the gate is the literal DELETE because two targets were selected.
    expect(screen.getByRole("button", { name: /^Delete$/ })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Type DELETE to confirm"), {
      target: { value: "DELETE" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Delete$/ }));

    await waitFor(() => expect(onDelete).toHaveBeenCalledWith([rows[1]]));
  });
});
