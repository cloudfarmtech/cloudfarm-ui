/**
 * The Forward-port / Edit-port-forwarding form's pure logic: which instance
 * interface an operator may pick, whether the two port sides are well formed,
 * and the Neutron request body the dialog submits.
 *
 * Every rule here is one Neutron enforces — the picker never invents a block the
 * API does not have, and never softens one it does. The four eligibility rules
 * are `pf_plugin.py`'s own, in the order it checks them, so the reason the
 * option carries is the fault the submit would have returned:
 *
 *   1. no IPv4 on the port        400 "must allocate an IPv4 address at least"
 *   2. the port already has a FIP 409 `PortHasBindingFloatingIP` (keyed on the
 *                                 PORT, so one bound address closes the whole
 *                                 interface, not just that fixed IP)
 *   3. no router joins the port   400 "External network E is not reachable from
 *      to the external network        subnet S"
 *   4. this address is already    400 "The Floating IP F had been set on router
 *      pinned to another router       R, the internal Neutron port P can not
 *                                     reach it" — the FIRST forwarding sets the
 *                                     address's `router_id`, every later one is
 *                                     pinned to it, and deleting the last one
 *                                     unpins it again.
 *
 * Rule 3 is approximated at NETWORK level, because Neutron resolves the router
 * per SUBNET. The approximation can only be too generous — a multi-subnet port
 * may pass here and be refused on submit, where the fault names the subnet — and
 * that is the safe direction for a picker: it never hides a candidate that would
 * have worked.
 */

import type * as neutron from "@/lib/openstack/neutron";
import type { PortForwardingWrite } from "@/lib/openstack/neutron";
import { isInstanceOwner, isRouterInterfaceOwner } from "@/app/[type]/_components/_lib/port-model";

/* --------------------------------- shapes --------------------------------- */

/** Which port form the operator is filling in. Not offered, and never `range`,
 *  without `floating-ip-port-forwarding-port-ranges`. */
export type PfShape = "single" | "range";

/**
 * One pickable instance interface — a Neutron port owned by an instance, joined
 * to the facts the four rules need. Assembled by the hook from five collection
 * reads; this module only judges it.
 */
export interface PfCandidate {
  /** The port id — the picker's value, and `internal_port_id` on the wire. */
  portId: string;
  /** Owning instance's name, falling back to its id. */
  instanceName: string;
  /** The port's network name, falling back to its id. */
  networkName: string;
  /** Every IPv4 address on the port, in Neutron's order. */
  ipv4: string[];
  /** The router that reaches this port's network; null when none does. */
  routerId: string | null;
  routerName: string | null;
  /** Whether that router's external gateway is THIS address's external network. */
  reachesExternalNet: boolean;
  /** The floating IP already bound to this port, if any — rule 2's fault text. */
  boundFloatingIp: string | null;
  /**
   * This is the port the forwarding being edited ALREADY targets. Such a target
   * is not re-judged: Neutron accepted it when the rule was created, and the
   * facts that would close it here may simply be ones this picker cannot see
   * (a forwarding may point at a port that is not an instance interface at all).
   */
  isCurrentTarget?: boolean;
}

/** The address-level facts the rules are judged against. */
export interface PfEligibilityContext {
  /** The floating IP's own external network name — rules 3 and 4's copy. */
  externalNetworkName: string;
  /**
   * The router every existing forwarding on this address goes through, or null
   * when it has none yet. Taken from the floating IP's `router_id`, which
   * Neutron sets on the first forwarding and clears with the last.
   */
  pinnedRouterId: string | null;
  pinnedRouterName: string | null;
}

/** The form's live values. Each shape keeps its OWN pair, so switching the
 *  Mapping control back and forth never discards what was typed. */
export interface PfFormValues {
  portId: string;
  /** The chosen internal address — always one of the port's own IPv4 entries. */
  address: string;
  protocol: string;
  shape: PfShape;
  singleExternal: string;
  singleInternal: string;
  rangeExternal: string;
  rangeInternal: string;
  description: string;
}

export const PF_BLANK_VALUES: PfFormValues = {
  portId: "",
  address: "",
  protocol: "tcp",
  shape: "single",
  singleExternal: "",
  singleInternal: "",
  rangeExternal: "",
  rangeInternal: "",
  description: "",
};

/**
 * The protocols offered. Neutron validates six (`dccp`, `icmp`, `icmp6`, `sctp`,
 * `tcp`, `udp`), but only these two survive both L3 drivers: the OVN path looks
 * the protocol up in a two-entry map with a bare subscript and answers 500 for
 * the other four, and an iptables `--dport` has no meaning for `icmp` at all.
 */
export const PF_PROTOCOLS = [
  { label: "TCP", value: "tcp" },
  { label: "UDP", value: "udp" },
] as const;

/* ------------------------------- assembling ------------------------------- */

/** The five collection reads the picker is built from, plus this address's own
 *  external network — everything `buildPfCandidates` needs and nothing more. */
export interface PfCandidateSources {
  ports: neutron.Port[];
  servers: Array<{ id: string; name?: string }>;
  routers: Array<{ id: string; name?: string; external_gateway_info: neutron.ExternalGatewayInfo | null }>;
  networks: Array<{ id: string; name?: string }>;
  floatingIps: Array<{ port_id?: string | null; floating_ip_address: string }>;
  /** `floating_network_id` of the address being forwarded — rule 3's target. */
  externalNetworkId: string;
}

function isIpv4(address: string): boolean {
  return address.includes(".") && !address.includes(":");
}

function nameById(items: Array<{ id: string; name?: string | null }>): Record<string, string> {
  const map: Record<string, string> = {};
  for (const item of items) map[item.id] = item.name?.trim() || item.id;
  return map;
}

/**
 * Project the reads into the picker's candidates: every instance-owned port in
 * the project, joined to its instance, its network, the router that reaches it
 * and any floating IP already bound to it. Pure.
 *
 * A network can be plugged into more than one router. Where it is, the candidate
 * takes the router whose external gateway IS this address's external network —
 * picking the first interface found instead would report "doesn't reach" for a
 * port that a second router reaches perfectly well.
 */
export function buildPfCandidates(sources: PfCandidateSources): PfCandidate[] {
  const serverName = nameById(sources.servers);
  const networkName = nameById(sources.networks);
  const routerById = new Map(sources.routers.map((r) => [r.id, r]));

  const routersByNetwork = new Map<string, string[]>();
  for (const port of sources.ports) {
    if (!isRouterInterfaceOwner(port.device_owner) || !port.device_id) continue;
    const ids = routersByNetwork.get(port.network_id) ?? [];
    if (!ids.includes(port.device_id)) ids.push(port.device_id);
    routersByNetwork.set(port.network_id, ids);
  }

  const fipByPort: Record<string, string> = {};
  for (const fip of sources.floatingIps) {
    if (fip.port_id) fipByPort[fip.port_id] = fip.floating_ip_address;
  }

  const candidates: PfCandidate[] = [];
  for (const port of sources.ports) {
    if (!isInstanceOwner(port.device_owner)) continue;

    const routerIds = routersByNetwork.get(port.network_id) ?? [];
    const reaching = routerIds.find(
      (id) => routerById.get(id)?.external_gateway_info?.network_id === sources.externalNetworkId,
    );
    const routerId = reaching ?? routerIds[0] ?? null;
    const router = routerId ? routerById.get(routerId) : undefined;

    candidates.push({
      portId: port.id,
      instanceName: serverName[port.device_id] ?? port.device_id,
      networkName: networkName[port.network_id] ?? port.network_id,
      ipv4: (port.fixed_ips ?? [])
        .map((f) => f.ip_address?.trim() || "")
        .filter((ip) => ip !== "" && isIpv4(ip)),
      routerId,
      routerName: router ? router.name?.trim() || router.id : null,
      reachesExternalNet: reaching != null,
      boundFloatingIp: fipByPort[port.id] ?? null,
    });
  }

  // The picker is a filterable list an operator reads top to bottom, so it is
  // ordered the way they would look for a machine, not the way Neutron paged it.
  return candidates.sort(
    (a, b) =>
      a.instanceName.localeCompare(b.instanceName) || a.networkName.localeCompare(b.networkName),
  );
}

/**
 * The candidate list the EDIT dialog picks from.
 *
 * `internal_port_id` may name a port this picker would never offer — Neutron lets
 * a forwarding target any port, including a router interface or a VIP, and one
 * created outside this console may well do so. Dropping that target on the floor
 * would leave the picker with no selection and the submit held on "Choose an
 * instance interface", reading like a broken form while quietly proposing to
 * re-point a rule the operator only opened to rename. So the current target is
 * carried as its own option, named by the address it forwards to, and stays
 * eligible.
 *
 * It covers the case it can reach and no more: the picker's state is decided by
 * the READ, before this runs, so a project with no instance interface at all
 * leaves `ChoiceList` in its empty state and this option is never drawn. That
 * project cannot usefully re-point a forwarding either, so the gap is left
 * open rather than papered over with a second empty-state path.
 */
export function pfWithCurrentTarget(
  candidates: PfCandidate[],
  current: { internalPortId: string; internalAddress: string } | null,
): PfCandidate[] {
  if (!current?.internalPortId) return candidates;
  if (candidates.some((c) => c.portId === current.internalPortId)) return candidates;
  return [
    {
      portId: current.internalPortId,
      instanceName: current.internalAddress || current.internalPortId,
      networkName: "current target",
      ipv4: current.internalAddress ? [current.internalAddress] : [],
      routerId: null,
      routerName: null,
      reachesExternalNet: false,
      boundFloatingIp: null,
      isCurrentTarget: true,
    },
    ...candidates,
  ];
}

/* ------------------------------- eligibility ------------------------------ */

/**
 * The first rule this candidate fails, as the sentence the option carries — or
 * null when it may be picked. First failing rule wins: a port with no IPv4 and
 * no router is closed for the reason an operator can act on soonest.
 */
export function pfCandidateReason(
  candidate: PfCandidate,
  ctx: PfEligibilityContext,
): string | null {
  if (candidate.isCurrentTarget) return null;
  if (candidate.ipv4.length === 0) return "Has no IPv4 address";
  if (candidate.boundFloatingIp) {
    return `Already bound to floating IP ${candidate.boundFloatingIp}`;
  }
  if (!candidate.routerId || !candidate.routerName) {
    return `No router connects ${candidate.networkName} to ${ctx.externalNetworkName}`;
  }
  if (!candidate.reachesExternalNet) {
    return `Its router, ${candidate.routerName}, doesn’t reach ${ctx.externalNetworkName}`;
  }
  if (ctx.pinnedRouterId && candidate.routerId !== ctx.pinnedRouterId) {
    return `Behind ${candidate.routerName} — forwardings on this address go through ${ctx.pinnedRouterName}`;
  }
  return null;
}

/** The picker's description slot: the one address, or how many there are. */
export function pfCandidateDescription(candidate: PfCandidate): string {
  if (candidate.ipv4.length === 1) return candidate.ipv4[0];
  if (candidate.ipv4.length > 1) return `${candidate.ipv4.length} IPv4 addresses`;
  return "IPv6 only";
}

/** The picker's title slot — the interface, named by what it joins. */
export function pfCandidateTitle(candidate: PfCandidate): string {
  return `${candidate.instanceName} · ${candidate.networkName}`;
}

/* ------------------------------- validation ------------------------------- */

const PORT_RE = /^\d+$/;

/** A port Neutron will accept: 1–65535. Zero is refused by its own validator. */
export function isPfPort(value: string): boolean {
  if (!PORT_RE.test(value)) return false;
  const n = Number(value);
  return n >= 1 && n <= 65535;
}

/** Parse the UI's `lo-hi` range. Null unless both sides are ports and lo < hi —
 *  a one-port "range" is the single shape, not a degenerate range. */
export function parsePfRange(value: string): [number, number] | null {
  const m = /^(\d+)-(\d+)$/.exec(value.trim());
  if (!m) return null;
  if (!isPfPort(m[1]) || !isPfPort(m[2])) return null;
  const lo = Number(m[1]);
  const hi = Number(m[2]);
  return lo < hi ? [lo, hi] : null;
}

export interface PfPortErrors {
  external?: string;
  internal?: string;
}

/**
 * Client validation of the two port sides, reported per field. Only a field that
 * HOLDS something is judged — an empty required field is the submit's business
 * (`pfSubmitBlocker`), not an error shouted at someone who has not typed yet.
 *
 * The range widths are Neutron's rule, not a preference: `_validate_ranges`
 * refuses an internal range that spans a different number of ports than the
 * external one, and allows a single internal port that receives every external
 * one (fan-in). The reverse — one external port spread over an internal range —
 * is refused 400, which is why the external side must be a real range here.
 */
export function validatePfPorts(
  shape: PfShape,
  external: string,
  internal: string,
): PfPortErrors {
  const errors: PfPortErrors = {};
  if (shape === "single") {
    if (external && !isPfPort(external)) errors.external = PF_PORT_HINT;
    if (internal && !isPfPort(internal)) errors.internal = PF_PORT_HINT;
    return errors;
  }

  const ext = parsePfRange(external);
  if (external && !ext) errors.external = "Enter a range such as 9000-9010, lowest port first.";
  if (internal) {
    const int = parsePfRange(internal);
    if (!int && !isPfPort(internal)) {
      errors.internal = "Enter one port, or a range such as 8000-8010.";
    } else if (int && ext && int[1] - int[0] !== ext[1] - ext[0]) {
      errors.internal = `Must span ${ext[1] - ext[0] + 1} ports like the external range, or be one port.`;
    }
  }
  return errors;
}

const PF_PORT_HINT = "Enter a port from 1 to 65535.";

/** The value each side currently holds, for the shape in force. */
export function pfSides(values: PfFormValues): { external: string; internal: string } {
  return values.shape === "range"
    ? { external: values.rangeExternal, internal: values.rangeInternal }
    : { external: values.singleExternal, internal: values.singleInternal };
}

/**
 * Why submit is held, as the sentence the disabled button shows on hover — or
 * null when the form is ready. Ordered the way the form reads, so the reason
 * names the first thing still to do rather than the last.
 */
export function pfSubmitBlocker(
  values: PfFormValues,
  errors: PfPortErrors,
  candidate: PfCandidate | undefined,
): string | null {
  if (!candidate) return "Choose an instance interface";
  if (!values.address) return "Choose an internal address";
  const { external, internal } = pfSides(values);
  if (!external) return "Enter the external port";
  if (!internal) return "Enter the internal port";
  if (errors.external || errors.internal) return "Fix the highlighted fields";
  return null;
}

/* -------------------------------- rejections ------------------------------ */

/** Which form field a Neutron fault belongs to; null → the dialog's own panel. */
export type PfFaultField = "port" | "address" | "external" | "internal" | null;

/**
 * Route a rejection to the field it is about, so the operator reads it where
 * they would fix it. The TEXT is never rewritten — this only decides placement,
 * and a fault this cannot place goes to the form-level panel rather than being
 * guessed onto a field.
 *
 * Matched on the attribute names Neutron puts in its own messages, which is why
 * the port tests look for the underscored `internal_port`, not the English
 * "internal port" that appears in the unrelated "Requested internal port X must
 * allocate an IPv4 address" fault.
 *
 * "Already exists" is tested FIRST and deliberately kept field-less. Three faults
 * reach it, and no single field is right for all three:
 *   - a genuine duplicate, which is about the rule as a whole;
 *   - Neutron's own bug where a PUT on a range rule collides with a DISJOINT
 *     sibling range of the same protocol because both read `external_port: None`,
 *     even when the edit only touched the description. That message quotes
 *     `external_port`, and the External port field is precisely where it cannot
 *     be fixed;
 *   - `_check_router_match`'s "already exists" variant, which IS about the
 *     target and would read well on the picker — but it arrives quoting
 *     `internal_port` too, so placing it would mean ordering two attribute
 *     names against each other. The panel is the honest answer for a message
 *     that names more of the rule than any one field holds.
 */
export function pfFaultField(message: string): PfFaultField {
  const text = message.toLowerCase();
  if (text.includes("already exists")) return null;
  if (text.includes("external_port")) return "external";
  if (text.includes("internal_port_range") || text.includes("internal_port")) return "internal";
  if (text.includes("not suitable for internal neutron port")) return "address";
  if (
    text.includes("binding floating ip") ||
    text.includes("not reachable from subnet") ||
    text.includes("can not reach it") ||
    text.includes("must allocate an ipv4")
  ) {
    return "port";
  }
  return null;
}

/* ------------------------------- the request ------------------------------ */

/** The UI's `lo-hi` as Neutron's colon-separated range. */
function toWireRange(value: string): string {
  return value.trim().replace("-", ":");
}

export interface PfWriteOptions {
  /** `floating-ip-port-forwarding-description` is enabled. Without it the key is
   *  omitted entirely — Neutron answers 400 on an attribute it does not know. */
  descriptionSupported: boolean;
}

/**
 * The request body, used unchanged for POST and PUT.
 *
 * A PUT is sent COMPLETE rather than as a diff, although Neutron's update is
 * genuinely partial. Two reasons, both about the re-point path: `_check_router_match`
 * reads `internal_port` out of the body by subscript, so an update carrying only
 * `internal_port_id` raises a KeyError — a 500 where the 400 naming the wrong
 * router belongs — and the full socket is also what makes Neutron re-validate
 * the address against the NEW port's `fixed_ips`. Sending everything the form
 * shows is both simpler than tracking which field moved and the only shape that
 * cannot hit either trap.
 *
 * Exactly one form per side, and always both sides — see `PortForwardingWrite`
 * for what Neutron does with a body that breaks either rule (it does not answer
 * 400; it discards a range, or 500s on the string "None:None").
 */
export function toPortForwardingWrite(
  values: PfFormValues,
  options: PfWriteOptions,
): PortForwardingWrite {
  const { external, internal } = pfSides(values);
  const body: PortForwardingWrite = {
    protocol: values.protocol,
    internal_port_id: values.portId,
    internal_ip_address: values.address,
  };

  if (values.shape === "range") {
    body.external_port_range = toWireRange(external);
    // The internal side may be one port that receives the whole external range
    // (Neutron's N-N or 1-N); that is the singular attribute, not a degenerate
    // range, so the form's own shape decides per side.
    if (parsePfRange(internal)) body.internal_port_range = toWireRange(internal);
    else body.internal_port = Number(internal);
  } else {
    body.external_port = Number(external);
    body.internal_port = Number(internal);
  }

  if (options.descriptionSupported) body.description = values.description.trim();
  return body;
}

/**
 * The full pair a toast names: "203.0.113.20:8080 → 10.0.0.6:80". Both sides,
 * public included — the internal side alone would not say which of the
 * address's rules just changed. Read off the REQUEST, so it
 * describes what was actually sent, and back in the product's `-` range spelling.
 */
export function pfPairLabel(fipAddress: string, body: PortForwardingWrite): string {
  const wire = (value?: string) => (value ? value.replace(":", "-") : "");
  const external = body.external_port != null ? String(body.external_port) : wire(body.external_port_range);
  const internal = body.internal_port != null ? String(body.internal_port) : wire(body.internal_port_range);
  return `${fipAddress}:${external} → ${body.internal_ip_address ?? ""}:${internal}`;
}
