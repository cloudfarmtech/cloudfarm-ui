import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { Breadcrumb } from "./breadcrumb";

/**
 * The shared-pattern contract test for Breadcrumb. Per the risk matrix a shared
 * pattern is covered once here rather than re-asserted by every consumer.
 *
 * What is worth pinning: the last crumb is never a link (it is where you already
 * are), the middle collapses without ever hiding the root or the tail, and a
 * crumb with a handler but no href does not navigate.
 */

const TRAIL = [
  { label: "/", href: "/buckets/photos" },
  { label: "2026", href: "/buckets/photos?prefix=2026/" },
  { label: "08", href: "/buckets/photos?prefix=2026/08/" },
  { label: "raw" },
];

describe("Breadcrumb", () => {
  it("renders every crumb in order", () => {
    render(<Breadcrumb items={TRAIL} />);
    const nav = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(nav).toHaveTextContent("/");
    expect(nav).toHaveTextContent("2026");
    expect(nav).toHaveTextContent("raw");
  });

  // The current surface is where you already are — a link to it is a lie.
  it("never renders the last crumb as a link, and marks it as current", () => {
    render(<Breadcrumb items={TRAIL} />);
    expect(screen.queryByRole("link", { name: "raw" })).toBeNull();
    expect(screen.getByText("raw")).toHaveAttribute("aria-current", "page");
  });

  it("renders ancestors as real links", () => {
    render(<Breadcrumb items={TRAIL} />);
    expect(screen.getByRole("link", { name: "2026" })).toHaveAttribute(
      "href",
      "/buckets/photos?prefix=2026/",
    );
  });

  it("leaves a short trail uncollapsed", () => {
    render(<Breadcrumb items={TRAIL} maxItems={4} />);
    expect(screen.queryByText("…")).toBeNull();
  });

  // The root and the last two are the crumbs an operator navigates by, so the
  // collapse always eats the middle.
  it("collapses the middle, keeping the root and the last two", () => {
    const long = [
      { label: "/", href: "/a" },
      { label: "one", href: "/b" },
      { label: "two", href: "/c" },
      { label: "three", href: "/d" },
      { label: "four" },
    ];
    render(<Breadcrumb items={long} maxItems={4} />);

    expect(screen.getByText("…")).toBeInTheDocument();
    expect(screen.getByText("/")).toBeInTheDocument();
    expect(screen.getByText("three")).toBeInTheDocument();
    expect(screen.getByText("four")).toBeInTheDocument();
    // The eaten ones are gone from the trail, but named in the ellipsis title.
    expect(screen.queryByText("one")).toBeNull();
    expect(screen.getByText("…")).toHaveAttribute("title", "one / two");
  });

  it("does not navigate for a handler-only crumb", async () => {
    const onClick = vi.fn((e: React.MouseEvent) => e);
    render(
      <Breadcrumb
        items={[{ label: "root", onClick }, { label: "here" }]}
      />,
    );

    const link = screen.getByRole("link", { name: "root" });
    expect(link).toHaveAttribute("href", "#");
    await userEvent.click(link);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick.mock.calls[0][0].defaultPrevented).toBe(true);
  });

  it("renders a trailing slot after the current crumb", () => {
    render(<Breadcrumb items={TRAIL} trailing={<span>marker</span>} />);
    expect(screen.getByText("marker")).toBeInTheDocument();
  });

  it("takes an aria-label override", () => {
    render(<Breadcrumb items={TRAIL} aria-label="Folder path" />);
    expect(screen.getByRole("navigation", { name: "Folder path" })).toBeInTheDocument();
  });
});
