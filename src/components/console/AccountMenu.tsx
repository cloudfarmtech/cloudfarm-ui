"use client";

import { useCallback, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { GearIcon, SignOutIcon } from "@/components/icons";
import { type StoredSession } from "@/lib/auth";
import { endSession } from "@/lib/session-lifecycle";
import { useDismiss } from "./use-dismiss";
import styles from "./console.module.css";

interface AccountMenuProps {
  session: StoredSession;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function AccountMenu({ session }: AccountMenuProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, ref, close);

  const { user, project } = session;

  const signOut = async () => {
    // `endSession` never rejects: it ends the server session when it can, and
    // drops the local session and both query caches either way. Navigation waits
    // for it so the login page is not rendered while the old identity's data is
    // still in the cache. The catch is a defensive guard, not a branch: it only
    // matters if that contract is ever broken, and either way we still leave
    // the console.
    try {
      await endSession();
    } catch {
      // endSession never rejects by contract; nothing to do here.
    }
    router.push("/login");
  };

  return (
    <div ref={ref} className={styles.account}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        className={`${styles.accountTrigger} ${open ? styles.accountTriggerOpen : ""}`}
      >
        <span className={styles.avatar} aria-hidden="true">
          {initials(user.name)}
        </span>
        <span className={styles.accountText}>
          <span className={styles.accountName}>{user.name}</span>
          <span className={styles.accountMeta}>{project.name}</span>
        </span>
      </button>

      {open && (
        <div role="menu" className={`${styles.menu} ${styles.accountMenu}`}>
          <div className={styles.accountMenuHead}>
            <div className={styles.accountMenuName}>{user.name}</div>
            <div className={styles.accountMenuEmail}>
              {user.domain.name} domain
            </div>
          </div>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              close();
              router.push("/settings");
            }}
            className={styles.accountMenuItem}
          >
            <span className={styles.menuIcon}>
              <GearIcon size={16} />
            </span>
            User settings
          </button>
          <div className={styles.accountMenuSeparator} />
          <button
            type="button"
            role="menuitem"
            onClick={signOut}
            className={`${styles.accountMenuItem} ${styles.accountMenuItemDanger}`}
          >
            <span className={styles.menuIcon}>
              <SignOutIcon size={16} />
            </span>
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}
