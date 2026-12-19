"use client";

/**
 * SecurityGroupDisclosure — the row chrome shared by every "attached security
 * groups" list on a detail page: shield glyph · name link · description ·
 * rule-count badge · chevron trigger, expanding to a per-group rule table.
 *
 * Shared by Instance detail's `SecuritySection`, Port detail's
 * `PortSecurityGroups` and Load Balancer detail's `LoadBalancerSecurityGroups`,
 * so the identical row shape is defined once and the screens cannot drift
 * apart one edit at a time.
 *
 * Only the ROW is shared. The rule table that expands under it is supplied as
 * `children`: Instance detail renders its own `SubResourceTable` of
 * pre-formatted rules, Port and Load Balancer detail render the shared
 * `SecurityGroupRuleTable`.
 *
 * Each screen keeps its own row rhythm through `itemClassName` /
 * `rowClassName` / `countClassName`, layered on top of the shared structure.
 * The gap between the row and its rule table is not one of those; it lives in
 * `.body`.
 */

import * as React from "react";
import Link from "next/link";

import { cn, pluralize } from "@/lib/utils";
import { Glyph } from "@/components/icons";
import {
  Collapsible,
  CollapsibleChevron,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";

import styles from "./SecurityGroupDisclosure.module.css";

export function SecurityGroupDisclosure({
  name,
  href,
  summary,
  ruleCount,
  first = false,
  itemClassName,
  rowClassName,
  countClassName,
  children,
}: {
  /** The group's display name — also read into the disclosure trigger's
   *  accessible name. */
  name: string;
  /** Cross-link target to the group's own detail page. Omitted renders the
   *  name as plain text — an attached group the caller's read couldn't
   *  resolve to an id (e.g. shared from another project) never gets a dead
   *  link. */
  href?: string;
  /** The group's one-line description beside the name. Omitted when the
   *  caller has none to show. */
  summary?: string;
  ruleCount: number;
  /** True for the first row in the list — suppresses its own top border. */
  first?: boolean;
  /** Extra class for the row's outer wrapper (the `Collapsible` root) — a
   *  caller's own vertical rhythm, layered on top of the shared structure. */
  itemClassName?: string;
  rowClassName?: string;
  countClassName?: string;
  /** The rule table for this group. Always caller-supplied — the two
   *  screens' column shapes differ. */
  children: React.ReactNode;
}) {
  const countLabel = pluralize(ruleCount, "rule");
  return (
    <Collapsible className={cn(styles.item, first && styles.itemFirst, itemClassName)}>
      {/* Name → its own page, summary beside it, and ONLY the count + chevron
          inside the disclosure trigger. The anchor is a SIBLING of the
          button, never nested in it (an anchor inside a button is invalid
          and axe flags it). */}
      <div className={cn(styles.row, rowClassName)}>
        <span className={styles.icon}>
          <Glyph name="shield" size={16} strokeWidth={1.7} />
        </span>
        {href ? (
          <Link href={href} className={cn("cf-resource-link", styles.name)}>
            {name}
          </Link>
        ) : (
          <span className={styles.nameInert}>{name}</span>
        )}
        {summary ? <span className={styles.desc}>{summary}</span> : null}
        <span className={styles.spacer} />
        {/* `w-auto` overrides CollapsibleTrigger's own `w-full`: the trigger is
            ONE item in this row, not the row. Left at full width it would take
            the entire line and squeeze `.desc` and `.spacer` to zero, so the
            rule summary beside the name would never render at any viewport. */}
        <CollapsibleTrigger
          className={cn("w-auto", styles.toggle)}
          aria-label={`${countLabel} — toggle rules for ${name}`}
        >
          <span className={cn(styles.count, countClassName)}>{countLabel}</span>
          <CollapsibleChevron className={styles.chevron} closedAngle={0} openAngle={180}>
            <Glyph name="chevronDown" size={16} strokeWidth={1.8} />
          </CollapsibleChevron>
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent>
        <div className={styles.body}>{children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}
