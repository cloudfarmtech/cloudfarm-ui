"use client";

/**
 * use-certificate-csr.ts — the writes behind the new-certificate dialog (`NewCertificateDialog`).
 *
 * THREE ACTS, TWO EXITS. The authority exit is `generateSigningRequest` then
 * `completeSigningRequest`, split by however long the authority takes. The
 * self-signed exit is `generateSelfSignedCertificate`, which never leaves the
 * dialog: the browser issues the certificate, `buildPkcs12` packages it and
 * `buildSecretBody` writes it — the SAME two functions an ordinary import
 * uses (`use-import-certificate.ts`), never a second way to store a
 * certificate. Only the tracked-toast verb differs, and it has to: an import
 * and an issuance are not the same act, so `VERBS.generate` with the type
 * `"self-signed certificate"` is what reaches the toast.
 *
 * NOTHING-WAS-SENT FAILURES are `LocalCertificateError` (below), which the
 * dialog renders as its own error panel rather than a toast — see that
 * class's own comment for why the distinction is load-bearing.
 *
 * THE UNFINISHED RECORD is a `generic` Barbican container holding a `private_key`
 * reference and a `certificate_request` reference. A Barbican without certificate-order
 * support answers `POST /v1/orders` with `type: "certificate"` with a 400; a
 * `certificate`-type container refuses to hold a private key with no certificate yet.
 *
 * generateSigningRequest — THREE writes, none atomic (Barbican has no
 * transaction across them): a secret for the private key, a secret for the
 * CSR, then the container that groups both by name. If the container write
 * fails after one or both secrets succeeded, those secrets are orphaned —
 * they reference no container, `use-certificate-list.ts` excludes a secret
 * from its per-secret loop only once some CSR container actually references
 * it, so a truly orphaned one would surface as a bogus row. This is a known gap,
 * not engineered around here: Barbican gives no multi-write transaction to lean
 * on, and a best-effort rollback DELETE on the secrets already written would
 * itself be one more call that can fail.
 *
 * The private key is generated IN THE BROWSER by `generateCsr`
 * (`@/lib/certificates`) and reaches this hook once, as PEM, to be stored
 * immediately — it is never rendered, logged, or handed back to a caller.
 *
 * completeSigningRequest — adding the signed certificate as a third reference on
 * the SAME generic container is writable but is not what a listener consumes
 * (upstream source; not observed): Octavia's
 * `certificates/manager/barbican_legacy.py` reads a container ref by
 * `containers.get(container_ref=...)` and wraps it in `BarbicanCert`, whose
 * `__init__` (`certificates/common/barbican.py`) RAISES `TypeError` unless
 * the container's own `type` is `"certificate"`. A `generic` container can
 * never become one — `PATCH`/`PUT` are both 405, and a fresh `certificate`
 * container refuses to be created without a certificate reference already
 * present, which an unfinished request by definition lacks. That shape would
 * complete successfully and produce a record no listener could ever
 * select — worse than a write failure, because nothing would tell the operator.
 *
 * So completion reads the private key back (`getContainer` for the
 * ref, `getSecretPayloadText` for the PEM — allowed under `barbican.ts`'s own
 * "read to parse" stance, since the key is decrypted only to be re-packaged,
 * never rendered, logged or copied out) and assembles a PKCS12 bundle with
 * the SAME `buildPkcs12` (`@/lib/certificates`) and the SAME write shape
 * `buildSecretBody` (`use-import-certificate.ts`) an ordinary import uses.
 * The result is a PLAIN opaque PKCS12 secret, indistinguishable from one
 * `ImportCertificateDialog` produces — it needs no special handling anywhere
 * downstream (the picker, the list, Octavia) because it is not a special
 * case. This is deliberately NOT a parallel crypto or write path: both
 * functions are imported, not re-implemented.
 *
 * THE GENERIC CONTAINER, once the bundle exists, is CLEANED UP rather than
 * left in place, so no stale pending record remains beside the finished certificate.
 * The sequence itself is NOT written here: it is `retireSigningRequest` (`barbican.ts`), the SAME
 * function the Certificates list's delete calls, so completion and deletion
 * cannot disagree about what retiring a pending record means. That function's
 * own comment carries the ordering argument (members first, so a failed
 * container DELETE still leaves something `isCsrContainer` no longer
 * matches). This path passes `bestEffort: true` — a cleanup failure does not
 * fail the operation the operator is watching, because the certificate they
 * wanted already exists and is usable. That is the same
 * non-transactional-writes tradeoff `generateSigningRequest` already accepts,
 * spanning a fourth (and fifth, sixth) write in the worst case; not
 * engineered around, for the same reason.
 *
 * All three actions go through `trackOperation`, mirroring
 * `use-import-certificate.ts`'s own tracked-toast lifecycle rather than
 * inventing a second shape, with the same synchronous `inFlight` ref guard
 * that file's header explains (`isPending` alone misses a same-tick
 * double-click). A Barbican rejection surfaces on the toast, verbatim, via
 * `createErrorBody` — there is no field a container write could attribute a
 * fault to the way a raw create form's fields can.
 *
 * Invalidation: every action invalidates `qk.keyManager.all` (the same root
 * `use-import-certificate.ts` and `use-create-secret.ts` already invalidate —
 * the Certificates list, the Key Manager list and every certificate picker
 * all read off it), PLUS `qk.secretContainers.all` and
 * `qk.keyManagerDetail.all`: the two CSR actions write a Barbican CONTAINER,
 * and `/secret-containers` and the detail page's "Used in containers"
 * section read off those two roots instead. The self-signed action shares the
 * same callback rather than a narrower one: it writes only a secret, so those
 * two extra invalidations are redundant for it, and a second near-identical
 * callback would be a place for the three roots to drift apart.
 * `use-certificate-actions.ts`'s pending-row delete has the same container
 * write and invalidates the same three roots.
 */

import { useCallback, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";
import {
  buildPkcs12,
  generateCsr,
  generateSelfSigned,
  type CsrKeyType,
} from "@/lib/certificates";
import { buildSecretBody } from "@/hooks/use-import-certificate";
import {
  createContainer,
  createSecret,
  getContainer,
  getSecretPayloadText,
  retireSigningRequest,
  secretId,
  type BarbicanContainer,
  type BarbicanSecretRef,
} from "@/lib/openstack/barbican";
import { parseOpenStackError } from "@/lib/openstack/errors";
import { createErrorBody, opTitle, trackOperation, VERBS } from "@/lib/notifications";
import { shortId } from "@/lib/format";
import { qk } from "@/lib/query-keys";

/**
 * A failure that happened BEFORE anything was sent — the browser refusing to
 * generate a key, or the bundle refusing to be assembled from what it just
 * produced. There is no backend fault to quote, no field at fault and no
 * request to retry: the only move is to try the whole act again. The dialog
 * renders these in its own error panel; every OTHER failure here is a real
 * store rejection, which reaches the operator on the tracked toast in the
 * service's own words. Getting these the same way round is the defect this
 * class exists to make impossible: the two failure shapes are deliberately different.
 */
export class LocalCertificateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LocalCertificateError";
  }
}

/** The copy for the `self-signed-keygen-failed` state. */
export const KEYGEN_FAILED_MESSAGE =
  "This browser would not generate a key. Reload the page and try again — or import a certificate you already hold.";

export interface GenerateSigningRequestInput {
  commonName: string;
  sans: string[];
  keyType: CsrKeyType;
  name: string;
}

export interface GenerateSigningRequestResult {
  containerId: string;
  containerRef: string;
  csrPem: string;
}

export interface CompleteSigningRequestInput {
  containerId: string;
  name: string;
  signedPem: string;
  chainPem: string;
}

/** Same four inputs the authority exit takes — the dialog collects one set
 *  and the signing method decides what happens to it. Validity is NOT one of
 *  them: it is fixed at one year, with no field. */
export type GenerateSelfSignedInput = GenerateSigningRequestInput;

export interface UseCertificateCsrResult {
  generateSigningRequest: (
    input: GenerateSigningRequestInput,
  ) => Promise<GenerateSigningRequestResult>;
  /** Issues, packages and stores a self-signed certificate in one act, and
   *  resolves with the stored secret so the caller can select it into the
   *  field the operator came from. The same `{ id, secretRef }` an import
   *  resolves with, because it is the same kind of record. */
  generateSelfSignedCertificate: (
    input: GenerateSelfSignedInput,
  ) => Promise<{ id: string; secretRef: string }>;
  /** Resolves with the NEW PKCS12 secret's ref — the same shape an import
   *  produces, and what a listener actually consumes. Never the retired
   *  container's ref. */
  completeSigningRequest: (input: CompleteSigningRequestInput) => Promise<{ secretRef: string }>;
  isGenerating: boolean;
  isIssuing: boolean;
  isCompleting: boolean;
}

/** Shared by `fetchPendingPrivateKey` and `completeSigningRequest`'s own
 *  container read below — the ONE place that decides a record has lost its
 *  private key reference (already completed elsewhere, or deleted), so the
 *  two callers can never disagree about when that has happened. */
function requirePrivateKeyRef(record: BarbicanContainer): BarbicanSecretRef {
  const ref = record.secret_refs.find((r) => r.name === "private_key");
  if (!ref) {
    throw new Error(
      "This signing request's private key could not be found. It may already have been completed or deleted.",
    );
  }
  return ref;
}

/**
 * Read a pending signing request's stored private key back — PEM, decrypted
 * only to be re-packaged or cross-checked, never rendered, logged or copied
 * out (`barbican.ts`'s "read to parse" stance).
 *
 * Used by `NewCertificateDialog`'s own preview step, to catch a
 * key/certificate mismatch AT PREVIEW — the same moment `ImportCertificateDialog`
 * catches one, not only at submit. Exported so the dialog never talks to
 * `barbican.ts` directly for this.
 */
export async function fetchPendingPrivateKey(containerId: string): Promise<string> {
  const record = await getContainer(containerId);
  const ref = requirePrivateKeyRef(record);
  return getSecretPayloadText(secretId(ref.secret_ref));
}

/**
 * Run a browser key-generation step, turning ANY refusal into the one
 * message below — WebCrypto's own errors ("The operation
 * failed for an operation-specific reason") name nothing an operator can
 * act on, and this is not the verbatim-backend-fault path: no backend was
 * involved.
 */
async function keyMaterial<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch {
    throw new LocalCertificateError(KEYGEN_FAILED_MESSAGE);
  }
}

export function useCertificateCsr(): UseCertificateCsrResult {
  const queryClient = useQueryClient();
  const [isGenerating, setGenerating] = useState(false);
  const [isIssuing, setIssuing] = useState(false);
  const [isCompleting, setCompleting] = useState(false);
  // Same synchronous re-entry guard `use-import-certificate.ts` uses, and for
  // the same reason: React only flips `isGenerating`/`isCompleting` on the
  // next render, so a same-tick double-click would otherwise slip past it.
  const generateInFlight = useRef(false);
  const issueInFlight = useRef(false);
  const completeInFlight = useRef(false);

  const invalidate = useCallback(() => {
    // The Key manager list, the Certificates list and every certificate
    // picker all read this same root — see the file header.
    void queryClient.invalidateQueries({ queryKey: qk.keyManager.all });
    // Both writes here create or delete a Barbican CONTAINER, not just a
    // secret. `/secret-containers` and the detail page's "Used in
    // containers" section read off two other roots that `qk.keyManager.all`
    // does not cover, so without these a just-created or just-retired
    // signing request's container can sit stale there for the 30s
    // `staleTime`.
    void queryClient.invalidateQueries({ queryKey: qk.secretContainers.all });
    // `.all` rather than `.containers(projectId, region)`: this callback has
    // neither in scope, and `invalidateQueries` prefix-matches, so `.all`
    // (["key-manager-detail"]) still catches every `.containers`/`.consumers`
    // key underneath it. `query-keys.ts` deliberately excludes this root from
    // `removeSecrets`'s delete-path invalidation (a deleted secret's detail
    // page is never revisited) — that reasoning does not apply here, since a
    // CSR write does not remove the SECRET being viewed.
    void queryClient.invalidateQueries({ queryKey: qk.keyManagerDetail.all });
  }, [queryClient]);

  const generateSigningRequest = useCallback(
    async (input: GenerateSigningRequestInput) => {
      if (generateInFlight.current) {
        throw new Error("A signing request is already being generated.");
      }
      generateInFlight.current = true;
      setGenerating(true);
      try {
        const trimmedName = input.name.trim() || undefined;
        // Generated BEFORE the tracked operation starts: a key/CSR generation
        // failure (an unsupported curve, a WebCrypto refusal) is a local
        // failure with nothing to toast — no request has been sent yet, which
        // is exactly what `LocalCertificateError` means. Both exits share this
        // shape; only the self-signed one has a dedicated keygen-failed state, but
        // the failure is the same browser refusing the same call, so the
        // authority exit reports it too.
        const { privateKeyPem, csrPem } = await keyMaterial(() =>
          generateCsr({
            keyType: input.keyType,
            commonName: input.commonName,
            sans: input.sans,
          }),
        );

        const handle = trackOperation<GenerateSigningRequestResult>({
          title: opTitle("pending", {
            verb: VERBS.generate,
            type: "signing request",
            name: trimmedName,
            awaitingName: !trimmedName,
          }),
          resource: { type: "signing request", name: trimmedName },
          run: async () => {
            const key = await createSecret({
              secret_type: "private",
              payload: privateKeyPem,
              payload_content_type: "text/plain",
            });
            const csr = await createSecret({
              payload: csrPem,
              payload_content_type: "text/plain",
            });
            const container = await createContainer({
              name: trimmedName,
              type: "generic",
              secret_refs: [
                { name: "private_key", secret_ref: key.secretRef },
                { name: "certificate_request", secret_ref: csr.secretRef },
              ],
            });
            return { containerId: container.id, containerRef: container.containerRef, csrPem };
          },
          successTitle: (data) =>
            opTitle("success", {
              verb: VERBS.generate,
              type: "signing request",
              name: trimmedName ?? shortId(data.containerId),
            }),
          errorTitle: opTitle("error", {
            verb: VERBS.generate,
            type: "signing request",
            name: trimmedName,
          }),
          errorMessage: (err) =>
            createErrorBody(
              "signing request",
              err instanceof ApiError ? parseOpenStackError(err).message : undefined,
              VERBS.generate,
            ),
          dropCodeOnOverride: true,
          onSuccess: invalidate,
        });

        return await handle.result;
      } finally {
        generateInFlight.current = false;
        setGenerating(false);
      }
    },
    [invalidate],
  );

  const generateSelfSignedCertificate = useCallback(
    async (input: GenerateSelfSignedInput) => {
      if (issueInFlight.current) {
        throw new Error("A self-signed certificate is already being generated.");
      }
      issueInFlight.current = true;
      setIssuing(true);
      try {
        const trimmedName = input.name.trim() || undefined;

        // EVERYTHING LOCAL HAPPENS FIRST, and nothing here is sent: the
        // browser issues the certificate, `buildPkcs12` packages it with its
        // own key, and `buildSecretBody` shapes the write. A failure in any of
        // the three is a `LocalCertificateError` — the dialog's panel, not a
        // toast. The private key exists only inside this block; it is never
        // returned, rendered or logged.
        const { privateKeyPem, certificatePem } = await keyMaterial(() =>
          generateSelfSigned({
            keyType: input.keyType,
            commonName: input.commonName,
            sans: input.sans,
          }),
        );
        let body;
        try {
          const bytes = await buildPkcs12({ certificatePem, privateKeyPem, chainPem: "" });
          // The SAME write shape an ordinary import produces — see the file
          // header. A self-signed certificate is not a special record and
          // needs no special handling anywhere downstream.
          body = buildSecretBody(trimmedName ?? "", { kind: "bytes", bytes });
        } catch (err) {
          throw new LocalCertificateError(
            err instanceof Error
              ? err.message
              : "The certificate could not be packaged for storage.",
          );
        }

        const handle = trackOperation<{ id: string; secretRef: string }>({
          title: opTitle("pending", {
            verb: VERBS.generate,
            type: "self-signed certificate",
            name: trimmedName,
            awaitingName: !trimmedName,
          }),
          resource: { type: "self-signed certificate", name: trimmedName },
          run: () => createSecret(body),
          successTitle: (data) =>
            opTitle("success", {
              verb: VERBS.generate,
              type: "self-signed certificate",
              name: trimmedName ?? shortId(data.id),
            }),
          errorTitle: opTitle("error", {
            verb: VERBS.generate,
            type: "self-signed certificate",
            name: trimmedName,
          }),
          errorMessage: (err) =>
            createErrorBody(
              "self-signed certificate",
              err instanceof ApiError ? parseOpenStackError(err).message : undefined,
              VERBS.generate,
            ),
          dropCodeOnOverride: true,
          onSuccess: invalidate,
        });

        return await handle.result;
      } finally {
        issueInFlight.current = false;
        setIssuing(false);
      }
    },
    [invalidate],
  );

  const completeSigningRequest = useCallback(
    async (input: CompleteSigningRequestInput) => {
      if (completeInFlight.current) {
        throw new Error("This signing request is already being completed.");
      }
      completeInFlight.current = true;
      setCompleting(true);
      try {
        const trimmedName = input.name.trim() || undefined;

        const handle = trackOperation<{ secretRef: string }>({
          title: opTitle("pending", {
            verb: VERBS.complete,
            type: "signing request",
            name: trimmedName,
            awaitingName: !trimmedName,
          }),
          resource: { type: "signing request", name: trimmedName },
          run: async () => {
            // Read the private key back to re-package it — allowed under
            // `barbican.ts`'s "read to parse" stance; the PEM never leaves
            // this function body.
            const record = await getContainer(input.containerId);
            const privateKeyRef = requirePrivateKeyRef(record);
            const privateKeyId = secretId(privateKeyRef.secret_ref);
            const privateKeyPem = await getSecretPayloadText(privateKeyId);

            const bytes = await buildPkcs12({
              certificatePem: input.signedPem,
              privateKeyPem,
              chainPem: input.chainPem,
            });
            // The SAME write shape an ordinary import produces (base64
            // octet-stream, `secret_type: "opaque"`) — see the file header.
            const created = await createSecret(
              buildSecretBody(trimmedName ?? "", { kind: "bytes", bytes }),
            );

            // Retire the pending record — members first, then the container.
            // The order and its reasoning live in `retireSigningRequest`
            // (`barbican.ts`), shared with the Certificates list's delete so
            // the two can never disagree about what removing a pending record
            // means. `bestEffort` is this path's ONLY difference: the
            // certificate the operator asked for already exists, so a cleanup
            // failure must not fail the operation they are watching.
            await retireSigningRequest(record, { bestEffort: true });

            return { secretRef: created.secretRef };
          },
          successTitle: () =>
            opTitle("success", { verb: VERBS.complete, type: "signing request", name: trimmedName }),
          errorTitle: opTitle("error", {
            verb: VERBS.complete,
            type: "signing request",
            name: trimmedName,
          }),
          errorMessage: (err) =>
            createErrorBody(
              "signing request",
              err instanceof ApiError ? parseOpenStackError(err).message : undefined,
              VERBS.complete,
            ),
          dropCodeOnOverride: true,
          onSuccess: invalidate,
        });

        return await handle.result;
      } finally {
        completeInFlight.current = false;
        setCompleting(false);
      }
    },
    [invalidate],
  );

  return {
    generateSigningRequest,
    generateSelfSignedCertificate,
    completeSigningRequest,
    isGenerating,
    isIssuing,
    isCompleting,
  };
}
