/**
 * Sidebar.fold-default.test.tsx — which nav groups are open on arrival.
 *
 * A first visit opens Compute only; every later visit replays whatever the user
 * last folded or unfolded, which lives in localStorage under one key.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { Sidebar } from "./Sidebar";
import { NAV_GROUPS } from "./nav";
import type { StoredSession } from "@/lib/auth";

const FOLD_KEY = "cloudfarm.nav.folded";

const session: StoredSession = {
  region: "RegionOne",
  exp: Date.now() / 1000 + 3600,
  user: { id: "u1", name: "tester" } as StoredSession["user"],
  project: { id: "p1", name: "demo" } as StoredSession["project"],
  projects: [{ id: "p1", name: "demo" } as StoredSession["projects"][number]],
  defaultProjectId: "p1",
  roles: ["member"],
};

function renderSidebar(active?: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <Sidebar session={session} active={active} />
    </QueryClientProvider>,
  );
}

/** The group header button, which carries the group's expanded state. */
const header = (group: string) => screen.getByRole("button", { name: group });
const isOpen = (group: string) => header(group).getAttribute("aria-expanded") === "true";

const OTHER_GROUPS = NAV_GROUPS.map((g) => g.group).filter((g) => g !== "Compute");

describe("Sidebar — default fold state", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("opens Compute and folds every other group on a first visit", () => {
    renderSidebar("servers");
    expect(isOpen("Compute")).toBe(true);
    for (const group of OTHER_GROUPS) {
      expect(isOpen(group), group).toBe(false);
    }
  });

  it("also opens the group owning the active page, so the active item is reachable", () => {
    renderSidebar("volumes");
    expect(isOpen("Compute")).toBe(true);
    expect(isOpen("Storage")).toBe(true);
    expect(isOpen("Networking")).toBe(false);
  });

  it("replays the stored fold state instead of the default", () => {
    window.localStorage.setItem(FOLD_KEY, JSON.stringify(["Compute", "Storage"]));
    renderSidebar("servers");
    expect(isOpen("Compute")).toBe(false);
    expect(isOpen("Storage")).toBe(false);
    expect(isOpen("Networking")).toBe(true);
  });

  it("persists the whole folded set when the user expands a group", async () => {
    const user = userEvent.setup();
    renderSidebar("servers");

    await user.click(header("Networking"));

    expect(isOpen("Networking")).toBe(true);
    const stored = JSON.parse(window.localStorage.getItem(FOLD_KEY) ?? "null") as string[];
    expect([...stored].sort()).toEqual(
      OTHER_GROUPS.filter((g) => g !== "Networking").sort(),
    );
  });

  it("follows the active page across a client-side nav, until the user folds something", () => {
    const { rerender } = renderSidebar("servers");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const at = (active: string) =>
      rerender(
        <QueryClientProvider client={qc}>
          <Sidebar session={session} active={active} />
        </QueryClientProvider>,
      );

    // The shell survives navigation, so the sidebar is the same instance.
    at("volumes");
    expect(isOpen("Storage")).toBe(true);
    at("routers");
    expect(isOpen("Networking")).toBe(true);
    expect(isOpen("Storage")).toBe(false);
  });

  it("stops following the active page once the user has folded something", async () => {
    const user = userEvent.setup();
    const { rerender } = renderSidebar("servers");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    await user.click(header("Compute")); // any explicit choice claims the fold

    rerender(
      <QueryClientProvider client={qc}>
        <Sidebar session={session} active="volumes" />
      </QueryClientProvider>,
    );
    expect(isOpen("Storage")).toBe(false);
  });

  it("survives malformed stored state by keeping the default", () => {
    window.localStorage.setItem(FOLD_KEY, "{not json");
    renderSidebar("servers");
    expect(isOpen("Compute")).toBe(true);
    expect(isOpen("Storage")).toBe(false);
  });
});
