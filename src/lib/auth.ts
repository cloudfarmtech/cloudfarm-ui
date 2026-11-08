/**
 * auth.ts — the ONE Keystone v3 auth module (CONTRIBUTING.md, "API and transport").
 *
 * Every other module imports the session/token helpers from here; nothing
 * re-implements auth.
 *
 * Backed by our own `/api/auth/*` mounts, which sit in front of
 * skyline-apiserver's Keystone v3 `/v3/auth/tokens` password exchange and
 * strip the raw token out of every response body before it reaches the
 * browser (see `src/app/api/auth/_lib/exchange.ts`):
 *
 *   - `POST /api/auth/login` validates credentials and returns a fully scoped
 *     `Profile` (no `keystone_token` in the body — it is set as an HttpOnly
 *     cookie instead, see `src/lib/server/session-cookie.ts`).
 *   - `POST /api/auth/switch_project/{id}` re-scopes the existing session to
 *     another project and returns a new `Profile`, re-cookieing the fresh
 *     token the same way.
 *   - `GET /api/auth/profile` returns the current session's `Profile` and
 *     re-cookies a fresh token.
 *
 * Auth model: the raw token is deliberately not kept in `localStorage` and
 * is never sent as `X-Auth-Token` by the browser, because a script-readable
 * token is exposed to any injected script. This module does not mirror
 * skyline-console's browser-held token.
 *
 * The browser never holds the raw Keystone token. The server sets
 * it as an HttpOnly cookie on every `/api/auth/*` response, and the SAME
 * mounts read it back off the cookie and inject `X-Auth-Token` server-side —
 * a client-supplied header is always dropped. `apiFetch`'s
 * `credentials: "include"` is what carries that cookie (and skyline's own
 * `session` cookie) on every request; there is no token for this module or
 * api.ts to read, store or send by hand.
 *
 * Non-secret session snapshot (StoredSession) is stored in sessionStorage for
 * client rendering / route guards; it never contains the keystone token.
 */

import { apiFetch } from "./api";

/** Mirrors skyline `Credential` (region, domain, username, password). */
export interface Credentials {
  username: string;
  password: string;
  /** Defaults to "Default"; editable per the login template. */
  domain: string;
  /** Identity service region code, e.g. "fra1". Sent verbatim to skyline. */
  region: string | null;
}

export interface Domain {
  id: string;
  name: string;
}

export interface SessionUser {
  id: string;
  name: string;
  domain: Domain;
}

export interface Role {
  id: string;
  name: string;
}

/**
 * A selectable project for the multi-project picker. `id`/`name` are always
 * present; the remaining fields come from skyline's `projects` map entries.
 */
export interface Project {
  id: string;
  name: string;
  enabled?: boolean;
  domain_id?: string;
  description?: string | null;
}

/** A single entry in skyline's `Profile.projects` map. */
interface ProfileProjectEntry {
  name: string;
  enabled: boolean;
  domain_id: string;
  description: string | null;
}

/**
 * The `Profile` returned by `/api/auth/login`, `/api/auth/switch_project`,
 * `/api/auth/profile`.
 * `projects` is an OBJECT/MAP keyed by project id (not an array).
 */
export interface Profile {
  keystone_token_exp: string;
  region: string;
  exp: number;
  uuid: string;
  user: SessionUser;
  project: { id: string; name: string; domain: Domain };
  roles: Role[];
  projects?: Record<string, ProfileProjectEntry>;
  default_project_id?: string | null;
  version: string;
  /** Service catalog map from GET /profile — entries are already proxied as
   *  /api/openstack/<region>/<service>. Used to address OpenStack services. */
  endpoints?: Record<string, string>;
}

/** Full session = the profile returned by skyline. */
export type Session = Profile;

/** Non-secret snapshot persisted for client rendering (no keystone token). */
export interface StoredSession {
  region: string;
  exp: number;
  user: SessionUser;
  project: Profile["project"];
  projects: Project[];
  defaultProjectId: string | null;
  /**
   * Keystone role NAMES on the active project scope (e.g. ["member", "admin"]).
   * Persisted so client surfaces can gate admin-only UI without re-fetching the
   * profile. NOTE: this is the only admin signal the app carries — skyline does
   * not expose a definitive `is_admin` / policy flag, so admin is inferred by the
   * presence of an "admin" role name (see `isAdminRoles`). Optional so a
   * persisted session without the field still loads.
   */
  roles?: string[];
}

// ---------------------------------------------------------------------------
// Storage keys
// ---------------------------------------------------------------------------

/**
 * Key under which a previous build format kept the raw keystone token in
 * localStorage. It is never read; `clearSession()` and `evictMigratedToken()`
 * below only remove it.
 */
const MIGRATED_KS_KEY = "cloudfarm.keystone_token";
/** Key for the serialised service catalog in localStorage. */
const CAT_KEY = "cloudfarm.catalog";
/** Key for the active region in localStorage. */
const REGION_KEY = "cloudfarm.region";
/** Key for the non-secret session snapshot in sessionStorage. */
const STORAGE_KEY = "cloudfarm.session";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Flatten skyline's `projects` map into the picker's `Project[]`. */
export function projectList(profile: Pick<Profile, "projects">): Project[] {
  const map = profile.projects ?? {};
  return Object.entries(map).map(([id, entry]) => ({
    id,
    name: entry.name,
    enabled: entry.enabled,
    domain_id: entry.domain_id,
    description: entry.description,
  }));
}

/**
 * True when the user belongs to more than one project and must pick one before
 * landing on Overview. Note: skyline always returns a scoped
 * `project`, so the decision is driven by the `projects` map size — not by a
 * null project.
 */
export function needsProjectSelection(profile: Profile): boolean {
  return projectList(profile).length > 1;
}

// ---------------------------------------------------------------------------
// Token / catalog accessors (SSR-safe — guard typeof window)
// ---------------------------------------------------------------------------

/**
 * Return the stored service catalog map, or null if not available.
 * Keys are service names (e.g. "nova"), values are the proxied base URLs.
 */
export function getCatalog(): Record<string, string> | null {
  if (typeof window === "undefined") return null;
  const raw = window.localStorage.getItem(CAT_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Record<string, string>;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Session persistence
// ---------------------------------------------------------------------------

/**
 * Persist auth material from a fresh `Profile`.
 *
 * - Service catalog → localStorage[CAT_KEY]
 * - Active region → localStorage[REGION_KEY]
 * - Non-secret session snapshot → sessionStorage[STORAGE_KEY]
 *
 * The keystone token itself is never in `profile` (the `/api/auth/*` mounts
 * strip it from the body and set it as an HttpOnly cookie instead), so there
 * is nothing for this function to write for it.
 *
 * Call this every time a fresh Profile is received: on login, project-switch,
 * and session-restore (/profile).
 */
export function persistSession(profile: Profile): void {
  if (typeof window === "undefined") return;

  if (profile.endpoints) {
    window.localStorage.setItem(CAT_KEY, JSON.stringify(profile.endpoints));
  }
  if (profile.region) {
    window.localStorage.setItem(REGION_KEY, profile.region);
  }

  // Persist a non-secret snapshot for client rendering / route guards.
  // Guard against partial/mock Profiles that lack required fields.
  if (profile.user && profile.project) {
    const snapshot: StoredSession = {
      region: profile.region,
      exp: profile.exp,
      user: profile.user,
      project: profile.project,
      projects: projectList(profile),
      defaultProjectId: profile.default_project_id ?? null,
      roles: (profile.roles ?? []).map((r) => r.name).filter(Boolean),
    };
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
  }
}

export function getSession(): StoredSession | null {
  if (typeof window === "undefined") return null;
  const raw = window.sessionStorage.getItem(STORAGE_KEY);
  return raw ? (JSON.parse(raw) as StoredSession) : null;
}

/**
 * True when the role-name set grants admin. HEURISTIC: Keystone/skyline expose
 * no definitive `is_admin` flag to the frontend, so admin is inferred from the
 * presence of an "admin" role name (case-insensitive) on the active scope —
 * mirroring skyline-console's own role-name check. Pure (testable).
 */
export function isAdminRoles(roles: string[] | undefined): boolean {
  return (roles ?? []).some((r) => r.trim().toLowerCase() === "admin");
}

/** Whether the current persisted session scope has the admin role. */
export function getIsAdmin(): boolean {
  return isAdminRoles(getSession()?.roles);
}

/** Clear all persisted auth material (called on logout). */
export function clearSession(): void {
  if (typeof window === "undefined") return;
  // MIGRATION EVICTION — not dead code. A raw keystone token left in localStorage
  // under this key by a previous build format is evicted here: persistSession
  // never writes the key, so nothing else removes it. Keep this unconditional
  // removal until no browser can still hold such a token, then delete it along
  // with `evictMigratedToken()` below.
  window.localStorage.removeItem(MIGRATED_KS_KEY);
  window.localStorage.removeItem(CAT_KEY);
  window.localStorage.removeItem(REGION_KEY);
  window.sessionStorage.removeItem(STORAGE_KEY);
}

/**
 * MIGRATION EVICTION — call once at app start (see `src/app/providers.tsx`).
 *
 * Same reasoning as the removal in `clearSession()`: a tab that never signs
 * out again (browser left open across a deploy) would otherwise carry a
 * stale raw keystone token in localStorage indefinitely. This is the
 * app-start counterpart for that case. Delete this function and its call site
 * together with the removal in `clearSession()`.
 */
export function evictMigratedToken(): void {
  if (typeof window === "undefined") return;
  window.localStorage.removeItem(MIGRATED_KS_KEY);
}

// ---------------------------------------------------------------------------
// Auth operations
// ---------------------------------------------------------------------------

/**
 * Authenticate against Keystone v3 (via skyline) and return a scoped session.
 * On failure `api.ts` throws an `ApiError` with code "auth" (401/403) or
 * "unavailable" (network/5xx).
 */
export async function login(credentials: Credentials): Promise<Profile> {
  const profile = await apiFetch<Profile>("/api/auth/login", {
    authenticated: false,
    method: "POST",
    body: JSON.stringify(credentials),
  });
  persistSession(profile);
  return profile;
}

/**
 * Re-scope the current session to the chosen project (multi-project flow).
 * Uses the dedicated `/api/auth/switch_project/{id}` mount, authenticated via
 * the session cookie set during `login`.
 */
export async function switchProject(projectId: string): Promise<Profile> {
  const profile = await apiFetch<Profile>(
    `/api/auth/switch_project/${encodeURIComponent(projectId)}`,
    { authenticated: true, method: "POST" },
  );
  persistSession(profile);
  return profile;
}

/**
 * Re-read the profile to extend the session, WITHOUT re-authenticating.
 *
 * Skyline answers login with two clocks: the keystone token lasts twelve
 * hours, while the `session` cookie every authenticated `/api/v1/*` route is
 * checked against carries `exp` at sixty minutes. `GET /api/auth/profile`
 * re-issues that cookie (and re-cookies a fresh keystone token) for a session
 * that is still valid — the same mechanism skyline's own console uses to
 * outlive the hour — and returns a `Profile` carrying the new `exp`, which
 * `persistSession` writes into the snapshot.
 *
 * Errors are NOT caught here: a 401 means the session is already gone and
 * `apiFetch` has signed out through `handleSessionExpired()`, and anything else
 * is the caller's to retry (`use-session-renewal.ts`).
 */
export async function renewSession(signal?: AbortSignal): Promise<Profile> {
  const profile = await apiFetch<Profile>("/api/auth/profile", { authenticated: true, signal });
  persistSession(profile);
  return profile;
}

/** Sign out: clears the skyline session cookie and all local auth material. */
export async function logout(): Promise<void> {
  try {
    await apiFetch<unknown>("/api/auth/logout", {
      authenticated: true,
      method: "POST",
      // A 401 from /logout means the session is ALREADY gone — which is this
      // call's goal, not an expiry. Without this, api.ts's global 401 branch
      // fires `handleSessionExpired()`: a hard navigation to /login?expired=1
      // from inside sign-out, telling the user their session timed out when in
      // fact they pressed the button.
      suppressAuthRedirect: true,
      // Sign-out awaits this call, but the expiry path cannot — it hard-navigates
      // immediately. `keepalive` lets the request outlive the document instead of
      // being cancelled on unload. `ApiRequestOptions extends RequestInit`, so it
      // reaches `fetch` unchanged.
      //
      // The failure is silent by design, and nothing reports it: if `keepalive`
      // is unsupported or the request is cancelled on unload anyway, `fetch`
      // rejects, the `finally` below still clears the local session, and
      // `session-expiry.ts`'s `.catch()` absorbs the rejection — so the browser
      // looks signed out while the server session is still live, with nothing in
      // production to say it happened.
      keepalive: true,
    });
  } finally {
    clearSession();
  }
}
