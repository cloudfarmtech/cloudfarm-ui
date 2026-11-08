"use client";

/**
 * /[type]/[id]/page.tsx — Resource detail page.
 *
 * Client dispatcher: picks the per-resource detail client by the [type] slug;
 * a slug with no dedicated client falls through to the Instance detail. Each
 * client reads the [id] route param via useParams. The static /[type]/new
 * route takes precedence over this dynamic [id] segment.
 */

import { Suspense } from "react";
import { useParams } from "next/navigation";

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

export default function ResourceDetailPage() {
  const params = useParams<{ type: string }>();
  // VolumesDetailClient and BucketsDetailClient read useSearchParams(). Without
  // a boundary Next.js opts the whole route out of static rendering; each client
  // already owns its own loading state once it mounts, so the fallback is empty.
  if (params.type === "volumes")
    return (
      <Suspense fallback={null}>
        <VolumesDetailClient />
      </Suspense>
    );
  if (params.type === "networks") return <NetworksDetailClient />;
  if (params.type === "ports") return <PortsDetailClient />;
  if (params.type === "routers") return <RoutersDetailClient />;
  if (params.type === "security-groups") return <SecurityGroupsDetailClient />;
  if (params.type === "floating-ips") return <FloatingIpsDetailClient />;
  if (params.type === "images") return <ImagesDetailClient />;
  if (params.type === "load-balancers") return <LoadBalancersDetailClient />;
  if (params.type === "k8s") return <K8sDetailClient />;
  if (params.type === "databases") return <DatabasesDetailClient />;
  if (params.type === "database-configurations") return <DatabaseConfigurationsDetailClient />;
  if (params.type === "key-manager") return <KeyManagerDetailClient />;
  if (params.type === "secret-containers") return <SecretContainerDetailClient />;
  // The bucket NAME is the [id] — Swift has no separate identifier, and a name
  // can never contain a slash, so it is always exactly one path segment.
  if (params.type === "buckets")
    return (
      <Suspense fallback={null}>
        <BucketsDetailClient />
      </Suspense>
    );
  return <ServerDetailClient />;
}
