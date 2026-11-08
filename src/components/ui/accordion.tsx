"use client"

import * as React from "react"
import { ChevronDownIcon } from "lucide-react"
import { Accordion as AccordionPrimitive } from "radix-ui"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"

import { cn } from "@/lib/utils"
import {
  DISCLOSURE_CHEVRON_TURN,
  DISCLOSURE_COLLAPSE,
  DISCLOSURE_EXPAND,
  DISCLOSURE_NO_MOTION,
} from "@/components/ui/disclosure-motion"

/**
 * The detail-page section accordion.
 *
 * It expands and collapses on the product's one disclosure motion, shared with
 * `ui/collapsible` through `ui/disclosure-motion` — height under a short fade,
 * and a chevron that turns on its own shorter clock. The section pushes the
 * sections below it apart over frames rather than snapping them down.
 *
 * The content does not use shadcn's `animate-accordion-up` / `-down` classes:
 * this product defines no such `@keyframes`, so they resolve to nothing, and
 * `transition-all` cannot animate `height: auto` — every section would open
 * and shut in a single frame.
 */

/**
 * Which item values are open, mirrored from the Root down to each Item.
 *
 * Radix keeps this in a scoped context, and a scoped context is not readable
 * from outside the primitive package — but `AccordionContent` needs it,
 * because it, not Radix, owns the mount: the Radix content is
 * `forceMount`ed and `AnimatePresence` decides when it goes away, so that the
 * collapse has frames to run in.
 */
const AccordionOpenValuesContext = React.createContext<readonly string[]>([])

/** Whether THIS item is open — read by its trigger's chevron and its content. */
const AccordionItemOpenContext = React.createContext(false)

type AccordionProps = React.ComponentProps<typeof AccordionPrimitive.Root>

function Accordion(props: AccordionProps) {
  // `type="single"` and `type="multiple"` disagree about whether these are a
  // string or an array, and the Root's props are a discriminated union on
  // `type`. Read them off in the shape they share, and hand the union straight
  // back to Radix below — this only mirrors the answer, it does not own it.
  const { value, defaultValue, onValueChange } = props as {
    value?: string | string[]
    defaultValue?: string | string[]
    onValueChange?: (value: string | string[]) => void
  }

  // Radix stays the owner of the state in both cases: a controlled consumer
  // (every detail page) passes `value`, and an uncontrolled one is tracked
  // here off the same `onValueChange` Radix fires anyway.
  const [selfValue, setSelfValue] = React.useState(defaultValue)
  const current = value ?? selfValue
  const openValues = React.useMemo(
    // `type="single" collapsible` closes by reporting "", which is not an open item.
    () => (Array.isArray(current) ? current : current ? [current] : []),
    [current]
  )

  const handleValueChange = React.useCallback(
    (next: string | string[]) => {
      if (value === undefined) setSelfValue(next)
      onValueChange?.(next)
    },
    [value, onValueChange]
  )

  const rootProps = { ...props, onValueChange: handleValueChange } as AccordionProps

  return (
    <AccordionOpenValuesContext.Provider value={openValues}>
      <AccordionPrimitive.Root
        data-slot="accordion"
        className="flex flex-col gap-4"
        {...rootProps}
      />
    </AccordionOpenValuesContext.Provider>
  )
}

function AccordionItem({
  className,
  value,
  ...props
}: React.ComponentProps<typeof AccordionPrimitive.Item>) {
  const openValues = React.useContext(AccordionOpenValuesContext)

  return (
    <AccordionItemOpenContext.Provider value={openValues.includes(value)}>
      <AccordionPrimitive.Item
        data-slot="accordion-item"
        value={value}
        className={cn(
          "overflow-hidden rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--color-surface)]",
          className
        )}
        {...props}
      />
    </AccordionItemOpenContext.Provider>
  )
}

function AccordionTrigger({
  className,
  children,
  meta,
  ...props
}: React.ComponentProps<typeof AccordionPrimitive.Trigger> & {
  /** Optional right-aligned summary; fades out when the section is open. */
  meta?: React.ReactNode;
}) {
  const open = React.useContext(AccordionItemOpenContext)
  const reduced = useReducedMotion()

  return (
    // Radix's Header defaults to h3; detail pages put these sections directly
    // under the page h1, so h3 skips a level (axe `heading-order`).
    <AccordionPrimitive.Header asChild>
      <h2 className="flex">
        <AccordionPrimitive.Trigger
          data-slot="accordion-trigger"
          className={cn(
            "group flex w-full cursor-pointer items-center gap-4 border-none bg-transparent px-6 py-[18px] text-left font-[family-name:var(--font-heading)] text-[length:var(--fs-h4)] font-semibold text-[var(--text-heading)] outline-none transition-all focus-visible:ring-[3px] focus-visible:ring-[var(--color-focus-ring)] disabled:pointer-events-none disabled:opacity-50",
            className
          )}
          {...props}
        >
          <span className="flex min-w-0 shrink-0 items-center gap-2.5">
            {children}
          </span>
          {meta != null && (
            <span className="ml-auto min-w-0 truncate text-right font-[family-name:var(--font-body)] text-[length:var(--fs-sm)] font-normal text-[var(--text-muted)] opacity-100 transition-opacity duration-[var(--dur-fast)] group-data-[state=open]:opacity-0">
              {meta}
            </span>
          )}
          {/* The turn is written inline by motion, and an inline transform
              beats a class — so nothing else may declare `transform` here.
              `initial={false}` so a section that mounts already open shows its
              chevron turned rather than turning it on arrival. */}
          <motion.span
            data-slot="accordion-chevron"
            className="pointer-events-none flex shrink-0 items-center text-[var(--text-muted)]"
            initial={false}
            animate={{ rotate: open ? 180 : 0 }}
            transition={reduced ? DISCLOSURE_NO_MOTION : DISCLOSURE_CHEVRON_TURN}
          >
            <ChevronDownIcon className="size-[18px]" strokeWidth={2} />
          </motion.span>
        </AccordionPrimitive.Trigger>
      </h2>
    </AccordionPrimitive.Header>
  )
}

// `text-sm` carries a UNITLESS line-height (1.428571) in Tailwind v4, which
// inherits into every descendant and scales by its own font-size — 11px labels
// render 15.71 instead of 14, 13px mono 18.57 instead of 17. The accordion
// content sets no line-height of its own, so `leading-[normal]` restores the
// same font-metric default globals.css already establishes on `html, body`.
// Keep the font-size: descendants inherit 14px from it.
const CONTENT_BOX = "overflow-hidden text-sm leading-[normal]"

// The section's own rule and padding live INSIDE the clipped box. On the box
// itself they would be height it already has before the animation starts: the
// expand would begin at a visible hairline and 40px of padding rather than at
// nothing, and the collapse would end there — a pop at each end, and every
// section below jumping by that much.
const CONTENT_INNER = "border-t border-[var(--border-subtle)] px-6 pb-[22px] pt-[18px]"

/**
 * The animated section body.
 *
 * `AnimatePresence` is here because the content genuinely LEAVES the DOM when
 * the section is shut — Radix's own semantics, and the one worth keeping: a
 * collapsed section holds whole tables of links and row actions, and content
 * that is only clipped out of sight stays in the tab order and stays readable
 * to a screen reader. So it unmounts, and `AnimatePresence` is what gives the
 * collapse frames to run in before it does.
 *
 * Inside it, `AccordionPrimitive.Content` is `forceMount`ed and composed
 * `asChild` onto a `motion.div`, so Radix hands its props and its ref down to a
 * real DOM element. `forceMount` is what stops Radix's own `Presence` from
 * deleting the children the instant the section closes, which would leave the
 * exit animating an empty box.
 *
 * Toggling faster than the animation is safe and needs no guard: the mounted
 * child keeps a stable key, so a re-open mid-collapse hands `AnimatePresence`
 * back the SAME element and motion retargets it from wherever it currently is,
 * rather than mounting a second copy alongside the one still leaving. In
 * `type="single"`, that is also what lets the section opening and the section
 * closing run against each other with no pause between them.
 */
function AccordionContent({
  className,
  children,
  ...props
}: React.ComponentProps<typeof AccordionPrimitive.Content>) {
  const open = React.useContext(AccordionItemOpenContext)
  const reduced = useReducedMotion()

  // No motion at all under a reduced-motion preference: the section is simply
  // there or not there. Radix already does exactly that, so this branch hands
  // the job back rather than animating a duration of zero. Both branches build
  // the same two elements, so the structure a caller styles against does not
  // depend on a motion preference.
  if (reduced) {
    return (
      <AccordionPrimitive.Content
        data-slot="accordion-content"
        className={CONTENT_BOX}
        {...props}
      >
        <div className={cn(CONTENT_INNER, className)}>{children}</div>
      </AccordionPrimitive.Content>
    )
  }

  return (
    <AnimatePresence initial={false}>
      {open ? (
        <AccordionPrimitive.Content asChild forceMount {...props}>
          <motion.div
            key="accordion-content"
            data-slot="accordion-content"
            className={CONTENT_BOX}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1, transition: DISCLOSURE_EXPAND }}
            exit={{ height: 0, opacity: 0, transition: DISCLOSURE_COLLAPSE }}
          >
            <div className={cn(CONTENT_INNER, className)}>{children}</div>
          </motion.div>
        </AccordionPrimitive.Content>
      ) : null}
    </AnimatePresence>
  )
}

export { Accordion, AccordionItem, AccordionTrigger, AccordionContent }
