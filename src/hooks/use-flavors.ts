"use client";

/**
 * use-flavors.ts — TanStack Query hook backing the read-only Flavors list
 * screen (`/flavors`). All server state flows through TanStack Query; the
 * component never calls `fetch` directly (CONTRIBUTING.md, "API and
 * transport"). READ-ONLY — there are no create / update / delete /
 * manage-access functions here or anywhere for this resource.
 *
 * Transport: there is NO skyline `/extension/*`
 * endpoint for flavors — the list goes DIRECT to Nova via the proxy +
 * X-Auth-Token (`GET /flavors/detail`) at the module's pinned microversion 2.79
 * (>= 2.61, the floor where `extra_specs` + `description` embed in the detail
 * list). The derived Category column joins each flavor against the skyline
 * `flavor_families` taxonomy (`useFlavorFamilies`, which already degrades to `[]`
 * on error/empty so it can NEVER block or error the page).
 *
 * Scoping: the query key includes the active project + region (shared `useScope`)
 * so switching project / region re-keys and re-fetches the rows.
 */

import { useMemo } from "react";
import { queryOptions, useQuery } from "@tanstack/react-query";

import { listFlavors, type Flavor } from "@/lib/openstack/nova";
import { useScope } from "@/hooks/use-overview";
import { useFlavorFamilies } from "@/hooks/use-create-pickers";
import { qk } from "@/lib/query-keys";
import {
  flavorCategory,
  type FlavorFamily,
} from "@/app/[type]/new/_lib/flavor-groups";
import type { FlavorRow } from "@/app/[type]/_components/flavor-config";
import { autoRefetch } from "@/lib/transition-refetch";

/**
 * Normalize Nova's swap field. At MV >= 2.75 (our pin is 2.79) it is an integer
 * in MiB, 0 when unset; below 2.75 it returned "" instead. The string branch is
 * unreachable at the pinned microversion and is kept so lowering the pin cannot
 * render "" as a size. "" / null / non-numeric → 0.
 */
function normalizeSwap(swap: Flavor["swap"]): number {
  if (typeof swap === "number") return Number.isFinite(swap) ? swap : 0;
  if (typeof swap === "string") {
    const n = Number(swap);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

/**
 * Project a Nova `Flavor` (MV >= 2.61 detail) onto the list `FlavorRow`.
 *
 * Extra-specs honesty: when `extra_specs` is PRESENT in the payload (even `{}`)
 * we pass it through (the View dialog shows "No extra specs" for `{}`). When it
 * is ABSENT (older MV / member 403 on the extra-specs read) we set
 * `specsUnavailable` and leave `specs` null → the dialog shows "Extra specs not
 * available". Never fabricated.
 *
 * Pure — exported for unit tests (no React / no I/O).
 */
export function toFlavorRow(f: Flavor, families: FlavorFamily[]): FlavorRow {
  const hasSpecs = f.extra_specs != null;
  return {
    id: f.id,
    name: f.name,
    vcpus: f.vcpus,
    ram: f.ram,
    disk: f.disk,
    ephemeral: f["OS-FLV-EXT-DATA:ephemeral"] ?? 0,
    swap: normalizeSwap(f.swap),
    // Public when the flag is absent (operators only stamp the flag for private
    // flavors); explicit false makes it Private.
    isPublic: f["os-flavor-access:is_public"] ?? true,
    disabled: f["OS-FLV-DISABLED:disabled"] ?? false,
    category: flavorCategory(f, families),
    description: f.description ?? null,
    rxtx: typeof f.rxtx_factor === "number" ? f.rxtx_factor : null,
    specs: hasSpecs ? (f.extra_specs as Record<string, string>) : null,
    ...(hasSpecs ? {} : { specsUnavailable: true }),
  };
}

/**
 * The one `GET /flavors/detail` read, keyed `qk.flavors.list`. Shared by every
 * flavor consumer — the Flavors list, the instance detail's flavor dialog and
 * the Resize picker (`usePickerFlavors`) — so one request serves them all; each
 * observer sets its own freshness options on top.
 */
export function flavorListQuery(projectId: string | null, region: string | null) {
  return queryOptions({
    queryKey: qk.flavors.list(projectId, region),
    queryFn: async (): Promise<Flavor[]> => {
      const res = await listFlavors();
      return res.flavors ?? [];
    },
  });
}

export interface UseFlavorListResult {
  rows: FlavorRow[];
  isLoading: boolean;
  isError: boolean;
  /** skyline `flavor_families` taxonomy unavailable (read failed or empty) → the
   *  view drops the Category column / facet / View row; the list still renders.
   *  This NEVER reflects a flavor-list error — only the (non-blocking) families
   *  read. */
  taxonomyAbsent: boolean;
  refetch: () => void;
  dataUpdatedAt: number;
}

/**
 * Drives the read-only Flavors list. Fetches the Nova `flavors/detail` list,
 * maps each flavor onto the row shape the config/client expects (deriving the
 * Category chip from the skyline `flavor_families` taxonomy), and exposes
 * loading / error flags plus a `refetch` for the toolbar Refresh button and the
 * error-state Retry. The families read is fetched separately and degrades to `[]`
 * (taxonomyAbsent) without ever blocking or erroring the flavor list.
 */
export function useFlavorList(
  autoRefreshMs: number | null = null,
): UseFlavorListResult {
  const { projectId, region } = useScope();

  const familiesQ = useFlavorFamilies();
  const familiesData = familiesQ.data;
  const families = useMemo<FlavorFamily[]>(() => familiesData ?? [], [familiesData]);

  const query = useQuery({
    ...flavorListQuery(projectId, region),
    enabled: projectId != null,
    refetchOnMount: "always",
    refetchInterval: autoRefetch(autoRefreshMs),
  });

  const rows = useMemo(
    () => (query.data ?? []).map((f) => toFlavorRow(f, families)),
    [query.data, families],
  );

  return {
    rows,
    isLoading:
      query.isLoading || (projectId != null && query.isPending && !query.data),
    isError: query.isError,
    // Families absent → Category dropped. Settled-and-empty only (an in-flight
    // families read is not yet "absent"); the families hook never errors out.
    taxonomyAbsent: !familiesQ.isPending && families.length === 0,
    refetch: () => {
      void query.refetch();
    },
    dataUpdatedAt: query.dataUpdatedAt,
  };
}

/**
 * The FlavorRow for one instance's flavor, so its detail page can open the same
 * ViewFlavorDialog the Flavors list opens.
 *
 * Resolved BY NAME against `GET /flavors/detail`, not by a per-id
 * `GET /flavors/{id}` — at microversion >= 2.47 Nova's embedded server flavor
 * is "a subset of the actual flavor information" and carries NO id
 * (api-ref parameters.yaml: original_name / vcpus / ram / disk / ephemeral_gb /
 * swap / extra_specs, and nothing else). We pin 2.79, so there is no id to
 * address and `original_name` is the only handle an instance holds. Flavor
 * names are unique within a deployment.
 *
 * It reuses `useFlavorList`, so the read shares one cache entry with the
 * /flavors screen instead of opening a second one.
 *
 * A flavor can be deleted while instances built from it keep running, so no
 * match is ORDINARY: the caller renders the name as plain text rather than an
 * affordance that would open an empty dialog.
 */
export function useFlavorRowByName(name?: string | null): {
  row: FlavorRow | null;
  taxonomyAbsent: boolean;
} {
  const { rows, taxonomyAbsent } = useFlavorList();
  const trimmed = name?.trim() || null;
  const row = useMemo(
    () => (trimmed ? rows.find((r) => r.name === trimmed) ?? null : null),
    [rows, trimmed],
  );
  return { row, taxonomyAbsent };
}
