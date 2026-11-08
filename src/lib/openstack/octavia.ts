/**
 * octavia.ts — thin typed client for the Octavia (Load Balancer v2 / LBaaS) API.
 *
 * Covers the load-balancer list, detail, create and edit surfaces, including
 * the child resources (listener, pool, member, health monitor, L7 policy and
 * rule). Octavia has no start, stop or reboot concept; `admin_state_up` is the
 * closest thing and belongs in Edit.
 *
 * Microversions are negotiated with `OpenStack-API-Version: load-balancer
 * <maj.min>`. Unpinned, the proxy gets the latest the cloud supports; a call
 * pins only when it needs a specific newer field (`2.26` additional_vips,
 * `2.29` vip_sg_ids — see `getLoadBalancer`).
 *
 * Transport: direct to Octavia via the
 * app proxy + X-Auth-Token, NOT skyline `/extension/*` — skyline-apiserver has
 * no Octavia client. `serviceBase("octavia")` resolves the proxied base
 * (catalog key "octavia" — skyline's service_mapping maps the raw Keystone
 * service_type "load-balancer" → "octavia", the SAME direction as
 * "identity" → "keystone"; see catalog.ts).
 *
 * Octavia uses no bare version-less URL (unlike Neutron's "/v2.0/"): the
 * version segment IS "v2" (`serviceBase` already appends it) and every
 * resource then hangs off "/lbaas/...".
 */

import { apiFetch } from "@/lib/api";
import { serviceBase } from "@/lib/openstack/catalog";

// ---------------------------------------------------------------------------
// Response type shapes
// ---------------------------------------------------------------------------

/**
 * Health-scan axis — ONLINE/DEGRADED/DRAINING/OFFLINE/NO_MONITOR/ERROR. An
 * independent axis from provisioning, not user-driven, and always populated on
 * a load balancer.
 */
export type LoadBalancerOperatingStatus =
  | "ONLINE"
  | "DRAINING"
  | "OFFLINE"
  | "DEGRADED"
  | "ERROR"
  | "NO_MONITOR";

/**
 * Control-plane lifecycle axis — drives 409-locking + polling.
 *
 *   [none]  --create-->              PENDING_CREATE --> ACTIVE | ERROR
 *   ACTIVE  --any root/child write--> PENDING_UPDATE --> ACTIVE | ERROR
 *   ACTIVE  --delete (cascade)-->    PENDING_DELETE --> DELETED
 *
 * Writes return 202 and set a `PENDING_*` value. While any `PENDING_*` is in
 * effect, NO mutation anywhere in the load balancer's tree succeeds — every one
 * 409s, including edits to a listener, pool, member or health monitor — and
 * mutating any child flips the parent load balancer to `PENDING_UPDATE`.
 * `ERROR` is immutable too (409 "Load Balancer <id> is immutable and cannot be
 * updated."), so edits gate on `PENDING_*` OR `ERROR`; delete and failover still
 * work in `ERROR` and are the two ways out.
 *
 * Poll `PENDING_*` tightly, but keep polling after it settles: member health
 * (`operating_status`) keeps moving after provisioning is ACTIVE, and a screen
 * that stops polling shows a stale health state indefinitely.
 */
export type LoadBalancerProvisioningStatus =
  | "ACTIVE"
  | "DELETED"
  | "ERROR"
  | "PENDING_CREATE"
  | "PENDING_UPDATE"
  | "PENDING_DELETE";

/** A listener/pool ref as embedded on the load balancer (id only — Octavia
 *  does not inline the full child object on the LB list/get response). */
export interface LoadBalancerChildRef {
  id: string;
}

export interface LoadBalancer {
  id: string;
  name: string;
  description?: string;
  operating_status: LoadBalancerOperatingStatus;
  provisioning_status: LoadBalancerProvisioningStatus;
  vip_address: string;
  vip_subnet_id?: string;
  vip_network_id?: string;
  vip_port_id?: string;
  provider: string;
  admin_state_up?: boolean;
  /*
   * Only `name`, `description`, `admin_state_up`, `vip_qos_policy_id` and `tags`
   * can change on the root. Every structural field — `vip_address`,
   * `vip_subnet_id`, `vip_network_id`, `vip_port_id`, `provider`, `flavor_id`,
   * `availability_zone` — is immutable after creation; structural change means
   * delete and recreate. Child resources are edited through their own PUTs.
   */
  /** Octavia AZ (NOT a Nova AZ) — deployment-conditional, may be absent/null. */
  availability_zone?: string | null;
  /** Octavia flavor UUID (NOT a Nova flavor) — deployment-conditional. */
  flavor_id?: string | null;
  /**
   * Neutron security groups applied to the VIP port. Microversion **2.29** —
   * `getLoadBalancer` pins it, since an unpinned read is free to answer at a
   * lower version and omit the key entirely. Read-only here.
   * AMPHORA ONLY: the OVN provider driver does not implement VIP security
   * groups, so an OVN load balancer answers without the key even at 2.29 —
   * gate a surface on the provider, never on the list being empty.
   */
  vip_sg_ids?: string[];
  tags?: string[];
  project_id?: string;
  created_at?: string;
  updated_at?: string;
  listeners: LoadBalancerChildRef[];
  pools: LoadBalancerChildRef[];
}

// ---------------------------------------------------------------------------
// Octavia client functions
// ---------------------------------------------------------------------------

/** List all load balancers visible to the current project
 *  (`GET /v2/lbaas/loadbalancers` → `{ loadbalancers }`). */
export async function listLoadBalancers(
  params?: Record<string, string>,
): Promise<{ loadbalancers: LoadBalancer[] }> {
  const base = serviceBase("octavia");
  const query = params ? `?${new URLSearchParams(params).toString()}` : "";
  return apiFetch(`${base}/lbaas/loadbalancers${query}`);
}

/**
 * Build the cascade-delete path for a load balancer. Pure — exported for
 * tests. Octavia REJECTS a non-cascade delete of an LB that still has
 * listeners/pools with a 409, so always-cascade is the only sane
 * single-delete/bulk-delete behavior and `cascade=true` is unconditional, not a
 * caller option.
 */
export function cascadeDeleteUrl(id: string): string {
  return `/lbaas/loadbalancers/${encodeURIComponent(id)}?cascade=true`;
}

/**
 * Delete a load balancer, cascading its listeners, pools, members, and health
 * monitors (`DELETE /v2/lbaas/loadbalancers/{id}?cascade=true` → 202
 * Accepted — Octavia tears the tree down asynchronously; the LB moves to
 * `PENDING_DELETE` then disappears). Direct transport via the proxy +
 * X-Auth-Token.
 */
export async function deleteLoadBalancer(id: string): Promise<void> {
  const base = serviceBase("octavia");
  await apiFetch<void>(`${base}${cascadeDeleteUrl(id)}`, { method: "DELETE" });
}

// ---------------------------------------------------------------------------
// Detail page — status tree (`getLoadBalancerStatus`), stats, the flat
// child-resource reads (`listListeners`, `listPools`, `listL7Policies`, …) and
// failover.
// ---------------------------------------------------------------------------

/**
 * Single load balancer read (`GET /v2/lbaas/loadbalancers/{id}`) — the PRIMARY
 * detail-page read, drives pageState (loading/not-found/error/ready).
 *
 * Pinned to microversion **2.29**, the version that introduced `vip_sg_ids`,
 * which the detail screen's Security Groups section is built on (pin only when a
 * specific new field is needed — exactly this case). Pinning the FLOOR rather
 * than the cloud's ceiling keeps the read working when the cloud later moves
 * ahead. An unpinned read is free to answer lower and
 * omit the key, which would make the section state "no security groups
 * applied" — a claim, not an absence. `octavia.microversion.test.ts` guards it.
 */
export async function getLoadBalancer(id: string): Promise<{ loadbalancer: LoadBalancer }> {
  const base = serviceBase("octavia");
  return apiFetch(`${base}/lbaas/loadbalancers/${encodeURIComponent(id)}`, {
    headers: { "OpenStack-API-Version": "load-balancer 2.29" },
  });
}

/** Traffic metrics (`GET /v2/lbaas/loadbalancers/{id}/stats`; a listener's
 *  `/stats` returns the same five counters). The OVN provider populates them
 *  less richly than amphora — best-effort. */
export interface LoadBalancerStats {
  bytes_in: number;
  bytes_out: number;
  active_connections: number;
  total_connections: number;
  request_errors: number;
}

export async function getLoadBalancerStats(
  id: string,
): Promise<{ stats: LoadBalancerStats }> {
  const base = serviceBase("octavia");
  return apiFetch(`${base}/lbaas/loadbalancers/${encodeURIComponent(id)}/stats`);
}

/* ---- status tree (GET /status) — the single poll target for the whole tree.
   A lightweight id+name+status shape ONLY: no protocol/port/algorithm/address
   detail. Richer child attributes come from the flat listener/pool/member/
   health-monitor/l7-policy reads below, joined client-side by id. Every node
   carries provisioning_status; health-monitor and l7policy carry NO
   operating_status. ---- */

export interface StatusTreeMember {
  id: string;
  name?: string;
  operating_status: LoadBalancerOperatingStatus;
  provisioning_status: LoadBalancerProvisioningStatus;
}

export interface StatusTreeHealthMonitor {
  id: string;
  name?: string;
  type?: string;
  provisioning_status: LoadBalancerProvisioningStatus;
}

export interface StatusTreeL7Policy {
  id: string;
  name?: string;
  provisioning_status: LoadBalancerProvisioningStatus;
}

// An empty child collection on the status tree OMITS the key entirely rather
// than sending `[]` — every
// array below is optional for that reason. Every consumer must guard with
// `?? []`; TypeScript enforces that here rather than relying on convention.
export interface StatusTreePool {
  id: string;
  name?: string;
  operating_status: LoadBalancerOperatingStatus;
  provisioning_status: LoadBalancerProvisioningStatus;
  members?: StatusTreeMember[];
  health_monitor?: StatusTreeHealthMonitor;
}

export interface StatusTreeListener {
  id: string;
  name?: string;
  operating_status: LoadBalancerOperatingStatus;
  provisioning_status: LoadBalancerProvisioningStatus;
  pools?: StatusTreePool[];
  l7policies?: StatusTreeL7Policy[];
}

export interface StatusTreeLoadBalancer {
  id: string;
  name?: string;
  operating_status: LoadBalancerOperatingStatus;
  provisioning_status: LoadBalancerProvisioningStatus;
  listeners?: StatusTreeListener[];
}

/**
 * `GET /v2/lbaas/loadbalancers/{id}/status` — the nested tree (load balancer →
 * listeners → pools → members and health monitor) with both statuses on every
 * node, in one call.
 *
 * It is not the whole tree. Octavia can omit `l7policies` from every listener
 * node even though the reference documents the key, so L7 policies come from
 * the flat `listL7Policies` read and the tree only enriches what it carries. And
 * it reaches a pool only THROUGH a listener, so a detached pool (after a
 * listener delete, or created with only `loadbalancer_id`) is absent from it;
 * pools come from the flat `listPools` read too.
 */
export async function getLoadBalancerStatus(
  id: string,
): Promise<{ statuses: { loadbalancer: StatusTreeLoadBalancer } }> {
  const base = serviceBase("octavia");
  return apiFetch(`${base}/lbaas/loadbalancers/${encodeURIComponent(id)}/status`);
}

/* ---- flat child-resource reads — full attributes, best-effort (a failed one
   never blanks the page; the tree renders what it has). ---- */

/* ----------------------------------- TLS ---------------------------------- */

/**
 * TLS termination and re-encryption.
 *
 * Every ref below is a Barbican `secret_ref` — a fully-qualified URL on
 * Barbican's own host, passed VERBATIM. The fields are named `*_container_ref`
 * for historical reasons: the modern cert manager stores a single PKCS12
 * SECRET, and the legacy `certificate` container is only an internal fallback
 * inside Octavia. Never say "container" in user-facing copy.
 *
 * Formats differ by role and are not interchangeable: the default and SNI
 * certificates are PKCS12 bundles (Octavia calls `get_cert`), while the client
 * CA and the CRL are PEM text (`get_secret`).
 *
 * Octavia grants ITSELF read access to each ref at request time, using the
 * caller's own token (`barbican_acl_auth`, the default `[certificates]` auth),
 * and never revokes it: nothing outside unit tests calls `unset_acls` /
 * `revoke_secret_access`, so a referenced secret keeps the Octavia service user
 * on its read ACL after the listener or load balancer is gone. Referencing a
 * secret from a listener is therefore the only action this product takes;
 * nothing here manages an ACL. (upstream:
 * octavia/certificates/common/auth/barbican_acl.py; upstream source; not
 * observed)
 *
 * Certificate validation is SYNCHRONOUS: the listener/pool write itself checks
 * every ref (`_validate_tls_refs`) and a bad one fails the API call with a
 * `CertificateRetrievalException` or `ValidationException` naming it. It never
 * becomes a `PENDING_UPDATE → ERROR` transition, so it renders as a form/API
 * error, not as a status to poll for. (upstream: Octavia's controller
 * `base.py`)
 *
 * The PKCS12 bundle must have no real password, but an empty-password bundle
 * from a current OpenSSL — which still encrypts it — is exactly what Octavia
 * loads (`pkcs12.load_pkcs12(certbag, None)`). "No password" never means
 * "plaintext PKCS12" in copy or validation. (upstream:
 * octavia/certificates/common/pkcs12.py)
 *
 * Listener rules (upstream: octavia/api/v2/controllers/listener.py,
 * `_validate_create_listener`): `TERMINATED_HTTPS` and a client CA each need a
 * default certificate or at least one SNI certificate; `client_authentication`
 * other than `NONE` and a CRL each need a client CA; `UDP` and `SCTP` reject any
 * TLS reference; `tls_ciphers` is at most 2048 characters. A re-encrypting pool
 * needs neither a client certificate nor a pinned CA — only its CRL has a
 * prerequisite.
 */
export type ClientAuthentication = "NONE" | "OPTIONAL" | "MANDATORY";

/** Ascending, oldest first — Octavia's own `TLS_ALL_VERSIONS` order. The two
 *  lists a form actually offers are `TLS_VERSION_DEFAULT` and
 *  `TLS_VERSION_OBSOLETE` below; together they are this union, so no third
 *  "all versions" constant exists to drift out of step with it. */
export type TlsVersion = "SSLv3" | "TLSv1" | "TLSv1.1" | "TLSv1.2" | "TLSv1.3";

/**
 * Octavia's `TLS_VERSIONS_OWASP_SUITE_B` — the effective default when
 * `default_listener_tls_versions` is unset — and the only two versions a form
 * offers.
 */
export const TLS_VERSION_DEFAULT: readonly TlsVersion[] = ["TLSv1.2", "TLSv1.3"];

/**
 * The three versions the amphora will not serve, whatever Octavia stored.
 *
 * When the operator leaves `minimum_tls_version` unset, the API accepts them,
 * answers 200 and reports `ACTIVE` — and the amphora then negotiates none of
 * them. Accepted is not served: a listener holding only these answers nothing
 * at all; a pool holding only these makes every member unreachable and every
 * request a 503.
 *
 * So no form offers them. This list exists to RECOGNISE one that is already in
 * effect — a resource created before this rule, or from the CLI — so an edit
 * dialog can show it rather than hide an active value the operator cannot see.
 */
export const TLS_VERSION_OBSOLETE: readonly TlsVersion[] = ["SSLv3", "TLSv1", "TLSv1.1"];

/** True for a version the amphora will not negotiate. */
export function isObsoleteTlsVersion(v: TlsVersion): boolean {
  return TLS_VERSION_OBSOLETE.includes(v);
}

/** Octavia's `default_listener_alpn_protocols`, in its own preference order. */
export const ALPN_PROTOCOL_VALUES: readonly string[] = ["h2", "http/1.1", "http/1.0"];

export interface ListenerTlsFields {
  /** PKCS12 secret ref. Required for TERMINATED_HTTPS unless SNI supplies one. */
  default_tls_container_ref?: string | null;
  /** PKCS12 secret refs, served by SNI hostname. */
  sni_container_refs?: string[] | null;
  /** PEM secret ref. Required whenever client_authentication is not NONE.
   *  Only the bundle's FIRST certificate is the authority: Octavia parses it
   *  with `load_pem_x509_certificate`, which reads the leading PEM block, and
   *  validates the CRL against that certificate's key. */
  client_ca_tls_container_ref?: string | null;
  /** PEM secret ref. Requires a client CA. */
  client_crl_container_ref?: string | null;
  client_authentication?: ClientAuthentication | null;
  /** OpenSSL cipher string, colon-separated. Blank means Octavia's default.
   *  At most 2048 characters. Older Octavia releases do not check its shape
   *  and store a malformed list verbatim, then silently serve the default
   *  suite; `cipherListError` in `src/lib/validation/field-rules.ts` applies
   *  upstream master's `VALID_CIPHER_RE` at the field. */
  tls_ciphers?: string | null;
  /** Never `[]`: an empty list is a 400 ("Empty TLS version list…") while an
   *  absent one takes the default — clear the field to omit it.
   *  (upstream: octavia/common/validate.py, `check_tls_version_list`) */
  tls_versions?: TlsVersion[] | null;
  /** Never `[]`, exactly like `tls_versions`: an empty list is a 400 on both
   *  listener and pool, create and update; absent takes the default.
   *  (upstream: octavia/common/validate.py, `check_alpn_protocols`) */
  alpn_protocols?: string[] | null;
}

/** Re-encryption fields. The same empty-array rule as `ListenerTlsFields`
 *  holds for `tls_versions` and `alpn_protocols` whenever `tls_enabled`. */
export interface PoolTlsFields {
  /** The master switch for backend re-encryption. */
  tls_enabled?: boolean | null;
  /** PKCS12 secret ref — the CLIENT certificate the balancer presents to a member. */
  tls_container_ref?: string | null;
  /** PEM secret ref — the CA the member's certificate is checked against. */
  ca_tls_container_ref?: string | null;
  /** PEM secret ref. Requires ca_tls_container_ref. */
  crl_container_ref?: string | null;
  tls_ciphers?: string | null;
  tls_versions?: TlsVersion[] | null;
  alpn_protocols?: string[] | null;
}

export interface Listener extends ListenerTlsFields {
  id: string;
  name: string;
  /** Immutable: a terminating listener stays terminating for life, and turning
   *  TLS off means delete and recreate. */
  protocol: "HTTP" | "HTTPS" | "TCP" | "UDP" | "SCTP" | "TERMINATED_HTTPS" | "PROMETHEUS";
  protocol_port: number;
  default_pool_id?: string | null;
  connection_limit?: number | null;
  /** Source-IP allow-list — an empty/absent list means allow-all (Octavia default). */
  allowed_cidrs?: string[] | null;
  /** Listener tuning, in ms. Absent/null means the cloud's configured
   *  default. Amphora only — the OVN driver forwards none of them. */
  timeout_client_data?: number | null;
  timeout_tcp_inspect?: number | null;
  timeout_member_connect?: number | null;
  timeout_member_data?: number | null;
  loadbalancer_id?: string;
  admin_state_up?: boolean;
}

export async function listListeners(loadBalancerId: string): Promise<{ listeners: Listener[] }> {
  const base = serviceBase("octavia");
  return apiFetch(
    `${base}/lbaas/listeners?loadbalancer_id=${encodeURIComponent(loadBalancerId)}`,
  );
}

export interface Pool extends PoolTlsFields {
  id: string;
  name: string;
  protocol: "HTTP" | "HTTPS" | "TCP" | "PROXY" | "UDP";
  lb_algorithm: "ROUND_ROBIN" | "LEAST_CONNECTIONS" | "SOURCE_IP" | "SOURCE_IP_PORT";
  session_persistence?: {
    type: "SOURCE_IP" | "HTTP_COOKIE" | "APP_COOKIE";
    cookie_name?: string;
  } | null;
  members: LoadBalancerChildRef[];
  healthmonitor_id?: string | null;
  loadbalancer_id?: string;
  admin_state_up?: boolean;
  /** The listeners routing to this pool. EMPTY is meaningful, not a gap:
   *  `DELETE /listeners/{id}` detaches its default pool rather than deleting
   *  it, and a pool created with only `loadbalancer_id` starts detached. Such
   *  a pool is invisible in a tree nested under listeners, so the detail view
   *  reads this to give it a home. */
  listeners?: LoadBalancerChildRef[];
  /** Present on the flat read; the status tree carries the same values for
   *  pools it reaches. Needed for pools the tree cannot reach at all. */
  provisioning_status?: LoadBalancerProvisioningStatus;
  operating_status?: LoadBalancerOperatingStatus;
}

export async function listPools(loadBalancerId: string): Promise<{ pools: Pool[] }> {
  const base = serviceBase("octavia");
  return apiFetch(`${base}/lbaas/pools?loadbalancer_id=${encodeURIComponent(loadBalancerId)}`);
}

export interface Member {
  id: string;
  name?: string;
  address: string;
  protocol_port: number;
  weight?: number;
  backup?: boolean;
  admin_state_up?: boolean;
  /** Omitted → resolvable via the default route/host_routes, not necessarily
   *  the LB's own vip_subnet_id (Octavia API fact). */
  subnet_id?: string | null;
}

export async function listMembers(poolId: string): Promise<{ members: Member[] }> {
  const base = serviceBase("octavia");
  return apiFetch(`${base}/lbaas/pools/${encodeURIComponent(poolId)}/members`);
}

export interface HealthMonitor {
  id: string;
  name?: string;
  type: "HTTP" | "HTTPS" | "TCP" | "PING" | "TLS-HELLO" | "UDP-CONNECT";
  delay: number;
  timeout: number;
  max_retries: number;
  /** Consecutive failed probes before the member leaves rotation. */
  max_retries_down?: number;
  http_method?: string;
  url_path?: string;
  expected_codes?: string;
  pool_id?: string;
}

/**
 * `GET /v2/lbaas/healthmonitors/{id}` — a single health monitor by id, joined
 * client-side via `pool.healthmonitor_id`.
 * `GET /v2/lbaas/healthmonitors?loadbalancer_id=` (the filter every other
 * child-list endpoint here supports) returns a 400 — the collection isn't
 * filterable by loadbalancer_id. Fetch per
 * pool that carries a `healthmonitor_id` instead (bounded by pool count,
 * typically small), never the unfilterable list.
 */
export async function getHealthMonitor(id: string): Promise<{ healthmonitor: HealthMonitor }> {
  const base = serviceBase("octavia");
  return apiFetch(`${base}/lbaas/healthmonitors/${encodeURIComponent(id)}`);
}

export interface L7Policy {
  id: string;
  name?: string;
  action: "REDIRECT_TO_POOL" | "REDIRECT_TO_URL" | "REDIRECT_PREFIX" | "REJECT";
  position: number;
  redirect_pool_id?: string | null;
  redirect_url?: string | null;
  /** Valid only with action REDIRECT_TO_URL or REDIRECT_PREFIX (301/302/303/307/308); Octavia defaults to 302 when omitted. */
  redirect_http_code?: number | null;
  rules: LoadBalancerChildRef[];
  listener_id?: string;
  /** Present on the flat read. The detail tree falls back to it because the
   *  `/status` tree can carry no `l7policies` key at all (see
   *  `getLoadBalancerStatus`). */
  provisioning_status?: LoadBalancerProvisioningStatus;
}

export async function listL7Policies(listenerId: string): Promise<{ l7policies: L7Policy[] }> {
  const base = serviceBase("octavia");
  return apiFetch(`${base}/lbaas/l7policies?listener_id=${encodeURIComponent(listenerId)}`);
}

/**
 * A single L7 policy's match condition. Rules AND within a policy (no OR — a second policy with the same action is
 * how Octavia models OR), no ordering field of their own (only the parent
 * policy has `position`), and — unlike L7Policy/HealthMonitor —
 * `operating_status` IS present on rules; don't drop it by false symmetry.
 * Hard cap: 50 rules per policy (`TooManyL7RulesOnL7Policy`, 409).
 */
export interface L7Rule {
  id: string;
  type:
    | "HOST_NAME"
    | "PATH"
    | "FILE_TYPE"
    | "HEADER"
    | "COOKIE"
    | "SSL_CONN_HAS_CERT"
    | "SSL_VERIFY_RESULT"
    | "SSL_DN_FIELD";
  compare_type: "REGEX" | "STARTS_WITH" | "ENDS_WITH" | "CONTAINS" | "EQUAL_TO";
  value: string;
  /** Required for HEADER/COOKIE/SSL_DN_FIELD; forbidden (server 400s) for
   *  SSL_CONN_HAS_CERT/SSL_VERIFY_RESULT; force-nulled server-side for every
   *  other type. */
  key?: string | null;
  invert: boolean;
  admin_state_up: boolean;
  provisioning_status: LoadBalancerProvisioningStatus;
  operating_status?: LoadBalancerOperatingStatus;
  tags?: string[];
}

/** `GET /v2/lbaas/l7policies/{id}/rules` — the path segment is `rules`, not
 *  `l7rules` (a common misreading of the api-ref). */
export async function listL7Rules(policyId: string): Promise<{ rules: L7Rule[] }> {
  const base = serviceBase("octavia");
  return apiFetch(`${base}/lbaas/l7policies/${encodeURIComponent(policyId)}/rules`);
}

export interface CreateL7RulePayload {
  type: L7Rule["type"];
  compare_type: L7Rule["compare_type"];
  value: string;
  key?: string;
  invert?: boolean;
  admin_state_up?: boolean;
}
export type UpdateL7RulePatch = Partial<CreateL7RulePayload>;

/**
 * `POST /v2/lbaas/l7policies/{id}/rules` — 201, body `{ rule: {...} }`. Async:
 * the rule settles PENDING_CREATE → ACTIVE, and the parent policy/listener/LB
 * all flip to PENDING_UPDATE for the duration (same lock as every other
 * Octavia child mutation).
 */
export async function createL7Rule(
  policyId: string,
  payload: CreateL7RulePayload,
): Promise<{ rule: L7Rule }> {
  const base = serviceBase("octavia");
  return apiFetch(`${base}/lbaas/l7policies/${encodeURIComponent(policyId)}/rules`, {
    method: "POST",
    body: JSON.stringify({ rule: payload }),
  });
}

/**
 * `PUT /v2/lbaas/l7policies/{id}/rules/{id}` — api-ref documents 202, the
 * controller returns 200; never branch on the exact 2xx, drive off
 * `provisioning_status` in the body instead. Submit the full coherent tuple
 * (`type`+`compare_type`+`value`+`key`) — the server merges with DB state
 * before validating, so a partial patch that changes `type` without also
 * resending `key` can 400 or silently null it.
 */
export async function updateL7Rule(
  policyId: string,
  ruleId: string,
  patch: UpdateL7RulePatch,
): Promise<{ rule: L7Rule }> {
  const base = serviceBase("octavia");
  return apiFetch(
    `${base}/lbaas/l7policies/${encodeURIComponent(policyId)}/rules/${encodeURIComponent(ruleId)}`,
    { method: "PUT", body: JSON.stringify({ rule: patch }) },
  );
}

/**
 * `DELETE /v2/lbaas/l7policies/{id}/rules/{id}` — 204, but NOT instantaneous
 * despite the api-ref's wording: the rule moves to PENDING_DELETE and a
 * refetch right after the 204 can still return it. A tracked-toast poll must
 * treat "still present, PENDING_DELETE" as in-flight, not as a failed delete.
 * Requires the parent LB ACTIVE (not ACTIVE-or-ERROR like LB delete itself).
 */
export async function deleteL7Rule(policyId: string, ruleId: string): Promise<void> {
  const base = serviceBase("octavia");
  await apiFetch<void>(
    `${base}/lbaas/l7policies/${encodeURIComponent(policyId)}/rules/${encodeURIComponent(ruleId)}`,
    { method: "DELETE" },
  );
}

/**
 * Fail over a load balancer (`PUT /v2/lbaas/loadbalancers/{id}/failover` →
 * 202 Accepted). Octavia recreates the amphora; the LB moves to
 * `PENDING_UPDATE` and settles back to `ACTIVE` (or stays `ERROR` on
 * failure) — async, poll the status tree until it settles. No request body.
 * Valid whenever provisioning is not already PENDING_* — ACTIVE or ERROR, not
 * ACTIVE-only — since it is the recovery lever for a stuck/ERROR amphora.
 * Amphora-only (a no-op on the OVN provider) and admin-only under Octavia's
 * default RBAC.
 */
export async function failoverLoadBalancer(id: string): Promise<void> {
  const base = serviceBase("octavia");
  await apiFetch<void>(`${base}/lbaas/loadbalancers/${encodeURIComponent(id)}/failover`, {
    method: "PUT",
  });
}

// ---------------------------------------------------------------------------
// Deployment lookups (create-form advanced fields) — providers / Octavia
// flavors / Octavia availability zones. All direct-Octavia reads. Providers is
// the create form's master-switch source; flavors/AZs render only when their
// list comes back non-empty (deployment-conditional). NOTE: Octavia flavors and
// AZs are LB-specific, NOT the Nova compute flavor/AZ lists.
// ---------------------------------------------------------------------------

/** A deployed Octavia provider driver (`GET /v2/lbaas/providers`). */
export interface OctaviaProvider {
  name: string;
  description?: string;
}

export async function listProviders(): Promise<{ providers: OctaviaProvider[] }> {
  const base = serviceBase("octavia");
  return apiFetch(`${base}/lbaas/providers`);
}

/** An Octavia LB flavor (`GET /v2/lbaas/flavors`) — NOT a Nova flavor. */
export interface OctaviaFlavor {
  id: string;
  name: string;
  description?: string;
  flavor_profile_id?: string;
  enabled?: boolean;
}

export async function listOctaviaFlavors(): Promise<{ flavors: OctaviaFlavor[] }> {
  const base = serviceBase("octavia");
  return apiFetch(`${base}/lbaas/flavors`);
}

/** An Octavia availability zone (`GET /v2/lbaas/availabilityzones`) — NOT a Nova
 *  AZ. Its primary key is `name` (no uuid), referenced at create as
 *  `availability_zone`. */
export interface OctaviaAvailabilityZone {
  name: string;
  description?: string;
  availability_zone_profile_id?: string;
  enabled?: boolean;
}

export async function listOctaviaAvailabilityZones(): Promise<{
  availability_zones: OctaviaAvailabilityZone[];
}> {
  const base = serviceBase("octavia");
  return apiFetch(`${base}/lbaas/availabilityzones`);
}

// ---------------------------------------------------------------------------
// Root create (nested tree) — `POST /v2/lbaas/loadbalancers`. Octavia accepts
// the whole graph in ONE call: loadbalancer → listeners[] → default_pool →
// {members[], healthmonitor}. The create form composes a SINGLE chain (one
// listener → one pool → its members → one health monitor); more listeners/pools
// and L7 policies are detail-page concerns.
//
// These payload types are DELIBERATELY separate from the narrow read-types
// above (`Listener["protocol"]`/`Pool["protocol"]`/`HealthMonitor["type"]`),
// which were built YAGNI for list/detail and lack the SCTP / PROXY / advanced
// fields the create surface offers. The provider is the master switch — the
// pure body-assembler (lb-create-body.ts) omits provider-invalid fields.
// ---------------------------------------------------------------------------

export type LbProvider = "amphora" | "ovn";
/**
 * Listener protocols offered at create.
 *
 * `TERMINATED_HTTPS` is offered; the balancer terminates TLS itself. It is
 * AMPHORA-ONLY — OVN's `_check_for_supported_protocols` accepts TCP, UDP and
 * SCTP and nothing else.
 *
 * `PROMETHEUS` stays out: it is a metrics endpoint, not a traffic listener.
 *
 * `HTTPS` and `TERMINATED_HTTPS` are NOT variants of one thing. `HTTPS` passes
 * encrypted traffic through untouched and needs no certificate;
 * `TERMINATED_HTTPS` decrypts at the balancer and requires one.
 */
export type CreateListenerProtocol =
  | "TCP"
  | "UDP"
  | "HTTP"
  | "HTTPS"
  | "SCTP"
  | "TERMINATED_HTTPS";
/** Pool protocols (derived from the listener via VALID_LISTENER_POOL_PROTOCOL_MAP,
 *  which maps `TERMINATED_HTTPS` to `HTTP`, `PROXY` and `PROXYV2` only).
 *  (upstream: octavia/common/constants.py) */
export type CreatePoolProtocol =
  | "TCP"
  | "UDP"
  | "HTTP"
  | "HTTPS"
  | "SCTP"
  | "PROXY"
  | "PROXYV2";
export type LbAlgorithm =
  | "ROUND_ROBIN"
  | "LEAST_CONNECTIONS"
  | "SOURCE_IP"
  | "SOURCE_IP_PORT";
export type CreateHealthMonitorType =
  | "TCP"
  | "UDP-CONNECT"
  | "HTTP"
  | "HTTPS"
  | "SCTP"
  | "PING"
  | "TLS-HELLO";

export interface CreateLbMemberNode {
  address: string;
  protocol_port: number;
  name?: string;
  weight?: number;
  subnet_id?: string;
  backup?: boolean;
  monitor_address?: string;
  monitor_port?: number;
}

export interface CreateLbHealthMonitorNode {
  type: CreateHealthMonitorType;
  delay: number;
  timeout: number;
  max_retries: number;
  max_retries_down?: number;
  http_method?: string;
  url_path?: string;
  expected_codes?: string;
  http_version?: number;
  domain_name?: string;
}

export interface CreateLbPoolNode extends PoolTlsFields {
  protocol: CreatePoolProtocol;
  lb_algorithm: LbAlgorithm;
  name?: string;
  session_persistence?: { type: string; cookie_name?: string };
  members?: CreateLbMemberNode[];
  healthmonitor?: CreateLbHealthMonitorNode;
}

export interface CreateLbListenerNode extends ListenerTlsFields {
  protocol: CreateListenerProtocol;
  protocol_port: number;
  name?: string;
  connection_limit?: number;
  timeout_client_data?: number;
  timeout_member_connect?: number;
  timeout_member_data?: number;
  timeout_tcp_inspect?: number;
  allowed_cidrs?: string[];
  insert_headers?: Record<string, string>;
  default_pool?: CreateLbPoolNode;
}

export interface CreateLoadBalancerPayload {
  name?: string;
  description?: string;
  vip_subnet_id?: string;
  vip_network_id?: string;
  vip_port_id?: string;
  vip_address?: string;
  provider?: LbProvider;
  flavor_id?: string;
  availability_zone?: string;
  admin_state_up?: boolean;
  /** Octavia carries tags inline on the LB (no separate tags sub-resource). */
  tags?: string[];
  listeners?: CreateLbListenerNode[];
}

/** `POST /v2/lbaas/loadbalancers` — nested graph create (whole tree, one call). */
export async function createLoadBalancer(
  payload: CreateLoadBalancerPayload,
): Promise<{ loadbalancer: LoadBalancer }> {
  const base = serviceBase("octavia");
  return apiFetch(`${base}/lbaas/loadbalancers`, {
    method: "POST",
    body: JSON.stringify({ loadbalancer: payload }),
  });
}

// ---------------------------------------------------------------------------
// Writes — every request/response body wraps the payload in the singular
// resource-name key (Octavia convention, e.g. `{ loadbalancer: {...} }`),
// mirrored on every call below.
// ---------------------------------------------------------------------------

export interface UpdateLoadBalancerPatch {
  name?: string;
  description?: string;
  admin_state_up?: boolean;
  tags?: string[];
}

/** `PUT /v2/lbaas/loadbalancers/{id}` — also carries tags (Octavia has no
 *  separate tags sub-resource, unlike Neutron). */
export async function updateLoadBalancer(
  id: string,
  patch: UpdateLoadBalancerPatch,
): Promise<{ loadbalancer: LoadBalancer }> {
  const base = serviceBase("octavia");
  return apiFetch(`${base}/lbaas/loadbalancers/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify({ loadbalancer: patch }),
  });
}

export interface CreateListenerPayload extends ListenerTlsFields {
  name: string;
  protocol: Listener["protocol"];
  protocol_port: number;
  loadbalancer_id: string;
  connection_limit?: number;
  allowed_cidrs?: string[];
  timeout_client_data?: number;
  timeout_tcp_inspect?: number;
  timeout_member_connect?: number;
  timeout_member_data?: number;
}
export interface UpdateListenerPatch extends ListenerTlsFields {
  name?: string;
  connection_limit?: number | null;
  allowed_cidrs?: string[];
  /** `null` resets the timeout to the cloud's configured default, the
   *  same contract `connection_limit` follows. */
  timeout_client_data?: number | null;
  timeout_tcp_inspect?: number | null;
  timeout_member_connect?: number | null;
  timeout_member_data?: number | null;
  admin_state_up?: boolean;
}

export async function createListener(
  payload: CreateListenerPayload,
): Promise<{ listener: Listener }> {
  const base = serviceBase("octavia");
  return apiFetch(`${base}/lbaas/listeners`, {
    method: "POST",
    body: JSON.stringify({ listener: payload }),
  });
}
export async function updateListener(
  id: string,
  patch: UpdateListenerPatch,
): Promise<{ listener: Listener }> {
  const base = serviceBase("octavia");
  return apiFetch(`${base}/lbaas/listeners/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify({ listener: patch }),
  });
}
/** Deleting a listener does NOT delete its pool: Octavia detaches the default
 *  pool and keeps it, with its members and health monitor (see
 *  `Pool.listeners`). */
export async function deleteListener(id: string): Promise<void> {
  const base = serviceBase("octavia");
  await apiFetch<void>(`${base}/lbaas/listeners/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export interface CreatePoolPayload extends PoolTlsFields {
  name: string;
  protocol: Pool["protocol"];
  lb_algorithm: Pool["lb_algorithm"];
  loadbalancer_id: string;
  listener_id?: string;
  session_persistence?: { type: string; cookie_name?: string } | null;
}
export interface UpdatePoolPatch extends PoolTlsFields {
  name?: string;
  /** Mutable, unlike `protocol`. Octavia's PoolPUT schema accepts this field and
   *  rejects `protocol`: a PUT against a nonexistent id answers "Pool … not
   *  found." for the former and "Unknown attribute for argument pool_.pool:
   *  protocol" for the latter, so the schema check runs before the lookup and
   *  separates the two cleanly. */
  lb_algorithm?: Pool["lb_algorithm"];
  session_persistence?: { type: string; cookie_name?: string } | null;
  admin_state_up?: boolean;
}

export async function createPool(payload: CreatePoolPayload): Promise<{ pool: Pool }> {
  const base = serviceBase("octavia");
  return apiFetch(`${base}/lbaas/pools`, {
    method: "POST",
    body: JSON.stringify({ pool: payload }),
  });
}
export async function updatePool(id: string, patch: UpdatePoolPatch): Promise<{ pool: Pool }> {
  const base = serviceBase("octavia");
  return apiFetch(`${base}/lbaas/pools/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify({ pool: patch }),
  });
}
export async function deletePool(id: string): Promise<void> {
  const base = serviceBase("octavia");
  await apiFetch<void>(`${base}/lbaas/pools/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export interface CreateMemberPayload {
  name?: string;
  address: string;
  protocol_port: number;
  weight?: number;
  backup?: boolean;
  /**
   * The Neutron subnet the member's address lives on. CREATE ONLY — Octavia's
   * MemberPUT rejects it, and it is immutable afterwards. Omitted only when the
   * UI could not resolve exactly one subnet for the address; when it can, it is
   * always sent, because the OVN provider driver otherwise guesses the LB's VIP
   * subnet and 501s on anything outside it.
   */
  subnet_id?: string;
}
/** `subnet_id` is create-only, so it is excluded here deliberately. */
export type UpdateMemberPatch = Partial<Omit<CreateMemberPayload, "subnet_id">> & {
  admin_state_up?: boolean;
};

export async function createMember(
  poolId: string,
  payload: CreateMemberPayload,
): Promise<{ member: Member }> {
  const base = serviceBase("octavia");
  return apiFetch(`${base}/lbaas/pools/${encodeURIComponent(poolId)}/members`, {
    method: "POST",
    body: JSON.stringify({ member: payload }),
  });
}
export async function updateMember(
  poolId: string,
  id: string,
  patch: UpdateMemberPatch,
): Promise<{ member: Member }> {
  const base = serviceBase("octavia");
  return apiFetch(
    `${base}/lbaas/pools/${encodeURIComponent(poolId)}/members/${encodeURIComponent(id)}`,
    { method: "PUT", body: JSON.stringify({ member: patch }) },
  );
}
export async function deleteMember(poolId: string, id: string): Promise<void> {
  const base = serviceBase("octavia");
  await apiFetch<void>(
    `${base}/lbaas/pools/${encodeURIComponent(poolId)}/members/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );
}

export interface CreateHealthMonitorPayload {
  /** Optional in Octavia, but without it the detail tree has only a UUID to
   *  render as the monitor's identity. */
  name?: string;
  type: HealthMonitor["type"];
  delay: number;
  timeout: number;
  max_retries: number;
  /** Consecutive failed probes before the member leaves rotation. Octavia
   *  defaults it to 3. */
  max_retries_down?: number;
  pool_id: string;
  http_method?: string;
  url_path?: string;
  expected_codes?: string;
}
export type UpdateHealthMonitorPatch = Partial<
  Omit<CreateHealthMonitorPayload, "type" | "pool_id">
>;

export async function createHealthMonitor(
  payload: CreateHealthMonitorPayload,
): Promise<{ healthmonitor: HealthMonitor }> {
  const base = serviceBase("octavia");
  return apiFetch(`${base}/lbaas/healthmonitors`, {
    method: "POST",
    body: JSON.stringify({ healthmonitor: payload }),
  });
}
export async function updateHealthMonitor(
  id: string,
  patch: UpdateHealthMonitorPatch,
): Promise<{ healthmonitor: HealthMonitor }> {
  const base = serviceBase("octavia");
  return apiFetch(`${base}/lbaas/healthmonitors/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify({ healthmonitor: patch }),
  });
}
export async function deleteHealthMonitor(id: string): Promise<void> {
  const base = serviceBase("octavia");
  await apiFetch<void>(`${base}/lbaas/healthmonitors/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export interface CreateL7PolicyPayload {
  name: string;
  action: L7Policy["action"];
  position: number;
  listener_id: string;
  redirect_pool_id?: string;
  redirect_url?: string;
  redirect_http_code?: number;
}
export type UpdateL7PolicyPatch = Partial<Omit<CreateL7PolicyPayload, "listener_id">>;

export async function createL7Policy(
  payload: CreateL7PolicyPayload,
): Promise<{ l7policy: L7Policy }> {
  const base = serviceBase("octavia");
  return apiFetch(`${base}/lbaas/l7policies`, {
    method: "POST",
    body: JSON.stringify({ l7policy: payload }),
  });
}
export async function updateL7Policy(
  id: string,
  patch: UpdateL7PolicyPatch,
): Promise<{ l7policy: L7Policy }> {
  const base = serviceBase("octavia");
  return apiFetch(`${base}/lbaas/l7policies/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify({ l7policy: patch }),
  });
}
export async function deleteL7Policy(id: string): Promise<void> {
  const base = serviceBase("octavia");
  await apiFetch<void>(`${base}/lbaas/l7policies/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}
