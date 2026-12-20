import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { IconButton } from "./icon-button";

const POINTER_DOWN = {
  pointerId: 1,
  pointerType: "mouse",
  isPrimary: true,
  button: 0,
  buttons: 1,
} as const;
const POINTER_UP = { ...POINTER_DOWN, buttons: 0 };

describe("IconButton", () => {
  it("renders a native button carrying the accessible name as aria-label", () => {
    const { getByRole } = render(
      <IconButton label="Close">
        <span aria-hidden="true">×</span>
      </IconButton>,
    );
    expect(getByRole("button", { name: "Close" }).getAttribute("type")).toBe("button");
  });

  it("still fires onClick and passes through disabled", () => {
    const onClick = vi.fn();
    const { getByRole, rerender } = render(
      <IconButton label="Close" onClick={onClick}>
        <span aria-hidden="true">×</span>
      </IconButton>,
    );
    fireEvent.click(getByRole("button"));
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(
      <IconButton label="Close" onClick={onClick} disabled>
        <span aria-hidden="true">×</span>
      </IconButton>,
    );
    expect(getByRole("button").hasAttribute("disabled")).toBe(true);
  });

  it("keeps each variant's active: background alongside its hover: background", () => {
    const { getByRole } = render(
      <IconButton label="Close" variant="solid">
        <span aria-hidden="true">×</span>
      </IconButton>,
    );
    expect(getByRole("button").className).toContain("active:enabled:bg-primary");
  });

  it("applies the compact scale-only press feedback while held, with no y nudge", async () => {
    const { getByRole } = render(
      <IconButton label="Close">
        <span aria-hidden="true">×</span>
      </IconButton>,
    );
    const btn = getByRole("button");

    fireEvent.pointerDown(btn, POINTER_DOWN);
    await waitFor(() => expect(btn.style.transform).toContain("scale(0.96)"));
    expect(btn.style.transform).not.toContain("translateY");

    fireEvent.pointerUp(btn, POINTER_UP);
    await waitFor(() => expect(btn.style.transform).not.toContain("0.96"));
  });

  it("does not animate a disabled icon button on press", async () => {
    const { getByRole } = render(
      <IconButton label="Close" disabled>
        <span aria-hidden="true">×</span>
      </IconButton>,
    );
    const btn = getByRole("button");

    fireEvent.pointerDown(btn, POINTER_DOWN);
    await new Promise((r) => setTimeout(r, 50));
    expect(btn.getAttribute("style") ?? "").not.toContain("scale");
  });

  /* ---- tone -----------------------------------------------------------
     The destructive row-action tone lives HERE, not at the call sites that use
     it, so this is the one contract test for it (CONTRIBUTING.md,
     "Verification": one pattern contract test, not one per consumer). */
  describe("tone", () => {
    const icon = <span aria-hidden="true">×</span>;

    it("is neutral by default — no danger ink, no danger wash", () => {
      const { getByRole } = render(<IconButton label="Delete">{icon}</IconButton>);
      expect(getByRole("button").className).not.toContain("--color-danger-icon");
    });

    it('tone="danger" paints the glyph and resolves to the strong ink on a tinted hover', () => {
      const { getByRole } = render(
        <IconButton label="Delete" tone="danger">
          {icon}
        </IconButton>,
      );
      const cls = getByRole("button").className;
      expect(cls).toContain("text-[var(--color-danger-icon)]");
      expect(cls).toContain("hover:enabled:bg-[var(--color-danger-tint)]");
      expect(cls).toContain("hover:enabled:text-[var(--color-danger-strong)]");
    });

    it("keeps geometry and size untouched — the same object in a different register", () => {
      const neutral = render(<IconButton label="Delete" size="sm">{icon}</IconButton>).container
        .querySelector("button")!;
      const danger = render(
        <IconButton label="Delete" size="sm" tone="danger">
          {icon}
        </IconButton>,
      ).container.querySelector("button")!;
      for (const geometry of ["h-9", "w-9", "rounded-[var(--radius-md)]"]) {
        expect(neutral.className).toContain(geometry);
        expect(danger.className).toContain(geometry);
      }
    });

    it("a DISABLED destructive action stays neutral — disabled already dims it, and red would advertise an action that cannot run", () => {
      const { getByRole } = render(
        <IconButton label="Delete" tone="danger" disabled>
          {icon}
        </IconButton>,
      );
      const cls = getByRole("button").className;
      expect(cls).not.toContain("text-[var(--color-danger-icon)]");
      expect(cls).not.toContain("hover:enabled:bg-[var(--color-danger-tint)]");
    });

    it('variant="solid" ignores tone — the destructive FILLED affordance is Button variant="danger"', () => {
      const { getByRole } = render(
        <IconButton label="Delete" variant="solid" tone="danger">
          {icon}
        </IconButton>,
      );
      expect(getByRole("button").className).not.toContain("text-[var(--color-danger-icon)]");
    });
  });
});

describe("IconButton — reason", () => {
  const REASON = "A running backup can’t be deleted";
  const glyph = <span aria-hidden="true">×</span>;

  it("reason: aria-disabled, label is the name, reason the description", async () => {
    const user = userEvent.setup();
    render(
      <IconButton label="Delete backup" reason={REASON} title="Native tip" disabled>
        {glyph}
      </IconButton>,
    );
    const btn = screen.getByRole("button");

    expect(btn).toHaveAttribute("aria-disabled", "true");
    expect(btn).not.toHaveAttribute("disabled");
    expect(btn).not.toHaveAttribute("title");
    expect(btn).toHaveAccessibleName("Delete backup");
    expect(btn).toHaveAccessibleDescription(REASON);
    await user.tab();
    expect(btn).toHaveFocus();
  });

  it("reason swallows click, Enter and Space", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <IconButton label="Delete backup" reason={REASON} onClick={onClick}>
        {glyph}
      </IconButton>,
    );

    await user.click(screen.getByRole("button"));
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    expect(onClick).not.toHaveBeenCalled();
  });

  it("a reasoned destructive action stays neutral", () => {
    render(
      <IconButton label="Delete backup" tone="danger" reason={REASON}>
        {glyph}
      </IconButton>,
    );
    const cls = screen.getByRole("button").className;

    expect(cls).not.toContain("text-[var(--color-danger-icon)]");
    expect(cls).toContain("aria-disabled:opacity-50");
  });

  it("shows the reason in a tooltip on focus", async () => {
    const user = userEvent.setup();
    render(
      <IconButton label="Delete backup" reason={REASON}>
        {glyph}
      </IconButton>,
    );

    await user.tab();
    expect(await screen.findByRole("tooltip")).toHaveTextContent(REASON);
  });

  it("an empty reason renders an enabled button", () => {
    render(
      <IconButton label="Delete backup" tone="danger" reason="">
        {glyph}
      </IconButton>,
    );
    const btn = screen.getByRole("button");

    expect(btn).not.toHaveAttribute("aria-disabled");
    expect(btn.className).toContain("text-[var(--color-danger-icon)]");
  });
});
