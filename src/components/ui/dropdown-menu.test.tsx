import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "./dropdown-menu";

/**
 * The row and its glyph are ONE visual unit. If the icon wrapper were pinned to
 * `--text-muted` while the red arrived through a caller's `className`, a Delete
 * row would read half grey and half red on every screen whose author did not
 * also hand-patch the glyph. These assertions pin both halves together, at the
 * pattern rather than once per consumer.
 */
function openMenu(icon = <svg data-testid="glyph" />, props = {}) {
  return render(
    <DropdownMenu>
      <DropdownMenuTrigger>More</DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem icon={icon} {...props}>
          Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>,
  );
}

const iconWrapper = () => screen.getByTestId("glyph").parentElement!;

describe("DropdownMenuItem — destructive rows", () => {
  it("a danger row carries the destructive red on the LABEL and the ICON alike", async () => {
    const user = userEvent.setup();
    openMenu(<svg data-testid="glyph" />, { danger: true });
    await user.click(screen.getByRole("button", { name: "More" }));

    const row = screen.getByRole("menuitem");
    expect(row.className).toContain("text-[var(--color-danger)]");
    // `text-current` is the whole mechanism: the glyph inherits the row's colour
    // instead of pinning one of its own.
    expect(iconWrapper().className).toContain("text-current");
    expect(iconWrapper().className).not.toContain("--text-muted");
  });

  it("a danger row tints on hover AND on keyboard focus, not just the pointer path", async () => {
    const user = userEvent.setup();
    openMenu(<svg data-testid="glyph" />, { danger: true });
    await user.click(screen.getByRole("button", { name: "More" }));

    const row = screen.getByRole("menuitem");
    expect(row.className).toContain("hover:bg-[var(--color-danger-tint)]");
    expect(row.className).toContain("focus-visible:bg-[var(--color-danger-tint)]");
    // The neutral tints must be MERGED OUT, not merely outranked in the compiled
    // stylesheet — otherwise which fill wins depends on CSS source order.
    expect(row.className).not.toContain("hover:bg-muted");
    expect(row.className).not.toContain("focus-visible:bg-muted");
    expect(row.className).not.toContain("text-foreground");
  });

  it("disabled outranks danger — an unavailable Delete is grey on both halves, never red", async () => {
    const user = userEvent.setup();
    openMenu(<svg data-testid="glyph" />, { danger: true, disabled: true });
    await user.click(screen.getByRole("button", { name: "More" }));

    const row = screen.getByRole("menuitem");
    expect(row).toHaveAttribute("aria-disabled", "true");
    expect(row.className).toContain("text-[var(--color-disabled)]");
    expect(row.className).not.toContain("text-[var(--color-danger)]");
    // The glyph follows the row rather than staying red under a grey label.
    expect(iconWrapper().className).toContain("text-current");
  });

  it("an ordinary row keeps its muted glyph — danger is opt-in, not the default", async () => {
    const user = userEvent.setup();
    openMenu();
    await user.click(screen.getByRole("button", { name: "More" }));

    expect(iconWrapper().className).toContain("text-[var(--text-muted)]");
    expect(screen.getByRole("menuitem").className).not.toContain("--color-danger");
  });

  // Only danger rows hand their colour to the glyph, so every ordinary disabled
  // row across the product keeps the muted glyph.
  it("a disabled ORDINARY row still keeps the muted glyph, not the row's disabled grey", async () => {
    const user = userEvent.setup();
    openMenu(<svg data-testid="glyph" />, { disabled: true });
    await user.click(screen.getByRole("button", { name: "More" }));

    expect(iconWrapper().className).toContain("text-[var(--text-muted)]");
  });
});

/**
 * The `hint` slot — the reason a row is disabled, or a state note, as visible
 * trailing text. The contract is pinned once here rather than per consumer.
 */
describe("DropdownMenuItem — the hint slot", () => {
  it("puts the hint in the row's ACCESSIBLE NAME, so it needs no hover", async () => {
    // The whole reason a menu item uses trailing text instead of a tooltip: a
    // disabled item cannot reliably fire the hover or focus a tooltip needs, so
    // the reason has to be on screen and in the name.
    const user = userEvent.setup();
    openMenu(<svg data-testid="glyph" />, { disabled: true, hint: "still building" });
    await user.click(screen.getByRole("button", { name: "More" }));

    const row = screen.getByRole("menuitem");
    expect(row).toHaveAccessibleName(expect.stringContaining("Delete"));
    // Matched loosely on purpose: whether the label and hint spans join with a
    // space is an accessible-name-implementation detail, not the contract.
    expect(row).toHaveAccessibleName(expect.stringContaining("still building"));
    expect(row).not.toHaveAttribute("title");
  });

  it("renders on an ENABLED row too, not only a disabled one", async () => {
    // `hint` is documented as "a disabled reason OR a state note". It lives in
    // the shared `body`, so all three of the item's returns — disabled span,
    // link, button — carry it; pinning the enabled one stops a future edit from
    // quietly narrowing it back to the disabled branch.
    const user = userEvent.setup();
    openMenu(<svg data-testid="glyph" />, { hint: "2 selected" });
    await user.click(screen.getByRole("button", { name: "More" }));

    const row = screen.getByRole("menuitem");
    expect(row.tagName).toBe("BUTTON");
    expect(row).toHaveAccessibleName(expect.stringContaining("2 selected"));
  });

  it("adds no trailing node at all when there is no hint", async () => {
    const user = userEvent.setup();
    openMenu();
    await user.click(screen.getByRole("button", { name: "More" }));

    // Icon wrapper + label span, nothing else — a row with nothing to say must
    // not grow an empty element.
    expect(screen.getByRole("menuitem").children).toHaveLength(2);
  });
});
