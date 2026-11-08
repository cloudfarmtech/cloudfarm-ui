/**
 * fip.ts — Floating IP allocate + associate helper for the instance create flow.
 *
 * Sequence:
 *  1. Find the instance's Neutron port via listPorts({ device_id: serverId }).
 *     Skip ports with empty fixed_ips. Multiple eligible ports → caller must pick one via opts.portId.
 *  2. Resolve the external network: prefer opts.externalNetworkId, else discover via listNetworks.
 *     One result → use it; multiple → caller must pick via opts.externalNetworkId.
 *  3. createFloatingIp with floating_network_id + port_id + fixed_ip_address (always).
 *     Catch FloatingIPPortAlreadyAssociated → name the FIXED IP it is about.
 *  4. On ANY failure: resolve {ok: false, error}. NEVER throw. NEVER delete/rollback the server.
 *
 * The caller surfaces "FIP failed — retry" and decides whether to navigate to the detail page.
 */

import * as neutron from "@/lib/openstack/neutron";

// ---------------------------------------------------------------------------
// FIP gating (pure)
// ---------------------------------------------------------------------------

/** Network attach mode chosen on the create form. */
export type AttachMode = "network" | "port" | "none";

/**
 * Whether the floating-IP option is meaningful for the current attach choice.
 *
 * A floating IP must associate to a fixed IP, so it is meaningless with 0 NICs:
 *  - `network` → enabled only when ≥1 network is selected.
 *  - `port`    → always enabled (a port carries its own fixed IP).
 *  - `none`    → hard-disabled (no connectivity, nothing to associate to).
 *
 * Bulk create (`count` > 1) hard-disables the option too: Nova's batch create
 * returns only a `reservation_id`, never individual server ids, so there is no
 * per-instance floating-IP assignment path — and auto-allocating a floating IP
 * per batch member is an anti-pattern (bulk-created instances are typically
 * private pool/worker members; a batch would also silently drain a finite
 * public-IP pool). Assign a floating IP to a specific instance from its detail
 * page after create instead.
 *
 * Pure: same inputs → same output, no I/O — testable without the component.
 */
export function fipEnabledFor(
  attachMode: AttachMode,
  selectedNetworkCount: number,
  count = 1,
): boolean {
  return (
    count === 1 &&
    ((attachMode === "network" && selectedNetworkCount > 0) ||
      attachMode === "port")
  );
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export interface AssignFloatingIpOpts {
  /** Disambiguate when the server has multiple eligible ports. */
  portId?: string;
  /** Prefer a specific external network instead of auto-discovering one. */
  externalNetworkId?: string;
}

export type AssignFloatingIpResult =
  | { ok: true; ip: string }
  | { ok: false; error: string };

/**
 * Allocate a floating IP from an external network and associate it with the
 * given server's port.
 *
 * Guarantees:
 * - Never throws (all errors resolve as {ok: false, error}).
 * - Never deletes or modifies the server on failure.
 */
export async function assignFloatingIp(
  serverId: string,
  opts: AssignFloatingIpOpts = {},
): Promise<AssignFloatingIpResult> {
  try {
    // -----------------------------------------------------------------------
    // Step 1: Resolve the port
    // -----------------------------------------------------------------------
    const { ports } = await neutron.listPorts({ device_id: serverId });

    // Skip ports with no fixed IPs — they cannot receive a floating IP.
    const eligiblePorts = ports.filter((p) => p.fixed_ips.length > 0);

    let port: neutron.Port;

    if (opts.portId) {
      const found = eligiblePorts.find((p) => p.id === opts.portId);
      if (!found) {
        return {
          ok: false,
          error: `Port ${opts.portId} not found on this instance or has no fixed IPs.`,
        };
      }
      port = found;
    } else if (eligiblePorts.length === 0) {
      return {
        ok: false,
        error: "No port with a fixed IP found on this instance.",
      };
    } else if (eligiblePorts.length > 1) {
      // Do NOT pick arbitrarily — surface the ambiguity to the caller.
      return { ok: false, error: "multiple ports — choose one" };
    } else {
      port = eligiblePorts[0];
    }

    // -----------------------------------------------------------------------
    // Step 2: Resolve the external (floating) network
    // -----------------------------------------------------------------------
    let floatingNetworkId: string;

    if (opts.externalNetworkId) {
      floatingNetworkId = opts.externalNetworkId;
    } else {
      const { networks } = await neutron.listNetworks({ "router:external": "true" });

      if (networks.length === 0) {
        return { ok: false, error: "No external network found in this region." };
      }
      if (networks.length > 1) {
        return {
          ok: false,
          error: "Multiple external networks found — choose one via externalNetworkId.",
        };
      }
      floatingNetworkId = networks[0].id;
    }

    // -----------------------------------------------------------------------
    // Step 3: Allocate + associate the floating IP in one POST
    //
    // Always pass fixed_ip_address — required when the port has more than one
    // fixed IP, and harmless when it has exactly one.
    // -----------------------------------------------------------------------
    const fixed_ip_address = port.fixed_ips[0].ip_address;

    const { floatingip } = await neutron.createFloatingIp({
      floatingip: {
        floating_network_id: floatingNetworkId,
        port_id: port.id,
        fixed_ip_address,
      },
    });

    return { ok: true, ip: floatingip.floating_ip_address };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);

    // Neutron signals this via a well-known string in the fault message.
    //
    // Name the resource the fault is actually about. It fires because the
    // port's FIXED IP already carries a floating IP — the address this call is
    // allocating is brand new and cannot be "already associated" with
    // anything, so blaming it describes a conflict the operator cannot act on.
    // The instance detail page's Assign floating IP dialog words this same
    // Neutron fault the same way (`friendly409` in `use-server-param-actions.ts`).
    if (message.includes("FloatingIPPortAlreadyAssociated")) {
      return {
        ok: false,
        error: "That fixed IP already has a floating IP. Detach it first, or attach another interface.",
      };
    }

    return { ok: false, error: message || "Failed to assign floating IP." };
  }
}
