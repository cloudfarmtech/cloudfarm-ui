"use client";

/**
 * use-unfinished-uploads.ts — the interrupted uploads holding storage in a
 * bucket.
 *
 * Polled on demand rather than continuously: the answer is empty for almost
 * every operator, and asking on every listing would spend a request per folder
 * navigation to learn nothing.
 */

import { useQuery } from "@tanstack/react-query";

import { useS3Context } from "@/hooks/use-s3-context";
import { listMultipartUploads } from "@/lib/openstack/s3/client";
import { qk } from "@/lib/query-keys";

export interface UseUnfinishedUploadsResult {
  uploads: Array<{ key: string; uploadId: string; initiatedAt: string | null; heldBytes: number | null }>;
  isLoading: boolean;
}

export function useUnfinishedUploads(bucket: string): UseUnfinishedUploadsResult {
  const { context, readiness } = useS3Context();

  const query = useQuery({
    queryKey: [...qk.buckets.all, bucket, "unfinished-uploads", context?.region],
    queryFn: () => listMultipartUploads(context!, bucket),
    enabled: readiness === "ready" && bucket.length > 0,
    staleTime: 60 * 1000,
  });

  return {
    uploads: (query.data ?? []).map((u) => ({
      ...u,
      // The store does not report the bytes an unfinished upload holds in the
      // uploads listing, and it is NOT zero — reporting 0 would tell the
      // operator there is nothing to reclaim.
      heldBytes: null,
    })),
    isLoading: query.isPending,
  };
}
