"use client";

// CopyButton — the copy affordance that sits ON a machine-material surface: a
// command block (CommandBlock), a read-only mono block, an inline mono value
// inside a dialog. It is a borderless icon on the field's own surface — not a
// second box — with a 1.4s "Copied" dwell.
//
// Two other copy controls exist and are not unified with this one: the
// exported `CopyButton` in `ValueCell.tsx` (14px icon, 1600ms dwell, no
// `floating` mode) and the private one in `DetailHeader.tsx` for the detail
// header's identity line.
import * as React from "react";

import { Glyph } from "@/components/icons";
import { useCopyFeedback } from "@/hooks/use-copy-feedback";
import { cn } from "@/lib/utils";

import styles from "./CopyButton.module.css";

export interface CopyButtonProps {
  /** The string written to the clipboard. */
  value: string;
  /** What is being copied, lower case ("command", "public key") — the
   *  accessible name reads "Copy command" / "Copied command". @default "command" */
  label?: string;
  /** Overlay the control on the surface it copies from (absolute, top/right
   *  `--space-2`, surface fill) instead of sitting inline. @default false */
  floating?: boolean;
  className?: string;
}

export function CopyButton({ value, label = "command", floating = false, className }: CopyButtonProps) {
  const { copied, copy } = useCopyFeedback();

  // A caller's label may already start with "Copy " ("Copy the OpenSSL
  // command") — stripped so the accessible name never doubles up into
  // "Copy Copy the OpenSSL command" / "Copied Copy the OpenSSL command".
  const subject = label.replace(/^copy\s+/i, "");
  const verb = copied ? "Copied" : "Copy";

  return (
    <button
      type="button"
      className={cn(styles.copyButton, floating && styles.floating, copied && styles.copied, className)}
      title={verb}
      aria-label={`${verb} ${subject}`}
      // A denied clipboard permission just leaves the button un-ticked.
      onClick={() => void copy(value)}
    >
      <Glyph name={copied ? "check" : "copy"} size={13} strokeWidth={copied ? 2.2 : 1.7} />
    </button>
  );
}
