"use client";

import * as React from "react";
import Link from "next/link";

import { cn } from "@/lib/utils";

// Lightweight popover menu (trigger button + anchored item list). Used for
// toolbar facets and the row action (kebab) menu. Closes on outside pointer-down
// or Escape.

interface DropdownMenuContextValue {
  open: boolean;
  setOpen: (open: boolean) => void;
  /** The trigger's own DOM node, registered by `DropdownMenuTrigger`. A ref
   *  object is stable, so it rides in this value without churning the `useMemo`. */
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  /** Move focus back to the trigger. See `DropdownMenuItem` for the order. */
  focusTrigger: () => void;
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

  /** `DropdownMenuTrigger` always renders its own real `<button>` and registers
   *  it here, so there is no `asChild`/Slot indirection to search through — the
   *  sibling `Dropdown`'s `querySelector` fallback has nothing to solve here. */
  const focusTrigger = React.useCallback(() => {
    triggerRef.current?.focus();
  }, []);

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
    () => ({ open, setOpen, triggerRef, focusTrigger }),
    [open, focusTrigger],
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
  if (!open) return null;
  return (
    <div
      role="menu"
      className={cn(
        // w-max sizes the box to its widest item (min 180px) so item content —
        // e.g. a label plus a trailing lock-reason — can never spill past the
        // rounded box; capped to the viewport so a long item wraps instead of
        // overflowing the page.
        "absolute top-[calc(100%+var(--space-1))] z-50 w-max min-w-[180px] max-w-[calc(100vw-var(--space-4))] rounded-[var(--radius-md)] border border-[var(--border-default)] bg-popover p-[var(--space-1)] shadow-[var(--shadow-lg)]",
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
   *  The same slot as `dropdown.tsx`'s `DropdownItem`, and the placement the
   *  product uses for a menu item: a disabled item can't reliably fire the
   *  hover/focus a tooltip needs, and visible trailing text is part of the
   *  row's accessible name, so it reaches a keyboard without one. */
  hint?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  const { setOpen, focusTrigger } = useDropdownMenu();

  // `text-current` is what carries the row colour into the glyph, and it is
  // scoped to danger rows so that ordinary rows — enabled or disabled — keep
  // the muted glyph. It also gets the precedence right for
  // free: a disabled danger row resolves to `--color-disabled`, so a Delete
  // that cannot be clicked reads as unavailable first and destructive second,
  // rather than as a red icon under a grey label.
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
        <span className="shrink-0 text-[length:var(--fs-xs)] text-[var(--color-disabled)]">
          {hint}
        </span>
      ) : null}
    </>
  );

  if (disabled) {
    return (
      <span
        role="menuitem"
        aria-disabled="true"
        className={cn(
          itemClasses,
          "cursor-not-allowed text-[var(--color-disabled)] opacity-70 hover:bg-transparent",
          className,
        )}
      >
        {body}
      </span>
    );
  }

  if (href) {
    return (
      <Link
        role="menuitem"
        href={href}
        className={cn(itemClasses, danger && dangerClasses, className)}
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
      className={cn(itemClasses, danger && dangerClasses, className)}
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
        focusTrigger();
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
