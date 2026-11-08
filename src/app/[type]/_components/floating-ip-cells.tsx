"use client";


import { Badge } from "@/components/ui/badge";
import { GlobeIcon } from "@/components/icons";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";

import { CopyCell } from "./cells";
import type { FloatingIpAssoc } from "./floating-ip-config";
import { forwardingCellText, type FipForwardingSummary } from "./_lib/fip-logic";
import { ResourceNameLink } from "@/components/patterns/ResourceNameLink";

/**
 * Floating-IP list cell renderers:
 *  - FloatingIpCell: the row identity — mono address with the hover-revealed copy
 *    affordance (the shared CopyCell), linking to that address's own detail page.
 *    This link is how `/floating-ips/[id]` is reached from the list: every other
 *    cell here points AWAY from the floating IP.
 *  - AssociatedWithCell: NAME-ONLY link to the associated instance's detail route
 *    (`/servers/{instanceId}`); the forwarding rule itself — "Port Forwarding:
 *    TCP 8080 → 10.0.0.5:80", or a count where it cannot be named — when the
 *    address carries no port but forwards one; muted em-dash otherwise, "Free"
 *    where the cloud's inlined forwardings prove it. The fixed IP is a SEPARATE
 *    column (FixedIpCell), never a secondary line here.
 *  - FixedIpCell: the private fixed IP the floating IP maps to, mono; em-dash when
 *    free.
 *  - DescriptionCell: free text, em-dash when empty.
 *  - RouterLinkCell: router name link; em-dash when the FIP has no router.
 *  - ExternalNetworkCell: globe glyph + the external-network (pool) name, mono.
 *  - QosPolicyCell: neutral Badge with the resolved policy name; em-dash when none.
 */

export function FloatingIpCell({ ip, id }: { ip: string; id: string }) {
  return <CopyCell value={ip} label="floating IP" strong href={`/floating-ips/${id}`} />;
}

/**
 * Four renders, never one value with a caveat — the shape `/floating-ips/[id]`
 * uses:
 *   attached          → the instance, named and linked where it has a route
 *   forwarding only   → "Forwarding ports"; the address is in active service
 *                       even though it holds no port, and Neutron refuses both
 *                       Associate and Release on it with a 409
 *   free, provably    → em-dash, and the tooltip says so
 *   not attached, unproven → em-dash with a tooltip that claims only what a
 *                       list can know. Without `expose-port-forwarding-in-fip`
 *                       there is no inlined array to read, and settling it
 *                       would cost one sub-collection read per row.
 */
export function AssociatedWithCell({
  assoc,
  forwardsPorts,
  forwarding,
  forwardingsKnown,
}: {
  assoc: FloatingIpAssoc | null;
  forwardsPorts: boolean;
  forwarding: FipForwardingSummary;
  forwardingsKnown: boolean;
}) {
  if (!assoc && forwardsPorts) {
    // The rule itself, not the state: this row is the only place an operator
    // sees the address without also seeing what it forwards. Named in full
    // where the inlined array carries every part of it, counted where it does
    // not — `toFipForwardingSummary` owns that decision and says why.
    const text = forwardingCellText(forwarding);
    return (
      <span
        title={text}
        className="overflow-hidden text-ellipsis whitespace-nowrap text-[length:var(--fs-sm)] text-[var(--text-body)]"
      >
        {text}
      </span>
    );
  }
  if (!assoc) {
    return (
      <ReasonTooltip
        reason={forwardingsKnown ? "Free: not attached to any port" : "Not attached to any port"}
      >
        <span className="text-[length:var(--fs-sm)] text-[var(--text-muted)]">
          —
        </span>
      </ReasonTooltip>
    );
  }
  if (!assoc.instanceId) {
    return (
      <span className="overflow-hidden text-ellipsis whitespace-nowrap font-[family-name:var(--font-heading)] text-[length:var(--fs-sm)] font-semibold text-[var(--text-heading)]">
        {assoc.name}
      </span>
    );
  }
  return (
    <span className="inline-flex min-w-0 items-center gap-[var(--space-2)]">
      <ResourceNameLink
        href={`/servers/${assoc.instanceId}`}
        name={assoc.name}
        onClick={(e) => e.stopPropagation()}
      />
    </span>
  );
}

export function FixedIpCell({ assoc }: { assoc: FloatingIpAssoc | null }) {
  if (!assoc) {
    return <span className="text-[length:var(--fs-sm)] text-[var(--text-muted)]">—</span>;
  }
  return (
    <span className="whitespace-nowrap font-mono text-[length:var(--fs-sm)] text-[var(--text-body)]">
      {assoc.fixedIp}
    </span>
  );
}

export function DescriptionCell({ value }: { value: string }) {
  if (!value) {
    return <span className="text-[length:var(--fs-sm)] text-[var(--text-muted)]">—</span>;
  }
  return (
    <span
      title={value}
      className="overflow-hidden text-ellipsis whitespace-nowrap text-[length:var(--fs-sm)] text-[var(--text-body)]"
    >
      {value}
    </span>
  );
}

export function RouterLinkCell({
  name,
  routerId,
}: {
  name: string | null;
  routerId: string | null;
}) {
  if (!name) {
    return <span className="text-[length:var(--fs-sm)] text-[var(--text-muted)]">—</span>;
  }
  return (
    <ResourceNameLink
      href={routerId ? `/routers/${routerId}` : "/routers"}
      name={name}
      onClick={(e) => e.stopPropagation()}
    />
  );
}

export function ExternalNetworkCell({ name }: { name: string }) {
  return (
    <span className="inline-flex items-center gap-[var(--space-1)] whitespace-nowrap font-mono text-[length:var(--fs-sm)] text-[var(--text-body)]">
      <GlobeIcon size={13} strokeWidth={1.6} />
      {name}
    </span>
  );
}

export function QosPolicyCell({ name }: { name: string | null }) {
  if (!name) {
    return <span className="text-[length:var(--fs-sm)] text-[var(--text-muted)]">—</span>;
  }
  return (
    <Badge tone="neutral">
      {name}
    </Badge>
  );
}
