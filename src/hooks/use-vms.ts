"use client";

/**
 * use-vms.ts — TanStack Query hook backing the Virtual Machines list screen
 * (`/servers`). All server state flows through TanStack Query; components never
 * call `fetch` directly (CONTRIBUTING.md, "API and transport").
 *
 * Backend: skyline-apiserver `GET /extension/servers` (read-only). The route is
 * documented in `skyline_apiserver/api/v1/extension.py` and returns
 * `schemas.ServersResponse` → `{ servers: ServersResponseBase[] }`. Field
 * mapping lives in `skyline_apiserver/api/wrapper/skyline.py` (`Server`).
 *
 * Each server carries a human-readable `image_name` and a TOP-LEVEL `flavor`
 * STRING already resolved to the flavor's `original_name`;
 * `flavor_info.original_name` carries the same value as a fallback.
 *
 * Skyline's `/extension/*` routes are READ-ONLY GETs (no lifecycle
 * action endpoint). Lifecycle WRITES therefore do NOT go through skyline — they
 * go DIRECT to Nova via the OpenStack proxy (`src/lib/openstack/nova.ts`), the
 * same path the instance-detail page uses. This list query owns only the read +
 * auto-refresh; the bulk/row action fan-out lives in `use-bulk-server-actions.ts`
 * and invalidates this query's key on completion so rows reconcile.
 *
 * Scoping: the query key includes the active project + region from the session
 * snapshot (shared `useScope`), so switching project/region re-keys and
 * re-fetches under the new scope.
 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { apiFetch } from "@/lib/api";
import { useScope } from "@/hooks/use-overview";
import { qk } from "@/lib/query-keys";
import { resolveRefetchInterval as sharedResolveRefetchInterval } from "@/lib/transition-refetch";
import {
  type VmRow,
  vmsConfig,
} from "@/app/[type]/_components/resource-config";
import { statusBucket } from "@/app/[type]/_components/server-status";

/* ----------------------------- response shapes ---------------------------- */

/** Resolved flavor object (deprecated mirror of `flavor` string). */
interface FlavorInfo {
  original_name?: string | null;
}

/**
 * The subset of `ServersResponseBase` the list columns consume. `origin_data`
 * (the full Nova server dict) is intentionally omitted here — the list needs
 * only these projected fields. Detail screens can read the richer shape.
 *
 * Field sources (skyline_apiserver/api/wrapper/skyline.py):
 *   image_name      — resolved by the extension handler via Glance batch call
 *   fixed_addresses — filtered from Nova `addresses` by type="fixed"
 *   floating_addresses — filtered from Nova `addresses` by type="floating"
 *   locked, task_state, created — read from the deprecated top-level promoted
 *     fields (still present on the wire; schema marks them deprecated but they
 *     are sourced from origin_data internally and are reliable for reads)
 */
export interface SkylineServerListItem {
  id: string;
  name?: string | null;
  status?: string | null;
  image?: string | null;            // image UUID
  image_name?: string | null;       // resolved name, e.g. "Ubuntu 24.04 LTS"
  image_os_distro?: string | null;  // e.g. "ubuntu"
  flavor?: string | null;           // resolved original_name string
  flavor_info?: FlavorInfo | null;
  fixed_addresses?: string[] | null;
  floating_addresses?: string[] | null;
  locked?: boolean | null;
  task_state?: string | null;       // OS-EXT-STS:task_state (deprecated top-level)
  created_at?: string | null;       // origin_data.created (deprecated top-level)
  /**
   * The full Nova server dict skyline passes through. The availability zone is
   * NOT promoted to a top-level field — it lives here as
   * origin_data["OS-EXT-AZ:availability_zone"] (the detail page reads origin_data
   * the same way). Kept loosely typed: the list reads
   * only the AZ key, key_name, and `tags` from it.
   *
   * `tags` (Nova top-level `tags: string[]`, microversion >= 2.26) surfaces
   * here, NOT as a promoted skyline field. skyline returns the full Nova dict via
   * `OSServer(server).to_dict()` and `OSServer._attrs` includes "tags"
   * (upstream: skyline_apiserver/api/wrapper/openstack.py); the extension list
   * runs at NOVA_API_VERSION = "2.79" (upstream: skyline_apiserver/types/constants.py)
   * which is >= 2.26, so Nova emits `tags` on every server in the list (possibly
   * `[]`). The skyline `Server` wrapper / ServersResponseBase schema do NOT
   * promote it to a top-level field, so origin_data.tags is the single honest
   * source for the tag count (upstream source; not observed).
   */
  origin_data?: ({ tags?: string[] | null } & Record<string, unknown>) | null;
}

export interface ServersListResponse {
  servers: SkylineServerListItem[];
}

/* ------------------------------ list page cap ----------------------------- */

// v1 has no pager in the template — load a single generous page and let the
// toolbar search/filter operate client-side over it.
const LIST_LIMIT = 100;

// Auto-refresh cadence while any row is transitioning (see refetchInterval).
export const POLL_INTERVAL_MS = 5_000;

/* --------------------------- auto-refresh composition --------------------- */

/**
 * True iff at least one loaded server is mid-operation: a non-empty Nova
 * `task_state` (skyline sends "" — never null — for idle, so test for NON-empty,
 * not `!= null`) OR a status in the `transitioning` bucket (BUILD/RESIZE/…).
 * Extracted from the `refetchInterval` closure so the transition-poll trigger is
 * unit-testable.
 */
export function anyServerTransitioning(
  servers: SkylineServerListItem[] | undefined,
): boolean {
  return (
    !!servers &&
    servers.length > 0 &&
    servers.some((s) => {
      const task = typeof s.task_state === "string" ? s.task_state.trim() : "";
      return task !== "" || statusBucket(s.status) === "transitioning";
    })
  );
}

/**
 * Compose the query's `refetchInterval` from two independent mechanisms:
 *   1. transition-poll (always-on SAFETY NET): while anything is transitioning,
 *      poll every 5 s — this WINS regardless of the Auto setting (it is always
 *      ≤ the 10/30/60 s choices), so "Off" never disables it.
 *   2. fixed Auto interval (user opt-in): otherwise use `autoRefreshMs`
 *      (10000/30000/60000), or `false` (no fixed refetch) when Off.
 * Pure function of (anyTransitioning, autoRefreshMs).
 */
export function resolveRefetchInterval(
  anyTransitioning: boolean,
  autoRefreshMs: number | null,
): number | false {
  // Servers' 5 s cadence, bound into the shared composer every list uses
  // (`src/lib/transition-refetch.ts`). Kept as a named export so this hook and
  // its unit test keep their servers-specific 2-arg signature.
  return sharedResolveRefetchInterval(
    anyTransitioning,
    POLL_INTERVAL_MS,
    autoRefreshMs,
  );
}

/* -------------------------------- mapping --------------------------------- */

const DASH = "—";

/**
 * Project a skyline server onto the table's `VmRow` view model.
 *
 * - image_name: resolved Glance name; null for volume-backed / deleted images
 * - flavor:     flavor string (original_name) from top-level or flavor_info
 * - status:     raw Nova status → display bucket; raw kept in rawStatus
 * - taskState:  OS-EXT-STS:task_state; non-null when Nova is mid-operation
 * - fixedIps / floatingIps: from the skyline-enriched address lists
 * - locked:     boolean; lock icon shown in Name cell when true
 * - createdAt:  origin_data.created ISO string
 *
 * Note: `region` is NOT a per-row field in the skyline response (the endpoint
 * is region-scoped), so VmRow has none.
 */
export function toVmRow(s: SkylineServerListItem): VmRow {
  // AZ lives in the pass-through Nova dict, not a promoted top-level field.
  const azRaw = s.origin_data?.["OS-EXT-AZ:availability_zone"];
  const az = typeof azRaw === "string" && azRaw.trim() ? azRaw : null;
  // Key pair name (optional Key pair column) lives in the pass-through Nova dict
  // as `key_name`: skyline emits it via OSServer._attrs → origin_data["key_name"];
  // it is null for instances created without a key pair. The top-level `created_at`
  // (mapped server-side from Nova `created`) is likewise present and is what
  // `createdAt` consumes below.
  const keyRaw = s.origin_data?.["key_name"];
  const keypair = typeof keyRaw === "string" && keyRaw.trim() ? keyRaw : null;
  // Existing Nova tags drive the Add-tag dialog's single-target overCap
  // pre-flight (vm-actions `evaluateTagCap`) and the live bulk at-limit
  // pre-check. Source: origin_data.tags (see SkylineServerListItem note above).
  // Coerce DEFENSIVELY and HONESTLY: accept only a real string[] (filtering out
  // any non-string element); when the key is absent / not an array leave it
  // `undefined` ("tag count unknown" → pre-flight stays dormant, Nova's per-tag
  // PUT 4xx remains the authority). NEVER fabricate an empty list for a row whose
  // tags Nova did not report — `undefined` and `[]` mean different things to the
  // cap logic ("unknown" vs "genuinely 0 tags").
  const tagsRaw = s.origin_data?.tags;
  const tags = Array.isArray(tagsRaw)
    ? tagsRaw.filter((t): t is string => typeof t === "string")
    : undefined;
  // Owning-project id — Nova's plain top-level `tenant_id` field, read the
  // same untyped-pass-through way as az/key_name/tags above. Per
  // `skyline_apiserver/schemas/extension.py` (`ServersResponseBase.project_id`
  // doc-comment: "please use origin_data[tenant_id]") and `OSServer._attrs` in
  // `skyline_apiserver/api/wrapper/openstack.py`, which lists plain
  // `"tenant_id"` separately from the `OS-EXT-SRV-ATTR:*` keys. Nova's
  // `OS-EXT-SRV-ATTR` extension covers host/hostname/instance_name/
  // reservation_id/launch_index/kernel_id/ramdisk_id/root_device_name/
  // user_data only — never tenant_id — and IS admin-only, whereas plain
  // `tenant_id` is a standard Nova response field visible to any token that
  // can view the server, including its own non-admin owner. Absent/
  // non-string stays undefined; resourceEditGate never false-locks on an
  // unresolved owner (fail-open).
  const ownerRaw = s.origin_data?.["tenant_id"];
  const ownerProjectId =
    typeof ownerRaw === "string" && ownerRaw.trim() ? ownerRaw : undefined;
  return {
    id: s.id,
    name: s.name?.trim() || s.id,
    image_name: s.image_name ?? null,
    // The image UUID, for the Image column's link to `/images/{id}`. Typed
    // `string | null` on the wire; coerced defensively so a non-string never
    // becomes an href. Absent on a volume-backed server — Nova records no image
    // ref for one — and the column then keeps its plain "Boot volume" text.
    image_id: typeof s.image === "string" && s.image.trim() ? s.image : null,
    az,
    flavor: s.flavor ?? s.flavor_info?.original_name ?? DASH,
    status: statusBucket(s.status),
    rawStatus: s.status ?? undefined,
    // skyline sends "" (not null) for an idle task — normalize to null so
    // the row honestly reads "no operation in flight" and the status cell shows
    // no spurious trailing task label.
    taskState: s.task_state && s.task_state.trim() ? s.task_state : null,
    fixedIps: s.fixed_addresses ?? [],
    floatingIps: s.floating_addresses ?? [],
    locked: s.locked ?? false,
    createdAt: s.created_at ?? new Date(0).toISOString(),
    keypair,
    tags,
    ownerProjectId,
  };
}

/* --------------------------------- hook ----------------------------------- */

export interface UseVmListResult {
  rows: VmRow[];
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
  /** Epoch ms of the last successful fetch (TanStack `dataUpdatedAt`); 0 until
   *  the first load. Drives the toolbar's "Updated HH:MM:SS" stamp so it tracks
   *  ALL refetch sources (manual, fixed auto-interval, transition-poll, mount)
   *  rather than only a component-local timer. */
  dataUpdatedAt: number;
}

/**
 * Drives the VM list screen. Returns mapped `VmRow[]` plus the loading/error
 * flags and a `refetch` for the error-state retry button. `rows` is always an
 * array: an empty array on success means "no VMs" (distinct empty state), never
 * the placeholder data.
 *
 * `autoRefreshMs` is the toolbar's Auto control (Off → null; 10/30/60s → ms).
 * It is composed INTO the query's `refetchInterval` rather than run as a
 * separate component-local `setInterval` — one timer source, no double-fire, and
 * it pauses with the tab like every TanStack interval. It composes with (never
 * disables) the always-on transition-poll below.
 */
export function useVmList(autoRefreshMs: number | null = null): UseVmListResult {
  const { projectId, region } = useScope();

  const query = useQuery({
    queryKey: qk.vms.list(projectId, region),
    queryFn: () =>
      apiFetch<ServersListResponse>(`${vmsConfig.apiPath}?limit=${LIST_LIMIT}`),
    enabled: projectId != null,
    // Always refetch when the list screen mounts — i.e. on every load of, or
    // navigation back to, /servers — so the table reflects current state on
    // arrival rather than a stale cache (the default 30s staleTime would
    // otherwise serve cached rows on a quick return). Cached rows still render
    // immediately while the fresh fetch runs in the background.
    refetchOnMount: "always",
    // Composed auto-refresh. Two independent mechanisms fold into the single
    // refetchInterval the query supports:
    //   1. Transition-poll (correctness SAFETY NET, always on): poll every 5 s
    //      while at least one loaded row is mid-operation (Nova task_state set,
    //      or status in the `transitioning` bucket — BUILD/RESIZE/REBOOT/…).
    //      This is INDEPENDENT of the Auto control — "Off" must NOT disable it.
    //   2. Fixed interval (user opt-in via the Auto control): poll at the chosen
    //      cadence (`autoRefreshMs`) regardless of row state.
    // Composition: while anything is transitioning the 5 s safety net wins
    // (it is always ≤ the 10/30/60 s fixed choices); otherwise fall back to the
    // fixed interval if set, else stop. Result: Off → transition-poll only;
    // 10/30/60 → fixed interval + transition-poll.
    refetchInterval: (q) =>
      resolveRefetchInterval(
        anyServerTransitioning(q.state.data?.servers),
        autoRefreshMs,
      ),
  });

  const rows = useMemo(
    () => (query.data?.servers ?? []).map((s) => toVmRow(s)),
    [query.data],
  );

  return {
    rows,
    // Treat the pre-scope "disabled" phase as loading so the screen shows its
    // skeleton until a project is resolved, never the static placeholder.
    isLoading: query.isLoading || (projectId != null && query.isPending),
    isError: query.isError,
    refetch: () => {
      void query.refetch();
    },
    dataUpdatedAt: query.dataUpdatedAt,
  };
}
