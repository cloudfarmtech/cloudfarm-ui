"use client";

/**
 * use-security-groups.ts — TanStack Query hook backing the Security Groups list
 * (`/security-groups`). All server state flows through TanStack Query; the
 * component never calls `fetch` directly (CONTRIBUTING.md, "API and transport").
 *
 * Transport: security groups are read DIRECT from Neutron via the proxy +
 * X-Auth-Token — there is NO skyline security-group endpoint and none is
 * called:
 *   - neutron GET /v2.0/security-groups → all project-visible groups
 *
 * SINGLE GET. Each group EMBEDS its `security_group_rules`, so the Rule-count
 * column is `rules.length` and the hover mini-table reads the embedded rules — no
 * extra call. A rule's `remote_group_id` is resolved to the peer group's NAME from
 * the same list (one map built from the response itself); `remote_ip_prefix` →
 * CIDR; neither → "Any". Raw UUIDs are never rendered.
 *
 * Scoping: the query key includes the active project + region (shared `useScope`)
 * so switching project/region re-keys and re-fetches.
 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import * as neutron from "@/lib/openstack/neutron";
import { useScope } from "@/hooks/use-overview";
import {
  type SecurityGroupRow,
  type SecurityGroupRuleLite,
} from "@/app/[type]/_components/security-group-config";
import { formatDateTime } from "@/lib/format";
import { qk } from "@/lib/query-keys";
import { autoRefetch } from "@/lib/transition-refetch";

/* -------------------------------- formatting ------------------------------ */

/** Format an ISO timestamp as the list's "07 Jun 2026, 09:31" — date AND
 *  time, like every other timestamp shown as data. Pure. */
export function fmtDate(iso?: string | null): string {
  return formatDateTime(iso);
}

/* -------------------------------- rule labels ----------------------------- */

/** Humanise a rule protocol for display — "TCP" / "Any". Pure. */
export function protocolLabel(protocol: string | null | undefined): string {
  return protocol ? protocol.toUpperCase() : "Any";
}

/** True for an ICMP-family protocol (its two range fields are type / code). */
function isIcmp(protocol: string | null | undefined): boolean {
  return protocol === "icmp" || protocol === "icmpv6";
}

/**
 * Humanise a rule's port range — "80" / "1–65535" / "Any", or "Type T / Code C"
 * for ICMP (the two fields carry type + code, never ports). Pure.
 */
export function portsLabel(
  rule: Pick<neutron.SecurityGroupRule, "protocol" | "port_range_min" | "port_range_max">,
): string {
  if (isIcmp(rule.protocol)) {
    const t = rule.port_range_min == null ? "Any" : String(rule.port_range_min);
    const c = rule.port_range_max == null ? "Any" : String(rule.port_range_max);
    return `Type ${t} / Code ${c}`;
  }
  const mn = rule.port_range_min;
  const mx = rule.port_range_max;
  if (mn == null && mx == null) return "Any";
  return mn === mx ? String(mn) : `${mn}–${mx}`;
}

/**
 * Resolve a rule's Remote to a display string: a CIDR (`remote_ip_prefix`), a peer
 * security-group NAME (`remote_group_id` resolved via the name map — falls back to
 * the raw id only when unknown), or "Any". Intra-group rules show the group's own
 * name (no "self ·" prefix). Pure — exported for unit tests.
 */
export function remoteLabel(
  rule: Pick<neutron.SecurityGroupRule, "remote_ip_prefix" | "remote_group_id">,
  sgNameById: Record<string, string> = {},
): string {
  if (rule.remote_ip_prefix) return rule.remote_ip_prefix;
  if (rule.remote_group_id) return sgNameById[rule.remote_group_id] ?? rule.remote_group_id;
  return "Any";
}

/** Project a Neutron rule onto the compact list `SecurityGroupRuleLite`. Pure. */
export function toRuleLite(
  rule: neutron.SecurityGroupRule,
  sgNameById: Record<string, string> = {},
): SecurityGroupRuleLite {
  return {
    direction: rule.direction,
    ether: rule.ethertype,
    protocol: protocolLabel(rule.protocol),
    ports: portsLabel(rule),
    remote: remoteLabel(rule, sgNameById),
  };
}

/* --------------------------------- mapping -------------------------------- */

/** Build the id→name map from the groups list (powers remote_group_id → name). Pure. */
export function securityGroupNameMap(
  groups: neutron.SecurityGroup[] | undefined,
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const g of groups ?? []) map[g.id] = g.name?.trim() || g.id;
  return map;
}

/**
 * Project a Neutron security group onto the list `SecurityGroupRow`. `name` falls
 * back to the id when blank (never fabricated); `isDefault` is the Neutron `default`
 * group (un-deletable). `inUse` is left false — there is NO per-row pre-flight
 * (Neutron's 409 on the delete attempt is the authority). The embedded rules are
 * mapped to lites, resolving each remote via the name map. Pure.
 */
export function toSecurityGroupRow(
  sg: neutron.SecurityGroup,
  sgNameById: Record<string, string> = {},
): SecurityGroupRow {
  return {
    id: sg.id,
    name: sg.name?.trim() || sg.id,
    description: sg.description ?? "",
    shared: sg.shared ?? false,
    isDefault: (sg.name?.trim() || "") === "default",
    inUse: false,
    created: fmtDate(sg.created_at),
    rules: (sg.security_group_rules ?? []).map((r) => toRuleLite(r, sgNameById)),
    project: sg.project_id ? { name: "", id: sg.project_id } : undefined,
  };
}

/* ---------------------------------- hook ---------------------------------- */

export interface UseSecurityGroupListResult {
  rows: SecurityGroupRow[];
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
  dataUpdatedAt: number;
}

/**
 * Drives the Security Groups list. Returns mapped `SecurityGroupRow[]` plus
 * loading/error flags and a `refetch` for the toolbar Refresh and the error-state
 * Retry. Single direct-Neutron GET; remotes resolved from the same response.
 */
export function useSecurityGroupList(
  autoRefreshMs: number | null = null,
): UseSecurityGroupListResult {
  const { projectId, region } = useScope();

  const query = useQuery({
    queryKey: qk.securityGroups.list(projectId, region),
    enabled: projectId != null,
    refetchOnMount: "always",
    refetchInterval: autoRefetch(autoRefreshMs),
    queryFn: () => neutron.listSecurityGroups(),
  });

  const rows = useMemo(() => {
    const groups = query.data?.security_groups;
    if (!groups) return [] as SecurityGroupRow[];
    const nameById = securityGroupNameMap(groups);
    return groups.map((g) => toSecurityGroupRow(g, nameById));
  }, [query.data]);

  return {
    rows,
    isLoading: query.isLoading || (projectId != null && query.isPending),
    isError: query.isError,
    refetch: () => {
      void query.refetch();
    },
    dataUpdatedAt: query.dataUpdatedAt,
  };
}
