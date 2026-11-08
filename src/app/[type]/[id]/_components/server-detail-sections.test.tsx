import * as React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import { ConsoleSection, NetworksSection, SnapshotsSection, VolumesSection } from "./server-detail-sections";
import { ServerDetailScreen } from "./ServerDetailClient";
import { emptyView } from "./server-detail-view";
import type { ServerDetailView } from "./server-detail-view";
import type { UseServerParamActionsResult } from "@/hooks/use-server-param-actions";
import type { UseServerMetadataActionsResult } from "@/hooks/use-server-metadata-actions";

vi.mock("next/navigation", () => ({
  useParams: () => ({}),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

function emptyRunningView(): Partial<ServerDetailView> {
  return { status: "running", locked: false, networks: [], volumes: [], snapshots: [] };
}

/**
 * Pop-up-blocked fallback. When the synchronous `window.open`
 * returns null but the console URL still minted, the console panel surfaces a
 * clickable-link affordance (a real `<a target="_blank" rel="noopener">`) that
 * points at the minted URL — the user opens it with a fresh gesture, which
 * pop-up blockers never intercept.
 */

function baseProps() {
  return {
    output: "boot log",
    isLoading: false,
    isError: false,
    onRefresh: vi.fn(),
    vncEnabled: true,
    onOpenVnc: vi.fn(),
  };
}

// The four console states (fetching/error/empty/populated) plus the
// Refresh-while-fetching treatment and the populated state's no-truncate /
// scroll-to-bottom rules.
describe("ConsoleSection — fetching state", () => {
  it("clears any previous output and shows shimmer bars instead of a spinner over stale content", () => {
    const { container } = render(
      <ConsoleSection {...baseProps()} output="old boot log from last fetch" isLoading />,
    );

    // The worst failure mode this panel can produce is a stale fetch misread
    // as current — so the previous output must not be on screen at all.
    expect(screen.queryByText("old boot log from last fetch")).toBeNull();
    expect(container.querySelector("pre")).toBeNull();
  });

  it("keeps the Refresh label unchanged and disables the button while a spinner takes the icon slot", () => {
    render(<ConsoleSection {...baseProps()} isLoading />);

    const refreshBtn = screen.getByRole("button", { name: "Refresh" });
    expect(refreshBtn).toBeDisabled();
    expect(screen.queryByText("Refreshing…")).toBeNull();
  });
});

describe("ConsoleSection — error state", () => {
  it("shows the fact-then-recourse two-line message, no service name or status code", () => {
    render(<ConsoleSection {...baseProps()} output={null} isError isLoading={false} />);

    expect(screen.getByText("Couldn’t fetch console output")).toBeInTheDocument();
    expect(
      screen.getByText("The compute service didn’t return the log. Refresh to try again."),
    ).toBeInTheDocument();
  });

  it("keeps Refresh reachable (not disabled) so the error state can be retried", () => {
    render(<ConsoleSection {...baseProps()} output={null} isError isLoading={false} />);

    expect(screen.getByRole("button", { name: "Refresh" })).not.toBeDisabled();
  });
});

describe("ConsoleSection — empty state", () => {
  it("shows one muted line, ambiguous between never-booted and rotated-out", () => {
    render(<ConsoleSection {...baseProps()} output="" isLoading={false} isError={false} />);

    expect(screen.getByText("No console output to show.")).toBeInTheDocument();
  });
});

describe("ConsoleSection — populated state", () => {
  it("renders the full output with no client-side truncation", () => {
    const lines = Array.from({ length: 40 }, (_, i) => `LINE-${i}`);
    const output = ["FIRST-MARKER", ...lines, "LAST-MARKER"].join("\n");
    const { container } = render(
      <ConsoleSection {...baseProps()} output={output} isLoading={false} isError={false} />,
    );

    const pre = container.querySelector("pre");
    expect(pre).not.toBeNull();
    expect(pre?.textContent).toContain("FIRST-MARKER");
    expect(pre?.textContent).toContain("LAST-MARKER");
    expect(pre?.textContent).toContain("LINE-39");
  });

  it("opens scrolled to the last line, and re-anchors to the bottom on every fresh fetch", () => {
    const { container, rerender } = render(
      <ConsoleSection {...baseProps()} output="first fetch output" isLoading={false} isError={false} />,
    );
    const pre = container.querySelector("pre") as HTMLPreElement;
    Object.defineProperty(pre, "scrollHeight", { value: 777, configurable: true });

    rerender(
      <ConsoleSection {...baseProps()} output="second fetch output, longer" isLoading={false} isError={false} />,
    );

    expect(pre.scrollTop).toBe(777);
  });
});

describe("ConsoleSection — noVNC blocked fallback", () => {
  it("renders a clickable link pointing at the minted URL when the pop-up was blocked", () => {
    const url = "https://console.example/vnc_auto.html?token=abc123";
    render(<ConsoleSection {...baseProps()} vncFallbackUrl={url} />);

    const link = screen.getByRole("link", { name: "Open console" });
    expect(link).toHaveAttribute("href", url);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
  });

  it("shows no fallback link when there is no blocked-but-minted URL", () => {
    render(<ConsoleSection {...baseProps()} vncFallbackUrl={null} />);
    expect(screen.queryByRole("link", { name: "Open console" })).toBeNull();
  });
});

// The Backing column costs no new read: the row already resolves `backing` to
// derive its compound size and status. Wording comes from the shared
// `backingLabel`, the same helper the Instance-Snapshots list renders.
describe("SnapshotsSection — Backing column", () => {
  function snapView(backing: unknown[]): ServerDetailView {
    return {
      snapshots: [
        { name: "snap-a", backing, created: "15 Jan 2025", size: "10 GiB", status: "available" },
      ],
    } as unknown as ServerDetailView;
  }

  it("reads 'Image' for a non-BFV snapshot and 'Volume snapshot' for a BFV one", () => {
    const { unmount } = render(
      <SnapshotsSection view={snapView([])} onConfirm={vi.fn()} onDialog={vi.fn()} actionsMode="live" />,
    );
    expect(screen.getByText("Image")).toBeInTheDocument();
    unmount();

    render(
      <SnapshotsSection
        view={snapView([{ id: "s1", size: 10 }])}
        onConfirm={vi.fn()}
        onDialog={vi.fn()}
        actionsMode="live"
      />,
    );
    expect(screen.getByText("Volume snapshot")).toBeInTheDocument();
  });

  it("warns when a referenced backing snapshot no longer exists", () => {
    render(
      <SnapshotsSection
        view={snapView([{ id: "s1", missing: true }])}
        onConfirm={vi.fn()}
        onDialog={vi.fn()}
        actionsMode="live"
      />,
    );
    expect(
      screen.getByTitle("The referenced volume snapshot no longer exists"),
    ).toBeInTheDocument();
  });

  it("orders the columns Snapshot · Backing · Size · Created · Status", () => {
    render(
      <SnapshotsSection view={snapView([])} onConfirm={vi.fn()} onDialog={vi.fn()} actionsMode="live" />,
    );
    const headers = screen.getAllByText(/^(Snapshot|Backing|Size|Created|Status)$/);
    expect(headers.map((h) => h.textContent)).toEqual([
      "Snapshot",
      "Backing",
      "Size",
      "Created",
      "Status",
    ]);
  });
});

/*
 * The name opens the snapshot's own View dialog — an instance snapshot has no
 * route of its own, so that dialog IS its detail surface. The name is a
 * button, never inert text beside a row of live cells.
 */
describe("SnapshotsSection — the name opens the View dialog", () => {
  function viewWithDetail(): ServerDetailView {
    return {
      snapshots: [
        {
          name: "snap-a",
          backing: [],
          created: "15 Jan 2025",
          size: "10 GiB",
          status: "available",
          imageId: "img-1",
          detail: {
            id: "img-1",
            name: "snap-a",
            backing: [],
            compoundStatus: "available",
            imageStatus: "active",
            imageSize: 10 * 1024 * 1024 * 1024,
            protected: false,
            created_at: "2025-01-15T09:30:00Z",
            updated_at: "2025-01-15T09:30:00Z",
            tags: [],
            sourceInstanceId: "srv-1",
            sourceInstanceName: "web-prod-01",
          },
        },
      ],
    } as unknown as ServerDetailView;
  }

  it("opens the shared dialog on the snapshot it names", async () => {
    const user = userEvent.setup();
    render(
      <SnapshotsSection view={viewWithDetail()} onConfirm={vi.fn()} onDialog={vi.fn()} actionsMode="live" />,
    );

    await user.click(screen.getByRole("button", { name: "snap-a" }));

    const dialog = await screen.findByRole("dialog");
    // The dialog names the snapshot and carries the compound row's own facts —
    // proof it received the full row, not just the display name.
    expect(dialog).toHaveTextContent("snap-a");
    expect(dialog).toHaveTextContent("web-prod-01");
  });

  // Fail closed: no compound row, no dialog to open — the name stays text
  // rather than offering a control that would do nothing.
  it("leaves the name as plain text when the compound row is missing", () => {
    const view = {
      snapshots: [
        { name: "snap-a", backing: [], created: "15 Jan 2025", size: "10 GiB", status: "available" },
      ],
    } as unknown as ServerDetailView;
    render(<SnapshotsSection view={view} onConfirm={vi.fn()} onDialog={vi.fn()} actionsMode="live" />);

    expect(screen.queryByRole("button", { name: "snap-a" })).toBeNull();
    expect(screen.getByText("snap-a")).toBeInTheDocument();
  });
});

// The apostrophe is always curly (’) in user-facing copy
// (docs/UI-CONVENTIONS.md, "Copy, casing and terminology"), including the
// protected-snapshot disabled row action.
describe("SnapshotsSection — protected-row disabled title", () => {
  it("uses the curly apostrophe (’), never the straight ASCII one", async () => {
    const view = {
      snapshots: [
        { name: "snap-a", protected: true, backing: [], created: "15 Jan 2025", size: "10 GiB", status: "available" },
      ],
    } as unknown as ServerDetailView;
    render(<SnapshotsSection view={view} onConfirm={vi.fn()} onDialog={vi.fn()} actionsMode="live" />);

    // The reason rides an accessible tooltip, not a native title — the
    // ReasonTooltip wrapper span is the tab stop that surfaces it.
    const btn = screen.getByRole("button", {
      name: "This snapshot is protected and can’t be deleted",
    });
    expect(btn).not.toHaveAttribute("title");
    const trigger = btn.closest("[tabindex]") as HTMLElement;
    expect(trigger).not.toBeNull();
    fireEvent.focus(trigger);
    expect(
      await screen.findByText("This snapshot is protected and can’t be deleted"),
    ).toBeInTheDocument();
    expect(screen.queryByText("This snapshot is protected and can't be deleted")).toBeNull();
  });
});

// Networks / Volumes / Snapshots each have a create path (Attach interface /
// Attach volume / Create snapshot, also reachable from the header action bar's
// More menu); a writable sub-section keeps its Add in its empty state too.
// Labelled to match the same-page More-menu action for the identical dialog
// (server-detail-actions.tsx): one noun per sub-resource.
describe("NetworksSection — empty-state Add affordance", () => {
  it("shows an 'Attach interface' button when there are no interfaces yet", () => {
    const view = emptyRunningView() as ServerDetailView;
    render(<NetworksSection view={view} onConfirm={vi.fn()} onDialog={vi.fn()} actionsMode="live" />);

    expect(screen.getByText("No network interfaces attached.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Attach interface" })).toBeInTheDocument();
  });

  it("opens the attach-interface dialog when clicked", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    const onDialog = vi.fn();
    const view = emptyRunningView() as ServerDetailView;
    render(<NetworksSection view={view} onConfirm={vi.fn()} onDialog={onDialog} actionsMode="live" />);

    await user.click(screen.getByRole("button", { name: "Attach interface" }));
    expect(onDialog).toHaveBeenCalledTimes(1);
    expect(onDialog.mock.calls[0][0]).toMatchObject({ kind: "attach-interface" });
  });
});

describe("VolumesSection — empty-state Add affordance", () => {
  it("shows an 'Attach volume' button when there are no volumes yet", () => {
    const view = emptyRunningView() as ServerDetailView;
    render(<VolumesSection view={view} onConfirm={vi.fn()} onDialog={vi.fn()} onResize={vi.fn()} actionsMode="live" />);

    expect(screen.getByText("No volumes attached.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Attach volume" })).toBeInTheDocument();
  });
});

describe("SnapshotsSection — empty-state Add affordance", () => {
  it("shows a 'Create snapshot' button when there are no snapshots yet", () => {
    const view = emptyRunningView() as ServerDetailView;
    render(<SnapshotsSection view={view} onConfirm={vi.fn()} onDialog={vi.fn()} actionsMode="live" />);

    expect(screen.getByRole("button", { name: "Create snapshot" })).toBeInTheDocument();
  });
});

/* ============================== fetch-on-expand ============================ */
// Renders the REAL `ServerDetailScreen` — not a hand-built stand-in for the
// open/fetch wiring living in `ServerDetailClient` — because the fetch trigger
// (expanding the section must issue a request) lives in that wiring, not in
// `ConsoleSection` itself. A harness that only mirrors
// `ConsoleSection`'s rendering would prove nothing about whether a fetch was
// ever triggered.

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

const detailQueryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

function detailTree(overrides: Partial<UseServerParamActionsResult> = {}) {
  const view = { ...emptyView("srv-1"), name: "web-01", status: "running" as const };
  return (
    <QueryClientProvider client={detailQueryClient}>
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
    </QueryClientProvider>
  );
}

function renderDetail(overrides: Partial<UseServerParamActionsResult> = {}) {
  return render(detailTree(overrides));
}

describe("Console Output — fetches on first expand", () => {
  it("fetches the log the first time the section is expanded", async () => {
    const fetchConsole = vi.fn().mockResolvedValue("[    0.000000] Linux version …");
    const user = userEvent.setup();
    const view = renderDetail({ fetchConsole });

    await user.click(view.getByRole("button", { name: /^Console Output/ }));

    expect(fetchConsole).toHaveBeenCalledTimes(1);
    expect(view.queryByText("No console output to show.")).toBeNull();
    expect(await view.findByText(/Linux version/)).toBeInTheDocument();
  });

  it("still shows the empty state when the log really is empty — AND still fetched to find that out", async () => {
    // A fixture that supplies the value it asserts proves nothing. Asserting
    // only the empty text would pass even if the section never asked Nova for
    // anything — the call-count assertion is what pins the fetch.
    const fetchConsole = vi.fn().mockResolvedValue("");
    const user = userEvent.setup();
    const view = renderDetail({ fetchConsole });
    await user.click(view.getByRole("button", { name: /^Console Output/ }));
    expect(await view.findByText("No console output to show.")).toBeInTheDocument();
    expect(fetchConsole).toHaveBeenCalledTimes(1);
  });

  it("fetches once per open, not on every render — and Refresh still works", async () => {
    const fetchConsole = vi.fn().mockResolvedValue("boot log");
    const user = userEvent.setup();
    const view = renderDetail({ fetchConsole });
    const trigger = view.getByRole("button", { name: /^Console Output/ });

    await user.click(trigger); // open — fetch #1
    await view.findByText(/boot log/);
    expect(fetchConsole).toHaveBeenCalledTimes(1);

    await user.click(trigger); // close
    await user.click(trigger); // reopen — Refresh is the re-read path, not another auto-fetch
    await view.findByText(/boot log/);
    expect(fetchConsole).toHaveBeenCalledTimes(1);

    await user.click(view.getByRole("button", { name: "Refresh" }));
    await vi.waitFor(() => expect(fetchConsole).toHaveBeenCalledTimes(2));
  });

  it("does not refetch when paramActions gets a new identity on an unrelated re-render", async () => {
    // `useServerParamActions` (the real hook) returns a fresh object literal
    // every render (`use-server-param-actions.ts`'s own `return {...}`, not
    // memoized) — so in the real app `refreshConsole`'s
    // `useCallback([paramActions])` gets a NEW identity on every unrelated
    // re-render too. This is what makes a dependency-array-only guard
    // (`useEffect(() => { if (open) refreshConsole(); }, [open, refreshConsole])`
    // with no ref) a request storm: every re-render would look like a fresh
    // "open" and refire. The ref latch is what actually stops it, independent
    // of `paramActions`'/`refreshConsole`'s identity — proven here by handing
    // the tree a BRAND NEW `paramActions` object (a new `fetchConsole` mock
    // included) after the section is already open, and confirming the new
    // mock is never called.
    const fetchConsoleFirst = vi.fn().mockResolvedValue("boot log");
    const fetchConsoleAfterChurn = vi.fn().mockResolvedValue("boot log");
    const user = userEvent.setup();
    const view = render(detailTree({ fetchConsole: fetchConsoleFirst }));

    await user.click(view.getByRole("button", { name: /^Console Output/ }));
    await view.findByText(/boot log/);
    expect(fetchConsoleFirst).toHaveBeenCalledTimes(1);

    // Simulate the churn: re-render with an entirely new paramActions object,
    // as a real render of the top-level page component would produce.
    view.rerender(detailTree({ fetchConsole: fetchConsoleAfterChurn }));

    expect(fetchConsoleFirst).toHaveBeenCalledTimes(1);
    expect(fetchConsoleAfterChurn).not.toHaveBeenCalled();
  });
});
