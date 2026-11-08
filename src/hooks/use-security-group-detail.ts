"use client";

/**
 * use-security-group-detail.ts — TanStack Query hook backing the Security Group
 * (Neutron) detail screen (`/security-groups/[id]`).
 *
 * Transport: reads go DIRECT to Neutron via the proxy + X-Auth-Token (no
 * skyline endpoint):
 *   - neutron GET /v2.0/security-groups/{id} → summary + EMBEDDED rules (PRIMARY)
 *   - neutron GET /v2.0/security-groups      → id→name map for remote_group_id
 *       resolution + the peer-group picker (best-effort; never blanks the page)
 *
 * The PRIMARY group read drives the page state (loading / not-found(404) /
 * ready). A rule's Remote resolves to: a CIDR (`remote_ip_prefix`), the peer
 * group's NAME (`remote_group_id`, intra-group → this group's own name), or "Any".
 * Raw UUIDs are never shown.
 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";
import * as neutron from "@/lib/openstack/neutron";
import { useScope } from "@/hooks/use-overview";
import { securityGroupNameMap } from "@/hooks/use-security-groups";
import {
  type PageState,
  type SecurityGroupDetailView,
  type SecurityGroupRule,
  type SecurityGroupRuleRemote,
} from "@/app/[type]/[id]/_components/security-groups-detail-view";
import { formatDateTime as fmtDateTime } from "@/lib/format";
import { qk } from "@/lib/query-keys";
export { fmtDateTime };

/* -------------------------------- resolution ------------------------------ */

/**
 * Resolve a rule's Remote to the detail view-model. CIDR → `{kind:"cidr",cidr}`;
 * peer group → `{kind:"group", group:<name>, self:<is this group>}` (name from the
 * map, raw id only when unknown); neither → `{kind:"any"}`. Pure — exported for
 * unit tests.
 */
export function resolveRemote(
  rule: Pick<neutron.SecurityGroupRule, "remote_ip_prefix" | "remote_group_id">,
  thisGroupId: string,
  sgNameById: Record<string, string> = {},
): SecurityGroupRuleRemote {
  if (rule.remote_ip_prefix) return { kind: "cidr", cidr: rule.remote_ip_prefix };
  if (rule.remote_group_id) {
    return {
      kind: "group",
      group: sgNameById[rule.remote_group_id] ?? rule.remote_group_id,
      groupId: rule.remote_group_id,
      self: rule.remote_group_id === thisGroupId,
    };
  }
  return { kind: "any" };
}

/** Project a Neutron rule onto the detail `SecurityGroupRule` view-model. Pure. */
export function toDetailRule(
  rule: neutron.SecurityGroupRule,
  thisGroupId: string,
  sgNameById: Record<string, string> = {},
): SecurityGroupRule {
  return {
    id: rule.id,
    direction: rule.direction,
    ether: rule.ethertype,
    protocol: rule.protocol ?? null,
    portMin: rule.port_range_min ?? null,
    portMax: rule.port_range_max ?? null,
    remote: resolveRemote(rule, thisGroupId, sgNameById),
    description: rule.description ?? "",
  };
}

/** Assemble the detail view-model from the group + the name map. Pure. */
export function assembleSecurityGroupView(
  sg: neutron.SecurityGroup,
  sgNameById: Record<string, string> = {},
): SecurityGroupDetailView {
  return {
    id: sg.id,
    name: sg.name?.trim() || sg.id,
    description: sg.description ?? "",
    shared: sg.shared ?? false,
    isDefault: (sg.name?.trim() || "") === "default",
    // Raw ISO — the Overview renders it through `ValueCell type="datetime"`,
    // which owns the one timestamp format (and the MissDash empty state).
    created: sg.created_at ?? "",
    updated: sg.updated_at ?? "",
    project: { name: "", id: sg.project_id ?? "" },
    rules: (sg.security_group_rules ?? []).map((r) => toDetailRule(r, sg.id, sgNameById)),
  };
}

/* ---------------------------------- hook ---------------------------------- */

interface DetailReads {
  group: neutron.SecurityGroup;
  groups: neutron.SecurityGroup[];
}

/** A peer security group for the Add-rule Remote→group picker. */
export interface PeerGroup {
  id: string;
  name: string;
}

export interface UseSecurityGroupDetailResult {
  view: SecurityGroupDetailView | null;
  pageState: PageState;
  isError: boolean;
  refetch: () => void;
  /** Other project groups (excludes this one) for the peer-group picker. */
  peerGroups: PeerGroup[];
}

/**
 * Drives the Security Group detail screen. The PRIMARY group read drives the page
 * state; the groups-list read is best-effort (a failure just leaves remotes as raw
 * ids and an empty peer list — it never blanks the page).
 */
export function useSecurityGroupDetail(id: string): UseSecurityGroupDetailResult {
  const { projectId, region } = useScope();
  const enabled = projectId != null && Boolean(id);

  const query = useQuery({
    queryKey: qk.securityGroupDetail.detail(projectId, region, id),
    enabled,
    queryFn: async (): Promise<{ notFound?: true; reads?: DetailReads }> => {
      let group: neutron.SecurityGroup;
      try {
        group = (await neutron.getSecurityGroup(id)).security_group;
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return { notFound: true };
        throw err;
      }
      // Best-effort: name resolution must not break the detail render.
      const groups = await neutron
        .listSecurityGroups()
        .then((r) => r.security_groups)
        .catch(() => [group]);
      return { reads: { group, groups } };
    },
  });

  const reads = query.data?.reads;

  const view = useMemo(() => {
    if (!reads) return null;
    return assembleSecurityGroupView(reads.group, securityGroupNameMap(reads.groups));
  }, [reads]);

  const peerGroups = useMemo<PeerGroup[]>(() => {
    if (!reads) return [];
    return reads.groups
      .filter((g) => g.id !== reads.group.id)
      .map((g) => ({ id: g.id, name: g.name?.trim() || g.id }));
  }, [reads]);

  // Only a 404 (surfaced as `notFound` by the queryFn) is not-found. ANY other
  // failed primary read is `error`, which the screen renders as the shared
  // full-page DetailLoadError — matching the other detail hooks. Mapping it
  // to `not-found` would tell the operator the group "may have been deleted"
  // and give them no Retry.
  const isNotFound = query.isSuccess && query.data?.notFound === true;
  const pageState: PageState = !enabled
    ? "loading"
    : query.isLoading || query.isPending
      ? "loading"
      : isNotFound
        ? "not-found"
        : query.isError
          ? "error"
          : "ready";

  return {
    view,
    pageState,
    isError: query.isError,
    refetch: () => {
      void query.refetch();
    },
    peerGroups,
  };
}
