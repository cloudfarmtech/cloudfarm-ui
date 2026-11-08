"use client";

/**
 * K8sDetailClient.tsx — Kubernetes (Magnum, capi-helm) cluster detail screen
 * (`/k8s/[id]`). Follows LoadBalancersDetailClient's structure: identity header
 * (cluster glyph · name · Magnum status chip · overall health chip · copyable
 * ID), a PER-ACTION state-gated action bar (Get kubeconfig · More{Resize
 * workers · Resize control plane · Add node group · Upgrade cluster · Delete}),
 * a *_FAILED fault panel, and an Accordion of read sections — Overview ·
 * Health · Node groups · Networking · Labels.
 *
 * The API endpoint lives once, in Networking, where it keeps its copy
 * affordance. Every scaling verb sits together in the More menu, so the bar
 * carries only the action operators come here for. Node SIZING is stated per
 * group in the Node Groups table, which cannot contradict itself — Overview
 * keeps only the control-plane count and its HA reading. Flavors and the key
 * pair are links into their shared read-only dialogs (neither resource has a
 * route).
 *
 * There is deliberately no Availability Zone field: under the capi-helm driver
 * no node AZ exists to read. See `Cluster.labels` in src/lib/openstack/magnum.ts
 * — the driver never consumes an `availability_zone` label, so on a Heat-era
 * template the field would state a zone that has no bearing on where anything
 * actually runs.
 *
 * Consumes the data+logic layer as is: useK8sDetail (view / pageState /
 * sectionStates / refetch), useK8sDetailActions (every mutation as a tracked
 * toast), and the pure toK8sDetailView mapper. Upgrade candidates come from the
 * full cluster-template list (useClusterTemplatePicker → upgradeCandidates);
 * the Add-node-group flavor picker reuses useFlavorList.
 *
 * Gating is per-action: Delete on any status except DELETE_IN_PROGRESS;
 * kubeconfig iff an API address exists; Resize / control-plane resize / Upgrade /
 * node-group CRUD on *_COMPLETE only.
 */

import * as React from "react";
import { useParams, useRouter } from "next/navigation";

import { useAuthenticatedSession } from "@/hooks/use-authenticated-session";
import { useK8sDetail } from "@/hooks/use-k8s-detail";
import { useK8sDetailActions, type NodegroupRef } from "@/hooks/use-k8s-detail-actions";
import { useClusterTemplatePicker } from "@/hooks/use-k8s-pickers";
import { useFlavorList } from "@/hooks/use-flavors";
import { useKeypairDetail } from "@/hooks/use-keypairs";
import { ConsoleShell } from "@/components/console/ConsoleShell";
import { Button, buttonVariants } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { AttributeMarker } from "@/components/patterns/AttributeMarker";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { StatusIndicator, type StatusKind } from "@/components/patterns/status-indicator";
import { DetailHeader } from "@/components/patterns/DetailHeader";
import { ValueCell, ValueLink, ValueLinkButton, MidClip } from "@/components/patterns/ValueCell";
import { CopyButton } from "@/components/patterns/CopyButton";
import { SectionState } from "@/components/patterns/SectionState";
import { SubResourceTable, type SubColumn } from "@/components/patterns/SubResourceTable";
import { MonoLinkButton } from "@/components/patterns/cells";
import { KeyValueSection } from "@/components/patterns/KeyValueSection";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { ConfirmDialog } from "@/components/patterns/ConfirmDialog";
// The two shared read-only detail surfaces for resources with no detail ROUTE.
// Unchanged, and mounted exactly as ServerDetailClient mounts them.
import { ViewFlavorDialog } from "@/app/[type]/_components/ViewFlavorDialog";
import { ViewKeyPairDialog } from "@/app/[type]/_components/ViewKeyPairDialog";
import { type FlavorRow } from "@/app/[type]/_components/flavor-config";
import { canLaunchFlavor } from "@/app/[type]/_components/_lib/flavor-format";
import { type KeypairRow } from "@/app/[type]/_components/keypair-config";
import { KubernetesIcon, Glyph } from "@/components/icons";
import { isAdminRoles } from "@/lib/auth";
import { VERBS } from "@/lib/notifications";
import { cn } from "@/lib/utils";
import { readyMeta } from "@/lib/async-state";

import {
  emptyK8sDetailView,
  upgradeCandidates,
  type K8sDetailView,
  type K8sNodegroupRow,
  type K8sHealthComponent,
  type PageState,
} from "./k8s-detail-view";
import { DetailField } from "./detail-field";
import { DetailBackLink, DetailSkeleton, DetailNotFound, DetailLoadError, DetailSections } from "./detail-chrome";
import {
  KubeconfigDialog,
  ResizeControlPlaneDialog,
  UpgradeDialog,
  AddNodegroupDialog,
  ResizeNodegroupDialog,
  type FlavorOption,
} from "./k8s-detail-dialogs";
import { workerResizeTargets, resizeFloor } from "@/app/[type]/[id]/_lib/k8s-detail-validate";
import styles from "../resource-detail.module.css";
import k from "./k8s-detail.module.css";

/* -------------------------------- helpers --------------------------------- */

// A health-component reason that describes a mid-flight reconcile: the mapper
// collapses kind to success|neutral|error, so the transitioning PROGRESS chip is
// re-derived from the preserved reason.
const TRANSITION_RE = /creating|provisioning|pending|reconciling|rolling/i;

function healthDisplay(c: K8sHealthComponent): { kind: StatusKind; label: string } {
  if (c.reason && TRANSITION_RE.test(c.reason)) return { kind: "progress", label: "Reconciling" };
  return { kind: c.kind, label: c.statusLabel };
}

/** Health-row leading glyph per component. The `cluster`
 *  component reuses KubernetesIcon — the app's single cluster-concept glyph. */
const HEALTH_GLYPH = {
  controlplane: "controlplane",
  infrastructure: "infrastructure",
  nodegroup: "workers",
} as const;

/** "1 node" / "3 nodes" — singular when count is 1. */
function nodeLabel(n: number): string {
  return `${n} node${n === 1 ? "" : "s"}`;
}

// Magnum's `role` is FREE TEXT, not a closed enum, so it is never capitalized
// through to the screen — an explicit map, and an unmapped role falls back to the
// em dash (via SubResourceTable's Cell, which renders MissDash for a null/empty
// cell) rather than leaking the raw value. `master` reads "Control plane", the
// same noun the Health section's component list uses.
const NG_ROLE: Record<string, string> = { worker: "Worker", master: "Control plane" };

/**
 * Cluster upgrade is parked behind this flag: the menu row is permanently
 * inactive and says so, and never gates on cluster state like its neighbours.
 *
 * The frontend half is built: `UpgradeDialog`, the `upgrade` mutation and
 * `upgradeCandidates` are all mounted and tested, parked behind this one flag, so
 * once the flag is flipped to `true` nothing else has to be rebuilt.
 */
const UPGRADE_IMPLEMENTED = false;

/**
 * What the two cluster toggles mean. Neither name defines itself, and both are creation-time and
 * unchangeable here, so the explanation is the only thing the field can offer the reader.
 *
 * Both are about NODES, deliberately. These labels drive the cluster
 * autoscaler and magnum-auto-healer, which add, remove and replace Nova
 * instances — not pod replicas and not containers. Kubernetes' own pod-level
 * healing is always on and is not what this field reports.
 */
const AUTO_SCALING_HINT =
  "Automatically adds or removes cluster nodes based on workload demand.";
const AUTO_HEALING_HINT =
  "Automatically removes unhealthy nodes and replaces them with new ones.";

/** The boolean vocabulary for this screen's three creation-time toggles. */
const ENABLED_DISABLED = { on: "Enabled", off: "Disabled" } as const;

const FAULT_TITLE: Record<string, string> = {
  CREATE_FAILED: "Cluster creation failed",
  UPDATE_FAILED: "Cluster update failed",
  DELETE_FAILED: "Cluster deletion failed",
  ROLLBACK_FAILED: "Cluster rollback failed",
};

/** The node-group half of the same vocabulary — the panel says WHICH operation
 *  failed; the row chip itself is lifecycle-pure and just says "Failed". Neither
 *  one claims whether the group's nodes are still serving — Magnum exposes no
 *  per-node-group health signal to say so. */
const NG_FAULT_TITLE: Record<string, string> = {
  CREATE_FAILED: "creation failed",
  UPDATE_FAILED: "update failed",
  DELETE_FAILED: "deletion failed",
};

/** Magnum sends no `status_reason` when the failure came from the CAPI side
 *  rather than from a rejected request — the panel still has to say something
 *  actionable (mirrors the cluster panel's own generic line). */
const NG_FAULT_FALLBACK =
  "Kubernetes reported no reason. This is usually an infrastructure-side provisioning failure. Delete this node group and add it again.";

type OpenDialog =
  | { kind: "kubeconfig" }
  | { kind: "resizeworker" }
  | { kind: "cpresize" }
  | { kind: "upgrade" }
  | { kind: "addng" }
  | { kind: "resizeng"; ng: K8sNodegroupRow }
  | { kind: "delng"; ng: K8sNodegroupRow }
  | { kind: "delete" }
  | null;

/* ================================ screen ================================== */

function K8sDetailScreen({
  view, pageState, sectionStates, busy, candidates, flavors, flavorRows, flavorTaxonomyAbsent,
  keypairRow, templateFlavor, actions, onBack, onRetry, onLaunchFlavor, admin,
}: {
  view: K8sDetailView;
  pageState: PageState;
  sectionStates: { nodegroups?: "ready" | "loading" | "error" };
  /** True while the cluster is still settling — see `useK8sDetail`. */
  busy: boolean;
  candidates: ReturnType<typeof upgradeCandidates>;
  flavors: FlavorOption[];
  /** The FULL flavor catalogue — the Add-node-group picker needs only
   *  `FlavorOption`, but the Node Groups table's Flavor link opens the shared
   *  ViewFlavorDialog, which reads a whole `FlavorRow`. */
  flavorRows: FlavorRow[];
  flavorTaxonomyAbsent: boolean;
  /** The cluster's key pair, resolved against Nova. Null when it no longer
   *  exists — key pairs are deleted while their clusters keep running. */
  keypairRow: KeypairRow | null;
  /** The cluster template's default worker flavor — the Add-node-group seed's
   *  fallback when the cluster itself carries none. */
  templateFlavor?: string;
  actions: ReturnType<typeof useK8sDetailActions>;
  onBack: () => void;
  onRetry: () => void;
  /** Deep-links the create flow with this flavor preselected — the shared
   *  ViewFlavorDialog's own footer action, identical to the Flavors list's. */
  onLaunchFlavor: (flavor: FlavorRow) => void;
  /** Role-gated: the Project field is admin-only. */
  admin: boolean;
}) {
  const [dialog, setDialog] = React.useState<OpenDialog>(null);
  const [openSections, setOpenSections] = React.useState<string[]>(["overview"]);
  // The two read-only surfaces this screen links into. They are not part of
  // `OpenDialog`: both are pure reads that mutate nothing, and the flavor one
  // carries its own subject rather than a cluster action.
  const [flavorView, setFlavorView] = React.useState<FlavorRow | null>(null);
  const [keypairOpen, setKeypairOpen] = React.useState(false);

  // Magnum reports a node group's flavor as an id OR a name, so both are tried.
  const resolveFlavor = React.useCallback(
    (value: string): FlavorRow | null => {
      const v = value.trim();
      if (!v) return null;
      return flavorRows.find((f) => f.name === v) ?? flavorRows.find((f) => f.id === v) ?? null;
    },
    [flavorRows],
  );

  const onViewKeyPair = keypairRow ? () => setKeypairOpen(true) : undefined;

  const status = view.status;
  const statusComplete = status.endsWith("_COMPLETE");
  const isFailed = status.endsWith("_FAILED");

  const clusterDeleting = status === "DELETE_IN_PROGRESS";
  const canDelete = !clusterDeleting;

  // `busy` — not `status.endsWith("_IN_PROGRESS")`. Magnum reports no
  // transitional status at all for a resize or a nodegroup create under
  // capi-helm, so status alone would leave every action enabled for the whole
  // reconcile and invite a second resize on top of an in-flight one. `busy` folds
  // in the client-side settling window.
  const isProgress = busy;
  const isComplete = statusComplete && !busy;

  // The API address survives on Magnum's record for the whole of a delete, and
  // the certificate calls keep succeeding because the CA lives in Magnum's
  // database rather than on the cluster — so without the delete check a
  // kubeconfig would be handed out for a cluster whose API server is already
  // gone, and reported as a success.
  const canKube = view.apiAddress !== "" && !clusterDeleting;

  const resizeReason = isFailed
    ? "Restore the cluster to Ready before resizing it"
    : isProgress
      ? "Wait for the current update to finish before resizing the cluster"
      : "Resize is available only when the cluster is Ready";
  const cpReason = "Control-plane resize is available only when the cluster is Ready";
  const upgradeReason = "Upgrade is available only when the cluster is Ready";
  const ngReason = isProgress
    ? "Wait for the current cluster operation to finish"
    : "Node group changes are available only when the cluster is Ready";

  const backButton = (
    <DetailBackLink label="Back to Kubernetes" onClick={onBack} />
  );

  /* -------------------------------- header ------------------------------- */
  // Magnum leaves a settling cluster reading "Ready", so the status chip has to
  // say what the page knows and Magnum does not: a change we submitted is still
  // being applied. Only when Magnum itself reports nothing — a real
  // *_IN_PROGRESS status always wins, because it is the better fact.
  const applying = busy && statusComplete;

  // The health chip is suppressed while CREATE_IN_PROGRESS (no signal yet; the
  // Health section carries the "not yet reported while provisioning" banner) and
  // while DELETING. Magnum stops updating `health_status` the moment a delete
  // starts, so the cluster would keep reporting HEALTHY with all four components
  // "Ready" after its nodes are destroyed — the one moment the chip is read most
  // closely is the one where it would be affirmatively wrong.
  const showHealth = view.status !== "CREATE_IN_PROGRESS" && !clusterDeleting;

  const statusSlot = (
    <span className={k.statusPair}>
      <StatusIndicator
        kind={applying ? "progress" : view.statusKind}
        label={applying ? "Applying changes" : view.statusLabel}
        size="md"
      />
      {showHealth ? (
        <StatusIndicator kind={view.healthKind} label={view.healthLabel} size="md" />
      ) : null}
    </span>
  );

  const actionBar = (
    <div className={styles.actionRow}>
      <ReasonTooltip
        reason={
          canKube
            ? undefined
            : clusterDeleting
              ? "The cluster is being deleted, so its API is no longer reachable."
              : "The cluster has no API endpoint yet."
        }
      >
        <Button
          variant="primary"
          size="sm"
          disabled={!canKube}
          iconLeft={<Glyph name="kubeconfig" size={16} strokeWidth={1.7} />}
          onClick={() => setDialog({ kind: "kubeconfig" })}
        >
          Get kubeconfig
        </Button>
      </ReasonTooltip>
      <DropdownMenu>
        <DropdownMenuTrigger
          data-action-more
          className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
          aria-haspopup="menu"
          title="More actions"
        >
          <Glyph name="more" size={18} strokeWidth={1.9} />
          More
          <Glyph name="chevronDown" size={14} strokeWidth={1.8} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {/* Worker resize lives in the menu: the bar carries the one action an
              operator comes to this page for, and every scaling verb sits
              together under More. The label says "workers" because it is not
              the only Resize in view — it has to say which plane it resizes, the
              same way "Resize control plane" beside it does. */}
          <DropdownMenuItem
            disabled={!isComplete}
            icon={<Glyph name="resize" size={16} strokeWidth={1.7} />}
            onSelect={() => setDialog({ kind: "resizeworker" })}
          >
            <ReasonTooltip reason={isComplete ? undefined : resizeReason}>
              <span>Resize workers</span>
            </ReasonTooltip>
          </DropdownMenuItem>
          {/* The SAME glyph as Resize workers: `resize` is lucide `scaling`, and one
              act gets one glyph system-wide — the two menu rows differ in the
              plane they name, not in the verb. The row actions in the table use
              it for both planes. `controlplane` is the Health section's
              SUBSYSTEM glyph, not an action's. */}
          <DropdownMenuItem
            disabled={!isComplete}
            icon={<Glyph name="resize" size={16} strokeWidth={1.7} />}
            onSelect={() => setDialog({ kind: "cpresize" })}
          >
            <ReasonTooltip reason={isComplete ? undefined : cpReason}>
              <span>Resize control plane</span>
            </ReasonTooltip>
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!isComplete}
            icon={<Glyph name="packagePlus" size={16} strokeWidth={1.7} />}
            onSelect={() => setDialog({ kind: "addng" })}
          >
            <ReasonTooltip reason={isComplete ? undefined : ngReason}>
              <span>Add node group</span>
            </ReasonTooltip>
          </DropdownMenuItem>
          {/* `hint`, not a ReasonTooltip like its state-gated neighbours: the
              row is permanently inactive, and a disabled item cannot reliably
              fire the hover a tooltip needs — visible trailing text is part of
              the row's accessible name and so reaches a keyboard without one
              (the purpose of DropdownMenuItem's `hint` slot). The row keeps its
              own glyph; the block is explained in the text, never by swapping
              the icon (docs/UI-CONVENTIONS.md, "Icons"). */}
          <DropdownMenuItem
            disabled={!UPGRADE_IMPLEMENTED || !isComplete}
            icon={<Glyph name="upgrade" size={16} strokeWidth={1.7} />}
            hint={UPGRADE_IMPLEMENTED ? undefined : "not available yet"}
            onSelect={UPGRADE_IMPLEMENTED ? () => setDialog({ kind: "upgrade" }) : undefined}
          >
            {UPGRADE_IMPLEMENTED ? (
              <ReasonTooltip reason={isComplete ? undefined : upgradeReason}>
                <span>Upgrade cluster</span>
              </ReasonTooltip>
            ) : (
              <span>Upgrade cluster</span>
            )}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            disabled={!canDelete}
            danger
            icon={<Glyph name="trash" size={16} strokeWidth={1.7} />}
            onSelect={() => setDialog({ kind: "delete" })}
          >
            <ReasonTooltip reason={canDelete ? undefined : "Deletion is already in progress."}>
              <span>Delete</span>
            </ReasonTooltip>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );

  const header = (
    <DetailHeader
      icon={<KubernetesIcon size={26} strokeWidth={1.6} />}
      title={view.name}
      statusSlot={statusSlot}
      id={view.id}
      idNoun="cluster"
      actions={actionBar}
    />
  );

  /* ------------------------------ fault panel ---------------------------- */
  const faultPanel = isFailed ? (
    <div className={styles.fault}>
      <div className={styles.faultHead}>
        <span className={styles.faultIcon}><Glyph name="alertState" size={19} strokeWidth={1.8} /></span>
        <span className={styles.faultTitle}>{FAULT_TITLE[status] ?? "Cluster failed"}</span>
        <span className={styles.faultCode}>{status}</span>
      </div>
      <div className={styles.faultMsg}>
        {view.statusReason || "The cluster is in a failed state. Review the reason, then delete and recreate it."}
      </div>
    </div>
  ) : null;

  /* ------------------------------- overview ------------------------------ */
  // Error-only wrapper, as in NetworksDetailClient. These sections ride the
  // primary read and are otherwise always "ready" (no independent loading
  // state). The page-level pageState === "error" branch below returns the
  // full-page DetailLoadError card first, so this "error" branch is currently
  // unreachable in the running app (same as networks-detail); it exists for
  // cross-screen consistency and in case that early-return decision is revisited.
  const overview = (
    <SectionState state={pageState === "error" ? "error" : "ready"} label="overview" onRetry={onRetry}>
      <div className={styles.overviewGrid}>
        {/* The app has no cluster-template detail route, so the template renders as
            read-only text (no route → plain text, never a dead link). Version
            lives in the Kubernetes Version field beside it, so the name shows
            once. */}
        <DetailField label="Cluster Template"><ValueCell value={view.templateName} /></DetailField>
        <DetailField label="Kubernetes Version"><ValueCell type="mono" value={view.version} /></DetailField>
        {/* Key pairs have no detail ROUTE, so the link opens the shared
            ViewKeyPairDialog — the same control, in the same slot shape, that
            ServerDetailClient's Key Pair field uses, so the two screens render
            one concept one way. No `title`: `View <name>` would only repeat the
            label already on screen. A key pair can be deleted while the cluster
            it built keeps running, so an unresolved name stays plain mono text
            rather than an affordance that opens an empty dialog. */}
        <DetailField label="Key Pair">
          {view.keypair && onViewKeyPair ? (
            <ValueLinkButton value={view.keypair} onClick={onViewKeyPair} />
          ) : (
            <ValueCell type="mono" value={view.keypair} />
          )}
        </DetailField>
        <DetailField label="Created"><ValueCell type="datetime" value={view.createdAt} /></DetailField>
        <DetailField label="Updated"><ValueCell type="datetime" value={view.updatedAt} /></DetailField>
        {/* The owning project appears on every detail page. Admin-gated and placed
            last in the shared block, as on networks-detail. Magnum's cluster
            object carries only the project id, no resolvable name — same as
            Neutron/Nova/Cinder on their own detail pages, so `name` stays blank
            rather than fabricated (see use-network-detail.ts's identical
            comment). */}
        {admin ? (
          <DetailField label="Project">
            <ValueCell type="project" name={view.project.name} value={view.project.id} />
          </DetailField>
        ) : null}
        {/* Node SIZING lives in the Node Groups section, which states it per
            group and can therefore never be wrong: a single flavor summary here
            would have to invent a stand-in whenever the worker groups disagree on
            a flavor. What Overview carries is the one fact the table cannot
            express, because it is about the plane rather than a group: how many
            control-plane nodes there are, and whether that is enough for HA. */}
        <DetailField label="Control Plane">
          {/* ONE text run, not two. `.nodeLine` is inline-flex with a gap, and two
              runs would leave a visual gap but no space CHARACTER, so the field
              would read "3 nodes· HA" to anything reading its text. The separator
              is explicit in the string. The HA marker keeps the standard value
              typography. */}
          <span className={k.nodeLine}>
            {`${nodeLabel(view.masterCount)}${view.ha ? " · HA" : ""}`}
          </span>
        </DetailField>
        {/* Auto-scaling / auto-healing are creation-time cluster labels, not
            runtime-switchable state → the static-attribute boolean, plain text
            with no chip. These three (here and Public API below) read
            "Enabled"/"Disabled": the create Summary already says Enabled on both
            planes, so Yes/No would make one resource speak two ways on two of its
            own screens. `labels` is ValueCell's own override for a concept that
            genuinely isn't Yes/No. Public API is always on at create time, but
            the field stays, because an existing cluster can legitimately read
            Disabled. */}
        <DetailField label="Auto-scaling" hint={AUTO_SCALING_HINT}>
          <ValueCell type="boolean" value={view.autoScaling === "Enabled"} labels={ENABLED_DISABLED} />
        </DetailField>
        <DetailField label="Auto-healing" hint={AUTO_HEALING_HINT}>
          <ValueCell type="boolean" value={view.autoHealing === "Enabled"} labels={ENABLED_DISABLED} />
        </DetailField>
      </div>
    </SectionState>
  );

  /* -------------------------------- health ------------------------------- */
  // Degraded is a warning, never a danger state: the cluster is still serving,
  // one subsystem is sick. `healthKind` can only be success | warning | neutral
  // (HEALTH_MAP has no "error" entry), so there is no fault-red banner.
  const healthBanner =
    view.healthKind === "warning" ? (
      <div className={k.healthBannerWarning}>
        <span className={k.healthBannerIconWarning}><Glyph name="alertState" size={17} strokeWidth={1.8} /></span>
        <span>
          <strong>This cluster is degraded but still serving.</strong> The control plane and OpenStack
          infrastructure are healthy, and the fault is isolated to worker node readiness. Drain or replace
          the node named below rather than rebuilding the cluster.
        </span>
      </div>
    ) : view.healthKind === "neutral" ? (
      <div className={k.healthBanner}>
        <span className={k.healthBannerIcon}><Glyph name="info" size={16} strokeWidth={1.7} /></span>
        <span>
          Health is not yet reported while the cluster is {isFailed ? "in a failed state" : "provisioning"}.
          Per-component status appears once the control plane is reachable.
        </span>
      </div>
    ) : null;

  const health = (
    <SectionState state={pageState === "error" ? "error" : "ready"} label="health" onRetry={onRetry}>
      <div>
        {healthBanner}
        <div className={k.healthList}>
          {view.healthComponents.map((c, i) => {
            const d = healthDisplay(c);
            const isError = d.kind === "error";
            const showReason = c.reason !== "" && c.reason !== "Ready";
            return (
              <div key={c.key} className={cn(k.healthRow, i === 0 && k.healthRowFirst)}>
                {/* Component icon stays neutral in every state — the chip + reason
                    carry the error signal; the glyph is not tinted on error. */}
                <span className={k.healthIcon}>
                  {c.key === "cluster" ? (
                    <KubernetesIcon size={20} strokeWidth={1.6} />
                  ) : (
                    <Glyph name={HEALTH_GLYPH[c.key]} size={20} strokeWidth={1.6} />
                  )}
                </span>
                <div className={k.healthBody}>
                  <div className={k.healthHead}>
                    <span className={k.healthLabel}>{c.label}</span>
                    <StatusIndicator kind={d.kind} label={d.label} size="sm" />
                  </div>
                  {showReason ? (
                    <span className={cn(k.healthReason, isError && k.healthReasonError)}>{c.reason}</span>
                  ) : (
                    <span className={k.healthHint}>{c.hint}</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </SectionState>
  );

  /* ------------------------------ node groups ---------------------------- */
  // Add lives in the empty-state emptyAction slot (below) and, once populated,
  // in the page header's More menu ("Add node group", gated the same way) —
  // never as a trailing row under the table.
  const ngGateOk = isComplete;
  const addNgButton = (
    <ReasonTooltip reason={ngGateOk ? undefined : ngReason}>
      <Button
        variant="outline"
        size="sm"
        disabled={!ngGateOk}
        iconLeft={<Glyph name="packagePlus" size={14} strokeWidth={1.7} />}
        onClick={() => setDialog({ kind: "addng" })}
      >
        Add node group
      </Button>
    </ReasonTooltip>
  );

  const addressTitle = (r: K8sNodegroupRow) =>
    r.addresses.length
      ? `${r.role === "master" ? "Control plane addresses" : "Node addresses"}\n${r.addresses.join("\n")}`
      : undefined;

  const ngColumns: SubColumn<K8sNodegroupRow>[] = [
    {
      key: "name",
      header: "Name",
      font: "strong",
      preset: "primaryName",
      cell: (r) => (
        <span className={k.ngName}>
          <span className={k.ngNameText} title={addressTitle(r)}>{r.name}</span>
          {r.isDefault ? (
            <AttributeMarker
              label="Default"
              reason="The cluster’s original node group. It can’t be deleted."
            />
          ) : null}
        </span>
      ),
    },
    { key: "role", header: "Role", font: "body", preset: "text", minWidth: 96, cell: (r) => NG_ROLE[r.role] ?? null },
    {
      key: "flavor",
      header: "Flavor",
      // `font: "mono"` stays although the cell renders its own mono control: it
      // is what makes the UNRESOLVED fallback branch below (plain `r.flavor`) mono
      // too.
      font: "mono",
      preset: "text",
      minWidth: 88,
      // Flavors have no detail route — their detail surface is the shared
      // ViewFlavorDialog, the same one the Flavors list and ServerDetailClient
      // open. `MonoLinkButton`, not the value tier's `ValueLinkButton`: this is
      // a table identity column, which SubResourceTable renders mono whether or
      // not it is clickable.
      // Magnum reports a node group's flavor as an id OR a name, and a flavor
      // can be deleted while the nodes built from it keep running, so an
      // unresolved value stays plain mono text: never a link onto an empty
      // dialog.
      cell: (r) => {
        const resolved = resolveFlavor(r.flavor);
        if (!resolved) return r.flavor;
        return (
          <MonoLinkButton onClick={() => setFlavorView(resolved)}>{resolved.name}</MonoLinkButton>
        );
      },
    },
    // `boot_volume_size` is a CLUSTER label, so every node group boots from a
    // volume of the same size — one column, one value, not a per-group fact the
    // API does not carry. A cluster that boots from the flavor's own root disk
    // sets no such label; the cell is then MissDash, not a bare unit.
    {
      key: "disk",
      header: "Boot disk",
      // `font: "mono"` and a plain string with its unit — the shape every other
      // numeric sub-table column uses (Databases → Backups → Size is the worked
      // example).
      font: "mono",
      preset: "numeric",
      minWidth: 96,
      cell: () => (view.bootVolumeSize ? `${view.bootVolumeSize} GB` : null),
    },
    {
      key: "nodes",
      header: "Nodes",
      // `mono`, not `mono-strong`: `mono-strong` (--text-heading) is for a bold
      // IDENTIFIER — a hostname, a route destination — and a node count is a
      // value.
      font: "mono",
      preset: "numeric",
      minWidth: 72,
      cell: (r) => (
        <>
          {r.nodeCount}
          {/* The range is the AUTOSCALE band, and it is shown only when it says
              something. Two reasons it usually does not:
              — an absent `max_node_count` is an unbounded ceiling, so the band
                is "0 to anything"; rendering it as "(0+)" beside a count would
                put a cryptic annotation on the row and tell the operator nothing.
              — Magnum advertises `min_node_count: 0` for every worker group
                while the pinned microversion REJECTS a resize to 0, so a printed
                floor of 0 states a number the API will not accept.
                `resizeFloor` is the floor the resize dialog enforces, and the
                row shows the same one rather than contradicting it.
              So: a real ceiling prints "(3–6)"; anything else prints the count
              alone. */}
          {r.role !== "master" && r.maxNodes != null ? (
            <span className={k.ngRange}>{`  (${resizeFloor(r.minNodes)}–${r.maxNodes})`}</span>
          ) : null}
        </>
      ),
    },
    { key: "status", header: "Status", preset: "status", minWidth: 84, cell: (r) => <StatusIndicator kind={r.statusKind} label={r.statusLabel} size="sm" /> },
  ];

  // A failed node group's real cause rides the row (`statusReason`) and is
  // painted in the SAME fault panel the cluster's own `statusReason` uses, so it
  // outlives the add/resize toast. `SubResourceTable` has no secondary-line or
  // expansion slot, so the panel sits at section scope, above the table, rather
  // than inventing a new per-row slot.
  const ngFaults = view.nodegroups.filter((r) => r.status.endsWith("_FAILED"));
  const ngFaultPanels = ngFaults.map((r) => (
    <div key={r.uuid} className={styles.fault}>
      <div className={styles.faultHead}>
        <span className={styles.faultIcon}><Glyph name="alertState" size={19} strokeWidth={1.8} /></span>
        <span className={styles.faultTitle}>
          {`Node group ${r.name} — ${NG_FAULT_TITLE[r.status] ?? "failed"}`}
        </span>
        <span className={styles.faultCode}>{r.status}</span>
      </div>
      <div className={styles.faultMsg}>{r.statusReason || NG_FAULT_FALLBACK}</div>
    </div>
  ));

  const nodegroups = (
    <SectionState state={sectionStates.nodegroups ?? "ready"} label="node groups" onRetry={onRetry} columns={ngColumns} actionCount={2}>
      {ngFaultPanels}
      <SubResourceTable
        tableId="k8s:nodegroups"
        rows={view.nodegroups}
        columns={ngColumns}
        empty="No node groups on this cluster."
        emptyAction={addNgButton}
        rowActions={(r) => {
          // Delete is NOT gated on `ngGateOk`. A cross-node-group validation
          // failure poisons the whole cluster (Magnum #2098002): every add then
          // fails, the cluster sits *_FAILED, and deleting the offending node
          // group is the only way out — so gating Delete on a ready cluster would
          // disable the one control that recovers it. Only a deletion already
          // under way blocks it. Resize/Add stay on `ngGateOk`.
          const rowDeleting = r.status === "DELETE_IN_PROGRESS";
          const deleteDisabled = r.deleteProtected || clusterDeleting || rowDeleting;
          const deleteReason = r.deleteProtected
            ? "Default node groups can’t be deleted because the cluster manages them"
            : rowDeleting
              ? "This node group is already being deleted"
              : clusterDeleting
                ? "The cluster is already being deleted"
                : `Delete node group ${r.name}`;
          // A master row's Resize opens the control-plane dialog, not the
          // node-group one, so it must say so — the action's name has to match
          // the dialog it opens, and the More menu calls it "Resize control
          // plane". Only the DESTRUCTIVE row action keeps the noun on both roles,
          // so Delete does.
          const resizeLabel =
            r.role === "master" ? "Resize control plane" : `Resize node group ${r.name}`;
          return (
            <span className={k.rowActions}>
              <ReasonTooltip reason={ngGateOk ? resizeLabel : ngReason}>
                <IconButton
                  size="sm"
                  variant="ghost"
                  disabled={!ngGateOk}
                  label={resizeLabel}
                  onClick={!ngGateOk ? undefined : () => setDialog(r.role === "master" ? { kind: "cpresize" } : { kind: "resizeng", ng: r })}
                >
                  <Glyph name="resize" size={16} strokeWidth={1.8} />
                </IconButton>
              </ReasonTooltip>
              <ReasonTooltip reason={deleteReason}>
                <IconButton
                  size="sm"
                  variant="ghost"
                  disabled={deleteDisabled}
                  label={`Delete node group ${r.name}`}
                  tone="danger"
                  onClick={deleteDisabled ? undefined : () => setDialog({ kind: "delng", ng: r })}
                >
                  <Glyph name="trash" size={16} strokeWidth={1.8} />
                </IconButton>
              </ReasonTooltip>
            </span>
          );
        }}
      />
    </SectionState>
  );

  /* ------------------------------ networking ----------------------------- */
  const networking = (
    <SectionState state={pageState === "error" ? "error" : "ready"} label="networking" onRetry={onRetry}>
      <div className={styles.overviewGrid}>
        {/* The endpoint is a networking fact and lives here once (not in the
            identity header), so it carries its own copy affordance — an address an
            operator copies into a kubeconfig must stay copyable. */}
        <DetailField label="API Address">
          {view.apiAddress ? (
            <span className={k.apiValue}>
              <ValueCell type="mono" value={view.apiAddress} />
              <CopyButton value={view.apiAddress} label="API address" />
            </span>
          ) : (
            <ValueCell type="mono" value={view.apiAddress} />
          )}
        </DetailField>
        {/* `floating_ip_enabled` is a creation-time cluster fact → static
            attribute (Enabled/Disabled text), not a chip. */}
        <DetailField label="Public API"><ValueCell type="boolean" value={view.publicApi === "Enabled"} labels={ENABLED_DISABLED} /></DetailField>
        <DetailField label="Load Balancer Provider"><ValueCell value={view.lbProvider} /></DetailField>
        {/* `clusterNetwork` is the ONE resolved answer: Magnum's own
            `fixed_network` when it recorded one, otherwise the CAPI-created
            network found by name (the default path — see `findCapiNetwork`).
            Null only when neither produced exactly one network, and the field is
            then the em dash.
            The name trims in the MIDDLE (`MidClip`, the shared primitive):
            these names are ~100 characters and end in the twelve characters
            that identify the cluster, so a trailing ellipsis would eat exactly
            the part that tells two of them apart. The ellipsis is drawn by
            `text-overflow`, so the full name stays in the text content and on
            hover, and `fullName` keeps the link's accessible name whole. */}
        <DetailField label="Cluster Network">
          {view.clusterNetwork ? (
            <ValueLink
              href={`/networks/${view.clusterNetwork.id}`}
              fullName={view.clusterNetwork.name}
            >
              <MidClip text={view.clusterNetwork.name} />
            </ValueLink>
          ) : (
            <ValueCell type="link" value={undefined} />
          )}
        </DetailField>
        {/* The CIDR, and only the CIDR. The subnet is derivable the same way the
            network is, but its CAPI name is the same ~100-character machine
            string and says nothing the CIDR does not — the address range IS what
            an operator reads here. */}
        <DetailField label="Node Subnet"><ValueCell type="mono" value={view.fixedSubnet} /></DetailField>
        {/* The CNI's version rides its name in muted mono — the driver alone
            does not say what is actually running, and `<driver>_tag` is the one
            place Magnum records it. */}
        <DetailField label="Network Driver">
          {view.networkDriver && view.networkDriverVersion ? (
            <span className={k.driverLine}>
              <ValueCell value={view.networkDriver} />
              <span className={k.driverVersion}>{view.networkDriverVersion}</span>
            </span>
          ) : (
            <ValueCell value={view.networkDriver} />
          )}
        </DetailField>
      </div>
    </SectionState>
  );

  /* -------------------------------- labels ------------------------------- */
  // No canEdit/canAdd/canRemove and no gate: Magnum owns cluster labels and the
  // product does not edit them, so this read-only section reserves no action
  // track at all (see VolumesDetailClient.tsx's Encryption block for the worked
  // example).
  const details = (
    <SectionState state={pageState === "error" ? "error" : "ready"} label="labels" onRetry={onRetry}>
      <KeyValueSection
        rows={view.labels}
        noun="label"
        emptyText="No labels set on this cluster."
      />
    </SectionState>
  );

  /* ------------------------------- sections ------------------------------ */
  const netMeta = [view.lbProvider, view.networkDriver].filter(Boolean).join(" · ");
  const sections: Array<{ id: string; label: string; icon: React.ReactNode; meta: React.ReactNode; body: React.ReactNode }> = [
    // An uncounted section's meta carries a SUMMARIZING value, not nothing — an
    // empty one would leave Overview the one bare trigger among Health|Healthy,
    // Node Groups|2, Networking|Amphora · Calico and Labels|11.
    // `normVersion` strips the `v` from the version, and the Kubernetes Version
    // field shows the bare form. The meta reuses that exact string rather than
    // re-adding the prefix: one screen must not spell one value two ways.
    { id: "overview", label: "Overview", icon: <Glyph name="grid" size={18} strokeWidth={1.6} />, meta: view.version, body: overview },
    { id: "health", label: "Health", icon: <Glyph name="activity" size={18} strokeWidth={1.7} />, meta: view.healthLabel, body: health },
    { id: "nodegroups", label: "Node Groups", icon: <Glyph name="workers" size={18} strokeWidth={1.6} />, meta: readyMeta(sectionStates.nodegroups, view.nodegroups.length), body: nodegroups },
    { id: "networking", label: "Networking", icon: <Glyph name="net" size={18} strokeWidth={1.6} />, meta: netMeta, body: networking },
    { id: "details", label: "Labels", icon: <Glyph name="tag" size={18} strokeWidth={1.6} />, meta: String(view.labels.length), body: details },
  ];

  // The header Resize picker's options and its opening selection. Node groups
  // load independently of the cluster, so `groups` can legitimately be empty
  // here — the dialog says so rather than resizing an unnamed target.
  const workerTargets = workerResizeTargets(view.nodegroups);
  const resizeNg = dialog?.kind === "resizeng" ? dialog.ng : null;
  const delNg = dialog?.kind === "delng" ? dialog.ng : null;

  /* ----------------------------- page states ----------------------------- */
  // Placed after the section JSX above (not before) so `pageState` keeps its
  // full union type — TypeScript control-flow narrowing would otherwise collapse
  // it to just "ready" by this point, making every `pageState === "error"` check
  // inside the sections a compile error ("no overlap"). Mirrors
  // NetworksDetailClient, which builds its sections before these same
  // early-return checks for the identical reason.
  if (pageState === "loading") {
    // Two section placeholders: more would make the skeleton taller than the
    // page it stands in for.
    return <div className={styles.container}>{backButton}<DetailSkeleton specRows={9} sections={2} /></div>;
  }
  if (pageState === "not-found") {
    return (
      <div className={styles.container}>
        {backButton}
        <DetailNotFound
          title="Cluster not found"
          body="No cluster with this ID exists in the current project. It may have been deleted, or you may be in the wrong project or region."
          backLabel="Back to Kubernetes"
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
          title="Couldn’t load this cluster"
          body="The Kubernetes service did not answer. Nothing was changed — retry, and if it keeps failing check the service status."
          backLabel="Back to Kubernetes"
          onRetry={onRetry}
          onBack={onBack}
        />
      </div>
    );
  }

  return (
    <div className={styles.container}>
      {backButton}
      {header}
      {faultPanel}

      <DetailSections sections={sections} open={openSections} onOpenChange={setOpenSections} />

      {/* ------------------------------ dialogs ----------------------------- */}
      <KubeconfigDialog
        name={view.name}
        open={dialog?.kind === "kubeconfig"}
        pending={actions.kubeconfigPending}
        onDownload={() => actions.downloadKubeconfig()}
        onClose={() => setDialog(null)}
      />
      {/* Header Resize — same dialog and same mutation as a node-group row's,
          with the target picked rather than implied. */}
      <ResizeNodegroupDialog
        open={dialog?.kind === "resizeworker"}
        onClose={() => setDialog(null)}
        targets={workerTargets.groups.map((g) => ({
          uuid: g.uuid,
          name: g.name,
          nodeCount: g.nodeCount,
          minNodes: g.minNodes ?? 1,
          maxNodes: g.maxNodes,
          statusLabel: g.statusLabel,
        }))}
        initialTarget={workerTargets.selected?.uuid}
        current={workerTargets.selected?.nodeCount ?? view.nodeCount}
        onSubmit={(n, uuid) => {
          const ng = workerTargets.groups.find((g) => g.uuid === uuid);
          if (ng) actions.resizeNodegroup({ uuid: ng.uuid, name: ng.name } satisfies NodegroupRef, n);
        }}
      />
      <ResizeControlPlaneDialog
        open={dialog?.kind === "cpresize"}
        onClose={() => setDialog(null)}
        current={view.masterCount}
        onSubmit={(size) => actions.resizeControlPlane(size)}
      />
      <UpgradeDialog
        open={dialog?.kind === "upgrade"}
        onClose={() => setDialog(null)}
        candidates={candidates}
        onSubmit={(id) => actions.upgrade(id)}
      />
      <AddNodegroupDialog
        open={dialog?.kind === "addng"}
        onClose={() => setDialog(null)}
        flavors={flavors}
        // Seed from the cluster's OWN worker flavor before the template's: a
        // live cluster runs what its nodes were actually built with, which can
        // differ from the template default. Either may be an id or a name.
        //
        // `declaredWorkerFlavor` follows, because `workerFlavor` is a DISPLAY
        // summary that blanks itself when the worker groups disagree. A mixed
        // cluster still declares a `flavor_id`, and without it the chain would
        // fall through to the picker's first eligible option — the control-plane
        // flavor — putting a worker node group on a control-plane-sized machine
        // nobody chose.
        seedFlavors={[view.workerFlavor, view.declaredWorkerFlavor, templateFlavor]}
        onSubmit={(v) => actions.addNodegroup(v)}
      />
      <ResizeNodegroupDialog
        open={dialog?.kind === "resizeng"}
        onClose={() => setDialog(null)}
        ngName={resizeNg?.name ?? ""}
        ngMin={resizeNg?.minNodes ?? 1}
        ngMax={resizeNg?.maxNodes ?? null}
        current={resizeNg?.nodeCount ?? 1}
        onSubmit={(n) => { if (resizeNg) actions.resizeNodegroup({ uuid: resizeNg.uuid, name: resizeNg.name } satisfies NodegroupRef, n); }}
      />

      {/* --------------- Flavor / Key Pair read-only surfaces --------------- */}
      {/* The shared dialogs — this screen supplies the row and the
          same Launch deep-link the Flavors list uses. */}
      <ViewFlavorDialog
        open={flavorView != null}
        onClose={() => setFlavorView(null)}
        flavor={flavorView}
        taxonomyAbsent={flavorTaxonomyAbsent}
        onLaunch={onLaunchFlavor}
      />
      <ViewKeyPairDialog
        open={keypairOpen && keypairRow != null}
        onClose={() => setKeypairOpen(false)}
        keypair={keypairRow}
        admin={admin}
      />

      <ConfirmDialog
        open={dialog?.kind === "delng"}
        onOpenChange={(o) => { if (!o) setDialog(null); }}
        tone="destructive"
        verb={VERBS.delete}
        resourceType="node group"
        targets={delNg ? [{ id: delNg.uuid, name: delNg.name }] : []}
        consequence="Its worker nodes are drained and removed; pods reschedule onto the remaining node groups. This action cannot be undone."
        onConfirm={() => { if (delNg) actions.deleteNodegroup({ uuid: delNg.uuid, name: delNg.name }); }}
      />
      <ConfirmDialog
        open={dialog?.kind === "delete"}
        onOpenChange={(o) => { if (!o) setDialog(null); }}
        tone="destructive"
        verb={VERBS.delete}
        resourceType="k8s"
        targets={[{ id: view.id, name: view.name }]}
        gate
        // Two facts, two slots, so the one thing the operator has to ACT on is
        // not buried mid-sentence in an inventory of what gets destroyed.
        //
        // The prerequisite is a teardown-ORDER fact, which is exactly what
        // `teardownHint` is for, and it carries the warning tone because
        // getting it wrong is not recoverable by waiting: those load balancers
        // keep their ports on the cluster network, so the network cannot be
        // torn down and the delete can sit at DELETE_IN_PROGRESS indefinitely
        // with no reason reported (Magnum sends neither `status_reason` nor
        // `faults`). It renders above the consequence, so it is read before the
        // gate is typed rather than after.
        teardownHint="Delete any Kubernetes Service of type LoadBalancer first — Magnum doesn’t own the load balancers those create, and while they hold ports on the cluster network the deletion can’t finish."
        teardownHintTone="warning"
        // The scoping — "the load balancers Magnum created for it" — is exact,
        // and deliberately excludes the ones the in-cluster cloud provider
        // creates for a Kubernetes Service; that set is the warning's subject.
        consequence="Permanently deletes this cluster: its control plane, all node groups, the cluster network, and the load balancers Magnum created for it. Persistent volumes with a Retain reclaim policy are kept, and everything else is destroyed. This action cannot be undone."
        onConfirm={() => { void actions.deleteCluster(); }}
      />
    </div>
  );
}

/* -------------------------------- wrapper --------------------------------- */

export function K8sDetailClient() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const id = params.id ?? "";

  const { session, resolved } = useAuthenticatedSession();

  const { view, pageState, sectionStates, busy, refetch } = useK8sDetail(id);
  const activeView = view ?? emptyK8sDetailView(id);
  const actions = useK8sDetailActions(activeView);

  // The Project field is admin-only.
  const admin = isAdminRoles(session?.roles);

  const templatePicker = useClusterTemplatePicker();
  const candidates = React.useMemo(
    () => upgradeCandidates(templatePicker.templates, activeView.version),
    [templatePicker.templates, activeView.version],
  );

  const flavorList = useFlavorList();
  const flavors = React.useMemo<FlavorOption[]>(
    () => flavorList.rows.map((f) => ({ id: f.id, name: f.name, vcpus: f.vcpus, ram: f.ram })),
    [flavorList.rows],
  );
  // The cluster's key pair, for the Overview link's ViewKeyPairDialog. Absent
  // is ORDINARY — a key pair is deletable while the cluster it built runs on.
  const keypairDetail = useKeypairDetail(activeView.keypair || undefined);
  const templateFlavor = templatePicker.templates.find((t) => t.uuid === activeView.templateId)
    ?.flavor_id ?? undefined;

  if (!resolved || !session) return null;

  return (
    <ConsoleShell session={session} active="k8s">
      <K8sDetailScreen
        view={activeView}
        pageState={pageState}
        sectionStates={sectionStates}
        busy={busy}
        candidates={candidates}
        flavors={flavors}
        flavorRows={flavorList.rows}
        flavorTaxonomyAbsent={flavorList.taxonomyAbsent}
        keypairRow={keypairDetail.row}
        templateFlavor={templateFlavor}
        actions={actions}
        onBack={() => router.push("/k8s")}
        onRetry={refetch}
        onLaunchFlavor={(f) => {
          if (!canLaunchFlavor(f)) return;
          router.push(`/servers/new?flavor=${encodeURIComponent(f.id)}`);
        }}
        admin={admin}
      />
    </ConsoleShell>
  );
}
