"use client";

/**
 * use-certificates.ts — the Barbican secrets that can act as a certificate,
 * described well enough to choose between.
 *
 * Barbican reports nothing about a payload's contents, so a picker built on the
 * list alone would show names and nothing else. This hook does the one extra
 * thing that makes the choice legible: it fetches each candidate's payload and
 * parses the certificate's PUBLIC facts out of it. Nothing private is surfaced
 * — see the stance note in `barbican.ts`.
 *
 * Two roles, two formats, and they are NOT interchangeable:
 *   - "server" — a PKCS12 bundle, for a listener's default/SNI certificate and
 *     for a pool's client certificate
 *   - "ca"     — PEM text, for a client CA, a pool's CA, or a revocation list
 *
 * The `"ca"` role covers TWO different structures, because Barbican cannot
 * separate them: a CA and a CRL are both stored as `text/plain`, so
 * `classifySecret` — which sees metadata only — classifies both as
 * `pem-certificate` (see its own note). Which one a payload actually holds is
 * settled HERE, by parsing: a certificate parse first, then a CRL parse when
 * that fails. The two are mutually rejecting structures, asserted in both
 * directions in `pem.test.ts`, so the fallback identifies rather than guesses.
 * The result is that a CRL — which an operator stores through the Key Manager
 * and then selects in a Revocation list field — is described honestly instead
 * of listed as unreadable.
 *
 * Both `"ca"` fields therefore see both kinds. That is deliberate: hiding a
 * CRL from the Client certificate authority picker, or a CA from the
 * Revocation list picker, would be a client rule stricter than Octavia's, and
 * Octavia is the authority on whether a ref works in a given slot. The row
 * says which it is; the operator chooses.
 *
 * A PENDING SIGNING REQUEST IS A RECORD HERE TOO. The picker has to know about
 * containers as the Certificates list does, or the two disagree in the worst
 * possible direction: the stored PRIVATE KEY of an in-flight signing request
 * is a `text/plain` secret, so `classifySecret` calls it `pem-certificate` and
 * every `role="ca"` field — Client certificate authority, Revocation list, in
 * the listener dialog, the create wizard and both pool mounts — would offer an
 * operator their own key material as a selectable certificate authority, under
 * a bare UUID and "Contents couldn’t be read." That window lasts exactly as
 * long as the signing authority takes, which is the feature's whole normal
 * lifetime.
 *
 * So there are TWO layers, and both are load-bearing:
 *
 *   1. STRUCTURAL. This hook reads `listContainers()` alongside
 *      `listSecrets()` and drops every secret a CSR container claims, through
 *      the SAME `isCsrContainer`/`csrMemberSecretIds` the list uses
 *      (`@/lib/certificates`'s `pending.ts`). One definition, so the two
 *      surfaces cannot drift about which records exist.
 *   2. PAYLOAD. A `text/plain` secret whose PEM label says PRIVATE KEY or
 *      CERTIFICATE REQUEST is dropped outright (`isNonCertificatePem`). This
 *      is NOT redundant: `generateSigningRequest`'s three writes are not
 *      atomic, so a failed container write orphans a private key no container
 *      claims, and `fetchCsrContainers` degrades to an empty list rather than
 *      failing the field. In both cases layer 2 is the only thing left.
 *
 * The container ITSELF becomes one `pending: true` option — shown, never
 * selectable, `onCompletePending` rather than a pick
 * (`src/components/patterns/CertificatePicker.tsx`). So the members vanish and the record they belong to appears, which is how
 * "never selectable" and "still visible" hold at once. It appears in the
 * `"server"` role only: completion assembles a PKCS12 bundle
 * (`use-certificate-csr.ts`), so a pending row in a `"ca"` field would
 * promise a certificate that can never arrive there. The rule is applied in this
 * hook, so the picker renders whichever rows it is given.
 *
 * Enrichment is bounded: `ENRICH_CONCURRENCY` payload reads are in flight at
 * once, so a project with many secrets does not open a picker by firing one
 * request per row. An option that cannot be read or parsed KEEPS its place with
 * `unreadable: true` — Octavia is the authority on whether a ref works, and
 * hiding it here would be a client rule stricter than the backend.
 *
 * Query key: there is no `qk.secrets` — the Key manager list hook
 * (`use-secrets.ts`) keys off `qk.keyManager`, whose root is `"key-manager"`.
 * A secret is Project- AND region-scoped like every other list (`query-keys.ts`)
 * — it belongs to the token's project, and Barbican is a per-region service —
 * so this hook spreads `qk.keyManager.list(projectId, region)`, the SAME scoped
 * key `useSecretList` uses, and appends its own `"certificates"`/`role` suffix.
 * That keeps the two hooks on one cache root (invalidating `qk.keyManager.all`
 * drops both) while keying enrichment separately per project AND region, so a
 * project or region switch can never serve a stale project's parsed facts
 * under the new scope.
 *
 * Gated on `projectId` exactly like `useSecretList`: `serviceBase("barbican")`
 * throws synchronously before scope resolves, so the gate is not a token-leak
 * guard — it exists so a mount before scope resolves holds the skeleton
 * (`isLoading`) instead of flashing an error state.
 */

import { useQuery, type QueryClient } from "@tanstack/react-query";

import {
  classifySecret,
  csrMemberSecretIds,
  isCsrContainer,
  isNonCertificatePem,
  parsePemCertificate,
  parsePemCrl,
  parsePkcs12,
  type CertificateFacts,
  type CrlFacts,
  type SecretFormat,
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
import { qk } from "@/lib/query-keys";

const ENRICH_CONCURRENCY = 6;

export type CertificateRole = "server" | "ca";

export interface CertificateOption {
  id: string;
  /**
   * Passed VERBATIM to Octavia — never rewritten to a proxy path.
   *
   * EXCEPT on a `pending` option, where this is the signing request's own
   * container ref and reaches Octavia never. It is carried here only so one
   * option type serves both row shapes; `CertificatePicker` keeps `pending`
   * options out of its ref map and out of `pick()`, so no selected value and
   * no payload read can ever be one.
   */
  secretRef: string;
  /** Barbican's name, which is nullable and non-unique; blank becomes the id. */
  secretName: string;
  /** Set when the payload parsed as a certificate. Mutually exclusive with
   *  `crl` — one parse succeeds, or neither does. */
  facts: CertificateFacts | null;
  /** Set when the payload parsed as a revocation list instead (`"ca"` role
   *  only — a PKCS12 bundle is never one). */
  crl: CrlFacts | null;
  /** Neither parse succeeded, or the payload could not be fetched. Still
   *  selectable. */
  unreadable: boolean;
  /**
   * A signing request whose signed certificate has not come back yet — the
   * ONE row shape that is genuinely not selectable (`onCompletePending` in
   * `src/components/patterns/CertificatePicker.tsx`). It holds a private key
   * and a CSR, so it cannot terminate TLS; it is SHOWN rather than hidden
   * because an operator who just generated it comes looking for it.
   */
  pending: boolean;
}

/**
 * Runs `fn` over `items` with at most `limit` calls in flight, preserving
 * input order in the output. A pool of workers each pull the next unclaimed
 * index rather than being pre-assigned a slice, so a slow item does not stall
 * workers that could otherwise keep moving through the rest of the list.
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
 * The project's pending signing requests, read NON-FATALLY.
 *
 * This hook is mounted in the create wizard and in the listener/pool dialogs
 * — surfaces that need certificates and have no other reason to touch
 * containers. A Barbican refusal on the containers
 * collection (a policy that grants `secret:get` but not `container:get`, say)
 * must not turn a working certificate field into "Couldn't load
 * certificates.", so the failure degrades to "no pending requests known"
 * instead of failing the query.
 *
 * That degradation is only safe BECAUSE of the payload guard
 * (`isNonCertificatePem`): with membership unknown, layer 1 stops excluding
 * the member secrets, and layer 2 is what still keeps the private key and the
 * certificate request out of every option list. Removing either one turns
 * this catch into a fail-open.
 */
async function fetchCsrContainers(): Promise<BarbicanContainer[]> {
  try {
    const { containers } = await listContainers();
    return containers.filter(isCsrContainer);
  } catch {
    return [];
  }
}

export interface UseCertificatesResult {
  options: CertificateOption[];
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
}

/**
 * The exact query key `useCertificates` reads, exported so a write path that
 * already knows a new option's facts (an import — `use-import-certificate.ts`)
 * can seed the cache directly instead of waiting on a refetch. Kept as one
 * definition so the seed and the read can never drift about the key shape.
 */
export function certificatesQueryKey(
  projectId: string | null,
  region: string | null,
  role: CertificateRole,
) {
  return [...qk.keyManager.list(projectId, region), "certificates", role] as const;
}

/**
 * Insert a freshly imported certificate into the cached option list for one
 * project/region/role, so the picker that opened the import shows the real
 * parsed facts immediately — see `use-import-certificate.ts`'s header.
 * `useCertificates`'s own background invalidation
 * (`qk.keyManager.all`) still runs and replaces this with Barbican's
 * authoritative listing; this is a bridge for the one render in between, not
 * a replacement for it. A duplicate id (the operator reopens the picker
 * before the refetch lands) is replaced rather than appended.
 */
export function seedCertificateOption(
  queryClient: QueryClient,
  projectId: string | null,
  region: string | null,
  role: CertificateRole,
  option: CertificateOption,
): void {
  queryClient.setQueryData<CertificateOption[]>(
    certificatesQueryKey(projectId, region, role),
    (prev) => {
      const rest = (prev ?? []).filter((o) => o.id !== option.id);
      // Pending rows lead the list (see the query above); a freshly imported
      // certificate is never one, so it belongs after them, at the front of
      // the selectable rows.
      const firstSelectable = rest.findIndex((o) => !o.pending);
      const at = firstSelectable === -1 ? rest.length : firstSelectable;
      return [...rest.slice(0, at), option, ...rest.slice(at)];
    },
  );
}

export function useCertificates(role: CertificateRole): UseCertificatesResult {
  const { projectId, region } = useScope();
  const enabled = projectId != null;
  const wanted: SecretFormat = role === "server" ? "pkcs12" : "pem-certificate";

  const query = useQuery({
    queryKey: certificatesQueryKey(projectId, region, role),
    enabled,
    queryFn: async (): Promise<CertificateOption[]> => {
      const [{ secrets }, containers] = await Promise.all([listSecrets(), fetchCsrContainers()]);

      // LAYER 1 — a pending request's member secrets are part of that record,
      // never options of their own. Same predicate and same member set the
      // Certificates list uses (`@/lib/certificates`'s `pending.ts`), so the
      // two surfaces agree on which records exist.
      const memberIds = csrMemberSecretIds(containers, secretId);

      const candidates = secrets.filter(
        (s) => classifySecret(s) === wanted && !memberIds.has(secretId(s.secret_ref)),
      );

      const secretOptions = await mapWithLimit(candidates, ENRICH_CONCURRENCY, async (s) => {
        const id = secretId(s.secret_ref);
        const option: CertificateOption = {
          id,
          secretRef: s.secret_ref,
          secretName: s.name?.trim() || id,
          facts: null,
          crl: null,
          unreadable: true,
          pending: false,
        };
        if (!id) return option;
        try {
          if (role === "server") {
            option.facts = (await parsePkcs12(await getSecretPayloadBytes(id))).leaf;
          } else {
            const text = await getSecretPayloadText(id);
            // LAYER 2 — the payload's own PEM label. A private key or a
            // certificate request is DROPPED here, not left unreadable, and
            // this is the one narrow exception to "an unreadable option keeps
            // its place" (`isNonCertificatePem`'s own note explains why the
            // reasoning behind that rule does not reach a private key). It is
            // load-bearing, not belt-and-braces: layer 1 sees only secrets a
            // container actually claims, and `generateSigningRequest`'s
            // non-atomic writes can orphan a key that no container claims —
            // as can the non-fatal container read above.
            if (isNonCertificatePem(text)) return null;
            try {
              option.facts = await parsePemCertificate(text);
            } catch {
              // Not a certificate — the other thing a `text/plain` secret can
              // legitimately be in this product. A failure HERE too leaves the
              // option unreadable.
              option.crl = await parsePemCrl(text);
            }
          }
          option.unreadable = false;
        } catch {
          // Left unreadable on purpose — see the header.
        }
        return option;
      });

      // A pending request becomes a PKCS12 bundle on completion, so it is a
      // `"server"` record and appears in the `"server"` pickers only — see
      // the file header.
      const pendingOptions: CertificateOption[] =
        role === "server"
          ? containers
              .map((c) => {
                const id = containerId(c.container_ref);
                if (!id) return null;
                const option: CertificateOption = {
                  id,
                  secretRef: c.container_ref,
                  secretName: c.name?.trim() || id,
                  facts: null,
                  crl: null,
                  unreadable: false,
                  pending: true,
                };
                return option;
              })
              .filter((o): o is CertificateOption => o != null)
          : [];

      // Pending first: the operator who just generated one comes looking for
      // it, and a non-selectable row cannot steal a pick from the rows below.
      return [
        ...pendingOptions,
        ...secretOptions.filter((o): o is CertificateOption => o != null),
      ];
    },
  });

  return {
    options: query.data ?? [],
    // Mirrors `useSecretList`: keeps the skeleton up while scope is still
    // resolving (`enabled: false` leaves `isLoading` false but `isPending`
    // true), so a scope-less first paint renders loading, not an error flash.
    isLoading: query.isLoading || (enabled && query.isPending),
    isError: query.isError,
    refetch: () => void query.refetch(),
  };
}
