import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ListEmpty, ListError, ListLoading } from "./states";

/**
 * Every list-load failure names its resource and its owning OpenStack service;
 * there is no generic no-noun "Couldn't load this list" card. Every list config
 * renders this component — nothing redraws it locally.
 */
describe("ListError", () => {
  it("names the resource in the heading and the owning service in the body — never the generic no-noun card", () => {
    render(<ListError resourceLabel="networks" serviceLabel="networking" />);
    expect(screen.getByText("Couldn’t load networks")).toBeInTheDocument();
    expect(
      screen.getByText("The networking service is unavailable — retry in a moment."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Couldn’t load this list")).not.toBeInTheDocument();
    expect(screen.queryByText("Retry, or check that the service is reachable.")).not.toBeInTheDocument();
  });

  it("keeps an acronym intact in the resource label", () => {
    render(<ListError resourceLabel="floating IPs" serviceLabel="networking" />);
    expect(screen.getByText("Couldn’t load floating IPs")).toBeInTheDocument();
  });
});

/**
 * The shared-card contract (CONTRIBUTING.md, "Component boundary": screens
 * compose, they never fork a pattern's internals or redraw a shared component
 * locally).
 *
 * Both assertions below are the two ways a hand-rolled copy would drift:
 *
 *  1. NO wrapper. `.listError` draws its own danger border and translucent
 *     tint, so a `TableCard` around it would put an opaque white surface behind
 *     that tint and a second, neutral border outside the danger one; this
 *     component deliberately has none.
 *  2. The title is a real `<h2>`. A `<div>` would publish no heading to
 *     assistive technology at all.
 */
describe("ListError — the shared-card contract", () => {
  it("is the danger box itself, with nothing wrapping it", () => {
    const { container } = render(<ListError resourceLabel="networks" serviceLabel="networking" />);
    const heading = screen.getByRole("heading", { level: 2, name: "Couldn’t load networks" });
    // The box holding the heading IS the rendered root — no TableCard, no
    // surface, no second border between it and the page.
    expect(container.firstElementChild).toBe(heading.parentElement);
    expect(container.firstElementChild!.className).toContain("listError");
  });

  it("publishes the failure as a level-2 heading, not an unlabelled div", () => {
    render(<ListError resourceLabel="key pairs" serviceLabel="compute" />);
    expect(
      screen.getByRole("heading", { level: 2, name: "Couldn’t load key pairs" }),
    ).toBeInTheDocument();
  });
});

/**
 * The shared Empty-state Create CTA carries its own stroke rather than falling
 * through to the shared Icon default of 1.5.
 *
 * The geometry is 16 / 1.9 — the empty-state action every list route composes.
 * (The `plus` mark has other geometries elsewhere, but those are row actions,
 * chip adds and section adds, which are different controls.)
 */
describe("ListEmpty Create CTA — stroke width", () => {
  it("the Plus glyph carries strokeWidth 1.9, not the Icon default of 1.5", () => {
    render(
      <ListEmpty
        icon={<svg data-testid="resource-glyph" />}
        title="No networks yet"
        message="Create one to get started."
        createHref="/networks/new"
        createLabel="Create Network"
      />,
    );
    const cta = screen.getByRole("link", { name: /Create Network/ });
    const svg = cta.querySelector("svg");
    expect(svg).not.toBeNull();
    expect(svg!.getAttribute("stroke-width")).toBe("1.9");
    expect(svg!.getAttribute("width")).toBe("16");
  });
});

/**
 * ListEmpty owns the empty panel for every list in the product. The `empty` tone
 * requires the resource's own glyph, and the shared panel — not the caller —
 * owns the wrapper that positions and tints it. Asserted once here, on the
 * shared pattern, rather than on each of its consumers.
 */
describe("ListEmpty — the shared empty panel owns the glyph wrapper", () => {
  it("renders the caller's glyph inside the panel's own icon wrapper, above the title", () => {
    render(
      <ListEmpty
        icon={<svg data-testid="resource-glyph" />}
        title="No ports yet"
        message="Create a port to reserve an address."
        createLabel="Create Port"
        onClick={() => {}}
      />,
    );
    const glyph = screen.getByTestId("resource-glyph");
    const wrapper = glyph.parentElement!;
    // The wrapper is supplied by ListEmpty itself, so no consumer needs — or is
    // allowed — a screen-local icon-wrapper class of its own.
    expect(wrapper.tagName).toBe("SPAN");
    expect(wrapper.className).not.toBe("");
    const panel = wrapper.parentElement!;
    expect(panel).toContainElement(screen.getByText("No ports yet"));
    expect(panel.firstElementChild).toBe(wrapper);
  });
});

/**
 * The shared ListError (the default `renderError` for every
 * ResourceListClient-driven list) carries the danger-card look: a circle
 * alertState mark above the heading, and an outline Retry button with the
 * refresh mark — not a bare heading/message/secondary-button state.
 */
describe("ListError — danger-card glyph and Retry button", () => {
  it("renders the alertState state glyph above the heading", () => {
    render(<ListError resourceLabel="networks" serviceLabel="networking" />);
    const heading = screen.getByText("Couldn’t load networks");
    const card = heading.parentElement!;
    const svg = card.querySelector("svg");
    expect(svg).not.toBeNull();
    expect(svg!.getAttribute("stroke-width")).toBe("1.6");
    expect(svg!.getAttribute("height")).toBe("30");
  });

  it("Retry is an outline button with the refresh mark at 15/1.7", () => {
    render(<ListError resourceLabel="networks" serviceLabel="networking" />);
    const retry = screen.getByRole("button", { name: "Retry" });
    // outline: "border border-input bg-transparent ..."; secondary additionally
    // carries "bg-card" + a shadow — bg-transparent alone tells them apart.
    expect(retry.className).toContain("bg-transparent");
    expect(retry.className).not.toContain("bg-card");
    const svg = retry.querySelector("svg");
    expect(svg).not.toBeNull();
    expect(svg!.getAttribute("width")).toBe("15");
    expect(svg!.getAttribute("stroke-width")).toBe("1.7");
  });
});

/**
 * The shared `ListLoading` skeleton supports three per-caller capabilities: a
 * header vertical padding, a row width that alternates by row index, and a
 * right-aligned trailing column. All three default to the plain list behaviour
 * when omitted.
 */
describe("ListLoading — header padding, per-row width and trailing alignment", () => {
  it("applies headerPaddingY as an inline override, and leaves the header's own padding to CSS when omitted", () => {
    const { container, rerender } = render(
      <ListLoading rows={1} columns={[{ headerWidth: 100, rowWidth: "50%" }]} headerPaddingY={13} />,
    );
    const header = container.querySelector("[class*='skeletonHeader']") as HTMLElement;
    expect(header.style.paddingTop).toBe("13px");
    expect(header.style.paddingBottom).toBe("13px");

    rerender(<ListLoading rows={1} columns={[{ headerWidth: 100, rowWidth: "50%" }]} />);
    const defaultHeader = container.querySelector("[class*='skeletonHeader']") as HTMLElement;
    expect(defaultHeader.style.paddingTop).toBe("");
  });

  it("resolves a function rowWidth per row index instead of repeating one value", () => {
    const { container } = render(
      <ListLoading
        rows={2}
        columns={[{ headerWidth: 100, rowWidth: (row) => (row % 2 ? "52%" : "38%") }]}
      />,
    );
    const rows = container.querySelectorAll("[class*='skeletonRow']");
    expect(rows).toHaveLength(2);
    expect((rows[0].firstChild!.firstChild as HTMLElement).style.width).toBe("38%");
    expect((rows[1].firstChild!.firstChild as HTMLElement).style.width).toBe("52%");
  });

  it("right-aligns a column marked align: end", () => {
    const { container } = render(
      <ListLoading rows={1} columns={[{ headerWidth: 60, rowWidth: 56, align: "end" }]} />,
    );
    const row = container.querySelector("[class*='skeletonRow']") as HTMLElement;
    const cell = row.firstChild as HTMLElement;
    expect(cell.style.justifyContent).toBe("flex-end");
  });
});
