"use client";

/**
 * use-overview.ts — TanStack Query hooks feeding the console Overview
 * (all async server state goes through TanStack Query; CONTRIBUTING.md,
 * "API and transport").
 *
 * Every hook is KEYED BY THE ACTIVE PROJECT + REGION taken from the session
 * snapshot. Switching project (ProjectSwitcher → switchProject) changes the
 * scope, which changes the keys, which forces a re-fetch under the new scope.
 *
 * Backend coverage:
 *   - GET /extension/servers  (skyline) → instances, for the action list
 *   - GET /extension/volumes  (skyline) → volumes, for the action list
 *   - the three quota sets, direct to OpenStack — see `useQuotaQuery`
 *
 * The Overview's RESOURCE COUNTS are not here. Each row of the Resources panel
 * calls the same list hook its own list page calls (see `resource-rows.tsx`),
 * so a count and the list it links to can never disagree, and the read is
 * shared with that page through one cache entry rather than forked onto a
 * second query function under the same key.
 *
 * The Prometheus proxy (`/query?query=<PromQL>`) is not read anywhere: quota
 * figures come only from `openstack quota list`, and the load-balancer count
 * comes from the load-balancer list itself.
 *
 * NOT available in skyline-apiserver:
 *   - per-project activity / event log (only admin VictoriaLogs /logs/query) →
 *     no Recent Activity panel exists on the Overview; there is no read this
 *     console can use to populate one (see OverviewClient).
 */

import { useQuery } from "@tanstack/react-query";

import { apiFetch } from "@/lib/api";
import { getSession } from "@/lib/auth";
import { hasService } from "@/lib/openstack/catalog";
import * as cinder from "@/lib/openstack/cinder";
import * as neutron from "@/lib/openstack/neutron";
import * as nova from "@/lib/openstack/nova";
import { qk } from "@/lib/query-keys";
import { selectQuotaRows } from "@/app/_components/selectors";
import type { QuotaUsage } from "@/app/_components/data";

/* ----------------------------- response shapes ---------------------------- */

export interface SkylineServer {
  id: string;
  name?: string | null;
  status?: string | null;
  origin_data?: { name?: string; status?: string } & Record<string, unknown>;
}

export interface ServersResponse {
  servers: SkylineServer[];
}

export interface SkylineVolume {
  id: string;
  name?: string | null;
  status?: string | null;
  attachments?: Array<Record<string, unknown>> | null;
  origin_data?: Record<string, unknown>;
}

export interface VolumesResponse {
  count?: number;
  volumes: SkylineVolume[];
}

/* -------------------------------- scoping --------------------------------- */

/**
 * Active project + region from the non-secret session snapshot. Exported so
 * other resource hooks (e.g. the VM list) reuse the exact scoping/keying logic
 * instead of re-deriving it (one auth/scope source).
 */
export function useScope(): { projectId: string | null; region: string | null } {
  const session = getSession();
  return {
    projectId: session?.project.id ?? null,
    region: session?.region ?? null,
  };
}

/* --------------------------------- hooks ---------------------------------- */

export function useServersQuery() {
  const { projectId, region } = useScope();
  return useQuery({
    queryKey: qk.overview.sub("servers", projectId, region),
    queryFn: () => apiFetch<ServersResponse>("/extension/servers"),
    enabled: projectId != null,
  });
}

export function useVolumesQuery() {
  const { projectId, region } = useScope();
  return useQuery({
    queryKey: qk.overview.sub("volumes", projectId, region),
    queryFn: () => apiFetch<VolumesResponse>("/extension/volumes"),
    enabled: projectId != null,
  });
}

/* ------------------------------ usage & limits ---------------------------- */

/**
 * Usage and Limits — the project's quotas WITH usage, read straight from the
 * three services.
 *
 * These are exactly `openstack quota list --compute`, `--volume` and
 * `--network`, this console's only source of quota figures.
 * There is no `--loadbalancer` on that command, so Octavia is deliberately not called
 * here and no Load Balancers rail ships.
 *
 * One query → one panel state, matching the panel's single loading/error/
 * retry surface. The three reads settle together; a service ABSENT from the
 * region's catalog is skipped rather than thrown on, so a deployment without
 * (say) Cinder still shows its compute and network rails instead of an error.
 *
 * `isEmpty` flags the panel's empty state when no service returned a single
 * row with a real ceiling — a project whose quotas are all unlimited or all
 * zero has nothing to draw, which is an empty panel, not a failed one.
 */
export function useQuotaQuery() {
  const { projectId, region } = useScope();
  return useQuery({
    queryKey: qk.overview.sub("quotas", projectId, region),
    enabled: projectId != null,
    queryFn: async (): Promise<{ quotas: QuotaUsage[]; isEmpty: boolean }> => {
      const id = projectId as string;
      const [compute, volume, network] = await Promise.all([
        hasService("nova") ? nova.getQuotaSetDetail(id) : undefined,
        hasService("cinder") ? cinder.getQuotaSetUsage(id) : undefined,
        hasService("neutron") ? neutron.getQuotaDetails(id) : undefined,
      ]);

      const quotas = selectQuotaRows(
        compute?.quota_set,
        volume?.quota_set,
        network?.quota,
      );
      return { quotas, isEmpty: quotas.length === 0 };
    },
  });
}
