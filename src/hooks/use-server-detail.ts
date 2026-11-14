"use client";

/**
 * use-server-detail.ts — TanStack Query hooks backing the Instance (server)
 * detail screen (`/servers/[id]`). Per `CONTRIBUTING.md, "API and transport"`, all
 * server state for the detail screen flows through these hooks; the component never
 * calls `fetch`.
 *
 * Two transport channels:
 *   - skyline `GET /extension/servers?uuid=<id>` — enriched read (image_name,
 *     resolved flavor string, fixed addresses). GET-only.
 *   - OpenStack proxy GETs (`serviceBase(...)`) for everything the
 *     extension row does not carry or that gates the action bar:
 *       nova   GET /servers/{id}                 → task_state, vm_state, fault,
 *                                                   locked, key_name, metadata,
 *                                                   tags, flavor detail, AZ, SGs
 *       neutron GET /ports?device_id, /floatingips, /networks → Networks
 *       nova   GET /servers/{id}/os-volume_attachments
 *               + cinder GET /volumes/{id}        → Volumes
 *       glance GET /images?instance_uuid          → Snapshots
 *       neutron GET /security-groups              → Security rule detail
 *       nova   GET /servers/{id}/os-instance-actions → Action Log
 *
 * Each section is its OWN query so a failure in any sub-fetch is isolated and
 * never breaks the header / Overview (which derive from the two primary
 * reads: skyline + nova). EXCEPT the Overview floating IP:
 * Nova's `addresses` is NOT trusted for that one field — it's composed at
 * `ServerDetailClient` from `useServerNetworks`'s OWN Neutron read (the SAME
 * ports/floatingips fetch the Networks section already performs, not a
 * second one), via `resolveOverviewFloatingIp`. See that function's doc
 * comment for the loading vs. error vs. ready distinction it enforces.
 * Gating (transitioning / locked) is driven off the nova GET, NOT the skyline
 * extension row — task_state is only reliable from Nova.
 */

import { useMemo } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";

import { apiFetch, ApiError } from "@/lib/api";
import { useScope } from "@/hooks/use-overview";
import * as nova from "@/lib/openstack/nova";
import * as neutron from "@/lib/openstack/neutron";
import * as cinder from "@/lib/openstack/cinder";
import * as glance from "@/lib/openstack/glance";
import * as keystone from "@/lib/openstack/keystone";
import type {
  ActionLogRow,
  FaultData,
  IpEntry,
  ServerNicRow,
  OverviewData,
  SecurityGroup,
  SecurityRule,
  ServerStatusKey,
  ServerSnapshotRow,
  ServerVolumeRow,
} from "@/app/[type]/[id]/_components/server-detail-view";
import { formatDateTime, formatSize } from "@/lib/format";
import {
  buildBackingSnapshots,
  isInstanceSnapshotImage,
  deriveCompoundStatus,
  backingSizeGiB,
} from "@/lib/openstack/instance-snapshot";
import { securityGroupNameMap } from "@/hooks/use-security-groups";
import { buildInstanceSnapshotRows } from "@/app/[type]/_components/instance-snapshot-config";
import {
  snapshotsForServer,
  type ServerVolumeRef,
} from "@/app/[type]/[id]/_lib/snapshot-join";
import { qk, STALE } from "@/lib/query-keys";
export { formatDateTime };

const DASH = "—";

// Stable empty-array identities for `useServerNetworks`'s ports/floatingIps
// fallback (`query.data?.ports ?? EMPTY_PORTS`) — a literal `[]` inline would
// mint a fresh reference every render and defeat any `useMemo` keyed on it
// downstream (`ServerDetailClient`'s `view`).
const EMPTY_PORTS: readonly neutron.Port[] = [];
const EMPTY_FLOATING_IPS: readonly neutron.FloatingIp[] = [];

/* ---------------------------- skyline read shapes ------------------------- */

interface SkylineServerItem {
  id: string;
  image_name?: string | null;
  fixed_addresses?: string[] | null;
  floating_addresses?: string[] | null;
  flavor?: string | null;
  origin_data?: Record<string, unknown> | null;
}

interface SkylineServerResponse {
  servers: SkylineServerItem[];
}

/* --------------------------------- helpers -------------------------------- */

/**
 * Format a Nova `os-instance-actions` timestamp.
 *
 * `start_time` / `finish_time` are UTC but returned as NAIVE ISO-8601 (no
 * offset / no trailing `Z`). `new Date(naive)` parses them as LOCAL time — the
 * classic off-by-timezone bug. We force UTC by appending `Z` when the string
 * carries no zone, then render in UTC with an explicit, visible "UTC" label so
 * the displayed time is never ambiguous. Strings that already carry an offset
 * (`Z` or `±HH:MM`) are parsed as-is.
 */
const HAS_TZ = /([zZ])|([+-]\d{2}:?\d{2})$/;

export function formatActionLogTime(raw?: string | null): string {
  if (!raw) return DASH;
  const iso = HAS_TZ.test(raw.trim()) ? raw.trim() : `${raw.trim()}Z`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return DASH;
  const formatted = d.toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  });
  return `${formatted} UTC`;
}

export function bytesToGb(bytes?: number | null): string {
  if (bytes == null) return DASH;
  return `${Math.round(bytes / 1024 / 1024 / 1024)} GB`;
}

/**
 * Map a Nova status + task_state to the detail screen's 8-bucket vocabulary.
 * task_state non-null ALWAYS wins → "transitioning", so a
 * rebooting ACTIVE instance still disables mutating actions. VERIFY_RESIZE /
 * RESCUE are stable (task_state null) and surface as "action-required".
 */
export function detailStatus(
  status: string | null | undefined,
  taskState: string | null | undefined,
): ServerStatusKey {
  if (taskState) return "transitioning";
  switch ((status ?? "").toUpperCase()) {
    case "ACTIVE":
      return "running";
    case "SHUTOFF":
    case "STOPPED":
      return "off";
    case "PAUSED":
      return "paused";
    case "SUSPENDED":
      return "suspended";
    case "SHELVED":
    case "SHELVED_OFFLOADED":
      return "shelved";
    case "VERIFY_RESIZE":
    case "RESCUE":
      return "action-required";
    case "ERROR":
    case "UNKNOWN":
      return "error";
    case "BUILD":
    case "REBUILD":
    case "RESIZE":
    case "REVERT_RESIZE":
    case "MIGRATING":
    case "REBOOT":
    case "HARD_REBOOT":
    case "PASSWORD":
      return "transitioning";
    default:
      return "transitioning";
  }
}

/**
 * Disambiguate the `action-required` bucket into its underlying Nova case so the
 * UI can offer the right verbs. Reads the SAME raw status `detailStatus()` maps
 * (no extra fetch): `VERIFY_RESIZE → "resize"` (resize confirm/revert bar),
 * `RESCUE → "rescue"` (resize bar suppressed). Returns
 * undefined unless `status === "action-required"`.
 */
export function actionRequiredKind(
  status: ServerStatusKey,
  rawStatus: string | null | undefined,
): "resize" | "rescue" | undefined {
  if (status !== "action-required") return undefined;
  switch ((rawStatus ?? "").toUpperCase()) {
    case "VERIFY_RESIZE":
      return "resize";
    case "RESCUE":
      return "rescue";
    default:
      return undefined;
  }
}

/* ------------------------------ primary detail ---------------------------- */

export interface ServerGate {
  /** Raw Nova status string (e.g. "ACTIVE", "VERIFY_RESIZE"). */
  novaStatus: string;
  /** OS-EXT-STS:task_state — non-null ⇒ a transition is in flight. */
  taskState: string | null;
  locked: boolean;
}

export interface ServerDetailPrimary {
  /** Header / overview / fault — the live-mapped presentational pieces. */
  header: {
    id: string;
    /** Nova's plain top-level `tenant_id` field. See `VmRow.ownerProjectId`
     *  for the field-name verification note; same fail-open-on-unresolved
     *  behavior. */
    ownerProjectId?: string;
    name: string;
    status: ServerStatusKey;
    actionRequiredKind?: "resize" | "rescue";
    locked: boolean;
    lockedReason?: string;
    fault: FaultData | null;
    overview: OverviewData;
  } | null;
  /** Raw gate inputs for the action bar (drive off Nova, not skyline). */
  gate: ServerGate | null;
  /** Security-group names attached to the instance (for the Security query). */
  securityGroupNames: string[];
  pageState: "loading" | "error" | "not-found" | "ready";
  isError: boolean;
  refetch: () => void;
}

export function addressEntries(
  server: nova.Server | undefined,
  type: "fixed" | "floating",
): string[] {
  const out: string[] = [];
  const map = server?.addresses ?? {};
  for (const list of Object.values(map)) {
    for (const a of list) {
      if (a["OS-EXT-IPS:type"] === type && a.addr) out.push(a.addr);
    }
  }
  return out;
}

export function buildOverview(
  nv: nova.Server | undefined,
  sky: SkylineServerItem | undefined,
): OverviewData {
  // Image is the ONE overview cross-link with a real detail route
  // (/images/[id] — ImagesDetailClient). Nova retains the boot image ref
  // ({id} at low microversions, a string id historically); a volume-backed
  // instance carries no image ref → no id → renders plain "Boot volume".
  const imageRef = nv?.image;
  const imageId =
    typeof imageRef === "string" ? imageRef : imageRef?.id || undefined;
  const flavor = nv?.flavor ?? {};
  // No sentinel: an absent name/spec set renders <MissDash /> in the cell; absent
  // values are never a local "—" string.
  const flavorName = flavor.original_name ?? sky?.flavor ?? "";
  // Sizes are binary math with BINARY labels — Nova reports flavor RAM in MiB
  // and root disk in GiB, so both go through the one `formatSize()`.
  const ram = formatSize(flavor.ram, "MiB");
  const specParts: string[] = [];
  if (flavor.vcpus != null) specParts.push(`${flavor.vcpus} vCPU`);
  if (ram != null) specParts.push(ram);
  // A boot-from-volume flavor has disk = 0 → omit the disk segment
  // entirely (showing "0 GiB" is misleading). Same rule as the create page's
  // flavor combobox: only push the disk part when disk is present AND > 0.
  if (flavor.disk != null && flavor.disk > 0) {
    const disk = formatSize(flavor.disk, "GiB");
    if (disk != null) specParts.push(disk);
  }
  const specs = specParts.join(" · ");

  const fixedFromNova = addressEntries(nv, "fixed");
  const fixedList = fixedFromNova.length > 0 ? fixedFromNova : sky?.fixed_addresses ?? [];
  const fixedIps: IpEntry[] = fixedList.map((ip) => ({ ip }));

  const metadata = Object.entries(nv?.metadata ?? {}).map(([key, value]) => ({
    key,
    value: String(value),
  }));

  return {
    image: {
      name: sky?.image_name?.trim() || "Boot volume",
      ...(imageId ? { href: `/images/${imageId}` } : {}),
    },
    // id/disk carry the current flavor's identity + root-disk size for the
    // Resize picker's exclude-self + undersized-disk guard. The
    // embedded flavor may omit id at some microversions → null (the picker then
    // falls back to excluding by name).
    flavor: { name: flavorName, specs, id: flavor.id ?? null, disk: flavor.disk ?? null },
    availabilityZone: nv?.["OS-EXT-AZ:availability_zone"] ?? "",
    fixedIps,
    // NOT sourced here — Nova's `addresses` and
    // `sky.floating_addresses` are both proven able to lag/disagree with
    // Neutron (see `resolveOverviewFloatingIp`'s doc comment). This "loading"
    // placeholder is always overwritten at `ServerDetailClient`'s composition
    // step by `resolveOverviewFloatingIp`, which resolves it from the
    // Networks section's OWN Neutron read — never rendered as-is.
    floatingIp: null,
    floatingIpReadState: "loading",
    keyPair: nv?.key_name ? { name: nv.key_name } : null,
    // Raw ISO (not pre-formatted): the Overview renders it through
    // `ValueDateTime`, the ONE canonical date format + `<time dateTime>` +
    // MissDash-for-absent, same as every other detail screen.
    created: nv?.created ?? "",
    updated: nv?.updated ?? "",
    tags: nv?.tags ?? [],
    description: nv?.description?.trim() || "",
    metadata,
  };
}

export interface PrimaryReads {
  sky: SkylineServerItem | undefined;
  nova: nova.Server | undefined;
}

/**
 * Discriminate the two primary reads into data / not-found / error.
 *
 * Identity guard (the resolved server is AUTHORITATIVE on identity): some
 * skyline backends ignore the `?uuid=` filter and return the project's first
 * server regardless, so a bogus / deleted id would otherwise render the WRONG
 * server's header under a mismatched URL id. A source is therefore trusted only
 * when the server id it returns matches the requested route id; a mismatched
 * row is discarded as if absent. (Nova `getServer(id)` already 404s on a bad id;
 * this also guards the skyline-filter-ignored case and any id drift.)
 *
 * Not-found vs error: once mismatches are discarded, a Nova 404 (or a Nova
 * success that returned a non-matching id) with no usable skyline row means the
 * instance does not exist at this id → resolve to a not-found state
 * ({sky: undefined, nova: undefined}). A non-404 Nova FAILURE with nothing
 * usable is a real error → rethrow (network/500 → error banner, not not-found).
 * If either source returned the requested instance, render from it.
 */
export function resolvePrimaryReads(
  skyRes: PromiseSettledResult<SkylineServerResponse>,
  novaRes: PromiseSettledResult<{ server: nova.Server }>,
  requestedId: string,
): PrimaryReads {
  const rawSky =
    skyRes.status === "fulfilled" ? skyRes.value.servers?.[0] : undefined;
  const rawNova =
    novaRes.status === "fulfilled" ? novaRes.value.server : undefined;

  const sky = rawSky && rawSky.id === requestedId ? rawSky : undefined;
  const novaServer =
    rawNova && rawNova.id === requestedId ? rawNova : undefined;

  if (!sky && !novaServer) {
    const novaGone =
      novaRes.status === "rejected" &&
      novaRes.reason instanceof ApiError &&
      novaRes.reason.status === 404;
    // Only a genuine (non-404) Nova FAILURE is an error; a Nova success that
    // merely returned a mismatched id has nothing to throw → falls through to
    // not-found.
    if (novaRes.status === "rejected" && !novaGone) throw novaRes.reason;
    return { sky: undefined, nova: undefined };
  }
  return { sky, nova: novaServer };
}

/**
 * Primary detail query. Fetches the skyline enrichment row and the Nova GET in
 * parallel; the Nova GET is authoritative for gating and most overview fields,
 * the skyline row supplies image_name / resolved flavor fallbacks (fixed IPs
 * only — NOT floating; see `buildOverview` and `resolveOverviewFloatingIp`).
 *
 * Does NOT fetch Neutron ports/floatingips — that would duplicate the exact
 * reads `useServerNetworks` already performs for the Networks section (two
 * extra GETs on every page load, for no benefit). Overview's floating IP is
 * resolved from `useServerNetworks`'s own query result at the composition step,
 * the same way `resolveBootSource` composes the Image field from
 * `useServerVolumes`'s rows.
 *
 * `enabled` only once a project scope resolves; the pre-scope phase reports as
 * loading so the screen shows its skeleton, never a flash of not-found.
 */
export function useServerDetail(id: string): ServerDetailPrimary {
  const { projectId, region } = useScope();
  const enabled = projectId != null && Boolean(id);

  const query = useQuery({
    queryKey: qk.serverDetail.detail(projectId, region, id),
    enabled,
    // Reconcile from polls / actions: keep the header live while transitioning.
    refetchInterval: (q) => {
      const data = q.state.data as
        | { nova?: nova.Server }
        | undefined;
      return data?.nova?.["OS-EXT-STS:task_state"] ? 5000 : false;
    },
    queryFn: async () => {
      const [skyRes, novaRes] = await Promise.allSettled([
        apiFetch<SkylineServerResponse>(
          `/extension/servers?uuid=${encodeURIComponent(id)}`,
        ),
        nova.getServer(id),
      ]);

      return resolvePrimaryReads(skyRes, novaRes, id);
    },
  });

  const data = query.data;
  const nv = data?.nova;
  const sky = data?.sky;

  const header = useMemo(() => {
    if (!nv && !sky) return null;
    const novaStatus = nv?.status ?? "";
    const taskState = nv?.["OS-EXT-STS:task_state"] ?? null;
    const rawStatus = novaStatus || statusFromSkyline(sky);
    const status = detailStatus(rawStatus, taskState);
    const fault: FaultData | null =
      nv?.fault && status === "error"
        ? {
            code: nv.fault.code,
            message: nv.fault.message,
            details: nv.fault.details ?? "",
          }
        : null;
    return {
      id,
      ownerProjectId:
        typeof nv?.["tenant_id"] === "string" && nv["tenant_id"].trim()
          ? nv["tenant_id"]
          : undefined,
      name: nv?.name?.trim() || originName(sky) || id,
      status,
      actionRequiredKind: actionRequiredKind(status, rawStatus),
      locked: Boolean(nv?.locked),
      lockedReason: nv?.locked_reason ?? undefined,
      fault,
      overview: buildOverview(nv, sky),
    };
  }, [nv, sky, id]);

  const gate = useMemo<ServerGate | null>(() => {
    if (!nv) return null;
    return {
      novaStatus: nv.status,
      taskState: nv["OS-EXT-STS:task_state"] ?? null,
      locked: Boolean(nv.locked),
    };
  }, [nv]);

  const isNotFound = query.isSuccess && !nv && !sky;
  const pageState: ServerDetailPrimary["pageState"] = !enabled
    ? "loading"
    : query.isLoading
      ? "loading"
      : isNotFound
        ? "not-found"
        : query.isError
          ? "error"
          : "ready";

  return {
    header,
    gate,
    securityGroupNames: (nv?.security_groups ?? [])
      .map((g) => g.name)
      .filter(Boolean),
    pageState,
    isError: query.isError,
    refetch: () => {
      void query.refetch();
    },
  };
}

function originName(sky: SkylineServerItem | undefined): string | undefined {
  const od = sky?.origin_data as { name?: string } | undefined;
  return od?.name?.trim() || undefined;
}

function statusFromSkyline(sky: SkylineServerItem | undefined): string {
  const od = sky?.origin_data as { status?: string } | undefined;
  return od?.status ?? "";
}

/* ------------------------------ section result ---------------------------- */

export interface SectionResult<T> {
  rows: T[];
  isLoading: boolean;
  isError: boolean;
  isEmpty: boolean;
  refetch: () => void;
}

function toSection<T>(
  query: { data?: T[]; isLoading: boolean; isPending: boolean; isError: boolean; isSuccess: boolean; refetch: () => unknown },
  enabled: boolean,
): SectionResult<T> {
  const rows = query.data ?? [];
  return {
    rows,
    isLoading: enabled && (query.isLoading || query.isPending),
    isError: query.isError,
    isEmpty: query.isSuccess && rows.length === 0,
    refetch: () => {
      void query.refetch();
    },
  };
}

/* -------------------------------- Networks -------------------------------- */

/**
 * Group floating IPs by the port they're bound to (unassociated ones,
 * `port_id === null`, are dropped). Shared by `mapNetworkRows` (the Networks
 * table) and `floatingIpFromNeutron` (Overview's single value) so both read
 * off the exact same grouping — the two panels literally cannot disagree
 * about which port owns which address.
 */
function groupFloatingIpsByPort(
  fips: readonly neutron.FloatingIp[],
): Map<string, neutron.FloatingIp[]> {
  const byPort = new Map<string, neutron.FloatingIp[]>();
  for (const f of fips) {
    if (!f.port_id) continue;
    const arr = byPort.get(f.port_id) ?? [];
    arr.push(f);
    byPort.set(f.port_id, arr);
  }
  return byPort;
}

/**
 * Overview's floating IP. Walks the instance's OWN ports
 * in order and returns the first bound floating address — the same order
 * `mapNetworkRows` renders the Networks table in, so Overview's single value
 * is provably the first address that table shows, never a value Nova's
 * `addresses` cache disagrees with (that cache is not consulted at all).
 *
 * Returns `null` for "no floating IP bound to any of these ports" — call this
 * ONLY once the ports/fips read has actually succeeded. A failed or
 * still-loading read is a DIFFERENT state ("unknown") that this function
 * cannot express on its own; `resolveOverviewFloatingIp` is the one that
 * distinguishes the two for Overview's render.
 */
export function floatingIpFromNeutron(
  ports: readonly neutron.Port[],
  fips: readonly neutron.FloatingIp[],
): string | null {
  const fipByPort = groupFloatingIpsByPort(fips);
  for (const p of ports) {
    const bound = fipByPort.get(p.id);
    if (bound && bound.length > 0) return bound[0].floating_ip_address;
  }
  return null;
}

/**
 * What `OverviewData.floatingIp` / `.floatingIpReadState` compose to, from
 * `useServerNetworks`'s own read — see `resolveOverviewFloatingIp`.
 */
/**
 * Overview's floating-IP read lifecycle — deliberately the SAME vocabulary
 * `ProfileEnrichState` (`use-user-profile.ts`) already uses for an identical
 * shape (a value that rides a dependent read, distinct loading/error/ready
 * treatments): "loading" ⇒ the read hasn't settled yet (render a skeleton,
 * per `ProfilePanel`'s `EmailValue`); "error" ⇒ it settled and failed
 * (render a persistently-visible marker, NEVER hover-only — see
 * `resolveOverviewFloatingIp`'s doc comment); "ready" ⇒ trust
 * `floatingIp` as-is, a real address or a genuine, honest absence.
 */
export type FloatingIpReadState = "loading" | "error" | "ready";

export interface OverviewFloatingIp {
  floatingIp: { ip: string } | null;
  floatingIpReadState: FloatingIpReadState;
}

/**
 * Resolves Overview's floating IP + its read state from `useServerNetworks`'s
 * OWN Neutron read (composed at `ServerDetailClient`, not fetched again).
 *
 * A failed read and a read that succeeded with zero results must not look the
 * same: both would produce `floatingIp: null`, which `ValueAddress` renders as
 * the exact same `MissDash` an instance with no floating IP gets. That is a
 * confident lie by omission — a failed read gets an error state, not an empty one
 * (`CONTRIBUTING.md, "Required states"`) — and it is worse
 * because the Networks accordion that would explain it defaults to COLLAPSED
 * (`ServerDetailClient.tsx`'s `openSections` initial state), so the one signal
 * that the value is unknown would sit behind a click the operator has no
 * reason to make; Fixed IPs beside it keep rendering fine from their own
 * fallback, so the field group would look entirely healthy.
 *
 * The three states are therefore distinct. A single "unavailable" flag
 * rendered as `MissDash` with a different `title` is not enough: (1)
 * `useServerNetworks` routinely settles AFTER the primary read `view` renders
 * from, so an "unknown" marker would fire on every ordinary successful load,
 * not just a failure — a signal that fires during success teaches the
 * operator to ignore it, including the one time it is real; (2) `MissDash`
 * renders `role="presentation"`, so its `title` is a mouse-hover artifact
 * only — invisible at a glance, unavailable on touch, unreachable by a screen
 * reader (`docs/UI-CONVENTIONS.md`'s Tooltip section: a tooltip is "never the
 * sole carrier of information").
 *
 * `loading` ⇒ `"loading"`, `floatingIp: null` — the caller renders a
 * skeleton, the SAME treatment `ProfilePanel`'s `EmailValue` uses for its own
 * dependent-read Email row, not the "couldn't confirm" marker. This state is
 * ordinary and self-correcting; asserting anything else here (present,
 * absent, or unknown) would be a claim not yet earned.
 *
 * `errored` (settled, failed) ⇒ `"error"`, `floatingIp: null` — the caller
 * renders a PERSISTENTLY VISIBLE marker (not a tooltip-only one) with an
 * accessible name that duplicates its text, so a keyboard or screen-reader
 * operator gets the same information a sighted mouse user does.
 *
 * Neither state falls back to Nova's `addresses` or `sky.floating_addresses`
 * — `sky.floating_addresses` can carry the identical stale shape Nova's cache
 * does (still showing an address Neutron already released), so it is not a
 * safe secondary source; falling back to it would show a released address on
 * the one path (a failed Neutron read) a fallback exists to protect.
 *
 * `"ready"` ⇒ the read genuinely settled: `floatingIpFromNeutron` decides
 * present vs. a real, honest absence.
 */
export function resolveOverviewFloatingIp(
  ports: readonly neutron.Port[],
  fips: readonly neutron.FloatingIp[],
  loading: boolean,
  errored: boolean,
): OverviewFloatingIp {
  if (loading) return { floatingIp: null, floatingIpReadState: "loading" };
  if (errored) return { floatingIp: null, floatingIpReadState: "error" };
  const addr = floatingIpFromNeutron(ports, fips);
  return { floatingIp: addr ? { ip: addr } : null, floatingIpReadState: "ready" };
}

/**
 * Map the three Neutron reads (instance ports + project floating IPs + networks)
 * into the Networks-section rows. Pure — extracted from `useServerNetworks` so
 * the FIP-grouping decision is unit-testable (mirrors mapVolumeRow / mapSnapshotRows).
 *
 * Floating IPs are grouped by `port_id`; the displayed `floatingIp` column joins
 * every address bound to the port (in list order), and `floatingIpId` carries the
 * FIRST such FIP's id — the disassociate target the row passes to
 * `disassociateFloatingIp`, so it always matches the first displayed address.
 */
export function mapNetworkRows(
  ports: readonly neutron.Port[],
  fips: readonly neutron.FloatingIp[],
  networks: readonly neutron.Network[],
  /**
   * Resolved subnet metadata (`subnet_id → { name, cidr }`) from a single
   * Neutron subnets fetch. Optional: when absent, the Subnet column renders
   * blank. The map lets each fixed IP pair with its subnet name + CIDR (a port
   * may span multiple subnets, dual-stack).
   */
  subnetsById?: ReadonlyMap<string, { name: string; cidr: string }>,
): ServerNicRow[] {
  const netName = new Map(networks.map((n) => [n.id, n.name]));
  const fipByPort = groupFloatingIpsByPort(fips);
  return ports.map((p) => {
    const fixed = p.fixed_ips
      .filter((fi) => Boolean(fi.ip_address))
      .map((fi) => {
        const s = subnetsById?.get(fi.subnet_id);
        return { ip: fi.ip_address, subnet: s?.name ?? "", cidr: s?.cidr ?? "" };
      });
    const bound = fipByPort.get(p.id) ?? [];
    const floating = bound.map((f) => f.floating_ip_address).join(", ") || DASH;
    return {
      port: p.name?.trim() || p.id.slice(0, 8),
      portId: p.id,
      fixed,
      floatingIp: floating,
      floatingIpId: bound[0]?.id,
      network: netName.get(p.network_id) ?? p.network_id,
      // Both the port and its network have detail routes (/ports/[id] —
      // PortsDetailClient; and /networks/[id] — NetworksDetailClient) → real
      // per-id cross-links.
      portHref: `/ports/${p.id}`,
      networkHref: `/networks/${p.network_id}`,
      mac: p.mac_address,
    };
  });
}

/**
 * Index a Neutron subnets list into `subnet_id → { name, cidr }` — the lookup
 * `mapNetworkRows` joins each `port.fixed_ips[].subnet_id` against to fill the
 * Subnet column. Pure + exported so the index step is unit-testable.
 */
export function indexSubnets(
  subnets: readonly neutron.Subnet[],
): Map<string, { name: string; cidr: string }> {
  return new Map(
    subnets.map((s) => [s.id, { name: s.name ?? "", cidr: s.cidr ?? "" }]),
  );
}

/**
 * `SectionResult<ServerNicRow>` plus the RAW ports/floatingIps the query
 * already fetched — exposed so `ServerDetailClient` can compose Overview's
 * floating IP (`resolveOverviewFloatingIp`) from this SAME read instead of
 * firing a second one. Raw, not `rows`' joined display string: parsing an
 * address back out of `ServerNicRow.floatingIp` (`"203.0.113.10, …"` or the
 * `"—"` placeholder) is exactly what `_lib/associated-fixed-ips.ts` warns
 * against for a value an operator copies into `ssh`.
 */
export interface ServerNetworksResult extends SectionResult<ServerNicRow> {
  ports: readonly neutron.Port[];
  floatingIps: readonly neutron.FloatingIp[];
}

interface NetworksQueryData {
  rows: ServerNicRow[];
  ports: neutron.Port[];
  floatingIps: neutron.FloatingIp[];
}

export function useServerNetworks(id: string): ServerNetworksResult {
  const { projectId, region } = useScope();
  const enabled = projectId != null && Boolean(id);

  const query = useQuery({
    queryKey: qk.serverDetail.sub("networks", projectId, region, id),
    enabled,
    queryFn: async (): Promise<NetworksQueryData> => {
      // ONE extra subnets fetch alongside ports/fips/networks → the
      // id→{name,cidr} map feeds each fixed IP its subnet name + CIDR.
      const [portsRes, fipsRes, netsRes, subnetsRes] = await Promise.all([
        neutron.listPorts({ device_id: id }),
        neutron.listFloatingIps(),
        neutron.listNetworks(),
        neutron.listSubnets(),
      ]);
      const subnetsById = indexSubnets(subnetsRes.subnets);
      return {
        ports: portsRes.ports,
        floatingIps: fipsRes.floatingips,
        rows: mapNetworkRows(
          portsRes.ports,
          fipsRes.floatingips,
          netsRes.networks,
          subnetsById,
        ),
      };
    },
  });

  const section = toSection<ServerNicRow>(
    {
      data: query.data?.rows,
      isLoading: query.isLoading,
      isPending: query.isPending,
      isError: query.isError,
      isSuccess: query.isSuccess,
      refetch: query.refetch,
    },
    enabled,
  );

  return {
    ...section,
    // Stable empty-array identities: `query.data?.ports ?? []` would mint a
    // fresh array every render while the query is pending, defeating any
    // `useMemo` keyed on it downstream (the same react-hooks/exhaustive-deps
    // pitfall `useServerDetail` avoids).
    ports: query.data?.ports ?? EMPTY_PORTS,
    floatingIps: query.data?.floatingIps ?? EMPTY_FLOATING_IPS,
  };
}

/* --------------------------------- Volumes -------------------------------- */

/**
 * Map a Nova volume attachment + (optionally resolved) cinder volume into a
 * ServerVolumeRow. Boot detection: the cinder `bootable` flag OR a `/vda` device.
 * "On delete" reflects the attachment's `delete_on_termination`, defaulting an
 * absent flag to "Keep" for display — other consumers (the Volumes table)
 * depend on that collapse, so it stays. `deleteOnTermination`
 * carries the SAME field un-collapsed, so a caller that must not assert either
 * disposition when Nova never reported the flag (the Delete confirm) can tell
 * "reported Keep" apart from "unknown".
 */
export function mapVolumeRow(
  att: nova.ServerVolumeAttachment,
  vol: cinder.Volume | undefined,
): ServerVolumeRow {
  const volId = att.volumeId ?? att.id;
  const isBoot = vol?.bootable === "true" || att.device?.endsWith("/vda");
  // Cinder's `volume_image_metadata` records the image a bootable volume was
  // created from. On the BOOT volume it is the only surviving trace of what a
  // volume-backed instance was built from (Nova's image ref is empty for those)
  // — see `resolveBootSource`. Free-form string map; `image_id` / `image_name`
  // are the two keys the rest of this app already reads.
  const meta = vol?.volume_image_metadata ?? undefined;
  const sourceImage =
    meta?.image_id || meta?.image_name
      ? { id: meta.image_id, name: meta.image_name }
      : undefined;
  // Nova's own `os-volume_attachments` entry (`att`) doesn't carry
  // `attached_at` — only Cinder's per-attachment record does, on the SAME
  // volume's `attachments[]` (matched by server id, since a multiattach
  // volume can list several). Feeds `_lib/snapshot-join.ts`'s time gate.
  const attachedAt = vol?.attachments?.find(
    (a) => a.server_id === att.serverId,
  )?.attached_at;
  return {
    name: vol?.name?.trim() || volId,
    volumeId: volId,
    attachedAt,
    ...(sourceImage ? { sourceImage } : {}),
    // Attached volume HAS a detail route (/volumes/[id] — VolumesDetailClient)
    // → real per-id link on the Volume name cell.
    nameHref: `/volumes/${volId}`,
    size: vol?.size != null ? `${vol.size} GB` : DASH,
    ...(vol?.size != null ? { sizeGb: vol.size } : {}),
    ...(vol?.status ? { status: vol.status } : {}),
    device: att.device || DASH,
    role: isBoot ? "boot" : "data",
    volumeType: vol?.volume_type ?? DASH,
    onDelete: att.delete_on_termination ? "Delete" : "Keep",
    deleteOnTermination: att.delete_on_termination,
  } satisfies ServerVolumeRow;
}

export function useServerVolumes(id: string): SectionResult<ServerVolumeRow> {
  const { projectId, region } = useScope();
  const enabled = projectId != null && Boolean(id);

  const query = useQuery({
    queryKey: qk.serverDetail.sub("volumes", projectId, region, id),
    enabled,
    queryFn: async (): Promise<ServerVolumeRow[]> => {
      const { volumeAttachments } = await nova.listVolumeAttachments(id);
      const detailed = await Promise.all(
        volumeAttachments.map(async (att) => {
          const volId = att.volumeId ?? att.id;
          let vol: cinder.Volume | undefined;
          try {
            vol = (await cinder.getVolume(volId)).volume;
          } catch {
            vol = undefined;
          }
          return mapVolumeRow(att, vol);
        }),
      );
      return detailed;
    },
  });

  return toSection(query, enabled);
}

/* -------------------------------- Snapshots ------------------------------- */

/**
 * Filter the instance-scoped Glance images to instance snapshots and map them
 * into ServerSnapshotRows — the SAME compound model as the Instance-Snapshots
 * list. Selection uses the shared
 * `isInstanceSnapshotImage` predicate (`image_type==="snapshot"` OR a
 * `block_device_mapping` present) so BOOT-FROM-VOLUME snapshots — which never
 * set `image_type` — appear here too, making their already-BFV-aware compound
 * delete reachable from this section.
 *
 * Each BFV image's backing Cinder snapshot id(s) are joined against the
 * project's Cinder snapshots (`cinderSnapshots`) to derive the compound STATUS
 * (`deriveCompoundStatus`) and SIZE (summed backing GiB — never Glance's 0 B).
 * An image-backed snapshot (no bdm) keeps its Glance bytes + raw status mapped
 * through the compound deriver (active → available).
 */
export function mapSnapshotRows(
  images: glance.GlanceImage[],
  cinderSnapshots: cinder.Snapshot[] = [],
): ServerSnapshotRow[] {
  const index = new Map(cinderSnapshots.map((s) => [s.id, s]));
  return images.filter(isInstanceSnapshotImage).map((img) => {
    const backing = buildBackingSnapshots(img.block_device_mapping, index);
    return {
      name: img.name?.trim() || img.id,
      imageId: img.id,
      protected: img.protected,
      backing,
      created: formatDateTime(img.created_at),
      size:
        backing.length > 0
          ? `${backingSizeGiB(backing)} GB`
          : bytesToGb(img.size),
      status: deriveCompoundStatus({ imageStatus: img.status, backing }),
      imageStatus: img.status,
    };
  });
}

interface SnapshotsQueryData {
  images: glance.GlanceImage[];
  cinderSnapshots: cinder.Snapshot[];
}

const EMPTY_SERVER_VOLUMES: readonly ServerVolumeRef[] = [];

/**
 * Instance-scoped section, but no instance-scoped Glance read: Nova's
 * boot-from-volume snapshot path (`snapshot_volume_backed()`) never writes
 * `instance_uuid`, so an `instance_uuid` filter would hide every BFV snapshot
 * and the section would read 0 forever on a boot-from-volume instance.
 * The Glance read therefore widens to the project's images
 * (`listAllImages`, the same paginated-to-exhaustion read `useImageList` and
 * `useInstanceSnapshotList` already use), and `snapshotsForServer` narrows it
 * back down to THIS server — image-backed via `instance_uuid`, boot-from-volume
 * via image → backing Cinder snapshot → source volume → attached server. See
 * `_lib/snapshot-join.ts`'s doc comment for the full mechanism and its honest
 * miss (deleted / reattached source volume).
 *
 * The volume half of that chain is `serverVolumes` — this server's volumes'
 * ids, each paired with WHEN its current attachment began
 * (`ServerVolumeRow.attachedAt`, from Cinder's own `attachments[]` — the
 * time gate `_lib/snapshot-join.ts` needs so a volume reattached to a
 * DIFFERENT server after the snapshot was taken can never be misread as that
 * server's own snapshot). `useServerVolumes`'s Cinder detail read already
 * carries it; the caller (`ServerDetailClient`) composes it from that
 * ALREADY-fetched section instead of this hook firing its own
 * `nova.listVolumeAttachments` (the same duplicate-fetch avoidance as the
 * Overview floating IP, which reuses `useServerNetworks`'s raw
 * ports/floatingIps).
 *
 * That composition is why the join runs OUTSIDE `queryFn`, in a `useMemo`
 * keyed on `serverVolumes`: the network read (images + Cinder snapshots)
 * does not depend on it, so a later-arriving `serverVolumes` (Volumes is its
 * own independent query, not guaranteed to settle before this one) must
 * re-narrow the ALREADY-fetched data rather than wait for a query-key change
 * that would never come — a BFV snapshot would otherwise stay invisible until
 * some unrelated refetch happened to fire.
 */
/**
 * The section's rows, from one query payload — the join that narrows the
 * project-wide Glance read back down to THIS server, plus the row mapping.
 *
 * Shared by the two places that need them, the `useMemo` that renders and the
 * `refetchInterval` that decides whether to keep polling, so the two cannot
 * drift apart. Taking the payload in its `undefined` state too puts the "no
 * data yet" guard inside the shared function.
 */
export function deriveSnapshotRows(
  data: SnapshotsQueryData | undefined,
  serverId: string,
  serverVolumes: readonly ServerVolumeRef[],
  /** This server's display name — the only id→name entry the compound rows
   *  need, since every snapshot matched here is THIS server's by construction.
   *  Absent or blank (the primary read hasn't settled) leaves Source Instance
   *  on its honest raw-id fallback rather than inventing a name. */
  serverName?: string,
): ServerSnapshotRow[] | undefined {
  if (!data) return undefined;
  const matched = snapshotsForServer({
    images: data.images,
    cinderSnapshots: data.cinderSnapshots,
    serverId,
    serverVolumes,
  });
  // The row the section renders, plus — for the row's own View dialog — the
  // SAME compound row the Instance Snapshots list builds, from the SAME
  // payload. No extra read: the two joins the list does with a project-wide
  // `listServers` + `listVolumes` are both already answered here, because the
  // source instance is the page we are on and its volumes are the ones the
  // match was made with.
  const detailById = new Map(
    buildInstanceSnapshotRows(
      matched,
      data.cinderSnapshots,
      undefined,
      // Only a REAL name goes in: an id-as-name entry would render the raw
      // uuid as a resolved link, where an empty map leaves the dialog on its
      // own honest mono-id fallback.
      new Map(serverName?.trim() ? [[serverId, serverName.trim()]] : []),
      new Map(
        serverVolumes.map((v) => [v.id, [{ serverId, attachedAt: v.attachedAt }]]),
      ),
    ).map((r) => [r.id, r]),
  );
  return mapSnapshotRows(matched, data.cinderSnapshots).map((r) => ({
    ...r,
    detail: r.imageId ? detailById.get(r.imageId) : undefined,
  }));
}

/**
 * How long to wait before re-reading the section, or `false` to stop.
 *
 * A just-created snapshot lands as queued → saving → active; the compound
 * deriver maps those to the `creating` status. Poll (5 s) while any row is
 * still creating/deleting so the operator watches it settle, then stop. Stable
 * lists (available/error) never poll. Computed from the JOINED + mapped rows
 * (not the raw network payload) — a snapshot's `creating` state lives on the
 * compound status, not on the raw Glance/Cinder shape.
 */
export function snapshotsPollInterval(
  data: SnapshotsQueryData | undefined,
  serverId: string,
  serverVolumes: readonly ServerVolumeRef[],
): number | false {
  const rows = deriveSnapshotRows(data, serverId, serverVolumes);
  if (!rows) return false;
  return rows.some((r) => r.status === "creating" || r.status === "deleting")
    ? 5000
    : false;
}

export function useServerSnapshots(
  id: string,
  serverVolumes: readonly ServerVolumeRef[] = EMPTY_SERVER_VOLUMES,
  /** This server's name, for the compound rows' Source Instance row. Display
   *  only — it is deliberately NOT in the query key. */
  serverName?: string,
): SectionResult<ServerSnapshotRow> {
  const { projectId, region } = useScope();
  const enabled = projectId != null && Boolean(id);

  const query = useQuery({
    queryKey: qk.serverDetail.sub("snapshots", projectId, region, id),
    enabled,
    // Same rows the section renders, by construction — see
    // `snapshotsPollInterval`.
    refetchInterval: (q) =>
      snapshotsPollInterval(
        q.state.data as SnapshotsQueryData | undefined,
        id,
        serverVolumes,
      ),
    queryFn: async (): Promise<SnapshotsQueryData> => {
      // Glance GATES the section; the Cinder join is best-effort — a reject
      // degrades BFV backing to `missing`, never faulting the section (mirrors
      // volume-detail's name-join isolation).
      // The two reads are independent, so they go out together: awaiting them
      // in sequence made the section wait for the sum of both round trips.
      const [images, cinderSnaps] = await Promise.all([
        glance.listAllImages(),
        cinder.listSnapshots().then((r) => r.snapshots, () => [] as cinder.Snapshot[]),
      ]);
      return { images, cinderSnapshots: cinderSnaps };
    },
  });

  const rows = useMemo(
    () => deriveSnapshotRows(query.data, id, serverVolumes, serverName),
    [query.data, id, serverVolumes, serverName],
  );

  return toSection<ServerSnapshotRow>(
    {
      data: rows,
      isLoading: query.isLoading,
      isPending: query.isPending,
      isError: query.isError,
      isSuccess: query.isSuccess,
      refetch: query.refetch,
    },
    enabled,
  );
}

/* -------------------------------- Security -------------------------------- */

/**
 * Resolve a rule's Remote cell. A rule references EITHER a CIDR
 * (`remote_ip_prefix`) OR a peer security group (`remote_group_id`, a UUID) OR
 * neither (truly "Any") — the three are mutually exclusive in Neutron. A group
 * reference resolves to the peer group's bare NAME (via `nameById`, falling
 * back to the raw id when the group is outside the fetched project list) plus
 * the `remoteGroupId` the Remote cell cross-links to
 * (`/security-groups/{remoteGroupId}`) — the anchor text is always the bare
 * name, never a "(self)" suffix (an anchor carries only the bare name; a
 * marker goes in a sibling); `remoteSelf` carries the intra-group fact for the
 * cell to render as a separate sibling.
 */
export function mapRule(
  r: neutron.SecurityGroupRule,
  nameById: Record<string, string> = {},
): SecurityRule {
  const protocol = r.protocol ? r.protocol.toUpperCase() : "Any";
  let portRange = "Any";
  if (r.port_range_min != null) {
    portRange =
      r.port_range_max != null && r.port_range_max !== r.port_range_min
        ? `${r.port_range_min}–${r.port_range_max}`
        : `${r.port_range_min}`;
  }
  let remote = "Any";
  let remoteIsGroup: boolean | undefined;
  let remoteGroupId: string | undefined;
  let remoteSelf: boolean | undefined;
  if (r.remote_group_id) {
    remote = nameById[r.remote_group_id] ?? r.remote_group_id;
    remoteIsGroup = true;
    remoteGroupId = r.remote_group_id;
    remoteSelf = r.remote_group_id === r.security_group_id;
  } else if (r.remote_ip_prefix) {
    remote = r.remote_ip_prefix;
  }
  return {
    direction: r.direction === "ingress" ? "Ingress" : "Egress",
    protocol,
    portRange,
    remote,
    remoteIsGroup,
    remoteGroupId,
    remoteSelf,
  };
}

/**
 * Resolve the instance's named security groups against the neutron group list.
 * Each attached name is always rendered (even if neutron misses it — e.g. a
 * shared SG), falling back to an empty rule list. Names drive the output order.
 *
 * Nova lists `security_groups` PER PORT/interface, so a multi-port instance (or
 * one whose attach touched several ports) repeats the same group name. Dedupe by
 * name (case-sensitive, keep first occurrence) so each group renders exactly once
 * — otherwise the section shows a duplicate row AND React throws on the repeated
 * `key={sg.name}`.
 */
export function buildSecurityGroups(
  names: string[],
  securityGroups: neutron.SecurityGroup[],
): SecurityGroup[] {
  const uniqueNames = names.filter((name, i) => names.indexOf(name) === i);
  const wanted = new Set(uniqueNames);
  const matched = securityGroups.filter((g) => wanted.has(g.name));
  const byName = new Map(matched.map((g) => [g.name, g]));
  // id→name over the FULL project list (not just attached groups), so a rule's
  // remote_group_id resolves even when the peer group isn't attached here.
  const nameById = securityGroupNameMap(securityGroups);
  return uniqueNames.map((name) => {
    const g = byName.get(name);
    const rules = (g?.security_group_rules ?? []).map((r) => mapRule(r, nameById));
    return { id: g?.id, name, rules };
  });
}

export function useServerSecurity(
  id: string,
  names: string[],
): SectionResult<SecurityGroup> {
  const { projectId, region } = useScope();
  const hasNames = names.length > 0;
  const enabled = projectId != null && Boolean(id) && hasNames;
  const namesKey = [...names].sort().join(",");

  const query = useQuery({
    queryKey: qk.serverDetail.security(projectId, region, id, namesKey),
    enabled,
    queryFn: async (): Promise<SecurityGroup[]> => {
      const { security_groups } = await neutron.listSecurityGroups();
      return buildSecurityGroups(names, security_groups);
    },
  });

  const result = toSection(query, enabled);
  // No attached groups → resolved empty (the query never fired).
  if (!hasNames) {
    return { rows: [], isLoading: false, isError: false, isEmpty: true, refetch: result.refetch };
  }
  return result;
}

/* ------------------------------- Action Log ------------------------------- */

export function humanizeAction(action: string): string {
  const map: Record<string, string> = {
    create: "Create",
    delete: "Delete",
    reboot: "Soft reboot",
    stop: "Stop",
    start: "Start",
    pause: "Pause",
    unpause: "Unpause",
    suspend: "Suspend",
    resume: "Resume",
    shelve: "Shelve",
    unshelve: "Unshelve",
    lock: "Lock",
    unlock: "Unlock",
    resize: "Resize",
    confirmResize: "Confirm resize",
    revertResize: "Revert resize",
    rebuild: "Rebuild",
    createImage: "Snapshot created",
    changePassword: "Change password",
    rescue: "Rescue",
    unrescue: "Unrescue",
  };
  return map[action] ?? action.replace(/_/g, " ");
}

export function useServerActionLog(id: string): SectionResult<ActionLogRow> {
  const { projectId, region } = useScope();
  const enabled = projectId != null && Boolean(id);

  const query = useQuery({
    queryKey: qk.serverDetail.sub("actionlog", projectId, region, id),
    enabled,
    queryFn: async (): Promise<ActionLogRow[]> => {
      const { instanceActions } = await nova.listInstanceActions(id);
      return instanceActions.map((a) => ({
        action: humanizeAction(a.action),
        detail: a.message ?? "",
        // Display actor defaults to the raw id; useActorNames enriches it to a
        // username best-effort. actorId carries the raw id for that lookup.
        actor: a.user_id ?? DASH,
        actorId: a.user_id ?? undefined,
        // Nova action times are naive UTC — parse + label as UTC.
        when: formatActionLogTime(a.start_time),
        outcome: a.message ? "error" : "success",
      }));
    },
  });

  return toSection(query, enabled);
}

/* ----------------------------- actor name lookup -------------------------- */

/** One actor's settled answer: its name, or `null` when it is unavailable. */
interface ActorName {
  id: string;
  name: string | null;
}

/** id → name over every actor whose name resolved. Module-level so
 *  `useQueries` keeps the combined object stable while no result changes. */
function combineActorNames(
  results: ReadonlyArray<{ data?: ActorName }>,
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const r of results) {
    if (r.data?.name) map[r.data.id] = r.data.name;
  }
  return map;
}

/**
 * Best-effort Keystone user-id → username resolution for the Action Log actor
 * column. Layered ON TOP of the (independent) action-log query: its reads are
 * their own queries, so a 403/failure here never affects whether the log
 * renders. Resolves to a (possibly empty) id→name map; ids without a name are
 * absent, and consumers fall back to the raw id.
 *
 * One query per user id (`qk.userName`), so an actor already named — on this
 * instance or another — is never read again while its entry is fresh, and a
 * new action by a known actor costs no request. A 403 or 404 settles as
 * "unavailable" and is cached like a name, so a forbidden actor is not asked
 * for again; the current session user costs no request at all (see
 * `keystone.resolveUserName`).
 */
export function useActorNames(ids: string[]): Record<string, string> {
  const { projectId, region } = useScope();
  const unique = Array.from(new Set(ids.filter(Boolean))).sort();
  const enabled = projectId != null;

  return useQueries({
    queries: unique.map((id) => ({
      queryKey: qk.userName(region, id),
      enabled,
      // Names rarely change; cache across the session.
      staleTime: STALE.long,
      queryFn: async (): Promise<ActorName> => ({
        id,
        name: await keystone.resolveUserName(id),
      }),
    })),
    combine: combineActorNames,
  });
}
