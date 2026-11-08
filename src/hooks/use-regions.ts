"use client";

/**
 * use-regions.ts — TanStack Query hook for the PRE-AUTH region catalog
 * (all async server state goes through TanStack Query; CONTRIBUTING.md,
 * "API and transport").
 *
 * The login screen needs the list of identity-service regions BEFORE the user
 * authenticates (it feeds the region Select that is part of the credentials).
 * skyline exposes `GET /contrib/regions` as a pre-auth endpoint (skyline source
 * api/v1/contrib.py: `list_regions()` has no profile dependency, unlike
 * `/contrib/domains`). It returns a bare `List[str]`, e.g. ["staging"].
 *
 * Regions are arbitrary backend strings sent VERBATIM to `/login` (see
 * `Credentials.region` in auth.ts), so `value` is the raw string untouched. We
 * keep `label` identical to keep the picker honest — no invented display names.
 */

import { useQuery } from "@tanstack/react-query";

import { apiFetch } from "@/lib/api";
import { qk, STALE } from "@/lib/query-keys";

/** A region option for the login picker. `value` is sent verbatim to /login. */
export interface RegionOption {
  value: string;
  label: string;
}

/** Map skyline's bare `string[]` into picker options (label === raw value). */
export function toRegionOptions(regions: string[]): RegionOption[] {
  return regions.map((region) => ({ value: region, label: region }));
}

/**
 * Fetch the pre-auth region catalog for the login screen. No token/cookie is
 * required, hence `authenticated: false`. Regions rarely change, so we cache
 * generously and avoid refetch churn while the user fills in the login form.
 */
export function useRegions() {
  return useQuery<string[], Error, RegionOption[]>({
    queryKey: qk.regions,
    queryFn: () =>
      apiFetch<string[]>("/contrib/regions", { authenticated: false }),
    select: toRegionOptions,
    staleTime: STALE.long,
    retry: 1,
    refetchOnWindowFocus: false,
  });
}
