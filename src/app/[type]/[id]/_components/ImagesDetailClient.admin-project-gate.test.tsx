/**
 * ImagesDetailClient.admin-project-gate.test.tsx — the owning-project Overview
 * field is WITHHELD ENTIRELY from a non-admin (as on the networks detail
 * screen), not rendered with a degraded value; and the Properties section's
 * row-level gate.
 *
 * Follows the offline render-harness conventions of
 * ImagesDetailClient.error.test.tsx (every data hook stubbed, no network).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { ImageDetailView, ImageProperty, PageState } from "./images-detail-view";

/* --------------------------- offline hook stubs --------------------------- */

const pushMock = vi.fn();
const replaceMock = vi.fn();
const routerStub = { push: pushMock, replace: replaceMock };
vi.mock("next/navigation", () => ({
  useRouter: () => routerStub,
  useParams: () => ({ id: "img-gate-1" }),
}));

// `admin` is toggled per test via this mutable mock.
let adminOverride = false;
vi.mock("@/lib/auth", () => ({
  getSession: () => ({
    token: "t",
    user: { id: "u", name: "tester" },
    project: { id: "p", name: "proj" },
    roles: ["member"],
  }),
  isAdminRoles: () => adminOverride,
}));

vi.mock("@/hooks/use-overview", () => ({
  useScope: () => ({ projectId: "p", region: "RegionOne" }),
}));

vi.mock("@/components/console/ConsoleShell", () => ({
  ConsoleShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

// Shape mirrors UseImageDetailActionsResult (use-image-detail-actions.ts):
// addProperty/editProperty resolve so KeyValueSection's in-row editor closes
// on a successful save; removeProperty stays fire-and-forget (void).
vi.mock("@/hooks/use-image-detail-actions", () => ({
  useImageDetailActions: () => ({
    editMetadata: vi.fn(),
    editTags: vi.fn(),
    addProperty: vi.fn().mockResolvedValue(undefined),
    editProperty: vi.fn().mockResolvedValue(undefined),
    removeProperty: vi.fn(),
    protect: vi.fn(),
    deactivate: vi.fn(),
    deleteImage: vi.fn(),
  }),
}));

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

function readyView(over: Partial<ImageDetailView> = {}): ImageDetailView {
  return {
    id: "img-gate-1",
    name: "ubuntu-22.04-server",
    status: "active",
    visibility: "private",
    diskFormat: "qcow2",
    containerFormat: "bare",
    size: 2_400_000_000,
    minDisk: 8,
    minRam: 1024,
    protected: false,
    owner: { name: "owning-team", id: "owning-team" },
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
  adminOverride = false;
  cleanup();
});

/* --------------------- Properties gate — render helper --------------------- */
// Ownership is decided by comparing the image's `owner.id` against the
// session's project id ("p", stubbed above via `@/lib/auth`.getSession) —
// `gate: "open"` owns the image, `gate: "locked"` does not (adminOverride
// stays false in every test here, so ownership is the only path in).
function setImagesDetailMock(opts: { gate: "locked" | "open"; properties?: ImageProperty[] }) {
  const owner = opts.gate === "open" ? { name: "proj", id: "p" } : { name: "owning-team", id: "owning-team" };
  mockDetail = {
    view: readyView({
      owner,
      properties: opts.properties ?? [{ key: "os_distro", value: "ubuntu" }],
    }),
    pageState: "ready",
    refetch: vi.fn(),
  };
}

// Properties starts collapsed (`openSections` defaults to `["overview"]`
// inside ImagesDetailClient), so every gate assertion below expands it first:
// what they pin is the ROW-level gate behaviour, not the accordion's own
// default open state.
// The accordion's expand runs on the shared disclosure motion (skipAnimations
// is on in tests, but the mount is still gated behind the AnimatePresence
// commit rather than landing inside the synchronous click): a `waitFor` on a
// row that is ALWAYS present when the section is open — the "+" trigger,
// live regardless of gate — is what makes the settle synchronous-enough for
// every caller below.
async function renderImagesDetail(opts: { gate: "locked" | "open"; properties?: ImageProperty[] }) {
  setImagesDetailMock(opts);
  const utils = render(<ImagesDetailClient />);
  fireEvent.click(screen.getByRole("button", { name: /Properties/ }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Add property" })).toBeVisible());
  return utils;
}

describe("Images detail — Properties (gated)", () => {
  it("keeps every action VISIBLE but disabled when the operator cannot edit the image", async () => {
    await renderImagesDetail({ gate: "locked" });
    const edit = screen.getByRole("button", { name: "Edit property os_distro" });
    const remove = screen.getByRole("button", { name: "Remove property os_distro" });
    expect(edit).toBeVisible();
    expect(edit).toBeDisabled();
    expect(remove).toBeDisabled();
    // A disabled destructive action is never danger-toned.
    expect(remove.className).not.toMatch(/danger/);
    expect(screen.getByRole("button", { name: "Add property" })).toBeDisabled();
  });

  it("gives the enabled trash danger ink when the operator CAN edit", async () => {
    await renderImagesDetail({ gate: "open" });
    expect(screen.getByRole("button", { name: "Remove property os_distro" }).className).toMatch(/danger/);
  });

  it("offers copy on a UUID-shaped property and on nothing else", async () => {
    await renderImagesDetail({
      gate: "open",
      properties: [
        { key: "kernel_id", value: "8f14e45f-ceea-467a-9c1b-6f1a4dc0f2e3", copy: true },
        { key: "os_distro", value: "ubuntu" },
      ],
    });
    expect(screen.getByRole("button", { name: "Copy kernel_id" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Copy os_distro" })).not.toBeInTheDocument();
  });

  it("the More menu carries no Add-property item — the section's own '+' row is the only Add", async () => {
    // Add is reached by expanding Properties and using its "+" row, which is a
    // `button`, not a `menuitem`; the action bar carries no duplicate.
    const user = userEvent.setup();
    await renderImagesDetail({ gate: "open" });
    await user.click(screen.getByRole("button", { name: /More/ }));
    expect(screen.queryByRole("menuitem", { name: "Add property" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add property" })).toBeVisible();
  });
});

describe("ImagesDetailClient — owning-project field is admin-gated", () => {
  it("withholds the Project row entirely from a non-admin — never a degraded value inside it", () => {
    adminOverride = false;
    mockDetail = { view: readyView(), pageState: "ready", refetch: vi.fn() };
    render(<ImagesDetailClient />);
    expect(screen.queryByText("Project")).toBeNull();
    expect(screen.queryByText("owning-team")).toBeNull();
  });

  it("renders the Project row for an admin", () => {
    adminOverride = true;
    mockDetail = { view: readyView(), pageState: "ready", refetch: vi.fn() };
    render(<ImagesDetailClient />);
    expect(screen.getByText("Project")).toBeInTheDocument();
    expect(screen.getByText("owning-team")).toBeInTheDocument();
  });
});
