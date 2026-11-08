"use client";

/**
 * use-sg-rules.ts — the data behind a "Security Groups" detail section.
 *
 * Shared by Ports detail (the port's own `security_groups`) and Load Balancers
 * detail (the VIP port's `vip_sg_ids`). The owning resource's read returns only
 * the group IDs; this hook fetches each group's embedded rules DIRECT from
 * Neutron (`GET /v2.0/security-groups/{id}` → `{ security_group }`, rules
 * embedded), so the section can expand a group into its per-rule table. A
 * SEPARATE query from the owning read: its own loading / error state
 * (SectionState) so a security-group service blip never breaks the rest of the
 * page.
 *
 * Best-effort per group (Promise.allSettled): a single group that fails to read
 * is dropped from the section; the query only errors when EVERY read fails. The
 * pure `assembleSgSections` projection reuses the SG-detail rule mapper
 * (`toDetailRule` / `resolveRemote`) so a rule renders identically to the
 * Security Groups detail screen.
 */

import { useQuery } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";
import * as neutron from "@/lib/openstack/neutron";
import { useScope } from "@/hooks/use-overview";
import { toDetailRule } from "@/hooks/use-security-group-detail";
import type { SecurityGroupRule } from "@/app/[type]/[id]/_components/security-groups-detail-view";

export interface SgSection {
  id: string;
  name: string;
  description: string;
  rules: SecurityGroupRule[];
}

export type SgPhase = "loading" | "error" | "ready";

/**
 * A group read that failed because the caller may not READ it — Neutron answers
 * 404 `SecurityGroupNotFound` for a group owned by a service project (Octavia's
 * amphora groups, Trove's instance groups), and 403 where policy forbids it.
 * That is a standing authorization boundary, not an outage: retrying it can
 * never succeed, so the section must say so instead of offering Retry.
 * Anything else — a transport failure, a 500, a gateway blip — stays retryable.
 */
export function isUnreadable(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 404 || err.status === 403);
}

/**
 * Project the fetched groups onto the section view-model, in the given order.
 * Peer-group ids resolve to a name from the fetched groups themselves (an
 * unknown peer falls back to its raw id, per `toDetailRule`). Pure.
 */
export function assembleSgSections(groups: neutron.SecurityGroup[]): SgSection[] {
  const sgNameById: Record<string, string> = Object.fromEntries(
    groups.map((g) => [g.id, g.name]),
  );
  return groups.map((g) => ({
    id: g.id,
    name: g.name,
    description: g.description ?? "",
    rules: (g.security_group_rules ?? []).map((r) => toDetailRule(r, g.id, sgNameById)),
  }));
}

export interface UseSgRulesResult {
  phase: SgPhase;
  sections: SgSection[];
  /**
   * How many of the owner's groups exist but cannot be read by this caller
   * (see `isUnreadable`). Non-zero with `phase: "ready"` — the section renders
   * what it has and explains the rest; it never presents a permission boundary
   * as a failed load.
   */
  unreadable: number;
  retry: () => void;
}

/** What the query resolves to: the readable sections plus the unreadable count. */
interface SgRulesData {
  sections: SgSection[];
  unreadable: number;
}

/**
 * The one sentence a section shows for groups it may not read — same wording
 * whichever surface owns the section, and never the word "error" or a Retry:
 * the group is real, it simply belongs to a service project.
 * Returns "" when there is nothing to explain.
 */
export function sgUnreadableNote(unreadable: number, shown: number): string {
  if (unreadable <= 0) return "";
  if (shown > 0) {
    return unreadable === 1
      ? "1 more security group belongs to another project and can’t be shown here."
      : `${unreadable} more security groups belong to another project and can’t be shown here.`;
  }
  return unreadable === 1
    ? "This security group belongs to another project and can’t be shown here."
    : "These security groups belong to another project and can’t be shown here.";
}

export function useSgRules(
  securityGroups: string[],
  enabled: boolean,
  /**
   * Cache namespace for the owning surface ("ports", "load-balancers", …). The
   * fetched groups are identical whoever asks, but the key stays scoped so one
   * surface's refetch or invalidation never disturbs another's section.
   */
  scope: string,
): UseSgRulesResult {
  const { projectId, region } = useScope();
  const ids = securityGroups; // display order preserved
  const on = enabled && projectId != null && ids.length > 0;

  const query = useQuery({
    // Sorted ids in the key so membership changes (edit SGs) refetch, while the
    // fetch itself keeps the owning resource's SG order for display.
    queryKey: [scope, "sg-rules", projectId, region, [...ids].sort().join(",")],
    enabled: on,
    queryFn: async (): Promise<SgRulesData> => {
      const results = await Promise.allSettled(ids.map((id) => neutron.getSecurityGroup(id)));
      const groups = results
        .filter((r): r is PromiseFulfilledResult<{ security_group: neutron.SecurityGroup }> =>
          r.status === "fulfilled",
        )
        .map((r) => r.value.security_group);
      const rejections = results.filter((r) => r.status === "rejected").map((r) => r.reason);
      const unreadable = rejections.filter(isUnreadable).length;
      // Only a failure that RETRYING could fix makes this an error. A read that
      // fails purely because the group is not visible to this project resolves
      // normally with a smaller list and a count of what is missing.
      if (groups.length === 0 && unreadable < rejections.length) {
        throw rejections.find((r) => !isUnreadable(r)) ?? new Error("security-group reads failed");
      }
      return { sections: assembleSgSections(groups), unreadable };
    },
  });

  const phase: SgPhase = !on
    ? "ready"
    : query.isPending || query.isLoading
      ? "loading"
      : query.isError
        ? "error"
        : "ready";

  return {
    phase,
    sections: query.data?.sections ?? [],
    unreadable: query.data?.unreadable ?? 0,
    retry: () => {
      void query.refetch();
    },
  };
}
