/**
 * nova.ts — thin typed client for the Nova (Compute) v2.1 API.
 *
 * All calls go through `apiFetch` (the proxy injects X-Auth-Token from the HttpOnly cookie)
 * and add the required Nova microversion header.
 *
 * Microversion 2.79 is the floor for both the create-instance flow and the
 * instance-detail action surface:
 *   - `networks` array is mandatory at this version
 *   - server-group policy v2 format
 *   - OS-EXT-STS task_state / vm_state in GET /servers/{id}
 *   - embedded `flavor` detail (vcpus/ram/disk/original_name) on GET (>= 2.47)
 *   - `locked` (>= 2.9), `description` (>= 2.19), `tags` (>= 2.26)
 *   - `delete_on_termination` on os-volume_attachments (>= 2.79) — drives the
 *     Volumes section "On delete" column.
 */

import { apiFetch, ApiError } from "@/lib/api";
import { coalesce } from "./coalesce";
import { serviceBase } from "@/lib/openstack/catalog";
import { parseOpenStackError } from "@/lib/openstack/errors";

// ---------------------------------------------------------------------------
// Microversion header (constant for this entire module)
// ---------------------------------------------------------------------------

const NOVA_MV = { "X-OpenStack-Nova-API-Version": "2.79" } as const;

/**
 * PER-CALL microversion override for rebuild only. Rebuilding a boot-from-
 * volume server with a DIFFERENT image requires compute 2.93 (`os-reimage`) —
 * a Nova rejects it (400) below that. This is deliberately NOT a bump of the
 * module-wide `NOVA_MV`: raising the global would change response shapes for
 * every other Nova call (flavor/keypair/server-group listing fields gated to
 * 2.79, etc.). 2.93 is a strict superset of 2.79's rebuild body shape, so the
 * request stays valid for a plain image-backed rebuild too.
 */
const NOVA_MV_REBUILD = { "X-OpenStack-Nova-API-Version": "2.93" } as const;

/**
 * PER-CALL microversion override for rescue only. Rescuing a boot-from-volume
 * (BFV) server requires compute 2.87 — below that Nova rejects the action
 * (400, `InstanceNotRescuable`) for any BFV instance. Same rationale as
 * `NOVA_MV_REBUILD`: this is deliberately NOT a bump of the module-wide
 * `NOVA_MV`, and it is its OWN constant (not shared with rebuild's 2.93) since
 * the two actions negotiate independent floors. 2.87 is a superset of 2.79's
 * rescue body shape, so a plain image-backed rescue is unaffected.
 *
 * 2.87 is necessary, not sufficient. A BFV rescue also needs the rescue image
 * to carry `hw_rescue_bus` and `hw_rescue_device` metadata, and the compute
 * host to expose the `COMPUTE_RESCUE_BFV` Placement trait. A project user
 * cannot read that trait, so a repeat 400 after negotiating 2.87 does not by
 * itself prove the host lacks it; that call is the operator's, not this
 * client's. (upstream source; not observed)
 */
const NOVA_MV_RESCUE = { "X-OpenStack-Nova-API-Version": "2.87" } as const;

// ---------------------------------------------------------------------------
// Response type shapes (minimal — only fields the create flow uses)
// ---------------------------------------------------------------------------

export interface Flavor {
  id: string;
  name: string;
  vcpus: number;
  ram: number; // MiB
  disk: number; // GiB (root disk)
  /** Ephemeral disk in GiB (OS-FLV-EXT-DATA extension; 0 = none). */
  "OS-FLV-EXT-DATA:ephemeral"?: number;
  /**
   * Swap in MiB. At MV >= 2.75 Nova returns an integer, 0 when unset; BELOW
   * 2.75 it returns "" instead. Our pinned 2.79 never sends the empty string,
   * but the union and the read site's normalization stay, so dropping the pin
   * cannot silently render "" as a size.
   */
  swap?: string | number;
  /** Public/shared flavor flag (os-flavor-access extension). Always present in
   *  the response at our pinned MV; optional here as defence only. */
  "os-flavor-access:is_public"?: boolean;
  /** Disabled flavors stay listed but can't launch new instances. No REST verb
   *  can set it — only out-of-band paths (nova-manage, direct DB) — and MV
   *  2.102 removes the field outright, at which point the Disabled row and the
   *  Launch gate go inert and must be re-derived. */
  "OS-FLV-DISABLED:disabled"?: boolean;
  /** Free-text description (MV >= 2.55). Always PRESENT at our pinned MV, with
   *  the value `null` when unset — test it for falsiness, not for the key. */
  description?: string | null;
  /**
   * Network rxtx weighting. Held for completeness — NOT surfaced anywhere, and
   * deliberately: it only has effect when the network backend supports the QoS
   * extension (Neutron QoS is policy-driven, not flavor-driven), it defaults
   * to 1.0, and MV 2.102 deletes it. `links` is the only other field Nova
   * returns that we do not map; it is pure HATEOAS transport.
   */
  rxtx_factor?: number;
  /**
   * Extra specs map (e.g. hw:cpu_policy). MV >= 2.61 is the floor for these to
   * embed in GET /flavors/detail (along with `description`); our pinned 2.79 is
   * comfortably above it. ABSENT (not `{}`) when the read was unavailable
   * (older MV / member 403 on the extra-specs read) — the list maps that to the
   * honest "Extra specs not available" state rather than fabricating `{}`.
   */
  extra_specs?: Record<string, string>;
}

export interface Keypair {
  name: string;
  public_key: string;
  fingerprint: string;
  type: "ssh" | "x509";
  /**
   * Creation timestamp. Present on `GET /os-keypairs/{name}` but the LIST
   * (`GET /os-keypairs`) MAY omit it at microversion 2.79 — the list maps the
   * em-dash fallback when absent (never fabricates a date).
   */
  created_at?: string;
  /** Owning user id — surfaced only in the admin / all-users column. */
  user_id?: string;
}

/**
 * Response shape of a server-side-GENERATED key pair (`POST /os-keypairs` with
 * NO `public_key` in the body, at microversion < 2.92). Nova returns the
 * one-time `private_key` here and ONLY here — it is never retrievable again and
 * is absent from list / import / get. Kept as a separate type so `Keypair`
 * (list/import rows) is never widened to imply a private key is present.
 *
 * SECURITY: never log `private_key`.
 */
export interface CreatedKeypair extends Keypair {
  private_key: string;
}

export interface AvailabilityZone {
  zoneName: string;
  zoneState: { available: boolean };
}

/**
 * Server group at microversion 2.79.
 *
 * The legacy `policies` ARRAY is gone at this version — Nova returns a SINGLE
 * `policy` string plus an optional `rules` object (the anti-affinity tuning
 * knob `max_server_per_host`). `project_id` / `user_id` are present and surface
 * only in the admin / all-users context.
 */
export interface ServerGroup {
  id: string;
  /** Single policy string (2.79): anti-affinity | affinity | soft-* variants. */
  policy: string;
  name: string;
  /** Anti-affinity tuning. Absent unless the group set `max_server_per_host`. */
  rules?: { max_server_per_host?: number };
  /** Member instance UUIDs (name-resolved via listServers() at the call site). */
  members: string[];
  project_id?: string;
  user_id?: string;
}

/**
 * Input to `createServerGroup`. `rules` is OPTIONAL and the caller is
 * responsible for OMITTING it entirely unless the policy is `anti-affinity`
 * AND a concrete `max_server_per_host` is set — Nova 400s if `rules` (even
 * `{}`) is sent for any other policy. `createServerGroup` defends this too.
 */
export interface CreateServerGroupInput {
  name: string;
  policy: string;
  rules?: { max_server_per_host: number };
}

export interface ServerFault {
  code: number;
  created: string;
  message: string;
  details?: string;
}

/**
 * Embedded flavor detail. At microversion >= 2.47 Nova returns the resolved
 * flavor (not just an id) on GET /servers/{id}.
 */
export interface EmbeddedFlavor {
  id?: string;
  original_name?: string;
  vcpus?: number;
  ram?: number; // MB
  disk?: number; // GB
  ephemeral?: number;
  swap?: number;
}

export interface ServerAddress {
  addr: string;
  version: number;
  "OS-EXT-IPS:type": "fixed" | "floating";
  "OS-EXT-IPS-MAC:mac_addr"?: string;
}

export interface Server {
  id: string;
  name: string;
  status: string;
  /** Extended task state (BUILD sub-phases). Requires OS-EXT-STS extension. */
  "OS-EXT-STS:task_state": string | null;
  "OS-EXT-STS:vm_state": string;
  /** Lock flag (microversion >= 2.9). Drives the lock gate on the action bar. */
  locked?: boolean;
  /** Free-text lock reason (microversion >= 2.73), when the cloud records one. */
  locked_reason?: string | null;
  /** Set when status === "ERROR". */
  fault?: ServerFault | null;
  addresses?: Record<string, ServerAddress[]>;
  image?: { id: string } | string;
  /** {id} at low microversions; resolved EmbeddedFlavor at >= 2.47. */
  flavor?: EmbeddedFlavor;
  key_name?: string | null;
  /** Availability zone (OS-EXT-AZ extension). */
  "OS-EXT-AZ:availability_zone"?: string;
  /**
   * Owning-project id — a PLAIN top-level Nova field, NOT part of the
   * `OS-EXT-SRV-ATTR` extension (that extension covers host/hostname/
   * instance_name/reservation_id/launch_index/kernel_id/ramdisk_id/
   * root_device_name/user_data only, and is admin-only). It is present as
   * plain `tenant_id` on a non-admin project token's `GET /servers/{id}`
   * response; `skyline_apiserver/api/wrapper/openstack.py` (`OSServer._attrs`)
   * likewise lists `"tenant_id"` separately from the `OS-EXT-SRV-ATTR:*` keys.
   * Visible to any token that can view the server, including a non-admin owner. Consumed fail-open by
   * `resourceEditGate`: an absent value never produces a false lock.
   */
  tenant_id?: string;
  /** Security-group names attached to the instance. */
  security_groups?: Array<{ name: string }>;
  description?: string | null;
  tags?: string[];
  created?: string;
  updated?: string;
  "OS-SRV-USG:launched_at"?: string | null;
  metadata?: Record<string, string>;
}

/**
 * Shape of the POST /servers request body (partial — fields used by create flow).
 *
 * WARNING: `scheduler_hints` is modeled here INSIDE `server` for type-checking
 * convenience, but the real Nova wire shape sends them as
 * `OS-SCH-HNT:scheduler_hints` — a SIBLING of `server`, never nested inside it.
 * `server-payload.ts` produces the correct sibling structure; `runCreateFlow` in
 * `use-create-server.ts` casts with `as unknown as CreateServerBody` to bridge
 * the two shapes. Do NOT add `OS-SCH-HNT:scheduler_hints` inside `server` here.
 */
export interface CreateServerBody {
  server: {
    name: string;
    flavorRef: string;
    /**
     * The image uuid, or the empty string ("") when a boot block device mapping
     * carries the boot device instead. Both spellings are load-bearing:
     *
     *  - image → new boot volume, existing volume, volume snapshot: "" plus a
     *    `boot_index: 0` BDM.
     *  - an image that defines its OWN root (a boot-from-volume instance
     *    snapshot): the uuid, and NO boot BDM. Nova expands the image's
     *    `block_device_mapping` property itself.
     *
     * An image-defined root overrides the request's boot device. Nova writes a
     * `block_device_mapping` image property on every boot-from-volume instance
     * snapshot, never on the image-backed path. When the image carries one,
     * `_check_and_transform_bdm` drops the request's `boot_index: 0` /
     * `source_type: "image"` entry and merges the image's mapping instead —
     * no 400, but the request's root `volume_size` and `delete_on_termination`
     * are discarded for what was recorded at snapshot time.
     * (upstream: Nova's `_check_and_transform_bdm`)
     *
     * Sending one `source_type: "snapshot"` entry per backing snapshot with
     * `imageRef: ""` instead does not work: Nova resolves the boot image by
     * following the first snapshot's source volume, and answers
     * `InvalidBDMVolume` (400) once that volume is deleted — the usual state
     * after a snapshot. (upstream source; not observed)
     */
    imageRef: string;
    key_name?: string | null;
    availability_zone?: string;
    security_groups?: Array<{ name: string }>;
    networks: Array<{ uuid: string; port?: string }> | "auto" | "none";
    /**
     * Omitted ENTIRELY when there is no entry to send — never `[]`. Sending the
     * key at all clears Nova's `legacy_bdm` flag, and only the legacy path skips
     * synthesising a root device for an image that defines its own root (see
     * `imageRef`). Blank data volumes at `boot_index: -1` may still ride along
     * with such an image: the merge keys on device name and the image supplies
     * `boot_index: 0`.
     */
    block_device_mapping_v2?: Array<{
      uuid?: string;
      source_type: "volume" | "image" | "snapshot" | "blank";
      destination_type: "volume" | "local";
      boot_index: number;
      delete_on_termination?: boolean;
      volume_size?: number;
    }>;
    user_data?: string;
    metadata?: Record<string, string>;
    min_count?: number;
    max_count?: number;
    return_reservation_id?: boolean;
    /** See type-level warning above: on the wire this goes as a sibling, not here. */
    scheduler_hints?: { group?: string };
  };
}

/** Response when min_count == max_count == 1 (no return_reservation_id). */
export interface CreateServerResponse {
  server: Pick<Server, "id" | "name" | "status">;
}

/** Response when return_reservation_id: true (batch create, count > 1). */
export interface BatchCreateServerResponse {
  reservation_id: string;
}

/**
 * One row of a detailed quota set: the ceiling, what the project already
 * consumes, and what is held by in-flight requests.
 *
 * `limit` is `-1` when the operator set no ceiling. That is Nova's quota
 * CONVENTION (`nova/quota.py`), the same one Cinder uses — never let it reach
 * arithmetic; treat it as unlimited, not as a ceiling of minus one.
 */
export interface QuotaSetRow {
  in_use: number;
  limit: number;
  reserved: number;
}

/**
 * `GET /os-quota-sets/{project}/detail` → `{ quota_set }`. Only the counters
 * the Overview's Usage and Limits panel prints are typed; Nova returns more
 * (metadata_items, injected_files, …) and they are deliberately not
 * transcribed on spec — add a sibling when a screen actually needs one.
 *
 * `id` is the project id echoed back and is NOT a quota row.
 */
export interface NovaQuotaSet {
  id?: string;
  instances: QuotaSetRow;
  cores: QuotaSetRow;
  ram: QuotaSetRow;
  key_pairs: QuotaSetRow;
  server_groups: QuotaSetRow;
}

// ---------------------------------------------------------------------------
// Nova client functions
// ---------------------------------------------------------------------------
/**
 * The project's compute quotas WITH usage — the `--compute` half of
 * `openstack quota list`, which is the only source this console takes quota
 * figures from.
 *
 * Sends `GET /os-quota-sets/{project_id}/detail`. The `/detail` suffix is what
 * makes each value an `{in_use, limit, reserved}` object instead of a bare
 * ceiling — a rail needs both numbers from one read, so the plain
 * `/os-quota-sets/{project_id}` form is not interchangeable here.
 *
 * Readable by a project member: `os_compute_api:os-quota-sets:detail` defaults
 * to a project-scoped rule, so this is not an admin-only call for the caller's
 * OWN project. Passing another project's id IS admin-only — this client only
 * ever passes the session's active project.
 */
export async function getQuotaSetDetail(
  projectId: string,
): Promise<{ quota_set: NovaQuotaSet }> {
  const base = serviceBase("nova");
  return apiFetch(
    `${base}/os-quota-sets/${encodeURIComponent(projectId)}/detail`,
    { headers: NOVA_MV },
  );
}


/** List all available flavors (with extra specs). */
export async function listFlavors(): Promise<{ flavors: Flavor[] }> {
  const base = serviceBase("nova");
  return apiFetch(`${base}/flavors/detail`, { headers: NOVA_MV });
}

/** List keypairs accessible to the current user. */
export async function listKeypairs(): Promise<{ keypairs: Array<{ keypair: Keypair }> }> {
  const base = serviceBase("nova");
  return apiFetch(`${base}/os-keypairs`, { headers: NOVA_MV });
}

/**
 * ONE key pair by NAME — `GET /os-keypairs/{keypair_name}` → `{ keypair }`. The
 * path segment is the name, not an id (Nova keys key pairs by user + name).
 * Unlike the LIST, this response carries `created_at`, which is why a caller
 * that needs the Created row reads it here rather than filtering the list.
 * `user_id` is left off the query string: without it Nova answers for the
 * CALLING user, which is the only key pair an instance's own detail page asks
 * about.
 */
export async function getKeypair(name: string): Promise<{ keypair: Keypair }> {
  const base = serviceBase("nova");
  return apiFetch(`${base}/os-keypairs/${encodeURIComponent(name)}`, { headers: NOVA_MV });
}

/**
 * Create a key pair with SERVER-SIDE key generation.
 *
 * `public_key` is intentionally OMITTED — at microversion < 2.92 (we pin 2.79)
 * omitting it makes Nova generate the key pair and return the one-time
 * `private_key` in the response. Sending a `public_key` (or using MV >= 2.92)
 * would suppress generation and break the Create-and-reveal flow, so this helper
 * NEVER includes `public_key`. SECURITY: never log the returned `private_key`.
 */
export async function createKeypair(input: {
  name: string;
  type: "ssh" | "x509";
}): Promise<{ keypair: CreatedKeypair }> {
  const base = serviceBase("nova");
  return apiFetch(`${base}/os-keypairs`, {
    method: "POST",
    headers: NOVA_MV,
    body: JSON.stringify({ keypair: { name: input.name, type: input.type } }),
  });
}

/**
 * Import (register) an EXISTING public key. `public_key` IS sent, so Nova does
 * not generate anything and the response carries NO `private_key`.
 */
export async function importKeypair(input: {
  name: string;
  public_key: string;
  type: "ssh" | "x509";
}): Promise<{ keypair: Keypair }> {
  const base = serviceBase("nova");
  return apiFetch(`${base}/os-keypairs`, {
    method: "POST",
    headers: NOVA_MV,
    body: JSON.stringify({
      keypair: { name: input.name, public_key: input.public_key, type: input.type },
    }),
  });
}

/**
 * Delete a key pair by NAME (Nova's key-pair identity is the name, not an id).
 * Returns 202/204 with no body. The name MUST be URL-encoded — Nova names allow
 * spaces and `_ - . @`, which would otherwise break the path.
 */
export async function deleteKeypair(name: string): Promise<void> {
  const base = serviceBase("nova");
  await apiFetch<void>(`${base}/os-keypairs/${encodeURIComponent(name)}`, {
    method: "DELETE",
    headers: NOVA_MV,
  });
}

/**
 * Extract Nova's fault message VERBATIM (plus the HTTP code) from a thrown
 * `ApiError`. Nova wraps faults as a single-key envelope keyed by the fault
 * class — `{ badRequest | conflictingRequest | itemNotFound | forbidden:
 * { message, code } }` — and some paths use the generic `{ error: { message,
 * code } }`. The exact wording is preserved so dialogs can surface it inline
 * (e.g. "Key pair 'x' already exists." + code 409). Falls back to the raw body,
 * then the generic ApiError message. Pure — exported for tests.
 */
export function novaErrorMessage(err: unknown): { message: string; code?: number } {
  // Envelope parsing is delegated to the canonical parser; this wrapper only
  // preserves the extractor's contract: an ApiError always carries a code (the
  // HTTP status when the body had none); a plain Error carries its message with
  // no code; any other thrown value is stringified.
  if (err instanceof ApiError) {
    const fault = parseOpenStackError(err);
    return { message: fault.message, code: fault.code ?? err.status };
  }
  if (err instanceof Error) return { message: err.message };
  return { message: String(err) };
}

/**
 * Format `novaErrorMessage` for verbatim inline display, appending the HTTP code
 * the way the key-pair dialogs render it — e.g. "Key pair 'x' already exists.
 * (HTTP 409)". Nova's message text never includes the code, so we append it.
 */
export function formatNovaError(err: unknown): string {
  const { message, code } = novaErrorMessage(err);
  return code ? `${message} (HTTP ${code})` : message;
}

/** List availability zones (available ones only — filter client-side if needed). */
export async function listAvailabilityZones(): Promise<{
  availabilityZoneInfo: AvailabilityZone[];
}> {
  const base = serviceBase("nova");
  return apiFetch(`${base}/os-availability-zone`, { headers: NOVA_MV });
}

/** List server groups for the current project. */
export async function listServerGroups(): Promise<{ server_groups: ServerGroup[] }> {
  const base = serviceBase("nova");
  return apiFetch(`${base}/os-server-groups`, { headers: NOVA_MV });
}

/**
 * Create a server group (`POST /os-server-groups`).
 *
 * CRITICAL: `rules` is attached to the wire body ONLY when the caller passed a
 * concrete `max_server_per_host` that is a positive integer. Nova rejects the
 * request (HTTP 400) if `rules` — even an empty `{}` — is sent for any policy
 * other than `anti-affinity`, so the caller MUST already have omitted it for
 * non-anti-affinity policies (see `toCreatePayload`). This function NEVER emits
 * a `rules: {}`. Throws the parseable `ApiError` on failure so the Create dialog
 * can surface Nova's message inline via `formatNovaError`.
 */
export async function createServerGroup(
  input: CreateServerGroupInput,
): Promise<{ server_group: ServerGroup }> {
  const base = serviceBase("nova");
  const server_group: {
    name: string;
    policy: string;
    rules?: { max_server_per_host: number };
  } = { name: input.name, policy: input.policy };
  const max = input.rules?.max_server_per_host;
  if (max != null && Number.isInteger(max) && max > 0) {
    server_group.rules = { max_server_per_host: max };
  }
  return apiFetch(`${base}/os-server-groups`, {
    method: "POST",
    headers: NOVA_MV,
    body: JSON.stringify({ server_group }),
  });
}

/**
 * Delete a server group by ID (`DELETE /os-server-groups/{id}`).
 *
 * Unlike key pairs (identity = name), a server group's identity is its UUID, so
 * delete is BY ID. Returns 202/204 with no body. Member instances keep running —
 * deleting the group only drops the future-scheduling rule.
 */
export async function deleteServerGroup(id: string): Promise<void> {
  const base = serviceBase("nova");
  await apiFetch<void>(`${base}/os-server-groups/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: NOVA_MV,
  });
}

/**
 * Create a server (instance).
 *
 * When body.server.return_reservation_id is true AND count > 1, Nova returns
 * { reservation_id } instead of { server }. The caller must discriminate on
 * the presence of the `reservation_id` key.
 */
export async function createServer(
  body: CreateServerBody,
): Promise<CreateServerResponse | BatchCreateServerResponse> {
  const base = serviceBase("nova");
  return apiFetch(`${base}/servers`, {
    method: "POST",
    headers: NOVA_MV,
    body: JSON.stringify(body),
  });
}

/**
 * List servers with detail (`GET /servers/detail`).
 *
 * Used for the cross-resource NAME JOIN on the Volumes screens: a Cinder volume
 * carries only `attachments[].server_id`, so the "Attached to" column resolves
 * the instance NAME by joining each attachment's server_id against this list.
 * Returns the minimal projection the join needs (id + name); the full Nova dict
 * is present on the wire but unused here. On a join miss the caller shows the raw
 * server_id (never a fabricated name).
 */
export async function listServers(): Promise<{
  servers: Array<Pick<Server, "id" | "name">>;
}> {
  const base = serviceBase("nova");
  const url = `${base}/servers/detail`;
  // Coalesced: five other list hooks call this inside their own queryFn to
  // build an id->name map, so the Overview asked for it six times at once.
  return coalesce(url, () => apiFetch(url, { headers: NOVA_MV }));
}

/**
 * Get a single server by ID.
 *
 * Includes `OS-EXT-STS:task_state` and `OS-EXT-STS:vm_state` (requires the
 * OS-EXT-STS extension — present on all standard OpenStack deployments).
 * Used for polling during BUILD phase.
 */
export async function getServer(id: string): Promise<{ server: Server }> {
  const base = serviceBase("nova");
  return apiFetch(`${base}/servers/${encodeURIComponent(id)}`, {
    headers: NOVA_MV,
  });
}

// ---------------------------------------------------------------------------
// Lifecycle actions
//
// Every Nova server action is `POST /servers/{id}/action` with a single-key
// body. `serverAction` is the shared transport; the named helpers below build
// the canonical body so callers never hand-assemble action JSON. All are
// fire-and-poll: Nova returns 202 Accepted and the work completes async — the
// caller polls `getServer` until a terminal status (see use-server-actions.ts).
// ---------------------------------------------------------------------------

/**
 * POST a raw action body to `/servers/{id}/action`. Returns 202 (no body).
 *
 * `headers` defaults to the module-wide `NOVA_MV` (2.79); callers that need a
 * higher microversion for ONE specific action (e.g. rebuild's 2.93) pass an
 * override here instead of bumping the global pin.
 */
export async function serverAction<T = void>(
  id: string,
  body: unknown,
  headers: Record<string, string> = NOVA_MV,
): Promise<T> {
  const base = serviceBase("nova");
  // Generic, and RETURNS the parsed body. Almost every action answers 202 with
  // no body and its caller ignores the value (`T` defaults to void, so those
  // signatures are unchanged). `rescue` is the exception: it answers 200 with
  // the one-time generated password, and dropping that response was how the
  // password got lost.
  return apiFetch<T>(`${base}/servers/${encodeURIComponent(id)}/action`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

export const startServer = (id: string) => serverAction(id, { "os-start": null });
export const stopServer = (id: string) => serverAction(id, { "os-stop": null });
export const rebootServer = (id: string, type: "SOFT" | "HARD" = "SOFT") =>
  serverAction(id, { reboot: { type } });
export const pauseServer = (id: string) => serverAction(id, { pause: null });
export const unpauseServer = (id: string) => serverAction(id, { unpause: null });
export const suspendServer = (id: string) => serverAction(id, { suspend: null });
export const resumeServer = (id: string) => serverAction(id, { resume: null });
export const shelveServer = (id: string) => serverAction(id, { shelve: null });
export const unshelveServer = (id: string) => serverAction(id, { unshelve: null });
export const lockServer = (id: string) => serverAction(id, { lock: null });
export const unlockServer = (id: string) => serverAction(id, { unlock: null });
export const confirmResize = (id: string) => serverAction(id, { confirmResize: null });
export const revertResize = (id: string) => serverAction(id, { revertResize: null });
export const unrescueServer = (id: string) => serverAction(id, { unrescue: null });

/** Resize to a different flavor (→ VERIFY_RESIZE, awaiting confirm/revert). */
export const resizeServer = (id: string, flavorRef: string) =>
  serverAction(id, { resize: { flavorRef } });

/**
 * What `rescue` answers with. Nova returns 200 and generates a password — the
 * product never sends one of its own — while the cloud leaves
 * `[api] enable_instance_password` on. Both halves are optional to the caller:
 * `undefined` here is a normal, non-exceptional answer, never an error.
 */
export interface RescueResult {
  /** The generated rescue password. Shown once, recoverable from nowhere. */
  adminPass?: string;
}

/**
 * Rescue boot. `rescue_image_ref` optional; a null body uses the cloud default.
 * No `adminPass` is ever sent: Nova generates the rescue password and returns
 * it once, which is the only copy the operator gets.
 *
 * Sent at compute microversion 2.87 (per-call override, see `NOVA_MV_RESCUE`)
 * — the floor Nova requires to rescue a boot-from-volume server. 2.87 is a
 * superset of 2.79 for this body shape, so a plain image-backed rescue is
 * unaffected. `unrescueServer` does NOT need this override — ending rescue
 * mode has no BFV-specific microversion floor.
 */
export const rescueServer = (
  id: string,
  opts?: { rescue_image_ref?: string },
): Promise<RescueResult | undefined> =>
  serverAction<RescueResult | undefined>(
    id,
    { rescue: opts && Object.keys(opts).length > 0 ? opts : null },
    NOVA_MV_RESCUE,
  );

/**
 * Rebuild from an image (imageRef REQUIRED). Boot disk is recreated.
 *
 * Sent at compute microversion 2.93 (per-call override, see `NOVA_MV_REBUILD`)
 * — the floor Nova requires to rebuild a boot-from-volume server with a
 * DIFFERENT image (`os-reimage`). 2.93 is a superset of 2.79 for this body
 * shape, so a plain image-backed rebuild is unaffected.
 */
export const rebuildServer = (
  id: string,
  imageRef: string,
  extra?: { name?: string; adminPass?: string; metadata?: Record<string, string> },
) => serverAction(id, { rebuild: { imageRef, ...extra } }, NOVA_MV_REBUILD);

/**
 * Create an image (snapshot) from the instance. Returns 202; the new Glance
 * image id is in the `Location` header (not the body) — callers poll Glance by
 * instance_uuid instead. NEVER log the metadata.
 */
export const createImage = (
  id: string,
  name: string,
  metadata: Record<string, string> = {},
) => serverAction(id, { createImage: { name, metadata } });

/** Add a security group to the instance, by NAME (not id). */
export const addSecurityGroup = (id: string, name: string) =>
  serverAction(id, { addSecurityGroup: { name } });

/** Remove a security group from the instance, by NAME (not id). */
export const removeSecurityGroup = (id: string, name: string) =>
  serverAction(id, { removeSecurityGroup: { name } });

/** Fetch the serial/text console log (read-only). `length` tails the last N lines. */
export async function getConsoleOutput(
  id: string,
  length = 50,
): Promise<{ output: string }> {
  const base = serviceBase("nova");
  return apiFetch(`${base}/servers/${encodeURIComponent(id)}/action`, {
    method: "POST",
    headers: NOVA_MV,
    body: JSON.stringify({ "os-getConsoleOutput": { length } }),
    // The guest boot log is plaintext, not guaranteed UTF-8 (getty SGR codes +
    // possibly non-UTF-8 bytes). Read it latin-1 (1:1, lossless) so the ESC
    // byte and any high bytes survive for `stripAnsi`, instead of
    // a UTF-8 pass mojibaking them to U+FFFD.
    decode: "latin-1",
  });
}

// ---------------------------------------------------------------------------
// Remote console (graphical noVNC)
// ---------------------------------------------------------------------------

/** A minted graphical console session. */
export interface RemoteConsole {
  protocol: string;
  type: string;
  /** Short-lived, single-use noVNC session URL — open immediately, never store. */
  url: string;
}

/**
 * Mint a one-time graphical (noVNC) console session
 * (`POST /servers/{id}/remote-consoles`). This is a DEDICATED endpoint, not a
 * `/servers/{id}/action` body (unlike `getConsoleOutput`, the text log read).
 * Synchronous 200 — the returned `url` embeds a single-use token; the caller
 * opens it immediately (`window.open`) and never persists it.
 */
export async function createRemoteConsole(
  id: string,
): Promise<{ remote_console: RemoteConsole }> {
  const base = serviceBase("nova");
  return apiFetch(`${base}/servers/${encodeURIComponent(id)}/remote-consoles`, {
    method: "POST",
    headers: NOVA_MV,
    body: JSON.stringify({ remote_console: { protocol: "vnc", type: "novnc" } }),
  });
}

/** Delete the instance. DELETE returns 204; the row 404s once gone (poll). */
export async function deleteServer(id: string): Promise<void> {
  const base = serviceBase("nova");
  await apiFetch<void>(`${base}/servers/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: NOVA_MV,
  });
}

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------

/** Replace the full tag set (PUT). Synchronous — refetch after. */
export async function setServerTags(
  id: string,
  tags: string[],
): Promise<{ tags: string[] }> {
  const base = serviceBase("nova");
  return apiFetch(`${base}/servers/${encodeURIComponent(id)}/tags`, {
    method: "PUT",
    headers: NOVA_MV,
    body: JSON.stringify({ tags }),
  });
}

/**
 * Add a SINGLE tag to an instance, idempotently.
 *
 * `PUT /servers/{server_id}/tags/{tag}` (microversion >= 2.26 — well under our
 * 2.79 floor). This is the single-tag verb, NOT the full-set replace
 * (`setServerTags` PUTs the whole array, which would clobber existing tags — the
 * wrong primitive for the bulk Add-tag fan-out, where each instance keeps its
 * current tags and gains one more).
 *
 * Synchronous and idempotent: Nova returns 201 (tag newly added; a `Location`
 * header points at the tag resource) or 204 (tag already present). Neither
 * carries a body — `apiFetch` resolves both to `undefined`. No 202/poll: unlike
 * the lifecycle actions this completes inline, so the bulk runner reports the
 * real outcome the moment the PUT resolves. The tag MUST be URL-encoded — Nova
 * tags allow `/`, spaces, and unicode, which would otherwise break the path.
 */
export async function addServerTag(id: string, tag: string): Promise<void> {
  const base = serviceBase("nova");
  await apiFetch<void>(
    `${base}/servers/${encodeURIComponent(id)}/tags/${encodeURIComponent(tag)}`,
    { method: "PUT", headers: NOVA_MV },
  );
}

// ---------------------------------------------------------------------------
// Instance properties (description / metadata) — inline edits
// ---------------------------------------------------------------------------

/**
 * Update mutable server properties. Only `description` is wired (the inline
 * edit). PUT /servers/{id} with `{ server: { description } }`; synchronous 200
 * returns the updated server. An empty string CLEARS the description. Nova caps
 * the description at 255 chars (>= microversion 2.19, well under our 2.79 floor).
 */
export async function updateServer(
  id: string,
  patch: { description: string },
): Promise<{ server: Server }> {
  const base = serviceBase("nova");
  return apiFetch(`${base}/servers/${encodeURIComponent(id)}`, {
    method: "PUT",
    headers: NOVA_MV,
    body: JSON.stringify({ server: patch }),
  });
}

/*
 * Server metadata is written ONE KEY AT A TIME — the per-row Add / Edit /
 * Remove model that volumes-detail and images-detail also use. Nova offers the
 * per-key shape: `POST /servers/{id}/metadata` merges keys, `PUT` and `DELETE`
 * on `/servers/{id}/metadata/{key}` set and remove one key. The REPLACE-all
 * `PUT /servers/{id}/metadata` is deliberately NOT wired: it drops every
 * omitted key, so a concurrent writer's pairs would be wiped by a single-row
 * edit.
 */

/**
 * Add ONE metadata pair — `POST /servers/{id}/metadata` with `{ metadata: {k:v} }`.
 * POST MERGES: keys absent from the body are left intact. Synchronous 200 returns
 * the (full) merged map.
 */
export async function addServerMetadataItem(
  id: string,
  key: string,
  value: string,
): Promise<{ metadata: Record<string, string> }> {
  const base = serviceBase("nova");
  return apiFetch(`${base}/servers/${encodeURIComponent(id)}/metadata`, {
    method: "POST",
    headers: NOVA_MV,
    body: JSON.stringify({ metadata: { [key]: value } }),
  });
}

/**
 * Update ONE metadata key's value — `PUT /servers/{id}/metadata/{key}` with
 * `{ meta: {k:v} }`. As on Cinder, the single key inside `meta` MUST equal the URL
 * `{key}` or Nova returns 400 — which is why the Edit dialog is value-only (the key
 * cannot be renamed through this endpoint). The URL key is percent-encoded; the
 * BODY key stays raw so it matches the decoded URL key. Merge-one: other pairs
 * untouched.
 */
export async function updateServerMetadataItem(
  id: string,
  key: string,
  value: string,
): Promise<{ meta: Record<string, string> }> {
  const base = serviceBase("nova");
  return apiFetch(
    `${base}/servers/${encodeURIComponent(id)}/metadata/${encodeURIComponent(key)}`,
    {
      method: "PUT",
      headers: NOVA_MV,
      body: JSON.stringify({ meta: { [key]: value } }),
    },
  );
}

/**
 * Remove ONE metadata key — `DELETE /servers/{id}/metadata/{key}` (no body).
 * A 404 is treated as benign "already removed" (the key is gone — the desired end
 * state) and swallowed; every other fault propagates for verbatim surfacing.
 */
export async function removeServerMetadataItem(id: string, key: string): Promise<void> {
  const base = serviceBase("nova");
  try {
    await apiFetch<void>(
      `${base}/servers/${encodeURIComponent(id)}/metadata/${encodeURIComponent(key)}`,
      { method: "DELETE", headers: NOVA_MV },
    );
  } catch (err) {
    // Duck-type on `.status` (ApiError carries it) so the swallow works even
    // where the test mock doesn't re-export the ApiError class.
    if ((err as { status?: number } | null)?.status === 404) return;
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Interface attachments (Networks section actions)
// ---------------------------------------------------------------------------

export interface InterfaceAttachment {
  port_id: string;
  net_id: string;
  mac_addr: string;
  port_state: string;
  fixed_ips: Array<{ ip_address: string; subnet_id: string }>;
}

export async function listInterfaces(
  id: string,
): Promise<{ interfaceAttachments: InterfaceAttachment[] }> {
  const base = serviceBase("nova");
  return apiFetch(`${base}/servers/${encodeURIComponent(id)}/os-interface`, {
    headers: NOVA_MV,
  });
}

export const attachInterface = (
  id: string,
  body: {
    net_id?: string;
    port_id?: string;
    /** Request a specific fixed IP on the attached network/port (network mode). */
    fixed_ips?: Array<{ ip_address: string }>;
  },
) => {
  const base = serviceBase("nova");
  return apiFetch<{ interfaceAttachment: InterfaceAttachment }>(
    `${base}/servers/${encodeURIComponent(id)}/os-interface`,
    { method: "POST", headers: NOVA_MV, body: JSON.stringify({ interfaceAttachment: body }) },
  );
};

export const detachInterface = (id: string, portId: string) => {
  const base = serviceBase("nova");
  return apiFetch<void>(
    `${base}/servers/${encodeURIComponent(id)}/os-interface/${encodeURIComponent(portId)}`,
    { method: "DELETE", headers: NOVA_MV },
  );
};

// ---------------------------------------------------------------------------
// Volume attachments (Volumes section)
// ---------------------------------------------------------------------------

export interface ServerVolumeAttachment {
  id: string; // volume id
  volumeId: string;
  serverId: string;
  device: string;
  /** Present at microversion >= 2.79. */
  delete_on_termination?: boolean;
}

export async function listVolumeAttachments(
  id: string,
): Promise<{ volumeAttachments: ServerVolumeAttachment[] }> {
  const base = serviceBase("nova");
  return apiFetch(
    `${base}/servers/${encodeURIComponent(id)}/os-volume_attachments`,
    { headers: NOVA_MV },
  );
}

export const attachVolume = (id: string, volumeId: string, device?: string) => {
  const base = serviceBase("nova");
  return apiFetch<{ volumeAttachment: ServerVolumeAttachment }>(
    `${base}/servers/${encodeURIComponent(id)}/os-volume_attachments`,
    {
      method: "POST",
      headers: NOVA_MV,
      body: JSON.stringify({
        volumeAttachment: { volumeId, ...(device ? { device } : {}) },
      }),
    },
  );
};

export const detachVolume = (id: string, volumeId: string) => {
  const base = serviceBase("nova");
  return apiFetch<void>(
    `${base}/servers/${encodeURIComponent(id)}/os-volume_attachments/${encodeURIComponent(volumeId)}`,
    { method: "DELETE", headers: NOVA_MV },
  );
};

// ---------------------------------------------------------------------------
// Instance actions log (Action Log section)
// ---------------------------------------------------------------------------

export interface InstanceAction {
  action: string;
  request_id: string;
  user_id: string | null;
  project_id: string | null;
  start_time: string;
  message: string | null;
}

export async function listInstanceActions(
  id: string,
): Promise<{ instanceActions: InstanceAction[] }> {
  const base = serviceBase("nova");
  return apiFetch(
    `${base}/servers/${encodeURIComponent(id)}/os-instance-actions`,
    { headers: NOVA_MV },
  );
}
