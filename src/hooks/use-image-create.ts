"use client";

/**
 * use-image-create.ts — the Image (Glance v2) CREATE flow: the cloud's
 * enabled import-method discovery + the two-step async create handoff.
 *
 * Transport is DIRECT to Glance via the `/api/openstack/<region>/image/v2/...`
 * proxy + X-Auth-Token (skyline-apiserver has no image-write path). The screen
 * calls this hook's launcher; no raw fetch in components (CONTRIBUTING.md,
 * "API and transport").
 *
 * Two surfaces:
 *
 *  1. `useImportMethods()` — `GET /v2/info/import` → the enabled interop-import
 *     methods, mapped to the screen's `EnabledMethods` union so the source tabs
 *     gate honestly: From-URL needs `web-download`; Upload-file needs
 *     `glance-direct` (else the legacy `PUT /file` fallback). Response shape:
 *     `{ "import-methods": { value: ["glance-direct","web-download",
 *     "copy-image"] } }` → "both".
 *
 *  2. `useImageCreateLauncher()` — the detached create+import op (mirrors
 *     use-create-server's `startSingleServerCreate`). ONE tracked toast
 *     ("Importing Image {name}" → `Image “{name}” is being imported`); the
 *     create POST runs inside `run`, then `onCreated(id)` redirects to the new
 *     image's DETAIL `/images/{id}`, whose own transient poll shows
 *     importing/saving → settles active/killed — that page, not the toast, is
 *     where the import's outcome shows. The op itself ends the moment Glance
 *     takes the data. A create-record failure throws before `onCreated`, so the
 *     user stays on the form with the verbatim Glance fault on the error toast.
 *
 * The async handoff (POST record → import|stage+import|PUT file → accept)
 * survives the create page unmounting on navigation because it runs on the
 * DETACHED global operations store, not a component-bound mutation.
 */

import { useCallback } from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";

import * as glance from "@/lib/openstack/glance";
import { getQueryClient } from "@/lib/query-client";
import {
  opTitle,
  stateReportTitle,
  trackOperation,
  VERBS,
  createErrorBody,
  type TrackStore,
} from "@/lib/notifications";
import { ApiError } from "@/lib/api";
import { glanceErrorMessage } from "./use-image-actions";
import type { ImageVisibility } from "@/app/[type]/_components/image-config";
import { qk, STALE } from "@/lib/query-keys";

/* ------------------------- import-method discovery ------------------------ */

/**
 * The screen's source-gating union:
 *  - "both"          → both tabs (From URL + Upload file)
 *  - "web-download"  → From URL only (collapsed pill)
 *  - "glance-direct" → Upload file only, direct-upload (collapsed pill)
 *  - "none"          → Upload file only, legacy `PUT /file` (no import method)
 */
export type EnabledMethods = "both" | "web-download" | "glance-direct" | "none";

/**
 * Map Glance's `import-methods.value` array → the screen's `EnabledMethods`.
 * From-URL is gated on `web-download`; Upload-file on `glance-direct` (else the
 * always-present legacy `PUT /file`). Pure.
 */
export function deriveEnabledMethods(value: string[] | undefined): EnabledMethods {
  const methods = value ?? [];
  const web = methods.includes("web-download");
  const direct = methods.includes("glance-direct");
  if (web && direct) return "both";
  if (web) return "web-download";
  if (direct) return "glance-direct";
  return "none";
}

export interface UseImportMethodsResult {
  enabledMethods: EnabledMethods;
  isLoading: boolean;
  isError: boolean;
}

/**
 * Read the cloud's enabled import methods (`GET /v2/info/import`).
 *
 * While the read is in flight OR if it fails, the form falls back to "both"
 * (optimistic — fully usable): this gating read is a hint,
 * not a primary data surface with its own error state, and any genuinely
 * unavailable method surfaces a VERBATIM Glance fault on submit rather than a
 * fabricated client-side block. Config is effectively static, so it is cached.
 */
export function useImportMethods(): UseImportMethodsResult {
  const query = useQuery({
    queryKey: qk.imageImportMethods,
    queryFn: () => glance.getImportInfo(),
    staleTime: STALE.long,
    refetchOnWindowFocus: false,
    retry: 1,
  });
  const enabledMethods = query.data
    ? deriveEnabledMethods(query.data["import-methods"]?.value)
    : "both";
  return { enabledMethods, isLoading: query.isLoading, isError: query.isError };
}

/* -------------------------------- payload --------------------------------- */

/** The resolved source/data step the screen hands to the launcher. */
export type ImageCreateSource =
  | { kind: "web-download"; uri: string }
  | { kind: "glance-direct"; file: File }
  | { kind: "legacy-file"; file: File };

/** The full create payload the ImagesCreateClient assembles on submit. */
export interface ImageCreatePayload {
  name: string;
  diskFormat: string;
  containerFormat: string;
  visibility: ImageVisibility;
  /** GB; omitted when blank. */
  minDisk?: number;
  /** MB; omitted when blank. */
  minRam?: number;
  protectedFlag: boolean;
  tags: string[];
  osDistro?: string;
  osVersion?: string;
  /** Free-form os_/hw_ custom properties from the Advanced k/v editor. */
  props: Array<[string, string]>;
  source: ImageCreateSource;
}

/**
 * Build the FLAT `POST /v2/images` body. disk_format/container_format are set
 * ONLY here (immutable post-data). os_distro/os_version and the custom k/v rows
 * become top-level members (empty keys/values dropped). Pure.
 */
export function buildCreateImageBody(payload: ImageCreatePayload): glance.CreateImageBody {
  const body: glance.CreateImageBody = {
    name: payload.name.trim(),
    disk_format: payload.diskFormat,
    container_format: payload.containerFormat,
    visibility: payload.visibility,
    protected: payload.protectedFlag,
  };
  if (payload.minDisk != null && !Number.isNaN(payload.minDisk)) {
    body.min_disk = payload.minDisk;
  }
  if (payload.minRam != null && !Number.isNaN(payload.minRam)) {
    body.min_ram = payload.minRam;
  }
  if (payload.tags.length) body.tags = payload.tags;
  if (payload.osDistro?.trim()) body.os_distro = payload.osDistro.trim();
  if (payload.osVersion?.trim()) body.os_version = payload.osVersion.trim();
  for (const [k, v] of payload.props) {
    const key = k.trim();
    if (key && key in body) continue; // never clobber a reserved field
    if (key) body[key] = v;
  }
  return body;
}

/* --------------------------------- errors --------------------------------- */

/**
 * Create/import error copy. Surfaces the backend error via `glanceErrorMessage`,
 * and — when a FILE UPLOAD (stage / legacy PUT) hits a server-side or transport
 * error (HTTP 5xx or a dropped connection) — appends an honest hint, since the
 * common cause is the image service's upload size/time limit being exceeded. The
 * hint is NOT added for a From-URL (web-download) import, where the bytes never
 * stream from the browser. Pure.
 */
export function imageCreateErrorMessage(err: unknown, source: ImageCreateSource): string {
  const base = glanceErrorMessage(err);
  const isUpload = source.kind === "glance-direct" || source.kind === "legacy-file";
  const status = err instanceof ApiError ? err.status : -1;
  const serverSide = status === 0 || status >= 500;
  if (isUpload && serverSide) {
    return `${base} A large upload can fail if it exceeds the image service’s upload size or time limit.`;
  }
  return base;
}

/**
 * The create-ERROR toast BODY: calm first-person-plural framing wrapping the
 * VERBATIM backend fault — `We couldn't create the image. {fault}`
 * (docs/UI-CONVENTIONS.md, "Voice"). Mirrors `createNetworkErrorBody`. Pure.
 */
export function imageCreateErrorBody(err: unknown, source: ImageCreateSource): string {
  return createErrorBody("images", imageCreateErrorMessage(err, source));
}

/* ------------------------------ detached run ------------------------------ */

/**
 * Image import can run long (a multi-GB cloud image fetched server-side, or a
 * slow staged upload). 30-min cap on the post-trigger `saving→active` poll; the
 * upload PUT itself lives in `run` (untimed — it streams whole).
 */

/** Trigger the data step for the resolved source. The long PUT streams here. */
async function triggerSource(id: string, source: ImageCreateSource): Promise<void> {
  switch (source.kind) {
    case "web-download":
      await glance.importImage(id, { name: "web-download", uri: source.uri });
      return;
    case "glance-direct":
      await glance.stageImageFile(id, source.file);
      await glance.importImage(id, { name: "glance-direct" });
      return;
    case "legacy-file":
      await glance.uploadImageFile(id, source.file);
      return;
  }
}

/**
 * Start the detached create+import op. `run` POSTs the record, calls
 * `onCreated(id)` (the redirect to detail), then triggers the import/upload;
 * `poll` settles the image to `active` (or rejects on `killed`/`deleted`).
 * Pure of React — safe to call right before navigating away. The store is
 * injectable for unit tests.
 */
export function startImageCreate(
  payload: ImageCreatePayload,
  hooks: { onCreated: (id: string) => void; onOpen: (id: string) => void },
  store?: TrackStore,
): void {
  const name = payload.name.trim();
  trackOperation<string>(
    {
      title: opTitle("pending", { verb: VERBS.import, type: "images", name }),
      description: "Importing in the background — it settles to Active when done.",
      resource: { type: "image", name },
      run: async () => {
        const img = await glance.createImage(buildCreateImageBody(payload));
        // Record exists (queued) → redirect to its detail page, whose transient
        // poll shows importing/saving → settles. Then kick off the data step.
        hooks.onCreated(img.id);
        await triggerSource(img.id, payload.source);
        return img.id;
      },
      // Glance takes the image data and imports it in the background; the record
      // sits in queued/saving/importing meanwhile. Acceptance is the terminal
      // outcome, and the image's own detail/list status carries the import.
      terminal: "accepted",
      successTitle: stateReportTitle(VERBS.import, { type: "images", name }),
      // Every create-success toast carries a deep-link action to the new resource
      // (docs/UI-CONVENTIONS.md, "Notifications"). `T` is the image id.
      successAction: (id) => ({ label: "Open image", onClick: () => hooks.onOpen(id) }),
      errorTitle: opTitle("error", { verb: VERBS.import, type: "images", name }),
      // Calm first-person-plural framing wrapping the verbatim backend fault:
      // "We couldn't create the image. {fault}" — with
      // Glance's fault when it carries one, a curated status line for opaque 5xx,
      // plus an upload size/timeout hint.
      errorMessage: (err) => imageCreateErrorBody(err, payload.source),
      // The toaster appends its own muted "(HTTP N)" from the parsed fault code
      // (operation-toaster.tsx). Every create hook drops it, so a Glance 400 does
      // not read "…rejected the request (HTTP 400). (HTTP 400)". The status
      // appears at most once, inside whatever the service itself said.
      dropCodeOnOverride: true,
      onSuccess: () => {
        const qc = getQueryClient();
        void qc.invalidateQueries({ queryKey: qk.images.lists });
        void qc.invalidateQueries({ queryKey: qk.imageDetail.all });
      },
    },
    store,
  ).result.catch(() => {
    /* surfaced on the error toast; a create-record failure keeps the form */
  });
}

/* --------------------------------- hook ----------------------------------- */

/**
 * The Create-Image launcher the form uses. Returns `launch(payload)` that fires
 * the detached create+import op; the op redirects to the new image's DETAIL the
 * moment the record exists (via `onCreated`).
 */
export function useImageCreateLauncher(): (payload: ImageCreatePayload) => void {
  const router = useRouter();
  return useCallback(
    (payload: ImageCreatePayload) => {
      startImageCreate(payload, {
        onCreated: (id) => router.push(`/images/${id}`),
        onOpen: (id) => router.push(`/images/${id}`),
      });
    },
    [router],
  );
}
