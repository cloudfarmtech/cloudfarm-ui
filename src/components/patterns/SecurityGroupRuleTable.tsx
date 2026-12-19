"use client";

/**
 * SecurityGroupRuleTable — the Direction · Ether Type · Protocol · Port Range ·
 * Remote · Description table that expands under a `SecurityGroupDisclosure` row.
 *
 * Shared by Port detail and Load Balancers detail (over the VIP port's
 * `vip_sg_ids`). `SecurityGroupDisclosure`'s own header explains why the body is
 * left to each caller: the Server section's rule shape carries four
 * pre-formatted strings, the Port section's carries the richer
 * `SecurityGroupRule`. Ports and Load Balancers both read `SecurityGroupRule`
 * off `assembleSgSections`, so they share this table instead of each hand-rolling
 * a copy (CONTRIBUTING.md, "Component boundary").
 *
 * A peer-group Remote routes through the shared `ResourceLink`, so an
 * unresolvable group renders as plain text rather than a dead link.
 */

import * as React from "react";

import { cn } from "@/lib/utils";
import { SubResourceTable, type SubColumn } from "@/components/patterns/SubResourceTable";
import { ResourceLink } from "@/components/patterns/cells";
import {
  portRangeLabel,
  type SecurityGroupRule,
} from "@/app/[type]/[id]/_components/security-groups-detail-view";

import styles from "./SecurityGroupRuleTable.module.css";

const ANY = <span className={styles.ruleMuted}>Any</span>;

function RemoteCell({ rule }: { rule: SecurityGroupRule }) {
  const rem = rule.remote;
  if (rem.kind === "cidr") return <span title={rem.cidr} className={styles.ruleMono}>{rem.cidr}</span>;
  if (rem.kind === "group") {
    return (
      <ResourceLink
        href={rem.groupId ? `/security-groups/${rem.groupId}` : undefined}
        name={rem.group ?? ""}
      />
    );
  }
  return ANY;
}

/** The canonical rule columns. Exported so a caller can hand them to
 *  `SectionState` for a column-shaped loading skeleton.
 *
 *  Ether Type is NOT optional here: without it a group's IPv4 and IPv6 rules
 *  render as identical rows — `default`'s two egress rules both read
 *  "Egress · Any · Any · Any" — so a reader cannot tell one rule from the next,
 *  nor line these rows up against the Security Group detail page, which shows
 *  it. The column order mirrors that page exactly. */
export const SECURITY_GROUP_RULE_COLUMNS: SubColumn<SecurityGroupRule>[] = [
  {
    key: "direction",
    header: "Direction",
    preset: "text",
    cell: (r) => {
      const ingress = r.direction === "ingress";
      return (
        <span className={cn(styles.ruleDir, ingress ? styles.ruleDirIngress : styles.ruleDirEgress)}>
          {ingress ? "Ingress" : "Egress"}
        </span>
      );
    },
  },
  {
    key: "ether",
    header: "Ether Type",
    preset: "ipVersion",
    cell: (r) => <span className={styles.ruleMono}>{r.ether}</span>,
  },
  {
    key: "protocol",
    header: "Protocol",
    preset: "text",
    cell: (r) =>
      r.protocol ? <span className={styles.ruleMonoUpper}>{r.protocol}</span> : ANY,
  },
  {
    key: "portrange",
    header: "Port Range",
    preset: "text",
    cell: (r) => {
      const label = portRangeLabel(r);
      return label === "Any" ? ANY : <span className={styles.ruleMono}>{label}</span>;
    },
  },
  { key: "remote", header: "Remote", preset: "text", isPrimary: true, cell: (r) => <RemoteCell rule={r} /> },
  // Parity with the Security Group detail page's last column, so a rule reads
  // the same on both screens. `remote` keeps the identity/flex role here — the
  // interesting value in a section that already names its group in the row
  // above — so this stays an ordinary text track.
  {
    key: "description",
    header: "Description",
    preset: "text",
    cell: (r) =>
      r.description ? (
        <span title={r.description}>{r.description}</span>
      ) : (
        <span className={styles.ruleMuted}>—</span>
      ),
  },
];

export function SecurityGroupRuleTable({
  rules,
  tableId,
}: {
  rules: SecurityGroupRule[];
  /** Table identity for the column-width contract — per owning surface, so two
   *  screens never share a resize state. */
  tableId: string;
}) {
  return (
    <SubResourceTable
      columns={SECURITY_GROUP_RULE_COLUMNS}
      rows={rules}
      tableId={tableId}
      empty="No rules in this security group."
    />
  );
}
