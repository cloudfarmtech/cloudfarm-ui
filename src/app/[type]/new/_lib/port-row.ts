/**
 * port-row.ts — PURE helpers for rendering a Neutron port as an attach-picker
 * row on the Instance create screen.
 *
 * Neutron: a port → subnet is resolvable via `port.fixed_ips[].subnet_id`
 * → `GET /subnets` (name + cidr). A port may carry 0 fixed IPs (show "no fixed
 * IP"), exactly 1, or many (show "first +N more"). The subnet name/cidr JOIN is
 * the caller's data work; this module only owns the display rules and takes the
 * resolved values through optional `subnet` / `cidr` fields.
 *
 * Side-effect-free and import-safe from Node (vitest), so unit tests can cover it.
 */
import { shortId } from "@/lib/format";

/**
 * Fixed-IP display rule for a port row:
 *  - 0 IPs   → "no fixed IP"
 *  - 1 IP    → the IP
 *  - N IPs   → "<first> +<N-1> more"
 */
export function fixedIpText(ips: string[]): string {
  if (!ips.length) return "no fixed IP";
  if (ips.length === 1) return ips[0];
  return `${ips[0]} +${ips.length - 1} more`;
}

export interface PortRowInfo {
  /** Resolved subnet name (undefined until the caller has joined it). */
  subnet?: string;
  /** Resolved subnet CIDR (undefined until the caller has joined it). */
  cidr?: string;
  /** Fixed IP addresses carried by the port. */
  ips: string[];
}

/**
 * Build the secondary description line for a port row:
 * `<subnet> (<cidr>) · <fixed-ip-text>`. The subnet/cidr prefix is omitted
 * gracefully until the caller resolves it, so the row always renders the
 * fixed-IP text at minimum.
 */
export function portRowDescription(info: PortRowInfo): string {
  const ipPart = fixedIpText(info.ips);
  if (info.subnet && info.cidr) return `${info.subnet} (${info.cidr}) · ${ipPart}`;
  if (info.subnet) return `${info.subnet} · ${ipPart}`;
  return ipPart;
}

/**
 * How a port names itself on a picker card: its own name when it has one, and
 * otherwise its SHORT id — how the console names an unnamed resource
 * (`selectors.ts`, and the ID column every list prints). Never the bare UUID:
 * docs/UI-CONVENTIONS.md ("Copy, casing and terminology") rules a full UUID out
 * as a stand-in for a resource name in a heading, and thirty-six mono characters
 * at card-title size crowd out the subnet and fixed IP underneath — the two facts
 * that actually tell two unnamed ports apart.
 *
 * `named` says which of the two came back, because the card draws them
 * differently: a human name is sans like every other card title, a short id is
 * mono (monospace follows content).
 */
export function portDisplayName(port: { name?: string | null; id: string }): {
  text: string;
  named: boolean;
} {
  const trimmed = port.name?.trim();
  return trimmed ? { text: trimmed, named: true } : { text: shortId(port.id), named: false };
}
