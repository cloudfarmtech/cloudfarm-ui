/**
 * lb-create-validate.ts — the requiredness/format layer over the Load Balancer
 * create form. PURE. Requiredness is deliberately NOT baked into the body
 * assembler (which is API-honest-optional); this module is where the form's
 * gating lives, feeding both the per-field `FormField` messages and
 * CreateShell's `sections[].error`.
 *
 * Every rule COMPOSES `src/lib/validation/field-rules.ts` — the product's one
 * shared rule set (docs/UI-CONVENTIONS.md, "Field validation"). The only regex
 * written here is Octavia's own `expected_codes` pattern, transcribed verbatim
 * from the service's 400 (see EXPECTED_CODES_RE).
 *
 * Guards the field constraints Octavia would otherwise 400 on: VIP source
 * required, port 1–65535, IPv4/IPv6 member address, retries 1–10, the
 * health-monitor `timeout < delay` rule, the character rule that keeps an emoji
 * name out of the database, the VIP address shape and its containment in the
 * chosen subnet, and the health monitor's expected codes and URL path.
 *
 * Results are per FIELD, so every field can carry its own message and
 * `aria-invalid`. A section's error is the FIRST of its field errors VERBATIM,
 * so the inline message and the CTA reason are always the same string.
 */

import type { LbProvider } from "@/lib/openstack/octavia";
import {
  astralCharError,
  cidrError,
  integerError,
  ipv4InCidr,
  isValidIpv4,
  isValidIpv6,
  numberRangeError,
  requiredError,
} from "@/lib/validation/field-rules";
import {
  listenerTlsErrors,
  poolTlsErrors,
  type ListenerTlsInput,
  type PoolTlsInput,
  type TlsFieldKey,
} from "./lb-tls-rules";

/* --------------------------------- atoms ---------------------------------- */

/**
 * IPv4 or IPv6, family inferred — Octavia's own words for `vip_address` and a
 * member address are "Value should be IPv4 or IPv6 format". Both predicates
 * come from the shared module; this file carries no copies of its own.
 */
export function isValidIpAddress(addr: string): boolean {
  const v = addr.trim();
  if (!v) return false;
  return isValidIpv4(v) || isValidIpv6(v);
}

/**
 * Octavia's `expected_codes` pattern, transcribed CHARACTER FOR CHARACTER from
 * the service's own 400:
 *
 *   Invalid input for field/attribute expected_codes. Value: 'abc'. Value
 *   should match the pattern ^(\d{3}(\s*,\s*\d{3})*)$|^(\d{3}-\d{3})$
 *
 * Deliberately NOT tightened to real HTTP statuses: `999` matches this pattern,
 * Octavia accepts it and the load balancer is created. That is Octavia's rule,
 * and refusing it would be a client rule stricter than the backend.
 */
const EXPECTED_CODES_RE = /^(\d{3}(\s*,\s*\d{3})*)$|^(\d{3}-\d{3})$/;

/** Port range, shared by the listener and every member row. */
const PORT_RANGE = { min: 1, max: 65535, integer: true } as const;
/** Octavia's health-monitor retry range. */
const RETRY_RANGE = { min: 1, max: 10, integer: true } as const;
/** Member weight: 0 (drain) .. 256. */
const WEIGHT_RANGE = { min: 0, max: 256, integer: true } as const;

/* ------------------------------ form model -------------------------------- */

/** Every validated field on the screen — the key is the field, not the section. */
export type LbFieldKey =
  | "name"
  | "vipNetwork"
  | "vipSubnet"
  | "vipPort"
  | "vipAddress"
  | "listenerName"
  | "listenerPort"
  | "listenerConnLimit"
  | "listenerTimeoutClient"
  | "listenerTimeoutInspect"
  | "listenerTimeoutConnect"
  | "listenerTimeoutData"
  | "poolName"
  | "cookieName"
  | "members"
  | "hmRetries"
  | "hmRetriesDown"
  | "hmDelay"
  | "hmTimeout"
  | "hmCodes"
  | "hmUrl"
  | TlsFieldKey;

export type LbFieldErrors = Partial<Record<LbFieldKey, string>>;

export interface LbCreateValidationInput {
  provider: LbProvider;
  /** LB name — required (Octavia allows unnamed, but this form requires it). */
  name: string;
  /** VIP source mode — Network (network + subnet) or an existing Port. */
  vipType: "network" | "port";
  /** Resolved when a network + subnet are both chosen (network mode). */
  vipSubnetId?: string;
  /** The chosen VIP network (network mode) — gates the "select a network" message. */
  vipNetworkId?: string;
  /** The chosen subnet's CIDR, when known — backs the containment check that
   *  turns a `500` wrapping a `400` into a field message. */
  vipSubnetCidr?: string;
  /** Resolved when an existing port is chosen (port mode). */
  vipPortId?: string;
  /** Optional fixed VIP — blank means "let Octavia allocate one". */
  vipAddress: string;
  /** Listener/pool/health-monitor are each opt-in ("Add …" vs "Skip for now").
   *  A skipped node is not validated, and gates the ones that depend on it:
   *  pool needs a listener, members + HM need a pool. */
  listenerIncluded: boolean;
  /** RAW field text for every number — see the note on `validateLbCreate`. */
  listener: { name: string; protocol: string; protocolPort: string };
  /** Listener TLS, present only when the wizard is on a terminating protocol.
   *  Absent means "this form has no TLS", not "TLS is empty". */
  listenerTls?: ListenerTlsInput;
  /** Listener tuning, present only when the provider takes it (amphora). Each
   *  is OPTIONAL — blank means Octavia's default — and a whole number when set. */
  listenerAdvanced?: {
    connectionLimit: string;
    timeoutClientData: string;
    timeoutTcpInspect: string;
    timeoutMemberConnect: string;
    timeoutMemberData: string;
  };
  poolIncluded: boolean;
  pool: { name: string; algorithm: string; sessionPersistence?: string; cookieName?: string };
  /** Pool re-encryption; absent for the same reason. */
  poolTls?: PoolTlsInput;
  members: { address: string; protocolPort: string; weight?: string }[];
  hmIncluded: boolean;
  healthMonitor?: {
    type: string;
    delay: string;
    timeout: string;
    maxRetries: string;
    maxRetriesDown?: string;
    /** HTTP-family monitors only — the other types never send these two. */
    httpFamily?: boolean;
    expectedCodes?: string;
    urlPath?: string;
  };
  /**
   * Whether a submit has already been REJECTED. It gates the MESSAGES only, not
   * `ok`: an emptiness message ("… is required", "Select a …") appears only once
   * a submit has been blocked, so a pristine form shows nothing; every format,
   * range and character message marks its field the moment it is typed, so a
   * refused input never leaves a live CTA to swallow the click
   * (docs/UI-CONVENTIONS.md, "Field validation").
   */
  touched: boolean;
}

export interface LbCreateValidationResult {
  /** True validity — UNGATED by `touched`. This is what gates the submit. */
  ok: boolean;
  /** Every field error, ungated. */
  fields: LbFieldErrors;
  /** Field errors as they should be RENDERED (emptiness gated on `touched`). */
  shown: LbFieldErrors;
  /** Per-section error strings (undefined = section OK), mapped 1:1 onto the
   *  CreateShell section ids and derived from `shown` — the FIRST field error
   *  of the section, verbatim. */
  loadBalancer?: string;
  listener?: string;
  pool?: string;
  members?: string;
  healthMonitor?: string;
}

/** Which fields belong to which CreateShell section, in message-precedence order. */
const SECTION_FIELDS: Record<
  "loadBalancer" | "listener" | "pool" | "members" | "healthMonitor",
  LbFieldKey[]
> = {
  loadBalancer: ["name", "vipNetwork", "vipSubnet", "vipPort", "vipAddress"],
  listener: [
    "listenerName",
    "listenerPort",
    "tlsCertificate",
    "tlsClientCa",
    "tlsCrl",
    "tlsVersions",
    "tlsAlpn",
    "tlsCiphers",
    "listenerConnLimit",
    "listenerTimeoutClient",
    "listenerTimeoutInspect",
    "listenerTimeoutConnect",
    "listenerTimeoutData",
  ],
  pool: [
    "poolName",
    "cookieName",
    "poolTlsCrl",
    "poolTlsVersions",
    "poolTlsAlpn",
    "poolTlsCiphers",
  ],
  members: ["members"],
  healthMonitor: ["hmRetries", "hmRetriesDown", "hmDelay", "hmTimeout", "hmCodes", "hmUrl"],
};

/** A member row with a blank address is treated as an unfilled row → omitted,
 *  never errored (mirrors the assembler's blank-row filtering). */
function memberIsFilled(m: { address: string }): boolean {
  return m.address.trim().length > 0;
}

/**
 * Validates the create form.
 *
 * Numeric fields arrive as RAW STRINGS so `numberRangeError` can see `1.5` as a
 * fraction rather than as an already-coerced number, and so a blank field reads
 * as "required" rather than as 0.
 */
export function validateLbCreate(input: LbCreateValidationInput): LbCreateValidationResult {
  const fields: LbFieldErrors = {};
  /** Field keys whose message is an emptiness/selection one — gated on `touched`. */
  const blank = new Set<LbFieldKey>();

  const fail = (key: LbFieldKey, msg: string | undefined, kind: "blank" | "rule" = "rule") => {
    if (!msg || fields[key]) return;
    fields[key] = msg;
    if (kind === "blank") blank.add(key);
  };

  /* ---- Load balancer — name, VIP source, VIP address --------------------- */

  fail("name", requiredError(input.name, "Name"), "blank");
  // A name such as `vt-🚀-emoji` reaches Octavia, which answers with a pymysql
  // DataError quoting its own schema and the INSERT statement. A mutation failure
  // prints the backend fault verbatim (CONTRIBUTING.md, "Required states"), so the
  // input is kept out of the database rather than the fault rewritten.
  fail("name", astralCharError(input.name, "Name"));

  if (input.vipType === "network") {
    if (!input.vipNetworkId) fail("vipNetwork", "Select a VIP network", "blank");
    else if (!input.vipSubnetId) fail("vipSubnet", "Select a VIP subnet", "blank");
  } else if (!input.vipPortId) {
    fail("vipPort", "Select a VIP port", "blank");
  }

  // Blank is valid — it means "let Octavia allocate the VIP".
  const vip = input.vipAddress.trim();
  if (vip) {
    if (!isValidIpAddress(vip)) {
      fail("vipAddress", "VIP address must be a valid IPv4 or IPv6 address");
    } else if (
      isValidIpv4(vip) &&
      input.vipSubnetCidr &&
      !cidrError(input.vipSubnetCidr, "4", "VIP subnet")
    ) {
      // A VIP outside its subnet returns a 500 wrapping a 400
      // ("Provider 'amphora' reports error: BadRequestException: 400") that
      // names no field at all. IPv4 ONLY — `ipv4InCidr` has no v6 arithmetic,
      // so a v6 VIP or a v6 subnet is left to Octavia rather than checked by a
      // gate that quietly does nothing.
      if (!ipv4InCidr(vip, input.vipSubnetCidr)) {
        fail("vipAddress", "VIP address must be inside the VIP subnet");
      }
    }
  }

  /* ---- Listener ---------------------------------------------------------- */

  if (input.listenerIncluded) {
    fail("listenerName", requiredError(input.listener.name, "Name"), "blank");
    // Same DB column class as the load balancer's own name — one submit creates
    // all three, so an emoji here produces the identical failure and the
    // identical disclosure.
    fail("listenerName", astralCharError(input.listener.name, "Name"));
    fail("listenerPort", requiredError(input.listener.protocolPort, "Port"), "blank");
    fail("listenerPort", numberRangeError(input.listener.protocolPort, PORT_RANGE, "Port"));
  }

  // Integrality only: the bounds on these five are Octavia's to state, and a
  // fraction or `abc` would otherwise reach the body as `NaN` or be truncated.
  const adv = input.listenerAdvanced;
  if (input.listenerIncluded && adv) {
    fail("listenerConnLimit", integerError(adv.connectionLimit, "Connection limit"));
    fail("listenerTimeoutClient", integerError(adv.timeoutClientData, "Client data timeout"));
    fail("listenerTimeoutInspect", integerError(adv.timeoutTcpInspect, "TCP inspect timeout"));
    fail("listenerTimeoutConnect", integerError(adv.timeoutMemberConnect, "Member connect timeout"));
    fail("listenerTimeoutData", integerError(adv.timeoutMemberData, "Member data timeout"));
  }

  // TLS errors are already field-attributed by lb-tls-rules. Most of them
  // describe a combination the operator ACTIVELY CHOSE — client authentication
  // without a CA, a revocation list without one — and mark their field at
  // once, like every other rule in this form.
  //
  // `tlsCertificate` is the exception and is emptiness-gated. "Select a
  // certificate, or add one under SNI" is a selection the operator has YET TO
  // REACH, not a contradiction they created: marking the field red the moment
  // TERMINATED_HTTPS is chosen would flag it before they could possibly have
  // picked anything. That is precisely the case the global emptiness reveal
  // exists for — see `touched`'s own note in `LoadBalancersCreateClient`.
  const TLS_BLANK_KEYS = new Set<LbFieldKey>(["tlsCertificate"]);
  if (input.listenerIncluded && input.listenerTls) {
    for (const [key, message] of Object.entries(listenerTlsErrors(input.listenerTls))) {
      const k = key as LbFieldKey;
      fail(k, message, TLS_BLANK_KEYS.has(k) ? "blank" : "rule");
    }
  }

  /* ---- Pool -------------------------------------------------------------- */

  const poolActive = input.listenerIncluded && input.poolIncluded;
  if (poolActive && input.poolTls) {
    for (const [key, message] of Object.entries(poolTlsErrors(input.poolTls))) {
      fail(key as LbFieldKey, message);
    }
  }
  if (poolActive) {
    fail("poolName", requiredError(input.pool.name, "Name"), "blank");
    fail("poolName", astralCharError(input.pool.name, "Name"));
    if (
      input.provider !== "ovn" &&
      input.pool.sessionPersistence === "APP_COOKIE" &&
      !input.pool.cookieName?.trim()
    ) {
      fail("cookieName", "App cookie name is required", "blank");
    }

    // Members belong to the pool — every FILLED row needs a valid address + port.
    for (const m of input.members.filter(memberIsFilled)) {
      if (!isValidIpAddress(m.address.trim())) {
        fail("members", "Enter a valid IPv4 or IPv6 address for every member");
        break;
      }
      if (numberRangeError(m.protocolPort, PORT_RANGE, "Port")) {
        fail("members", "Enter a port between 1 and 65535 for every member");
        break;
      }
      if (m.weight != null && m.weight !== "" && numberRangeError(m.weight, WEIGHT_RANGE, "Weight")) {
        fail("members", "Member weight must be between 0 and 256");
        break;
      }
    }
  }

  /* ---- Health monitor ---------------------------------------------------- */

  const hm = input.healthMonitor;
  if (poolActive && input.hmIncluded && hm) {
    fail("hmRetries", requiredError(hm.maxRetries, "Max retries"), "blank");
    fail("hmRetries", numberRangeError(hm.maxRetries, RETRY_RANGE, "Max retries"));
    if (hm.maxRetriesDown != null && hm.maxRetriesDown !== "") {
      fail("hmRetriesDown", numberRangeError(hm.maxRetriesDown, RETRY_RANGE, "Max retries down"));
    }

    fail("hmDelay", requiredError(hm.delay, "Delay"), "blank");
    fail("hmDelay", numberRangeError(hm.delay, { min: 1, integer: true }, "Delay"));
    fail("hmTimeout", requiredError(hm.timeout, "Timeout"), "blank");
    fail("hmTimeout", numberRangeError(hm.timeout, { min: 1, integer: true }, "Timeout"));
    // Octavia enforces `timeout` strictly below `delay`.
    if (!fields.hmDelay && !fields.hmTimeout && Number(hm.timeout) >= Number(hm.delay)) {
      fail("hmTimeout", "Timeout must be less than delay");
    }

    if (hm.httpFamily) {
      // Both fields are only sent for an HTTP-family monitor, so a stale value
      // left behind by a type switch must not block a submit that never carries
      // it.
      const codes = (hm.expectedCodes ?? "").trim();
      if (codes && !EXPECTED_CODES_RE.test(codes)) {
        fail("hmCodes", "Expected codes must be 200, a list like 200,202, or a range like 200-299");
      }
      // Octavia's own message is only "Value must be a valid URL Path string";
      // the one condition every Octavia release agrees on is the leading slash
      // (`healthz` fails it). Deliberately no character allow-list on top of it.
      const path = (hm.urlPath ?? "").trim();
      if (path && !path.startsWith("/")) fail("hmUrl", "URL path must start with /");
    }
  }

  /* ---- reveal ------------------------------------------------------------ */

  const shown: LbFieldErrors = {};
  for (const [key, msg] of Object.entries(fields) as [LbFieldKey, string][]) {
    if (input.touched || !blank.has(key)) shown[key] = msg;
  }

  const result: LbCreateValidationResult = {
    ok: Object.keys(fields).length === 0,
    fields,
    shown,
  };
  for (const [section, keys] of Object.entries(SECTION_FIELDS)) {
    const first = keys.map((k) => shown[k]).find(Boolean);
    if (first) result[section as keyof typeof SECTION_FIELDS] = first;
  }
  return result;
}
