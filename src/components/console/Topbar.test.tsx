import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));

const availability = vi.hoisted(() => ({ data: undefined as boolean | undefined, isPending: true }));
vi.mock("@/hooks/use-feedback", () => ({
  useFeedbackAvailability: () => availability,
}));

import { Topbar } from "./Topbar";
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

function renderTopbar(onFeedback = vi.fn()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <Topbar session={session} onFeedback={onFeedback} />
    </QueryClientProvider>,
  );
  return onFeedback;
}

beforeEach(() => {
  availability.data = undefined;
  availability.isPending = true;
});

describe("Topbar feedback button", () => {
  it("is absent while availability is pending", () => {
    renderTopbar();
    expect(screen.queryByRole("button", { name: "Feedback" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Announcements" })).toBeNull();
  });

  it("is absent when the installation is not configured", () => {
    availability.data = false;
    availability.isPending = false;
    renderTopbar();
    expect(screen.queryByRole("button", { name: "Feedback" })).toBeNull();
  });

  it("renders with the accessible name and calls onFeedback", async () => {
    availability.data = true;
    availability.isPending = false;
    const onFeedback = renderTopbar();
    const btn = screen.getByRole("button", { name: "Feedback" });
    await userEvent.click(btn);
    expect(onFeedback).toHaveBeenCalledTimes(1);
  });
});
