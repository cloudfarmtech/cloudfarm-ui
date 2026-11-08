import * as React from "react";

import { cn } from "@/lib/utils";

// Multi-line field matching Input's border, focus ring and disabled treatment. Focus
// uses the focus tokens (--color-ring / --color-focus-ring), never brand/primary
// (CONTRIBUTING.md, "Accessibility baseline"). Default border is `--border-subtle`,
// the same as Input — see input.tsx's comment.
//
// `block` (not the UA default `inline-block`): a `<textarea>` left inline-level
// reserves a few px of phantom space below it for descenders, the classic
// "gap under a replaced element". This primitive has no wrapping flex column to
// blockify it, so it blockifies itself directly.
interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  /** Render the value in the monospace token face — pasted machine material
   *  (a PEM block, a public key) reading as machine material. Same mono face
   *  and same API shape as `Input`'s `mono`, and the same normal weight, but one
   *  step smaller — `--fs-value-mono` (13) rather than `Input`'s
   *  `--fs-control-mono` (14): `Input` carries a single short value (an ID,
   *  a CIDR) that has to hold its own inline, while this is a multi-line
   *  block of pasted machine material, where the denser, unemphasised
   *  setting reads as the payload it is instead of as shouted prose.
   *  Deliberately NOT `--fs-control-mono` (14): that step is for a single-line
   *  field whose value has to hold its own inline, and raising this block to
   *  meet it would reverse the reasoning above. */
  mono?: boolean;
}

export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ className, rows = 4, mono = false, ...props }, ref) => (
    <textarea
      ref={ref}
      rows={rows}
      className={cn(
        "cf-field block w-full resize-y rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-card px-4 py-[var(--field-pad-y)] text-[length:var(--fs-control)] leading-[var(--lh-normal)] text-foreground outline-none transition-[color,background-color,border-color,box-shadow] placeholder:text-muted-foreground",
        "font-[family-name:var(--font-body)]",
        "focus-visible:border-[var(--color-ring)] focus-visible:ring-[3px] focus-visible:ring-[var(--color-focus-ring)]",
        "aria-[invalid=true]:border-destructive aria-[invalid=true]:focus-visible:ring-0",
        "disabled:cursor-default disabled:bg-[var(--color-surface-muted)] disabled:opacity-70",
        mono && "font-[family-name:var(--font-mono)] text-[length:var(--fs-value-mono)] font-normal",
        className,
      )}
      {...props}
    />
  ),
);
Textarea.displayName = "Textarea";
