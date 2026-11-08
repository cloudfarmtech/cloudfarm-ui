"use client";

/**
 * use-secrets.ts — TanStack Query hook backing the Key Manager list
 * (`/key-manager`).
 *
 * Transport: DIRECT to Barbican via the proxy + X-Auth-Token, through
 * `serviceBase("barbican")`. No project id in the path — the token's scope
 * selects the project (see `catalog.ts`).
 *
 * ONE read: `GET /v1/secrets`, paged to exhaustion by `barbican.listSecrets()`.
 * No join and no second call — every field this list renders is inline on the
 * collection row, and the get-one route returns the identical shape.
 *
 * `creator_id` is deliberately NOT name-joined against Keystone. It is a user
 * id, and a `GET /v3/users/{id}` fan-out per distinct creator would be a second
 * service on the critical path of a list whose own read is one call — for a
 * column that is optional and off by default. The raw id renders as mono data
 * in its own cell, which the "no API tokens in user copy" rule allows.
 *
 * NO POLLING, deliberately. A secret has exactly one lifecycle field
 * (`status`) and nothing moves it on its own: `PENDING` exists only in the
 * window between a metadata-only `POST` and the payload `PUT` that completes
 * it, and this console issues neither. There is no server-side transition to
 * watch, so the 5s transitional poll `useDatabaseList` runs has no counterpart
 * here — the same call `useDatabaseConfigurationList` makes, for the same
 * reason. Manual Refresh stays available.
 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import * as barbican from "@/lib/openstack/barbican";
import { useScope } from "@/hooks/use-overview";
import { qk } from "@/lib/query-keys";
import { autoRefetch } from "@/lib/transition-refetch";

/** Presentation buckets for Barbican's `status`. */
export type SecretStatusBucket =
  | "active" // ACTIVE — stored and usable
  | "pending" // PENDING — metadata exists, payload not yet stored
  | "error" // ERROR
  | "unknown"; // anything else — rendered as the raw string, never guessed at

/**
 * Barbican's status vocabulary is tiny and closed (`barbican.model.models.States`:
 * PENDING, ACTIVE, ERROR). `unknown` is the catch-all that keeps an unmapped
 * value rendering verbatim as a neutral dot rather than being silently coerced
 * into one of the three — the same contract `statusBucket` keeps for Nova.
 */
export function secretStatusBucket(status: string | null | undefined): SecretStatusBucket {
  switch ((status ?? "").toUpperCase()) {
    case "ACTIVE":
      return "active";
    case "PENDING":
      return "pending";
    case "ERROR":
      return "error";
    default:
      return "unknown";
  }
}

export interface SecretRow {
  /** Parsed out of `secret_ref` — Barbican returns no bare `id`. */
  id: string;
  /**
   * The `secret_ref` VERBATIM, exactly as Barbican returned it.
   *
   * Kept because it is the only value a write may use to point at this secret:
   * `POST /v1/containers` checks every `secret_ref` against Barbican's OWN
   * configured base URL, which is not the proxied path this app talks to, so a
   * ref rebuilt from `id` is rejected — with a message that explains nothing
   * ("Provided field value is not supported"). Never fetch it; it names
   * Barbican's own host and port. See
   * `BarbicanContainerCreateBody` in src/lib/openstack/barbican.ts.
   */
  ref: string;
  /** `""` when the secret is nameless. Barbican allows this and does not
   *  enforce uniqueness either, so the name is never an identifier. */
  name: string;
  /** Raw Barbican status, verbatim — the cell renders it unchanged when the
   *  bucket is `unknown`. */
  status: string;
  statusBucket: SecretStatusBucket;
  /** `""` when absent. Barbican's own default is `opaque`, but it is the
   *  SERVER's default at create time, not a value this client may fabricate on
   *  read — a row whose `secret_type` is null renders the miss dash. */
  secretType: string;
  /** `""` / `null` when the creator supplied no such metadata. Barbican never
   *  derives these from the payload. */
  algorithm: string;
  bitLength: number | null;
  mode: string;
  /** NAIVE Barbican datetimes, unparsed — `""` when absent. Every consumer must
   *  go through `toUtcDate` (`new Date` reads these as local time). */
  expiration: string;
  created: string;
  updated: string;
  /** Keystone user id of the creator, `""` when absent. Not name-joined. */
  creatorId: string;
}

export function toSecretRow(secret: barbican.BarbicanSecret): SecretRow {
  const status = secret.status ?? "";
  return {
    id: barbican.secretId(secret.secret_ref),
    ref: secret.secret_ref,
    name: secret.name ?? "",
    status,
    statusBucket: secretStatusBucket(status),
    secretType: secret.secret_type ?? "",
    algorithm: secret.algorithm ?? "",
    bitLength: secret.bit_length ?? null,
    mode: secret.mode ?? "",
    expiration: secret.expiration ?? "",
    created: secret.created ?? "",
    updated: secret.updated ?? "",
    creatorId: secret.creator_id ?? "",
  };
}

export interface UseSecretListResult {
  rows: SecretRow[];
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => void;
  /** Epoch ms of the last successful read — drives the toolbar's "Updated" stamp. */
  dataUpdatedAt: number;
}

export function useSecretList(
  autoRefreshMs: number | null = null,
): UseSecretListResult {
  const { projectId, region } = useScope();
  const enabled = projectId != null;

  const query = useQuery({
    queryKey: qk.keyManager.list(projectId, region),
    enabled,
    refetchOnMount: "always",
    refetchInterval: autoRefetch(autoRefreshMs),
    queryFn: async () => (await barbican.listSecrets()).secrets,
  });

  const rows = useMemo(
    () =>
      (query.data ?? [])
        .map(toSecretRow)
        // An unparseable `secret_ref` yields `id: ""`. Such a row cannot be
        // selected, deleted or keyed stably, and two of them would collide, so
        // it is dropped rather than rendered as a phantom the user can click.
        // This is a guard against a malformed reference, not a workaround.
        .filter((r) => r.id !== ""),
    [query.data],
  );

  return {
    rows,
    // Mirrors `useDatabaseConfigurationList`: the `isPending` half keeps the
    // skeleton up while the project scope is still resolving (`enabled: false`
    // leaves `isLoading` false but `isPending` true), so a scope-less first
    // paint renders loading rather than briefly flashing the empty state.
    isLoading: query.isLoading || (enabled && query.isPending),
    isError: query.isError,
    error: query.error,
    refetch: () => void query.refetch(),
    dataUpdatedAt: query.dataUpdatedAt,
  };
}
