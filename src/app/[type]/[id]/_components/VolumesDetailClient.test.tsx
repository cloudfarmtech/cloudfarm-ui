/**
 * VolumesDetailClient.test.tsx — characterization test for the
 * Volumes-detail screen (`VolumesDetailClient.tsx`).
 *
 * Small, offline safety net — NOT a full suite. Follows the ImagesDetailClient
 * / OverviewSection.tags render-test conventions (jsdom, @testing-library/react,
 * every data hook stubbed, no network). Covers:
 *  (a) loading → the Volumes-shape DetailSkeleton (8 spec rows / 3 sections / no
 *      narrow line), no identity <h1>.
 *  (b) error (primary read failed) → each rendered section shows its own
 *      "Couldn't load …" + Retry affordance (SectionState contract), and Retry
 *      calls the wired refetch.
 *  (c) not-found → the DetailNotFound surface ("Volume not found" / "Back to
 *      Volumes"), no identity <h1>.
 *  (d) ready (populated) → the shared overview fields (Created, Updated,
 *      Availability Zone, Description) render in their actual slot order
 *      alongside the volume-specific fields (Attached to, Source, Size,
 *      Volume Type, Encrypted, Bootable), the header status chip shows the
 *      volume status label, and a volume-specific accordion section (Metadata)
 *      renders after the overview's Description field.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, cleanup, within, waitFor, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import type { VolumeDetailView, PageState } from "./volume-detail-view";
import type { SectionStateMap } from "@/lib/async-state";
import subTableStyles from "@/components/patterns/SubResourceTable.module.css";
import kvStyles from "@/components/patterns/KeyValueSection.module.css";

/* --------------------------- offline hook stubs --------------------------- */

const pushMock = vi.fn();
const replaceMock = vi.fn();
// STABLE router instance: the client's mount effect depends on `[router]`, so a
// fresh object per render would re-fire it forever (render loop). Keep it stable.
const routerStub = { push: pushMock, replace: replaceMock };
const searchParamsStub = { get: () => null };
vi.mock("next/navigation", () => ({
  useRouter: () => routerStub,
  useParams: () => ({ id: "vol-1" }),
  useSearchParams: () => searchParamsStub,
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
}));

// ConsoleShell → render its body only (no nav chrome needed for the assertion).
vi.mock("@/components/console/ConsoleShell", () => ({
  ConsoleShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

// Action routing / dialog options are exercised by the e2e journeys, not here —
// the characterization test never opens an action dialog. `onActionMock` is
// captured so the Cancel-transfer confirm can assert its routed payload.
// `mockTransfer` drives the Pending-transfer read (default: none).
const onActionMock = vi.fn();
let mockTransfer: {
  transfer: import("@/lib/openstack/cinder").Transfer | null;
  state: "loading" | "error" | "ready";
  refetch: () => void;
} = { transfer: null, state: "ready", refetch: vi.fn() };
vi.mock("@/hooks/use-volume-actions", () => ({
  useVolumeActionRouter: () => onActionMock,
  useActionDialogOptions: () => ({}),
  useVolumeTransfer: () => mockTransfer,
}));

const addMetadataMock = vi.fn();
const editMetadataMock = vi.fn();
const removeMetadataMock = vi.fn();
vi.mock("@/hooks/use-volume-metadata-actions", () => ({
  useVolumeMetadataActions: () => ({
    addMetadata: addMetadataMock,
    editMetadata: editMetadataMock,
    removeMetadata: removeMetadataMock,
  }),
}));

const removeSnapshotsMock = vi.fn(() => Promise.resolve());
vi.mock("@/hooks/use-snapshot-actions", () => ({
  useSnapshotActions: () => ({ removeSnapshots: removeSnapshotsMock }),
}));

const removeBackupsMock = vi.fn(() => Promise.resolve());
vi.mock("@/hooks/use-backup-actions", () => ({
  useBackupActions: () => ({ removeBackups: removeBackupsMock }),
}));

// useVolumeDetail is overridden per-test; emptyVolumeView (used by the wrapper
// as its loading/error placeholder) stays REAL.
let mockDetail: {
  view: VolumeDetailView | null;
  pageState: PageState;
  sectionStates: SectionStateMap;
  isError: boolean;
  refetch: () => void;
};
vi.mock("@/hooks/use-volume-detail", () => ({
  useVolumeDetail: () => mockDetail,
}));

/* A fully-populated ready view (for the shared/field-parity assertions). */
/** One snapshot of this volume, in the shape the section and its View dialog
 *  share (`SnapshotRow`) — status/progress are what each test varies. */
function snapRow(
  over: Partial<VolumeDetailView["snapshots"][number]> = {},
): VolumeDetailView["snapshots"][number] {
  return {
    id: "snap-1",
    name: "nightly-snap",
    status: "available",
    size: 100,
    volume_id: "vol-1abc",
    created: "01 Jun 2026",
    createdAt: "2026-06-01T02:00:00Z",
    updated: "01 Jun 2026",
    updatedAt: null,
    progress: 100,
    desc: "",
    meta: {},
    sourceName: "data-prod-01",
    ...over,
  };
}

function populatedView(): VolumeDetailView {
  return {
    id: "vol-1",
    uid: "vol-1abc",
    name: "data-prod-01",
    status: "available",
    size: 100,
    voltype: "SSD",
    bootable: false,
    encrypted: false,
    az: "fra1-a",
    source: "Empty (no source)",
    created: "2025-01-15T09:30:00Z",
    updated: "2025-01-20T16:45:00Z",
    description: "Primary application data volume.",
    attachments: [],
    snapshots: [snapRow({ status: "available", progress: 100 })],
    backups: [
      { id: "bak-1", name: "weekly-backup", kind: "Full", status: "available", size: 100, created: "02 Jun 2026, 03:00", failReason: "" },
    ],
    backupBase: { hasBase: true, baseSize: 100 },
    metadata: [{ key: "env", value: "production" }],
  };
}

// Import the component AFTER the mocks are registered.
import { VolumesDetailClient } from "./VolumesDetailClient";

function renderClient() {
  const queryClient = new QueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <VolumesDetailClient />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  pushMock.mockClear();
  replaceMock.mockClear();
  removeSnapshotsMock.mockClear();
  removeBackupsMock.mockClear();
  addMetadataMock.mockClear();
  editMetadataMock.mockClear();
  removeMetadataMock.mockClear();
  onActionMock.mockClear();
  // Reset the transfer read to "no pending transfer" for every test
  // that doesn't opt in.
  mockTransfer = { transfer: null, state: "ready", refetch: vi.fn() };
  cleanup();
});

describe("VolumesDetailClient — loading", () => {
  it("renders the Volumes-shape skeleton (8 spec rows / 3 sections / narrow line present), no identity <h1>", () => {
    mockDetail = { view: null, pageState: "loading", sectionStates: {}, isError: false, refetch: vi.fn() };
    const { container } = renderClient();

    expect(container.querySelectorAll('[class*="skelSpecCard"] > div').length).toBe(8);
    const sectionCards = container.querySelectorAll('[class*="skelSectionCard"]');
    expect(sectionCards.length).toBe(3);
    // Section-card skeletons draw 3 lines (full/wide/narrow).
    sectionCards.forEach((card) => {
      expect(card.querySelector('[class*="skLineNarrow"]')).not.toBeNull();
    });
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
  });
});

describe("VolumesDetailClient — not-found", () => {
  it("renders the not-found surface, no identity <h1>", () => {
    mockDetail = { view: null, pageState: "not-found", sectionStates: {}, isError: false, refetch: vi.fn() };
    renderClient();

    expect(screen.getByRole("heading", { name: /volume not found/i })).toBeInTheDocument();
    // Two "Back to Volumes" affordances exist: the always-present top nav back +
    // the not-found panel's own Back button (mirrors the Images precedent).
    expect(screen.getAllByRole("button", { name: /back to volumes/i }).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
  });
});

describe("VolumesDetailClient — error (primary read failed)", () => {
  it("renders the shared full-page load error with Retry + Back, and Retry calls the wired refetch", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    const refetchMock = vi.fn();
    mockDetail = { view: null, pageState: "error", sectionStates: {}, isError: true, refetch: refetchMock };
    renderClient();

    expect(screen.getByRole("heading", { name: "Couldn’t load this volume" })).toBeInTheDocument();
    // Two "Back to Volumes" affordances: the always-present top nav back + the
    // error panel's own Back button (mirrors the not-found precedent above).
    expect(screen.getAllByRole("button", { name: /back to volumes/i }).length).toBeGreaterThanOrEqual(1);

    await user.click(screen.getByRole("button", { name: /retry/i }));
    expect(refetchMock).toHaveBeenCalled();
  });

  it("renders NO identity chrome and NO destructive actions over the non-existent volume", () => {
    mockDetail = { view: null, pageState: "error", sectionStates: {}, isError: true, refetch: vi.fn() };
    renderClient();

    // The primary read failed: there is no volume object, so the page must not
    // fabricate a name, a status chip or an actionable Delete/Detach.
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    expect(screen.queryByRole("button", { name: /^delete$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^detach$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^attach$/i })).toBeNull();
    // The accordion itself is gone — no per-section error slots survive.
    expect(screen.queryByText("Couldn’t load overview")).toBeNull();
  });
});

describe("VolumesDetailClient — ready (populated): field parity", () => {
  it("renders the overview fields in their actual slot order, ending with Description", () => {
    mockDetail = { view: populatedView(), pageState: "ready", sectionStates: {}, isError: false, refetch: vi.fn() };
    const { container } = renderClient();

    // `:not(ovLabelRow)` so the editable-field label-row wrapper (which also
    // contains the substring "ovLabel") isn't double-counted alongside its
    // inner label span.
    const labels = Array.from(
      container.querySelectorAll('[class*="ovLabel"]:not([class*="ovLabelRow"])'),
    ).map((el) => el.textContent);
    expect(labels).toEqual([
      "Attached to",
      "Source",
      "Size",
      "Volume Type",
      "Encrypted",
      "Bootable",
      "Created",
      "Updated",
      "Availability Zone",
      "Description",
    ]);
  });

  it("renders the shared Status/Created/Updated/Availability-zone/Description values", () => {
    const view = populatedView();
    mockDetail = { view, pageState: "ready", sectionStates: {}, isError: false, refetch: vi.fn() };
    renderClient();

    // Status — rendered as the header StatusIndicator label.
    expect(screen.getByText("Available")).toBeInTheDocument();
    // Identity heading carries the volume name.
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(view.name);
    // `view.created`/`view.updated` are raw ISO — rendered through
    // `ValueDateTime`'s `formatDateTime`, not shown verbatim.
    expect(screen.getByText(formatDateTime(view.created, ""))).toBeInTheDocument();
    expect(screen.getByText(formatDateTime(view.updated, ""))).toBeInTheDocument();
    expect(screen.getByText(view.az)).toBeInTheDocument();
    expect(screen.getByText(view.description)).toBeInTheDocument();
  });

  it("renders a volume-specific value (Volume Type) and a volume-specific accordion section (Metadata) after the overview's Description field", () => {
    const view = populatedView();
    mockDetail = { view, pageState: "ready", sectionStates: {}, isError: false, refetch: vi.fn() };
    renderClient();

    expect(screen.getByText(view.voltype)).toBeInTheDocument();

    const description = screen.getByText("Description");
    const metadataTrigger = screen.getByText("Metadata");
    // "Metadata" (a volume-specific accordion section) is a later sibling in
    // document order than the overview's "Description" field — it renders
    // AFTER the shared field set, not inside it.
    expect(
      description.compareDocumentPosition(metadataTrigger) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("renders the DetailHeader action bar — a visible Attach/Detach + Snapshot pair and a single More menu (Extend/Edit/Delete tucked away)", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    const view = populatedView(); // detached (no attachments) — status "available"
    mockDetail = { view, pageState: "ready", sectionStates: {}, isError: false, refetch: vi.fn() };
    renderClient();

    // ID line — DetailHeader owns this now (idNoun="volume").
    expect(screen.getByText("ID")).toBeInTheDocument();
    expect(screen.getByText(view.id)).toBeInTheDocument();

    // Visible bar: Attach (detached) + Snapshot ("Create snapshot" gate uses
    // the "Snapshot" label wired in the client), each a real button — not
    // buried in the menu.
    expect(screen.getByRole("button", { name: /^attach$/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^snapshot$/i })).toBeInTheDocument();
    // No standalone visible Delete button — it lives inside More.
    expect(screen.queryByRole("button", { name: /^delete$/i })).toBeNull();

    // A single "More" trigger holds the rest (Extend, Edit, …, Delete last).
    // "Add metadata" is not here — it lives in the Metadata section's own "+"
    // row.
    const moreTrigger = screen.getByRole("button", { name: /^more$/i });
    await user.click(moreTrigger);
    expect(screen.getByRole("menuitem", { name: /extend/i })).toBeInTheDocument();
    const menuItems = screen.getAllByRole("menuitem");
    expect(menuItems[menuItems.length - 1]).toHaveTextContent(/delete/i);
  });
});

/*
 * A snapshot of this volume is read in the SAME dialog the /volume-snapshots
 * list opens. This pins that the Snapshots section renders the name as a
 * control, and that its view-model carries everything the dialog needs.
 */
describe("VolumesDetailClient — the snapshot name opens the View dialog", () => {
  it("opens the shared dialog, carrying the facts only the full row has", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    const view = populatedView();
    view.snapshots = [snapRow({ desc: "Nightly, kept for a week" })];
    mockDetail = { view, pageState: "ready", sectionStates: {}, isError: false, refetch: vi.fn() };
    renderClient();

    await user.click(screen.getByRole("button", { name: /^snapshots/i }));
    const sec = document.querySelector<HTMLElement>("#section-snapshots")!;
    await user.click(within(sec).getByRole("button", { name: "nightly-snap" }));

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("nightly-snap");
    // Source Volume resolves without a project-wide volume read: every
    // snapshot here belongs to the volume whose page this is.
    expect(dialog).toHaveTextContent("data-prod-01");
    // The description lives only on the full snapshot row. It sits in the
    // dialog's closed Details zone, so it takes the disclosure to reach.
    await user.click(within(dialog).getByText("Details"));
    expect(dialog).toHaveTextContent("Nightly, kept for a week");
  });
});

// The Snapshots/Backups sub-tables resolve their status chip through
// snapMeta/backupMeta (the SAME renderers /volume-snapshots and /backups use) —
// not the volume status map. "restoring" is a real Cinder snapshot/backup
// status that the VOLUME map doesn't know (it only has "restoring-backup", a
// volume-specific status): routed through the volume map it falls back to the
// raw, lowercase "restoring"; routed through snapMeta/backupMeta it resolves to
// the Title-Case "Restoring" label with a progress (spinner) tone. This
// distinguishes the two renderers.
describe("VolumesDetailClient — Snapshots/Backups status chip (routed through snapMeta/backupMeta, not the volume status map)", () => {
  it("a snapshot in 'restoring' renders the snapMeta label 'Restoring', not the volume map's raw fallback", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    const view = populatedView();
    view.snapshots = [snapRow({ status: "restoring", progress: 0 })];
    mockDetail = { view, pageState: "ready", sectionStates: {}, isError: false, refetch: vi.fn() };
    renderClient();

    await user.click(screen.getByRole("button", { name: /^snapshots/i }));

    const sec = document.querySelector<HTMLElement>("#section-snapshots")!;
    // Progress-kind chips render "{label}…" as two adjacent text nodes — match
    // by regex (partial) rather than an exact "Restoring" string.
    expect(within(sec).getByText(/^Restoring/)).toBeInTheDocument();
    expect(within(sec).queryByText(/^restoring/)).toBeNull();
  });

  it("a backup in 'restoring' renders the backupMeta label 'Restoring', not the volume map's raw fallback", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    const view = populatedView();
    view.backups = [
      { id: "bak-1", name: "weekly-backup", kind: "Full", status: "restoring", size: 100, created: "02 Jun 2026, 03:00", failReason: "" },
    ];
    mockDetail = { view, pageState: "ready", sectionStates: {}, isError: false, refetch: vi.fn() };
    renderClient();

    await user.click(screen.getByRole("button", { name: /^backups/i }));

    const sec = document.querySelector<HTMLElement>("#section-backups")!;
    expect(within(sec).getByText(/^Restoring/)).toBeInTheDocument();
    expect(within(sec).queryByText(/^restoring/)).toBeNull();
  });

  it("an errored backup's chip carries the verbatim fail_reason as its tooltip (same as /backups)", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    const view = populatedView();
    view.backups = [
      {
        id: "bak-1",
        name: "weekly-backup",
        kind: "Full",
        status: "error",
        size: 100,
        created: "02 Jun 2026, 03:00",
        failReason: "Ceph reported no space on the backup pool.",
      },
    ];
    mockDetail = { view, pageState: "ready", sectionStates: {}, isError: false, refetch: vi.fn() };
    renderClient();

    await user.click(screen.getByRole("button", { name: /^backups/i }));

    const sec = document.querySelector<HTMLElement>("#section-backups")!;
    // Reason lives in an accessible ReasonTooltip, not a native title=
    // (invisible to keyboard users) — same conversion as reason-tooltip.test.tsx.
    const chip = within(sec).getByText("Error");
    const trigger = chip.closest("[tabindex]") as HTMLElement;
    expect(trigger).not.toBeNull();
    fireEvent.focus(trigger);
    expect(
      await screen.findByText("The service reported: Ceph reported no space on the backup pool."),
    ).toBeInTheDocument();
  });
});

// The volumes-detail row
// trash opens a DELETE confirm for a snapshot/backup that belongs to THIS
// volume — a sub-resource slot, sentence case ("Delete volume snapshot" / "Delete
// backup") — even though the SAME resource reads Title Case ("Delete
// Snapshot" / "Delete Volume Backup") from its own top-level /volume-snapshots or
// /backups list.
describe("VolumesDetailClient — Snapshot/Backup row delete confirm titles (sentence case)", () => {
  it("Delete snapshot (row trash) — sentence case, not the top-level 'Delete Snapshot'", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    const view = populatedView();
    mockDetail = { view, pageState: "ready", sectionStates: {}, isError: false, refetch: vi.fn() };
    renderClient();

    await user.click(screen.getByRole("button", { name: /^snapshots/i }));
    await user.click(screen.getByRole("button", { name: /^delete snapshot/i }));

    expect(screen.getByRole("heading", { name: "Delete volume snapshot" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Delete Volume Snapshot" })).toBeNull();
  });

  it("Delete backup (row trash) — sentence case, not the top-level 'Delete Backup'", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    const view = populatedView();
    mockDetail = { view, pageState: "ready", sectionStates: {}, isError: false, refetch: vi.fn() };
    renderClient();

    await user.click(screen.getByRole("button", { name: /^backups/i }));
    await user.click(screen.getByRole("button", { name: /^delete backup/i }));

    expect(screen.getByRole("heading", { name: "Delete volume backup" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Delete Volume Backup" })).toBeNull();
  });
});

/* ---- More → Clone volume deep-links to the create screen ---------------- */
// The create screen's clone picker resolves `?clone=` against its live labels
// ("name · NN GiB" — see useVolumeClonePicker), so the detail shortcut must
// build that SAME string from the current volume, not a raw id/uuid.
describe("VolumesDetailClient — More → Clone volume", () => {
  it("navigates to /volumes/new?clone=<name · size GiB> (url-encoded) — the exact clone-picker label format", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    const view = populatedView(); // name "data-prod-01", size 100, status "available"
    mockDetail = { view, pageState: "ready", sectionStates: {}, isError: false, refetch: vi.fn() };
    renderClient();

    await user.click(screen.getByRole("button", { name: /^more$/i }));
    const cloneItem = screen.getByRole("menuitem", { name: /clone volume/i });
    expect(cloneItem).not.toHaveAttribute("aria-disabled");
    await user.click(cloneItem);

    const expectedLabel = `${view.name} · ${view.size} GiB`;
    expect(pushMock).toHaveBeenCalledWith(`/volumes/new?clone=${encodeURIComponent(expectedLabel)}`);
  });
});

/* ---- inline Description edit vs More→Edit state gate parity ------------- */
// The inline gate() "edit" case and the More→Edit menu's `eligible` predicate
// are ONE rule: Cinder's name/description update isn't state-restricted, so
// editing is allowed in every state except mid-operation, including error.
function viewWithStatus(status: string): VolumeDetailView {
  return { ...populatedView(), status };
}

async function editAffordanceState(status: string) {
  const { default: userEvent } = await import("@testing-library/user-event");
  const user = userEvent.setup();
  mockDetail = { view: viewWithStatus(status), pageState: "ready", sectionStates: {}, isError: false, refetch: vi.fn() };
  renderClient();

  // The inline pencil next to Description — accessible name is "Edit description"
  // ONLY when editing is actually allowed (never the misleading "unavailable"
  // reason text while the control is functionally editable).
  const inlineEdit = screen.queryByRole("button", { name: "Edit description" });
  const inlineAllowed = inlineEdit != null && !inlineEdit.hasAttribute("disabled");

  await user.click(screen.getByRole("button", { name: /^more$/i }));
  const moreEdit = screen.getByRole("menuitem", { name: /^edit$/i });
  const moreAllowed = moreEdit.getAttribute("aria-disabled") !== "true";

  return { inlineAllowed, moreAllowed };
}

describe("VolumesDetailClient — inline Description edit vs More→Edit state gate parity", () => {
  it("Available: the inline control and More→Edit agree — both allow editing", async () => {
    const { inlineAllowed, moreAllowed } = await editAffordanceState("available");
    expect(inlineAllowed).toBe(true);
    expect(moreAllowed).toBe(true);
  });

  it("Error: the inline control and More→Edit agree — both allow editing (Cinder name/description update is not state-restricted)", async () => {
    const { inlineAllowed, moreAllowed } = await editAffordanceState("error");
    expect(inlineAllowed).toBe(true);
    expect(moreAllowed).toBe(true);
  });

  it("In use: the inline control and More→Edit agree — both allow editing", async () => {
    const { inlineAllowed, moreAllowed } = await editAffordanceState("in-use");
    expect(inlineAllowed).toBe(true);
    expect(moreAllowed).toBe(true);
  });
});

/* ---- inline Bootable edit pencil ----------------------------------------- */
// Bootable is editable post-create (Cinder allows it only while Available and
// detached) so it carries the OverviewGrid edit pencil like Description —
// never an inline checkbox, which would render dead on the common in-use
// volume. The pencil must stay PRESENT even when the gate fails (disabled,
// with the reason reachable via its ReasonTooltip), matching the
// More→Change bootable item, and open the same confirm dialog as that menu
// item.
async function bootableAffordanceState(view: VolumeDetailView) {
  const { default: userEvent } = await import("@testing-library/user-event");
  const user = userEvent.setup();
  mockDetail = { view, pageState: "ready", sectionStates: {}, isError: false, refetch: vi.fn() };
  renderClient();

  // DetailField's accessible name IS the reason shown via its ReasonTooltip,
  // which flips from "Edit bootable" to the gate reason once disabled
  // (matching Description's own pattern) — so the disabled pencil must be
  // found by the reason text, not by the enabled-state name.
  const inlineEdit =
    screen.queryByRole("button", { name: "Edit bootable" }) ??
    screen.queryByRole("button", { name: "Detach the volume before changing its bootable setting" });
  const inlineAllowed = inlineEdit != null && !inlineEdit.hasAttribute("disabled");

  await user.click(screen.getByRole("button", { name: /^more$/i }));
  const moreItem = screen.getByRole("menuitem", { name: /change bootable/i });
  const moreAllowed = moreItem.getAttribute("aria-disabled") !== "true";

  return { inlineEdit, inlineAllowed, moreAllowed };
}

describe("VolumesDetailClient — inline Bootable edit pencil", () => {
  it("Available + detached: the pencil renders enabled and agrees with More→Change bootable", async () => {
    const { inlineAllowed, moreAllowed } = await bootableAffordanceState(populatedView());
    expect(inlineAllowed).toBe(true);
    expect(moreAllowed).toBe(true);
  });

  it("In use (attached): the pencil stays PRESENT but disabled, with the gate reason reachable via its tooltip — never hidden", async () => {
    const view = { ...populatedView(), status: "in-use", attachments: [{ serverId: "srv-1", serverName: "web-prod-01", device: "/dev/vdb", attachedAt: "01 Jun 2026", host: "compute-01" }] };
    const { inlineEdit, inlineAllowed, moreAllowed } = await bootableAffordanceState(view);
    expect(inlineEdit).not.toBeNull();
    expect(inlineAllowed).toBe(false);
    expect(moreAllowed).toBe(false);
    expect(inlineEdit).not.toHaveAttribute("title");
    // Disabled — the button itself can't receive focus, so ReasonTooltip's
    // own wrapper span is the tab stop that surfaces the reason.
    const trigger = inlineEdit!.closest("[tabindex]") as HTMLElement;
    expect(trigger).not.toBeNull();
    fireEvent.focus(trigger);
    expect(
      await screen.findByText("Detach the volume before changing its bootable setting"),
    ).toBeInTheDocument();
  });

  it("clicking the pencil opens the same confirm as More→Change bootable", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    mockDetail = { view: populatedView(), pageState: "ready", sectionStates: {}, isError: false, refetch: vi.fn() };
    renderClient();

    await user.click(screen.getByRole("button", { name: "Edit bootable" }));
    // Same confirm the More→Change bootable menu item opens — proven by the
    // action-specific body copy (VOLUME_CONFIRM_COPY / volume-actions.tsx
    // "bootable" case), not a generic dialog appearing.
    expect(
      screen.getByText("Marks the volume bootable so it can launch an instance directly. The volume must be detached and Available."),
    ).toBeInTheDocument();
  });
});

/* ---- primary Detach button guards the boot (root device) volume --------- */
// The inline gate() "detach" case defers to the shared eligible()/reason()
// predicate, which looks at `bootable`. A bootable+attached volume IS the
// instance's root device; Nova rejects detaching it (400 "Cannot detach a root
// device volume"), so the primary Detach button must be disabled for it. The
// Instance-detail page's Volumes table guards this the same way.
function bootVolumeView(): VolumeDetailView {
  return {
    ...populatedView(),
    status: "in-use",
    bootable: true,
    attachments: [
      { serverId: "srv-1", serverName: "web-01", device: "/dev/vda", attachedAt: "15 Jan 2025, 09:30", host: "compute-1" },
    ],
  };
}

describe("VolumesDetailClient — primary Detach button guards the boot volume", () => {
  it("a bootable+attached volume: the primary Detach button is disabled with the boot-volume reason, not a clickable 400-inducing confirm", async () => {
    mockDetail = { view: bootVolumeView(), pageState: "ready", sectionStates: {}, isError: false, refetch: vi.fn() };
    renderClient();

    const detachBtn = screen.getByRole("button", { name: /^detach$/i });
    expect(detachBtn).toHaveAttribute("aria-disabled", "true");
    expect(detachBtn).not.toHaveAttribute("title");
    // The reason rides the button's description and an accessible tooltip, not a
    // native title; the button itself is the tab stop that surfaces it.
    expect(detachBtn).toHaveAccessibleDescription("The boot volume can’t be detached");
    fireEvent.focus(detachBtn);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("The boot volume can’t be detached");
  });

  it("a non-bootable attached volume: the primary Detach button stays enabled (the guard is scoped to bootable+attached only)", () => {
    const view = { ...bootVolumeView(), bootable: false };
    mockDetail = { view, pageState: "ready", sectionStates: {}, isError: false, refetch: vi.fn() };
    renderClient();

    const detachBtn = screen.getByRole("button", { name: /^detach$/i });
    expect(detachBtn).not.toHaveAttribute("aria-disabled", "true");
  });
});

/* ------------------- Metadata (shared KeyValueSection) --------------------- */
//
// The ONE detail-page key→value section (see
// server-detail-metadata-section.test.tsx for the same shape).
// `renderVolumeDetail` is a thin wrapper over the file's existing `mockDetail`
// + `renderClient()` fixture — it also opens the Metadata accordion, since
// AccordionContent unmounts collapsed and every assertion below needs the
// section mounted.
//
// The "gates every action when blocked" case from the shared component's own
// contract (KeyValueSection.test.tsx pins gated rendering) is NOT duplicated
// here: `toggles.blocked` is hardcoded `false` in this file's wrapper
// (VolumesDetailClient.tsx — `toggles={{ blocked: false, … }}`), so that branch
// is unreachable through this render path.

function renderVolumeDetail(view: Partial<VolumeDetailView> = {}, section: RegExp = /^metadata/i) {
  mockDetail = {
    view: { ...populatedView(), ...view },
    pageState: "ready",
    sectionStates: {},
    isError: false,
    refetch: vi.fn(),
  };
  renderClient();
  // Accordion unmounts collapsed content — open the section first.
  fireEvent.click(screen.getByRole("button", { name: section }));
}

describe("Volumes detail — Metadata", () => {
  const meta = [{ key: "role", value: "database" }];

  it("renders the pairs with no column headers", () => {
    renderVolumeDetail({ metadata: meta });
    expect(screen.getByText("role")).toBeInTheDocument();
    expect(screen.getByText("database")).toBeInTheDocument();
    expect(screen.queryByText("Key")).not.toBeInTheDocument();
  });

  it("edits a value in the row — no dialog", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    renderVolumeDetail({ metadata: meta });
    await user.click(screen.getByRole("button", { name: "Edit metadata role" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.clear(screen.getByRole("textbox", { name: "Value for role" }));
    await user.type(screen.getByRole("textbox", { name: "Value for role" }), "cache");
    await user.click(screen.getByRole("button", { name: "Save" }));
    // Cinder's value-only PUT /metadata/{key}: one key, never the replace-all
    // map. The section emits exactly (key, value) — it never holds the whole map.
    expect(editMetadataMock).toHaveBeenCalledWith("role", "cache");
    expect(editMetadataMock).toHaveBeenCalledTimes(1);
  });

  it("adds a pair from the '+' row", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    renderVolumeDetail({ metadata: [] });
    await user.click(screen.getByRole("button", { name: "Add metadata" }));
    await user.type(screen.getByRole("textbox", { name: "New metadata key" }), "tier");
    await user.type(screen.getByRole("textbox", { name: "New metadata value" }), "gold");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(addMetadataMock).toHaveBeenCalledWith("tier", "gold");
  });

  it("shows the section's empty sentence with the single '+' beneath it", () => {
    renderVolumeDetail({ metadata: [] });
    expect(screen.getByText("No metadata added yet.")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Add metadata" })).toHaveLength(1);
  });

  it("keeps the editor open with the value when Cinder refuses the save", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    editMetadataMock.mockRejectedValueOnce(new Error("Conflict"));
    renderVolumeDetail({ metadata: meta });
    await user.click(screen.getByRole("button", { name: "Edit metadata role" }));
    await user.clear(screen.getByRole("textbox", { name: "Value for role" }));
    await user.type(screen.getByRole("textbox", { name: "Value for role" }), "cache");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Couldn’t save metadata")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Value for role" })).toHaveValue("cache");
  });

  it("routes removal to the screen's confirm, never straight to Cinder", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    renderVolumeDetail({ metadata: meta });
    await user.click(screen.getByRole("button", { name: "Remove metadata role" }));
    expect(removeMetadataMock).not.toHaveBeenCalled();
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });
});

/* ------------------ Encryption (shared KeyValueSection, read-only) --------- */
//
// Read-only: NO canEdit/canAdd/canRemove and no gate — a read-only section
// reserves no action track at all. Scoped to #section-encryption
// throughout so an assertion here can never accidentally pass off Metadata's
// Edit/Remove/Add buttons in the same accordion.

describe("Volumes detail — Encryption", () => {
  const encryption = [{ key: "Provider", value: "luks" }];

  it("is read-only: no edit, no remove, no add, and NO reserved action track", () => {
    renderVolumeDetail({ encrypted: true, encryption }, /^encryption/i);
    const sec = within(document.querySelector("#section-encryption") as HTMLElement);
    expect(sec.getByText("Provider")).toBeInTheDocument();
    expect(sec.getByText("luks")).toBeInTheDocument();
    expect(sec.queryByRole("button", { name: /^Edit /i })).not.toBeInTheDocument();
    expect(sec.queryByRole("button", { name: /^Remove /i })).not.toBeInTheDocument();
    expect(sec.queryByRole("button", { name: /^Add /i })).not.toBeInTheDocument();
    // "No buttons" alone doesn't prove the track itself is gone — assert the
    // variable KeyValueSection sets inline.
    const kvRoot = sec.getByText("Provider").closest("[data-kv-list]") as HTMLElement;
    expect(kvRoot.style.getPropertyValue("--kv-actions-w")).toBe("0px");
  });

  it("carries the provenance note above the list", () => {
    renderVolumeDetail({ encrypted: true, encryption }, /^encryption/i);
    expect(screen.getByText(/defined by the volume type/)).toBeInTheDocument();
  });

  it("shows 'No encryption metadata.' when there are no rows — KeyValueSection's own empty container, not the shared SubResourceTable emptyRow class", () => {
    renderVolumeDetail({ encrypted: true, encryption: [] }, /^encryption/i);
    const line = screen.getByText("No encryption metadata.");
    expect(line).toHaveClass(kvStyles.empty);
    expect(line).not.toHaveClass(subTableStyles.emptyRow);
  });
});

/* ------------------ Pending transfer section + Cancel transfer ------------- */
import { formatDateTime } from "@/lib/format";
import type { Transfer } from "@/lib/openstack/cinder";

function awaitingView(): VolumeDetailView {
  return { ...populatedView(), status: "awaiting-transfer" };
}

function pendingTransfer(over: Partial<Transfer> = {}): Transfer {
  return {
    id: "9f2c-71ab-d04e",
    name: "data-prod-01-transfer",
    volume_id: "vol-1",
    created_at: "2025-01-22T14:10:00Z",
    ...over,
  };
}

describe("VolumesDetailClient — Pending transfer section", () => {
  it("renders the Pending transfer section with the transfer name, copyable ID, and created date ONLY while awaiting-transfer", () => {
    const xfer = pendingTransfer();
    mockDetail = { view: awaitingView(), pageState: "ready", sectionStates: {}, isError: false, refetch: vi.fn() };
    mockTransfer = { transfer: xfer, state: "ready", refetch: vi.fn() };
    renderClient();

    // The section trigger + its auto-expanded body.
    expect(screen.getByText("Pending Transfer")).toBeInTheDocument();
    const sec = document.querySelector("#section-transfer");
    expect(sec).toBeTruthy();
    expect(screen.getByText("Transfer name")).toBeInTheDocument();
    expect(screen.getByText(xfer.name!)).toBeInTheDocument();
    expect(screen.getByText("Transfer ID")).toBeInTheDocument();
    expect(screen.getByText(xfer.id)).toBeInTheDocument();
    // A copy affordance for the id.
    expect(screen.getByRole("button", { name: /copy transfer id/i })).toBeInTheDocument();
    // Created — rendered via the app's unified tz policy (formatDateTime).
    expect(screen.getByText(formatDateTime(xfer.created_at))).toBeInTheDocument();
    // The single enabled action.
    expect(screen.getByRole("button", { name: /^cancel transfer$/i })).toBeInTheDocument();
  });

  it("auto-expands the Pending transfer section on the REAL mount sequence (loading → ready), so the Cancel action is in the DOM without a manual expand", async () => {
    const xfer = pendingTransfer();
    // First mount during the primary read's loading state (empty placeholder
    // view → status "available"), exactly as the live wrapper mounts.
    mockDetail = { view: null, pageState: "loading", sectionStates: {}, isError: false, refetch: vi.fn() };
    mockTransfer = { transfer: null, state: "loading", refetch: vi.fn() };
    const { rerender } = renderClient();

    // The read resolves to an awaiting-transfer volume with a pending transfer.
    mockDetail = { view: awaitingView(), pageState: "ready", sectionStates: {}, isError: false, refetch: vi.fn() };
    mockTransfer = { transfer: xfer, state: "ready", refetch: vi.fn() };
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <VolumesDetailClient />
      </QueryClientProvider>,
    );

    // The Accordion unmounts collapsed content, so the Cancel button being
    // present PROVES the section auto-expanded across the loading→ready flip.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^cancel transfer$/i })).toBeInTheDocument(),
    );
    expect(screen.getByText(xfer.id)).toBeInTheDocument();
  });

  it("does NOT render the Pending transfer section when the volume is not awaiting-transfer", () => {
    mockDetail = { view: populatedView(), pageState: "ready", sectionStates: {}, isError: false, refetch: vi.fn() };
    mockTransfer = { transfer: null, state: "ready", refetch: vi.fn() };
    renderClient();

    expect(screen.queryByText("Pending Transfer")).toBeNull();
    expect(screen.queryByRole("button", { name: /^cancel transfer$/i })).toBeNull();
  });

  it("Cancel transfer opens a plain (non-destructive) confirm; confirming routes cancel-transfer with the transfer id", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    const xfer = pendingTransfer();
    mockDetail = { view: awaitingView(), pageState: "ready", sectionStates: {}, isError: false, refetch: vi.fn() };
    mockTransfer = { transfer: xfer, state: "ready", refetch: vi.fn() };
    renderClient();

    await user.click(screen.getByRole("button", { name: /^cancel transfer$/i }));

    // Title and confirm label are generated: "Cancel transfer" and
    // "Cancel transfer" — a commit button whose verb is a dismiss word carries
    // its resource, so a confirm can never show two buttons reading "Cancel".
    expect(screen.getByRole("heading", { name: "Cancel transfer" })).toBeInTheDocument();
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getAllByRole("button", { name: /^cancel$/i })).toHaveLength(1);
    await user.click(within(dialog).getByRole("button", { name: "Cancel transfer" }));

    expect(onActionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        key: "cancel-transfer",
        volumeId: "vol-1",
        values: expect.objectContaining({ transferId: xfer.id }),
      }),
    );
  });

  it("a failed transfer-list read shows the section's friendly retry (never a raw service+code), and Retry calls the transfer refetch", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    const refetchTransfer = vi.fn();
    mockDetail = { view: awaitingView(), pageState: "ready", sectionStates: {}, isError: false, refetch: vi.fn() };
    mockTransfer = { transfer: null, state: "error", refetch: refetchTransfer };
    renderClient();

    // SectionState's friendly error slot — "Couldn't load pending transfer" —
    // never a raw Cinder service name + HTTP code (CONTRIBUTING.md, "Required states").
    expect(screen.getByText("Couldn’t load pending transfer")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /retry/i }));
    expect(refetchTransfer).toHaveBeenCalled();
  });
});

/* ------- Empty-slot container parity (no bespoke left-aligned copies) ------ */
// Encryption's empty case lives under "Volumes detail — Encryption" above:
// "No encryption metadata." renders inside KeyValueSection's own empty
// container (KeyValueSection.module.css `.empty`), not the shared
// SubResourceTable emptyRow class.
describe("VolumesDetailClient — non-table section empties share the ONE emptyRow container", () => {
  it("'No pending transfer.' (Pending transfer, auto-expanded) uses the shared SubResourceTable emptyRow class", () => {
    mockDetail = { view: awaitingView(), pageState: "ready", sectionStates: {}, isError: false, refetch: vi.fn() };
    mockTransfer = { transfer: null, state: "ready", refetch: vi.fn() };
    renderClient();

    const line = screen.getByText("No pending transfer.");
    expect(line).toHaveClass(subTableStyles.emptyRow);
  });
});
