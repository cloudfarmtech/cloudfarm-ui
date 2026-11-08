"use client";

import * as React from "react";

import { LayoutGroup, motion, useReducedMotion } from "motion/react";

import { CountPill } from "@/components/patterns/EligibilityCount";

// Two-column "transfer" / dual-listbox: an Available column and an Attached
// column. Click any card to move it across. Each side shows a count badge; an
// empty column shows a dashed placeholder with custom copy. Icons render bare
// (no filled chip). The add arrow uses Info blue, the remove arrow uses danger,
// so direction reads at a glance. Controlled: `value` is a `{ [optionValue]:
// true }` map of what's currently attached; `onChange` receives the next map.
// Selection tone uses Info, never the brand primary.

export interface TransferOption {
  value: string;
  label?: React.ReactNode;
  /** Secondary monospace line (CIDR, port range, fingerprint, etc). */
  description?: React.ReactNode;
}

export interface TransferListProps {
  /** Options as `[value, description]` tuples or `{ value, label, description }` objects. */
  options: Array<[string, React.ReactNode] | TransferOption>;
  /** Controlled map of attached values: `{ [optionValue]: true }`. */
  value?: Record<string, boolean>;
  /** Receives the next attached map when a card is moved. */
  onChange?: (next: Record<string, boolean>) => void;
  /** Optional leading icon, rendered bare on every row (no filled chip). */
  icon?: React.ReactNode;
  /** @default 'Available' */
  availableLabel?: string;
  /** @default 'Attached' */
  attachedLabel?: string;
  /** Placeholder copy when the Available column is empty. */
  availableEmpty?: React.ReactNode;
  /** Placeholder copy when the Attached column is empty. */
  attachedEmpty?: React.ReactNode;
  /** Optional helper line shown beneath the columns with an info glyph. */
  helper?: React.ReactNode;
  /** Min height of each column body. Defaults to `--transfer-column-min-h`,
   *  the token a loading placeholder standing in for this tray reads too. */
  minHeight?: number | string;
  style?: React.CSSProperties;
}

interface NormalizedOption {
  value: string;
  label: React.ReactNode;
  description?: React.ReactNode;
}

function normalize(
  options: TransferListProps["options"],
): NormalizedOption[] {
  return (options || []).map((o) =>
    Array.isArray(o)
      ? { value: o[0], description: o[1], label: o[0] }
      : { value: o.value, label: o.label != null ? o.label : o.value, description: o.description },
  );
}

/*
 * Move animation: a card doesn't vanish from one column and reappear in the
 * other — `layoutId` (shared within the `LayoutGroup` each TransferList
 * instance opens, namespaced by `useId()` so two dialogs on screen at once
 * never cross-match) tells Motion it's the same object, and it flies from its
 * old slot to its new one. `layout` on every row is what lets the ones left
 * behind close the gap instead of jumping. No `exit` is defined anywhere in
 * this file — deliberately: the old instance is meant to disappear the
 * instant its `layoutId` twin appears elsewhere, not fade, and giving it an
 * exit would also pull it into `AnimatePresence`'s async unmount, which
 * resolves outside `act()` and leaves both instances in the DOM for a tick
 * (a consumer's synchronous `fireEvent.click` assertion would see two rows
 * for the one value). Plain mount/unmount stays fully synchronous.
 *
 * The landing tint reuses the data-table "row flash" technique
 * (src/components/ui/data-table.tsx): a background-image LAYER animates a
 * `--cf-row-flash` custom property from 1 to 0, so it can fade out without
 * fighting the row's own `background` (hover/selection). Attached gets the
 * Info tint, back-to-Available gets the neutral tint, matching the arrows'
 * existing colour language. What gates it to real moves — rather than every
 * row on first paint — is `justArrived`, computed from `TransferList`'s own
 * "which value moved, and to where" state and passed in as a prop: it is
 * only ever true for the one row that a moment ago wasn't there. `initial`
 * only ever runs at mount, so a false `justArrived` at mount time means no
 * flash, permanently, for that mounted instance.
 */
const MOVE_TRANSITION = {
  layout: { type: "spring", visualDuration: 0.3, bounce: 0.08 },
  scale: { duration: 0.08 },
} as const;
const MOVE_TRANSITION_REDUCED = { duration: 0 } as const;

const FLASH_ENTER = { "--cf-row-flash": { type: "tween", duration: 0.4 } } as const;
const FLASH_ENTER_REDUCED = { "--cf-row-flash": { duration: 0 } } as const;

function flashLayer(attached: boolean) {
  const tint = attached ? "var(--color-info-tint)" : "var(--color-neutral-tint)";
  const stop = `color-mix(in srgb, ${tint} calc(var(--cf-row-flash, 0) * 100%), transparent)`;
  return `linear-gradient(${stop}, ${stop})`;
}

function Row({
  opt,
  attached,
  icon,
  layoutNamespace,
  reduced,
  justArrived,
  onMove,
}: {
  opt: NormalizedOption;
  attached: boolean;
  icon?: React.ReactNode;
  layoutNamespace: string;
  reduced: boolean;
  /** True only for the row that landed here a moment ago because the user moved it. */
  justArrived: boolean;
  onMove: (value: string, to: boolean) => void;
}) {
  const [hover, setHover] = React.useState(false);
  const [focus, setFocus] = React.useState(false);
  const borderColor = hover
    ? attached
      ? "var(--color-danger)"
      : "var(--color-info)"
    : "var(--border-default)";
  return (
    <motion.button
      type="button"
      aria-pressed={attached}
      layout={!reduced}
      layoutId={`${layoutNamespace}-${opt.value}`}
      whileTap={reduced ? undefined : { scale: 0.985 }}
      transition={reduced ? MOVE_TRANSITION_REDUCED : MOVE_TRANSITION}
      initial={{ "--cf-row-flash": justArrived ? 1 : 0 }}
      animate={{
        "--cf-row-flash": 0,
        transition: reduced ? FLASH_ENTER_REDUCED : FLASH_ENTER,
      }}
      onClick={() => onMove(opt.value, !attached)}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setFocus(true)}
      onBlur={() => setFocus(false)}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 10,
        width: "100%",
        textAlign: "left",
        font: "inherit",
        border: "1px solid " + borderColor,
        borderRadius: "var(--radius-md)",
        padding: "10px 12px",
        backgroundColor: hover ? "var(--color-surface-muted)" : "var(--color-surface)",
        backgroundImage: flashLayer(attached),
        cursor: "pointer",
        outline: "none",
        boxShadow: focus ? "var(--shadow-focus-ring)" : "none",
        transition:
          "border-color var(--dur-fast) var(--ease-standard), background-color var(--dur-fast) var(--ease-standard), box-shadow var(--dur-fast) var(--ease-standard)",
      }}
    >
      {icon ? (
        <span style={{ display: "inline-flex", color: "var(--text-muted)", flexShrink: 0 }}>
          {icon}
        </span>
      ) : null}
      <span style={{ flex: 1, minWidth: 0 }}>
        <span
          style={{
            display: "block",
            fontFamily: "var(--font-heading)",
            fontWeight: "var(--fw-semibold)" as React.CSSProperties["fontWeight"],
            fontSize: "0.8125rem",
            color: "var(--text-heading)",
            // These values are operator-named and routinely have no space to
            // break at — a Magnum cluster group carries the cluster UUID. A
            // normal wrap has no opportunity inside such a token, so the name
            // would run past its card and out of the dialog. `anywhere` gives
            // the line breaker permission inside the word, and (unlike
            // `break-word`) it also lets this flex child shrink to fit.
            overflowWrap: "anywhere",
          }}
        >
          {opt.label}
        </span>
        {opt.description != null ? (
          <span
            style={{
              display: "block",
              fontFamily: "var(--font-mono)",
              fontSize: "var(--fs-xs)",
              color: "var(--text-muted)",
              overflowWrap: "anywhere",
            }}
          >
            {opt.description}
          </span>
        ) : null}
      </span>
      <span
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          width: 24,
          height: 24,
          borderRadius: "var(--radius-sm)",
          color: attached ? "var(--color-danger)" : "var(--color-info-strong)",
          flexShrink: 0,
        }}
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          {attached ? <path d="M9 12h6" /> : <path d="M12 9v6m-3-3h6" />}
        </svg>
      </span>
    </motion.button>
  );
}

function Column({
  label,
  count,
  children,
  empty,
  minHeight,
  reduced,
}: {
  label: string;
  count: string;
  children: React.ReactNode;
  empty: React.ReactNode;
  minHeight: number | string;
  reduced: boolean;
}) {
  return (
    <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "0 2px 10px",
        }}
      >
        <span
          style={{
            fontFamily: "var(--font-heading)",
            fontWeight: "var(--fw-semibold)" as React.CSSProperties["fontWeight"],
            fontSize: 11,
            letterSpacing: "var(--ls-wide)",
            textTransform: "uppercase",
            color: "var(--text-muted)",
          }}
        >
          {label}
        </span>
        <CountPill>
          {/* A fresh `key` per value remounts this span (old one gone the same
             instant, same as every other move in this file — see the note
             above `Row`), and the new instance fades/slides in on its own
             `initial`, which reads as the digit tracking the move rather than
             being snapped to a stale value. */}
          <motion.span
            key={count}
            initial={reduced ? false : { opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: reduced ? 0 : 0.15 }}
            style={{ display: "inline-block" }}
          >
            {count}
          </motion.span>
        </CountPill>
      </div>
      <div
        style={{
          flex: 1,
          minHeight,
          border: "1px dashed var(--border-default)",
          borderRadius: "var(--radius-lg)",
          background: "var(--color-surface-muted)",
          padding: 10,
          display: "flex",
          flexDirection: "column",
          gap: 8,
        }}
      >
        {React.Children.count(children) ? (
          children
        ) : (
          <div
            style={{
              flex: 1,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              textAlign: "center",
              fontFamily: "var(--font-body)",
              fontSize: 13,
              color: "var(--text-muted)",
              padding: 16,
            }}
          >
            {empty}
          </div>
        )}
      </div>
    </div>
  );
}

export function TransferList({
  options,
  value = {},
  onChange,
  icon,
  availableLabel = "Available",
  attachedLabel = "Attached",
  availableEmpty = "Nothing available",
  attachedEmpty = "Nothing attached",
  helper,
  minHeight = "var(--transfer-column-min-h)",
  style,
}: TransferListProps) {
  const opts = normalize(options);
  // Which value moved, and which column it landed in — the one thing that
  // tells a freshly-mounted Row whether it just arrived (flash it) or is
  // simply part of the initial render (don't).
  const [justMoved, setJustMoved] = React.useState<{ value: string; to: boolean } | null>(null);
  const move = (val: string, to: boolean) => {
    setJustMoved({ value: val, to });
    if (onChange) onChange({ ...value, [val]: to });
  };
  const avail = opts.filter((o) => !value[o.value]);
  const att = opts.filter((o) => value[o.value]);
  // Namespaces each row's layoutId to this TransferList instance, so two
  // dialogs open at once (unlikely, but cheap to rule out) never animate a
  // card flying between each other's columns.
  const layoutNamespace = React.useId();
  const reduced = !!useReducedMotion();

  return (
    <div style={style}>
      <LayoutGroup id={layoutNamespace}>
        <div style={{ display: "flex", alignItems: "stretch", gap: 16 }}>
          <Column
            label={availableLabel}
            count={String(avail.length)}
            empty={availableEmpty}
            minHeight={minHeight}
            reduced={reduced}
          >
            {avail.map((o) => (
              <Row
                key={o.value}
                opt={o}
                attached={false}
                icon={icon}
                layoutNamespace={layoutNamespace}
                reduced={reduced}
                justArrived={justMoved?.value === o.value && justMoved.to === false}
                onMove={move}
              />
            ))}
          </Column>
          <div style={{ display: "flex", alignItems: "center", color: "var(--text-muted)" }}>
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M8 5l7 7-7 7" />
            </svg>
          </div>
          <Column
            label={attachedLabel}
            count={String(att.length)}
            empty={attachedEmpty}
            minHeight={minHeight}
            reduced={reduced}
          >
            {att.map((o) => (
              <Row
                key={o.value}
                opt={o}
                attached={true}
                icon={icon}
                layoutNamespace={layoutNamespace}
                reduced={reduced}
                justArrived={justMoved?.value === o.value && justMoved.to === true}
                onMove={move}
              />
            ))}
          </Column>
        </div>
      </LayoutGroup>
      {helper ? (
        <div
          style={{
            display: "flex",
            alignItems: "flex-start",
            gap: 8,
            marginTop: 12,
            fontSize: "var(--fs-cell-meta)",
            color: "var(--text-muted)",
            lineHeight: 1.45,
          }}
        >
          <span
            style={{
              display: "inline-flex",
              color: "var(--color-info)",
              flexShrink: 0,
              marginTop: 1,
            }}
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m11.25 11.25.041-.02a.75.75 0 0 1 1.063.852l-.708 2.836a.75.75 0 0 0 1.063.853l.041-.021M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-3.75h.008v.008H12V8.25Z" />
            </svg>
          </span>
          <span>{helper}</span>
        </div>
      ) : null}
    </div>
  );
}
