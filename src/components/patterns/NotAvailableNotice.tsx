/**
 * NotAvailableNotice — the centred page notice for an address with nothing
 * behind it.
 *
 * `src/app/not-found.tsx` renders it for every 404: a URL that matches no
 * route, and a `/[type]`, `/[type]/[id]` or `/[type]/new` slug with no surface
 * behind it. It is a PAGE, and a page's title belongs to the pattern tier — a
 * route drawing its own `<h1>` for it would fork the pattern.
 *
 * Copy stays with the caller; this component invents no wording.
 */
import type * as React from "react";

import styles from "./NotAvailableNotice.module.css";

export interface NotAvailableNoticeProps {
  /** Page title, e.g. "Page not found". */
  title: string;
  /** One line naming what is missing. */
  message: React.ReactNode;
  /** Optional way out, rendered under the message (e.g. a link home). */
  action?: React.ReactNode;
}

export function NotAvailableNotice({ title, message, action }: NotAvailableNoticeProps) {
  return (
    <div className={styles.notice}>
      <h1 className={styles.title}>{title}</h1>
      <p className={styles.text}>{message}</p>
      {action ? <div className={styles.action}>{action}</div> : null}
    </div>
  );
}
