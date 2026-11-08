"use client";

/**
 * /[type]/new/page.tsx — Create resource page.
 *
 * Static `new` segment under `[type]`, so `/servers/new` does NOT match the
 * `[id]` dynamic route. Mirrors the list/detail guard model (redirect to /login
 * with no session) and renders inside the console shell.
 *
 * Each type with a dedicated create client renders that client. Any other type
 * renders the "not available yet" notice (never a generic invented form).
 */

import { Suspense, useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";

import { getSession, type StoredSession } from "@/lib/auth";
import { ConsoleShell } from "@/components/console/ConsoleShell";
import { NotAvailableNotice } from "@/components/patterns/NotAvailableNotice";
import { RESOURCE_CONFIGS } from "../_components/resource-config";
import { ServersCreateClient } from "./_components/ServersCreateClient";
import { VolumesCreateClient } from "./_components/VolumesCreateClient";
import { ImagesCreateClient } from "./_components/ImagesCreateClient";
import { LoadBalancersCreateClient } from "./_components/LoadBalancersCreateClient";
import { K8sCreateClient } from "./_components/K8sCreateClient";
import { DatabasesCreateClient } from "./_components/DatabasesCreateClient";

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


  if (!resolved || !session) return null;

  const config = RESOURCE_CONFIGS[type];

  return (
    <ConsoleShell
      session={session}
      active={type === "volumes" ? "volumes" : type === "images" ? "images" : type === "k8s" ? "k8s" : type === "databases" ? "databases" : config?.type ?? type}
    >
      {type === "servers" ? (
        <Suspense fallback={null}>
          <ServersCreateClient />
        </Suspense>
      ) : type === "volumes" ? (
        <Suspense fallback={null}>
          <VolumesCreateClient />
        </Suspense>
      ) : type === "images" ? (
        <Suspense fallback={null}>
          <ImagesCreateClient />
        </Suspense>
      ) : type === "load-balancers" ? (
        <LoadBalancersCreateClient />
      ) : type === "k8s" ? (
        <K8sCreateClient />
      ) : type === "databases" ? (
        <DatabasesCreateClient />
      ) : (
        <NotAvailableNotice
          title="Not available yet"
          message={<>The “{type}” create form isn’t available yet.</>}
        />
      )}
    </ConsoleShell>
  );
}
