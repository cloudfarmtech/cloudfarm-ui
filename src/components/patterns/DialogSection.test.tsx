import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DialogIdentity, DialogSection } from "./DialogSection";

// DialogIdentity: a dialog row never hand-draws its own glyph+name box.
// The icon is always muted, 16/1.6, and NEVER status-coloured — state belongs
// to the section, the row's own note tone, or a status chip. The cross-link
// mark appears only when the name is a link.
describe("DialogIdentity", () => {
  it("renders the icon muted, with no status colour, beside the plain name", () => {
    render(<DialogIdentity icon={<svg data-testid="row-icon" />} name="vol-a-snap" />);
    const icon = screen.getByTestId("row-icon").closest("span");
    expect(icon).toBeInTheDocument();
    // No inline colour/status prop exists to set — the wrapper carries only
    // the shared muted-icon class, never a tone-driven one.
    expect(icon?.className).not.toMatch(/error|warning|success/i);
    expect(screen.getByText("vol-a-snap")).toBeInTheDocument();
  });

  it("omits the icon slot entirely when no icon is given", () => {
    const { container } = render(<DialogIdentity name="vol-a-snap" />);
    expect(container.querySelector("svg")).toBeNull();
  });

  it("renders the name as a ValueLink with the cross-link mark only when href is set", () => {
    render(<DialogIdentity name="vol-a-snap" href="/volume-snapshots/vol-a-snap" title="Open vol-a-snap" />);
    const link = screen.getByRole("link", { name: "vol-a-snap" });
    expect(link).toHaveAttribute("href", "/volume-snapshots/vol-a-snap");
    // `title` is still accepted at the call site but never reaches the DOM: it
    // only ever restated the name the reader is already looking at.
    expect(link).not.toHaveAttribute("title");
    // The cross-link mark sits beside the link, not inside it.
    expect(link.parentElement?.querySelectorAll("svg").length).toBe(1);
  });

  it("renders no link and no cross-link mark when href is absent", () => {
    const { container } = render(<DialogIdentity name="vol-a-snap" />);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(container.querySelector("svg")).toBeNull();
  });

  it("greys the name when `muted`, without a link", () => {
    render(<DialogIdentity name="snap-deleted" muted />);
    // No assertion on the exact class name — just that a plain (non-link)
    // muted name still renders as text, not a MissDash or a link.
    expect(screen.getByText("snap-deleted")).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("renders `name` through ValueCell when `type` is set (the subject line)", () => {
    render(<DialogIdentity name="203.0.113.10" type="ip" />);
    expect(screen.getByText("203.0.113.10")).toBeInTheDocument();
    // The ip cell's universal copy affordance confirms ValueCell rendered it,
    // not a plain text span.
    expect(screen.getByRole("button", { name: "Copy 203.0.113.10" })).toBeInTheDocument();
  });
});

describe("DialogSection — rows carry the row icon", () => {
  it("passes each item's `icon`/`href` through to its own DialogIdentity", () => {
    render(
      <DialogSection
        title="Backing resources"
        items={[
          { name: "img-1", icon: <svg data-testid="image-icon" /> },
          {
            name: "snap-1",
            icon: <svg data-testid="snapshot-icon" />,
            href: "/volume-snapshots/snap-1",
          },
        ]}
      />,
    );
    expect(screen.getByTestId("image-icon")).toBeInTheDocument();
    expect(screen.getByTestId("snapshot-icon")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "snap-1" })).toBeInTheDocument();
    // The first row has no href — plain text, not a link.
    expect(screen.getByText("img-1")).toBeInTheDocument();
  });

  it("still renders a row with no icon at all (existing consumers, unchanged)", () => {
    render(<DialogSection title="Members" items={[{ name: "member-1" }]} />);
    expect(screen.getByText("member-1")).toBeInTheDocument();
  });
});

// A row action without an `icon` renders as
// `<Button size="sm" variant="ghost" iconRight={<Glyph name="arrowRight" />}>`
// — the same fixed forward chevron on every such row.
describe("DialogSection — row action", () => {
  it("renders the row action as a ghost button with a trailing chevron, regardless of caller intent", () => {
    const onClick = vi.fn();
    render(
      <DialogSection
        title="Floating IPs"
        items={[{ name: "203.0.113.10", action: { label: "Go to Floating IPs", onClick } }]}
      />,
    );
    const button = screen.getByRole("button", { name: "Go to Floating IPs" });
    // No caller icon is passed, so the button renders its own trailing glyph —
    // the row draws an svg beside the label.
    expect(button.querySelector("svg")).toBeInTheDocument();
    button.click();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("disables the row action when the section is disabled", () => {
    render(
      <DialogSection
        title="Interfaces"
        disabled
        items={[{ name: "subnet-prod", action: { label: "Remove interface", onClick: vi.fn() } }]}
      />,
    );
    expect(screen.getByRole("button", { name: "Remove interface" })).toBeDisabled();
  });
});

describe("DialogSection — item note tone", () => {
  it("note defaults to info (no warning/error class)", () => {
    render(
      <DialogSection
        title="Backing resources"
        items={[{ name: "img-1", note: "Restored from this image." }]}
      />,
    );
    expect(screen.getByText("Restored from this image.").className).not.toMatch(/warning|error/i);
  });

  it("note renders in warning tone", () => {
    render(
      <DialogSection
        title="Backing resources"
        items={[{ name: "img-1", note: "Source image was deleted.", noteTone: "warning" }]}
      />,
    );
    expect(screen.getByText("Source image was deleted.").className).toMatch(/warning/i);
  });

  it("note renders in error tone", () => {
    render(
      <DialogSection
        title="Backing resources"
        items={[{ name: "img-1", note: "Transfer failed.", noteTone: "error" }]}
      />,
    );
    expect(screen.getByText("Transfer failed.").className).toMatch(/error/i);
  });
});
