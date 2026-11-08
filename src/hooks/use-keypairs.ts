"use client";

/**
 * use-keypairs.ts — TanStack Query hook backing the Key Pairs list screen
 * (`/key-pairs`). All server state flows through TanStack Query; the component
 * never calls `fetch` directly (CONTRIBUTING.md, "API and transport").
 *
 * Transport: there is NO skyline `/extension/*`
 * endpoint for key pairs — the list goes DIRECT to Nova via the proxy +
 * X-Auth-Token (`GET /os-keypairs`) at the module's pinned microversion 2.79
 * (kept < 2.92 so server-side key generation keeps working for the Create flow).
 *
 * Scoping: the query key includes the active project + region (shared `useScope`)
 * so switching project / region re-keys and re-fetches the rows.
 *
 * created_at: Nova's keypair LIST may omit `created_at` at MV 2.79 (only the
 * per-name GET carries it). When absent the Created column shows the muted
 * em-dash fallback — we never fabricate a date.
 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { getKeypair, listKeypairs, type Keypair } from "@/lib/openstack/nova";
import { useScope } from "@/hooks/use-overview";
import { qk } from "@/lib/query-keys";
import type { KeypairRow } from "@/app/[type]/_components/keypair-config";
import type { KeypairType } from "@/app/[type]/_components/keypair-cells";
import { formatDateTime } from "@/lib/format";
import { autoRefetch } from "@/lib/transition-refetch";

/** Format Nova's ISO `created_at` as the list's "04 Jun 2026, 11:20", or
 *  em-dash. Date AND time, like every other timestamp shown as data. */
export function fmtKeypairDate(iso?: string | null): string {
  return formatDateTime(iso);
}

/**
 * Project a Nova keypair onto the list `KeypairRow`. The row id is composed from
 * name + fingerprint so it stays stable AND unique even in an admin / all-users
 * view where two users can hold a same-named key pair (the per-user list itself
 * has unique names). Pure and exported for unit tests.
 */
export function toKeypairRow(kp: Keypair): KeypairRow {
  return {
    id: `${kp.name}::${kp.fingerprint}`,
    name: kp.name,
    type: (kp.type === "x509" ? "x509" : "ssh") as KeypairType,
    fp: kp.fingerprint,
    created: fmtKeypairDate(kp.created_at),
    createdAt: kp.created_at ?? null,
    user: kp.user_id ?? "",
    pub: kp.public_key,
  };
}

export interface UseKeypairListResult {
  rows: KeypairRow[];
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
  dataUpdatedAt: number;
}

/**
 * Drives the Key Pairs list. Maps Nova's `{ keypairs: [{ keypair }] }` envelope
 * to the row shape the config expects, and exposes loading / error flags plus a
 * `refetch` for the toolbar Refresh button and the error-state Retry.
 */
export function useKeypairList(
  autoRefreshMs: number | null = null,
): UseKeypairListResult {
  const { projectId, region } = useScope();

  const query = useQuery({
    queryKey: qk.keyPairs.list(projectId, region),
    enabled: projectId != null,
    refetchOnMount: "always",
    refetchInterval: autoRefetch(autoRefreshMs),
    queryFn: async () => {
      const res = await listKeypairs();
      return res.keypairs ?? [];
    },
  });

  const rows = useMemo(
    () => (query.data ?? []).map((k) => toKeypairRow(k.keypair)),
    [query.data],
  );

  return {
    rows,
    isLoading: query.isLoading || (projectId != null && query.isPending && !query.data),
    isError: query.isError,
    refetch: () => {
      void query.refetch();
    },
    dataUpdatedAt: query.dataUpdatedAt,
  };
}

/**
 * ONE key pair by name, for the View-details dialog opened from OUTSIDE the
 * Key Pairs list — an instance's Overview names its key pair, and that name is
 * the only handle it holds. `GET /os-keypairs/{name}` (never a filter over the
 * list) because only the per-name read carries `created_at`, which the dialog's
 * Created row shows.
 *
 * A key pair can be deleted while instances built from it keep running, so a
 * 404 here is ORDINARY, not a fault: the hook returns `row: null` and the
 * caller renders the name as plain text instead of an affordance that would
 * open an empty dialog. Nothing is toasted and no section errors.
 */
export function useKeypairDetail(name?: string | null): { row: KeypairRow | null } {
  const { projectId, region } = useScope();
  const trimmed = name?.trim() || null;

  const query = useQuery({
    queryKey: qk.keyPairs.detail(projectId, region, trimmed),
    enabled: projectId != null && trimmed != null,
    // A key pair is immutable — refetching one on every mount buys nothing.
    staleTime: Infinity,
    retry: false,
    queryFn: async () => {
      const res = await getKeypair(trimmed as string);
      // `?? null`, never the bare field: TanStack Query REJECTS a query that
      // resolves to `undefined` ("Query data cannot be undefined") and logs it
      // as an error, so a 200 whose body carries no `keypair` would turn this hook's
      // documented ordinary case — no key pair, `row: null` — into a console
      // error. `null` is a legitimate resolved value; `undefined` is not.
      return res.keypair ?? null;
    },
  });

  const row = useMemo(
    () => (query.data ? toKeypairRow(query.data) : null),
    [query.data],
  );
  return { row };
}
