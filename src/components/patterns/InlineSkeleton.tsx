/**
 * InlineSkeleton — the pattern-tier home for a single inline loading bar.
 *
 * Composed loading SURFACES have owners: `DetailSkeleton` (detail kit) and
 * `SectionState` (this tier) draw whole page/section placeholders. This is the
 * home for the one-off bar a screen places inside its own layout — an Overview
 * panel row, a summary counter, a picker option, the Email value on Settings —
 * so a screen does not reach past the tier into `@/components/ui/skeleton`.
 *
 * The value is the single convergence point: every skeleton surface composes
 * one gradient shimmer, defined once in `skeleton.module.css`, and this
 * primitive is no exception.
 *
 * The API is deliberately just the primitive's: exactly one element, the
 * caller's `className` sizes it, and every other prop (`data-testid`,
 * `aria-*`) passes straight through. Callers keep their own sizing classes.
 */
import type * as React from "react";

import { Skeleton } from "@/components/ui/skeleton";

export type InlineSkeletonProps = React.HTMLAttributes<HTMLDivElement>;

export function InlineSkeleton(props: InlineSkeletonProps) {
  return <Skeleton {...props} />;
}
