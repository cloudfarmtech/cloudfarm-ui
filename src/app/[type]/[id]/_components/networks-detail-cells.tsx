"use client";

/**
 * networks-detail-cells.tsx — status pill + port-owner/device cell renderers
 * for the Network detail screen.
 *
 * Used by NetworksDetailClient.tsx.
 */

import * as React from "react";

import { StatusIndicator, type StatusKind } from "@/components/patterns/status-indicator";
import { ResourceLink } from "@/components/patterns/cells";
import { MissDash } from "@/components/patterns/ValueCell";
import { cn } from "@/lib/utils";
import { Glyph, NetGlyph, LoadBalancerIcon } from "@/components/icons";
import { type NetworkPortRow, type PortOwner } from "./networks-detail-view";
import nstyles from "./networks-detail.module.css";

/* -------------------------------- status ---------------------------------- */

export const NET_STATUS: Record<string, { kind: StatusKind; label: string }> = {
  ACTIVE: { kind: "success", label: "Active" },
  DOWN: { kind: "neutral", label: "Down" },
  BUILD: { kind: "progress", label: "Building" },
  ERROR: { kind: "error", label: "Error" },
};

/**
 * The header pill for a network. An unrecognized Neutron status is a neutral grey dot with the
 * raw string verbatim, never the green "Active" success dot.
 *
 * `admin_state_up` is read as well as `status`, because Neutron keeps them independent: an
 * administratively-down network stays `ACTIVE`, and the pill would otherwise show a green
 * "Active" for a network that has been switched off, contradicting the Overview's ADMIN STATE
 * field.
 *
 * Admin state wins when it is off: whatever the operational status says, a network nobody has
 * enabled is not painted as healthy.
 */
export function resolveNetworkStatus(
  status: string,
  adminStateUp = true,
): { kind: StatusKind; label: string } {
  if (!adminStateUp) return { kind: "warning", label: "Disabled" };
  return NET_STATUS[status] ?? { kind: "neutral", label: status };
}

/** Port status pill — the full Neutron status set (active|down|build|error) with
 *  an unknown-status fallback to a neutral grey dot + the raw label, so an
 *  unmapped state is never mis-read as a green "success". */
export const PORT_STATUS: Record<string, { kind: StatusKind; label: string }> = {
  active: { kind: "success", label: "Active" },
  down: { kind: "neutral", label: "Down" },
  build: { kind: "progress", label: "Building" },
  error: { kind: "error", label: "Error" },
};
export function StatusPill({ state }: { state: string }) {
  // Unrecognized status: neutral grey dot + the raw string verbatim — never
  // Title-cased, never capitalize-first.
  const v = PORT_STATUS[state.toLowerCase()] ?? { kind: "neutral" as const, label: state };
  return <StatusIndicator kind={v.kind} label={v.label} size="sm" />;
}

/* --------------------------------- ports ---------------------------------- */

// One device-owner lexicon across the product, at the ports screen's granularity:
// interface / gateway / SNAT / load-balancer / DHCP. Labels are taken verbatim from
// `src/app/[type]/_components/_lib/port-model.ts`. The three router owners share the router
// mark because they are three facets of one concept; the raw `device_owner` never reaches
// visible copy.
export const OWNER: Record<PortOwner, { label: string; icon: React.ReactNode; muted?: boolean }> = {
  "compute:nova": { label: "Instance", icon: <Glyph name="vm" size={15} strokeWidth={1.7} /> },
  "network:router_interface": { label: "Router interface", icon: <NetGlyph name="router" size={15} strokeWidth={1.7} /> },
  "network:router_gateway": { label: "Router gateway", icon: <NetGlyph name="router" size={15} strokeWidth={1.7} /> },
  "network:router_centralized_snat": { label: "Router SNAT", icon: <NetGlyph name="router" size={15} strokeWidth={1.7} /> },
  "network:dhcp": { label: "DHCP", icon: <NetGlyph name="server" size={15} strokeWidth={1.7} /> },
  "network:floatingip": { label: "Floating IP", icon: <NetGlyph name="fip" size={15} strokeWidth={1.7} /> },
  octavia: { label: "Load balancer", icon: <LoadBalancerIcon size={15} strokeWidth={1.7} /> },
  // Unmapped device_owner: neutral "Other", label-only (no glyph); the raw owner rides in the
  // cell title.
  other: { label: "Other", icon: null, muted: true },
};

/* Port-table cell renderers — module-scope + exported so the auto-title rule
   (SubResourceTable card: every clip-prone cell carries a native title equal to
   its full value) is unit-testable in isolation. */
export function OwnerCell({ row }: { row: NetworkPortRow }) {
  const o = OWNER[row.owner];
  // Every row carries a title: mapped owners title the visible label; an unmapped owner keeps
  // the raw device_owner in the title so it stays discoverable, never as visible copy.
  const title = o.muted && row.ownerRaw ? row.ownerRaw : o.label;
  return (
    <span className={nstyles.ownerCell} title={title}>
      {o.icon && <span className={nstyles.ownerIcon}>{o.icon}</span>}
      <span className={cn(nstyles.ownerLabel, o.muted && "text-[var(--text-muted)]")}>{o.label}</span>
    </span>
  );
}

export function DeviceCell({ row }: { row: NetworkPortRow }) {
  // Absent value → the one shared em-dash renderer (never a locally constructed dash).
  if (row.device === "—") return <MissDash dense />;
  if (row.deviceId) return <ResourceLink href={`/servers/${row.deviceId}`} name={row.device} />;
  if (row.routerId) return <ResourceLink href={`/routers/${row.routerId}`} name={row.device} />;
  // Unlinked (present but no detail route) → the shared ResourceLink no-href branch, which
  // renders the strong-heading unlinkable tone (titled + clip).
  return <ResourceLink name={row.device} />;
}

/**
 * Security-Groups cell — a port's attached groups, each deep-linked to its per-id detail
 * route. `row.securityGroups` is comma-joined Neutron `security_group` ids (no name
 * resolution is available at this read — the raw id is both the display value and the link
 * target). Routes through the shared `ResourceLink` so the cell carries the one named
 * cross-link recipe (Sans 14 / `--fw-link` / `--text-link`).
 */
export function SgLinksCell({ row }: { row: NetworkPortRow }) {
  if (!row.securityGroups || row.securityGroups === "—") {
    return <span className={cn(nstyles.sgCell, nstyles.sgCellMuted)}>—</span>;
  }
  const groups = row.securityGroups.split(",").map((s) => s.trim()).filter(Boolean);
  return (
    <span className={nstyles.sgLinks}>
      {groups.map((g) => (
        <ResourceLink key={g} href={`/security-groups/${g}`} name={g} />
      ))}
    </span>
  );
}
