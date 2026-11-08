/**
 * Sidebar.counts-removed.test.tsx — the sidebar carries NO resource counts.
 *
 * The nav never shows a per-resource count badge, so it needs no count reads on every page.
 *
 * This pins the absence at BOTH ends: nothing renders a count, and no count-shaped prop
 * exists on the shell for one to be threaded through.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { Sidebar } from "./Sidebar";
import { NAV_GROUPS } from "./nav";
import type { StoredSession } from "@/lib/auth";

const session: StoredSession = {
  region: "RegionOne",
  exp: Date.now() / 1000 + 3600,
  user: { id: "u1", name: "tester" } as StoredSession["user"],
  project: { id: "p1", name: "demo" } as StoredSession["project"],
  projects: [{ id: "p1", name: "demo" } as StoredSession["projects"][number]],
  defaultProjectId: "p1",
  roles: ["member"],
};

function renderSidebar() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <Sidebar session={session} active="servers" />
    </QueryClientProvider>,
  );
}

const ALL_ITEMS = NAV_GROUPS.flatMap((g) => g.items);

describe("Sidebar — no resource counts", () => {
  it("renders every nav item, label only", () => {
    renderSidebar();
    for (const item of ALL_ITEMS) {
      // `getAll` — "Databases" is both a group heading and an item label.
      expect(screen.getAllByText(item.label).length, item.type).toBeGreaterThan(0);
    }
  });

  it("renders no bare number anywhere in the nav", () => {
    const { container } = renderSidebar();
    const nav = container.querySelector("nav") ?? container;
    // A count badge would be the only place the nav emits a standalone integer; a label
    // never is one.
    const bareNumbers = Array.from(nav.querySelectorAll("span")).filter((el) =>
      /^\d+$/.test((el.textContent ?? "").trim()),
    );
    expect(bareNumbers.map((el) => el.textContent)).toEqual([]);
  });

  it("has no `counts` prop on the shell for one to be threaded through", () => {
    const here = (rel: string) => readFileSync(resolve(__dirname, rel), "utf8");
    expect(here("./Sidebar.tsx")).not.toMatch(/\bcounts\b/);
    expect(here("./ConsoleShell.tsx")).not.toMatch(/\bcounts\b/);
    expect(here("./console.module.css")).not.toMatch(/navCount/);
  });
});
