"use client";

import * as React from "react";

// Pagination — shadcn-style pager (Previous · numbered page links with
// ellipsis · Next). Controlled via `page` (1-based) + `pageCount` +
// `onPageChange`. `mode="cursor"` renders only Previous/Next (for keyset data
// with no known total). Styled with the design tokens.

export interface PaginationProps {
  /** Current page, 1-based (numbered mode). */
  page?: number;
  /** Total number of pages (numbered mode). */
  pageCount?: number;
  /** Numbered mode: the chosen page number. Cursor mode: a direction delta (-1 / +1). */
  onPageChange?: (pageOrDelta: number) => void;
  siblingCount?: number;
  mode?: "numbered" | "cursor";
  hasPrev?: boolean;
  hasNext?: boolean;
  size?: "sm" | "md";
  style?: React.CSSProperties;
}

const fsToken = (size: "sm" | "md") =>
  size === "sm" ? "0.8125rem" : "var(--fs-sm)";

function Chevron({ dir }: { dir: "left" | "right" }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {/* chevron-right is the Lucide spelling — the one spelling in the console.
          The chevron-left path is the Lucide chevron-left polyline written from
          the other end. */}
      <path d={dir === "left" ? "M15 6l-6 6 6 6" : "m9 18 6-6-6-6"} />
    </svg>
  );
}

function cellBase(size: "sm" | "md"): React.CSSProperties {
  const dim = size === "sm" ? 30 : 36;
  return {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    height: dim,
    minWidth: dim,
    padding: "0 8px",
    boxSizing: "border-box",
    fontFamily: "var(--font-heading)",
    fontWeight: "var(--fw-semibold)" as React.CSSProperties["fontWeight"],
    fontSize: fsToken(size),
    borderRadius: "var(--radius-md)",
    border: "1px solid transparent",
    background: "transparent",
    color: "var(--text-body)",
    cursor: "pointer",
    transition:
      "background var(--dur-fast) var(--ease-standard), border-color var(--dur-fast) var(--ease-standard), color var(--dur-fast) var(--ease-standard)",
    userSelect: "none",
  };
}

function NavButton({
  dir,
  label,
  enabled,
  onClick,
  size,
}: {
  dir: "left" | "right";
  label: string;
  enabled: boolean;
  onClick: () => void;
  size: "sm" | "md";
}) {
  const [hover, setHover] = React.useState(false);
  return (
    <button
      type="button"
      aria-label={label}
      disabled={!enabled}
      onClick={enabled ? onClick : undefined}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        ...cellBase(size),
        gap: 4,
        padding: "0 12px",
        color: enabled ? "var(--text-body)" : "var(--color-disabled)",
        background: enabled && hover ? "var(--color-surface-muted)" : "transparent",
        border:
          "1px solid " + (enabled && hover ? "var(--border-default)" : "transparent"),
        cursor: enabled ? "pointer" : "not-allowed",
      }}
    >
      {dir === "left" ? <Chevron dir="left" /> : null}
      <span>{label}</span>
      {dir === "right" ? <Chevron dir="right" /> : null}
    </button>
  );
}

function PageCell({
  n,
  page,
  onClick,
  size,
}: {
  n: number;
  page: number;
  onClick: () => void;
  size: "sm" | "md";
}) {
  const [hover, setHover] = React.useState(false);
  const active = n === page;
  return (
    <button
      type="button"
      aria-label={"Page " + n}
      aria-current={active ? "page" : undefined}
      onClick={onClick}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        ...cellBase(size),
        color: active ? "var(--text-heading)" : "var(--text-body)",
        background:
          active || hover ? "var(--color-surface-muted)" : "transparent",
        border:
          "1px solid " +
          (active
            ? "var(--border-strong)"
            : hover
              ? "var(--border-default)"
              : "transparent"),
      }}
    >
      {n}
    </button>
  );
}

function Ellipsis({ size }: { size: "sm" | "md" }) {
  return (
    <span
      aria-hidden="true"
      style={{ ...cellBase(size), cursor: "default", color: "var(--text-muted)" }}
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
        <circle cx="5" cy="12" r="1.5" />
        <circle cx="12" cy="12" r="1.5" />
        <circle cx="19" cy="12" r="1.5" />
      </svg>
    </span>
  );
}

export function Pagination({
  page = 1,
  pageCount = 1,
  onPageChange,
  siblingCount = 1,
  mode = "numbered",
  hasPrev,
  hasNext,
  size = "md",
  style = {},
}: PaginationProps) {
  const go = (p: number) => onPageChange?.(p);
  const cursor = mode === "cursor";
  const canPrev = cursor ? !!hasPrev : page > 1;
  const canNext = cursor ? !!hasNext : page < pageCount;

  const range = React.useMemo<(number | "l-dots" | "r-dots")[]>(() => {
    if (cursor) return [];
    const total = Math.max(1, pageCount);
    const totalShown = siblingCount * 2 + 5;
    if (total <= totalShown)
      return Array.from({ length: total }, (_, i) => i + 1);
    const left = Math.max(page - siblingCount, 1);
    const right = Math.min(page + siblingCount, total);
    const showLeftDots = left > 2;
    const showRightDots = right < total - 1;
    const out: (number | "l-dots" | "r-dots")[] = [1];
    if (showLeftDots) out.push("l-dots");
    for (
      let i = showLeftDots ? left : 2;
      i <= (showRightDots ? right : total - 1);
      i++
    )
      out.push(i);
    if (showRightDots) out.push("r-dots");
    out.push(total);
    return out;
  }, [page, pageCount, siblingCount, cursor]);

  return (
    <nav
      aria-label="Pagination"
      style={{ display: "inline-flex", alignItems: "center", gap: 4, ...style }}
    >
      <NavButton
        dir="left"
        label="Previous"
        enabled={canPrev}
        size={size}
        onClick={() => (cursor ? go(-1) : go(page - 1))}
      />
      {!cursor &&
        range.map((item, i) =>
          item === "l-dots" || item === "r-dots" ? (
            <Ellipsis key={item + String(i)} size={size} />
          ) : (
            <PageCell
              key={item}
              n={item}
              page={page}
              size={size}
              onClick={() => go(item)}
            />
          ),
        )}
      <NavButton
        dir="right"
        label="Next"
        enabled={canNext}
        size={size}
        onClick={() => (cursor ? go(1) : go(page + 1))}
      />
    </nav>
  );
}
