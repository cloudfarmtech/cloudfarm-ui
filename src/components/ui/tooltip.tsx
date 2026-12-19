"use client"

/**
 * Tooltip — the product's one hover/focus explanation bubble.
 *
 * A hint slot and a tooltip answer the same kind of question ("what does this
 * mean, and what does it cost me?"); the choice between them is length and
 * persistence. A hint is visible copy the operator reads without asking; a
 * tooltip is the same explanation, revealed on demand, for a control too small
 * to carry it. Anything longer than two sentences is a hint, not a tooltip.
 *
 * Geometry, placement and timing live in this file, which every tooltip in the
 * product renders through. A call site sets `side` and its content — never a
 * width, an offset or a delay:
 *
 *   side       Top by default, flipping to bottom when there is no room above
 *              the trigger. The flip is Radix's, so `avoidCollisions` stays at
 *              its default and a call site never picks a side to dodge a
 *              collision. A trigger in a dialog header or a table's first row
 *              passes `side="bottom"` so the bubble never covers the title it
 *              explains (DetailHeader).
 *   width      fit-content up to --tooltip-max-width (320px). ONE cap
 *              everywhere; it does not adapt to window or dialog size, so
 *              identical text wraps identically on every screen. The narrowest
 *              dialog step (440px) less two 24px gutters leaves 392px, so 320
 *              fits inside all four dialog widths with margin. What keeps a
 *              bubble inside a dialog is the cap, not a bounding box — the
 *              content is portalled to the body and is never clipped by the
 *              dialog's own overflow.
 *   wrapping   left-aligned, --fs-xs, --tooltip-line-height. Deliberately NOT
 *              `text-balance`: balancing reads badly from three lines up, which
 *              is the length the cap produces.
 *   breaking   `wrap-anywhere` (overflow-wrap: anywhere). SubResourceTable and
 *              DetailHeader feed this raw cell values — UUIDs, certificate
 *              fingerprints, ARN-shaped names with no space to wrap at — and
 *              without a wrap rule the token spills out of the box. With the
 *              `max-width` clamp in place `break-word` wraps the same
 *              fingerprint identically; `anywhere` also holds where nothing
 *              else clamps the box.
 *   offset     --space-1 from the trigger.
 *   collision  --space-2 of padding from the viewport edge.
 *   timing     pointer open after 500ms; a neighbour opening within 300ms of
 *              the last one skips its own delay. Keyboard focus opens with no
 *              delay (Radix), so a focus-driven test needs no timer handling.
 *
 * Content rules:
 *   - One sentence, two at most. Sentence case, no terminal period on a
 *     fragment.
 *   - Never interactive: no link, button or input inside a tooltip. Content
 *     that needs a control is a Popover.
 *   - Never the sole carrier: the same string is also the trigger's accessible
 *     name. Information reachable only by hovering is information a keyboard
 *     or screen-reader operator does not have.
 *   - `max-w-none` is the one closed exception to the width cap, used by the
 *     rule-count mini-table in security-group-cells, whose content is a
 *     structured label/value list rather than prose. A new `max-w-none`
 *     tooltip is not added.
 *
 * The timing defaults live on THIS wrapper. Every Tooltip shares the nearest
 * TooltipProvider — in the app, the one in src/app/providers.tsx — so the skip
 * window spans the whole page: once one tooltip has shown, the next opens at
 * once. A Tooltip with no provider above it (a component rendered on its own,
 * in a test) mounts one for itself, so no component needs its own provider.
 */

import * as React from "react"
import { Tooltip as TooltipPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"

/** True below a TooltipProvider, so a Tooltip knows whether to mount its own. */
const HasTooltipProvider = React.createContext(false)

function TooltipProvider({
  // Pointer open delay and skip window; see "timing" in the file header.
  delayDuration = 500,
  skipDelayDuration = 300,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <HasTooltipProvider.Provider value>
      <TooltipPrimitive.Provider
        data-slot="tooltip-provider"
        delayDuration={delayDuration}
        skipDelayDuration={skipDelayDuration}
        {...props}
      />
    </HasTooltipProvider.Provider>
  )
}

function Tooltip(props: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  const root = <TooltipPrimitive.Root data-slot="tooltip" {...props} />
  return React.useContext(HasTooltipProvider) ? root : <TooltipProvider>{root}</TooltipProvider>
}

function TooltipTrigger(props: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />
}

function TooltipContent({
  className,
  // --space-1 / --space-2. These are Floating UI numbers, not CSS lengths, so
  // they cannot be `var(--space-1)`; the tokens they mirror are named here
  // instead. The raw-px ratchet reads src/**/*.module.css only and never sees
  // these, but they are still fixed values, not free numbers.
  sideOffset = 4,
  collisionPadding = 8,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn(
          "z-50 w-fit max-w-[var(--tooltip-max-width)] origin-(--radix-tooltip-content-transform-origin) animate-in wrap-anywhere rounded-md bg-foreground px-3 py-1.5 text-left text-[length:var(--fs-xs)] leading-[var(--tooltip-line-height)] text-background fade-in-0 zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95",
          className
        )}
        {...props}
      >
        {children}
        <TooltipPrimitive.Arrow className="z-50 size-2.5 translate-y-[calc(-50%_-_2px)] rotate-45 rounded-[2px] bg-foreground fill-foreground" />
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  )
}

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider }
