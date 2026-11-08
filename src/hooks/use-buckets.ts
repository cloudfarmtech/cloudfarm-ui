"use client";

/**
 * use-buckets.ts — TanStack Query hook backing the bucket list (`/buckets`).
 *
 * Transport: DIRECT to Ceph RGW over the Swift API via the proxy +
 * X-Auth-Token, through `swiftBase()` (project id in the path as
 * `AUTH_<id>` — see `catalog.ts`). skyline-apiserver serves nothing here.
 *
 * ONE read: `GET <account>?format=json`, paged to exhaustion by
 * `swift.listBuckets()`. No join, no second call, and specifically **no
 * per-bucket HEAD** — every field this list renders is already inline on the
 * account listing. The one fact that would need a HEAD (`X-Container-Read`,
 * i.e. public vs private) is deliberately absent from this slice: it would be
 * an N+1 fan-out re-issued on every refetch, so no ACL is shown here.
 *
 * NO POLLING, deliberately. A Swift bucket has no lifecycle state — there is no
 * BUILD/DELETING equivalent to watch. The counters are additionally eventually
 * consistent in RGW, so a poll would chase numbers that lag writes by design
 * rather than converging on anything.
 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import * as swift from "@/lib/openstack/swift";
import { isSystemBucket } from "@/app/[type]/_components/_lib/bucket-rules";
import { useScope } from "@/hooks/use-overview";
import { qk } from "@/lib/query-keys";
import { autoRefetch } from "@/lib/transition-refetch";

export interface BucketRow {
  /**
   * The bucket name IS its identity — Swift has no separate id. It is the path
   * segment, the row key and the display-by-ID handle, and it is immutable
   * (there is no container rename at any layer).
   */
  id: string;
  name: string;
  /**
   * `null` means UNKNOWN, not zero. RGW fills these counters only when it has
   * computed stats for the listing, so an absent value must render as an
   * em-dash — a bucket shown as "0 objects" that actually holds backups
   * invites a delete.
   */
  objectCount: number | null;
  bytes: number | null;
  /**
   * The two counters above have not arrived yet.
   *
   * They come from a per-bucket `HeadBucket` that lands AFTER the row does, so
   * "not here yet" is a third state beside "unknown" and a genuine zero. One
   * flag covers both columns because one request fills both.
   */
  statsPending: boolean;
  /**
   * The bucket's CREATION time, despite the wire field being called
   * `last_modified` (see `swift.ts`). `""` when RGW did not supply it.
   */
  created: string;
  /** Owned by a platform service → browse and download only, no mutations. */
  system: boolean;
}

export function toBucketRow(container: swift.SwiftContainer): BucketRow {
  return {
    id: container.name,
    name: container.name,
    // `?? null` and not `?? 0`: absent is unknown. Note `0` is a legitimate
    // value RGW does report for a genuinely empty bucket, so this cannot be
    // collapsed into a falsy check.
    objectCount: container.count ?? null,
    bytes: container.bytes ?? null,
    created: container.last_modified ?? "",
    system: isSystemBucket(container.name),
    // The Swift account listing carries both counters in the SAME response, so
    // nothing is pending on this lane. The flag exists for the S3 lane, where
    // ListBuckets returns neither and a HeadBucket fan-out fills them in.
    statsPending: false,
  };
}

export interface UseBucketListResult {
  rows: BucketRow[];
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => void;
  /** Epoch ms of the last successful read — drives the toolbar's "Updated" stamp. */
  dataUpdatedAt: number;
}

export function useBucketList(
  autoRefreshMs: number | null = null,
): UseBucketListResult {
  const { projectId, region } = useScope();
  const enabled = projectId != null;

  const query = useQuery({
    queryKey: qk.buckets.list(projectId, region),
    enabled,
    refetchOnMount: "always",
    refetchInterval: autoRefetch(autoRefreshMs),
    queryFn: () => swift.listBuckets(),
  });

  const rows = useMemo(() => (query.data ?? []).map(toBucketRow), [query.data]);

  return {
    rows,
    // The `isPending` half keeps the skeleton up while the project scope is
    // still resolving (`enabled: false` leaves `isLoading` false but
    // `isPending` true), so a scope-less first paint renders loading rather
    // than flashing the empty state.
    isLoading: query.isLoading || (enabled && query.isPending),
    isError: query.isError,
    error: query.error,
    refetch: () => void query.refetch(),
    dataUpdatedAt: query.dataUpdatedAt,
  };
}

/**
 * The S3-compatible endpoint for the current region, for the read-only S3
 * access dialog.
 *
 * A separate query from the bucket list on purpose: it reads the KEYSTONE
 * catalog (skyline's profile catalog has the host stripped — see
 * `getObjectStoreEndpoint`), it is region-scoped rather than project-scoped,
 * and it must not make the list wait on, or fail with, a second service.
 *
 * `enabled` only while the dialog is open, so a screen nobody opens the dialog
 * on never issues the call.
 *
 * `null` is a legitimate resolved value, not an error: it means the endpoint
 * could not be derived safely (no public object-store entry for this region, or
 * a catalog URL that is not under the default `/swift/` prefix, so the origin
 * is not known to be an S3 root). The dialog degrades rather than printing a
 * host that will not work.
 */
export function useObjectStoreEndpoint(enabled: boolean) {
  const { region } = useScope();

  const query = useQuery({
    queryKey: qk.objectStoreEndpoint(region),
    enabled,
    // The endpoint is a deployment fact; it does not change while the console
    // is open.
    staleTime: Infinity,
    queryFn: () => swift.getObjectStoreEndpoint(region),
  });

  return {
    endpoint: query.data ?? null,
    isLoading: query.isPending && enabled,
    isError: query.isError,
  };
}
