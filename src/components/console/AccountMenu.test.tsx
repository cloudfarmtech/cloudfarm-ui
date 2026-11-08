import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const push = vi.hoisted(() => vi.fn());
const endSession = vi.hoisted(() => vi.fn<() => Promise<void>>());

vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/lib/session-lifecycle", () => ({ endSession, resetClientCache: vi.fn() }));

import { AccountMenu } from "./AccountMenu";
import type { StoredSession } from "@/lib/auth";

const session = {
  user: { id: "u1", name: "Demo User", domain: { id: "d", name: "Default" } },
  project: { id: "p1", name: "engineering" },
  roles: ["member"],
  region: "staging",
} as unknown as StoredSession;

beforeEach(() => {
  push.mockReset();
  endSession.mockReset();
  endSession.mockResolvedValue(undefined);
});

async function openMenuAndSignOut() {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { expanded: false }));
  await user.click(screen.getByRole("menuitem", { name: /sign out/i }));
}

describe("AccountMenu sign out", () => {
  it("ends the session on the server, not just locally", async () => {
    render(<AccountMenu session={session} />);
    await openMenuAndSignOut();
    expect(endSession).toHaveBeenCalledTimes(1);
  });

  it("returns to the login page", async () => {
    render(<AccountMenu session={session} />);
    await openMenuAndSignOut();
    expect(push).toHaveBeenCalledWith("/login");
  });

  it("still returns to login when the server call fails", async () => {
    endSession.mockRejectedValue(new Error("network down"));
    render(<AccountMenu session={session} />);
    await openMenuAndSignOut();
    expect(push).toHaveBeenCalledWith("/login");
  });

  it("navigates only after the session has been ended", async () => {
    const order: string[] = [];
    endSession.mockImplementation(async () => {
      // Defer past a microtask so a parallel `void endSession(); router.push(...)`
      // implementation would record push before endSession, and this test would
      // catch it. Without the deferral, a same-tick mock body can't distinguish
      // "awaited" from "fired in parallel".
      await Promise.resolve();
      order.push("endSession");
    });
    push.mockImplementation(() => {
      order.push("push");
    });
    render(<AccountMenu session={session} />);
    await openMenuAndSignOut();
    expect(order).toEqual(["endSession", "push"]);
  });
});
