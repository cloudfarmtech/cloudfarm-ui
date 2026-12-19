"use client";

/**
 * DetailHeader — the header scaffold every resource detail page opens with.
 *
 * icon + name (fixed max-width, middle-truncate + tooltip + copy) · inline
 * status · ID line (label + value + copy + trailing badges) · caller-owned
 * action bar. Callers own the `actions` slot and follow the action-bar
 * convention: max two visible buttons + a single "More" dropdown; Delete always
 * last, destructive.
 */

import * as React from "react";

import { cn } from "@/lib/utils";
import { useCopyFeedback } from "@/hooks/use-copy-feedback";
import { Glyph } from "@/components/icons";
import { StatusIndicator, type StatusKind } from "@/components/patterns/status-indicator";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

import styles from "./DetailHeader.module.css";

/** Internal copy affordance — dedupes the name-copy and id-copy behaviour:
 *  click copies `value` and flips to a "Copied" state (check glyph) for the
 *  shared `useCopyFeedback` window. Used for both the name and the ID. */
function CopyButton({
  value,
  label,
  glyphSize,
}: {
  value: string;
  label: string;
  glyphSize: number;
}) {
  const { copied, copy: copyValue } = useCopyFeedback();
  const copy = () => void copyValue(value);

  const text = copied ? "Copied" : label;

  return (
    <button
      type="button"
      className={cn(styles.copyButton, copied && styles.copyButtonCopied)}
      onClick={copy}
      title={text}
      aria-label={text}
    >
      <Glyph name={copied ? "check" : "copy"} size={glyphSize} strokeWidth={1.7} />
    </button>
  );
}

const TAIL = 7;

export function DetailHeader({
  icon,
  title,
  statusKind,
  statusLabel,
  statusNote,
  statusSlot,
  id,
  idNoun,
  badges,
  actions,
  showNameCopy = true,
}: {
  /** Resource glyph, left of the title. */
  icon: React.ReactNode;
  /** Resource name. Middle-truncates (head…tail) when it exceeds the fixed
   *  max-width; the full value is always available via tooltip + copy. */
  title: string;
  statusKind?: StatusKind;
  statusLabel?: string;
  statusNote?: string;
  /** Overrides the default single `StatusIndicator` with a custom node — for a
   *  resource whose header carries more than one status axis (e.g. Load
   *  Balancers' operating+provisioning pair). Ignores statusKind/statusLabel/
   *  statusNote when present. */
  statusSlot?: React.ReactNode;
  id: string;
  /** Copy affordance noun, e.g. "instance", "volume", "network". */
  idNoun: string;
  /** Trailing the ID on the secondary line. */
  badges?: React.ReactNode;
  /** Caller-owned action bar, rendered as the header's 2nd flex child. */
  actions?: React.ReactNode;
  /**
   * Suppress the name-copy button. Defaults to `true`. The one caller that
   * sets it `false` is `/key-manager/[id]`: when a secret has no name and
   * `title` IS its short id, the ID line directly beneath already copies that
   * exact string, so a second copy button for the same value is noise. Not a
   * fit for every resource — most names and ids differ — so this is opt-in per
   * caller.
   */
  showNameCopy?: boolean;
}) {
  // A title of TAIL chars or fewer yields head "" and tail = the whole title.
  const head = title.slice(0, -TAIL);
  const tail = title.slice(-TAIL);

  const titleStartRef = React.useRef<HTMLSpanElement>(null);
  const [truncated, setTruncated] = React.useState(false);
  const [tooltipOpen, setTooltipOpen] = React.useState(false);

  React.useEffect(() => {
    const el = titleStartRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const check = () => setTruncated(el.scrollWidth > el.clientWidth);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [title]);

  const heading = (
    <h1
      className={styles.title}
      // The name is split into two spans for middle-truncation; without an
      // explicit label the accessible name is computed from the children and
      // Chromium inserts a space at the head/tail boundary ("web-prod -01").
      // Pin it to the real full name so AT and heading queries see it verbatim.
      aria-label={title}
      title={title}
      tabIndex={truncated ? 0 : undefined}
    >
      <span ref={titleStartRef} className={styles.titleStart}>{head}</span>
      <span className={styles.titleEnd}>{tail}</span>
    </h1>
  );

  return (
    <div className={styles.header}>
      <div className={styles.headerMain}>
        <div className={styles.titleRow}>
          <span className={styles.icon}>{icon}</span>
          <div className={styles.nameGroup}>
            {/* The Tooltip wraps the heading whether or not the title is clipped,
                and only opens while it is. Wrapping it conditionally would
                remount the <h1> on every toggle, leaving the ResizeObserver
                above watching a detached span. */}
            <Tooltip open={truncated && tooltipOpen} onOpenChange={setTooltipOpen}>
              <TooltipTrigger asChild>{heading}</TooltipTrigger>
              {/* `side="bottom"` is the placement for a trigger in a header, not
                  a redundant restatement of the default — top would cover
                  the very title it reveals. Keep it explicit. */}
              <TooltipContent side="bottom">{title}</TooltipContent>
            </Tooltip>
            {showNameCopy && <CopyButton value={title} label="Copy name" glyphSize={15} />}
          </div>
          {statusSlot ? (
            statusSlot
          ) : statusKind && statusLabel ? (
            <StatusIndicator kind={statusKind} label={statusLabel} note={statusNote} />
          ) : null}
        </div>
        <div className={styles.idLine}>
          <span className={styles.idLabel}>ID</span>
          <span className={styles.idValue}>{id}</span>
          <CopyButton value={id} label={`Copy ${idNoun} ID`} glyphSize={14} />
          {badges ? <span className={styles.badges}>{badges}</span> : null}
        </div>
      </div>
      {actions}
    </div>
  );
}
