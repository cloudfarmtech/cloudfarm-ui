import type { ComponentType } from "react";

import type { IconProps } from "@/components/icons";
import { NAV_GROUPS, resourceListHref } from "@/components/console/nav";
import { useVmList } from "@/hooks/use-vms";
import { useImageList, useInstanceSnapshotList } from "@/hooks/use-images";
import { useKeypairList } from "@/hooks/use-keypairs";
import { useServerGroupList } from "@/hooks/use-server-groups";
import { useClusterList } from "@/hooks/use-k8s";
import { useVolumeList } from "@/hooks/use-volumes";
import { useSnapshotList } from "@/hooks/use-snapshots";
import { useBackupList } from "@/hooks/use-backups";
import { useBucketList } from "@/hooks/use-buckets";
import { useNetworkList } from "@/hooks/use-networks";
import { usePortList } from "@/hooks/use-ports";
import { useRouterList } from "@/hooks/use-routers";
import { useFloatingIpList } from "@/hooks/use-floating-ips";
import { useSecurityGroupList } from "@/hooks/use-security-groups";
import { useLoadBalancerList } from "@/hooks/use-load-balancers";
import { useCertificateCount } from "@/hooks/use-certificate-list";
import { useDatabaseList } from "@/hooks/use-databases";

/** What every list hook on the console returns, narrowed to what a count needs. */
export interface ListLike<Row> {
  rows: Row[];
  isLoading: boolean;
  isError: boolean;
}

export interface ResourceRowSpec<Row = never> {
  /** Resource type slug — also the row key and the `/[type]` route. */
  type: string;
  /** Counted noun, singular and plural: "1 Volume" / "4 Volumes". */
  one: string;
  many: string;
  icon: ComponentType<IconProps>;
  /**
   * The SAME list hook the resource's own list page calls. Sharing the hook —
   * not just the query key — is the point: a second query function written
   * here would race the list's onto one cache entry, and the count could then
   * disagree with the list it links to.
   */
  useList: () => ListLike<Row>;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/* -------------------------------------------------------------------------- */
/*  Row specs                                                                  */
/* -------------------------------------------------------------------------- */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnySpec = ResourceRowSpec<any>;

const iconFor = (type: string): ComponentType<IconProps> => {
  for (const group of NAV_GROUPS) {
    const item = group.items.find((i) => i.type === type);
    if (item) return item.icon;
  }
  throw new Error(`No nav icon for resource type "${type}"`);
};

function spec<Row>(s: Omit<ResourceRowSpec<Row>, "icon">): AnySpec {
  return { ...s, icon: iconFor(s.type) } as AnySpec;
}

/**
 * The Resources panel, group by group, in the console's own sidebar order —
 * the order the reader already has in their eye one column to the left.
 *
 * Coverage: every type the console can show that the PROJECT owns. Flavors are
 * excluded because they are a deployment-wide catalogue, not a project
 * resource; Key Manager, Secret Containers and Configuration Groups are not
 * listed on the overview.
 *
 * Groups load in sequence (see `ResourcesPanel`), so this nesting is load
 * order as well as reading order.
 */
export const RESOURCE_ROW_GROUPS: AnySpec[][] = [
  [
    spec({
      type: "servers",
      one: "Instance",
      many: "Instances",
      useList: useVmList,
    }),
    spec({
      type: "images",
      one: "Image",
      many: "Images",
      useList: useImageList,
    }),
    spec({
      type: "key-pairs",
      one: "Key Pair",
      many: "Key Pairs",
      useList: useKeypairList,
    }),
    spec({
      type: "server-groups",
      one: "Server Group",
      many: "Server Groups",
      useList: useServerGroupList,
    }),
    spec({
      type: "instance-snapshots",
      one: "Instance Snapshot",
      many: "Instance Snapshots",
      useList: useInstanceSnapshotList,
    }),
    spec({
      type: "k8s",
      one: "Kubernetes Cluster",
      many: "Kubernetes Clusters",
      useList: useClusterList,
    }),
  ],
  [
    spec({
      type: "volumes",
      one: "Volume",
      many: "Volumes",
      useList: useVolumeList,
    }),
    spec({
      type: "volume-snapshots",
      one: "Volume Snapshot",
      many: "Volume Snapshots",
      useList: useSnapshotList,
    }),
    spec({
      type: "backups",
      one: "Volume Backup",
      many: "Volume Backups",
      useList: useBackupList,
    }),
    spec({
      type: "buckets",
      one: "Bucket",
      many: "Buckets",
      useList: useBucketList,
    }),
  ],
  [
    spec({
      type: "networks",
      one: "Network",
      many: "Networks",
      useList: useNetworkList,
    }),
    spec({ type: "ports", one: "Port", many: "Ports", useList: usePortList }),
    spec({
      type: "routers",
      one: "Router",
      many: "Routers",
      useList: useRouterList,
    }),
    spec({
      type: "floating-ips",
      one: "Floating IP",
      many: "Floating IPs",
      useList: useFloatingIpList,
    }),
    spec({
      type: "security-groups",
      one: "Security Group",
      many: "Security Groups",
      useList: useSecurityGroupList,
    }),
    spec({
      type: "load-balancers",
      one: "Load Balancer",
      many: "Load Balancers",
      useList: useLoadBalancerList,
    }),
  ],
  [
    spec({
      // The ONE row that does not share its resource's list hook. A `pkcs12`
      // certificate's payload is the bundle including its private key, and the
      // landing page reads public material only, so this counts without opening
      // a bundle. It cannot drift from
      // `/certificates`: both run the same `fetchCertificateRows`, which
      // yields exactly one row per candidate either way — see
      // `useCertificateCount`.
      type: "certificates",
      one: "Certificate",
      many: "Certificates",
      useList: useCertificateCount,
    }),
  ],
  [
    spec({
      type: "databases",
      one: "Database",
      many: "Databases",
      useList: useDatabaseList,
    }),
  ],
];

export function rowHref(spec: AnySpec): string {
  return resourceListHref(spec.type);
}

export function rowLabel(spec: AnySpec, count: number): string {
  return plural(count, spec.one, spec.many);
}
