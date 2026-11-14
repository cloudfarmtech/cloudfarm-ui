"use client";

/**
 * use-keypair-actions.ts — the mutation runners behind the Key Pairs list
 * (`/key-pairs`): create (server-side generation + reveal), import, and
 * delete. No raw fetch in components (CONTRIBUTING.md, "API and transport");
 * every write flows through this hook to Nova via the proxy + X-Auth-Token at the pinned
 * microversion 2.79 (kept < 2.92 so generation keeps returning the one-time
 * private key).
 *
 * Transport: DIRECT to Nova (no skyline `/extension/*` write path exists):
 *   - create   → POST   /os-keypairs { keypair: { name, type } }  (NO public_key)
 *   - import   → POST   /os-keypairs { keypair: { name, public_key, type } }
 *   - delete   → DELETE /os-keypairs/{name}  (fan-out for bulk)
 *
 * On any successful write the `["key-pairs"]` query tree is invalidated so the
 * list refetches. create / import resolve the created key (or void) and THROW
 * the verbatim-parseable `ApiError` on failure so the dialogs surface Nova's
 * message inline. Delete is a fan-out: Nova has no batch endpoint, so a bulk
 * delete runs per-name DELETEs and reports ALL outcomes (single, bulk-all-
 * success, bulk-all-fail, bulk-partial) through the tracked Sonner operations
 * store — mirroring the floating-ips `release` pattern.
 */

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

import {
  createKeypair,
  importKeypair,
  deleteKeypair,
  type CreatedKeypair,
} from "@/lib/openstack/nova";
import { opTitle, bulkTitle, VERBS, trackBulkOperation } from "@/lib/notifications";
import { qk } from "@/lib/query-keys";
import { runPool } from "@/lib/run-pool";
import { formatServiceError } from "@/lib/openstack/errors";
import type { KeypairType } from "@/app/[type]/_components/keypair-cells";

/* --------------------------------- inputs --------------------------------- */

export interface CreateKeypairInput {
  name: string;
  type: KeypairType;
}

export interface ImportKeypairInput {
  name: string;
  public_key: string;
  type: KeypairType;
}

/** One failed delete in a (possibly bulk) fan-out. */
export interface DeleteFailure {
  name: string;
  error: string;
}

/** Aggregate outcome of a (possibly bulk) delete fan-out. Partial = first-class. */
export interface KeypairDeleteOutcome {
  deleted: string[];
  failed: DeleteFailure[];
}

/* --------------------------------- fan-out -------------------------------- */

async function fanOutDelete(names: string[]): Promise<KeypairDeleteOutcome> {
  const outcomes = await runPool(names, async (name) => {
    try {
      await deleteKeypair(name);
      return { name, error: null as string | null };
    } catch (err) {
      // Verbatim Nova message, e.g. "Key pair 'x' not found. (HTTP 404)".
      return { name, error: formatServiceError(err) };
    }
  });

  const deleted: string[] = [];
  const failed: DeleteFailure[] = [];
  for (const o of outcomes) {
    if (o.error == null) deleted.push(o.name);
    else failed.push({ name: o.name, error: o.error });
  }
  return { deleted, failed };
}

/* ---------------------------------- hook ---------------------------------- */

export interface UseKeypairActionsResult {
  /** Create with server-side generation. Resolves the created key INCLUDING the
   *  one-time `private_key` (for the reveal). Throws the ApiError on failure so
   *  the dialog surfaces Nova's 409/400 inline. */
  create: (input: CreateKeypairInput) => Promise<CreatedKeypair>;
  /** Register an existing public key. Throws the ApiError on failure. */
  importKey: (input: ImportKeypairInput) => Promise<void>;
  /** Delete one or many key pairs. Drives a tracked Sonner operation toast for
   *  every outcome (single / bulk-all-success / bulk-all-fail / bulk-partial) —
   *  never throws; callers await without try/catch. */
  removeKeypairs: (targets: { name: string }[]) => Promise<void>;
}

export function useKeypairActions(): UseKeypairActionsResult {
  const queryClient = useQueryClient();

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: qk.keyPairs.all });
  }, [queryClient]);

  const create = useCallback(
    async (input: CreateKeypairInput): Promise<CreatedKeypair> => {
      const { keypair } = await createKeypair({ name: input.name, type: input.type });
      invalidate();
      return keypair;
    },
    [invalidate],
  );

  const importKey = useCallback(
    async (input: ImportKeypairInput): Promise<void> => {
      await importKeypair({
        name: input.name,
        public_key: input.public_key,
        type: input.type,
      });
      invalidate();
    },
    [invalidate],
  );

  const removeKeypairs = useCallback(
    async (targets: { name: string }[]): Promise<void> => {
      if (targets.length === 0) return;
      const single = targets.length === 1 ? targets[0] : null;
      const verb = VERBS.delete;
      const type = "key-pairs";

      await trackBulkOperation({
        title: single
          ? opTitle("pending", { verb, type, name: single.name })
          : bulkTitle("pending", { verb, count: targets.length, type }),
        // The pending toast carries a body ("Removing the key pair…"); bulk
        // carries the count.
        description: single ? "Removing the key pair…" : `Removing ${targets.length} key pairs…`,
        resource: { type },
        run: () => fanOutDelete(targets.map((t) => t.name)),
        afterRun: ({ deleted }) => { if (deleted.length > 0) invalidate(); },
        resolve: ({ deleted, failed }): import("@/lib/notifications").BulkTerminal => {
          const nDone = deleted.length, nFail = failed.length;
          if (single) {
            return nFail === 0
              ? { status: "success", title: opTitle("success", { verb, type, name: single.name }), description: `${single.name} was removed.` }
              : { status: "error", message: failed[0].error, title: opTitle("error", { verb, type, name: single.name }) };
          }
          if (nFail === 0) return { status: "success", title: bulkTitle("success", { verb, count: targets.length, type }) };
          if (nDone === 0) return { status: "error", message: "None of the selected key pairs could be deleted.", title: bulkTitle("error", { verb, count: targets.length, type }) };
          return {
            status: "success",
            title: bulkTitle("success", { verb, count: targets.length, type, succeeded: nDone }),
            description: `${nFail} failed — some key pairs could not be deleted. Check the list.`,
          };
        },
      });
    },
    [invalidate],
  );

  return { create, importKey, removeKeypairs };
}
