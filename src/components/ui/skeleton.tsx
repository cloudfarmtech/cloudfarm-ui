import * as React from "react";

import { cn } from "@/lib/utils";

import styles from "./skeleton.module.css";

// Loading placeholder. The shimmer is owned by `.skel` in skeleton.module.css.
export function Skeleton({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn(styles.skel, className)} {...props} />;
}
