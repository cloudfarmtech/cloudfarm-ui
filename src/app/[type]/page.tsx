"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";

import { getSession, type StoredSession } from "@/lib/auth";
import { ConsoleShell } from "@/components/console/ConsoleShell";
import { NotAvailableNotice } from "@/components/patterns/NotAvailableNotice";
import { ResourceListClient } from "./_components/ResourceListClient";
import { VmListView } from "./_components/VmListView";
import { VolumeListView } from "./_components/VolumeListView";
import { NetworkListView } from "./_components/NetworkListView";
import { PortListView } from "./_components/PortListView";
import { RouterListView } from "./_components/RouterListView";
import { FloatingIpListView } from "./_components/FloatingIpListView";
import { LoadBalancerListView } from "./_components/LoadBalancerListView";
import { K8sListView } from "./_components/K8sListView";
import { DatabaseListView } from "./_components/DatabaseListView";
import { DatabaseConfigurationListView } from "./_components/DatabaseConfigurationListView";
import { DatabaseBackupListView } from "./_components/DatabaseBackupListView";
import { KeyPairListView } from "./_components/KeyPairListView";
import { ServerGroupListView } from "./_components/ServerGroupListView";
import { FlavorListView } from "./_components/FlavorListView";
import { SecurityGroupListView } from "./_components/SecurityGroupListView";
import { SnapshotListView } from "./_components/SnapshotListView";
import { BackupListView } from "./_components/BackupListView";
import { ImageListView } from "./_components/ImageListView";
import { InstanceSnapshotListView } from "./_components/InstanceSnapshotListView";
import { BucketListView } from "./_components/BucketListView";
import { KeyManagerListView } from "./_components/KeyManagerListView";
import { SecretContainerListView } from "./_components/SecretContainerListView";
import { CertificatesListView } from "./_components/CertificatesListView";
import { RESOURCE_CONFIGS } from "./_components/resource-config";

/**
 * Resource list (`/[type]`). Mirrors the Overview guard model
 * (src/app/page.tsx): with no session snapshot we redirect to /login; otherwise
 * we render the list inside the console shell. A type with a dedicated list view
 * renders it; a type with only a registered config renders the generic list;
 * any other type renders a "not available yet" notice.
 */
export default function ResourceListPage() {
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
      active={type === "volumes" ? "volumes" : type === "networks" ? "networks" : type === "ports" ? "ports" : type === "routers" ? "routers" : type === "floating-ips" ? "floating-ips" : type === "key-pairs" ? "key-pairs" : type === "server-groups" ? "server-groups" : type === "flavors" ? "flavors" : type === "security-groups" ? "security-groups" : type === "volume-snapshots" ? "volume-snapshots" : type === "backups" ? "backups" : type === "images" ? "images" : type === "instance-snapshots" ? "instance-snapshots" : type === "load-balancers" ? "load-balancers" : type === "k8s" ? "k8s" : type === "key-manager" ? "key-manager" : type === "secret-containers" ? "secret-containers" : type === "certificates" ? "certificates" : config?.type ?? type}
    >
      {type === "volume-snapshots" ? (
        // Snapshots (Cinder) — list-only + dialogs (View / Create with source-volume
        // picker + Force / Edit / Create-volume-from-snapshot / Delete + bulk).
        // Cinder snapshots list + mutations, auto-refresh poll (useSnapshotList).
        <SnapshotListView />
      ) : type === "security-groups" ? (
        // Security Groups (Neutron) — SecurityGroupListView wires the direct-Neutron
        // list + create/edit/delete onto the generic ResourceListClient (config
        // lives in security-group-config.tsx and is registered in RESOURCE_CONFIGS;
        // the wrapper stays because the header/empty-state Create CTA and the query
        // can't be reached through the bare config-only fallback).
        <SecurityGroupListView />
      ) : type === "volumes" ? (
        // Volumes (Cinder) — Cinder list + Nova attachment name-join
        // (use-volumes); bulk fan-out and per-row action dialogs live in
        // useVolumesListController (volumes-list-controller.tsx), not here.
        <VolumeListView />
      ) : type === "networks" ? (
        // Networks (Neutron) — direct Neutron list via TanStack Query (subnet
        // count from network.subnets length). See use-networks.
        <NetworkListView />
      ) : type === "ports" ? (
        // Ports (Neutron) — direct Neutron list via TanStack Query; attachment
        // translated from device_owner, system ports read-only. See use-ports.
        <PortListView />
      ) : type === "routers" ? (
        // Routers (Neutron L3) — router list + ports / floating-ips delete
        // pre-flight (useRouterList).
        <RouterListView />
      ) : type === "floating-ips" ? (
        // Floating IPs (Neutron) — the five lifecycle dialogs. floatingips list +
        // mutations (useFloatingIpList).
        <FloatingIpListView />
      ) : type === "load-balancers" ? (
        // Load Balancers (Octavia) — direct-Octavia list + cascade delete
        // (use-load-balancers / use-load-balancer-actions).
        <LoadBalancerListView />
      ) : type === "databases" ? (
        // Managed Databases (Trove) — direct-Trove `GET /instances/detail` joined
        // against the flavor catalogue by `str_id` (useDatabaseList). Per-instance
        // actions live on the detail page (`/databases/[id]`). Follows the
        // k8s / load-balancers shape — a dedicated wrapper owning its query,
        // deliberately NOT registered in RESOURCE_CONFIGS so a later edit here
        // can never silently fall through to the placeholder landing pad.
        <DatabaseListView />
      ) : type === "database-configurations" ? (
        // Database Configuration Groups (Trove) — direct-Trove
        // `GET /configurations`, paged to exhaustion
        // (useDatabaseConfigurationList). No status axis exists on this
        // resource, so there is no poll.
        <DatabaseConfigurationListView />
      ) : type === "database-backups" ? (
        // Database Backups (Trove) — project-wide list with Create, View and
        // Delete. Direct-Trove `GET /backups`, offset-paged to
        // exhaustion, joined to the shared `GET /instances` for database names
        // (useDatabaseBackupList). Polls while a backup is running.
        <DatabaseBackupListView />
      ) : type === "key-manager" ? (
        // Key Manager (Barbican) — secrets list + delete. The
        // direct-Barbican `GET /v1/secrets`, paged to exhaustion with an
        // explicit `sort=created:desc` so offset paging cannot skip or repeat a
        // row (useSecretList). No poll — a secret's `status` is ACTIVE on
        // creation and nothing moves it.
        //
        // Barbican is an OPTIONAL service: the view probes `hasService(
        // "barbican")` and renders the non-retryable `unavailable` state for a
        // region that deploys no key manager.
        //
        // Follows the databases / buckets / k8s shape — a dedicated wrapper
        // owning its query, deliberately NOT registered in RESOURCE_CONFIGS so a
        // later edit here can never silently fall through to the placeholder
        // landing pad.
        <KeyManagerListView />
      ) : type === "secret-containers" ? (
        // Secret Containers (Barbican) — the containers list + delete.
        // Direct-Barbican `GET /v1/containers`, paged to exhaustion
        // (useSecretContainerList). NO `sort` is sent, unlike the secrets read:
        // Barbican ignores it on this collection (see `listContainers` in
        // src/lib/openstack/barbican.ts), so the list's own `defaultSort` is the
        // only ordering there is.
        //
        // Same optional-service probe as `/key-manager`, sharing its copy.
        <SecretContainerListView />
      ) : type === "certificates" ? (
        // Security ▸ Certificates (Barbican) — a typed view over the SAME
        // `GET /v1/secrets` collection `/key-manager` reads, filtered to
        // certificate-shaped secrets and enriched with their parsed public facts
        // (useCertificateList). List-only — no
        // `/certificates/new`, no `[id]` detail route; the detail is
        // `ViewCertificateDialog`, matching flavors/key-pairs/server-groups/
        // volume-snapshots/instance-snapshots/backups. Gated single + bulk
        // delete (Barbican has no consumer registration to pre-flight
        // against). Same optional-service probe as `/key-manager`.
        <CertificatesListView />
      ) : type === "buckets" ? (
        // Object Storage (Ceph RGW over the Swift API) — bucket list + create /
        // delete + the read-only S3 access dialog. The direct-Swift account
        // listing, paged to exhaustion (useBucketList). No poll — a bucket has no
        // lifecycle state.
        //
        // Follows the databases / k8s / load-balancers shape — a dedicated
        // wrapper owning its query, deliberately NOT registered in
        // RESOURCE_CONFIGS so a later edit here can never silently fall through
        // to the placeholder landing pad.
        <BucketListView />
      ) : type === "k8s" ? (
        // Kubernetes (Magnum) — direct-Magnum cluster list (useClusterList).
        <K8sListView />
      ) : type === "key-pairs" ? (
        // Key Pairs (Nova) — the four dialogs (Create two-phase reveal, Import,
        // View, Delete + bulk partial-result). os-keypairs list + mutations,
        // < MV 2.92 (useKeypairList).
        <KeyPairListView />
      ) : type === "server-groups" ? (
        // Server Groups (Nova) — the three dialogs (Create with conditional
        // max-per-host, View with members sub-list, Delete single + bulk).
        // os-server-groups list + create/get/delete at MV 2.79
        // (useServerGroupList).
        <ServerGroupListView />
      ) : type === "flavors" ? (
        // Flavors (Nova) — read-only reference list (no create / edit / delete /
        // detail route); the View dialog (extra-specs KV + Launch deep-link).
        // Flavor list + flavor_families taxonomy (GET /extension/flavors),
        // taxonomyAbsent fallback (useFlavorList).
        <FlavorListView />
      ) : config ? (
        // A resource registers its config in RESOURCE_CONFIGS and is listed by the
        // generic ResourceListClient. Resources whose *ListView owns its own query
        // wiring (servers, images) get their own branch here too — `config` only
        // needs to be truthy to pass the outer gate; the wiring itself stays in
        // the *ListView.
        type === "servers" ? (
          // servers (VMs) read skyline data via TanStack Query.
          <VmListView config={config} />
        ) : type === "backups" ? (
          // Volume Backups (Cinder) — direct Cinder backups + volumes read
          // (source-volume name join + Create/Restore picker candidates +
          // base-full map), bulk fan-out, and per-row action dialogs
          // (use-backups / use-backup-actions). The config it renders through the
          // generic is its own `backupsConfig` (same registry entry), not the
          // type-erased `config` in scope here.
          <BackupListView />
        ) : type === "images" ? (
          // Images (Glance v2) — direct-Glance list + protect / deactivate /
          // delete actions (use-images / use-image-actions).
          <ImageListView />
        ) : type === "instance-snapshots" ? (
          // Instance Snapshots (Glance v2, image_type=snapshot) — the same
          // batched direct-Glance read as Images, partitioned client side
          // (use-images.ts `useInstanceSnapshotList`). List-only — no
          // create flow (snapshots are created from the Server detail page's
          // `nova createImage` action) and no detail page.
          <InstanceSnapshotListView />
        ) : (
          // Any other registered type renders through the generic list.
          // `key={type}` forces a full remount on every `[type]` change — this
          // branch is the ONE place `ResourceListClient` is reused as the SAME
          // component type across different resources (every resource with a
          // dedicated wrapper is a distinct component type instead, see the
          // comment near `useController` in ResourceListClient), so without the key
          // a client-side nav between two not-yet-wrapped types could keep the
          // instance mounted while `useController` presence/identity changes
          // underneath it, breaking hook order.
          <ResourceListClient key={type} config={config} />
        )
      ) : (
        <NotAvailable type={type} />
      )}
    </ConsoleShell>
  );
}

function NotAvailable({ type }: { type: string }) {
  return (
    <NotAvailableNotice
      title="Not available yet"
      message={<>The “{type}” resource list isn’t available yet.</>}
    />
  );
}
