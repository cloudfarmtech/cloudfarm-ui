"use client";

// ReasonTooltip — the one accessible carrier for "why is this disabled" /
// "what does this mean" explanatory text, replacing a native `title=`
// attribute (invisible to keyboard users, unreliable for screen readers).
// Neither Button nor IconButton supports asChild/Slot, and a native
// `disabled` button never fires the pointer/focus events Radix's
// TooltipTrigger needs anyway — so this wraps the child in a focusable span
// instead of trying to put the trigger directly on the child.
//
// It is also SLOTTABLE ITSELF: anything a parent `asChild` Slot clones onto
// it — a Dropdown trigger's click handler and aria state, a DialogTrigger's
// ref — is forwarded to the child element. Without that, those props would
// land on a plain function component's props object and be silently dropped,
// and `<Dropdown trigger={<ReasonTooltip>…</ReasonTooltip>}>` would render a
// menu that never opens.
import * as React from "react";
import { Slot } from "@/components/ui/slot";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

// `title` is omitted deliberately. Forwarding pass-through props reopens the
// one attribute this component exists to replace — a native tooltip that is
// invisible to the keyboard — so the type refuses it at every call site.
export interface ReasonTooltipProps extends Omit<React.HTMLAttributes<HTMLElement>, "title"> {
  /** Empty/undefined renders children with no wrapper at all — a control
   *  with nothing to explain renders exactly as it would without this one. */
  reason?: React.ReactNode;
  children: React.ReactNode;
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
    // untestable in isolation. It mirrors Slot's own slottable test exactly,
    // because Slot THROWS ("failed to slot onto its children") for a single
    // non-element child rather than passing it through; children like that
    // must keep rendering bare.
    const slottable = React.Children.count(children) === 1 && React.isValidElement(children);
    const child = slottable ? (
      <Slot ref={ref} {...rest}>
        {children}
      </Slot>
    ) : (
      children
    );

    if (!reason) return <>{child}</>;
    // A local TooltipProvider makes this component self-contained — it works
    // standalone in any render context (including a bare unit test) without
    // depending on the app root's provider tree (src/app/providers.tsx).
    // Radix tolerates a nested/redundant provider harmlessly; the same
    // convention is already used in security-group-cells.tsx.
    return (
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <span tabIndex={0} className="inline-flex">
              {child}
            </span>
          </TooltipTrigger>
          <TooltipContent>{reason}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    );
  },
);
