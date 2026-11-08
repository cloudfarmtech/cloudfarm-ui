"use client";

import type { StoredSession } from "@/lib/auth";
import {
  useQuotaQuery,
  useServersQuery,
  useVolumesQuery,
} from "@/hooks/use-overview";
import { QUICK_ACTIONS } from "./data";
import { panelStateFor, selectAttentionItems } from "./selectors";
import { ActionRequiredPanel } from "./ActionRequiredPanel";
import { ResourcesPanel } from "./ResourcesPanel";
import { UsageLimitsPanel } from "./UsageLimitsPanel";
import { QuickActionsPanel } from "./QuickActionsPanel";
import styles from "./overview.module.css";

interface OverviewClientProps {
  session: StoredSession;
}

// Post-login project home. Each panel is fed by its own query/queries so they
// load, error, and retry INDEPENDENTLY — one slow or failing call never blanks
// the page.
//
// The Resources panel owns its own reads entirely (one per row, staged by
// group — see ResourcesPanel), which is why it takes no props here.
//
// There is no per-project activity/audit feed in any service this console
// talks to, so there is no Recent Activity panel rather than a permanently
// empty one.
export function OverviewClient({ session }: OverviewClientProps) {
  const servers = useServersQuery();
  const volumes = useVolumesQuery();
  const quota = useQuotaQuery();

  /* ----------------------------- action required ----------------------------- */
  // Certificates are deliberately absent. Their expiry is knowable only by
  // parsing the stored payload, and for a `pkcs12` certificate that payload is
  // the bundle INCLUDING ITS PRIVATE KEY — Barbican has no partial read. This
  // page is where every session lands, so it reads public material only; expiry
  // lives on `/certificates`, reached on purpose.
  const attentionItems = selectAttentionItems(
    servers.data?.servers,
    volumes.data?.volumes,
  );
  const attentionState = panelStateFor(
    [servers, volumes],
    attentionItems.length === 0,
  );
  const retryAttention = () => {
    void servers.refetch();
    void volumes.refetch();
  };

  return (
    <div className={styles.page}>
      <div className={styles.pageHead}>
        <h1 className={styles.h1}>Overview</h1>
        {/* Region and project as one muted line, not a badge: the page is
            already scoped by the switcher above it, so this states where you
            are rather than decorating it. */}
        <p className={styles.sub}>
          {[session.region, session.project.name].filter(Boolean).join(" · ")}
        </p>
      </div>

      <div className={styles.cols}>
        <div className={styles.colStack}>
          <ActionRequiredPanel
            state={attentionState}
            items={attentionItems}
            onRetry={retryAttention}
          />
          <ResourcesPanel />
        </div>

        <div className={styles.colStack}>
          <UsageLimitsPanel
            state={panelStateFor([quota], quota.data?.isEmpty ?? false)}
            quotas={quota.data?.quotas ?? []}
            onRetry={() => void quota.refetch()}
          />
          {/* Static, no backend needed. */}
          <QuickActionsPanel
            state="ready"
            actions={QUICK_ACTIONS}
            onRetry={() => undefined}
          />
        </div>
      </div>
    </div>
  );
}
