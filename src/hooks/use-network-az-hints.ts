"use client";

/**
 * use-network-az-hints.ts — the create-network "Availability-zone hints" data
 * source. Two dependent, dialog-gated reads drive a single derived `azSource`
 * the dialog switches on:
 *
 *   1. `GET /v2.0/extensions` — is the `network_availability_zone` extension
 *      present? (session-cached, `staleTime: Infinity`; mirrors
 *      `useQosFipCapability`). Defaults OFF until confirmed and while the probe
 *      is in flight — so the field stays hidden rather than flashing.
 *   2. `GET /v2.0/availability_zones`, filtered client-side to available network
 *      AZs (`listNetworkAvailabilityZones`) — the AZ names, fetched ONLY once
 *      the extension is confirmed present (dependent, `enabled`-gated; mirrors
 *      `useQosPolicyPicker`).
 *
 * Both queries are gated on the dialog being `open`, so nothing fetches until
 * the operator opens Create Network.
 *
 * `azSource` degrades gracefully — the field never errors the dialog:
 *   - extension absent (or probe still in flight)      → 'unavailable' (hidden)
 *   - extension present, AZ list errors (incl. 403)    → 'unavailable' (hidden)
 *   - extension present, AZ list empty                 → 'unavailable' (hidden)
 *   - extension present, AZ list still loading         → 'loading'     (muted row)
 *   - extension present, ≥1 AZ                          → 'available'   (chip-multi)
 *
 * Transport: DIRECT to Neutron via the proxy + X-Auth-Token; no raw fetch in
 * components (CONTRIBUTING.md, "API and transport").
 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import * as neutron from "@/lib/openstack/neutron";
import { useScope } from "@/hooks/use-overview";
import { qk, STALE } from "@/lib/query-keys";

export type AzSource = "unavailable" | "loading" | "available";

/** True when the `network_availability_zone` extension is advertised. */
export function hasNetworkAzExtension(
  extensions: ReadonlyArray<{ alias: string }> | undefined,
): boolean {
  return (extensions ?? []).some((e) => e.alias === "network_availability_zone");
}

/**
 * The pure `azSource` decision — factored out so all five branches are
 * unit-asserted directly (repo convention: test the deriver, keep the hook a
 * thin wrapper). Order matters: absence and errors degrade to 'unavailable'
 * before the loading/empty checks.
 */
export function deriveAzSource(input: {
  hasExtension: boolean;
  isError: boolean;
  isLoading: boolean;
  options: string[];
}): AzSource {
  if (!input.hasExtension) return "unavailable";
  if (input.isError) return "unavailable";
  if (input.isLoading) return "loading";
  if (input.options.length === 0) return "unavailable";
  return "available";
}

export interface NetworkAzHints {
  azSource: AzSource;
  /** The selectable AZ names (empty unless `azSource === 'available'`). */
  options: string[];
}

/**
 * Resolve the create-network AZ-hints source. `open` gates BOTH reads so the
 * dialog only fetches while it is shown.
 */
export function useNetworkAzHints(open: boolean): NetworkAzHints {
  const { projectId, region } = useScope();

  const extQuery = useQuery({
    queryKey: qk.networkAzHints.extension(region),
    queryFn: () => neutron.listExtensions(),
    enabled: open,
    staleTime: Infinity,
  });
  const hasExtension = useMemo(
    () => hasNetworkAzExtension(extQuery.data?.extensions),
    [extQuery.data],
  );

  const listQuery = useQuery({
    queryKey: qk.networkAzHints.list(projectId, region),
    queryFn: () => neutron.listNetworkAvailabilityZones(),
    enabled: open && hasExtension,
    staleTime: STALE.medium,
  });
  const options = useMemo(() => listQuery.data ?? [], [listQuery.data]);

  const azSource = deriveAzSource({
    hasExtension,
    isError: listQuery.isError,
    isLoading: listQuery.isLoading,
    options,
  });

  return { azSource, options };
}
