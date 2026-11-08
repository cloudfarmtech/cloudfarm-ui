import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { Panel } from "./Panel";
import type { PanelState, QuickAction } from "./data";
import styles from "./overview.module.css";

interface QuickActionsPanelProps {
  state: PanelState;
  actions: QuickAction[];
  onRetry?: () => void;
}

// Each tile is styled with the shared Button's own `buttonVariants` (outline,
// full-width) rather than a hand-rolled class, so it keeps the shared padding,
// height, gap and typography instead of a screen-local approximation
// (CONTRIBUTING.md, "Component boundary": screens never redraw a shared
// component locally).
//
// A real `<Link>`, not the `Button` component itself: these are genuine
// in-app navigations (the e2e coverage in `e2e/overview.spec.ts` asserts real
// `role="link"` + `href` on every tile, including "open in a new tab"-style
// affordances a `<button onClick>` cannot offer), and `Button` has no
// anchor/href mode — `buttonVariants` is exported from
// `@/components/ui/button` for exactly this "link that must look like Button"
// composition.
export function QuickActionsPanel({
  state,
  actions,
  onRetry,
}: QuickActionsPanelProps) {
  return (
    <Panel
      title="Quick Actions"
      state={state}
      onRetry={onRetry}
      loadingRows={9}
      emptyText="No actions available."
    >
      <div className={styles.qaList}>
        {actions.map((action) => {
          const ActionIcon = action.icon;
          return (
            <Link
              key={action.id}
              href={action.href}
              className={buttonVariants({ variant: "outline", fullWidth: true })}
            >
              <ActionIcon size={17} strokeWidth={1.6} />
              {action.label}
            </Link>
          );
        })}
      </div>
    </Panel>
  );
}
