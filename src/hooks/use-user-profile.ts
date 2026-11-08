"use client";

/**
 * use-user-profile.ts — TanStack Query hook backing the /settings Profile tab.
 * Server state flows through TanStack Query; the component never calls `fetch`
 * directly (CONTRIBUTING.md, "API and transport").
 *
 * Scope: Profile is a "who am I" panel. The identity that matters is ALREADY in
 * the session snapshot (name / domain / default project / projects / roles), so
 * those render synchronously without any fetch. The ONLY thing this hook adds is
 * the account **email**, which the session does not carry — a best-effort enrich
 * via `GET /v3/identity/users/{id}` (DIRECT to Keystone, X-Auth-Token injected
 * by apiFetch). Identity edit is admin-only, so this stays read-only.
 *
 * Degrade: on enrich failure the panel keeps every session field and shows a
 * friendly retry line for the Email row only (CONTRIBUTING.md, "Required states" —
 * a load failure never shows a raw service+HTTP code). The whole panel is never
 * gated on this query.
 */

import { useQuery } from "@tanstack/react-query";

import { getUser } from "@/lib/openstack/keystone";
import { getSession } from "@/lib/auth";
import { useScope } from "@/hooks/use-overview";
import { qk } from "@/lib/query-keys";

/** Enrich lifecycle for the Email row: loading skeleton → ready value → retry line. */
export type ProfileEnrichState = "loading" | "error" | "ready";

export interface UseUserProfileResult {
  /** Account email from the enrich read, or null when unset / not yet loaded. */
  email: string | null;
  enrichState: ProfileEnrichState;
  refetch: () => void;
}

/**
 * Best-effort email enrichment for the current user. Everything else the Profile
 * panel renders comes from `getSession()` — this hook exists solely to fetch the
 * one field the session lacks.
 */
export function useUserProfile(): UseUserProfileResult {
  const { region } = useScope();
  const userId = getSession()?.user.id ?? null;

  const query = useQuery({
    queryKey: qk.userProfile(userId, region),
    enabled: userId != null,
    queryFn: async () => {
      const { user } = await getUser(userId!);
      return user;
    },
  });

  const enrichState: ProfileEnrichState = query.isError
    ? "error"
    : query.isSuccess
      ? "ready"
      : "loading";

  return {
    email: query.data?.email ?? null,
    enrichState,
    refetch: () => {
      void query.refetch();
    },
  };
}
