"use client";

/**
 * use-security-group-actions.ts — the write actions behind the Security
 * Groups list AND detail: create (with the "Review rules" deep-link), edit
 * (name / description), and the delete runner (per-row ⋯ Delete + selection-bar
 * bulk Delete). All DIRECT to Neutron via the proxy + X-Auth-Token; skyline has no
 * security-group endpoint and none is used.
 *
 * Delete policy: the ONLY client-side guard is the hard rule that the `default`
 * group is non-deletable. There is NO other pre-flight — an in-use group returns
 * 409 `SecurityGroupInUse` from Neutron and that message is surfaced verbatim
 * (single + per-item in bulk, partial-success first-class). Neutron is the
 * authority.
 *
 * Every write drives the global tracked-toast lifecycle and invalidates the
 * security-groups list (+ detail / ports) on success.
 */

import { useCallback } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";
import * as neutron from "@/lib/openstack/neutron";
import { parseOpenStackError } from "@/lib/openstack/errors";
import { toast } from "@/components/ui/toast";
import {
  trackOperation,
  trackBulkOperation,
  useTrackedMutation,
  opTitle,
  bulkTitle,
  VERBS,
  createErrorBody,
} from "@/lib/notifications";
import { nothingDeletableTitle, nothingDeletableReason } from "@/lib/notifications/copy";
import { canDelete, type SecurityGroupRow } from "@/app/[type]/_components/security-group-config";
import { qk } from "@/lib/query-keys";
import { runPool } from "@/lib/run-pool";

const INVALIDATE: QueryKey[] = [qk.securityGroups.lists, qk.securityGroupDetail.all];

/* ================================ create ================================== */

export interface CreateSecurityGroupValues {
  name: string;
  description: string;
}

/** Map the create-dialog values → the Neutron POST body (name + description only;
 *  `stateful` is intentionally never sent). Pure — exported for unit tests. */
export function buildCreateBody(
  v: CreateSecurityGroupValues,
): neutron.CreateSecurityGroupBody {
  const body: neutron.CreateSecurityGroupBody = { name: v.name.trim() };
  const desc = v.description.trim();
  if (desc) body.description = desc;
  return body;
}

export interface UseSecurityGroupCreateResult {
  /** Start the create + tracked toast (detached). Caller closes the dialog. */
  launch: (values: CreateSecurityGroupValues) => void;
}

/**
 * Create-security-group launcher. Neutron's create is SYNCHRONOUS (201 returns the
 * group — already seeded with its default rules, count read from the response,
 * never hard-coded), so this uses the DETACHED
 * `trackOperation` runner (the dialog closes immediately). On success the toast
 * offers a "Review rules" action deep-linking to the new group's detail page —
 * fed the REAL created id.
 */
export function useSecurityGroupCreate(): UseSecurityGroupCreateResult {
  const router = useRouter();
  const queryClient = useQueryClient();

  const launch = useCallback(
    (values: CreateSecurityGroupValues) => {
      const name = values.name.trim() || "security group";
      const body = buildCreateBody(values);

      // Neutron returns the created group's id synchronously, so the "Review
      // rules" deep-link is attached in the SAME terminal succeed (via
      // successAction/successDescription) — no fragile second patch. The
      // group's default-rule count comes from the response's own
      // `security_group_rules` (typically IPv4 + IPv6 egress) — never
      // hard-coded.
      const handle = trackOperation<{ id: string; ruleCount: number }>({
        title: opTitle("pending", { verb: VERBS.create, type: "security-groups", name }),
        resource: { type: "security-groups", name },
        run: async () => {
          const { security_group } = await neutron.createSecurityGroup(body);
          return { id: security_group.id, ruleCount: security_group.security_group_rules.length };
        },
        successTitle: opTitle("success", { verb: VERBS.create, type: "security-groups", name }),
        successDescription: (data) => `${name} is ready — it already has its ${data.ruleCount} default rules.`,
        successAction: (data) => ({
          label: "Review rules",
          onClick: () => router.push(`/security-groups/${data.id}`),
        }),
        errorTitle: opTitle("error", { verb: VERBS.create, type: "security-groups", name }),
        // Frame the VERBATIM Neutron fault in the standard create-error voice.
        errorMessage: (err) => createErrorBody("security-groups", parseOpenStackError(err, "").message),
        dropCodeOnOverride: true,
        onSuccess: () => {
          void queryClient.invalidateQueries({ queryKey: qk.securityGroups.lists });
        },
      });

      // A failed op surfaces its own error toast; swallow the rejection so it
      // never becomes an unhandled rejection (track-operation.ts contract).
      void handle.result.catch(() => {});
    },
    [router, queryClient],
  );

  return { launch };
}

/* ================================= edit =================================== */

export interface EditSecurityGroupVars {
  id: string;
  /** Display name (the CURRENT name) used in the toast grammar. */
  displayName: string;
  name: string;
  description: string;
  /** The per-project default group: Neutron refuses ANY update carrying
   *  `name`, even an identical one (409 SecurityGroupDefaultAlreadyExists),
   *  while accepting a description-only patch. */
  isDefault: boolean;
}

/** Build the PUT patch from the edit-dialog values. Pure. */
export function buildEditPatch(
  v: Pick<EditSecurityGroupVars, "name" | "description">,
  opts: { isDefault?: boolean } = {},
): neutron.UpdateSecurityGroupPatch {
  return opts.isDefault
    ? { description: v.description }
    : { name: v.name.trim(), description: v.description };
}

/**
 * Edit a security group's name / description (PUT). One tracked mutation reused by
 * the list-row Edit and the detail-page Edit — the id + display name ride in vars.
 */
export function useSecurityGroupEdit() {
  return useTrackedMutation<unknown, EditSecurityGroupVars>({
    mutationFn: (v) => neutron.updateSecurityGroup(v.id, buildEditPatch(v, { isDefault: v.isDefault })),
    messages: {
      pending: (v) => opTitle("pending", { verb: VERBS.edit, type: "security-groups", name: v.displayName }),
      success: (_d, v) => opTitle("success", { verb: VERBS.edit, type: "security-groups", name: v.name.trim() || v.displayName }),
      failure: (_e, v) => opTitle("error", { verb: VERBS.edit, type: "security-groups", name: v.displayName }),
      error: (err) => parseOpenStackError(err, "The security group could not be updated.").message,
    },
    resource: (v) => ({ type: "security-groups", id: v.id, name: v.displayName }),
    invalidateKeys: INVALIDATE,
    retry: true,
  });
}

/* ================================ delete ================================== */

/** Per-group delete outcome (partial success is first-class). */
export interface SecurityGroupDeleteResult {
  id: string;
  name: string;
  outcome: "done" | "failed";
  detail: string;
}

/**
 * Map a thrown Neutron error onto the `failed` outcome detail, surfacing Neutron's
 * own message (409 `SecurityGroupInUse` / `SecurityGroupCannotRemoveDefault`).
 * Pure — exported for unit tests.
 */
export function failedDetail(err: unknown): string {
  const msg = parseOpenStackError(err, "").message;
  if (err instanceof ApiError) {
    if (err.status === 409) {
      return msg || "failed — still in use by a port";
    }
    return `failed — ${err.status}${msg ? ` ${msg}` : ""}`;
  }
  return `failed — ${msg || "request failed"}`;
}

async function deleteOne(r: SecurityGroupRow): Promise<SecurityGroupDeleteResult> {
  try {
    await neutron.deleteSecurityGroup(r.id);
    return { id: r.id, name: r.name, outcome: "done", detail: "delete requested (204)" };
  } catch (err) {
    return { id: r.id, name: r.name, outcome: "failed", detail: failedDetail(err) };
  }
}

async function fanOutDelete(targets: SecurityGroupRow[]): Promise<SecurityGroupDeleteResult[]> {
  return runPool(targets, deleteOne);
}

export interface UseSecurityGroupDeleteResult {
  /**
   * Delete the given groups. The `default` group is dropped up front (hard guard);
   * the rest fan out one DELETE each, driving a single tracked toast through its
   * lifecycle (pending → success | partial | error) with Neutron's 409 message
   * surfaced. Invalidates the list on any successful delete.
   */
  runDelete: (targets: SecurityGroupRow[]) => Promise<SecurityGroupDeleteResult[]>;
}

export function useSecurityGroupDelete(): UseSecurityGroupDeleteResult {
  const queryClient = useQueryClient();

  const runDelete = useCallback(
    async (selection: SecurityGroupRow[]): Promise<SecurityGroupDeleteResult[]> => {
      // Hard guard: the default group is never deletable (belt-and-suspenders;
      // the UI already disables it). Everything else is attempted — no other
      // pre-flight; Neutron's 409 is the authority.
      const targets = selection.filter(canDelete);
      if (targets.length === 0) {
        // Bulk-delete "nothing eligible" toast. Fires even though the UI
        // already disables the bulk-Delete button for this case
        // (belt-and-suspenders — same as networks-list-controller).
        if (selection.length > 0) {
          toast.error(
            nothingDeletableTitle(selection.length, "security-groups"),
            nothingDeletableReason("security-groups"),
          );
        }
        return [];
      }

      const single = targets.length === 1 ? targets[0] : null;

      return await trackBulkOperation<SecurityGroupDeleteResult[]>({
        title: single
          ? opTitle("pending", { verb: VERBS.delete, type: "security-groups", name: single.name })
          : bulkTitle("pending", { verb: VERBS.delete, count: targets.length, type: "security-groups" }),
        // Both single and bulk keep a title-only loading toast — the pending
        // title ("Deleting Security Group {name}") already says what's happening.
        description: undefined,
        resource: { type: "security-groups" },
        run: () => fanOutDelete(targets),
        afterRun: (results) => {
          if (results.some((r) => r.outcome === "done")) {
            void queryClient.invalidateQueries({ queryKey: qk.securityGroups.lists });
          }
        },
        resolve: (results) => {
          const done = results.filter((r) => r.outcome === "done");
          const failed = results.filter((r) => r.outcome === "failed");

          if (single) {
            const it = results[0];
            if (it.outcome === "done") {
              return {
                status: "success",
                title: opTitle("success", { verb: VERBS.delete, type: "security-groups", name: single.name }),
                description: `${single.name} was removed.`,
              };
            }
            return {
              status: "error",
              message: it.detail,
              title: opTitle("error", { verb: VERBS.delete, type: "security-groups", name: single.name }),
            };
          }
          if (failed.length === 0) {
            return {
              status: "success",
              title: bulkTitle("success", { verb: VERBS.delete, count: targets.length, type: "security-groups" }),
            };
          }
          if (done.length === 0) {
            // Bulk-delete "nothing eligible" toast: every attempted group came
            // back in-use (409) — same form as the pre-filter case above.
            return {
              status: "error",
              message: nothingDeletableReason("security-groups"),
              title: nothingDeletableTitle(targets.length, "security-groups"),
            };
          }
          return {
            status: "success",
            title: bulkTitle("success", {
              verb: VERBS.delete,
              count: targets.length,
              type: "security-groups",
              succeeded: done.length,
            }),
            description: `${failed.length} skipped — still in use by a port.`,
          };
        },
      });
    },
    [queryClient],
  );

  return { runDelete };
}
