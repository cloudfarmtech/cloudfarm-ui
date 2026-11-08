/**
 * ResourceListClient.flags.test.tsx — the generic list chrome's own contract.
 *
 * The refresh block is UNCONDITIONAL: no config flag turns it off, so a list
 * never ships "Refresh" without an Updated stamp, or an Auto control without a
 * stamp beside it. Every list renders the same toolbar — Updated, Refresh, Auto
 * (Off/10s/30s/60s), Columns. Asserted here once, as the shared-pattern
 * contract, rather than per consumer.
 *
 * The "Always shown" lock marker on a locked column is likewise UNCONDITIONAL
 * across every list. Asserted here directly against `ResourceListClient`'s own
 * toolbar and column-panel JSX.
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

import { ResourceListClient } from "./ResourceListClient";
import type { GenericResourceConfig } from "./_lib/list-adapter";

interface Row {
  id: string;
  name: string;
}

// Column visibility is persisted per config `storageKey`, so a test that hides
// a column would otherwise leak its preference into the next one.
afterEach(() => {
  localStorage.clear();
});

function baseConfig(overrides: Partial<GenericResourceConfig<Row>>): GenericResourceConfig<Row> {
  return {
    type: "widgets",
    apiResource: "widgets",
    apiPath: "/widgets",
    title: "Widgets",
    icon: () => null,
    createLabel: "Create Widget",
    filterPlaceholder: "Filter…",
    filterFields: [],
    columns: [
      { key: "name", header: "Name", colClass: "locked", cell: (r) => r.name },
      { key: "id", header: "ID", colClass: "default", cell: (r) => r.id },
    ],
    placeholderRows: [{ id: "w1", name: "one" }],
    storageKey: "cf-widgets-colvis-test",
    colvisTitleId: "cf-widgets-colvis-title-test",
    columnStorageKey: "cf-widgets-cols-test",
    emptyTitle: "No widgets",
    emptyMessage: "Create one",
    emptyFilteredText: "No match",
    ...overrides,
  };
}

describe("ResourceListClient — the refresh block is unconditional", () => {
  it("renders Updated, Refresh and the Auto control for a config that sets no refresh options at all", () => {
    render(<ResourceListClient config={baseConfig({})} />);
    expect(screen.getByText(/Updated/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Refresh" })).toBeInTheDocument();
    expect(screen.getByText("Auto")).toBeInTheDocument();
    expect(screen.getByLabelText("Auto-refresh interval")).toBeInTheDocument();
  });

  it("offers exactly Off / 10s / 30s / 60s, defaulting to Off", () => {
    render(<ResourceListClient config={baseConfig({})} />);
    const tabs = screen
      .getByRole("tablist", { name: "Auto-refresh interval" })
      .querySelectorAll('[role="tab"]');
    expect([...tabs].map((t) => t.textContent)).toEqual(["Off", "10s", "30s", "60s"]);
    expect(screen.getByRole("tab", { name: "Off" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("honors `autoRefreshDefault` for a resource that is pollable by design", () => {
    render(<ResourceListClient config={baseConfig({ autoRefreshDefault: "30" })} />);
    expect(screen.getByRole("tab", { name: "30s" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("reports the chosen cadence in ms so the query owns the single timer (Off → null)", () => {
    const seen: (number | null)[] = [];
    render(
      <ResourceListClient
        config={baseConfig({})}
        onAutoRefreshChange={(ms) => seen.push(ms)}
      />,
    );
    // Mount reports the initial Off so the query starts with no fixed interval.
    expect(seen).toEqual([null]);

    fireEvent.click(screen.getByRole("tab", { name: "10s" }));
    expect(seen.at(-1)).toBe(10_000);
    fireEvent.click(screen.getByRole("tab", { name: "60s" }));
    expect(seen.at(-1)).toBe(60_000);
    fireEvent.click(screen.getByRole("tab", { name: "Off" }));
    expect(seen.at(-1)).toBeNull();
  });

  it("runs NO local setInterval once a container lifts the cadence — the query is the only timer", () => {
    vi.useFakeTimers();
    try {
      const onRefresh = vi.fn();
      render(
        <ResourceListClient
          config={baseConfig({})}
          onRefresh={onRefresh}
          onAutoRefreshChange={() => {}}
        />,
      );
      fireEvent.click(screen.getByRole("tab", { name: "10s" }));
      onRefresh.mockClear();
      vi.advanceTimersByTime(60_000);
      // Six 10s ticks would have fired had the component kept its own timer.
      expect(onRefresh).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("prefers the query's last-success time over the local clock for the Updated stamp", () => {
    // A fixed, unambiguous local time — the stamp must read THIS, not "now".
    const at = new Date(2026, 0, 2, 4, 5, 6).getTime();
    render(<ResourceListClient config={baseConfig({})} lastUpdatedAt={at} />);
    expect(screen.getByText("04:05:06")).toBeInTheDocument();
  });
});

/**
 * Auto-refresh must not disturb what the user has set up on the table. Filters,
 * sort, paging and column visibility all live in `ResourceListClient` state
 * ABOVE the data, and a refetch re-renders rather than remounts — so they
 * survive. Asserted once here (the shared pattern), not per consumer.
 */
describe("ResourceListClient — a refresh preserves table state", () => {
  const manyRows = Array.from({ length: 12 }, (_, i) => ({
    id: `w${i}`,
    name: `widget-${i}`,
  }));

  it("keeps sort, page and column visibility across a data refresh", () => {
    const config = baseConfig({
      columns: [
        {
          key: "name",
          header: "Name",
          colClass: "locked",
          sortable: true,
          cell: (r) => r.name,
        },
        { key: "id", header: "ID", colClass: "default", cell: (r) => r.id },
      ],
    });
    const { rerender } = render(
      <ResourceListClient config={config} rows={manyRows} />,
    );

    // Sort by Name, go to page 2, and hide the optional ID column.
    fireEvent.click(screen.getByRole("button", { name: "Name" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Columns" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: /ID/ }));
    fireEvent.click(screen.getByRole("button", { name: "Columns" }));

    const before = screen.getByRole("table").textContent;
    expect(screen.queryByRole("columnheader", { name: /ID/ })).toBeNull();

    // A refetch delivers a new array identity for the same rows.
    rerender(<ResourceListClient config={config} rows={[...manyRows]} />);

    expect(screen.getByRole("table").textContent).toBe(before);
    expect(screen.queryByRole("columnheader", { name: /ID/ })).toBeNull();
  });
});

describe("ResourceListClient — column lock marker (always on)", () => {
  function openColumnsPopover() {
    fireEvent.click(screen.getByRole("button", { name: "Columns" }));
  }

  it("a locked column always shows the lock glyph + 'Always shown' tooltip", () => {
    render(<ResourceListClient config={baseConfig({})} />);
    openColumnsPopover();
    // baseConfig has one locked column (Name) and one default (ID) → exactly one marker.
    expect(screen.getAllByTitle("Always shown")).toHaveLength(1);
  });
});

// `ListColumn.hint` (`_lib/list-config.ts`) is the per-column slot for a badge
// in the Columns menu, e.g. the router list's `interfaces` column carries
// `<span title="Requires a ports join">join</span>`.
describe("ResourceListClient — column hint", () => {
  function openColumnsPopover() {
    fireEvent.click(screen.getByRole("button", { name: "Columns" }));
  }

  it("a column without `hint` renders no badge", () => {
    render(<ResourceListClient config={baseConfig({})} />);
    openColumnsPopover();
    expect(screen.queryByTitle("Requires a ports join")).not.toBeInTheDocument();
  });

  it("a column with `hint` set renders the badge with the correct label and title", () => {
    render(
      <ResourceListClient
        config={baseConfig({
          columns: [
            { key: "name", header: "Name", colClass: "locked", cell: (r) => r.name },
            {
              key: "interfaces",
              header: "Interfaces",
              colClass: "optional",
              cell: () => null,
              hint: { label: "join", title: "Requires a ports join" },
            },
          ],
        })}
      />,
    );
    openColumnsPopover();
    const badge = screen.getByTitle("Requires a ports join");
    expect(badge).toBeInTheDocument();
    expect(badge).toHaveTextContent("join");
  });
});
