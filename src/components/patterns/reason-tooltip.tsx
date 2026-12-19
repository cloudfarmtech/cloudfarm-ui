"use client";

// ReasonTooltip — the one accessible carrier for "why is this disabled" /
// "what does this mean" explanatory text, replacing a native `title=`
// attribute (invisible to keyboard users, unreliable for screen readers).
// A native `disabled` button never fires the pointer/focus events Radix's
// TooltipTrigger needs, and a badge or plain text is not focusable at all —
// so such a child is wrapped in a focusable span that carries the trigger.
// An ENABLED button or link is already a Tab stop: it becomes the trigger
// itself, so Tab stops once and the reason describes the element that has
// focus.
//
// It is also SLOTTABLE ITSELF: anything a parent `asChild` Slot clones onto
// it — a Dropdown trigger's click handler and aria state, a DialogTrigger's
// ref — is forwarded to the child element. Without that, those props would
// land on a plain function component's props object and be silently dropped,
// and `<Dropdown trigger={<ReasonTooltip>…</ReasonTooltip>}>` would render a
// menu that never opens.
import * as React from "react";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Slot } from "@/components/ui/slot";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

// `title` is omitted deliberately. Forwarding pass-through props reopens the
// one attribute this component exists to replace — a native tooltip that is
// invisible to the keyboard — so the type refuses it at every call site.
export interface ReasonTooltipProps extends Omit<React.HTMLAttributes<HTMLElement>, "title"> {
  /** Empty/undefined renders children with no wrapper at all — a control
   *  with nothing to explain renders exactly as it would without this one. */
  reason?: React.ReactNode;
  children: React.ReactNode;
}

const FOCUSABLE_TAGS = new Set(["button", "input", "select", "textarea"]);

/** True for a child that takes focus on its own: an enabled native control,
 *  a link with an href, or an enabled Button / IconButton. Anything else (a
 *  disabled control, a badge, text) needs the focusable wrapper. */
function focusesItself(child: React.ReactElement<{ disabled?: boolean; href?: string }>): boolean {
  if (child.props.disabled) return false;
  if (typeof child.type === "string") {
    return FOCUSABLE_TAGS.has(child.type) || (child.type === "a" && child.props.href != null);
  }
  return child.type === Button || child.type === IconButton;
}

export const ReasonTooltip = React.forwardRef<HTMLElement, ReasonTooltipProps>(
  function ReasonTooltip({ reason, children, ...rest }, ref) {
    // Forwarded props go to the CHILD, never to the tooltip's wrapper span.
    // That keeps trigger identity the same whether or not `reason` is set:
    // adding an explanation to a disabled control must never turn it into
    // one that opens a menu, and a focus-return ref must land on the real
    // control rather than on a span that merely contains it.
    //
    // The gate is the child's shape, not whether `rest` happens to be empty —
    // a condition on what the parent passed would make this contract
    // untestable in isolation. A valid element is always exactly one child,
    // which is Slot's own slottable test, because Slot THROWS ("failed to slot
    // onto its children") for a single non-element child rather than passing
    // it through; children like that must keep rendering bare.
    const slottable = React.isValidElement(children);
    const child = slottable ? (
      <Slot ref={ref} {...rest}>
        {children}
      </Slot>
    ) : (
      children
    );

    if (!reason) return child;
    const selfTrigger = slottable && focusesItself(children as React.ReactElement<{ disabled?: boolean; href?: string }>);
    // No provider of its own: the Tooltip shares the nearest one, or mounts
    // one when rendered alone (components/ui/tooltip.tsx).
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          {selfTrigger ? (
            child
          ) : (
            <span tabIndex={0} className="inline-flex">
              {child}
            </span>
          )}
        </TooltipTrigger>
        <TooltipContent>{reason}</TooltipContent>
      </Tooltip>
    );
  },
);
