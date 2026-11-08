/**
 * Skyline `Profile` fixtures for the login E2E flows.
 *
 * Shapes mirror `skyline-apiserver` swagger `Profile`/`Project`/`User`/`Role`
 * and the app's `src/lib/auth.ts` `Profile` interface. The critical contract:
 * `Profile.projects` is an OBJECT MAP keyed by project id (NOT an array).
 *
 * These are static JSON snapshots used by Playwright route interception — no
 * live backend is contacted.
 */

const DOMAIN = { id: "default", name: "Default" };

const USER = { id: "u-1001", name: "john", domain: DOMAIN };

const ROLES = [
  { id: "r-1", name: "admin" },
  { id: "r-2", name: "member" },
];

const PROJECT_A = {
  id: "proj-a-0001",
  name: "Platform Team",
  domain: DOMAIN,
};

const PROJECT_B = {
  id: "proj-b-0002",
  name: "Data Science",
  domain: DOMAIN,
};

function profileBase(scoped: { id: string; name: string; domain: typeof DOMAIN }) {
  return {
    // No `keystone_token` field — the real `/api/auth/*` routes strip it from
    // the body and set it as an HttpOnly cookie instead (src/lib/auth.ts). Only
    // `keystone_token_exp` travels in the JSON.
    keystone_token_exp: "2026-06-20T18:00:00.000000Z",
    region: "eu1",
    exp: sessionExp(),
    uuid: "sess-abcdef-0001",
    user: USER,
    project: scoped,
    roles: ROLES,
    version: "1.0",
  };
}

/**
 * Single-project user: `projects` map has exactly ONE entry, so
 * `needsProjectSelection` is false → login goes straight to the app root.
 */
export const singleProjectProfile = {
  ...profileBase(PROJECT_A),
  default_project_id: PROJECT_A.id,
  projects: {
    [PROJECT_A.id]: {
      name: PROJECT_A.name,
      enabled: true,
      domain_id: DOMAIN.id,
      description: "Primary platform project",
    },
  },
};

/**
 * Multi-project user: `projects` map has TWO entries, so
 * `needsProjectSelection` is true → the ProjectPicker is shown after login.
 */
export const multiProjectProfile = {
  ...profileBase(PROJECT_A),
  default_project_id: PROJECT_A.id,
  projects: {
    [PROJECT_A.id]: {
      name: PROJECT_A.name,
      enabled: true,
      domain_id: DOMAIN.id,
      description: "Primary platform project",
    },
    [PROJECT_B.id]: {
      name: PROJECT_B.name,
      enabled: true,
      domain_id: DOMAIN.id,
      description: "Analytics project",
    },
  },
};

/** Profile re-scoped to project B, returned by a successful switch_project. */
export const switchedToBProfile = {
  ...profileBase(PROJECT_B),
  default_project_id: PROJECT_A.id,
  projects: multiProjectProfile.projects,
};

export const PROJECTS = { A: PROJECT_A, B: PROJECT_B };

export const VALID_CREDENTIALS = {
  username: "john",
  password: "s3cret-pass",
  domain: "Default",
  // The region the login form selects by default is the FIRST entry of the
  // pre-auth catalog served by the mock (`DEFAULT_REGIONS` → "staging"), which
  // is what gets sent verbatim in the /login payload. Keep these in sync.
  region: "staging",
};

/**
 * The `exp` a seeded session snapshot should carry: an hour out from now, which
 * is what a fresh skyline sign-in gives.
 *
 * Session renewal reads `exp` and treats a lapsed or unusable value as "renew
 * now rather than never", so a stale literal would make every mock spec fire a
 * `GET /api/auth/profile` its fixture does not model. Deriving it from the
 * clock keeps the fixture valid however long the suite lives.
 *
 * NOT usable from a `page.addInitScript` seed. Those closures are serialised and
 * evaluated inside the page, where this module's scope does not exist — calling
 * it there throws a ReferenceError that Playwright swallows, leaving the session
 * unseeded and every test on the login screen. TypeScript cannot catch it: the
 * name resolves perfectly well at compile time. Browser-side seeds therefore
 * write the same arithmetic inline, `Math.floor(Date.now() / 1000) + 60 * 60`.
 */
export function sessionExp(): number {
  return Math.floor(Date.now() / 1000) + 60 * 60;
}
