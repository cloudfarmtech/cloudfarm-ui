"use client";

/**
 * PortsDetailClient.tsx — Port (Neutron) detail screen (`/ports/[id]`).
 *
 * A status-chip-only header + an ATTACHMENT-aware action bar (primary cluster +
 * a "More" overflow menu, placement from `portActionSet`), over four accordion
 * sections — Overview (one merged grid), Fixed IPs, Security Groups (collapsible
 * chips → per-group rule tables via `useSgRules`), and Address pairs (one noun,
 * "address pair", across the add form, remove confirm and section label).
 *
 * The direct-Neutron read (`usePortDetail`) drives pageState; every dialog
 * (Edit, Add/remove fixed IP, Add/remove address pair, Edit tags, Delete, Detach)
 * submits to a TRACKED toast mutation via `usePortDetailActions`. The raw
 * `device_owner`/`device_id` tokens are NEVER rendered — `portEditGate` +
 * `attachmentOf` translate them.
 *
 * GATING: gated controls render plain-disabled with the reason in `title` — no
 * lock glyph. Primary disabled buttons carry the full edit-gate reason; the More
 * overflow items carry the short menu reason (`portActionShortReason`). The
 * Overview has no AZ / vNIC / DNS slot.
 */

import * as React from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";

import { useAuthenticatedSession } from "@/hooks/use-authenticated-session";
import { isAdminRoles } from "@/lib/auth";
import { usePortDetail, type PortSubnetOption } from "@/hooks/use-port-detail";
import { usePortDetailActions } from "@/hooks/use-port-detail-actions";
import { useSgRules } from "@/hooks/use-sg-rules";
import { ConsoleShell } from "@/components/console/ConsoleShell";
import { Button, buttonVariants } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { DetailHeader } from "@/components/patterns/DetailHeader";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { SubResourceTable, type SubColumn } from "@/components/patterns/SubResourceTable";
import { SectionState } from "@/components/patterns/SectionState";
import { ResourceLink } from "@/components/patterns/cells";
import { MissDash } from "@/components/patterns/ValueCell";
import { ConfirmDialog } from "@/components/patterns/ConfirmDialog";
import { VERBS } from "@/lib/notifications";
import { Glyph, NetGlyph, WaypointsIcon, FirewallIcon, type GlyphName, type NetGlyphName } from "@/components/icons";
import { cn } from "@/lib/utils";

import { PortStatusCell } from "@/app/[type]/_components/port-cells";
import {
  attachmentOf,
  portDisplayName,
  type PortDetailView,
  type PortFixedIp,
  type PortAddressPair,
} from "@/app/[type]/_components/_lib/port-model";
import { portEditGate } from "@/app/[type]/_components/_lib/port-edit-gate";
import { deriveEditGateSession } from "@/app/[type]/_components/_lib/list-adapter";

import { DetailField } from "./detail-field";
import {
  ValueAddress,
  ValueBoolean,
  ValueDateTime,
  ValueLink,
  ValueProject,
  ValueTags,
  ValueText,
} from "@/components/patterns/ValueCell";
import { EditTagsDialog } from "./EditTagsDialog";
import { EditPortDialog } from "./EditPortDialog";
import { AddFixedIpDialog } from "./AddFixedIpDialog";
import { AddAllowedPairDialog } from "./AddAllowedPairDialog";
import { PortSecurityGroups } from "./PortSecurityGroups";
import { portActionSet, portActionShortReason, type PortActionKey } from "./port-action-set";
import { DetailBackLink, DetailSkeleton, DetailNotFound, DetailLoadError, DetailSections, type DetailSection } from "./detail-chrome";
import styles from "../resource-detail.module.css";

/* ================================ screen ================================== */

type OpenDialog =
  | { kind: "edit" }
  | { kind: "tags" }
  | { kind: "delete" }
  | { kind: "detach" }
  | { kind: "addfixedip" }
  | { kind: "removefixedip"; row: PortFixedIp }
  | { kind: "addpair" }
  | { kind: "removepair"; row: PortAddressPair }
  | null;

/** Why a Detach / "Go to …" control is dead when the owner is out of reach. One
 *  string, shown on every control that would otherwise call or navigate to it. */
const OWNER_UNREADABLE_REASON =
  "The resource this port is attached to isn’t visible in this project, so it can’t be opened or detached here.";

interface ActionDesc {
  label: string;
  glyphName?: GlyphName;
  netGlyph?: NetGlyphName;
  enabled: boolean;
  danger?: boolean;
  href?: string;
  onClick?: () => void;
  /** Overrides the edit-gate reason shown when disabled. */
  disabledReason?: string;
}

function PortsDetailScreen({
  view,
  ownerName,
  ownerVisible,
  subnets,
  pageState,
  session,
  admin,
  onBack,
  onRetry,
  actions,
}: {
  view: PortDetailView;
  ownerName?: string;
  /** False when the port's owning instance/router cannot be read here. */
  ownerVisible?: boolean;
  subnets: PortSubnetOption[];
  pageState: "loading" | "not-found" | "error" | "ready";
  session: ReturnType<typeof deriveEditGateSession>;
  /** Role-gated: the Project field is admin-only. */
  admin: boolean;
  onBack: () => void;
  onRetry: () => void;
  actions: ReturnType<typeof usePortDetailActions>;
}) {
  const [dialog, setDialog] = React.useState<OpenDialog>(null);
  const [openSections, setOpenSections] = React.useState<string[]>(["overview"]);

  const gate = portEditGate(
    { deviceOwner: view.deviceOwner, deviceId: view.deviceId, projectId: view.projectId },
    session,
  );
  const cls = gate.attachmentClass;
  const portSecurity = view.portSecurityEnabled;
  const isDown = (view.status ?? "").toUpperCase() === "DOWN";

  // Security Groups section: a SEPARATE Neutron read per attached group.
  const sgRules = useSgRules(view.securityGroups, pageState === "ready", "ports");

  const backButton = (
    <DetailBackLink label="Back to Ports" onClick={onBack} />
  );

  if (pageState === "loading") {
    // A 3-column, 6-field spec grid and TWO section placeholders — not the real
    // 4-accordion count.
    return (
      <div className={styles.container}>
        {backButton}
        <DetailSkeleton specRows={6} columns={3} sections={2} withNarrowLine={false} />
      </div>
    );
  }
  if (pageState === "not-found") {
    return (
      <div className={styles.container}>
        {backButton}
        <DetailNotFound
          title="Port not found"
          body="No port with this ID exists in the current project. It may have been deleted, or you may be in the wrong project or region."
          backLabel="Back to Ports"
          onBack={onBack}
        />
      </div>
    );
  }
  if (pageState === "error") {
    return (
      <div className={styles.container}>
        {backButton}
        <DetailLoadError
          title="Couldn’t load this port"
          body="The network service did not answer. Nothing was changed — retry, and if it keeps failing check the service status."
          backLabel="Back to Ports"
          onRetry={onRetry}
          onBack={onBack}
        />
      </div>
    );
  }

  const title = portDisplayName(view.name, view.id);

  /* -------------------------------- overview ------------------------------- */
  // Attachment is a VALUE slot, so it renders through the ValueCell family
  // (`ValueLink` when the owner is navigable, `ValueText` for a translated
  // system/unattached label) — never the sub-table cross-link renderer. The raw
  // `device_owner` token is translated by `attachmentOf`.
  const attachment = attachmentOf(view.deviceOwner, view.deviceId, view.serverName);
  // An owner this project cannot READ gets no link: the target renders
  // "Instance not found", which is a dead end dressed as navigation. The
  // translated label still names what the port is attached to — only the anchor
  // is withheld.
  const ownerUnreadable = ownerVisible === false;
  const attachmentHref =
    attachment.link && !ownerUnreadable
      ? attachment.link.type === "instance"
        ? `/servers/${attachment.link.id}`
        : `/routers/${attachment.link.id}`
      : undefined;
  const attachmentTitle = attachment.link
    ? attachment.link.type === "instance"
      ? `Open instance ${view.serverName ?? ""}`.trim()
      : `Open router ${ownerName ?? ""}`.trim()
    : undefined;
  // The field LABEL is "Attached to", so the INSTANCE value is the bare target —
  // otherwise the slot reads "Attached to | Attached to web-01". `attachmentOf`
  // keeps its full sentence because the LIST column is headed "Attachment", where
  // "Attached to an instance" is the correct reading — a render-site concern, not
  // a model one.
  //
  // Scoped to the INSTANCE and ROUTER classes. `Attached to ${serverName}` is a
  // relation-prefixed form; "Router interface"/"Router gateway" is a bare
  // CATEGORY word standing in for the router's identity — a named cross-link's
  // anchor is always the bare resource name, never a relation sentence or a
  // category word. The router's resolved name (`ownerName`, fetched off the same
  // `attachment.link` — see use-port-detail.ts) becomes the anchor text; the
  // category rides as a separate muted sibling, never inside the anchor.
  // "DHCP", "Unattached" and the system labels are untouched: they have no
  // separate name to promote, `attachment.label` already IS the whole identity.
  const attachmentValue =
    attachment.klass === "instance"
      ? view.serverName?.trim() || "an instance"
      : attachment.klass === "router"
        ? ownerName?.trim() || "a router"
        : attachment.label;

  // pageState's loading/not-found/error branches all return above (this
  // component never reaches here otherwise) — the slot exists on every
  // sub-section below so each renders like every other detail page's error-slot
  // form; state is always "ready".
  const overview = (
    <SectionState state="ready" label="overview" onRetry={onRetry}>
      <div className={styles.overviewGrid}>
        <DetailField label="Admin State"><ValueBoolean value={view.adminStateUp} /></DetailField>
        <DetailField label="Attached to">
          <div className="flex flex-col gap-[var(--space-1)]">
            <span className="inline-flex min-w-0 items-center gap-[var(--space-1)]">
              <ValueLink href={attachmentHref} value={attachmentValue} title={attachmentTitle} />
              {attachment.klass === "router" ? (
                <span className="text-[length:var(--fs-xs)] text-[var(--text-muted)] whitespace-nowrap">· {attachment.label}</span>
              ) : null}
            </span>
            {isDown && cls === "unattached" ? (
              <span className="text-[length:var(--fs-xs)] text-[var(--text-muted)]">Down is normal for an unattached port.</span>
            ) : null}
          </div>
        </DetailField>
        <DetailField label="Network">
          <ValueLink
            href={`/networks/${view.networkId}`}
            value={view.networkName || view.networkId}
            title={`Open network ${view.networkName || view.networkId}`}
          />
        </DetailField>
        <DetailField label="MAC Address">
          <ValueAddress value={view.macAddress} copyLabel="Copy MAC address" />
        </DetailField>
        <DetailField label="Created"><ValueDateTime value={view.createdAt} /></DetailField>
        <DetailField label="Updated"><ValueDateTime value={view.updatedAt} /></DetailField>
        {/* The owning project appears on every detail page, admin-only, right after
            Created/Updated and before Port Security. Neutron carries only the id —
            never a fabricated name. */}
        {admin ? (
          <DetailField label="Project">
            <ValueProject id={view.projectId} />
          </DetailField>
        ) : null}
        <DetailField label="Port Security"><ValueBoolean value={portSecurity} labels={{ on: "Enabled", off: "Disabled" }} /></DetailField>
        <DetailField
          label="Tags"
          editLabel="tags"
          editDisabled={!gate.editable}
          editTitle={gate.editable ? undefined : gate.reason}
          onEdit={() => setDialog({ kind: "tags" })}
        >
          <ValueTags tags={view.tags} />
        </DetailField>
        <DetailField
          label="Description"
          editLabel="description"
          editDisabled={!gate.editable}
          editTitle={gate.editable ? undefined : gate.reason}
          onEdit={() => setDialog({ kind: "edit" })}
        >
          <ValueText value={view.description?.trim()} />
        </DetailField>
      </div>
    </SectionState>
  );

  /* -------------------------------- fixed IPs ------------------------------ */
  // Add fixed IP lives ONLY in the header/More action bar (descFor "addFixedIp"),
  // with no in-section Add, unlike Address pairs below, which keeps a persistent
  // Add in the empty state and under the populated table. The asymmetry is
  // deliberate — see e2e/ports-detail.spec.ts for the same distinction.
  const fixedIpColumns: SubColumn<PortFixedIp>[] = [
    { key: "ip", header: "IP Address", font: "mono", preset: "ip", cell: (r) => r.ip },
    {
      key: "subnet",
      header: "Subnet",
      preset: "text",
      isPrimary: true,
      // Subnets have no detail route in this console, so a present name/id renders
      // as plain strong text (unlinked), never a fake href — the network in
      // Overview is the link. A genuinely absent subnet (no name AND no id) gets
      // the muted em-dash instead, matching the other absent-value cells here.
      // The subnet ID rides in `title`, not in a column of its own: two subnets
      // can share a name, and the section otherwise gives no way to tell which
      // one an address came from.
      cell: (r) =>
        r.subnetName || r.subnetId ? (
          <span title={r.subnetId || undefined}>
            <ResourceLink name={r.subnetName || r.subnetId} />
          </span>
        ) : (
          <MissDash dense />
        ),
    },
  ];
  const fixedIps = (
    <SectionState state="ready" label="fixed IPs" onRetry={onRetry}>
      <SubResourceTable
        tableId="ports:fixed-ips"
        actionCount={1}
        rows={view.fixedIps}
        columns={fixedIpColumns}
        empty="No fixed IPs: this port holds no addresses."
        rowActions={(r) => (
          <ReasonTooltip reason={gate.editable ? undefined : gate.reason}>
            <IconButton
              size="sm"
              variant="ghost"
              label={`Remove fixed IP ${r.ip}`}
              disabled={!gate.editable}
              tone="danger"
              onClick={() => setDialog({ kind: "removefixedip", row: r })}
            >
              <Glyph name="trash" size={16} strokeWidth={1.8} />
            </IconButton>
          </ReasonTooltip>
        )}
      />
    </SectionState>
  );

  /* ---------------------------- security groups ---------------------------- */
  const securityGroups = (
    <PortSecurityGroups
      sections={sgRules.sections}
      phase={sgRules.phase}
      unreadable={sgRules.unreadable}
      onRetry={sgRules.retry}
      systemManaged={gate.systemManaged}
    />
  );

  /* ----------------------------- address pairs ----------------------------- */
  const addPairDisabledReason = !portSecurity
    ? "Turn on port security to add address pairs."
    : gate.editable
      ? undefined
      : gate.reason;
  const addPairBtn = (
    <ReasonTooltip reason={addPairDisabledReason}>
      <Button
        variant="outline"
        size="sm"
        disabled={!portSecurity || !gate.editable}
        iconLeft={<Glyph name="plus" size={14} strokeWidth={1.7} />}
        onClick={() => setDialog({ kind: "addpair" })}
      >
        Add address pair
      </Button>
    </ReasonTooltip>
  );
  const pairColumns: SubColumn<PortAddressPair>[] = [
    { key: "ip", header: "IP Address", font: "mono", preset: "ip", cell: (r) => r.ip },
    { key: "mac", header: "MAC", font: "mono", preset: "mac", isPrimary: true, cell: (r) => r.mac },
  ];
  // Add belongs to the Address Pairs section alone, never the header/More action
  // bar: the empty-state emptyAction slot below, or this same button just under
  // the table once populated (a section-owned affordance below the table, not an
  // extra row inside the grid).
  const allowedPairs = (
    <SectionState state="ready" label="allowed address pairs" onRetry={onRetry}>
      <SubResourceTable
        tableId="ports:address-pairs"
        actionCount={1}
        rows={view.allowedAddressPairs}
        columns={pairColumns}
        empty="No address pairs."
        emptyAction={addPairBtn}
        rowActions={(r) => (
          <ReasonTooltip reason={gate.editable ? undefined : gate.reason}>
            <IconButton
              size="sm"
              variant="ghost"
              label={`Remove address pair ${r.ip}`}
              disabled={!gate.editable}
              tone="danger"
              onClick={() => setDialog({ kind: "removepair", row: r })}
            >
              <Glyph name="trash" size={16} strokeWidth={1.8} />
            </IconButton>
          </ReasonTooltip>
        )}
      />
      {view.allowedAddressPairs.length > 0 ? (
        <div className={styles.pairsAddRow}>{addPairBtn}</div>
      ) : null}
    </SectionState>
  );

  const sections: DetailSection[] = [
    { id: "overview", label: "Overview", icon: <Glyph name="grid" size={18} strokeWidth={1.6} />, meta: "", body: overview },
    { id: "fixedips", label: "Fixed IPs", icon: <NetGlyph name="ports" size={18} strokeWidth={1.6} />, meta: String(view.fixedIps.length), body: fixedIps },
    // SG section uses the plain SG entity glyph (Lucide Shield / FirewallIcon) —
    // NOT `Glyph name="shield"`, which is shield-check, the floating-IP concept
    // glyph. One glyph per concept (CONTRIBUTING.md, "Icons and tokens").
    { id: "security", label: "Security Groups", icon: <FirewallIcon size={18} strokeWidth={1.6} />, meta: String(view.securityGroups.length), body: securityGroups },
    { id: "pairs", label: "Address Pairs", icon: <WaypointsIcon size={18} strokeWidth={1.6} />, meta: String(view.allowedAddressPairs.length), body: allowedPairs },
  ];

  /* -------------------------------- actions -------------------------------- */
  const set = portActionSet(cls);
  const shortReason = portActionShortReason(cls) || gate.reason;
  const descFor = (key: PortActionKey): ActionDesc => {
    switch (key) {
      case "edit":
        return { label: "Edit", glyphName: "pencil", enabled: gate.editable, onClick: () => setDialog({ kind: "edit" }) };
      case "addFixedIp":
        return { label: "Add fixed IP", glyphName: "plus", enabled: gate.editable, onClick: () => setDialog({ kind: "addfixedip" }) };
      case "delete":
        return { label: "Delete", glyphName: "trash", danger: true, enabled: gate.editable, onClick: () => setDialog({ kind: "delete" }) };
      case "detach":
        return {
          label: "Detach",
          glyphName: "unplug",
          danger: true,
          // Detaching goes to Nova against `deviceId`. When that instance is not
          // readable here (a Trove- or Octavia-managed server lives in a service
          // project), the call can only fail — and the button reads as though a
          // managed workload's interface were ours to pull.
          enabled: !ownerUnreadable,
          disabledReason: OWNER_UNREADABLE_REASON,
          onClick: () => setDialog({ kind: "detach" }),
        };
      case "goInstance":
        return ownerUnreadable
          ? { label: "Go to instance", glyphName: "vm", enabled: false, disabledReason: OWNER_UNREADABLE_REASON }
          : { label: "Go to instance", glyphName: "vm", enabled: true, href: `/servers/${view.deviceId}` };
      case "goRouter":
        return ownerUnreadable
          ? { label: "Go to router", netGlyph: "router", enabled: false, disabledReason: OWNER_UNREADABLE_REASON }
          : { label: "Go to router", netGlyph: "router", enabled: true, href: `/routers/${view.deviceId}` };
    }
  };
  // No colour override: the destructive red rides on the row's own `danger` prop
  // and the glyph inherits it, so nothing here needs to tint an icon.
  const iconNode = (d: ActionDesc) =>
    d.netGlyph ? (
      <NetGlyph name={d.netGlyph} size={16} strokeWidth={1.7} />
    ) : (
      <Glyph name={d.glyphName as GlyphName} size={16} strokeWidth={1.7} />
    );

  const primaryButtons = set.primary.map((key) => {
    const d = descFor(key);
    if (d.href) {
      return (
        <Link key={key} href={d.href} className={cn(buttonVariants({ variant: "outline", size: "sm" }))}>
          {iconNode(d)}
          {d.label}
        </Link>
      );
    }
    return (
      <ReasonTooltip key={key} reason={d.enabled ? undefined : (d.disabledReason ?? gate.reason)}>
        <Button
          variant={d.danger ? "danger" : "outline"}
          size="sm"
          disabled={!d.enabled}
          iconLeft={iconNode(d)}
          onClick={d.onClick}
        >
          {d.label}
        </Button>
      </ReasonTooltip>
    );
  });

  const actionBar = (
    <div className={styles.actionBar}>
      <div className={styles.actionRow}>
        <div className={styles.primaryCluster}>{primaryButtons}</div>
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
            {set.more.map((key) => {
              const d = descFor(key);
              return (
                <DropdownMenuItem
                  key={key}
                  disabled={!d.enabled}
                  danger={d.danger}
                  icon={iconNode(d)}
                  onSelect={d.enabled ? d.onClick : undefined}
                >
                  {/* An overflow row always carries the SHORT reason, never an
                      action-specific one. The in-section Add button keeps its
                      specific port-security reason; a menu row is too narrow for a
                      full gate sentence. */}
                  <ReasonTooltip reason={d.enabled ? undefined : shortReason}>
                    <span className="flex-1">{d.label}</span>
                  </ReasonTooltip>
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );

  return (
    <div className={styles.container}>
      {backButton}

      <DetailHeader
        icon={<NetGlyph name="ports" size={26} strokeWidth={1.6} />}
        title={title}
        id={view.id}
        idNoun="port"
        statusSlot={<PortStatusCell status={view.status} size="md" />}
        actions={actionBar}
      />

      <DetailSections sections={sections} open={openSections} onOpenChange={setOpenSections} />

      {/* ------------------------------- dialogs ------------------------------ */}
      <EditPortDialog view={view} open={dialog?.kind === "edit"} onClose={() => setDialog(null)} onSubmit={(v) => actions.editPort(v)} />
      <EditTagsDialog tags={view.tags} open={dialog?.kind === "tags"} onClose={() => setDialog(null)} onSubmit={(tags) => actions.editTags(tags)} />
      <AddFixedIpDialog open={dialog?.kind === "addfixedip"} onClose={() => setDialog(null)} subnets={subnets} onSubmit={(row) => actions.addFixedIp(row)} />
      <AddAllowedPairDialog open={dialog?.kind === "addpair"} onClose={() => setDialog(null)} onSubmit={(row) => actions.addAddressPair(row)} />

      <ConfirmDialog
        open={dialog?.kind === "delete"}
        onOpenChange={(o) => { if (!o) setDialog(null); }}
        tone="destructive"
        verb={VERBS.delete}
        resourceType="port"
        targets={[{ id: view.id, name: title }]}
        gate
        consequence="This action cannot be undone."
        onConfirm={() => { void actions.deletePort(); }}
      />

      <ConfirmDialog
        open={dialog?.kind === "detach"}
        onOpenChange={(o) => { if (!o) setDialog(null); }}
        tone="destructive"
        verb={VERBS.detach}
        resourceType="port"
        targets={[{ id: view.id, name: title }]}
        consequence={`${ownerName || "The instance"} loses this network interface. The port stays and can be re-attached later.`}
        onConfirm={() => actions.detach()}
      />

      <ConfirmDialog
        open={dialog?.kind === "removefixedip"}
        onOpenChange={(o) => { if (!o) setDialog(null); }}
        tone="destructive"
        verb={VERBS.remove}
        resourceType="fixed IP"
        targets={dialog?.kind === "removefixedip" ? [{ id: dialog.row.ip, name: dialog.row.ip }] : []}
        consequence="Removing a fixed IP changes this port’s addressing and can drop connectivity on a live port."
        consequenceTone="warning"
        onConfirm={() => { if (dialog?.kind === "removefixedip") actions.removeFixedIp(dialog.row); }}
      />

      <ConfirmDialog
        open={dialog?.kind === "removepair"}
        onOpenChange={(o) => { if (!o) setDialog(null); }}
        tone="destructive"
        verb={VERBS.remove}
        resourceType="address pair"
        targets={dialog?.kind === "removepair" ? [{ id: dialog.row.ip, name: dialog.row.ip }] : []}
        onConfirm={() => { if (dialog?.kind === "removepair") actions.removeAddressPair(dialog.row); }}
      />
    </div>
  );
}

/* -------------------------------- wrapper --------------------------------- */

/** Minimal placeholder view used while the read is loading / errored — the
 *  screen renders its loading/not-found/error chrome from `pageState` and never
 *  surfaces these fields in those states. */
function emptyView(id: string): PortDetailView {
  return {
    id,
    name: "",
    networkId: "",
    fixedIps: [],
    status: "DOWN",
    adminStateUp: true,
    macAddress: "",
    deviceOwner: "",
    deviceId: "",
    securityGroups: [],
    portSecurityEnabled: true,
    tags: [],
    description: "",
    createdAt: "",
    updatedAt: "",
    allowedAddressPairs: [],
  };
}

export function PortsDetailClient() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const id = params.id ?? "";

  const { session, resolved } = useAuthenticatedSession();


  const { view, pageState, ownerName, ownerVisible, subnets, refetch } = usePortDetail(id);
  const activeView = view ?? emptyView(id);
  const actions = usePortDetailActions(activeView);

  if (!resolved || !session) return null;

  return (
    <ConsoleShell session={session} active="ports">
      <PortsDetailScreen
        view={activeView}
        ownerName={ownerName}
        ownerVisible={ownerVisible}
        subnets={subnets}
        pageState={pageState}
        session={deriveEditGateSession(session)}
        admin={isAdminRoles(session?.roles)}
        onBack={() => router.push("/ports")}
        onRetry={refetch}
        actions={actions}
      />
    </ConsoleShell>
  );
}
