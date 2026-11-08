"use client";


import { Badge } from "@/components/ui/badge";
import { ValueBoolean } from "@/components/patterns/ValueCell";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";

import type { NetworkRow, NetworkVisibility } from "./network-config";
import { ResourceNameLink } from "@/components/patterns/ResourceNameLink";

/**
 * Network list cell renderers:
 *  - NameCell: heading-weight link to the network detail route.
 *  - AdminStateCell: plain Enabled/Disabled text through the shared `ValueBoolean`
 *    boolean-text path. `admin_state_up` is operator-set, so it is never a
 *    status dot, however state-like it reads — matching networks-detail.
 *  - SubnetCountCell: every count, including zero, renders through the same
 *    neutral mono count Badge — zero is a count like any other. The cell
 *    carries no amber affordance.
 *  - VisibilityCell: a single derived neutral Badge (Project / Shared / External)
 *    with visTitle tooltips — visibility is a neutral network attribute, not a
 *    status, so it carries no colour.
 *  - NetworkTypeCell / AvailabilityZonesCell: muted mono; never fabricate an
 *    absent value (em-dash when blank).
 */

export function NameCell({ row }: { row: NetworkRow }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-[var(--space-2)]">
      <ResourceNameLink
        href={`/networks/${row.id}`}
        name={row.name}
        onClick={(e) => e.stopPropagation()}
      />
    </span>
  );
}

export function AdminStateCell({ up }: { up: boolean }) {
  return <ValueBoolean value={up} />;
}

/**
 * Port Security — plain Enabled/Disabled text through the shared `ValueBoolean`
 * boolean-text path. `port_security_enabled` is operator-set, so it is never a
 * status dot. Used by the ports list (the networks list doesn't surface Port
 * Security as a column — detail-only there). Matches ports-detail.
 */
export function PortSecurityCell({ enabled }: { enabled: boolean }) {
  return <ValueBoolean value={enabled} />;
}

export function SubnetCountCell({ count }: { count: number }) {
  // Zero is a count like any other — it keeps the column's normal chip. No
  // muted-text branch, no amber affordance.
  return (
    <Badge tone="neutral" mono size="sm">
      {count}
    </Badge>
  );
}

const VIS_TITLE: Record<NetworkVisibility, string> = {
  Project: "Project network: private to this project",
  Shared: "Shared with specific other projects",
  External: "External network: reachable from outside your project",
};

export function VisibilityCell({ value }: { value: NetworkVisibility }) {
  return (
    <ReasonTooltip reason={VIS_TITLE[value]}>
      <Badge tone="neutral" size="sm">
        {value}
      </Badge>
    </ReasonTooltip>
  );
}

export function NetworkTypeCell({ value }: { value?: string }) {
  if (!value) {
    return <span className="text-[length:var(--fs-sm)] text-[var(--text-muted)]">—</span>;
  }
  return (
    <span className="whitespace-nowrap font-mono text-[length:var(--fs-sm)] text-[var(--text-muted)]">
      {value}
    </span>
  );
}

export function AvailabilityZonesCell({ values }: { values?: string[] }) {
  const joined = (values ?? []).join(", ");
  if (!joined) {
    return <span className="text-[length:var(--fs-sm)] text-[var(--text-muted)]">—</span>;
  }
  return (
    <span
      title={joined}
      className="overflow-hidden text-ellipsis whitespace-nowrap font-mono text-[length:var(--fs-sm)] text-[var(--text-muted)]"
    >
      {joined}
    </span>
  );
}
