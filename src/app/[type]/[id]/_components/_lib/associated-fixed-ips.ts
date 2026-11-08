/**
 * associated-fixed-ips.ts — pure derivation for the Assign-floating-IP
 * dialog's target-port filter.
 *
 * It is a pure transform with no hooks, so it is unit-testable on its own, like
 * `mapNetworkRows` / `indexSubnets` (use-server-detail.ts) and
 * `toResizeFlavorOptions` (use-server-pickers.ts).
 */

import type { ServerNicRow } from "../server-detail-view";

/**
 * Which of the instance's own fixed IPs already carry a floating IP, off the
 * Networks section's OWN rows (`ServerNicRow[]`) — no new request, since the
 * page already fetches project floating IPs for that section. `floatingIpId`
 * is the row's DATA field for "this port has at least one floating IP" (set
 * by `mapNetworkRows` only when one was found) — read that, not the
 * `floatingIp` DISPLAY string ("—" when absent, an unexported constant owned
 * by a different module): comparing against a duplicated display literal
 * here would silently defeat this whole filter if the two ever drift.
 *
 * A row with a floating IP is treated as covering ALL its own fixed IPs.
 * That's conservative on a dual-stack port with several fixed IPs but only
 * one already taken (the still-free one is excluded too, since
 * `mapNetworkRows` doesn't resolve which specific fixed IP a given FIP is
 * bound to) — it never lets an already-taken address through, which is the
 * failure this filter exists to prevent.
 */
export function associatedFixedIpsFromNetworks(rows: readonly ServerNicRow[]): string[] {
  return rows.flatMap((r) => (r.floatingIpId ? r.fixed.map((f) => f.ip) : []));
}
