// View-model for the Security Group (Neutron) detail screen. The presentational
// client renders purely from this shape; the direct-Neutron reads (security-group
// + embedded rules; a SEPARATE lazy ports call for associations) are mapped into
// it.

import type { PageState } from "@/lib/async-state";
import { isIcmpProtocol } from "@/lib/openstack/neutron";
export type { PageState };

/** The resolved Remote of a rule: a CIDR, a peer security-group, or unrestricted. */
export interface SecurityGroupRuleRemote {
  kind: "cidr" | "group" | "any";
  /** remote_ip_prefix when kind === "cidr". */
  cidr?: string;
  /** Peer-group display name when kind === "group" (remote_group_id resolved). */
  group?: string;
  /** The raw Neutron `remote_group_id` when kind === "group" — the cross-link
   *  target (`/security-groups/{groupId}`). Never rendered as visible copy;
   *  `group` (the resolved name) is the anchor text. */
  groupId?: string;
  /** True when the peer group is this group itself (intra-group rule). */
  self?: boolean;
}

export interface SecurityGroupRule {
  id: string;
  direction: "ingress" | "egress";
  /** "IPv4" / "IPv6". */
  ether: string;
  /** "tcp" / "udp" / "icmp" / "icmpv6" / … or null for Any. */
  protocol: string | null;
  /** port_range_min / port_range_max (or ICMP type / code for icmp*); null = any. */
  portMin: number | null;
  portMax: number | null;
  remote: SecurityGroupRuleRemote;
  description: string;
}

/** A port that references this group, with its resolved source (instance / router
 *  / load balancer) for the cross-link, resolved from the port's device_owner /
 *  device_id. */
export interface AssociatedPort {
  name: string;
  id: string;
  source: {
    type: "instance" | "router" | "loadbalancer" | "other";
    name: string;
    /** Deep-link to the source detail, or null when not resolvable / linkable. */
    href: string | null;
    /** Raw Neutron `device_owner` for an `other` source — surfaced in the cell
     *  title so an unmapped owner keeps its provenance without printing the raw
     *  enum as visible copy (docs/UI-CONVENTIONS.md, "Copy, casing and terminology"). */
    ownerRaw?: string;
  };
}

export interface SecurityGroupDetailView {
  /** Full Neutron id. */
  id: string;
  name: string;
  description: string;
  /** RBAC-shared (read-only). */
  shared: boolean;
  isDefault: boolean;
  /** Raw ISO timestamp — formatted by `ValueCell type="datetime"`. */
  created: string;
  /** Raw ISO timestamp — formatted by `ValueCell type="datetime"`. */
  updated: string;
  /** Owning project (admin only). */
  project: { name: string; id: string };
  rules: SecurityGroupRule[];
}

// Sample view (web-tier) used by tests. Covers the 4 seeded default rules +
// added TCP/ICMP/peer-group rules.
export const MOCK_SECURITY_GROUP: SecurityGroupDetailView = {
  id: "00000000-1111-4222-8333-444444444444",
  name: "web-tier",
  description: "Public ingress for the web tier (80/443) + intra-group",
  shared: false,
  isDefault: false,
  created: "2025-01-15T09:30:00Z",
  updated: "2025-01-16T10:45:00Z",
  project: { name: "platform-team", id: "00000000-1111-4222-8333-555555555555" },
  rules: [
    { id: "r1", direction: "egress", ether: "IPv4", protocol: null, portMin: null, portMax: null, remote: { kind: "any" }, description: "" },
    { id: "r2", direction: "egress", ether: "IPv6", protocol: null, portMin: null, portMax: null, remote: { kind: "any" }, description: "" },
    { id: "r3", direction: "ingress", ether: "IPv4", protocol: null, portMin: null, portMax: null, remote: { kind: "group", self: true, group: "web-tier" }, description: "" },
    { id: "r4", direction: "ingress", ether: "IPv6", protocol: null, portMin: null, portMax: null, remote: { kind: "group", self: true, group: "web-tier" }, description: "" },
    { id: "r5", direction: "ingress", ether: "IPv4", protocol: "tcp", portMin: 80, portMax: 80, remote: { kind: "cidr", cidr: "0.0.0.0/0" }, description: "HTTP from anywhere" },
    { id: "r6", direction: "ingress", ether: "IPv4", protocol: "tcp", portMin: 443, portMax: 443, remote: { kind: "cidr", cidr: "0.0.0.0/0" }, description: "HTTPS from anywhere" },
    { id: "r7", direction: "ingress", ether: "IPv4", protocol: "tcp", portMin: 22, portMax: 22, remote: { kind: "cidr", cidr: "10.8.0.0/16" }, description: "SSH from VPN" },
    { id: "r8", direction: "ingress", ether: "IPv4", protocol: "icmp", portMin: null, portMax: null, remote: { kind: "cidr", cidr: "0.0.0.0/0" }, description: "ping" },
    { id: "r9", direction: "ingress", ether: "IPv4", protocol: "tcp", portMin: 6379, portMax: 6379, remote: { kind: "group", group: "cache-tier", groupId: "9c1e-cache-tier" }, description: "Redis from cache-tier" },
  ],
};

// Lazy associations (a SEPARATE Neutron ports call).
export const MOCK_ASSOCIATED_PORTS: AssociatedPort[] = [
  { name: "web-prod-01-eth0", id: "p-7a1c", source: { type: "instance", name: "web-prod-01", href: "/servers/web-prod-01" } },
  { name: "web-prod-02-eth0", id: "p-9b22", source: { type: "instance", name: "web-prod-02", href: "/servers/web-prod-02" } },
  { name: "web-lb-vip", id: "p-5d31", source: { type: "loadbalancer", name: "web-lb", href: null } },
];

/* --------------------------------- helpers -------------------------------- */

/** Humanise a rule's port range for display. `Type T / Code C` for ICMP/ICMPv6
 *  (the two fields carry type + code, never ports); `min–max` / single / `Any`
 *  for the rest. Pure and exported for tests. */
export function portRangeLabel(rule: Pick<SecurityGroupRule, "protocol" | "portMin" | "portMax">): string {
  if (isIcmpProtocol(rule.protocol)) {
    const t = rule.portMin == null ? "Any" : String(rule.portMin);
    const c = rule.portMax == null ? "Any" : String(rule.portMax);
    return `Type ${t} / Code ${c}`;
  }
  if (rule.portMin == null && rule.portMax == null) return "Any";
  return rule.portMin === rule.portMax ? String(rule.portMin) : `${rule.portMin}–${rule.portMax}`;
}

/** Neutron's stored protocol → the word the Add-rule dialog offers. Neutron
 *  normalises `icmpv6` to `ipv6-icmp` on write, so the table maps the stored
 *  value back to the word the operator chose. */
const PROTOCOL_LABELS: Record<string, string> = {
  tcp: "TCP",
  udp: "UDP",
  sctp: "SCTP",
  icmp: "ICMP",
  "ipv6-icmp": "ICMPv6",
  icmpv6: "ICMPv6",
};

/** Display label for a rule's protocol. `null` is Any; a bare IANA number is
 *  named as one. Pure and exported for tests. */
export function protocolLabel(protocol: string | null): string {
  if (!protocol) return "Any";
  const known = PROTOCOL_LABELS[protocol.toLowerCase()];
  if (known) return known;
  return /^\d+$/.test(protocol) ? `Protocol ${protocol}` : protocol.toUpperCase();
}

/** The remote clause of a rule's identity summary ("from {X}"). Exported so the
 *  delete-rule confirm dialog's body copy (`ruleSummaryText` in
 *  SecurityGroupsDetailClient.tsx) can share it instead of carrying its own
 *  divergent remote wording — that dialog is the last checkpoint before an
 *  irreversible delete, so it must agree with the row it names. */
export function remoteSummary(remote: SecurityGroupRuleRemote): string {
  if (remote.kind === "cidr") return `from ${remote.cidr}`;
  if (remote.kind === "group") return remote.self ? "from this group" : `from ${remote.group ?? "another group"}`;
  return "from anywhere";
}

/** Rules have no name of their own, so the Delete row action folds this
 *  direction + ether type + protocol + port + REMOTE summary into the
 *  accessible label ("Delete rule {summary}") to distinguish one row from
 *  another — the "Verb {noun} {name}" grammar with this summary standing in for
 *  {name}. The remote is part of it because two rules that differ only by
 *  source otherwise announce the SAME name, which could lead to the wrong rule
 *  being deleted. Pure and exported for tests. */
export function ruleActionSummary(
  rule: Pick<SecurityGroupRule, "direction" | "ether" | "protocol" | "portMin" | "portMax" | "remote">,
): string {
  const parts = [rule.direction === "ingress" ? "Ingress" : "Egress", rule.ether];
  if (rule.protocol) {
    parts.push(protocolLabel(rule.protocol));
    const port = portRangeLabel(rule);
    if (port !== "Any") parts.push(port);
  }
  parts.push(remoteSummary(rule.remote));
  return parts.join(" ");
}
