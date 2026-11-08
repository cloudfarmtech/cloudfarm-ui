"use client";

/**
 * use-bucket-objects.ts — the object browser's listing read
 * (`/buckets/[name]?prefix=…`).
 *
 * Transport: DIRECT to Ceph RGW over the Swift API. See `swift.ts`.
 *
 * APPENDING, cursor-based — deliberately not `useInfiniteQuery`'s page array
 * flattened per render, and deliberately not offset paging. Swift continues a
 * listing from `marker=<last name seen>`: there is no page index to jump to and
 * no total to count towards, so the UI advances a cursor and appends. That is
 * why the footer is "Load more" rather than Prev/Next.
 *
 * NO POLL. Objects have no lifecycle state to watch, and RGW's counters are
 * eventually consistent, so a poll would chase numbers that lag by design.
 *
 * `refresh()` DEPENDS on `apiRequest` sending `cache: "no-store"`. RGW answers a
 * container listing with `Last-Modified` (the bucket's creation time, never
 * bumped by an object write) and no `Cache-Control`, so without that option the
 * browser answers the re-read from its own cache for a tenth of the bucket's
 * age — the refresh fires and paints the listing the operator already had.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import * as swift from "@/lib/openstack/swift";
import { qk } from "@/lib/query-keys";
import { useScope } from "@/hooks/use-overview";

/** One row of the browser: a folder, an object, or the ".." navigation row. */
export interface BrowserEntry {
  /** Stable row id — the full object name, or the prefix for a folder. */
  id: string;
  /** What the row shows: the last path segment, without the trailing slash. */
  label: string;
  kind: "up" | "folder" | "object";
  /** Full object name; only meaningful for `kind: "object"`. */
  name: string;
  /** Full prefix (with trailing slash); only for `kind: "folder"`. */
  prefix?: string;
  /** `null` for folders and the up-row — Swift reports no size for a prefix. */
  bytes: number | null;
  /** `null` for folders and the up-row. Unlike a container's, an OBJECT's
   *  last_modified is a true write time. */
  modified: string | null;
  /** The store's own type for the object. `null` for folders and the up-row. */
  contentType: string | null;
  /**
   * The object's ETag, WITHOUT the quotes the store wraps it in — those are
   * transport syntax, not part of the value.
   *
   * Labelled ETag and never MD5: a multipart object's is `<md5>-<N>` and is not
   * the object's MD5 at all.
   */
  etag: string | null;
}

/** The label a prefix shows: its last segment, slash stripped. */
export function folderLabel(prefix: string): string {
  const trimmed = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
  const cut = trimmed.lastIndexOf("/");
  return cut === -1 ? trimmed : trimmed.slice(cut + 1);
}

/** The label an object shows: its basename. */
export function objectLabel(name: string): string {
  const cut = name.lastIndexOf("/");
  return cut === -1 ? name : name.slice(cut + 1);
}

/** The prefix one level up from `prefix`, or "" at the bucket root. */
export function parentPrefix(prefix: string): string {
  const trimmed = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
  const cut = trimmed.lastIndexOf("/");
  return cut === -1 ? "" : trimmed.slice(0, cut + 1);
}

/**
 * Folders first, then objects, each alphabetically — and it holds in EVERY sort,
 * because a folder and an object are different kinds of thing rather than two
 * values on one axis.
 *
 * The ".." row is pinned above all of it by the caller; it is a navigation
 * artefact, not an entry, and never takes part in sorting or counting.
 */
export function sortEntries(
  entries: BrowserEntry[],
  key: "name" | "bytes" | "modified",
  dir: "asc" | "desc",
): BrowserEntry[] {
  const sign = dir === "asc" ? 1 : -1;
  return [...entries].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
    if (key === "name") return sign * a.label.localeCompare(b.label);
    if (key === "bytes") return sign * ((a.bytes ?? -1) - (b.bytes ?? -1));
    const at = a.modified ? Date.parse(a.modified) : -1;
    const bt = b.modified ? Date.parse(b.modified) : -1;
    return sign * (at - bt);
  });
}

export interface UseBucketObjectsResult {
  entries: BrowserEntry[];
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  /** More pages remain behind the cursor. */
  hasMore: boolean;
  isLoadingMore: boolean;
  loadMore: () => void;
  /** Drop everything and re-read from the first page. */
  refresh: () => void;
}

export function useBucketObjects(
  bucket: string,
  prefix: string,
): UseBucketObjectsResult {
  const { projectId } = useScope();
  const queryClient = useQueryClient();

  const [pages, setPages] = useState<swift.ObjectPage[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [error, setError] = useState<unknown>(null);

  // Guards a late response from a prefix the user has already navigated away
  // from: without it, opening a folder and immediately going back can paint the
  // folder's contents into the parent.
  const requestRef = useRef(0);

  const load = useCallback(
    async (marker: string | null, append: boolean) => {
      const token = ++requestRef.current;
      if (append) setIsLoadingMore(true);
      else {
        setIsLoading(true);
        setPages([]);
      }
      setError(null);
      try {
        const page = await swift.listObjects(bucket, { prefix, marker });
        if (token !== requestRef.current) return;
        setPages((prev) => (append ? [...prev, page] : [page]));
      } catch (err) {
        if (token !== requestRef.current) return;
        setError(err);
      } finally {
        if (token === requestRef.current) {
          setIsLoading(false);
          setIsLoadingMore(false);
        }
      }
    },
    [bucket, prefix],
  );

  useEffect(() => {
    if (!projectId) return;
    void load(null, false);
  }, [load, projectId]);

  const entries = useMemo(() => {
    const rows: BrowserEntry[] = [];
    for (const page of pages) {
      for (const p of page.folders) {
        rows.push({
          id: p,
          label: folderLabel(p),
          kind: "folder",
          name: p,
          prefix: p,
          bytes: null,
          modified: null,
          contentType: null,
          etag: null,
        });
      }
      for (const o of page.objects) {
        rows.push({
          id: o.name,
          label: objectLabel(o.name),
          kind: "object",
          name: o.name,
          bytes: o.bytes,
          modified: o.last_modified ?? null,
          contentType: o.content_type ?? null,
          etag: (o.hash ?? "").replace(/^"|"$/g, "") || null,
        });
      }
    }
    return rows;
  }, [pages]);

  const nextMarker = useMemo(
    () => pages[pages.length - 1]?.nextMarker ?? null,
    [pages],
  );
  const hasMore = nextMarker != null;

  const loadMore = useCallback(() => {
    if (!nextMarker || isLoadingMore) return;
    void load(nextMarker, true);
  }, [nextMarker, isLoadingMore, load]);

  const refresh = useCallback(() => {
    // The bucket LIST caches counts and sizes that a write here has just
    // changed, so both trees are invalidated, not only this one.
    void queryClient.invalidateQueries({ queryKey: qk.buckets.all });
    void load(null, false);
  }, [load, queryClient]);

  return {
    entries,
    isLoading: isLoading && projectId != null,
    isError: error != null,
    error,
    hasMore,
    isLoadingMore,
    loadMore,
    refresh,
  };
}
