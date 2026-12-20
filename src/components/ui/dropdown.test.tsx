import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Button } from "./button";
import { Dropdown } from "./dropdown";

// Positioning is Radix's job (Popper's `flip`/`shift`/`collisionPadding` under
// `strategy: "fixed"`, see dropdown.tsx's header comment), not
// `getBoundingClientRect`/`window.innerHeight` math in this component, so pixel-literal
// viewport assertions do not belong here:
//
// - A clamp check on `menu.style.right` would pass VACUOUSLY. Radix positions the
//   CONTENT via a `transform` on an ancestor wrapper div
//   (`data-radix-popper-content-wrapper`), not `top`/`right`/`bottom`/`left` on the
//   element carrying `role="menu"`, so `menu.style.right` is always `""` whatever
//   the real position. Real coverage lives in `e2e/networks.spec.ts` (edge-clamp
//   and flip-up, via `boundingBox()` in an actual browser — jsdom has no real
//   layout, so a jsdom assertion would be measuring floating-ui against
//   zeroed-out rects, not the viewport).
// - `menu.style.maxHeight` is the CSS custom property
//   `var(--radix-dropdown-menu-content-available-height)`, not a literal px
//   number: `parseFloat` of it is `NaN`, and this component's own arithmetic
//   produces no pixel number to read.
describe("Dropdown — viewport clamping", () => {
  it("Content carries Radix's available-height cap and overflow-y: auto", async () => {
    // Not a viewport-room test — `maxHeight`/`overflowY` are unconditional
    // inline literals on Content (dropdown.tsx), not something computed
    // from `window.innerHeight` or a mocked trigger rect. This pins that the
    // wiring itself (the CSS custom property Radix's `size` middleware fills in,
    // plus the scroll-instead-of-overflow behaviour) is present, not any
    // particular viewport geometry.
    const user = userEvent.setup();
    render(<Dropdown items={[{ label: "Item 1", onClick: () => {} }]} />);
    const trigger = screen.getByRole("button", { name: "Actions" });
    await user.click(trigger);
    const menu = screen.getByRole("menu");
    expect(menu.style.maxHeight).not.toBe("");
    expect(menu.style.overflowY).toBe("auto");
  });
});

describe("Dropdown — scroll-to-close scoping", () => {
  it("does not close when the scroll event originates inside the menu's own item list", async () => {
    const user = userEvent.setup();
    render(<Dropdown items={[{ label: "Item 1", onClick: () => {} }]} />);
    const trigger = screen.getByRole("button", { name: "Actions" });
    await user.click(trigger);
    const menu = screen.getByRole("menu");

    // Simulate the menu's internal overflow container scrolling — the
    // window-level capture listener still fires, but the event's target is
    // inside the menu.
    fireEvent.scroll(menu);

    expect(screen.getByRole("menu")).toBeInTheDocument();
  });

  it("still closes when the scroll event originates outside the menu (page/ancestor scroll)", async () => {
    const user = userEvent.setup();
    render(<Dropdown items={[{ label: "Item 1", onClick: () => {} }]} />);
    const trigger = screen.getByRole("button", { name: "Actions" });
    await user.click(trigger);
    expect(screen.getByRole("menu")).toBeInTheDocument();

    // Simulate an ancestor/page scroll container — target is outside the menu.
    fireEvent.scroll(document.body);

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    // Radix's own `onCloseAutoFocus` default would otherwise run
    // `context.triggerRef.current?.focus()` with no `preventScroll` here —
    // in a REAL BROWSER that yanks the page's scroll position back to the
    // trigger, eating the user's own scroll gesture (see
    // `suppressCloseFocusRef` in dropdown.tsx). By the time `onCloseAutoFocus`
    // fires in jsdom, `document.activeElement` is already `<body>` — the
    // just-unmounted item's focus has nowhere to land, as in
    // `dropdown.focus.test.tsx` for the item-selection path — so this
    // assertion passes whether or not the guard runs, and does not by itself
    // prove the fix. It pins the end state the real-browser behaviour is
    // checked against, not jsdom proof.
    expect(document.activeElement).not.toBe(trigger);
  });
});

describe("Dropdown — resize-to-close", () => {
  it("closes when the window resizes", async () => {
    // A resize event's target is `window`, which is not a Node.
    const user = userEvent.setup();
    render(<Dropdown items={[{ label: "Item 1", onClick: () => {} }]} />);
    await user.click(screen.getByRole("button", { name: "Actions" }));
    expect(screen.getByRole("menu")).toBeInTheDocument();

    fireEvent(window, new Event("resize"));

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });
});

describe("Dropdown — a disabled item's reason", () => {
  const LOCKED = "Not yours";
  const items = [{ label: "Delete", disabled: true, hint: LOCKED, onClick: () => {} }];

  it("is part of the item's accessible name, not only a hover title", async () => {
    // `hint` is always a disabled reason at every call site (`LOCK_REASON_SHORT`
    // and friends), and `DropdownItem` renders it as visible trailing
    // text INSIDE the button — so it is in the accessible name, and a keyboard
    // or screen-reader user reaches it without hovering anything.
    const user = userEvent.setup();
    render(<Dropdown items={items} />);
    await user.click(screen.getByRole("button", { name: "Actions" }));

    const item = screen.getByRole("menuitem", { name: /Delete/ });
    // Matched loosely on the separator: whether the two spans are joined with a
    // space depends on the accessible-name implementation (jsdom concatenates
    // these flex children with none; browsers generally insert one for
    // block-level nodes). The contract under test is that the reason is IN the
    // name, not how it is spaced.
    expect(item).toHaveAccessibleName(/^Delete\s*Not yours$/);
  });

  it("paints the reason in the row's own ink, so the row opacity dims it like the label", async () => {
    const user = userEvent.setup();
    render(<Dropdown items={items} />);
    await user.click(screen.getByRole("button", { name: "Actions" }));
    expect(screen.getByText(LOCKED).getAttribute("style")).toContain("color: inherit");
  });

  it("does not also duplicate itself into a native title", async () => {
    // A `title` would be a second copy of text already on screen and already
    // announced — mouse-only, and redundant rather than load-bearing. The hint
    // span is `white-space: nowrap` with no truncation, so a title would not
    // reveal a clipped value either.
    const user = userEvent.setup();
    render(<Dropdown items={items} />);
    await user.click(screen.getByRole("button", { name: "Actions" }));

    expect(screen.getByRole("menuitem", { name: /Delete/ })).not.toHaveAttribute("title");
  });
});

describe("Dropdown — a disabled item is accessibly disabled", () => {
  async function openWith(item: Parameters<typeof Dropdown>[0]["items"][number]) {
    const user = userEvent.setup();
    render(<Dropdown items={[item, { label: "Refresh", onClick: () => {} }]} />);
    await user.click(screen.getByRole("button", { name: "Actions" }));
    return user;
  }

  it("is aria-disabled, not natively disabled, and takes focus", async () => {
    await openWith({ label: "Delete", disabled: true, onClick: () => {} });
    const item = screen.getByRole("menuitem", { name: "Delete" });

    expect(item).toHaveAttribute("aria-disabled", "true");
    expect(item).not.toHaveAttribute("disabled");
    item.focus();
    expect(item).toHaveFocus();
  });

  it("never activates: Enter, Space and click do nothing and the menu stays open", async () => {
    const onClick = vi.fn();
    const user = await openWith({ label: "Delete", disabled: true, onClick });
    const item = screen.getByRole("menuitem", { name: "Delete" });

    item.focus();
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    await user.click(item);

    expect(onClick).not.toHaveBeenCalled();
    expect(screen.getByRole("menu")).toBeInTheDocument();
    expect(item).toHaveFocus();
  });

  it("keeps a hint in the name and out of the description", async () => {
    await openWith({ label: "Delete", disabled: true, hint: "locked", onClick: () => {} });
    const item = screen.getByRole("menuitem", { name: /Delete/ });

    expect(item).toHaveAccessibleName(/^Delete\s*locked$/);
    expect(item).not.toHaveAttribute("aria-describedby");
  });

  it("announces a reason as its description while the name stays the label", async () => {
    await openWith({
      label: "Delete",
      disabled: true,
      reason: "Wait for the backup to finish",
      onClick: () => {},
    });
    const item = screen.getByRole("menuitem", { name: "Delete" });

    expect(item).toHaveAccessibleName("Delete");
    expect(item).toHaveAccessibleDescription("Wait for the backup to finish");
  });

  it("shows the reason in a tooltip when the item takes focus, still described by it", async () => {
    await openWith({
      label: "Delete",
      disabled: true,
      reason: "Wait for the backup to finish",
      onClick: () => {},
    });
    const item = screen.getByRole("menuitem", { name: "Delete" });

    item.focus();
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Wait for the backup to finish");
    // The tooltip trigger's own describedby does not displace the reason.
    expect(item).toHaveAccessibleDescription("Wait for the backup to finish");
  });

  it("lifts the reason tooltip above the menu it sits in", async () => {
    // Both are portalled; Radix gives each popper wrapper its content's z-index,
    // so a tooltip at the shared default would render behind this menu.
    await openWith({ label: "Delete", disabled: true, reason: "Busy", onClick: () => {} });
    screen.getByRole("menuitem", { name: "Delete" }).focus();
    await screen.findByRole("tooltip");

    const tooltip = document.querySelector<HTMLElement>('[data-slot="tooltip-content"]');
    const menuZ = Number(screen.getByRole("menu").style.zIndex);
    expect(Number(tooltip?.style.zIndex)).toBeGreaterThan(menuZ);
  });

  it("adds no tooltip and no description to an enabled item", async () => {
    await openWith({ label: "Delete", onClick: () => {} });
    const item = screen.getByRole("menuitem", { name: "Delete" });

    expect(item).not.toHaveAttribute("aria-disabled");
    expect(item).not.toHaveAttribute("aria-describedby");
  });
});

describe("Dropdown — disabled", () => {
  const items = [{ label: "Item 1", onClick: () => {} }];

  it("opens the menu on pointerDown + click when enabled", () => {
    render(<Dropdown items={items} />);
    const trigger = screen.getByRole("button", { name: "Actions" });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(trigger);
    expect(screen.getByRole("menu")).toBeInTheDocument();
  });

  it("keeps the default trigger focusable and aria-disabled, and closed on pointer, Enter, Space and ArrowDown", async () => {
    const user = userEvent.setup();
    render(<Dropdown disabled items={items} />);
    const trigger = screen.getByRole("button", { name: "Actions" });

    expect(trigger).toHaveAttribute("aria-disabled", "true");
    expect(trigger).not.toHaveAttribute("disabled");
    await user.tab();
    expect(trigger).toHaveFocus();

    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    await user.keyboard("{ArrowDown}");
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(trigger);
    await user.click(trigger);

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("renders the disabled default trigger with the disabled ink, no hover fill and a not-allowed cursor", () => {
    render(<Dropdown disabled items={items} />);
    const trigger = screen.getByRole("button", { name: "Actions" });
    expect(trigger.style.opacity).toBe("0.5");
    expect(trigger.style.color).toBe("var(--text-muted)");
    expect(trigger.style.cursor).toBe("not-allowed");
    fireEvent.mouseEnter(trigger);
    expect(trigger.style.background).toBe("transparent");
  });

  it("keeps a caller's own trigger focusable and closed too", async () => {
    const user = userEvent.setup();
    render(
      <Dropdown disabled items={items} trigger={<button type="button">Custom</button>} />,
    );
    const trigger = screen.getByRole("button", { name: "Custom" });

    expect(trigger).toHaveAttribute("aria-disabled", "true");
    expect(trigger).not.toHaveAttribute("disabled");
    await user.tab();
    expect(trigger).toHaveFocus();
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    await user.click(trigger);

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("a Button as a disabled custom trigger carries aria-disabled and the disabled treatment", async () => {
    const user = userEvent.setup();
    render(<Dropdown disabled items={items} trigger={<Button variant="outline">Actions</Button>} />);
    const trigger = screen.getByRole("button", { name: "Actions" });

    expect(trigger).toHaveAttribute("aria-disabled", "true");
    expect(trigger).not.toHaveAttribute("disabled");
    expect(trigger.className).toContain("aria-disabled:opacity-50");
    expect(trigger.className).toContain("aria-disabled:cursor-not-allowed");
    await user.tab();
    expect(trigger).toHaveFocus();
    await user.keyboard("{Enter}");
    await user.click(trigger);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("describes a disabled trigger by its reason and shows it in a tooltip on focus", async () => {
    const user = userEvent.setup();
    render(<Dropdown disabled disabledReason="Read-only in this project" items={items} />);
    const trigger = screen.getByRole("button", { name: "Actions" });

    expect(trigger).toHaveAccessibleDescription("Read-only in this project");
    await user.tab();
    expect(trigger).toHaveFocus();
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Read-only in this project");
    expect(trigger).toHaveAccessibleDescription("Read-only in this project");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("ignores a reason while the trigger is enabled", () => {
    render(<Dropdown disabledReason="Read-only in this project" items={items} />);
    const trigger = screen.getByRole("button", { name: "Actions" });

    expect(trigger).not.toHaveAttribute("aria-disabled");
    expect(trigger).not.toHaveAttribute("aria-describedby");
  });
});
