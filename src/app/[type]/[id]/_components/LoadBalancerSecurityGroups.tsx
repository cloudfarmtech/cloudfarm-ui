"use client";

/**
 * LoadBalancerSecurityGroups.tsx — the Load Balancer detail "Security Groups"
 * accordion section.
 *
 * Renders the groups applied to the VIP port (`vip_sg_ids`, Octavia 2.29)
 * through the shared `SecurityGroupDisclosure` row chrome, expanding to the
 * shared `SecurityGroupRuleTable`. Data comes from `useSgRules` — a SEPARATE
 * Neutron read per group, so the section owns its own loading / error / retry
 * state via `SectionState` and a security-group blip never breaks the tree.
 *
 * AMPHORA ONLY. The caller gates the whole section on the provider rather than
 * on this list being empty: the OVN provider driver implements no VIP security
 * groups at all, so an always-empty list would read as "none applied" — a
 * different and wrong statement.
 *
 * The empty case needs the same care. `vip_sg_ids` reports only the groups an
 * OPERATOR attached; the amphora driver always applies one of its own, owned by
 * the load-balancing service project and invisible to the tenant. So the port
 * is never actually unguarded, and copy such as "the VIP port has no security
 * groups applied" would contradict both Neutron and this product's own Ports
 * screen, which shows `Security Groups 1` for the very same port.
 */

import * as React from "react";

import subTableStyles from "@/components/patterns/SubResourceTable.module.css";
import { SectionState } from "@/components/patterns/SectionState";
import { SecurityGroupDisclosure } from "@/components/patterns/SecurityGroupDisclosure";
import {
  SecurityGroupRuleTable,
  SECURITY_GROUP_RULE_COLUMNS,
} from "@/components/patterns/SecurityGroupRuleTable";
import { sgUnreadableNote, type SgSection, type SgPhase } from "@/hooks/use-sg-rules";

import lbStyles from "./load-balancers-detail.module.css";

export function LoadBalancerSecurityGroups({
  sections,
  phase,
  onRetry,
  unreadable = 0,
}: {
  sections: SgSection[];
  phase: SgPhase;
  onRetry: () => void;
  /** VIP-port groups this project may not read (`useSgRules`). */
  unreadable?: number;
}) {
  const note = sgUnreadableNote(unreadable, sections.length);
  return (
    <SectionState
      state={phase}
      label="security groups"
      onRetry={onRetry}
      columns={SECURITY_GROUP_RULE_COLUMNS}
    >
      {sections.length ? (
        <div className={lbStyles.sgList}>
          {sections.map((s, i) => (
            <SecurityGroupDisclosure
              key={s.id}
              name={s.name}
              href={`/security-groups/${s.id}`}
              summary={s.description}
              ruleCount={s.rules.length}
              first={i === 0}
              rowClassName={lbStyles.sgRow}
              countClassName={lbStyles.sgCount}
            >
              <SecurityGroupRuleTable rules={s.rules} tableId="load-balancers:sg-rules" />
            </SecurityGroupDisclosure>
          ))}
        </div>
      ) : (
        <div className={subTableStyles.emptyRow}>
          {/* Two different empty cases, and they say different things.
              `vip_sg_ids` EMPTY is the one below: no operator-attached group,
              the driver's own invisible one doing the work. `vip_sg_ids` with
              ids this project cannot READ is `note` — there the honest line is
              that the group exists and belongs elsewhere, not that the operator
              attached none. */}
          {note || (
            <>
              None you manage. The amphora driver applies its own security group to
              the VIP port, opening exactly the listener ports — it belongs to the
              load-balancing service, so its rules aren’t readable here.
            </>
          )}
        </div>
      )}

      {note && sections.length ? (
        <div className={subTableStyles.emptyRow}>{note}</div>
      ) : null}
    </SectionState>
  );
}
