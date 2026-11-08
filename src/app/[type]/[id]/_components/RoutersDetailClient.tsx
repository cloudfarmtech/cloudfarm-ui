"use client";

/**
 * RoutersDetailClient.tsx — Router (Neutron L3) detail screen.
 *
 * Renders from `RouterDetailView`; every dialog (Edit router, Set/Change
 * gateway, Add interface, Add static route, Edit tags, Delete pre-flight,
 * Clear-gateway blocker) keeps local form state and submits through the Neutron
 * mutations in `useRouterDetailActions`.
 *
 * ROLE GATING: `admin` (false for a project user) hides the admin-only
 * Overview surfaces (Project + the DVR / HA / Flavor admin attributes).
 */

import * as React from "react";
import { useParams, useRouter } from "next/navigation";

import { isAdminRoles } from "@/lib/auth";
import { useAuthenticatedSession } from "@/hooks/use-authenticated-session";
import { useRouterDetail, type SectionStateMap } from "@/hooks/use-router-detail";
import { readyMeta, type SectionState as SectionReadState } from "@/lib/async-state";
import { useRouterDetailActions } from "@/hooks/use-router-detail-actions";
import { ConsoleShell } from "@/components/console/ConsoleShell";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { StatusIndicator, type StatusKind } from "@/components/patterns/status-indicator";
import { AttributeMarker } from "@/components/patterns/AttributeMarker";
import { SubResourceTable, type SubColumn } from "@/components/patterns/SubResourceTable";
import { SectionState } from "@/components/patterns/SectionState";
import { ResourceLink, MonoLink } from "@/components/patterns/cells";
import { MissDash } from "@/components/patterns/ValueCell";
import { DetailHeader } from "@/components/patterns/DetailHeader";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatFault, parseOpenStackError } from "@/lib/openstack/errors";

import { BuildingClockIcon, Glyph, RouterGlyph } from "@/components/icons";
import {
  type PageState,
  type RouterDetailView,
  type RouterFloatingIp,
  type RouterInterface,
  type RouterStaticRoute,
} from "./routers-detail-view";
import {
  RouterDeleteDialog,
  type RouterDeleteTarget,
} from "../../_components/RouterDeleteDialog";
import { EditTagsDialog } from "./EditTagsDialog";
import { DetailField } from "./detail-field";
import {
  ValueAZ,
  ValueAddress,
  ValueBoolean,
  ValueCount,
  ValueDateTime,
  ValueMono,
  ValueProject,
  ValueTags,
  ValueText,
} from "@/components/patterns/ValueCell";
import {
  EditRouterDialog,
  SetGatewayDialog,
  AddInterfaceDialog,
  AddRouteDialog,
  RemoveInterfaceDialog,
  RemoveRouteDialog,
  ClearGatewayBlockerDialog,
  ClearGatewayConfirmDialog,
} from "./routers-detail-dialogs";
import { DetailBackLink, DetailSkeleton, DetailNotFound, DetailLoadError, DetailSections, type DetailSection } from "./detail-chrome";
import { routerDeleteGate } from "../../_components/_lib/router-edit-gate";
import type { EditGateSession } from "@/lib/resource-edit-gate";
import { LOCK_REASON, LOCK_REASON_SHORT } from "@/lib/notifications/copy";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";

/** Why a router's actions are held while Neutron is still provisioning it.
 *  One sentence: the trailing `BuildingClockIcon` already says an action is
 *  held, so this only has to say by what. Screen-local, like
 *  security-group-cells' `DEFAULT_REASON` — `LOCK_REASON` is scoped to
 *  ownership/policy locks, and this is transient. */
const BUILDING_REASON = "This router is still building.";

/** The same fact in the menu-item placement: a lowercase fragment
 *  (docs/UI-CONVENTIONS.md, "Inline disabled/blocker hint"). The routers and
 *  networks list controllers use the same wording for a BUILD row. */
const BUILDING_HINT = "still building";
import { deriveEditGateSession } from "../../_components/_lib/list-adapter";
import styles from "../resource-detail.module.css";
import rstyles from "./routers-detail.module.css";

/* -------------------------------- status ---------------------------------- */

const ROUTER_STATUS: Record<string, { kind: StatusKind; label: string }> = {
  ACTIVE: { kind: "success", label: "Active" },
  DOWN: { kind: "neutral", label: "Down" },
  BUILD: { kind: "progress", label: "Building" },
  ERROR: { kind: "error", label: "Error" },
};

function StatusPill({ state }: { state: "ACTIVE" | "DOWN" | "ERROR" }) {
  // The same map the header reads.
  const v = ROUTER_STATUS[state];
  return <StatusIndicator kind={v.kind} label={v.label} size="sm" />;
}

/* ================================ screen ================================== */

type OpenDialog =
  | { kind: "editrouter" }
  | { kind: "tags" }
  | { kind: "setgateway" }
  | { kind: "addinterface" }
  | { kind: "addroute" }
  | { kind: "removeiface"; row: RouterInterface }
  | { kind: "removeroute"; row: RouterStaticRoute }
  | { kind: "delete" }
  | { kind: "cleargwblock" }
  | { kind: "cleargwconfirm" }
  | null;

function RoutersDetailScreen({
  view, admin, pageState, sectionStates, session, onBack, onRetry, retry, actions,
}: {
  view: RouterDetailView;
  admin: boolean;
  pageState: PageState;
  /** Per-section settled state (interfaces/routes/fips/gateway may fail alone). */
  sectionStates?: SectionStateMap;
  /** Ownership/policy session facts for `routerDeleteGate`. See
   *  `src/lib/resource-edit-gate.ts`. */
  session: EditGateSession;
  onBack: () => void;
  onRetry?: () => void;
  /** Per-section retry; each section refetches only the read that failed, never
   *  the whole detail query. */
  retry?: { interfaces: () => void; routes: () => void; fips: () => void; gateway: () => void };
  actions: ReturnType<typeof useRouterDetailActions>;
}) {
  const router = useRouter();
  const [dialog, setDialog] = React.useState<OpenDialog>(null);
  const [openSections, setOpenSections] = React.useState<string[]>(["overview"]);

  const status = view.status;
  const isError = status === "ERROR";
  const building = status === "BUILD";
  // Unknown keys fall back to a neutral chip with the raw label, never a
  // positive "Active" state, like router-config.tsx's RouterStatusCell.
  const sMeta = ROUTER_STATUS[status] ?? { kind: "neutral" as const, label: status };
  // Routers have no `shared`/visibility concept in Neutron — this gate only
  // ever composes `ownerProjectId`, so the only reachable `lockReason` in
  // practice is "not-owned". Gates the header "Edit router" button, the
  // "Delete" menu item, and the Tags/Description DetailFields.
  const ownership = routerDeleteGate(view, session);
  // The one sentence for the ownership lock, hoisted so the header actions and
  // the Tags/Description edit pencils below cannot drift apart.
  const lockedReason = ownership.editable
    ? undefined
    : LOCK_REASON[ownership.lockReason ?? "not-owned"];
  // Provisioning first, then ownership — the order `skipRows` already checks a
  // router's reasons in (router-list-controller.tsx). A router that is BOTH
  // building and owned elsewhere reads as building, because that is the half
  // that resolves on its own.
  const editRouterReason = building ? BUILDING_REASON : lockedReason;
  // A static route needs at least one connected subnet to hang its next hop on.
  const canAddRoute = view.interfaces.length > 0;

  /* ---- submits that KEEP their dialog open on failure ----
     The two "add" dialogs build state the operator would have to re-enter (a
     chosen subnet; a typed destination + next hop). Closing optimistically and
     leaving only a toast would discard it on every rejection, so these await the
     mutation, close on success, and render the verbatim fault in the dialog.
     The edit dialogs keep the optimistic close — their fields are pre-filled
     from the view, so a retry costs nothing. */
  const [ifaceError, setIfaceError] = React.useState<string | null>(null);
  const [routeError, setRouteError] = React.useState<string | null>(null);

  const closeAddInterface = () => { setDialog(null); setIfaceError(null); };
  const closeAddRoute = () => { setDialog(null); setRouteError(null); };

  const submitAddInterface = (subnetId: string) => {
    setIfaceError(null);
    void actions
      .addInterfaceAsync(subnetId)
      .then(() => closeAddInterface())
      .catch((err) => setIfaceError(formatFault(parseOpenStackError(err))));
  };

  const submitAddRoute = (route: RouterStaticRoute) => {
    setRouteError(null);
    void actions
      .addRouteAsync(route)
      .then(() => closeAddRoute())
      .catch((err) => setRouteError(formatFault(parseOpenStackError(err))));
  };

  const onClearGateway = () => {
    // Guard: while floating IPs route through the router the gateway can't be
    // cleared (Neutron 409) — guide the operator to release them first.
    if (view.floatingIps.length > 0) setDialog({ kind: "cleargwblock" });
    else setDialog({ kind: "cleargwconfirm" });
  };

  /* ---- per-section read state ----
     Driven ONLY by the 4 independent sub-resource reads (interfaces / routes /
     fips / gateway). A failed PRIMARY router read is pageState "error" and
     renders the full-page error below — it never masquerades as a per-section
     failure. */
  const secState = (id: string): SectionReadState =>
    sectionStates?.[id] ?? "ready";
  // SectionState.onRetry is required; onRetry is only optional at the props
  // boundary because the loading/not-found/error page states never render a
  // section. A no-op fallback keeps the type honest without changing behavior.
  const doRetry = onRetry ?? (() => {});

  /* ---- external gateway (accordion section body) ---- */
  const gatewaySection = (
    <SectionState state={secState("gateway")} label="external gateway" onRetry={retry?.gateway ?? doRetry}>
      {view.gateway ? (
        <div className={rstyles.gwGrid}>
          <DetailField label="External Network">
            <ResourceLink href={`/networks/${view.gateway.networkId}`} name={view.gateway.networkName} />
          </DetailField>
          <DetailField label="SNAT">
            {/* SNAT is operator-set, never a status dot, on every surface —
                including this gateway grid. */}
            <ValueBoolean value={view.gateway.snat} />
          </DetailField>
          <DetailField label="External IP">
            {/* `ValueAddress` for an IP, not a local redraw of it: it carries the
                shared weight and the copy affordance every other address has. */}
            <span className={rstyles.gwFixedList}>
              {view.gateway.fixedIps.map((ip) => (
                <ValueAddress key={ip} value={ip} />
              ))}
            </span>
          </DetailField>
        </div>
      ) : (
        <div className={rstyles.gwNoneLine}>No external gateway. Set one from the Gateway menu to give the subnets behind this router egress.</div>
      )}
    </SectionState>
  );

  /* ---- overview ---- */
  const overview = (
    <SectionState state={pageState === "error" ? "error" : "ready"} label="overview" onRetry={doRetry}>
      <div className={styles.overviewGrid}>
        <DetailField label="Admin State"><ValueBoolean value={view.adminStateUp} /></DetailField>
        <DetailField label="Interfaces"><ValueCount value={view.interfaces.length} /></DetailField>
        <DetailField label="Static Routes"><ValueCount value={view.routes.length} /></DetailField>
        <DetailField label="Created"><ValueDateTime value={view.created} /></DetailField>
        <DetailField label="Updated"><ValueDateTime value={view.updated} /></DetailField>
        <DetailField label="Revision"><ValueMono value={view.revision} /></DetailField>
        <DetailField label={view.az.includes(",") ? "Availability Zones" : "Availability Zone"}>
          <ValueAZ zones={view.az} />
        </DetailField>
        {admin ? (
          <DetailField label="Project">
            <ValueProject name={view.project.name} id={view.project.id} />
          </DetailField>
        ) : null}
        {admin ? (
          <DetailField label="Admin Attributes">
            {/* Standard value typography, inline, no chip — each attribute uses
                its data type's ValueCell, like the K8s Control Plane HA marker
                (K8sDetailClient overview). DVR/HA are static creation-time
                attributes (Enabled/Disabled, no dot); Flavor is a technical
                identifier (ValueMono — an absent flavor is the shared MissDash,
                never the word "none" or a raw dash). */}
            <span className={rstyles.adminAttrs}>
              <span>DVR <ValueBoolean value={view.adminAttrs.distributed} /></span>
              <span>HA <ValueBoolean value={view.adminAttrs.ha} /></span>
              <span>Flavor <ValueMono value={view.adminAttrs.flavor} /></span>
            </span>
          </DetailField>
        ) : null}
        <DetailField
          label="Tags"
          editLabel="tags"
          onEdit={() => setDialog({ kind: "tags" })}
          editDisabled={!ownership.editable}
          editTitle={lockedReason}
        >
          <ValueTags tags={view.tags} />
        </DetailField>
        <DetailField
          label="Description"
          editLabel="description"
          onEdit={() => setDialog({ kind: "editrouter" })}
          editDisabled={!ownership.editable}
          editTitle={lockedReason}
        >
          <ValueText value={view.description} />
        </DetailField>
      </div>
    </SectionState>
  );

  /* ---- interfaces ---- */
  const ifaceColumns: SubColumn<RouterInterface>[] = [
    {
      key: "subnet",
      header: "Subnet",
      preset: "primaryName",
      cell: (r) => <ResourceLink name={r.subnetName} />,
    },
    { key: "cidr", header: "CIDR", font: "mono", preset: "cidr", cell: (r) => r.cidr },
    { key: "network", header: "Network", preset: "text", cell: (r) => <ResourceLink href={r.networkId ? `/networks/${r.networkId}` : undefined} name={r.networkName} /> },
    { key: "fixedIp", header: "Fixed IP", font: "mono", preset: "ip", cell: (r) => r.fixedIp },
    { key: "portStatus", header: "Port Status", preset: "status", cell: (r) => <StatusPill state={r.portStatus} /> },
    // admin_state_up is operator-set, so it is never a status dot — the same
    // ValueBoolean the Overview grid uses for this field.
    { key: "adminState", header: "Admin State", preset: "boolean", cell: (r) => <ValueBoolean value={r.adminStateUp} /> },
  ];
  const interfaces = (
    <SectionState state={secState("interfaces")} label="interfaces" onRetry={retry?.interfaces ?? doRetry} columns={ifaceColumns} actionCount={1}>
      <SubResourceTable
        tableId="routers:interfaces"
        actionCount={1}
        rows={view.interfaces}
        columns={ifaceColumns}
        empty="No interfaces yet. Add an interface to route a subnet through this router."
        emptyAction={
          <Button variant="outline" size="sm" iconLeft={<Glyph name="plus" size={14} strokeWidth={1.7} />} onClick={() => setDialog({ kind: "addinterface" })}>
            Add interface
          </Button>
        }
        rowActions={(r) => (
          <IconButton size="sm" variant="ghost" label={`Remove interface ${r.subnetName}`} tone="danger" onClick={() => setDialog({ kind: "removeiface", row: r })}>
            <Glyph name="trash" size={16} strokeWidth={1.8} />
          </IconButton>
        )}
      />
    </SectionState>
  );

  /* ---- static routes ---- */
  const routeColumns: SubColumn<RouterStaticRoute>[] = [
    { key: "destination", header: "Destination", font: "mono-strong", preset: "primaryName", cell: (r) => r.destination },
    { key: "nextHop", header: "Next Hop", font: "mono", preset: "ip", cell: (r) => r.nextHop },
    { key: "subnet", header: "Subnet", preset: "text", cell: (r) => r.subnet ? <ResourceLink name={r.subnet} /> : <MissDash dense /> },
    { key: "network", header: "Network", preset: "text", cell: (r) => r.net ? <ResourceLink href={`/networks/${r.net.id}`} name={r.net.name} /> : <MissDash dense /> },
  ];
  const routes = (
    <SectionState state={secState("routes")} label="static routes" onRetry={retry?.routes ?? doRetry} columns={routeColumns} actionCount={1}>
      <SubResourceTable
        tableId="routers:routes"
        actionCount={1}
        rows={view.routes}
        columns={routeColumns}
        empty="No static routes."
        emptyAction={
          <Button variant="outline" size="sm" iconLeft={<Glyph name="plus" size={14} strokeWidth={1.7} />} onClick={() => setDialog({ kind: "addroute" })}>
            Add static route
          </Button>
        }
        rowActions={(r) => (
          <IconButton size="sm" variant="ghost" label={`Remove static route ${r.destination} via ${r.nextHop}`} tone="danger" onClick={() => setDialog({ kind: "removeroute", row: r })}>
            <Glyph name="trash" size={16} strokeWidth={1.8} />
          </IconButton>
        )}
      />
    </SectionState>
  );

  /* ---- floating IPs (read-only cross-link table) ---- */
  const fipColumns: SubColumn<RouterFloatingIp>[] = [
    // Sends the operator to THAT address's own page, not to the collection: a
    // collection link costs a click to arrive somewhere they still have to
    // search. The row already carries the floating IP's own id.
    { key: "floatingIp", header: "Floating IP", preset: "primaryName", cell: (r) => <MonoLink href={`/floating-ips/${r.id}`} title={`Open floating IP ${r.floatingIp}`}>{r.floatingIp}</MonoLink> },
    { key: "fixedIp", header: "Fixed IP", font: "mono", preset: "ip", cell: (r) => r.fixedIp },
    // Present-but-unlinkable (no instanceId to route to) degrades to STRONG
    // heading text, never muted — a muted "—" is reserved for an absent VALUE,
    // not a value that simply has no detail route. The shared ResourceLink owns
    // both branches, so this cell matches Interfaces → Network.
    // Neutron returns the bound port on every floating IP; the instance behind
    // it still needs a port→server join we do not make, so the column shows the
    // port itself (cross-linked) rather than a permanent dash.
    { key: "destPort", header: "Port", preset: "id", cell: (r) => (r.portId ? <MonoLink href={`/ports/${r.portId}`}>{r.portId}</MonoLink> : <MissDash />) },
    { key: "destSubnet", header: "Subnet", preset: "text", cell: (r) => r.subnet ? <ResourceLink name={r.subnet} /> : <MissDash dense /> },
    { key: "destNetwork", header: "Network", preset: "text", cell: (r) => r.net ? <ResourceLink href={`/networks/${r.net.id}`} name={r.net.name} /> : <MissDash dense /> },
  ];
  const floatingIps = (
    <SectionState state={secState("fips")} label="floating IPs" onRetry={retry?.fips ?? doRetry} skeletonRows={2} columns={fipColumns}>
      <SubResourceTable
        tableId="routers:floating-ips"
        rows={view.floatingIps}
        columns={fipColumns}
        empty="No floating IPs routed via this router."
      />
    </SectionState>
  );

  // Accordion meta-count is suppressed until the owning section is "ready" (via
  // the shared `readyMeta` gate) so a loading/errored section never shows a
  // stale or zero count.
  const sections: DetailSection[] = [
    // The Overview meta slot is empty — an errored router already reads ERROR
    // from the header status chip + fault panel.
    { id: "overview", label: "Overview", icon: <Glyph name="grid" size={18} strokeWidth={1.6} />, meta: "", body: overview },
    { id: "gateway", label: "External Gateway", icon: <RouterGlyph name="globe" size={18} strokeWidth={1.6} />, meta: view.gateway ? view.gateway.networkName : "no gateway", body: gatewaySection },
    { id: "interfaces", label: "Interfaces", icon: <RouterGlyph name="ethernet" size={18} strokeWidth={1.6} />, meta: readyMeta(secState("interfaces"), view.interfaces.length), body: interfaces },
    { id: "routes", label: "Static Routes", icon: <RouterGlyph name="listTree" size={18} strokeWidth={1.6} />, meta: readyMeta(secState("routes"), view.routes.length), body: routes },
    { id: "fips", label: "Floating IPs", icon: <RouterGlyph name="fip" size={18} strokeWidth={1.6} />, meta: readyMeta(secState("fips"), view.floatingIps.length), body: floatingIps },
  ];

  const faultPanel = isError ? (
    <div className={styles.fault}>
      <div className={styles.faultHead}>
        <span className={styles.faultIcon}><Glyph name="alertState" size={19} strokeWidth={1.8} /></span>
        <span className={styles.faultTitle}>Router error</span>
      </div>
      <div className={styles.faultMsg}>
        This router is in an error state. A provisioning step (gateway port or L3 agent binding) failed. Inspect the interfaces, then retry or recreate the router.
      </div>
    </div>
  ) : null;

  const backButton = (
    <DetailBackLink label="Back to Routers" onClick={onBack} />
  );

  if (pageState === "loading") {
    // The skeleton mirrors the loaded layout: a separate one-row "Gateway" card
    // above the 9-row/3-column Overview card, and a narrow third line on both
    // section cards.
    return (
      <div className={styles.container}>
        {backButton}
        <DetailSkeleton specRows={9} columns={3} sections={2} leadingCard={{ rows: 1, columns: 3 }} />
      </div>
    );
  }
  if (pageState === "not-found") {
    return (
      <div className={styles.container}>
        {backButton}
        <DetailNotFound
          title="Router not found"
          body="No router with this ID exists in the current project. It may have been deleted, or you may be in the wrong project or region."
          backLabel="Back to Routers"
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
          title="Couldn’t load this router"
          body="The network service did not answer. Nothing was changed — retry, and if it keeps failing check the service status."
          backLabel="Back to Routers"
          onRetry={onRetry ?? (() => {})}
          onBack={onBack}
        />
      </div>
    );
  }

  const deleteTarget: RouterDeleteTarget = {
    id: view.uid,
    name: view.name,
    status: view.status,
    gateway: view.gateway,
    interfaces: view.interfaces,
    floatingIps: view.floatingIps,
  };

  return (
    <div className={styles.container}>
      {backButton}

      <DetailHeader
        icon={<RouterGlyph name="router" size={26} strokeWidth={1.6} />}
        title={view.name}
        statusKind={sMeta.kind}
        statusLabel={sMeta.label}
        id={view.id}
        idNoun="router"
        // Neutron keeps `status` ACTIVE while `admin_state_up` is false, so the
        // status alone reads healthy on a router that forwards nothing. An
        // operator-set flag is never a status (docs/UI-CONVENTIONS.md, "Status,
        // chips and values — the tier contract"), so the second axis is an
        // attribute marker beside the identity, not a second status pill.
        badges={
          view.adminStateUp ? undefined : (
            <AttributeMarker
              label="Admin down"
              size="md"
              reason="Admin state is Disabled, so this router forwards no traffic even while its status reads Active. Enable it from Edit router."
            />
          )
        }
        actions={
          <div className={styles.actionBar}>
            <div className={styles.actionRow}>
              {/* A disabled header action says why: a disabled button fires no
                  pointer or focus events, so the reason rides `ReasonTooltip`'s
                  focusable wrapper rather than a native `title=`. The trailing
                  `BuildingClockIcon` is the disabled-action-hint slot: it marks
                  THAT the action is held, the tooltip says why. */}
              <ReasonTooltip reason={editRouterReason}>
                <Button variant="outline" size="sm" disabled={building || !ownership.editable} iconLeft={<Glyph name="pencil" size={16} strokeWidth={1.7} />} iconRight={building ? <BuildingClockIcon size={13} strokeWidth={1.7} aria-hidden="true" /> : undefined} onClick={building || !ownership.editable ? undefined : () => setDialog({ kind: "editrouter" })}>Edit router</Button>
              </ReasonTooltip>
              <ReasonTooltip reason={building ? BUILDING_REASON : undefined}>
                <Button variant="outline" size="sm" disabled={building} iconLeft={<RouterGlyph name="globe" size={16} strokeWidth={1.7} />} iconRight={building ? <BuildingClockIcon size={13} strokeWidth={1.7} aria-hidden="true" /> : undefined} onClick={building ? undefined : () => setDialog({ kind: "setgateway" })}>{view.gateway ? "Edit gateway" : "Set gateway"}</Button>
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
                  {/* Menu items carry their reason as visible trailing text — a
                      lowercase fragment — as Delete below and Add static route
                      do. A disabled menu item cannot host a tooltip reliably,
                      and the text is part of the item's accessible name, so it
                      reaches a keyboard without a hover. */}
                  <DropdownMenuItem
                    disabled={building}
                    hint={building ? BUILDING_HINT : undefined}
                    icon={<RouterGlyph name="network" size={16} strokeWidth={1.7} />}
                    onSelect={building ? undefined : () => setDialog({ kind: "addinterface" })}
                  >
                    Add interface
                  </DropdownMenuItem>
                  {/* A static route's next hop must sit on a subnet this router
                      is already connected to (Neutron), so with no interfaces
                      the dialog's cascading pickers have nothing to offer and
                      Add could never enable. Disable the entry with the reason
                      instead of opening a dead end. */}
                  <DropdownMenuItem
                    disabled={building || !canAddRoute}
                    // Provisioning first, then the interface pre-flight — the
                    // same order `skipRows` checks a router's reasons in
                    // (router-list-controller.tsx).
                    hint={building ? BUILDING_HINT : !canAddRoute ? "add an interface first" : undefined}
                    icon={<RouterGlyph name="listTree" size={16} strokeWidth={1.7} />}
                    onSelect={
                      building || !canAddRoute
                        ? undefined
                        : () => setDialog({ kind: "addroute" })
                    }
                  >
                    Add static route
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    danger
                    disabled={!ownership.editable}
                    hint={ownership.editable ? undefined : LOCK_REASON_SHORT[ownership.lockReason ?? "not-owned"]}
                    icon={<Glyph name="trash" size={16} strokeWidth={1.7} />}
                    onSelect={() => setDialog({ kind: "delete" })}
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

      {/* ----- dialogs (submit through the Neutron mutations in `actions`) ----- */}
      <EditRouterDialog view={view} open={dialog?.kind === "editrouter"} onClose={() => setDialog(null)} onSubmit={(v) => actions.editRouter(v)} />
      <EditTagsDialog tags={view.tags} open={dialog?.kind === "tags"} onClose={() => setDialog(null)} onSubmit={(tags) => actions.editTags(tags)} />
      <SetGatewayDialog view={view} open={dialog?.kind === "setgateway"} admin={admin} onClose={() => setDialog(null)} onSubmit={(v) => actions.setGateway(v)} onClearGateway={onClearGateway} />
      <AddInterfaceDialog
        open={dialog?.kind === "addinterface"}
        onClose={closeAddInterface}
        submitError={ifaceError}
        onSubmit={submitAddInterface}
        attachedSubnetIds={view.interfaces.map((i) => i.subnetId ?? "").filter(Boolean)}
      />
      <AddRouteDialog
        view={view}
        open={dialog?.kind === "addroute"}
        onClose={closeAddRoute}
        submitError={routeError}
        onSubmit={submitAddRoute}
      />
      <RemoveInterfaceDialog row={dialog?.kind === "removeiface" ? dialog.row : null} open={dialog?.kind === "removeiface"} onClose={() => setDialog(null)} onConfirm={() => { if (dialog?.kind === "removeiface") actions.removeInterface(dialog.row); }} />
      <RemoveRouteDialog row={dialog?.kind === "removeroute" ? dialog.row : null} open={dialog?.kind === "removeroute"} onClose={() => setDialog(null)} onConfirm={() => { if (dialog?.kind === "removeroute") actions.removeRoute(dialog.row); }} />
      <ClearGatewayBlockerDialog view={view} open={dialog?.kind === "cleargwblock"} onClose={() => setDialog(null)} onGoToFip={() => { setDialog(null); router.push("/floating-ips"); }} />
      <ClearGatewayConfirmDialog routerId={view.id} routerName={view.name} open={dialog?.kind === "cleargwconfirm"} onClose={() => setDialog(null)} onConfirm={() => actions.clearGateway()} />
      <RouterDeleteDialog
        target={dialog?.kind === "delete" ? deleteTarget : null}
        open={dialog?.kind === "delete"}
        onClose={() => setDialog(null)}
        onConfirm={() => { void actions.deleteRouter(); }}
        onGoToFip={() => { setDialog(null); router.push("/floating-ips"); }}
        onRemoveInterface={(portId) => {
          const row = view.interfaces.find((i) => i.portId === portId) ?? null;
          setDialog(row ? { kind: "removeiface", row } : null);
        }}
      />
    </div>
  );
}

/* -------------------------------- wrapper --------------------------------- */

/** Minimal placeholder view used while the read is loading / errored — the
 *  screen renders its loading/not-found/error chrome from `pageState` and never
 *  surfaces these fields in those states. */
function emptyView(id: string): RouterDetailView {
  return {
    id,
    uid: id,
    name: "",
    status: "ACTIVE",
    adminStateUp: true,
    created: "",
    updated: "",
    revision: 0,
    az: "",
    description: "",
    tags: [],
    gateway: null,
    interfaces: [],
    routes: [],
    floatingIps: [],
    project: { name: "", id: "" },
    adminAttrs: { distributed: false, ha: false, flavor: "" },
  };
}

export function RoutersDetailClient() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const id = params.id ?? "";

  const { session, resolved } = useAuthenticatedSession();

  const admin = isAdminRoles(session?.roles);

  // Read keyed by `id`: router (primary) + interfaces (skyline ports) +
  // subnets + floating-ips + external-network names. Drives pageState
  // (loading / not-found / error / ready).
  const { view, pageState, sectionStates, refetch, retry } = useRouterDetail(id);
  const activeView = view ?? emptyView(id);
  const actions = useRouterDetailActions(activeView);

  if (!resolved || !session) return null;

  return (
    <ConsoleShell session={session} active="routers">
      <RoutersDetailScreen
        view={activeView}
        admin={admin}
        pageState={pageState}
        sectionStates={sectionStates}
        session={deriveEditGateSession(session)}
        onRetry={refetch}
        retry={retry}
        onBack={() => router.push("/routers")}
        actions={actions}
      />
    </ConsoleShell>
  );
}
