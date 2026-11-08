import * as React from "react";

import { cn } from "@/lib/utils";

import styles from "./skeleton.module.css";

// Loading placeholder — the single shimmer definition in the product (base
// --color-skeleton / sweep --color-surface-muted). Every other skeleton surface
// composes `styles.skel` rather than declaring its own animation.
export function Skeleton({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn(styles.skel, className)} {...props} />;
}
