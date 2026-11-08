/**
 * key-manager-detail-view.ts — view-model + pure assembler for
 * `/key-manager/[id]` (a Barbican secret). Mirrors
 * `database-configuration-detail-view.ts`: the screen never touches
 * `barbican.*` wire types, only this file and `use-secret-detail.ts` know the
 * shape.
 *
 * API facts, including every negative finding below, are documented in the file header and
 * per-call doc comments of `src/lib/openstack/barbican.ts`.
 *
 * NO STATUS-DERIVED FIELDS BEYOND THE RAW BUCKET. A secret only ever holds
 * `ACTIVE` on this console (`use-secrets.ts`), so this view carries `status`/
 * `statusBucket` for the same reason the list keeps its optional Status
 * column: an unmapped value is a real signal, not a formality to drop.
 */

import * as barbican from "@/lib/openstack/barbican";
import { secretStatusBucket, type SecretStatusBucket } from "@/hooks/use-secrets";
import { toUtcDate } from "@/lib/format";
import type { PageState } from "@/lib/async-state";

export type { PageState };

/**
 * One row of the "Used in containers" section — derived client-side, since
 * Barbican offers no `?secret_ref=` filter on `/v1/containers` (only exact
 * `name`/`type`). `role` is the reference's OWN name within the container
 * (`certificate`, `private_key`, `public_key`, `intermediates`, or any name a
 * `generic` container gave it) — not the secret's own name, which the section
 * does not repeat since the page is already about that one secret.
 */
export interface ContainerUsageRow {
  id: string;
  name: string;
  type: string;
  role: string;
}

/**
 * `content_types.default` → a friendly label for the Payload Format field.
 * Only two pairs are legal on a create (see `BarbicanSecretCreateBody` in
 * `src/lib/openstack/barbican.ts`), and this console's own create always sends
 * `text/plain` — a secret created another way (the OpenStack CLI, a different
 * tool) can carry `application/octet-stream`/`application/pkcs8`, so both are
 * mapped. An unrecognised value renders verbatim rather than being guessed at,
 * the same rule every other raw-enum field on this resource follows. `""` when
 * the secret has no stored payload at all — `content_types` is absent in that
 * case, which this console's own create flow never produces.
 */
const CONTENT_TYPE_LABEL: Record<string, string> = {
  "text/plain": "Plain text",
  "application/octet-stream": "Binary (base64)",
  "application/pkcs8": "Binary (base64, PKCS8)",
};

/** `""` when the secret has no stored payload. Exported for the unit test
 *  pinning the unrecognised-value fallback; screens read it off the view. */
export function payloadFormatLabel(contentTypes: Record<string, string> | undefined): string {
  const raw = contentTypes?.default;
  if (!raw) return "";
  return CONTENT_TYPE_LABEL[raw] ?? raw;
}

/** One entry of the Consumers section — `GET /v1/secrets/{id}/consumers`,
 *  read verbatim with no mapping beyond field naming. */
export interface ConsumerRow {
  service: string;
  resourceType: string;
  resourceId: string;
  status: string;
  created: string;
  updated: string;
}

/**
 * Which containers reference THIS secret, derived by scanning every
 * container's `secret_refs` for one whose parsed id matches. `containers ===
 * null` (the sub-read has not settled or failed) returns `[]` — the caller
 * gates the section on its own `SectionState`, never on this array being
 * empty, so a failed read can never be misread as "not referenced anywhere".
 */
function containerUsage(
  id: string,
  containers: barbican.BarbicanContainer[] | null,
): ContainerUsageRow[] {
  if (!containers) return [];
  const rows: ContainerUsageRow[] = [];
  for (const c of containers) {
    for (const ref of c.secret_refs ?? []) {
      if (barbican.secretId(ref.secret_ref) === id) {
        rows.push({
          id: barbican.containerId(c.container_ref),
          name: c.name ?? "",
          type: c.type ?? "",
          role: ref.name ?? "",
        });
      }
    }
  }
  return rows;
}

export interface SecretDetailView {
  id: string;
  /** `""` when the secret is nameless — Barbican requires no name. */
  name: string;
  status: string;
  statusBucket: SecretStatusBucket;
  /** `""` when absent. Barbican's own default is `opaque`, but that is the
   *  SERVER's default at create time, never fabricated here on read. */
  secretType: string;
  algorithm: string;
  bitLength: number | null;
  mode: string;
  /** `""` = never expires. A non-empty value was in the future AS OF THE
   *  LAST READ — Barbican hides an expired secret from its own get-one route
   *  (see `BarbicanSecret.expiration` in `src/lib/openstack/barbican.ts`), so a
   *  fresh load can never construct this view with a past `expiration`. This
   *  page does not poll, though, so a tab left open across the deadline keeps
   *  showing the frozen value — see `secretExpiryTier`, which is what lets that
   *  case still read correctly. */
  expiration: string;
  /** NAIVE Barbican datetimes, unparsed — every consumer must go through
   *  `toUtcDate`/`ValueCell type="datetime"`. */
  created: string;
  updated: string;
  /** Keystone user id of the creator, not name-joined. */
  creatorId: string;
  /** The fully-qualified URL on Barbican's OWN host — never fetched or
   *  linked, shown only as the literal an operator pastes into an Octavia
   *  listener's `default_tls_container_ref`. */
  secretRef: string;
  /** Friendly label for `content_types.default`, `""` when the secret has no
   *  stored payload — see `payloadFormatLabel`. */
  payloadFormat: string;
  /**
   * RAW `content_types.default`, `""` when no payload is stored.
   *
   * Carried alongside the label because the payload read needs the wire value
   * VERBATIM: `GET /v1/secrets/{id}/payload` answers 406 unless `Accept`
   * matches what the secret was stored as (`barbican.ts`). The label can never
   * substitute — it is lossy by design for an unmapped type, where it falls
   * back to the raw string but for a MAPPED one does not.
   */
  payloadContentType: string;
  containers: ContainerUsageRow[];
  /** Services registered as consumers, or `[]` when none are (which proves
   *  nothing — see `barbican.ts`). Render this section only when non-empty. */
  consumers: ConsumerRow[];
}

function toConsumerRow(c: barbican.BarbicanSecretConsumer): ConsumerRow {
  return {
    service: c.service ?? "",
    resourceType: c.resource_type ?? "",
    resourceId: c.resource_id ?? "",
    status: c.status ?? "",
    created: c.created ?? "",
    updated: c.updated ?? "",
  };
}

export function assembleSecretDetailView(
  id: string,
  secret: barbican.BarbicanSecret,
  containers: barbican.BarbicanContainer[] | null,
  consumers: barbican.BarbicanSecretConsumer[] | null,
): SecretDetailView {
  const status = secret.status ?? "";
  return {
    id,
    name: secret.name ?? "",
    status,
    statusBucket: secretStatusBucket(status),
    secretType: secret.secret_type ?? "",
    algorithm: secret.algorithm ?? "",
    bitLength: secret.bit_length ?? null,
    mode: secret.mode ?? "",
    expiration: secret.expiration ?? "",
    created: secret.created ?? "",
    updated: secret.updated ?? "",
    creatorId: secret.creator_id ?? "",
    secretRef: secret.secret_ref ?? "",
    payloadFormat: payloadFormatLabel(secret.content_types),
    payloadContentType: secret.content_types?.default ?? "",
    containers: containerUsage(id, containers),
    consumers: (consumers ?? []).map(toConsumerRow),
  };
}

export function emptySecretDetailView(id: string): SecretDetailView {
  return {
    id,
    name: "",
    status: "",
    statusBucket: "unknown",
    secretType: "",
    algorithm: "",
    bitLength: null,
    mode: "",
    expiration: "",
    created: "",
    updated: "",
    creatorId: "",
    secretRef: "",
    payloadFormat: "",
    payloadContentType: "",
    containers: [],
    consumers: [],
  };
}

/** Expiry warning tier — `null` (nothing to say), `"soon"` (within
 *  `withinDays`) or `"expired"` (past). */
export type SecretExpiryTier = "soon" | "expired" | null;

/**
 * Derived from the CLOCK, not from Barbican — the API reports no expiry
 * state at all (see `BarbicanSecret.expiration`), so this is presentation logic, not
 * a mapped server field.
 *
 * `"expired"` is reachable despite the get-one 404 that hides an already-past
 * secret from a FRESH load: this page does not poll, so a tab left open
 * across the deadline keeps rendering the frozen `expiration` it fetched
 * while the secret was still valid. Recomputing the tier against the current
 * clock on every render is what lets that stale-open-tab case still read
 * correctly, rather than showing a silently-wrong future-tense date.
 *
 * `withinDays` defaults to 7 — deliberately NOT the 30-day `RENEWAL_WINDOW_DAYS`
 * that `CertificatePicker` uses for the same underlying value elsewhere in the
 * product; the two windows differ.
 */
export function secretExpiryTier(
  expiration: string,
  withinDays = 7,
  now: number = Date.now(),
): SecretExpiryTier {
  if (!expiration) return null;
  const at = toUtcDate(expiration).getTime();
  if (Number.isNaN(at)) return null;
  if (at <= now) return "expired";
  const msUntil = at - now;
  return msUntil <= withinDays * 24 * 60 * 60 * 1000 ? "soon" : null;
}
