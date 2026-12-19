"use client";

/**
 * /[type]/[id]/page.tsx — Resource detail page.
 *
 * Client dispatcher: picks the per-resource detail client by the [type] slug.
 * A slug with no detail client is a 404 — a list-only type such as
 * `key-pairs`, or a slug that is no type at all. Each client reads the [id]
 * route param via useParams. The static /[type]/new route takes precedence
 * over this dynamic [id] segment.
 */

import { Suspense, type ComponentType } from "react";
import { notFound, useParams } from "next/navigation";

import { ServerDetailClient } from "./_components/ServerDetailClient";
import { VolumesDetailClient } from "./_components/VolumesDetailClient";
import { NetworksDetailClient } from "./_components/NetworksDetailClient";
import { PortsDetailClient } from "./_components/PortsDetailClient";
import { RoutersDetailClient } from "./_components/RoutersDetailClient";
import { SecurityGroupsDetailClient } from "./_components/SecurityGroupsDetailClient";
import { FloatingIpsDetailClient } from "./_components/FloatingIpsDetailClient";
import { ImagesDetailClient } from "./_components/ImagesDetailClient";
import { LoadBalancersDetailClient } from "./_components/LoadBalancersDetailClient";
import { K8sDetailClient } from "./_components/K8sDetailClient";
import { DatabasesDetailClient } from "./_components/DatabasesDetailClient";
import { DatabaseConfigurationsDetailClient } from "./_components/DatabaseConfigurationsDetailClient";
import { BucketsDetailClient } from "./_components/BucketsDetailClient";
import { KeyManagerDetailClient } from "./_components/KeyManagerDetailClient";
import { SecretContainerDetailClient } from "./_components/SecretContainerDetailClient";

// VolumesDetailClient and BucketsDetailClient read useSearchParams(). Without
// a boundary Next.js opts the whole route out of static rendering; each client
// already owns its own loading state once it mounts, so the fallback is empty.
function SuspendedVolumesDetail() {
  return (
    <Suspense fallback={null}>
      <VolumesDetailClient />
    </Suspense>
  );
}
function SuspendedBucketsDetail() {
  return (
    <Suspense fallback={null}>
      <BucketsDetailClient />
    </Suspense>
  );
}

const DETAIL_CLIENTS: Record<string, ComponentType> = {
  servers: ServerDetailClient,
  volumes: SuspendedVolumesDetail,
  networks: NetworksDetailClient,
  ports: PortsDetailClient,
  routers: RoutersDetailClient,
  "security-groups": SecurityGroupsDetailClient,
  "floating-ips": FloatingIpsDetailClient,
  images: ImagesDetailClient,
  "load-balancers": LoadBalancersDetailClient,
  k8s: K8sDetailClient,
  databases: DatabasesDetailClient,
  "database-configurations": DatabaseConfigurationsDetailClient,
  "key-manager": KeyManagerDetailClient,
  "secret-containers": SecretContainerDetailClient,
  // The bucket NAME is the [id] — Swift has no separate identifier, and a name
  // can never contain a slash, so it is always exactly one path segment.
  buckets: SuspendedBucketsDetail,
};

export default function ResourceDetailPage() {
  const { type } = useParams<{ type: string }>();
  // `Object.hasOwn` keeps inherited names such as `constructor` out.
  if (!Object.hasOwn(DETAIL_CLIENTS, type)) notFound();
  const Client = DETAIL_CLIENTS[type];
  return <Client />;
}
