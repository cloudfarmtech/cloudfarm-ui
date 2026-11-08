// View-model for the Network (Neutron) detail screen. The presentational client renders
// purely from this shape; the data hooks map the Neutron reads (network + subnets + ports +
// DHCP agents) into it.

export type NetworkStatus = "ACTIVE" | "DOWN" | "BUILD" | "ERROR";

/** Subnet sub-resource row (with row Edit/Delete in the UI). */
export interface NetworkSubnetRow {
  /** Subnet id — used for row keys and as the edit/delete target. */
  id: string;
  name: string;
  cidr: string;
  /** "IPv4" | "IPv6" — drives the IP-version segment when editing. */
  ipVersion: "IPv4" | "IPv6";
  gateway: string;
  dhcp: boolean;
  /** Comma-joined nameservers, or "—" when none. */
  dns: string;
  /** Allocation pools as [start, end] pairs — the Edit dialog prefills from these,
   *  so an unrelated save re-sends the subnet's real pools instead of clearing
   *  them. Never absent; `[]` means the subnet has none. */
  allocationPools: Array<[string, string]>;
  /** Host routes as [destination, nexthop] pairs. Same prefill contract. */
  hostRoutes: Array<[string, string]>;
}

/** Friendly device-owner buckets (Neutron `device_owner`); `other` is the
 *  fallback for any owner outside the known set — rendered as a muted "Other"
 *  with the raw device_owner in the row's title (never as visible copy). */
export type PortOwner =
  | "compute:nova"
  | "network:router_interface"
  | "network:router_gateway"
  | "network:router_centralized_snat"
  | "network:dhcp"
  | "network:floatingip"
  | "octavia"
  | "other";

/** Port sub-resource row (READ-ONLY in the UI). */
export interface NetworkPortRow {
  id: string;
  /** Primary fixed IP (or "—"). */
  ip: string;
  mac: string;
  status: "active" | "down";
  owner: PortOwner;
  /** Raw Neutron `device_owner` — surfaced in the cell title when `owner` is
   *  `other`, so an unmapped owner keeps its provenance without printing the
   *  raw enum as visible copy. */
  ownerRaw: string;
  /** Attached device display name, or "—". */
  device: string;
  /** Detail-page id for the attached device (instances only); null → no link. */
  deviceId: string | null;
  /** Router id for a `network:router_interface` port → links to the router detail; null → no link. */
  routerId: string | null;
  /** Comma-joined security-group names, or "—". */
  securityGroups: string;
  /** Neutron `port_security_enabled`; null when the read did not carry it.
   *  A port with this off has no anti-spoofing and can hold no security groups,
   *  which the Security groups column alone cannot express. */
  portSecurity: boolean | null;
}

/** DHCP agent row (admin-only section). */
export interface NetworkDhcpAgentRow {
  id: string;
  host: string;
  alive: boolean;
  adminUp: boolean;
}

/** In-use port that blocks the network delete (compute / router_interface). */
export interface NetworkBlockerPort {
  id: string;
  /** `port` covers every blocker that is neither an instance interface nor a
   *  router interface — most often a user port created from /ports and never
   *  attached (`device_owner: ""`), which Neutron still refuses to cascade. */
  kind: "instance" | "router" | "port";
  name: string;
  /** e.g. "compute:nova · 10.10.0.21". */
  detail: string;
  /** Detail-page id for the offending device (instances only); null → no link. */
  deviceId: string | null;
  /** Router id for a router-kind blocking row → links to `/routers/{id}`; null → no link. */
  routerId: string | null;
  remedy: string;
}

export interface NetworkDetailView {
  /** Short display id shown in the header (full uuid lives in `uid`). */
  id: string;
  uid: string;
  name: string;
  status: NetworkStatus;
  shared: boolean;
  external: boolean;
  adminStateUp: boolean;
  subnetsCount: number;
  mtu: number;
  portSecurity: boolean;
  /** RAW ISO timestamp ("" when absent) — `ValueDateTime` formats it. */
  created: string;
  /** RAW ISO timestamp ("" when absent) — `ValueDateTime` formats it. */
  updated: string;
  /** Availability zone(s), comma-joined; "" when none. */
  az: string;
  /** Provider segment summary, e.g. "vxlan · seg 1042" (admin / shared / external only). */
  networkType: string;
  /** Owning project (admin only). */
  project: { name: string; id: string };
  description: string;
  tags: string[];
  subnets: NetworkSubnetRow[];
  ports: NetworkPortRow[];
  dhcpAgents: NetworkDhcpAgentRow[];
  /** Ports that would make Neutron reject the delete with a 409 (pre-flight). */
  blockerPorts: NetworkBlockerPort[];
}

import type { PageState } from "@/lib/async-state";
export type { PageState };

/** Minimal placeholder view used while the read is loading / errored — the
 *  screen renders its loading/not-found/error chrome from `pageState` and never
 *  surfaces these fields in those states. */
export function emptyView(id: string): NetworkDetailView {
  return {
    id,
    uid: id,
    name: "",
    status: "ACTIVE",
    shared: false,
    external: false,
    adminStateUp: true,
    subnetsCount: 0,
    mtu: 0,
    portSecurity: false,
    created: "",
    updated: "",
    az: "",
    networkType: "—",
    project: { name: "", id: "" },
    description: "",
    tags: [],
    subnets: [],
    ports: [],
    dhcpAgents: [],
    blockerPorts: [],
  };
}
