import * as React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ActionBar } from "./server-detail-actions";
import { ServerDetailScreen } from "./ServerDetailClient";
import { emptyView } from "./server-detail-view";
import type { ServerDetailView, ServerStatusKey } from "./server-detail-view";
import type { UseServerParamActionsResult } from "@/hooks/use-server-param-actions";
import type { UseServerMetadataActionsResult } from "@/hooks/use-server-metadata-actions";

vi.mock("next/navigation", () => ({
  useParams: () => ({}),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

/**
 * Console is the PRIMARY control on the instance action bar, and only it.
 *
 * It is the one action on the bar that takes you INTO the machine rather than
 * acting ON it, so it is what an operator opening this page most often came
 * for. Its SLOT moves when the instance is Off — Start takes first position —
 * but its EMPHASIS does not: Start must not inherit the primary treatment just
 * by moving up, or the bar's visual weight would shift under a state change
 * the operator did not make.
 */
const noop = () => {};

function renderBar(status: ServerStatusKey, overrides: Partial<ServerDetailView> = {}) {
  return render(
    <ActionBar
      view={{ ...emptyView("srv-1"), status, ...overrides }}
      actionsMode="live"
      session={{ projectId: "proj-1", isAdmin: true }}
      onAction={noop}
      onConfirm={noop}
      onDialog={noop}
      onEditTags={noop}
      onConsole={noop}
    />,
  );
}

/** The rendered `Button` variant, read off the data attribute the primitive sets. */
function variantOf(name: string): string {
  const btn = screen.getByRole("button", { name });
  return btn.getAttribute("data-variant") ?? btn.className;
}

describe("Instance action bar — Console carries the primary treatment", () => {
  it("is primary while the instance is Running, where Soft reboot sits beside it", () => {
    renderBar("running");
    const consoleVariant = variantOf("Console");
    const rebootVariant = variantOf("Soft reboot");
    expect(consoleVariant).not.toBe(rebootVariant);
    // Whatever the primitive encodes, Console's treatment is the one the
    // primary Confirm buttons elsewhere use, and Soft reboot's is not.
    expect(consoleVariant).toMatch(/primary|bg-primary/);
    expect(rebootVariant).not.toMatch(/bg-primary/);
  });

  it("stays primary when the instance is Off and Start takes first position", () => {
    renderBar("off");
    const consoleVariant = variantOf("Console");
    const startVariant = variantOf("Start");
    expect(consoleVariant).toMatch(/primary|bg-primary/);
    // Start leads the cluster but must NOT inherit the emphasis.
    expect(startVariant).not.toMatch(/bg-primary/);
    expect(startVariant).not.toBe(consoleVariant);
  });

  it("keeps the emphasis on Console across every status the bar renders", () => {
    for (const status of [
      "running",
      "off",
      "paused",
      "suspended",
      "shelved",
      "error",
    ] as ServerStatusKey[]) {
      const view = renderBar(status);
      expect(variantOf("Console"), `status: ${status}`).toMatch(/primary|bg-primary/);
      view.unmount();
    }
  });
});

/**
 * The primary Console button mints the SAME graphical (noVNC) session the
 * Console Output section's own button does, so its enabled/disabled state must
 * follow the SAME rule, `vncConsoleGate` (Running OR Rescue) — not the base
 * `console` gate (Running only). The describe block above checks only the
 * button's VARIANT; this one checks its enabled state, including the
 * `action-required`/rescue status.
 */
describe("Instance action bar — Console's enabled state follows vncConsoleGate, not the base console gate", () => {
  it("is enabled while Running", () => {
    renderBar("running");
    expect(screen.getByRole("button", { name: "Console" })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("is enabled in Rescue — the state an operator most needs a console to diagnose a failed boot", () => {
    renderBar("action-required", { actionRequiredKind: "rescue" });
    expect(screen.getByRole("button", { name: "Console" })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("stays disabled for the OTHER action-required case (pending resize confirmation) and while Off", () => {
    for (const [status, overrides] of [
      ["off", {}],
      ["action-required", { actionRequiredKind: "resize" as const }],
    ] satisfies Array<[ServerStatusKey, Partial<ServerDetailView>]>) {
      const view = renderBar(status, overrides);
      expect(
        screen.getByRole("button", { name: "Console" }),
        `status: ${status} / actionRequiredKind: ${overrides.actionRequiredKind}`,
      ).toHaveAttribute("aria-disabled", "true");
      view.unmount();
    }
  });

  it("carries the graphical-console reason when disabled — not the text-console-only wording", () => {
    // `ActButton` renders the disabled reason as an always-present sr-only
    // span (`aria-describedby`), not only on hover — readable directly
    // without simulating a pointer gesture.
    renderBar("off");
    expect(
      screen.getByText(
        "The graphical console is available only when the instance is Running or in rescue mode",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("Console is available only when the instance is Running")).toBeNull();
  });
});

/* ======================= Console opens the console ======================= */
// Renders the REAL `ServerDetailScreen`, not a hand-built stand-in for the
// action-bar → `handleOpenVncConsole` → `openVncConsoleFlow` wiring — a click
// that does nothing would live in that wiring, not in `ActionBar` alone.

function noopParamActions(
  overrides: Partial<UseServerParamActionsResult> = {},
): UseServerParamActionsResult {
  return {
    pending: null,
    error: null,
    clearError: vi.fn(),
    resize: vi.fn(),
    confirmResize: vi.fn(),
    revertResize: vi.fn(),
    rescue: vi.fn(),
    rescuePassword: null,
    clearRescuePassword: vi.fn(),
    unrescue: vi.fn(),
    rebuild: vi.fn(),
    snapshot: vi.fn(),
    attachInterface: vi.fn(),
    attachVolume: vi.fn(),
    attachFloatingIp: vi.fn(),
    manageSecurityGroups: vi.fn(),
    setTags: vi.fn(),
    updateDescription: vi.fn(),
    detachVolume: vi.fn(),
    detachInterface: vi.fn(),
    disassociateFloatingIp: vi.fn(),
    deleteSnapshot: vi.fn(),
    fetchConsole: vi.fn(async () => ""),
    openVncConsole: vi.fn(async () => ""),
    ...overrides,
  };
}

function noopMetadataActions(): UseServerMetadataActionsResult {
  return {
    addMetadata: vi.fn(async () => undefined),
    editMetadata: vi.fn(async () => undefined),
    removeMetadata: vi.fn(),
  };
}

function renderDetail(overrides: Partial<UseServerParamActionsResult> = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const view = { ...emptyView("srv-1"), name: "web-frontend", status: "running" as const };
  return render(
    <QueryClientProvider client={queryClient}>
      <ServerDetailScreen
        view={view}
        pageState="ready"
        actionsMode="live"
        onAction={vi.fn()}
        paramActions={noopParamActions(overrides)}
        metadataActions={noopMetadataActions()}
        onVolumeAction={vi.fn(async () => undefined)}
        onRetryPrimary={vi.fn()}
        session={{ projectId: "proj-1", isAdmin: true }}
        admin
        flavorRow={null}
        flavorTaxonomyAbsent={false}
        keypairRow={null}
        sectionStates={{
          security: { isLoading: false, isError: false, refetch: vi.fn() },
          networks: { isLoading: false, isError: false, refetch: vi.fn() },
          volumes: { isLoading: false, isError: false, refetch: vi.fn() },
          snapshots: { isLoading: false, isError: false, refetch: vi.fn() },
          actionlog: { isLoading: false, isError: false, refetch: vi.fn() },
        }}
      />
    </QueryClientProvider>,
  );
}

describe("Instance detail — primary Console button opens the console", () => {
  // The synchronous-open pattern calls the REAL `window.open` (unmocked,
  // jsdom's own returns null/undefined) from inside the click — stub it to a
  // realistic handle so the redirect-on-mint half of the flow is observable
  // too, not just the mint call.
  let fakeWin: { location: { href: string }; opener: unknown; close: ReturnType<typeof vi.fn> };
  let openSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fakeWin = { location: { href: "" }, opener: {}, close: vi.fn() };
    openSpy = vi.spyOn(window, "open").mockReturnValue(fakeWin as unknown as Window);
  });

  afterEach(() => {
    openSpy.mockRestore();
  });

  it("mints a console session when the primary Console button is pressed, with no confirm step", async () => {
    // A realistic minted URL, not the empty string other fixtures in this
    // codebase default to: an empty URL would pass a call-count assertion while
    // hiding a redirect that never actually happens.
    const openVncConsole = vi
      .fn()
      .mockResolvedValue("https://console.example/vnc_lite.html?token=abc123");
    const user = userEvent.setup();
    const view = renderDetail({ openVncConsole });

    await user.click(view.getByRole("button", { name: "Console" }));

    expect(openVncConsole).toHaveBeenCalledTimes(1);
    // No confirm step of any kind. This codebase's `ConfirmDialog` is built on
    // `@/components/ui/dialog` (Radix `Dialog`, not `AlertDialog` —
    // `ui/dialog.tsx` renders `DialogPrimitive.Root`/`.Content`), so it always
    // carries role="dialog", never "alertdialog" — asserting the absence of
    // the ROLE THIS APP ACTUALLY RENDERS is what would catch a regression;
    // checking for "alertdialog" here would pass vacuously. The removed
    // confirm's own generated copy is checked too.
    expect(view.queryByRole("dialog")).toBeNull();
    expect(view.queryByText(/Open instance/)).toBeNull();
    expect(view.queryByText("The graphical console opens in a new tab.")).toBeNull();
    await vi.waitFor(() =>
      expect(fakeWin.location.href).toBe("https://console.example/vnc_lite.html?token=abc123"),
    );
  });

  it("the Console Output section's own 'Open graphical (noVNC)' button also skips the confirm", async () => {
    const openVncConsole = vi
      .fn()
      .mockResolvedValue("https://console.example/vnc_lite.html?token=xyz789");
    const user = userEvent.setup();
    const view = renderDetail({ openVncConsole });

    await user.click(view.getByRole("button", { name: /^Console Output/ }));
    await user.click(view.getByRole("button", { name: "Open graphical (noVNC)" }));

    expect(openVncConsole).toHaveBeenCalledTimes(1);
    expect(view.queryByRole("dialog")).toBeNull();
    await vi.waitFor(() =>
      expect(fakeWin.location.href).toBe("https://console.example/vnc_lite.html?token=xyz789"),
    );
  });
});
