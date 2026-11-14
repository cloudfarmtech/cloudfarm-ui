"use client";

/**
 * use-secret-container-actions.ts — the mutation runner behind the Secret
 * Containers list (`/secret-containers`).
 *
 * Transport: DIRECT to Barbican.
 *   - delete → DELETE /v1/containers/{id}  (fan-out for bulk)
 *
 * DELETE IS THE ONLY WRITE, and again that is an API fact rather than a slice
 * boundary: `PATCH` and `PUT` on a container are both 405, so a container
 * cannot be renamed or re-typed. Nothing is being withheld here.
 *
 * Mirrors `use-secret-actions` exactly — same tracked-toast shape, same
 * per-id fan-out (Barbican has no batch endpoint), same simple-past tense
 * because the delete is synchronous (204, then an immediate 404 on re-read).
 */

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { deleteContainer } from "@/lib/openstack/barbican";
import { runConfirmedBulkDelete } from "@/lib/notifications";
import { qk } from "@/lib/query-keys";
import { formatServiceError } from "@/lib/openstack/errors";

/** The id to call with, plus the label to name it by in the toast. They differ
 *  for a nameless container, which is why this is a pair. */
export interface ContainerDeleteTarget {
  id: string;
  label: string;
}

export interface UseSecretContainerActionsResult {
  /** Delete one or many containers. Drives a tracked Sonner operation toast for
   *  every outcome — never throws; callers await without try/catch. */
  removeContainers: (targets: ContainerDeleteTarget[]) => Promise<void>;
}

export function useSecretContainerActions(): UseSecretContainerActionsResult {
  const queryClient = useQueryClient();

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: qk.secretContainers.all });
  }, [queryClient]);

  const removeContainers = useCallback(
    (targets: ContainerDeleteTarget[]): Promise<void> =>
      runConfirmedBulkDelete(targets, {
        type: "secret-containers",
        label: (t) => t.label,
        deleteOne: (t) => deleteContainer(t.id),
        // Verbatim Barbican message, e.g. "Secrets container not found."
        fault: formatServiceError,
        plural: "secret containers",
        describe: (n) =>
          n === 1 ? "Removing the secret container…" : `Removing ${n} secret containers…`,
        invalidate,
      }),
    [invalidate],
  );

  return { removeContainers };
}
