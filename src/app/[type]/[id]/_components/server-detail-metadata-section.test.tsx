/**
 * server-detail-metadata-section.test.tsx — Metadata is its OWN accordion
 * section on the Instance detail page, not an Overview field.
 *
 * An arbitrary-length key/value list with per-row add / edit / remove belongs
 * to the product's one key→value section idiom (volumes-detail Metadata,
 * images-detail Properties), not a fixed-field grid cell. This file pins both
 * halves: the section renders the per-row affordances through the shared
 * `KeyValueSection`, and the Overview grid carries no Metadata field.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { MetadataSection, OverviewSection } from "./server-detail-sections";
import type { OverviewData, ServerDetailView } from "./server-detail-view";

vi.mock("next/navigation", () => ({
  useParams: () => ({}),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

function viewWith(metadata: { key: string; value: string }[]): ServerDetailView {
  // Only `overview.metadata` matters here.
  return { overview: { metadata } } as unknown as ServerDetailView;
}

const actions = () => ({
  addMetadata: vi.fn().mockResolvedValue(undefined),
  editMetadata: vi.fn().mockResolvedValue(undefined),
  removeMetadata: vi.fn(),
});

describe("Servers detail — Metadata section", () => {
  it("renders the pairs with no column headers", () => {
    render(
      <MetadataSection
        view={viewWith([{ key: "environment", value: "production" }])}
        actionsMode="live"
        metadataActions={actions()}
        onRemove={vi.fn()}
      />,
    );
    expect(screen.getByText("environment")).toBeInTheDocument();
    expect(screen.queryByText("Key")).not.toBeInTheDocument();
  });

  it("edits a value in the row — no dialog", async () => {
    const user = userEvent.setup();
    const a = actions();
    render(
      <MetadataSection
        view={viewWith([{ key: "environment", value: "production" }])}
        actionsMode="live"
        metadataActions={a}
        onRemove={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Edit metadata environment" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.clear(screen.getByRole("textbox", { name: "Value for environment" }));
    await user.type(screen.getByRole("textbox", { name: "Value for environment" }), "staging");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(a.editMetadata).toHaveBeenCalledWith("environment", "staging");
  });

  it("adds a pair from the '+' row", async () => {
    const user = userEvent.setup();
    const a = actions();
    render(<MetadataSection view={viewWith([])} actionsMode="live" metadataActions={a} onRemove={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Add metadata" }));
    await user.type(screen.getByRole("textbox", { name: "New metadata key" }), "owner");
    await user.type(screen.getByRole("textbox", { name: "New metadata value" }), "platform-team");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(a.addMetadata).toHaveBeenCalledWith("owner", "platform-team");
  });

  it("keeps the editor open with the value when Nova refuses the save", async () => {
    const user = userEvent.setup();
    const a = actions();
    a.editMetadata.mockRejectedValue(new Error("Conflict"));
    render(
      <MetadataSection
        view={viewWith([{ key: "environment", value: "production" }])}
        actionsMode="live"
        metadataActions={a}
        onRemove={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Edit metadata environment" }));
    await user.clear(screen.getByRole("textbox", { name: "Value for environment" }));
    await user.type(screen.getByRole("textbox", { name: "Value for environment" }), "staging");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Couldn’t save metadata")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Value for environment" })).toHaveValue("staging");
  });

  it("routes removal to the screen's confirm, never straight to the API", async () => {
    const user = userEvent.setup();
    const onRemove = vi.fn();
    const a = actions();
    render(
      <MetadataSection
        view={viewWith([{ key: "environment", value: "production" }])}
        actionsMode="live"
        metadataActions={a}
        onRemove={onRemove}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Remove metadata environment" }));
    expect(onRemove).toHaveBeenCalledWith(expect.objectContaining({ key: "environment" }));
    expect(a.removeMetadata).not.toHaveBeenCalled();
  });

  it("gates every action when the instance blocks them", () => {
    render(
      <MetadataSection
        view={viewWith([{ key: "environment", value: "production" }])}
        actionsMode="blocked"
        metadataActions={actions()}
        onRemove={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Edit metadata environment" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Add metadata" })).toBeDisabled();
  });
});

// The Overview-grid half: OverviewSection never renders MetadataSection.
function overview(metadata: OverviewData["metadata"]): OverviewData {
  return {
    image: { name: "Ubuntu 24.04 LTS" },
    flavor: { name: "m1.large", specs: "4 vCPU · 8 GB · 80 GB" },
    availabilityZone: "fra1-a",
    fixedIps: [{ ip: "10.0.4.21" }],
    floatingIp: { ip: "203.0.113.21" },
    keyPair: { name: "deploy-key" },
    created: "2025-01-15T09:30:00Z",
    updated: "2025-01-16T10:00:00Z",
    tags: ["web"],
    description: "Primary production web node.",
    metadata,
  };
}

function fullViewWith(metadata: OverviewData["metadata"]): ServerDetailView {
  return {
    id: "srv-1",
    name: "web-prod-01",
    status: "running",
    locked: false,
    fault: null,
    overview: overview(metadata),
    security: [],
    networks: [],
    volumes: [],
    snapshots: [],
    actionLog: [],
  };
}

const PAIRS = [
  { key: "environment", value: "production" },
  { key: "owner", value: "platform-team" },
];

describe("OverviewSection — Metadata has left the grid", () => {
  it("renders no Metadata field and no Metadata edit affordance", () => {
    render(
      <OverviewSection view={fullViewWith(PAIRS)} blocked={false} onEdit={vi.fn()} admin={false} />,
    );

    // Description keeps its inline edit. Enabled and with nothing to
    // explain, it carries no ReasonTooltip wrapper at all (never a native
    // title= either) — DetailField only reaches for the tooltip when
    // blocked or given a real reason. Metadata's edit affordance is gone
    // with the field.
    const editDescription = screen.getByRole("button", { name: "Edit description" });
    expect(editDescription).not.toHaveAttribute("title");
    expect(editDescription.parentElement).not.toHaveClass("inline-flex");
    expect(screen.queryByRole("button", { name: "Edit metadata" })).toBeNull();
    expect(screen.queryByText("Metadata")).toBeNull();
    expect(screen.queryByText("environment")).toBeNull();
  });
});
