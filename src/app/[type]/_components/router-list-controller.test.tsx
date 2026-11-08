/**
 * router-list-controller.test.tsx — the controller's own behaviour. The
 * selection bar is local chrome and keeps its `resource-list.module.css`
 * identity check; the bulk delete confirm is the shared `ConfirmDialog`, so its
 * title, counted label and gate string are GENERATED and the assertions below
 * check what that dialog produces.
 *
 * `useRouterDelete` is stubbed (no network) so this stays a fast, offline unit
 * test — the real live pre-flight/delete flow is covered by
 * e2e/routers.spec.ts.
 */

import { useState } from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

import { useRouterListController } from "./router-list-controller";
import type { RouterRow } from "./router-config";
import styles from "../resource-list.module.css";

/* --------------------------- offline hook stubs --------------------------- */

const pushMock = vi.fn();
const routerStub = { push: pushMock };
vi.mock("next/navigation", () => ({
  useRouter: () => routerStub,
}));

vi.mock("@/hooks/use-router-actions", () => ({
  useRouterDelete: () => ({
    preflightRow: async (row: RouterRow) => ({
      id: row.id,
      name: row.name,
      status: row.status,
      gateway: row.gateway,
      interfaces: row.interfaces,
      floatingIps: row.floatingIps,
    }),
    preflight: async (targets: RouterRow[]) => ({
      deletable: targets.filter((r) => r.status !== "BUILD"),
      blocked: targets.filter((r) => r.status === "BUILD"),
    }),
    runDelete: vi.fn(async () => []),
  }),
}));

function row(over: Partial<RouterRow> & { id: string; name: string }): RouterRow {
  return {
    status: "ACTIVE",
    admin_state_up: true,
    gateway: null,
    interfaces: [],
    routes: [],
    floatingIps: [],
    ...over,
  };
}

/** Minimal host component: mounts the controller as a real hook (so its
 *  internal state drives re-renders) and renders the selection bar + dialogs
 *  in the same slots `ResourceListClient` renders them in. */
function Harness({ rows }: { rows: RouterRow[] }) {
  const byId: Record<string, RouterRow> = {};
  for (const r of rows) byId[r.id] = r;
  const ctrl = useRouterListController({
    rows,
    byId,
    session: { projectId: "proj-a", isAdmin: false },
  });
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

describe("useRouterListController — selection bar, bulk delete", () => {
  it("renderSelectionBar emits the exact resource-list.module.css selection-bar classes", () => {
    const rows = [row({ id: "a", name: "prod-router" }), row({ id: "b", name: "edge-router" })];
    render(<Harness rows={rows} />);

    const bar = document.querySelector(`.${CSS.escape(styles.selBar)}`);
    expect(bar).not.toBeNull();

    const count = document.querySelector(`.${CSS.escape(styles.selCount)}`);
    expect(count).toHaveTextContent("2 selected");

    expect(screen.getByRole("button", { name: /^Delete/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clear" })).toBeInTheDocument();
  });

  it("the bulk delete confirm counts the deletable routers and gates on DELETE", async () => {
    const rows = [row({ id: "a", name: "prod-router" }), row({ id: "b", name: "edge-router" })];
    render(<Harness rows={rows} />);

    fireEvent.click(screen.getByRole("button", { name: /^Delete/ }));

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Delete Routers");
    expect(dialog).toHaveTextContent("Delete 2 routers?");
    expect(dialog).toHaveTextContent("prod-router, edge-router");
    expect(dialog).toHaveTextContent(
      "Each router’s external gateway port is cleared automatically.",
    );

    const confirmBtn = await screen.findByRole("button", { name: /^Delete 2 routers$/ });
    expect(confirmBtn).toBeDisabled();

    // More than one target, so the gate is the literal DELETE.
    fireEvent.change(screen.getByLabelText("Type DELETE to confirm"), {
      target: { value: "DELETE" },
    });
    expect(confirmBtn).toBeEnabled();
  });

  it("a provisioning router is NAMED in the skipped box and left out of the count", async () => {
    const rows = [
      row({ id: "a", name: "prod-router" }),
      row({ id: "b", name: "edge-router", status: "BUILD" }),
    ];
    render(<Harness rows={rows} />);

    fireEvent.click(screen.getByRole("button", { name: /^Delete/ }));

    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog).toHaveTextContent("1 router will be skipped"));
    expect(dialog).toHaveTextContent("edge-router");
    expect(dialog).toHaveTextContent("still building");
    // The user selected two routers, so both are still named.
    expect(dialog).toHaveTextContent("Delete 2 routers?");
    expect(dialog).toHaveTextContent("prod-router, edge-router");
    // …and the confirm counts only the runnable one (the count drops at 1).
    expect(screen.getByRole("button", { name: /^Delete$/ })).toBeInTheDocument();
    // Two targets, so the gate is the literal DELETE.
    expect(screen.getByLabelText("Type DELETE to confirm")).toBeInTheDocument();
  });

  it("clearing the selection via the bar's Clear button empties the selection count", () => {
    const rows = [row({ id: "a", name: "prod-router" })];
    render(<Harness rows={rows} />);

    expect(screen.getByText("1 selected")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.queryByText("1 selected")).not.toBeInTheDocument();
  });
});
