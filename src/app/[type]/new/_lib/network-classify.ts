/**
 * network-classify.ts — PURE Neutron-network classification for the Instance
 * create attach picker.
 *
 * Neutron classification by two independent booleans:
 *  - Project networks  = `!shared && !router:external` — the tenant's own nets.
 *  - Public networks    = `shared === true` — shared with this project
 *    (includes external-and-shared); bootable, so offered in the attach picker.
 *  - External-only      = `router:external && !shared` — NOT directly bootable
 *    for a normal project; kept OUT of attach and only offered in the FIP step.
 *
 * Kept side-effect-free and import-safe from Node (vitest) so unit tests can
 * assert the buckets without a browser or backend.
 */

export interface ClassifiableNetwork {
  shared: boolean;
  "router:external": boolean;
}

export interface ClassifiedNetworks<T extends ClassifiableNetwork> {
  /** Tenant-owned networks: `!shared && !router:external`. */
  projectNets: T[];
  /** Shared networks bootable by this project: `shared === true`. */
  publicNets: T[];
  /** Pure-external networks for the FIP step only: `router:external && !shared`. */
  externalNets: T[];
}

/**
 * Split a flat Neutron network list into project / public / external buckets.
 * A network is at most in one bucket: `shared` wins for the attach picker, and
 * external-only (`router:external && !shared`) is reserved for the FIP step.
 */
export function classifyNetworks<T extends ClassifiableNetwork>(
  networks: T[],
): ClassifiedNetworks<T> {
  const projectNets: T[] = [];
  const publicNets: T[] = [];
  const externalNets: T[] = [];

  for (const n of networks) {
    if (n.shared) {
      publicNets.push(n);
    } else if (n["router:external"]) {
      externalNets.push(n);
    } else {
      projectNets.push(n);
    }
  }

  return { projectNets, publicNets, externalNets };
}
