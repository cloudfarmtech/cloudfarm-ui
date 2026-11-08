/**
 * network-create-validate.ts — pure client-side validation for the Network
 * (Neutron) create form, including its bundled first subnet.
 *
 * Side-effect-free and Node-import-safe so unit tests can assert every branch
 * without a browser or backend. The NetworksCreateClient imports these helpers —
 * it must NOT duplicate the logic inline.
 *
 * Every rule here COMPOSES `src/lib/validation/field-rules.ts` — the product's
 * one shared rule set (docs/UI-CONVENTIONS.md, "Field validation"). No regex is
 * written locally; the address/CIDR primitives below are thin wrappers for the
 * two files that import them (`router-create-validate.ts`,
 * `port-create-validate.ts`).
 *
 * Field rules:
 *  1. Name — required (non-empty after trim).
 *  2. MTU — when set, an integer of at least 68 (no client maximum, see
 *     `MTU_MIN`); blank means "backend default".
 *  3. Subnet name — optional, at most 255 characters. Neutron shortens a longer
 *     name without saying so; the cap is stated and refused rather than quietly
 *     applied.
 *  4. CIDR — required and valid for the chosen ip_version, unless the subnet is
 *     skipped. Host bits set (`10.78.0.1/24`) stay VALID — Neutron normalises it.
 *  5. Gateway — valid-or-blank for the chosen ip_version (blank = no gateway),
 *     and on IPv4 it must also sit INSIDE the CIDR. Neutron accepts an outside
 *     gateway and builds an unreachable subnet, so the client is the only guard.
 *     Containment is IPv4-only (`gatewayInCidrError` is test-pinned as such), so
 *     the IPv6 message never promises a check that does not run.
 *  6. DNS nameservers — each comma-separated entry must be a valid address for
 *     the chosen ip_version; an EMPTY list is a NON-blocking warning
 *     (recommended, not required). A bad entry would reach Neutron and come back
 *     framed as a CIDR-overlap/quota failure.
 *
 * `validateNetworkCreate` is the single resolver the component reads for
 * `formInvalid`, the disabled-CTA `ctaReason`, and the per-group error flags.
 * Every message it returns is the SAME STRING the field renders — one rule may
 * never read two ways (docs/UI-CONVENTIONS.md, "Field validation").
 */

import {
  cidrError,
  gatewayInCidrError,
  ipv4Error,
  isValidIpv4 as sharedIsValidIpv4,
  isValidIpv6 as sharedIsValidIpv6,
  maxLengthError,
  numberRangeError,
  requiredError,
} from "@/lib/validation/field-rules";

export const MTU_MIN = 68;
/**
 * There is deliberately NO client-side maximum.
 *
 * The real ceiling belongs to the underlay (lower on tunnelled networks than on
 * VLAN/flat ones) and nothing the browser can read reports it. A fixed maximum
 * such as 9000 would offer a whole band of values that Neutron always rejects,
 * while saying nothing about the values below the true maximum that it
 * silently accepts. Neutron states the number exactly — "Requested MTU is too
 * big, maximum is N" — and both dialogs surface that fault verbatim.
 */

/** Neutron's `name` column is 255 characters wide, on every resource. */
export const SUBNET_NAME_MAX = 255;

export type IpVersion = "4" | "6";

// ─── address / CIDR primitives ────────────────────────────────────────────────

/**
 * True for a syntactically valid dotted-quad IPv4 address (each octet 0–255).
 * Kept as a named export for `router-create-validate.ts`; the rule itself
 * lives in the shared module.
 */
export function isValidIpv4(value: string): boolean {
  return sharedIsValidIpv4(value);
}

/**
 * True for a reasonably valid IPv6 address: a single `::` run, full 8-group
 * form, 1–4 hex digits per group. Kept as a named export for
 * `router-create-validate.ts`; the rule itself lives in the shared module.
 */
export function isValidIpv6(value: string): boolean {
  return sharedIsValidIpv6(value);
}

/** True when `value` is a valid bare address for the given ip_version. */
export function isValidIp(value: string, ipVersion: IpVersion): boolean {
  return ipVersion === "6" ? isValidIpv6(value) : isValidIpv4(value);
}

/**
 * True for a valid CIDR for the given ip_version: a valid address, a `/`, and a
 * prefix length in the protocol's range (IPv4 0–32, IPv6 0–128).
 *
 * Delegates to the shared `cidrError`, which is marginally STRICTER than a plain
 * `/^\d{1,3}$/` prefix check: a zero-padded prefix (`10.0.0.0/024`) is refused,
 * where that regex accepts it because `Number("024") === 24`. The
 * shared rule is blank-tolerant by contract (emptiness is `requiredError`'s
 * message), so blank is screened out here to keep this predicate's meaning.
 */
export function isValidCidr(value: string, ipVersion: IpVersion): boolean {
  return value.trim() !== "" && !cidrError(value, ipVersion, "CIDR");
}

// ─── message helpers ──────────────────────────────────────────────────────────

/**
 * Address-shape message for the chosen ip_version.
 *
 * IPv4 is `ipv4Error` verbatim. IPv6 has no shared counterpart, so the RULE is
 * the shared `isValidIpv6` primitive and only the sentence is written here, in
 * `ipv4Error`'s exact grammar — a screen may not write a regex, and this does
 * not: it writes one clause.
 *
 * Exported for `networks-detail-dialogs.tsx`'s Edit subnet dialog — the same
 * gateway shape/containment rule the create form uses, not a second copy.
 */
export function ipShapeError(value: string, ipVersion: IpVersion, label: string): string | undefined {
  if (ipVersion === "4") return ipv4Error(value, label);
  if (!value.trim()) return undefined; // blank is `requiredError`'s message
  return isValidIpv6(value) ? undefined : `${label} must be a valid IPv6 address`;
}

/** The comma-separated DNS field, split exactly the way the submit body splits it. */
export function dnsEntries(dns: string): string[] {
  return dns
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/**
 * First malformed DNS nameserver, named in the message.
 *
 * The field takes a LIST, so a bare `DNS nameservers must be a valid IPv4
 * address` would not say which of three entries is wrong; the offending entry
 * goes into the label slot the shared rules already expose for exactly this.
 *
 * Without this check `not-an-ip` passes the client untouched, the network is
 * created, and Neutron's `400 Invalid input for dns_nameservers` comes back
 * dressed up as a CIDR-overlap/quota failure.
 */
function dnsError(dns: string, ipVersion: IpVersion): string | undefined {
  for (const entry of dnsEntries(dns)) {
    const bad = ipShapeError(entry, ipVersion, `DNS nameserver ${entry}`);
    if (bad) return bad;
  }
  return undefined;
}

// ─── form resolver ────────────────────────────────────────────────────────────

/** The validation-relevant slice of the create form. */
export interface NetworkCreateForm {
  name: string;
  mtu: string;
  skipSubnet: boolean;
  /** Optional subnet name — length-capped, never silently shortened. */
  subnetName?: string;
  ipVersion: IpVersion;
  cidr: string;
  gateway: string;
  dns: string;
}

/**
 * Per-field messages. Each is the EXACT string its field renders through
 * `FormField`'s `error` prop and, when it is the first blocking one, the exact
 * `ctaReason` — one rule never reads two ways
 * (docs/UI-CONVENTIONS.md, "Field validation").
 */
export interface NetworkCreateMessages {
  name?: string;
  mtu?: string;
  subnetName?: string;
  cidr?: string;
  gateway?: string;
  dns?: string;
}

export interface NetworkCreateValidation {
  /** Name is empty. */
  nameBad: boolean;
  /** MTU is set but not a whole number of at least 68. */
  mtuBad: boolean;
  /** Subnet is in play and the subnet name is over the length cap. */
  subnetNameBad: boolean;
  /** Subnet is in play and CIDR is empty. */
  cidrEmpty: boolean;
  /** Subnet is in play and CIDR is empty or malformed for the ip_version. */
  cidrBad: boolean;
  /** Subnet is in play and the gateway is malformed, or (IPv4) outside the CIDR. */
  gatewayBad: boolean;
  /** Subnet is in play and some DNS nameserver is malformed — BLOCKING. */
  dnsBad: boolean;
  /** Subnet is in play and DNS is empty — non-blocking, recommended-only. */
  dnsWarning: boolean;
  /** Any blocking error — disables the Create CTA. */
  formInvalid: boolean;
  /** Human-readable reason for a disabled CTA ("" when the form is valid). */
  ctaReason: string;
  /** The per-field messages the dialog renders. */
  messages: NetworkCreateMessages;
  /** Which scroll-spy rail groups should show an error marker. */
  errorGroups: { network: boolean; subnet: boolean };
}

/**
 * Resolve the full validation state for the create form in one pass. The DNS
 * *empty* warning never contributes to `formInvalid` — it is advisory only. A
 * malformed DNS entry does block: it is a guaranteed Neutron 400.
 */
export function validateNetworkCreate(form: NetworkCreateForm): NetworkCreateValidation {
  const subnetLive = !form.skipSubnet;

  const nameMsg = requiredError(form.name, "Name");
  const mtuMsg = numberRangeError(form.mtu, { min: MTU_MIN, integer: true }, "MTU");

  const subnetNameMsg = subnetLive
    ? maxLengthError(form.subnetName ?? "", SUBNET_NAME_MAX, "Subnet name")
    : undefined;

  // Emptiness is `requiredError`'s message and nothing else's; `cidrError` is
  // blank-tolerant by contract, so the `??` chain shows one message at a time.
  const cidrMsg = subnetLive
    ? (requiredError(form.cidr, "CIDR") ?? cidrError(form.cidr, form.ipVersion, "CIDR"))
    : undefined;

  // Shape first, then containment. Containment is IPv4-ONLY — `gatewayInCidrError`
  // is test-pinned as such, and wiring it on a v6 subnet would present a gate
  // that quietly does nothing. The v6 message therefore never mentions the CIDR.
  const gatewayMsg = subnetLive
    ? (ipShapeError(form.gateway, form.ipVersion, "Gateway IP") ??
      (form.ipVersion === "4"
        ? gatewayInCidrError(form.gateway, form.cidr, "Gateway IP")
        : undefined))
    : undefined;

  const dnsMsg = subnetLive ? dnsError(form.dns, form.ipVersion) : undefined;

  const nameBad = !!nameMsg;
  const mtuBad = !!mtuMsg;
  const subnetNameBad = !!subnetNameMsg;
  const cidrEmpty = !form.cidr.trim();
  const cidrBad = !!cidrMsg;
  const gatewayBad = !!gatewayMsg;
  const dnsBad = !!dnsMsg;
  const dnsWarning = subnetLive && !form.dns.trim();

  const formInvalid = nameBad || mtuBad || subnetNameBad || cidrBad || gatewayBad || dnsBad;

  // Reading order down the form, with MTU deliberately LAST rather than in its
  // rail position. MTU lives inside the collapsible "Advanced" group, whose
  // content is unmounted while collapsed, so a bad MTU can be the reason for a
  // disabled CTA while its message is not on screen at all. Naming it only when
  // nothing visible is wrong keeps the stated reason and the marked field the
  // same thing wherever possible.
  const ctaReason = nameMsg ?? subnetNameMsg ?? cidrMsg ?? gatewayMsg ?? dnsMsg ?? mtuMsg ?? "";

  return {
    nameBad,
    mtuBad,
    subnetNameBad,
    cidrEmpty,
    cidrBad,
    gatewayBad,
    dnsBad,
    dnsWarning,
    formInvalid,
    ctaReason,
    messages: {
      name: nameMsg,
      mtu: mtuMsg,
      subnetName: subnetNameMsg,
      cidr: cidrMsg,
      gateway: gatewayMsg,
      dns: dnsMsg,
    },
    errorGroups: {
      network: nameBad || mtuBad,
      subnet: subnetNameBad || cidrBad || gatewayBad || dnsBad,
    },
  };
}
