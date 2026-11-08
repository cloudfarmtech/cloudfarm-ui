import Link from "next/link";

import { Panel } from "./Panel";
import type { AttentionItem, PanelState, Severity } from "./data";
import styles from "./overview.module.css";

interface ActionRequiredPanelProps {
  state: PanelState;
  items: AttentionItem[];
  onRetry?: () => void;
}

const DOT_CLASS: Record<Severity, string> = {
  danger: styles.adotDanger,
  warning: styles.adotWarning,
  neutral: styles.adotNeutral,
};

const SEVERITY_TEXT: Record<Severity, string> = {
  danger: "Error",
  warning: "Warning",
  neutral: "Notice",
};

export function ActionRequiredPanel({
  state,
  items,
  onRetry,
}: ActionRequiredPanelProps) {
  const count = items.length;
  // The header count is a muted, non-interactive span — deliberately NOT a
  // link and not focusable. It is derived from the list beside it, so the
  // number and the rows can never drift apart.
  return (
    <Panel
      title="Action Required"
      state={state}
      onRetry={onRetry}
      emptyInPanelBody
      emptyText="No action required."
      action={
        <span className={styles.countText}>
          {count} {count === 1 ? "resource" : "resources"}
        </span>
      }
    >
      <div className={styles.panelBody}>
        {items.map((item) => (
          <div key={item.id} className={styles.arow}>
            <span className={`${styles.adot} ${DOT_CLASS[item.severity]}`} />
            <div className={styles.acol}>
              <span className={styles.aname}>{item.name}</span>
              <span className={styles.adesc}>
                <span className="sr-only">{SEVERITY_TEXT[item.severity]}: </span>
                {item.description}
              </span>
            </div>
            <Link href={item.href} className={styles.link}>
              {item.actionLabel}
            </Link>
          </div>
        ))}
      </div>
    </Panel>
  );
}
