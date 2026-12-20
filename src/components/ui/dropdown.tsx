"use client";

import * as React from "react";
import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

// Dropdown — click-to-open action menu: a custom `trigger` plus an `items`
// array of { label, icon?, onClick?, danger?, disabled?, hint?, reason?, divider? }.
// `hint` renders as a muted trailing disabled-reason / state note.
//
// Disabled means accessibly disabled, for an item and for the trigger alike:
// the control keeps its focus stop and `aria-disabled="true"`, its reason is a
// tooltip and its description, and activating it does nothing. Neither gets
// Radix's own `disabled`, which drops an item from the roving focus sequence
// and the trigger from the Tab order.
//
// Built on Radix's DropdownMenu (the `radix-ui` package — see popover.tsx for
// the project's Radix-usage convention). Radix's Popper-based `Content` owns
// positioning: `Portal` escapes table overflow clipping, `strategy: "fixed"`
// plus `flip`/`shift`/`collisionPadding` keep the menu on screen. The flip is
// floating-ui's fit-based flip, so the menu never spills off the viewport.
//
// `modal={false}` is deliberate, not a default left alone: `modal={true}`
// brings a body scroll lock (dead-code's the ancestor-scroll-closes
// requirement below), `disableOutsidePointerEvents` (background rows go
// inert while a kebab is open) and `aria-hidden` on siblings — three
// behaviours this menu does not want.

export interface DropdownItemSpec {
  label?: React.ReactNode;
  icon?: React.ReactNode;
  onClick?: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** Muted trailing text — the reason an item is disabled, or a state note.
   *  Visible copy that is part of the item's accessible name. */
  hint?: React.ReactNode;
  /** Why this item is disabled, shown in a tooltip hosted by the item and
   *  announced through `aria-describedby`, while the accessible name stays the
   *  bare label. Only a disabled item uses it. */
  reason?: React.ReactNode;
  divider?: boolean;
}

export interface DropdownProps {
  trigger?: React.ReactNode;
  items: DropdownItemSpec[];
  align?: "left" | "right";
  width?: number;
  fullWidth?: boolean;
  label?: string;
  /** Blocks opening. The trigger, the default one or a caller's own, stays
   *  focusable and carries `aria-disabled="true"`. */
  disabled?: boolean;
  /** Why the trigger is disabled, shown in a tooltip on the trigger and
   *  announced through `aria-describedby`. Only a disabled trigger uses it. */
  disabledReason?: string;
}

// Radix's public `DropdownMenuContentProps` omits `onOpenAutoFocus`: every
// Menu-family Content (Dropdown, ContextMenu, Menubar) types itself as
// `Omit<MenuContentImplProps, keyof MenuContentImplPrivateProps>`, and
// `onOpenAutoFocus` is one of those "private" props. The implementation
// still spreads it straight through to `MenuContentImpl`, which composes it
// ahead of its own default (focus-the-container) behaviour (per
// `@radix-ui/react-menu`'s source). Widening the type once, here, is
// narrower than reaching for `any` at the call site.
const DropdownMenuContent = DropdownMenuPrimitive.Content as unknown as React.ForwardRefExoticComponent<
  React.ComponentProps<typeof DropdownMenuPrimitive.Content> & {
    onOpenAutoFocus?: (event: Event) => void;
  } & React.RefAttributes<HTMLDivElement>
>;

const DotsTrigger = React.forwardRef<
  HTMLButtonElement,
  { active: boolean; label: string } & React.ButtonHTMLAttributes<HTMLButtonElement>
>(({ active, label, ...props }, ref) => {
  const [hover, setHover] = React.useState(false);
  // `Dropdown` passes `aria-disabled` through Radix's Trigger slot; the button
  // stays focusable, so the look reads that rather than a native `disabled`.
  const disabled = props["aria-disabled"] === true || props["aria-disabled"] === "true";
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: 30,
        height: 30,
        border: "none",
        borderRadius: "var(--radius-sm)",
        cursor: disabled ? "not-allowed" : "pointer",
        background:
          !disabled && (active || hover) ? "var(--color-surface-muted)" : "transparent",
        color: !disabled && active ? "var(--text-heading)" : "var(--text-muted)",
        opacity: disabled ? 0.5 : undefined,
        transition: "background var(--dur-fast) var(--ease-standard)",
      }}
      {...props}
    >
      <svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true">
        <circle cx="9" cy="3.5" r="1.5" />
        <circle cx="9" cy="9" r="1.5" />
        <circle cx="9" cy="14.5" r="1.5" />
      </svg>
    </button>
  );
});
DotsTrigger.displayName = "DotsTrigger";

function DropdownItem({
  item,
  onSelect,
}: {
  item: DropdownItemSpec;
  /** Runs on selection — the focus-order contract lives one level up, in
   *  `Dropdown`'s shared `onSelect` (see the long comment there). */
  onSelect: () => void;
}) {
  const [hover, setHover] = React.useState(false);
  const reasonId = React.useId();
  const { label, icon, danger, disabled, hint, reason } = item;
  // A disabled row is dimmed in its own resting ink, never the danger ink.
  const color = !disabled && danger ? "var(--color-danger)" : "var(--text-body)";
  const bg =
    hover && !disabled
      ? danger
        ? "var(--color-danger-tint)"
        : "var(--color-surface-muted)"
      : "transparent";
  const row = (
    <DropdownMenuPrimitive.Item
      asChild
      // A disabled item stays a Radix item, so it keeps its place in the roving
      // focus sequence. `preventDefault` keeps the menu open, and the item's
      // own handler never runs.
      onSelect={disabled ? (event) => event.preventDefault() : onSelect}
    >
      <button
        type="button"
        aria-disabled={disabled || undefined}
        data-disabled={disabled ? "" : undefined}
        aria-describedby={disabled && reason ? reasonId : undefined}
        // No `title={hint}`. The hint already renders as visible trailing text
        // inside this button (below), so it is part of the item's accessible
        // name and reaches a keyboard or screen-reader user without a hover. A
        // native `title` would be a second, mouse-only copy of text already on
        // screen — and it would not reveal a clipped value either, since the
        // hint span is `white-space: nowrap` and never truncates.
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          width: "100%",
          padding: "8px 10px",
          border: "none",
          borderRadius: "var(--radius-sm)",
          background: bg,
          color,
          opacity: disabled ? 0.5 : undefined,
          cursor: disabled ? "not-allowed" : "pointer",
          textAlign: "left",
          fontFamily: "var(--font-body)",
          fontSize: "var(--fs-sm)",
          lineHeight: 1.2,
          transition: "background var(--dur-fast) var(--ease-standard)",
        }}
      >
        {icon ? (
          <span style={{ display: "inline-flex", flexShrink: 0, color }}>{icon}</span>
        ) : null}
        <span style={{ flex: 1 }}>{label}</span>
        {hint ? (
          <span
            style={{
              flexShrink: 0,
              fontSize: "var(--fs-xs)",
              // A disabled row's hint is its reason: it takes the row's own ink
              // so the row's opacity dims it exactly as much as the label.
              color: disabled ? "inherit" : "var(--color-disabled)",
              fontFamily: "var(--font-body)",
              whiteSpace: "nowrap",
            }}
          >
            {hint}
          </span>
        ) : null}
        {/* `hidden` keeps the reason out of the item's accessible name, which
            stays the bare label, while `aria-describedby` still reads it. */}
        {disabled && reason ? (
          <span id={reasonId} hidden>
            {reason}
          </span>
        ) : null}
      </button>
    </DropdownMenuPrimitive.Item>
  );
  // The item hosts the tooltip itself, so hover and keyboard focus on the item
  // show the reason. The menu sits at z-index 1000 and each portalled popper
  // takes its content's z-index, so the tooltip is lifted above it.
  return disabled && reason ? (
    <Tooltip>
      <TooltipTrigger asChild>{row}</TooltipTrigger>
      <TooltipContent style={{ zIndex: 1001 }}>{reason}</TooltipContent>
    </Tooltip>
  ) : (
    row
  );
}

export function Dropdown({
  trigger,
  items,
  align = "right",
  width = 200,
  fullWidth,
  label = "Actions",
  disabled,
  disabledReason,
}: DropdownProps) {
  const [open, setOpen] = React.useState(false);
  const reasonId = React.useId();
  const triggerReason = disabled && disabledReason ? disabledReason : undefined;
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const contentRef = React.useRef<HTMLDivElement>(null);
  // Set on item selection AND on scroll/resize dismissal, read (and
  // cleared) by `onCloseAutoFocus`. Two different reasons share one flag:
  // both want Radix's own close-time refocus suppressed, just for different
  // reasons — see the long comments at each call site below.
  const suppressCloseFocusRef = React.useRef(false);

  /** Focus the trigger synchronously on item selection (Escape and Tab use
   *  Radix's own close-time restore). `asChild` on `Trigger` puts the
   *  ref directly on the real focusable element for both the default dots
   *  trigger and a consumer's own (a Button, a link); the `querySelector`
   *  fallback covers a consumer who wraps their trigger in something else. */
  const focusTrigger = () => {
    const el = triggerRef.current;
    if (!el) return;
    const focusable = el.matches('button, [href], [tabindex]')
      ? el
      : el.querySelector<HTMLElement>('button, [href], [tabindex]:not([tabindex="-1"])');
    (focusable ?? el).focus();
  };

  // Radix has no scroll listener of its own — floating-ui's `autoUpdate`
  // would silently REPOSITION the menu on scroll rather than closing it,
  // which is not wanted here. Scrolling the menu's own item list (its
  // internal overflow container) must not close it — only genuine
  // page/ancestor scroll should.
  React.useEffect(() => {
    if (!open) return;
    const onScroll = (e: Event) => {
      // A resize event's target is `window`, which `contains` refuses.
      if (e.target instanceof Node && contentRef.current?.contains(e.target)) return;
      // Nothing was selected on this path, and Radix's own
      // `hasInteractedOutsideRef` isn't set either (a wheel scroll is not a
      // pointerdown or focusin outside the layer), so without this,
      // Radix's composed `onCloseAutoFocus` default runs its own
      // `context.triggerRef.current?.focus()` — with no `preventScroll`.
      // In a real browser, wheel-scrolling with the menu open then yanks the
      // scroll position back to bring the trigger into view, eating most or
      // all of the user's own scroll gesture. A scroll-close instead leaves
      // focus on the about-to-unmount item — i.e. at <body>.
      suppressCloseFocusRef.current = true;
      setOpen(false);
    };
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [open]);

  const selectItem = (onClick: (() => void) | undefined) => {
    // Return focus to the trigger BEFORE running the item's handler.
    //
    // This is what makes a row-kebab action keyboard-survivable, and the
    // order is the whole point. Radix's own default `onCloseAutoFocus`
    // also restores focus to the trigger — but it fires on CLOSE, after
    // `onSelect` has already run, which is too late: if the handler opens
    // a dialog synchronously (a setState scheduling it), that dialog reads
    // `document.activeElement` DURING ITS OWN RENDER to decide what to
    // restore focus to on close. If Radix's async restore hasn't happened
    // yet, the dialog captures a return target that's about to be
    // unmounted (the menu item), and closing the dialog drops the user at
    // <body> — the same failure `dialog.tsx`/`popover.tsx` guard against for
    // Radix's FocusScope re-capture, in a different shape here.
    //
    // So focus is moved here — synchronously, on a trigger that is still
    // mounted — before the handler runs. `suppressCloseFocusRef` then
    // tells `onCloseAutoFocus` (below) to stand down: Radix's own restore
    // would fire AFTER the handler, and by then a dialog may have already
    // taken focus deliberately. Re-focusing the trigger at that point
    // would yank focus back out of it.
    //
    // Pinned in `dropdown.focus.test.tsx`.
    suppressCloseFocusRef.current = true;
    focusTrigger();
    onClick?.();
  };

  const triggerNode = (
    <DropdownMenuPrimitive.Trigger
      ref={triggerRef}
      asChild
      aria-disabled={disabled || undefined}
      // Set here, on the element the tooltip trigger slots into, so it wins
      // over the tooltip's own `aria-describedby` while the tooltip is open.
      aria-describedby={triggerReason ? reasonId : undefined}
    >
      {trigger ?? <DotsTrigger active={open} label={label} />}
    </DropdownMenuPrimitive.Trigger>
  );

  return (
    <DropdownMenuPrimitive.Root
      open={open}
      // A disabled trigger never opens: one guard covers pointer, Enter, Space
      // and ArrowDown, which all reach Radix's open request.
      onOpenChange={(next) => {
        if (next && disabled) return;
        setOpen(next);
      }}
      modal={false}
    >
      <span
        style={{
          display: fullWidth ? "flex" : "inline-flex",
          width: fullWidth ? "100%" : undefined,
        }}
      >
        {triggerReason ? (
          <Tooltip>
            <TooltipTrigger asChild>{triggerNode}</TooltipTrigger>
            <TooltipContent>{triggerReason}</TooltipContent>
          </Tooltip>
        ) : (
          triggerNode
        )}
        {triggerReason ? (
          <span id={reasonId} hidden>
            {triggerReason}
          </span>
        ) : null}
      </span>
      <DropdownMenuPrimitive.Portal>
        <DropdownMenuContent
          ref={contentRef}
          aria-label={label}
          aria-labelledby={undefined}
          side="bottom"
          align={align === "right" ? "end" : "start"}
          sideOffset={6}
          collisionPadding={8}
          loop
          onOpenAutoFocus={(e) => {
            // Focus the first enabled item on open, or the first item when
            // every one is disabled — Radix's default focuses the content
            // container itself instead.
            e.preventDefault();
            const content = contentRef.current;
            const first =
              content?.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])') ??
              content?.querySelector<HTMLElement>('[role="menuitem"]');
            (first ?? content)?.focus();
          }}
          onCloseAutoFocus={(e) => {
            // Suppress on item selection (see `selectItem` above) and on
            // scroll/resize dismissal (see the scroll effect above) — both
            // set `suppressCloseFocusRef`. Escape, Tab and outside-click all
            // fall through to Radix's own restore, which already
            // discriminates "don't steal focus back on outside click"
            // correctly via `onInteractOutside`; that is not reimplemented
            // here.
            if (suppressCloseFocusRef.current) {
              suppressCloseFocusRef.current = false;
              e.preventDefault();
            }
          }}
          onKeyDown={(e) => {
            // Radix preventDefault()s Tab inside the content but does not
            // close the menu on it — this product wants Tab to close AND
            // return focus to the trigger, so it is handled explicitly.
            if (e.key === "Tab") setOpen(false);
          }}
          style={{
            minWidth: fullWidth ? undefined : width,
            width: fullWidth ? "var(--radix-dropdown-menu-trigger-width)" : undefined,
            maxHeight: "var(--radix-dropdown-menu-content-available-height)",
            overflowY: "auto",
            background: "var(--color-surface)",
            border: "1px solid var(--border-default)",
            borderRadius: "var(--radius-md)",
            boxShadow: "var(--shadow-lg)",
            padding: 4,
            zIndex: 1000,
          }}
        >
          {items.map((item, i) =>
            item.divider ? (
              <DropdownMenuPrimitive.Separator
                key={i}
                style={{
                  height: 1,
                  border: "none",
                  background: "var(--border-subtle)",
                  margin: "4px 6px",
                }}
              />
            ) : (
              <DropdownItem key={i} item={item} onSelect={() => selectItem(item.onClick)} />
            ),
          )}
        </DropdownMenuContent>
      </DropdownMenuPrimitive.Portal>
    </DropdownMenuPrimitive.Root>
  );
}
