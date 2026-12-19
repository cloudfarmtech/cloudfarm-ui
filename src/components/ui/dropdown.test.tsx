import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
