// Add-Rule dialog: presets + client-side validation + the port-range parser. Kept
// pure and separate from the dialog so the constraint logic is unit-testable
// and so the rule combinations Neutron rejects with 400 are caught BEFORE submit.
//
// A Preset is a convenience prefill only — it sets the Protocol + Port range and
// resets ICMP type/code, nothing more. The submitted draft always carries the
// live field values, so the builder reads protocol / portRange / icmp directly
// (never the preset key).

import { cidrError, maxLengthError, numberRangeError, requiredError } from "@/lib/validation/field-rules";

export interface RulePreset {
  key: string;
  label: string;
  /** Prefilled protocol ("any" / "tcp" / "udp" / "icmp"), or null for Custom. */
  proto: string | null;
  /** Prefilled Port-range string ("" = none, "22", "80,443", "1-65535"). */
  ports: string;
}

// Preset list: the common shapes plus a neutral "Custom". Options render the label ONLY
// (no "— TCP · 1-65535" suffix).
export const RULE_PRESETS: RulePreset[] = [
  { key: "allproto", label: "All Proto", proto: "any", ports: "" },
  { key: "alltcp", label: "All TCP", proto: "tcp", ports: "1-65535" },
  { key: "alludp", label: "All UDP", proto: "udp", ports: "1-65535" },
  { key: "icmp", label: "ICMP", proto: "icmp", ports: "" },
  { key: "web", label: "Web (80, 443)", proto: "tcp", ports: "80,443" },
  { key: "ssh", label: "SSH (22)", proto: "tcp", ports: "22" },
  { key: "custom", label: "Custom", proto: null, ports: "" },
];

/** Protocols that take a port range (the Port-range field is editable). */
export const PORT_PROTOCOLS = new Set(["tcp", "udp", "sctp", "dccp", "udplite"]);
/** Protocols whose two fields are ICMP type / code, not ports. */
export const ICMP_PROTOCOLS = new Set(["icmp", "icmpv6"]);

export interface AddRuleDraft {
  preset: string;
  direction: "ingress" | "egress";
  ethertype: "IPv4" | "IPv6";
  /** Selected protocol — always live (a preset just prefills it). */
  protocol: string;
  /** Custom protocol number (string from the input). */
  customProto: string;
  /** Single Port-range field: "" / "80" / "80,443" / "1-50000". */
  portRange: string;
  icmpType: string;
  icmpCode: string;
  remoteKind: "cidr" | "group" | "any";
  cidr: string;
  peerGroup: string;
  desc: string;
  touched: boolean;
}

/**
 * What one Add-rule submit did, as the dialog needs to hear it: `success`
 * closes, `error` keeps the dialog open with the fault, `partial` closes
 * because some rules landed and the form no longer describes reality (the
 * toast names which). See use-security-group-detail-actions.
 */
export type AddRuleOutcome =
  | { status: "success" }
  | { status: "partial" }
  | { status: "error"; message: string };

export interface AddRuleErrors {
  portRange?: string;
  customProto?: string;
  cidr?: string;
  desc?: string;
}

export function findPreset(key: string): RulePreset {
  return RULE_PRESETS.find((p) => p.key === key) ?? RULE_PRESETS[RULE_PRESETS.length - 1];
}

/* ----------------------------- port-range parser -------------------------- */

export interface PortRangeEntry {
  min: number;
  max: number;
}

export interface PortRangeResult {
  /** Normalized entries — ONE per port group. A list ("80,443") yields one entry
   *  per value (each min === max); a range ("1-50000") yields a single {min,max}.
   *  The caller fans this array out into N POST /security-group-rules. */
  entries: PortRangeEntry[];
  /** Set when the input can't be parsed; `entries` is then empty. */
  error?: string;
}

const PORT_SHAPE_ERROR = "Use a port (80), a list (80,443), or a range (8000-8080)";
const PORT_BOUNDS_ERROR = "Ports run from 1 to 65535";
const PORT_ORDER_ERROR = "The start of a range must not be higher than its end";

/** Neutron's own `description` column bound. */
export const DESCRIPTION_MAX = 255;

/**
 * Parse the single Port-range field into normalized entries. Accepts a single
 * port ("80" → one entry min=max=80), a comma list ("80,443" → one entry per
 * value), a range ("1-50000" → one {min,max}), and mixed lists ("80,1000-2000").
 * For ICMP / "any" / any non-port protocol the field contributes no port, so the
 * result is an empty entry set with no error. Rejects min>max, non-numeric, and
 * out-of-range (port < 1 or > 65535). Pure — exported for unit tests and for
 * the per-entry rule fan-out.
 */
export function parsePortRange(input: string, protocol: string): PortRangeResult {
  if (!PORT_PROTOCOLS.has(protocol)) return { entries: [] };
  const raw = input.trim();
  if (raw === "") return { entries: [] };

  const inRange = (n: number) => Number.isInteger(n) && n >= 1 && n <= 65535;
  const entries: PortRangeEntry[] = [];

  for (const token of raw.split(",").map((s) => s.trim()).filter(Boolean)) {
    const rangeMatch = token.match(/^(\d+)\s*-\s*(\d+)$/);
    if (rangeMatch) {
      const min = Number(rangeMatch[1]);
      const max = Number(rangeMatch[2]);
      if (!inRange(min) || !inRange(max)) return { entries: [], error: PORT_BOUNDS_ERROR };
      if (max < min) return { entries: [], error: PORT_ORDER_ERROR };
      entries.push({ min, max });
    } else if (/^\d+$/.test(token)) {
      const n = Number(token);
      if (!inRange(n)) return { entries: [], error: PORT_BOUNDS_ERROR };
      entries.push({ min: n, max: n });
    } else if (/^-\d+$/.test(token)) {
      // A negative number is a port the user meant, out of bounds — not a
      // malformed shape. Saying "run from 1 to 65535" is the useful answer.
      return { entries: [], error: PORT_BOUNDS_ERROR };
    } else {
      return { entries: [], error: PORT_SHAPE_ERROR };
    }
  }

  return { entries };
}

/** Validate the draft against the constraints Neutron enforces (so it never 400s):
 *  the Port-range field (port protocols only), a custom protocol number 0–255, and
 *  a well-formed CIDR whose family matches the ether type. Pure. */
export function validateAddRule(v: AddRuleDraft): AddRuleErrors {
  const errs: AddRuleErrors = {};

  if (PORT_PROTOCOLS.has(v.protocol) && v.portRange.trim()) {
    const parsed = parsePortRange(v.portRange, v.protocol);
    if (parsed.error) errs.portRange = parsed.error;
  }

  if (v.protocol === "custom") {
    const bad =
      requiredError(v.customProto, "Protocol number") ??
      numberRangeError(v.customProto, { min: 0, max: 255, integer: true }, "Protocol number");
    if (bad) errs.customProto = bad;
  }

  // Neutron caps `description` at 255 and answers a longer one with a 400 that
  // echoes the whole string back into the toast.
  //
  // Deliberately NOT `astralCharError` too, unlike the security group's own
  // description in EditSecurityGroupDialog (same dialog family, same
  // field-rules module). Neutron's utf8mb3 columns can answer astral characters
  // with a 500 on the group description (see EditSecurityGroupDialog; upstream
  // source; not observed); whether a RULE description hits the same column is
  // unprobed, so adding the check here would be a guess. The asymmetry is
  // deliberate.
  const descBad = maxLengthError(v.desc, DESCRIPTION_MAX, "Description");
  if (descBad) errs.desc = descBad;

  // Remote = CIDR means a CIDR. An empty field must not pass: the builder would
  // drop `remote_ip_prefix` from the body, which Neutron reads as "from
  // anywhere", so the rule would silently stop matching what was selected. Shape
  // is the SHARED rule (field-rules.cidrError), never a private copy; the family
  // check stays here because it is about the draft's ether type, not about the
  // value.
  if (v.remoteKind === "cidr") {
    const cidr = v.cidr.trim();
    const looksV6 = cidr.includes(":");
    const looksV4 = /^\d{1,3}(\.\d{1,3}){3}\/\d{1,3}$/.test(cidr);

    if (!cidr) {
      // No hardcoded example here — one would have to pick a family, and
      // AddRuleDialog's own hint already shows a worked example for whichever
      // ether type is currently selected (never a fixed IPv4 one that could
      // contradict an IPv6 field). See AddRuleDialog.tsx's CIDR_EXAMPLE.
      errs.cidr = "Enter a CIDR, or set Remote to Any for any source";
    } else if (looksV6 && v.ethertype !== "IPv6") {
      errs.cidr = "This is an IPv6 CIDR: set Ether type to IPv6, or use an IPv4 CIDR";
    } else if (looksV4 && v.ethertype !== "IPv4") {
      errs.cidr = "This is an IPv4 CIDR: set Ether type to IPv4, or use an IPv6 CIDR";
    } else {
      // `hasErrors` counts KEYS, so an `undefined` value would still read as an
      // error — only assign when the rule actually failed.
      const bad = cidrError(cidr, v.ethertype === "IPv6" ? "6" : "4", "CIDR");
      if (bad) errs.cidr = bad;
    }
  }

  return errs;
}

export function hasErrors(errs: AddRuleErrors): boolean {
  return Object.keys(errs).length > 0;
}

export function initialDraft(): AddRuleDraft {
  return {
    preset: "custom",
    direction: "ingress",
    ethertype: "IPv4",
    protocol: "tcp",
    customProto: "6",
    portRange: "",
    icmpType: "",
    icmpCode: "",
    remoteKind: "cidr",
    cidr: "0.0.0.0/0",
    peerGroup: "self",
    desc: "",
    touched: false,
  };
}
