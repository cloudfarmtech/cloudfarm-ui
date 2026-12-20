/**
 * router-create-validate.ts — pure client-side validation for the Router
 * (Neutron L3) create modal, plus the detail-page static-route validator.
 *
 * Side-effect-free and Node-import-safe so vitest can assert every branch
 * without a browser or backend. The CreateRouterDialog imports these
 * helpers — it must NOT duplicate the logic inline. Mirrors
 * src/app/[type]/new/_lib/network-create-validate.ts.
 *
 * Field rules:
 *  1. Name — required (non-empty after trim).
 *  2. External fixed IPs — only when a gateway is picked AND the advanced
 *     disclosure is on; blank means "auto-assign". When non-blank, every
 *     comma-separated entry must be a valid IPv4/IPv6 address.
 *  3. Static routes (detail "Add route") — destination must be a valid CIDR and
 *     the next hop must be a valid address reachable on a connected prefix.
 *
 * `routes` and interfaces are NOT settable at create — those validators serve the
 * router detail page.
 */

import { isValidCidr } from "@/lib/validation/field-rules";
import {
  isValidIp,
  isValidIpv4,
  isValidIpv6,
  type IpVersion,
} from "./network-create-validate";

export { isValidIp, isValidIpv4, isValidIpv6 };

/** True for a bare IPv4 or IPv6 address (version inferred from the literal). */
export function isValidAnyIp(value: string): boolean {
  const v = value.trim();
  return v.includes(":") ? isValidIpv6(v) : isValidIpv4(v);
}

/**
 * Validate the External fixed IPs field: a comma-separated list of IPv4/IPv6
 * addresses. Blank is valid (auto-assign). Every non-empty entry must parse.
 */
export function validateExternalFixedIps(value: string): boolean {
  const v = value.trim();
  if (!v) return true;
  return v
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .every(isValidAnyIp);
}

// ─── static route (detail "Add route") ───────────────────────────────────────

/** Infer the ip_version of a CIDR/address literal from its content. */
function inferVersion(literal: string): IpVersion {
  return literal.includes(":") ? "6" : "4";
}

function ipv4ToInt(addr: string): number {
  return addr
    .trim()
    .split(".")
    .reduce((acc, oct) => (acc << 8) + (Number(oct) & 0xff), 0) >>> 0;
}

/** True when an IPv4 address sits inside an IPv4 CIDR. */
export function ipv4InCidr(addr: string, cidr: string): boolean {
  const [net, prefixStr] = cidr.trim().split("/");
  if (!isValidIpv4(addr) || !isValidIpv4(net)) return false;
  const prefix = Number(prefixStr);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (ipv4ToInt(addr) & mask) === (ipv4ToInt(net) & mask);
}

export interface ExtraRouteValidation {
  /** Destination is empty or not a valid CIDR. */
  destinationBad: boolean;
  /** Next hop is empty or not a valid IP address in EITHER family. */
  nextHopBad: boolean;
  /** Next hop is a valid IP, but of the other address family than the
   *  destination (e.g. an IPv4 hop for an IPv6 destination). Distinguished from
   *  `nextHopBad` so the UI can say what is actually wrong — the address itself
   *  is well-formed. */
  nextHopFamilyMismatch: boolean;
  /** Next hop is valid but not reachable on any connected prefix. */
  nextHopUnreachable: boolean;
  /** Any blocking error. */
  invalid: boolean;
  /** Human-readable reason ("" when valid). */
  reason: string;
}

/**
 * Validate a static (extra) route. The destination must be a valid CIDR; the
 * next hop must be a valid address of the same version AND sit inside one of the
 * router's connected prefixes (its interface subnets) — Neutron rejects a next
 * hop that isn't directly reachable. For IPv6 the reachability check is relaxed
 * to a validity check (prefix containment is approximated by the connected list).
 */
export function validateExtraRoute(
  destination: string,
  nextHop: string,
  connectedPrefixes: string[],
): ExtraRouteValidation {
  const dest = destination.trim();
  const hop = nextHop.trim();
  const version = inferVersion(dest || hop);

  const destinationBad = !dest || !isValidCidr(dest, version);
  // Family is judged separately from well-formedness: an IPv4 literal paired
  // with an IPv6 destination is a VALID address used in the wrong place, and
  // reporting it as "not a valid IP address" misdescribes the operator's error.
  const hopValidAnyFamily = !!hop && (isValidIp(hop, "4") || isValidIp(hop, "6"));
  const nextHopBad = !hop || !hopValidAnyFamily;
  const nextHopFamilyMismatch = hopValidAnyFamily && !isValidIp(hop, version);

  let nextHopUnreachable = false;
  if (!nextHopBad && !nextHopFamilyMismatch) {
    if (version === "4") {
      nextHopUnreachable = !connectedPrefixes.some((p) => ipv4InCidr(hop, p));
    } else {
      // IPv6: rely on a non-empty connected list as the reachability signal.
      nextHopUnreachable = connectedPrefixes.length === 0;
    }
  }

  const invalid =
    destinationBad || nextHopBad || nextHopFamilyMismatch || nextHopUnreachable;
  const reason = destinationBad
    ? "Enter a valid destination CIDR"
    : nextHopBad
      ? "Enter a valid next-hop address"
      : nextHopFamilyMismatch
        ? `Next hop must be an IPv${version} address to match the destination`
        : nextHopUnreachable
          ? "Next hop must be reachable on a connected subnet"
          : "";

  return {
    destinationBad,
    nextHopBad,
    nextHopFamilyMismatch,
    nextHopUnreachable,
    invalid,
    reason,
  };
}

/**
 * True when `destination`/`nextHop` already exist verbatim on the router. Pure.
 *
 * Neutron's `add_extraroutes` is IDEMPOTENT: re-adding an identical route
 * returns 200 and changes nothing, not even `revision_number`. That would be
 * reported as a successful "Added Route" that is really a no-op, so the
 * duplicate is refused in the form instead. Comparison is on the exact
 * pair — a same-destination/different-next-hop route is legitimate ECMP and is
 * NOT a duplicate.
 */
export function isDuplicateRoute(
  destination: string,
  nextHop: string,
  existing: ReadonlyArray<{ destination: string; nextHop: string }>,
): boolean {
  const d = destination.trim();
  const h = nextHop.trim();
  if (!d || !h) return false;
  return existing.some((r) => r.destination.trim() === d && r.nextHop.trim() === h);
}

// ─── create form resolver ─────────────────────────────────────────────────────

/** The validation-relevant slice of the create-router form. */
export interface RouterCreateForm {
  name: string;
  /** Selected external network id, or "" for no gateway. */
  externalNetwork: string;
  /** The "Set external fixed IPs (advanced)" disclosure is on. */
  setFixedIps: boolean;
  fixedIps: string;
}

export interface RouterCreateValidation {
  nameBad: boolean;
  fixedIpsBad: boolean;
  /** Any blocking error — disables the Create CTA. */
  formInvalid: boolean;
  /** Human-readable reason for a disabled CTA ("" when valid). */
  ctaReason: string;
}

/** Resolve the full validation state for the create-router form in one pass. */
export function validateRouterCreate(form: RouterCreateForm): RouterCreateValidation {
  const nameBad = !form.name.trim();
  const fixedIpsBad =
    !!form.externalNetwork &&
    form.setFixedIps &&
    form.fixedIps.trim() !== "" &&
    !validateExternalFixedIps(form.fixedIps);

  const formInvalid = nameBad || fixedIpsBad;
  const ctaReason = nameBad
    ? "Name is required"
    : fixedIpsBad
      ? "Fix the external fixed IPs"
      : "";

  return { nameBad, fixedIpsBad, formInvalid, ctaReason };
}
