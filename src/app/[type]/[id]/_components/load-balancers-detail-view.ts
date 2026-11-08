// View-model for the Load Balancer (Octavia) detail screen. Mirrors
// routers-detail-view.ts's shape: the presentational client renders purely from
// this type so `use-load-balancer-detail.ts` owns every read/join concern.
// Facts: `getLoadBalancerStatus`, `listPools` and `listL7Policies` in
// `src/lib/openstack/octavia.ts`.

import type * as octavia from "@/lib/openstack/octavia";
import type { FloatingIp, Port, Subnet } from "@/lib/openstack/neutron";
import {
  indexPortSubnetsByAddress,
  type SubnetIdsByAddress,
} from "@/app/[type]/[id]/_lib/lb-member-subnet";

import type { PageState } from "@/lib/async-state";
export type { PageState };

export type LbOperatingStatus = octavia.LoadBalancerOperatingStatus;
export type LbProvisioningStatus = octavia.LoadBalancerProvisioningStatus;

/** health-monitor / l7-policy carry NO operating_status (Octavia fact) — single
 *  status axis. Everything else on the tree carries the dual pair. */
export interface LbHealthMonitor {
  id: string;
  name: string;
  type: string;
  delay: number;
  timeout: number;
  maxRetries: number;
  /** Consecutive failures before the member leaves rotation — the number that
   *  decides how fast traffic stops reaching a sick backend. */
  maxRetriesDown?: number;
  httpMethod?: string;
  urlPath?: string;
  expectedCodes?: string;
  provisioningStatus: LbProvisioningStatus;
}

/** Unlike LbL7Policy/LbHealthMonitor, a rule does carry `operatingStatus`
 *  (an Octavia fact) — it takes the same dual chip-pair as listeners/pools/members, not the
 *  single provisioning chip. A disabled rule reports operatingStatus "OFFLINE". */
export interface LbL7Rule {
  id: string;
  type: string;
  compareType: string;
  value: string;
  key: string | null;
  invert: boolean;
  adminStateUp: boolean;
  operatingStatus: LbOperatingStatus;
  provisioningStatus: LbProvisioningStatus;
}

export interface LbL7Policy {
  id: string;
  name: string;
  action: string;
  position: number;
  redirectPoolId?: string | null;
  redirectUrl?: string | null;
  redirectHttpCode?: number | null;
  rules: LbL7Rule[];
  provisioningStatus: LbProvisioningStatus;
}

export interface LbMember {
  id: string;
  name: string;
  address: string;
  port: number;
  weight: number;
  backup: boolean;
  adminStateUp: boolean;
  /** The owning Nova instance id, resolved best-effort — null renders as
   *  plain text (never a dead link). See resolveMemberInstanceId. */
  instanceId: string | null;
  operatingStatus: LbOperatingStatus;
  provisioningStatus: LbProvisioningStatus;
}

export interface LbPool {
  id: string;
  name: string;
  protocol: string;
  algorithm: string;
  sessionPersistence: string | null;
  /** Only meaningful when sessionPersistence === "APP_COOKIE" (Octavia requires
   *  it there; HTTP_COOKIE is HAProxy-auto-generated). */
  sessionPersistenceCookieName: string | null;
  members: LbMember[];
  healthMonitor: LbHealthMonitor | null;
  /** Backend re-encryption — absent on OVN pools (their protocol list never
   *  offers a re-encrypting option in the first place). */
  tlsEnabled: boolean;
  /** Barbican secret refs, verbatim. Empty string = none set — Octavia needs
   *  neither a client certificate nor a pinned CA to re-encrypt. */
  tlsCertificateRef: string;
  caRef: string;
  crlRef: string;
  /** Blank means "the deployment's configured default", not "no ciphers". */
  tlsCiphers: string;
  /** Empty means Octavia's default, exactly as a blank cipher string does. */
  tlsVersions: octavia.TlsVersion[];
  alpnProtocols: string[];
  adminStateUp: boolean;
  operatingStatus: LbOperatingStatus;
  provisioningStatus: LbProvisioningStatus;
}

export interface LbListener {
  id: string;
  name: string;
  protocol: string;
  port: number;
  connectionLimit: number | null;
  /** Source-IP allow-list. Empty means allow-all (Octavia default). */
  allowedCidrs: string[];
  /** Listener tuning, in ms. `null` means "Octavia's configured default". The
   *  four ride the same amphora-only Advanced group as `connectionLimit` and
   *  `allowedCidrs`; the OVN driver forwards none of them. */
  timeoutClientData: number | null;
  timeoutTcpInspect: number | null;
  timeoutMemberConnect: number | null;
  timeoutMemberData: number | null;
  /** Barbican secret refs, verbatim. Empty string = none set. */
  defaultCertificateRef: string;
  sniCertificateRefs: string[];
  clientCaRef: string;
  crlRef: string;
  clientAuthentication: octavia.ClientAuthentication;
  /** Blank means "the deployment's configured default", not "no ciphers". */
  tlsCiphers: string;
  /** Empty means Octavia's default, exactly as a blank cipher string does. */
  tlsVersions: octavia.TlsVersion[];
  alpnProtocols: string[];
  defaultPoolId: string | null;
  pools: LbPool[];
  l7policies: LbL7Policy[];
  adminStateUp: boolean;
  operatingStatus: LbOperatingStatus;
  provisioningStatus: LbProvisioningStatus;
}

export interface LoadBalancerDetailView {
  id: string;
  name: string;
  description: string;
  adminStateUp: boolean;
  provider: string;
  /** Octavia AZ (NOT a Nova AZ), or "" when unset. */
  az: string;
  vipAddress: string;
  /** vip_subnet_id resolved to a Neutron subnet name; falls back to the raw id
   *  when the subnet read didn't resolve (honest — never a fabricated name), or
   *  "" when neither is known — the Overview renders MissDash for it. */
  vipSubnetName: string;
  /** vip_network_id, or "" — the route target for the VIP Network link. */
  vipNetworkId: string;
  /** vip_network_id resolved to a Neutron network name; falls back to the raw
   *  id when the network read didn't resolve (honest — never a fabricated
   *  name), or "" when neither is known. */
  vipNetworkName: string;
  /** vip_port_id, or "" — the route target for the VIP Port link. */
  vipPortId: string;
  /** The VIP port's Neutron name, resolved from the enrichment's existing
   *  `listPorts()` read; falls back to the raw id, then "". Octavia names the
   *  port `octavia-lb-<lb-id>`, but that convention is NEVER reconstructed
   *  here — an operator renaming the port must see the name they gave it. */
  vipPortName: string;
  /** Neutron security groups on the VIP port (`vip_sg_ids`, Octavia 2.29).
   *  Always empty on OVN — that provider implements no VIP security groups,
   *  which is why the section is gated on the provider, not on this being
   *  empty (an empty list on amphora legitimately means "none applied"). */
  vipSgIds: string[];
  /** The floating IP bound to the LB's vip_port_id, or null — a FIP attaches to
   *  the LB's VIP port, never to a listener (listeners are protocol/port pairs with no
   *  network identity of their own). */
  floatingIp: string | null;
  /**
   * Every project-port fixed IP → the distinct Neutron subnets carrying it.
   * Backs the Add Member dialog's `subnet_id` derivation (the OVN 501 — see
   * `_lib/lb-member-subnet.ts`). Built from the enrichment's existing
   * `listPorts()` read, so it costs no extra request.
   */
  subnetIdsByAddress: SubnetIdsByAddress;
  /**
   * Project-visible subnets, `name · CIDR` — feeds the Add Member Subnet
   * fallback picker when `subnetIdsByAddress` can't resolve the typed address
   * to exactly one subnet. Label format matches `useLbVipNetworkPicker`'s
   * identical picker on the create surface.
   */
  subnetOptions: SubnetOption[];
  tags: string[];
  /** Raw ISO timestamp — formatted by `ValueCell type="datetime"`. */
  createdAt: string;
  /** Raw ISO timestamp — formatted by `ValueCell type="datetime"`. */
  updatedAt: string;
  operatingStatus: LbOperatingStatus;
  provisioningStatus: LbProvisioningStatus;
  listeners: LbListener[];
  /**
   * Every pool on the load balancer, flat — including ones attached to no
   * listener at all.
   *
   * Two things need this. An L7 `REDIRECT_TO_POOL` may target any pool on the
   * same load balancer, so the dialog picks from here rather than from one
   * listener's own pools. And a pool with no listener has nowhere to render in
   * a tree nested under listeners: deleting a listener detaches its pool
   * rather than deleting it (Octavia keeps the pool and its members), so
   * without this the pool would be invisible and unmanageable.
   */
  pools: LbPool[];
  /** The subset of `pools` attached to no listener — rendered as their own
   *  group so a detached or shared pool stays reachable. */
  unattachedPools: LbPool[];
  ownerProjectId?: string;
  stats: LbStats | null;
}

export interface SubnetOption {
  id: string;
  /** `name · CIDR` — overlapping CIDRs across networks make the name alone
   *  ambiguous. */
  label: string;
}

export interface LbStats {
  bytesIn: number;
  bytesOut: number;
  activeConnections: number;
  totalConnections: number;
  requestErrors: number;
}

// An empty child collection on the Octavia status tree omits the key entirely rather than
// sending `[]` — a listener with no pools has no `pools` key at all, not `pools: []`. Every
// `.map()` below over a status-tree child array must guard with `?? []`; dropping the guard
// crashes the whole page on the (common) shape of a freshly created listener/pool with
// nothing under it yet.

/* -------------------------------- assembly -------------------------------- */

export interface DetailReads {
  lb: octavia.LoadBalancer;
  statusTree: octavia.StatusTreeLoadBalancer;
  stats: octavia.LoadBalancerStats | null;
  listeners: octavia.Listener[];
  pools: octavia.Pool[];
  membersByPool: Record<string, octavia.Member[]>;
  healthMonitors: octavia.HealthMonitor[];
  l7PoliciesByListener: Record<string, octavia.L7Policy[]>;
  l7RulesByPolicy: Record<string, octavia.L7Rule[]>;
  floatingIp: FloatingIp | null;
  vipSubnetName: string | null;
  /** vip_network_id resolved to a network name, or null when the scoped
   *  network read didn't resolve. */
  vipNetworkName: string | null;
  /** Project-visible ports + floating IPs — enrichment reads for resolving a
   *  pool member's owning Nova instance (best-effort, see resolveMemberInstanceId). */
  ports: Port[];
  allFloatingIps: FloatingIp[];
  /** Every project-visible subnet — feeds the Add Member Subnet fallback
   *  picker's options. */
  subnets: Subnet[];
}

/** Project-visible subnets, labelled `name · CIDR`. Pure — mirrors
 *  `useLbVipNetworkPicker`'s identical label format on the create surface. */
function subnetOptionsOf(subnets: Subnet[]): SubnetOption[] {
  return subnets.map((s) => ({ id: s.id, label: `${s.name?.trim() || s.id} · ${s.cidr}` }));
}

/**
 * Best-effort resolution of a pool member's owning Nova instance: Octavia's
 * member object carries no instance/port/device id — `address` is not guaranteed to back a real
 * Neutron port at all (routed/host_routes members, external/non-Nova
 * backends). Two DETERMINISTIC (never a wrong link) paths, tried in order:
 *
 *  1. `(subnet_id, ip_address)` — Neutron enforces IP uniqueness per subnet,
 *     so a match against a compute-owned port's fixed_ips is exact. Scope is
 *     the member's own subnet_id, falling back to the LB's vip_subnet_id
 *     (Octavia: an omitted member subnet_id resolves via the parent LB's
 *     default route). An unscoped address match (any subnet) is explicitly
 *     not done — the same private IP is legitimately reused across subnets,
 *     which would link to the wrong instance with no signal that it's wrong.
 *  2. The member address IS a floating IP → its bound port's device_id.
 *
 * `device_owner` is checked with `startsWith("compute:")`, never equality —
 * it varies by AZ (`compute:<az>`), same fact already recorded at
 * neutron.ts's listPorts doc comment. No match (routed member, external
 * backend, or a device the caller can't resolve) → null, rendered as plain
 * text by ResourceLink — never a dead link.
 */
export function resolveMemberInstanceId(
  address: string,
  subnetId: string | null | undefined,
  ports: Port[],
  allFloatingIps: FloatingIp[],
): string | null {
  const scope = subnetId ?? null;
  if (scope) {
    const port = ports.find(
      (p) =>
        p.device_owner?.startsWith("compute:") &&
        p.fixed_ips.some((fip) => fip.subnet_id === scope && fip.ip_address === address),
    );
    if (port) return port.device_id || null;
  }
  const fip = allFloatingIps.find((f) => f.floating_ip_address === address && f.port_id);
  if (fip?.port_id) {
    const port = ports.find((p) => p.id === fip.port_id && p.device_owner?.startsWith("compute:"));
    if (port) return port.device_id || null;
  }
  return null;
}

/**
 * The VIP port's Neutron name, from the ports the enrichment already reads.
 * Falls back to the raw id when the port isn't in the project-visible list
 * (an admin-owned VIP port, or a ports read that degraded), then to "" when
 * there is no id at all. Never reconstructs Octavia's `octavia-lb-<lb-id>`
 * convention from a pattern: a fabricated name that happens to look right is
 * worse than an honest id. Pure.
 */
export function resolveVipPortName(
  vipPortId: string | null | undefined,
  ports: Port[],
): string {
  const id = vipPortId?.trim();
  if (!id) return "";
  return ports.find((p) => p.id === id)?.name?.trim() || id;
}

function byId<T extends { id: string }>(rows: T[]): Record<string, T> {
  const m: Record<string, T> = {};
  for (const r of rows) m[r.id] = r;
  return m;
}

function assembleMember(
  statusM: octavia.StatusTreeMember,
  full: octavia.Member | undefined,
  lbVipSubnetId: string | null,
  ports: Port[],
  allFloatingIps: FloatingIp[],
): LbMember {
  const address = full?.address ?? "";
  return {
    id: statusM.id,
    name: full?.name?.trim() || statusM.name?.trim() || full?.address || statusM.id,
    address,
    port: full?.protocol_port ?? 0,
    weight: full?.weight ?? 1,
    backup: Boolean(full?.backup),
    adminStateUp: Boolean(full?.admin_state_up),
    instanceId: address
      ? resolveMemberInstanceId(address, full?.subnet_id ?? lbVipSubnetId, ports, allFloatingIps)
      : null,
    operatingStatus: statusM.operating_status,
    provisioningStatus: statusM.provisioning_status,
  };
}

function assembleHealthMonitor(
  statusHm: octavia.StatusTreeHealthMonitor | undefined,
  full: octavia.HealthMonitor | undefined,
): LbHealthMonitor | null {
  if (!statusHm) return null;
  return {
    id: statusHm.id,
    name: full?.name?.trim() || statusHm.name?.trim() || statusHm.id,
    type: full?.type ?? statusHm.type ?? "",
    delay: full?.delay ?? 0,
    timeout: full?.timeout ?? 0,
    maxRetries: full?.max_retries ?? 0,
    maxRetriesDown: full?.max_retries_down,
    httpMethod: full?.http_method,
    urlPath: full?.url_path,
    expectedCodes: full?.expected_codes,
    provisioningStatus: statusHm.provisioning_status,
  };
}

function assemblePool(
  statusP: octavia.StatusTreePool,
  full: octavia.Pool | undefined,
  membersFull: octavia.Member[],
  hmByFullId: Record<string, octavia.HealthMonitor>,
  lbVipSubnetId: string | null,
  ports: Port[],
  allFloatingIps: FloatingIp[],
): LbPool {
  const membersFullById = byId(membersFull);
  return {
    id: statusP.id,
    name: full?.name?.trim() || statusP.name?.trim() || statusP.id,
    protocol: full?.protocol ?? "",
    algorithm: full?.lb_algorithm ?? "",
    sessionPersistence: full?.session_persistence?.type ?? null,
    sessionPersistenceCookieName: full?.session_persistence?.cookie_name ?? null,
    members: (statusP.members ?? []).map((m) =>
      assembleMember(m, membersFullById[m.id], lbVipSubnetId, ports, allFloatingIps),
    ),
    healthMonitor: assembleHealthMonitor(
      statusP.health_monitor,
      full?.healthmonitor_id ? hmByFullId[full.healthmonitor_id] : undefined,
    ),
    tlsEnabled: Boolean(full?.tls_enabled),
    tlsCertificateRef: full?.tls_container_ref ?? "",
    caRef: full?.ca_tls_container_ref ?? "",
    crlRef: full?.crl_container_ref ?? "",
    tlsCiphers: full?.tls_ciphers ?? "",
    tlsVersions: full?.tls_versions ?? [],
    alpnProtocols: full?.alpn_protocols ?? [],
    adminStateUp: Boolean(full?.admin_state_up),
    operatingStatus: statusP.operating_status,
    provisioningStatus: statusP.provisioning_status,
  };
}

function assembleL7Rule(rule: octavia.L7Rule): LbL7Rule {
  return {
    id: rule.id,
    type: rule.type,
    compareType: rule.compare_type,
    value: rule.value,
    key: rule.key ?? null,
    invert: Boolean(rule.invert),
    adminStateUp: Boolean(rule.admin_state_up),
    // Octavia's own word for a disabled rule is OFFLINE — not a client invention.
    operatingStatus: rule.admin_state_up ? (rule.operating_status ?? "ONLINE") : "OFFLINE",
    provisioningStatus: rule.provisioning_status,
  };
}

/**
 * The flat `GET /l7policies?listener_id=…` read is the source of truth here,
 * not the status tree.
 *
 * The Octavia reference documents the tree as carrying "l7policies →
 * rules" (see `getLoadBalancerStatus`), but the key can be absent from every
 * listener node, so an ACTIVE policy would render as "No L7 policies". It could
 * not be seen, edited or deleted, and since `Add rule` hangs off the policy
 * row, no L7 rule could be created through the UI at all.
 *
 * The tree still enriches when it does carry the policy: its
 * `provisioning_status` is the one the rest of the tree is rendered from, so
 * preferring it keeps a policy's chip consistent with its siblings.
 */
function assembleL7Policy(
  full: octavia.L7Policy,
  statusPol: octavia.StatusTreeL7Policy | undefined,
  rulesFull: octavia.L7Rule[],
): LbL7Policy {
  return {
    id: full.id,
    name: full.name?.trim() || statusPol?.name?.trim() || full.id,
    action: full.action ?? "",
    position: full.position ?? 0,
    redirectPoolId: full.redirect_pool_id,
    redirectUrl: full.redirect_url,
    redirectHttpCode: full.redirect_http_code,
    rules: rulesFull.map(assembleL7Rule),
    provisioningStatus: statusPol?.provisioning_status ?? full.provisioning_status ?? "ACTIVE",
  };
}

function assembleListener(
  statusL: octavia.StatusTreeListener,
  full: octavia.Listener | undefined,
  poolsFullById: Record<string, octavia.Pool>,
  membersByPool: Record<string, octavia.Member[]>,
  hmByFullId: Record<string, octavia.HealthMonitor>,
  l7Full: octavia.L7Policy[],
  l7RulesByPolicy: Record<string, octavia.L7Rule[]>,
  lbVipSubnetId: string | null,
  ports: Port[],
  allFloatingIps: FloatingIp[],
): LbListener {
  const statusPolById = byId(statusL.l7policies ?? []);
  return {
    id: statusL.id,
    name: full?.name?.trim() || statusL.name?.trim() || statusL.id,
    protocol: full?.protocol ?? "",
    port: full?.protocol_port ?? 0,
    connectionLimit:
      full?.connection_limit != null && full.connection_limit >= 0 ? full.connection_limit : null,
    allowedCidrs: full?.allowed_cidrs ?? [],
    timeoutClientData: full?.timeout_client_data ?? null,
    timeoutTcpInspect: full?.timeout_tcp_inspect ?? null,
    timeoutMemberConnect: full?.timeout_member_connect ?? null,
    timeoutMemberData: full?.timeout_member_data ?? null,
    defaultCertificateRef: full?.default_tls_container_ref ?? "",
    sniCertificateRefs: full?.sni_container_refs ?? [],
    clientCaRef: full?.client_ca_tls_container_ref ?? "",
    crlRef: full?.client_crl_container_ref ?? "",
    clientAuthentication: full?.client_authentication ?? "NONE",
    tlsCiphers: full?.tls_ciphers ?? "",
    tlsVersions: full?.tls_versions ?? [],
    alpnProtocols: full?.alpn_protocols ?? [],
    defaultPoolId: full?.default_pool_id ?? null,
    pools: (statusL.pools ?? []).map((p) =>
      assemblePool(p, poolsFullById[p.id], membersByPool[p.id] ?? [], hmByFullId, lbVipSubnetId, ports, allFloatingIps),
    ),
    l7policies: l7Full
      .map((pol) => assembleL7Policy(pol, statusPolById[pol.id], l7RulesByPolicy[pol.id] ?? []))
      .sort((a, b) => a.position - b.position),
    adminStateUp: Boolean(full?.admin_state_up),
    operatingStatus: statusL.operating_status,
    provisioningStatus: statusL.provisioning_status,
  };
}

/** Assemble the detail view-model from the reads. Pure — exported for tests. */
export function assembleLoadBalancerDetailView(reads: DetailReads): LoadBalancerDetailView {
  const lb = reads.lb;
  const tree = reads.statusTree;
  const poolsFullById = byId(reads.pools);
  const listenersFullById = byId(reads.listeners);
  const hmByFullId = byId(reads.healthMonitors);

  /* Every pool the load balancer owns, assembled once from the flat read. A
     pool's own `listeners` array is what says whether anything routes to it —
     `DELETE /listeners/{id}` empties that array and leaves the pool alive. */
  const allPools = reads.pools.map((p) =>
    assemblePool(
      {
        id: p.id,
        name: p.name ?? "",
        provisioning_status: p.provisioning_status ?? "ACTIVE",
        operating_status: p.operating_status ?? "OFFLINE",
      },
      p,
      reads.membersByPool[p.id] ?? [],
      hmByFullId,
      lb.vip_subnet_id ?? null,
      reads.ports,
      reads.allFloatingIps,
    ),
  );
  const attachedPoolIds = new Set(
    reads.pools.flatMap((p) => ((p.listeners ?? []).length ? [p.id] : [])),
  );

  return {
    id: lb.id,
    name: lb.name?.trim() || lb.id,
    description: lb.description?.trim() ?? "",
    adminStateUp: Boolean(lb.admin_state_up),
    provider: lb.provider,
    az: lb.availability_zone?.trim() ?? "",
    vipAddress: lb.vip_address,
    vipSubnetName: reads.vipSubnetName?.trim() || lb.vip_subnet_id?.trim() || "",
    vipNetworkId: lb.vip_network_id?.trim() ?? "",
    vipNetworkName: reads.vipNetworkName?.trim() || lb.vip_network_id?.trim() || "",
    vipPortId: lb.vip_port_id?.trim() ?? "",
    vipPortName: resolveVipPortName(lb.vip_port_id, reads.ports),
    vipSgIds: lb.vip_sg_ids ?? [],
    floatingIp: reads.floatingIp?.floating_ip_address ?? null,
    subnetIdsByAddress: indexPortSubnetsByAddress(reads.ports),
    subnetOptions: subnetOptionsOf(reads.subnets),
    tags: lb.tags ?? [],
    // Raw ISO — `ValueCell type="datetime"` owns the one timestamp format and
    // the MissDash empty state.
    createdAt: lb.created_at ?? "",
    updatedAt: lb.updated_at ?? "",
    operatingStatus: tree.operating_status,
    provisioningStatus: tree.provisioning_status,
    listeners: (tree.listeners ?? []).map((l) =>
      assembleListener(
        l,
        listenersFullById[l.id],
        poolsFullById,
        reads.membersByPool,
        hmByFullId,
        reads.l7PoliciesByListener[l.id] ?? [],
        reads.l7RulesByPolicy,
        lb.vip_subnet_id ?? null,
        reads.ports,
        reads.allFloatingIps,
      ),
    ),
    // Flat, from the load balancer's own pool read — not gathered off the
    // listeners, so a pool attached to no listener is still here. The status
    // tree only reaches pools through listeners, so a detached pool would
    // otherwise vanish from the screen entirely.
    pools: allPools,
    unattachedPools: allPools.filter((p) => !attachedPoolIds.has(p.id)),
    ownerProjectId: lb.project_id,
    stats: reads.stats
      ? {
          bytesIn: reads.stats.bytes_in,
          bytesOut: reads.stats.bytes_out,
          activeConnections: reads.stats.active_connections,
          totalConnections: reads.stats.total_connections,
          requestErrors: reads.stats.request_errors,
        }
      : null,
  };
}

export function emptyLoadBalancerDetailView(id: string): LoadBalancerDetailView {
  return {
    id,
    name: "",
    description: "",
    adminStateUp: true,
    provider: "",
    az: "",
    vipAddress: "",
    vipSubnetName: "",
    vipNetworkId: "",
    vipNetworkName: "",
    vipPortId: "",
    vipPortName: "",
    vipSgIds: [],
    floatingIp: null,
    subnetIdsByAddress: {},
    subnetOptions: [],
    tags: [],
    createdAt: "",
    updatedAt: "",
    operatingStatus: "ONLINE",
    provisioningStatus: "ACTIVE",
    listeners: [],
    pools: [],
    unattachedPools: [],
    stats: null,
  };
}
