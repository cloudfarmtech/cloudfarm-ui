"use client";

/**
 * NetworksDetailClient.tsx — Network (Neutron) detail screen.
 *
 * The screen renders from `NetworkDetailView`. Every dialog (Edit network, Add/Edit subnet,
 * Edit tags, Delete confirm, Delete blocker) keeps local form state and submits through the
 * Neutron mutations in `useNetworkDetailActions`.
 *
 * ROLE GATING: `admin` (false for a project user) hides the admin-only surfaces — the
 * Shared/External header badges + Edit-network segments, the Network type / Project overview
 * fields, and the entire DHCP agents section. The wrapper derives it from the Keystone roles
 * in the session snapshot.
 */

import * as React from "react";
import { useParams, useRouter } from "next/navigation";

import { isAdminRoles } from "@/lib/auth";
import { useAuthenticatedSession } from "@/hooks/use-authenticated-session";
import { useNetworkDetail } from "@/hooks/use-network-detail";
import {
  useNetworkDetailActions,
  type EditNetworkValues,
  type AddSubnetValues,
  type EditSubnetValues,
} from "@/hooks/use-network-detail-actions";
import { ConsoleShell } from "@/components/console/ConsoleShell";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { SubResourceTable, type SubColumn } from "@/components/patterns/SubResourceTable";
import { SectionState } from "@/components/patterns/SectionState";

import { readyMeta, type SectionState as SectionReadState, type SectionStateMap } from "@/lib/async-state";

import { Glyph, NetGlyph } from "@/components/icons";
import {
  type NetworkDetailView,
  type NetworkSubnetRow,
  type NetworkPortRow,
  type NetworkDhcpAgentRow,
  emptyView,
} from "./networks-detail-view";
import { EditTagsDialog } from "./EditTagsDialog";
import { DetailField } from "./detail-field";
import {
  ValueAZ,
  ValueBoolean,
  ValueCount,
  ValueDateTime,
  ValueMono,
  ValueProject,
  ValueTags,
  ValueText,
} from "@/components/patterns/ValueCell";
import { DetailHeader } from "@/components/patterns/DetailHeader";
import { networkEditGate } from "../../_components/_lib/network-edit-gate";
import { deriveEditGateSession } from "../../_components/_lib/list-adapter";
import { LOCK_REASON, type LockReasonKey } from "@/lib/notifications/copy";
import {
  type OpenDialog,
  type Toggles,
} from "./networks-detail-dialog-types";
import { DetailBackLink, DetailSkeleton, DetailNotFound, DetailLoadError, DetailSections, type DetailSection } from "./detail-chrome";
import styles from "../resource-detail.module.css";
import nstyles from "./networks-detail.module.css";
import {
  resolveNetworkStatus,
  StatusPill,
  OwnerCell,
  DeviceCell,
  SgLinksCell,
} from "./networks-detail-cells";
import { ResourceLink } from "@/components/patterns/cells";
import {
  EditNetworkDialog,
  SubnetDialog,
  DeleteConfirmDialog,
  DeleteSubnetDialog,
  DeleteBlockerDialog,
} from "./networks-detail-dialogs";

/* ================================ screen ================================== */

function NetworksDetailScreen({
  view,
  toggles,
  onBack,
  onOpenServer,
  onOpenRouter,
  onRetry,
  retry,
  sectionStates,
  actions,
}: {
  view: NetworkDetailView;
  toggles: Toggles;
  onBack: () => void;
  /** Row remediation in the delete pre-flight — opens the blocking instance. */
  onOpenServer: (id: string) => void;
  /** Row remediation in the delete pre-flight — opens the blocking router. */
  onOpenRouter: (id: string) => void;
  onRetry?: () => void;
  /** Per-section retry; each section refetches only the read that failed, never the whole
   *  detail query. */
  retry?: { subnets: () => void; ports: () => void; dhcp: () => void };
  sectionStates?: SectionStateMap;
  actions: ReturnType<typeof useNetworkDetailActions>;
}) {
  const { blocked, admin, pageState, session } = toggles;
  const [dialog, setDialog] = React.useState<OpenDialog>(null);
  const [openSections, setOpenSections] = React.useState<string[]>(["overview"]);

  const status = view.status;
  const isProgress = status === "BUILD";
  const isError = status === "ERROR";
  // Admin state is part of the header verdict: a network switched off stays ACTIVE in
  // Neutron, so the status alone would read a healthy green while the Overview's Admin State
  // says Disabled.
  const sMeta = resolveNetworkStatus(status, view.adminStateUp);

  type GateKey = "edit" | "addsubnet" | "delete";
  type Gate = { ok: boolean; reason: string; ownershipLocked?: boolean; lockReason?: LockReasonKey };
  // `shared` alone can't tell "my project shared this outward" (still fully
  // editable) from "another project shared this to me" (read-only) —
  // `networkEditGate` uses `project` to make that call. Composed into every
  // gate key here so the header Edit network/Add subnet/Delete buttons AND
  // the Tags/Description DetailFields (both reuse `gate("edit")`) are covered
  // by one check.
  const ownership = networkEditGate(view, session);
  const gate = (key: GateKey): Gate => {
    if (isProgress) return { ok: false, reason: "Wait for the network to finish building" };
    if (!ownership.editable) {
      return {
        ok: false,
        reason: LOCK_REASON[ownership.lockReason ?? "not-owned"],
        ownershipLocked: true,
        lockReason: ownership.lockReason,
      };
    }
    switch (key) {
      case "edit": return { ok: !isError, reason: "Editing is unavailable while the network is in error" };
      case "addsubnet": return { ok: !isError, reason: "Add subnet is unavailable while the network is in error" };
      case "delete": return { ok: true, reason: "" };
      default: return { ok: true, reason: "" };
    }
  };

  const onDelete = () => {
    if (view.blockerPorts.length > 0) setDialog({ kind: "blocker" });
    else setDialog({ kind: "confirmDelete" });
  };

  const actBtn = (label: string, icon: React.ReactNode, key: GateKey, onClick: () => void, danger?: boolean) => {
    const g = gate(key);
    const disabled = blocked || !g.ok;
    const title = blocked ? undefined : g.ownershipLocked ? undefined : g.ok ? undefined : g.reason;
    const btn = (
      <ReasonTooltip reason={title}>
        <Button
          variant={danger ? "danger" : "outline"}
          size="sm"
          aria-disabled={disabled || undefined}
          iconLeft={icon}
          iconRight={disabled && blocked ? <Glyph name="clock" size={13} strokeWidth={1.7} /> : undefined}
          className={disabled ? cn("cursor-not-allowed opacity-50", danger ? "hover:bg-[var(--color-danger)]" : "hover:bg-transparent") : undefined}
          onClick={(e) => { if (disabled) { e.preventDefault(); return; } onClick(); }}
        >
          {label}
        </Button>
      </ReasonTooltip>
    );
    // An ownership-locked action is shown plain-disabled — no lock glyph.
    return btn;
  };

  /* ---- per-section read state ----
     Driven ONLY by the independent sub-resource reads (subnets / ports /
     dhcp-agents). A failed PRIMARY network read is pageState "error" and renders
     the full-page error below — it never masquerades as a per-section failure. */
  const secState = (id: string): SectionReadState =>
    sectionStates?.[id] ?? "ready";
  // SectionState.onRetry is required; onRetry is only optional at the props
  // boundary because the loading/not-found/error page states never render a
  // section. A no-op fallback keeps the type honest without changing behavior.
  const doRetry = onRetry ?? (() => {});

  /* ---- overview ---- */
  const editGate = gate("edit");
  const overview = (
    <SectionState state={pageState === "error" ? "error" : "ready"} label="overview" onRetry={doRetry}>
      <div className={styles.overviewGrid}>
        {/* Row 1 — Admin State · Port Security · Subnets; Row 2 — Created · Updated · MTU;
            Row 3 — Availability Zone · Tags · Description. Project is admin-only and
            appended last so the standard three stay on one row in both roles. */}
        <DetailField label="Admin State"><ValueBoolean value={view.adminStateUp} /></DetailField>
        {/* A read-only boolean attribute reads Enabled/Disabled, not Yes/No. */}
        <DetailField label="Port Security"><ValueBoolean value={view.portSecurity} labels={{ on: "Enabled", off: "Disabled" }} /></DetailField>
        <DetailField label="Subnets"><ValueCount value={view.subnetsCount} /></DetailField>
        <DetailField label="Created"><ValueDateTime value={view.created} /></DetailField>
        <DetailField label="Updated"><ValueDateTime value={view.updated} /></DetailField>
        <DetailField label="MTU"><ValueMono value={view.mtu} /></DetailField>
        <DetailField label={view.az.includes(",") ? "Availability Zones" : "Availability Zone"}>
          <ValueAZ zones={view.az} />
        </DetailField>
        <DetailField label="Tags" editLabel="tags" blocked={blocked} editDisabled={!editGate.ok} editTitle={editGate.ok ? undefined : editGate.reason} onEdit={editGate.ok ? () => setDialog({ kind: "tags" }) : undefined}>
          <ValueTags tags={view.tags} />
        </DetailField>
        <DetailField label="Description" editLabel="description" blocked={blocked} editDisabled={!editGate.ok} editTitle={editGate.ok ? undefined : editGate.reason} onEdit={editGate.ok ? () => setDialog({ kind: "editnet" }) : undefined}>
          <ValueText value={view.description} />
        </DetailField>
        {admin ? (
          <DetailField label="Project">
            <ValueProject name={view.project.name} id={view.project.id} />
          </DetailField>
        ) : null}
      </div>
    </SectionState>
  );

  /* ---- subnets (WITH row actions) ---- */
  const subnetColumns: SubColumn<NetworkSubnetRow>[] = [
    // A subnet has no per-id detail route (subnets stay out of primary navigation) — its Name
    // is a present-but-unroutable resource identity, the shared ResourceLink no-href branch.
    { key: "name", header: "Name", preset: "primaryName", cell: (r) => <ResourceLink name={r.name} /> },
    { key: "cidr", header: "CIDR", font: "mono", preset: "cidr", cell: (r) => r.cidr },
    { key: "ip", header: "IP", font: "body", preset: "ipVersion", cell: (r) => r.ipVersion },
    { key: "gateway", header: "Gateway", font: "mono", preset: "ip", cell: (r) => r.gateway },
    { key: "dhcp", header: "DHCP", preset: "boolean", cell: (r) => <StatusPill state={r.dhcp ? "active" : "down"} /> },
    { key: "dns", header: "DNS", font: "mono", preset: "text", cell: (r) => <span title={r.dns}>{r.dns}</span> },
  ];
  const addSubnetGate = gate("addsubnet");
  const subnets = (
    <SectionState state={secState("subnets")} label="subnets" onRetry={retry?.subnets ?? doRetry} columns={subnetColumns} actionCount={2}>
      <SubResourceTable
        tableId="networks:subnets"
        rows={view.subnets}
        columns={subnetColumns}
        empty="No subnets yet: instances on this network can’t get IPs."
        emptyAction={
          <Button variant="outline" size="sm" disabled={blocked || !addSubnetGate.ok} iconLeft={<Glyph name="plus" size={14} strokeWidth={1.7} />} onClick={() => setDialog({ kind: "addsubnet" })}>
            Add subnet
          </Button>
        }
        rowActions={(r) => (
          <span className="inline-flex gap-[var(--space-1)]">
            {/* A sub-resource row's destructive/edit action names its noun as well as the
                row: "Verb {noun} {name}". */}
            <IconButton size="sm" variant="ghost" disabled={blocked} label={`Edit subnet ${r.name}`} onClick={() => setDialog({ kind: "editsubnet", row: r })}>
              <Glyph name="pencil" size={16} strokeWidth={1.8} />
            </IconButton>
            <IconButton size="sm" variant="ghost" disabled={blocked} label={`Delete subnet ${r.name}`} tone="danger" onClick={() => setDialog({ kind: "delsubnet", row: r })}>
              <Glyph name="trash" size={16} strokeWidth={1.8} />
            </IconButton>
          </span>
        )}
      />
    </SectionState>
  );

  /* ---- ports (READ-ONLY) ---- */
  const portColumns: SubColumn<NetworkPortRow>[] = [
    { key: "ip", header: "Fixed IP", font: "mono", preset: "ip", cell: (r) => r.ip },
    { key: "mac", header: "MAC", font: "mono", preset: "mac", cell: (r) => r.mac },
    { key: "status", header: "Status", preset: "status", cell: (r) => <StatusPill state={r.status} /> },
    {
      key: "owner",
      header: "Device Owner",
      preset: "text",
      cell: (r) => <OwnerCell row={r} />,
    },
    {
      key: "device",
      header: "Attached Device",
      preset: "text",
      cell: (r) => <DeviceCell row={r} />,
    },
    // A port on a port-security-disabled network holds no security groups and gets no
    // anti-spoofing. Without this column its Security groups cell reads "—", which is
    // indistinguishable from "none chosen yet".
    {
      key: "psec",
      header: "Port Security",
      preset: "boolean",
      cell: (r) =>
        r.portSecurity === null ? (
          <ValueText value="" />
        ) : (
          <ValueBoolean value={r.portSecurity} />
        ),
    },
    {
      key: "sg",
      header: "Security Groups",
      preset: "text",
      isPrimary: true,
      cell: (r) => <SgLinksCell row={r} />,
    },
  ];
  const ports = (
    <SectionState state={secState("ports")} label="ports" onRetry={retry?.ports ?? doRetry} columns={portColumns}>
      <SubResourceTable tableId="networks:ports" rows={view.ports} columns={portColumns} empty="No ports on this network." />
    </SectionState>
  );

  /* ---- DHCP agents (admin only) ---- */
  const agentColumns: SubColumn<NetworkDhcpAgentRow>[] = [
    { key: "host", header: "Agent Host", font: "mono-strong", preset: "primaryName", cell: (r) => r.host },
    { key: "alive", header: "Alive", preset: "boolean", cell: (r) => <StatusPill state={r.alive ? "active" : "error"} /> },
    // admin_state_up is operator-set, so it is never a status dot. `alive` above keeps its
    // StatusPill because the backend changes it on its own.
    { key: "admin", header: "Admin State", preset: "boolean", cell: (r) => <ValueBoolean value={r.adminUp} /> },
  ];
  const dhcpAgents = (
    <SectionState state={secState("dhcp")} label="DHCP agents" onRetry={retry?.dhcp ?? doRetry} columns={agentColumns}>
      <div>
        <div className={nstyles.agentNote}>
          <span className={nstyles.agentNoteIcon}><Glyph name="info" size={15} strokeWidth={1.7} /></span>
          Admin only: the DHCP agents currently serving this network.
        </div>
        <SubResourceTable tableId="networks:dhcp-agents" rows={view.dhcpAgents} columns={agentColumns} empty="No DHCP agents bound." />
      </div>
    </SectionState>
  );

  // Identity-header network-type chip: the network type lives as a header Badge beside
  // Shared/External, never as an Overview field. Rendered only when a real provider type is
  // present ("—" is the never-fabricate sentinel); carries the full "vxlan · seg 1042" value,
  // mono.
  const netTypeChip = view.networkType && view.networkType !== "—" ? view.networkType : "";

  // Accordion meta-count is suppressed until the owning section is "ready" (via
  // the shared `readyMeta` gate) so a loading/errored section never shows a
  // stale or zero count.
  // The Overview section's meta slot is empty: the network's scope/provider type lives in the
  // header badges and its error state in the header status chip + fault panel.
  const sections: DetailSection[] = [
    { id: "overview", label: "Overview", icon: <Glyph name="grid" size={18} strokeWidth={1.6} />, meta: "", body: overview },
    { id: "subnets", label: "Subnets", icon: <NetGlyph name="layers" size={18} strokeWidth={1.6} />, meta: readyMeta(secState("subnets"), view.subnets.length), body: subnets },
    { id: "ports", label: "Ports", icon: <NetGlyph name="ports" size={18} strokeWidth={1.6} />, meta: readyMeta(secState("ports"), view.ports.length), body: ports },
  ];
  if (admin) sections.push({ id: "dhcp", label: "DHCP Agents", icon: <NetGlyph name="server" size={18} strokeWidth={1.6} />, meta: readyMeta(secState("dhcp"), `${view.dhcpAgents.length} · admin`), body: dhcpAgents });

  const faultPanel = isError ? (
    <div className={styles.fault}>
      <div className={styles.faultHead}>
        <span className={styles.faultIcon}><Glyph name="alertState" size={19} strokeWidth={1.8} /></span>
        <span className={styles.faultTitle}>Network error</span>
      </div>
      <div className={styles.faultMsg}>
        This network is in an error state. A provisioning step (DHCP agent binding or segment allocation) failed. Inspect the Ports section, then retry or recreate the network.
      </div>
    </div>
  ) : null;

  const backButton = (
    <DetailBackLink label="Back to Networks" onClick={onBack} />
  );

  if (pageState === "loading") {
    // The skeleton's spec grid is 9 rows / 3 columns, not the shared default 8/4, to match the
    // loaded Overview.
    return <div className={styles.container}>{backButton}<DetailSkeleton specRows={9} columns={3} sections={2} /></div>;
  }
  if (pageState === "not-found") {
    return (
      <div className={styles.container}>
        {backButton}
        <DetailNotFound
          title="Network not found"
          body="No network with this ID exists in the current project. It may have been deleted, or you may be in the wrong project or region."
          backLabel="Back to Networks"
          onBack={onBack}
        />
      </div>
    );
  }
  if (pageState === "error") {
    // PRIMARY read failed — render a full-page error, never the fabricated
    // identity chrome (blank name, default "Active" chip, enabled destructive
    // actions). No network object exists, so there is nothing to act on.
    return (
      <div className={styles.container}>
        {backButton}
        <DetailLoadError
          title="Couldn’t load this network"
          body="The network service did not answer. Nothing was changed — retry, and if it keeps failing check the service status."
          backLabel="Back to Networks"
          onRetry={onRetry!}
          onBack={onBack}
        />
      </div>
    );
  }

  return (
    <div className={styles.container}>
      {backButton}

      <DetailHeader
        icon={<Glyph name="net" size={26} strokeWidth={1.6} />}
        title={view.name}
        statusKind={sMeta.kind}
        statusLabel={sMeta.label}
        id={view.id}
        idNoun="network"
        badges={
          (view.shared || view.external || netTypeChip) ? (
            <>
              {view.shared ? <Badge tone="neutral" size="sm">Shared</Badge> : null}
              {view.external ? <Badge tone="neutral" size="sm">External</Badge> : null}
              {netTypeChip ? (
                <Badge tone="neutral" mono size="sm">{netTypeChip}</Badge>
              ) : null}
            </>
          ) : undefined
        }
        actions={
          <div className={styles.actionBar}>
            <div className={styles.actionRow}>
              <div className={styles.primaryCluster}>
                {actBtn("Edit network", <Glyph name="pencil" size={16} strokeWidth={1.7} />, "edit", () => setDialog({ kind: "editnet" }))}
                {actBtn("Add subnet", <Glyph name="plus" size={16} strokeWidth={1.7} />, "addsubnet", () => setDialog({ kind: "addsubnet" }))}
              </div>
              <span className={styles.actionDivider} aria-hidden="true" />
              {actBtn("Delete", <Glyph name="trash" size={16} strokeWidth={1.7} />, "delete", onDelete, true)}
            </div>
          </div>
        }
      />

      {faultPanel}

      <DetailSections sections={sections} open={openSections} onOpenChange={setOpenSections} />

      {/* ----- dialogs (submit through the Neutron mutations in `actions`) ----- */}
      <EditNetworkDialog
        view={view}
        admin={admin}
        open={dialog?.kind === "editnet"}
        onClose={() => setDialog(null)}
        onSubmit={(values: EditNetworkValues) => actions.editNetwork(values)}
      />
      <EditTagsDialog
        tags={view.tags}
        open={dialog?.kind === "tags"}
        onClose={() => setDialog(null)}
        onSubmit={(tags) => actions.editTags(tags)}
      />
      <SubnetDialog
        mode="add"
        open={dialog?.kind === "addsubnet"}
        onClose={() => setDialog(null)}
        // Close on SUCCESS only. Neutron can still reject things the dialog cannot know about
        // (an overlapping CIDR, most often); closing optimistically would discard every field
        // the user typed. The toast owns the result; the rejection is swallowed here because
        // it has already been reported.
        onSubmit={(v) => {
          void actions
            .addSubnet({
              name: v.name,
              ip_version: v.ipVersion === "6" ? 6 : 4,
              cidr: v.cidr,
              gateway_ip: v.gateway,
              enable_dhcp: v.dhcp,
              dns: v.dns,
              allocationPools: v.allocationPools,
              hostRoutes: v.hostRoutes,
            } satisfies AddSubnetValues)
            .then(() => setDialog(null))
            .catch(() => {});
        }}
      />
      {dialog?.kind === "editsubnet" ? (
        <SubnetDialog
          key={dialog.row.id}
          mode="edit"
          row={dialog.row}
          open
          onClose={() => setDialog(null)}
          // Close on success only; see the Add dialog above.
          onSubmit={(v) => {
            void actions
              .editSubnet({
                id: v.id ?? "",
                name: v.name,
                gateway_ip: v.gateway,
                enable_dhcp: v.dhcp,
                dns: v.dns,
                allocationPools: v.allocationPools,
                hostRoutes: v.hostRoutes,
              } satisfies EditSubnetValues)
              .then(() => setDialog(null))
              .catch(() => {});
          }}
        />
      ) : null}
      <DeleteConfirmDialog
        view={view}
        open={dialog?.kind === "confirmDelete"}
        onClose={() => setDialog(null)}
        onConfirm={() => { void actions.deleteNetwork(); }}
      />
      <DeleteSubnetDialog
        row={dialog?.kind === "delsubnet" ? dialog.row : null}
        open={dialog?.kind === "delsubnet"}
        onClose={() => setDialog(null)}
        onConfirm={() => {
          if (dialog?.kind === "delsubnet") {
            actions.deleteSubnet({ id: dialog.row.id, name: dialog.row.name });
          }
        }}
      />
      <DeleteBlockerDialog
        view={view}
        open={dialog?.kind === "blocker"}
        onClose={() => setDialog(null)}
        onOpenDevice={(deviceId) => { setDialog(null); onOpenServer(deviceId); }}
        onOpenRouter={(routerId) => { setDialog(null); onOpenRouter(routerId); }}
        onViewPorts={() => setDialog(null)}
      />
    </div>
  );
}


/* -------------------------------- wrapper --------------------------------- */

export function NetworksDetailClient() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const id = params.id ?? "";

  const { session, resolved } = useAuthenticatedSession();


  // ROLE GATING: the Keystone role signal (persisted in the session snapshot). `admin`
  // reveals Shared/External, Network type, Project, and the DHCP-agents section — and gates
  // the admin-only DHCP-agents read.
  const admin = isAdminRoles(session?.roles);

  const { view, pageState, sectionStates, refetch, retry } = useNetworkDetail(id, { admin });
  const activeView = view ?? emptyView(id);
  const actions = useNetworkDetailActions(activeView);

  if (!resolved || !session) return null;

  return (
    <ConsoleShell session={session} active="networks">
      <NetworksDetailScreen
        view={activeView}
        toggles={{ blocked: false, admin, pageState, session: deriveEditGateSession(session) }}
        sectionStates={sectionStates}
        onRetry={refetch}
        retry={retry}
        onBack={() => router.push("/networks")}
        onOpenServer={(id) => router.push(`/servers/${id}`)}
        onOpenRouter={(id) => router.push(`/routers/${id}`)}
        actions={actions}
      />
    </ConsoleShell>
  );
}
