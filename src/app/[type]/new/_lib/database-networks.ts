/**
 * database-networks.ts — which networks can actually host a managed database.
 *
 * This is the highest-risk logic on the create form, and the reason it is a
 * unit-tested pure function rather than an inline filter.
 *
 * WHY IT MATTERS. Trove's `enable_access_check` defaults to true, so unless
 * `trove.conf` turns it off the taskmanager runs `check_subnet_router` against
 * the user port and raises "Subnet <id> is not associated with router." for any
 * subnet with no router interface (upstream source; not observed). That happens
 * AFTER the create returns 200 — the instance goes to ERROR minutes later, with
 * nothing on the create page to catch it. The networks that do not qualify look
 * entirely ordinary in a list. A wrong filter here produces silent async
 * failures.
 *
 * WHY UNROUTED NETWORKS ARE RETURNED, NOT DROPPED. An unrouted network is shown
 * DISABLED with its reason — never silently missing, so the operator can see why
 * their network isn't offered. The caller renders `selectable: false` rows with
 * `reason`.
 *
 * The router-interface device_owner has three spellings depending on the
 * router type; all three must be counted or a distributed/HA deployment would
 * report every network unrouted.
 */

import type { Network, Port } from "@/lib/openstack/neutron";

/** Every device_owner Neutron uses for a router's own interface port. */
export const ROUTER_INTERFACE_OWNERS = [
  "network:router_interface",
  "network:router_interface_distributed",
  "network:ha_router_replicated_interface",
] as const;

export interface DatabaseNetworkOption {
  id: string;
  name: string;
  /** False = rendered disabled with `reason`, never hidden. */
  selectable: boolean;
  /** Secondary detail for a selectable row, such as the network's CIDR.
   *  Populating it needs a Neutron subnets read the create form does not make,
   *  so it is undefined and the row shows no sub-label. */
  subLabel?: string;
  /** Why it cannot be chosen. Undefined when selectable. */
  reason?: string;
}

/** The precondition the network step is in, which decides whether it blocks. */
export type NetworkPrecondition = "ok" | "none-routed" | "no-networks";

export function isRouterInterfacePort(port: Pick<Port, "device_owner">): boolean {
  return (ROUTER_INTERFACE_OWNERS as readonly string[]).includes(port.device_owner);
}

/** Network ids that have at least one router interface attached. */
export function routedNetworkIds(ports: Pick<Port, "device_owner" | "network_id">[]): Set<string> {
  const ids = new Set<string>();
  for (const p of ports) if (isRouterInterfacePort(p)) ids.add(p.network_id);
  return ids;
}

/**
 * Build the picker's options.
 *
 * A network is offered only when ALL hold:
 *  1. it is not the management network (Trove appends that itself, and its
 *     ports are filtered out of every read);
 *  2. it is not `router:external` — external networks are not instance-
 *     attachable here;
 *  3. it belongs to this project, or is shared;
 *  4. it has a router interface (rule 4 is the one that prevents the silent
 *     async failure).
 *
 * Rules 1–3 mean "not a candidate at all" and drop the network. Rule 4 means
 * "a real network you cannot use yet" and keeps it, disabled with a reason.
 */
export function databaseNetworkOptions(
  networks: Network[],
  ports: Pick<Port, "device_owner" | "network_id">[],
  opts: { projectId: string | null; managementNetworkIds?: string[] },
): DatabaseNetworkOption[] {
  const routed = routedNetworkIds(ports);
  const management = new Set(opts.managementNetworkIds ?? []);

  return networks
    .filter((n) => !management.has(n.id))
    .filter((n) => !n["router:external"])
    .filter((n) => n.shared || !opts.projectId || n.project_id === opts.projectId)
    .map((n) => {
      const ok = routed.has(n.id);
      return {
        id: n.id,
        name: n.name,
        selectable: ok,
        reason: ok ? undefined : "No router attached",
      };
    });
}

/**
 * Which precondition state the step is in.
 *
 * The two empty variants are deliberately distinct: "you have no networks" and
 * "you have networks but none is routed" need different copy and send the
 * operator to different places (Networks vs Routers). Both block Create.
 */
export function networkPrecondition(options: DatabaseNetworkOption[]): NetworkPrecondition {
  if (options.length === 0) return "no-networks";
  if (!options.some((o) => o.selectable)) return "none-routed";
  return "ok";
}
