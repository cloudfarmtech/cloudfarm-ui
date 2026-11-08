import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Checkbox } from "./checkbox";

describe("Checkbox — readOnly vs disabled", () => {
  it("stays focusable (not disabled) and announces aria-readonly when readOnly", () => {
    render(<Checkbox checked readOnly aria-label="readonly-checkbox" />);
    const checkbox = screen.getByRole("checkbox", { name: "readonly-checkbox" });
    expect(checkbox).not.toBeDisabled();
    expect(checkbox).toHaveAttribute("aria-readonly", "true");
  });

  it("does not call onCheckedChange when clicked while readOnly", async () => {
    const user = userEvent.setup();
    const onCheckedChange = vi.fn();
    render(
      <Checkbox
        checked
        readOnly
        onCheckedChange={onCheckedChange}
        aria-label="readonly-checkbox"
      />,
    );
    await user.click(screen.getByRole("checkbox", { name: "readonly-checkbox" }));
    expect(onCheckedChange).not.toHaveBeenCalled();
  });

  it("still calls onCheckedChange when clicked and neither disabled nor readOnly", async () => {
    const user = userEvent.setup();
    const onCheckedChange = vi.fn();
    render(
      <Checkbox
        checked={false}
        onCheckedChange={onCheckedChange}
        aria-label="editable-checkbox"
      />,
    );
    await user.click(screen.getByRole("checkbox", { name: "editable-checkbox" }));
    expect(onCheckedChange).toHaveBeenCalledWith(true);
  });

  it("does not mute the checked fill color when readOnly (state must stay legible)", () => {
    render(<Checkbox checked readOnly aria-label="readonly-checkbox" />);
    const checkbox = screen.getByRole("checkbox", { name: "readonly-checkbox" });
    expect(checkbox.className).toContain("bg-[var(--color-info)]");
    expect(checkbox.className).not.toContain("bg-[var(--color-surface-muted)]");
  });

  it("renders disabled with the dimmed opacity ramp, distinct from readOnly", () => {
    render(<Checkbox disabled aria-label="disabled-checkbox" />);
    const checkbox = screen.getByRole("checkbox", { name: "disabled-checkbox" });
    expect(checkbox).toBeDisabled();
    expect(checkbox.className).toContain("disabled:opacity-50");
  });
});

/* -------------------------------------------------------------------------- *
 * size — exactly two, and the mark scales with the box
 * -------------------------------------------------------------------------- */

describe("Checkbox size", () => {
  it("defaults to the control's own 20 box", () => {
    render(<Checkbox checked aria-label="a" />);
    const box = screen.getByRole("checkbox");
    expect(box.className).toContain("size-5");
    expect(box.className).not.toContain("size-4");
  });

  // Tables only — a row is a dense line of 13px text and the 20 box outweighs
  // it.
  it("takes the 16 box on size='sm'", () => {
    render(<Checkbox checked size="sm" aria-label="b" />);
    const box = screen.getByRole("checkbox");
    expect(box.className).toContain("size-4");
    expect(box.className).not.toContain("size-5");
  });

  // A 12 tick inside a 16 box would sit ~1px off each edge. The two sizes are
  // one control at two scales, not one glyph squeezed into a smaller square.
  it("scales the tick with the box", () => {
    const { container: md } = render(<Checkbox checked aria-label="c" />);
    expect(md.querySelector("svg")).toHaveAttribute("width", "12");

    const { container: sm } = render(<Checkbox checked size="sm" aria-label="d" />);
    expect(sm.querySelector("svg")).toHaveAttribute("width", "10");
  });

  it("scales the indeterminate bar with the box", () => {
    const { container: md } = render(<Checkbox indeterminate aria-label="e" />);
    expect(md.querySelector("span")?.className).toContain("w-2");

    const { container: sm } = render(<Checkbox indeterminate size="sm" aria-label="f" />);
    expect(sm.querySelector("span")?.className).toContain("w-1.5");
  });
});
