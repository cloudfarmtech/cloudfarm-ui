import { describe, it, expect, vi } from "vitest";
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

  it("disabled outranks danger — an unavailable Delete is dimmed on both halves, never red", async () => {
    const user = userEvent.setup();
    openMenu(<svg data-testid="glyph" />, { danger: true, disabled: true });
    await user.click(screen.getByRole("button", { name: "More" }));

    const row = screen.getByRole("menuitem");
    expect(row).toHaveAttribute("aria-disabled", "true");
    expect(row.className).toContain("opacity-50");
    expect(row.className).not.toContain("opacity-70");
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
    // Trailing text needs no hover or focus to be read: the reason is on screen
    // and in the name, unlike a `reason`, which is a tooltip and a description.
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

  it("paints a disabled row's hint in the row's own ink, so the row opacity dims it like the label", async () => {
    const user = userEvent.setup();
    openMenu(<svg data-testid="glyph" />, { disabled: true, hint: "still building" });
    await user.click(screen.getByRole("button", { name: "More" }));
    const hint = screen.getByText("still building");
    expect(hint.className).toContain("text-current");
    expect(hint.className).not.toContain("--color-disabled");
  });

  it("keeps the pale ink for an enabled row's state note", async () => {
    const user = userEvent.setup();
    openMenu(<svg data-testid="glyph" />, { hint: "2 selected" });
    await user.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByText("2 selected").className).toContain("--color-disabled");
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

/**
 * The accessibly-disabled contract, at the one shared owner: a disabled row
 * stays in the Tab order, exposes its reason, and never activates.
 */
describe("DropdownMenuItem — a disabled row is accessibly disabled", () => {
  async function openDisabled(onSelect: () => void, hint?: string) {
    const user = userEvent.setup();
    render(
      <DropdownMenu>
        <DropdownMenuTrigger>More</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem disabled hint={hint} onSelect={onSelect}>
            Detach
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    await user.click(screen.getByRole("button", { name: "More" }));
    return { user, row: screen.getByRole("menuitem") };
  }

  it("is in the tab order and announces its hint once, in the name", async () => {
    await openDisabled(() => {}, "detach first");
    const row = screen.getByRole("menuitem");

    expect(row).toHaveAttribute("tabindex", "0");
    expect(row).toHaveAttribute("aria-disabled", "true");
    // The visible hint is part of the name; describing the row by it as well
    // would read it twice.
    expect(row).toHaveAccessibleName(expect.stringContaining("detach first"));
    expect(row).not.toHaveAttribute("aria-describedby");
  });

  it("describes a row by its reason only, never by its hint", async () => {
    const user = userEvent.setup();
    render(
      <DropdownMenu>
        <DropdownMenuTrigger>More</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem disabled hint="locked" reason="wait for the task">
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    await user.click(screen.getByRole("button", { name: "More" }));

    expect(screen.getByRole("menuitem")).toHaveAccessibleDescription("wait for the task");
  });

  it("announces a visually hidden reason without adding it to the row's name", async () => {
    const user = userEvent.setup();
    render(
      <DropdownMenu>
        <DropdownMenuTrigger>More</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem disabled reason="wait for the task">
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    await user.click(screen.getByRole("button", { name: "More" }));

    const row = screen.getByRole("menuitem", { name: "Delete" });
    const describedBy = row.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)).toHaveTextContent("wait for the task");
  });

  it("carries no aria-describedby when there is no reason to announce", async () => {
    await openDisabled(() => {});
    expect(screen.getByRole("menuitem")).not.toHaveAttribute("aria-describedby");
  });

  it("takes focus and never activates: Enter, Space and click do nothing and the menu stays open", async () => {
    const onSelect = vi.fn();
    const { user, row } = await openDisabled(onSelect, "detach first");

    row.focus();
    expect(row).toHaveFocus();
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    await user.click(row);

    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole("menuitem")).toBeInTheDocument();
  });

  it("clicking the label focuses the row itself, activates nothing and keeps the menu open", async () => {
    const onSelect = vi.fn();
    const { user, row } = await openDisabled(onSelect, "detach first");
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.body).toHaveFocus();

    await user.click(screen.getByText("Detach"));

    // The label is not a focus target of its own: focus lands on the row.
    expect(row).toHaveFocus();
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole("menu")).toBeInTheDocument();
  });

  it("a row with a reason is exactly one Tab stop, described by that reason", async () => {
    const user = userEvent.setup();
    render(
      <DropdownMenu>
        <DropdownMenuTrigger>More</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem disabled reason="wait for the task">
            Delete
          </DropdownMenuItem>
          <DropdownMenuItem>Refresh</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    await user.click(screen.getByRole("button", { name: "More" }));
    screen.getByRole("button", { name: "More" }).focus();

    await user.tab();
    const stop = document.activeElement as HTMLElement;
    expect(stop).toHaveAttribute("role", "menuitem");
    expect(stop).toHaveAttribute("aria-disabled", "true");
    expect(stop).toHaveAccessibleName("Delete");
    expect(document.getElementById(stop.getAttribute("aria-describedby")!)).toHaveTextContent(
      "wait for the task",
    );
    expect(stop.querySelectorAll("[tabindex]")).toHaveLength(0);

    // The very next stop is the following row, not a control nested in this one.
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Refresh" }));
  });

  it("shows its reason in a tooltip when the row itself takes focus", async () => {
    const user = userEvent.setup();
    render(
      <DropdownMenu>
        <DropdownMenuTrigger>More</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem disabled reason="wait for the task">
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    await user.click(screen.getByRole("button", { name: "More" }));
    await user.tab();

    expect(await screen.findByRole("tooltip")).toHaveTextContent("wait for the task");
  });
});


describe("DropdownMenuContent — viewport cap", () => {
  it("caps its height to the room below its top edge and scrolls inside itself", async () => {
    const user = userEvent.setup();
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({ top: 100 } as DOMRect);
    const innerHeight = window.innerHeight;
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 500 });
    try {
      render(
        <DropdownMenu>
          <DropdownMenuTrigger>More</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>Delete</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>,
      );
      await user.click(screen.getByRole("button", { name: "More" }));

      const menu = screen.getByRole("menu");
      // 500 (viewport) - 100 (menu top) - 8 (margin).
      expect(menu.style.maxHeight).toBe("392px");
      expect(menu.className).toContain("overflow-y-auto");
    } finally {
      rect.mockRestore();
      Object.defineProperty(window, "innerHeight", { configurable: true, value: innerHeight });
    }
  });
});
