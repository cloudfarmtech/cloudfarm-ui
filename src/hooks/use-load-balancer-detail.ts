"use client";

/**
 * use-load-balancer-detail.ts — TanStack Query hook backing the Load Balancer
 * (Octavia) detail screen (`/load-balancers/[id]`).
 *
 * Transport: DIRECT to Octavia via the proxy + X-Auth-Token (no skyline
 * `/extension/*` for load balancers). PRIMARY read is `GET /loadbalancers/{id}`
 * — drives pageState (loading/not-found/error/ready); a primary-read failure
 * renders the full-page error, never a fabricated identity header over a
 * non-existent object.
 *
 * Every other read is a SUB-read, settled independently (Promise.allSettled)
 * so one failing service call never blanks the page:
 *   - GET /loadbalancers/{id}/status  → the nested id+name+status tree; this
 *     alone is the "listeners" section: one GET /status call feeds the whole
 *     tree and is the only poll target.
 *   - GET /loadbalancers/{id}/stats   → "stats" section.
 *   - GET /listeners|pools?loadbalancer_id, GET /pools/{id}/members,
 *     GET /healthmonitors/{id}, GET /l7policies?listener_id and its rules →
 *     enrichment joins keyed by id onto the status tree's node ids. Each is
 *     settled on its own, so one rejection never blanks the rest; where it
 *     only degrades an ATTRIBUTE to its Octavia-default (a listener's
 *     protocol/port, a member's owning instance) it is still swallowed.
 *     Where the tree would instead render the empty result as an ANSWER —
 *     "No members yet.", "No L7 policies", "No health monitor" — it is
 *     reported as `treeReadFailed` and fails the Listeners section; see
 *     `listenersSectionState`.
 *   - Neutron GET /floatingips?port_id + GET /subnets?id → VIP subnet name +
 *     the bound floating IP (it binds to the LB's vip_port_id,
 *     never to a listener).
 *   - Neutron GET /ports, GET /floatingips, GET /subnets (project-wide) → the
 *     member → owning-instance resolution and the Add Member subnet-fallback
 *     picker. Their own query (`fetchMemberSources`), off the load-balancer
 *     poll: none of it moves with the load balancer's status, so it refreshes
 *     every `MEMBER_SOURCES_REFRESH_MS`, when a member dialog opens
 *     (`refreshMemberSources`) and after a member mutation. While a read has
 *     failed it polls at the settled cadence until it recovers.
 *
 * Polling: refetches every 5s while the root provisioning_status is
 * PENDING_* (mirrors the list's PENDING_* poll + the failover async 202).
 */

import { useCallback, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";
import * as octavia from "@/lib/openstack/octavia";
import * as neutron from "@/lib/openstack/neutron";
import { useScope } from "@/hooks/use-overview";
import { qk, STALE } from "@/lib/query-keys";
import {
  assembleLoadBalancerDetailView,
  type DetailReads,
  type LoadBalancerDetailView,
  type PageState,
} from "@/app/[type]/[id]/_components/load-balancers-detail-view";
import type { SectionState, SectionStateMap } from "@/lib/async-state";

const PENDING = new Set(["PENDING_CREATE", "PENDING_UPDATE", "PENDING_DELETE"]);

/** True while the LB is mid-transition — drives the poll interval. Pure. */
export function isProgress(status: string | undefined): boolean {
  return !!status && PENDING.has(status);
}

/** Provisioning is one axis; `operating_status` is the other, and it moves on
 *  its own — a health monitor marking a member down flips the pool and the load
 *  balancer to DEGRADED/ERROR with provisioning still ACTIVE the whole time.
 *  Polling only while PENDING_* would freeze the screen on exactly the axis an
 *  operator watches it for. `refetchOnWindowFocus` is off globally
 *  (query-client.ts) and the detail screen has no manual refresh, so nothing
 *  else would bring it up to date.
 *
 *  So: keep the tight cadence for the transition an operator is actively
 *  waiting on, and keep a slow one afterwards for health and stats. Pure and
 *  exported for unit tests. */
export const POLL_TRANSITION_MS = 5_000;
export const POLL_SETTLED_MS = 30_000;

export function pollInterval(status: string | undefined): number {
  return isProgress(status) ? POLL_TRANSITION_MS : POLL_SETTLED_MS;
}

/**
 * The tree's reads are settled individually, which is what keeps one bad call
 * from blanking the screen — and is also what turns a rejection into a claim:
 * an empty `[]` substituted for a read nobody completed renders as "No members
 * yet.", "No L7 policies" or "No health monitor", which the operator reads as
 * the answer. This log carries that distinction out of the fan-out so the
 * section can say "couldn't load" instead of answering for Octavia.
 *
 * A 404 is deliberately NOT a failure: the object is gone, so the empty result
 * it produces is true (a pool deleted between the status read and its member
 * read, a health monitor removed under a stale `healthmonitor_id`).
 */
interface TreeReadLog {
  failed: boolean;
}

function noteRejection(log: TreeReadLog, r: PromiseSettledResult<unknown>): void {
  if (r.status === "rejected" && !(r.reason instanceof ApiError && r.reason.status === 404)) {
    log.failed = true;
  }
}

async function fetchMembersByPool(
  pools: octavia.Pool[],
  log: TreeReadLog,
): Promise<Record<string, octavia.Member[]>> {
  if (!pools.length) return {};
  const results = await Promise.allSettled(pools.map((p) => octavia.listMembers(p.id)));
  const out: Record<string, octavia.Member[]> = {};
  pools.forEach((p, i) => {
    const r = results[i];
    noteRejection(log, r);
    out[p.id] = r.status === "fulfilled" ? r.value.members : [];
  });
  return out;
}

async function fetchL7ByListener(
  listeners: octavia.Listener[],
  log: TreeReadLog,
): Promise<Record<string, octavia.L7Policy[]>> {
  if (!listeners.length) return {};
  const results = await Promise.allSettled(listeners.map((l) => octavia.listL7Policies(l.id)));
  const out: Record<string, octavia.L7Policy[]> = {};
  listeners.forEach((l, i) => {
    const r = results[i];
    noteRejection(log, r);
    out[l.id] = r.status === "fulfilled" ? r.value.l7policies : [];
  });
  return out;
}

/** One `GET .../l7policies/{id}/rules` per L7 policy across every listener,
 *  keyed by policy id — mirrors `fetchHealthMonitors`'s bounded per-item
 *  pattern rather than a separate lazy-on-expand fetch: L7 policy count on a
 *  listener is small (same order of magnitude as pool count), so this stays a
 *  single bundled enrichment read with no extra section/loading state. It is
 *  not an eager fan-out over every rule's own child reads — rules have none. */
async function fetchL7RulesByPolicy(
  l7PoliciesByListener: Record<string, octavia.L7Policy[]>,
  log: TreeReadLog,
): Promise<Record<string, octavia.L7Rule[]>> {
  const policies = Object.values(l7PoliciesByListener).flat();
  if (!policies.length) return {};
  const results = await Promise.allSettled(policies.map((p) => octavia.listL7Rules(p.id)));
  const out: Record<string, octavia.L7Rule[]> = {};
  policies.forEach((p, i) => {
    const r = results[i];
    noteRejection(log, r);
    out[p.id] = r.status === "fulfilled" ? r.value.rules : [];
  });
  return out;
}

/** One `GET .../healthmonitors/{id}` per pool that carries a `healthmonitor_id`
 *  — the list endpoint's `loadbalancer_id` filter 400s against real Octavia
 *  (see `octavia.getHealthMonitor`'s doc). Bounded by pool count. */
async function fetchHealthMonitors(
  pools: octavia.Pool[],
  log: TreeReadLog,
): Promise<octavia.HealthMonitor[]> {
  const ids = pools.map((p) => p.healthmonitor_id).filter((v): v is string => !!v);
  if (!ids.length) return [];
  const results = await Promise.allSettled(ids.map((hmId) => octavia.getHealthMonitor(hmId)));
  results.forEach((r) => noteRejection(log, r));
  return results
    .filter((r): r is PromiseFulfilledResult<{ healthmonitor: octavia.HealthMonitor }> => r.status === "fulfilled")
    .map((r) => r.value.healthmonitor);
}

/** Fallback status tree assembled from the primary LB read alone — used only
 *  when the /status call itself rejects, so the header's status chips still
 *  show real values and the page stays up; the Listeners section renders its
 *  own error slot via `sectionStates.listeners`. Pure. */
function fallbackStatusTree(lb: octavia.LoadBalancer): octavia.StatusTreeLoadBalancer {
  return {
    id: lb.id,
    name: lb.name,
    operating_status: lb.operating_status,
    provisioning_status: lb.provisioning_status,
    listeners: [],
  };
}

/** The project-wide Neutron reads behind member → instance resolution and the
 *  Add Member subnet-fallback picker — read by `fetchMemberSources`. */
type MemberSourceReads = Pick<DetailReads, "ports" | "allFloatingIps" | "subnets">;

/** The reads, plus whether any of them went unanswered — what keeps the query
 *  polling until they recover (`memberSourcesRefetch`). */
type MemberSources = MemberSourceReads & { readFailed: boolean };

/** Everything besides the primary `lb`, `statusTree` and `stats` reads and the
 *  member sources — bundled as ONE query since none of it has a section of its
 *  own (this file's header doc). */
type EnrichmentReads = Omit<DetailReads, "lb" | "statusTree" | "stats" | keyof MemberSourceReads>;

/** The reads, plus whether any of the ones the TREE answers from went
 *  unanswered. It rides with the data rather than rejecting the query, because
 *  the same bundle carries the Overview's VIP subnet/network names and its
 *  floating IP: failing the query outright would blank a second section over a
 *  pool read, trading one false state for another. */
type EnrichmentResult = EnrichmentReads & { treeReadFailed: boolean };

/** Exported for the enrichment test — the `treeReadFailed` rule is the part of
 *  this file with no pure form to test. */
export async function fetchEnrichment(
  id: string,
  lb: octavia.LoadBalancer,
): Promise<EnrichmentResult> {
  const log: TreeReadLog = { failed: false };
  const [listenersRes, poolsRes, fipRes, subnetRes, networkRes] =
    await Promise.allSettled([
      octavia.listListeners(id),
      octavia.listPools(id),
      lb.vip_port_id
        ? neutron.listFloatingIps({ port_id: lb.vip_port_id })
        : Promise.resolve({ floatingips: [] as neutron.FloatingIp[] }),
      lb.vip_subnet_id
        ? neutron.listSubnets({ id: lb.vip_subnet_id })
        : Promise.resolve({ subnets: [] as neutron.Subnet[] }),
      // The VIP network's name, for the Overview VIP Network link. Scoped by id
      // exactly like the subnet read above — a rejected read just degrades the
      // link label to the raw id, never blanks the field.
      lb.vip_network_id
        ? neutron.listNetworks({ id: lb.vip_network_id })
        : Promise.resolve({ networks: [] as neutron.Network[] }),
    ]);

  // The flat listener read is BOTH: a rejection degrades every listener's
  // protocol/port to a default (harmless), and it is also the list the L7
  // policy reads fan out over — without it every listener claims "No L7
  // policies". The pool read is what the unattached-pool group and every
  // pool's algorithm/health-monitor id come from. Both count.
  noteRejection(log, listenersRes);
  noteRejection(log, poolsRes);

  const pools = poolsRes.status === "fulfilled" ? poolsRes.value.pools : [];
  const listeners = listenersRes.status === "fulfilled" ? listenersRes.value.listeners : [];
  const [membersByPool, l7PoliciesByListener, healthMonitors] = await Promise.all([
    fetchMembersByPool(pools, log),
    fetchL7ByListener(listeners, log),
    fetchHealthMonitors(pools, log),
  ]);
  const l7RulesByPolicy = await fetchL7RulesByPolicy(l7PoliciesByListener, log);

  return {
    treeReadFailed: log.failed,
    listeners,
    pools,
    membersByPool,
    healthMonitors,
    l7PoliciesByListener,
    l7RulesByPolicy,
    floatingIp: fipRes.status === "fulfilled" ? (fipRes.value.floatingips[0] ?? null) : null,
    vipSubnetName:
      subnetRes.status === "fulfilled" ? (subnetRes.value.subnets[0]?.name?.trim() ?? null) : null,
    vipNetworkName:
      networkRes.status === "fulfilled"
        ? (networkRes.value.networks[0]?.name?.trim() ?? null)
        : null,
  };
}

/** How long one member-sources read serves the detail screen. */
export const MEMBER_SOURCES_STALE_MS = STALE.medium;

/** The member sources' slow refresh while every read answered — long enough
 *  to keep three project-wide reads off the load-balancer poll, short enough
 *  that a member whose instance appeared meanwhile resolves without a reload. */
export const MEMBER_SOURCES_REFRESH_MS = STALE.long;

/**
 * The member sources' poll: the settled load-balancer cadence while a read
 * failed (or the query itself rejected), so a failed read recovers on its own;
 * otherwise the slow `MEMBER_SOURCES_REFRESH_MS`. Pure and exported for unit
 * tests.
 */
export function memberSourcesRefetch(q: {
  state: { status: string; data?: { readFailed: boolean } };
}): number {
  return q.state.status === "error" || q.state.data?.readFailed
    ? POLL_SETTLED_MS
    : MEMBER_SOURCES_REFRESH_MS;
}

/**
 * The project-wide Neutron reads behind member resolution, each settled on its
 * own. None of them is a tree read, so none can set `treeReadFailed`: a
 * rejected ports or floating-IP read degrades every member to the plain-text
 * (unresolved) fallback of `resolveMemberInstanceId`, and a rejected subnet read
 * leaves the Add Member Subnet fallback picker empty while the member create
 * still proceeds via the primary derivation. `readFailed` reports that any of
 * them did. Exported for its test.
 */
export async function fetchMemberSources(): Promise<MemberSources> {
  const [portsRes, allFipRes, allSubnetsRes] = await Promise.allSettled([
    neutron.listPorts(),
    neutron.listFloatingIps(),
    neutron.listSubnets(),
  ]);
  return {
    readFailed: [portsRes, allFipRes, allSubnetsRes].some((r) => r.status === "rejected"),
    ports: portsRes.status === "fulfilled" ? (portsRes.value.ports ?? []) : [],
    allFloatingIps: allFipRes.status === "fulfilled" ? (allFipRes.value.floatingips ?? []) : [],
    subnets: allSubnetsRes.status === "fulfilled" ? (allSubnetsRes.value.subnets ?? []) : [],
  };
}

export interface UseLoadBalancerDetailResult {
  view: LoadBalancerDetailView | null;
  pageState: PageState;
  sectionStates: SectionStateMap;
  /** Page-wide — refetches the primary read AND every sub-read. Only the
   *  primary error page uses this; the listeners/stats sections retry
   *  through `retry` below. */
  refetch: () => void;
  /** One entry per section, refetching exactly the reads that section
   *  renders, never the whole detail query. `listeners` is two of them: the
   *  section draws the `/status` tree AND the enrichment hanging off it, and
   *  fails with either (see `listenersSectionState`), so its Retry has to be
   *  able to clear either failure. */
  retry: {
    listeners: () => void;
    stats: () => void;
  };
  /** Re-read the project-wide member sources — called when the Add/Edit Member
   *  dialog opens, so its subnet derivation sees an instance created since. */
  refreshMemberSources: () => void;
}

/** Derive a sub-read's SectionState from its own query — mirrors the pattern
 *  used by the k8s nodegroups read and the other independently queried sections. */
function subSectionState(q: {
  isError: boolean;
  isLoading: boolean;
  isFetching: boolean;
}): SectionState {
  if (q.isError) return "error";
  if (q.isLoading && q.isFetching) return "loading";
  return "ready";
}

/**
 * The Listeners section's state, which is NOT `subSectionState(statusQuery)`.
 *
 * The section renders the tree, and the tree's rows come from BOTH reads: the
 * `/status` call gives the listener and pool skeleton, the enrichment call
 * gives the pools, members, health monitors and L7 policies hanging off it.
 * Deriving the state from `/status` alone would mean that in the window where
 * the status tree has landed and the enrichment has not, the section reports
 * "ready" and the tree states facts nobody knows yet — "No L7 policies: all
 * traffic on this listener goes to the default pool.", "No pools yet.", "No
 * members yet.", "No health monitor" — for every node. An empty state is a
 * definitive answer; a read in flight has not got one.
 *
 * `data === undefined` rather than a `isLoading`/`isFetching` pair, for two
 * reasons at opposite ends. `enrichmentQuery` is `enabled`-gated on the primary
 * read, so for the frame after that resolves it is `pending` with
 * `fetchStatus: "idle"` — which `subSectionState` reports as "ready", the exact
 * trap `use-database-configuration-detail.ts` documents. And on a POLL
 * refetch `data` is present-but-stale, so the section stays "ready" instead of
 * flickering to a skeleton every five seconds through a transition.
 *
 * A tree read that went UNANSWERED reaches the same false certainty by a
 * different route. `fetchEnrichment` settles every read on its own and
 * substitutes `[]` for the ones that rejected — so a 500 on
 * `/pools/{id}/members` would render "No members yet.", a 500 on `/l7policies`
 * would render "No L7 policies: all traffic on this listener goes to the
 * default pool.", and the flat `/listeners` failing takes the L7 policies of
 * EVERY listener with it, since that list is what those reads fan out over. An
 * operator cannot tell those apart from the truth. `treeReadFailed` is the
 * fan-out reporting that it answered for Octavia rather than from it, and the
 * section says "couldn't load" instead.
 *
 * It fails the SECTION, not the page, and `retry.listeners` refetches BOTH
 * queries — the section renders both reads, so its Retry has to be able to
 * clear either failure. An attribute-only degradation (a member's owning
 * instance, the VIP subnet's name) is still swallowed, and so is a 404: there
 * the empty answer is true.
 *
 * The `isError && !hasData` clause is the same rule for a hard rejection of the
 * whole query. `!hasData` matters for the reason the loading clause gates on
 * `data` rather than `isFetching`: there, `data` is present-but-stale and the
 * tree it drew is still the whole truth.
 *
 * `treeReadFailed` carries NO such clause, deliberately. It rides with the
 * data, so a flagged poll tick has already replaced the complete arrays with
 * the substituted empty ones — "keeping" the tree would mean rendering the
 * false claims this whole expression exists to stop, and holding the previous
 * complete result instead would leave a silently frozen tree the day the read
 * stops recovering. One lost tick therefore costs the section until the next
 * one. That is also what the section ALREADY does for the other read it
 * renders: a 503 on a `/status` poll sets `statusQuery.isError` over live data
 * and errors the section on the same tick. Note the query-level `retry: 1`
 * does not soften this — `fetchEnrichment` RESOLVES with the flag, so there is
 * no rejection for TanStack to retry.
 *
 * Pure and exported for unit tests.
 */
export function listenersSectionState(args: {
  status: { isError: boolean; isLoading: boolean; isFetching: boolean };
  enrichment: { isError: boolean; hasData: boolean; treeReadFailed: boolean };
  /** The primary read has produced a load balancer, so enrichment can run. */
  enrichmentExpected: boolean;
}): SectionState {
  if (args.status.isError) return "error";
  if (args.enrichmentExpected && args.enrichment.treeReadFailed) return "error";
  if (args.enrichmentExpected && args.enrichment.isError && !args.enrichment.hasData) {
    return "error";
  }
  const enrichmentUnsettled =
    args.enrichmentExpected && !args.enrichment.hasData && !args.enrichment.isError;
  if (subSectionState(args.status) === "loading" || enrichmentUnsettled) return "loading";
  return "ready";
}

/**
 * Drives the Load Balancer detail screen. The primary read, the
 * `/status` read (backs the "listeners" section) and the `/stats` read (backs
 * the "stats" section) are INDEPENDENT queries: each section's loading
 * skeleton is reachable on its own timing, and each section's Retry refetches
 * only the read that failed. The enrichment reads (listeners/pools/members/
 * health-monitors/l7/VIP name) stay bundled in their own query — none of them
 * has a section of its own, and a rejected piece that only degrades the
 * attribute it carries is still swallowed. The project-wide member sources
 * (ports, floating IPs, subnets) are a further query on a slow refresh of its
 * own, faster only while one of its reads has failed.
 *
 * The Listeners section's state is the one exception, and it is not a section
 * of its own for the enrichment: the section RENDERS what both reads produce,
 * so it stays on its skeleton until both have landed, fails when the status
 * read fails or a tree read went unanswered, and retries both. See
 * `listenersSectionState`.
 */
export function useLoadBalancerDetail(id: string): UseLoadBalancerDetailResult {
  const { projectId, region } = useScope();
  const enabled = projectId != null && Boolean(id);

  const lbQuery = useQuery({
    queryKey: qk.loadBalancerDetail.detail(projectId, region, id),
    enabled,
    refetchInterval: (q) => {
      const data = q.state.data as { lb?: octavia.LoadBalancer } | undefined;
      return pollInterval(data?.lb?.provisioning_status);
    },
    queryFn: async (): Promise<{ notFound?: true; lb?: octavia.LoadBalancer }> => {
      try {
        return { lb: (await octavia.getLoadBalancer(id)).loadbalancer };
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return { notFound: true };
        throw err;
      }
    },
  });

  const lb = lbQuery.data?.lb;

  // `statusTree.provisioning_status` (not `lb`'s own field) is what
  // the VIEW actually renders (assembleLoadBalancerDetailView reads `tree`,
  // see that file) and what drives the visible polling banner. `lbQuery`
  // settles on its own 5s poll, independently of `statusQuery` — if a shared
  // "polling" flag were derived from `lb` alone, the primary settling first
  // would kill status/stats/enrichment's refetchInterval before the read that
  // actually backs the banner ever caught up, leaving it stuck showing a
  // stale PENDING_* forever. `statusQuery` below is self-sufficient (reads
  // its own cached data, exactly like `lbQuery` does for itself); everything
  // else polls while EITHER signal still looks in-progress, so the primary
  // read settling first never stops status/stats/enrichment from finishing
  // their own catch-up.
  const statusQuery = useQuery({
    queryKey: qk.loadBalancerDetail.status(projectId, region, id),
    enabled,
    refetchInterval: (q) => {
      const data = q.state.data as { statuses?: { loadbalancer?: octavia.StatusTreeLoadBalancer } } | undefined;
      return pollInterval(data?.statuses?.loadbalancer?.provisioning_status);
    },
    queryFn: () => octavia.getLoadBalancerStatus(id),
  });

  const polling =
    isProgress(lb?.provisioning_status) ||
    isProgress(statusQuery.data?.statuses.loadbalancer.provisioning_status);

  const statsQuery = useQuery({
    queryKey: qk.loadBalancerDetail.stats(projectId, region, id),
    enabled,
    refetchInterval: polling ? POLL_TRANSITION_MS : POLL_SETTLED_MS,
    queryFn: () => octavia.getLoadBalancerStats(id),
  });

  // Genuinely dependent on the primary read: needs `lb.vip_port_id` /
  // `lb.vip_subnet_id` to fire its VIP-name/floating-IP lookups.
  const enrichmentQuery = useQuery({
    queryKey: qk.loadBalancerDetail.enrichment(projectId, region, id),
    enabled: enabled && lbQuery.isSuccess && lb != null,
    refetchInterval: polling ? POLL_TRANSITION_MS : POLL_SETTLED_MS,
    queryFn: () => fetchEnrichment(id, lb!),
  });

  // Not tied to this load balancer: the reads are project-wide, so every detail
  // page in the project shares one entry. Gated on the primary read like the
  // enrichment, so a missing load balancer never issues them.
  const memberSourcesQuery = useQuery({
    queryKey: qk.lbMemberSources.scoped(projectId, region),
    enabled: enabled && lbQuery.isSuccess && lb != null,
    staleTime: MEMBER_SOURCES_STALE_MS,
    refetchInterval: memberSourcesRefetch,
    queryFn: fetchMemberSources,
  });

  const refetchMemberSources = memberSourcesQuery.refetch;
  const refreshMemberSources = useCallback(() => {
    void refetchMemberSources();
  }, [refetchMemberSources]);

  const view = useMemo(() => {
    if (!lb) return null;
    const reads: DetailReads = {
      lb,
      statusTree: statusQuery.data?.statuses.loadbalancer ?? fallbackStatusTree(lb),
      stats: statsQuery.data?.stats ?? null,
      listeners: enrichmentQuery.data?.listeners ?? [],
      pools: enrichmentQuery.data?.pools ?? [],
      membersByPool: enrichmentQuery.data?.membersByPool ?? {},
      healthMonitors: enrichmentQuery.data?.healthMonitors ?? [],
      l7PoliciesByListener: enrichmentQuery.data?.l7PoliciesByListener ?? {},
      l7RulesByPolicy: enrichmentQuery.data?.l7RulesByPolicy ?? {},
      floatingIp: enrichmentQuery.data?.floatingIp ?? null,
      vipSubnetName: enrichmentQuery.data?.vipSubnetName ?? null,
      vipNetworkName: enrichmentQuery.data?.vipNetworkName ?? null,
      ports: memberSourcesQuery.data?.ports ?? [],
      allFloatingIps: memberSourcesQuery.data?.allFloatingIps ?? [],
      subnets: memberSourcesQuery.data?.subnets ?? [],
    };
    return assembleLoadBalancerDetailView(reads);
  }, [lb, statusQuery.data, statsQuery.data, enrichmentQuery.data, memberSourcesQuery.data]);

  const isNotFound = lbQuery.isSuccess && lbQuery.data?.notFound === true;
  const pageState: PageState = !enabled
    ? "loading"
    : lbQuery.isLoading || lbQuery.isPending
      ? "loading"
      : isNotFound
        ? "not-found"
        : lbQuery.isError
          ? "error"
          : "ready";

  // The tree draws members from both the enrichment and the member sources, so
  // the section waits for the member sources too, rather than drawing members
  // unresolved and re-drawing them a moment later.
  const enrichmentHasData =
    enrichmentQuery.data !== undefined &&
    (memberSourcesQuery.data !== undefined || memberSourcesQuery.isError);
  const enrichmentTreeFailed = enrichmentQuery.data?.treeReadFailed === true;
  const enrichmentExpected = enabled && lb != null;
  const sectionStates = useMemo<SectionStateMap>(
    () => ({
      listeners: listenersSectionState({
        status: statusQuery,
        enrichment: {
          isError: enrichmentQuery.isError,
          hasData: enrichmentHasData,
          treeReadFailed: enrichmentTreeFailed,
        },
        enrichmentExpected,
      }),
      stats: subSectionState(statsQuery),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberate: the memo reads only these query FIELDS, and depending on the query OBJECT would rebuild it on every render
    [
      statusQuery.isError, statusQuery.isLoading, statusQuery.isFetching,
      statsQuery.isError, statsQuery.isLoading, statsQuery.isFetching,
      enrichmentQuery.isError, enrichmentHasData, enrichmentTreeFailed, enrichmentExpected,
    ],
  );

  return {
    view,
    pageState,
    sectionStates,
    refetch: () => {
      void lbQuery.refetch();
      void statusQuery.refetch();
      void statsQuery.refetch();
      void enrichmentQuery.refetch();
      void memberSourcesQuery.refetch();
    },
    retry: {
      listeners: () => {
        void statusQuery.refetch();
        void enrichmentQuery.refetch();
        void memberSourcesQuery.refetch();
      },
      stats: () => void statsQuery.refetch(),
    },
    refreshMemberSources,
  };
}
