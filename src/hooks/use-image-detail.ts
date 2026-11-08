"use client";

/**
 * use-image-detail.ts — TanStack Query hook backing the Glance image detail
 * screen (`/images/[id]`).
 *
 * Transport: the image is read DIRECT from Glance via the proxy + X-Auth-Token, NOT skyline
 * (skyline-apiserver has no image read path):
 *   - glance GET /v2/images/{id}  → the whole detail view model (header,
 *     overview, tags, and the os_/hw_ custom Properties — which are top-level
 *     keys ON the image object, NOT a separate call).
 *
 * The PRIMARY read drives the page state (loading / not-found(404) / error /
 * ready). A 404 → the not-found surface; any other failure → the error surface
 * with Retry.
 *
 * Transient poll: while the image is mid-flight (queued/saving/uploading/
 * importing/pending_delete) the read refetches every ~4 s until it settles, so
 * an importing→active transition reflects live (mirrors the Images list
 * transition-poll, same IMAGE_POLL_INTERVAL_MS).
 *
 * Scoping: the query key includes the active project + region (shared `useScope`)
 * so switching project/region re-keys and re-fetches.
 *
 * NEVER fabricates: a friendly owner project NAME is not on the Glance image
 * object (only the owner project id), so it is surfaced as the id rather than an
 * invented name; the checksum prefers the multihash (os_hash_algo:os_hash_value)
 * and falls back to the legacy md5 `checksum`, else "" (rendered as MissDash).
 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";
import * as glance from "@/lib/openstack/glance";
import { useScope } from "@/hooks/use-overview";
import {
  isTransientImageStatus,
  type ImageVisibility,
} from "@/app/[type]/_components/image-config";
import { IMAGE_POLL_INTERVAL_MS } from "@/hooks/use-images";
import {
  type ImageDetailView,
  type ImageProperty,
  type PageState,
} from "@/app/[type]/[id]/_components/images-detail-view";
import { qk, STALE } from "@/lib/query-keys";


/* --------------------------------- helpers -------------------------------- */

/**
 * Base Glance schema keys — every other top-level key on the image object is a
 * user/custom property (os_distro, os_version, architecture, hw_disk_bus, …) and
 * belongs in the Properties section. Keeping this as an exclude-list (rather than
 * an os_/hw_ include-list) means non-prefixed conventional keys like
 * `architecture` are surfaced too, while structural/internal Glance keys are not.
 */
const RESERVED_IMAGE_KEYS = new Set<string>([
  "id",
  "name",
  "status",
  "visibility",
  "disk_format",
  "container_format",
  "size",
  "virtual_size",
  "min_disk",
  "min_ram",
  "owner",
  "created_at",
  "updated_at",
  "protected",
  "tags",
  "checksum",
  "os_hash_algo",
  "os_hash_value",
  "os_hidden",
  "os_glance_failed_import",
  "os_glance_importing_to_stores",
  "os_glance_import_task",
  "message",
  "image_type",
  "instance_uuid",
  "file",
  "schema",
  "self",
  "direct_url",
  "locations",
  "stores",
  "backend",
  "owner_specified.openstack.md5",
  "owner_specified.openstack.sha256",
  "owner_specified.openstack.object",
]);

/** A UUID-shaped value is technical data an operator pastes into a CLI — it
 *  earns KeyValueSection's inline copy affordance. `ubuntu` and `22.04` do
 *  not. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Project the arbitrary top-level keys of a raw Glance image onto the Properties
 * table. Only primitive (string/number/boolean) values are surfaced — Glance
 * custom properties are strings, and an object/array value would not be an
 * editable k/v anyway. Sorted by key for a stable render. Pure.
 */
export function extractImageProperties(
  raw: Record<string, unknown>,
): ImageProperty[] {
  const out: ImageProperty[] = [];
  for (const [key, value] of Object.entries(raw)) {
    if (RESERVED_IMAGE_KEYS.has(key)) continue;
    if (value == null) continue;
    const t = typeof value;
    if (t === "string" || t === "number" || t === "boolean") {
      const stringValue = String(value);
      out.push(UUID_RE.test(stringValue) ? { key, value: stringValue, copy: true } : { key, value: stringValue });
    }
  }
  out.sort((a, b) => a.key.localeCompare(b.key));
  return out;
}

/**
 * Curate a SHORT, human-facing fault sentence for the full-page error surface
 * (`faultDetail`) from a FAILED primary image read. HARD CONSTRAINT: the
 * sentence must NEVER leak the proxy/endpoint path
 * (`/api/openstack/...`), never print a raw stack trace, and never print a raw
 * HTTP status code — it is a calm, user-facing line keyed off the error KIND.
 *
 * Returns `undefined` when no useful curated detail applies, so the screen keeps
 * its existing calm fallback ("The image service is unavailable.").
 *
 * Note on which kinds can reach here: a 404 is mapped to the not-found surface
 * (never error), and a 401 signs the session out upstream — but a 401/403 is
 * still curated to a permission sentence as a belt-and-braces backstop in case
 * one ever surfaces on this path. Pure.
 */
export function curateImageFault(err: unknown): string | undefined {
  if (err instanceof ApiError) {
    // status 0 = network / unreachable (the apiFetch transport-failure code).
    if (err.status === 0) return "The image service is unavailable.";
    if (err.status === 401 || err.status === 403) {
      return "You do not have permission to view this image.";
    }
    if (err.status >= 500) {
      return "The image service returned an error while loading this image.";
    }
  }
  return undefined;
}

/**
 * Best-effort: pull the original `web-download` SOURCE URI out of an image's
 * import-task list. The image RECORD never carries this; the
 * ONLY place it lives is a per-image `api_image_import` task, and only for the
 * `web-download` method. Returns the EXACT `uri` only when a task matches
 * `type === "api_image_import"` AND `input.import_req.method.name ===
 * "web-download"` AND a non-empty `uri`; otherwise `undefined`. Never fabricates.
 * Pure.
 */
export function extractTaskSourceUrl(
  res: glance.GlanceImageTasksResponse | undefined,
): string | undefined {
  const tasks = res?.tasks;
  if (!Array.isArray(tasks)) return undefined;
  for (const task of tasks) {
    if (task?.type !== "api_image_import") continue;
    const method = task.input?.import_req?.method;
    if (method?.name !== "web-download") continue;
    const uri = method.uri;
    if (typeof uri === "string" && uri.trim()) return uri.trim();
  }
  return undefined;
}

/**
 * Build the read-only checksum string: multihash preferred, legacy md5 fallback.
 * Returns "" when neither exists — the Overview renders `<MissDash />` for it
 * (ValueCell owns the empty-value treatment, not the mapper).
 */
export function imageChecksum(img: glance.GlanceImage): string {
  if (img.os_hash_algo && img.os_hash_value) {
    return `${img.os_hash_algo}:${img.os_hash_value}`;
  }
  if (img.checksum) return img.checksum;
  return "";
}

/**
 * Map a raw Glance image onto the flat, presentation-ready `ImageDetailView`.
 * Pure.
 */
export function assembleImageView(img: glance.GlanceImage): ImageDetailView {
  const failReason =
    img.os_glance_failed_import?.trim() || img.message?.trim() || undefined;
  return {
    id: img.id,
    name: img.name?.trim() || img.id,
    status: img.status,
    visibility: img.visibility as ImageVisibility,
    diskFormat: img.disk_format || "",
    containerFormat: img.container_format || "",
    size: img.size ?? null,
    minDisk: img.min_disk ?? 0,
    minRam: img.min_ram ?? 0,
    protected: Boolean(img.protected),
    // The friendly project NAME is not on the Glance image object — only the
    // owner project id. Surface the id (never an invented name); the admin
    // overview shows both slots, so id appears in each rather than a fabrication.
    owner: { name: img.owner ?? "", id: img.owner ?? "" },
    // Raw ISO — `ValueCell type="datetime"` owns the one timestamp format and
    // the MissDash empty state.
    created: img.created_at ?? "",
    updated: img.updated_at ?? "",
    checksum: imageChecksum(img),
    tags: img.tags ?? [],
    properties: extractImageProperties(img as unknown as Record<string, unknown>),
    failReason,
  };
}

/** A neutral fallback view for the loading / error chrome (no fabricated data). */
export function emptyImageView(id: string): ImageDetailView {
  return {
    id,
    name: "",
    status: "",
    visibility: "private",
    diskFormat: "",
    containerFormat: "",
    size: null,
    minDisk: 0,
    minRam: 0,
    protected: false,
    owner: { name: "", id: "" },
    created: "",
    updated: "",
    checksum: "",
    tags: [],
    properties: [],
  };
}

/* ---------------------------------- result -------------------------------- */

export interface UseImageDetailResult {
  view: ImageDetailView | null;
  pageState: PageState;
  /** Curated, non-leaky fault sentence for the full-page error surface; only set
   *  when the PRIMARY read failed and a useful curated kind applies. */
  faultDetail?: string;
  refetch: () => void;
}

/* ---------------------------------- hook ---------------------------------- */

export function useImageDetail(id: string): UseImageDetailResult {
  const { projectId, region } = useScope();
  const enabled = projectId != null && Boolean(id);

  const query = useQuery({
    queryKey: qk.imageDetail.detail(projectId, region, id),
    enabled,
    refetchOnMount: "always",
    refetchInterval: (q) => {
      const data = q.state.data as { image?: glance.GlanceImage } | undefined;
      return data?.image && isTransientImageStatus(data.image.status)
        ? IMAGE_POLL_INTERVAL_MS
        : false;
    },
    queryFn: async (): Promise<{ notFound?: true; image?: glance.GlanceImage }> => {
      try {
        const image = await glance.getImage(id);
        return { image };
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return { notFound: true };
        throw err;
      }
    },
  });

  // Best-effort source-URI enrichment for the killed-state "Create replacement
  // image" deep-link. Fires ONE extra direct-Glance call (GET /images/{id}/tasks)
  // ONLY for a killed image — gated off for active/normal images so it never runs
  // on the happy path. It is strictly non-blocking: the queryFn swallows EVERY
  // failure (empty list / 404 / 403 / missing key / request error) and resolves
  // to no sourceUrl, so it can never delay or fail the primary read, and never
  // surfaces a toast or error. A lucky bonus, never a guarantee.
  const isKilled = query.data?.image?.status === "killed";
  const tasksQuery = useQuery({
    queryKey: qk.imageDetailTasks(projectId, region, id),
    enabled: enabled && isKilled,
    retry: false,
    staleTime: STALE.long,
    queryFn: async (): Promise<{ sourceUrl?: string }> => {
      try {
        const res = await glance.listImageTasks(id);
        return { sourceUrl: extractTaskSourceUrl(res) };
      } catch {
        // Silent fallback — never block, never surface. No sourceUrl.
        return {};
      }
    },
  });
  const sourceUrl = tasksQuery.data?.sourceUrl;

  const view = useMemo(() => {
    const image = query.data?.image;
    if (!image) return null;
    const assembled = assembleImageView(image);
    // Only attach a REAL resolved source URI — never fabricate one.
    return sourceUrl ? { ...assembled, sourceUrl } : assembled;
  }, [query.data, sourceUrl]);

  const isNotFound = query.isSuccess && query.data?.notFound === true;
  const pageState: PageState = !enabled
    ? "loading"
    : query.isLoading || query.isPending
      ? "loading"
      : isNotFound
        ? "not-found"
        : query.isError
          ? "error"
          : "ready";

  // Curated, non-leaky fault sentence — only when the PRIMARY read errored.
  const faultDetail = pageState === "error" ? curateImageFault(query.error) : undefined;

  return {
    view,
    pageState,
    faultDetail,
    refetch: () => {
      void query.refetch();
    },
  };
}
