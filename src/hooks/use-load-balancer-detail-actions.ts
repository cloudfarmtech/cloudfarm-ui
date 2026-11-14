"use client";

/**
 * use-load-balancer-detail-actions.ts — maps every Load Balancer detail-page
 * dialog/action submit to its Octavia call as a TRACKED sonner operation
 * (pending → accepted | error), mirroring use-router-detail-actions.ts.
 *
 * Transport: all writes go DIRECT to Octavia via the proxy + X-Auth-Token.
 * Every mutation invalidates the load-balancer-detail query (re-polls the
 * status tree) and the load-balancers list prefix.
 *
 * Settle model: EVERY write here is accept-and-return. Octavia answers each one
 * by putting the load balancer into PENDING_UPDATE (and locking it — any further
 * mutation 409s) while the driver reconciles; nothing in the response says the
 * change took effect. So every operation ends at acceptance with a state-report
 * title (`Listener “db-tcp” is being deleted`), and the detail page's own status
 * tree — which these mutations invalidate — carries the reconciliation. None of
 * them polls: a toast never claims what Octavia has not confirmed.
 *
 * TERMINATED_HTTPS listener TLS and pool re-encryption TLS are carried through
 * `listenerTlsPatch`/`poolTlsPatch` below. Create and update use OPPOSITE
 * clearing semantics for a blank field — see those functions' doc comments —
 * the same contract `connection_limit` and the timeout fields already follow.
 */

import { useCallback } from "react";
import { useRouter } from "next/navigation";
import type { QueryKey } from "@tanstack/react-query";

import * as octavia from "@/lib/openstack/octavia";
import {
  useTrackedMutation,
  opTitle,
  propertyTitle,
  stateReportTitle,
  propertyStateReportTitle,
  VERBS,
  type Verb,
} from "@/lib/notifications";
import { useLoadBalancerActions } from "@/hooks/use-load-balancer-actions";
import type { LoadBalancerDetailView } from "@/app/[type]/[id]/_components/load-balancers-detail-view";
import { qk } from "@/lib/query-keys";

/** No `enable`/`disable` verbs exist in the shared VERBS lexicon; local
 *  conjugations for the rule admin-state toggle (opTitle accepts any Verb). */
export const ENABLE: Verb = { base: "enable", gerund: "Enabling", past: "Enabled" };
export const DISABLE: Verb = { base: "disable", gerund: "Disabling", past: "Disabled" };

/* ------------------------------ submit payloads --------------------------- */

export interface EditLoadBalancerValues {
  name: string;
  description: string;
  adminStateUp: boolean;
}

export interface ListenerValues {
  name: string;
  protocol: octavia.Listener["protocol"];
  port: number;
  connectionLimit: number | null;
  /** Source-IP allow-list, parsed from the dialog's textarea. Empty = allow-all. */
  allowedCidrs: string[];
  /** Listener tuning, in ms. `null` clears back to Octavia's configured
   *  default, exactly as `connectionLimit` does. */
  timeoutClientData: number | null;
  timeoutTcpInspect: number | null;
  timeoutMemberConnect: number | null;
  timeoutMemberData: number | null;
  adminStateUp: boolean;
  /** `null` when the listener is not TERMINATED_HTTPS — TLS has nothing to
   *  configure. Non-null even for HTTP/TCP forms would be a dialog bug. */
  tls: {
    defaultCertificateRef: string;
    sniCertificateRefs: string[];
    clientAuthentication: octavia.ClientAuthentication;
    clientCaRef: string;
    crlRef: string;
    tlsCiphers: string;
    tlsVersions: octavia.TlsVersion[];
    alpnProtocols: string[];
  } | null;
}

export interface PoolValues {
  name: string;
  protocol: octavia.Pool["protocol"];
  algorithm: octavia.Pool["lb_algorithm"];
  sessionPersistence: string | null;
  /** Required by Octavia when sessionPersistence === "APP_COOKIE"; ignored otherwise. */
  cookieName: string;
  adminStateUp: boolean;
  /** `null` when the pool's protocol cannot re-encrypt to its members. */
  tls: {
    enabled: boolean;
    certificateRef: string;
    caRef: string;
    crlRef: string;
    tlsCiphers: string;
    tlsVersions: octavia.TlsVersion[];
    alpnProtocols: string[];
  } | null;
}

export interface MemberValues {
  name: string;
  address: string;
  port: number;
  weight: number;
  backup: boolean;
  adminStateUp: boolean;
  /**
   * The subnet the address lives on, resolved by the dialog from the project's
   * ports. Create-only and omitted when it could not be resolved to exactly one
   * — `editMember` never forwards it (Octavia's MemberPUT rejects it).
   */
  subnetId?: string;
}

export interface HealthMonitorValues {
  /** Octavia accepts a name here; without one the tree has only a UUID to
   *  render, in the row title and in every action's accessible name. */
  name?: string;
  type: octavia.HealthMonitor["type"];
  delay: number;
  timeout: number;
  maxRetries: number;
  /** Consecutive failures before a member leaves rotation. Octavia defaults it
   *  to 3; the field exposes the one number that decides how fast traffic
   *  stops reaching a sick backend. */
  maxRetriesDown?: number;
  httpMethod?: string;
  urlPath?: string;
  expectedCodes?: string;
}

export interface L7PolicyValues {
  name: string;
  action: octavia.L7Policy["action"];
  position: number;
  redirectPoolId?: string;
  redirectUrl?: string;
  redirectHttpCode?: number;
}

/** Admin state is deliberately NOT here — a form that can disable a rule and
 *  a row action that can disable a rule would be two answers to one concept;
 *  the row action wins. */
export interface L7RuleValues {
  type: octavia.L7Rule["type"];
  compareType: octavia.L7Rule["compare_type"];
  value: string;
  key?: string;
  invert: boolean;
}

/**
 * The TLS half of a listener PUT.
 *
 * UPDATE semantics differ from create on purpose: a field the operator cleared
 * is sent as `null` (or `[]`), never omitted. Omitting it would leave the old
 * certificate attached — a rotation that reports success and changes nothing.
 * `connection_limit` and the four timeouts already follow this contract.
 */
export function listenerTlsPatch(tls: ListenerValues["tls"]): octavia.ListenerTlsFields {
  if (!tls) return {};
  const orNull = (s: string) => (s.trim() ? s.trim() : null);
  return {
    default_tls_container_ref: orNull(tls.defaultCertificateRef),
    sni_container_refs: tls.sniCertificateRefs.map((r) => r.trim()).filter(Boolean),
    client_authentication: tls.clientAuthentication,
    client_ca_tls_container_ref: orNull(tls.clientCaRef),
    client_crl_container_ref: orNull(tls.crlRef),
    tls_ciphers: orNull(tls.tlsCiphers),
    tls_versions: tls.tlsVersions,
    alpn_protocols: tls.alpnProtocols,
  };
}

/** Turning re-encryption off clears its refs in the same call — a pool left
 *  holding a certificate it no longer uses is a rotation trap. */
export function poolTlsPatch(tls: PoolValues["tls"]): octavia.PoolTlsFields {
  if (!tls) return {};
  if (!tls.enabled) {
    return {
      tls_enabled: false,
      tls_container_ref: null,
      ca_tls_container_ref: null,
      crl_container_ref: null,
    };
  }
  const orNull = (s: string) => (s.trim() ? s.trim() : null);
  return {
    tls_enabled: true,
    tls_container_ref: orNull(tls.certificateRef),
    ca_tls_container_ref: orNull(tls.caRef),
    crl_container_ref: orNull(tls.crlRef),
    tls_ciphers: orNull(tls.tlsCiphers),
    tls_versions: tls.tlsVersions,
    alpn_protocols: tls.alpnProtocols,
  };
}

/** Create has nothing to clear, so a null (or an empty list — Octavia 400s on
 *  an explicit empty `tls_versions`, `octavia/common/validate.py:478`) means
 *  "leave it to Octavia". */
function dropNulls<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(o).filter(([, v]) => v !== null && !(Array.isArray(v) && v.length === 0)),
  ) as Partial<T>;
}

const INVALIDATE = (id: string): QueryKey[] => [
  qk.loadBalancerDetail.all,
  [...qk.loadBalancerDetail.all, id],
  qk.loadBalancers.lists,
];

/* ---------------------------------- hook ---------------------------------- */

export interface UseLoadBalancerDetailActionsResult {
  editLoadBalancer: (v: EditLoadBalancerValues) => void;
  editTags: (tags: string[]) => void;
  deleteLoadBalancer: () => Promise<void>;
  addListener: (v: ListenerValues) => Promise<unknown>;
  editListener: (row: { id: string; name: string }, v: ListenerValues) => Promise<unknown>;
  deleteListener: (row: { id: string; name: string }) => void;
  /** `listener.defaultPoolId` decides whether the new pool claims the
   *  listener's default slot or is created detached — Octavia 409s the former
   *  when the slot is taken. */
  addPool: (listener: { id: string; name: string; defaultPoolId?: string | null }, v: PoolValues) => Promise<unknown>;
  editPool: (row: { id: string; name: string }, v: PoolValues) => Promise<unknown>;
  deletePool: (row: { id: string; name: string }) => void;
  addMember: (pool: { id: string; name: string }, v: MemberValues) => Promise<unknown>;
  editMember: (pool: { id: string }, row: { id: string; name: string }, v: MemberValues) => Promise<unknown>;
  deleteMember: (pool: { id: string }, row: { id: string; name: string }) => void;
  addHealthMonitor: (pool: { id: string; name: string }, v: HealthMonitorValues) => Promise<unknown>;
  editHealthMonitor: (row: { id: string }, v: HealthMonitorValues) => Promise<unknown>;
  deleteHealthMonitor: (row: { id: string; name: string }) => void;
  addL7Policy: (listener: { id: string; name: string }, v: L7PolicyValues) => Promise<unknown>;
  editL7Policy: (row: { id: string; name: string }, v: L7PolicyValues) => Promise<unknown>;
  deleteL7Policy: (row: { id: string; name: string }) => void;
  addL7Rule: (policy: { id: string; name: string }, v: L7RuleValues) => Promise<unknown>;
  editL7Rule: (policy: { id: string; name: string }, row: { id: string; sentence: string }, v: L7RuleValues) => Promise<unknown>;
  deleteL7Rule: (policy: { id: string; name: string }, row: { id: string; sentence: string }) => void;
  /** The row-action toggle, never a form field (see L7RuleValues). */
  toggleL7RuleAdminState: (
    policy: { id: string; name: string },
    row: { id: string; sentence: string },
    adminStateUp: boolean,
  ) => void;
  failover: () => void;
  /**
   * True from the moment the operator confirms "Fail over" until that
   * specific mutation resolves or rejects — a client-side pending flag, NOT
   * derived from `provisioningStatus` (which only reflects Octavia's
   * PENDING_UPDATE once the invalidation-triggered refetch lands). Drives
   * the header status chip's "Failing over…" override.
   */
  isFailoverPending: boolean;
}

export function useLoadBalancerDetailActions(
  view: LoadBalancerDetailView,
): UseLoadBalancerDetailActionsResult {
  const router = useRouter();
  const { deleteMany } = useLoadBalancerActions();
  const lbId = view.id;
  const lbName = view.name;
  const invalidateKeys = INVALIDATE(lbId);
  // A member mutation also refreshes the project-wide reads members are
  // resolved against (`useLoadBalancerDetail`'s member sources).
  const memberInvalidateKeys: QueryKey[] = [...invalidateKeys, qk.lbMemberSources.all];

  /* ---- Edit load balancer (PUT /loadbalancers/{id}) ---- */
  const editLbMut = useTrackedMutation<unknown, EditLoadBalancerValues>({
    mutationFn: (v) =>
      octavia.updateLoadBalancer(lbId, {
        name: v.name.trim(),
        description: v.description,
        admin_state_up: v.adminStateUp,
      }),
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.edit, type: "load-balancers", name: lbName }),
      success: () => stateReportTitle(VERBS.edit, { type: "load-balancers", name: lbName }),
      failure: () => opTitle("error", { verb: VERBS.edit, type: "load-balancers", name: lbName }),
    },
    terminal: "accepted",
    resource: { type: "load-balancers", id: lbId, name: lbName },
    invalidateKeys,
    retry: true,
  });

  /* ---- Edit tags (PUT /loadbalancers/{id}, tags in the same body — Octavia
     has no separate tags sub-resource) ---- */
  const editTagsMut = useTrackedMutation<unknown, string[]>({
    mutationFn: (tags) => octavia.updateLoadBalancer(lbId, { tags }),
    messages: {
      pending: () => propertyTitle("pending", { verb: VERBS.edit, property: "Tags", type: "load-balancers", name: lbName }),
      success: () => propertyStateReportTitle(VERBS.edit, { property: "Tags", type: "load-balancers", name: lbName }),
      failure: () => propertyTitle("error", { verb: VERBS.edit, property: "Tags", type: "load-balancers", name: lbName }),
    },
    terminal: "accepted",
    resource: { type: "load-balancers", id: lbId, name: lbName },
    invalidateKeys,
    retry: true,
  });

  /* ---- Delete load balancer (reuse the LIST runner + navigate) ----
     Mirrors use-network-detail-actions.ts's deleteNetwork: the same tracked
     LIST-delete runner (`useLoadBalancerActions().deleteMany`) drives a single
     pending → success | error toast, and the redirect only fires on a "done"
     outcome — a failed cascade (Octavia's 409 on an in-flight LB is the
     realistic rejection) leaves the operator on the page with the surfaced
     error toast, not a silent swallow. */
  const deleteLoadBalancer = useCallback(async () => {
    const results = await deleteMany([{ id: lbId, name: lbName }]);
    if (results[0]?.outcome === "done") {
      router.push("/load-balancers");
    }
  }, [deleteMany, lbId, lbName, router]);

  /* ---- Listener ---- */
  const addListenerMut = useTrackedMutation<unknown, ListenerValues>({
    mutationFn: (v) =>
      octavia.createListener({
        name: v.name.trim(),
        protocol: v.protocol,
        protocol_port: v.port,
        loadbalancer_id: lbId,
        connection_limit: v.connectionLimit ?? undefined,
        // Create: an empty list already IS the Octavia default (allow-all), so
        // the key is simply omitted rather than sent as `[]`.
        allowed_cidrs: v.allowedCidrs.length > 0 ? v.allowedCidrs : undefined,
        // Same rule for the timeouts: an unset field means "whatever
        // Octavia's configured default is", which is what omitting the key asks for.
        timeout_client_data: v.timeoutClientData ?? undefined,
        timeout_tcp_inspect: v.timeoutTcpInspect ?? undefined,
        timeout_member_connect: v.timeoutMemberConnect ?? undefined,
        timeout_member_data: v.timeoutMemberData ?? undefined,
        // Create: blanks are omitted, not sent as null/[] — see dropNulls.
        ...dropNulls(listenerTlsPatch(v.tls)),
      }),
    messages: {
      pending: (v) => opTitle("pending", { verb: VERBS.add, type: "Listener", name: v.name }),
      success: (_d, v) => stateReportTitle(VERBS.add, { type: "Listener", name: v.name }),
      failure: (_e, v) => opTitle("error", { verb: VERBS.add, type: "Listener", name: v.name }),
    },
    terminal: "accepted",
    resource: { type: "load-balancers", id: lbId, name: lbName },
    invalidateKeys,
    retry: true,
  });
  const editListenerMut = useTrackedMutation<unknown, { id: string; name: string; v: ListenerValues }>({
    mutationFn: ({ id, v }) =>
      octavia.updateListener(id, {
        name: v.name.trim(),
        connection_limit: v.connectionLimit,
        // Edit: PUT is a partial update — an omitted key leaves the existing
        // value alone (see connection_limit above, which is always sent so a
        // clear-to-null takes effect). allowed_cidrs must follow the same
        // rule: always send the array, including `[]`, so clearing the field
        // in the dialog actually removes the restriction instead of being a
        // silent no-op.
        allowed_cidrs: v.allowedCidrs,
        // The timeouts follow connection_limit for the same reason: always
        // sent, so emptying one resets it to Octavia's configured default instead
        // of silently keeping the old value.
        timeout_client_data: v.timeoutClientData,
        timeout_tcp_inspect: v.timeoutTcpInspect,
        timeout_member_connect: v.timeoutMemberConnect,
        timeout_member_data: v.timeoutMemberData,
        admin_state_up: v.adminStateUp,
        // Edit: a cleared field is sent as null/[] so it actually clears.
        ...listenerTlsPatch(v.tls),
      }),
    messages: {
      pending: ({ name }) => opTitle("pending", { verb: VERBS.edit, type: "Listener", name }),
      success: (_d, { name }) => stateReportTitle(VERBS.edit, { type: "Listener", name }),
      failure: (_e, { name }) => opTitle("error", { verb: VERBS.edit, type: "Listener", name }),
    },
    terminal: "accepted",
    resource: { type: "load-balancers", id: lbId, name: lbName },
    invalidateKeys,
    retry: true,
  });
  const deleteListenerMut = useTrackedMutation<unknown, { id: string; name: string }>({
    mutationFn: ({ id }) => octavia.deleteListener(id),
    messages: {
      pending: ({ name }) => opTitle("pending", { verb: VERBS.delete, type: "Listener", name }),
      success: (_d, { name }) => stateReportTitle(VERBS.delete, { type: "Listener", name }),
      failure: (_e, { name }) => opTitle("error", { verb: VERBS.delete, type: "Listener", name }),
    },
    terminal: "accepted",
    resource: { type: "load-balancers", id: lbId, name: lbName },
    invalidateKeys,
    retry: true,
  });

  /* ---- Pool.
     Sending `listener_id` asks Octavia to make this the listener's
     default_pool, which it refuses with 409 "This listener already has a
     default pool" — so passing it unconditionally would let Add pool succeed
     only on a listener that has none.
     Sending only `loadbalancer_id` creates a pool attached to no listener,
     which is exactly what an L7 REDIRECT_TO_POOL target is. So: claim the
     default slot when it is free, otherwise create the shared pool. The
     detail view surfaces detached pools in their own group, so the result is
     never invisible. ---- */
  const addPoolMut = useTrackedMutation<unknown, { listenerId: string; listenerHasDefaultPool?: boolean; v: PoolValues }>({
    mutationFn: ({ listenerId, listenerHasDefaultPool, v }) =>
      octavia.createPool({
        name: v.name.trim(),
        protocol: v.protocol,
        lb_algorithm: v.algorithm,
        loadbalancer_id: lbId,
        ...(listenerHasDefaultPool ? {} : { listener_id: listenerId }),
        session_persistence: v.sessionPersistence
          ? {
              type: v.sessionPersistence,
              cookie_name: v.sessionPersistence === "APP_COOKIE" ? v.cookieName : undefined,
            }
          : null,
        // Create: blanks are omitted, not sent as null/[] — see dropNulls.
        ...dropNulls(poolTlsPatch(v.tls)),
      }),
    messages: {
      pending: ({ v }) => opTitle("pending", { verb: VERBS.add, type: "Pool", name: v.name }),
      success: (_d, { v }) => stateReportTitle(VERBS.add, { type: "Pool", name: v.name }),
      failure: (_e, { v }) => opTitle("error", { verb: VERBS.add, type: "Pool", name: v.name }),
    },
    terminal: "accepted",
    resource: { type: "load-balancers", id: lbId, name: lbName },
    invalidateKeys,
    retry: true,
  });
  const editPoolMut = useTrackedMutation<unknown, { id: string; name: string; v: PoolValues }>({
    mutationFn: ({ id, v }) =>
      octavia.updatePool(id, {
        name: v.name.trim(),
        // Octavia's PoolPUT schema accepts `lb_algorithm` and rejects
        // `protocol` — which is why the dialog disables one and not the other.
        // Sending it keeps the algorithm select effective: omitting it would let
        // the operator pick a new one, see a success toast, and keep the old one.
        lb_algorithm: v.algorithm,
        session_persistence: v.sessionPersistence
          ? {
              type: v.sessionPersistence,
              cookie_name: v.sessionPersistence === "APP_COOKIE" ? v.cookieName : undefined,
            }
          : null,
        admin_state_up: v.adminStateUp,
        // Edit: a cleared field is sent as null/[] so it actually clears.
        ...poolTlsPatch(v.tls),
      }),
    messages: {
      pending: ({ name }) => opTitle("pending", { verb: VERBS.edit, type: "Pool", name }),
      success: (_d, { name }) => stateReportTitle(VERBS.edit, { type: "Pool", name }),
      failure: (_e, { name }) => opTitle("error", { verb: VERBS.edit, type: "Pool", name }),
    },
    terminal: "accepted",
    resource: { type: "load-balancers", id: lbId, name: lbName },
    invalidateKeys,
    retry: true,
  });
  const deletePoolMut = useTrackedMutation<unknown, { id: string; name: string }>({
    mutationFn: ({ id }) => octavia.deletePool(id),
    messages: {
      pending: ({ name }) => opTitle("pending", { verb: VERBS.delete, type: "Pool", name }),
      success: (_d, { name }) => stateReportTitle(VERBS.delete, { type: "Pool", name }),
      failure: (_e, { name }) => opTitle("error", { verb: VERBS.delete, type: "Pool", name }),
    },
    terminal: "accepted",
    resource: { type: "load-balancers", id: lbId, name: lbName },
    invalidateKeys,
    retry: true,
  });

  /* ---- Member ---- */
  const addMemberMut = useTrackedMutation<unknown, { poolId: string; v: MemberValues }>({
    mutationFn: ({ poolId, v }) =>
      octavia.createMember(poolId, {
        name: v.name.trim(),
        address: v.address.trim(),
        protocol_port: v.port,
        weight: v.weight,
        backup: v.backup,
        // Sent whenever the dialog resolved it — including for a member already
        // inside the VIP subnet, where it is a no-op that still spares the OVN
        // driver its guess-path (see _lib/lb-member-subnet.ts).
        ...(v.subnetId ? { subnet_id: v.subnetId } : {}),
      }),
    messages: {
      pending: ({ v }) => opTitle("pending", { verb: VERBS.add, type: "Member", name: v.name }),
      success: (_d, { v }) => stateReportTitle(VERBS.add, { type: "Member", name: v.name }),
      failure: (_e, { v }) => opTitle("error", { verb: VERBS.add, type: "Member", name: v.name }),
    },
    terminal: "accepted",
    resource: { type: "load-balancers", id: lbId, name: lbName },
    invalidateKeys: memberInvalidateKeys,
    retry: true,
  });
  const editMemberMut = useTrackedMutation<
    unknown,
    { poolId: string; id: string; name: string; v: MemberValues }
  >({
    mutationFn: ({ poolId, id, v }) =>
      octavia.updateMember(poolId, id, {
        name: v.name.trim(),
        weight: v.weight,
        backup: v.backup,
        admin_state_up: v.adminStateUp,
      }),
    messages: {
      pending: ({ name }) => opTitle("pending", { verb: VERBS.edit, type: "Member", name }),
      success: (_d, { name }) => stateReportTitle(VERBS.edit, { type: "Member", name }),
      failure: (_e, { name }) => opTitle("error", { verb: VERBS.edit, type: "Member", name }),
    },
    terminal: "accepted",
    resource: { type: "load-balancers", id: lbId, name: lbName },
    invalidateKeys: memberInvalidateKeys,
    retry: true,
  });
  const deleteMemberMut = useTrackedMutation<unknown, { poolId: string; id: string; name: string }>({
    mutationFn: ({ poolId, id }) => octavia.deleteMember(poolId, id),
    messages: {
      pending: ({ name }) => opTitle("pending", { verb: VERBS.delete, type: "Member", name }),
      success: (_d, { name }) => stateReportTitle(VERBS.delete, { type: "Member", name }),
      failure: (_e, { name }) => opTitle("error", { verb: VERBS.delete, type: "Member", name }),
    },
    terminal: "accepted",
    resource: { type: "load-balancers", id: lbId, name: lbName },
    invalidateKeys: memberInvalidateKeys,
    retry: true,
  });

  /* ---- Health monitor ---- */
  const addHmMut = useTrackedMutation<unknown, { poolId: string; poolName: string; v: HealthMonitorValues }>({
    mutationFn: ({ poolId, v }) =>
      octavia.createHealthMonitor({
        ...(v.name?.trim() ? { name: v.name.trim() } : {}),
        type: v.type,
        delay: v.delay,
        timeout: v.timeout,
        max_retries: v.maxRetries,
        ...(v.maxRetriesDown != null ? { max_retries_down: v.maxRetriesDown } : {}),
        pool_id: poolId,
        http_method: v.httpMethod,
        url_path: v.urlPath,
        expected_codes: v.expectedCodes,
      }),
    messages: {
      pending: ({ poolName }) => opTitle("pending", { verb: VERBS.add, type: "Health Monitor", name: poolName }),
      success: (_d, { poolName }) => stateReportTitle(VERBS.add, { type: "Health Monitor", name: poolName }),
      failure: (_e, { poolName }) => opTitle("error", { verb: VERBS.add, type: "Health Monitor", name: poolName }),
    },
    terminal: "accepted",
    resource: { type: "load-balancers", id: lbId, name: lbName },
    invalidateKeys,
    retry: true,
  });
  const editHmMut = useTrackedMutation<unknown, { id: string; v: HealthMonitorValues }>({
    mutationFn: ({ id, v }) =>
      octavia.updateHealthMonitor(id, {
        name: v.name?.trim() ?? "",
        delay: v.delay,
        timeout: v.timeout,
        max_retries: v.maxRetries,
        ...(v.maxRetriesDown != null ? { max_retries_down: v.maxRetriesDown } : {}),
        http_method: v.httpMethod,
        url_path: v.urlPath,
        expected_codes: v.expectedCodes,
      }),
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.edit, type: "Health Monitor" }),
      success: () => stateReportTitle(VERBS.edit, { type: "Health Monitor" }),
      failure: () => opTitle("error", { verb: VERBS.edit, type: "Health Monitor" }),
    },
    terminal: "accepted",
    resource: { type: "load-balancers", id: lbId, name: lbName },
    invalidateKeys,
    retry: true,
  });
  const deleteHmMut = useTrackedMutation<unknown, { id: string; name: string }>({
    mutationFn: ({ id }) => octavia.deleteHealthMonitor(id),
    messages: {
      pending: ({ name }) => opTitle("pending", { verb: VERBS.delete, type: "Health Monitor", name }),
      success: (_d, { name }) => stateReportTitle(VERBS.delete, { type: "Health Monitor", name }),
      failure: (_e, { name }) => opTitle("error", { verb: VERBS.delete, type: "Health Monitor", name }),
    },
    terminal: "accepted",
    resource: { type: "load-balancers", id: lbId, name: lbName },
    invalidateKeys,
    retry: true,
  });

  /* ---- L7 policy ---- */
  const addL7Mut = useTrackedMutation<unknown, { listenerId: string; v: L7PolicyValues }>({
    mutationFn: ({ listenerId, v }) =>
      octavia.createL7Policy({
        name: v.name.trim(),
        action: v.action,
        position: v.position,
        listener_id: listenerId,
        redirect_pool_id: v.redirectPoolId,
        redirect_url: v.redirectUrl,
        redirect_http_code: v.redirectHttpCode,
      }),
    messages: {
      pending: ({ v }) => opTitle("pending", { verb: VERBS.add, type: "L7 Policy", name: v.name }),
      success: (_d, { v }) => stateReportTitle(VERBS.add, { type: "L7 Policy", name: v.name }),
      failure: (_e, { v }) => opTitle("error", { verb: VERBS.add, type: "L7 Policy", name: v.name }),
    },
    terminal: "accepted",
    resource: { type: "load-balancers", id: lbId, name: lbName },
    invalidateKeys,
    retry: true,
  });
  const editL7Mut = useTrackedMutation<unknown, { id: string; name: string; v: L7PolicyValues }>({
    mutationFn: ({ id, v }) =>
      octavia.updateL7Policy(id, {
        name: v.name.trim(),
        action: v.action,
        position: v.position,
        redirect_pool_id: v.redirectPoolId,
        redirect_url: v.redirectUrl,
        redirect_http_code: v.redirectHttpCode,
      }),
    messages: {
      pending: ({ name }) => opTitle("pending", { verb: VERBS.edit, type: "L7 Policy", name }),
      success: (_d, { name }) => stateReportTitle(VERBS.edit, { type: "L7 Policy", name }),
      failure: (_e, { name }) => opTitle("error", { verb: VERBS.edit, type: "L7 Policy", name }),
    },
    terminal: "accepted",
    resource: { type: "load-balancers", id: lbId, name: lbName },
    invalidateKeys,
    retry: true,
  });
  const deleteL7Mut = useTrackedMutation<unknown, { id: string; name: string }>({
    mutationFn: ({ id }) => octavia.deleteL7Policy(id),
    messages: {
      pending: ({ name }) => opTitle("pending", { verb: VERBS.delete, type: "L7 Policy", name }),
      success: (_d, { name }) => stateReportTitle(VERBS.delete, { type: "L7 Policy", name }),
      failure: (_e, { name }) => opTitle("error", { verb: VERBS.delete, type: "L7 Policy", name }),
    },
    terminal: "accepted",
    resource: { type: "load-balancers", id: lbId, name: lbName },
    invalidateKeys,
    retry: true,
  });

  /* ---- L7 rule — a rule has no name; its toast/dialog identity is its own
     condition sentence, passed in by the caller via ruleSentence(). ---- */
  const addL7RuleMut = useTrackedMutation<unknown, { policyId: string; v: L7RuleValues }>({
    mutationFn: ({ policyId, v }) =>
      octavia.createL7Rule(policyId, {
        type: v.type,
        compare_type: v.compareType,
        value: v.value,
        key: v.key,
        invert: v.invert,
      }),
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.add, type: "Rule" }),
      success: () => stateReportTitle(VERBS.add, { type: "Rule" }),
      failure: () => opTitle("error", { verb: VERBS.add, type: "Rule" }),
    },
    terminal: "accepted",
    resource: { type: "load-balancers", id: lbId, name: lbName },
    invalidateKeys,
    retry: true,
  });
  const editL7RuleMut = useTrackedMutation<
    unknown,
    { policyId: string; id: string; sentence: string; v: L7RuleValues }
  >({
    mutationFn: ({ policyId, id, v }) =>
      octavia.updateL7Rule(policyId, id, {
        type: v.type,
        compare_type: v.compareType,
        value: v.value,
        key: v.key,
        invert: v.invert,
      }),
    messages: {
      pending: ({ sentence }) => opTitle("pending", { verb: VERBS.edit, type: "Rule", name: sentence }),
      success: (_d, { sentence }) => stateReportTitle(VERBS.edit, { type: "Rule", name: sentence }),
      failure: (_e, { sentence }) => opTitle("error", { verb: VERBS.edit, type: "Rule", name: sentence }),
    },
    terminal: "accepted",
    resource: { type: "load-balancers", id: lbId, name: lbName },
    invalidateKeys,
    retry: true,
  });
  const deleteL7RuleMut = useTrackedMutation<unknown, { policyId: string; id: string; sentence: string }>({
    mutationFn: ({ policyId, id }) => octavia.deleteL7Rule(policyId, id),
    messages: {
      pending: ({ sentence }) => opTitle("pending", { verb: VERBS.delete, type: "Rule", name: sentence }),
      success: (_d, { sentence }) => stateReportTitle(VERBS.delete, { type: "Rule", name: sentence }),
      failure: (_e, { sentence }) => opTitle("error", { verb: VERBS.delete, type: "Rule", name: sentence }),
    },
    terminal: "accepted",
    resource: { type: "load-balancers", id: lbId, name: lbName },
    invalidateKeys,
    retry: true,
  });
  /* Admin state is a row action, never a form field. Disabling a rule
     BROADENS the policy's match (Octavia drops disabled rules from the AND
     list); the confirm dialog (LoadBalancersDetailClient) carries that
     warning, this mutation just fires the PUT. */
  const toggleL7RuleAdminStateMut = useTrackedMutation<
    unknown,
    { policyId: string; id: string; sentence: string; adminStateUp: boolean }
  >({
    mutationFn: ({ policyId, id, adminStateUp }) =>
      octavia.updateL7Rule(policyId, id, { admin_state_up: adminStateUp }),
    messages: {
      pending: ({ sentence, adminStateUp }) =>
        opTitle("pending", { verb: adminStateUp ? ENABLE : DISABLE, type: "Rule", name: sentence }),
      success: (_d, { sentence, adminStateUp }) =>
        stateReportTitle(adminStateUp ? ENABLE : DISABLE, { type: "Rule", name: sentence }),
      failure: (_e, { sentence, adminStateUp }) =>
        opTitle("error", { verb: adminStateUp ? ENABLE : DISABLE, type: "Rule", name: sentence }),
    },
    terminal: "accepted",
    resource: { type: "load-balancers", id: lbId, name: lbName },
    invalidateKeys,
    retry: true,
  });

  /* ---- Failover — async 202, the query's own poll settles it ---- */
  const failoverMut = useTrackedMutation<unknown, void>({
    mutationFn: () => octavia.failoverLoadBalancer(lbId),
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.failover, type: "load-balancers", name: lbName }),
      success: () => stateReportTitle(VERBS.failover, { type: "load-balancers", name: lbName }),
      failure: () => opTitle("error", { verb: VERBS.failover, type: "load-balancers", name: lbName }),
    },
    terminal: "accepted",
    resource: { type: "load-balancers", id: lbId, name: lbName },
    invalidateKeys,
    retry: true,
  });

  return {
    editLoadBalancer: editLbMut.mutate,
    editTags: editTagsMut.mutate,
    deleteLoadBalancer,
    addListener: addListenerMut.mutateAsync,
    editListener: (row, v) => editListenerMut.mutateAsync({ id: row.id, name: row.name, v }),
    deleteListener: deleteListenerMut.mutate,
    addPool: (listener, v) =>
      addPoolMut.mutateAsync({
        listenerId: listener.id,
        listenerHasDefaultPool: Boolean(listener.defaultPoolId),
        v,
      }),
    editPool: (row, v) => editPoolMut.mutateAsync({ id: row.id, name: row.name, v }),
    deletePool: deletePoolMut.mutate,
    addMember: (pool, v) => addMemberMut.mutateAsync({ poolId: pool.id, v }),
    editMember: (pool, row, v) => editMemberMut.mutateAsync({ poolId: pool.id, id: row.id, name: row.name, v }),
    deleteMember: (pool, row) => deleteMemberMut.mutate({ poolId: pool.id, id: row.id, name: row.name }),
    addHealthMonitor: (pool, v) => addHmMut.mutateAsync({ poolId: pool.id, poolName: pool.name, v }),
    editHealthMonitor: (row, v) => editHmMut.mutateAsync({ id: row.id, v }),
    deleteHealthMonitor: deleteHmMut.mutate,
    addL7Policy: (listener, v) => addL7Mut.mutateAsync({ listenerId: listener.id, v }),
    editL7Policy: (row, v) => editL7Mut.mutateAsync({ id: row.id, name: row.name, v }),
    deleteL7Policy: deleteL7Mut.mutate,
    addL7Rule: (policy, v) => addL7RuleMut.mutateAsync({ policyId: policy.id, v }),
    editL7Rule: (policy, row, v) =>
      editL7RuleMut.mutateAsync({ policyId: policy.id, id: row.id, sentence: row.sentence, v }),
    deleteL7Rule: (policy, row) =>
      deleteL7RuleMut.mutate({ policyId: policy.id, id: row.id, sentence: row.sentence }),
    toggleL7RuleAdminState: (policy, row, adminStateUp) =>
      toggleL7RuleAdminStateMut.mutate({ policyId: policy.id, id: row.id, sentence: row.sentence, adminStateUp }),
    failover: () => failoverMut.mutate(),
    isFailoverPending: failoverMut.isPending,
  };
}
