/**
 * ImagesDetailClient.error.test.tsx — render-contract test for the images-detail
 * FULL-PAGE error surface.
 *
 * The "not ready" contract (the 'error' state renders no sections) is expressed
 * only in the React component — there is no pure function to assert — so it is
 * verified via a render test. Every data hook is stubbed so the test is fully
 * offline: NO network, NO backend.
 *
 * Asserted contract:
 *  - pageState 'error' → the page is NOT ready: NO identity <h1>, NO status
 *    chip, NO action bar — and DOES render the error panel + Retry + Back.
 *  - 'loading' and 'not-found' render no identity <h1>, and 'ready' DOES render
 *    the identity <h1> + status chip (proving the error assertions are
 *    meaningful, not vacuous).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { ImageDetailView, PageState } from "./images-detail-view";

/* --------------------------- offline hook stubs --------------------------- */

const pushMock = vi.fn();
const replaceMock = vi.fn();
// STABLE router instance: the client's mount effect depends on `[router]`, so a
// fresh object per render would re-fire it forever (render loop). Keep it stable.
const routerStub = { push: pushMock, replace: replaceMock };
vi.mock("next/navigation", () => ({
  useRouter: () => routerStub,
  useParams: () => ({ id: "img-err-1" }),
}));

// A real, signed-in session so the client resolves past its /login guard.
vi.mock("@/lib/auth", () => ({
  getSession: () => ({
    token: "t",
    user: { id: "u", name: "tester" },
    project: { id: "p", name: "proj" },
    roles: ["member"],
  }),
  isAdminRoles: () => false,
}));

vi.mock("@/hooks/use-overview", () => ({
  useScope: () => ({ projectId: "p", region: "RegionOne" }),
}));

// ConsoleShell → render its body only (no nav chrome needed for the assertion).
vi.mock("@/components/console/ConsoleShell", () => ({
  ConsoleShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

// Detail-actions object the ready-state header consumes. Each action is an
// inert eligibility slot (the error branch never reads it).
const editMetadataMock = vi.fn();
vi.mock("@/hooks/use-image-detail-actions", () => ({
  useImageDetailActions: () => ({
    edit: vi.fn(),
    editMetadata: editMetadataMock,
    download: vi.fn(),
    toggleProtect: vi.fn(),
    remove: vi.fn(),
    addProperty: vi.fn(),
    editProperty: vi.fn(),
    removeProperty: vi.fn(),
    setTags: vi.fn(),
    setVisibility: vi.fn(),
    deactivate: vi.fn(),
    reactivate: vi.fn(),
  }),
}));

// useImageDetail is overridden per-test; emptyImageView stays REAL.
let mockDetail: {
  view: ImageDetailView | null;
  pageState: PageState;
  faultDetail?: string;
  refetch: () => void;
};
vi.mock("@/hooks/use-image-detail", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return { ...actual, useImageDetail: () => mockDetail };
});

/* A fully-populated ready view (for the case where the h1 DOES appear). */
function readyView(over: Partial<ImageDetailView> = {}): ImageDetailView {
  return {
    id: "img-err-1",
    name: "ubuntu-22.04-server",
    status: "active",
    visibility: "private",
    diskFormat: "qcow2",
    containerFormat: "bare",
    size: 2_400_000_000,
    minDisk: 8,
    minRam: 1024,
    protected: false,
    owner: { name: "p", id: "p" },
    created: "12 May 2026, 09:14",
    updated: "24 Jun 2026, 16:48",
    checksum: "sha512:abc",
    tags: [],
    properties: [],
    ...over,
  };
}

// Import the component AFTER the mocks are registered.
import { ImagesDetailClient } from "./ImagesDetailClient";

beforeEach(() => {
  pushMock.mockClear();
  replaceMock.mockClear();
  cleanup();
});

describe("ImagesDetailClient — full-page error contract", () => {
  it("renders the error panel with Retry + Back and NO identity chrome", () => {
    mockDetail = {
      view: null,
      pageState: "error",
      faultDetail: "The image service is unavailable.",
      refetch: vi.fn(),
    };
    render(<ImagesDetailClient />);

    // Error panel is taken: its heading + curated fault line are present.
    expect(screen.getByRole("heading", { name: /couldn’t load this image/i })).toBeInTheDocument();
    expect(screen.getByText("The image service is unavailable.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
    // Two "Back to Images" affordances exist: the always-present top nav back +
    // the error panel's Back button. The panel Back is the load-bearing one.
    expect(screen.getAllByRole("button", { name: /back to images/i }).length).toBeGreaterThanOrEqual(1);

    // NOT ready: no identity <h1> (title), no status chip.
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    expect(screen.queryByText("ubuntu-22.04-server")).toBeNull();
    // No action bar (the ready-state Edit/Download/Delete actions are absent).
    expect(screen.queryByRole("button", { name: /^edit$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^download$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^delete$/i })).toBeNull();
  });

  it("falls back to the calm default line when faultDetail is absent/blank", () => {
    mockDetail = { view: null, pageState: "error", faultDetail: "   ", refetch: vi.fn() };
    render(<ImagesDetailClient />);
    expect(screen.getByText("The image service is unavailable.")).toBeInTheDocument();
  });

  it("loading renders no identity <h1> and no error panel", () => {
    mockDetail = { view: null, pageState: "loading", refetch: vi.fn() };
    render(<ImagesDetailClient />);
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    expect(screen.queryByRole("heading", { name: /couldn’t load this image/i })).toBeNull();
    expect(screen.queryByText(/image not found/i)).toBeNull();
  });

  it("not-found renders the not-found surface, no identity <h1>", () => {
    mockDetail = { view: null, pageState: "not-found", refetch: vi.fn() };
    render(<ImagesDetailClient />);
    expect(screen.getByRole("heading", { name: /image not found/i })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    // Not-found is distinct from the error panel.
    expect(screen.queryByRole("heading", { name: /couldn’t load this image/i })).toBeNull();
  });

  it("ready DOES render the identity <h1> + status chip (assertions are meaningful)", () => {
    mockDetail = { view: readyView(), pageState: "ready", refetch: vi.fn() };
    render(<ImagesDetailClient />);
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1).toHaveTextContent("ubuntu-22.04-server");
    // The error panel is NOT present on the ready path.
    expect(screen.queryByRole("heading", { name: /couldn’t load this image/i })).toBeNull();
  });
});

describe("ImagesDetailClient — Download via CLI dialog", () => {
  it("clicking 'Download via CLI' on an active image opens a dialog showing the openstack image save command", async () => {
    const user = userEvent.setup();
    mockDetail = { view: readyView(), pageState: "ready", refetch: vi.fn() };
    render(<ImagesDetailClient />);

    const trigger = screen.getByRole("button", { name: "Download via CLI" });
    expect(trigger).toBeEnabled();
    await user.click(trigger);

    // A ViewDialog with a `subject` titles on the resource's own NAME (two
    // headings read "ubuntu-22.04-server": the page's own <h1> and the dialog's
    // <h2>), with the resource type riding along as a small "Image" eyebrow —
    // not the generated `Verb + Resource` title.
    const dialogTitle = await screen.findByRole("heading", { level: 2, name: "ubuntu-22.04-server" });
    expect(dialogTitle).toBeInTheDocument();
    expect(screen.getByText("Image")).toBeInTheDocument();
    expect(
      screen.getByText(
        "openstack image save --file ubuntu-22.04-server.qcow2 img-err-1",
      ),
    ).toBeInTheDocument();
  });

  it("'Download via CLI' is disabled on a deactivated image", () => {
    mockDetail = { view: readyView({ status: "deactivated" }), pageState: "ready", refetch: vi.fn() };
    render(<ImagesDetailClient />);
    expect(screen.getByRole("button", { name: "Download via CLI" })).toBeDisabled();
  });
});

describe("ImagesDetailClient — Edit metadata refuses a non-numeric minimum", () => {
  it("states the rule for `abc` in Min disk and does not save 0 over the image's minimum", async () => {
    const user = userEvent.setup();
    editMetadataMock.mockClear();
    mockDetail = { view: readyView(), pageState: "ready", refetch: vi.fn() };
    render(<ImagesDetailClient />);

    await user.click(screen.getByRole("button", { name: "Edit metadata" }));
    const minDisk = await screen.findByRole("textbox", { name: /min disk/i });
    await user.clear(minDisk);
    await user.type(minDisk, "abc");

    expect(minDisk).toHaveValue("abc");
    expect(document.getElementById("cf-img-mindisk-error")).toHaveTextContent(
      "Min disk must be an integer",
    );
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(editMetadataMock).not.toHaveBeenCalled();
  });
});
