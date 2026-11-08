"use client";

import { Fragment, useEffect, useState, type CSSProperties } from "react";
import Image from "next/image";
import Link from "next/link";

import { PanelLeftIcon, ChevronDownIcon } from "@/components/icons";
import type { StoredSession } from "@/lib/auth";
import { NAV_GROUPS, resourceListHref } from "./nav";
import { ProjectSwitcher } from "./ProjectSwitcher";
import styles from "./console.module.css";

interface SidebarProps {
  session: StoredSession;
  /** Active resource type slug, when a resource section owns the page. */
  active?: string;
}

/** localStorage key for the set of folded (collapsed) nav-group names. */
const FOLD_KEY = "cloudfarm.nav.folded";

/**
 * The one group open on a first visit. Compute is where an operator starts, and
 * a nav that opens with every group expanded is a wall of nineteen items.
 */
const DEFAULT_OPEN_GROUP = "Compute";

/**
 * Fold state before the user has expressed one: everything folded except
 * {@link DEFAULT_OPEN_GROUP} and the group owning the current page — an active
 * item hidden inside a folded group would be unreachable without a hunt.
 * Derived from `active`, which the server render has too, so the first client
 * render matches it.
 */
function defaultFolded(active?: string): Set<string> {
  const activeGroup = NAV_GROUPS.find((group) =>
    group.items.some((item) => item.type === active),
  )?.group;
  return new Set(
    NAV_GROUPS.map((group) => group.group).filter(
      (name) => name !== DEFAULT_OPEN_GROUP && name !== activeGroup,
    ),
  );
}

export function Sidebar({ session, active }: SidebarProps) {
  const [collapsed, setCollapsed] = useState(false);
  // Folded GROUP names, hydrated from storage after mount so the server render
  // and first client render agree.
  const [folded, setFolded] = useState<Set<string>>(() => defaultFolded(active));
  // Whether the user has a fold preference of their own — stored from an
  // earlier visit, or made in this one. Until they do, the default above owns
  // the fold; from the moment they do, it owns it completely.
  const [hasPreference, setHasPreference] = useState(false);
  // Storage has been read. The default-tracking effect below waits on this:
  // both effects run in the same commit on mount, so without the gate it would
  // write the default over the state hydration had just restored.
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(FOLD_KEY);
      if (raw) {
        setFolded(new Set(JSON.parse(raw) as string[]));
        setHasPreference(true);
      }
    } catch {
      /* ignore malformed state — keep the default fold */
    }
    setHydrated(true);
  }, []);

  // The shell (and this sidebar with it) survives client-side navigation, so
  // the mount-time default would go stale the moment a link inside the page
  // moved to another group — leaving the active item folded away, the one
  // thing the default exists to prevent. Recomputing keeps that promise for as
  // long as the user has not made the choice themselves.
  useEffect(() => {
    if (hydrated && !hasPreference) setFolded(defaultFolded(active));
  }, [active, hydrated, hasPreference]);

  const toggleGroup = (name: string) => {
    const next = new Set(folded);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    setFolded(next);
    setHasPreference(true);
    try {
      window.localStorage.setItem(FOLD_KEY, JSON.stringify([...next]));
    } catch {
      /* storage unavailable — fold still works for the session */
    }
  };

  return (
    <aside
      className={`${styles.sidebar} ${collapsed ? styles.sidebarCollapsed : ""}`}
    >
      <div className={styles.brand}>
        {!collapsed && (
          <Link href="/" aria-label="CloudFarm UI">
            <Image
              className={styles.logo}
              src="/cloudfarm-logo-dark.png"
              alt="CloudFarm"
              width={166}
              height={28}
              priority
            />
          </Link>
        )}
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          className={styles.collapseBtn}
        >
          <PanelLeftIcon size={19} strokeWidth={1.6} />
        </button>
      </div>

      <div className={styles.switcherArea}>
        <ProjectSwitcher session={session} collapsed={collapsed} />
      </div>

      <nav className={styles.nav} aria-label="Resources">
        {NAV_GROUPS.map((group, groupIndex) => {
          // Folding only applies in the expanded sidebar; the icon-only rail
          // always shows every item (there is no group header to click).
          const isFolded = folded.has(group.group) && !collapsed;
          const panelId = `navgroup-${group.group.toLowerCase().replace(/\s+/g, "-")}`;
          return (
            <div
              key={group.group}
              className={`${styles.navGroup} ${isFolded ? styles.navGroupFolded : ""}`}
            >
              {collapsed ? (
                groupIndex > 0 && <div className={styles.navDivider} />
              ) : (
                <button
                  type="button"
                  className={styles.navGroupHeader}
                  aria-expanded={!isFolded}
                  aria-controls={panelId}
                  onClick={() => toggleGroup(group.group)}
                >
                  <span className={styles.navGroupLabel}>{group.group}</span>
                  <ChevronDownIcon
                    size={15}
                    strokeWidth={1.9}
                    className={styles.navChevron}
                  />
                </button>
              )}

              <div
                id={panelId}
                className={styles.navItemsWrap}
                inert={isFolded || undefined}
              >
                <div className={styles.navItems}>
                  {group.items.map((item, itemIndex) => {
                    const ItemIcon = item.icon;
                    const isActive = item.type === active;
                    return (
                      <Link
                        key={item.type}
                        href={resourceListHref(item.type)}
                        title={collapsed ? item.label : undefined}
                        aria-current={isActive ? "page" : undefined}
                        className={`${styles.navItem} ${isActive ? styles.navItemActive : ""}`}
                        style={{ "--i": itemIndex } as CSSProperties}
                      >
                        <span className={styles.navIcon}>
                          <ItemIcon size={19} strokeWidth={1.6} />
                        </span>
                        {!collapsed && (
                          <Fragment>
                            <span className={styles.navLabel}>{item.label}</span>
                          </Fragment>
                        )}
                      </Link>
                    );
                  })}
                </div>
              </div>
            </div>
          );
        })}
      </nav>
    </aside>
  );
}
