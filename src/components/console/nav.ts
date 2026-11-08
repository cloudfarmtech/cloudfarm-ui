import type { ComponentType } from "react";

import {
  BackupIcon,
  BucketIcon,
  DatabaseIcon,
  DbConfigIcon,
  FirewallIcon,
  FlavorIcon,
  type IconProps,
  ImageIcon,
  InstanceSnapshotIcon,
  CertificateIcon,
  KeyManagerIcon,
  SecretContainerIcon,
  KeyPairIcon,
  KubernetesIcon,
  LoadBalancerIcon,
  NetworkIcon,
  PortIcon,
  PublicIpIcon,
  RouterIcon,
  ServerGroupIcon,
  SnapshotIcon,
  VmDenseIcon,
  VolumeDenseIcon,
} from "@/components/icons";

export interface NavItem {
  /** Resource type slug — drives the `/[type]` route. */
  type: string;
  label: string;
  icon: ComponentType<IconProps>;
}

export interface NavGroup {
  group: string;
  items: NavItem[];
}

/**
 * Grouped resource navigation. Derived from the skyline-console reference and
 * the skyline-apiserver policy/client inventory.
 *
 * ORDER: the resources an operator works in come before the
 * settings that support them, and things used together sit together. Within a
 * group that means the primary resource leads and its satellites follow it, so
 * the catalogue-ish entries — Flavors, Ports — fall to the bottom rather than
 * splitting the rows above them.
 *
 * `/overview`'s Resources panel walks THIS list (`app/_components/resource-rows.tsx`),
 * deliberately: the reader already has that order in their eye one column to
 * the left. Reordering here reorders there, and that is the intent, not a
 * side effect.
 *
 * Two placements are deliberate: Security Groups lives in NETWORKING, because an
 * operator reaches for it to open or close network access, not to manage a
 * credential; and Key Pairs lives in COMPUTE, because it is how you get into an
 * instance.
 */
export const NAV_GROUPS: NavGroup[] = [
  {
    group: "Compute",
    items: [
      { type: "servers",            label: "Instances",           icon: VmDenseIcon },
      // Kubernetes second: a cluster IS compute, and the operator who came for
      // instances is the one who came for clusters.
      { type: "k8s",                label: "Kubernetes",          icon: KubernetesIcon },
      // What an instance is made from, then what it is made into.
      { type: "images",             label: "Images",              icon: ImageIcon },
      { type: "instance-snapshots", label: "Instance Snapshots",  icon: InstanceSnapshotIcon },
      // How you get in, and how you place them.
      { type: "key-pairs",          label: "Key Pairs",           icon: KeyPairIcon },
      { type: "server-groups",      label: "Server Groups",       icon: ServerGroupIcon },
      // A catalogue shared across the whole cloud, not a thing you create — last.
      { type: "flavors",            label: "Flavors",             icon: FlavorIcon },
    ],
  },
  {
    group: "Storage",
    items: [
      { type: "volumes",            label: "Volumes",            icon: VolumeDenseIcon },
      { type: "volume-snapshots",   label: "Volume Snapshots",   icon: SnapshotIcon },
      { type: "backups",            label: "Volume Backups",     icon: BackupIcon },
      // A different service behind the same word — after the block-storage
      // trio, not inside it.
      { type: "buckets",            label: "Object Storage",     icon: BucketIcon },
    ],
  },
  {
    group: "Databases",
    items: [
      { type: "databases",               label: "Databases",           icon: DatabaseIcon },
      // A second item in this group, NOT a tab on /databases — a configuration
      // group outlives any instance and exists before one is attached, so it is a
      // sibling resource, not a facet of one.
      { type: "database-configurations", label: "Configuration Groups", icon: DbConfigIcon },
      // A backup outlives the database it was taken from, so it is a sibling
      // resource here rather than only a section of the database's page.
      { type: "database-backups",        label: "Backups",             icon: BackupIcon },
    ],
  },
  {
    group: "Networking",
    items: [
      // The path a packet takes, in the order an operator builds it: a network,
      // a router out of it, a public address on the router, a balancer in
      // front, the rules that admit traffic.
      { type: "networks",         label: "Networks",        icon: NetworkIcon },
      { type: "routers",          label: "Routers",         icon: RouterIcon },
      { type: "floating-ips",     label: "Floating IPs",    icon: PublicIpIcon },
      { type: "load-balancers",   label: "Load Balancers",  icon: LoadBalancerIcon },
      // Lives in Networking: an operator opens and closes network access through
      // a security group — it is a firewall rule set, not a credential, and
      // Security is where credentials live.
      { type: "security-groups",  label: "Security Groups", icon: FirewallIcon },
      // The plumbing under all of the above, reached when something needs
      // inspecting rather than building — last.
      { type: "ports",            label: "Ports",           icon: PortIcon },
    ],
  },
  {
    // Barbican is its own service domain and fits none of the other groups: a
    // secret is not compute, storage, networking or a database — it is consumed
    // BY them (Octavia TLS termination, Magnum). Filing it under Compute next
    // to Key Pairs would say it belongs to instances, which is the one wrong
    // thing a grouping can say here.
    group: "Security",
    items: [
      // The store leads, then the grouping over it, then the one typed secret
      // that has a surface of its own. The order follows what contains what, so
      // the group reads top-down like the others.
      { type: "key-manager", label: "Secrets", icon: KeyManagerIcon },
      // A SIBLING item, not a tab on the secret store — the same call as
      // Configuration Groups under Databases: a container outlives any one
      // secret and is independent of it (deleting a container leaves its
      // secrets untouched), so it is a sibling resource, not a facet of one.
      { type: "secret-containers", label: "Secret Containers", icon: SecretContainerIcon },
      { type: "certificates", label: "Certificates", icon: CertificateIcon },
    ],
  },
];

export function resourceListHref(type: string): string {
  return `/${type}`;
}
