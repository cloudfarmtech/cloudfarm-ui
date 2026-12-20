/**
 * port-create-validate.ts — pure client-side validation for the Port (Neutron)
 * create form, plus the detail-page "Add fixed IP" and "Add allowed address
 * pair" row dialogs (mirrors how router-create-validate serves both the create
 * modal and the detail static-route dialog).
 *
 * Side-effect-free and Node-import-safe so unit tests can assert every branch
 * without a browser or backend. The create/detail clients import these — they
 * must NOT duplicate the logic inline.
 *
 * Field rules (`PortPatch` and `createPort` in `src/lib/openstack/neutron.ts`):
 *  - Create: `network_id` required; a single optional specific IP must parse.
 *  - Add fixed IP: at least a subnet or an IP; any IP given must parse.
 *  - Add address pair: IP required + valid; MAC optional but valid when present.
 */

import { isValidAnyIp } from "./router-create-validate";
import { isValidCidr } from "@/lib/validation/field-rules";

export { isValidAnyIp };

/**
 * True for a bare IP OR a CIDR (version inferred from the literal). Neutron's
 * `allowed_address_pairs.ip_address` accepts either — a single address or a
 * routed sub-block (e.g. `10.0.0.0/24`).
 */
export function isValidIpOrCidr(value: string): boolean {
  const v = value.trim();
  if (!v.includes("/")) return isValidAnyIp(v);
  return isValidCidr(v, v.includes(":") ? "6" : "4");
}

/** True for a canonical 6-octet MAC (`:` or `-` separated, case-insensitive). */
export function isValidMac(value: string): boolean {
  return /^[0-9a-f]{2}([:-])(?:[0-9a-f]{2}\1){4}[0-9a-f]{2}$/i.test(value.trim());
}

/* ─── create form ─────────────────────────────────────────────────────────── */

export interface PortCreateForm {
  networkId: string;
  /** Optional specific fixed IP; blank = auto-assign. */
  fixedIp: string;
}

/**
 * Per-field messages. Each is the EXACT string its field renders through
 * `FormField`'s `error` prop and, when it is the first blocking one, the exact
 * `ctaReason` — one rule may never read two ways
 * (docs/UI-CONVENTIONS.md, "Field validation").
 *
 * They are keyed per FIELD rather than read off `ctaReason`, because
 * `ctaReason` is the FIRST blocking message: with no network chosen AND a
 * malformed IP, the IP field would otherwise print "Choose a network to create
 * a port" under itself.
 */
export interface PortCreateMessages {
  network?: string;
  fixedIp?: string;
}

export interface PortCreateValidation {
  networkBad: boolean;
  fixedIpBad: boolean;
  formInvalid: boolean;
  ctaReason: string;
  messages: PortCreateMessages;
}

export function validatePortCreate(form: PortCreateForm): PortCreateValidation {
  const networkBad = !form.networkId.trim();
  const ip = form.fixedIp.trim();
  const fixedIpBad = ip !== "" && !isValidAnyIp(ip);

  // Blank is not an error: the fixed IP is optional (blank = auto-assign), so
  // emptiness never reports here — the same blank policy the shared rule module
  // states (`src/lib/validation/field-rules.ts`).
  const networkMsg = networkBad ? "Choose a network to create a port" : undefined;
  const fixedIpMsg = fixedIpBad ? "Enter a valid IP address" : undefined;

  const formInvalid = networkBad || fixedIpBad;
  const ctaReason = networkMsg ?? fixedIpMsg ?? "";

  return {
    networkBad,
    fixedIpBad,
    formInvalid,
    ctaReason,
    messages: { network: networkMsg, fixedIp: fixedIpMsg },
  };
}

/* ─── detail: Add fixed IP ────────────────────────────────────────────────── */

export interface FixedIpRow {
  subnetId: string;
  ip: string;
}

export interface RowValidation {
  invalid: boolean;
  reason: string;
}

export function validateFixedIpRow(row: FixedIpRow): RowValidation {
  const subnet = row.subnetId.trim();
  const ip = row.ip.trim();
  if (!subnet && !ip) return { invalid: true, reason: "Choose a subnet or enter an IP" };
  if (ip !== "" && !isValidAnyIp(ip)) return { invalid: true, reason: "Enter a valid IP address" };
  return { invalid: false, reason: "" };
}

/* ─── detail: Add address pair ────────────────────────────────────── */

export interface AddressPairRow {
  ip: string;
  mac: string;
}

export function validateAddressPair(row: AddressPairRow): RowValidation {
  const ip = row.ip.trim();
  const mac = row.mac.trim();
  // allowed_address_pairs accepts a bare IP or a CIDR sub-block.
  if (!ip || !isValidIpOrCidr(ip)) return { invalid: true, reason: "Enter a valid IP address or CIDR" };
  if (mac !== "" && !isValidMac(mac)) return { invalid: true, reason: "Enter a valid MAC address" };
  return { invalid: false, reason: "" };
}
