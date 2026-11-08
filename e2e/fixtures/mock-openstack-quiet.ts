import type { Route } from "@playwright/test";

/**
 * The quiet answer for an OpenStack list read a per-resource fixture does not
 * model.
 *
 * Every mock harness models one resource, but a spec that enters through the
 * app shell starts at `/`, and the Overview counts EVERY resource type with
 * that resource's own list hook — a collection read per type plus the quota-set
 * reads on the way past. A fixture that answers those with 404 makes the
 * browser log `Failed to load resource: the server responded with a status of
 * 404` for each one, which every `expect(errors).toHaveLength(0)` in the suite
 * then catches.
 *
 * An empty collection is also the honest answer: this fixture's project has
 * none of the resources it does not model, so the transit page reads
 * "0 <Type>" instead of a wall of failed rows.
 *
 * One body carries every collection key because each client reads only its own;
 * that is far less noise than a near-identical handler per type. The secondary
 * keys are the ones the compound list hooks touch (a name join, a flavor
 * catalogue, an extension probe) — a client that reads `.foo` off a body with
 * no `foo` gets undefined, which TanStack Query rejects outright, so every key
 * any list hook touches must be present.
 */
export const EMPTY_OPENSTACK_COLLECTIONS = {
  servers: [],
  images: [],
  keypairs: [],
  server_groups: [],
  volumes: [],
  snapshots: [],
  backups: [],
  containers: [],
  networks: [],
  ports: [],
  routers: [],
  floatingips: [],
  security_groups: [],
  loadbalancers: [],
  secrets: [],
  clusters: [],
  instances: [],
  flavors: [],
  subnets: [],
  extensions: [],
  policies: [],
  volume_types: [],
  availability_zones: [],
  datastores: [],
  configurations: [],
  count: 0,
} as const;

/**
 * Answer one unmodeled OpenStack call quietly — but only a READ.
 *
 * A GET gets the empty collections above, so a transit past `/` logs nothing.
 * Anything else answers 404: a fixture that does not model a
 * write must not report that write as having succeeded, which a 200 with a body
 * full of empty arrays would. The Overview only reads, so nothing this exists
 * for is lost by the gate.
 */
export async function quietUnmodeledOpenstack(route: Route) {
  const isRead = route.request().method() === "GET";
  await route.fulfill({
    status: isRead ? 200 : 404,
    contentType: "application/json",
    body: JSON.stringify(isRead ? EMPTY_OPENSTACK_COLLECTIONS : {}),
  });
}
