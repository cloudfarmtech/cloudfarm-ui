"use client";

import * as React from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { AnimatePresence, motion, useIsPresent, useReducedMotion } from "motion/react";
import type { TargetAndTransition, Transition } from "motion/react";
import { XIcon } from "lucide-react";

import { cn } from "@/lib/utils";

// Modal dialog primitive. Used for the instance confirm dialogs (Rebuild,
// Hard reboot, and the type-to-confirm Delete). Styled with the design tokens;
// focus indication uses the focus tokens, never --color-primary.

/**
 * The element focus should return to when this dialog closes, shared from the
 * `Dialog` root (which knows `open`) down to `DialogContent` (which does the
 * restoring).
 *
 * It travels as a VALUE, not as a ref. The capture happens during render (see
 * the note in `Dialog` for why it has to), and render must stay pure: React may
 * replay or discard a render, and a ref written in one it discards would leave
 * a trigger behind that no committed UI ever asked for. State written on the
 * same edge is discarded with the render that wrote it.
 */
const DialogTriggerFocusContext = React.createContext<HTMLElement | null>(null);

/**
 * Whether the dialog is open, shared from the `Dialog` root down to
 * `DialogContent`.
 *
 * `DialogContent` needs it because it, not Radix, owns the mount: the portal
 * is `forceMount`ed and `AnimatePresence` decides when it goes away, so that
 * the close animation has frames to run in. Reading Radix's own presence state
 * instead would mean reading the very thing that deliberately does not drive
 * the mount.
 */
const DialogOpenContext = React.createContext(false);

/** Whatever holds focus right now — a real element, never `<body>`. */
function focusedTrigger(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const active = document.activeElement;
  return active instanceof HTMLElement && active !== document.body ? active : null;
}

function Dialog({
  open,
  defaultOpen,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  /**
   * Capture the trigger on the false→true edge, DURING RENDER.
   *
   * Both halves of that sentence are load-bearing.
   *
   * WHY WE CAPTURE AT ALL, instead of letting Radix do it: Radix's FocusScope
   * keeps `previouslyFocusedElement` inside one effect whose deps include the
   * open/close autofocus handlers, and `@radix-ui/react-dialog` rebuilds those
   * every render via `composeEventHandlers`. The effect therefore re-runs on
   * every render of an OPEN dialog and re-captures "previously focused" as
   * whatever is focused by then — the dialog's own field. On close it focuses a
   * node it just unmounted, `.focus()` on a detached element is a silent no-op,
   * and a keyboard user is dropped at the top of the document. Memoizing our
   * own handler cannot fix this; the unstable dependency is Radix's.
   *
   * WHY HERE AND NOT IN `DialogContent`: Content mounts a commit later, by
   * which point a dialog opened from a Dropdown item has already lost its
   * trigger — the menu unmounted and focus fell to `<body>`, so there is
   * nothing left to capture. The `Dialog` root sees `open` flip while the
   * trigger is still mounted and focused.
   *
   * WHY DURING RENDER AND NOT IN AN EFFECT: an effect runs after the dialog has
   * mounted and taken focus. This is React's documented
   * adjust-state-during-render escape hatch, the same one `ConfirmDialog` uses
   * to clear its gate.
   *
   * And why on the primitive rather than in `DialogShell`: several dialogs
   * compose `DialogContent` raw and never reach the pattern tier
   * (CreateKeyPairDialog, CreateApplicationCredentialDialog). Fixing the
   * pattern alone would leave those broken and close only half the class.
   */
  // The edge and what it captured are ONE piece of state, so they cannot drift
  // apart and a discarded render takes both with it.
  //
  // Seeded `open: false`, NOT `open`. Several dialogs are conditionally
  // rendered by their parent and therefore MOUNT already-open (`open` hardcoded
  // true — e.g. the bucket upload report). Seeding from `open` makes that case
  // edge-less, so it would capture nothing and silently keep Radix's broken
  // restore. Seeding `false` treats mount-while-open as the edge it is — and
  // that first render still happens in the same commit as the state change that
  // opened the dialog, so the trigger is mounted and focused exactly as in the
  // normal case. A dialog mounting CLOSED is unaffected: false === false, no
  // capture.
  const [captured, setCaptured] = React.useState<{
    open: boolean;
    trigger: HTMLElement | null;
  }>({ open: false, trigger: null });
  // `open` is optional on Radix's Root (an uncontrolled dialog driven by a
  // DialogTrigger passes none), so mirror the uncontrolled case in state here
  // and drive Radix from `isOpen` either way. Every dialog in the product is
  // controlled; the mirror exists because `isOpen` is not merely the comparison
  // behind the focus capture below — it is also what mounts and unmounts the
  // animated portal, and an uncontrolled dialog that read as permanently closed
  // here would never render at all.
  const [selfOpen, setSelfOpen] = React.useState(defaultOpen ?? false);
  const isOpen = open ?? selfOpen;
  const handleOpenChange = (next: boolean) => {
    if (open === undefined) setSelfOpen(next);
    onOpenChange?.(next);
  };
  // Closing keeps the captured trigger: `DialogContent` restores focus to it
  // while the close is being committed.
  let trigger = captured.trigger;
  if (isOpen !== captured.open) {
    if (isOpen) trigger = focusedTrigger();
    setCaptured({ open: isOpen, trigger });
  }

  return (
    <DialogTriggerFocusContext.Provider value={trigger}>
      <DialogOpenContext.Provider value={isOpen}>
        <DialogPrimitive.Root
          data-slot="dialog"
          open={isOpen}
          onOpenChange={handleOpenChange}
          {...props}
        />
      </DialogOpenContext.Provider>
    </DialogTriggerFocusContext.Provider>
  );
}

function DialogTrigger(
  props: React.ComponentProps<typeof DialogPrimitive.Trigger>,
) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal(
  props: React.ComponentProps<typeof DialogPrimitive.Portal>,
) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogClose(props: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

/**
 * The scrim and the panel animate, and both are Radix primitives, so each is
 * composed as `<Primitive asChild><motion.div /></Primitive>` — Radix hands its
 * props and its ref down to the motion element, which is a real DOM component
 * and animates a real node.
 *
 * NOT `motion.create(DialogPrimitive.Content)`. That renders too: motion passes
 * its computed values down as a `style` prop and Radix spreads them, so the
 * panel appears at its `initial` values and looks plausible. It then never
 * animates — motion's ref never lands on the element, so no VisualElement ever
 * mounts to drive it — and the dialog is frozen at `opacity: 0, scale(0)`,
 * invisible for good. In Chromium `getAnimations()` on the panel comes back
 * empty and the values never move off `initial`.
 */

/* ------------------------------- dialog motion -----------------------------
 *
 * ONE definition of how a dialog opens and closes, for every dialog in the
 * product. `ui/dialog` uses it below; `SecretReveal` — the only dialog not
 * built on this file — reads the same hook rather than keeping a second copy.
 *
 * The panel steps in from 94% and leaves at 96%: big enough to read as a step
 * rather than as a plain fade, and still nowhere near zero — nothing ever
 * inflates out of a point or has a frame without a bounding box.
 */

/** Decelerating — almost all of the distance is covered in the first third. */
const EASE_OUT = [0.16, 1, 0.3, 1] as const;
/** Accelerating, for the way out. */
const EASE_IN = [0.4, 0, 1, 1] as const;

/**
 * Opening: a 220ms fade with the scale on a gently damped spring.
 *
 * The spring is written as a per-VALUE transition rather than at the top level,
 * and `opacity` carries an explicit `type: "tween"`. A value-specific
 * transition merges with its parent, so a top-level `type: "spring"` would
 * reach `opacity` too and its `duration: 0.22` would be read as a spring's
 * duration rather than a tween's — the fade would still happen, on timing
 * nobody asked for and nothing here would catch.
 *
 * `visualDuration: 0.28` is the time to first ARRIVE at full size (not the time
 * to settle), and `bounce: 0.12` is small enough that the overshoot past 100%
 * is a fraction of a percent — perceptible as life in the step, not as a panel
 * that inflates past its own size and rocks back.
 */
const PANEL_ENTER: Transition = {
  scale: { type: "spring", visualDuration: 0.28, bounce: 0.12 },
  opacity: { type: "tween", duration: 0.22, ease: EASE_OUT },
};
/** Closing: one 160ms accelerating move, fade and scale together. */
const PANEL_EXIT: Transition = { duration: 0.16, ease: EASE_IN };

/**
 * The scrim only ever fades, on the panel's own fade timing — 220ms in, 160ms
 * out — so the backdrop is never gone while the dialog is still there, nor
 * still there once the dialog has left. It does not trail the panel: the
 * spring's tail is a settle, not travel, and holding the scrim back for it
 * would read as the backdrop lagging rather than as depth.
 */
const SCRIM_ENTER: Transition = { duration: 0.22, ease: EASE_OUT };
const SCRIM_EXIT: Transition = { duration: 0.16, ease: EASE_IN };

/** prefers-reduced-motion: no scale at all, and a fade short enough to read as a cut. */
const REDUCED_ENTER: Transition = { duration: 0.12, ease: EASE_OUT };
const REDUCED_EXIT: Transition = { duration: 0.1, ease: EASE_IN };

export interface DialogMotionProps {
  initial: TargetAndTransition;
  animate: TargetAndTransition;
  exit: TargetAndTransition;
}

export interface DialogMotion {
  /** The dialog panel itself. */
  panel: DialogMotionProps;
  /** The scrim behind it. */
  scrim: DialogMotionProps;
}

/**
 * The motion props every dialog surface animates with, honouring
 * prefers-reduced-motion.
 *
 * Reduced motion drops `scale` from the targets ENTIRELY rather than animating
 * it instantly. Both look the same, but leaving the key out keeps the panel's
 * `transform` free of anything but its centring offset — and centring is what a
 * blanket "disable transforms" would otherwise take with it.
 *
 * Callers that centre with a transform spread their own offset over these; a
 * caller centred by layout (SecretReveal sits in a flex overlay) spreads
 * nothing and gets a transform-free panel.
 */
export function useDialogMotion(): DialogMotion {
  const reduced = useReducedMotion();

  return React.useMemo(() => {
    if (reduced) {
      const fade: DialogMotionProps = {
        initial: { opacity: 0 },
        animate: { opacity: 1, transition: REDUCED_ENTER },
        exit: { opacity: 0, transition: REDUCED_EXIT },
      };
      return { panel: fade, scrim: fade };
    }
    return {
      panel: {
        initial: { opacity: 0, scale: 0.94 },
        animate: { opacity: 1, scale: 1, transition: PANEL_ENTER },
        exit: { opacity: 0, scale: 0.96, transition: PANEL_EXIT },
      },
      scrim: {
        initial: { opacity: 0 },
        animate: { opacity: 1, transition: SCRIM_ENTER },
        exit: { opacity: 0, transition: SCRIM_EXIT },
      },
    };
  }, [reduced]);
}

/**
 * The centring offset belongs to the motion values, not to Tailwind's
 * `-translate-x-1/2 -translate-y-1/2`: motion writes the whole `transform`
 * inline, and an inline transform beats any class. Left to the classes, the
 * translate would be dropped the instant `scale` began animating and the dialog
 * would fly off into the bottom-right quadrant.
 */
const DIALOG_CENTER = { x: "-50%", y: "-50%" } as const;

type MotionDivProps = React.ComponentProps<typeof motion.div>;

function DialogOverlay({
  className,
  forceMount,
  ...motionProps
}: MotionDivProps & Pick<React.ComponentProps<typeof DialogPrimitive.Overlay>, "forceMount">) {
  return (
    <DialogPrimitive.Overlay asChild forceMount={forceMount}>
      <motion.div
        data-slot="dialog-overlay"
        className={cn(
          "fixed inset-0 z-50 bg-[var(--color-backdrop)] backdrop-blur-sm",
          className,
        )}
        {...motionProps}
      />
    </DialogPrimitive.Overlay>
  );
}

// Canonical dialog size scale: sm 440px, md 520px, lg 660px. `sm` is the default
// for raw DialogContent. The role dialogs use the compact/narrow/standard/wide
// steps in `patterns/DialogShell.tsx`; `FormDialog` and `ViewDialog` default to
// 660 (`wide`).
export type DialogSize = "sm" | "md" | "lg";

// Tailwind v4 static-extraction anchor: DIALOG_MAX_W below is a runtime
// lookup, so the JIT scanner can't see `max-w-[…]` built by interpolating a
// dynamic value into a template string. Keeping the full class literals here
// as plain text (and as the map's own values) is what makes the scanner
// generate them — do not replace this map with `` `max-w-[${rem}]` ``.
// max-w-[27.5rem] max-w-[32.5rem] max-w-[41.25rem]
export const DIALOG_MAX_W: Record<DialogSize, string> = {
  sm: "max-w-[27.5rem]",
  md: "max-w-[32.5rem]",
  lg: "max-w-[41.25rem]",
};

// Numeric px mirror of DIALOG_MAX_W (rem × 16) — the single source for the
// dialog width scale in px, for non-Tailwind consumers that need a raw number
// (e.g. the bespoke SecretReveal dialog). Keep in lockstep with DIALOG_MAX_W
// above: 27.5rem = 440, 32.5rem = 520, 41.25rem = 660.
export const DIALOG_PX: Record<DialogSize, number> = {
  sm: 440,
  md: 520,
  lg: 660,
};

/**
 * Restore focus to the trigger captured by the `Dialog` root — see the long
 * note there for why Radix's own restore cannot be relied on.
 */
function useRestoreTriggerFocus() {
  const trigger = React.useContext(DialogTriggerFocusContext);
  return React.useCallback(
    (event: Event) => {
      // A trigger whose row was deleted, or whose list refiltered, is gone.
      // Let Radix's own fallback stand — there is nowhere better to send focus.
      if (!trigger || !trigger.isConnected) return;
      event.preventDefault();
      trigger.focus();
    },
    [trigger],
  );
}

/**
 * DOM handlers React and motion both define, with different signatures — React's
 * `onDrag` takes a `DragEvent`, motion's takes a pointer event plus pan info.
 * The panel is a motion component, so the two definitions meet on it and
 * neither is assignable to the other. No dialog in the product drags or listens
 * for a CSS animation, so the honest fix is to drop them from the public prop
 * type rather than to cast the collision away at the spread.
 */
type MotionReservedHandlers =
  | "onDrag"
  | "onDragStart"
  | "onDragEnd"
  | "onAnimationStart";

type DialogContentProps = Omit<
  React.ComponentProps<typeof DialogPrimitive.Content>,
  MotionReservedHandlers
> & {
  showClose?: boolean;
  size?: DialogSize;
  /** Appended to the scrim. The pattern tier uses it to apply --color-backdrop. */
  overlayClassName?: string;
};

/**
 * The dialog's mounted surfaces — one component so that `useIsPresent` can be
 * read from INSIDE `AnimatePresence`, which is what tells us the difference
 * between "open" and "still on screen only because it is animating out".
 */
function DialogSurfaces({
  className,
  overlayClassName,
  children,
  showClose = true,
  size = "sm",
  onCloseAutoFocus,
  ...props
}: DialogContentProps) {
  // A caller's own handler still wins — `ServerDetailClient` passes one, and
  // `buckets-detail-dialogs` passes `undefined` to opt out (which `??` reads as
  // "not passed", restoring the default; that is the intended reading, since
  // what it opted out of was Radix's broken restore, not a working one).
  const restoreTriggerFocus = useRestoreTriggerFocus();

  // False for the frames the close animation is playing: the dialog is on its
  // way out but still mounted and still the topmost thing on the page. Nothing
  // behind it may be clickable through those frames, and nothing inside a dialog
  // the user has already dismissed should be either.
  //
  // While present the `style` prop is left off ENTIRELY rather than set to
  // `pointerEvents: undefined`. Radix's DismissableLayer disables pointer events
  // on the body for a modal layer and re-enables them on the layer itself with
  // its own inline `pointer-events: auto`, then spreads the incoming `style`
  // over the top — so an explicit `undefined` deletes that `auto`, the panel
  // inherits the body's `none`, and every control inside the dialog goes dead.
  const present = useIsPresent();
  const exitingStyle = present ? undefined : ({ pointerEvents: "none" } as const);

  const { panel, scrim } = useDialogMotion();

  return (
    <DialogPortal forceMount>
      <DialogOverlay
        forceMount
        className={overlayClassName}
        style={exitingStyle}
        initial={scrim.initial}
        animate={scrim.animate}
        exit={scrim.exit}
      />
      <DialogPrimitive.Content
        asChild
        forceMount
        onCloseAutoFocus={onCloseAutoFocus ?? restoreTriggerFocus}
        {...props}
      >
        <motion.div
          style={exitingStyle}
          // The centring offset rides along in every target: motion writes the
          // whole `transform` inline, so a value missing from a target is a
          // value dropped from the transform.
          initial={{ ...panel.initial, ...DIALOG_CENTER }}
          animate={{ ...panel.animate, ...DIALOG_CENTER }}
          exit={{ ...panel.exit, ...DIALOG_CENTER }}
          data-slot="dialog-content"
          className={cn(
            // max-h-[90vh] bounds the dialog to the viewport (a tall dialog does not
            // spill above/below it), the same 90vh clamp SecretReveal.module.css
            // `.card` uses.
            //
            // The width formula reads --dialog-gutter (src/styles/tokens/spacing.css:
            // "inset from the viewport edge"), not a bare spacing token: that is the
            // token DialogShell's overlay padding uses for the identical inset, so a
            // panel narrower than its max-width (the full-bleed case, below
            // --dialog-narrow) sits at the same distance from the viewport edge on
            // both sides.
            //
            // Base overflow is `overflow-y-auto`, NOT `overflow-hidden`: a RAW
            // `DialogContent` consumer that renders its own footer with no inner
            // scroll region (e.g. CreateApplicationCredentialDialog,
            // CreateKeyPairDialog) has no other escape valve once clamped at 90vh — with
            // `overflow-hidden` a tall raw dialog's footer is silently CLIPPED.
            // `overflow-y-auto` makes the WHOLE dialog scroll instead, so the footer
            // stays reachable via a real scrollbar/wheel. Composed patterns
            // (DialogShell → FormDialog/ViewDialog) override this back to
            // `overflow-hidden` on their own DialogContent (see DialogShell.tsx) so only
            // their inner `.body` scrolls and the header/footer stay pinned — the nicer
            // behavior, kept where an inner scroll region already exists.
            //
            // There is no `-translate-x-1/2 -translate-y-1/2` here: the centring
            // offset lives in DIALOG_CENTER, because motion owns `transform`
            // outright once the panel animates. See the note there.
            "fixed left-1/2 top-1/2 z-50 grid max-h-[90vh] w-[calc(100%-var(--dialog-gutter)*2)] gap-[var(--space-4)] overflow-y-auto rounded-[var(--radius-xl)] border border-[var(--border-default)] bg-popover p-[var(--space-6)] shadow-[var(--shadow-modal)] outline-none",
            DIALOG_MAX_W[size],
            className,
          )}
        >
          {children}
          {showClose && (
            <DialogPrimitive.Close
              className="absolute right-[var(--space-5)] top-[var(--space-5)] inline-flex size-7 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-muted)] outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-[var(--color-focus-ring)]"
              aria-label="Close"
            >
              <XIcon size={18} strokeWidth={1.8} />
            </DialogPrimitive.Close>
          )}
        </motion.div>
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

function DialogContent(props: DialogContentProps) {
  const open = React.useContext(DialogOpenContext);

  // No `MotionConfig reducedMotion="user"` here: that switch disables transform
  // animations wholesale, which would take the centring offset with it. The
  // preference is read in `useDialogMotion` instead, where it can drop `scale`
  // and leave the offset standing.
  return (
    <AnimatePresence>
      {open ? <DialogSurfaces key="dialog" {...props} /> : null}
    </AnimatePresence>
  );
}

function DialogHeader({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-[var(--space-2)]", className)}
      {...props}
    />
  );
}

function DialogFooter({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "flex flex-col-reverse gap-[var(--space-3)] sm:flex-row sm:justify-end",
        className,
      )}
      {...props}
    />
  );
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        // Reserve space for the absolutely-positioned close button (top-right) and
        // let long unbroken titles (e.g. a UUID-based backup name) wrap instead of
        // running under the ✕.
        "pr-[var(--space-8)] [overflow-wrap:anywhere] font-[family-name:var(--font-heading)] text-[length:var(--fs-h3)] font-bold text-[var(--text-heading)]",
        className,
      )}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "font-[family-name:var(--font-body)] text-[length:var(--fs-sm)] leading-[var(--lh-normal)] text-[var(--text-body)]",
        className,
      )}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogTrigger,
  DialogPortal,
  DialogClose,
  DialogOverlay,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
};
