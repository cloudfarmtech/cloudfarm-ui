"use client";

/**
 * use-application-credentials.ts — TanStack Query hooks behind the Application
 * Credentials section of /settings. All server state flows through TanStack Query;
 * components never call `fetch` directly (CONTRIBUTING.md, "API and transport").
 *
 * Transport: DIRECT to Keystone via the proxy + X-Auth-Token (no skyline
 * `/extension/*` path exists for these):
 *   - list   → GET    identity/v3/users/{user_id}/application_credentials
 *   - create → POST   identity/v3/users/{user_id}/application_credentials
 *   - delete → DELETE identity/v3/users/{user_id}/application_credentials/{id}
 *
 * Scope: application credentials are USER-scoped, not project-scoped — the list
 * is always the CURRENT user's own (`getSession().user.id`), and the query key
 * carries the token scope (project + region) so switching either re-fetches.
 *
 * secret: Keystone returns the credential `secret` ONCE, on create, and never
 * again. The create hook resolves it to the reveal panel; the list never has it.
 *
 * Delete is a fan-out: Keystone has no batch endpoint, so a (possibly bulk)
 * delete runs per-id DELETEs and reports ALL outcomes (single, bulk-all-success,
 * bulk-all-fail, bulk-partial) through the tracked Sonner operations store —
 * mirroring `use-keypair-actions.ts`.
 */

import { useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import {
  listApplicationCredentials,
  createApplicationCredential,
  deleteApplicationCredential,
  type ApplicationCredential,
  type CreatedApplicationCredential,
  type CreateApplicationCredentialInput,
} from "@/lib/openstack/keystone";
import { getSession } from "@/lib/auth";
import { useScope } from "@/hooks/use-overview";
import { qk } from "@/lib/query-keys";
import { runPool } from "@/lib/run-pool";
import { opTitle, bulkTitle, VERBS, trackBulkOperation } from "@/lib/notifications";
import { formatDateTime } from "@/lib/format";
import { formatServiceError } from "@/lib/openstack/errors";

/* ---------------------------------- row ----------------------------------- */

export interface AppCredRow {
  /** `id` — the credential identity (delete target). */
  id: string;
  /** `name`. */
  name: string;
  /** `expires_at`, pre-formatted ("04 Jun 2026") or em-dash when it never expires. */
  expires: string;
  /** Raw `expires_at` (ISO or null) — kept for a title/tooltip, never fabricated. */
  expiresIso: string | null;
  /** `unrestricted` flag — shown as a Restricted / Unrestricted badge. */
  unrestricted: boolean;
  /** Project scope display name (falls back to the raw project id). */
  scope: string;
}

/**
 * Project a Keystone application credential onto the list `AppCredRow`. Pure —
 * exported for unit tests. `projectName` maps the credential's
 * `project_id` to a human label when it is the session's active project (the
 * only project a self-service list can contain); otherwise the raw id shows.
 */
export function toAppCredRow(
  cred: ApplicationCredential,
  projectName: (projectId: string) => string,
): AppCredRow {
  return {
    id: cred.id,
    name: cred.name,
    // An expiry is a MOMENT, not a day: a credential that stops working at
    // 09:00 and one that stops at 23:59 read identically without the time.
    expires: cred.expires_at ? formatDateTime(cred.expires_at) : "Never",
    expiresIso: cred.expires_at ?? null,
    unrestricted: !!cred.unrestricted,
    scope: projectName(cred.project_id) || cred.project_id,
  };
}

/* --------------------------------- list ----------------------------------- */

export interface UseAppCredListResult {
  rows: AppCredRow[];
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
}

/**
 * Drives the Application Credentials list. Reads the current user's credentials
 * DIRECT from Keystone and maps them to the row shape the section renders.
 */
export function useApplicationCredentialList(): UseAppCredListResult {
  const { projectId, region } = useScope();
  const session = getSession();
  const userId = session?.user.id ?? null;

  const query = useQuery({
    queryKey: qk.applicationCredentials.list(userId, projectId, region),
    enabled: userId != null,
    refetchOnMount: "always",
    queryFn: async () => {
      const res = await listApplicationCredentials(userId as string);
      return res.application_credentials ?? [];
    },
  });

  // A self-service application-credential list is USER-scoped, not scoped to
  // the currently active project — Keystone returns credentials the user
  // created under any project they can reach, not only the one the token is
  // scoped to. Resolving only the active project would blank every other id
  // and leave `toAppCredRow` showing the raw id for credentials from another
  // project. `session.projects` carries every reachable project's name, so it
  // is consulted too, active project first (the common case is a single
  // comparison).
  const projectName = useCallback(
    (pid: string) => {
      if (session?.project.id === pid) return session.project.name;
      return session?.projects?.find((p) => p.id === pid)?.name ?? "";
    },
    // React Compiler infers `session` as the whole dependency (not the three
    // destructured fields) and refuses to preserve a manual memoization that
    // is more specific than its own inference — depend on `session` itself.
    [session],
  );

  const rows = useMemo(
    () => (query.data ?? []).map((c) => toAppCredRow(c, projectName)),
    [query.data, projectName],
  );

  return {
    rows,
    isLoading: query.isLoading || (userId != null && query.isPending && !query.data),
    isError: query.isError,
    refetch: () => {
      void query.refetch();
    },
  };
}

/* -------------------------------- actions --------------------------------- */

/** One failed delete in a (possibly bulk) fan-out. */
export interface AppCredDeleteFailure {
  id: string;
  name: string;
  error: string;
}

async function fanOutDelete(
  userId: string,
  targets: { id: string; name: string }[],
): Promise<{ deleted: string[]; failed: AppCredDeleteFailure[] }> {
  const outcomes = await runPool(targets, async (t) => {
    try {
      await deleteApplicationCredential(userId, t.id);
      return { ...t, error: null as string | null };
    } catch (err) {
      return { ...t, error: formatServiceError(err) };
    }
  });

  const deleted: string[] = [];
  const failed: AppCredDeleteFailure[] = [];
  for (const o of outcomes) {
    if (o.error == null) deleted.push(o.id);
    else failed.push({ id: o.id, name: o.name, error: o.error });
  }
  return { deleted, failed };
}

export interface UseAppCredActionsResult {
  /** Create with server-side generation. Resolves the created credential
   *  INCLUDING the one-time `secret` (for the reveal). Throws the ApiError on
   *  failure so the dialog surfaces Keystone's message verbatim. */
  create: (
    input: CreateApplicationCredentialInput,
  ) => Promise<CreatedApplicationCredential>;
  /** Delete one or many credentials. Drives a tracked Sonner operation toast for
   *  every outcome — never throws; callers await without try/catch. */
  removeCredentials: (targets: { id: string; name: string }[]) => Promise<void>;
}

export function useApplicationCredentialActions(): UseAppCredActionsResult {
  const queryClient = useQueryClient();

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: qk.applicationCredentials.all });
  }, [queryClient]);

  const create = useCallback(
    async (
      input: CreateApplicationCredentialInput,
    ): Promise<CreatedApplicationCredential> => {
      const userId = getSession()?.user.id;
      if (!userId) throw new Error("No signed-in user.");
      const { application_credential } = await createApplicationCredential(
        userId,
        input,
      );
      invalidate();
      return application_credential;
    },
    [invalidate],
  );

  const removeCredentials = useCallback(
    async (targets: { id: string; name: string }[]): Promise<void> => {
      if (targets.length === 0) return;
      const userId = getSession()?.user.id;
      if (!userId) return;
      const single = targets.length === 1 ? targets[0] : null;
      const verb = VERBS.delete;
      const type = "application-credentials";

      await trackBulkOperation({
        title: single
          ? opTitle("pending", { verb, type, name: single.name })
          : bulkTitle("pending", { verb, count: targets.length, type }),
        description: undefined,
        resource: { type },
        run: () => fanOutDelete(userId, targets),
        afterRun: ({ deleted }) => {
          if (deleted.length > 0) invalidate();
        },
        resolve: ({ deleted, failed }): import("@/lib/notifications").BulkTerminal => {
          const nDone = deleted.length, nFail = failed.length;
          if (single) {
            return nFail === 0
              ? { status: "success", title: opTitle("success", { verb, type, name: single.name }), description: `${single.name} was removed.` }
              : { status: "error", message: failed[0].error, title: opTitle("error", { verb, type, name: single.name }) };
          }
          if (nFail === 0) return { status: "success", title: bulkTitle("success", { verb, count: targets.length, type }) };
          if (nDone === 0) return { status: "error", message: "None of the selected application credentials could be deleted.", title: bulkTitle("error", { verb, count: targets.length, type }) };
          return {
            status: "success",
            title: bulkTitle("success", { verb, count: targets.length, type, succeeded: nDone }),
            description: `${nFail} failed — some application credentials could not be deleted. Check the list.`,
          };
        },
      });
    },
    [invalidate],
  );

  return { create, removeCredentials };
}
