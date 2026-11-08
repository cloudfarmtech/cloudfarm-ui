"use client";

/**
 * use-image-actions.ts — the mutation runners behind the Images list
 * (`/images`): protect/unprotect, deactivate/reactivate (admin), and delete
 * (single + bulk). No raw fetch in components (CONTRIBUTING.md, "API and
 * transport"); every write flows through this hook to Glance via the proxy +
 * X-Auth-Token.
 *
 * Transport: DIRECT to Glance (skyline-apiserver has no image write path):
 *   - protect/unprotect   → PATCH  /v2/images/{id}
 *       Content-Type: application/openstack-images-v2.1-json-patch
 *       body: [{ "op": "replace", "path": "/protected", "value": true|false }]
 *   - deactivate          → POST   /v2/images/{id}/actions/deactivate  (admin)
 *   - reactivate          → POST   /v2/images/{id}/actions/reactivate  (admin)
 *   - delete              → DELETE /v2/images/{id}  (fan-out for bulk)
 *
 * Delete is BLOCKED while `protected=true` — the list's dialog runs the
 * unprotect-first pre-flight, and only the deletable (unprotected, non-transient)
 * targets reach `runDelete`. Glance stays the final authority: a 403 (protected)
 * or 409 (in use) that slips through is surfaced VERBATIM on the per-target
 * result — never fabricated.
 *
 * Every write is wrapped in the global tracked-toast lifecycle and invalidates the
 * `["images","list"]` query tree on success so the rows refresh.
 */

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";
import * as glance from "@/lib/openstack/glance";
import { parseOpenStackError } from "@/lib/openstack/errors";
import { trackOperation, trackBulkOperation, opTitle, bulkTitle, VERBS } from "@/lib/notifications";
import type { ImageRow } from "@/app/[type]/_components/image-config";
import { qk } from "@/lib/query-keys";
import { runPool } from "@/lib/run-pool";

/* ------------------------------- error parsing ---------------------------- */

/**
 * A human, leak-free fallback per HTTP status, used ONLY when the response
 * carried no body at all — a dead connection, or a service that answered with
 * nothing. It is not a rewrite of anything: there is no fault to pass through in
 * that case. No endpoint paths or wire jargon — just the service + status. Pure.
 *
 * Glance's own words win in every case where it said anything at all: an emoji in
 * the name, `min_disk = -1` and `min_disk = 1.5` all come back as a Glance 400
 * naming the exact field (in a non-JSON body), and that text is what the user
 * sees rather than a generic "rejected the request" line.
 */
export function glanceStatusFallback(status: number): string {
  switch (status) {
    case 0:
      return "We couldn’t reach the image service — check your connection and try again.";
    case 400:
      return "The image service rejected the request (HTTP 400).";
    case 401:
      return "Your session has expired — sign in again.";
    case 403:
      return "You don’t have permission to perform this action.";
    case 404:
      return "The image was not found.";
    case 409:
      return "The image is in a conflicting state for this action.";
    case 413:
      return "The image is too large for the image service to accept (HTTP 413).";
    case 500:
      return "The image service encountered an internal error (HTTP 500).";
    case 502:
    case 503:
    case 504:
      return `The image service is unavailable or timed out (HTTP ${status}).`;
    default:
      return `The image service returned an error (HTTP ${status}).`;
  }
}

/**
 * The VERBATIM backend message from a thrown `ApiError`, or `null` when the
 * response carried no body to quote.
 *
 * This delegates to `parseOpenStackError` — THE canonical body parser — rather
 * than keeping a second, weaker one here. That matters because Glance answers a
 * rejected write with a webob HTML error page, not JSON: the explanation the
 * user needs ("Invalid input for field/attribute min_disk…") sits inside the
 * markup. The canonical parser handles the Glance case explicitly (tag-stripped,
 * `<head>`/`<title>` dropped, capped) — see `src/lib/openstack/errors.ts`.
 *
 * `code` is the gate for "the service actually said something": every
 * body-derived branch of the parser sets it, and the no-body paths (which fall
 * back to `ApiError.message`, i.e. our own generic "Request failed (400).")
 * never do. So a bodyless failure returns `null` here and the caller picks a
 * curated status line, while anything the service wrote is passed through — even
 * when it is generic or useless (there is no fault-rewriting layer). Pure.
 */
export function imageBackendMessage(err: ApiError): string | null {
  const flat = flatJsonMessage(err.body);
  if (flat) return flat;
  const fault = parseOpenStackError(err);
  return fault.code !== undefined ? fault.message : null;
}

/**
 * Glance's own JSON envelope is FLAT — `{"message": "Image is protected."}` with
 * nothing nested — and it is the one shape `parseOpenStackError` does not read:
 * its nested-key loop needs `{ <FaultClass>: { message } }`, so a top-level
 * string `message` falls through to the give-up branch. Kept here rather than
 * added to the canonical parser, where a bare top-level `message` is ambiguous
 * across services. Non-blank only; anything else defers to the parser above.
 */
function flatJsonMessage(body: string | undefined): string | null {
  const raw = body?.trim();
  if (!raw || !raw.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(raw) as { message?: unknown };
    const msg = typeof parsed.message === "string" ? parsed.message.trim() : "";
    return msg || null;
  } catch {
    return null;
  }
}

/**
 * Turn a thrown error into user-readable backend-error output: the VERBATIM
 * backend message whenever the response carried one, and a curated, leak-free
 * status line only when it carried nothing. Never our own generic
 * "Request failed (N)". Pure.
 *
 * The service's words are kept even when they are unhelpful — a bare
 * "Internal Server Error" from a 5xx reaches the user as written. Rewriting a
 * fault is not done: the fault the service gave is the fault the user sees.
 */
export function glanceErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    return imageBackendMessage(err) ?? glanceStatusFallback(err.status);
  }
  return err instanceof Error ? err.message : String(err);
}

/**
 * Map a thrown Glance error onto a TERSE per-target delete `failed — …` detail
 * for the bulk-result panel. Uses the verbatim backend reason when present, else
 * a short default ("protected" / "in use") or the bare status — kept compact for
 * a per-row list (distinct from the full-sentence `glanceErrorMessage`). Pure.
 *
 * Deliberately reads ONLY Glance's structured message, not the tag-stripped text
 * of an HTML error page: a row here gets one short clause, and a stripped webob
 * page ("400 Bad Request Invalid input for field/attribute…") is a sentence, not
 * a clause. The full page text still reaches the user through
 * `glanceErrorMessage` on the toast.
 */
export function imageFailedDetail(err: unknown): string {
  if (err instanceof ApiError) {
    const backend = flatJsonMessage(err.body);
    if (err.status === 403) return `failed — ${backend ?? "protected"}`;
    if (err.status === 409) return `failed — ${backend ?? "in use"}`;
    return `failed — ${err.status}${backend ? " " + backend : ""}`;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return `failed — ${msg || "request failed"}`;
}

/* --------------------------------- fan-out -------------------------------- */

/** Per-image delete outcome (partial success is first-class). */
export interface ImageDeleteResult {
  id: string;
  name: string;
  outcome: "done" | "failed";
  detail: string;
}

async function deleteOne(r: ImageRow): Promise<ImageDeleteResult> {
  try {
    await glance.deleteImage(r.id);
    return { id: r.id, name: r.name, outcome: "done", detail: "delete requested (204)" };
  } catch (err) {
    return { id: r.id, name: r.name, outcome: "failed", detail: imageFailedDetail(err) };
  }
}

async function fanOutDelete(targets: ImageRow[]): Promise<ImageDeleteResult[]> {
  return runPool(targets, deleteOne);
}

/* ---------------------------------- hook ---------------------------------- */

export interface UseImageActionsResult {
  /** Protect/unprotect one image (json-patch /protected). Tracked toast; throws on failure. */
  protect: (r: ImageRow, next: boolean) => Promise<void>;
  /** Deactivate/reactivate one image (admin POST /actions/*). Tracked toast; throws on failure. */
  deactivate: (r: ImageRow, deactivate: boolean) => Promise<void>;
  /** Delete one or many images — fan-out DELETE with partial success, one tracked
   *  toast, invalidates the list on any success. Resolves with per-target results. */
  runDelete: (targets: ImageRow[]) => Promise<ImageDeleteResult[]>;
}

export function useImageActions(): UseImageActionsResult {
  const queryClient = useQueryClient();

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: qk.images.lists });
  }, [queryClient]);

  const protect = useCallback(
    async (r: ImageRow, next: boolean): Promise<void> => {
      const verb = next ? VERBS.protect : VERBS.unprotect;
      const { result } = trackOperation({
        title: opTitle("pending", { verb, type: "images", name: r.name }),
        resource: { type: "image" },
        run: () => glance.setImageProtected(r.id, next),
        successTitle: opTitle("success", { verb, type: "images", name: r.name }),
        errorTitle: opTitle("error", { verb, type: "images", name: r.name }),
        errorMessage: (err) => glanceErrorMessage(err),
        // glanceErrorMessage's bodyless fallback already embeds "(HTTP N)" —
        // without this the toaster would double the suffix.
        dropCodeOnOverride: true,
        onSuccess: invalidate,
      });
      await result;
    },
    [invalidate],
  );

  const deactivate = useCallback(
    async (r: ImageRow, deactivateAction: boolean): Promise<void> => {
      const verb = deactivateAction ? VERBS.deactivate : VERBS.reactivate;
      const { result } = trackOperation({
        title: opTitle("pending", { verb, type: "images", name: r.name }),
        resource: { type: "image" },
        run: () => (deactivateAction ? glance.deactivateImage(r.id) : glance.reactivateImage(r.id)),
        successTitle: opTitle("success", { verb, type: "images", name: r.name }),
        errorTitle: opTitle("error", { verb, type: "images", name: r.name }),
        errorMessage: (err) => glanceErrorMessage(err),
        // Same rationale as protect/unprotect above.
        dropCodeOnOverride: true,
        onSuccess: invalidate,
      });
      await result;
    },
    [invalidate],
  );

  const runDelete = useCallback(
    async (targets: ImageRow[]): Promise<ImageDeleteResult[]> => {
      if (targets.length === 0) return [];

      const single = targets.length === 1 ? targets[0] : null;

      return await trackBulkOperation<ImageDeleteResult[]>({
        title: single
          ? opTitle("pending", { verb: VERBS.delete, type: "images", name: single.name })
          : bulkTitle("pending", { verb: VERBS.delete, count: targets.length, type: "images" }),
        resource: { type: "image" },
        run: () => fanOutDelete(targets),
        afterRun: (results) => {
          if (results.some((r) => r.outcome === "done")) invalidate();
        },
        resolve: (results) => {
          const nDone = results.filter((r) => r.outcome === "done").length;
          const nFail = results.length - nDone;

          if (single) {
            const it = results[0];
            if (it.outcome === "done") {
              return {
                status: "success",
                title: opTitle("success", { verb: VERBS.delete, type: "images", name: single.name }),
              };
            }
            return {
              status: "error",
              message: it.detail,
              title: opTitle("error", { verb: VERBS.delete, type: "images", name: single.name }),
            };
          }
          if (nFail === 0) {
            return {
              status: "success",
              title: bulkTitle("success", { verb: VERBS.delete, count: targets.length, type: "images" }),
            };
          }
          if (nDone === 0) {
            return {
              status: "error",
              message: "None of the selected images could be deleted.",
              title: bulkTitle("error", { verb: VERBS.delete, count: targets.length, type: "images" }),
            };
          }
          // PARTIAL — some deleted, some rejected (403 protected / 409 in use).
          // A partial is a SUCCESS toast carrying the true "X of N" count.
          return {
            status: "success",
            title: bulkTitle("success", {
              verb: VERBS.delete,
              count: targets.length,
              type: "images",
              succeeded: nDone,
            }),
            description: `${nFail} failed — some images could not be deleted. Check the list.`,
          };
        },
      });
    },
    [invalidate],
  );

  return { protect, deactivate, runDelete };
}
