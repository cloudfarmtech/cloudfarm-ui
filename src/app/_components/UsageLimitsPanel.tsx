import { QuotaRail } from "@/components/ui/quota-rail";
import { Panel } from "./Panel";
import type { PanelState, QuotaUsage } from "./data";
import styles from "./overview.module.css";

interface UsageLimitsPanelProps {
  state: PanelState;
  quotas: QuotaUsage[];
  onRetry?: () => void;
}

/**
 * Every project quota the console can read, sorted by pressure — whatever is
 * closest to its limit is the first thing read, and nothing hides behind a
 * "more" affordance. The list scrolls inside a fixed
 * height so the panel never changes size between states.
 *
 * The panel supplies numbers only; `QuotaRail` derives the pressure colour
 * from the same pair it prints, so a rail can never contradict its own figure.
 *
 * There is no "Manage" link: this product has no `/quotas` route, and a quota
 * management surface is real work, not a link this page can fake.
 */
export function UsageLimitsPanel({
  state,
  quotas,
  onRetry,
}: UsageLimitsPanelProps) {
  return (
    <Panel
      title="Usage and Limits"
      state={state}
      onRetry={onRetry}
      loadingRows={6}
      stateBodyClassName={styles.usage}
      emptyText="No quotas set for this project."
    >
      <div className={styles.usage}>
        {quotas.map((quota) => (
          <QuotaRail
            key={quota.id}
            label={quota.label}
            used={quota.used}
            limit={quota.limit}
            meta={quota.meta}
          />
        ))}
      </div>
    </Panel>
  );
}
