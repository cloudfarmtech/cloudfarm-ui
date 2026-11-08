"use client";

/**
 * use-import-certificate.ts — turn what an operator has into a Barbican secret
 * Octavia can use.
 *
 * Three sources, two write shapes:
 *   - a prepared `.p12` file            → bytes, written as base64 octet-stream
 *   - a pasted certificate + key + chain → assembled here (`buildPkcs12`), same
 *     write shape as the `.p12` path
 *   - a pasted PEM authority             → written as text/plain
 *
 * The `"ca"` source takes either a certificate or a revocation list.
 * `previewCertificate` runs the same "certificate first, revocation list second"
 * fallback `use-certificates.ts` uses to describe a stored secret. A
 * `-----BEGIN X509 CRL-----` block is a different ASN.1 structure that
 * `parsePemCertificate` rejects outright (`certificates/pem.ts`), and the two
 * parsers reject each other's input under different PEM tags (asserted both ways
 * in `pem.test.ts`), so the fallback identifies rather than guesses. The write
 * shape is the same for both: the `text/plain` payload Octavia reads.
 *
 * Barbican accepts exactly two content pairs (see `BarbicanSecretCreateBody` in
 * `src/lib/openstack/barbican.ts`): `text/plain` with NO
 * `payload_content_encoding` key, and `application/octet-stream` with
 * `"base64"`. Everything else is a 400, including `text/plain` carrying an
 * encoding key set to `undefined` — an absent object key and a key
 * present-but-undefined are not the same thing over the wire, which is why the CA
 * body below never assigns that key at all.
 *
 * `buildSecretBody` takes a RESOLVED payload (`ResolvedPayload`), never the raw
 * `CertificateImportSource`. Routing everything through `materialise()` first and
 * handing `buildSecretBody` only `{ kind: "bytes" | "ca" }` makes it impossible
 * for a `"pem"` source to reach the write path without first being turned into
 * real bytes (a `"pem"` source with no prepared bytes would otherwise fall
 * through to an empty `Uint8Array`). The same resolved-bytes-or-text value feeds
 * the zero-length guard below — a `.p12` picked as an empty file, or a CA field
 * left blank, is refused with our own readable error before Barbican ever sees
 * it, since `""` survives Barbican's own validation unchanged rather than
 * becoming null (see `BarbicanSecretCreateBody`).
 *
 * The preview runs BEFORE the write. An operator who pasted a mismatched key or
 * a password-protected bundle finds out here, from `previewCertificate`, not
 * from Octavia three screens later.
 *
 * `previewCertificate`'s CA branch reports `otherCertificateCount`, not
 * `intermediateCount` — "intermediate" implies a chain role a second CA in a
 * pasted CA file does not necessarily have. It is a real count, not hardcoded to
 * 0: `chainLength` counts every PEM certificate block in the pasted text, and the
 * count reported is that total minus the one `facts` already describes. This
 * matters because `previewCertificate` must describe what
 * `buildSecretBody`/`materialise` actually store, and they store the WHOLE pasted
 * text unchanged — trimmed, never truncated to the first block. Octavia's own
 * validation reads only the first certificate too (upstream:
 * `octavia/api/v2/controllers/base.py`, `x509.load_pem_x509_certificate`;
 * upstream source; not observed), so `facts` describing block one and the count
 * covering the rest matches what Octavia treats as authoritative, without
 * silently discarding whatever an operator pasted after it.
 *
 * Invalidation: there is no `qk.secrets` root (see `use-certificates.ts`'s
 * header) — the Key manager list and every certificate picker both key off
 * `qk.keyManager`, so a successful import invalidates `qk.keyManager.all`,
 * the same root `use-create-secret.ts` invalidates on its own create.
 *
 * Re-entrancy: `use-create-secret.ts`'s header explains why an `isPending`-only
 * guard is not enough — React only flips that state on the next render, so a
 * same-tick double-click slips past it, and Barbican enforces no name
 * uniqueness, so two live secrets come out of one submission. This hook holds the
 * same SYNCHRONOUS `inFlight` ref. The one difference: `use-create-secret.ts`'s
 * `launch()` is fire-and-forget and can just no-op a re-entrant call, but
 * `importCertificate` is awaited directly by its caller for the created
 * `{ id, secretRef }`, so silently doing nothing would leave that second call's
 * promise unresolved forever. A re-entrant call instead rejects with a plain,
 * non-backend `Error` naming the reason. This is NOT the verbatim-backend-fault
 * path (`errors.ts`/`formatFault`) — no request was ever sent — and it never
 * reaches this guard for a real operator action, only a UI bug (a button that
 * should have been disabled).
 *
 * Seeding the picker cache: `previewCertificate` already parsed this exact
 * certificate's facts before the write ever ran, so `importCertificate` takes
 * them (with the role) and, on success, writes one `CertificateOption` straight
 * into `useCertificates`' cache via `seedCertificateOption` — the same object
 * shape that hook builds after a real Barbican read. Without this, the picker's
 * field updates to the new `secret_ref` before its own query has refetched, and
 * the fallback for an unmatched ref (`CertificatePicker.tsx`'s `fallbackOption`)
 * tells the operator their own successful import is unreadable. The background
 * `qk.keyManager.all` invalidation below still runs and supersedes this seed with
 * Barbican's authoritative listing; the seed only covers the render before that
 * lands.
 *
 * The backend write: the `createSecret` call is wrapped in `trackOperation`,
 * mirroring `use-create-secret.ts`'s tracked-toast lifecycle. There is no field a
 * Barbican rejection could be attributed to here the way a raw create form's
 * fields can — the payload is assembled bytes or a pasted PEM block, not a schema
 * of named inputs — so every backend fault surfaces on the toast alone, verbatim,
 * framed by `createErrorBody("certificate", fault, VERBS.import)` — "We couldn't
 * import the certificate. {fault}", the shared sentence `use-create-secret.ts`
 * and every other create hook use, given the `import` verb via its optional third
 * parameter. The four errors that are OURS (password-protected bundle,
 * key/certificate mismatch, not-a-PKCS12-file, unparsable PEM) are thrown
 * earlier, by `previewCertificate` during the dialog's own preview step, and
 * never reach `createSecret` or this toast at all — `ImportCertificateDialog`
 * renders them inline instead.
 */

import { useCallback, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";
import {
  buildPkcs12,
  parsePemCertificate,
  parsePemCrl,
  parsePkcs12,
  splitPemBlocks,
  PemCertificateFormatError,
  type CertificateFacts,
  type CrlFacts,
} from "@/lib/certificates";
import { createSecret, type BarbicanSecretCreateBody } from "@/lib/openstack/barbican";
import { parseOpenStackError } from "@/lib/openstack/errors";
import { createErrorBody, opTitle, trackOperation, VERBS } from "@/lib/notifications";
import { shortId } from "@/lib/format";
import { qk } from "@/lib/query-keys";
import { useScope } from "@/hooks/use-overview";
import { seedCertificateOption, type CertificateRole } from "@/hooks/use-certificates";

export type CertificateImportSource =
  | { kind: "p12"; bytes: Uint8Array }
  | { kind: "pem"; certificatePem: string; privateKeyPem: string; chainPem: string }
  | { kind: "ca"; pem: string };

/** What `buildSecretBody` actually needs — already materialised, never a raw source. */
export type ResolvedPayload = { kind: "bytes"; bytes: Uint8Array } | { kind: "ca"; pem: string };

function base64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

/** Resolve a source down to the bytes or text that will be stored. */
export async function materialise(
  source: CertificateImportSource,
): Promise<{ kind: "bytes"; bytes: Uint8Array } | { kind: "text"; text: string }> {
  if (source.kind === "p12") return { kind: "bytes", bytes: source.bytes };
  if (source.kind === "ca") return { kind: "text", text: source.pem.trim() };
  return {
    kind: "bytes",
    bytes: await buildPkcs12({
      certificatePem: source.certificatePem,
      privateKeyPem: source.privateKeyPem,
      chainPem: source.chainPem,
    }),
  };
}

/** How many PEM CERTIFICATE blocks a pasted chain or CA file holds. Counts
 *  that tag only, so a file holding anything else — a revocation list, a key —
 *  contributes nothing to the total. */
export function chainLength(pem: string): number {
  return splitPemBlocks(pem, "CERTIFICATE").length;
}

/**
 * What the dialog previews, and what it seeds the picker cache with — a
 * certificate or a revocation list, never both. Mirrors `CertificateOption`'s
 * own mutually-exclusive `facts`/`crl` pair, so the seed is a straight copy
 * rather than a re-derivation.
 */
export type CertificatePreview =
  | { kind: "certificate"; facts: CertificateFacts; otherCertificateCount: number }
  | { kind: "crl"; crl: CrlFacts };

/**
 * What the dialog shows for confirmation before anything is written.
 *
 * `otherCertificateCount` is the number of PEM certificates in the pasted
 * material BEYOND the one `facts` describes — see the file header for why
 * this must be a real count, not a constant, and why it stores the whole
 * paste unchanged regardless of that count.
 *
 * The `"ca"` branch tries a certificate first and a revocation list second.
 * ONLY a certificate-format failure falls through: any other error — including
 * one from a certificate that parses but whose facts cannot be derived — is
 * about the certificate the operator was pasting and must not be re-reported
 * as "not a revocation list either". When both parses fail, the CERTIFICATE
 * error is what surfaces: it is the common case, and the dialog's own copy
 * names both shapes anyway.
 */
export async function previewCertificate(
  source: CertificateImportSource,
): Promise<CertificatePreview> {
  if (source.kind === "ca") {
    try {
      const facts = await parsePemCertificate(source.pem);
      return {
        kind: "certificate",
        facts,
        otherCertificateCount: Math.max(0, chainLength(source.pem) - 1),
      };
    } catch (certificateError) {
      if (!(certificateError instanceof PemCertificateFormatError)) throw certificateError;
      try {
        return { kind: "crl", crl: await parsePemCrl(source.pem) };
      } catch {
        throw certificateError;
      }
    }
  }
  const material = await materialise(source);
  if (material.kind !== "bytes") throw new Error("Unreadable certificate.");
  const parsed = await parsePkcs12(material.bytes);
  return {
    kind: "certificate",
    facts: parsed.leaf,
    otherCertificateCount: parsed.intermediates.length,
  };
}

/**
 * PURE, and exported for its own test: the exact body Barbican receives.
 *
 * Takes a RESOLVED `payload`, never a raw `CertificateImportSource` — see the
 * file header for why. Throws our own readable error rather than building a
 * request Barbican would 400 on: an empty payload survives Barbican's own
 * validation as `""` instead of becoming null (see `BarbicanSecretCreateBody` in
 * `src/lib/openstack/barbican.ts`), so it must never be sent at all.
 *
 * `secret_type` is metadata Barbican never validates against the payload
 * (same doc comment), so it is set honestly for a human reading the Key
 * manager list rather than as a guarantee.
 */
export function buildSecretBody(name: string, payload: ResolvedPayload): BarbicanSecretCreateBody {
  const body: BarbicanSecretCreateBody = {};
  const trimmedName = name.trim();
  if (trimmedName) body.name = trimmedName;

  if (payload.kind === "ca") {
    const pem = payload.pem.trim();
    if (!pem) throw new Error("Nothing to import: the pasted PEM is empty.");
    body.secret_type = "certificate";
    body.payload = pem;
    body.payload_content_type = "text/plain";
    // No `payload_content_encoding` key — `text/plain` with one, even
    // `undefined`, is a hard 400.
    return body;
  }

  if (payload.bytes.length === 0) {
    throw new Error("Nothing to import: the certificate bundle is empty.");
  }
  body.secret_type = "opaque";
  body.payload = base64(payload.bytes);
  body.payload_content_type = "application/octet-stream";
  body.payload_content_encoding = "base64";
  return body;
}

function toResolvedPayload(
  material: { kind: "bytes"; bytes: Uint8Array } | { kind: "text"; text: string },
): ResolvedPayload {
  return material.kind === "bytes"
    ? { kind: "bytes", bytes: material.bytes }
    : { kind: "ca", pem: material.text };
}

export interface UseImportCertificateResult {
  importCertificate: (
    name: string,
    source: CertificateImportSource,
    /** The role and the already-parsed preview the dialog produced, so the new
     *  option can be seeded into the picker cache without waiting for a
     *  refetch — see the file header. */
    preview: { role: CertificateRole; preview: CertificatePreview },
  ) => Promise<{ id: string; secretRef: string }>;
  isImporting: boolean;
}

export function useImportCertificate(): UseImportCertificateResult {
  const queryClient = useQueryClient();
  const { projectId, region } = useScope();
  const [isImporting, setImporting] = useState(false);
  // Synchronous re-entry guard, same shape as `use-create-secret.ts`'s
  // `inFlight` ref (see its header note, which this file's header quotes) — flipped
  // BEFORE any `await`, so a same-tick double-click cannot slip past it the
  // way an `isImporting`-only check would.
  const inFlight = useRef(false);

  const importCertificate = useCallback(
    async (
      name: string,
      source: CertificateImportSource,
      preview: { role: CertificateRole; preview: CertificatePreview },
    ) => {
      if (inFlight.current) {
        throw new Error("An import is already in progress.");
      }
      inFlight.current = true;
      setImporting(true);
      try {
        const material = await materialise(source);
        const body = buildSecretBody(name, toResolvedPayload(material));
        const trimmedName = name.trim() || undefined;

        const handle = trackOperation<{ id: string; secretRef: string }>({
          title: opTitle("pending", {
            verb: VERBS.import,
            type: "certificate",
            name: trimmedName,
            awaitingName: !trimmedName,
          }),
          resource: { type: "certificate", name: trimmedName },
          run: () => createSecret(body),
          successTitle: (data) =>
            opTitle("success", {
              verb: VERBS.import,
              type: "certificate",
              name: trimmedName ?? shortId(data.id),
            }),
          errorTitle: opTitle("error", { verb: VERBS.import, type: "certificate", name: trimmedName }),
          errorMessage: (err) =>
            createErrorBody(
              "certificate",
              err instanceof ApiError ? parseOpenStackError(err).message : undefined,
              VERBS.import,
            ),
          dropCodeOnOverride: true,
          onSuccess: (data) => {
            // The Key manager list and every certificate picker read this
            // same root — see the file header.
            void queryClient.invalidateQueries({ queryKey: qk.keyManager.all });
            // Bridges the render before that invalidation's refetch lands —
            // see the file header.
            seedCertificateOption(queryClient, projectId, region, preview.role, {
              id: data.id,
              secretRef: data.secretRef,
              secretName: trimmedName ?? data.id,
              // Mutually exclusive, exactly as `CertificateOption` declares —
              // a revocation list has no certificate facts and vice versa.
              facts: preview.preview.kind === "certificate" ? preview.preview.facts : null,
              crl: preview.preview.kind === "crl" ? preview.preview.crl : null,
              unreadable: false,
              pending: false,
            });
          },
        });

        return await handle.result;
      } finally {
        inFlight.current = false;
        setImporting(false);
      }
    },
    [queryClient, projectId, region],
  );

  return { importCertificate, isImporting };
}
