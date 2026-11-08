"use client";

import { useEffect, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";

import { getSession, type StoredSession } from "@/lib/auth";
import { ConsoleShell } from "@/components/console/ConsoleShell";
import { SettingsNav } from "@/components/patterns/SettingsNav";
import {
  SETTINGS_NAV_ITEMS,
  activeFromPathname,
  settingsHref,
} from "./settings-nav";
import styles from "./settings.module.css";

/**
 * The /settings account zone shell. Mirrors the console home guard (redirect to
 * /login without a session snapshot), mounts the shared ConsoleShell with a
 * non-resource `active` sentinel so no sidebar item highlights, and hosts the
 * SettingsNav tabbed rail. The active section is derived from the pathname
 * (deep-linkable per-tab routes); plain trigger clicks switch client-side, while
 * the anchors keep Back/middle-click working. The page renders its section body
 * into the nav's content pane via `children`.
 */
export function SettingsShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [session, setSession] = useState<StoredSession | null>(null);
  const [resolved, setResolved] = useState(false);

  useEffect(() => {
    const stored = getSession();
    if (!stored) {
      router.replace("/login");
      return;
    }
    setSession(stored);
    setResolved(true);
  }, [router]);

  if (!resolved || !session) return null;

  const active = activeFromPathname(pathname);

  return (
    <ConsoleShell session={session} active="__settings__">
      <div className={styles.page}>
        <header className={styles.header}>
          <div className={styles.eyebrow}>Account</div>
          <h1 className={styles.title}>Settings</h1>
          <p className={styles.sub}>
            Manage your profile, password, and the credentials and access keys
            tied to this account.
          </p>
        </header>

        <SettingsNav
          items={SETTINGS_NAV_ITEMS}
          value={active}
          getHref={settingsHref}
          onValueChange={(id) => router.push(settingsHref(id))}
        >
          {children}
        </SettingsNav>
      </div>
    </ConsoleShell>
  );
}
