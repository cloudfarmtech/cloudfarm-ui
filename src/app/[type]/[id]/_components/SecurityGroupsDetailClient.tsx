"use client";

/**
 * SecurityGroupsDetailClient.tsx — Security Group (Neutron) detail screen.
 *
 * The direct-Neutron read (`useSecurityGroupDetail` — GET
 * /v2.0/security-groups/{id}, summary + embedded rules) drives pageState; every
 * dialog (Edit, Add rule, Delete group, Delete rule) submits to a TRACKED toast
 * mutation via `useSecurityGroupDetailActions`. The Associated-ports section is a
 * SEPARATE, INDEPENDENT query (`useSecurityGroupPorts`) with its own loading /
 * empty / error states — its failure never breaks the rules table.
 *
 * ROLE GATING: `admin` (default false → project-user) hides the Project
 * overview field.
 */

import * as React from "react";
import { useParams, useRouter } from "next/navigation";

import { isAdminRoles } from "@/lib/auth";
import { isIcmpProtocol } from "@/lib/openstack/neutron";
import { useAuthenticatedSession } from "@/hooks/use-authenticated-session";
import { ConsoleShell } from "@/components/console/ConsoleShell";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { DetailHeader } from "@/components/patterns/DetailHeader";
import { ConfirmDialog } from "@/components/patterns/ConfirmDialog";
import { ValueCell } from "@/components/patterns/ValueCell";
import { ResourceLink } from "@/components/patterns/cells";
import { FirewallIcon, Glyph, SecurityGroupGlyph } from "@/components/icons";
import { cn } from "@/lib/utils";
import { useSecurityGroupDetail, type PeerGroup } from "@/hooks/use-security-group-detail";
import { useSecurityGroupPorts } from "@/hooks/use-security-group-ports";
import { useSecurityGroupDetailActions } from "@/hooks/use-security-group-detail-actions";
import { SubResourceTable, type SubColumn } from "@/components/patterns/SubResourceTable";
import { SectionState } from "@/components/patterns/SectionState";
import { securityGroupEditGate } from "../../_components/_lib/security-group-edit-gate";
import { deriveEditGateSession } from "../../_components/_lib/list-adapter";
import type { EditGateSession } from "@/lib/resource-edit-gate";
import { LOCK_REASON } from "@/lib/notifications/copy";
import { VERBS } from "@/lib/notifications";

import {
  portRangeLabel,
  protocolLabel,
  remoteSummary,
  ruleActionSummary,
  type AssociatedPort,
  type PageState,
  type SecurityGroupDetailView,
  type SecurityGroupRule,
} from "./security-groups-detail-view";
import { AddRuleDialog } from "./AddRuleDialog";
import {
  EditSecurityGroupDialog,
  type EditSecurityGroupTarget,
} from "../../_components/EditSecurityGroupDialog";
import { AttributeMarker } from "@/components/patterns/AttributeMarker";
import { DEFAULT_REASON, SHARED_REASON } from "@/app/[type]/_components/security-group-cells";
import { DetailField } from "./detail-field";
import { DetailBackLink, DetailSkeleton, DetailNotFound, DetailLoadError, DetailSections } from "./detail-chrome";
import styles from "../resource-detail.module.css";
import sg from "./security-groups-detail.module.css";

/* ------------------------------ rule cells ------------------------------- */

function DirectionCell({ direction }: { direction: "ingress" | "egress" }) {
  const ingress = direction === "ingress";
  return (
    <span className={ingress ? sg.dirIngress : sg.dirEgress}>
      {ingress ? "Ingress" : "Egress"}
    </span>
  );
}

function ProtocolCell({ protocol }: { protocol: string | null }) {
  if (!protocol) return <span className={sg.muted}>Any</span>;
  // The label is already cased (ICMPv6, Protocol 47), so it renders in plain
  // mono — `.monoUpper` would flatten "ICMPv6" to "ICMPV6".
  return <span className={sg.mono}>{protocolLabel(protocol)}</span>;
}

function PortRangeCell({ rule }: { rule: SecurityGroupRule }) {
  const label = portRangeLabel(rule);
  if (label === "Any") return <span className={sg.muted}>Any</span>;
  return <span className={sg.mono}>{label}</span>;
}

export function RemoteCell({ rule }: { rule: SecurityGroupRule }) {
  const rem = rule.remote;
  // SubResourceTable's shared `.cell` omits overflow so a status pill's halo
  // isn't cut, which would let an unbroken CIDR bleed across the Description
  // column. sg.remoteClip clips it and carries the native title equal to the
  // full value.
  if (rem.kind === "cidr") return <span title={rem.cidr} className={cn(sg.mono, sg.remoteClip)}>{rem.cidr}</span>;
  if (rem.kind === "group") {
    // A peer-group reference is a cross-link to its per-id detail route (this
    // very screen's own route family) — the shared ResourceLink, never the
    // per-screen `.remoteGroup` fork. remote_group_id is threaded through as
    // `groupId`, so the per-id detail route is always resolvable.
    return (
      <span className={sg.remoteClip}>
        <ResourceLink href={rem.groupId ? `/security-groups/${rem.groupId}` : undefined} name={rem.group ?? ""} />
      </span>
    );
  }
  return <span className={sg.muted}>Any</span>;
}

/* ----------------------------- source cell ------------------------------- */

const SOURCE_META: Record<AssociatedPort["source"]["type"], { glyph: "vm" | "router" | "lb" | "port"; label: string }> = {
  instance: { glyph: "vm", label: "Instance" },
  router: { glyph: "router", label: "Router" },
  loadbalancer: { glyph: "lb", label: "Load balancer" },
  other: { glyph: "port", label: "Other" },
};

function SourceCell({ port }: { port: AssociatedPort }) {
  const meta = SOURCE_META[port.source.type] ?? SOURCE_META.other;
  // An unmapped owner carries the raw device_owner in the "Other" chip title —
  // never as visible copy (`docs/UI-CONVENTIONS.md`, "Copy, casing and terminology").
  const otherTitle = port.source.type === "other" ? port.source.ownerRaw : undefined;
  return (
    <span className={sg.assocSource}>
      <ResourceLink href={port.source.href ?? undefined} name={port.source.name} />
      <span className={sg.assocSourceType} title={otherTitle}>· {meta.label}</span>
    </span>
  );
}

/* ================================ screen ================================== */

type OpenDialog =
  | { kind: "edit" }
  | { kind: "addrule" }
  | { kind: "deletegroup" }
  | { kind: "deleterule"; rule: SecurityGroupRule }
  | null;

/** Placeholder used only to keep the action/ports hooks unconditional while the
 *  detail is still loading / not-found (their results are never read then). */
const EMPTY_VIEW: SecurityGroupDetailView = {
  id: "",
  name: "",
  description: "",
  shared: false,
  isDefault: false,
  created: "",
  updated: "",
  project: { name: "", id: "" },
  rules: [],
};

function SecurityGroupsDetailScreen({
  view, admin, pageState, peerGroups, onBack, onRetry, session,
}: {
  view: SecurityGroupDetailView | null;
  admin: boolean;
  pageState: PageState;
  peerGroups: PeerGroup[];
  onBack: () => void;
  onRetry: () => void;
  /** Ownership/policy session facts for `securityGroupEditGate`. See
   *  `src/lib/resource-edit-gate.ts`. */
  session: EditGateSession;
}) {
  const [dialog, setDialog] = React.useState<OpenDialog>(null);
  const [openSections, setOpenSections] = React.useState<string[]>(["rules"]);

  const safeView = view ?? EMPTY_VIEW;
  // Live writes (add rule / delete rule / edit / delete group) — tracked toasts.
  const actions = useSecurityGroupDetailActions(safeView);
  // Associated ports — a SEPARATE, INDEPENDENT Neutron query (its error never
  // breaks the rules table above). Deferred until the page is ready.
  const assoc = useSecurityGroupPorts(safeView.id, pageState === "ready");

  const editTarget: EditSecurityGroupTarget = {
    id: safeView.id,
    name: safeView.name,
    description: safeView.description,
    isDefault: safeView.isDefault,
  };

  const ingress = safeView.rules.filter((r) => r.direction === "ingress").length;
  const egress = safeView.rules.filter((r) => r.direction === "egress").length;

  const backButton = (
    <DetailBackLink label="Back to Security Groups" onClick={onBack} />
  );

  if (pageState === "loading") {
    return (
      <div className={styles.container}>
        {backButton}
        <DetailSkeleton specRows={5} columns={3} sections={1} noTrailingSectionMargin />
      </div>
    );
  }
  if (pageState === "not-found") {
    return (
      <div className={styles.container}>
        {backButton}
        <DetailNotFound
          title="Security group not found"
          body="No security group with this ID exists in the current project. It may have been deleted, or you may be in the wrong project or region."
          backLabel="Back to Security Groups"
          onBack={onBack}
        />
      </div>
    );
  }
  if (pageState === "error") {
    // PRIMARY read failed — render a full-page error, never the fabricated
    // identity chrome (empty name, enabled Add rule / Edit / Delete) over a
    // group that was never returned. The hook reports a non-404 failure as
    // `error`, not `not-found` (see `use-security-group-detail`).
    return (
      <div className={styles.container}>
        {backButton}
        <DetailLoadError
          title="Couldn’t load this security group"
          body="The network service did not answer. Nothing was changed — retry, and if it keeps failing check the service status."
          backLabel="Back to Security Groups"
          onRetry={onRetry}
          onBack={onBack}
        />
      </div>
    );
  }
  // Ready: `view` is guaranteed non-null here (pageState drives the branches).
  if (!view) return null;

  // Ownership/policy gate — the header Add rule/Edit/Delete buttons AND the
  // rule-row delete IconButton all reuse this ONE check (the same `ownership`
  // composition point the Networks detail uses). `isDefault` (system-protected,
  // un-deletable default group) is a SEPARATE concern the gate does not
  // touch — composed alongside it in the Delete branch below, not instead of.
  const ownership = securityGroupEditGate(view, session);
  const lockedTitle = LOCK_REASON[ownership.lockReason ?? "not-owned"];

  /* ------------------------------- overview ------------------------------- */
  // Overview rides the primary group read for its DATA and still carries the
  // section ERROR slot — page-level loading covers the primary read, and a page
  // in "error" state early-returns above (this component never reaches here
  // with pageState==="error", so state is always "ready"); the slot exists so
  // the section renders identically to every other detail page.
  const overview = (
    <SectionState state="ready" label="overview" onRetry={onRetry}>
      <div className={styles.overviewGrid}>
        <DetailField label="Rules"><ValueCell type="count" value={view.rules.length} /></DetailField>
        <DetailField label="Created"><ValueCell type="datetime" value={view.created} /></DetailField>
        <DetailField label="Updated"><ValueCell type="datetime" value={view.updated} /></DetailField>
        {admin ? (
          <DetailField label="Project">
            <ValueCell type="project" name={view.project.name} value={view.project.id} />
          </DetailField>
        ) : null}
        <DetailField label="Description" onEdit={() => setDialog({ kind: "edit" })}>
          <ValueCell value={view.description} />
        </DetailField>
      </div>
    </SectionState>
  );

  /* -------------------------------- rules --------------------------------- */
  const ruleColumns: SubColumn<SecurityGroupRule>[] = [
    { key: "direction", header: "Direction", preset: "text", cell: (r) => <DirectionCell direction={r.direction} /> },
    { key: "ether", header: "Ether Type", preset: "ipVersion", cell: (r) => <span className={cn(sg.mono, sg.cellClip)}>{r.ether}</span> },
    { key: "protocol", header: "Protocol", preset: "text", cell: (r) => <ProtocolCell protocol={r.protocol} /> },
    { key: "portrange", header: "Port Range", preset: "text", cell: (r) => <PortRangeCell rule={r} /> },
    { key: "remote", header: "Remote", preset: "text", cell: (r) => <RemoteCell rule={r} /> },
    { key: "description", header: "Description", preset: "text", isPrimary: true, cell: (r) => (r.description ? <span title={r.description} className={sg.descCell}>{r.description}</span> : <span className={sg.muted}>—</span>) },
  ];
  // Rules delete rides the shared `rowActions` slot like every sibling sub-table,
  // so the right-justified "Actions" header renders. `empty`/`emptyAction` route
  // through the shared SubResourceTable empty slot (lean, centered,
  // consequence-aware line + outline Add) — no bespoke empty fork. Rules come
  // embedded in the primary group read, so this section has no independent
  // loading/error slot.
  const rulesBody = (
    <SubResourceTable
      columns={ruleColumns}
      rows={view.rules}
      tableId="security-groups:rules"
      actionCount={1}
      ariaTable
      rowActions={(r) => (
        // The accessible name carries the rule's own identity summary, but never
        // the gate reason — that rides in the reason tooltip only (a
        // protected/undeletable row renders a disabled ghost trash with an
        // explanatory reason, never the reason concatenated into aria-label).
        <ReasonTooltip reason={ownership.editable ? undefined : lockedTitle}>
          <IconButton
            size="sm"
            variant="ghost"
            label={`Delete rule ${ruleActionSummary(r)}`}
            disabled={!ownership.editable}
            tone="danger"
            onClick={() => setDialog({ kind: "deleterule", rule: r })}
          >
            <Glyph name="trash" size={16} strokeWidth={1.8} />
          </IconButton>
        </ReasonTooltip>
      )}
      empty="No rules yet: this group blocks all inbound traffic and allows nothing extra."
      emptyAction={
        <Button variant="outline" size="sm" iconLeft={<Glyph name="plus" size={14} strokeWidth={1.7} />} onClick={() => setDialog({ kind: "addrule" })}>Add rule</Button>
      }
    />
  );
  const rulesSection = (
    <div>
      {rulesBody}
      {view.rules.length ? (
        <div className={sg.rulesSummary}>{view.rules.length} rule{view.rules.length === 1 ? "" : "s"} · {ingress} ingress, {egress} egress</div>
      ) : null}
    </div>
  );

  /* ----------------------- associations (peer section) -------------------- */
  const assocColumns: SubColumn<AssociatedPort>[] = [
    { key: "port", header: "Port", preset: "primaryName", cell: (p) => <span title={p.name || undefined} className={sg.assocPortName}>{p.name || <span className={sg.assocUnnamed}>Unnamed</span>}</span> },
    { key: "id", header: "ID", preset: "id", cell: (p) => <span title={p.id} className={sg.assocPortId}>{p.id}</span> },
    { key: "source", header: "Source", preset: "text", cell: (p) => <SourceCell port={p} /> },
  ];
  // Associated Ports is a SEPARATE, INDEPENDENT Neutron read, so it owns the
  // shared per-section loading/error slots (SectionState) — no fork. Empty +
  // populated route through the shared SubResourceTable empty slot (phase
  // "empty" → rows [] → the SubResourceTable empty line renders).
  const assocBody = (
    <SectionState
      state={assoc.phase === "loading" ? "loading" : assoc.phase === "error" ? "error" : "ready"}
      label="associated ports"
      onRetry={assoc.retry}
      columns={assocColumns}
    >
      <SubResourceTable
        columns={assocColumns}
        rows={assoc.ports}
        tableId="security-groups:ports"
        empty="Not used by any ports."
      />
    </SectionState>
  );

  const sections = [
    { id: "overview", label: "Overview", icon: <Glyph name="grid" size={18} strokeWidth={1.6} />, meta: "", body: overview },
    { id: "rules", label: "Rules", icon: <SecurityGroupGlyph name="lines" size={18} strokeWidth={1.6} />, meta: String(view.rules.length), body: rulesSection },
    { id: "associations", label: "Associated Ports", icon: <SecurityGroupGlyph name="ethernet" size={18} strokeWidth={1.6} />, meta: assoc.phase === "ready" ? String(assoc.ports.length) : "", body: assocBody },
  ];

  /* ---------------------------- delete-rule copy -------------------------- */
  const ruleSummaryText = (r: SecurityGroupRule) => {
    // proto and the remote clause route through the same helpers as the row
    // itself (protocolLabel / remoteSummary) so this last-checkpoint-before-
    // delete confirmation always agrees with what the table just showed.
    const proto = protocolLabel(r.protocol);
    const port = isIcmpProtocol(r.protocol)
      ? "type/code"
      : r.portMin == null
        ? "any port"
        : r.portMin === r.portMax
          ? `port ${r.portMin}`
          : `ports ${r.portMin}–${r.portMax}`;
    return `${r.ether} · ${proto} · ${port} · ${remoteSummary(r.remote)}`;
  };

  const deleteRule = dialog?.kind === "deleterule" ? dialog.rule : null;

  return (
    <div className={styles.container}>
      {backButton}

      <DetailHeader
        icon={<FirewallIcon size={26} strokeWidth={1.6} />}
        title={view.name}
        id={view.id}
        idNoun="security group"
        badges={
          // Sentence-case tinted pills (bg neutral-tint, no border) — the
          // canonical markers, matching the list marker (security-group-cells),
          // not filled shadcn Badges. "Shared" is a property of the group, and it
          // is only worth saying when it is true — its ABSENCE is the
          // project-only case, so there is no "Project" marker.
          view.isDefault || view.shared ? (
            <>
              {view.isDefault ? <AttributeMarker label="Default" reason={DEFAULT_REASON} /> : null}
              {view.shared ? <AttributeMarker label="Shared" reason={SHARED_REASON} /> : null}
            </>
          ) : undefined
        }
        actions={
          <div className={styles.actionBar}>
            <div className={styles.actionRow}>
              {/* Every disabled header action says WHY, the same way the rules
                  table's disabled trash does above: `lockedTitle` is this
                  file's already-computed `LOCK_REASON` sentence for the gate's
                  own reason key. A native `disabled` button fires no pointer
                  events, so the reason rides `ReasonTooltip`'s focusable
                  wrapper — the idiom `KeyValueSection` already uses for its
                  gated edit buttons, not a native `title=`. */}
              {ownership.editable ? (
                <Button variant="primary" size="sm" iconLeft={<Glyph name="plus" size={16} strokeWidth={1.8} />} onClick={() => setDialog({ kind: "addrule" })}>Add rule</Button>
              ) : (
                <ReasonTooltip reason={lockedTitle}>
                  <Button variant="primary" size="sm" disabled iconLeft={<Glyph name="plus" size={16} strokeWidth={1.8} />}>Add rule</Button>
                </ReasonTooltip>
              )}
              {ownership.editable ? (
                <Button variant="outline" size="sm" iconLeft={<Glyph name="pencil" size={16} strokeWidth={1.7} />} onClick={() => setDialog({ kind: "edit" })}>Edit</Button>
              ) : (
                <ReasonTooltip reason={lockedTitle}>
                  <Button variant="outline" size="sm" disabled iconLeft={<Glyph name="pencil" size={16} strokeWidth={1.7} />}>Edit</Button>
                </ReasonTooltip>
              )}
              <span className={styles.actionDivider} aria-hidden="true" />
              {/* Order matters: `isDefault` is checked first, so the default
                  group in ANOTHER project reads "the default group cannot be
                  deleted" rather than the ownership sentence. Both are true;
                  the one that survives deleting the group is the useful one. */}
              {view.isDefault ? (
                <ReasonTooltip reason={DEFAULT_REASON}>
                  <Button variant="outline" size="sm" disabled iconLeft={<Glyph name="trash" size={16} strokeWidth={1.7} />}>Delete</Button>
                </ReasonTooltip>
              ) : !ownership.editable ? (
                <ReasonTooltip reason={lockedTitle}>
                  <Button variant="outline" size="sm" disabled iconLeft={<Glyph name="trash" size={16} strokeWidth={1.7} />}>Delete</Button>
                </ReasonTooltip>
              ) : (
                <Button variant="danger" size="sm" iconLeft={<Glyph name="trash" size={16} strokeWidth={1.7} />} onClick={() => setDialog({ kind: "deletegroup" })}>Delete</Button>
              )}
            </div>
          </div>
        }
      />

      <DetailSections sections={sections} open={openSections} onOpenChange={setOpenSections} />

      {/* ----------------------------- dialogs ----------------------------- */}
      <EditSecurityGroupDialog
        target={dialog?.kind === "edit" ? editTarget : null}
        open={dialog?.kind === "edit"}
        onClose={() => setDialog(null)}
        onSubmit={(values) => actions.editGroup(values)}
      />
      <AddRuleDialog
        open={dialog?.kind === "addrule"}
        onClose={() => setDialog(null)}
        peerGroups={peerGroups}
        onSubmit={(draft) => actions.addRule(draft)}
      />

      {/* delete group — the gate string is DERIVED: one target, so it is
          this group's own name, never the literal DELETE. */}
      <ConfirmDialog
        open={dialog?.kind === "deletegroup"}
        onOpenChange={(open) => { if (!open) setDialog(null); }}
        tone="destructive"
        verb={VERBS.delete}
        resourceType="security-groups"
        targets={[{ id: view.id, name: view.name }]}
        gate
        consequence="If any instance or port still uses this group, it can’t be deleted. See Associated ports below to find what to detach first."
        onConfirm={() => void actions.deleteGroup()}
      />

      {/* delete rule — the rule summary IS the target's identity, so it is the
          target `name` and the generated lede names it. No gate. */}
      <ConfirmDialog
        open={dialog?.kind === "deleterule"}
        onOpenChange={(open) => { if (!open) setDialog(null); }}
        tone="destructive"
        verb={VERBS.delete}
        resourceType="rule"
        targets={deleteRule ? [{ id: deleteRule.id, name: ruleSummaryText(deleteRule) }] : []}
        consequence="Rules can’t be edited. Deleting and re-adding is the only way to change one. This can’t be undone."
        onConfirm={() => { if (deleteRule) actions.deleteRule(deleteRule); }}
      />
    </div>
  );
}

/* -------------------------------- wrapper --------------------------------- */

export function SecurityGroupsDetailClient() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const id = params.id;

  const { session, resolved } = useAuthenticatedSession();

  const admin = isAdminRoles(session?.roles);
  const gateSession = deriveEditGateSession(session);

  // Live direct-Neutron read: GET /v2.0/security-groups/{id} (summary + embedded
  // rules) drives pageState (loading / ready / not-found); the groups list resolves
  // remote_group_id → name + the peer-group picker.
  const { view, pageState, peerGroups, refetch } = useSecurityGroupDetail(id);

  if (!resolved || !session) return null;

  return (
    <ConsoleShell session={session} active="security-groups">
      <SecurityGroupsDetailScreen
        view={view}
        admin={admin}
        pageState={pageState}
        peerGroups={peerGroups}
        onBack={() => router.push("/security-groups")}
        onRetry={refetch}
        session={gateSession}
      />
    </ConsoleShell>
  );
}
