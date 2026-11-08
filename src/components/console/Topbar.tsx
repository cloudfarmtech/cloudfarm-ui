"use client";

import { FeedbackIcon } from "@/components/icons";
import type { StoredSession } from "@/lib/auth";
import { useFeedbackAvailability } from "@/hooks/use-feedback";
import { AccountMenu } from "./AccountMenu";
import styles from "./console.module.css";

interface TopbarProps {
  session: StoredSession;
  /** Opens the feedback dialog. The button renders only on a configured installation. */
  onFeedback?: () => void;
}

export function Topbar({ session, onFeedback }: TopbarProps) {
  // Server configuration is unreachable from a client component; the answer
  // comes from GET /api/feedback once per page load. No answer → no button.
  const availability = useFeedbackAvailability();
  const showFeedback = availability.data === true;

  return (
    <header className={styles.topbar}>
      {/* The spacer carries the full row, pushing the account menu to the right edge. */}
      <div className={styles.spacer} />
      {showFeedback ? (
        <>
          <button
            type="button"
            className={styles.iconBtn}
            title="Feedback"
            aria-label="Feedback"
            onClick={onFeedback}
          >
            <FeedbackIcon size={20} />
          </button>
          <div className={styles.topbarDivider} />
        </>
      ) : null}
      <AccountMenu session={session} />
    </header>
  );
}
