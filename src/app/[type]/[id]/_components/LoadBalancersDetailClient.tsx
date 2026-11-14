"use client";

/**
 * LoadBalancersDetailClient.tsx — Load Balancer (Octavia) detail screen
 * (`/load-balancers/[id]`). Follows RoutersDetailClient.tsx's structure.
 *
 * The load balancer IS a hierarchical tree (Listeners → Pools → Members/Health
 * Monitor, L7 policies under Listeners; see `getLoadBalancerStatus` in
 * `src/lib/openstack/octavia.ts`). The tree's NODE rows decompose into existing
 * primitives (StatusIndicator/IconButton) but the expand/collapse SHELL has no
 * reuse candidate elsewhere (Octavia is the only nested-resource screen) — it is
 * LB-only screen layout, not a `src/components/patterns/*` component.
 *
 * Fail over is admin-only, gated on `isAdminRoles`, and enabled whenever
 * provisioning is NOT PENDING_* (not ACTIVE-only — it is the recovery lever for
 * a stuck/ERROR amphora).
 *
 * TLS: a `TERMINATED_HTTPS` listener's node carries the `TLS`
 * marker, and a re-encrypting pool's carries `Encrypted` — see
 * `ListenerTlsMarker` / `PoolEncryptionMarker` in
 * `load-balancers-detail-cells.tsx`. `ListenerTlsMarker` is mounted only when
 * `listenerTerminatesTls` is true, so `useCertificates`'s bounded
 * fetch-and-parse of every Barbican secret never runs for a load balancer
 * with no terminating listener.
 */

import * as React from "react";
import { useParams, useRouter } from "next/navigation";

import { isAdminRoles } from "@/lib/auth";
import { useAuthenticatedSession } from "@/hooks/use-authenticated-session";
import { useLoadBalancerDetail } from "@/hooks/use-load-balancer-detail";
import { useLoadBalancerDetailActions, ENABLE, DISABLE } from "@/hooks/use-load-balancer-detail-actions";
import { ConsoleShell } from "@/components/console/ConsoleShell";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { IconButton } from "@/components/ui/icon-button";
import { Badge } from "@/components/ui/badge";
import { ConfirmDialog } from "@/components/patterns/ConfirmDialog";
import { ResourceLink } from "@/components/patterns/cells";
import { DetailHeader } from "@/components/patterns/DetailHeader";
import { SectionState } from "@/components/patterns/SectionState";
import { DisclosureReveal } from "@/components/ui/disclosure-reveal";
import { ValueCell } from "@/components/patterns/ValueCell";
import { InertMarker } from "@/components/patterns/InertMarker";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { Glyph, LbGlyph, LoadBalancerIcon, RefreshIcon } from "@/components/icons";
import { DetailField } from "./detail-field";
import { DetailBackLink, DetailSkeleton, DetailNotFound, DetailLoadError, DetailSections, type DetailSection } from "./detail-chrome";
import { EditTagsDialog } from "./EditTagsDialog";
import {
  ProvisioningStatusCell,
  isPendingProvisioning,
  isImmutableProvisioning,
} from "@/app/[type]/_components/load-balancer-config";
import { loadBalancerDeleteGate } from "@/app/[type]/_components/_lib/load-balancer-edit-gate";
import { deriveEditGateSession } from "@/app/[type]/_components/_lib/list-adapter";
import { LOCK_REASON, LOCK_REASON_SHORT, VERBS } from "@/lib/notifications/copy";
import {
  emptyLoadBalancerDetailView,
  type LoadBalancerDetailView,
  type LbListener,
  type LbPool,
  type LbMember,
  type LbL7Policy,
  type LbL7Rule,
} from "./load-balancers-detail-view";
import { type OpenDialog } from "./load-balancers-detail-dialog-types";
import {
  StatusPair,
  providerLabel,
  l7ActionLabel,
  l7PolicyInertReason,
  ruleSentence,
  ConditionText,
  PoolEncryptionMarker,
  ListenerTlsMarker,
  ListenerCertParam,
  NodeParam,
  NodeParams,
} from "./load-balancers-detail-cells";
import { humanizeAlgorithm } from "@/app/[type]/new/_lib/lb-create-options";
import { listenerTerminatesTls } from "@/app/[type]/new/_lib/lb-tls-rules";
import { hmTypeLabel } from "@/app/[type]/new/_components/_lib/lb-create-model";
import {
  EditLoadBalancerDialog,
  ListenerDialog,
  PoolDialog,
  MemberDialog,
  HealthMonitorDialog,
  L7PolicyDialog,
  L7RuleDialog,
} from "./load-balancers-detail-dialogs";
import { formatBytes } from "./_lib/format-bytes";
import { readyMeta } from "@/lib/async-state";
import styles from "../resource-detail.module.css";
import { useSgRules, type SgSection, type SgPhase } from "@/hooks/use-sg-rules";
import { LoadBalancerSecurityGroups } from "./LoadBalancerSecurityGroups";

import lbStyles from "./load-balancers-detail.module.css";

/**
 * Deleting a listener does NOT tear its pool down — Octavia detaches it and
 * keeps it, with its members and health monitor (the pool's `listeners` array
 * becomes empty). Copy promising a teardown would be wrong, and a detached pool
 * would have nowhere to appear on this screen and read as destroyed while it
 * goes on holding quota. So this says what really happens, and detached pools
 * render under "Pools with no listener".
 */
const LISTENER_DELETE_CONSEQUENCE =
  "Its pools are kept and detached, with their members and health monitors. They stay on this load balancer under “Pools with no listener”.";

/* ================================ screen ================================== */

// Exported (alongside the wrapper) so a render test can mount it directly with
// plain view-model props, instead of mocking the two data hooks it's normally
// fed by (as SnapshotsSection / ConsoleSection do in server-detail-sections.tsx).
export function LoadBalancersDetailScreen({
  view, admin, pageState, sectionStates, session, onBack, onRetry, retry, actions, sgRules,
  onMemberDialogOpen,
}: {
  view: LoadBalancerDetailView;
  admin: boolean;
  pageState: import("./load-balancers-detail-view").PageState;
  sectionStates: { listeners?: "ready" | "loading" | "error"; stats?: "ready" | "loading" | "error" };
  /** The VIP port's security groups — a section-owned read (see
   *  LoadBalancerSecurityGroups). Amphora only; absent for OVN. */
  sgRules?: { sections: SgSection[]; phase: SgPhase; unreadable: number; retry: () => void };
  session: ReturnType<typeof deriveEditGateSession>;
  onBack: () => void;
  onRetry?: () => void;
  /** Per-section retry; each section refetches only the read that failed, never
   *  the whole detail query. */
  retry?: { listeners: () => void; stats: () => void };
  actions: ReturnType<typeof useLoadBalancerDetailActions>;
  /** Called each time the Add/Edit Member dialog opens — re-reads the ports,
   *  floating IPs and subnets its subnet derivation works from. */
  onMemberDialogOpen?: () => void;
}) {
  const [dialog, setDialog] = React.useState<OpenDialog>(null);
  const memberDialogOpen = dialog?.kind === "member";
  React.useEffect(() => {
    if (memberDialogOpen) onMemberDialogOpen?.();
  }, [memberDialogOpen, onMemberDialogOpen]);
  const [openSections, setOpenSections] = React.useState<string[]>(["overview", "stats", "security", "listeners"]);
  // "collapsed" tree-node ids — default is EXPANDED (this tree IS the
  // management surface, unlike a read-only summary); toggling adds/removes
  // from the set. Distinct from `openSections` (the top-level accordion).
  const [collapsed, setCollapsed] = React.useState<Set<string>>(new Set());
  const toggle = (id: string) => setCollapsed((s) => {
    const next = new Set(s);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const isOpen = (id: string) => !collapsed.has(id);

  const isOvn = view.provider === "ovn";
  const isError = view.operatingStatus === "ERROR" || view.provisioningStatus === "ERROR";
  /* Octavia calls a load balancer immutable while PENDING_* AND while it has
     failed, so the tree lock follows the wider predicate. Delete and Fail over
     are the two ways out of a failed build — the fault panel above says so —
     and stay on the narrower one. */
  const treeLocked = isImmutableProvisioning(view.provisioningStatus);
  const recoveryLocked = isPendingProvisioning(view.provisioningStatus);
  const lockReasonMsg = isPendingProvisioning(view.provisioningStatus)
    ? "Wait for the current load balancer operation to finish."
    : "This load balancer failed provisioning. Octavia refuses changes until it is rebuilt or deleted.";
  /** `lockReasonMsg` in the menu-item placement: a lowercase fragment
   *  (docs/UI-CONVENTIONS.md, "Copy, casing and terminology", the "Inline
   *  disabled/blocker hint" row). */
  const lockHint = recoveryLocked ? "operation in progress" : "provisioning failed";
  const ownership = loadBalancerDeleteGate(view, session);
  const editReason = ownership.editable ? undefined : LOCK_REASON[ownership.lockReason ?? "not-owned"];

  const doRetry = onRetry ?? (() => {});

  /* ---- per-action lock: PENDING_* locks every add/edit/delete + header actions.
     Ownership locks Edit/Delete/Tags/Description independently (shown plain-
     disabled, reason via `title`/`hint`). ---- */
  const actDisabled = treeLocked;
  // Unlocked has nothing to explain that the control's own label doesn't already
  // say, and a tooltip would buy an extra tab stop on every enabled tree action.
  // Only the standing lock reason is a genuine reason.
  const actTitle = () => (treeLocked ? lockReasonMsg : undefined);

  /* ---- overview ---- */
  // The grid carries no Flavor or Provider field:
  //   Flavor   — an Octavia flavor id is an opaque UUID with no detail surface
  //              to route to, so the slot would spend a full column on a value
  //              nobody can act on.
  //   Provider — the header badge and this section's own accordion meta already
  //              carry it.
  // The VIP's two Neutron identities (network, port) take their place.
  const overview = (
    <SectionState state={pageState === "error" ? "error" : "ready"} label="overview" onRetry={doRetry}>
      <div className={styles.overviewGrid}>
        <DetailField label="Admin State"><ValueCell type="boolean" value={view.adminStateUp} /></DetailField>
        {/* A resource that HAS an id is a route to its detail page. Both fall
            back to ResourceLink's plain-text miss state when the id is absent
            — never a dead link. */}
        <DetailField label="VIP Network">
          <ResourceLink
            href={view.vipNetworkId ? `/networks/${view.vipNetworkId}` : undefined}
            name={view.vipNetworkName}
          >
            {view.vipNetworkName}
          </ResourceLink>
        </DetailField>
        {/* The operator reaches the VIP port for its security groups and
            allowed-address-pairs far more often than they need its name. */}
        <DetailField label="VIP Port">
          <ResourceLink
            href={view.vipPortId ? `/ports/${view.vipPortId}` : undefined}
            name={view.vipPortName}
          >
            {view.vipPortName}
          </ResourceLink>
        </DetailField>
        {/* A subnet NAME is operator-authored text, not a machine value — mono is
            for IDs, IPs, MACs and checksums (--fs-value-mono's own scope), so
            this reads in the body face like every other name on the page. It
            trims at the end rather than wrapping the grid cell taller, keeps the
            full name in the tooltip, and carries the copy affordance because the
            value falls back to a raw subnet id when the Neutron read misses —
            and an id is something an operator retypes elsewhere. */}
        <DetailField label="VIP Subnet">
          <ValueCell value={view.vipSubnetName} clip="end" copyable copyLabel="Copy VIP subnet" />
        </DetailField>
        <DetailField label="VIP Address"><ValueCell type="ip" value={view.vipAddress} copyLabel="Copy VIP address" /></DetailField>
        {/* A copyable address exactly like VIP Address above — NOT a link: a
            link would go to the `/floating-ips` COLLECTION, not to this address's
            own page, so it would cost a click to arrive somewhere the operator
            still has to search. ValueCell renders MissDash for the unbound case
            on its own. */}
        <DetailField label="Floating IP">
          <ValueCell type="ip" value={view.floatingIp} copyLabel="Copy floating IP" />
        </DetailField>
        <DetailField label="Created"><ValueCell type="datetime" value={view.createdAt} /></DetailField>
        <DetailField label="Updated"><ValueCell type="datetime" value={view.updatedAt} /></DetailField>
        <DetailField label="Availability Zone"><ValueCell type="az" value={view.az} /></DetailField>
        {/* The owning project appears on every detail page, admin-only, last in
            the shared block (as on networks-detail). Octavia
            carries only the id, same as every other resource's Project field —
            never a fabricated name. */}
        {admin ? (
          <DetailField label="Project">
            <ValueCell type="project" value={view.ownerProjectId} />
          </DetailField>
        ) : null}
        {/* These two are mutations like any other, and both PUT the load
            balancer — so they take the same tree lock the header actions do.
            Gated on ownership alone, they would stay live through PENDING_* and
            ERROR and answer with Octavia's raw state string. */}
        <DetailField
          label="Tags" editLabel="tags" onEdit={() => setDialog({ kind: "tags" })}
          editDisabled={actDisabled || !ownership.editable}
          editTitle={!ownership.editable ? editReason : actTitle()}
        >
          <ValueCell type="tags" value={view.tags} />
        </DetailField>
        <DetailField
          label="Description" editLabel="description" onEdit={() => setDialog({ kind: "editlb" })}
          editDisabled={actDisabled || !ownership.editable}
          editTitle={!ownership.editable ? editReason : actTitle()}
        >
          <ValueCell value={view.description} />
        </DetailField>
      </div>
    </SectionState>
  );

  /* ---- stats ---- */
  const statDefs: Array<[string, string]> = [
    ["Bytes in", formatBytes(view.stats?.bytesIn)],
    ["Bytes out", formatBytes(view.stats?.bytesOut)],
    ["Request errors", view.stats ? String(view.stats.requestErrors) : "—"],
    ["Active conns", view.stats ? view.stats.activeConnections.toLocaleString() : "—"],
    ["Total conns", view.stats ? view.stats.totalConnections.toLocaleString() : "—"],
  ];
  const statsBody = (
    <SectionState state={sectionStates.stats ?? "ready"} label="traffic stats" onRetry={retry?.stats ?? doRetry}>
      <div className={lbStyles.statsGrid}>
        {statDefs.map(([label, value]) => (
          <div key={label} className={lbStyles.statTile}>
            <span className={lbStyles.statValue}>{value}</span>
            <span className={`${styles.ovLabel} ${lbStyles.statLabel}`}>{label}</span>
          </div>
        ))}
      </div>
    </SectionState>
  );

  /* ---- tree ---- */

  /* Indentation ladder, by node depth:

       depth        0     1     2
       node        14    40    66     node   = 14 + depth * 26
       band        34    60    86     group  = node + 20
       empty       54    80   106     empty  = node + 40

     Listeners are depth 0, pools and L7 policies depth 1, members and the
     health monitor depth 2. `.node`'s own padding supplies the vertical rule
     and the right edge; the left edge is always set here so depth 0 is 14px
     and not the class's symmetric 16px. */
  const NODE_PAD = (depth: number) => 14 + depth * 26;
  const BAND_PAD = (depth: number) => NODE_PAD(depth) + 20;
  const EMPTY_PAD = (depth: number) => NODE_PAD(depth) + 40;

  const actBtn = (label: string, onClick: () => void, danger?: boolean) => (
    <ReasonTooltip reason={actTitle()}>
      <IconButton size="sm" variant="ghost" disabled={actDisabled} label={label} tone={danger ? "danger" : undefined} onClick={actDisabled ? undefined : onClick}>
        <Glyph name={danger ? "trash" : "pencil"} size={16} strokeWidth={1.8} />
      </IconButton>
    </ReasonTooltip>
  );

  const memberRow = (pool: LbPool, m: LbMember) => (
    <div key={m.id} className={lbStyles.node} style={{ paddingLeft: NODE_PAD(2) }}>
      {/* Every row leads with a 20px element — the chevron when the node
          expands, an inert spacer when it does not. Without it a leaf row's
          content would start 32px left of its siblings'. */}
      <span className={lbStyles.chevronSpacer} />
      <span className={lbStyles.nodeIcon}><LbGlyph name="member" size={17} strokeWidth={1.6} /></span>
      <span className={lbStyles.nodeIdentity}>
        <span className={lbStyles.nodeIdentityLine}>
          {/* The owning instance id is resolved best-effort (never a wrong
             link) via resolveMemberInstanceId — a member with no resolvable
             instance (routed/host_routes, external/non-Nova backend) falls
             back to ResourceLink's plain-text miss state. */}
          <span className={lbStyles.nodeName}>
            <ResourceLink href={m.instanceId ? `/servers/${m.instanceId}` : undefined} name={m.name}>{m.name}</ResourceLink>
          </span>
        </span>
        <NodeParams>
          <NodeParam label="addr">{m.address}:{m.port}</NodeParam>
          {/* OVN members carry no weight — its driver ignores the field. */}
          {!isOvn ? <NodeParam label="weight">{m.weight}</NodeParam> : null}
          {/* admin_state_up is OPERATOR-set, so it is a stated parameter here,
             never a status dot. Shown only when it is off — "Enabled" on every
             row would be noise. */}
          {!m.adminStateUp ? <NodeParam label="admin">Disabled</NodeParam> : null}
        </NodeParams>
      </span>
      <StatusPair operating={m.operatingStatus} provisioning={m.provisioningStatus} />
      <span className={lbStyles.nodeActions}>
        {actBtn(`Edit member ${m.name}`, () => setDialog({ kind: "member", pool, row: m }))}
        {actBtn(`Delete member ${m.name}`, () => setDialog({ kind: "deletemember", pool, row: m }), true)}
      </span>
    </div>
  );

  /* The band is UNCONDITIONAL — it renders for every pool and only the Add
     control is conditional on there being no monitor. Gating the whole band on
     "no monitor" would leave a populated monitor as a bare row with nothing
     naming the group it belongs to. */
  const healthMonitorRow = (pool: LbPool) => {
    const hm = pool.healthMonitor;
    const band = (
      <div className={lbStyles.groupRow} style={{ paddingLeft: BAND_PAD(2) }}>
        <span className={`${styles.ovLabel} ${lbStyles.groupLabel}`}>Health monitor</span>
        <span className={lbStyles.groupRowSpacer} />
        {hm ? null : (
          <ReasonTooltip reason={actTitle()}>
            <button type="button" disabled={actDisabled} className={lbStyles.groupAdd} onClick={actDisabled ? undefined : () => setDialog({ kind: "hm", pool, row: null })}>
              <Glyph name="plus" size={14} strokeWidth={1.9} />Add health monitor
            </button>
          </ReasonTooltip>
        )}
      </div>
    );
    if (!hm) {
      return (
        <React.Fragment key="hm-empty">
          {band}
          <div className={lbStyles.emptyRow} style={{ paddingLeft: EMPTY_PAD(2) }}>No health monitor: members in this pool aren’t health-checked.</div>
        </React.Fragment>
      );
    }
    return (
      <React.Fragment key={hm.id}>
      {band}
      <div className={lbStyles.node} style={{ paddingLeft: NODE_PAD(2) }}>
        <span className={lbStyles.chevronSpacer} />
        <span className={lbStyles.nodeIcon}><LbGlyph name="healthMonitor" size={16} strokeWidth={1.8} /></span>
        <span className={lbStyles.nodeIdentity}>
          {/* Identity/meta split matches every other node row in the tree: the
              name slot carries the object's own name (assembleHealthMonitor
              falls back to the raw id when Octavia has no name — this UI's own
              create dialog collects none — so it's never blank), and the
              parameters carry its technical descriptor, TYPE first. */}
          <span className={lbStyles.nodeIdentityLine}>
            <span className={lbStyles.nodeName} title={hm.name}>{hm.name}</span>
          </span>
          <NodeParams>
            <NodeParam label="type">{hmTypeLabel(hm.type)}</NodeParam>
            {/* "checks", not "timing": the run reads delay / timeout / retries —
                how the monitor CHECKS, not when. */}
            <NodeParam label="checks">{hm.delay}s / {hm.timeout}s / ×{hm.maxRetries}</NodeParam>
          </NodeParams>
        </span>
        <ProvisioningStatusCell status={hm.provisioningStatus} />
        <span className={lbStyles.nodeActions}>
          {actBtn(`Edit health monitor ${hm.name}`, () => setDialog({ kind: "hm", pool, row: hm }))}
          {actBtn(`Delete health monitor ${hm.name}`, () => setDialog({ kind: "deletehm", pool, row: hm }), true)}
        </span>
      </div>
      </React.Fragment>
    );
  };

  const poolRow = (listener: LbListener | null, pool: LbPool) => {
    const open = isOpen(pool.id);
    return (
      <React.Fragment key={pool.id}>
        <div className={lbStyles.node} style={{ paddingLeft: NODE_PAD(1) }}>
          <button type="button" aria-label={open ? "Collapse" : "Expand"} className={`${lbStyles.chevron} ${open ? lbStyles.chevronOpen : ""}`} onClick={() => toggle(pool.id)}>
            <LbGlyph name="chevron" size={15} strokeWidth={2} />
          </button>
          <span className={lbStyles.nodeIcon}><LbGlyph name="pool" size={17} strokeWidth={1.6} /></span>
          <span className={lbStyles.nodeIdentity}>
            <span className={lbStyles.nodeIdentityLine}>
              <span className={lbStyles.nodeName} title={pool.name}>{pool.name}</span>
              <PoolEncryptionMarker pool={pool} />
            </span>
            <NodeParams>
              <NodeParam label="algo">{humanizeAlgorithm(pool.algorithm)}</NodeParam>
            </NodeParams>
          </span>
          <StatusPair operating={pool.operatingStatus} provisioning={pool.provisioningStatus} />
          <span className={lbStyles.nodeActions}>
            {actBtn(`Edit pool ${pool.name}`, () => setDialog({ kind: "pool", listener, row: pool }))}
            {actBtn(`Delete pool ${pool.name}`, () => setDialog({ kind: "deletepool", row: pool }), true)}
          </span>
        </div>
        <DisclosureReveal open={open}>
            <div className={lbStyles.groupRow} style={{ paddingLeft: BAND_PAD(2) }}>
              <span className={`${styles.ovLabel} ${lbStyles.groupLabel}`}>Members</span>
              <span className={lbStyles.groupRowSpacer} />
              <ReasonTooltip reason={actTitle()}>
                <button type="button" disabled={actDisabled} className={lbStyles.groupAdd} onClick={actDisabled ? undefined : () => setDialog({ kind: "member", pool, row: null })}>
                  <Glyph name="plus" size={14} strokeWidth={1.9} />Add member
                </button>
              </ReasonTooltip>
            </div>
            {pool.members.length ? pool.members.map((m) => memberRow(pool, m)) : (
              <div className={lbStyles.emptyRow} style={{ paddingLeft: EMPTY_PAD(2) }}>No members yet.</div>
            )}
            {healthMonitorRow(pool)}
        </DisclosureReveal>
      </React.Fragment>
    );
  };

  const powerBtn = (label: string, onClick: () => void) => (
    // Unconditional (not routed through `actTitle`, which is empty when
    // unlocked): this is an icon-only control with no visible text, so unlike
    // `actBtn` (a pencil/trash beside a visible row name), the tooltip is the only
    // way a sighted user learns what the icon does or its current state.
    <ReasonTooltip reason={treeLocked ? lockReasonMsg : label}>
      <IconButton size="sm" variant="ghost" disabled={actDisabled} label={label} onClick={actDisabled ? undefined : onClick}>
        <LbGlyph name="power" size={16} strokeWidth={1.8} />
      </IconButton>
    </ReasonTooltip>
  );

  const ruleRow = (pol: LbL7Policy, r: LbL7Rule) => (
    <div key={r.id} className={lbStyles.node} style={{ paddingLeft: NODE_PAD(2) }}>
      <span className={lbStyles.chevronSpacer} />
      <span className={`${lbStyles.nodeIcon} ${!r.adminStateUp ? lbStyles.nodeIconOff : ""}`}><LbGlyph name="rule" size={17} strokeWidth={1.6} /></span>
      {/* A rule has no name, so its condition sentence IS the name slot. There is
          no "Disabled" badge beside it: the row already says so twice — the
          sentence and the icon dim to --color-disabled, and the operating chip
          reads OFFLINE. A third statement of the same fact would be the loudest
          thing on the row. */}
      <span className={lbStyles.nodeIdentity}>
        <span className={lbStyles.nodeIdentityLine}>
          <ConditionText rule={r} />
        </span>
      </span>
      <StatusPair operating={r.operatingStatus} provisioning={r.provisioningStatus} />
      <span className={lbStyles.nodeActions}>
        {powerBtn(
          r.adminStateUp ? "Disable rule" : "Enable rule",
          () => setDialog({ kind: "ruleadminstate", policy: pol, row: r, adminStateUp: !r.adminStateUp }),
        )}
        {actBtn(`Edit rule ${ruleSentence(r)}`, () => setDialog({ kind: "rule", policy: pol, row: r }))}
        {actBtn(`Delete rule ${ruleSentence(r)}`, () => setDialog({ kind: "deleterule", policy: pol, row: r }), true)}
      </span>
    </div>
  );

  const l7Row = (listener: LbListener, pol: LbL7Policy) => {
    const open = isOpen(pol.id);
    const inertReason = l7PolicyInertReason(pol);
    return (
      <React.Fragment key={pol.id}>
        <div className={lbStyles.node} style={{ paddingLeft: NODE_PAD(1) }}>
          <button type="button" aria-label={open ? "Collapse" : "Expand"} className={`${lbStyles.chevron} ${open ? lbStyles.chevronOpen : ""}`} onClick={() => toggle(pol.id)}>
            <LbGlyph name="chevron" size={15} strokeWidth={2} />
          </button>
          <span className={lbStyles.nodeIcon}><LbGlyph name="l7Policy" size={16} strokeWidth={1.8} /></span>
          <span className={lbStyles.nodeIdentity}>
            <span className={lbStyles.nodeIdentityLine}>
              <span className={lbStyles.nodeName} title={pol.name}>{pol.name}</span>
            </span>
            <NodeParams>
              <NodeParam label="action">{l7ActionLabel(pol.action)}</NodeParam>
              <NodeParam label="rules">{pol.rules.length ? pol.rules.length : "none"}</NodeParam>
            </NodeParams>
          </span>
          {inertReason ? <InertMarker reason={inertReason} /> : null}
          <ProvisioningStatusCell status={pol.provisioningStatus} />
          <span className={lbStyles.nodeActions}>
            {actBtn(`Edit L7 policy ${pol.name}`, () => setDialog({ kind: "l7", listener, row: pol }))}
            {actBtn(`Delete L7 policy ${pol.name}`, () => setDialog({ kind: "deletel7", row: pol }), true)}
          </span>
        </div>
        <DisclosureReveal open={open}>
            <div className={lbStyles.groupRow} style={{ paddingLeft: BAND_PAD(2) }}>
              <span className={`${styles.ovLabel} ${lbStyles.groupLabel}`}>Rules</span>
              <span className={lbStyles.groupRowSpacer} />
              <ReasonTooltip reason={actTitle()}>
                <button type="button" disabled={actDisabled} className={lbStyles.groupAdd} onClick={actDisabled ? undefined : () => setDialog({ kind: "rule", policy: pol, row: null })}>
                  <Glyph name="plus" size={14} strokeWidth={1.9} />Add rule
                </button>
              </ReasonTooltip>
            </div>
            {pol.rules.length ? pol.rules.map((r) => ruleRow(pol, r)) : (
              <div className={lbStyles.emptyRow} style={{ paddingLeft: EMPTY_PAD(2) }}>No rules: this policy matches nothing, so it is never applied to traffic.</div>
            )}
        </DisclosureReveal>
      </React.Fragment>
    );
  };

  const listenerRow = (ls: LbListener) => {
    const open = isOpen(ls.id);
    return (
      <React.Fragment key={ls.id}>
        <div className={lbStyles.node} style={{ paddingLeft: NODE_PAD(0) }}>
          <button type="button" aria-label={open ? "Collapse" : "Expand"} className={`${lbStyles.chevron} ${open ? lbStyles.chevronOpen : ""}`} onClick={() => toggle(ls.id)}>
            <LbGlyph name="chevron" size={15} strokeWidth={2} />
          </button>
          <span className={lbStyles.nodeIcon}><LbGlyph name={/HTTP/.test(ls.protocol) ? "httpsListener" : "listener"} size={17} strokeWidth={1.6} /></span>
          <span className={lbStyles.nodeIdentity}>
            <span className={lbStyles.nodeIdentityLine}>
              <span className={lbStyles.nodeName} title={ls.name}>{ls.name}</span>
              {/* The TLS badge is an ATTRIBUTE of the listener, so it rides the
                 name line; the certificate it terminates with is a parameter,
                 so it joins the run below. */}
              {listenerTerminatesTls(ls.protocol) ? <ListenerTlsMarker listener={ls} /> : null}
            </span>
            <NodeParams>
              <NodeParam label="proto">{ls.protocol}</NodeParam>
              <NodeParam label="port">{ls.port}</NodeParam>
              {listenerTerminatesTls(ls.protocol) ? <ListenerCertParam listener={ls} /> : null}
            </NodeParams>
          </span>
          <StatusPair operating={ls.operatingStatus} provisioning={ls.provisioningStatus} />
          <span className={lbStyles.nodeActions}>
            {actBtn(`Edit listener ${ls.name}`, () => setDialog({ kind: "listener", row: ls }))}
            {actBtn(`Delete listener ${ls.name}`, () => setDialog({ kind: "deletelistener", row: ls }), true)}
          </span>
        </div>
        <DisclosureReveal open={open}>
            <div className={lbStyles.groupRow} style={{ paddingLeft: BAND_PAD(1) }}>
              <span className={`${styles.ovLabel} ${lbStyles.groupLabel}`}>Pools</span>
              <span className={lbStyles.groupRowSpacer} />
              <ReasonTooltip reason={actTitle()}>
                <button type="button" disabled={actDisabled} className={lbStyles.groupAdd} onClick={actDisabled ? undefined : () => setDialog({ kind: "pool", listener: ls, row: null })}>
                  <Glyph name="plus" size={14} strokeWidth={1.9} />Add pool
                </button>
              </ReasonTooltip>
            </div>
            {ls.pools.length ? ls.pools.map((p) => poolRow(ls, p)) : (
              <div className={lbStyles.emptyRow} style={{ paddingLeft: EMPTY_PAD(1) }}>No pools yet.</div>
            )}
            {!isOvn ? (
              <>
                <div className={lbStyles.groupRow} style={{ paddingLeft: BAND_PAD(1) }}>
                  <span className={`${styles.ovLabel} ${lbStyles.groupLabel}`}>L7 policies</span>
                  <span className={lbStyles.groupRowSpacer} />
                  <ReasonTooltip reason={actTitle()}>
                    <button type="button" disabled={actDisabled} className={lbStyles.groupAdd} onClick={actDisabled ? undefined : () => setDialog({ kind: "l7", listener: ls, row: null })}>
                      <Glyph name="plus" size={14} strokeWidth={1.9} />Add L7 policy
                    </button>
                  </ReasonTooltip>
                </div>
                {ls.l7policies.length ? ls.l7policies.map((p) => l7Row(ls, p)) : (
                  <div className={lbStyles.emptyRow} style={{ paddingLeft: EMPTY_PAD(1) }}>No L7 policies: all traffic on this listener goes to the default pool.</div>
                )}
              </>
            ) : null}
        </DisclosureReveal>
      </React.Fragment>
    );
  };

  /* A pool no listener routes to. Two ways to get one, both ordinary: deleting
     a listener DETACHES its default pool instead of deleting it, and a pool
     added to a listener that already has a default is created shared so an L7
     policy can redirect to it. Nested under listeners it would have nowhere to
     render, so it would be invisible and unmanageable while still holding
     members and quota. */
  const unattachedPoolsGroup = view.unattachedPools.length ? (
    <>
      <div className={lbStyles.groupRow}>
        <span className={`${styles.ovLabel} ${lbStyles.groupLabel}`}>Pools with no listener</span>
      </div>
      <div className={lbStyles.emptyRow}>
        These pools are part of this load balancer but no listener sends traffic
        to them. An L7 policy can redirect to one.
      </div>
      {view.unattachedPools.map((p) => poolRow(null, p))}
    </>
  ) : null;

  const listenersBody = (
    <SectionState state={sectionStates.listeners ?? "ready"} label="listeners" onRetry={retry?.listeners ?? doRetry}>
      {view.listeners.length ? (
        <div className={lbStyles.tree}>
          {view.listeners.map(listenerRow)}
          {unattachedPoolsGroup}
        </div>
      ) : view.unattachedPools.length ? (
        <div className={lbStyles.tree}>{unattachedPoolsGroup}</div>
      ) : (
        <div className={lbStyles.treeEmpty}>
          <div className={lbStyles.treeEmptyLine}>No listeners yet: this load balancer isn’t accepting traffic.</div>
          <Button variant="outline" size="sm" disabled={actDisabled} iconLeft={<Glyph name="plus" size={14} strokeWidth={1.8} />} onClick={actDisabled ? undefined : () => setDialog({ kind: "listener", row: null })}>
            Add listener
          </Button>
        </div>
      )}
    </SectionState>
  );

  const sections: DetailSection[] = [
    // The accordion meta slot carries a summarizing value. Overview summarizes
    // with the provider DISPLAY name (never the raw `amphora` / `ovn` token);
    // Stats carries the literal "last poll".
    { id: "overview", label: "Overview", icon: <Glyph name="grid" size={18} strokeWidth={1.6} />, meta: providerLabel(view.provider), body: overview },
    { id: "stats", label: "Stats", icon: <LbGlyph name="chart" size={18} strokeWidth={1.7} />, meta: "last poll", body: statsBody },
    // Amphora only — the OVN provider driver implements no VIP security groups,
    // so the section is gated on the provider rather than rendering an
    // always-empty list that would read as "none applied".
    ...(!isOvn && sgRules
      ? [{
          id: "security",
          label: "Security Groups",
          icon: <Glyph name="shield" size={18} strokeWidth={1.6} />,
          meta: readyMeta(sgRules.phase, String(view.vipSgIds.length)),
          body: (
            <LoadBalancerSecurityGroups
              sections={sgRules.sections}
              phase={sgRules.phase}
              unreadable={sgRules.unreadable}
              onRetry={sgRules.retry}
            />
          ),
        }]
      : []),
    { id: "listeners", label: "Listeners", icon: <LbGlyph name="listener" size={18} strokeWidth={1.7} />, meta: readyMeta(sectionStates.listeners, `${view.listeners.length}${isOvn ? " · L4" : ""}`), body: listenersBody },
  ];

  const faultPanel = isError ? (
    <div className={styles.fault}>
      <div className={styles.faultHead}>
        <span className={styles.faultIcon}><Glyph name="alertState" size={19} strokeWidth={1.8} /></span>
        <span className={styles.faultTitle}>{view.provisioningStatus === "ERROR" ? "Provisioning error" : "Operating error"}</span>
      </div>
      <div className={styles.faultMsg}>
        {view.provisioningStatus === "ERROR"
          ? <>Octavia couldn’t finish the last change to {view.name}. Provisioning failed. {isOvn ? "Delete and recreate the load balancer to recover — the OVN provider has no failover." : (admin ? "Use Fail over below to rebuild it, or delete and recreate the load balancer." : "An administrator can use Fail over to rebuild it, or delete and recreate the load balancer.")}</>
          : "Health checks report members failing across the tree. Expand the listeners below to find the failing members, then repair or replace them."}
      </div>
    </div>
  ) : null;

  const backButton = <DetailBackLink label="Back to Load Balancers" onClick={onBack} />;

  if (pageState === "loading") {
    // The generic shape every sibling detail screen draws while loading — one
    // 9-row/3-column Overview card, then two generic title+lines section cards.
    // Matches networks-detail's call exactly.
    return (
      <div className={styles.container}>
        {backButton}
        <DetailSkeleton specRows={9} columns={3} sections={2} />
      </div>
    );
  }
  if (pageState === "not-found") {
    return (
      <div className={styles.container}>
        {backButton}
        <DetailNotFound title="Load balancer not found" body="No load balancer with this ID exists in the current project. It may have been deleted, or you may be in the wrong project or region." backLabel="Back to Load Balancers" onBack={onBack} />
      </div>
    );
  }
  if (pageState === "error") {
    return (
      <div className={styles.container}>
        {backButton}
        <DetailLoadError title="Couldn’t load this load balancer" body="The load-balancer service did not answer. Nothing was changed — retry, and if it keeps failing check the service status." backLabel="Back to Load Balancers" onRetry={onRetry ?? (() => {})} onBack={onBack} />
      </div>
    );
  }

  /* Octavia's `redirect_pool_id` accepts any pool on the SAME LOAD BALANCER,
     which is the entire point of REDIRECT_TO_POOL — send traffic somewhere
     other than where it already goes. Offering only the listener's own pools
     would leave exactly one option, its default pool, so the only policy the UI
     could build would redirect matching traffic to the pool already serving it.
     A policy on one listener may therefore redirect to another listener's
     pool. */
  const poolOptionsForLoadBalancer = () =>
    view.pools.map((p) => ({ id: p.id, name: p.name }));

  return (
    <div className={styles.container}>
      {backButton}

      <DetailHeader
        icon={<LoadBalancerIcon size={26} strokeWidth={1.6} />}
        title={view.name}
        statusSlot={
          <StatusPair
            operating={view.operatingStatus}
            provisioning={view.provisioningStatus}
            provisioningOverrideLabel={actions.isFailoverPending ? "Failing over" : undefined}
            size="md"
          />
        }
        id={view.id}
        idNoun="load balancer"
        badges={
          <>
            <Badge tone="neutral" size="sm">{providerLabel(view.provider)}</Badge>
            {/* An administratively disabled load balancer reports operating
                status OFFLINE, which reads as a fault. Member rows say
                `admin: Disabled` beside their status; the header says it too, so
                the one state the operator caused does not look like the ones
                they did not. */}
            {!view.adminStateUp ? (
              <Badge tone="neutral" size="sm">Admin disabled</Badge>
            ) : null}
          </>
        }
        actions={
          <div className={styles.actionBar}>
            <div className={styles.actionRow}>
              {/* One visible action, the rest behind More — the header
                  convention the other detail screens follow (Routers, Images).
                  Edit is the one kept in view: Add listener also lives in the
                  tree's empty state, and Refresh, Fail over and Delete are the
                  occasional ones. */}
              <ReasonTooltip reason={!ownership.editable ? editReason : actTitle()}>
                <Button variant="outline" size="sm" disabled={actDisabled || !ownership.editable} iconLeft={<Glyph name="pencil" size={16} strokeWidth={1.7} />} onClick={actDisabled || !ownership.editable ? undefined : () => setDialog({ kind: "editlb" })}>Edit</Button>
              </ReasonTooltip>
              <DropdownMenu>
                <DropdownMenuTrigger
                  data-action-more
                  className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
                  title="More actions"
                >
                  <Glyph name="more" size={18} strokeWidth={1.9} />
                  More
                  <Glyph name="chevronDown" size={14} strokeWidth={1.8} />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {/* A disabled menu item cannot host a tooltip reliably, so a
                      lock reason rides the item's trailing `hint` as a lowercase
                      fragment; the full sentence stays on Edit. */}
                  <DropdownMenuItem
                    disabled={actDisabled}
                    hint={actDisabled ? lockHint : undefined}
                    icon={<Glyph name="plus" size={16} strokeWidth={1.9} />}
                    onSelect={actDisabled ? undefined : () => setDialog({ kind: "listener", row: null })}
                  >
                    Add listener
                  </DropdownMenuItem>
                  {/* Reads are never locked, so this stays live in every state —
                      including the one where it matters most, a load balancer the
                      operator is watching recover. The screen polls on its own
                      (use-load-balancer-detail.ts), but an operator waiting on a
                      health monitor should not have to wait out a poll tick. */}
                  <DropdownMenuItem
                    icon={<RefreshIcon size={16} strokeWidth={1.7} />}
                    onSelect={doRetry}
                  >
                    Refresh
                  </DropdownMenuItem>
                  {admin && !isOvn ? (
                    <DropdownMenuItem
                      disabled={recoveryLocked}
                      hint={recoveryLocked ? lockHint : undefined}
                      icon={<LbGlyph name="failover" size={16} strokeWidth={1.7} />}
                      onSelect={recoveryLocked ? undefined : () => setDialog({ kind: "failover" })}
                    >
                      {/* No tooltip on what this does: a focusable tooltip wrapper
                          inside a menu item is a nested control, and the confirm
                          below already says it recreates the amphora. */}
                      Fail over
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    danger
                    disabled={recoveryLocked || !ownership.editable}
                    hint={!ownership.editable ? LOCK_REASON_SHORT[ownership.lockReason ?? "not-owned"] : recoveryLocked ? lockHint : undefined}
                    icon={<Glyph name="trash" size={16} strokeWidth={1.7} />}
                    onSelect={recoveryLocked || !ownership.editable ? undefined : () => setDialog({ kind: "deletelb" })}
                  >
                    Delete
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        }
      />

      {faultPanel}

      <DetailSections sections={sections} open={openSections} onOpenChange={setOpenSections} />

      {/* ---- dialogs ---- */}
      <EditLoadBalancerDialog view={view} open={dialog?.kind === "editlb"} onClose={() => setDialog(null)} onSubmit={(v) => actions.editLoadBalancer(v)} />
      <EditTagsDialog tags={view.tags} open={dialog?.kind === "tags"} onClose={() => setDialog(null)} onSubmit={(tags) => actions.editTags(tags)} />
      <ListenerDialog
        isOvn={isOvn}
        editing={dialog?.kind === "listener" ? dialog.row : null}
        open={dialog?.kind === "listener"}
        onClose={() => setDialog(null)}
        onSubmit={(v) => {
          if (dialog?.kind === "listener" && dialog.row) actions.editListener(dialog.row, v);
          else actions.addListener(v);
        }}
      />
      <PoolDialog
        isOvn={isOvn}
        editing={dialog?.kind === "pool" ? dialog.row : null}
        open={dialog?.kind === "pool"}
        onClose={() => setDialog(null)}
        onSubmit={(v) => {
          if (dialog?.kind === "pool") {
            if (dialog.row) actions.editPool(dialog.row, v);
            else if (dialog.listener) actions.addPool(dialog.listener, v);
          }
        }}
      />
      <MemberDialog
        isOvn={isOvn}
        vipAddress={view.vipAddress}
        subnetIdsByAddress={view.subnetIdsByAddress}
        subnetOptions={view.subnetOptions}
        editing={dialog?.kind === "member" ? dialog.row : null}
        open={dialog?.kind === "member"}
        onClose={() => setDialog(null)}
        onSubmit={(v) => {
          if (dialog?.kind === "member") {
            if (dialog.row) actions.editMember(dialog.pool, dialog.row, v);
            else actions.addMember(dialog.pool, v);
          }
        }}
      />
      <HealthMonitorDialog
        isOvn={isOvn}
        editing={dialog?.kind === "hm" ? dialog.row : null}
        open={dialog?.kind === "hm"}
        onClose={() => setDialog(null)}
        onSubmit={(v) => {
          if (dialog?.kind === "hm") {
            if (dialog.row) actions.editHealthMonitor(dialog.row, v);
            else actions.addHealthMonitor(dialog.pool, v);
          }
        }}
      />
      <L7PolicyDialog
        editing={dialog?.kind === "l7" ? dialog.row : null}
        poolOptions={dialog?.kind === "l7" ? poolOptionsForLoadBalancer() : []}
        open={dialog?.kind === "l7"}
        onClose={() => setDialog(null)}
        onSubmit={(v) => {
          if (dialog?.kind === "l7") {
            if (dialog.row) actions.editL7Policy(dialog.row, v);
            else actions.addL7Policy(dialog.listener, v);
          }
        }}
      />
      <L7RuleDialog
        editing={dialog?.kind === "rule" ? dialog.row : null}
        open={dialog?.kind === "rule"}
        onClose={() => setDialog(null)}
        onSubmit={(v) => {
          if (dialog?.kind === "rule") {
            if (dialog.row) actions.editL7Rule(dialog.policy, { id: dialog.row.id, sentence: ruleSentence(dialog.row) }, v);
            else actions.addL7Rule(dialog.policy, v);
          }
        }}
      />

      <ConfirmDialog
        open={dialog?.kind === "deletelb"}
        onOpenChange={(o) => { if (!o) setDialog(null); }}
        tone="destructive"
        verb={VERBS.delete}
        resourceType="load-balancers"
        targets={[{ id: view.id, name: view.name }]}
        gate
        consequence="Permanently deletes the entire tree. Its listeners, pools, members, and health monitors are torn down with it. This action cannot be undone."
        onConfirm={() => { void actions.deleteLoadBalancer(); }}
      />
      <ConfirmDialog
        open={dialog?.kind === "deletelistener"}
        onOpenChange={(o) => { if (!o) setDialog(null); }}
        tone="destructive"
        verb={VERBS.delete}
        resourceType="listener"
        targets={dialog?.kind === "deletelistener" ? [{ id: dialog.row.id, name: dialog.row.name }] : []}
        consequence={LISTENER_DELETE_CONSEQUENCE}
        onConfirm={() => { if (dialog?.kind === "deletelistener") actions.deleteListener(dialog.row); }}
      />
      <ConfirmDialog
        open={dialog?.kind === "deletepool"}
        onOpenChange={(o) => { if (!o) setDialog(null); }}
        tone="destructive"
        verb={VERBS.delete}
        resourceType="pool"
        targets={dialog?.kind === "deletepool" ? [{ id: dialog.row.id, name: dialog.row.name }] : []}
        consequence="Its members and health monitor are removed with it."
        onConfirm={() => { if (dialog?.kind === "deletepool") actions.deletePool(dialog.row); }}
      />
      <ConfirmDialog
        open={dialog?.kind === "deletemember"}
        onOpenChange={(o) => { if (!o) setDialog(null); }}
        tone="destructive"
        verb={VERBS.delete}
        resourceType="member"
        targets={dialog?.kind === "deletemember" ? [{ id: dialog.row.id, name: dialog.row.name }] : []}
        onConfirm={() => { if (dialog?.kind === "deletemember") actions.deleteMember(dialog.pool, dialog.row); }}
      />
      <ConfirmDialog
        open={dialog?.kind === "deletehm"}
        onOpenChange={(o) => { if (!o) setDialog(null); }}
        tone="destructive"
        verb={VERBS.delete}
        resourceType="health monitor"
        targets={dialog?.kind === "deletehm" ? [{ id: dialog.row.id, name: dialog.row.name }] : []}
        consequence="Members will no longer be health-checked."
        onConfirm={() => { if (dialog?.kind === "deletehm") actions.deleteHealthMonitor(dialog.row); }}
      />
      <ConfirmDialog
        open={dialog?.kind === "deletel7"}
        onOpenChange={(o) => { if (!o) setDialog(null); }}
        tone="destructive"
        verb={VERBS.delete}
        resourceType="L7 policy"
        targets={dialog?.kind === "deletel7" ? [{ id: dialog.row.id, name: dialog.row.name }] : []}
        onConfirm={() => { if (dialog?.kind === "deletel7") actions.deleteL7Policy(dialog.row); }}
      />
      <ConfirmDialog
        open={dialog?.kind === "deleterule"}
        onOpenChange={(o) => { if (!o) setDialog(null); }}
        tone="destructive"
        verb={VERBS.delete}
        resourceType="rule"
        targets={dialog?.kind === "deleterule" ? [{ id: dialog.row.id, name: ruleSentence(dialog.row) }] : []}
        consequence={
          dialog?.kind === "deleterule" && dialog.row.adminStateUp
            && dialog.policy.rules.filter((r) => r.adminStateUp).length === 1
            ? "This is the policy’s only enabled rule. Without it, the policy matches no traffic and is no longer applied."
            : undefined
        }
        consequenceTone="warning"
        onConfirm={() => { if (dialog?.kind === "deleterule") actions.deleteL7Rule(dialog.policy, { id: dialog.row.id, sentence: ruleSentence(dialog.row) }); }}
      />
      <ConfirmDialog
        open={dialog?.kind === "ruleadminstate"}
        onOpenChange={(o) => { if (!o) setDialog(null); }}
        tone="neutral"
        verb={dialog?.kind === "ruleadminstate" && dialog.adminStateUp ? ENABLE : DISABLE}
        resourceType="rule"
        targets={dialog?.kind === "ruleadminstate" ? [{ id: dialog.row.id, name: ruleSentence(dialog.row) }] : []}
        consequence={
          dialog?.kind === "ruleadminstate"
            ? dialog.adminStateUp
              ? "The policy requires this condition again, so it will match less traffic than it does now."
              : dialog.policy.rules.filter((r) => r.adminStateUp && r.id !== dialog.row.id).length === 0
                ? "This is the last enabled rule. With no enabled rule the policy matches nothing and stops being applied to traffic at all."
                : "The policy stops requiring this condition, so it will match more traffic than it does now."
            : undefined
        }
        consequenceTone={dialog?.kind === "ruleadminstate" && !dialog.adminStateUp ? "warning" : "info"}
        onConfirm={() => {
          if (dialog?.kind === "ruleadminstate") {
            actions.toggleL7RuleAdminState(dialog.policy, { id: dialog.row.id, sentence: ruleSentence(dialog.row) }, dialog.adminStateUp);
          }
        }}
      />
      <ConfirmDialog
        open={dialog?.kind === "failover"}
        onOpenChange={(o) => { if (!o) setDialog(null); }}
        tone="destructive"
        verb={VERBS.failover}
        resourceType="load-balancers"
        targets={[{ id: view.id, name: view.name }]}
        consequence="Octavia will recreate the amphora backing this load balancer. Existing connections are dropped and traffic pauses briefly while the new amphora takes over. Use this to recover a stuck or failed instance."
        onConfirm={() => actions.failover()}
      />
    </div>
  );
}

/* -------------------------------- wrapper --------------------------------- */

export function LoadBalancersDetailClient() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const id = params.id ?? "";

  const { session, resolved } = useAuthenticatedSession();

  const admin = isAdminRoles(session?.roles);

  const { view, pageState, sectionStates, refetch, retry, refreshMemberSources } =
    useLoadBalancerDetail(id);
  const activeView = view ?? emptyLoadBalancerDetailView(id);
  const actions = useLoadBalancerDetailActions(activeView);
  // Amphora only: `vip_sg_ids` is empty for OVN, which keeps the query disabled.
  const sgRules = useSgRules(
    activeView.vipSgIds,
    pageState === "ready",
    "load-balancers",
  );

  if (!resolved || !session) return null;

  return (
    <ConsoleShell session={session} active="load-balancers">
      <LoadBalancersDetailScreen
        view={activeView}
        admin={admin}
        pageState={pageState}
        sectionStates={sectionStates}
        session={deriveEditGateSession(session)}
        onRetry={refetch}
        retry={retry}
        onMemberDialogOpen={refreshMemberSources}
        onBack={() => router.push("/load-balancers")}
        actions={actions}
        sgRules={sgRules}
      />
    </ConsoleShell>
  );
}
