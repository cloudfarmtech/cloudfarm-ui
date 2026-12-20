"use client";

/**
 * /[type]/new/page.tsx — Create resource page.
 *
 * Static `new` segment under `[type]`, so `/servers/new` does NOT match the
 * `[id]` dynamic route. Mirrors the list/detail guard model (redirect to /login
 * with no session) and renders inside the console shell.
 *
 * Each type with a dedicated create client renders that client. Any other type
 * is a 404 (never a generic invented form), raised before the session gate so
 * a server render answers it with a 404 status.
 */

import { Suspense, useEffect, useState, type ComponentType } from "react";
import { notFound, useParams, useRouter } from "next/navigation";

import { getSession, type StoredSession } from "@/lib/auth";
import { ConsoleShell } from "@/components/console/ConsoleShell";
import { RESOURCE_CONFIGS } from "../_components/resource-config";
import { ServersCreateClient } from "./_components/ServersCreateClient";
import { VolumesCreateClient } from "./_components/VolumesCreateClient";
import { ImagesCreateClient } from "./_components/ImagesCreateClient";
import { LoadBalancersCreateClient } from "./_components/LoadBalancersCreateClient";
import { K8sCreateClient } from "./_components/K8sCreateClient";
import { DatabasesCreateClient } from "./_components/DatabasesCreateClient";

// The clients below that read useSearchParams() each sit in their own boundary.
function SuspendedServersCreate() {
  return (
    <Suspense fallback={null}>
      <ServersCreateClient />
    </Suspense>
  );
}
function SuspendedVolumesCreate() {
  return (
    <Suspense fallback={null}>
      <VolumesCreateClient />
    </Suspense>
  );
}
function SuspendedImagesCreate() {
  return (
    <Suspense fallback={null}>
      <ImagesCreateClient />
    </Suspense>
  );
}

function SuspendedDatabasesCreate() {
  return (
    <Suspense fallback={null}>
      <DatabasesCreateClient />
    </Suspense>
  );
}

const CREATE_CLIENTS: Record<string, ComponentType> = {
  servers: SuspendedServersCreate,
  volumes: SuspendedVolumesCreate,
  images: SuspendedImagesCreate,
  "load-balancers": LoadBalancersCreateClient,
  k8s: K8sCreateClient,
  databases: SuspendedDatabasesCreate,
};

export default function CreateResourcePage() {
  const router = useRouter();
  const params = useParams<{ type: string }>();
  const type = params.type;

  const [session, setSession] = useState<StoredSession | null>(null);
  const [resolved, setResolved] = useState(false);

  useEffect(() => {
    const stored = getSession();
    if (!stored) {
      router.replace("/login");
      return;
    }
    setSession(stored);
    setResolved(true);
  }, [router]);


  // `Object.hasOwn` keeps inherited names such as `constructor` out.
  if (!Object.hasOwn(CREATE_CLIENTS, type)) notFound();
  if (!resolved || !session) return null;

  const Client = CREATE_CLIENTS[type];
  const config = RESOURCE_CONFIGS[type];

  return (
    <ConsoleShell
      session={session}
      active={type === "volumes" ? "volumes" : type === "images" ? "images" : type === "k8s" ? "k8s" : type === "databases" ? "databases" : config?.type ?? type}
    >
      <Client />
    </ConsoleShell>
  );
}
