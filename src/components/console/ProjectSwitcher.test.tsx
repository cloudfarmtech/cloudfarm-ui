import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ProjectSwitcher } from "./ProjectSwitcher";
import type { StoredSession } from "@/lib/auth";

function makeSession(roles: string[]): StoredSession {
  return {
    region: "RegionOne",
    exp: Date.now() / 1000 + 3600,
    user: { id: "u1", name: "tester" } as StoredSession["user"],
    project: { id: "p1", name: "demo" } as StoredSession["project"],
    projects: [{ id: "p1", name: "demo" } as StoredSession["projects"][number]],
    defaultProjectId: "p1",
    roles,
  };
}

// ProjectSwitcher pulls in useSwitchProjectMutation (TanStack Query), so every
// render needs a QueryClientProvider ancestor even though these tests never
// trigger the mutation.
function renderSwitcher(roles: string[]) {
  const queryClient = new QueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <ProjectSwitcher session={makeSession(roles)} collapsed={false} />
    </QueryClientProvider>,
  );
}

describe("ProjectSwitcher — New project gating", () => {
  it("shows 'New project' for an admin", async () => {
    const user = userEvent.setup();
    renderSwitcher(["admin"]);
    await user.click(screen.getByRole("button", { name: /demo/i }));
    expect(screen.getByText("New project")).toBeInTheDocument();
  });

  it("hides 'New project' for a non-admin", async () => {
    const user = userEvent.setup();
    renderSwitcher(["member"]);
    await user.click(screen.getByRole("button", { name: /demo/i }));
    expect(screen.queryByText("New project")).not.toBeInTheDocument();
  });
});
