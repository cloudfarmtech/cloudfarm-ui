/**
 * NotAvailableNotice — the honest "this surface is not available yet" page.
 *
 * `/[type]` and `/[type]/new` both fall through to it for a resource whose list
 * or create surface does not exist yet: it is never linked, so it is reached by
 * typing a URL. It is still a PAGE, and a page's title belongs to the pattern
 * tier — a route drawing its own `<h1>` for it would fork the pattern. Both
 * routes share this one home.
 *
 * Copy stays with the caller — the two routes name different surfaces ("create
 * form" vs "resource list") and this component invents no wording.
 */
import type * as React from "react";

import styles from "./NotAvailableNotice.module.css";

export interface NotAvailableNoticeProps {
  /** Page title, e.g. "Not available yet". */
  title: string;
  /** One line naming what is missing. */
  message: React.ReactNode;
}

export function NotAvailableNotice({ title, message }: NotAvailableNoticeProps) {
  return (
    <div className={styles.notice}>
      <h1 className={styles.title}>{title}</h1>
      <p className={styles.text}>{message}</p>
    </div>
  );
}
