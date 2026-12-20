"use client";

import * as React from "react";
import Link from "next/link";

import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

// Lightweight popover menu (trigger button + anchored item list). Used for
// toolbar facets and the row action (kebab) menu. Closes on outside pointer-down
// or Escape.

interface DropdownMenuContextValue {
  open: boolean;
  setOpen: (open: boolean) => void;
  /** The trigger's own DOM node, registered by `DropdownMenuTrigger`. A ref
   *  object is stable, so it rides in this value without churning the `useMemo`. */
  triggerRef: React.RefObject<HTMLButtonElement | null>;
}

const DropdownMenuContext =
  React.createContext<DropdownMenuContextValue | null>(null);

function useDropdownMenu(): DropdownMenuContextValue {
  const ctx = React.useContext(DropdownMenuContext);
  if (!ctx)
    throw new Error("DropdownMenu components must be used within <DropdownMenu>");
  return ctx;
}

export function DropdownMenu({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);

  React.useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node))
        setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const ctx = React.useMemo(
    () => ({ open, setOpen, triggerRef }),
    [open],
  );

  return (
    <DropdownMenuContext.Provider value={ctx}>
      <div ref={rootRef} className={cn("relative inline-block", className)}>
        {children}
      </div>
    </DropdownMenuContext.Provider>
  );
}

export const DropdownMenuTrigger = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement>
>(({ className, children, onClick, ...props }, ref) => {
  const { open, setOpen, triggerRef } = useDropdownMenu();
  return (
    <button
      // A callback ref with a block body, not a concise arrow: React 19 reads a
      // ref callback's return value as a cleanup function, and an assignment
      // expression returns the node.
      ref={(node) => {
        triggerRef.current = node;
        if (typeof ref === "function") ref(node);
        else if (ref) ref.current = node;
      }}
      type="button"
      aria-haspopup="menu"
      aria-expanded={open}
      onClick={(event) => {
        onClick?.(event);
        setOpen(!open);
      }}
      className={cn(
        "outline-none focus-visible:ring-[3px] focus-visible:ring-[var(--color-focus-ring)]",
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
});
DropdownMenuTrigger.displayName = "DropdownMenuTrigger";

/** Gap kept between a capped menu and the viewport edge — the same 8px
 *  `collisionPadding` the Radix-backed `Dropdown` uses. */
const VIEWPORT_MARGIN = 8;

export function DropdownMenuContent({
  align = "start",
  className,
  children,
}: {
  align?: "start" | "end";
  className?: string;
  children: React.ReactNode;
}) {
  const { open } = useDropdownMenu();
  const contentRef = React.useRef<HTMLDivElement>(null);
  const [maxHeight, setMaxHeight] = React.useState<number | undefined>();

  // This menu is an in-flow absolute box, not a Radix popper, so there is no
  // `--radix-dropdown-menu-content-available-height` to read: the room below the
  // menu's top edge is measured instead and applied as `max-height`, the same
  // cap `Dropdown` carries. The menu then scrolls inside itself — it is the
  // scroll container, so arrow-key focus scrolls the focused row into view —
  // rather than running past the window with the page behind it.
  React.useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const node = contentRef.current;
      if (!node) return;
      const room =
        window.innerHeight - node.getBoundingClientRect().top - VIEWPORT_MARGIN;
      setMaxHeight(Math.max(0, Math.floor(room)));
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [open]);

  if (!open) return null;
  return (
    <div
      ref={contentRef}
      role="menu"
      style={maxHeight === undefined ? undefined : { maxHeight }}
      className={cn(
        // w-max sizes the box to its widest item (min 180px) so item content —
        // e.g. a label plus a trailing lock-reason — can never spill past the
        // rounded box; capped to the viewport so a long item wraps instead of
        // overflowing the page. `overflow-y-auto` carries the height cap: a
        // menu taller than the room below it scrolls instead of overflowing.
        "absolute top-[calc(100%+var(--space-1))] z-50 w-max min-w-[180px] max-w-[calc(100vw-var(--space-4))] overflow-y-auto rounded-[var(--radius-md)] border border-[var(--border-default)] bg-popover p-[var(--space-1)] shadow-[var(--shadow-lg)]",
        align === "end" ? "right-0" : "left-0",
        className,
      )}
    >
      {children}
    </div>
  );
}

const itemClasses =
  "flex w-full cursor-pointer items-center gap-[var(--space-2)] rounded-[var(--radius-sm)] px-[var(--space-3)] py-[var(--space-2)] text-left text-[length:var(--fs-sm)] text-foreground outline-none transition-colors hover:bg-muted focus-visible:bg-muted";

/** Text and hover fill for a destructive row. `--color-danger` is the one red a
 *  "Delete" row wears system-wide, matching the list row-action `Dropdown`.
 *  The GLYPH takes the same colour as the label: an icon pinned to
 *  `--text-muted` would leave a Delete row half grey and half red. */
const dangerClasses =
  "text-[var(--color-danger)] hover:bg-[var(--color-danger-tint)] focus-visible:bg-[var(--color-danger-tint)]";

export function DropdownMenuItem({
  href,
  onSelect,
  disabled = false,
  danger = false,
  icon,
  hint,
  reason,
  className,
  children,
}: {
  href?: string;
  onSelect?: () => void;
  disabled?: boolean;
  /** Destructive row — Delete and its kin. Colours the label AND the icon. */
  danger?: boolean;
  icon?: React.ReactNode;
  /** Muted trailing text — the reason this row is disabled, or a state note.
   *  The same slot as `dropdown.tsx`'s `DropdownItem`: visible copy that is part
   *  of the row's accessible name, and so not also its description, for a reason
   *  short enough to sit beside the label. A longer reason goes in `reason`. */
  hint?: React.ReactNode;
  /** Why this row is disabled, shown in a tooltip hosted by the row itself and
   *  announced through `aria-describedby`, while the accessible name stays the
   *  bare label. The row is the single focus target, so hover and keyboard focus
   *  both reveal it. Only a disabled row uses it. */
  reason?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  const { setOpen, triggerRef } = useDropdownMenu();
  const reasonId = React.useId();

  // `text-current` is what carries the row colour into the glyph, and it is
  // scoped to danger rows so that ordinary rows — enabled or disabled — keep
  // the muted glyph. A disabled row is dimmed by the row's own opacity in its
  // resting ink, so a Delete that cannot be clicked reads as unavailable first
  // and destructive second, rather than as a red icon under a grey label.
  const body = (
    <>
      {icon && (
        <span
          className={cn(
            "inline-flex shrink-0",
            danger ? "text-current" : "text-[var(--text-muted)]",
          )}
        >
          {icon}
        </span>
      )}
      <span className="min-w-0 flex-1">{children}</span>
      {/* A sibling of the label rather than a wrapper around both: the row is
          already `flex … gap-[var(--space-2)]` and the label already `flex-1`,
          so a `shrink-0` trailing span lands at the row's right edge without an
          extra nesting level. Deliberately NOT `whitespace-nowrap`, unlike the
          sibling primitive: a long hint wraps. */}
      {hint ? (
        <span
          className={cn(
            "shrink-0 text-[length:var(--fs-xs)]",
            // A disabled row's hint is its reason: it takes the row's own ink so
            // the row's opacity dims it exactly as much as the label, instead of
            // stacking on a pale ink.
            disabled ? "text-current" : "text-[var(--color-disabled)]",
          )}
        >
          {hint}
        </span>
      ) : null}
    </>
  );

  if (disabled) {
    const row = (
      <span
        role="menuitem"
        aria-disabled="true"
        // Only the reason describes the row. A hint is already in the name.
        aria-describedby={reason ? reasonId : undefined}
        // The row is the one focus target: a disabled row stays in the Tab
        // order so a keyboard user can reach it and hear why it is unavailable,
        // and a click on its label focuses the row, not a nested control. Enter
        // and Space are swallowed and a click does nothing, so it never
        // activates and the menu stays open.
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") event.preventDefault();
        }}
        className={cn(
          itemClasses,
          "cursor-not-allowed opacity-50 hover:bg-transparent",
          className,
        )}
      >
        {body}
        {/* `hidden` keeps the reason out of the row's accessible name, which
            stays the bare label, while `aria-describedby` still reads it. */}
        {reason ? (
          <span id={reasonId} hidden>
            {reason}
          </span>
        ) : null}
      </span>
    );
    // The row hosts the tooltip itself, so hover and keyboard focus on the row
    // show the reason and there is no second Tab stop inside it.
    return reason ? (
      <Tooltip>
        <TooltipTrigger asChild>{row}</TooltipTrigger>
        <TooltipContent>{reason}</TooltipContent>
      </Tooltip>
    ) : (
      row
    );
  }

  const rowClasses = cn(itemClasses, danger && dangerClasses, className);

  if (href) {
    return (
      <Link
        role="menuitem"
        href={href}
        className={rowClasses}
        onClick={() => setOpen(false)}
      >
        {body}
      </Link>
    );
  }
  return (
    <button
      type="button"
      role="menuitem"
      className={rowClasses}
      onClick={() => {
        // Focus the trigger BEFORE running the handler, and the order is the
        // whole point. `DropdownMenuContent` unmounts the moment `open` goes
        // false, taking the clicked row with it. A handler that opens a dialog
        // synchronously makes `ui/dialog.tsx` read `document.activeElement`
        // during its own open render to decide where to return focus on close
        // — and if that read lands on this row, the captured trigger is
        // disconnected by close time and the dialog gives up, dropping the user
        // at `<body>`. Moving focus first hands the dialog the trigger, which
        // is a sibling of the content and stays mounted throughout.
        //
        // `.focus()` is synchronous DOM; React has not flushed the handler's
        // state updates yet, so the dialog's own render sees the trigger.
        //
        // The sibling `Dropdown` (`dropdown.tsx`) does this for the
        // Radix-backed menu; this is the same contract on the lightweight one.
        triggerRef.current?.focus();
        onSelect?.();
        setOpen(false);
      }}
    >
      {body}
    </button>
  );
}

export function DropdownMenuSeparator({ className }: { className?: string }) {
  return (
    <hr
      className={cn(
        "my-[var(--space-1)] h-px border-0 bg-[var(--border-subtle)]",
        className,
      )}
    />
  );
}
