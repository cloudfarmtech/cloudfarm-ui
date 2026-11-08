/**
 * lb-create-options.ts — the provider-conditional option model behind the Load
 * Balancer create surface. PURE (no React, no transport): every dependent-option
 * map and visibility rule the form needs, so the client is a thin renderer over
 * these functions and the three hard Octavia cross-node constraints are enforced
 * here (prevented, never discovered at submit).
 *
 * Grounded in `src/lib/openstack/octavia.ts` and Octavia's Amphora-vs-OVN provider
 * feature matrix. See lb-create-body.ts for the assembler that consumes these, and
 * lb-create-validate.ts for the thin requiredness layer.
 */

import type {
  LbProvider,
  CreateListenerProtocol,
  CreatePoolProtocol,
  LbAlgorithm,
  CreateHealthMonitorType,
} from "@/lib/openstack/octavia";

/* -------------------------- listener protocol set ------------------------- */

// TERMINATED_HTTPS is a SELECTABLE create-form option — amphora-only, ordered
// next to HTTPS the way the listener detail dialog orders it. PROMETHEUS stays
// omitted for a different reason: it is a metrics endpoint, not a traffic
// listener. OVN supports only TCP/UDP.
// Amphora leads with the HTTP family (the common create case, default HTTP).
const LISTENER_PROTOCOLS_AMPHORA: CreateListenerProtocol[] = [
  "HTTP",
  "HTTPS",
  "TERMINATED_HTTPS",
  "TCP",
  "UDP",
  "SCTP",
];
const LISTENER_PROTOCOLS_OVN: CreateListenerProtocol[] = ["TCP", "UDP"];

export function listenerProtocolOptions(provider: LbProvider): CreateListenerProtocol[] {
  return provider === "ovn" ? LISTENER_PROTOCOLS_OVN : LISTENER_PROTOCOLS_AMPHORA;
}

/* ------------------ listener → pool protocol (master map) ----------------- */

/** The Octavia VALID_LISTENER_POOL_PROTOCOL_MAP — the hard constraint the form
 *  must encode (an incompatible listener/pool pair is a 400). Pool protocol is
 *  DERIVED, not free-chosen (see derivePoolProtocol). */
export const VALID_LISTENER_POOL_PROTOCOL_MAP: Record<
  CreateListenerProtocol,
  CreatePoolProtocol[]
> = {
  TCP: ["HTTP", "HTTPS", "PROXY", "PROXYV2", "TCP"],
  HTTP: ["HTTP", "PROXY", "PROXYV2"],
  HTTPS: ["HTTPS", "PROXY", "PROXYV2", "TCP"],
  UDP: ["UDP"],
  SCTP: ["SCTP"],
  // TERMINATED_HTTPS decrypts at the balancer, so the pool always sees plain
  // HTTP — Octavia's own VALID_LISTENER_POOL_PROTOCOL_MAP entry. Keeps the map
  // exhaustive over `CreateListenerProtocol`.
  TERMINATED_HTTPS: ["HTTP", "PROXY", "PROXYV2"],
};

/** Pool protocol is derived from the listener. Every listener protocol EXCEPT
 *  `TERMINATED_HTTPS` is a member of its own valid pool set by identity
 *  (verified in the tests), so the identity value is used as the default and
 *  the assembler fallback when the user hasn't picked a pool protocol.
 *  `TERMINATED_HTTPS` decrypts at the balancer, so its own value is never a
 *  legal pool protocol — Octavia's pool always sees plain HTTP behind it. */
export function derivePoolProtocol(listener: CreateListenerProtocol): CreatePoolProtocol {
  if (listener === "TERMINATED_HTTPS") return "HTTP";
  // No cast: once TERMINATED_HTTPS is excluded above, every remaining
  // CreateListenerProtocol member is a genuine CreatePoolProtocol member too
  // (verified in the tests) — the compiler enforces that, so the next
  // protocol added here (PROMETHEUS, for one) fails to compile instead of
  // silently becoming an illegal pool protocol.
  return listener;
}

/** The pool-protocol select options for a given listener protocol + provider.
 *  Amphora offers the full valid set (VALID_LISTENER_POOL_PROTOCOL_MAP); OVN
 *  locks the pool protocol to the listener's (no PROXY/HTTP wrapping). */
export function poolProtocolOptions(
  listener: CreateListenerProtocol,
  provider: LbProvider,
): CreatePoolProtocol[] {
  if (provider === "ovn") return [listener as CreatePoolProtocol];
  return VALID_LISTENER_POOL_PROTOCOL_MAP[listener] ?? ["TCP"];
}

/* ------------------------ lb_algorithm (disjoint) ------------------------- */

const ALGORITHMS_AMPHORA: LbAlgorithm[] = ["ROUND_ROBIN", "LEAST_CONNECTIONS", "SOURCE_IP"];
const ALGORITHMS_OVN: LbAlgorithm[] = ["SOURCE_IP_PORT"];

/** Provider-disjoint algorithm sets: amphora = the three, OVN = SOURCE_IP_PORT
 *  only. A fixed default breaks one provider, so both list and default flip. */
export function algorithmOptions(provider: LbProvider): LbAlgorithm[] {
  return provider === "ovn" ? ALGORITHMS_OVN : ALGORITHMS_AMPHORA;
}

export function defaultAlgorithm(provider: LbProvider): LbAlgorithm {
  return provider === "ovn" ? "SOURCE_IP_PORT" : "ROUND_ROBIN";
}

/* ------------------------ HTTP-family classification ---------------------- */

const HTTP_FAMILY_POOL_PROTOCOLS: CreatePoolProtocol[] = ["HTTP", "HTTPS", "PROXY", "PROXYV2"];

export function isHttpFamilyPool(protocol: CreatePoolProtocol): boolean {
  return HTTP_FAMILY_POOL_PROTOCOLS.includes(protocol);
}

/* -------------------- health-monitor type ← pool protocol ----------------- */

/** Monitor type derives from the pool protocol (+ provider). UDP-CONNECT⇔UDP,
 *  SCTP⇔SCTP are transport-locked. OVN keeps only the transport-layer probe
 *  (TCP or UDP-CONNECT). On amphora, both HTTP-family AND TCP pools can be
 *  probed at any layer (an HTTP monitor against a TCP pool is legal Octavia),
 *  so the full amphora set is offered — ordered so the pool's "natural" probe
 *  leads (HTTP-family → HTTP first; TCP → TCP first). */
export function monitorTypeOptions(
  poolProtocol: CreatePoolProtocol,
  provider: LbProvider,
): CreateHealthMonitorType[] {
  if (provider === "ovn") return poolProtocol === "UDP" ? ["UDP-CONNECT"] : ["TCP"];
  if (poolProtocol === "UDP") return ["UDP-CONNECT"];
  if (poolProtocol === "SCTP") return ["SCTP"];
  return isHttpFamilyPool(poolProtocol)
    ? ["HTTP", "HTTPS", "TCP", "PING", "TLS-HELLO"]
    : ["TCP", "PING", "HTTP", "HTTPS", "TLS-HELLO"];
}

export function defaultMonitorType(
  poolProtocol: CreatePoolProtocol,
  provider: LbProvider,
): CreateHealthMonitorType {
  return monitorTypeOptions(poolProtocol, provider)[0];
}

/** Only HTTP/HTTPS monitors unlock the HTTP probe fields (method/path/codes/…). */
export function isHttpFamilyMonitor(type: CreateHealthMonitorType): boolean {
  return type === "HTTP" || type === "HTTPS";
}

/* -------------------------- session persistence --------------------------- */

/** Amphora only; cookie types are HTTP-family pools only. OVN supports none. */
export function sessionPersistenceOptions(
  provider: LbProvider,
  poolProtocol: CreatePoolProtocol,
): string[] {
  if (provider === "ovn") return [];
  return isHttpFamilyPool(poolProtocol)
    ? ["SOURCE_IP", "HTTP_COOKIE", "APP_COOKIE"]
    : ["SOURCE_IP"];
}

/* ----------------------------- humanized copy ----------------------------- */

// Human labels for the two enums the detail page also humanizes
// (LoadBalancersDetailClient.tsx). Create MUST match detail verbatim, so these
// strings are mirrored exactly — value stays the raw enum (what the POST body
// needs), label is what the user sees. Protocol names (TCP/HTTP/HTTPS/…) render
// raw on BOTH screens and are intentionally NOT humanized here.

const ALGORITHM_LABELS: Record<LbAlgorithm, string> = {
  ROUND_ROBIN: "Round robin",
  LEAST_CONNECTIONS: "Least connections",
  SOURCE_IP: "Source IP",
  SOURCE_IP_PORT: "Source IP + port",
};

/** Accepts a raw string because the DETAIL tree renders `LbPool.algorithm`,
 *  which is typed `string` (whatever Octavia returned). An unrecognised
 *  algorithm falls back to its raw token rather than rendering blank —
 *  the same honesty rule `providerLabel` follows. */
export function humanizeAlgorithm(algorithm: string): string {
  return ALGORITHM_LABELS[algorithm as LbAlgorithm] ?? algorithm;
}

const PERSISTENCE_LABELS: Record<string, string> = {
  SOURCE_IP: "Source IP",
  HTTP_COOKIE: "HTTP cookie",
  APP_COOKIE: "App cookie",
};

export function humanizePersistence(persistence: string): string {
  return PERSISTENCE_LABELS[persistence] ?? persistence;
}

/* ------------------------- listener protocol label ------------------------ */

/** `TERMINATED_HTTPS` is Octavia's own token and the only listener protocol
 *  whose name does not say what it does — an operator reading a list of
 *  HTTP / HTTPS / TCP / UDP cannot tell that this one is the one that decrypts.
 *  Every other protocol is already the word people use for it, so this map has
 *  exactly one entry and the fallback returns the token unchanged (same
 *  honesty rule `humanizeAlgorithm` follows).
 *
 *  THE VALUE IS UNTOUCHED. Only the label changes: `TERMINATED_HTTPS` is what
 *  travels to Octavia, what `poolProtocolOptions` keys off, and what the
 *  create model reads. */
const LISTENER_PROTOCOL_LABELS: Record<string, string> = {
  TERMINATED_HTTPS: "HTTPS (with TLS termination)",
};

export function humanizeListenerProtocol(protocol: string): string {
  return LISTENER_PROTOCOL_LABELS[protocol] ?? protocol;
}

/* -------------------------- default listener port ------------------------- */

/** The port an operator would otherwise type themselves. Both protocols that
 *  carry TLS on the listener — `HTTPS` (passthrough) and `TERMINATED_HTTPS`
 *  (decrypts here) — default to 443; everything else keeps 80, which is the
 *  value the create form opens on.
 *
 *  A STRING because the form's port field is a text-valued `<input>`; making
 *  this a number would only move the conversion to every call site. */
export function defaultListenerPort(protocol: string): string {
  return protocol === "HTTPS" || protocol === "TERMINATED_HTTPS" ? "443" : "80";
}

/* ----------------------- provider field visibility ------------------------ */

export interface LbFieldVisibility {
  /** Listener tuning (connection_limit, timeouts, allowed_cidrs, insert_headers). */
  listenerAdvanced: boolean;
  /** Pool session_persistence sub-form. */
  sessionPersistence: boolean;
  /** Per-member weight. */
  memberWeight: boolean;
  /** Per-member backup flag. */
  memberBackup: boolean;
  /** Per-member alternate monitor address/port. */
  memberMonitor: boolean;
}

/** Provider is the master switch: OVN inertly ignores or 400s
 *  ~all advanced fields, so the form hides them; amphora unlocks the full set.
 *  (member subnet_id is valid on BOTH and is intentionally not gated here.) */
export function fieldVisibility(provider: LbProvider): LbFieldVisibility {
  const amphora = provider !== "ovn";
  return {
    listenerAdvanced: amphora,
    sessionPersistence: amphora,
    memberWeight: amphora,
    memberBackup: amphora,
    memberMonitor: amphora,
  };
}
