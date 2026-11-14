/**
 * barbican.ts — OpenStack Barbican (Key Manager) client.
 *
 * Transport: DIRECT to Barbican via the proxy + X-Auth-Token, through
 * `serviceBase("barbican")`. Barbican is the ordinary case — no project id
 * anywhere in a path (the token's scope selects the project), so unlike Trove
 * and Swift there is no `barbicanBase()` helper and none is needed.
 *
 * Barbican is an OPTIONAL service: callers probe `hasService("barbican")`
 * before rendering. `v1` is the only major version the service has ever
 * shipped (`GET /` returns exactly one version entry, `v1`, status `stable`).
 *
 * NO MICROVERSION HEADER IS SENT, and that is a decision rather than an
 * oversight. Barbican DOES have microversions — `OpenStack-API-Version:
 * key-manager 1.1` is honoured and echoed, and 1.2 is a hard 406 with an HTML
 * body rather than either JSON envelope — and 1.1 adds exactly one field to a
 * secret: `consumers`, the services that registered a reference to it. Two
 * reasons we do not ask for it:
 *
 *  1. Sending a microversion a deployment caps below would 406 the WHOLE list.
 *     The header buys one advisory field and risks the entire screen.
 *  2. `consumers` cannot answer the question that matters. A NON-empty array
 *     proves the secret is in use, but an EMPTY one proves nothing.
 *     Octavia does NOT register as a consumer, both in the driver
 *     (upstream: octavia/certificates/manager/barbican.py, `delete_cert`
 *     carries the comment "this will be fixed once Secrets have Consumer
 *     registration" and takes no action) and on the wire (`consumers: []` on a
 *     secret read at 1.1 after storing it). So an empty array proves nothing for
 *     exactly the case a delete guard would exist to catch, and no guard is
 *     built on it. Below microversion 1.2 delete has no consumer protection at
 *     all.
 *
 * The delete confirm therefore states the consequence UNCONDITIONALLY, which
 * protects the operator whether or not consumers are registered. Revisit this
 * only if Octavia gains consumer registration.
 *
 * Field-shape notes:
 * - There is NO bare `id` on a secret, on the collection route or the get-one
 *   route. The only identifier is `secret_ref`, a fully-qualified URL pointing
 *   at Barbican's OWN host and port (e.g. `https://openstack.example.com:9311/
 *   v1/secrets/<uuid>`), which is not the proxied path this app talks to and
 *   must never be fetched or linked. `secretId()` parses the trailing UUID
 *   out. The raw ref string is exactly what Octavia listeners carry in
 *   `default_tls_container_ref`, `client_ca_tls_container_ref` and
 *   `sni_container_refs`.
 * - `name` is nullable and non-unique: Barbican enforces neither. Two secrets
 *   may share a name, and a secret may have none at all. The name is never an
 *   identifier; surfaces fall back to the short id.
 * - `algorithm`, `bit_length`, `mode` and `expiration` are all nullable, and
 *   are `null` on every secret created without them — they are
 *   caller-supplied metadata Barbican never derives.
 * - Timestamps are NAIVE ("2025-01-15T09:30:00", no trailing `Z`), the same
 *   trap as Trove/Cinder/Nova: `new Date` reads them as browser-local. Every
 *   consumer must go through `toUtcDate`.
 * - A secret is IMMUTABLE after creation: there is no `PATCH`, and the name
 *   cannot be changed. The one `PUT` writes the payload of a secret created
 *   without one, once (see `createSecret`). No Edit affordance is withheld.
 * - Listing requires `role:member` — a pure `reader` cannot list at all.
 *   Nothing this client calls is admin-only.
 *
 * Two collections live here: secrets, and the containers that group references
 * to them. They share an envelope, a paging model and an immutability story,
 * but differ in two ways that matter — see `listContainers`.
 *
 * PAYLOADS ARE READ, FOR TWO NARROW REASONS AND NO OTHERS. The original
 * stance — that `GET /v1/secrets/{id}/payload` stays unimplemented, so what an
 * operator stores can never be read back through the UI — held while nothing in
 * the product needed to know what a secret contained. Two features now do, and
 * each NARROWS the rule rather than dropping it:
 *
 *  1. TO DESCRIBE A CERTIFICATE. Load balancer TLS needs it: a certificate
 *     picker that lists secrets by name alone makes the operator choose blind,
 *     and the wrong choice is only caught by Octavia. The payload is fetched to
 *     PARSE, and only the certificate's own public facts (common name, SANs,
 *     issuer, validity) are ever displayed. A private key inside a bundle is
 *     decoded in memory and never rendered, logged or copied out.
 *  2. TO SHOW IT TO THE OPERATOR WHO ASKED FOR IT BY NAME. `/key-manager/[id]`
 *     reveals the stored material on an explicit gesture, never as part of the
 *     detail read. A detail page that shows no material and says nothing about
 *     it lets operators read the metadata labels (`algorithm`, `mode`) AS the
 *     material. An unreadable payload is defensible; an unreadable payload
 *     nobody is told about is not.
 *
 * The narrowing that keeps (2) honest: the payload never rides the detail
 * query, so it never enters the TanStack Query cache and never loads for an
 * operator who did not ask. See `use-secret-payload.ts`. No other screen
 * renders secret material at all. (2) covers EVERY stored format, not only
 * `text/plain`: a binary payload is shown as base64 of the bytes Barbican
 * serves, labelled as base64.
 *
 * ONE TRANSPORT PAIR SERVES BOTH: `getSecretPayloadBytes` and
 * `getSecretPayloadText`, split by what the caller can actually hold rather
 * than by feature. The split is not stylistic — Barbican serves the DECODED
 * bytes of an `application/octet-stream` or `application/pkcs8` secret, and a
 * PKCS12 bundle read through `res.text()` mojibakes into U+FFFD. Each wrapper
 * sends its own `Accept` explicitly, because the header MUST match the
 * secret's `content_types.default`: `application/json` — the header a JSON
 * client sends by default — is a hard 406, "Wrong payload content-type."
 * See `getSecretPayloadBytes` for the full `Accept` table.
 *
 * `getSecret` (the detail read behind `/key-manager/[id]`) sends NO
 * microversion header either, for the same reason `listSecrets` does not:
 * `key-manager 1.1` only adds a `consumers` KEY INSIDE secret metadata, and an
 * empty array there still cannot prove a secret is unused — Octavia does not
 * register as a consumer at all (see above). That reasoning is per-secret, not per-request-volume, so it applies to one GET
 * exactly as it does to the list.
 *
 * Consumers are read a different way instead: `GET /v1/secrets/{id}/consumers`
 * is a DEDICATED sub-route, and it is NOT gated by the microversion at all —
 * it answers 200 at the default `key-manager 1.0` with no header sent. So `listSecretConsumers` below needs none of the
 * 406-risk reasoning above; it is a plain, always-available read, and it
 * exists to DISPLAY the services that have registered. The "an empty list
 * proves nothing" half of the reasoning still applies to ITS result — see the
 * function doc.
 *
 * Barbican's own faults are FLAT, `{"code", "title", "description"}`, with the
 * sentence in `description`; an unauthenticated call is answered by
 * keystonemiddleware in the ordinary nested `{"error": {…}}` form instead.
 * `errors.ts` handles both.
 */

import { apiFetch, apiRequest } from "@/lib/api";
// Straight at the module, not through `@/lib/certificates`' barrel: these are
// two strings, and the barrel would drag the whole parsing/crypto layer into
// the transport client. `pending.ts` imports back from here TYPE-ONLY, so the
// dependency is erased at build time and there is no runtime cycle.
import {
  CERTIFICATE_REQUEST_REF_NAME,
  PRIVATE_KEY_REF_NAME,
} from "@/lib/certificates/pending";
import { serviceBase } from "@/lib/openstack/catalog";

/* ---------------------------------- types --------------------------------- */

/**
 * A secret's METADATA. The collection route and the get-one route return
 * byte-identical shapes — there is no richer get-one
 * serializer here, unlike Trove's configurations. `content_types` is the one
 * field that appears only once a payload has been stored, which is why it is
 * optional rather than nullable.
 */
export interface BarbicanSecret {
  /** Fully-qualified URL on Barbican's own host — NOT a proxied path. The id
   *  lives in its last segment; use `secretId()`. */
  secret_ref: string;
  /** Nullable and non-unique — Barbican enforces neither. */
  name: string | null;
  /** Only ever `ACTIVE`. Barbican's vocabulary is `PENDING`/`ACTIVE`/`ERROR`,
   *  but the model sets `ACTIVE` unconditionally on construction and every
   *  non-`ACTIVE` write in the service is on orders, which this product does
   *  not surface — so nothing polls for a status transition, and an unmapped
   *  value would be a genuine signal. */
  status: string;
  secret_type: string | null;
  algorithm: string | null;
  bit_length: number | null;
  mode: string | null;
  /**
   * Naive datetime (UTC), or null when the secret never expires.
   *
   * Barbican applies `expiration IS NULL OR expiration > utcnow` to EVERY
   * secret query, so the moment a secret passes its expiration it vanishes from
   * `GET /v1/secrets` AND 404s on its own routes, while still sitting in the
   * database. A fresh read therefore never returns a past expiration, and a
   * row can disappear between refreshes with nothing deleted.
   *
   * The UI still renders an Expired state: a page that does not poll keeps the
   * value it read while the secret was valid, and the expiry tier is
   * recomputed against the clock on every render, so a tab left open across
   * the deadline reads Expired rather than a silently wrong future date.
   * Expiry cascades nothing — see `BarbicanContainer.secret_refs`.
   */
  expiration: string | null;
  /** Naive datetimes — always present. */
  created: string;
  updated: string;
  /** Keystone user id of the creator. Not a name; resolving it needs Keystone. */
  creator_id: string | null;
  /** Present only once a payload has been stored. */
  content_types?: Record<string, string>;
}

/** One entry from `GET /v1/secrets/{id}/consumers` — a service that
 *  registered a reference to this secret (e.g. `cinder`/`volume` for volume
 *  encryption — illustrative shape only). NOT Octavia — see the file header:
 *  Octavia never registers as a consumer at all. */
export interface BarbicanSecretConsumer {
  service: string;
  resource_type: string;
  resource_id: string;
  status: string;
  created: string;
  updated: string;
}

/** `GET /v1/secrets/{id}/consumers` envelope — same paging shape as the
 *  secrets/containers collections. */
export interface BarbicanSecretConsumersPage {
  consumers: BarbicanSecretConsumer[];
  total: number;
  next?: string;
  previous?: string;
}

/** `GET /v1/secrets` envelope. `next`/`previous` appear only when the window
 *  they describe exists. */
export interface BarbicanSecretsPage {
  secrets: BarbicanSecret[];
  total: number;
  next?: string;
  previous?: string;
}

/** One secret reference inside a container, with the role it plays there
 *  (`certificate`, `private_key`, `public_key`, `intermediates`, or any name
 *  for a `generic` container). */
export interface BarbicanSecretRef {
  name: string | null;
  secret_ref: string;
}

/**
 * A container's metadata. Same envelope family as a secret, and its IDENTITY is
 * immutable — `PATCH` and `PUT` are both 405, so a container can never be
 * renamed or re-typed after creation. Its MEMBERSHIP is not: see
 * `addContainerSecret` / `removeContainerSecret`.
 *
 * `GET /v1/containers/{id}` returns nothing the collection does not. Its two
 * 404s are distinguishable — a non-UUID id answers "Not Found. Provided
 * container id is invalid.", a well-formed id with no row "Secrets container
 * not found." — and there is no expiration filter on containers, so a
 * container 404 means deleted (or another project's), never expired.
 *
 * Its consumers are the LEGACY `{name, URL}` model, not a secret's, and no
 * OpenStack service registers one (Octavia's only `register_consumer` call
 * sits behind `check_only=False` in its legacy Barbican cert manager, which no
 * call site passes). Its ACL read is synthesized from a
 * default rather than stored. Neither is surfaced.
 *
 * `consumers` is present on EVERY read here with no microversion header, unlike
 * a secret's (which needs 1.1). It is still not proof of safety when empty —
 * see the microversion note in the file header.
 */
export interface BarbicanContainer {
  /** Fully-qualified URL on Barbican's own host — NOT a proxied path. */
  container_ref: string;
  /** Nullable and non-unique, exactly like a secret's. */
  name: string | null;
  status: string;
  /** `generic` | `rsa` | `certificate`. */
  type: string | null;
  created: string;
  updated: string;
  creator_id: string | null;
  /**
   * The secrets this container groups.
   *
   * A reference DISAPPEARS from here when its secret is DELETED, silently, and
   * the container's `status` stays ACTIVE: deleting the certificate out of a
   * `certificate` container leaves it holding only its private key. So the
   * length of this array is a real operational fact, not a formality.
   *
   * EXPIRY cascades nothing: no code runs at an expiration boundary, so an
   * expired secret's reference STAYS here while the secret itself 404s and is
   * absent from the collection. Resolve references with one paged
   * `listSecrets` and a client-side join, never N× get-one; an unresolved row
   * is expired, deleted or another project's, indistinguishably, and must
   * never read "Deleted" (upstream: barbican/model/models.py).
   */
  secret_refs: BarbicanSecretRef[];
  consumers: unknown[];
}

/** `GET /v1/containers` envelope — identical in shape to the secrets one. */
export interface BarbicanContainersPage {
  containers: BarbicanContainer[];
  total: number;
  next?: string;
  previous?: string;
}

/* -------------------------------- constants -------------------------------- */

/**
 * Page size we ask for. Barbican's DEFAULT is 10 — not 100, and not unlimited
 * — so an unpaged `GET /v1/secrets` silently returns the first ten secrets and
 * looks entirely healthy while hiding the rest: with 15 secrets present, the
 * bare call returns 10 plus a `next` link.
 *
 * 100 is Barbican's own `max_allowed_limit` default; asking for more is clamped
 * to it server-side rather than rejected, so this is the largest page we can
 * actually receive.
 */
const PAGE_LIMIT = 100;

/**
 * Runaway backstop on the paging loop, not a product limit: at `PAGE_LIMIT`
 * per page it bounds one read at 100,000 rows, and exists so a server that
 * keeps handing back a `next` cannot spin the browser forever. Reaching it
 * THROWS rather than returning a short list that looks complete.
 */
const MAX_PAGES = 1000;

/* --------------------------------- helpers -------------------------------- */

/**
 * The secret's UUID, parsed out of `secret_ref`.
 *
 * `GenericResourceConfig<Row extends { id: string }>` requires an `id` and
 * Barbican supplies none, so this parse is on the critical path for every row.
 *
 * Deliberately assumes NOTHING about the host, scheme, port or version prefix:
 * `secret_ref` names Barbican's internal endpoint, which differs per
 * deployment and is not the proxy path this app uses. It takes the last
 * non-empty path segment and nothing else, so a trailing slash, a query string
 * or a fragment cannot shift the answer.
 *
 * Returns `""` for anything unparseable rather than throwing — a single
 * malformed row must not take down the whole list. `toSecretRow` keeps such a
 * row out of the table (an id-less row cannot be selected, sorted stably or
 * deleted), so `""` never reaches the UI as a usable identity.
 */
export function secretId(secretRef: string | null | undefined): string {
  if (!secretRef) return "";
  // Strip query + fragment before splitting: `…/secrets/<uuid>?foo=1` must not
  // yield "<uuid>?foo=1".
  const path = secretRef.split(/[?#]/)[0];
  const segments = path.split("/").filter(Boolean);
  return segments.length > 0 ? segments[segments.length - 1] : "";
}

/**
 * A container's UUID, parsed out of `container_ref`.
 *
 * Same job and same parse as `secretId` — Barbican returns no bare `id` on
 * either collection — so this delegates rather than repeating the rules. It
 * exists as its own name because a caller holding a container should not have
 * to reach for something called `secretId`.
 */
export function containerId(containerRef: string | null | undefined): string {
  return secretId(containerRef);
}


/** Proxied URL of one secret, or of a sub-route under it (`sub` starts with `/`). */
function secretUrl(id: string, sub = ""): string {
  return `${serviceBase("barbican")}/secrets/${encodeURIComponent(id)}${sub}`;
}

/** Proxied URL of one container, or of a sub-route under it (`sub` starts with `/`). */
function containerUrl(id: string, sub = ""): string {
  return `${serviceBase("barbican")}/containers/${encodeURIComponent(id)}${sub}`;
}

/**
 * The limit/offset paging loop `listSecrets` and `listContainers` share: pages
 * of `PAGE_LIMIT` from `collectionUrl`, with `extraQuery` appended to each
 * request, until the `next` link is absent or a page comes back empty. Reaching
 * `MAX_PAGES` with `next` still present throws an error naming `noun`.
 */
async function pageToExhaustion<Page extends { total: number; next?: string }, Row>(
  collectionUrl: string,
  extraQuery: string,
  rowsOf: (page: Page) => Row[] | undefined,
  noun: string,
): Promise<{ rows: Row[]; total: number }> {
  const rows: Row[] = [];
  let total = 0;

  for (let page = 0; page < MAX_PAGES; page++) {
    const offset = page * PAGE_LIMIT;
    const body = await apiFetch<Page>(
      `${collectionUrl}?limit=${PAGE_LIMIT}&offset=${offset}${extraQuery}`,
    );
    const batch = rowsOf(body) ?? [];
    rows.push(...batch);
    // `total` is the unfiltered collection size and is repeated on every page;
    // the last one read is as good as the first.
    if (typeof body.total === "number") total = body.total;

    if (!body.next || batch.length === 0) return { rows, total };
  }

  throw new Error(`Couldn’t list every ${noun}: stopped after ${MAX_PAGES} pages.`);
}

/* ---------------------------------- reads --------------------------------- */

/**
 * `GET /v1/secrets` — the whole collection, PAGED TO EXHAUSTION.
 *
 * Paging is by `limit`/`offset` and is driven from OUR OWN counter, never by
 * following the response's `next` href. That href is an absolute URL on
 * Barbican's internal host (`https://openstack.example.com:9311/v1/secrets?limit=
 * 10&offset=10`), which the browser cannot reach and which would bypass the
 * proxy and the auth header even if it could. It is read only as a "there is
 * more" signal, and Barbican omits it entirely at the last page.
 *
 * `sort=created:desc` is sent for CORRECTNESS, not presentation. Barbican
 * applies NO default ordering, and `limit`/`offset` paging over an unordered
 * query lets rows shift between requests — the same secret can come back on
 * two pages while another is never returned at all. An explicit sort pins the
 * window. The list's own display order is still decided client-side by
 * `defaultSort`; this is only what makes the pages disjoint.
 *
 * `created` is one of Barbican's nine accepted sort keys; an unaccepted key is
 * a hard 400 ("URI provided invalid query string parameters"), not a silent
 * fallback, so this string is not free-form.
 *
 * FILTERS MATCH EXACTLY. `?name=` is a SQL `LIKE` with no implicit wildcards
 * (`name=web-cert` finds that secret, `name=web` finds nothing), and `alg` and
 * `mode` behave the same; unknown query parameters are silently ignored. So
 * every filter on this list is client-side, and none is sent.
 *
 * Terminates on the ABSENT `next` link or an empty page — never on a
 * page-length guess alone. Past `MAX_PAGES` it throws instead of truncating.
 *
 * Returns metadata only. Barbican's list route serializes no payload under any
 * parameter; secret material is reachable only through the per-secret
 * `/payload` route (`getSecretPayloadBytes` / `getSecretPayloadText`).
 */
export async function listSecrets(): Promise<{ secrets: BarbicanSecret[]; total: number }> {
  const { rows, total } = await pageToExhaustion(
    `${serviceBase("barbican")}/secrets`,
    "&sort=created:desc",
    (page: BarbicanSecretsPage) => page.secrets,
    "secret",
  );
  return { secrets: rows, total };
}

/**
 * `GET /v1/secrets/{id}` — the detail read behind `/key-manager/[id]`.
 *
 * BYTE-IDENTICAL shape to a collection row — the one field it
 * can carry that a fresh list row usually cannot is `content_types`, which
 * appears only once a payload has been stored. No microversion header is sent;
 * see the file header for why that holds here exactly as it does for the list.
 *
 * Throws `ApiError` with `status === 404` for BOTH causes Barbican conflates:
 * the secret was deleted, or it has passed its `expiration` and Barbican's own
 * query filter (`expiration IS NULL OR expiration > utcnow`) now hides it
 * (see `BarbicanSecret.expiration`). Callers must not assume 404 means
 * deleted.
 */
export async function getSecret(id: string): Promise<BarbicanSecret> {
  return apiFetch<BarbicanSecret>(secretUrl(id));
}

/**
 * `GET /v1/secrets/{id}/consumers` — the services registered as using this
 * secret. NOT microversion-gated (see the file header); this is a plain read
 * available at the default version.
 *
 * `limit=100` is sent explicitly. The sub-route shares the same collection
 * shape as `/v1/secrets` and `/v1/containers` — default limit 10, max 100 —
 * and a bare call would silently show only the first ten if a deployment
 * ever registers more. Single page only: 100 consumers on one secret is far
 * past anything real, so this does not page to exhaustion the way
 * `listSecrets`/`listContainers` do.
 *
 * AN EMPTY RESULT PROVES NOTHING. This route reports what has REGISTERED,
 * which is not the same question as what is in use — and for the one service
 * that matters here the gap is known rather than suspected: Octavia does NOT
 * register as a consumer at all (see the file header). So callers must never
 * render a zero
 * count or an empty state from this: show the section only when it returns
 * something, and never use it to gate or soften the delete confirm's
 * unconditional consequence copy.
 */
export async function listSecretConsumers(id: string): Promise<BarbicanSecretConsumer[]> {
  const body = await apiFetch<BarbicanSecretConsumersPage>(
    secretUrl(id, `/consumers?limit=${PAGE_LIMIT}`),
  );
  return body.consumers ?? [];
}

/* --------------------------------- writes --------------------------------- */

/**
 * The body of `POST /v1/secrets`.
 *
 * Every key is optional to BARBICAN — its schema has no required list and
 * silently ignores unknown properties, so `POST {}` is a valid request that
 * creates an ACTIVE, payload-less, `opaque` secret. Two rules the schema does
 * NOT express and a caller must respect:
 *
 *  - `payload_content_type` is REQUIRED whenever `payload` is present ("If
 *    'payload' is supplied, 'payload_content_type' must also be supplied."),
 *    and sending it WITHOUT a payload is itself a 400. The `text/plain`
 *    default in the official reference and the `application/octet-stream`
 *    fallback in Barbican's own controller are both unreachable on a direct
 *    POST — neither may be relied on.
 *  - Only two content pairs are legal: `text/plain` with NO
 *    `payload_content_encoding` key, and `application/octet-stream` (or
 *    `application/pkcs8`) with `"base64"`. Every other combination is a 400 —
 *    `text/plain` with base64, octet-stream with no encoding, `application/json`
 *    as a payload type, and `"binary"`. That is why this product derives both
 *    fields rather than exposing them; see `secret-create.ts`.
 *
 * An absent key and an empty string are NOT the same thing here: `""` survives
 * validation as `""` rather than becoming `null`, so an optional field the
 * operator left blank must be OMITTED, never blanked.
 *
 * Barbican reshapes and checks less than it looks (upstream:
 * barbican/common/validators.py, barbican/plugin/util/mime_types.py):
 *  - the payload is never validated against `secret_type` — a `certificate`
 *    carrying a line of prose is a clean 201, so any mismatch warning is ours;
 *  - whitespace is stripped from every string on the POST, so a pasted PEM
 *    arrives without its trailing newline;
 *  - the 20000-byte payload limit is measured as RECEIVED, not decoded (a
 *    base64 payload's real ceiling is near 15000 raw bytes) and exceeding it
 *    is a 413; the 25000-byte request cap truncates the body into a
 *    "Malformed JSON" 400 instead (upstream source; not observed);
 *  - the quota refusal is a 403 ("…a quota has been reached."), not a 413,
 *    distinct from the policy 403. `quota_secrets` defaults to unlimited.
 */
export interface BarbicanSecretCreateBody {
  name?: string;
  secret_type?: string;
  payload?: string;
  payload_content_type?: string;
  payload_content_encoding?: string;
  /** ISO-8601, sent with an explicit `Z`. Any `iso8601`-parseable string is
   *  accepted and a value with no zone is read as UTC, so a browser picker's
   *  local wall-clock time must be converted and sent with `Z` — sending it
   *  naive silently shifts the expiry by the operator's offset. It must be
   *  strictly in the future ("'expiration' is before current time" otherwise). */
  expiration?: string;
  algorithm?: string;
  /** Integer 1–32767. Barbican rejects 0, a negative and anything larger.
   *  `algorithm`, `bit_length` and `mode` are checked for type and bounds and
   *  then never interpreted under the default `store_crypto` plugin — they are
   *  free-form metadata, and any guidance about them is ours. */
  bit_length?: number;
  mode?: string;
}

/** The 201 body. `secret_ref` is the ONLY field Barbican returns — no id, no
 *  name, no status. The `Location` header carries the same internal-host URL
 *  and is equally unfetchable, so it is not read. */
export interface BarbicanSecretCreated {
  secret_ref: string;
}

/**
 * `POST /v1/secrets` — ONE call, with the payload inline.
 *
 * SYNCHRONOUS and terminal: the 201 means the material is encrypted and
 * stored, `Secret.__init__` sets `ACTIVE` unconditionally, and there is no
 * transition to poll. Callers report the simple past.
 *
 * The metadata-only variant (`POST` without a payload, then a one-shot
 * `PUT /v1/secrets/{id}`) is deliberately NOT implemented. A payload-less
 * secret comes back ACTIVE and is indistinguishable from a real one in every
 * field this console reads, the completion PUT can run exactly once
 * (`409 "Secret already has data, cannot modify it."` afterwards — including
 * against any secret that carried its payload in from the POST), and there is
 * no Edit surface anywhere on this resource — so offering it would let the
 * product manufacture rows it could never repair.
 *
 * Returns the parsed id together with the raw ref: the id is what every other
 * route and the list rows are keyed by, and the ref string is exactly what an
 * Octavia listener carries in `default_tls_container_ref`.
 *
 * A store or crypto fault answers 500 ("Secret creation failure seen - please
 * contact site administrator.") — for example a misconfigured crypto plugin
 * key. Nothing here special-cases it and nothing should: Barbican sanitises it
 * at the source, so it cannot be told apart from a transient failure and
 * surfaces verbatim like any other backend fault. It raises before anything is
 * persisted, so a failed create leaves nothing behind.
 */
export async function createSecret(
  body: BarbicanSecretCreateBody,
): Promise<{ id: string; secretRef: string }> {
  const base = serviceBase("barbican");
  const created = await apiFetch<BarbicanSecretCreated>(`${base}/secrets`, {
    method: "POST",
    body: JSON.stringify(body),
  });
  const secretRef = created?.secret_ref ?? "";
  return { id: secretId(secretRef), secretRef };
}

/**
 * `DELETE /v1/secrets/{id}` — SYNCHRONOUS.
 *
 * 204, and an immediate `GET` of the same id already returns 404. There is no
 * deleting/soft-deleted state to poll through, so callers report the simple
 * past ("was deleted"), never the accepted-and-pending form. There is no batch
 * endpoint; bulk delete fans out. Delete has no state guard, and under default
 * policy a project member can delete a secret another member created.
 *
 * Deleting a secret an Octavia listener still references does NOT fail here —
 * Barbican has no back-reference to its consumers on this route. The
 * consequence copy on the confirm dialog is the only place that warning can
 * live.
 */
export async function deleteSecret(id: string): Promise<void> {
  await apiFetch<void>(secretUrl(id), { method: "DELETE" });
}

/**
 * `GET /v1/containers` — the whole collection, PAGED TO EXHAUSTION.
 *
 * Same envelope, same default limit of 10 and the same unfollowable absolute
 * `next` href as `listSecrets`. ONE deliberate difference: no `sort`.
 *
 * Barbican IGNORES `sort` on this collection — `name:desc`, `name:asc` and
 * `created:desc` all return the identical order, and a bogus sort key returns
 * 200 here where the secrets route returns a hard 400.
 * So the ordering guarantee `listSecrets` buys itself is simply not available,
 * and sending the parameter anyway would be a comment that lies: it would look
 * like the pages were pinned when nothing pins them.
 *
 * The practical exposure is small — a project would need more than
 * `PAGE_LIMIT` containers before a second request happens at all — but it is
 * real, and it is stated here rather than hidden behind a parameter that does
 * nothing. `?name=` and `?type=` filter exactly, as on secrets, so filtering is
 * client-side.
 */
export async function listContainers(): Promise<{
  containers: BarbicanContainer[];
  total: number;
}> {
  const { rows, total } = await pageToExhaustion(
    `${serviceBase("barbican")}/containers`,
    "",
    (page: BarbicanContainersPage) => page.containers,
    "secret container",
  );
  return { containers: rows, total };
}

/**
 * `GET /v1/containers/{id}` — one container, same shape `listContainers`
 * returns per row. The CSR flow's completion step (`use-certificate-csr.ts`)
 * uses this to find the `private_key` reference it needs to read back and
 * re-package — `listContainers()` would work too, but would re-fetch every
 * container in the project for one lookup.
 */
export async function getContainer(id: string): Promise<BarbicanContainer> {
  return apiFetch<BarbicanContainer>(containerUrl(id));
}

/**
 * `POST /v1/containers` — all three types.
 *
 * Two callers: the CSR flow's write (`use-certificate-csr.ts`), which sends
 * `generic` and nothing else, and `/secret-containers`' create dialog, which
 * sends whichever type the operator chose.
 *
 * `certificate` and `rsa` containers validate their reference NAMES at create
 * time — `certificate` requires a `certificate` reference, `rsa` requires both
 * `public_key` and `private_key` — which is exactly what makes them unusable
 * for an unfinished record: a `generic` container has no such requirement and
 * accepts `private_key` plus `certificate_request` alone.
 *
 * `type` is the schema's full enum and the ONLY required key. Note what the
 * schema does NOT enforce: `secret_refs` is not in its `required` list (the
 * official reference says otherwise; the source wins), and an EMPTY array
 * early-returns before any per-type rule runs, so this transport will happily
 * create an empty, ACTIVE `certificate` container. Because identity is
 * immutable and ADD is `generic`-only, such a container can never be repaired —
 * only deleted. Callers own the minimum-one-reference rule; see
 * `_lib/secret-container-create.ts` (upstream: barbican/common/validators.py,
 * `ContainerValidator`; upstream source; not observed).
 *
 * Per-type reference names (`_validate_rsa`, `_validate_certificate`):
 * `generic` takes any names and checks nothing; `rsa` requires `public_key` AND
 * `private_key` and also allows `private_key_passphrase`; `certificate`
 * requires `certificate` and also allows `private_key`,
 * `private_key_passphrase` and `intermediates`. Any other name on `rsa` or
 * `certificate` is rejected. Reference names must be distinct across ALL
 * types — an absent name counts as `''`, so two unnamed references collide —
 * and the same secret may not appear twice even under two names. A secret's
 * declared type is never checked against the role it fills.
 *
 * Every `secret_ref` must be a string the key manager itself returned: the
 * service checks it against its OWN configured base URL (`host_href`), not
 * the proxied path this app talks to, and the rejection only says "Provided
 * field value is not supported". Never construct one. A referenced secret
 * that is gone — deleted, EXPIRED or another project's — is a 404 "Secret
 * provided for '<name>' doesn't exist.", checked ref by ref. Nothing checks
 * the secret's status or payload. There is no `maxItems`; the 25000-byte
 * request cap is the real ceiling. Validation order decides which single
 * message an operator sees: schema → empty-refs early return → duplicate names
 * → duplicate ids → ref host → unknown names → required names → quota →
 * secret existence.
 *
 * SYNCHRONOUS, like `createSecret`: the 201 means the container exists with
 * exactly the references given, immediately, and ACTIVE — there is no PENDING
 * path for a container and nothing to poll. `role:member`, like every write
 * here.
 */
export interface BarbicanContainerCreateBody {
  name?: string;
  type: "generic" | "rsa" | "certificate";
  secret_refs: BarbicanSecretRef[];
}

/** The 201 body — `container_ref` only, same shape as a secret's `secret_ref`. */
export interface BarbicanContainerCreated {
  container_ref: string;
}

export async function createContainer(
  body: BarbicanContainerCreateBody,
): Promise<{ id: string; containerRef: string }> {
  const base = serviceBase("barbican");
  const created = await apiFetch<BarbicanContainerCreated>(`${base}/containers`, {
    method: "POST",
    body: JSON.stringify(body),
  });
  const containerRef = created?.container_ref ?? "";
  return { id: containerId(containerRef), containerRef };
}

/**
 * `POST /v1/containers/{id}/secrets` — adds ONE reference to an existing
 * container. `201` with a body of `{"container_ref"}` — NOT the updated
 * container, so re-read it. A container's membership can change after
 * creation even though its own name and type cannot.
 *
 * ADD IS `generic`-ONLY: any other type is refused outright with `400 "Only
 * 'generic' containers can be modified."`. `name` here is a plain string, NOT
 * nullable — omit the key rather than sending `null`. The duplicate rule is
 * laxer than create's (name AND id must both match to `409`), and the ref host
 * check does not run; the ref is still sent verbatim so one rule covers both
 * paths (upstream: barbican/api/controllers/containers.py).
 *
 * NOT used by the CSR flow's completion step (`use-certificate-csr.ts`): a
 * `generic` container can never become a `certificate`-typed one Octavia will
 * accept (`BarbicanCert.__init__` raises on any container whose type is not
 * `certificate`, and a `certificate` container refuses to be created without a
 * `certificate` reference), so growing this container's membership further
 * would still leave the result unusable.
 * Completion instead assembles a PKCS12 secret, the same shape an import
 * produces, and retires the container. This function stays exported and
 * tested as a real Barbican capability, just not this flow's path.
 */
export async function addContainerSecret(id: string, ref: BarbicanSecretRef): Promise<void> {
  await apiFetch<void>(containerUrl(id, "/secrets"), {
    method: "POST",
    body: JSON.stringify(ref),
  });
}

/**
 * `DELETE /v1/containers/{id}/secrets` — removes ONE reference. 204, no body.
 *
 * IT TAKES A REQUEST BODY, which is unusual enough to trip a fetch wrapper:
 * the reference is identified by `{name, secret_ref}`, not by a path segment.
 * Barbican's own policy file documents this as
 * `/v1/containers/{id}/secrets/{secret-id}` — that path does route, but the
 * trailing segment is ignored and the body is still required, so anyone
 * following the policy doc writes a call that looks addressed-by-id and is not.
 *
 * REMOVES THE REFERENCE, NOT THE SECRET. The secret itself is untouched, the
 * same way deleting a container leaves its members alone.
 *
 * THE SERVICE APPLIES NO TYPE CHECK HERE, unlike the matching `POST`, which is
 * refused outright on a non-`generic` container. So this route WILL strip the
 * `certificate` reference out of a `certificate` container and leave it
 * unrepairable — the type can never change and the add is refused. The console
 * therefore offers Remove on `generic` containers only, and keeps at least one
 * reference; see `removeBlockedReason`. The absence of a type gate on REMOVE
 * is upstream source; not observed — only a `generic` removal has been seen
 * on the wire (upstream: barbican/api/controllers/containers.py).
 */
export async function removeContainerSecret(
  id: string,
  ref: BarbicanSecretRef,
): Promise<void> {
  await apiFetch<void>(containerUrl(id, "/secrets"), {
    method: "DELETE",
    body: JSON.stringify(ref),
  });
}

/**
 * `DELETE /v1/containers/{id}` — SYNCHRONOUS, like the secrets one (204, then
 * an immediate 404 on re-read).
 *
 * It does NOT delete the secrets the container references — they survive
 * untouched. The confirm dialog says so, because the opposite is the
 * reasonable assumption.
 */
export async function deleteContainer(id: string): Promise<void> {
  await apiFetch<void>(containerUrl(id), { method: "DELETE" });
}

/**
 * Retire a pending signing request WHOLE: both member secrets, then the
 * container that grouped them.
 *
 * THE ORDER IS LOAD-BEARING, and it is the reason this sequence lives in one
 * place instead of being written twice. Barbican drops a deleted secret's
 * reference from its container's `secret_refs` on its own (see
 * `BarbicanContainer.secret_refs`), so deleting the members FIRST means that
 * even if the final container DELETE fails, the leftover container no longer
 * carries both the `private_key` and `certificate_request` names that
 * `isCsrContainer` keys on — it stops being a pending record and disappears
 * from the list and the picker, rather than lingering as a ghost whose
 * private key is already gone. Deleting the container first would invert
 * that: the members would be orphaned, and `deleteContainer` does NOT remove
 * them (see above).
 *
 * TWO CALLERS, TWO ERROR POLICIES, ONE ORDER.
 *   - `bestEffort: true` — the CSR completion path. The operator is watching
 *     an operation whose real product (the PKCS12 bundle) already exists; a
 *     cleanup failure must not fail it.
 *   - `bestEffort: false` (default) — the Certificates list's delete. Removal
 *     IS the operator's intent, so the first failure throws and the caller
 *     reports the verbatim Barbican fault.
 *
 * Takes the already-fetched `BarbicanContainer` rather than an id: completion
 * holds the record anyway, and a caller that does not can `getContainer`
 * first. That keeps this function free of a redundant read and free of any
 * opinion about how the record was found.
 */
export async function retireSigningRequest(
  record: BarbicanContainer,
  opts: { bestEffort?: boolean } = {},
): Promise<void> {
  const bestEffort = opts.bestEffort === true;
  // Exactly the two references this product writes, by name — never "every
  // ref this container happens to hold". `isCsrContainer` requires both names
  // to be PRESENT, not to be the only ones, and an operator can add a
  // reference to a generic container from /secret-containers. Deleting
  // whatever else it carries would be a widening over the sequence this
  // replaced, and would reach a secret nothing here created.
  const memberIds = [PRIVATE_KEY_REF_NAME, CERTIFICATE_REQUEST_REF_NAME]
    .map((name) => secretId(record.secret_refs.find((r) => r.name === name)?.secret_ref))
    .filter((id) => id.length > 0);

  // Non-fatal for completion only — see above.
  const attempt = async (op: () => Promise<void>): Promise<void> => {
    try {
      await op();
    } catch (err) {
      if (!bestEffort) throw err;
    }
  };

  for (const id of memberIds) await attempt(() => deleteSecret(id));

  // An empty, unreferenced container left behind is inert, not a duplicate.
  const id = containerId(record.container_ref);
  if (id) await attempt(() => deleteContainer(id));
}

/**
 * `GET /v1/secrets/{id}/payload` — the stored material itself.
 *
 * The ONLY Barbican route here whose success body is not JSON, which is why it
 * goes through `apiRequest` rather than `apiFetch`. Its FAILURES are still
 * JSON, in the same two envelopes `parseOpenStackError` already knows, and
 * `apiRequest` throws an `ApiError` carrying that body before any byte of the
 * response is treated as payload — so a 403 can never reach a parser and be
 * reported as a corrupt certificate.
 *
 * `Accept` MUST MATCH the secret's own `content_types.default`, and that is
 * the whole contract of this route:
 *
 * | `Accept`                   | Result                                |
 * |---|---|
 * | absent                     | 200, `Content-Type: * / *`            |
 * | `text/plain`               | 200, `text/plain; charset=UTF-8`      |
 * | `* / *`                    | 200                                   |
 * | `application/octet-stream` | 200                                   |
 * | `application/json`         | **406** "Wrong payload content-type." |
 *
 * The header is therefore sent EXPLICITLY by each wrapper rather than left
 * off. Leaving it absent happens to work today only because `apiRequest` sets
 * no default `Accept`; the day it does — or a proxy adds one — every payload
 * read would 406 for a reason nothing in this file would explain.
 *
 * Throws `ApiError`. Two statuses mean something specific here and are NOT
 * the generic load failure:
 *   - `403` — the payload route is believed owner-or-ACL, narrower than the
 *     metadata `GET` that already succeeded (inferred from
 *     barbican/common/policies/secrets.py; upstream source; not observed). A
 *     member who can read the secret's metadata can be refused its material,
 *     so a 403 is an answer about access, not an outage. 403 is not in the
 *     official status list, which names 401 for insufficient permissions.
 *   - `404` — no payload stored ("Not Found. Sorry but your secret has no
 *     payload."; such a secret has no `content_types` key at all), or the
 *     secret expired between the two reads. This console's own create is
 *     payload-required, so the first cause only arises for a secret created
 *     elsewhere.
 *
 * THIS wrapper is the binary one, and the reason the pair is split: Barbican
 * serves the DECODED bytes for a secret stored as `application/octet-stream`
 * or `application/pkcs8` — a PKCS12 bundle among them — and `res.text()`
 * would mojibake them into U+FFFD. Read to PARSE, never to display: see the
 * file header.
 */
export async function getSecretPayloadBytes(
  id: string,
  /**
   * The secret's OWN `content_types.default`, when the caller knows it. The
   * reference is explicit that `Accept` must be one of the values in that
   * attribute, and an `application/pkcs8` secret is not documented to answer
   * to `application/octet-stream` — so a caller holding the metadata sends
   * what the secret says. The default keeps the TLS-parsing callers, which
   * read a bundle without its metadata, exactly as they were.
   */
  accept: string = "application/octet-stream",
): Promise<Uint8Array> {
  const res = await payloadResponse(id, accept);
  return new Uint8Array(await res.arrayBuffer());
}

/** The one payload request both wrappers send, with `Accept` set explicitly. */
function payloadResponse(id: string, accept: string): Promise<Response> {
  return apiRequest(secretUrl(id, "/payload"), { headers: { Accept: accept } });
}

/**
 * The same read for a `text/plain` secret — a PEM certificate or CRL, or the
 * material `/key-manager/[id]` reveals on demand. Same route, same statuses,
 * same `Accept`-must-match contract as `getSecretPayloadBytes` above; the
 * only difference is that a `text/plain` payload IS a string, so `res.text()`
 * is correct here and corrupting there.
 *
 * Callers must only reach this for a secret whose `content_types.default` is
 * `text/plain` — `SecretPayloadSection` routes exactly that here and sends
 * every other stored format to `getSecretPayloadBytes`, rendering those bytes
 * as base64 rather than guessing at them as text.
 *
 * Returns the body VERBATIM: no parse, no trim. A PEM's newlines and its
 * trailing newline both survive, and nothing here would be valid JSON anyway.
 */
export async function getSecretPayloadText(id: string): Promise<string> {
  const res = await payloadResponse(id, "text/plain");
  return res.text();
}
