/**
 * ResourceNameLink / the shared resource-link recipe — ONE contract test for
 * the behaviour every list-table name cell shares, per CONTRIBUTING.md,
 * "Verification" (shared pattern behaviour → one pattern contract test, not one
 * per consumer). The screens that mount it are covered by their own suites;
 * what is pinned here is the recipe itself:
 *
 *   1. the shared `.cf-resource-link` class, never a per-screen colour utility
 *   2. no native `title` — the link's own text is its accessible name
 *   3. the clip tooltip appears ONLY when the name is really clipped
 *   4. `onClick` still stops propagation through the Tooltip trigger, so a
 *      name click never also fires the row's own handler
 *
 * The rendered result of the recipe (transparent underline at rest,
 * `currentColor` + `--color-primary-hover` on hover, underline and ring on
 * focus) needs a real engine and lives in `e2e/resource-link-hover.spec.ts` —
 * jsdom computes no cascade, so asserting it here would only re-state the CSS.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ResourceNameLink } from "./ResourceNameLink";

describe("ResourceNameLink — the shared list-table name recipe", () => {
  let roCallback: (() => void) | null = null;

  beforeEach(() => {
    roCallback = null;
    class StubResizeObserver {
      constructor(cb: () => void) {
        roCallback = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    // @ts-expect-error test stub — jsdom has no ResizeObserver
    global.ResizeObserver = StubResizeObserver;
  });

  function clip(el: HTMLElement, scrollWidth: number, clientWidth: number) {
    Object.defineProperty(el, "scrollWidth", { value: scrollWidth, configurable: true });
    Object.defineProperty(el, "clientWidth", { value: clientWidth, configurable: true });
    act(() => {
      roCallback?.();
    });
  }

  it("wears the shared class and carries no native title", () => {
    render(<ResourceNameLink href="/servers/srv-1" name="web-prod-01" />);
    const link = screen.getByRole("link", { name: "web-prod-01" });
    expect(link).toHaveAttribute("href", "/servers/srv-1");
    expect(link.className).toContain("cf-resource-link");
    expect(link).not.toHaveAttribute("title");
    // The name IS the accessible name; an aria-label here would override
    // perfectly good content for no gain.
    expect(link).not.toHaveAttribute("aria-label");
  });

  it("stays an inert link — no tooltip trigger — while the name fits its column", () => {
    render(<ResourceNameLink href="/servers/srv-1" name="web-prod-01" />);
    const link = screen.getByRole("link", { name: "web-prod-01" });
    clip(link, 100, 100);
    expect(link).not.toHaveAttribute("data-state", "delayed-open");
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("reveals the full name through the shared tooltip once the cell is actually too narrow", async () => {
    const user = userEvent.setup();
    render(
      <ResourceNameLink href="/servers/srv-1" name="a-very-long-instance-name-that-clips" />,
    );
    const link = screen.getByRole("link", { name: "a-very-long-instance-name-that-clips" });
    clip(link, 300, 100);
    await user.hover(link);
    expect(await screen.findAllByText("a-very-long-instance-name-that-clips")).not.toHaveLength(0);
    expect(await screen.findByRole("tooltip")).toBeInTheDocument();
  });

  // Every list on which a row is itself clickable passes this. If the Tooltip
  // trigger swallowed it, following a name would ALSO fire the row's handler —
  // opening the detail page and a dialog at once.
  it("still stops propagation on click, through the tooltip trigger", async () => {
    const user = userEvent.setup();
    const onRowClick = vi.fn();
    render(
      <div onClick={onRowClick}>
        <ResourceNameLink
          href="/servers/srv-1"
          name="web-prod-01"
          onClick={(e) => e.preventDefault()}
        />
      </div>,
    );
    await user.click(screen.getByRole("link", { name: "web-prod-01" }));
    expect(onRowClick).toHaveBeenCalled();

    onRowClick.mockClear();
    render(
      <div onClick={onRowClick}>
        <ResourceNameLink
          href="/servers/srv-2"
          name="web-prod-02"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        />
      </div>,
    );
    await user.click(screen.getByRole("link", { name: "web-prod-02" }));
    expect(onRowClick).not.toHaveBeenCalled();
  });

  // The two cells in the product whose visible text is a SHORTENING of the real
  // value (an unnamed port, a nameless secret) state the accessible name, since
  // their content can no longer serve as it.
  it("states an accessible name when the rendered text is a shortening of the value", () => {
    render(
      <ResourceNameLink
        href="/key-manager/abc-123-def"
        name="abc-123-def"
        ariaLabel="Open secret abc-123-def"
      >
        abc…def
      </ResourceNameLink>,
    );
    const link = screen.getByRole("link", { name: "Open secret abc-123-def" });
    expect(link).toHaveTextContent("abc…def");
    expect(link).not.toHaveAttribute("title");
  });
});
