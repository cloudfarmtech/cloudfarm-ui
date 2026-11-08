/**
 * keystone.ts — thin typed client for the Keystone (Identity) v3 API, plus the
 * pure id→name mapping helpers used to enrich the Action Log actor column.
 *
 * All calls go through `apiFetch` (the proxy injects X-Auth-Token from the HttpOnly cookie)
 * and resolve the proxied identity base from the service catalog (service_type
 * "identity" → catalog key "keystone" per skyline's service_mapping).
 *
 * IMPORTANT — best-effort enrichment only:
 * A regular project-scoped token is frequently FORBIDDEN (403) from listing or
 * reading other users in Keystone (`GET /v3/users` is admin-only in many
 * deployments). Callers MUST treat every function here as best-effort: on any
 * failure, fall back to rendering the raw `user_id`. Never let a user-lookup
 * failure block or crash the surface it enriches (e.g. the Action Log).
 */

import { apiFetch, ApiError } from "@/lib/api";
import { getSession } from "@/lib/auth";
import { serviceBase } from "@/lib/openstack/catalog";
import { formatFault, parseOpenStackError } from "@/lib/openstack/errors";

// ---------------------------------------------------------------------------
// Response type shapes (minimal — only the fields the actor enrichment uses)
// ---------------------------------------------------------------------------

export interface KeystoneUser {
  id: string;
  /** Human-readable username (e.g. "user.one"). */
  name?: string | null;
  /** Contact email. Present on `GET /v3/users/{id}` when set; absent otherwise. */
  email?: string | null;
}

// ---------------------------------------------------------------------------
// Application credentials (self-service — /settings surface)
//
// Scoped, revocable credentials for CLI / Terraform / CI, created against the
// current token's project scope. The `secret` is returned ONCE on create and is
// never re-fetchable (contrast EC2 credentials, whose secret is re-readable).
// Create / list / delete only — Keystone has no PATCH/rotate for these.
// ---------------------------------------------------------------------------

/** A role reference on an application credential — Keystone returns id + name. */
export interface AppCredentialRole {
  id?: string;
  name: string;
}

/** An application credential as returned by GET (list / detail). No `secret`. */
export interface ApplicationCredential {
  id: string;
  name: string;
  /** ISO-8601 expiry, or null when the credential never expires. */
  expires_at?: string | null;
  /** When true the credential can do anything the user can (default false here). */
  unrestricted: boolean;
  /** Project the credential is scoped to (the token's project at create time). */
  project_id: string;
  /** Roles granted to the credential (a subset of the user's current roles). */
  roles?: AppCredentialRole[];
  /** Optional free-text description. */
  description?: string | null;
}

/**
 * The create response — identical to `ApplicationCredential` PLUS the one-time
 * `secret`. Held only for the reveal panel; NEVER logged, never re-fetchable.
 */
export interface CreatedApplicationCredential extends ApplicationCredential {
  secret: string;
}

/** Create-body fields the app-cred form owns. */
export interface CreateApplicationCredentialInput {
  name: string;
  /** ISO-8601 expiry; omit for "never expires". */
  expires_at?: string;
  /** Role subset (by name). Omit to let Keystone default to all current roles. */
  roles?: AppCredentialRole[];
  description?: string;
  /** When true the credential can create/manage further app credentials. Default false. */
  unrestricted?: boolean;
}

/** List the current user's application credentials. */
export async function listApplicationCredentials(
  userId: string,
): Promise<{ application_credentials: ApplicationCredential[] }> {
  const base = serviceBase("keystone");
  return apiFetch(
    `${base}/users/${encodeURIComponent(userId)}/application_credentials`,
  );
}

/**
 * Create an application credential. Returns the created credential INCLUDING the
 * one-time `secret`. Throws the ApiError on failure so the dialog surfaces
 * Keystone's message verbatim (e.g. a role the user lacks, or a name collision).
 */
export async function createApplicationCredential(
  userId: string,
  input: CreateApplicationCredentialInput,
): Promise<{ application_credential: CreatedApplicationCredential }> {
  const base = serviceBase("keystone");
  const application_credential: Record<string, unknown> = {
    name: input.name,
    unrestricted: input.unrestricted ?? false,
  };
  if (input.expires_at) application_credential.expires_at = input.expires_at;
  if (input.roles && input.roles.length > 0) {
    application_credential.roles = input.roles.map((r) => ({ name: r.name }));
  }
  if (input.description) application_credential.description = input.description;

  return apiFetch(
    `${base}/users/${encodeURIComponent(userId)}/application_credentials`,
    { method: "POST", body: JSON.stringify({ application_credential }) },
  );
}

/** Delete one application credential by id (fan-out per id for bulk — no batch API). */
export async function deleteApplicationCredential(
  userId: string,
  id: string,
): Promise<void> {
  const base = serviceBase("keystone");
  await apiFetch(
    `${base}/users/${encodeURIComponent(userId)}/application_credentials/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );
}

/**
 * Format a Keystone fault for verbatim inline display — "Message (HTTP 409)".
 * Mirrors `formatNovaError`; used by the app-cred create dialog and the delete
 * fan-out so backend messages (role-subset rejection, name collision) surface
 * exactly as Keystone worded them (CONTRIBUTING.md, "Required states").
 */
export function formatKeystoneError(err: unknown): string {
  return formatFault(parseOpenStackError(err));
}

/**
 * A Keystone EC2 (S3-compatible) credential, in the FLAT shape the OS-EC2 path
 * returns (the ec2 controller unpacks the stored `blob` into this object — see
 * keystone `_convert_v3_to_ec2_credential`). Confirmed field set:
 *   `{ user_id, tenant_id, access, secret, trust_id, access_token_id, links }`.
 *
 * IMPORTANT — there is NO `name`, `id`, `enabled`, or `status` field. `access`
 * is the credential's stable identity (it is the DELETE URL segment) and unique
 * per user; the `secret` is returned on EVERY GET/LIST (re-fetchable), which is
 * why the UI shows it at rest via `SecretField` rather than a one-time reveal.
 */
export interface Ec2Credential {
  /** Access key — the credential's unique, user-facing identity + DELETE key. */
  access: string;
  /** Secret key — returned on every read (re-fetchable). */
  secret: string;
  /** Owning user id. */
  user_id: string;
  /** Project the credential authenticates against (Keystone maps `project_id`→`tenant_id` here). */
  tenant_id: string;
  /** Non-null only for trust-scoped credentials; ignored by the primary UI. */
  trust_id?: string | null;
  /** Non-null only for OAuth1 access-token-derived credentials. */
  access_token_id?: string | null;
  links?: { self?: string };
}

// ---------------------------------------------------------------------------
// Keystone client functions
// ---------------------------------------------------------------------------

/** Get a single user by id. Used as the per-id fallback when listing is forbidden. */
export async function getUser(id: string): Promise<{ user: KeystoneUser }> {
  const base = serviceBase("keystone");
  return apiFetch(`${base}/users/${encodeURIComponent(id)}`);
}

/**
 * Change the calling user's OWN password (self-service — no admin scope needed).
 * `POST /v3/users/{user_id}/password { user: { original_password, password } }`
 * → 204 No Content. Keystone validates `original_password` and enforces the
 * deployment's `security_compliance` policy (length / complexity / history); a
 * rejection (400) comes back as a Keystone error envelope, surfaced VERBATIM via
 * `formatKeystoneError` (CONTRIBUTING.md, "Required states" — mutation faults
 * shown raw).
 *
 * IMPORTANT — 401 is a credential challenge here, NOT session expiry: Keystone
 * returns 401 when `original_password` is wrong. We pass `suppressAuthRedirect`
 * so that a wrong-current-password attempt is NOT force-signed-out by the global
 * 401 handler (session-expiry.ts); the caller shows it inline instead.
 */
export async function changePassword(
  userId: string,
  input: { original_password: string; password: string },
): Promise<void> {
  const base = serviceBase("keystone");
  await apiFetch<void>(`${base}/users/${encodeURIComponent(userId)}/password`, {
    method: "POST",
    body: JSON.stringify({ user: input }),
    suppressAuthRedirect: true,
  });
}

/** Which field a rejected password change is attributable to. */
export type PasswordChangeRejection = "current-password" | "policy";

/**
 * Classify a `changePassword` rejection to the field the /settings/password
 * form should mark invalid.
 * Two surfaces, two jobs: the tracked toast carries Keystone's VERBATIM fault
 * (same as every mutation — see `changePassword`'s callers, which pass
 * the raw error straight to the operation store); this only says WHICH field
 * owns the blocking reason, so the form can show it a short, stable,
 * non-verbatim line that deliberately does not cross-reference the toast.
 *
 * - 401 → Keystone's own semantics for this endpoint are "wrong
 *   `original_password`", NEVER session expiry (`changePassword`'s docblock)
 *   — so the Current-password field is at fault.
 * - everything else (the 400 `security_compliance`/`password_regex`
 *   rejection) → the New-password field is at fault.
 */
export function classifyPasswordChangeError(err: unknown): PasswordChangeRejection {
  return err instanceof ApiError && err.status === 401 ? "current-password" : "policy";
}

// ---------------------------------------------------------------------------
// EC2 (S3-compatible) credentials — OS-EC2 self-service path
//
// Uses the OS-EC2 extension path scoped to the caller's OWN user id, which is
// self-service for a normal project-scoped user. The generic
// `/v3/credentials?type=ec2` path is admin-gated (403) and is NEVER used here.
// All calls go DIRECT to Keystone via the proxy + X-Auth-Token; the identity
// base resolves from the catalog (service_type "identity" → key "keystone").
// ---------------------------------------------------------------------------

/** List the current user's EC2 credentials. Owner-scoped — self-service, no admin. */
export async function listEc2Credentials(
  userId: string,
): Promise<{ credentials: Ec2Credential[] }> {
  const base = serviceBase("keystone");
  return apiFetch(`${base}/users/${encodeURIComponent(userId)}/credentials/OS-EC2`);
}

/** Read one EC2 credential by its access key. The secret is re-fetchable here. */
export async function getEc2Credential(
  userId: string,
  access: string,
): Promise<{ credential: Ec2Credential }> {
  const base = serviceBase("keystone");
  return apiFetch(
    `${base}/users/${encodeURIComponent(userId)}/credentials/OS-EC2/${encodeURIComponent(access)}`,
  );
}

/**
 * Create an EC2 credential. The server generates `access` + `secret` and binds
 * them to `userId` + `tenantId` — there is NO name and no other input, so this
 * is a single POST with body `{ tenant_id }` (asymmetric with app-cred create,
 * which has a form). The response returns the flat credential incl. the secret.
 */
export async function createEc2Credential(
  userId: string,
  tenantId: string,
): Promise<{ credential: Ec2Credential }> {
  const base = serviceBase("keystone");
  return apiFetch(`${base}/users/${encodeURIComponent(userId)}/credentials/OS-EC2`, {
    method: "POST",
    body: JSON.stringify({ tenant_id: tenantId }),
  });
}

/**
 * Delete an EC2 credential by its access key (the credential's identity — there
 * is no separate id). Returns 204 with no body. Irreversible.
 */
export async function deleteEc2Credential(userId: string, access: string): Promise<void> {
  const base = serviceBase("keystone");
  await apiFetch<void>(
    `${base}/users/${encodeURIComponent(userId)}/credentials/OS-EC2/${encodeURIComponent(access)}`,
    { method: "DELETE" },
  );
}

// ---------------------------------------------------------------------------
// Pure helpers (unit-tested — see keystone.test.ts)
// ---------------------------------------------------------------------------

/**
 * Build an id→name map from a Keystone user list. Users with a missing/blank
 * `name` are skipped so the consumer falls back to the raw id rather than
 * rendering an empty actor.
 */
export function buildUserNameMap(
  users: ReadonlyArray<KeystoneUser>,
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const u of users) {
    const name = u.name?.trim();
    if (u.id && name) map[u.id] = name;
  }
  return map;
}

/**
 * Resolve a single actor id to a display string. Returns the mapped username
 * when known, otherwise falls back to the raw id (current behavior). A nullish
 * id resolves to the provided `fallback` (default em dash).
 */
export function resolveActorName(
  userId: string | null | undefined,
  nameMap: Readonly<Record<string, string>>,
  fallback = "—",
): string {
  if (!userId) return fallback;
  return nameMap[userId] ?? userId;
}

/**
 * Resolve user ids to names, best-effort. Always resolves to a (possibly
 * partial, possibly empty) map — never rejects.
 *
 * The current session user is resolved from the persisted session with NO
 * network call (the Action Log actor is, in the common case, the current user
 * themselves). This deliberately avoids the admin-only `GET /v3/users` LIST,
 * which a normal project-scoped token is guaranteed to be FORBIDDEN (403) from.
 *
 * Any REMAINING ids (other actors — e.g. an admin who acted on the instance)
 * are looked up individually via `GET /v3/users/{id}`, tolerating per-id
 * failures (a normal user may still be forbidden from reading OTHER users, in
 * which case that actor falls back to its raw id — the existing behavior).
 */
export async function resolveUserNames(
  ids: ReadonlyArray<string>,
): Promise<Record<string, string>> {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (unique.length === 0) return {};

  const map: Record<string, string> = {};

  // Seed the current user from the session — no network call, no 403.
  const session = getSession();
  const self = session?.user;
  const selfName = self?.name?.trim();
  if (self?.id && selfName) map[self.id] = selfName;

  // Per-id reads only for ids the session did not already resolve.
  const remaining = unique.filter((id) => map[id] == null);
  if (remaining.length === 0) return map;

  const settled = await Promise.allSettled(remaining.map((id) => getUser(id)));
  const found: KeystoneUser[] = [];
  for (const r of settled) {
    if (r.status === "fulfilled" && r.value.user) found.push(r.value.user);
  }
  return { ...map, ...buildUserNameMap(found) };
}
