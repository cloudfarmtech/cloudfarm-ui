"use client";

/**
 * use-certificate-actions.ts — the mutation runner behind Security ▸
 * Certificates. No raw fetch in components (CONTRIBUTING.md, "API and
 * transport"); the write flows through this hook to Barbican via the proxy +
 * X-Auth-Token.
 *
 * Transport: DIRECT to Barbican.
 *   - delete a certificate       → DELETE /v1/secrets/{id}
 *   - delete a pending request   → GET /v1/containers/{id}, then DELETE each
 *     member secret, then DELETE /v1/containers/{id}
 *   (fan-out for bulk, one entry per row either way)
 *
 * TWO COLLECTIONS, and the reason this hook has to know which. A pending
 * signing request's row id is a CONTAINER uuid, and containers and secrets
 * are separate namespaces — calling the secrets collection with a container
 * uuid is a 404, not a delete. The list deliberately hides the request's two
 * member secrets, so a delete aimed at the wrong collection would leave a
 * stored PRIVATE KEY with no way out of the console at all.
 * `CertificateDeleteTarget.kind` selects the collection; `deleteOne` below is
 * where it is read.
 *
 * Same transport as `useSecretActions` (`use-secret-actions.ts`) — a
 * certificate IS a Barbican secret, just a typed view over one — but kept as
 * its OWN hook rather than reused, for one reason: the toast/consequence copy
 * must say "certificate", never "secret". `TOP_LEVEL_TYPE_LABELS["certificates"]`
 * carries that; `useSecretActions`' is pinned to `"key-manager"` → "Secret" and
 * is not parameterised.
 *
 * THE ONE PERMANENT ACT ON THIS SCREEN. Delete cannot be pre-flighted: Barbican
 * registers no consumer record for a secret
 * (`barbican.ts`'s header — `consumers` stays empty even once Octavia has
 * stored a reference), so nothing on this side can tell whether a load
 * balancer still points at the certificate being deleted. The confirm gate
 * (`gate: true` on `ConfirmDialog`, wired in `certificate-list-controller.tsx`)
 * is the whole mitigation, and `DELETE_CONSEQUENCE` below says plainly that no
 * check was possible rather than implying one passed.
 *
 * Barbican's delete is SYNCHRONOUS (204, then an immediate 404 on re-read), so
 * the toast is simple past, exactly as `useSecretActions`' is and for the same
 * reason: the 204 IS the settled deletion, nothing left to poll.
 *
 * Invalidates the SHARED `["key-manager"]` query root on success —
 * `use-certificate-list.ts`'s own header explains why this list keys off that
 * root rather than a root of its own: it reads the identical `GET
 * /v1/secrets` collection `/key-manager` does, just filtered and enriched
 * differently. One invalidation refreshes both lists.
 */

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

import {
  deleteSecret,
  getContainer,
  retireSigningRequest,
} from "@/lib/openstack/barbican";
import { runConfirmedBulkDelete } from "@/lib/notifications";
import { qk } from "@/lib/query-keys";
import { formatServiceError } from "@/lib/openstack/errors";

/** One failed delete in a (possibly bulk) fan-out. */
/** The identity a delete needs: the id to call with, the label to name it by
 *  in the toast — the row's common name, or its stored name when it has none
 *  (an unreadable payload, or a pending signing request) — and WHICH
 *  COLLECTION the id belongs to. */
export interface CertificateDeleteTarget {
  id: string;
  label: string;
  /**
   * `"pending"` means `id` is a signing request's CONTAINER uuid, not a
   * secret's.
   *
   * Handing a pending row's container uuid to `deleteSecret` would be
   * `DELETE /v1/secrets/{containerUuid}` — a 404, because containers and
   * secrets are separate namespaces. And the list deliberately hides a pending
   * request's two member secrets, so there is no other way to remove them: a
   * pending request holds a private key nobody should be left unable to remove.
   *
   * Defaults to `"certificate"` so an ordinary row needs no ceremony, but the
   * pending case cannot be a silent omission at a call site.
   */
  kind?: "certificate" | "pending";
}

/**
 * Nothing records which load balancers use a certificate, so this can't be
 * checked for you. Any listener or pool still pointing at it keeps serving
 * until it next reloads its configuration, then fails to serve TLS. This
 * action cannot be undone.
 *
 * Stated UNCONDITIONALLY, for one target or many — `ConfirmDialog.consequence`
 * takes one string for both shapes (the same convention
 * `key-manager-list-controller.tsx`'s `DELETE_CONSEQUENCE` already uses), and
 * a conditional warning would go quiet in exactly the case it exists for.
 * Ends with the exact irreversibility string `docs/UI-CONVENTIONS.md`
 * requires.
 */
export const DELETE_CONSEQUENCE =
  "Nothing records which load balancers use a certificate, so this can’t be checked for you. " +
  "Any listener or pool still pointing at it keeps serving until it next reloads its configuration, then fails to serve TLS. " +
  "This action cannot be undone.";

/**
 * The consequence for ONE pending signing request, which is a different act
 * from deleting a certificate and needs different words.
 *
 * `DELETE_CONSEQUENCE` warns that a listener still pointing at the record
 * will stop serving TLS. A pending request cannot terminate TLS at all — no
 * listener can be pointing at it — so that copy warns about an impossible
 * risk and stays silent about the real one: the request's stored private key
 * and its signing request go with it, and a certificate signed against that
 * request afterwards can never be assembled. Says what actually happens, and
 * ends with the exact irreversibility string `docs/UI-CONVENTIONS.md`
 * requires.
 *
 * Only used when the whole selection is one pending request. A mixed
 * selection keeps `DELETE_CONSEQUENCE`, so the warning about serving TLS —
 * which does apply to the certificates in it — is never dropped.
 */
export const DELETE_PENDING_CONSEQUENCE =
  "The private key stored with this request is deleted too, along with the signing request itself. " +
  "A certificate signed against it afterwards can no longer be used. " +
  "This action cannot be undone.";

/**
 * Remove ONE row's record, whichever kind it is.
 *
 * A certificate is one secret. A pending signing request is a container plus
 * the two secrets it groups — a private key and a CSR — and all three go, in
 * the order `retireSigningRequest` (`barbican.ts`) fixes and explains, which
 * is the SAME order and the SAME function the CSR completion path uses. The
 * only difference is the error policy: completion is best-effort because the
 * certificate the operator wanted already exists, whereas here removal IS the
 * operator's intent, so the first failure throws and is reported verbatim.
 */
async function deleteOne(target: CertificateDeleteTarget): Promise<void> {
  if (target.kind !== "pending") {
    await deleteSecret(target.id);
    return;
  }
  const record = await getContainer(target.id);
  await retireSigningRequest(record);
}

export interface UseCertificateActionsResult {
  /** Delete one or many certificates. Drives a tracked Sonner operation toast
   *  for every outcome (single / bulk-all-success / bulk-all-fail /
   *  bulk-partial) — never throws; callers await without try/catch. */
  removeCertificates: (targets: CertificateDeleteTarget[]) => Promise<void>;
}

export function useCertificateActions(): UseCertificateActionsResult {
  const queryClient = useQueryClient();

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: qk.keyManager.all });
    // A "pending" target's delete goes through `retireSigningRequest`, which
    // deletes a Barbican CONTAINER. `/secret-containers` and the detail
    // page's "Used in containers" section read off roots `qk.keyManager.all`
    // does not cover — see `use-certificate-csr.ts`'s own invalidate for the
    // same gap on the create/complete side.
    void queryClient.invalidateQueries({ queryKey: qk.secretContainers.all });
    // `.all` rather than `.containers(projectId, region)` — see
    // `use-certificate-csr.ts`'s own invalidate for why the prefix-matched
    // root is used here instead.
    void queryClient.invalidateQueries({ queryKey: qk.keyManagerDetail.all });
  }, [queryClient]);

  const removeCertificates = useCallback(
    (targets: CertificateDeleteTarget[]): Promise<void> =>
      runConfirmedBulkDelete(targets, {
        type: "certificates",
        label: (t) => t.label,
        deleteOne,
        // Verbatim Barbican message — the flat `{code,title,description}`
        // envelope, parsed by `errors.ts`.
        fault: formatServiceError,
        plural: "certificates",
        // A lone pending request is named for what it is — the same noun
        // `use-certificate-csr.ts` already toasts under, so generating,
        // completing and deleting one request read as acts on ONE thing. A bulk
        // or mixed selection stays "certificates", so a mixed set has one noun
        // rather than a count that agrees with neither half.
        describe: (n, single) =>
          single
            ? single.kind === "pending"
              ? "Removing the signing request and its private key…"
              : "Removing the certificate…"
            : `Removing ${n} certificates…`,
        invalidate,
      }),
    [invalidate],
  );

  return { removeCertificates };
}
