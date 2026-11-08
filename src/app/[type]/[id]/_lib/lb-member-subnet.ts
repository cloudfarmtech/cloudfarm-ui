/**
 * lb-member-subnet.ts — PURE helpers for the Add Member dialog's `subnet_id`
 * derivation and IP-family gate. No DOM, no network.
 *
 * WHY: Octavia's OVN provider driver refuses a member create outright when the
 * address is not inside the load balancer's VIP subnet and no `subnet_id` was
 * sent:
 *
 *   Provider 'ovn' does not support a requested option: Subnet is required, or
 *   Loadbalancer associated with Pool must have a subnet, for Member creation
 *   with OVN Provider Driver if it is not the same as LB VIP subnet
 *
 * The driver's own fallback (`_get_subnet_from_pool` + `_check_ip_in_subnet`)
 * can only guess the VIP subnet, so anything outside it raises. Sending the
 * member's real subnet removes the guess entirely — for same-subnet members too,
 * where it is simply a no-op. The amphora provider does not hard-error, but
 * under-provisions routing to a cross-subnet member (upstream source; not
 * observed), so both providers want it.
 *
 * `_ip_version_differs` is the driver's OTHER avoidable rejection: a member whose
 * address family differs from the VIP's. That one is caught before submit.
 */

import type { Port } from "@/lib/openstack/neutron";

/** address → the distinct subnet ids of every project port carrying it. */
export type SubnetIdsByAddress = Record<string, string[]>;

/**
 * Index every project port's fixed IPs by address.
 *
 * Deliberately NOT filtered to `device_owner: "compute:*"` the way
 * `resolveMemberInstanceId` is: that one resolves an address to an INSTANCE, so
 * only compute ports can answer it. This resolves an address to a SUBNET, and a
 * member is allowed to be any port — a router interface, a bare port, a
 * non-Nova appliance.
 */
export function indexPortSubnetsByAddress(ports: Port[]): SubnetIdsByAddress {
  const index: SubnetIdsByAddress = {};
  for (const port of ports) {
    for (const fixed of port.fixed_ips ?? []) {
      const address = fixed.ip_address?.trim();
      const subnetId = fixed.subnet_id?.trim();
      if (!address || !subnetId) continue;
      const seen = (index[address] ??= []);
      // Two ports on ONE subnet holding the same address is a duplicate, not an
      // ambiguity — dedupe so it still resolves to a single subnet.
      if (!seen.includes(subnetId)) seen.push(subnetId);
    }
  }
  return index;
}

/**
 * The member's `subnet_id`, or null when the index cannot name exactly one.
 *
 * Zero matches (the address has no port yet) and more than one (overlapping
 * CIDRs across networks) are both unresolvable here; `memberSubnetPicker` below
 * decides whether the dialog offers a Subnet choice for them. Without a choice
 * the create proceeds without the field.
 */
export function deriveMemberSubnetId(
  address: string,
  index: SubnetIdsByAddress,
): string | null {
  const hits = index[address.trim()] ?? [];
  return hits.length === 1 ? hits[0] : null;
}

/**
 * IP family of an address, or null when it is not recognisably either.
 *
 * Deliberately coarse — a colon means v6, three dots mean v4. The dialog only
 * calls this on an address that already passed `IP_RE`, and a null result means
 * "don't judge", never "reject".
 */
export function ipFamily(address: string): 4 | 6 | null {
  const a = address.trim();
  if (a === "") return null;
  if (a.includes(":")) return 6;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(a)) return 4;
  return null;
}

/**
 * The blocking message when the member's address family differs from the VIP's,
 * or undefined when it matches or either side is unreadable. Ambiguity never
 * blocks the operator — only a definite mismatch does.
 */
export function memberFamilyError(
  address: string,
  vipAddress: string,
): string | undefined {
  const member = ipFamily(address);
  const vip = ipFamily(vipAddress);
  if (member == null || vip == null || member === vip) return undefined;
  return `Enter an IPv${vip} address. This load balancer’s VIP is IPv${vip}.`;
}

/**
 * The Add Member Subnet-fallback picker's state. `deriveMemberSubnetId` above
 * answers "what do I submit"; this answers "does the field even exist, and
 * with which candidates" for the residual cases it collapses to null.
 */
export interface MemberSubnetPicker {
  /** The field renders at all only once the address is a complete, IPv4-shaped
   *  string AND does not already resolve to exactly one subnet. Anything else
   *  (empty, mid-typing, or IPv6) stays hidden rather than pre-accusing the
   *  operator. */
  revealed: boolean;
  /** Every project subnet this address is a fixed IP on, in port order. Empty
   *  when unmatched (revealed, unselected); length > 1 when ambiguous
   *  (revealed, prefilled with the first as the best candidate). Never length
   *  1 while `revealed` is true — that case resolves to `hidden`. */
  candidateIds: string[];
}

const IPV4_SHAPE = /^\d{1,3}(\.\d{1,3}){3}$/;

export function memberSubnetPicker(
  address: string,
  index: SubnetIdsByAddress,
): MemberSubnetPicker {
  const a = address.trim();
  if (!IPV4_SHAPE.test(a)) return { revealed: false, candidateIds: [] };
  const candidateIds = index[a] ?? [];
  return { revealed: candidateIds.length !== 1, candidateIds };
}
