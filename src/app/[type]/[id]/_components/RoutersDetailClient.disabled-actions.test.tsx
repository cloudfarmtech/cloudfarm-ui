/**
 * RoutersDetailClient.disabled-actions.test.tsx — every held-back action on the
 * router detail page says WHY.
 *
 * Edit router, Set/Edit gateway and Add interface never render disabled without
 * an explanation, as the Delete menu item beside them carries its lock reason.
 * Two placements are exercised here, because the product rules them separately:
 * a header button gets the full sentence through `ReasonTooltip` (a disabled
 * button fires no pointer or focus events of its own, so the tab stop is the
 * wrapper span), and a menu item gets the lowercase fragment as visible trailing
 * text, which is part of its accessible name and needs no hover.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";

import type { PageState, RouterDetailView, RouterStatus } from "./routers-detail-view";
import type { SectionStateMap } from "@/hooks/use-router-detail";

const pushMock = vi.fn();
const replaceMock = vi.fn();
const routerStub = { push: pushMock, replace: replaceMock };
vi.mock("next/navigation", () => ({
  useRouter: () => routerStub,
  useParams: () => ({ id: "r-1" }),
}));

const sessionStub = {
  token: "t",
  user: { id: "u", name: "tester" },
  project: { id: "p", name: "proj" },
  roles: ["member"],
};
vi.mock("@/lib/auth", () => ({
  getSession: () => sessionStub,
  isAdminRoles: () => false,
}));

vi.mock("@/hooks/use-authenticated-session", () => ({
  useAuthenticatedSession: () => ({ session: sessionStub, resolved: true }),
}));

vi.mock("@/hooks/use-overview", () => ({
  useScope: () => ({ projectId: null, region: null }),
}));

vi.mock("@/components/console/ConsoleShell", () => ({
  ConsoleShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock("@/hooks/use-router-detail-actions", () => ({
  useRouterDetailActions: () => ({
    editRouter: vi.fn(),
    editTags: vi.fn(),
    setGateway: vi.fn(),
    clearGateway: vi.fn(),
    addInterface: vi.fn(),
    removeInterface: vi.fn(),
    addRoute: vi.fn(),
    removeRoute: vi.fn(),
    deleteRouter: vi.fn(() => Promise.resolve()),
  }),
}));

let mockDetail: {
  view: RouterDetailView | null;
  pageState: PageState;
  sectionStates: SectionStateMap;
  isError: boolean;
  refetch: () => void;
};
vi.mock("@/hooks/use-router-detail", () => ({
  useRouterDetail: () => mockDetail,
}));

const BUILDING_SENTENCE = "This router is still building.";
const LOCK_SENTENCE = "Owned by another project. You can use it, but not edit it.";

/** `owner: "mine"` matches the mocked session's project, so the ownership gate
 *  opens; `"other"` locks it. Gateway is left null throughout, so the second
 *  header button's dynamic label is always the "Set gateway" side of
 *  `view.gateway ? "Edit gateway" : "Set gateway"` — asserted by that name. */
function viewWith({
  status,
  owner,
}: {
  status: RouterStatus;
  owner: "mine" | "other";
}): RouterDetailView {
  return {
    id: "r-1",
    uid: "r-1-uuid",
    name: "prod-router",
    status,
    adminStateUp: true,
    created: "07 Jun 2026, 09:14",
    updated: "26 Jun 2026, 11:32",
    revision: 7,
    az: "fra1-a",
    description: "Primary L3 router.",
    tags: [],
    gateway: null,
    interfaces: [],
    routes: [],
    floatingIps: [],
    project: owner === "mine" ? { name: "proj", id: "p" } : { name: "platform-team", id: "p-other" },
    adminAttrs: { distributed: false, ha: false, flavor: "" },
  };
}

import { RoutersDetailClient } from "./RoutersDetailClient";

function renderWith(view: RouterDetailView) {
  mockDetail = { view, pageState: "ready", sectionStates: {}, isError: false, refetch: vi.fn() };
  const queryClient = new QueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RoutersDetailClient />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

/** Focus the ReasonTooltip wrapper around `button` and read back the sentence
 *  its `aria-describedby` resolves to.
 *
 *  The wrapper is located by Radix's own `data-slot`, never by `[tabindex]`:
 *  `Button` renders a `motion.button`, and Motion puts `tabindex="0"` on the
 *  ENABLED one for its tap gesture — so `[tabindex]` matches the button itself
 *  and quietly stops discriminating wrapped from unwrapped.
 *
 *  Reading `aria-describedby` rather than asserting the sentence is merely
 *  present is the point: a presence check would pass against the native
 *  `title=` the tooltip replaces. */
async function describedReason(button: HTMLElement): Promise<string> {
  const trigger = button.closest('[data-slot="tooltip-trigger"]') as HTMLElement;
  expect(trigger).not.toBeNull();
  fireEvent.focus(trigger);
  const id = await vi.waitFor(() => {
    const value = trigger.getAttribute("aria-describedby");
    expect(value).toBeTruthy();
    return value as string;
  });
  return document.getElementById(id)?.textContent ?? "";
}

beforeEach(() => {
  pushMock.mockClear();
  replaceMock.mockClear();
  cleanup();

  // jsdom has no ResizeObserver, and TooltipContent's Arrow measures itself
  // with one (@radix-ui/react-use-size). Same stub shape as reason-tooltip.test.tsx.
  class StubResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  global.ResizeObserver = StubResizeObserver;
});

describe("RoutersDetailClient — the header actions say why they are disabled", () => {
  it("Edit router: BUILD reads as still building, even though it is also owned elsewhere", async () => {
    // Both halves of the gate are true here. Provisioning wins, matching the
    // order `skipRows` checks a router's reasons in — a single-branch fixture
    // would pass with the ternary backwards.
    renderWith(viewWith({ status: "BUILD", owner: "other" }));

    const button = screen.getByRole("button", { name: "Edit router" });
    expect(button).toBeDisabled();
    expect(button).not.toHaveAttribute("title");
    expect(await describedReason(button)).toContain(BUILDING_SENTENCE);
  });

  it("Edit router: an Active router owned elsewhere reads as the ownership lock", async () => {
    renderWith(viewWith({ status: "ACTIVE", owner: "other" }));

    const button = screen.getByRole("button", { name: "Edit router" });
    expect(button).toBeDisabled();
    expect(await describedReason(button)).toContain(LOCK_SENTENCE);
  });

  it("Set gateway: gated on BUILD alone, so it says so even in your own project", async () => {
    renderWith(viewWith({ status: "BUILD", owner: "mine" }));

    const button = screen.getByRole("button", { name: "Set gateway" });
    expect(button).toBeDisabled();
    expect(await describedReason(button)).toContain(BUILDING_SENTENCE);
  });

  it("says nothing extra once the router is Active and yours", () => {
    // The enabled branch must stay a bare button — no wrapper, no tab stop, no
    // describedby. A reason with nothing to explain is noise.
    renderWith(viewWith({ status: "ACTIVE", owner: "mine" }));

    for (const name of ["Edit router", "Set gateway"]) {
      const button = screen.getByRole("button", { name });
      expect(button).toBeEnabled();
      expect(button.closest('[data-slot="tooltip-trigger"]')).toBeNull();
    }
  });
});

describe("RoutersDetailClient — the More menu items say why they are disabled", () => {
  it("Add interface and Add static route carry the building fragment in their accessible name", async () => {
    const user = userEvent.setup();
    renderWith(viewWith({ status: "BUILD", owner: "mine" }));

    await user.click(screen.getByRole("button", { name: /More/ }));
    const menu = await screen.findByRole("menu");

    // Visible trailing text, so it is part of the item's accessible name and
    // needs no hover — the placement Delete uses on this screen.
    const addInterface = within(menu).getByRole("menuitem", { name: /Add interface/ });
    expect(addInterface).toHaveAccessibleName(expect.stringContaining("still building"));

    // With no interfaces this item is ALSO blocked by the pre-flight; the
    // provisioning reason is the one shown, same order as Edit router.
    const addRoute = within(menu).getByRole("menuitem", { name: /Add static route/ });
    expect(addRoute).toHaveAccessibleName(expect.stringContaining("still building"));
    expect(addRoute).not.toHaveAccessibleName(expect.stringContaining("add an interface first"));
  });

  it("Add static route falls back to the interface pre-flight once the router is Active", async () => {
    const user = userEvent.setup();
    renderWith(viewWith({ status: "ACTIVE", owner: "mine" }));

    await user.click(screen.getByRole("button", { name: /More/ }));
    const menu = await screen.findByRole("menu");

    const addRoute = within(menu).getByRole("menuitem", { name: /Add static route/ });
    expect(addRoute).toHaveAccessibleName(expect.stringContaining("add an interface first"));
    // Add interface is not held back at all.
    expect(within(menu).getByRole("menuitem", { name: /Add interface/ })).toHaveAccessibleName(
      "Add interface",
    );
  });
});
