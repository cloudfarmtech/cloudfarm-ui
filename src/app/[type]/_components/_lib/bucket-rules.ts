/**
 * bucket-rules.ts — the two product rules the bucket surfaces apply to a name:
 * whether a NEW name is safe to create, and whether an EXISTING bucket belongs
 * to a platform service.
 *
 * Both live here rather than in `swift.ts` because neither is transport: the
 * server accepts names this module rejects, and "System" is a CloudFarm
 * concept RGW knows nothing about.
 */

import { requiredError } from "@/lib/validation/field-rules";

/* --------------------------- create-name validation ------------------------ */

/**
 * Bucket-name validity for the CREATE field only.
 *
 * This is a compatibility guardrail, NOT a mirror of server validation. RGW's
 * Swift handler is far looser than S3 naming — a service-owned bucket such as
 * `database_backups` can exist despite the underscore being illegal under S3. So the UI is not
 * echoing a rejection the server would make; it is stopping the user from creating a bucket that
 * the S3 access this console advertises could never address.
 *
 * The rule (Ceph's documented S3 naming, with one deliberate tightening):
 *  - 3–63 characters;
 *  - lowercase letters, digits and hyphens only;
 *  - must start and end with a letter or digit;
 *  - must not parse as an IPv4 address;
 *  - **dots excluded even though S3 permits them** — a dotted name breaks TLS
 *    certificate matching under virtual-hosted-style addressing, which is the
 *    one failure a user could not diagnose from the console.
 *
 * A by-product worth keeping: `+` and `_` are excluded, so no user-created name
 * can ever collide with the `<bucket>+segments` convention large uploads will
 * use.
 *
 * NEVER apply this to display, filtering or sorting — the service-owned
 * buckets fail it and must still render.
 */
export const BUCKET_NAME_MIN = 3;
export const BUCKET_NAME_MAX = 63;

const LABEL_OK = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

export type BucketNameProblem =
  | "too-short"
  | "too-long"
  | "charset"
  | "edges"
  | "ip-like"
  | "duplicate";

export interface BucketNameCheck {
  /** Trimmed value actually submitted. */
  trimmed: string;
  /** The first problem, or null when the name is usable. */
  problem: BucketNameProblem | null;
  /** Ready-to-render message for the field's error slot; null when valid. */
  error: string | null;
  /**
   * Why submit is held, for the CTA's `disabledReason`; null when submittable.
   *
   * An empty field carries a reason but no `error`: the rule belongs on screen
   * at the button (mark the field, state the rule under it, disable the CTA with
   * the reason on screen), while a pristine field is not scolded before a
   * character is typed.
   */
  blockedReason: string | null;
  /** Submit gate: non-empty and problem-free. */
  valid: boolean;
}

/**
 * Validation copy for the create field. Each message states the rule rather
 * than the violation, so the user can satisfy it on the first retry.
 */
const MESSAGES: Record<BucketNameProblem, string> = {
  "too-short": `Use at least ${BUCKET_NAME_MIN} characters`,
  "too-long": `Use ${BUCKET_NAME_MAX} characters or fewer`,
  charset: "Use lowercase letters, numbers and hyphens only",
  edges: "Start and end with a letter or number",
  "ip-like": "This can’t look like an IP address",
  duplicate: "A bucket with this name already exists",
};

/**
 * Validate a candidate bucket name against `existingNames`.
 *
 * The duplicate check is client-side and load-bearing: Swift's `PUT` is
 * idempotent, so creating an existing bucket answers 202 Accepted rather than a
 * conflict — the server will not stop it, and without this check the UI would
 * announce a bucket the user never made.
 */
export function checkBucketName(
  raw: string,
  existingNames: readonly string[] = [],
): BucketNameCheck {
  const trimmed = raw.trim();

  const problem = firstProblem(trimmed, existingNames);
  const error = problem && trimmed ? MESSAGES[problem] : null;
  return {
    trimmed,
    problem,
    // An empty field is not an error yet — it is simply not submittable.
    error,
    blockedReason: error ?? (trimmed ? null : requiredError(raw, "Name") ?? null),
    valid: trimmed.length > 0 && problem === null,
  };
}

function firstProblem(
  name: string,
  existingNames: readonly string[],
): BucketNameProblem | null {
  if (!name) return null;
  if (name.length < BUCKET_NAME_MIN) return "too-short";
  if (name.length > BUCKET_NAME_MAX) return "too-long";
  // Order matters: a name that is well-formed apart from its edges should say
  // so, rather than being lumped into the charset message.
  if (!/^[a-z0-9-]+$/.test(name)) return "charset";
  if (!LABEL_OK.test(name)) return "edges";
  if (IPV4.test(name)) return "ip-like";
  if (existingNames.includes(name)) return "duplicate";
  return null;
}

/* ------------------------------ managed buckets ---------------------------- */

/**
 * Buckets a platform service owns and writes to. Each name is the service's
 * default container setting:
 *
 *  - `volumebackups`    — Cinder's Swift backup driver (`backup_swift_container`)
 *  - `database_backups` — Trove (`backup_swift_container`)
 *  - `database_logs`    — Trove (`guest_log_container_name`)
 *
 * All three are plain and unprefixed, identical in every project account; none
 * is per-project. They render and browse, but every mutation is withheld.
 * Trove writes its backup SEGMENTS into the same bucket rather than a sibling,
 * so no `…_segments` companion appears and none is listed here.
 */
export const MANAGED_BUCKET_NAMES: readonly string[] = [
  "volumebackups",
  "database_backups",
  "database_logs",
];

/**
 * Prefixes owned by a service, for the buckets whose names carry an id.
 *
 * Empty by default: the one real candidate is Glance in `swift_store_multi_tenant`
 * mode, which creates `glance_<image-uuid>` in the image owner's account; a
 * Ceph-RBD backed Glance writes no bucket (upstream source; not observed). The
 * seam exists because this app would create `<bucket>+segments` for large
 * uploads, which must be managed the moment it can exist.
 */
export const SYSTEM_BUCKET_PREFIXES: readonly string[] = [];

/**
 * Is this bucket owned by a platform service?
 *
 * A predicate over data, not three hard-coded comparisons — the prefix case
 * above and the `+segments` buckets of large uploads both need it, and gating on the
 * predicate (rather than on a rendered disabled control) is what keeps a later
 * refactor from re-enabling a mutation on a service-owned bucket by accident.
 */
export function isSystemBucket(name: string): boolean {
  if (MANAGED_BUCKET_NAMES.includes(name)) return true;
  return SYSTEM_BUCKET_PREFIXES.some((prefix) => name.startsWith(prefix));
}
