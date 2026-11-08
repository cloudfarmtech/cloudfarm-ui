"use client";

/**
 * use-folder-level.ts — the folders at ONE prefix, for the destination picker.
 *
 * The picker browses, so every level it shows has to be fetched. Feeding it the
 * folders of the level the operator happens to be looking at in the browser
 * instead makes the same names reappear at every depth — descending into `a/`
 * offers `a/` again, and again, which reads as the picker inventing folders
 * that are not there.
 *
 * `delimiter: "/"` is what makes this one level: everything deeper collapses
 * into a common prefix rather than being listed.
 */

import { useQuery } from "@tanstack/react-query";

import { useS3Context } from "@/hooks/use-s3-context";
import { listObjects } from "@/lib/openstack/s3/client";
import { qk } from "@/lib/query-keys";

export interface UseFolderLevelResult {
  /** Folder names at this level — one segment each, no trailing slash. */
  folders: string[];
  state: "ready" | "loading" | "error";
  refetch: () => void;
}

/** The last segment of a common prefix: `a/b/c/` → `c`. */
function segmentOf(prefix: string): string {
  return prefix.replace(/\/$/, "").split("/").pop() ?? prefix;
}

export function useFolderLevel(
  bucket: string,
  prefix: string,
  enabled: boolean,
): UseFolderLevelResult {
  const { context, readiness } = useS3Context();

  const query = useQuery({
    queryKey: [...qk.buckets.all, bucket, "folder-level", prefix, context?.region],
    queryFn: async () => {
      const page = await listObjects(context!, bucket, { prefix, delimiter: "/" });
      return page.folders.map(segmentOf);
    },
    enabled: enabled && readiness === "ready" && bucket.length > 0,
    staleTime: 30 * 1000,
  });

  return {
    folders: query.data ?? [],
    state: query.isPending ? "loading" : query.isError ? "error" : "ready",
    refetch: () => void query.refetch(),
  };
}
