/**
 * cells.namecell.test.tsx — every list-table resource-name link uses ONE treatment: Sans 14
 * (--fs-value) / --fw-link (500) / --text-link, underline revealed on hover; not a 600-weight
 * `--color-primary` + border-bottom-hover recipe.
 *
 * That treatment is the shared `.cf-resource-link` class (`src/styles/resource-link.css`)
 * that `ResourceNameLink` puts on every list-table name link. So the assertions here pin the
 * CLASS, not colour and hover utilities — a colour assertion in a unit test could only ever
 * re-state the utility string anyway, while the class is what actually makes every screen
 * agree. The rendered result of the recipe (transparent underline at rest, `currentColor` and
 * `--color-primary-hover` on hover, underline + ring on focus) needs a real engine and is
 * pinned by `e2e/resource-link-hover.spec.ts`.
 *
 * `NameCell` (servers list) and `SourceInstanceCell`'s resolved branch (instance snapshots
 * list) both take the SAME shared recipe.
 */
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";

import { NameCell, SourceInstanceCell, SourceRefCell } from "./cells";
import type { VmRow } from "./resource-config";

function vmRow(over: Partial<VmRow> = {}): VmRow {
  return {
    id: "srv-1",
    name: "web-prod-01",
    locked: false,
    ...over,
  } as VmRow;
}

describe("NameCell (servers list) — the shared named-link recipe", () => {
  it("uses --fw-link (500), not a 600-weight local recipe", () => {
    render(<NameCell row={vmRow()} />);
    const link = screen.getByRole("link", { name: "web-prod-01" });
    expect(link.className).toMatch(/font-medium/);
    expect(link.className).not.toMatch(/font-semibold/);
  });

  it("wears the shared link class, not a local colour utility of its own", () => {
    render(<NameCell row={vmRow()} />);
    const link = screen.getByRole("link", { name: "web-prod-01" });
    expect(link.className).toContain("cf-resource-link");
    expect(link.className).not.toContain("text-[var(--text-link)]");
    expect(link.className).not.toContain("text-[var(--color-primary)]");
  });

  it("leaves hover to the shared class — no local hover utility, no border-bottom trick", () => {
    render(<NameCell row={vmRow()} />);
    const link = screen.getByRole("link", { name: "web-prod-01" });
    expect(link.className).not.toMatch(/hover:underline/);
    expect(link.className).not.toMatch(/border-b|hover:border/);
  });

  // The browser's own tooltip repeated the name the reader was already looking
  // at, on every row, and no keyboard could reach it. The name IS the
  // accessible name; a truncated one reveals through the shared clip tooltip.
  it("carries no native title — the link's own text is its accessible name", () => {
    render(<NameCell row={vmRow()} />);
    const link = screen.getByRole("link", { name: "web-prod-01" });
    expect(link).not.toHaveAttribute("title");
  });
});

describe("SourceInstanceCell (instance snapshots list) — same recipe on the resolved branch", () => {
  it("uses --fw-link and the shared link class for a resolved source instance", () => {
    render(<SourceInstanceCell row={{ sourceInstanceId: "srv-9", sourceInstanceName: "web-01" }} />);
    const link = screen.getByRole("link", { name: "web-01" });
    expect(link.className).toMatch(/font-medium/);
    expect(link.className).toContain("cf-resource-link");
    expect(link).not.toHaveAttribute("title");
  });
});

/* -------------------------------------------------------------------------- *
 * SourceRefCell — name, or the id when the name is empty. Never both.
 * -------------------------------------------------------------------------- */

describe("SourceRefCell — one reference, one spelling", () => {
  it("shows the NAME as the shared named link when it resolved", () => {
    render(
      <SourceRefCell id="vol-1" name="web-data" href="/volumes/vol-1" kind="volume" />,
    );
    const link = screen.getByRole("link", { name: "web-data" });
    expect(link).toHaveAttribute("href", "/volumes/vol-1");
    expect(link.className).toMatch(/font-medium/);
    expect(link.className).toContain("cf-resource-link");
    // The id is the fallback, not a companion to the name.
    expect(screen.queryByText("vol-1")).toBeNull();
  });

  it("shows the ID in the shared table mono treatment when the name is empty", () => {
    render(<SourceRefCell id="vol-2" name={null} href="/volumes/vol-2" kind="volume" />);
    const cell = screen.getByText("vol-2");
    expect(cell.className).toMatch(/font-mono/);
    // The table mono size, not --fs-xs.
    expect(cell.className).toContain("text-[length:var(--fs-sm)]");
    expect(cell.className).not.toContain("--fs-xs");
    expect(cell.className).toContain("text-[var(--text-muted)]");
    // Not a link: an unresolved reference has nowhere honest to lead.
    expect(screen.queryByRole("link")).toBeNull();
  });

  // The em-dash is the EMPTY-value marker. Printing it in front of an id said
  // "no value" and then showed one.
  it("never prefixes the id with the empty-value dash", () => {
    const { container } = render(
      <SourceRefCell id="vol-3" name="" href="/volumes/vol-3" kind="volume" />,
    );
    expect(container.textContent).toBe("vol-3");
  });
});

describe("SourceInstanceCell — the same rule, plus the one genuinely empty case", () => {
  it("shows the raw id alone when the name did not resolve", () => {
    const { container } = render(
      <SourceInstanceCell row={{ sourceInstanceId: "srv-gone", sourceInstanceName: null }} />,
    );
    expect(container.textContent).toBe("srv-gone");
    expect(screen.getByText("srv-gone").className).toMatch(/font-mono/);
  });

  // A boot-from-volume snapshot records NO source instance at all — there is no
  // id to fall back to, so this one really is empty and keeps the dash.
  it("keeps the em-dash when there is no source instance at all", () => {
    const { container } = render(
      <SourceInstanceCell row={{ sourceInstanceId: null, sourceInstanceName: null }} />,
    );
    expect(container.textContent).toBe("\u2014");
  });
});
