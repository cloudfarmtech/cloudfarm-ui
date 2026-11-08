/**
 * neutron.ts — thin typed client for the Neutron (Network) v2.0 API.
 *
 * Only the methods needed by the create flow are implemented (YAGNI).
 * Neutron uses no microversion header — the version is in the URL (/v2.0/).
 */

import { apiFetch } from "@/lib/api";
import { coalesce } from "./coalesce";
import { serviceBase } from "@/lib/openstack/catalog";

// ---------------------------------------------------------------------------
// Response type shapes
// ---------------------------------------------------------------------------

export interface Network {
  id: string;
  name: string;
  status: "ACTIVE" | "BUILD" | "DOWN" | "ERROR";
  admin_state_up: boolean;
  shared: boolean;
  "router:external": boolean;
  /**
   * Provider network type as it arrives on the wire — Neutron sends the
   * colon-prefixed key `provider:network_type` (admin-read-only; absent for
   * tenant networks). `provider_network_type` is kept for back-compat.
   */
  "provider:network_type"?: string;
  provider_network_type?: string;
  /** Provider segment id (admin-read-only; pairs with `provider:network_type`). */
  "provider:segmentation_id"?: number | string;
  subnets: string[];
  mtu?: number;
  port_security_enabled?: boolean;
  availability_zones?: string[];
  tags?: string[];
  project_id?: string;
  /** Free-text description (mutable via PUT). */
  description?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface SecurityGroup {
  id: string;
  name: string;
  description: string;
  security_group_rules: SecurityGroupRule[];
  /** RBAC-shared (read-only display). */
  shared?: boolean;
  /** Owning project (admin column / project chip). */
  project_id?: string;
  tenant_id?: string;
  /** Stateful flag (Neutron default true — never sent on create per the contract). */
  stateful?: boolean;
  tags?: string[];
  revision_number?: number;
  created_at?: string;
  updated_at?: string;
}

export interface SecurityGroupRule {
  id: string;
  direction: "ingress" | "egress";
  protocol: string | null;
  port_range_min: number | null;
  port_range_max: number | null;
  remote_ip_prefix: string | null;
  /** Peer security-group id (intra/inter-group rule); null when CIDR/Any. */
  remote_group_id?: string | null;
  ethertype: "IPv4" | "IPv6";
  /** Free-text description (optional). */
  description?: string | null;
  /** The owning group's id (present on the embedded list + on create response). */
  security_group_id?: string;
}

export interface FixedIp {
  subnet_id: string;
  ip_address: string;
}

export interface Subnet {
  id: string;
  name: string;
  /** CIDR of the subnet, e.g. "10.0.4.0/24". */
  cidr: string;
  network_id: string;
  ip_version: 4 | 6;
  /** Gateway IP, or null when the subnet has no gateway. */
  gateway_ip?: string | null;
  enable_dhcp?: boolean;
  dns_nameservers?: string[];
  /**
   * The address ranges IPAM allocates from. Neutron always returns at least one
   * (it derives a default covering the CIDR), and a PUT that omits the key keeps
   * the current pools while one that sends it REPLACES them wholesale — which is
   * why the Edit-subnet dialog has to prefill from here rather than open blank.
   */
  allocation_pools?: Array<{ start?: string; end?: string }>;
  /** Extra routes pushed to instances over DHCP. Replaced wholesale, as above. */
  host_routes?: Array<{ destination?: string; nexthop?: string }>;
}

/**
 * A Neutron DHCP agent binding (admin-only `GET /networks/{id}/dhcp-agents`).
 * Surfaces in the detail page's admin DHCP-agents section.
 */
export interface DhcpAgent {
  id: string;
  /** The host the agent runs on. */
  host: string;
  /** Agent heartbeat liveness. */
  alive: boolean;
  admin_state_up: boolean;
  agent_type?: string;
  binary?: string;
}

/** An `allowed_address_pairs` entry (IP + optional MAC). */
export interface AllowedAddressPair {
  ip_address: string;
  mac_address?: string;
}

/**
 * A Neutron port. Ports carry no `availability_zone` — networks and routers do,
 * a port does not — so a port surface omits that slot rather than inventing one.
 */
export interface Port {
  id: string;
  name: string;
  /**
   * Port status is not Nova status and needs its own map. `DOWN` is benign: it
   * is the normal state of an unattached or admin-down port, so it maps to a
   * neutral bucket, never to error.
   */
  status: "ACTIVE" | "BUILD" | "DOWN" | "ERROR" | "N/A";
  network_id: string;
  mac_address: string;
  fixed_ips: FixedIp[];
  device_id: string;
  /**
   * Who owns the port. The empty string means unattached and fully
   * user-manageable; any non-empty value means another service owns it and it is
   * read-only here. An INSTANCE port is the middle case — real user
   * configuration whose lifecycle belongs to the instance — and is
   * `compute:<availability zone>`, not a fixed `compute:nova` (`compute:kuryr`
   * is a container port and system-managed). `isInstanceOwner` in
   * `src/app/[type]/_components/_lib/port-model.ts` is the one predicate. The
   * raw token never reaches user copy. `device_owner` and `device_id` change
   * through Nova or the router, never through a port PUT.
   */
  device_owner: string;
  security_groups: string[];
  admin_state_up: boolean;
  // Extended, all OPTIONAL — the floating-ip / SG-ports readers never touch
  // these; the ports resource (list/detail) reads the full object.
  description?: string;
  port_security_enabled?: boolean;
  allowed_address_pairs?: AllowedAddressPair[];
  "binding:vnic_type"?: string;
  project_id?: string;
  tenant_id?: string;
  tags?: string[];
  created_at?: string;
  updated_at?: string;
  dns_name?: string;
  dns_domain?: string;
  qos_policy_id?: string | null;
  revision_number?: number;
}

/**
 * The associated port, inlined on the floating IP by the `fip-port-details`
 * extension (enabled on most clouds); `null` when unassociated. When present it
 * lets the list resolve the attached instance WITHOUT a second `GET /ports`
 * round-trip (`device_id` → server). It gives the instance's id, never its name
 * — the name still costs `GET /servers/{device_id}`. Absent on clouds without
 * the extension — the list then falls back to the ONE batched ports read, and
 * both paths must reach the same attachment.
 */
export interface FloatingIpPortDetails {
  name?: string | null;
  network_id?: string | null;
  device_id?: string | null;
  device_owner?: string | null;
  status?: string | null;
  admin_state_up?: boolean | null;
  fixed_ips?: FixedIp[];
}

export interface FloatingIp {
  id: string;
  floating_ip_address: string;
  floating_network_id: string;
  /**
   * `null` does NOT mean free. A floating IP whose only job is port forwarding
   * reads `port_id: null`, `fixed_ip_address: null`, `status: ACTIVE`; it is in
   * use when it holds a port OR forwards ports (see `port_forwardings`).
   */
  port_id: string | null;
  fixed_ip_address: string | null;
  /**
   * Not a gate. `ERROR` means the L3 agent failed to program NAT — a real fault
   * to show — but Neutron accepts the associate PUT and the DELETE in any
   * status. `DOWN` is benign on an unassociated address and maps to a neutral
   * bucket, never to error.
   */
  status: "ACTIVE" | "DOWN" | "ERROR";
  /** Free-text description (mutable via PUT). */
  description?: string | null;
  /** Bound QoS policy id, or null. Present only when the `qos-fip` extension is
   *  enabled; resolved to the policy name for the list. (`qos_network_policy_id`
   *  is a different, read-only attribute from `qos-fip-network-policy`; probing
   *  `qos-fip` says nothing about it.) */
  qos_policy_id?: string | null;
  /**
   * The router that routes this floating IP, or null. A result, not a
   * precondition: Neutron computes it during the associate, so a null value
   * blocks nothing. A port-forwarding create sets it and deleting the last
   * forwarding clears it, so those writes change this field too.
   */
  router_id?: string | null;
  created_at?: string;
  updated_at?: string;
  /** Owning project (admin-visible; drives the admin-only Project column). */
  project_id?: string;
  /** `fip-port-details` extension — the associated port inlined (avoids N+1). */
  port_details?: FloatingIpPortDetails | null;
  /**
   * `expose-port-forwarding-in-fip` extension — the floating IP's port
   * forwardings inlined. A non-empty array means the address is in use and that
   * Neutron will refuse both `associate` and `release` with a 409.
   *
   * Absence proves NOTHING. This is a different extension from the
   * `floating-ip-port-forwarding` that serves the forwardings themselves, and
   * the dependency runs one way — a cloud can serve them without inlining
   * them. Only `GET /floatingips/{id}/port_forwardings` settles the question.
   *
   * Each element is a WHITELIST, not the whole forwarding:
   * `_extend_floatingip_dict` keeps `id`, `internal_ip_address`, `protocol`,
   * `internal_port`, `external_port` and `internal_port_id`, and pops the rest —
   * `description` and BOTH range attributes are never inlined. Only `id` and
   * `internal_port_id` vary by release (Yoga carries neither).
   *
   * The trap is not the release variance, it is that two of the survivors are
   * emitted CONDITIONALLY: `_modify_single_ports_from_db` adds `external_port`
   * only when that side's range start equals its end, and `internal_port` only
   * when the internal one does, independently. A range rule therefore arrives
   * with NO port numbers and no range pair to fall back to — unlike the
   * sub-collection, which carries both forms. Anything reading the contents has
   * to treat each port as possibly absent; `toFipForwardingSummary` is the one
   * reader that does, and it is where that rule is written down.
   */
  port_forwardings?: FloatingIpPortForwarding[] | null;
  /** `dns-integration` extension, set at allocation and immutable afterwards. */
  dns_name?: string | null;
  dns_domain?: string | null;
  /** `standard-attr-tag`. Written through `/floatingips/{id}/tags`, NEVER the
   *  floating-IP PUT body — Neutron refuses `tags` there. */
  tags?: string[];
}

/** A Neutron API extension descriptor (`GET /v2.0/extensions` → `{ extensions }`). */
export interface NeutronExtension {
  alias: string;
  name: string;
  description?: string;
}

/** A Neutron QoS policy (`GET /v2.0/qos/policies` → `{ policies }`). */
export interface QosPolicy {
  id: string;
  name: string;
  description?: string;
  shared?: boolean;
  project_id?: string;
}

/**
 * One row of Neutron's detailed quota response. Note the key is `used`, NOT
 * `in_use` — Neutron spells this differently from Nova and Cinder, and the
 * mapper below is the only place that difference is allowed to matter.
 *
 * `limit` is `-1` when the operator set no ceiling.
 */
export interface NeutronQuotaDetail {
  used: number;
  limit: number;
  reserved: number;
}

/**
 * `GET /v2.0/quotas/{project}/details.json` → `{ quota }`. Typed to the seven
 * counters the Overview prints. Neutron may emit more depending on loaded
 * extensions (rbac_policy, subnetpool, …); they are not transcribed on spec.
 */
export interface NeutronQuotaSet {
  network: NeutronQuotaDetail;
  subnet: NeutronQuotaDetail;
  port: NeutronQuotaDetail;
  router: NeutronQuotaDetail;
  floatingip: NeutronQuotaDetail;
  security_group: NeutronQuotaDetail;
  security_group_rule: NeutronQuotaDetail;
}

// ---------------------------------------------------------------------------
// Neutron client functions
// ---------------------------------------------------------------------------
/**
 * The project's network quotas WITH usage — the `--network` half of
 * `openstack quota list`, the only source this console takes quota figures
 * from.
 *
 * Sends `GET /v2.0/quotas/{project_id}/details.json`. The `/details` form is
 * required: plain `GET /v2.0/quotas/{project_id}` returns bare ceilings with
 * no usage, and a rail needs both numbers from one read.
 *
 * `get_quota_details` is project-readable for the caller's own project under
 * Neutron's default policy; another project's id is admin-only, and this
 * client only ever passes the session's active project.
 */
export async function getQuotaDetails(
  projectId: string,
): Promise<{ quota: NeutronQuotaSet }> {
  const base = serviceBase("neutron");
  return apiFetch(
    `${base}/quotas/${encodeURIComponent(projectId)}/details.json`,
  );
}


/** List all networks visible to the current project. */
export async function listNetworks(
  params?: Record<string, string>,
): Promise<{ networks: Network[] }> {
  const base = serviceBase("neutron");
  const query = params ? `?${new URLSearchParams(params).toString()}` : "";
  const url = `${base}/networks${query}`;
  // Coalesced — see `coalesce.ts`. The key is the resolved URL, so a filtered
  // read (`router:external=true`) never joins the unfiltered one.
  return coalesce(url, () => apiFetch(url));
}

/** Fetch a single network by id (GET /v2.0/networks/{id} → `{ network }`). */
export async function getNetwork(id: string): Promise<{ network: Network }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/networks/${encodeURIComponent(id)}`);
}

/**
 * List the DHCP agents currently serving a network (admin-only:
 * `GET /v2.0/networks/{id}/dhcp-agents` → `{ agents }`). The detail page only
 * calls this in admin mode.
 */
export async function listNetworkDhcpAgents(
  id: string,
): Promise<{ agents: DhcpAgent[] }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/networks/${encodeURIComponent(id)}/dhcp-agents`);
}

/**
 * Update mutable network properties (PUT /v2.0/networks/{id} → `{ network }`).
 *
 * `shared` and `router:external` are admin-only and only sent when the caller
 * is admin. Synchronous 200 returns the updated network. Direct transport:
 * straight to Neutron via the proxy + X-Auth-Token.
 */
export interface UpdateNetworkPatch {
  name?: string;
  description?: string | null;
  admin_state_up?: boolean;
  mtu?: number;
  port_security_enabled?: boolean;
  /** admin-only. */
  shared?: boolean;
  /** admin-only — the colon key Neutron expects. */
  "router:external"?: boolean;
}

export async function updateNetwork(
  id: string,
  patch: UpdateNetworkPatch,
): Promise<{ network: Network }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/networks/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify({ network: patch }),
  });
}

/**
 * Replace the network's entire tag set (PUT /v2.0/networks/{id}/tags → `{ tags }`).
 * Neutron REPLACES the whole set on PUT, so the dialog submits the full intended
 * list.
 */
export async function replaceNetworkTags(
  id: string,
  tags: string[],
): Promise<{ tags: string[] }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/networks/${encodeURIComponent(id)}/tags`, {
    method: "PUT",
    body: JSON.stringify({ tags }),
  });
}

/**
 * POST /v2.0/networks create body (Direct transport:
 * straight to Neutron via the proxy + X-Auth-Token, NOT skyline `/extension/*`).
 *
 * `shared`, `router:external` and the `provider:*` keys are admin-read-write and
 * 403 for project users — the create screen only includes them when the role
 * exposes the admin block, and forwards them as-is. Neutron expects the
 * colon-prefixed provider/router keys verbatim.
 */
export interface CreateNetworkBody {
  name: string;
  admin_state_up?: boolean;
  port_security_enabled?: boolean;
  description?: string;
  mtu?: number;
  availability_zone_hints?: string[];
  /** admin-only. */
  shared?: boolean;
  /** admin-only — the colon key Neutron expects. */
  "router:external"?: boolean;
  /** admin-only — provider segment type (vxlan / vlan / flat / geneve). */
  "provider:network_type"?: string;
}

/** Create a network (POST /v2.0/networks → `{ network }`). Synchronous 201. */
export async function createNetwork(
  body: CreateNetworkBody,
): Promise<{ network: Network }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/networks`, {
    method: "POST",
    body: JSON.stringify({ network: body }),
  });
}

/** POST /v2.0/subnets create body fields the Add-subnet dialog submits. */
export interface CreateSubnetBody {
  network_id: string;
  ip_version: 4 | 6;
  cidr: string;
  name?: string;
  gateway_ip?: string | null;
  enable_dhcp?: boolean;
  dns_nameservers?: string[];
  /** Allocation pools (start/end IP ranges) the subnet hands out. */
  allocation_pools?: Array<{ start: string; end: string }>;
  /** Static host routes (destination CIDR → nexthop). */
  host_routes?: Array<{ destination: string; nexthop: string }>;
  /** IPv6 only — address autoconfiguration mode (slaac / dhcpv6-*). */
  ipv6_address_mode?: string;
  /** IPv6 only — router-advertisement mode (slaac / dhcpv6-*). */
  ipv6_ra_mode?: string;
}

/** Create a subnet on a network (POST /v2.0/subnets → `{ subnet }`). */
export async function createSubnet(
  body: CreateSubnetBody,
): Promise<{ subnet: Subnet }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/subnets`, {
    method: "POST",
    body: JSON.stringify({ subnet: body }),
  });
}

/**
 * Update mutable subnet properties (PUT /v2.0/subnets/{id} → `{ subnet }`).
 * `cidr` / `ip_version` are immutable in Neutron and are never sent.
 */
export interface UpdateSubnetPatch {
  name?: string;
  gateway_ip?: string | null;
  enable_dhcp?: boolean;
  dns_nameservers?: string[];
  /** Allocation pools (start/end IP ranges) the subnet hands out. */
  allocation_pools?: Array<{ start: string; end: string }>;
  /** Static host routes (destination CIDR → nexthop). */
  host_routes?: Array<{ destination: string; nexthop: string }>;
}

export async function updateSubnet(
  id: string,
  patch: UpdateSubnetPatch,
): Promise<{ subnet: Subnet }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/subnets/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify({ subnet: patch }),
  });
}

/**
 * Delete a subnet (DELETE /v2.0/subnets/{id} → 204). Neutron rejects with 409
 * (`SubnetInUse`) while any port still holds an IP from the subnet — the caller
 * surfaces that reason honestly.
 */
export async function deleteSubnet(id: string): Promise<void> {
  const base = serviceBase("neutron");
  await apiFetch<void>(`${base}/subnets/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

/**
 * Delete a network (DELETE /v2.0/networks/{id} → 204 No Content).
 *
 * Neutron CASCADES the network's own subnets and its DHCP port automatically.
 * It REJECTS the delete (409 `NetworkInUse`) while any compute or
 * router-interface port is still attached — the list runs a ports pre-flight
 * (skyline `GET /extension/ports?network_id=`) to skip those up front, but
 * Neutron stays the final authority (a 409 here surfaces honestly on the toast).
 *
 * Direct transport: the write goes straight to Neutron
 * via the proxy + X-Auth-Token, NOT skyline `/extension/*` (read-only).
 */
export async function deleteNetwork(id: string): Promise<void> {
  const base = serviceBase("neutron");
  await apiFetch<void>(`${base}/networks/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

/**
 * List security groups for the current project (GET /v2.0/security-groups →
 * `{ security_groups }`). Each group embeds its `security_group_rules`, so the
 * list is a SINGLE GET — the rule count and the hover mini-table both read the
 * embedded rules (no per-row join). Direct Neutron via the proxy + X-Auth-Token.
 */
export async function listSecurityGroups(): Promise<{ security_groups: SecurityGroup[] }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/security-groups`);
}

/** Fetch a single security group + its embedded rules (GET → `{ security_group }`). */
export async function getSecurityGroup(
  id: string,
): Promise<{ security_group: SecurityGroup }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/security-groups/${encodeURIComponent(id)}`);
}

/**
 * Create a security group (POST /v2.0/security-groups → `{ security_group }`,
 * 201). Body carries name + description only; `stateful` is intentionally NOT
 * sent (Neutron default true). Neutron seeds the new group with default rules
 * (typically IPv4 + IPv6 egress) — the created group is never blank. The
 * actual count rides in the response's `security_group_rules` — never
 * hard-coded by callers.
 */
export interface CreateSecurityGroupBody {
  name: string;
  description?: string;
}

export async function createSecurityGroup(
  body: CreateSecurityGroupBody,
): Promise<{ security_group: SecurityGroup }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/security-groups`, {
    method: "POST",
    body: JSON.stringify({ security_group: body }),
  });
}

/** Update a security group's name / description (PUT → `{ security_group }`). */
export interface UpdateSecurityGroupPatch {
  name?: string;
  description?: string;
}

export async function updateSecurityGroup(
  id: string,
  patch: UpdateSecurityGroupPatch,
): Promise<{ security_group: SecurityGroup }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/security-groups/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify({ security_group: patch }),
  });
}

/**
 * Delete a security group (DELETE /v2.0/security-groups/{id} → 204).
 *
 * Neutron rejects with 409 `SecurityGroupInUse` while any port still references
 * the group, and with `SecurityGroupCannotRemoveDefault` for the project's
 * `default` group. The caller surfaces Neutron's message verbatim — there is no
 * client pre-flight beyond the default-group guard.
 */
export async function deleteSecurityGroup(id: string): Promise<void> {
  const base = serviceBase("neutron");
  await apiFetch<void>(`${base}/security-groups/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

/**
 * Create a security-group rule (POST /v2.0/security-group-rules →
 * `{ security_group_rule }`, 201). `security_group_id` is injected from the
 * detail context; exactly one of `remote_ip_prefix` / `remote_group_id` (or
 * neither = Any) is sent. ICMP type/code ride in the two port fields. Neutron
 * 400s an invalid combo and 409s a duplicate — the caller validates first and
 * surfaces both honestly.
 */
export interface CreateSecurityGroupRuleBody {
  security_group_id: string;
  direction: "ingress" | "egress";
  ethertype: "IPv4" | "IPv6";
  protocol?: string | null;
  port_range_min?: number | null;
  port_range_max?: number | null;
  remote_ip_prefix?: string;
  remote_group_id?: string;
  description?: string;
}

export async function createSecurityGroupRule(
  body: CreateSecurityGroupRuleBody,
): Promise<{ security_group_rule: SecurityGroupRule }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/security-group-rules`, {
    method: "POST",
    body: JSON.stringify({ security_group_rule: body }),
  });
}

/**
 * Delete a security-group rule (DELETE /v2.0/security-group-rules/{id} → 204).
 * Rules are create+delete only — Neutron has no rule-update endpoint.
 */
export async function deleteSecurityGroupRule(id: string): Promise<void> {
  const base = serviceBase("neutron");
  await apiFetch<void>(`${base}/security-group-rules/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

/**
 * List subnets visible to the current project.
 *
 * Used by the port attach-mode picker to resolve `port.fixed_ips[].subnet_id`
 * → subnet name + CIDR. Accepts optional filter params (e.g. `{ network_id }`),
 * though the create flow fetches the full project-visible set and joins by id.
 */
export async function listSubnets(
  params?: Record<string, string>,
): Promise<{ subnets: Subnet[] }> {
  const base = serviceBase("neutron");
  const query = params ? `?${new URLSearchParams(params).toString()}` : "";
  return apiFetch(`${base}/subnets${query}`);
}

/**
 * List ports. Accepts optional filter params, e.g. `{ device_id: serverId }`.
 *
 * Do NOT filter by device_owner — an instance port is `compute:<az>`, which
 * varies by AZ (see `Port.device_owner`). Filter only by device_id.
 */
export async function listPorts(
  params?: Record<string, string>,
): Promise<{ ports: Port[] }> {
  const base = serviceBase("neutron");
  const query = params ? `?${new URLSearchParams(params).toString()}` : "";
  const url = `${base}/ports${query}`;
  // Coalesced — see `coalesce.ts`.
  return coalesce(url, () => apiFetch(url));
}

/**
 * Create a Neutron port (POST /v2.0/ports).
 *
 * Used by the attach-interface "specific subnet" flow: Nova `POST /os-interface`
 * does NOT accept `subnet_id` (its `fixed_ips` takes only an `ip_address`), so
 * to honor a chosen subnet we create a port pinned to that subnet here, then
 * attach it by `port_id` in a second Nova call (see `planAttachInterface`).
 * `fixed_ips[].ip_address` is optional — omit it to let Neutron pick a free IP
 * in the subnet.
 */
export async function createPort(body: {
  network_id: string;
  fixed_ips?: Array<{ subnet_id?: string; ip_address?: string }>;
  name?: string;
  description?: string;
  admin_state_up?: boolean;
  security_groups?: string[];
  port_security_enabled?: boolean;
  allowed_address_pairs?: AllowedAddressPair[];
  "binding:vnic_type"?: string;
}): Promise<{ port: Port }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/ports`, {
    method: "POST",
    body: JSON.stringify({ port: body }),
  });
}

/** Fetch a single port (GET /v2.0/ports/{id} → `{ port }`). */
export async function getPort(id: string): Promise<{ port: Port }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/ports/${encodeURIComponent(id)}`);
}

/**
 * Mutable slice of a port PUT body (PUT /v2.0/ports/{id} → `{ port }`).
 *
 * `name`, `description`, `admin_state_up` and `tags` (through the tags
 * sub-resource) are freely editable. The rest have conditions:
 *   - `security_groups` and `allowed_address_pairs` require
 *     `port_security_enabled = true`;
 *   - disabling `port_security_enabled` requires the port to hold no security
 *     groups and no allowed address pairs first, else 409;
 *   - replacing `fixed_ips` reassigns addresses — a connectivity drop on a live
 *     port.
 * `mac_address` is writable only while the port is unbound, and
 * `binding:host_id` / `binding:profile` are `rule:admin_only`; neither is part
 * of this patch. `network_id`, `status`, `id`, the timestamps and
 * `revision_number` are immutable.
 */
export type PortPatch = Partial<{
  name: string;
  description: string;
  admin_state_up: boolean;
  security_groups: string[];
  port_security_enabled: boolean;
  allowed_address_pairs: AllowedAddressPair[];
  fixed_ips: Array<{ subnet_id?: string; ip_address?: string }>;
  "binding:vnic_type": string;
}>;

/** Update mutable port properties (PUT /v2.0/ports/{id} → `{ port }`). */
export async function updatePort(id: string, patch: PortPatch): Promise<{ port: Port }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/ports/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify({ port: patch }),
  });
}

/**
 * Delete a port (DELETE /v2.0/ports/{id} → 204). Neutron 409s on any bound or
 * system-owned port — router interfaces and gateways, DHCP, floating-IP, SNAT,
 * Octavia and kuryr ports. A router interface is removed through the router
 * (`removeRouterInterface`), and an instance port is detached through Nova
 * (`DELETE /servers/{id}/os-interface/{port_id}`, `detachInterface` in
 * `nova.ts`), never by deleting the port. The caller surfaces the API message
 * verbatim (CONTRIBUTING.md, "Required states").
 */
export async function deletePort(id: string): Promise<void> {
  const base = serviceBase("neutron");
  await apiFetch(`${base}/ports/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/** Replace a port's entire tag set (PUT /v2.0/ports/{id}/tags → `{ tags }`). */
export async function replacePortTags(id: string, tags: string[]): Promise<{ tags: string[] }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/ports/${encodeURIComponent(id)}/tags`, {
    method: "PUT",
    body: JSON.stringify({ tags }),
  });
}

/**
 * Allocate a floating IP from an external network.
 *
 * `body.floatingip` must include `floating_network_id` and, when a port is
 * specified, `port_id` + `fixed_ip_address` (required when port has > 1 fixed IP).
 *
 * `FloatingIPPortAlreadyAssociated` is about the port's FIXED IP, not the
 * address being allocated — the new address cannot already be associated with
 * anything. Both callers therefore say "That fixed IP already has a floating
 * IP. Detach it first, or attach another interface.": the instance detail
 * page's Assign floating IP dialog (`use-server-param-actions.ts`'s
 * `friendly409`) and the Create Instance flow (`[type]/new/_lib/fip.ts`). They
 * are listed here together because they drifted once already, with one of
 * them blaming the wrong resource.
 */
export async function createFloatingIp(body: {
  floatingip: {
    floating_network_id: string;
    port_id?: string;
    fixed_ip_address?: string;
    /**
     * Optional external subnet to allocate the address from. Neutron accepts
     * `subnet_id` on POST /floatingips alongside `floating_network_id`; the
     * assign-floating-IP "allocate from external network" branch threads it
     * through when the operator picks a specific external subnet.
     */
    subnet_id?: string;
  };
}): Promise<{ floatingip: FloatingIp }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/floatingips`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/**
 * List floating IPs visible to the project. Optional filters, e.g.
 * `{ port_id: <port> }`. The instance-detail Networks section lists all FIPs
 * and groups them by `port_id` to fill the floating-IP column per interface.
 */
export async function listFloatingIps(
  params?: Record<string, string>,
): Promise<{ floatingips: FloatingIp[] }> {
  const base = serviceBase("neutron");
  const query = params ? `?${new URLSearchParams(params).toString()}` : "";
  return apiFetch(`${base}/floatingips${query}`);
}

/**
 * One floating-IP port forwarding (`floating-ip-port-forwarding` extension).
 *
 * Read ONLY through the sub-collection below, never through the `port_forwardings`
 * array the `expose-port-forwarding-in-fip` extension inlines on the floating IP:
 * Neutron filters that inlined copy to a fixed subset that differs by release
 * (Yoga carried neither `id` nor `internal_port_id`) and never includes
 * `description` or the port-range attributes. The inlined array is good for one
 * thing — knowing whether any forwarding EXISTS — and that is all this product
 * reads it for.
 */
export interface FloatingIpPortForwarding {
  id: string;
  protocol: string;
  /** The port on the floating (external) side. */
  external_port?: number | null;
  /** The address + port on the internal side. */
  internal_ip_address?: string | null;
  internal_port?: number | null;
  internal_port_id?: string | null;
  /**
   * `floating-ip-port-forwarding-port-ranges`. Documented as mutually
   * exclusive with the singular port attributes above on a request body, but
   * nothing refuses a create/update that sets both — the singular silently
   * wins (see `PortForwardingWrite`). A RESPONSE is not exclusive either: a
   * single-port forwarding comes back carrying both the singular and the range
   * pair (`external_port: 8080, external_port_range: "8080:8080"`), because
   * `modify_fields_from_db` always emits the range pair when the DB row has a
   * start/end and additionally emits the singular pair when start == end.
   * Prefer the singular attribute when reading a forwarding back, or every
   * single-port rule renders as a degenerate range; see `toPortForwardingRow`.
   */
  external_port_range?: string | null;
  internal_port_range?: string | null;
  /** `floating-ip-port-forwarding-description`. */
  description?: string | null;
}

/**
 * List a floating IP's port forwardings
 * (`GET /v2.0/floatingips/{id}/port_forwardings` → `{ port_forwardings }`).
 *
 * Gated on the `floating-ip-port-forwarding` extension — probe before calling;
 * a cloud without it answers 404 on the whole sub-collection, and the section is
 * hidden rather than shown empty. This is the only authoritative read; the
 * inlined `FloatingIp.port_forwardings` is a seed, not an answer.
 *
 * The list can shrink with no action on screen: Neutron silently deletes every
 * forwarding whose `internal_ip_address` is no longer among its port's
 * `fixed_ips`, on port update and delete. A vanished row is not an error.
 * (upstream: `_process_port_request` in Neutron's port-forwarding service
 * plugin; upstream source; not observed)
 */
export async function listFloatingIpPortForwardings(
  id: string,
): Promise<{ port_forwardings: FloatingIpPortForwarding[] }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/floatingips/${encodeURIComponent(id)}/port_forwardings`);
}

/**
 * A port forwarding's writable body — the same attribute set on POST and PUT
 * (`fields_no_update` is only `id` and `floatingip_id`), so re-pointing an
 * existing rule at a different port is an ordinary update, not delete+recreate.
 *
 * Required on POST: `protocol`, `internal_port_id`, `internal_ip_address`, and
 * one port form per side. The singular ports carry no server-side default
 * UNLESS `floating-ip-port-forwarding-port-ranges` is enabled, so on a cloud
 * without that extension they are mandatory too.
 *
 * Send exactly ONE form per side, and ALWAYS both sides. Neither rule is
 * enforced by Neutron, and each failure is worse than a 400:
 *   - both forms on one side: nothing refuses it. `modify_fields_to_db` writes
 *     the range first and the singular second, so the singular silently WINS
 *     and the range is discarded — the operator gets a rule they did not ask
 *     for.
 *   - neither form on a side: POST fills the singular with `None`, and
 *     `_check_port_collisions` then formats it into the string `"None:None"`
 *     and calls `int()` on it — a 500, not a fault anyone can read.
 * (upstream: Neutron's `pf_plugin.py` and `objects/port_forwarding.py`;
 * upstream source; not observed)
 *
 * A range is COLON-separated on the wire ("9000:9010"), the same spelling the
 * response uses — the product's `-` is a display form and never leaves the UI.
 *
 * Width rule (`_validate_ranges`): the two ranges must span the same number of
 * ports, OR the internal side may be a single port that receives every external
 * one (fan-in). A single external port with an internal RANGE is refused 400.
 *
 * Extension aliases decide what a body may carry: without
 * `floating-ip-port-forwarding-port-ranges` the range attributes do not exist
 * and the singular ports are mandatory; without
 * `floating-ip-port-forwarding-description` a body carrying `description` is
 * refused 400. `floating-ip-port-forwarding-detail` only signals that the
 * INLINED array carries `id` + `internal_port_id`.
 */
export interface PortForwardingWrite {
  /** `tcp` / `udp`. Neutron validates six values, but only these two are safe
   *  under both L3 drivers — the OVN path raises a 500 on the other four. */
  protocol?: string;
  internal_port_id?: string;
  internal_ip_address?: string;
  external_port?: number;
  internal_port?: number;
  /** "9000:9010" — `floating-ip-port-forwarding-port-ranges` only. */
  external_port_range?: string;
  internal_port_range?: string;
  /** `floating-ip-port-forwarding-description` only — omit the key entirely on a
   *  cloud without that extension, which answers 400 on an unknown attribute. */
  description?: string;
}

/**
 * Create one port forwarding
 * (`POST /v2.0/floatingips/{id}/port_forwardings` → `{ port_forwarding }`).
 *
 * Refused 409 `FloatingIPPortAlreadyAssociated` when the address is bound to a
 * port, so the create affordance belongs only to an unassociated address. A
 * create also sets the floating IP's own `router_id`, so it invalidates the
 * floating-IP read too — not only this sub-collection.
 *
 * Every forwarding on one address is pinned to one router: the first create
 * resolves a router and sets `router_id`, and `_check_router_match` refuses any
 * later one behind a different router with a 400. It is the one eligibility
 * rule a client cannot discover from the candidate port alone. Router
 * reachability resolves per SUBNET, not per network, so a picker that
 * approximates it from networks can offer a multi-subnet port Neutron then
 * refuses — the safe direction, and the submit fault names the subnet.
 */
export async function createFloatingIpPortForwarding(
  id: string,
  body: PortForwardingWrite,
): Promise<{ port_forwarding: FloatingIpPortForwarding }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/floatingips/${encodeURIComponent(id)}/port_forwardings`, {
    method: "POST",
    body: JSON.stringify({ port_forwarding: body }),
  });
}

/**
 * Update one port forwarding
 * (`PUT /v2.0/floatingips/{id}/port_forwardings/{pfId}` → `{ port_forwarding }`).
 *
 * Genuinely partial — `fill_post_defaults` runs on create only, so an omitted
 * key is left alone rather than nulled. With ONE exception that must be honoured
 * by the caller: when the update changes `internal_port_id`, send the whole
 * socket (`internal_port_id`, `internal_ip_address`, `protocol` and the side's
 * port form). `_check_router_match` reads `pf_dict['internal_port']` by
 * subscript on the re-point path, so a sparse body raises a KeyError — a 500 in
 * place of the 400 that says the new port is behind a different router. Sending
 * the full socket also re-validates the address against the NEW port's
 * `fixed_ips`, which a sparse body would skip.
 *
 * Two holes no body closes, both on a genuine RANGE rule (upstream source; not
 * observed):
 *   - re-pointing it at a port behind a DIFFERENT router is a 500: the rule
 *     correctly carries no `internal_port`, which is the key the subscript
 *     reads, and adding one would make Neutron write a single port instead. The
 *     port picker refusing that candidate is what keeps it off the screen.
 *   - any PUT can be refused 400 "Another port forwarding entry with the same
 *     attributes already exists" even when it only changes the description:
 *     `_check_port_forwarding_update` compares `external_port`, which is unset
 *     (`None`) on every range rule, so two disjoint range rules of the same
 *     protocol on one address compare equal. Show the fault without hanging it
 *     on the External port field; delete-and-recreate is the way round.
 */
export async function updateFloatingIpPortForwarding(
  id: string,
  pfId: string,
  body: PortForwardingWrite,
): Promise<{ port_forwarding: FloatingIpPortForwarding }> {
  const base = serviceBase("neutron");
  return apiFetch(
    `${base}/floatingips/${encodeURIComponent(id)}/port_forwardings/${encodeURIComponent(pfId)}`,
    { method: "PUT", body: JSON.stringify({ port_forwarding: body }) },
  );
}

/**
 * Delete one port forwarding
 * (`DELETE /v2.0/floatingips/{id}/port_forwardings/{pfId}`).
 *
 * Nothing gates it — the plugin has no guard beyond existence. Deleting the LAST
 * forwarding on an address resets its `router_id` to null and unpins it, which
 * is why this invalidates the floating-IP read as well.
 */
export async function deleteFloatingIpPortForwarding(
  id: string,
  pfId: string,
): Promise<void> {
  const base = serviceBase("neutron");
  await apiFetch<void>(
    `${base}/floatingips/${encodeURIComponent(id)}/port_forwardings/${encodeURIComponent(pfId)}`,
    { method: "DELETE" },
  );
}

/**
 * Read ONE floating IP (`GET /v2.0/floatingips/{id}` → `{ floatingip }`) — the
 * PRIMARY read behind the floating-IP detail page (`/floating-ips/[id]`).
 *
 * Returns the same object shape the collection read does, `port_details`
 * included where the `fip-port-details` extension is enabled — so the detail
 * page resolves the attached instance without a second `GET /ports/{id}`.
 * A missing or foreign id answers 404, which the caller maps to the page's
 * not-found state rather than to an error.
 */
export async function getFloatingIp(id: string): Promise<{ floatingip: FloatingIp }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/floatingips/${encodeURIComponent(id)}`);
}

/**
 * Associate an existing floating IP with a port.
 *
 * PUT /v2.0/floatingips/{id} with `{ floatingip: { port_id } }`.
 *
 * Refused 409 `FipInUseByPortForwarding` while the address forwards ports. A
 * third refusal is about the TARGET port, not the address: when that port
 * already has forwardings and its router is distributed, Neutron raises
 * `PortHasPortForwarding` as a 400; on a legacy or HA router the same associate
 * is allowed. (upstream: `_check_port_has_port_forwarding` in Neutron's
 * port-forwarding service plugin; upstream source; not observed)
 */
export async function associateFloatingIp(
  id: string,
  portId: string,
): Promise<{ floatingip: FloatingIp }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/floatingips/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify({ floatingip: { port_id: portId } }),
  });
}

/**
 * Disassociate a floating IP (PUT port_id: null). Used by the detach-floating-IP
 * action on the instance detail page.
 */
export async function disassociateFloatingIp(
  id: string,
): Promise<{ floatingip: FloatingIp }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/floatingips/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify({ floatingip: { port_id: null } }),
  });
}

/**
 * Update mutable floating-IP properties (PUT /v2.0/floatingips/{id} →
 * `{ floatingip }`). The Edit dialog only touches `description` and
 * `qos_policy_id` (a `null` clears the policy). Association is NOT changed here —
 * that flows through associate/disassociate. `qos_policy_id` is sent only on
 * clouds with the `qos-fip` extension (the Edit field is hidden otherwise).
 *
 * The PUT accepts `port_id`, `fixed_ip_address`, `description` and
 * `qos_policy_id`; everything else is fixed at allocation —
 * `floating_ip_address`, `floating_network_id`, `router_id`, `status`,
 * `project_id`, timestamps, `revision_number`, `port_details`,
 * `port_forwardings`, and the create-only `dns_name` / `dns_domain`.
 * `subnet_id` is a create-only input and never appears in a response.
 */
export interface UpdateFloatingIpPatch {
  description?: string;
  /** Set a policy id; `null` clears it. Omit to leave unchanged. */
  qos_policy_id?: string | null;
}

export async function updateFloatingIp(
  id: string,
  patch: UpdateFloatingIpPatch,
): Promise<{ floatingip: FloatingIp }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/floatingips/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify({ floatingip: patch }),
  });
}

/**
 * Replace a floating IP's entire tag set
 * (PUT /v2.0/floatingips/{id}/tags → `{ tags }`).
 *
 * Its own sub-resource, exactly like a port's: `tags` is a standard attribute
 * and Neutron refuses it in the floating-IP PUT body, so an edit that bundled
 * it with `description` would fail the whole request.
 */
export async function replaceFloatingIpTags(
  id: string,
  tags: string[],
): Promise<{ tags: string[] }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/floatingips/${encodeURIComponent(id)}/tags`, {
    method: "PUT",
    body: JSON.stringify({ tags }),
  });
}

/**
 * Release a floating IP back to the external pool (DELETE /v2.0/floatingips/{id}
 * → 204 No Content). Neutron disassociates + frees the address in one step, so a
 * release is valid in ANY status, associated or free — but it is refused 409
 * `FipInUseByPortForwarding` while the address forwards ports. Direct transport:
 * straight to Neutron via the proxy + X-Auth-Token.
 */
export async function deleteFloatingIp(id: string): Promise<void> {
  const base = serviceBase("neutron");
  await apiFetch<void>(`${base}/floatingips/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

/**
 * List the Neutron API extensions enabled in this region
 * (`GET /v2.0/extensions` → `{ extensions }`). Used to detect optional
 * capabilities at load — e.g. `qos-fip`, which gates the floating-IP QoS column
 * and the Edit QoS field. Best-effort: a failure leaves capabilities OFF.
 */
export async function listExtensions(): Promise<{ extensions: NeutronExtension[] }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/extensions`);
}

/**
 * List QoS policies visible to the project (`GET /v2.0/qos/policies` →
 * `{ policies }`). Feeds the Edit-floating-IP QoS picker and the
 * `qos_policy_id` → name map for the list's QoS column. Only meaningful when the
 * `qos-fip` extension is present.
 */
export async function listQosPolicies(): Promise<{ policies: QosPolicy[] }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/qos/policies`);
}

/**
 * Read ONE QoS policy (`GET /v2.0/qos/policies/{id}` → `{ policy }`). A DETAIL
 * surface resolves the single policy its resource points at, rather than
 * pulling the whole collection to look up one name — the batch read in
 * `use-floating-ips.ts` is a LIST-surface optimisation and does not generalise.
 */
export async function getQosPolicy(id: string): Promise<{ policy: QosPolicy }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/qos/policies/${encodeURIComponent(id)}`);
}

/** A Neutron availability zone (`GET /v2.0/availability_zones` → `{ availability_zones }`). */
export interface NeutronAvailabilityZone {
  name: string;
  /** The AZ's resource class — "network", "router", … */
  resource: string;
  /** "available" | "unavailable". */
  state: string;
}

/**
 * List the network-scoped availability zones usable for placement, from the
 * unfiltered `GET /v2.0/availability_zones` → `{ availability_zones }`, filtered
 * CLIENT-SIDE to `resource === "network"` + `state === "available"`. Feeds the
 * create-network AZ-hints chip-multi. Only meaningful when the
 * `network_availability_zone` extension is present.
 *
 * The `?resource=&state=` query filters are OPTIONAL in the Neutron AZ contract
 * and some deployments reject them with a 400 — which would make the field dead
 * even where AZs exist. We therefore never send them
 * and always filter here; Neutron can list the same name once per resource class,
 * so the result is deduped to unique names.
 */
export async function listNetworkAvailabilityZones(): Promise<string[]> {
  const base = serviceBase("neutron");
  const { availability_zones } = await apiFetch<{
    availability_zones: NeutronAvailabilityZone[];
  }>(`${base}/availability_zones`);
  const names: string[] = [];
  const seen = new Set<string>();
  for (const az of availability_zones ?? []) {
    if (az.resource !== "network" || az.state !== "available") continue;
    const name = az.name?.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

// ---------------------------------------------------------------------------
// Router (Neutron L3) — types + client functions
// ---------------------------------------------------------------------------

/** A single external fixed IP on the gateway port. `subnet_id` is optional on
 *  POST/PUT (Neutron infers the subnet from `ip_address` when omitted). */
export interface ExternalFixedIp {
  ip_address?: string;
  subnet_id?: string;
}

/**
 * The router's external gateway, as Neutron returns it (router object) and
 * accepts it (POST/PUT body). `null` external_gateway_info clears the gateway.
 */
export interface ExternalGatewayInfo {
  network_id: string;
  enable_snat?: boolean;
  external_fixed_ips?: ExternalFixedIp[];
}

/** A static (extra) route on a router (destination CIDR → nexthop). */
export interface RouterRoute {
  destination: string;
  nexthop: string;
}

export interface Router {
  id: string;
  name: string;
  status: "ACTIVE" | "BUILD" | "DOWN" | "ERROR";
  admin_state_up: boolean;
  /** External gateway, or null when none is set (Neutron returns `null`). */
  external_gateway_info: ExternalGatewayInfo | null;
  /** Static (extra) routes. */
  routes?: RouterRoute[];
  availability_zones?: string[];
  tags?: string[];
  description?: string | null;
  project_id?: string;
  revision_number?: number;
  created_at?: string;
  updated_at?: string;
  /** admin-read-only attributes. */
  distributed?: boolean;
  ha?: boolean;
  flavor_id?: string | null;
}

/** List routers visible to the current project (GET /v2.0/routers → `{ routers }`). */
export async function listRouters(
  params?: Record<string, string>,
): Promise<{ routers: Router[] }> {
  const base = serviceBase("neutron");
  const query = params ? `?${new URLSearchParams(params).toString()}` : "";
  const url = `${base}/routers${query}`;
  // Coalesced — see `coalesce.ts`.
  return coalesce(url, () => apiFetch(url));
}

/** Fetch a single router by id (GET /v2.0/routers/{id} → `{ router }`). */
export async function getRouter(id: string): Promise<{ router: Router }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/routers/${encodeURIComponent(id)}`);
}

/**
 * POST /v2.0/routers create body. `external_gateway_info` is included ONLY when a
 * gateway network is picked. `distributed` / `ha` / `flavor_id` are admin-only
 * and forwarded only in admin sessions. Direct transport:
 * straight to Neutron via the proxy + X-Auth-Token.
 */
export interface CreateRouterBody {
  name: string;
  admin_state_up?: boolean;
  description?: string;
  external_gateway_info?: ExternalGatewayInfo;
  /** admin-only. */
  distributed?: boolean;
  /** admin-only. */
  ha?: boolean;
  /** admin-only. */
  flavor_id?: string;
}

/** Create a router (POST /v2.0/routers → `{ router }`). Synchronous 201. */
export async function createRouter(
  body: CreateRouterBody,
): Promise<{ router: Router }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/routers`, {
    method: "POST",
    body: JSON.stringify({ router: body }),
  });
}

/**
 * Update mutable router properties (PUT /v2.0/routers/{id} → `{ router }`).
 *
 * `external_gateway_info` set to `null` CLEARS the gateway; an object SET/CHANGEs
 * it (network_id + enable_snat + external_fixed_ips). `admin_state_up`,
 * `name`, `description` are the other mutable fields.
 */
export interface UpdateRouterPatch {
  name?: string;
  description?: string | null;
  admin_state_up?: boolean;
  /** Object SETs/CHANGEs the gateway; `null` CLEARS it. Omit to leave unchanged. */
  external_gateway_info?: ExternalGatewayInfo | null;
}

export async function updateRouter(
  id: string,
  patch: UpdateRouterPatch,
): Promise<{ router: Router }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/routers/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify({ router: patch }),
  });
}

/**
 * Replace the router's entire tag set (PUT /v2.0/routers/{id}/tags → `{ tags }`).
 * Neutron REPLACES the whole set on PUT — submit the full intended list.
 */
export async function replaceRouterTags(
  id: string,
  tags: string[],
): Promise<{ tags: string[] }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/routers/${encodeURIComponent(id)}/tags`, {
    method: "PUT",
    body: JSON.stringify({ tags }),
  });
}

/**
 * Add an interface to a router (PUT /v2.0/routers/{id}/add_router_interface).
 * Connects a subnet (by `subnet_id`) — Neutron creates the router_interface port.
 */
export async function addRouterInterface(
  id: string,
  body: { subnet_id?: string; port_id?: string },
): Promise<{ id: string; subnet_id?: string; port_id?: string }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/routers/${encodeURIComponent(id)}/add_router_interface`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

/**
 * Remove an interface from a router
 * (PUT /v2.0/routers/{id}/remove_router_interface). Accepts a `subnet_id` OR a
 * `port_id`. Neutron rejects (409) while a floating IP routes through the subnet.
 */
export async function removeRouterInterface(
  id: string,
  body: { subnet_id?: string; port_id?: string },
): Promise<{ id: string; subnet_id?: string; port_id?: string }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/routers/${encodeURIComponent(id)}/remove_router_interface`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

/**
 * Atomically ADD static routes (PUT /v2.0/routers/{id}/add_extraroutes →
 * `{ router }`). The extraroutes API merges the given routes into the set; it
 * does NOT replace the whole `routes` list (unlike a router PUT).
 */
export async function addExtraRoutes(
  id: string,
  routes: RouterRoute[],
): Promise<{ router: Router }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/routers/${encodeURIComponent(id)}/add_extraroutes`, {
    method: "PUT",
    body: JSON.stringify({ router: { routes } }),
  });
}

/**
 * Atomically REMOVE static routes (PUT /v2.0/routers/{id}/remove_extraroutes →
 * `{ router }`). Removes only the given routes from the set.
 */
export async function removeExtraRoutes(
  id: string,
  routes: RouterRoute[],
): Promise<{ router: Router }> {
  const base = serviceBase("neutron");
  return apiFetch(`${base}/routers/${encodeURIComponent(id)}/remove_extraroutes`, {
    method: "PUT",
    body: JSON.stringify({ router: { routes } }),
  });
}

/**
 * Delete a router (DELETE /v2.0/routers/{id} → 204 No Content).
 *
 * Neutron auto-clears the external gateway port as part of the delete, but
 * REJECTS (409 `RouterInUse`) while any router_interface port or associated
 * floating IP remains — the delete pre-flight skips those up front, and Neutron
 * stays the final authority (a 409 surfaces honestly on the toast).
 */
export async function deleteRouter(id: string): Promise<void> {
  const base = serviceBase("neutron");
  await apiFetch<void>(`${base}/routers/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

/**
 * List external networks (`GET /v2.0/networks?router:external=true` → `{ networks }`).
 * Used to resolve a router's gateway `network_id` → friendly name (one-shot,
 * reused across all rows) and to populate the gateway/external-network pickers.
 */
export async function listExternalNetworks(): Promise<{ networks: Network[] }> {
  return listNetworks({ "router:external": "true" });
}
