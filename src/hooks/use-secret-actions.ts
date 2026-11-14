"use client";

/**
 * use-secret-actions.ts — the mutation runner behind the Key Manager list
 * (`/key-manager`). No raw fetch in components (CONTRIBUTING.md, "API and
 * transport"); the write flows through this hook to Barbican via the proxy +
 * X-Auth-Token.
 *
 * Transport: DIRECT to Barbican.
 *   - delete → DELETE /v1/secrets/{id}  (fan-out for bulk)
 *
 * DELETE IS THE ONLY WRITE ON AN EXISTING SECRET, and that is an API fact, not
 * a slice boundary: a Barbican secret is immutable once created. There is no
 * `PATCH`, and the one `PUT` the API exposes writes the payload of a secret
 * created WITHOUT one — a single-use completion step, not an edit, and one
 * this console never reaches because it always creates with a payload inline
 * (`use-create-secret.ts`). Nothing on a secret can be renamed or re-typed
 * after the fact, so no Edit affordance is withheld here; none exists to offer.
 *
 * On a successful delete the `["key-manager"]` query tree is invalidated so the
 * list refetches. Barbican has no batch endpoint, so a bulk delete runs
 * per-id DELETEs and reports ALL outcomes (single, bulk-all-success,
 * bulk-all-fail, bulk-partial) through the tracked Sonner operations store —
 * the same shape as the key-pairs `removeKeypairs` fan-out.
 *
 * TENSE: simple past, not the accepted-and-pending form. Barbican's delete is
 * SYNCHRONOUS — it answers 204 and an immediate re-read is 404 — so the
 * response confirms the change and the "tense follows confirmation" rule in
 * `docs/UI-CONVENTIONS.md` puts this on the same side as a Neutron network
 * create, not on the "is being deleted" side. Nothing polls after it.
 */

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { deleteSecret } from "@/lib/openstack/barbican";
import { runConfirmedBulkDelete } from "@/lib/notifications";
import { qk } from "@/lib/query-keys";
import { formatServiceError } from "@/lib/openstack/errors";

/** The identity a delete needs: the id to call with, and the label to name it
 *  by in the toast. They differ for a nameless secret, which is why this is a
 *  pair and not just a name (the key-pairs fan-out can use the name for both
 *  because Nova keys key pairs BY name — Barbican does not). */
export interface SecretDeleteTarget {
  id: string;
  label: string;
}

export interface UseSecretActionsResult {
  /** Delete one or many secrets. Drives a tracked Sonner operation toast for
   *  every outcome (single / bulk-all-success / bulk-all-fail / bulk-partial) —
   *  never throws; callers await without try/catch. */
  removeSecrets: (targets: SecretDeleteTarget[]) => Promise<void>;
}

export function useSecretActions(): UseSecretActionsResult {
  const queryClient = useQueryClient();

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: qk.keyManager.all });
  }, [queryClient]);

  const removeSecrets = useCallback(
    (targets: SecretDeleteTarget[]): Promise<void> =>
      runConfirmedBulkDelete(targets, {
        type: "key-manager",
        label: (t) => t.label,
        deleteOne: (t) => deleteSecret(t.id),
        // Verbatim Barbican message, e.g. "Secret not found." — the flat
        // `{code,title,description}` envelope, parsed by `errors.ts`.
        fault: formatServiceError,
        plural: "secrets",
        describe: (n) => (n === 1 ? "Removing the secret…" : `Removing ${n} secrets…`),
        invalidate,
      }),
    [invalidate],
  );

  return { removeSecrets };
}
