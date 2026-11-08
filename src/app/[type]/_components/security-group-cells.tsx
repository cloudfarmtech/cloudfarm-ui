"use client";

import * as React from "react";

import { Badge } from "@/components/ui/badge";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

import { AttributeMarker } from "@/components/patterns/AttributeMarker";
import type { SecurityGroupRow, SecurityGroupRuleLite } from "./security-group-config";
import styles from "./security-group-cells.module.css";
import { ResourceNameLink } from "@/components/patterns/ResourceNameLink";

/** Shared with the detail page's own marker so one concept keeps one sentence. */
export const DEFAULT_REASON = "The default security group. It can’t be deleted.";

/** The detail identity header's Shared marker. Shared is a property of the
 *  group, stated only when true, not an Overview row that reads "Project" on
 *  almost every screen. */
export const SHARED_REASON =
  "Shared with every project in the domain. Rules here apply beyond this project.";

/**
 * Security-group list cell renderers:
 *  - SecurityGroupNameCell: heading-weight link to the detail route; the
 *    `default` group surfaces a muted "Default" marker pill (it can't be deleted).
 *  - SecurityGroupDescriptionCell: muted, truncates with a title; "—" when empty.
 *  - RuleCountCell: the SG-specific derived column — a neutral count Badge whose
 *    hover Tooltip shows an aligned mini-table of the group's rules
 *    (Ether · Protocol · Ports · Remote), grouped by Ingress / Egress. Zero is a
 *    count like any other — it keeps the same Badge, just with no Tooltip and
 *    no bespoke "No rules" title (a tooltip on one value of one column would be
 *    a special rendering mode).
 *  - SharedCell: neutral chip — "Shared" / "Project". This is a classification
 *    axis the list filters by, not a status. The LIST keeps both words,
 *    because a filterable column has to name both ends of its axis. The DETAIL
 *    page does not carry the axis in its Overview grid: there it is a
 *    `SHARED_REASON` marker in the identity header, present only when the
 *    group IS shared.
 */

export function SecurityGroupNameCell({ row }: { row: SecurityGroupRow }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-[var(--space-2)]">
      <ResourceNameLink
        href={`/security-groups/${row.id}`}
        name={row.name}
        onClick={(e) => e.stopPropagation()}
      />
      {row.isDefault ? (
        <AttributeMarker label="Default" reason={DEFAULT_REASON} />
      ) : null}
    </span>
  );
}

export function SecurityGroupDescriptionCell({ value }: { value: string }) {
  if (!value) {
    return <span className="text-[length:var(--fs-sm)] text-[var(--text-muted)]">—</span>;
  }
  return (
    <span title={value} className={styles.desc}>
      {value}
    </span>
  );
}

export function SharedCell({ shared }: { shared: boolean }) {
  return (
    <Badge tone="neutral" size="sm">
      {shared ? "Shared" : "Project"}
    </Badge>
  );
}

/* ------------------------------ rule-count cell --------------------------- */

function RuleMiniTable({ rules }: { rules: SecurityGroupRuleLite[] }) {
  const inbound = rules.filter((x) => x.direction === "ingress");
  const outbound = rules.filter((x) => x.direction === "egress");

  const head = (label: string) => (
    <span key={`h-${label}`} className={styles.miniHead}>
      {label}
    </span>
  );
  const groupLabel = (label: string) => (
    <span key={`g-${label}`} className={styles.miniGroup}>
      {label}
    </span>
  );
  const val = (key: string, text: string) => (
    <span key={key} className={styles.miniVal}>
      {text}
    </span>
  );

  const kids: React.ReactNode[] = [head("Ether"), head("Protocol"), head("Ports"), head("Remote")];
  const group = (label: string, prefix: string, items: SecurityGroupRuleLite[]) => {
    if (!items.length) return;
    kids.push(groupLabel(label));
    items.forEach((x, i) => {
      kids.push(
        val(`${prefix}${i}e`, x.ether),
        val(`${prefix}${i}p`, x.protocol),
        val(`${prefix}${i}r`, x.ports),
        val(`${prefix}${i}m`, x.remote),
      );
    });
  };
  group("Ingress", "in", inbound);
  group("Egress", "out", outbound);

  return <div className={styles.miniGrid}>{kids}</div>;
}

export function RuleCountCell({ rules }: { rules: SecurityGroupRuleLite[] }) {
  const count = rules.length;
  if (count === 0) {
    return (
      <Badge tone="neutral" mono className="cursor-default">
        {count}
      </Badge>
    );
  }
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex">
            <Badge tone="neutral" mono className="cursor-help">
              {count}
            </Badge>
          </span>
        </TooltipTrigger>
        {/* An exception to --tooltip-max-width shared by the count-chip tooltips
            on the networks / routers / load-balancers / security-groups lists:
            their content is a structured list, not prose. This content is a
            label/value mini-table, not a sentence, so the 320px cap would
            crush it into unreadable wrapped columns.

            It stays a Tooltip rather than becoming a Popover because nothing in
            it is interactive: no link, no button, no focus target inside the
            bubble. It reads as a hover-revealed extension of the cell's own
            value, which is what a tooltip is for; a Popover would add a click
            target and a dismiss contract to a surface that needs neither.

            Other tooltips keep the cap (docs/UI-CONVENTIONS.md, "Tooltip"). */}
        <TooltipContent side="top" className="max-w-none px-[var(--space-3)] py-[var(--space-2)]">
          <RuleMiniTable rules={rules} />
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
