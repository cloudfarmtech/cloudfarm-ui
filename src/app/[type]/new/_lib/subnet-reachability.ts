/**
 * subnet-reachability.ts — PURE derivation of "which subnets can reach an
 * external network". No DOM, no network.
 *
 * WHY: a Magnum cluster whose fixed subnet has no path out cannot finish. The
 * API floating IP is always on (`master_lb_floating_ip_enabled` is never sent,
 * so the driver default stands and the screen offers no way off it), so Magnum
 * always attaches a floating IP to the Octavia VIP fronting kube-apiserver,
 * and on an unreachable subnet Neutron refuses:
 *
 *   404 ExternalGatewayForFloatingIPNotFound: External network <id> is not
 *   reachable from subnet <id>
 *
 * CAPI's reconcile loop retries that forever, so the cluster sits in
 * CREATE_IN_PROGRESS until someone deletes it by hand. The signal is knowable
 * before submit, from reads the console already has clients for.
 *
 * A subnet is reachable when some router-interface port sits on it AND that
 * port's router has an external gateway. Both halves matter: a router with no
 * gateway routes between tenant subnets but has no way out, and a gateway on a
 * router the subnet isn't attached to does nothing for that subnet.
 *
 * KNOWN FALSE NEGATIVE: `listRouters()` is project-scoped, so a shared network
 * routed by another project's router reads as unreachable and is hidden. That
 * fails closed, which is the intended direction — the alternative is offering a
 * network that provably wedges a cluster.
 */

import type { Port, Router } from "@/lib/openstack/neutron";
import { isRouterInterfaceOwner } from "@/hooks/use-router-actions";

/** Router ids that have an external gateway set. */
function gatewayRouterIds(routers: Router[]): Set<string> {
  const ids = new Set<string>();
  for (const r of routers) {
    // Neutron reports a cleared gateway as `null`; some drivers report an object
    // whose `network_id` is empty. Both mean "no way out".
    if (r.external_gateway_info?.network_id) ids.add(r.id);
  }
  return ids;
}

/**
 * The subnet ids that reach an external network through a gateway router.
 *
 * @param routers Project routers (`neutron.listRouters()`).
 * @param ports   Project ports (`neutron.listPorts()`) — only router-interface
 *                ports are read.
 */
export function externallyRoutedSubnetIds(routers: Router[], ports: Port[]): Set<string> {
  const withGateway = gatewayRouterIds(routers);
  const reachable = new Set<string>();
  if (withGateway.size === 0) return reachable;

  for (const port of ports) {
    if (!isRouterInterfaceOwner(port.device_owner)) continue;
    // `device_id` on a router-interface port is the owning router.
    if (!port.device_id || !withGateway.has(port.device_id)) continue;
    for (const fixed of port.fixed_ips ?? []) {
      const subnetId = fixed.subnet_id?.trim();
      if (subnetId) reachable.add(subnetId);
    }
  }
  return reachable;
}
