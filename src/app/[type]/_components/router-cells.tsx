"use client";


import { Badge } from "@/components/ui/badge";
import { ValueBoolean } from "@/components/patterns/ValueCell";
import { GlobeIcon } from "@/components/icons";

import type { RouterGateway, RouterRow } from "./router-config";
import { ResourceNameLink } from "@/components/patterns/ResourceNameLink";

/**
 * Router list cell renderers:
 *  - RouterNameCell: heading-weight link to the router detail route.
 *  - RouterAdminStateCell: plain Enabled/Disabled text (a SEPARATE column from
 *    Status) through the shared `ValueBoolean` boolean-text path.
 *    `admin_state_up` is operator-set, so it is never a status dot — matching
 *    the router detail view.
 *  - ExternalGatewayCell: the derived gateway column — the external network name
 *    on the brand tint when a gateway is set; a muted globe + "No gateway" when
 *    null. The name comes from the mapping layer; never fabricated.
 *  - SNAT: plain Enabled/Disabled text through the shared `ValueBoolean`
 *    boolean-text path. SNAT is operator-set, so it is never a status dot,
 *    however state-like it reads. Wired directly in `router-config.tsx`'s
 *    `snat` column — no gateway → em-dash.
 *  - CountCell: every count, including zero, renders through the same neutral
 *    mono count Badge.
 */

export { AvailabilityZonesCell } from "./network-cells";

export function RouterNameCell({ row }: { row: RouterRow }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-[var(--space-2)]">
      <ResourceNameLink
        href={`/routers/${row.id}`}
        name={row.name}
        onClick={(e) => e.stopPropagation()}
      />
    </span>
  );
}

export function RouterAdminStateCell({ up }: { up: boolean }) {
  return <ValueBoolean value={up} />;
}

export function ExternalGatewayCell({ gateway }: { gateway: RouterGateway | null }) {
  if (!gateway) {
    return (
      <span
        title="No external gateway: this router has no route to external networks"
        className="inline-flex items-center gap-[var(--space-1)] text-[length:var(--fs-sm)] text-[var(--text-muted)]"
      >
        <GlobeIcon size={14} strokeWidth={1.6} />
        No gateway
      </span>
    );
  }
  const snat = gateway.snat ? "on" : "off";
  const ip = gateway.fixedIps[0] ? ` · ${gateway.fixedIps[0]}` : "";
  return (
    <Badge
      tone="neutral"
      size="sm"
      title={`External gateway: ${gateway.networkName} · SNAT ${snat}${ip}`}
      mono
    >
      <GlobeIcon size={13} strokeWidth={1.7} />
      {gateway.networkName}
    </Badge>
  );
}

export function CountCell({ count }: { count: number }) {
  // Zero is a count like any other — it keeps the column's normal chip, no
  // muted-text branch.
  return (
    <Badge tone="neutral" mono size="sm" className="cursor-default">
      {count}
    </Badge>
  );
}
