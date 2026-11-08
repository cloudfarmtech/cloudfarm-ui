"use client";

// Breadcrumb — deep-nesting orientation for a surface the sidebar cannot
// address: a path INSIDE one resource (a bucket's folders), not a path between
// resources. The console shell has no breadcrumb of its own.
//
// The separator is the DIRECTIONAL chevron-right, the same mark Pagination
// uses. Directional navigation keeps its own arrow marks; the disclosure
// chevron is a different concept and is deliberately not reused.
//
// There is no `size="heading"` mode, where the trail itself would be the page
// identity: no screen needs it, and this repo does not ship affordances
// nothing reaches. Add it when a screen actually needs it, rather than
// carrying an untested branch.

import * as React from "react";

import { cn } from "@/lib/utils";

import styles from "./breadcrumb.module.css";

export interface BreadcrumbItem {
  label: React.ReactNode;
  /** Real navigation target — a crumb is deep-linkable or it is not a crumb. */
  href?: string;
  /** Client-side handler. With no `href`, the default is prevented. */
  onClick?: (e: React.MouseEvent) => void;
  /** Hover title override. Defaults to the label when it is a string. */
  title?: string;
  key?: string | number;
}

export interface BreadcrumbProps {
  /** Root first, current surface last. The last item never renders as a link. */
  items: BreadcrumbItem[];
  /**
   * Collapse the MIDDLE of a longer trail into one inert ellipsis crumb. The
   * root and the last two always stay legible, because those are the crumbs an
   * operator navigates by.
   * @default 4
   */
  maxItems?: number;
  /** Rendered after the current crumb — an attribute marker, a copy control. */
  trailing?: React.ReactNode;
  "aria-label"?: string;
  className?: string;
}

function ChevronSep() {
  return (
    <svg
      width={14}
      height={14}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={styles.sep}
    >
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

function titleOf(label: React.ReactNode, override?: string): string | undefined {
  if (override) return override;
  return typeof label === "string" ? label : undefined;
}

export function Breadcrumb({
  items,
  maxItems = 4,
  trailing,
  "aria-label": ariaLabel = "Breadcrumb",
  className,
}: BreadcrumbProps) {
  // Collapse the middle, never the root and never the tail.
  let shown: Array<BreadcrumbItem | { ellipsis: true }> = items;
  let hidden: BreadcrumbItem[] = [];
  if (items.length > maxItems && maxItems >= 3) {
    hidden = items.slice(1, items.length - 2);
    shown = [items[0], { ellipsis: true }, ...items.slice(items.length - 2)];
  }

  return (
    <nav aria-label={ariaLabel} className={cn(styles.nav, className)}>
      {shown.map((item, i) => {
        const isLast = i === shown.length - 1;
        const key =
          "ellipsis" in item ? "ellipsis" : (item.key ?? `${String(item.label)}-${i}`);

        return (
          <React.Fragment key={key}>
            {i > 0 ? <ChevronSep /> : null}
            {"ellipsis" in item ? (
              <span
                aria-hidden="true"
                title={hidden.map((x) => String(x.label)).join(" / ")}
                className={styles.ellipsis}
              >
                …
              </span>
            ) : isLast ? (
              <span
                aria-current="page"
                title={titleOf(item.label)}
                className={styles.current}
              >
                {item.label}
              </span>
            ) : item.href || item.onClick ? (
              <a
                href={item.href ?? "#"}
                onClick={
                  item.onClick
                    ? (e) => {
                        // With no href the anchor is a button in disguise, so
                        // the navigation must be suppressed.
                        if (!item.href) e.preventDefault();
                        item.onClick?.(e);
                      }
                    : undefined
                }
                title={titleOf(item.label, item.title)}
                className={styles.crumb}
              >
                {item.label}
              </a>
            ) : (
              <span className={styles.crumb}>{item.label}</span>
            )}
          </React.Fragment>
        );
      })}
      {trailing ? <span className={styles.trailing}>{trailing}</span> : null}
    </nav>
  );
}
