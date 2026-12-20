/**
 * buckets-detail-view.ts — the object browser's pure view logic.
 *
 * Everything here is a function of `(bucket, prefix, entries, sort)` with no
 * React and no transport, because each of these rules is one the screen gets
 * silently wrong rather than loudly wrong:
 *
 *  - the folder trail must never repeat the bucket name (the h1 already is it);
 *  - the `..` row must be absent at the root and hidden during a find, must
 *    never be counted, and must never be selectable;
 *  - the footer must confess when the order it shows is not the order the
 *    server would continue in.
 */

import { sortEntries, type BrowserEntry } from "@/hooks/use-bucket-objects";

/**
 * The table row key for a browser entry.
 *
 * NAMESPACED BY KIND, and that is load-bearing rather than tidy. The listing hook keys an object by
 * its full name and a folder by its prefix, and Swift allows a file and a folder to share a name —
 * `report` the object beside `report/` the prefix. Worse, `..` is a legal object name, so a
 * bare-name key would let a bulk delete aimed at the navigation row address a real object instead.
 * One character of namespace makes all three cases distinct.
 */
export function rowKey(entry: BrowserEntry): string {
  if (entry.kind === "up") return UP_ROW_KEY;
  return `${entry.kind === "folder" ? "d" : "o"}:${entry.id}`;
}

/** The `..` row's key. Not `d:`/`o:`, so it is in neither namespace. */
export const UP_ROW_KEY = "up:";

/** One crumb of the folder trail. */
export interface TrailCrumb {
  label: string;
  /** The prefix this crumb navigates to. `""` is the bucket root. */
  prefix: string;
}

/**
 * The folder trail under the h1.
 *
 * The bucket name is NOT in it — it is always the h1, and repeating it in the
 * trail would name the same place twice. The root crumb is `/`, which is what
 * links back to the bucket root; the last crumb is the current folder and
 * renders un-linked.
 *
 * Returns `[]` at the bucket root, where the trail is absent rather than a
 * lone `/`.
 */
export function folderTrail(prefix: string): TrailCrumb[] {
  if (!prefix) return [];
  const segments = prefix.replace(/\/+$/, "").split("/").filter(Boolean);
  if (segments.length === 0) return [];
  const crumbs: TrailCrumb[] = [{ label: "/", prefix: "" }];
  segments.forEach((segment, i) => {
    crumbs.push({ label: segment, prefix: `${segments.slice(0, i + 1).join("/")}/` });
  });
  return crumbs;
}

/**
 * The `..` navigation row, or null where it does not belong.
 *
 * Absent at the bucket root (there is nowhere up to go) and while a find is
 * active — a find is searching, not navigating, and a row that leaves the
 * result set has no business inside it.
 */
export function upRow(prefix: string, find: string): BrowserEntry | null {
  if (!prefix || find.trim()) return null;
  const trimmed = prefix.replace(/\/+$/, "");
  const cut = trimmed.lastIndexOf("/");
  const parent = cut === -1 ? "" : trimmed.slice(0, cut + 1);
  return {
    id: UP_ROW_KEY,
    label: "..",
    kind: "up",
    name: parent,
    prefix: parent,
    bytes: null,
    modified: null,
    contentType: null,
    etag: null,
  };
}

/**
 * A prefix find, applied client-side.
 *
 * `prefix` is the API's own parameter and it means STARTS WITH, not contains —
 * filtering by anything looser here would promise the user a search the server
 * cannot continue on the next page.
 */
export function applyFind(entries: BrowserEntry[], find: string): BrowserEntry[] {
  const needle = find.trim().toLowerCase();
  if (!needle) return entries;
  return entries.filter((e) => e.label.toLowerCase().startsWith(needle));
}

export type SortKey = "name" | "bytes" | "modified";
export interface BrowserSort {
  key: SortKey;
  dir: "asc" | "desc";
}

/**
 * The rows the table renders: found, sorted (folders always first), with the
 * `..` row pinned above the lot.
 *
 * The pin is applied AFTER sorting on purpose. `..` is a navigation artefact,
 * not an entry — it holds no name to order by, no size and no timestamp, so
 * letting it into the comparator would place it somewhere different in every
 * sort.
 */
export function browserRows(
  entries: BrowserEntry[],
  prefix: string,
  find: string,
  sort: BrowserSort,
): BrowserEntry[] {
  const sorted = sortEntries(applyFind(entries, find), sort.key, sort.dir);
  const up = upRow(prefix, find);
  return up ? [up, ...sorted] : sorted;
}

/** Real entries loaded — the `..` row is never one of them. */
export function loadedCount(entries: BrowserEntry[], find: string): number {
  return applyFind(entries, find).length;
}

/**
 * The footer's left-hand line.
 *
 * The second clause is the honesty the cursor demands: sorting is client-side
 * over the LOADED set, so whenever the shown order departs from the server's
 * name order AND more pages remain, what the user is looking at is a sorted
 * window, not a sorted folder. Saying so is cheaper than a wrong assumption
 * about where "the biggest file" is.
 */
export function footerSummary(count: number, hasMore: boolean, sort: BrowserSort): string {
  const entries = `${count} ${count === 1 ? "entry" : "entries"} loaded`;
  const serverOrder = sort.key === "name" && sort.dir === "asc";
  return hasMore && !serverOrder ? `${entries} · sorted within the loaded entries` : entries;
}

/**
 * The whole-bucket meta line, shown ONLY at the bucket root.
 *
 * The caller decides where: this returns the sentence, and returns `null` when
 * there is no fact to state. The count header is per BUCKET, never per folder,
 * so inside a prefix the caller does not ask for it at all — stating a bucket's
 * total under a folder's name would read as the folder's.
 *
 * `created` is the already-formatted creation time, appended as "Created …" and left out
 * when unknown. It is a bucket fact like the counters, so it is shown at the root only.
 *
 * `null` counters mean UNKNOWN, not zero. RGW fills them only when it has
 * computed stats, so a bucket holding many backups can legitimately report
 * nothing — and "0 objects" on that bucket invites a delete.
 */
export function bucketMetaLine(
  objectCount: number | null,
  bytes: number | null,
  formatCount: (v: number) => string,
  formatSize: (v: number) => string,
  created: string | null = null,
): string | null {
  const parts: string[] = [];
  if (objectCount != null) {
    parts.push(`${formatCount(objectCount)} ${objectCount === 1 ? "object" : "objects"}`);
  }
  if (bytes != null) parts.push(`${formatSize(bytes)} in this bucket`);
  if (created) parts.push(`Created ${created}`);
  return parts.length > 0 ? parts.join(" · ") : null;
}
