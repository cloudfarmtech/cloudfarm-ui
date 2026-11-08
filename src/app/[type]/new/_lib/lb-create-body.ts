/**
 * lb-create-body.ts — the nested-graph POST body assembler for Load Balancer
 * create. PURE. Octavia accepts the whole tree in one call:
 *   loadbalancer → listeners[] → default_pool → { members[], healthmonitor }.
 *
 * The assembler is API-HONEST OPTIONAL: it OMITS any node the user didn't fill
 * (LB-only, +listener, +pool, +members, +HM are all valid partial trees) and
 * OMITS provider-invalid fields (the provider is the master switch — OVN strips
 * connection_limit / session_persistence / weight / backup / monitor_*). It does
 * NOT enforce requiredness — that is lb-create-validate.ts's job. The single
 * hard floor (one VIP source) is a validator concern, not baked in here.
 */

import type {
  LbProvider,
  CreateListenerProtocol,
  CreatePoolProtocol,
  LbAlgorithm,
  CreateHealthMonitorType,
  CreateLoadBalancerPayload,
  CreateLbListenerNode,
  CreateLbPoolNode,
  CreateLbMemberNode,
  CreateLbHealthMonitorNode,
  ClientAuthentication,
  TlsVersion,
} from "@/lib/openstack/octavia";
import { derivePoolProtocol, isHttpFamilyMonitor } from "./lb-create-options";

/* --------------------------------- inputs --------------------------------- */

export interface LbCreateMemberInput {
  address: string;
  protocolPort: number;
  name?: string;
  weight?: number | null;
  subnetId?: string;
  backup?: boolean;
  monitorAddress?: string;
  monitorPort?: number | null;
}

export interface LbCreateHealthMonitorInput {
  type: CreateHealthMonitorType;
  delay: number;
  timeout: number;
  maxRetries: number;
  maxRetriesDown?: number | null;
  httpMethod?: string;
  urlPath?: string;
  expectedCodes?: string;
  httpVersion?: number | null;
  domainName?: string;
}

export interface LbCreatePoolInput {
  /** User-supplied pool name; falls back to a derived name when blank. */
  name?: string;
  /** User-chosen pool protocol; falls back to identity-derived from the listener. */
  protocol?: CreatePoolProtocol;
  algorithm: LbAlgorithm;
  sessionPersistence?: string | null;
  cookieName?: string;
  members?: LbCreateMemberInput[];
  healthMonitor?: LbCreateHealthMonitorInput | null;
  tls?: LbCreatePoolTlsInput | null;
}

/** Listener TLS, all optional — the assembler stays API-honest-optional and
 *  omits anything blank. Requiredness lives in lb-tls-rules.ts. */
export interface LbCreateListenerTlsInput {
  defaultCertificateRef?: string;
  sniCertificateRefs?: string[];
  clientAuthentication?: ClientAuthentication;
  clientCaRef?: string;
  crlRef?: string;
  tlsCiphers?: string;
  tlsVersions?: TlsVersion[];
  alpnProtocols?: string[];
}

/** Pool re-encryption. `enabled` is the master switch: false omits the group. */
export interface LbCreatePoolTlsInput {
  enabled: boolean;
  certificateRef?: string;
  caRef?: string;
  crlRef?: string;
  tlsCiphers?: string;
  tlsVersions?: TlsVersion[];
  alpnProtocols?: string[];
}

export interface LbCreateListenerInput {
  /** User-supplied listener name; falls back to a derived name when blank. */
  name?: string;
  protocol: CreateListenerProtocol;
  protocolPort: number;
  connectionLimit?: number | null;
  timeoutClientData?: number | null;
  timeoutMemberConnect?: number | null;
  timeoutMemberData?: number | null;
  timeoutTcpInspect?: number | null;
  allowedCidrs?: string[];
  insertHeaders?: Record<string, string>;
  pool?: LbCreatePoolInput | null;
  tls?: LbCreateListenerTlsInput | null;
}

export interface LbCreateInput {
  provider: LbProvider;
  name?: string;
  description?: string;
  vipSubnetId?: string;
  vipNetworkId?: string;
  vipPortId?: string;
  vipAddress?: string;
  flavorId?: string;
  availabilityZone?: string;
  tags?: string[];
  /** Neutron/Octavia default is up (true) — emitted only when the user turns it OFF. */
  adminStateUp?: boolean;
  listener?: LbCreateListenerInput | null;
}

/* ------------------------------- assembler -------------------------------- */

const trimmed = (s?: string): string | undefined => {
  const t = s?.trim();
  return t ? t : undefined;
};

function buildMember(m: LbCreateMemberInput, amphora: boolean): CreateLbMemberNode {
  const node: CreateLbMemberNode = {
    address: m.address.trim(),
    protocol_port: m.protocolPort,
  };
  const name = trimmed(m.name);
  if (name) node.name = name;
  // subnet_id is valid on BOTH providers (member off the VIP subnet).
  if (m.subnetId) node.subnet_id = m.subnetId;
  if (amphora) {
    if (m.weight != null) node.weight = m.weight;
    if (m.backup) node.backup = true;
    const monAddr = trimmed(m.monitorAddress);
    if (monAddr) node.monitor_address = monAddr;
    if (m.monitorPort != null) node.monitor_port = m.monitorPort;
  }
  return node;
}

function buildHealthMonitor(
  hm: LbCreateHealthMonitorInput,
  amphora: boolean,
): CreateLbHealthMonitorNode {
  const node: CreateLbHealthMonitorNode = {
    type: hm.type,
    delay: hm.delay,
    timeout: hm.timeout,
    max_retries: hm.maxRetries,
  };
  if (hm.maxRetriesDown != null) node.max_retries_down = hm.maxRetriesDown;
  // HTTP probe fields only on amphora HTTP-family monitors.
  if (amphora && isHttpFamilyMonitor(hm.type)) {
    const method = trimmed(hm.httpMethod);
    const path = trimmed(hm.urlPath);
    const codes = trimmed(hm.expectedCodes);
    const domain = trimmed(hm.domainName);
    if (method) node.http_method = method;
    if (path) node.url_path = path;
    if (codes) node.expected_codes = codes;
    if (hm.httpVersion != null) node.http_version = hm.httpVersion;
    if (domain) node.domain_name = domain;
  }
  return node;
}

/**
 * TLS rides the same amphora-only gate as the rest of the listener's tuning:
 * OVN cannot terminate TLS at all, so a stale ref left behind by a provider
 * switch must never reach the API.
 */
function applyListenerTls(node: CreateLbListenerNode, tls: LbCreateListenerTlsInput): void {
  const ref = trimmed(tls.defaultCertificateRef);
  if (ref) node.default_tls_container_ref = ref;

  const sni = (tls.sniCertificateRefs ?? []).map((r) => r.trim()).filter(Boolean);
  if (sni.length > 0) node.sni_container_refs = sni;

  const ca = trimmed(tls.clientCaRef);
  if (ca) node.client_ca_tls_container_ref = ca;
  const crl = trimmed(tls.crlRef);
  if (crl) node.client_crl_container_ref = crl;
  // NONE is Octavia's default; emitting it would be noise.
  if (tls.clientAuthentication && tls.clientAuthentication !== "NONE") {
    node.client_authentication = tls.clientAuthentication;
  }

  const ciphers = trimmed(tls.tlsCiphers);
  if (ciphers) node.tls_ciphers = ciphers;
  if (tls.tlsVersions && tls.tlsVersions.length > 0) node.tls_versions = tls.tlsVersions;
  if (tls.alpnProtocols && tls.alpnProtocols.length > 0) node.alpn_protocols = tls.alpnProtocols;
}

function applyPoolTls(node: CreateLbPoolNode, tls: LbCreatePoolTlsInput): void {
  if (!tls.enabled) return;
  node.tls_enabled = true;
  const cert = trimmed(tls.certificateRef);
  if (cert) node.tls_container_ref = cert;
  const ca = trimmed(tls.caRef);
  if (ca) node.ca_tls_container_ref = ca;
  const crl = trimmed(tls.crlRef);
  if (crl) node.crl_container_ref = crl;
  const ciphers = trimmed(tls.tlsCiphers);
  if (ciphers) node.tls_ciphers = ciphers;
  if (tls.tlsVersions && tls.tlsVersions.length > 0) node.tls_versions = tls.tlsVersions;
  if (tls.alpnProtocols && tls.alpnProtocols.length > 0) node.alpn_protocols = tls.alpnProtocols;
}

function buildPool(
  pool: LbCreatePoolInput,
  listenerProtocol: CreateListenerProtocol,
  amphora: boolean,
  poolName: string,
): CreateLbPoolNode {
  const node: CreateLbPoolNode = {
    // Octavia REQUIRES the pool to be named in a fully-populated nested create
    // (400 "Pools must be named when creating a fully populated loadbalancer").
    name: poolName,
    // User-chosen protocol when valid; identity-derived from the listener otherwise.
    protocol: pool.protocol ?? derivePoolProtocol(listenerProtocol),
    lb_algorithm: pool.algorithm,
  };
  if (amphora && pool.sessionPersistence) {
    node.session_persistence =
      pool.sessionPersistence === "APP_COOKIE" && trimmed(pool.cookieName)
        ? { type: pool.sessionPersistence, cookie_name: pool.cookieName!.trim() }
        : { type: pool.sessionPersistence };
  }
  const members = (pool.members ?? [])
    .filter((m) => m.address.trim().length > 0)
    .map((m) => buildMember(m, amphora));
  if (members.length > 0) node.members = members;
  if (pool.healthMonitor) node.healthmonitor = buildHealthMonitor(pool.healthMonitor, amphora);
  if (amphora && pool.tls) applyPoolTls(node, pool.tls);
  return node;
}

function buildListener(
  listener: LbCreateListenerInput,
  amphora: boolean,
  listenerName: string,
  poolName: string,
): CreateLbListenerNode {
  const node: CreateLbListenerNode = {
    // Auto-derived (not a create-form field) so the detail-page tree renders a
    // legible node name rather than a blank listener.
    name: listenerName,
    protocol: listener.protocol,
    protocol_port: listener.protocolPort,
  };
  if (amphora) {
    if (listener.connectionLimit != null) node.connection_limit = listener.connectionLimit;
    if (listener.timeoutClientData != null) node.timeout_client_data = listener.timeoutClientData;
    if (listener.timeoutMemberConnect != null)
      node.timeout_member_connect = listener.timeoutMemberConnect;
    if (listener.timeoutMemberData != null) node.timeout_member_data = listener.timeoutMemberData;
    if (listener.timeoutTcpInspect != null) node.timeout_tcp_inspect = listener.timeoutTcpInspect;
    if (listener.allowedCidrs && listener.allowedCidrs.length > 0)
      node.allowed_cidrs = listener.allowedCidrs;
    if (listener.insertHeaders && Object.keys(listener.insertHeaders).length > 0)
      node.insert_headers = listener.insertHeaders;
    if (listener.tls) applyListenerTls(node, listener.tls);
  }
  if (listener.pool)
    node.default_pool = buildPool(listener.pool, listener.protocol, amphora, poolName);
  return node;
}

export function buildLoadBalancerCreateBody(input: LbCreateInput): {
  loadbalancer: CreateLoadBalancerPayload;
} {
  const amphora = input.provider !== "ovn";
  const lb: CreateLoadBalancerPayload = { provider: input.provider };

  const name = trimmed(input.name);
  if (name) lb.name = name;

  // VIP source — one-of, subnet preferred, then network, then port.
  if (input.vipSubnetId) lb.vip_subnet_id = input.vipSubnetId;
  else if (input.vipNetworkId) lb.vip_network_id = input.vipNetworkId;
  else if (input.vipPortId) lb.vip_port_id = input.vipPortId;

  const vipAddress = trimmed(input.vipAddress);
  if (vipAddress) lb.vip_address = vipAddress;
  const description = trimmed(input.description);
  if (description) lb.description = description;
  if (input.flavorId) lb.flavor_id = input.flavorId;
  if (input.availabilityZone) lb.availability_zone = input.availabilityZone;

  const tags = (input.tags ?? []).map((t) => t.trim()).filter(Boolean);
  if (tags.length > 0) lb.tags = tags;
  // Octavia defaults admin_state_up to true — emit only when turned OFF
  // (mirrors the port-create convention).
  if (input.adminStateUp === false) lb.admin_state_up = false;

  if (input.listener) {
    // Prefer the user-supplied listener/pool names; fall back to a stable
    // derived name (never empty) so Octavia's "pool must be named in a fully
    // populated create" rule always holds and the detail tree stays legible.
    const listenerName =
      trimmed(input.listener.name) ?? (name ? `${name}-listener` : "listener");
    const poolName =
      trimmed(input.listener.pool?.name) ?? (name ? `${name}-pool` : "default-pool");
    lb.listeners = [buildListener(input.listener, amphora, listenerName, poolName)];
  }

  return { loadbalancer: lb };
}
