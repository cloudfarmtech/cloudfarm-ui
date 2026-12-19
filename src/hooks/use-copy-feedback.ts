"use client";

import * as React from "react";

import { copyToClipboard } from "@/lib/clipboard";

/** How long a copy control reads "Copied" before it reverts. */
export const COPIED_FEEDBACK_MS = 1400;

/**
 * The one copy-and-confirm behaviour behind every copy control: `copy`
 * writes the value, and only once the write lands does `copied` turn true,
 * for COPIED_FEEDBACK_MS. Copying again restarts the window; unmounting
 * clears it. `copy` resolves whether the write landed, so a caller can add
 * its own success effect (a toast).
 */
export function useCopyFeedback(): { copied: boolean; copy: (value: string) => Promise<boolean> } {
  const [copied, setCopied] = React.useState(false);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const copy = React.useCallback(async (value: string) => {
    const ok = await copyToClipboard(value);
    if (!ok) return false;
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
    return true;
  }, []);

  return { copied, copy };
}
