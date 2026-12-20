"use client";

/**
 * use-bucket-detail.ts — the object browser's BUCKET-level read
 * (`/buckets/[name]`), as distinct from its folder listing.
 *
 * ONE `HEAD <account>/<bucket>`, and it answers two questions the folder
 * listing structurally cannot:
 *
 *  1. **The whole-bucket totals.** `x-container-object-count` /
 *     `x-container-bytes-used` are per BUCKET. A folder listing carries no
 *     count header at all, which is exactly why the root meta line
 *     ("N objects · X in this bucket") is shown only at the bucket root and is
 *     absent — not zero — inside a prefix.
 *  2. **Whether the bucket exists.** A `HEAD` on a missing bucket is a clean
 *     404. The listing read cannot own not-found: a 404 there is
 *     indistinguishable from a gateway hiccup, and rendering "this bucket
 *     doesn't exist" over a transient failure tells the user their data is
 *     gone when it is not.
 *
 * Both counters are `number | null`, never coerced to 0 — RGW fills them only
 * when it has computed stats, and they lag writes by design (they are
 * eventually consistent). So the meta line is a fact about the bucket, not a
 * live counter, and NOTHING here polls.
 */

import { useQuery } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";
import * as swift from "@/lib/openstack/swift";
import { isSystemBucket } from "@/app/[type]/_components/_lib/bucket-rules";
import { useScope } from "@/hooks/use-overview";
import { qk } from "@/lib/query-keys";

export interface BucketDetail {
  name: string;
  /** Whole-bucket object count. `null` = RGW reported none (unknown). */
  objectCount: number | null;
  /** Whole-bucket bytes. `null` = unknown. */
  bytes: number | null;
  /** The bucket's creation time (ISO-8601 UTC), from the HEAD's `X-Timestamp`. `null` = unknown. */
  createdAt: string | null;
  /**
   * Owned by a platform service → browse only, every mutating affordance
   * ABSENT rather than disabled.
   *
   * Derived from the NAME, which is the only input available on a deep link:
   * there is no `BucketRow` in hand when someone pastes `/buckets/team-assets`
   * into the address bar, and gating on a rendered control instead of the
   * predicate is what lets a later refactor re-enable a mutation on a
   * service-owned bucket.
   */
  system: boolean;
}

export interface UseBucketDetailResult {
  bucket: BucketDetail | null;
  isLoading: boolean;
  /** The bucket is not there — a real 404 on the HEAD, nothing else. */
  isNotFound: boolean;
  /** Any other failure. Never overlaps `isNotFound`. */
  isError: boolean;
  refetch: () => void;
}

export function useBucketDetail(name: string): UseBucketDetailResult {
  const { projectId, region } = useScope();
  const enabled = projectId != null && name !== "";

  const query = useQuery({
    queryKey: [...qk.buckets.all, "meta", name, projectId, region],
    enabled,
    refetchOnMount: "always",
    // A 404 is the answer, not a fault: retrying it just delays the
    // not-found state behind three pointless round trips.
    retry: (count, err) => !(err instanceof ApiError && err.status === 404) && count < 2,
    queryFn: async (): Promise<BucketDetail> => {
      const meta = await swift.bucketMeta(name);
      return {
        name,
        objectCount: meta.objectCount,
        bytes: meta.bytesUsed,
        createdAt: meta.createdAt,
        system: isSystemBucket(name),
      };
    },
  });

  const notFound = query.error instanceof ApiError && query.error.status === 404;

  return {
    bucket: query.data ?? null,
    // `isPending` keeps the skeleton up while the project scope resolves;
    // `enabled: false` leaves `isLoading` false but `isPending` true, and a
    // scope-less first paint must not flash not-found.
    isLoading: query.isLoading || (enabled && query.isPending),
    isNotFound: notFound,
    isError: query.isError && !notFound,
    refetch: () => void query.refetch(),
  };
}
