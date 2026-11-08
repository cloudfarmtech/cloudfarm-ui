"use client";

/**
 * use-certificate-list.ts — the certificates behind Security ▸ Certificates.
 *
 * A certificate outlives every listener that points at it and is used by several
 * at once, so it is a resource with its own section — not only a field-level
 * picker. This hook is the section's read.
 *
 * WHY A NEW HOOK, NOT `useCertificates` (`use-certificates.ts`) REUSED AS-IS.
 * `useCertificates(role)` answers the picker's question — "which secrets can
 * fill THIS ONE role's field" — for exactly one of `"server"`/`"ca"` at a
 * time, and is keyed and cached per role. The section's question is
 * different: "every certificate this project holds", both roles at once, in
 * one table. Calling the picker hook twice (once per role) would issue two
 * enrichment passes and two loading/error states for what the operator reads
 * as one list. So this hook fetches `listSecrets()` ONCE and classifies +
 * parses every candidate itself, producing the union the list actually draws.
 *
 * SAME CACHE ROOT AS KEY MANAGER, on purpose — exactly the precedent
 * `use-certificates.ts` already set (see its own header): this list and
 * `/key-manager` read the identical `GET /v1/secrets` collection, just
 * filtered and enriched differently. `qk.keyManager.list(...)` is the shared
 * root; a `"certificates-list"` suffix keys this hook's own cache entry
 * without inventing a second collection. `qk.keyManager.all` — which
 * `useSecretActions`'/`useCertificateActions`'s delete already invalidates —
 * therefore drops this hook's cache too, with no extra invalidation to wire.
 *
 * WHAT COUNTS AS A CANDIDATE. `classifySecret` (`@/lib/certificates`) reads
 * ONLY `content_types.default`: `"pkcs12"` for an octet-stream/pkcs8 bundle,
 * `"pem-certificate"` for `text/plain`, `"unknown"` for anything else
 * (including a secret with no payload at all). A secret classified `"unknown"`
 * is never a certificate candidate and is excluded before any payload read —
 * an opaque passphrase or symmetric key never appears here.
 *
 * ROLE FOLLOWS STORAGE FORMAT, not a successful parse. `pkcs12` is always the
 * `"server"` bundle shape (a listener's default/SNI certificate, or a pool's
 * client certificate) and `"pem-certificate"` is always the `"ca"` shape (a
 * client CA or a pool's CA) — `use-certificates.ts` fixes this mapping for the
 * picker and this hook keeps it, which is WHY a payload that fails to parse
 * can still carry a role: the intended role survives even when the bytes do
 * not (an `unreadable` row still carries `role: 'server'`).
 *
 * A REVOCATION LIST IS NOT A CERTIFICATE, and does not appear in this list.
 * Both a client CA and a CRL are stored as `text/plain`
 * (`use-certificates.ts`'s own note), so a `"pem-certificate"` candidate that
 * fails `parsePemCertificate` is tried against `parsePemCrl` before it is
 * called unreadable — a CRL parses cleanly there and is DROPPED rather than
 * listed, because a CRL's facts (issuer + update window, no CN, no SANs, no
 * expiry) do not fit this section's columns and the revocation-list picker
 * already lists it correctly.
 *
 * THE CSR FLOW'S RECORD is built here (without certificate-order support in
 * Barbican, the record is a container): a signing request in progress is a
 * `generic` Barbican CONTAINER holding a `private_key` reference and a
 * `certificate_request` reference. This hook fetches
 * `listContainers()` alongside `listSecrets()` to find those containers —
 * ONLY ones with BOTH names present count; an unrelated `generic` container
 * an operator built some other way is left alone entirely. Every match is
 * `kind: "pending"`; its `csrPem` and `commonName`/`subjectAltNames` come from
 * parsing the `certificate_request` secret (`parseCsrFacts`), never from
 * anything typed into a form that is long gone by the time this hook re-reads
 * it.
 *
 * A CSR container never grows a `certificate` ref and is never rendered as a
 * completed `HealthyCertificateRow` here: in Octavia's source (upstream
 * source; not observed) `BarbicanCert.__init__` raises unless a container's own
 * `type` is `"certificate"`, which a `generic` container can never become
 * (`PATCH`/`PUT` are 405, and a `certificate` container refuses creation
 * without a certificate reference already present). Completion
 * (`use-certificate-csr.ts`) instead assembles a PKCS12 bundle — the SAME
 * shape an ordinary import produces — as its OWN plain secret, and retires
 * the container (deletes both member secrets, then the container itself,
 * best-effort). So a COMPLETED signing request needs no special handling
 * here at all: it is a plain `pkcs12`-format secret, read by the ordinary
 * per-secret loop below exactly like any imported certificate.
 *
 * EXCLUDING THE MEMBER SECRETS FROM THE PER-SECRET LOOP, while a request is
 * still pending: `private_key` and `certificate_request` are plain Barbican
 * secrets in `listSecrets()` too, and without this exclusion they would
 * surface as their own bogus `"unreadable"` rows (a private key is not a
 * certificate or a CRL, so both parses in the per-secret loop fail).
 * `containerOwnedSecretIds` is the set that makes this exclusion possible;
 * built only from CSR-shaped containers, so a secret referenced by some
 * unrelated container an operator built another way is never touched. Once
 * completion deletes both member secrets (best-effort, non-transactional —
 * see `use-certificate-csr.ts`'s header), this exclusion becomes moot for
 * them on the next read; a cleanup failure that leaves one behind would
 * simply keep it excluded here for as long as the now-empty container
 * happens to survive, which is harmless.
 *
 * Enrichment is bounded exactly like the picker's, at the same
 * `ENRICH_CONCURRENCY`, for the same reason: a project with many secrets must
 * not open this list by firing one payload request per row.
 */

import { useQuery } from "@tanstack/react-query";

import {
  classifySecret,
  csrMemberSecretIds,
  isCsrContainer,
  parseCsrFacts,
  parsePemCertificate,
  parsePemCrl,
  parsePkcs12,
  type CertificateFacts,
} from "@/lib/certificates";
import {
  type BarbicanContainer,
  containerId,
  getSecretPayloadBytes,
  getSecretPayloadText,
  listContainers,
  listSecrets,
  secretId,
} from "@/lib/openstack/barbican";
import { useScope } from "@/hooks/use-overview";
import { useWebCryptoAvailable } from "@/hooks/use-web-crypto";
import { qk } from "@/lib/query-keys";
import type { CertificateRole } from "@/hooks/use-certificates";
import { autoRefetch } from "@/lib/transition-refetch";

const ENRICH_CONCURRENCY = 6;

interface CertificateListRowBase {
  id: string;
  /** Passed VERBATIM to Octavia if the operator selects this row's
   *  certificate elsewhere — never rendered to an operator (`secret_ref` is a
   *  Barbican-internal URL, and this product never shows one). */
  secretRef: string;
  /** Barbican's name, nullable and non-unique; blank becomes the id. */
  secretName: string;
  /** Naive Barbican `created` timestamp — run it through `toUtcDate` before
   *  formatting. */
  added: string;
}

export interface HealthyCertificateRow extends CertificateListRowBase {
  kind: "certificate";
  role: CertificateRole;
  facts: CertificateFacts;
  /** Intermediate certificates riding in the same bundle — only ever nonzero
   *  for a `"server"` (PKCS12) row; a `"ca"` row is a bare PEM certificate
   *  with no chain of its own to count. */
  chainCount: number;
}

export interface UnreadableCertificateRow extends CertificateListRowBase {
  kind: "unreadable";
  /** The role the STORAGE FORMAT implied — see the file header. Independent
   *  of the failed parse. */
  role: CertificateRole;
}

/**
 * A signing request awaiting its signed certificate — a `generic` Barbican
 * container holding a `private_key` and a `certificate_request` reference,
 * built by `use-certificate-csr.ts`'s `generateSigningRequest` and read back
 * by the container-driven branch below. It cannot terminate TLS and stops
 * existing the moment `completeSigningRequest` succeeds (the container is
 * retired, not upgraded in place — see this file's header).
 */
export interface PendingCertificateRow extends CertificateListRowBase {
  kind: "pending";
  commonName: string;
  subjectAltNames: string[];
  /** The CSR itself — PUBLIC material, safe to display and copy. The private
   *  key paired with it is never carried on this row and never rendered
   *  anywhere. */
  csrPem: string;
}

export type CertificateListRow =
  | HealthyCertificateRow
  | UnreadableCertificateRow
  | PendingCertificateRow;

/**
 * Runs `fn` over `items` with at most `limit` calls in flight, preserving
 * input order in the output. Mirrors `use-certificates.ts`'s own pool exactly
 * (a pool of workers pulling the next unclaimed index, not a pre-sliced
 * assignment) so a slow item never stalls workers that could keep moving
 * through the rest of the list.
 */
async function mapWithLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = next;
      next += 1;
      if (i >= items.length) return;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * Both hooks' read, and the only place the rule for what IS a certificate
 * lives — so a count can never disagree with the list it links to.
 *
 * `readBundles` is the ONE difference. A `pkcs12` secret's payload is the
 * bundle INCLUDING ITS PRIVATE KEY, and Barbican has no partial read: the
 * certificate's facts and the key arrive together or not at all. With
 * `readBundles: false` the bundle is never requested and the row is produced
 * from its storage format alone — a row either way, which is what keeps the
 * two reads countable against each other (a `pkcs12` candidate yields exactly
 * one row whether or not it parsed). The `text/plain` payloads are still read
 * there: a CA certificate and a CRL are stored identically and only the
 * payload tells them apart, and both are PUBLIC material.
 */
async function fetchCertificateRows({
  readBundles,
}: {
  readBundles: boolean;
}): Promise<CertificateListRow[]> {
  const [{ secrets }, { containers }] = await Promise.all([listSecrets(), listContainers()]);

  // A CSR-shaped container, and the secrets it owns. BOTH answers come
  // from `@/lib/certificates`'s `pending.ts` — the one place that defines
  // what a pending signing request is, shared with `use-certificates.ts`
  // so the list and the picker cannot drift about which records exist.
  const csrContainers = containers.filter(isCsrContainer);
  const containerOwnedSecretIds = csrMemberSecretIds(containers, secretId);

  const candidates = secrets
    .map((s) => ({ s, format: classifySecret(s) }))
    .filter((c) => c.format !== "unknown")
    .filter((c) => !containerOwnedSecretIds.has(secretId(c.s.secret_ref)));

  const secretRows = await mapWithLimit<
    (typeof candidates)[number],
    CertificateListRow | null
  >(candidates, ENRICH_CONCURRENCY, async ({ s, format }) => {
    const id = secretId(s.secret_ref);
    if (!id) return null;
    const role: CertificateRole = format === "pkcs12" ? "server" : "ca";
    const base = {
      id,
      secretRef: s.secret_ref,
      secretName: s.name?.trim() || id,
      added: s.created,
    };
    // The bundle carries the private key, so the row is built from the
    // storage format alone when the caller has not asked for its contents —
    // `unreadable` is literally true here: nothing read it.
    if (format === "pkcs12" && !readBundles) {
      const row: UnreadableCertificateRow = { kind: "unreadable", role, ...base };
      return row;
    }

    try {
      if (format === "pkcs12") {
        const contents = await parsePkcs12(await getSecretPayloadBytes(id));
        const row: HealthyCertificateRow = {
          kind: "certificate",
          role,
          facts: contents.leaf,
          chainCount: contents.intermediates.length,
          ...base,
        };
        return row;
      }
      const text = await getSecretPayloadText(id);
      try {
        const facts = await parsePemCertificate(text);
        const row: HealthyCertificateRow = {
          kind: "certificate",
          role,
          facts,
          chainCount: 0,
          ...base,
        };
        return row;
      } catch {
        // Not a certificate — try the other thing a `text/plain` secret
        // can legitimately be. A CRL is real but is not a certificate
        // (see the file header) and is dropped rather than listed.
        try {
          await parsePemCrl(text);
          return null;
        } catch {
          const row: UnreadableCertificateRow = { kind: "unreadable", role, ...base };
          return row;
        }
      }
    } catch {
      const row: UnreadableCertificateRow = { kind: "unreadable", role, ...base };
      return row;
    }
  });

  const containerRows = await mapWithLimit<BarbicanContainer, CertificateListRow | null>(
    csrContainers,
    ENRICH_CONCURRENCY,
    async (c) => {
      const id = containerId(c.container_ref);
      if (!id) return null;
      const base = {
        id,
        // The CONTAINER's own ref. It is not selectable and never reaches
        // Octavia — see `PendingCertificateRow`'s own doc comment — so
        // unlike every other row here, nothing downstream depends on this
        // being a secret ref specifically.
        secretRef: c.container_ref,
        secretName: c.name?.trim() || id,
        added: c.created,
      };

      // A CSR container is ALWAYS pending (see the file header): completion
      // never grows this container further, it produces its own plain PKCS12
      // secret and retires the container instead. The only public facts
      // available here are the CSR's own.
      try {
        const csrRef = c.secret_refs.find((r) => r.name === "certificate_request")?.secret_ref;
        const csrId = csrRef ? secretId(csrRef) : "";
        const csrPem = csrId ? await getSecretPayloadText(csrId) : "";
        const facts = await parseCsrFacts(csrPem);
        const row: PendingCertificateRow = {
          kind: "pending",
          commonName: facts.commonName,
          subjectAltNames: facts.subjectAltNames,
          csrPem,
          ...base,
        };
        return row;
      } catch {
        // The CSR itself couldn't be read back — nothing legible to show
        // for this record; dropped rather than a broken row. It still
        // exists in Barbican and remains deletable from there directly.
        return null;
      }
    },
  );

  return [...secretRows, ...containerRows].filter((r): r is CertificateListRow => r != null);
}

export interface UseCertificateListResult {
  rows: CertificateListRow[];
  isLoading: boolean;
  isError: boolean;
  /** WebCrypto is missing, so this list was never fetched — see below. */
  isInsecureContext: boolean;
  refetch: () => void;
  /** Epoch ms of the last successful read — drives the toolbar's "Updated" stamp. */
  dataUpdatedAt: number;
}

/**
 * The Overview's certificate COUNT, read without ever fetching a payload that
 * contains a private key.
 *
 * `/` is the post-login landing page: every operator, every session, before
 * anyone has asked for anything. Reading certificate expiry here would mean
 * parsing every `pkcs12` bundle — and a bundle is the certificate AND its
 * private key, with no partial read in Barbican. So the landing page reads
 * public material only, and expiry lives on `/certificates`, where an operator
 * goes on purpose.
 *
 * WHY A SECOND HOOK rather than the list's. `resource-rows.tsx` deliberately
 * shares each resource's own list hook so a count cannot disagree with the
 * list it links to. This is the one exception, and it is safe for a reason
 * that holds by construction: both reads run `fetchCertificateRows`, which
 * produces exactly one row per candidate whether or not the bundle was
 * opened, so the two agree on HOW MANY while differing on what is known about
 * each. A separate query key keeps the payload-free result out of the list's
 * cache entry.
 *
 * It returns ids, not rows: nothing here carries parsed facts, and a caller
 * must not be able to render a certificate from it.
 */
export function useCertificateCount(): { rows: Array<{ id: string }>; isLoading: boolean; isError: boolean } {
  const { projectId, region } = useScope();
  // Same gate as the list: `parsePemCertificate`/`parsePemCrl` need WebCrypto,
  // and an insecure origin can answer nothing here either.
  const secure = useWebCryptoAvailable();
  const enabled = projectId != null && secure;

  const query = useQuery({
    queryKey: [...qk.keyManager.list(projectId, region), "certificates-count"],
    enabled,
    queryFn: () => fetchCertificateRows({ readBundles: false }),
  });

  return {
    rows: (query.data ?? []).map((r) => ({ id: r.id })),
    isLoading: secure && (query.isLoading || (enabled && query.isPending)),
    isError: query.isError,
  };
}

export function useCertificateList(
  autoRefreshMs: number | null = null,
): UseCertificateListResult {
  const { projectId, region } = useScope();
  // An insecure origin has no `crypto.subtle`, so nothing below could parse a
  // payload anyway. But the reason the query is disabled rather than allowed
  // to fail is stronger than that: enriching a `pkcs12` row fetches a Barbican
  // payload that CONTAINS THE PRIVATE KEY, and over plain HTTP that crosses
  // the network in the clear. The guard belongs before the request, not after
  // the parse — see `@/lib/secure-context`'s header.
  const secure = useWebCryptoAvailable();
  const enabled = projectId != null && secure;

  const query = useQuery({
    queryKey: [...qk.keyManager.list(projectId, region), "certificates-list"],
    enabled,
    refetchInterval: autoRefetch(autoRefreshMs),
    queryFn: () => fetchCertificateRows({ readBundles: true }),
  });
  return {
    rows: query.data ?? [],
    // Mirrors `useSecretList`/`useCertificates`: keeps the skeleton up while
    // scope is still resolving (`enabled: false` leaves `isLoading` false but
    // `isPending` true), so a scope-less first paint renders loading rather
    // than briefly flashing an error. An insecure origin is NOT a scope that
    // is still resolving — it never will resolve — so it must not hold the
    // skeleton up: `secure &&` lets it fall straight through to the state the
    // view draws for it.
    isLoading: secure && (query.isLoading || (enabled && query.isPending)),
    isError: query.isError,
    isInsecureContext: !secure,
    refetch: () => void query.refetch(),
    dataUpdatedAt: query.dataUpdatedAt,
  };
}
