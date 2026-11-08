"use client";

// SettingsNav — the in-page tabbed shell for a non-resource account zone (User
// Settings, reached from the account menu, not the resource sidebar). A vertical
// sub-nav rail (WAI-ARIA `tablist`) switches a single content pane (`tabpanel`):
//   - Selected = --color-primary-hover label + --color-primary icon, no fill
//     (text-only, like the console sidebar); collapsed bar uses a sienna underline.
//   - Hover    = --color-surface-muted wash.
//   - Focus    = Info-blue ring (--color-focus-ring) on KEYBOARD focus only,
//     never brand (CONTRIBUTING.md, "Accessibility baseline").
//   - Roving arrow-key navigation (Up/Down · Home/End), automatic activation.
//   - Collapses to a horizontal underline tab bar below `collapseBelow` px of its
//     OWN width (measured via ResizeObserver, so it adapts to the container).
// Routing: pass `getHref(id)` and each trigger renders as an <a> so sections are
// deep-linkable, middle-clickable, and honour Back — while `onValueChange` still
// fires for client-side switching (plain clicks are intercepted).
// All dimensional values live in the CSS module (raw px stays out of `.tsx`).
import * as React from "react";

import styles from "./SettingsNav.module.css";

export interface SettingsNavItem {
  /** Stable id — used for value matching, routing (getHref), and ARIA wiring. */
  id: string;
  label: React.ReactNode;
  /** Leading glyph — one glyph per concept, from the icon home. */
  icon?: React.ReactNode;
  /** Optional trailing meta (count / short status), mono. */
  badge?: React.ReactNode;
  /** Section body — used when `children` is not provided (uncontrolled pane). */
  panel?: React.ReactNode;
}

export interface SettingsNavProps {
  items: SettingsNavItem[];
  /** Controlled selected section id. Pair with `onValueChange`. */
  value?: string;
  /** Uncontrolled initial section id (defaults to the first item). */
  defaultValue?: string;
  onValueChange?: (id: string) => void;
  /**
   * When provided, each trigger renders as an <a href={getHref(id)}> so sections
   * are deep-linkable and honour Back/middle-click; `onValueChange` still fires
   * for client-side switching (plain clicks are intercepted).
   */
  getHref?: (id: string) => string;
  /** Optional uppercase rail heading (vertical mode only). */
  heading?: React.ReactNode;
  /** Rail column width in px (vertical mode). @default 232 */
  railWidth?: number;
  /** Own-width breakpoint (px) below which the rail collapses to top tabs. @default 680 */
  collapseBelow?: number;
  "aria-label"?: string;
  ariaLabel?: string;
  /** Active section body. Overrides the matched item's `panel`. */
  children?: React.ReactNode;
  style?: React.CSSProperties;
}

export function SettingsNav({
  items = [],
  value,
  defaultValue,
  onValueChange,
  getHref,
  heading,
  railWidth = 232,
  collapseBelow = 680,
  ariaLabel = "Settings sections",
  "aria-label": ariaLabelAttr,
  children,
  style,
}: SettingsNavProps) {
  const controlled = value !== undefined;
  const first = items[0]?.id;
  const [internal, setInternal] = React.useState<string | undefined>(
    defaultValue != null ? defaultValue : first,
  );
  const active = controlled ? value : internal;

  const rootRef = React.useRef<HTMLDivElement>(null);
  const btnRefs = React.useRef<Record<string, HTMLElement | null>>({});
  const kbdRef = React.useRef(false);
  const [focusId, setFocusId] = React.useState<string | null>(null);
  const [vertical, setVertical] = React.useState(true);

  // Measure own width → orientation. Works in any container (no media queries).
  React.useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0].contentRect.width;
      setVertical(w >= collapseBelow);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [collapseBelow]);

  // Keyboard-vs-pointer tracking → focus ring only on keyboard focus.
  React.useEffect(() => {
    const dn = (e: KeyboardEvent) => {
      if (
        e.key === "Tab" ||
        e.key === "Home" ||
        e.key === "End" ||
        (e.key && e.key.indexOf("Arrow") === 0)
      ) {
        kbdRef.current = true;
      }
    };
    const md = () => {
      kbdRef.current = false;
    };
    document.addEventListener("keydown", dn, true);
    document.addEventListener("mousedown", md, true);
    return () => {
      document.removeEventListener("keydown", dn, true);
      document.removeEventListener("mousedown", md, true);
    };
  }, []);

  const select = (id: string) => {
    if (!controlled) setInternal(id);
    onValueChange?.(id);
  };

  const onKeyDown = (e: React.KeyboardEvent, idx: number) => {
    const last = items.length - 1;
    let next: number | null = null;
    const prevKey = vertical ? "ArrowUp" : "ArrowLeft";
    const nextKey = vertical ? "ArrowDown" : "ArrowRight";
    if (e.key === nextKey) next = idx >= last ? 0 : idx + 1;
    else if (e.key === prevKey) next = idx <= 0 ? last : idx - 1;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = last;
    if (next == null) return;
    e.preventDefault();
    const item = items[next];
    kbdRef.current = true;
    select(item.id);
    btnRefs.current[item.id]?.focus();
  };

  const panel =
    children != null
      ? children
      : items.find((it) => it.id === active)?.panel;

  const orientation = vertical ? "vertical" : "horizontal";

  const rail = (
    <div
      role="tablist"
      aria-label={ariaLabelAttr ?? ariaLabel}
      aria-orientation={vertical ? "vertical" : "horizontal"}
      className={styles.rail}
      data-orientation={orientation}
    >
      {heading && vertical ? (
        <div className={styles.heading}>{heading}</div>
      ) : null}
      {items.map((it, idx) => {
        const isActive = it.id === active;
        const isFocus = focusId === it.id;
        const content = (
          <>
            <span aria-hidden="true" className={styles.accent} />
            {it.icon ? <span className={styles.icon}>{it.icon}</span> : null}
            <span className={styles.label}>{it.label}</span>
            {it.badge != null ? (
              <span className={styles.badge}>{it.badge}</span>
            ) : null}
          </>
        );
        const shared = {
          ref: (el: HTMLElement | null) => {
            btnRefs.current[it.id] = el;
          },
          role: "tab" as const,
          id: `settingsnav-tab-${it.id}`,
          "aria-selected": isActive,
          "aria-controls": `settingsnav-panel-${it.id}`,
          tabIndex: isActive ? 0 : -1,
          className: styles.tab,
          "data-active": isActive ? "" : undefined,
          "data-focus": isFocus ? "" : undefined,
          "data-orientation": orientation,
          onKeyDown: (e: React.KeyboardEvent) => onKeyDown(e, idx),
          onFocus: () => {
            if (kbdRef.current) setFocusId(it.id);
          },
          onBlur: () => setFocusId(null),
        };

        if (getHref) {
          return (
            <a
              key={it.id}
              {...shared}
              ref={shared.ref as React.Ref<HTMLAnchorElement>}
              href={getHref(it.id)}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return;
                e.preventDefault();
                select(it.id);
              }}
            >
              {content}
            </a>
          );
        }
        return (
          <button
            key={it.id}
            {...shared}
            ref={shared.ref as React.Ref<HTMLButtonElement>}
            type="button"
            onClick={() => select(it.id)}
          >
            {content}
          </button>
        );
      })}
    </div>
  );

  return (
    <div
      ref={rootRef}
      className={styles.root}
      data-orientation={orientation}
      style={{ ["--rail-width" as string]: `${railWidth}px`, ...style }}
    >
      {vertical ? <div className={styles.railSticky}>{rail}</div> : rail}
      <div
        role="tabpanel"
        id={active != null ? `settingsnav-panel-${active}` : undefined}
        aria-labelledby={active != null ? `settingsnav-tab-${active}` : undefined}
        tabIndex={0}
        className={styles.panel}
      >
        {panel}
      </div>
    </div>
  );
}
