import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  DetailLoadError,
  DetailNotFound,
  DetailSections,
  DetailSkeleton,
  type DetailSection,
} from "./detail-chrome";

describe("DetailSkeleton — shapes", () => {
  it("default shape: 8 spec rows, 3 sections, narrow line present", () => {
    const { container } = render(<DetailSkeleton />);
    expect(container.querySelectorAll('[class*="skelSpecCard"] > div').length).toBe(8);
    const sectionCards = container.querySelectorAll('[class*="skelSectionCard"]');
    expect(sectionCards.length).toBe(3);
    sectionCards.forEach((card) => {
      expect(card.querySelector('[class*="skLineNarrow"]')).not.toBeNull();
    });
  });

  it("no-narrow-line shape: 8 spec rows, 3 sections, no narrow line", () => {
    const { container } = render(<DetailSkeleton specRows={8} sections={3} withNarrowLine={false} />);
    const sectionCards = container.querySelectorAll('[class*="skelSectionCard"]');
    expect(sectionCards.length).toBe(3);
    sectionCards.forEach((card) => {
      expect(card.querySelector('[class*="skLineFull"]')).not.toBeNull();
      expect(card.querySelector('[class*="skLineWide"]')).not.toBeNull();
      expect(card.querySelector('[class*="skLineNarrow"]')).toBeNull();
    });
  });

  it("sectionless shape: 6 spec rows, 0 sections", () => {
    const { container } = render(<DetailSkeleton specRows={6} sections={0} />);
    expect(container.querySelectorAll('[class*="skelSpecCard"] > div').length).toBe(6);
    expect(container.querySelectorAll('[class*="skelSectionCard"]').length).toBe(0);
  });

  it("custom shape (sections:2, withNarrowLine:false)", () => {
    const { container } = render(<DetailSkeleton sections={2} withNarrowLine={false} />);
    const sectionCards = container.querySelectorAll('[class*="skelSectionCard"]');
    expect(sectionCards.length).toBe(2);
    sectionCards.forEach((card) => {
      expect(card.querySelector('[class*="skLineNarrow"]')).toBeNull();
    });
  });

  it("renders the skelHeaderRow icon/title/status skeleton pieces", () => {
    const { container } = render(<DetailSkeleton />);
    const headerRow = container.querySelector('[class*="skelHeaderRow"]') as HTMLElement;
    expect(headerRow.querySelector('[class*="skIconBox"]')).not.toBeNull();
    expect(headerRow.querySelector('[class*="skTitle"]')).not.toBeNull();
    expect(headerRow.querySelector('[class*="skStatus"]')).not.toBeNull();
  });

  it("default leafAs: spec-row and section-line leaves are DIV", () => {
    const { container } = render(<DetailSkeleton specRows={1} sections={1} />);
    const specCard = container.querySelector('[class*="skelSpecCard"]') as HTMLElement;
    specCard.querySelectorAll('[class*="skLabel"], [class*="skValue"]').forEach((leaf) => {
      expect(leaf.tagName).toBe("DIV");
    });
    const sectionCard = container.querySelector('[class*="skelSectionCard"]') as HTMLElement;
    sectionCard
      .querySelectorAll('[class*="skSecTitle"], [class*="skLineFull"], [class*="skLineWide"], [class*="skLineNarrow"]')
      .forEach((leaf) => {
        expect(leaf.tagName).toBe("DIV");
      });
  });

  it("leafAs='span': spec-row and section-line leaves are SPAN, header-row leaves stay SPAN too", () => {
    const { container } = render(<DetailSkeleton specRows={1} sections={1} leafAs="span" />);
    const specCard = container.querySelector('[class*="skelSpecCard"]') as HTMLElement;
    specCard.querySelectorAll('[class*="skLabel"], [class*="skValue"]').forEach((leaf) => {
      expect(leaf.tagName).toBe("SPAN");
    });
    const sectionCard = container.querySelector('[class*="skelSectionCard"]') as HTMLElement;
    sectionCard
      .querySelectorAll('[class*="skSecTitle"], [class*="skLineFull"], [class*="skLineWide"], [class*="skLineNarrow"]')
      .forEach((leaf) => {
        expect(leaf.tagName).toBe("SPAN");
      });
    const headerRow = container.querySelector('[class*="skelHeaderRow"]') as HTMLElement;
    expect(headerRow.querySelector('[class*="skIconBox"]')?.tagName).toBe("SPAN");
    expect(headerRow.querySelector('[class*="skTitle"]')?.tagName).toBe("SPAN");
    expect(headerRow.querySelector('[class*="skStatus"]')?.tagName).toBe("SPAN");
  });
});

describe("DetailNotFound — caller copy", () => {
  it("renders title/body/backLabel verbatim and the question glyph shell", () => {
    const onBack = vi.fn();
    const { container } = render(
      <DetailNotFound
        title="Instance not found"
        body="No instance with this ID exists in the current project. It may have been deleted, or you may be in the wrong project or region."
        backLabel="Back to Instances"
        onBack={onBack}
      />,
    );
    const root = container.firstElementChild as HTMLElement;
    expect(root.className).toContain("notFound");
    expect(screen.getByRole("heading", { level: 2, name: "Instance not found" }).className).toContain("notFoundTitle");
    expect(screen.getByText(/No instance with this ID exists/).className).toContain("notFoundText");
    const btn = screen.getByRole("button", { name: "Back to Instances" });
    expect(btn).toBeTruthy();
  });

  it("calls onBack when the back button is clicked", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    const onBack = vi.fn();
    render(<DetailNotFound title="t" body="b" backLabel="Back" onBack={onBack} />);
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("different caller copy renders verbatim", () => {
    render(
      <DetailNotFound
        title="Volume not found"
        body="No volume with this ID exists in the current project. It may have been deleted, or you may be in the wrong project or region."
        backLabel="Back to Volumes"
        onBack={() => {}}
      />,
    );
    expect(screen.getByText("Volume not found")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back to Volumes" })).toBeTruthy();
  });
});

describe("DetailLoadError — caller copy + retry/back actions", () => {
  it("renders title/body/backLabel verbatim and the alert glyph shell", () => {
    const { container } = render(
      <DetailLoadError
        title="Couldn’t load this instance"
        body="The compute service did not answer. Nothing was changed — retry, and if it keeps failing check the service status."
        backLabel="Back to Instances"
        onRetry={() => {}}
        onBack={() => {}}
      />,
    );
    const root = container.firstElementChild as HTMLElement;
    expect(root.className).toContain("notFound");
    expect(screen.getByRole("heading", { level: 2, name: "Couldn’t load this instance" }).className).toContain("notFoundTitle");
    expect(screen.getByText(/The compute service did not answer/).className).toContain("notFoundText");
  });

  it("renders both Retry and the caller's backLabel button, wired to their handlers", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    const onRetry = vi.fn();
    const onBack = vi.fn();
    render(
      <DetailLoadError title="t" body="b" backLabel="Back to Networks" onRetry={onRetry} onBack={onBack} />,
    );
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: "Back to Networks" }));
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("different caller copy renders verbatim (curly apostrophe preserved)", () => {
    render(
      <DetailLoadError
        title="Couldn’t load this router"
        body="The network service did not answer. Nothing was changed — retry, and if it keeps failing check the service status."
        backLabel="Back to Routers"
        onRetry={() => {}}
        onBack={() => {}}
      />,
    );
    expect(screen.getByText("Couldn’t load this router")).toBeTruthy();
  });

  it("one actions layout for every caller: notFoundActions carries the flex/gap utilities", () => {
    const { container } = render(
      <DetailLoadError title="t" body="b" backLabel="Back" onRetry={() => {}} onBack={() => {}} />,
    );
    const actionsRow = container.querySelector('[class*="notFoundActions"]') as HTMLElement;
    expect(actionsRow.className).toContain("notFoundActions");
    expect(actionsRow.className).toContain("flex");
    expect(actionsRow.className).toContain("items-center");
    expect(actionsRow.className).toContain("justify-center");
    expect(actionsRow.className).toContain("gap-[var(--space-3)]");
  });

  it("omits the fault-detail line when no `detail` is passed", () => {
    const { container } = render(
      <DetailLoadError title="t" body="b" backLabel="Back" onRetry={() => {}} onBack={() => {}} />,
    );
    expect(container.querySelector('[class*="loadErrorDetail"]')).toBeNull();
  });

  it("renders the curated fault line when `detail` is passed", () => {
    const { container } = render(
      <DetailLoadError
        title="Couldn’t load this image"
        body="b"
        backLabel="Back to Images"
        detail="The image service is unavailable."
        onRetry={() => {}}
        onBack={() => {}}
      />,
    );
    const line = container.querySelector('[class*="loadErrorDetail"]') as HTMLElement;
    expect(line).not.toBeNull();
    expect(line.textContent).toBe("The image service is unavailable.");
  });

  it("treats a blank `detail` as absent (no empty fault box)", () => {
    const { container } = render(
      <DetailLoadError title="t" body="b" backLabel="Back" detail="   " onRetry={() => {}} onBack={() => {}} />,
    );
    expect(container.querySelector('[class*="loadErrorDetail"]')).toBeNull();
  });
});

const SECTIONS: DetailSection[] = [
  { id: "overview", label: "Overview", icon: <svg data-testid="icon-overview" />, meta: "", body: <p>Overview body</p> },
  { id: "rules", label: "Rules", icon: <svg data-testid="icon-rules" />, meta: "3", body: <p>Rules body</p> },
];

describe("DetailSections — the accordion every detail screen renders through", () => {
  it("renders one trigger per section, with its icon and its meta", () => {
    render(<DetailSections sections={SECTIONS} open={[]} onOpenChange={() => {}} />);
    expect(screen.getByRole("button", { name: /Overview/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Rules/ })).toBeTruthy();
    expect(screen.getByTestId("icon-rules")).toBeTruthy();
    // The meta slot carries the count a closed section summarises itself by.
    expect(screen.getByText("3")).toBeTruthy();
  });

  it("gives every section the `#section-<id>` anchor a deep link scrolls to", () => {
    const { container } = render(
      <DetailSections sections={SECTIONS} open={[]} onOpenChange={() => {}} />,
    );
    expect(container.querySelector("#section-overview")).not.toBeNull();
    expect(container.querySelector("#section-rules")).not.toBeNull();
  });

  it("shows the body of an open section and not of a closed one", () => {
    render(<DetailSections sections={SECTIONS} open={["rules"]} onOpenChange={() => {}} />);
    expect(screen.getByText("Rules body")).toBeTruthy();
    expect(screen.queryByText("Overview body")).toBeNull();
  });

  it("reports every open section back to the caller, which owns that state", () => {
    const onOpenChange = vi.fn();
    render(<DetailSections sections={SECTIONS} open={["rules"]} onOpenChange={onOpenChange} />);
    fireEvent.click(screen.getByRole("button", { name: /Overview/ }));
    // type="multiple": opening one section does not close the other.
    expect(onOpenChange).toHaveBeenCalledWith(["rules", "overview"]);
  });
});
