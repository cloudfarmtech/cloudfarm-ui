import type { ComponentType } from "react";

import {
  BucketIcon,
  DatabaseIcon,
  FirewallIcon,
  type IconProps,
  KubernetesIcon,
  LoadBalancerIcon,
  NetworkIcon,
  RouterIcon,
  VmIcon,
  VolumeIcon,
} from "@/components/icons";
import type { PanelState } from "@/lib/async-state";

// Per-panel load state, driven from TanStack Query (isPending → loading,
// isError → error, empty payload → empty, else ready).
export type { PanelState };

export type Severity = "danger" | "warning" | "neutral";

export interface AttentionItem {
  id: string;
  name: string;
  description: string;
  severity: Severity;
  actionLabel: string;
  href: string;
}

/**
 * One rail in Usage and Limits. `used` and `limit` are the raw pair the rail
 * draws; `meta` is the printed text and is supplied only when the pair carries
 * a unit the bare numbers would lose (RAM, storage). The two are always
 * arithmetically identical — the printed value never disagrees with the fill.
 */
export interface QuotaUsage {
  id: string;
  label: string;
  used: number;
  limit: number;
  meta?: string;
}

export interface QuickAction {
  id: string;
  label: string;
  icon: ComponentType<IconProps>;
  href: string;
}

/**
 * Every resource an operator can create from the console home, in the sidebar's
 * own group order: compute, storage, networking, then databases.
 *
 * There is no "Upload Image" or "Invite Teammate" tile. A teammate tile would
 * point at `/team/invite`, a route this product does not have, so it would be a
 * 404 rather than a capability.
 *
 * Five of these have a dedicated create page under `/[type]/new`; the other
 * four (bucket, network, router, security group) are created from a dialog on
 * their list page, so their tile navigates to the list.
 */
export const QUICK_ACTIONS: QuickAction[] = [
  { id: "create-vm", label: "Create Instance", icon: VmIcon, href: "/servers/new" },
  { id: "create-volume", label: "Create Volume", icon: VolumeIcon, href: "/volumes/new" },
  {
    id: "create-k8s",
    label: "Create Kubernetes Cluster",
    icon: KubernetesIcon,
    href: "/k8s/new",
  },
  { id: "create-bucket", label: "Create Bucket", icon: BucketIcon, href: "/buckets" },
  { id: "create-network", label: "Create Network", icon: NetworkIcon, href: "/networks" },
  { id: "create-router", label: "Create Router", icon: RouterIcon, href: "/routers" },
  {
    id: "create-security-group",
    label: "Create Security Group",
    icon: FirewallIcon,
    href: "/security-groups",
  },
  {
    id: "create-lb",
    label: "Create Load Balancer",
    icon: LoadBalancerIcon,
    href: "/load-balancers/new",
  },
  {
    id: "create-database",
    label: "Create Database",
    icon: DatabaseIcon,
    href: "/databases/new",
  },
];
