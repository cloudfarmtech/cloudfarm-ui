/**
 * Which `/[type]` slugs have a list page. `page.tsx` renders a slug through
 * one of its dedicated list views or, failing that, through its
 * `RESOURCE_CONFIGS` entry; every other slug is a 404. The set is checked
 * before the session gate, so a server render answers an unknown slug with a
 * real 404 status instead of an empty 200.
 */

/** Slugs `page.tsx` renders through a dedicated list view branch. */
export const DEDICATED_LIST_TYPES: ReadonlySet<string> = new Set([
  "volume-snapshots",
  "security-groups",
  "volumes",
  "networks",
  "ports",
  "routers",
  "floating-ips",
  "load-balancers",
  "databases",
  "database-configurations",
  "database-backups",
  "key-manager",
  "secret-containers",
  "certificates",
  "buckets",
  "k8s",
  "key-pairs",
  "server-groups",
  "flavors",
]);

/** True when `/[type]` renders a list for this slug. `Object.hasOwn` keeps
 *  inherited names such as `constructor` from passing as a registered config. */
export function hasListPage(type: string, configs: Record<string, unknown>): boolean {
  return DEDICATED_LIST_TYPES.has(type) || Object.hasOwn(configs, type);
}
