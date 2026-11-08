/**
 * k8s-flavors.ts — the flavor rules shared by every Kubernetes surface that
 * picks one: the create screen's control-plane and worker selects and the
 * detail screen's Add-node-group dialog.
 *
 * Two rules, one owner:
 *
 * 1. ELIGIBILITY. Magnum refuses a cluster or node group whose flavor has
 *    fewer than 2 vCPUs — "Flavor <id> does not have enough CPU to run
 *    Kubernetes. Minimum 2 vcpus required." The rejection is the only place the
 *    floor is expressed: a cluster template exposes no minimum (its
 *    `flavor_id` / `master_flavor_id` are defaults, and no label carries a
 *    floor), so the number is mirrored here as a named constant rather than read
 *    from the API. Do NOT infer it from a template's own flavors — a template's
 *    worker default can have more than 2 vCPUs, and treating that as the minimum
 *    would reject a valid 2-vCPU node group.
 *
 *    Magnum's validator also names a RAM floor ("does not have enough RAM …
 *    Minimum 2048 MB required"; upstream source; not observed). It is not
 *    mirrored here, so eligibility stays a single vCPU constraint.
 *
 * 2. SELECTION. Pickers hold a flavor ID, but the values seeded into them
 *    arrive as an id OR a name — a cluster template stores its default flavor
 *    by name, and `cluster.flavor_id` carries whatever was submitted. Resolve
 *    against the ELIGIBLE rows (never the raw list), so a seed that fails
 *    rule 1 falls through to a flavor the select actually renders instead of
 *    leaving the state holding an id with no matching option.
 */

/** Magnum's Kubernetes flavor floor — see rule 1 above. */
export const K8S_MIN_VCPUS = 2;

/** The subset of a flavor row these rules need. */
export interface K8sFlavorLike {
  id: string;
  name: string;
  vcpus: number;
}

/** True when Magnum will accept this flavor for a Kubernetes node. */
export function isK8sEligibleFlavor(f: { vcpus: number }): boolean {
  return f.vcpus >= K8S_MIN_VCPUS;
}

/** The flavors a Kubernetes picker may offer, in the order given. */
export function eligibleK8sFlavors<T extends { vcpus: number }>(rows: T[]): T[] {
  return rows.filter(isK8sEligibleFlavor);
}

/**
 * Resolve a picker's flavor ID from ordered seeds, each matched by id OR name.
 * The first seed that matches an eligible row wins; otherwise the first
 * eligible row, or `""` when there is none.
 *
 * `rows` must already be eligible-filtered — pass `eligibleK8sFlavors(...)`.
 */
export function resolveK8sFlavorId(
  rows: K8sFlavorLike[],
  ...seeds: (string | undefined | null)[]
): string {
  for (const seed of seeds) {
    if (!seed) continue;
    const hit = rows.find((f) => f.id === seed || f.name === seed);
    if (hit) return hit.id;
  }
  return rows[0]?.id ?? "";
}

/**
 * The NAME to submit for a selected flavor id. Every Magnum write carries the
 * name, not the UUID: under the CAPI/Helm driver the value reaches CAPO's
 * machine flavor verbatim and CAPO resolves flavors BY NAME — a UUID matches
 * nothing ("no flavors were found"), no Nova server is created, and the machine
 * sits with an empty provider ID. Falls back to the id itself so an unknown
 * selection is still submitted rather than silently dropped.
 */
export function k8sFlavorName(rows: K8sFlavorLike[], id: string): string {
  return rows.find((f) => f.id === id)?.name ?? id;
}
