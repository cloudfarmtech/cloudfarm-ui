"use client";

/**
 * use-ec2-credentials.ts — TanStack Query hook backing the User Settings → EC2
 * Credentials section (`/settings/ec2`). All server state flows through
 * TanStack Query; the component never calls `fetch` directly (CONTRIBUTING.md,
 * "API and transport").
 *
 * Transport: DIRECT to Keystone via the proxy + X-Auth-Token,
 * using the OS-EC2 self-service path scoped to the caller's OWN user id. The
 * generic `/v3/credentials?type=ec2` path is admin-gated (403) and is NEVER used.
 *   - list   → GET    {keystone}/v3/users/{userId}/credentials/OS-EC2
 *   - create → POST   {keystone}/v3/users/{userId}/credentials/OS-EC2 { tenant_id }
 *   - delete → DELETE {keystone}/v3/users/{userId}/credentials/OS-EC2/{access}
 *
 * Identity: `userId` = getSession().user.id; the create's `tenant_id` = the
 * current project scope (getSession().project.id). EC2 credentials are USER-
 * scoped, so the list query key is (region, userId) — not project.
 *
 * ASYMMETRY (do NOT mirror the app-cred flow): create is just a POST — the server
 * generates `access` + `secret`, so there is NO form. The secret is returned on
 * every read (re-fetchable), which is why the row shows it at rest via
 * `SecretField` rather than a one-time reveal.
 *
 * Delete is a fan-out: Keystone has no batch delete, so a (possibly bulk) delete
 * runs per-`access` DELETEs and reports ALL outcomes (single, bulk-all-success,
 * bulk-all-fail, bulk-partial) through the tracked Sonner operations store —
 * mirroring the key-pairs `removeKeypairs` pattern. Keystone faults surface
 * VERBATIM (CONTRIBUTING.md, "Required states") via parseOpenStackError/formatFault.
 */

import { useCallback, useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  listEc2Credentials,
  createEc2Credential,
  deleteEc2Credential,
  type Ec2Credential,
} from "@/lib/openstack/keystone";
import { formatFault, parseOpenStackError } from "@/lib/openstack/errors";
import {
  opTitle,
  bulkTitle,
  VERBS,
  trackOperation,
  trackBulkOperation,
  type BulkTerminal,
} from "@/lib/notifications";
import { qk } from "@/lib/query-keys";
import { runPool } from "@/lib/run-pool";
import { getSession } from "@/lib/auth";
import { useScope } from "@/hooks/use-overview";

/** Resource-type slug for the shared toast/confirm grammar → "Access key". */
const TYPE = "access-keys";

/** One failed delete in a (possibly bulk) fan-out. */
export interface Ec2DeleteFailure {
  access: string;
  error: string;
}

/** Aggregate outcome of a (possibly bulk) delete fan-out. Partial = first-class. */
export interface Ec2DeleteOutcome {
  deleted: string[];
  failed: Ec2DeleteFailure[];
}

/** Stable, deterministic list order — by access key (there is no created_at). */
export function sortEc2Credentials(creds: readonly Ec2Credential[]): Ec2Credential[] {
  return [...creds].sort((a, b) => a.access.localeCompare(b.access));
}

/* --------------------------------- fan-out -------------------------------- */

async function fanOutDelete(userId: string, accesses: string[]): Promise<Ec2DeleteOutcome> {
  const outcomes = await runPool(accesses, async (access) => {
    try {
      await deleteEc2Credential(userId, access);
      return { access, error: null as string | null };
    } catch (err) {
      // Verbatim Keystone message, e.g. "Could not find credential: … (HTTP 404)".
      return { access, error: formatFault(parseOpenStackError(err)) };
    }
  });

  const deleted: string[] = [];
  const failed: Ec2DeleteFailure[] = [];
  for (const o of outcomes) {
    if (o.error == null) deleted.push(o.access);
    else failed.push({ access: o.access, error: o.error });
  }
  return { deleted, failed };
}

/* ---------------------------------- hook ---------------------------------- */

export interface UseEc2CredentialsResult {
  /** The current user's EC2 credentials, sorted by access key. */
  credentials: Ec2Credential[];
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
  dataUpdatedAt: number;
  /** True once a session is resolved and a user id is available. */
  ready: boolean;
  /** Create one credential (single POST, server-generated). Drives a tracked
   *  toast; on success the list is invalidated so the new row appears. */
  create: () => void;
  /** True while a create is in flight — drives the button's loading/disabled state. */
  isCreating: boolean;
  /** Delete one or many credentials by access key. Drives a tracked toast for
   *  every outcome; never throws — callers await without try/catch. */
  remove: (targets: { access: string }[]) => Promise<void>;
}

export function useEc2Credentials(): UseEc2CredentialsResult {
  const { region } = useScope();
  const queryClient = useQueryClient();

  // User + project come from the non-secret session snapshot (client-only).
  const session = typeof window !== "undefined" ? getSession() : null;
  const userId = session?.user.id ?? null;
  const tenantId = session?.project.id ?? null;

  const query = useQuery({
    queryKey: qk.ec2Credentials.list(region, userId),
    enabled: userId != null,
    refetchOnMount: "always",
    queryFn: async () => {
      const res = await listEc2Credentials(userId as string);
      return res.credentials ?? [];
    },
  });

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: qk.ec2Credentials.all });
  }, [queryClient]);

  const credentials = useMemo(
    () => sortEc2Credentials(query.data ?? []),
    [query.data],
  );

  /* ------------------------------- create -------------------------------- */
  const createOp = useMutation({
    mutationFn: async () => {
      if (!userId || !tenantId) throw new Error("No active session");
      // trackOperation surfaces the verbatim Keystone fault on failure and
      // invalidates on success so the new credential row appears in the list.
      await trackOperation<Ec2Credential>({
        // The access key is server-generated and unknown at pending: the name
        // slot is omitted and trails a single ellipsis ("Creating Access Key…"),
        // then fills in on success ("Created Access Key {access}").
        title: opTitle("pending", { verb: VERBS.create, type: TYPE, awaitingName: true }),
        resource: { type: TYPE },
        run: async () => {
          const { credential } = await createEc2Credential(userId, tenantId);
          return credential;
        },
        successTitle: (cred) => opTitle("success", { verb: VERBS.create, type: TYPE, name: cred.access }),
        successDescription: (cred) => `${cred.access} is ready.`,
        errorTitle: opTitle("error", { verb: VERBS.create, type: TYPE }),
        onSuccess: invalidate,
      }).result;
    },
  });

  const create = useCallback(() => {
    // The toast owns failure feedback; swallow the rejection so the mutation
    // doesn't also surface an unhandled error.
    createOp.mutate(undefined, { onError: () => {} });
  }, [createOp]);

  /* ------------------------------- delete -------------------------------- */
  const remove = useCallback(
    async (targets: { access: string }[]): Promise<void> => {
      if (targets.length === 0 || !userId) return;
      const single = targets.length === 1 ? targets[0] : null;
      const verb = VERBS.delete;

      await trackBulkOperation({
        title: single
          ? opTitle("pending", { verb, type: TYPE, name: single.access })
          : bulkTitle("pending", { verb, count: targets.length, type: TYPE }),
        description: undefined,
        resource: { type: TYPE },
        run: () => fanOutDelete(userId, targets.map((t) => t.access)),
        afterRun: ({ deleted }) => {
          if (deleted.length > 0) invalidate();
        },
        resolve: ({ deleted, failed }): BulkTerminal => {
          const nDone = deleted.length;
          const nFail = failed.length;
          if (single) {
            return nFail === 0
              ? {
                  status: "success",
                  title: opTitle("success", { verb, type: TYPE, name: single.access }),
                  description: `${single.access} was removed.`,
                }
              : {
                  status: "error",
                  message: failed[0].error,
                  title: opTitle("error", { verb, type: TYPE, name: single.access }),
                };
          }
          if (nFail === 0) {
            return {
              status: "success",
              title: bulkTitle("success", { verb, count: targets.length, type: TYPE }),
            };
          }
          if (nDone === 0) {
            return {
              status: "error",
              message: "None of the selected access keys could be deleted.",
              title: bulkTitle("error", { verb, count: targets.length, type: TYPE }),
            };
          }
          return {
            status: "success",
            title: bulkTitle("success", { verb, count: targets.length, type: TYPE, succeeded: nDone }),
            description: `${nFail} failed — some access keys could not be deleted. Check the list.`,
          };
        },
      });
    },
    [userId, invalidate],
  );

  return {
    credentials,
    isLoading: query.isLoading || (userId != null && query.isPending && !query.data),
    isError: query.isError,
    refetch: () => {
      void query.refetch();
    },
    dataUpdatedAt: query.dataUpdatedAt,
    ready: userId != null,
    create,
    isCreating: createOp.isPending,
    remove,
  };
}
