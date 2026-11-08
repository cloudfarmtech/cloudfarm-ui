import * as React from "react";

import styles from "./EligibilityCount.module.css";

/**
 * A count pill inside a control: `--color-neutral-tint` background,
 * `--text-muted`, `--font-mono` at `--fw-medium`, 16px pill. The one shared
 * carrier for every "count living inside a control" use — the bulk-action
 * eligibility fraction below, and a plain single count (e.g. the transfer-list
 * column header).
 *
 * Purely visual — no `title`, no tooltip, no `tabIndex`. Every real usage of
 * `EligibilityCount` nests this pill inside an already-interactive `<Button>`
 * (the bulk-action delete/whatever control it labels), so a focusable
 * tooltip trigger in here would nest one interactive element inside another
 * — a real accessibility anti-pattern, not a decorative detail. The reason
 * the pill's count implies belongs on that enclosing `Button`, via
 * `ReasonTooltip` wrapping the button itself — see the callers.
 */
export function CountPill({ children }: { children: React.ReactNode }) {
  return <span className={styles.pill}>{children}</span>;
}

/**
 * The eligibility count inside a bulk action ("3/5" beside Delete).
 *
 * Distinct from the count chip in a data cell: this one is derived from the
 * current selection rather than from the resource, and lives inside a
 * control. It renders the fraction only — no explanatory tooltip of its own;
 * that lives on the enclosing `Button` (see `CountPill`'s doc comment).
 *
 * Renders nothing at either end of the range — a fully eligible selection has no
 * remainder to explain, and a wholly ineligible one is already answered by the
 * disabled action (the guard is `eligible > 0 && eligible < selected`).
 */
export function EligibilityCount({
  eligible,
  selected,
}: {
  eligible: number;
  selected: number;
}) {
  if (eligible <= 0 || eligible >= selected) return null;
  return (
    <CountPill>
      {eligible}/{selected}
    </CountPill>
  );
}
