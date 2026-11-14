"use client";

/**
 * use-security-group-detail-actions.ts — maps every Security Group detail-page
 * dialog submit to its Neutron call as a TRACKED toast operation, mirroring
 * use-router-detail-actions.
 *
 * Transport (direct Neutron via the proxy + X-Auth-Token; skyline has no endpoint):
 *   - Add rule       → POST   /v2.0/security-group-rules  (security_group_id injected;
 *     a Port-range field naming several groups — "80,443" / "80,1000-2000" — FANS OUT
 *     into ONE POST per parsed entry, surfacing partial success like bulk-delete)
 *   - Delete rule    → DELETE /v2.0/security-group-rules/{id}   (create+delete only)
 *   - Edit group     → PUT    /v2.0/security-groups/{id}   (reuses useSecurityGroupEdit)
 *   - Delete group   → DELETE /v2.0/security-groups/{id}   (reuses the LIST runner so
 *     the default-group guard + 409 surfacing live in ONE place), then navigates
 *     back to /security-groups on success.
 *
 * Add-rule errors are surfaced honestly: validateAddRule runs in the dialog BEFORE
 * submit (Neutron never 400s a bad combo), and any 400 (invalid combo) / 409
 * (duplicate rule) Neutron still returns is shown verbatim on the error toast.
 *
 * On terminal success each mutation invalidates the detail, list, and ports queries.
 */

import { useCallback } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";

import * as neutron from "@/lib/openstack/neutron";
import { parseOpenStackError } from "@/lib/openstack/errors";
import {
  useTrackedMutation,
  trackBulkOperation,
  opTitle,
  bulkTitle,
  VERBS,
} from "@/lib/notifications";
import {
  useSecurityGroupEdit,
  useSecurityGroupDelete,
  type EditSecurityGroupVars,
} from "@/hooks/use-security-group-actions";
import {
  type AddRuleDraft,
  type AddRuleOutcome,
  parsePortRange,
  PORT_PROTOCOLS,
  ICMP_PROTOCOLS,
} from "@/app/[type]/[id]/_components/add-rule-validate";
import {
  type SecurityGroupDetailView,
  type SecurityGroupRule,
} from "@/app/[type]/[id]/_components/security-groups-detail-view";
import { type SecurityGroupRow } from "@/app/[type]/_components/security-group-config";
import { qk } from "@/lib/query-keys";

const INVALIDATE: QueryKey[] = [
  qk.securityGroupDetail.all,
  qk.securityGroups.lists,
  qk.securityGroupPorts.all,
];

/* ------------------------------ rule builder ------------------------------ */

function parseIntOrNull(s: string): number | null {
  const t = s.trim();
  if (t === "") return null;
  const n = parseInt(t, 10);
  return Number.isNaN(n) ? null : n;
}

/**
 * Build the Neutron `POST /security-group-rules` body from the validated draft +
 * the owning group id. Protocol / ports / icmp come straight from the current draft
 * fields (a preset is only a prefill); the remote is exactly one of
 * remote_ip_prefix / remote_group_id / none (self → this group's id). Pure —
 * exported for unit tests.
 *
 * SINGLE-BODY base: the Port-range field can name several port groups
 * ("80,443" / "1-50000"). This builder emits ONE body using the FIRST parsed
 * entry (so the single-POST path and its tests stay typed and working).
 * `buildRuleBodies` wraps this to FAN OUT the multi-group case into N bodies.
 */
export function buildRuleBody(
  draft: AddRuleDraft,
  securityGroupId: string,
): neutron.CreateSecurityGroupRuleBody {
  const body: neutron.CreateSecurityGroupRuleBody = {
    security_group_id: securityGroupId,
    direction: draft.direction,
    ethertype: draft.ethertype,
  };

  const proto = draft.protocol;
  if (proto === "any") {
    /* no protocol, no ports */
  } else if (proto === "custom") {
    const n = parseIntOrNull(draft.customProto);
    if (n != null) body.protocol = String(n);
  } else {
    body.protocol = proto;
    if (PORT_PROTOCOLS.has(proto)) {
      const first = parsePortRange(draft.portRange, proto).entries[0];
      if (first) {
        body.port_range_min = first.min;
        body.port_range_max = first.max;
      }
    } else if (ICMP_PROTOCOLS.has(proto)) {
      const t = parseIntOrNull(draft.icmpType);
      const c = parseIntOrNull(draft.icmpCode);
      if (t != null) body.port_range_min = t;
      if (c != null) body.port_range_max = c;
    }
  }

  if (draft.remoteKind === "cidr") {
    const cidr = draft.cidr.trim();
    if (cidr) body.remote_ip_prefix = cidr;
  } else if (draft.remoteKind === "group") {
    body.remote_group_id = draft.peerGroup === "self" ? securityGroupId : draft.peerGroup;
  }

  const desc = draft.desc.trim();
  if (desc) body.description = desc;

  return body;
}

/**
 * Fan the validated draft out into N rule bodies — ONE per parsed port group.
 * A port protocol whose Port-range names several groups ("80,443" → 2 bodies;
 * "80,1000-2000" → a single-port body + a range body) yields one body each, with
 * the SAME shape as `buildRuleBody` (only port_range_min/max differ per entry).
 * Everything else — a single port, one range, blank ports, ICMP, "any", custom —
 * collapses to exactly one body (a plain single POST). Pure — exported for
 * unit tests.
 */
export function buildRuleBodies(
  draft: AddRuleDraft,
  securityGroupId: string,
): neutron.CreateSecurityGroupRuleBody[] {
  const proto = draft.protocol;
  if (PORT_PROTOCOLS.has(proto)) {
    const { entries } = parsePortRange(draft.portRange, proto);
    if (entries.length > 1) {
      // One POST per port group; reuse the base body and override only the ports.
      return entries.map((e) => ({
        ...buildRuleBody(draft, securityGroupId),
        port_range_min: e.min,
        port_range_max: e.max,
      }));
    }
  }
  return [buildRuleBody(draft, securityGroupId)];
}

/** Human label for a body's port group, used in partial-success copy. */
function portLabel(body: neutron.CreateSecurityGroupRuleBody): string {
  const { port_range_min: lo, port_range_max: hi } = body;
  if (lo == null) return body.protocol ?? "rule";
  return lo === hi ? String(lo) : `${lo}-${hi}`;
}

interface RulePostResult {
  label: string;
  ok: boolean;
  /** Short surfaced fault for the failure copy. */
  detail: string;
  /** Raw error for the single-POST error-toast fallback grammar. */
  error?: unknown;
}

/**
 * Shared fallback fault copy — used both when a rule POST rejects with no
 * usable Neutron message (below) and by `AddRuleDialog` when `onSubmit`
 * itself throws instead of resolving (a structural backstop, not an expected
 * path: `postOneRule` never throws by construction, but the dialog cannot
 * assume every caller of its `onSubmit` prop shares that guarantee).
 */
export const ADD_RULE_FALLBACK =
  "The rule was rejected. Check the protocol, port range and remote, then try again.";

/** POST one rule body; never throws (mirrors bulk-delete's `deleteOne`). */
async function postOneRule(
  body: neutron.CreateSecurityGroupRuleBody,
): Promise<RulePostResult> {
  const label = portLabel(body);
  try {
    await neutron.createSecurityGroupRule(body);
    return { label, ok: true, detail: "created (201)" };
  } catch (error) {
    return { label, ok: false, detail: parseOpenStackError(error, "rejected").message, error };
  }
}

/* ---------------------------------- hook ---------------------------------- */

export interface UseSecurityGroupDetailActionsResult {
  editGroup: (values: Pick<EditSecurityGroupVars, "name" | "description">) => void;
  addRule: (draft: AddRuleDraft) => Promise<AddRuleOutcome>;
  deleteRule: (rule: SecurityGroupRule) => void;
  /** DELETE the group (reuses the guarded list runner), then navigate back. */
  deleteGroup: () => Promise<void>;
}

export function useSecurityGroupDetailActions(
  view: SecurityGroupDetailView,
): UseSecurityGroupDetailActionsResult {
  const router = useRouter();
  const queryClient = useQueryClient();
  const groupId = view.id;
  const groupName = view.name;

  const editMut = useSecurityGroupEdit();
  const { runDelete } = useSecurityGroupDelete();

  /* ---- Add rule (POST /security-group-rules, port-range fan-out) ----
   *
   * The single Port-range field can name several port groups ("80,443"), so one
   * Add-rule submit becomes N POSTs (one per parsed entry). Drive ONE tracked
   * toast for the whole batch (opTitle grammar for a single body — the same as
   * a plain single POST; bulkTitle grammar for ≥2). Mirror bulk-delete's
   * partial-success handling: attempt every entry (never abort on the first
   * failure), then surface which succeeded / which failed, and invalidate the
   * detail/list/ports queries ONCE after the batch when anything landed.
   *
   * The batch promise is created ONCE and shared with two consumers: the
   * tracked toast (detached from the caller) and the caller itself, which
   * awaits the SAME promise to learn the outcome — the dialog needs to know
   * whether it may close. */
  const addRule = useCallback(
    async (draft: AddRuleDraft): Promise<AddRuleOutcome> => {
      const bodies = buildRuleBodies(draft, groupId);
      const single = bodies.length === 1;

      // ONE promise, two consumers: the tracked toast (detached) and the
      // caller, which needs the outcome to decide whether the dialog may
      // close. postOneRule never throws, so this never rejects.
      const batch = Promise.all(bodies.map(postOneRule));

      void trackBulkOperation<RulePostResult[]>({
        title: single
          ? opTitle("pending", { verb: VERBS.add, type: "Rule" })
          : bulkTitle("pending", { verb: VERBS.add, count: bodies.length, type: "Rule" }),
        resource: { type: "security-groups", id: groupId, name: groupName },
        run: () => batch,
        afterRun: (results) => {
          // One invalidation after the batch when at least one rule landed
          // (matches the single-POST behaviour: refresh on success).
          if (results.some((r) => r.ok)) {
            for (const key of INVALIDATE) void queryClient.invalidateQueries({ queryKey: key });
          }
        },
        resolve: (results) => {
          const done = results.filter((r) => r.ok);
          const failed = results.filter((r) => !r.ok);

          if (single) {
            const it = results[0];
            if (it.ok) {
              return { status: "success", title: opTitle("success", { verb: VERBS.add, type: "Rule" }) };
            }
            return {
              status: "error",
              message: parseOpenStackError(it.error, ADD_RULE_FALLBACK).message,
              title: opTitle("error", { verb: VERBS.add, type: "Rule" }),
            };
          }
          if (failed.length === 0) {
            return {
              status: "success",
              title: bulkTitle("success", { verb: VERBS.add, count: bodies.length, type: "Rule" }),
              description: `Added ${done.map((d) => d.label).join(", ")}.`,
            };
          }
          if (done.length === 0) {
            return {
              status: "error",
              message: `None added — ${failed.map((f) => `${f.label} failed: ${f.detail}`).join("; ")}.`,
              title: bulkTitle("error", { verb: VERBS.add, count: bodies.length, type: "Rule" }),
            };
          }
          return {
            status: "success",
            title: bulkTitle("success", {
              verb: VERBS.add,
              count: bodies.length,
              type: "Rule",
              succeeded: done.length,
            }),
            description: `Added ${done.map((d) => d.label).join(", ")}; ${failed
              .map((f) => `${f.label} failed: ${f.detail}`)
              .join("; ")}.`,
          };
        },
      });

      const results = await batch;
      const failed = results.filter((r) => !r.ok);
      if (failed.length === 0) return { status: "success" };
      if (failed.length < results.length) return { status: "partial" };
      return {
        status: "error",
        message: parseOpenStackError(failed[0].error, ADD_RULE_FALLBACK).message,
      };
    },
    [groupId, groupName, queryClient],
  );

  /* ---- Delete rule (DELETE /security-group-rules/{id}) ---- */
  const deleteRuleMut = useTrackedMutation<unknown, SecurityGroupRule>({
    mutationFn: (rule) => neutron.deleteSecurityGroupRule(rule.id),
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.delete, type: "Rule" }),
      success: () => opTitle("success", { verb: VERBS.delete, type: "Rule" }),
      failure: () => opTitle("error", { verb: VERBS.delete, type: "Rule" }),
      error: (err) => parseOpenStackError(err, "The rule could not be deleted.").message,
    },
    resource: { type: "security-groups", id: groupId, name: groupName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  /* ---- Edit group (reuse the shared edit mutation) ---- */
  const editGroup = useCallback(
    (values: Pick<EditSecurityGroupVars, "name" | "description">) => {
      editMut.mutate({ id: groupId, displayName: groupName, isDefault: view.isDefault, ...values });
    },
    [editMut, groupId, groupName, view.isDefault],
  );

  /* ---- Delete group (reuse the guarded list runner + navigate) ---- */
  const deleteGroup = useCallback(async () => {
    const row: SecurityGroupRow = {
      id: view.id,
      name: view.name,
      description: view.description,
      shared: view.shared,
      isDefault: view.isDefault,
      inUse: false,
      created: view.created,
      rules: [],
      project: view.project.id ? { name: view.project.name, id: view.project.id } : undefined,
    };
    const results = await runDelete([row]);
    if (results[0]?.outcome === "done") {
      router.push("/security-groups");
    }
  }, [view, runDelete, router]);

  return {
    editGroup,
    addRule,
    deleteRule: deleteRuleMut.mutate,
    deleteGroup,
  };
}
