"use client";

/**
 * PortSecurityGroups.tsx — the Port detail "Security Groups" accordion section.
 *
 * Renders each attached security group through the shared
 * `patterns/SecurityGroupDisclosure` row chrome (shield · name link ·
 * description · rule count · chevron), expanding to the shared
 * `patterns/SecurityGroupRuleTable` (Direction · Protocol · Port Range ·
 * Remote). Data comes from `useSgRules` (a SEPARATE Neutron read per group)
 * so the section owns its own loading / error state via `SectionState`.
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
import styles from "../resource-detail.module.css";
import pstyles from "./ports-detail.module.css";

/* --------------------------------- section -------------------------------- */

export function PortSecurityGroups({
  sections,
  phase,
  onRetry,
  systemManaged,
  unreadable = 0,
}: {
  sections: SgSection[];
  phase: SgPhase;
  onRetry: () => void;
  /** True for any managed (non-unattached) port — selects the empty copy. */
  systemManaged: boolean;
  /** Groups the port carries that this project may not read (`useSgRules`). */
  unreadable?: number;
}) {
  const note = sgUnreadableNote(unreadable, sections.length);
  return (
    <SectionState state={phase} label="security groups" onRetry={onRetry} columns={SECURITY_GROUP_RULE_COLUMNS}>
      <div>
        <div className={pstyles.sgLabelRow}>
          <span className={styles.ovLabel}>Security Groups</span>
        </div>

        {sections.length ? (
          <div className={pstyles.sgList}>
            {sections.map((s, i) => (
              <SecurityGroupDisclosure
                key={s.id}
                name={s.name}
                href={`/security-groups/${s.id}`}
                summary={s.description}
                ruleCount={s.rules.length}
                first={i === 0}
                rowClassName={pstyles.sgRow}
                countClassName={pstyles.sgCount}
              >
                <SecurityGroupRuleTable rules={s.rules} tableId="ports:sg-rules" />
              </SecurityGroupDisclosure>
            ))}
          </div>
        ) : (
          <div className={subTableStyles.emptyRow}>
            {/* A group the project cannot read is not an absent group — say which
                it is, rather than claiming the port has none. */}
            {note || (systemManaged ? "System-managed: no security groups." : "None.")}
          </div>
        )}

        {note && sections.length ? (
          <div className={subTableStyles.emptyRow}>{note}</div>
        ) : null}
      </div>
    </SectionState>
  );
}
