/**
 * View-model for the Floating IP (Neutron) detail screen (`/floating-ips/[id]`).
 *
 * The client renders purely from this shape. Every transform here is pure and
 * unit-tested — the raw Neutron object never reaches a render site, and no slot
 * is allowed to fabricate a value the API did not return (an unresolved name
 * falls back to its id; an absent value stays empty and the ValueCell family
 * draws the dash).
 *
 * The one fact this file exists to keep straight: a floating IP is IN USE when
 * it is bound to a port OR when it forwards ports. Neutron reports those two
 * independently — a FIP with only port forwardings comes back `port_id: null`,
 * `status: ACTIVE` — so anything keyed on `port_id` alone calls an address in
 * active service "free", and then offers actions Neutron answers with a 409.
 */

import type * as neutron from "@/lib/openstack/neutron";
import { isComputeOwner } from "@/app/[type]/_components/_lib/fip-logic";

export type { PageState } from "@/lib/async-state";

/* ---------------------------------- shape --------------------------------- */

/** A named, optionally routable relation (external network, router, QoS policy). */
export interface FipRelation {
  /** Display name — falls back to the id when the name read missed. */
  name: string;
  /** Raw id; drives the cross-link and stays the honest fallback text. */
  id: string;
}

/** What the floating IP is attached to, resolved from its bound port. */
export interface FipAttachment {
  /** Instance / port display name. */
  name: string;
  /** Instance id for the `/servers/{id}` cross-link; null → named, not routable. */
  instanceId: string | null;
}

/**
 * One port forwarding: the table's two rendered sides, plus the raw sides the
 * Edit dialog pre-fills from. Both come off the same object so the screen never
 * holds two shapes for one forwarding, and so the single-vs-range decision is
 * made ONCE, here, from the attributes Neutron sent rather than from a string
 * that has already been rendered for display.
 */
export interface FipPortForwardingRow {
  id: string;
  /** Upper-cased protocol ("TCP", "UDP") — the table cell. */
  protocol: string;
  /** The floating (external) side: a port, or a `from-to` range. */
  external: string;
  /** The internal side: `address:port`, or `address:from-to` for a range. */
  internal: string;
  description: string;
  /** Lower-cased protocol — the Edit form's Select value. */
  protocolValue: string;
  /** `internal_port_id` — the Edit dialog's interface picker value. "" when the
   *  cloud's release does not carry it (the inlined array's old subset). */
  internalPortId: string;
  /** `internal_ip_address` alone, unjoined — the Edit dialog's address field. */
  internalAddress: string;
  /** The internal side's port or `from-to` range, without the address. */
  internalPorts: string;
  /**
   * Which shape this forwarding was created in, decided by whether Neutron sent
   * the SINGULAR external port — never by looking for a dash in `external`. A
   * degenerate single-port rule comes back carrying both forms on a cloud with
   * `floating-ip-port-forwarding-port-ranges`, so the presence of the range pair
   * proves nothing; the singular's presence proves single.
   */
  shape: "single" | "range";
}

export interface FloatingIpDetailView {
  id: string;
  /** `floating_ip_address` — the screen's identity, and its header title. */
  ip: string;
  status: string;
  /** `port_id` — null when nothing is bound. NOT on its own a "free" test. */
  portId: string | null;
  /** `fixed_ip_address` — the private address this FIP maps to; "" when unbound. */
  fixedIp: string;
  attachment: FipAttachment | null;
  extNet: FipRelation;
  router: FipRelation | null;
  qos: FipRelation | null;
  description: string;
  /** RAW ISO timestamps ("" when absent) — `ValueDateTime` owns the format. */
  createdAt: string;
  updatedAt: string;
  /** Owning project id (admin-only slot). Neutron carries no project NAME. */
  projectId: string;
  /** `dns-integration`, set at allocation and immutable — read-only slots. */
  dnsName: string;
  dnsDomain: string;
  /** `standard-attr-tag`. Edited through its own sub-resource, not the PUT. */
  tags: string[];
  /**
   * Whether this floating IP forwards ports.
   *
   * Seeded from Neutron's inlined `port_forwardings` array — existence only,
   * because the inlined copy is filtered to a subset that differs by release —
   * and then CORRECTED by `withPortForwardingEvidence` once the authoritative
   * sub-collection answers. The correction is not an optimisation: the inlined
   * array is gated on `expose-port-forwarding-in-fip`, a DIFFERENT extension
   * from the `floating-ip-port-forwarding` that provides the forwardings
   * themselves, and the dependency runs one way only. A cloud can serve
   * forwardings without inlining them, and on that cloud the seed alone reads
   * `false` for an address Neutron will refuse to associate or release.
   */
  hasPortForwardings: boolean;
}

/* --------------------------------- mapping -------------------------------- */

/** The name joins the detail read resolves, each best-effort. */
export interface FipDetailReads {
  fip: neutron.FloatingIp;
  /**
   * The bound port's device, resolved by the hook from whichever source the
   * cloud offers: the inlined `port_details` where `fip-port-details` is
   * enabled, else a single `GET /ports/{id}`. Carried here rather than re-read
   * off `port_details` so BOTH paths reach the same attachment — reading only
   * the inlined copy would reduce every cloud without that extension to
   * the port's name.
   */
  deviceId?: string;
  deviceOwner?: string | null;
  /** `floating_network_id` → external-network name. */
  extNetName?: string;
  /** `router_id` → router name. */
  routerName?: string;
  /** `qos_policy_id` → policy name. */
  qosName?: string;
  /** The attached port's instance name, when the port belongs to an instance. */
  instanceName?: string;
  /** The attached port's own name — the fallback for a non-instance port. */
  portName?: string;
}

/** `{ name, id }` with the id as the honest fallback when no name resolved. */
function relation(id: string, name?: string): FipRelation {
  return { name: name?.trim() || id, id };
}

/**
 * Resolve what the floating IP is attached to. An instance-owned port names the
 * instance and links to it; anything else (a router interface, a load-balancer
 * VIP) is named without a link, because those ports have no detail route here.
 * An unbound floating IP resolves to null. Pure.
 */
export function attachmentOfFip(reads: FipDetailReads): FipAttachment | null {
  const { fip } = reads;
  if (!fip.port_id) return null;
  const details = fip.port_details ?? undefined;
  const deviceId = (reads.deviceId ?? details?.device_id)?.trim() || "";
  const deviceOwner = reads.deviceOwner ?? details?.device_owner;
  if (deviceId && isComputeOwner(deviceOwner) && reads.instanceName?.trim()) {
    return { name: reads.instanceName.trim(), instanceId: deviceId };
  }
  // No instance to name: the port's own name, then the port id. Never the raw
  // `device_owner` token — that is a Neutron internal (docs/UI-CONVENTIONS.md,
  // "Copy, casing and terminology").
  const name =
    reads.portName?.trim() || details?.name?.trim() || fip.port_id;
  return { name, instanceId: null };
}

/** Map the raw floating IP + its name joins onto the view. Pure. */
export function assembleFloatingIpView(reads: FipDetailReads): FloatingIpDetailView {
  const f = reads.fip;
  return {
    id: f.id,
    ip: f.floating_ip_address,
    status: f.status,
    portId: f.port_id,
    fixedIp: f.fixed_ip_address?.trim() || "",
    attachment: attachmentOfFip(reads),
    extNet: relation(f.floating_network_id, reads.extNetName),
    router: f.router_id ? relation(f.router_id, reads.routerName) : null,
    qos: f.qos_policy_id ? relation(f.qos_policy_id, reads.qosName) : null,
    description: f.description?.trim() || "",
    createdAt: f.created_at ?? "",
    updatedAt: f.updated_at ?? "",
    projectId: f.project_id ?? "",
    dnsName: f.dns_name?.trim() || "",
    dnsDomain: f.dns_domain?.trim() || "",
    tags: f.tags ?? [],
    hasPortForwardings: (f.port_forwardings ?? []).length > 0,
  };
}

/**
 * Fold the authoritative port-forwardings read back into the view.
 *
 * `ready` is the only state that carries knowledge: a count, zero included,
 * replaces whatever the inlined array implied. While the sub-collection is
 * loading or has failed, the seed stands — it is the best evidence available,
 * and a transient read failure must not start blocking actions that are fine.
 * A cloud without the extension never issues the read at all, and there can be
 * no forwardings to miss. Pure.
 */
export function withPortForwardingEvidence(
  view: FloatingIpDetailView,
  sub: { state: "loading" | "error" | "ready"; count: number },
): FloatingIpDetailView {
  if (sub.state !== "ready") return view;
  return { ...view, hasPortForwardings: sub.count > 0 };
}

/** Render one port forwarding as its two sides. Pure. */
export function toPortForwardingRow(
  pf: neutron.FloatingIpPortForwarding,
): FipPortForwardingRow {
  // The singular attribute wins, the range is the fallback. On a cloud with
  // `floating-ip-port-forwarding-port-ranges`, a single-port forwarding comes
  // back carrying BOTH forms — Neutron's `modify_fields_from_db` always emits
  // the range pair when the DB row has a start/end, and additionally emits
  // the singular pair when start == end (upstream source; not observed).
  // Exclusivity is a rule about the REQUEST body only; the response is not
  // exclusive. This order is correct under both response shapes: a cloud that
  // sends only the range still falls back to it correctly, and a degenerate
  // range ("65000:65000") never wins over the singular (65000) that describes
  // the same forwarding.
  const external = numeric(pf.external_port) || range(pf.external_port_range);
  const internalPorts = numeric(pf.internal_port) || range(pf.internal_port_range);
  const address = pf.internal_ip_address?.trim() || "";
  const protocol = (pf.protocol ?? "").trim();
  return {
    id: pf.id,
    protocol: protocol.toUpperCase(),
    external,
    // Both sides stay empty rather than rendering a stray colon — the table's
    // own dash then marks the gap honestly.
    internal: address && internalPorts ? `${address}:${internalPorts}` : address,
    description: pf.description?.trim() || "",
    protocolValue: protocol.toLowerCase(),
    internalPortId: pf.internal_port_id?.trim() || "",
    internalAddress: address,
    internalPorts,
    // The SINGULAR external port is the only honest evidence of a single-port
    // rule, for the same reason it is read first above: a degenerate range
    // answers with both forms, so "the range pair is present" proves nothing.
    shape: numeric(pf.external_port) ? "single" : "range",
  };
}

function numeric(value: number | null | undefined): string {
  return typeof value === "number" ? String(value) : "";
}

/**
 * Neutron writes a port range colon-separated ("9000:9010"). The internal side
 * already joins its address with a colon, so passing that through verbatim
 * would give "10.0.0.11:9000:9010" — three colons, and no way to see where the
 * address ends. The numbers are Neutron's own; only the separator is ours.
 */
function range(value: string | null | undefined): string {
  return value?.trim().replace(":", "-") ?? "";
}

/* -------------------------------- gating ---------------------------------- */

/** An action's availability plus, when blocked, the one sentence that says why. */
export interface FipActionGate {
  enabled: boolean;
  reason?: string;
}

/**
 * A floating IP that forwards ports is in active service. Neutron refuses BOTH
 * a port association and a release with `FipInUseByPortForwarding` (409) while
 * any forwarding exists — the release half is the one usually missed.
 */
const PORT_FORWARDING_REASON =
  "This floating IP forwards ports. Remove its port forwardings first.";

/** True when the address is carrying traffic — bound to a port, forwarding
 *  ports, or both. The ONLY "is it in use" test on this surface. */
export function isFloatingIpInUse(
  view: Pick<FloatingIpDetailView, "portId" | "hasPortForwardings">,
): boolean {
  return Boolean(view.portId) || view.hasPortForwardings;
}

/**
 * Associate. Blocked while the address already holds a port (Disassociate is
 * the action then) and while it forwards ports. `status: ERROR` blocks nothing
 * — Neutron accepts the PUT in any status, so a gate here would invent a rule.
 */
export function fipAssociateGate(
  view: Pick<FloatingIpDetailView, "portId" | "hasPortForwardings">,
  edit: FipActionGate,
): FipActionGate {
  if (!edit.enabled) return edit;
  if (view.portId) {
    return {
      enabled: false,
      reason: "This floating IP is already attached. Detach it first.",
    };
  }
  if (view.hasPortForwardings) {
    return { enabled: false, reason: PORT_FORWARDING_REASON };
  }
  return { enabled: true };
}

/** Disassociate. Meaningful only while a port is bound; nothing else blocks it. */
export function fipDisassociateGate(
  view: Pick<FloatingIpDetailView, "portId">,
  edit: FipActionGate,
): FipActionGate {
  if (!edit.enabled) return edit;
  if (!view.portId) {
    return { enabled: false, reason: "This floating IP isn’t attached to anything." };
  }
  return { enabled: true };
}

/**
 * Release. A bound floating IP may be released — Neutron disassociates and
 * frees it in one step — so attachment is a CONSEQUENCE to warn about, never a
 * block. Port forwardings are the one real block (409).
 */
export function fipReleaseGate(
  view: Pick<FloatingIpDetailView, "hasPortForwardings">,
  edit: FipActionGate,
): FipActionGate {
  if (!edit.enabled) return edit;
  if (view.hasPortForwardings) {
    return { enabled: false, reason: PORT_FORWARDING_REASON };
  }
  return { enabled: true };
}

/**
 * What releasing this address costs, in the confirm dialog's own voice. Never
 * says the instance or its port is deleted — Neutron removes the floating IP
 * and its own NAT port, and nothing else.
 */
export function releaseConsequence(
  view: Pick<FloatingIpDetailView, "portId" | "ip">,
  attachmentName?: string,
): string {
  const free = `Releasing returns ${view.ip} to the public pool, and you can’t get this exact address back. This action cannot be undone.`;
  if (!view.portId) return free;
  const target = attachmentName?.trim() || "The attached resource";
  // Neutron detaches and frees in one step. It removes the floating IP and its
  // own NAT port — never the instance's port, and never the instance.
  return `${target} loses this public address and stops being reachable from outside. Releasing detaches and frees it in one step, and you can’t get this exact address back. This action cannot be undone.`;
}
