"use client";

/**
 * FloatingIpsDetailClient.tsx — Floating IP (Neutron) detail screen
 * (`/floating-ips/[id]`).
 *
 * A full route, not a View dialog. The ViewDialog pattern is read-only by
 * contract ("it never gains an editable control"), and this surface carries
 * four mutations — Associate, Disassociate, Edit and Release — plus cross-links
 * to four other resources and a sub-resource section. It is also the target
 * every list identity link needs in order to mean anything, and the thing a
 * bookmarked address has to resolve to.
 *
 * Composition follows the sibling Neutron detail screens (`ports-detail` is the
 * closest): back link, `DetailHeader` with a status chip and an action bar
 * (primary cluster + "More"), then `DetailSections` over one merged Overview
 * grid and the gated Port forwardings table.
 *
 * The rule this screen is built around: a floating IP is IN USE when it holds a
 * port OR forwards ports. Neutron reports those independently — a forwarding-only
 * address comes back `port_id: null`, `status: ACTIVE` — and it refuses both
 * Associate and Release with a 409 while any forwarding exists. Every "free"
 * reading here goes through `isFloatingIpInUse`, never through `port_id`.
 */

import * as React from "react";
import { useParams, useRouter } from "next/navigation";

import { useAuthenticatedSession } from "@/hooks/use-authenticated-session";
import { isAdminRoles } from "@/lib/auth";
import {
  useFloatingIpDetail,
  useFipForwardingCandidates,
  useFipPortForwardings,
  useFloatingIpTakenFixedIps,
} from "@/hooks/use-floating-ip-detail";
import { useFloatingIpDetailActions } from "@/hooks/use-floating-ip-detail-actions";
import {
  useFipPortForwardingActions,
  PF_TYPE,
} from "@/hooks/use-fip-port-forwarding-actions";
import {
  useAssociableTargets,
  useFipPortForwardingCapability,
  useFipPortForwardingDescriptionCapability,
  useFipPortRangeCapability,
  useQosFipCapability,
  useQosPolicyPicker,
} from "@/hooks/use-floating-ips";
import { ConsoleShell } from "@/components/console/ConsoleShell";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/ui/icon-button";
import { toast } from "@/components/ui/toast";
import { DetailHeader } from "@/components/patterns/DetailHeader";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { SectionState } from "@/components/patterns/SectionState";
import { SubResourceTable, type SubColumn } from "@/components/patterns/SubResourceTable";
import { ConfirmDialog } from "@/components/patterns/ConfirmDialog";
import {
  MissDash,
  ValueAddress,
  ValueDateTime,
  ValueLink,
  ValueProject,
  ValueTags,
  ValueText,
} from "@/components/patterns/ValueCell";
import { opTitle, VERBS } from "@/lib/notifications";
import { LOCK_REASON, LOCK_REASON_SHORT } from "@/lib/notifications/copy";
import { Glyph, PublicIpIcon } from "@/components/icons";
import { cn } from "@/lib/utils";

import { FipStatusCell } from "@/app/[type]/_components/floating-ip-config";
import { FORWARDING_PORTS_LABEL } from "@/app/[type]/_components/_lib/fip-logic";
import { floatingIpEditGate } from "@/app/[type]/_components/_lib/floating-ip-edit-gate";
import { deriveEditGateSession } from "@/app/[type]/_components/_lib/list-adapter";
import {
  AssociateFloatingIpDialog,
  type AssociateValues,
} from "@/app/[type]/_components/AssociateFloatingIpDialog";
import {
  EditFloatingIpDialog,
  type EditValues,
} from "@/app/[type]/_components/EditFloatingIpDialog";

import { DetailField } from "./detail-field";
import { PortForwardingDialog } from "./PortForwardingDialog";
import { pfPairLabel } from "./port-forwarding-form";
import { EditTagsDialog } from "./EditTagsDialog";
import { EditFloatingIpDescriptionDialog } from "./EditFloatingIpDescriptionDialog";
import {
  DetailBackLink,
  DetailSkeleton,
  DetailNotFound,
  DetailLoadError,
  DetailSections,
  type DetailSection,
} from "./detail-chrome";
import {
  fipAssociateGate,
  fipDisassociateGate,
  fipReleaseGate,
  isFloatingIpInUse,
  releaseConsequence,
  withPortForwardingEvidence,
  type FipPortForwardingRow,
  type FloatingIpDetailView,
  type PageState,
} from "./floating-ips-detail-view";
import styles from "../resource-detail.module.css";

const BACK_LABEL = "Back to Floating IPs";
const LIST_ROUTE = "/floating-ips";

type OpenDialog =
  | "associate"
  | "disassociate"
  | "edit"
  | "description"
  | "tags"
  | "release"
  | null;

/** The Port Forwardings section's own three dialogs. `forward` creates; the
 *  other two act on the row they carry. */
type PfDialog =
  | { kind: "forward" }
  | { kind: "edit"; row: FipPortForwardingRow }
  /** `wasLast` is snapshotted at open, not read live: deleting the last
   *  forwarding has a different consequence from deleting one of several, and the
   *  sub-collection can refetch while the confirm is up. An operator must not be
   *  shown a different consequence from the one they opened. */
  | { kind: "delete"; row: FipPortForwardingRow; wasLast: boolean }
  | null;

/* ================================= screen ================================= */

interface ScreenProps {
  view: FloatingIpDetailView;
  pageState: PageState;
  admin: boolean;
  qosExt: boolean;
  qosPolicies: { names: string[]; idByName: Record<string, string> };
  portForwardings: ReturnType<typeof useFipPortForwardings>;
  /** False when the cloud has no `floating-ip-port-forwarding` extension — the
   *  section is then absent entirely, never an empty or disabled one. */
  portForwardingExt: boolean;
  /** `floating-ip-port-forwarding-port-ranges` — the Forward form's Mapping
   *  control and the whole range shape exist only with it. */
  pfRangeExt: boolean;
  /** `floating-ip-port-forwarding-description` — without it a forwarding has no
   *  such attribute and the field is not rendered. */
  pfDescriptionExt: boolean;
  pfActions: ReturnType<typeof useFipPortForwardingActions>;
  associable: ReturnType<typeof useAssociableTargets>;
  actions: ReturnType<typeof useFloatingIpDetailActions>;
  /** Cross-project ownership. `reason` is the full LOCK_REASON sentence for a
   *  button tooltip; `shortReason` the menu-row form. */
  editable: { enabled: boolean; reason?: string; shortReason?: string };
  onBack: () => void;
  onRetry: () => void;
}

export function FloatingIpsDetailScreen({
  view,
  pageState,
  admin,
  qosExt,
  qosPolicies,
  portForwardings,
  portForwardingExt,
  pfRangeExt,
  pfDescriptionExt,
  pfActions,
  associable,
  actions,
  editable,
  onBack,
  onRetry,
}: ScreenProps) {
  const [dialog, setDialog] = React.useState<OpenDialog>(null);
  // The port-forwarding dialogs carry their subject with them: two of the three
  // act on one row, and the row is what names it in the confirm and pre-fills
  // the form.
  const [pfDialog, setPfDialog] = React.useState<PfDialog>(null);
  const [openSections, setOpenSections] = React.useState<string[]>(["overview"]);

  const backButton = <DetailBackLink label={BACK_LABEL} onClick={onBack} />;

  if (pageState === "loading") {
    return (
      <div className={styles.container}>
        {backButton}
        {/* The generic resource-detail loading shape: a 3-column Overview grid
            over one section placeholder — matched to what this screen actually
            renders, not to a sibling's field count. */}
        <DetailSkeleton specRows={9} columns={3} sections={1} withNarrowLine={false} />
      </div>
    );
  }
  if (pageState === "not-found") {
    return (
      <div className={styles.container}>
        {backButton}
        <DetailNotFound
          title="Floating IP not found"
          body="No floating IP with this ID exists in the current project. It may have been released, or you may be in the wrong project or region."
          backLabel={BACK_LABEL}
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
          title="Couldn’t load this floating IP"
          body="The network service did not answer. Nothing was changed — retry, and if it keeps failing check the service status."
          backLabel={BACK_LABEL}
          onRetry={onRetry}
          onBack={onBack}
        />
      </div>
    );
  }

  const inUse = isFloatingIpInUse(view);
  const associateGate = fipAssociateGate(view, editable);
  const disassociateGate = fipDisassociateGate(view, editable);
  const releaseGate = fipReleaseGate(view, editable);

  /* -------------------------------- overview ------------------------------- */

  // "Associated with" must never read "free" for an address that is carrying
  // traffic through port forwarding. Three distinct renders, not one value with
  // a caveat: attached (named, linked where the target has a route), forwarding
  // only (named as such, the section below is the detail), and genuinely free.
  const attachedValue = view.attachment ? (
    <ValueLink
      href={view.attachment.instanceId ? `/servers/${view.attachment.instanceId}` : undefined}
      value={view.attachment.name}
      title={
        view.attachment.instanceId ? `Open instance ${view.attachment.name}` : undefined
      }
    />
  ) : view.hasPortForwardings ? (
    <ValueText value={FORWARDING_PORTS_LABEL} />
  ) : (
    <MissDash />
  );

  const overview = (
    <SectionState state="ready" label="overview" onRetry={onRetry}>
      <div className={styles.overviewGrid}>
        <DetailField label="Associated with">
          <div className="flex flex-col gap-[var(--space-1)]">
            {attachedValue}
            {!inUse && view.status === "DOWN" ? (
              <span className="text-[length:var(--fs-xs)] text-[var(--text-muted)]">
                Down is normal for a floating IP that isn’t attached.
              </span>
            ) : null}
          </div>
        </DetailField>
        {/* An address, so it renders mono with the copy affordance every address in
            the console carries — this is the private IP an operator pastes into a
            security-group rule or an SSH command. `ValueAddress` draws the dash on
            its own when unbound. */}
        <DetailField label="Fixed IP">
          <ValueAddress value={view.fixedIp} copyLabel="Copy fixed IP" />
        </DetailField>
        {/* A named cross-link and nothing else. No glyph: the label says what the
            target is and the value slot names it, as for the other relations on
            this page (Router, Associated with, Project). */}
        <DetailField label="External Network">
          <ValueLink
            href={`/networks/${view.extNet.id}`}
            value={view.extNet.name}
            title={`Open network ${view.extNet.name}`}
          />
        </DetailField>
        <DetailField label="Router">
          {view.router ? (
            <ValueLink
              href={`/routers/${view.router.id}`}
              value={view.router.name}
              title={`Open router ${view.router.name}`}
            />
          ) : (
            <MissDash />
          )}
        </DetailField>
        {/* Hidden entirely without the `qos-fip` extension — never a disabled
            control, matching the list's QoS column. */}
        {qosExt ? (
          <DetailField label="QoS policy">
            <ValueText value={view.qos?.name} />
          </DetailField>
        ) : null}
        <DetailField label="Created">
          <ValueDateTime value={view.createdAt} />
        </DetailField>
        <DetailField label="Updated">
          <ValueDateTime value={view.updatedAt} />
        </DetailField>
        {/* The owning project appears on every detail page, admin-only. Neutron
            carries only the id; never a fabricated name. */}
        {admin ? (
          <DetailField label="Project">
            <ValueProject id={view.projectId} />
          </DetailField>
        ) : null}
        {/* `dns-integration` sets these at allocation and Neutron refuses them
            on a PUT — so they render read-only, and only when the cloud
            actually returned them. */}
        {view.dnsName ? (
          <DetailField label="DNS Name">
            <ValueText value={view.dnsName} />
          </DetailField>
        ) : null}
        {view.dnsDomain ? (
          <DetailField label="DNS Domain">
            <ValueText value={view.dnsDomain} />
          </DetailField>
        ) : null}
        {/* `standard-attr-tag`, written through its own sub-resource — Neutron
            refuses `tags` in the floating-IP PUT body, so this cannot ride the
            Edit form and gets the same inline pencil every other tagged
            resource's detail page uses. */}
        <DetailField
          label="Tags"
          editLabel="tags"
          editDisabled={!editable.enabled}
          editTitle={editable.enabled ? undefined : editable.reason}
          onEdit={() => setDialog("tags")}
        >
          <ValueTags tags={view.tags} />
        </DetailField>
        {/* The pencil edits THIS row — see EditFloatingIpDescriptionDialog. */}
        <DetailField
          label="Description"
          editLabel="description"
          editDisabled={!editable.enabled}
          editTitle={editable.enabled ? undefined : editable.reason}
          onEdit={() => setDialog("description")}
        >
          <ValueText value={view.description} />
        </DetailField>
      </div>
    </SectionState>
  );

  /* ---------------------------- port forwardings --------------------------- */
  // A forwarding is what explains an otherwise inexplicable block — Neutron
  // refuses both Associate and Release while one exists — so the table is the
  // answer to "why can't I", and the three row-level actions are how the
  // operator acts on that answer without leaving the page.
  //
  // Creation is offered only where it can succeed: Neutron answers 409
  // `FloatingIPPortAlreadyAssociated` on a create against an address that holds
  // a port, so an ASSOCIATED address gets no affordance at all and an empty
  // state that says why and names the way out. The section's loading and error
  // states hide it too — the picker's fourth eligibility rule is judged against
  // the existing forwardings, and they are exactly what is not known yet.
  // `portForwardingExt` is named explicitly although the section's own state
  // already implies it: without the extension the read is never issued and the
  // state stays "loading", which would gate this correctly by accident. The More
  // menu is the one surface that outlives the section being absent entirely, so
  // the term that matters most here is the one that would be inherited.
  const canForward =
    editable.enabled &&
    portForwardingExt &&
    !view.portId &&
    portForwardings.state === "ready";
  const pfColumns: SubColumn<FipPortForwardingRow>[] = [
    { key: "protocol", header: "Protocol", preset: "text", cell: (r) => r.protocol || <MissDash dense /> },
    {
      key: "external",
      header: "External port",
      font: "mono",
      preset: "ip",
      cell: (r) => r.external || <MissDash dense />,
    },
    {
      key: "internal",
      header: "Forwards to",
      font: "mono",
      preset: "ip",
      isPrimary: true,
      cell: (r) => r.internal || <MissDash dense />,
    },
    {
      key: "description",
      header: "Description",
      preset: "text",
      cell: (r) => r.description || <MissDash dense />,
    },
  ];

  const forwardButton = (
    <Button
      variant="outline"
      size="sm"
      iconLeft={<Glyph name="moveRight" size={14} strokeWidth={1.7} />}
      onClick={() => setPfDialog({ kind: "forward" })}
    >
      Forward port
    </Button>
  );

  const portForwardingsBody = (
    <SectionState
      state={portForwardings.state}
      label="port forwardings"
      onRetry={portForwardings.refetch}
      columns={pfColumns}
      actionCount={2}
    >
      <SubResourceTable
        tableId="floating-ips:port-forwardings"
        rows={portForwardings.rows}
        columns={pfColumns}
        actionCount={2}
        empty={
          view.portId
            ? `No port forwardings: this address is associated with ${view.attachment?.name ?? "an instance"}, which receives all its traffic. Disassociate it to forward individual ports instead.`
            : "No port forwardings: this address passes all traffic straight through."
        }
        emptyAction={canForward ? forwardButton : undefined}
        rowActions={(r) => (
          <>
            <ReasonTooltip reason={editable.enabled ? undefined : editable.reason}>
              <IconButton
                size="sm"
                variant="ghost"
                label={`Edit port forwarding ${r.protocol} ${r.external}`}
                disabled={!editable.enabled}
                onClick={() => setPfDialog({ kind: "edit", row: r })}
              >
                <Glyph name="pencil" size={16} strokeWidth={1.8} />
              </IconButton>
            </ReasonTooltip>
            <ReasonTooltip reason={editable.enabled ? undefined : editable.reason}>
              <IconButton
                size="sm"
                variant="ghost"
                tone="danger"
                label={`Delete port forwarding ${r.protocol} ${r.external}`}
                disabled={!editable.enabled}
                onClick={() =>
                  setPfDialog({
                    kind: "delete",
                    row: r,
                    wasLast: portForwardings.rows.length === 1,
                  })
                }
              >
                <Glyph name="trash" size={16} strokeWidth={1.8} />
              </IconButton>
            </ReasonTooltip>
          </>
        )}
      />
      {/* The same affordance in both states, as the empty row's action or — once
          there are rows — a section-owned button at the table's trailing edge.
          Never in the header cluster: that bar is about the address, this is
          about one row in one section. */}
      {canForward && portForwardings.rows.length > 0 ? (
        <div className={styles.forwardPortRow}>{forwardButton}</div>
      ) : null}
    </SectionState>
  );

  const sections: DetailSection[] = [
    {
      id: "overview",
      label: "Overview",
      icon: <Glyph name="grid" size={18} strokeWidth={1.6} />,
      meta: "",
      body: overview,
    },
    ...(portForwardingExt
      ? [
          {
            id: "port-forwardings",
            label: "Port Forwardings",
            // `moveRight`, the same mark the create affordance carries. Not the
            // Neutron-port mark: that one means a NETWORK port, and lending it
            // here would put one glyph on two concepts. Sharing a mark between a
            // concept and its own verb is not that — "port forwardings" and
            // "forward a port" are one idea in two grammatical roles — and it
            // keeps every detail section glyphed.
            icon: <Glyph name="moveRight" size={18} strokeWidth={1.6} />,
            meta:
              portForwardings.state === "ready" && !view.portId
                ? String(portForwardings.rows.length)
                : "",
            body: portForwardingsBody,
          } satisfies DetailSection,
        ]
      : []),
  ];

  /* -------------------------------- actions -------------------------------- */
  // One visible button plus More. The slot belongs to the
  // address's attachment, because attaching it to something is the whole reason
  // the address exists: Associate as `primary` while it is free, Disassociate as
  // `outline` once it is not — undoing a binding is not the page's primary act,
  // and the two are never both live. Everything else is in More, ordered by how
  // often it is reached: Forward port, Edit, then Release, which is destructive
  // and stays last behind a separator.
  const attachmentAction = view.portId ? (
    <ReasonTooltip reason={disassociateGate.enabled ? undefined : disassociateGate.reason}>
      <Button
        variant="outline"
        size="sm"
        disabled={!disassociateGate.enabled}
        iconLeft={<Glyph name="unplug" size={16} strokeWidth={1.7} />}
        onClick={() => setDialog("disassociate")}
      >
        Disassociate
      </Button>
    </ReasonTooltip>
  ) : (
    <ReasonTooltip reason={associateGate.enabled ? undefined : associateGate.reason}>
      <Button
        variant="primary"
        size="sm"
        disabled={!associateGate.enabled}
        iconLeft={<Glyph name="link" size={16} strokeWidth={1.7} />}
        onClick={() => setDialog("associate")}
      >
        Associate
      </Button>
    </ReasonTooltip>
  );

  const actionBar = (
    <div className={styles.actionBar}>
      <div className={styles.actionRow}>
        <div className={styles.primaryCluster}>{attachmentAction}</div>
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
            {/* Offered exactly where the section's own button is — the two are
                one affordance in two places, so an address that cannot take a
                forwarding must not appear to offer one here. */}
            {canForward ? (
              <DropdownMenuItem
                icon={<Glyph name="moveRight" size={16} strokeWidth={1.7} />}
                onSelect={() => setPfDialog({ kind: "forward" })}
              >
                Forward port
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem
              disabled={!editable.enabled}
              icon={<Glyph name="pencil" size={16} strokeWidth={1.7} />}
              onSelect={editable.enabled ? () => setDialog("edit") : undefined}
            >
              <ReasonTooltip reason={editable.enabled ? undefined : editable.shortReason}>
                <span className="flex-1">Edit</span>
              </ReasonTooltip>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={!releaseGate.enabled}
              danger
              icon={<Glyph name="trash" size={16} strokeWidth={1.7} />}
              onSelect={releaseGate.enabled ? () => setDialog("release") : undefined}
            >
              {/* A disabled overflow row is too narrow for a full gate sentence,
                  and an ownership block has its own canonical short form; a
                  port-forwarding block keeps its own sentence, which is the
                  only thing that explains the 409. */}
              <ReasonTooltip
                reason={
                  releaseGate.enabled
                    ? undefined
                    : editable.enabled
                      ? releaseGate.reason
                      : editable.shortReason
                }
              >
                <span className="flex-1">Release</span>
              </ReasonTooltip>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );

  /* -------------------------------- dialogs -------------------------------- */

  // Resolve a port_id back to its picker label, so the toast names what the
  // address was attached TO — same grammar the list fires for the same action.
  const targetLabel = (portId: string): string =>
    associable.instances.find((t) => t.value === portId)?.label ??
    associable.ports.find((t) => t.value === portId)?.label ??
    portId;

  const onAssociate = async (values: AssociateValues) => {
    try {
      await actions.associate(values.target, values.fixedIp || undefined);
    } catch {
      // The dialog stays open and renders the verbatim fault from
      // `actions.associateError`; nothing more to do here.
      return;
    }
    const target = targetLabel(values.target);
    setDialog(null);
    toast.success(
      opTitle("success", {
        verb: VERBS.associate,
        type: "floating-ips",
        name: view.ip,
        connector: "to",
        targetName: target,
      }),
      `${view.ip} attached to ${target}.`,
    );
  };

  const onEdit = (values: EditValues) => {
    setDialog(null);
    actions.edit({
      description: values.description,
      // Omit the key entirely when the extension is absent — the field was
      // never shown, so this edit has no opinion about the policy.
      qosPolicyId: qosExt
        ? values.qos
          ? qosPolicies.idByName[values.qos] ?? values.qos
          : null
        : undefined,
    });
  };

  return (
    <div className={styles.container}>
      {backButton}

      <DetailHeader
        icon={<PublicIpIcon size={26} strokeWidth={1.6} />}
        title={view.ip}
        id={view.id}
        idNoun="floating IP"
        statusSlot={<FipStatusCell status={view.status} />}
        actions={actionBar}
      />

      <DetailSections sections={sections} open={openSections} onOpenChange={setOpenSections} />

      <AssociateFloatingIpDialog
        open={dialog === "associate"}
        onClose={() => {
          setDialog(null);
          actions.clearAssociateError();
        }}
        fipAddress={view.ip}
        instances={associable.instances}
        ports={associable.ports}
        submitError={actions.associateError}
        onAssociate={(values) => void onAssociate(values)}
      />

      <EditFloatingIpDialog
        open={dialog === "edit"}
        onClose={() => setDialog(null)}
        fip={{
          id: view.id,
          ip: view.ip,
          description: view.description,
          qos: view.qos?.name ?? null,
        }}
        qosPolicies={qosPolicies.names}
        qosExt={qosExt}
        onSave={onEdit}
      />

      <EditFloatingIpDescriptionDialog
        open={dialog === "description"}
        onClose={() => setDialog(null)}
        description={view.description}
        onSubmit={(description) => {
          setDialog(null);
          actions.editDescription(description);
        }}
      />

      <EditTagsDialog
        open={dialog === "tags"}
        onClose={() => setDialog(null)}
        tags={view.tags}
        onSubmit={(tags) => actions.editTags(tags)}
      />

      <ConfirmDialog
        open={dialog === "disassociate"}
        onOpenChange={(o) => {
          if (!o) setDialog(null);
        }}
        tone="neutral"
        verb={VERBS.disassociate}
        resourceType="floating-ips"
        targets={[{ id: view.id, name: view.ip }]}
        consequence={`Detaches ${view.ip} from ${view.attachment?.name ?? "its target"} but keeps it reserved for your project. You can associate it again later.`}
        onConfirm={() => actions.disassociate()}
      />

      <PortForwardingDialogHost
        open={pfDialog?.kind === "forward" || pfDialog?.kind === "edit"}
        row={pfDialog?.kind === "edit" ? pfDialog.row : null}
        view={view}
        pfRangeExt={pfRangeExt}
        pfDescriptionExt={pfDescriptionExt}
        hasExistingForwardings={portForwardings.rows.length > 0}
        actions={pfActions}
        onClose={() => {
          setPfDialog(null);
          pfActions.clearWriteError();
        }}
      />

      <ConfirmDialog
        open={pfDialog?.kind === "delete"}
        onOpenChange={(o) => {
          if (!o) setPfDialog(null);
        }}
        tone="destructive"
        verb={VERBS.delete}
        resourceType={PF_TYPE}
        // One rule, re-creatable in one dialog, so no type-to-confirm gate: the
        // name IS the rule, read the way the table reads it.
        targets={
          pfDialog?.kind === "delete"
            ? [
                {
                  id: pfDialog.row.id,
                  name: `${pfDialog.row.protocol} ${pfDialog.row.external} → ${pfDialog.row.internal}`,
                },
              ]
            : []
        }
        consequence={
          pfDialog?.kind === "delete"
            ? pfDialog.wasLast
              ? `This is the last forwarding on ${view.ip}: it stops routing through ${view.router?.name ?? "its router"} and can be associated or released again.`
              : `Traffic to ${view.ip}:${pfDialog.row.external} stops reaching ${pfDialog.row.internal}.`
            : undefined
        }
        onConfirm={() => {
          if (pfDialog?.kind !== "delete") return;
          pfActions.remove({
            id: pfDialog.row.id,
            pair: `${view.ip}:${pfDialog.row.external} → ${pfDialog.row.internal}`,
          });
        }}
      />

      <ConfirmDialog
        open={dialog === "release"}
        onOpenChange={(o) => {
          if (!o) setDialog(null);
        }}
        tone="destructive"
        verb={VERBS.release}
        resourceType="floating-ips"
        targets={[{ id: view.id, name: view.ip }]}
        gate
        consequence={releaseConsequence(view, view.attachment?.name)}
        consequenceTone={view.portId ? "warning" : "info"}
        onConfirm={() => void actions.release()}
      />
    </div>
  );
}

/* --------------------------- port-forwarding host -------------------------- */

/**
 * The Forward-port / Edit dialog plus the read that fills its picker.
 *
 * It is a component rather than a hook call in the screen so the picker's five
 * collection reads are issued when a dialog OPENS, not when the page loads. The
 * dialog is the only surface that needs them, and an operator who never forwards
 * a port never pays for them; the picker has its own loading, empty and error
 * states, so arriving with nothing yet is a state it already draws.
 */
function PortForwardingDialogHost({
  open,
  row,
  view,
  pfRangeExt,
  pfDescriptionExt,
  hasExistingForwardings,
  actions,
  onClose,
}: {
  open: boolean;
  row: FipPortForwardingRow | null;
  view: FloatingIpDetailView;
  pfRangeExt: boolean;
  pfDescriptionExt: boolean;
  hasExistingForwardings: boolean;
  actions: ReturnType<typeof useFipPortForwardingActions>;
  onClose: () => void;
}) {
  const candidates = useFipForwardingCandidates(view.extNet.id, open);

  const onSubmit = async (body: Parameters<typeof actions.forward>[0]) => {
    if (row) await actions.save(row.id, body);
    else await actions.forward(body);
    // Only a resolved write reaches here — a rejection propagates and the dialog
    // keeps both its values and the fault.
    onClose();
    toast.success(
      opTitle("success", {
        verb: row ? VERBS.edit : VERBS.forward,
        type: row ? PF_TYPE : "port",
      }),
      pfPairLabel(view.ip, body),
    );
  };

  return (
    <PortForwardingDialog
      open={open}
      onClose={onClose}
      row={row}
      candidates={candidates.candidates}
      candidatesState={candidates.state}
      onRetryCandidates={candidates.refetch}
      eligibility={{
        externalNetworkName: view.extNet.name,
        // Neutron pins every forwarding on one address to the router the FIRST
        // one resolved, and reports it as the floating IP's own `router_id`.
        pinnedRouterId: view.router?.id ?? null,
        pinnedRouterName: view.router?.name ?? null,
      }}
      rangeSupported={pfRangeExt}
      descriptionSupported={pfDescriptionExt}
      hasExistingForwardings={hasExistingForwardings}
      submitError={actions.writeError}
      onClearError={actions.clearWriteError}
      onSubmit={onSubmit}
    />
  );
}

/* -------------------------------- wrapper --------------------------------- */

/** The placeholder the screen holds while the primary read is in flight or has
 *  failed. Its fields are never rendered in those states — the loading,
 *  not-found and error branches return before any of them is read. */
function emptyView(id: string): FloatingIpDetailView {
  return {
    id,
    ip: "",
    status: "DOWN",
    portId: null,
    fixedIp: "",
    attachment: null,
    extNet: { name: "", id: "" },
    router: null,
    qos: null,
    description: "",
    createdAt: "",
    updatedAt: "",
    projectId: "",
    dnsName: "",
    dnsDomain: "",
    tags: [],
    hasPortForwardings: false,
  };
}

export function FloatingIpsDetailClient() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const id = params.id ?? "";

  const { session, resolved } = useAuthenticatedSession();
  const { view, pageState, refetch } = useFloatingIpDetail(id);

  const qosExt = useQosFipCapability();
  const qosPolicies = useQosPolicyPicker(qosExt);
  const portForwardingExt = useFipPortForwardingCapability();
  const portForwardings = useFipPortForwardings(id, portForwardingExt);
  // Both resolve from the same cached `GET /extensions` as every other gate on
  // this page, so neither costs a request. They shape the Forward form: one
  // decides whether a range mapping exists at all, the other whether a
  // forwarding has a description attribute to write.
  const pfRangeExt = useFipPortRangeCapability();
  const pfDescriptionExt = useFipPortForwardingDescriptionCapability();

  // The sub-collection is the authority on whether this address forwards ports;
  // the floating IP's own inlined array is only a seed, and it is gated on a
  // different extension than the forwardings are. Folding the read back in is
  // what keeps the Associate and Release gates from opening on an address
  // Neutron will answer with a 409.
  const activeView = withPortForwardingEvidence(view ?? emptyView(id), {
    state: portForwardings.state,
    count: portForwardings.rows.length,
  });

  // The Associate picker's two reads (Nova servers + Neutron ports) and the
  // taken-fixed-IP map are fetched only for an address that could actually be
  // attached — an already-attached or forwarding floating IP can never open
  // that dialog, and a detail page should not pull two collections to render
  // a control it will not offer.
  const canAssociate = pageState === "ready" && !isFloatingIpInUse(activeView);
  const takenFixedIps = useFloatingIpTakenFixedIps(canAssociate);
  const associable = useAssociableTargets(takenFixedIps, canAssociate);

  const actions = useFloatingIpDetailActions({ id: activeView.id, ip: activeView.ip });
  const pfActions = useFipPortForwardingActions({ id: activeView.id, ip: activeView.ip });

  if (!resolved || !session) return null;

  // Cross-project gating, shared with the list: an admin looking at another
  // project's floating IP sees every action disabled with the same reason.
  const ownership = floatingIpEditGate(
    { project: activeView.projectId ? { id: activeView.projectId } : undefined },
    deriveEditGateSession(session),
  );
  // The gate returns a canonical reason KEY, never a sentence — the copy is
  // `LOCK_REASON`'s, verbatim, so a locked control reads the same here as it
  // does in the list's row menu.
  const editable = {
    enabled: ownership.editable,
    reason: ownership.editable
      ? undefined
      : LOCK_REASON[ownership.lockReason ?? "not-owned"],
    shortReason: ownership.editable
      ? undefined
      : LOCK_REASON_SHORT[ownership.lockReason ?? "not-owned"],
  };

  return (
    <ConsoleShell session={session} active="floating-ips">
      <FloatingIpsDetailScreen
        view={activeView}
        pageState={pageState}
        admin={isAdminRoles(session.roles)}
        qosExt={qosExt}
        qosPolicies={{ names: qosPolicies.names, idByName: qosPolicies.idByName }}
        portForwardings={portForwardings}
        portForwardingExt={portForwardingExt}
        pfRangeExt={pfRangeExt}
        pfDescriptionExt={pfDescriptionExt}
        pfActions={pfActions}
        associable={associable}
        actions={actions}
        editable={editable}
        onBack={() => router.push(LIST_ROUTE)}
        onRetry={refetch}
      />
    </ConsoleShell>
  );
}
