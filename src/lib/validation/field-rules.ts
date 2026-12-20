/**
 * field-rules.ts — the product's ONE shared set of client-side field-validation
 * rules.
 *
 * One shared set keeps the same input from being refused in one dialog and
 * forwarded to the backend in the next, which is what happens when every create
 * surface carries its own CIDR check, its own (or no) integer check and no
 * astral-character guard.
 *
 * Pure, side-effect-free and Node-import-safe: no React, no `src/app` imports,
 * no browser or backend needed to assert any branch under vitest.
 *
 * ## Message contract
 *
 * Every rule returns `string | undefined` — the message on failure, `undefined`
 * when the value is acceptable — so the result drops straight into
 * `FormField`'s `error` prop (`src/components/patterns/FormField.tsx`), which
 * wires `aria-invalid`/`aria-describedby` from it. Callers pass the
 * user-facing field label, so one rule serves many fields.
 *
 * Copy follows docs/UI-CONVENTIONS.md § Voice, plus: a validation message is ONE clause with NO
 * trailing full stop, never two sentences; calm, stating the rule or the next step; no emoji, no
 * exclamation marks, no `Error:`; and no API tokens — no raw enums, service names or endpoint
 * paths.
 *
 * ## Blank policy
 *
 * Emptiness is reported by `requiredError` and by nothing else. Every other
 * rule returns `undefined` for a blank value, so a caller composes
 * `requiredError(v, label) ?? cidrError(v, "4", label)` and the user sees one
 * message at a time rather than "required" and "malformed" together. This
 * mirrors how `network-create-validate.ts` already separates `cidrEmpty` from
 * `cidrBad`. Two rules are blank-tolerant for a semantic reason rather than a
 * layering one, and say so on their own doc comments: `gatewayInCidrError`
 * (blank genuinely means "no gateway") and `internalHostWarning` (a warning,
 * which never blocks anything).
 */

// ─── text ─────────────────────────────────────────────────────────────────────

/** `${label} is required` when the value is empty or whitespace-only. */
export function requiredError(value: string, label: string): string | undefined {
  return value.trim() ? undefined : `${label} is required`;
}

/**
 * Length ceiling, counted on the TRIMMED value because every surface trims
 * before sending — a name padded to the limit with spaces is not over it.
 */
export function maxLengthError(value: string, max: number, label: string): string | undefined {
  return value.trim().length > max ? `${label} must be ${max} characters or fewer` : undefined;
}

/**
 * Astral-plane (4-byte UTF-8) characters only.
 *
 * The backend failure class, observed by posting names to the proxy directly:
 *
 * | Name               | Result                                        |
 * |--------------------|-----------------------------------------------|
 * | `тест-ру` Cyrillic | 202 created                                   |
 * | `日本語` CJK        | 202 created                                   |
 * | `ascii-ok`         | 202 created                                   |
 * | `🚀emoji`           | 500 — a `utf8mb3` column in the backing store |
 *
 * So this rule accepts Cyrillic and CJK and rejects ONLY U+10000–U+10FFFF. Deliberately NOT a
 * printable-ASCII allow-list, and deliberately NOT the Key Pair charset rule (`Use letters, digits,
 * spaces, hyphens and underscores`): either would refuse names the backend accepts, which would be a new
 * defect. Everything below U+10000 encodes in at most 3 bytes and stays valid here — including a
 * BMP emoji such as ❤ (U+2764), with or without a variation selector.
 */
const ASTRAL_RE = /[\u{10000}-\u{10FFFF}]/u;

export function astralCharError(value: string, label: string): string | undefined {
  // Contraction with the curly apostrophe, the product-wide convention
  // (docs/UI-CONVENTIONS.md § Voice).
  return ASTRAL_RE.test(value)
    ? `${label} can’t contain emoji or other 4-byte characters`
    : undefined;
}

// ─── numbers ──────────────────────────────────────────────────────────────────

/**
 * Plain decimal notation. Deliberately excludes hex (`0x10`) and exponent
 * (`1e3`) forms, which `Number()` would happily coerce — they fall into the
 * "not a number" branch instead of silently becoming 16 and 1000.
 */
const DECIMAL_RE = /^[+-]?(\d+\.?\d*|\.\d+)$/;

function toDecimal(value: string): number | undefined {
  const v = value.trim();
  if (!DECIMAL_RE.test(v)) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Whole-number rule. A numeric field without an integer check silently rounds
 * instead: `Size = 1.5` produces a 1 GiB volume and `Worker count = 1.5`
 * produces `node_count: 1`.
 *
 * Notation vs value: the rule is about the VALUE, not how it is typed, so
 * `1.0` and `1.` both PASS — they are the integer 1, and the backend accepts
 * them. Only a fractional value (`1.5`) or a non-decimal string (`abc`,
 * `0x10`, `1e3`) fails. Refusing `1.0` would be a client rule stricter than
 * the backend, which is exactly the class of defect this module exists to
 * remove.
 *
 * Scope: integrality only. `-1` and `0` pass here; floors and ceilings belong
 * to `numberRangeError`.
 */
export function integerError(value: string, label: string): string | undefined {
  if (!value.trim()) return undefined;
  const n = toDecimal(value);
  if (n === undefined || !Number.isInteger(n)) return `${label} must be an integer`;
  return undefined;
}

export interface NumberRangeOptions {
  /** Inclusive floor. Omit for no floor. */
  min?: number;
  /** Inclusive ceiling. Omit for no ceiling — none is invented. */
  max?: number;
  /** Also require a whole number (same rule as `integerError`). */
  integer?: boolean;
}

/**
 * Composed numeric rule covering "at least N", "between N and M" and "no more
 * than M". The caller supplies the bound; this supplies the grammar.
 *
 * A floor with no ceiling lets `Worker count = 999999999` or `Count = 999999999`
 * through to the backend verbatim. When `max` is omitted no ceiling is invented
 * — the caller must pass the one its API actually has.
 */
export function numberRangeError(
  value: string,
  opts: NumberRangeOptions,
  label: string,
): string | undefined {
  if (!value.trim()) return undefined;

  const n = toDecimal(value);
  // One message per intent: with `integer` set, a non-numeric string reads the
  // same here as it does from `integerError`, so a field does not change its
  // wording depending on which rule the caller happened to wire.
  if (n === undefined) return `${label} must be ${opts.integer ? "an integer" : "a number"}`;
  if (opts.integer && !Number.isInteger(n)) return `${label} must be an integer`;

  const { min, max } = opts;
  const belowMin = min !== undefined && n < min;
  const aboveMax = max !== undefined && n > max;
  if (!belowMin && !aboveMax) return undefined;

  if (min !== undefined && max !== undefined) return `${label} must be between ${min} and ${max}`;
  if (belowMin) return `${label} must be at least ${min}`;
  return `${label} must be no more than ${max}`;
}

// ─── addresses ────────────────────────────────────────────────────────────────

/**
 * Dotted-quad IPv4, each octet 0–255, exactly four. Ported from
 * `network-create-validate.ts`'s `isValidIpv4` rather than reinvented; octet
 * leading zeros are accepted there and stay accepted here, since tightening
 * that would refuse values the backend takes.
 */
export function isValidIpv4(value: string): boolean {
  const parts = value.trim().split(".");
  if (parts.length !== 4) return false;
  return parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255);
}

/**
 * Reasonably valid IPv6: at most one `::` run, full 8-group form, 1–4 hex
 * digits per group. Ported from `network-create-validate.ts`'s `isValidIpv6` —
 * this module may not import from `src/app`, so the logic is carried across
 * rather than re-derived. It is a UI guard, not a parser.
 */
export function isValidIpv6(value: string): boolean {
  const s = value.trim();
  if (!s || s.indexOf(":") === -1) return false;

  const isGroup = (g: string) => /^[0-9a-fA-F]{1,4}$/.test(g);
  const runs = s.split("::");
  if (runs.length > 2) return false; // at most one `::`

  if (runs.length === 2) {
    const head = runs[0] === "" ? [] : runs[0].split(":");
    const tail = runs[1] === "" ? [] : runs[1].split(":");
    if ([...head, ...tail].some((g) => !isGroup(g))) return false;
    // `::` stands for at least one zero group, so head+tail must leave room.
    return head.length + tail.length <= 7;
  }

  const groups = s.split(":");
  if (groups.length !== 8) return false;
  return groups.every(isGroup);
}

/** `${label} must be a valid IPv4 address` — a bare address, no prefix. */
export function ipv4Error(value: string, label: string): string | undefined {
  if (!value.trim()) return undefined;
  return isValidIpv4(value) ? undefined : `${label} must be a valid IPv4 address`;
}

export type IpVersion = "4" | "6";

/**
 * Prefix length: digits with no leading zero (bare `0` allowed). This is the
 * strictest of the three implementations being consolidated — k8s's and
 * Databases' `\d{1,2}` reject `/024`, while network's `/^\d{1,3}$/` accepts it
 * because `Number("024") === 24`. Written as a no-leading-zero rule instead of
 * a two-digit rule so IPv6 can still reach `/128`.
 */
const PREFIX_RE = /^(0|[1-9]\d{0,2})$/;

/**
 * The consolidated CIDR shape check, at least as strict as each of the three
 * implementations it replaces:
 *   - `src/app/[type]/new/_lib/network-create-validate.ts` (v4 + v6)
 *   - `src/app/[type]/new/_lib/k8s-create-validate.ts` (v4)
 *   - `src/app/[type]/new/_lib/databases-create-form.ts` (v4)
 *
 * Shape only — host bits set is VALID. `10.78.0.1/24` is accepted because
 * Neutron normalises it to the network address.
 */
export function cidrError(value: string, ipVersion: IpVersion, label: string): string | undefined {
  const bad =
    ipVersion === "6" ? `${label} must be a valid IPv6 CIDR` : `${label} must be a valid IPv4 CIDR`;

  const v = value.trim();
  if (!v) return undefined;

  const parts = v.split("/");
  if (parts.length !== 2) return bad;
  const [addr, prefixStr] = parts;
  if (!PREFIX_RE.test(prefixStr)) return bad;
  const prefix = Number(prefixStr);

  if (ipVersion === "6") {
    return isValidIpv6(addr) && prefix <= 128 ? undefined : bad;
  }
  return isValidIpv4(addr) && prefix <= 32 ? undefined : bad;
}

/**
 * Boolean form of `cidrError` for callers that style or filter one value on its
 * own. `cidrError` is blank-tolerant (emptiness is `requiredError`'s message),
 * so blank is screened out here: an empty value is not a range, and dropping
 * the guard would make a blank entry read as valid.
 */
export function isValidCidr(value: string, ipVersion: IpVersion): boolean {
  return String(value).trim() !== "" && !cidrError(value, ipVersion, "CIDR");
}

/** IPv4 dotted-quad → unsigned 32-bit. Ported from `router-create-validate.ts`. */
function ipv4ToInt(addr: string): number {
  return (
    addr
      .trim()
      .split(".")
      .reduce((acc, oct) => (acc << 8) + (Number(oct) & 0xff), 0) >>> 0
  );
}

/**
 * True when an IPv4 address sits inside an IPv4 CIDR. The arithmetic is ported
 * verbatim from `src/app/[type]/new/_lib/router-create-validate.ts`, where it
 * already backs the router's static-route reachability check.
 */
export function ipv4InCidr(addr: string, cidr: string): boolean {
  const [net, prefixStr] = cidr.trim().split("/");
  if (!isValidIpv4(addr) || !isValidIpv4(net ?? "")) return false;
  const prefix = Number(prefixStr);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (ipv4ToInt(addr) & mask) === (ipv4ToInt(net) & mask);
}

/**
 * Containment rule for a subnet gateway. Blank is VALID — it means "no
 * gateway", which is a real choice, not an omission.
 *
 * Without this rule, gateway `10.99.99.99` against CIDR `10.77.0.0/24` is sent to
 * the backend and creates a subnet whose gateway is unreachable, even though
 * the field's own hint promises the gateway is inside the CIDR.
 *
 * Scope: containment only. A malformed gateway is `ipv4Error`'s message, and a
 * missing or malformed CIDR is the CIDR field's own message — reporting either
 * here would put a second error on the wrong field, so both return `undefined`.
 *
 * IPv4 ONLY. An IPv6 gateway or an IPv6 CIDR returns `undefined` — v6
 * containment is not implemented. Networks create offers both ip_versions, so a
 * caller that wires this on a v6 subnet gets a gate that quietly does nothing.
 * Either restrict the call site to `ipVersion === "4"` or implement v6 here
 * first; do not present this as a v6 check.
 */
export function gatewayInCidrError(
  gateway: string,
  cidr: string,
  label: string,
): string | undefined {
  const g = gateway.trim();
  if (!g) return undefined; // blank means no gateway
  if (!isValidIpv4(g)) return undefined; // shape is ipv4Error's message
  if (!cidr.trim()) return undefined; // the CIDR field's own message
  if (cidrError(cidr, "4", label)) return undefined; // ditto, malformed CIDR
  return ipv4InCidr(g, cidr)
    ? undefined
    : `${label} must be inside the CIDR, or blank for no gateway`;
}

/** Shape check for one address in the family the subnet is being created in. */
function ipOfFamily(addr: string, ipVersion: IpVersion): boolean {
  return ipVersion === "6" ? isValidIpv6(addr) : isValidIpv4(addr);
}

function familyLabel(ipVersion: IpVersion): string {
  return ipVersion === "6" ? "IPv6" : "IPv4";
}

/**
 * Every entry of a free-text nameserver field must be an address of the
 * subnet's own family.
 *
 * The dialog validates CIDR and gateway instantly, so this field needs a rule too: without one a
 * typo travels to Neutron, comes back as a 400, and takes the whole form with it, because the
 * dialog closes on submit. Neutron's own message is good ("'999.1.1.1' is not a valid nameserver");
 * the point of catching it here is the round trip and the lost form, not the wording.
 *
 * Blank is VALID — a subnet with no resolvers is a real choice, and the field
 * already carries its own hint saying what that costs.
 */
export function dnsNameserversError(
  value: string,
  ipVersion: IpVersion,
  label: string,
): string | undefined {
  const entries = value.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
  const bad = entries.find((e) => !ipOfFamily(e, ipVersion));
  return bad === undefined
    ? undefined
    : `${label}: “${bad}” is not a valid ${familyLabel(ipVersion)} address`;
}

/**
 * Allocation-pool rows: each side an address of the subnet's family, the start
 * not after the end, and the range inside the CIDR.
 *
 * Without a rule, `start > end`, a pool outside the CIDR and a bare `abc` all
 * reach Neutron.
 *
 * A half-filled row is NOT an error. The user is still typing, and the payload
 * builder drops any row missing a side, so reporting it would flag a state the
 * form legitimately passes through.
 *
 * Ordering and containment are IPv4 ONLY, matching `gatewayInCidrError`: v6
 * containment is not implemented, so a v6 row is shape-checked and otherwise
 * left to Neutron rather than passed through a gate that quietly does nothing.
 */
export function allocationPoolsError(
  rows: ReadonlyArray<readonly [string, string]>,
  cidr: string,
  ipVersion: IpVersion,
): string | undefined {
  for (let i = 0; i < rows.length; i++) {
    const start = (rows[i][0] ?? "").trim();
    const end = (rows[i][1] ?? "").trim();
    if (!start || !end) continue; // still being typed; the builder drops it
    const where = `Allocation pool ${i + 1}`;

    const malformed = [start, end].find((a) => !ipOfFamily(a, ipVersion));
    if (malformed !== undefined) {
      return `${where}: “${malformed}” is not a valid ${familyLabel(ipVersion)} address`;
    }
    if (ipVersion !== "4") continue;

    if (ipv4ToInt(start) > ipv4ToInt(end)) {
      return `${where}: the start must not come after the end`;
    }
    // A missing or malformed CIDR is the CIDR field's own message.
    if (!cidr.trim() || cidrError(cidr, "4", "CIDR")) continue;
    if (!ipv4InCidr(start, cidr) || !ipv4InCidr(end, cidr)) {
      return `${where}: ${start}–${end} is outside the CIDR`;
    }
  }
  return undefined;
}

// ─── keys ─────────────────────────────────────────────────────────────────────

/**
 * Any `-----BEGIN … PRIVATE KEY-----` PEM header: OPENSSH, RSA, EC, DSA,
 * PKCS#8 (`-----BEGIN PRIVATE KEY-----`) and `ENCRYPTED PRIVATE KEY`.
 * Case-insensitive.
 */
const PRIVATE_KEY_PEM_RE = /-----BEGIN[ A-Z0-9]*PRIVATE KEY-----/i; // gitleaks:allow — detection regex for a pasted key header, not key material

/**
 * Fires when the pasted text carries a private-key PEM header.
 *
 * Pasting `-----BEGIN OPENSSH PRIVATE KEY-----…` into Import Key Pair's Public
 * key field would upload the private key to Nova, while the dialog's own hint
 * says "The private key stays with you and is never
 * uploaded." The message names what to paste instead.
 */
export function privateKeyPastedError(value: string, label: string): string | undefined {
  return PRIVATE_KEY_PEM_RE.test(value)
    ? `${label} must be the public key, not the private key`
    : undefined;
}

// ─── URLs ─────────────────────────────────────────────────────────────────────

/**
 * Scheme allow-list carried over verbatim from
 * `src/app/[type]/new/_lib/image-create-validate.ts` — the strongest URL check
 * in the product, and a consolidation rather than a redesign. It already
 * refuses `not a url at all` (spaces), `javascript:alert(1)`,
 * `file:///etc/passwd` and `ftp://example.com/x.img`. Note that `new URL()`
 * would ACCEPT `javascript:alert(1)` without a separate scheme gate, so the
 * anchored regex stays.
 */
const HTTP_URL_RE = /^https?:\/\/\S+$/i;

export function httpUrlError(value: string, label: string): string | undefined {
  if (!value.trim()) return undefined;
  return HTTP_URL_RE.test(value.trim()) ? undefined : `${label} must be an http or https URL`;
}

/**
 * A WARNING, not an error — it warns and does not block. The caller renders
 * this in a hint/caution slot and the user may still submit, so it is
 * worded as a consequence rather than an alarm (docs/UI-CONVENTIONS.md
 * § Voice). Takes no label: it describes the address, not the field.
 *
 * Covers link-local `169.254.0.0/16` (including the cloud metadata address
 * `169.254.169.254`), loopback (`127.0.0.0/8`, `::1`, `localhost`) and RFC1918
 * private space (`10/8`, `172.16/12`, `192.168/16`). Never throws: anything
 * unparseable, or any non-http(s) scheme, returns `undefined`.
 */
export function internalHostWarning(value: string): string | undefined {
  const host = parseHttpHost(value);
  if (!host) return undefined;
  return isInternalHost(host)
    ? "This host is on an internal network, so the service may not be able to reach it"
    : undefined;
}

/**
 * A WARNING, not an error — warn but allow. The caller renders this in a hint
 * slot and the commit still goes through, so it is worded as a consequence,
 * like `internalHostWarning` above.
 *
 * A metadata key with a space round-trips perfectly — Glance stores it exactly
 * as typed and the UI reads it back unchanged — so blocking it would refuse
 * what the backend accepts. It is simply awkward downstream: the key has to be
 * quoted in every CLI invocation. Interior whitespace only; a caller trims
 * before sending, so padding is not the operator's problem.
 */
export function spacedKeyWarning(value: string): string | undefined {
  return /\s/.test(value.trim())
    ? "Keys with spaces are stored as typed but are awkward to use from the command line"
    : undefined;
}

/** Lowercased host of an http(s) URL, IPv6 brackets stripped; undefined otherwise. */
function parseHttpHost(value: string): string | undefined {
  const v = value.trim();
  if (!v) return undefined;
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  // `new URL("http://[::1]/").hostname` keeps the brackets — strip them.
  return url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
}

function isInternalHost(host: string): boolean {
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "::1" || host === "0:0:0:0:0:0:0:1") return true;
  if (!isValidIpv4(host)) return false;

  const [a, b] = host.split(".").map(Number);
  if (a === 127) return true; // loopback 127/8
  if (a === 169 && b === 254) return true; // link-local, incl. 169.254.169.254
  if (a === 10) return true; // RFC1918 10/8
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918 172.16/12
  if (a === 192 && b === 168) return true; // RFC1918 192.168/16
  return false;
}

// ─── Trove ────────────────────────────────────────────────────────────────────

/**
 * Trove's own host pattern, quoted verbatim from a Trove 400:
 * `Validation error: instance['users'][0]['host'] 'not a host!!' does not match
 * '^[%]?[\w(-).]*[%]?$'`.
 *
 * Two things about this pattern are intentional and must not be "cleaned up":
 *   - `(-)` inside the class is the range `(` to `)`, i.e. the two parentheses.
 *     A hyphen is therefore NOT allowed — `my-host` is refused by Trove itself.
 *   - Python 3's `\w` is Unicode-aware (letters and digits in ANY script, plus
 *     `_`), while JavaScript's `\w` is only `[A-Za-z0-9_]`. Transcribing the
 *     pattern character-for-character would therefore make this client rule
 *     STRICTER than Trove: `хост` matches Trove's `\w` and would be accepted by
 *     the backend, but a literal JS `\w` refuses it. That is the same defect
 *     class this module exists to remove — a client rule tighter than the
 *     service's own — so `\w` is transcribed by MEANING as `[\p{L}\p{N}_]`
 *     under the `u` flag, not by glyph.
 *
 * The pattern matches the empty string, so blank passes — emptiness stays
 * `requiredError`'s message.
 */
const TROVE_HOST_RE = /^[%]?[\p{L}\p{N}_().]*[%]?$/u;

export function troveHostError(value: string, label: string): string | undefined {
  return TROVE_HOST_RE.test(value.trim())
    ? undefined
    : `${label} can use only letters, digits, and _ . ( ), with an optional leading or trailing %`;
}

/**
 * The characters `TROVE_HOST_RE` admits, as the hint under a host field. Only a
 * rule `troveHostError` enforces is stated: Trove's API puts no length limit on
 * a host, and a MySQL guest may narrow it further to IP forms depending on its
 * configuration, which no read call reveals.
 */
export const TROVE_HOST_HINT =
  "Use % for any host. Otherwise letters, digits and _ . ( ), with % only at the start or end.";

// ─── Octavia ──────────────────────────────────────────────────────────────────

/**
 * Octavia's own `VALID_CIPHER_RE`, transcribed exactly: `^[A-Za-z0-9\-+!:@=_.]+\Z`
 * (upstream: octavia/common/validate.py). Python's `\Z` is the end of the
 * string with no trailing-newline latitude, which is what a JS `$` without the
 * `m` flag already means, so the two agree character for character.
 *
 * This is the one place the product runs a rule that some Octavia releases do
 * not enforce: the check is absent from the 14.0.0 and 15.0.0 tags (upstream
 * source; not observed). On a release without it a space-separated list is
 * stored verbatim, answered 200, and then silently ignored in favour of the
 * default suite, so the operator reads their own value back out of the form and
 * believes a restriction is in force that is not. Refusing it here is not a rule
 * stricter than the service's — it is the service's own rule, applied at the
 * field.
 *
 * It checks SHAPE and nothing else. A well-formed name that no OpenSSL build
 * knows (`NOT-A-REAL-CIPHER`) passes, because the deployment's suite list is
 * not something the product can see. Blank passes too — blank means "use the
 * deployment's default suite" on every field that composes this.
 */
const CIPHER_LIST_RE = /^[A-Za-z0-9\-+!:@=_.]+$/;

export function cipherListError(value: string, label: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return CIPHER_LIST_RE.test(trimmed)
    ? undefined
    : `${label} must be colon-separated, using only letters, digits and - + ! @ = _ .`;
}
