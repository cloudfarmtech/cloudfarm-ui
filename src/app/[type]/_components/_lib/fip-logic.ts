/**
 * fip-logic.ts — pure, render-free business logic for the Floating IPs screen.
 *
 * These predicates and derivations live outside the dialog, client and hook
 * bodies so they can be unit-tested in isolation; the components import from
 * here. No I/O, no React, no JSX.
 *
 *  - isReleaseConfirmed       type-to-confirm token gate ("RELEASE" exactly)
 *  - countStillAttached       bulk-release "N still attached" surface
 *  - requiresFixedIpChoice    Associate conditional Fixed-IP rule (>1 fixed IP)
 *  - resolveAssociateFixedIp  auto-fill the single-IP case, pass through the pick
 *  - associateReady           Associate submit-enable predicate
 *  - buildAssociableTargets   associable picker projection + excluded-port filter
 *  - hasQosFipExtension        qos-fip capability detection (column/field visibility)
 *  - assembleFloatingIpColumns qos column insert + admin Project column append
 */

import type * as neutron from "@/lib/openstack/neutron";

/* ------------------------------ shared copy -------------------------------- */

/**
 * The one spelling of "this address holds no port but is forwarding one" where
 * the surface names the STATE rather than the rule: the Association filter's
 * "forwarding" option (`floating-ip-config.tsx`) and the detail page's own
 * "Associated with" field
 * (`src/app/[type]/[id]/_components/FloatingIpsDetailClient.tsx`), which has the
 * forwardings table itself directly below it.
 *
 * The LIST's cell does not read this: it names the rule, through
 * `forwardingCellText` below. That is a deliberate divergence, not drift — a
 * list row is the only place an operator sees the address without also seeing
 * what it forwards.
 */
export const FORWARDING_PORTS_LABEL = "Forwarding ports";

/* --------------------------- forwarding summary ---------------------------- */

/** What the LIST may honestly say about an address's forwardings. */
export interface FipForwardingSummary {
  /** How many the inlined array carries. */
  count: number;
  /**
   * The one rule, named in full — "TCP 8080 → 10.0.0.5:80" — or null when the
   * list cannot name it: more than one rule, or one whose port numbers the
   * inlined array does not carry.
   */
  pair: string | null;
}

/**
 * Project the floating IP's INLINED `port_forwardings` into what a list row may
 * claim. Pure.
 *
 * This is the one place that reads the inlined array's CONTENTS, and the rule it
 * follows is per-FIELD, not per-release. Neutron's `_extend_floatingip_dict`
 * whitelists exactly `id`, `internal_ip_address`, `protocol`, `internal_port`,
 * `external_port` and `internal_port_id`, and has done on every release in
 * support (Yoga alone drops `id` and `internal_port_id` — neither of which this
 * reads). So release-to-release variance is real but irrelevant here.
 *
 * What IS relevant is that two of those fields are emitted CONDITIONALLY.
 * `_modify_single_ports_from_db` adds `external_port` only when the rule's
 * external range start equals its end, and `internal_port` only when the
 * internal one does — independently, per side. The range attributes that would
 * otherwise say so are then popped by the whitelist. So:
 *
 *   single → single   both ports present
 *   N-N range         NEITHER port present
 *   1-N fan-in        internal present, external ABSENT
 *
 * and there is no second form to fall back to, as there is on the sub-collection
 * the detail page reads. A row that rendered the missing side would print
 * "undefined → 10.0.0.5:80", and one that assumed the range's start would claim
 * a single port where eleven are forwarded. Hence: name the pair only when every
 * component of it is there, and count otherwise.
 */
export function toFipForwardingSummary(
  forwardings: ReadonlyArray<Partial<neutron.FloatingIpPortForwarding>> | null | undefined,
): FipForwardingSummary {
  const list = forwardings ?? [];
  if (list.length !== 1) return { count: list.length, pair: null };

  const pf = list[0];
  const protocol = (pf.protocol ?? "").trim();
  const address = pf.internal_ip_address?.trim() ?? "";
  const external = pf.external_port;
  const internal = pf.internal_port;
  if (!protocol || !address || typeof external !== "number" || typeof internal !== "number") {
    return { count: 1, pair: null };
  }
  return { count: 1, pair: `${protocol.toUpperCase()} ${external} → ${address}:${internal}` };
}

/**
 * Whether a floating IP forwards ports: its inlined `port_forwardings` array
 * is not empty — the same summary the list cell reads. A forwarding address has no `port_id`, so this is the only signal
 * that keeps it from reading as free. Only meaningful where
 * `expose-port-forwarding-in-fip` is enabled; elsewhere the array is absent.
 */
export function forwardsPorts(
  forwardings: ReadonlyArray<Partial<neutron.FloatingIpPortForwarding>> | null | undefined,
): boolean {
  return toFipForwardingSummary(forwardings).count > 0;
}

/**
 * The list cell's text for a forwarding address, and its sort key — one
 * function, so the column cannot sort by words it does not show.
 */
export function forwardingCellText(summary: FipForwardingSummary): string {
  if (summary.pair) return `Port Forwarding: ${summary.pair}`;
  return `Port Forwarding: ${summary.count} ${summary.count === 1 ? "rule" : "rules"}`;
}

/* --------------------------------- shared --------------------------------- */

/** Build an id→name map from a list of `{ id, name }` (name falls back to id). */
export function idNameMap(
  items: Array<{ id: string; name?: string | null }> | undefined,
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const it of items ?? []) map[it.id] = it.name?.trim() || it.id;
  return map;
}

/** True for a compute (instance) port device_owner — drives the /servers link. */
export function isComputeOwner(deviceOwner: string | null | undefined): boolean {
  return (deviceOwner ?? "").trim().toLowerCase().startsWith("compute:");
}

/**
 * Map a raw Neutron `device_owner` to a curated, friendly tag for the Associate
 * Port-mode picker label — NEVER expose the raw colon-enum in user copy
 * (`docs/UI-CONVENTIONS.md`, "Copy, casing and terminology"). The vocabulary is
 * `router-iface`, `vip`, `gateway`, `dhcp`, …. Any unmapped owner is humanized: drop the
 * `network:`/`neutron:` (or any) prefix, lowercase, `_` → `-`, and guarantee no colon survives.
 */
export function friendlyPortRole(deviceOwner: string | null | undefined): string {
  const raw = (deviceOwner ?? "").trim().toLowerCase();
  if (!raw) return "port";
  if (raw.startsWith("compute:")) return "instance";
  switch (raw) {
    case "network:router_interface":
    case "network:router_interface_distributed":
    case "network:ha_router_replicated_interface":
      return "router-iface";
    case "network:router_gateway":
      return "gateway";
    case "network:dhcp":
      return "dhcp";
  }
  // VIP / load-balancer ports (Octavia / legacy LBaaS / F5) → `vip`.
  if (
    raw.includes("loadbalancer") ||
    raw.includes("lbaas") ||
    raw.includes("octavia")
  ) {
    return "vip";
  }
  // Humanized fallback: keep only the segment after the last colon, `_` → `-`.
  return raw.slice(raw.lastIndexOf(":") + 1).replace(/_/g, "-");
}

/**
 * Ports that belong to the CLOUD's own machinery rather than to a workload the
 * operator runs. They live in the tenant project on tenant networks — Octavia
 * plugs an amphora's VRRP interface into the subnet it load-balances, and Trove
 * does the same for a database VM — so nothing about ownership excludes them,
 * and they would appear in the Associate picker as ordinary instances.
 *
 * Giving one a public address is a self-inflicted exposure: an amphora's VRRP
 * interface is the load balancer's internal control path, not a front door. The
 * VIP port is the correct load-balancer target and stays offered, labelled
 * `· vip`.
 *
 * Matched on the port NAME, because that is the only tenant-visible signal —
 * the service projects that own these VMs are not readable from here, and the
 * `device_owner` is a plain `compute:<az>` like any other instance.
 */
const SERVICE_OWNED_PORT_NAME = /^(octavia-lb-vrrp|amphora-|trove-)/i;

export function isServiceOwnedPort(name: string | null | undefined): boolean {
  return SERVICE_OWNED_PORT_NAME.test((name ?? "").trim());
}

/* ------------------------------ release confirm --------------------------- */

/**
 * Type-to-confirm gate for Release / Bulk Release: ONLY the exact, trimmed token
 * `RELEASE` enables the destructive confirm. Lowercase / partial / padded-only /
 * empty all fail. (Surrounding whitespace is trimmed, so " RELEASE " passes —
 * matching the dialog's `confirmText.trim() === "RELEASE"`.)
 */
export function isReleaseConfirmed(text: string): boolean {
  return text.trim() === "RELEASE";
}

/** Count selected release targets still attached to a port (port_id != null) —
 *  drives the bulk "N still attached" warning. NOT status-driven. */
export function countStillAttached(
  targets: ReadonlyArray<{ port_id: string | null }>,
): number {
  return targets.filter((t) => t.port_id != null).length;
}

/* ------------------------------ associate fixed IP ------------------------ */

/**
 * The Associate Fixed-IP select is required/shown ONLY when the chosen target
 * port carries more than one fixed IP (Neutron needs `fixed_ip_address` to
 * disambiguate). Single-IP ports auto-fill and hide the select.
 */
export function requiresFixedIpChoice(fixedIps: readonly string[]): boolean {
  return fixedIps.length > 1;
}

/**
 * Resolve the `fixed_ip_address` the associate PUT sends: the user's pick for a
 * multi-IP port, else the port's single fixed IP auto-filled (empty when none).
 * Defense-in-depth: NEVER resolves to a fixed IP already listed in
 * `takenFixedIps` — the picker disables those options, but a taken IP that
 * somehow reaches here (e.g. a stale pick) resolves to "" so the submit stays
 * blocked by `associateReady` rather than sending a call known to fail.
 */
export function resolveAssociateFixedIp(
  fixedIps: readonly string[],
  picked: string,
  takenFixedIps: readonly string[] = [],
): string {
  const resolved = requiresFixedIpChoice(fixedIps) ? picked : fixedIps[0] ?? "";
  return takenFixedIps.includes(resolved) ? "" : resolved;
}

/** Associate submit-enable: a target is chosen AND (single-IP OR a fixed IP
 *  picked) AND the resolved fixed IP is not already taken (guard — the picker
 *  disables taken options, this is the belt-and-braces check). */
export function associateReady(
  target: string,
  fixedIps: readonly string[],
  picked: string,
  takenFixedIps: readonly string[] = [],
): boolean {
  if (!target) return false;
  if (!requiresFixedIpChoice(fixedIps)) return true;
  return !!picked && !takenFixedIps.includes(picked);
}

/* ----------------------------- associable picker -------------------------- */

export interface AssociableTargetLike {
  value: string;
  label: string;
  /** Every fixed IP the target's port carries. */
  fixedIps: string[];
  /** The subset of `fixedIps` already bound to another floating IP — the
   *  picker disables these; never all of `fixedIps` (a fully-taken target is
   *  excluded from the list entirely). */
  takenFixedIps: string[];
}

/** Sentinel stored in a port's taken-set when a FIP holds the port but Neutron
 *  didn't report which fixed IP it maps to (rare) — treated as the WHOLE port
 *  taken rather than guessing which address is free. */
const WHOLE_PORT_TAKEN = "*";

/** port_id → the set of that port's fixed IPs (or the `WHOLE_PORT_TAKEN`
 *  sentinel) already bound to a floating IP. */
export type TakenFixedIpsByPort = Record<string, Set<string>>;

/**
 * Build the per-port taken-fixed-IP map from the already-loaded floating IP
 * list — the input to `buildAssociableTargets`'s per-fixed-IP exclusion. A FIP
 * with a `port_id` but no `fixed_ip_address` (rare) marks the WHOLE port taken
 * via `WHOLE_PORT_TAKEN`, since Neutron's uniqueness constraint is on the pair
 * (port_id, fixed_ip_address) and an unresolved address can't be narrowed.
 */
export function buildTakenFixedIpsByPort(
  fips: ReadonlyArray<{ port_id: string | null; fixed_ip_address?: string | null }>,
): TakenFixedIpsByPort {
  const map: TakenFixedIpsByPort = {};
  for (const f of fips) {
    if (!f.port_id) continue;
    const set = map[f.port_id] ?? (map[f.port_id] = new Set<string>());
    const ip = f.fixed_ip_address?.trim();
    set.add(ip || WHOLE_PORT_TAKEN);
  }
  return map;
}

/**
 * Project Nova servers + Neutron ports into the Associate dialog's two pick
 * lists, marking each fixed IP already bound to a floating IP as TAKEN
 * (`takenFixedIpsByPort`, per (port_id, fixed_ip_address) — Neutron's actual
 * uniqueness constraint) and EXCLUDING a target only when EVERY one of its
 * fixed IPs is taken; a port with a free fixed IP remaining stays selectable
 * with the taken ones disabled in the picker. Also drops ports with no fixed
 * IP (nothing to map to). Compute ports → `instances` (value = port id, label
 * = owning server name); other owned ports (router interfaces / VIPs, but
 * never `network:dhcp`) → `ports`. Pure projection of the hook's `useMemo`.
 */
export function buildAssociableTargets(
  servers: Array<{ id: string; name?: string | null }> | undefined,
  ports: neutron.Port[] | undefined,
  takenFixedIpsByPort: TakenFixedIpsByPort,
): { instances: AssociableTargetLike[]; ports: AssociableTargetLike[] } {
  const serverNameById = idNameMap(servers);
  const instances: AssociableTargetLike[] = [];
  const portTargets: AssociableTargetLike[] = [];
  for (const p of ports ?? []) {
    const fixedIps = (p.fixed_ips ?? []).map((f) => f.ip_address).filter(Boolean);
    if (fixedIps.length === 0) continue; // nothing to map a floating IP to
    const taken = takenFixedIpsByPort[p.id];
    const takenFixedIps = taken
      ? fixedIps.filter((ip) => taken.has(ip) || taken.has(WHOLE_PORT_TAKEN))
      : [];
    if (takenFixedIps.length === fixedIps.length) continue; // every fixed IP already taken
    // Cloud-service machinery is never an association target, in either mode.
    if (isServiceOwnedPort(p.name)) continue;
    if (isComputeOwner(p.device_owner)) {
      const name = (p.device_id && serverNameById[p.device_id]) || p.name?.trim() || p.id;
      instances.push({ value: p.id, label: name, fixedIps, takenFixedIps });
    } else if ((p.device_owner ?? "").trim() && !p.device_owner.startsWith("network:dhcp")) {
      const label = `${p.name?.trim() || p.id} · ${friendlyPortRole(p.device_owner)}`;
      portTargets.push({ value: p.id, label, fixedIps, takenFixedIps });
    }
  }
  return { instances, ports: portTargets };
}

/* ------------------------------ qos-fip capability ------------------------ */

/**
 * The `qos-fip` Neutron extension drives BOTH the QoS list column and the Edit
 * QoS field. Absent → both surfaces are hidden entirely (never a disabled
 * control). Detect it from `GET /v2.0/extensions`.
 */
export function hasQosFipExtension(
  extensions: ReadonlyArray<{ alias: string }> | undefined,
): boolean {
  return hasNeutronExtension(extensions, "qos-fip");
}

/**
 * True when `alias` is enabled in this region's `GET /v2.0/extensions` answer.
 * One probe, read many times: every floating-IP capability gate resolves from
 * the SAME cached extensions response rather than its own request.
 *
 * Absent (or the read failed, leaving `extensions` undefined) → false, and the
 * caller hides the gated surface entirely rather than disabling it.
 */
export function hasNeutronExtension(
  extensions: ReadonlyArray<{ alias: string }> | undefined,
  alias: string,
): boolean {
  return (extensions ?? []).some((e) => e.alias === alias);
}

/* ------------------------------ column assembly --------------------------- */

/**
 * Assemble the list's columns from the base set: insert the QoS column right
 * after Description when the `qos-fip` extension is present, and append the
 * Project column only for an admin scope. Generic over the column shape so it is
 * testable without the real column defs.
 */
export function assembleFloatingIpColumns<C extends { key: string }>(
  base: C[],
  qosColumn: C,
  projectColumn: C,
  opts: { qosExt: boolean; admin: boolean },
): C[] {
  const cols = [...base];
  if (opts.qosExt) {
    const at = cols.findIndex((c) => c.key === "description");
    cols.splice(at + 1, 0, qosColumn);
  }
  if (opts.admin) cols.push(projectColumn);
  return cols;
}
